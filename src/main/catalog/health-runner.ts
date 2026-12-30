import { sep } from 'node:path'
import type {
  HealthBreakdown,
  HealthCheckProgress,
  HealthEvent,
  HealthMark,
  HealthRowsPage,
  HealthRowsRequest,
  HealthSummary
} from '../../shared/health'
import type { JobProgress } from '../../shared/schemas'
import type { CatalogDb } from './db'
import {
  catalogPaths,
  dropHealth,
  dueCharts,
  hasFinishedCheck,
  healthBreakdown,
  healthMarks,
  healthRows,
  healthSummary,
  markHealthChecked,
  pruneHealth,
  readingStamp,
  regradeIfRulesChanged,
  storedFindingsAfter,
  writeHealthReadings,
  type ChartReading
} from './health'
import {
  cancelIssueScan,
  IssueScanCanceled,
  readIssues,
  scanIssueReadings,
  type ChartIssueRow
} from './issues'
import { contentStamp, type FoundChart } from './scanner'

/**
 * How many charts the check after a scan has open at once.
 *
 * The full check uses 20, to overlap reads on a cold disk while the user watches a progress bar.
 * This one runs behind whatever the user is doing, usually over a handful of charts, and gives
 * the event loop a turn before each (see `yieldBetweenCharts`), so a wide fan-out would only
 * queue twenty parses behind one another for the window to wait through.
 */
const BACKGROUND_CONCURRENCY = 4

/**
 * How many charts are stored in one transaction.
 *
 * Batched because a commit is the expensive part of storing one chart. For the check after a
 * scan the batch is also stored before the end, because a first check of a large library takes
 * minutes: stopping it, or quitting, should cost the charts in the open batch and not all of
 * them. For the full check, which stores only once it has read everything, it is what keeps the
 * write from being one long block: the window gets a turn between batches.
 */
const WRITE_BATCH = 50

/**
 * The least time between two "the report changed" events while a check is running.
 *
 * Every one of them makes the renderer read the summary again, and a first check of a large
 * library stores a batch several times a second. Once a second is as often as a count on screen
 * can usefully move. The event that ends a check is never held back.
 */
const CHANGED_INTERVAL_MS = 1000

/** How many charts' findings `report` opens before it gives the event loop a turn. */
const REPORT_PART = 200

export interface HealthRunnerDeps {
  db: CatalogDb
  /** The library folders, asked for when a check starts so a change in Settings applies. */
  roots: () => string[]
  /** `process.platform`. A parameter because one finding is graded by it; see issue-labels.ts. */
  platform: string
  /** Every change to the check or to the stored report, for `ev:health`. */
  onEvent: (event: HealthEvent) => void
  /**
   * The full check's progress in the shape the Issues view has always read, under jobId
   * `issue-scan`. The check after a scan does not report here: a view that draws this as "the
   * scan I started" would show one running that nobody pressed.
   */
  onScanProgress: (progress: JobProgress) => void
  now?: () => number
}

function isUnder(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)
}

/**
 * Runs the issue check, one at a time, and keeps the stored report in step with it.
 *
 * Two checks exist and they differ only in which charts they read.
 *
 * **The full check** is the one the user asks for. It walks the library folders and reads every
 * chart in them, trusting nothing stored, and replaces the report with what it found. It is the
 * only one that can notice a change the scanner's stamp cannot see.
 *
 * **The check after a scan** reads the charts the scan touched and no others. "Touched" is
 * decided from the scanner's own content stamp, `charts.folderHash`: the digest of a folder's
 * file names, sizes and mtimes, or a `.sng`'s mtime. Every stored reading carries the stamp the
 * chart had just before it was read, so a chart whose stored stamp equals the catalog's has the
 * same names, sizes and mtimes it had when its findings were taken, and is skipped. Anything else
 * is read: a chart with no reading, one whose stamp moved, one read under an older
 * `ISSUE_CHECK_VERSION`, and one a repair wrote without a stamp.
 *
 * What that equality does not prove, said plainly because it is the limit of the whole design: a
 * file rewritten to the same size with its mtime put back reads as unchanged, here and to the
 * library scan alike. Nothing in Encore writes that way, and the full check is the answer to it.
 *
 * A scan that finds nothing changed therefore costs this a few queries and no file: 14 ms over
 * a generated library of 5,000 charts, against the 12 seconds reading all of them took. Charts
 * the scan could not parse are the one case the catalog cannot vouch for, since such a chart has
 * no row or a stale one, so the scan names them and their stamp is taken from disk instead.
 *
 * ## One at a time
 *
 * Two checks reading the library at once would write the same rows in whichever order they
 * finished. So they queue, with three rules:
 *
 * - A full check asked for while the check after a scan is running stops that one and runs. The
 *   user is waiting on it and it reads everything the other would have.
 * - A check after a scan that arrives while anything is running waits its turn, and any number of
 *   them arriving in that time are one check. That is what makes a burst of scans cost one pass.
 * - A cancel stops what is running and drops what is queued, for the reason `ScanRunner` drops
 *   its queued rescan: a Cancel that is followed a moment later by the same job starting again
 *   is the control not working.
 */
export class HealthRunner {
  private running: HealthCheckProgress | null = null
  /** Settles when everything queued so far has finished. Never rejects. */
  private idle: Promise<void> = Promise.resolve()
  private fullRun: Promise<ChartIssueRow[]> | null = null
  private queuedIncremental: Promise<void> | null = null
  /** The value `cancellations` had when that check was queued. */
  private queuedIncrementalAt = 0
  /** The failed charts of every scan folded into the queued check; null when no scan named any. */
  private queuedFailed: FoundChart[] | null = null
  /** Bumped by `cancel`. A queued job that finds it moved since it was queued does not start. */
  private cancellations = 0
  private lastPercent = -1
  private lastChangedAt = 0
  private counted: { state: string; breakdown: HealthBreakdown } | null = null
  private opened: { state: string; rows: ChartIssueRow[] } | null = null
  private findingsWritten = 0

  constructor(private readonly deps: HealthRunnerDeps) {
    // Before the first read, so a count asked for at launch is already graded by this build's
    // rules on this machine. Free unless they changed.
    regradeIfRulesChanged(deps.db, deps.platform)
  }

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  private emit(changed: boolean): void {
    this.deps.onEvent({ check: this.running, changed })
  }

  /** Say the report changed mid-check, unless that was said within the last second. */
  private emitStored(): void {
    const now = Date.now()
    if (now - this.lastChangedAt < CHANGED_INTERVAL_MS) return
    this.lastChangedAt = now
    this.emit(true)
  }

  /** Progress, at most once per whole percent: a 10,000 chart check is 100 events, not 10,000. */
  private progress(kind: HealthCheckProgress['kind'], done: number, total: number): void {
    this.running = { kind, done, total }
    const percent = total === 0 ? 100 : Math.floor((done / total) * 100)
    if (percent === this.lastPercent) return
    this.lastPercent = percent
    this.emit(false)
  }

  summary(): HealthSummary {
    return { ...healthSummary(this.deps.db), running: this.running }
  }

  /**
   * The findings by group and by code, worked out once and kept until the findings change.
   *
   * Kept because it is the one count that is not cheap at size (see `healthBreakdown`), and a
   * page that draws it asks again every time it is told the report moved.
   */
  breakdown(): HealthBreakdown {
    const state = this.reportState()
    if (this.counted === null || this.counted.state !== state) {
      this.counted = { state, breakdown: healthBreakdown(this.deps.db) }
    }
    return this.counted.breakdown
  }

  marks(paths: readonly string[]): HealthMark[] {
    return healthMarks(this.deps.db, paths)
  }

  rows(request: HealthRowsRequest): HealthRowsPage {
    return healthRows(this.deps.db, request, this.deps.platform)
  }

  /**
   * Every stored finding, or null before any check has finished. See `storedIssueReport` for
   * why a check that was stopped partway leaves this null.
   *
   * Opened a few hundred charts at a time with the event loop given a turn between, and kept
   * until the catalog is next written to. Two views ask for this when they mount, and before
   * the report was stored they were handed an array that was already in memory; without the
   * kept copy each visit to either would inflate the whole report again.
   *
   * If something is written while the report is being opened, what comes back is still a true
   * finding for every chart in it, read at slightly different moments, and it is not kept.
   */
  async report(): Promise<ChartIssueRow[] | null> {
    const { db } = this.deps
    if (!hasFinishedCheck(db)) return null
    const state = this.reportState()
    if (this.opened !== null && this.opened.state === state) return this.opened.rows
    const rows: ChartIssueRow[] = []
    let after = 0
    for (;;) {
      const part = storedFindingsAfter(db, after, REPORT_PART)
      for (const row of part.rows) rows.push(row)
      if (part.last === null) break
      after = part.last
      await new Promise<void>((resolve) => setImmediate(resolve))
      if (!db.open) return rows
    }
    if (this.reportState() === state) this.opened = { state, rows }
    return rows
  }

  /**
   * What an answer worked out from the findings is kept against: how many times this runner has
   * written findings, and how many charts have a reading stored.
   *
   * Not anything that moves on every write to the catalog, because every scan writes the time
   * of the last check, and that would throw away answers about findings that had not changed.
   * The findings have two writers. This runner is one,
   * and it counts its own writes. The trigger that drops a chart's entries with its catalog row
   * is the other, and it can only ever lower the number of charts.
   */
  private reportState(): string {
    const charts = this.deps.db.prepare('SELECT COUNT(*) FROM chart_health').pluck().get()
    return `${this.findingsWritten}:${String(charts)}`
  }

  /**
   * Read every chart and replace the report. Resolves with every finding, as `issues:scan` always
   * has, and rejects with `IssueScanCanceled` when stopped, storing nothing.
   *
   * A second call while one is running is the same check: both callers get its result.
   */
  full(): Promise<ChartIssueRow[]> {
    if (this.fullRun !== null) return this.fullRun
    // Not a cancel in the sense `cancel` means: nothing queued is dropped, and the charts the
    // stopped check had finished are kept.
    if (this.running?.kind === 'incremental') cancelIssueScan()
    const queuedAt = this.cancellations
    const run = this.idle.then(() => {
      if (queuedAt !== this.cancellations) throw new IssueScanCanceled()
      return this.runFull()
    })
    this.fullRun = run
    this.idle = run.then(
      () => undefined,
      () => undefined
    )
    void this.idle.then(() => {
      if (this.fullRun === run) this.fullRun = null
    })
    return run
  }

  /**
   * Bring the report up to date with the catalog. Never rejects.
   *
   * `failed` is the charts the scan that just finished could not parse, and its presence is
   * also what says a scan did just finish. Without it (the check at launch) nothing is pruned:
   * a chart with findings and no catalog row is then either one that never parses or one that
   * has gone, and only a scan can say which.
   */
  incremental(failed: FoundChart[] | null = null): Promise<void> {
    if (failed !== null) this.queuedFailed = [...(this.queuedFailed ?? []), ...failed]
    // One queued behind a cancel is already dropped and will do nothing when its turn comes, so
    // it cannot stand in for this request.
    if (this.queuedIncremental !== null && this.queuedIncrementalAt === this.cancellations) {
      return this.queuedIncremental
    }
    const queuedAt = this.cancellations
    const run = this.idle.then(async () => {
      // Before anything shared is touched: a dropped check must not take the failed charts a
      // newer one, queued behind it, is waiting to be handed.
      if (queuedAt !== this.cancellations) return
      this.queuedIncremental = null
      const named = this.queuedFailed
      this.queuedFailed = null
      try {
        await this.runIncremental(named)
      } catch (err) {
        // Nobody is waiting on this check, so there is nowhere to report to but the log. The
        // stored report is whatever the last write left, which is still true chart by chart.
        console.error('Health check after scan failed:', err)
      }
    })
    this.queuedIncremental = run
    this.queuedIncrementalAt = queuedAt
    this.idle = run
    return run
  }

  /** The check a library scan owes the report once it has settled. */
  afterScan(summary: { failedCharts: FoundChart[] }): Promise<void> {
    return this.incremental(summary.failedCharts)
  }

  /** Stop the running check and drop anything queued behind it. A no-op when idle. */
  cancel(): void {
    this.cancellations += 1
    this.queuedFailed = null
    cancelIssueScan()
  }

  /**
   * Store what a repair, or the undo of one, found when it re-scanned the chart it changed.
   *
   * The rows are the repair's own: `runFix` and `restoreBackup` both end by reading the chart
   * with the same reader the check uses, and refuse to resolve unless both of the chart's
   * identities held. Storing them here is what makes the report right the moment the repair
   * resolves, with no library read.
   *
   * No stamp goes with them, because none was taken before that read and one taken now would
   * vouch for findings it did not see produced. The chart is therefore due, and the check that
   * follows the next scan reads it once more. The watcher starts that scan within seconds, since
   * a repair changes files.
   */
  recordChart(chartPath: string, rows: ChartIssueRow[]): void {
    this.store([{ path: chartPath, stamp: null, rows }])
    this.emit(true)
  }

  /** Forget a chart that has been removed, and say the report changed. See `dropHealth`. */
  forgetChart(chartPath: string): void {
    this.findingsWritten += 1
    dropHealth(this.deps.db, chartPath)
    this.emit(true)
  }

  /** Every write of findings goes through here, so `reportState` hears of each one. */
  private store(readings: readonly ChartReading[]): void {
    this.findingsWritten += 1
    writeHealthReadings(this.deps.db, readings, {
      platform: this.deps.platform,
      now: this.now()
    })
  }

  private async runFull(): Promise<ChartIssueRow[]> {
    this.lastPercent = -1
    this.progress('full', 0, 0)
    try {
      const readings = await scanIssueReadings(this.deps.roots(), this.deps.onScanProgress, {
        onCount: (done, total) => this.progress('full', done, total)
      })
      await this.replaceReport(readings)
      this.running = null
      this.emit(true)
      return readings.flatMap((reading) => reading.rows)
    } catch (err) {
      this.running = null
      this.emit(false)
      throw err
    }
  }

  /**
   * Make the stored report exactly what a full check just read.
   *
   * Only ever reached by a check that ran to the end: a cancelled one rejects before this, so
   * it stores nothing and the report on screen is still the last one that finished.
   *
   * Written a batch at a time with the event loop given a turn between batches, where one
   * transaction would hold the window for the whole write. Storing 20,000 generated charts
   * measured between 3.5 and 9 seconds across runs, 9 to 23 ms a batch. Not being one
   * transaction costs nothing that matters: each chart written
   * is true by itself, and the two steps that speak for the whole library, dropping every
   * chart the check did not find and recording that a check finished, come last.
   */
  private async replaceReport(readings: readonly ChartReading[]): Promise<void> {
    const { db } = this.deps
    for (let start = 0; start < readings.length; start += WRITE_BATCH) {
      this.store(readings.slice(start, start + WRITE_BATCH))
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    // The check walked the library folders itself, so a path it did not come back with is a
    // chart that is not there.
    this.findingsWritten += 1
    pruneHealth(db, new Set(readings.map((reading) => reading.path)))
    markHealthChecked(db, this.now(), 'full')
  }

  private async runIncremental(failed: FoundChart[] | null): Promise<void> {
    const { db } = this.deps
    const roots = this.deps.roots()
    const inLibrary = (path: string): boolean => roots.some((root) => isUnder(path, root))
    const unparsed = new Map((failed ?? []).map((chart) => [chart.path, chart]))

    let changed = false
    if (failed !== null) {
      const covered = new Set(catalogPaths(db).filter(inLibrary))
      for (const path of unparsed.keys()) covered.add(path)
      changed = pruneHealth(db, covered) > 0
      if (changed) this.findingsWritten += 1
    }

    // A chart the scan could not parse keeps whatever row an earlier scan left it, and that
    // row's stamp describes files that have since changed. It is judged below, from disk.
    const due = dueCharts(db).filter((chart) => inLibrary(chart.path) && !unparsed.has(chart.path))
    for (const chart of unparsed.values()) {
      let stamp: string | null = null
      try {
        stamp = contentStamp(chart)
      } catch {
        // Unreadable even to a stat. Reading it will fail too, and say why in a finding.
      }
      if (stamp === null || readingStamp(db, chart.path) !== stamp) due.push(chart)
    }

    if (due.length === 0) {
      markHealthChecked(db, this.now(), 'incremental')
      this.emit(changed)
      return
    }

    this.lastPercent = -1
    this.lastChangedAt = 0
    this.progress('incremental', 0, due.length)
    const stillListed = db.prepare('SELECT 1 FROM charts WHERE path = ?')
    const pending: ChartReading[] = []
    const flush = (): void => {
      // Quitting cancels this check and closes the catalog in the same turn. The charts in the
      // open batch are then simply due again at the next launch.
      if (pending.length === 0 || !db.open) return
      // A chart can leave the catalog while this check is reading it: the trigger has already
      // taken its entries, and writing them back would leave a report about a chart that is not
      // in the library until something pruned it. One the scan could not parse never had a row,
      // so the test does not apply to it.
      const batch = pending
        .splice(0)
        .filter((reading) => unparsed.has(reading.path) || stillListed.get(reading.path))
      this.store(batch)
      this.emitStored()
    }
    try {
      await readIssues(due, {
        concurrency: BACKGROUND_CONCURRENCY,
        yieldBetweenCharts: true,
        onReading: (reading) => {
          pending.push(reading)
          if (pending.length >= WRITE_BATCH) flush()
        },
        onProgress: (done, total) => this.progress('incremental', done, total)
      })
      flush()
      markHealthChecked(db, this.now(), 'incremental')
    } catch (err) {
      // Stopped, by a cancel or by a full check taking over. What was read is still true of each
      // chart it was read from, so it is kept; what is not recorded is that a check finished.
      flush()
      if (!(err instanceof IssueScanCanceled)) throw err
    } finally {
      this.running = null
      if (db.open) this.emit(true)
    }
  }
}
