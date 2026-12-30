import {
  HEALTH_SEVERITIES,
  type HealthBreakdown,
  type HealthCodeCount,
  type HealthGroupCount,
  type HealthMark,
  type HealthMarkFinding,
  type HealthRow,
  type HealthRowsPage,
  type HealthRowsRequest,
  type HealthSummary
} from '../../shared/health'
import { fixForRow, type FixActionCode, type IssueRowLike } from '../../shared/issue-fixes'
import { explainIssue, type IssueGroupId, type IssueSeverity } from '../../shared/issue-labels'
import { deflateSync, inflateSync } from 'node:zlib'
import type { CatalogDb } from './db'
import type { ChartIssueRow } from './issues'
import type { FoundChart } from './scanner'
import { readMeta, readMetaTime, writeMeta } from './meta'

/**
 * The issue report, kept in the catalog and answered from it.
 *
 * It used to be one array in a module variable. That made three things impossible: it was gone
 * on every restart, so the health marks and the sidebar's count were blank until the user opened
 * the view and pressed Scan again; the only way to count it was to copy all of it across IPC,
 * 24,151 rows on a real library for one integer; and there was nowhere to record that a chart
 * had been read and found clean, so "how many charts are healthy" could not be said at all.
 *
 * So it is two tables, and this file is the only thing that writes them (main/catalog/db.ts has
 * the DDL and argues each column):
 *
 * - `chart_health`, one row per chart read: the stamp it was read against and four counts.
 * - `chart_issue_codes`, one row per chart, code and severity: how many.
 * - `chart_findings`, every finding on a chart as one deflated value.
 *
 * Every count a screen asks for is SQL over the first two. The findings themselves are opened
 * only to be listed, a chart at a time.
 *
 * ## What keeps it true
 *
 * A stored finding is a claim about a chart on disk, and a chart can leave, move or change. Each
 * case has one mechanism and none of them is a full re-read:
 *
 * - **Removed**, by Encore or by the user in a file manager: the catalog row goes (at once for
 *   `chart:remove`, at the next scan otherwise) and the `charts_reports_ad` trigger takes the
 *   chart's entries here in the same statement.
 * - **Moved**: to the scanner a move is a row deleted and a row inserted, so the old path's
 *   entries go by the same trigger. The new path has none, which makes it due, and the check
 *   after that scan reads it once.
 * - **Changed**, by a repair, an asset write, a metadata edit or anything outside Encore: the
 *   scanner writes the chart's new content stamp, the stored one no longer matches, and the
 *   check after that scan reads it again. A repair does not wait for that: `writeHealthReadings`
 *   stores the rows the repair's own re-scan produced, with no stamp, so the report is right the
 *   moment the repair resolves and the chart is confirmed once more by the next check.
 * - **Never indexed**: a chart the library scan cannot parse has no catalog row for a trigger to
 *   fire on. `pruneHealth` drops whatever is stored for a path that is no longer in the library.
 */

/**
 * Version of what the issue check reads off a chart, stamped on every `chart_health` row.
 *
 * Bump it when the same files would produce different findings: a scan-chart upgrade, or a
 * change to how `issues.ts` flattens what scan-chart returns. Every chart is then due, and the
 * next check reads the whole library once. It is to this report what `SCAN_VERSION` is to the
 * catalog, and like that one nothing enforces a bump.
 *
 * Not for a change to how a finding is GRADED. That is `HEALTH_GRADING_VERSION`, which re-reads
 * nothing.
 */
export const ISSUE_CHECK_VERSION = 1

/**
 * Version of the rules that grade a stored finding: its severity, its group, and whether Encore
 * has a repair for it. Those live in shared/issue-labels.ts and shared/issue-fixes.ts.
 *
 * Bump it when either changes what it says about some row. The three graded columns are pure
 * functions of text the row already holds, so `regradeIfRulesChanged` recomputes them in place
 * and no chart is opened; bumping `ISSUE_CHECK_VERSION` for the same change would re-read every
 * user's library to learn nothing new about a single file. health.test.ts pins a digest of the
 * rules beside this number, so a grading change that forgets the bump fails the suite.
 */
export const HEALTH_GRADING_VERSION = 2

const CHECKED_AT = 'health.checkedAt'
const CHECKED_KIND = 'health.checkedKind'
const GRADED_BY = 'health.gradedBy'

/** One chart as the check read it. */
export interface ChartReading {
  path: string
  /**
   * The scanner's content stamp, taken BEFORE the chart's files were read, or null.
   *
   * Before, because the stamp is what later proves the reading is still current, and the two
   * orders fail differently. Stamp first and a chart that changes mid-read is stored under the
   * older stamp, so the next check sees a mismatch and reads it again: one wasted read. Read
   * first and the same chart is stored under the newer stamp with the older findings, and
   * nothing ever looks at it again.
   *
   * Null when no stamp could be taken, or when the rows came from somewhere that took none (a
   * repair's own re-scan). A null never matches, so such a chart is always due.
   */
  stamp: string | null
  rows: ChartIssueRow[]
}

interface Grade {
  severity: IssueSeverity
  group: IssueGroupId
  fixable: FixActionCode | null
}

/** Encore's reading of one finding, by the rules both processes share. */
function grade(row: IssueRowLike, platform: string): Grade {
  const { severity, group } = explainIssue(row.code, row.description, platform)
  return { severity, group, fixable: fixForRow(row)?.actionCode ?? null }
}

/** A finding as stored: its kind, its code and scan-chart's sentence. The path is its chart's. */
type StoredFinding = [kind: ChartIssueRow['kind'], code: string, description: string]

/**
 * A chart's findings as the one value stored for it, or null for a chart with none.
 *
 * Deflated because the findings on one chart are the same few sentences with a different
 * timestamp in each, which is the best case there is for it: about a twentieth of the size.
 */
function packFindings(rows: readonly ChartIssueRow[]): Buffer | null {
  if (rows.length === 0) return null
  const stored: StoredFinding[] = rows.map((row) => [row.kind, row.code, row.description])
  return deflateSync(JSON.stringify(stored))
}

/**
 * The findings stored for a chart, as rows again.
 *
 * A value that does not inflate, or does not hold what `packFindings` writes, reads as no
 * findings. It cannot be repaired from here, and throwing would take the whole report down for
 * one chart; the chart's counts still say it has findings, and a full check rewrites it.
 */
function unpackFindings(chartPath: string, packed: Buffer | null): ChartIssueRow[] {
  if (packed === null) return []
  try {
    const stored: unknown = JSON.parse(inflateSync(packed).toString('utf8'))
    if (!Array.isArray(stored)) return []
    const rows: ChartIssueRow[] = []
    for (const entry of stored as unknown[]) {
      if (!Array.isArray(entry)) continue
      const [kind, code, description] = entry as unknown[]
      if (
        (kind === 'folder' || kind === 'metadata' || kind === 'chart') &&
        typeof code === 'string' &&
        typeof description === 'string'
      ) {
        rows.push({ chartPath, kind, code, description })
      }
    }
    return rows
  } catch {
    return []
  }
}

const rankOf = (severity: IssueSeverity): number => HEALTH_SEVERITIES.indexOf(severity)
const severityAt = (rank: number): IssueSeverity => HEALTH_SEVERITIES[rank] ?? 'quality'

interface CodeCount {
  severity: number
  code: string
  group: IssueGroupId
  findings: number
  fixable: number
}

/** A chart's findings counted the two ways they are stored: in all, and by code and severity. */
function tally(
  rows: readonly ChartIssueRow[],
  platform: string
): { counts: Record<IssueSeverity | 'fixable', number>; codes: CodeCount[] } {
  const counts = { blocking: 0, quality: 0, portability: 0, fixable: 0 }
  const codes = new Map<string, CodeCount>()
  for (const row of rows) {
    const graded = grade(row, platform)
    counts[graded.severity] += 1
    if (graded.fixable !== null) counts.fixable += 1
    const severity = rankOf(graded.severity)
    const key = `${severity}\u0000${row.code}`
    const entry = codes.get(key)
    if (entry === undefined) {
      codes.set(key, {
        severity,
        code: row.code,
        group: graded.group,
        findings: 1,
        fixable: graded.fixable === null ? 0 : 1
      })
    } else {
      entry.findings += 1
      if (graded.fixable !== null) entry.fixable += 1
    }
  }
  return { counts, codes: [...codes.values()] }
}

/**
 * Replace what is stored for each of these charts with what was just read.
 *
 * Per chart and not per report: a chart's findings are a statement about that chart alone, so
 * storing one is true whether or not the charts beside it were reached. That is what lets a
 * check that was cancelled keep the charts it finished, and a repair update one chart.
 *
 * One transaction for the batch, and within it each chart's findings are rewritten together
 * with its counts, so a reader never sees new findings under old counts.
 */
export function writeHealthReadings(
  db: CatalogDb,
  readings: readonly ChartReading[],
  options: { platform: string; now: number }
): void {
  if (readings.length === 0) return
  const setHealth = db.prepare(
    `INSERT INTO chart_health
			(path, stamp, checkVersion, checkedAt, blocking, quality, portability, fixable)
		 VALUES (@path, @stamp, @checkVersion, @checkedAt, @blocking, @quality, @portability,
			@fixable)
		 ON CONFLICT(path) DO UPDATE SET
			stamp = excluded.stamp, checkVersion = excluded.checkVersion,
			checkedAt = excluded.checkedAt, blocking = excluded.blocking,
			quality = excluded.quality, portability = excluded.portability,
			fixable = excluded.fixable
		 RETURNING id`
  )
  const dropFindings = db.prepare('DELETE FROM chart_findings WHERE chart = ?')
  const setFindings = db.prepare(
    `INSERT INTO chart_findings (chart, findings) VALUES (?, ?)
		 ON CONFLICT(chart) DO UPDATE SET findings = excluded.findings`
  )
  const dropCodes = db.prepare('DELETE FROM chart_issue_codes WHERE chart = ?')
  const addCode = db.prepare(
    `INSERT INTO chart_issue_codes (severity, code, chart, grp, findings, fixable)
		 VALUES (?, ?, ?, ?, ?, ?)`
  )
  db.transaction(() => {
    for (const reading of readings) {
      const { counts, codes } = tally(reading.rows, options.platform)
      const { id } = setHealth.get({
        path: reading.path,
        stamp: reading.stamp,
        checkVersion: ISSUE_CHECK_VERSION,
        checkedAt: options.now,
        ...counts
      }) as { id: number }
      const packed = packFindings(reading.rows)
      if (packed === null) dropFindings.run(id)
      else setFindings.run(id, packed)
      dropCodes.run(id)
      for (const entry of codes) {
        addCode.run(entry.severity, entry.code, id, entry.group, entry.findings, entry.fixable)
      }
    }
  })()
}

/** Record that a check ran to the end. A cancelled one never gets here. */
export function markHealthChecked(db: CatalogDb, now: number, kind: 'full' | 'incremental'): void {
  writeMeta(db, CHECKED_AT, String(now))
  writeMeta(db, CHECKED_KIND, kind)
}

/**
 * Drop what is stored for every path outside `keep`, and say how many charts that was.
 *
 * For the charts the trigger cannot reach: one the library scan never managed to index has no
 * catalog row, so nothing fires when it leaves the disk, and a library folder taken out of
 * Settings keeps its catalog rows while no longer being part of what the check covers. A full
 * check ends with this too, over the charts it found on disk: a path it did not come back with
 * is a chart that is not there.
 */
export function pruneHealth(db: CatalogDb, keep: ReadonlySet<string>): number {
  return dropHealthWhere(db, (path) => !keep.has(path))
}

/**
 * Drop what is stored for one chart, for a chart the user has just removed.
 *
 * The trigger does this for a chart with a catalog row. The charts Health offers to remove are
 * often the ones without: a file nothing can read is never indexed, and left to the next check
 * it would stay on the page after the press that removed it.
 */
export function dropHealth(db: CatalogDb, path: string): void {
  dropHealthWhere(db, (stored) => stored === path)
}

function dropHealthWhere(db: CatalogDb, matches: (path: string) => boolean): number {
  const stored = db.prepare('SELECT id, path FROM chart_health').all() as {
    id: number
    path: string
  }[]
  const gone = stored.filter((row) => matches(row.path))
  if (gone.length === 0) return 0
  const dropCodes = db.prepare('DELETE FROM chart_issue_codes WHERE chart = ?')
  const dropFindings = db.prepare('DELETE FROM chart_findings WHERE chart = ?')
  const dropHealth = db.prepare('DELETE FROM chart_health WHERE id = ?')
  db.transaction(() => {
    for (const { id } of gone) {
      dropCodes.run(id)
      dropFindings.run(id)
      dropHealth.run(id)
    }
  })()
  return gone.length
}

/**
 * Every chart in the catalog whose stored reading cannot vouch for it, and so is due a read.
 *
 * That is a chart with no reading, one whose reading has no stamp (a repair wrote it), one read
 * under an older `ISSUE_CHECK_VERSION`, and one whose stamp is not the one the scanner last
 * wrote. Decided in SQL, so a library where nothing is due hands back no rows at all: the work
 * is one pass over `charts` with a seek into `chart_health` for each, and no file.
 */
export function dueCharts(db: CatalogDb): FoundChart[] {
  return db
    .prepare(
      `SELECT c.path, c.chartType AS type
			FROM charts c LEFT JOIN chart_health h ON h.path = c.path
			WHERE h.id IS NULL OR h.stamp IS NULL OR h.stamp <> c.folderHash OR h.checkVersion <> ?`
    )
    .all(ISSUE_CHECK_VERSION) as FoundChart[]
}

/** Every path the catalog holds. An index-only read: `charts.path` is UNIQUE. */
export function catalogPaths(db: CatalogDb): string[] {
  return db.prepare('SELECT path FROM charts').pluck().all() as string[]
}

/**
 * The stamp one chart's stored reading can vouch for, or null when it can vouch for nothing:
 * no reading, a reading with no stamp, or one taken by an older version of the check.
 *
 * For the charts the catalog cannot speak for, which are the ones the library scan failed to
 * parse. Their stamp is taken from disk and compared with this.
 */
export function readingStamp(db: CatalogDb, path: string): string | null {
  const row = db
    .prepare('SELECT stamp FROM chart_health WHERE path = ? AND checkVersion = ?')
    .get(path, ISSUE_CHECK_VERSION) as { stamp: string | null } | undefined
  return row?.stamp ?? null
}

/**
 * Regrade every stored finding if the rules that graded it have changed, and say whether it did.
 *
 * The rules are the build's (`HEALTH_GRADING_VERSION`) and the machine's: `badVideo` is a fault
 * on Linux and a portability note elsewhere, so a catalog carried to another platform is graded
 * by rules that no longer apply. Both are in the signature.
 *
 * From the stored findings, in place. Every chart's counts and codes are worked out again from
 * the text it already holds and no chart is opened, where treating this as a reason to check
 * again would re-read the whole library. It costs one inflate a chart, once per change of rules.
 */
export function regradeIfRulesChanged(db: CatalogDb, platform: string): boolean {
  const signature = `${HEALTH_GRADING_VERSION}:${platform}`
  if (readMeta(db, GRADED_BY) === signature) return false
  const charts = db
    .prepare(
      `SELECT h.id, h.path, f.findings
			FROM chart_health h LEFT JOIN chart_findings f ON f.chart = h.id`
    )
    .all() as { id: number; path: string; findings: Buffer | null }[]
  const setCounts = db.prepare(
    `UPDATE chart_health SET blocking = @blocking, quality = @quality,
			portability = @portability, fixable = @fixable WHERE id = @id`
  )
  const addCode = db.prepare(
    `INSERT INTO chart_issue_codes (severity, code, chart, grp, findings, fixable)
		 VALUES (?, ?, ?, ?, ?, ?)`
  )
  db.transaction(() => {
    db.exec('DELETE FROM chart_issue_codes')
    for (const chart of charts) {
      const { counts, codes } = tally(unpackFindings(chart.path, chart.findings), platform)
      setCounts.run({ id: chart.id, ...counts })
      for (const entry of codes) {
        addCode.run(
          entry.severity,
          entry.code,
          chart.id,
          entry.group,
          entry.findings,
          entry.fixable
        )
      }
    }
    writeMeta(db, GRADED_BY, signature)
  })()
  return true
}

/**
 * The whole report as the rows it always was, or null when no check has ever finished.
 *
 * Null until a check has run to the end, even if some charts have been read: a first check that
 * was stopped halfway has stored what it reached, and handing that back here would put a partial
 * report on a screen that has no way to say it is partial. Once one check has finished, every
 * chart it covered has an entry, and each later change replaces one chart's entry with a newer
 * true one.
 *
 * This is the one read that opens everything, for the two callers that want everything: the
 * view that lists every finding and the CSV built from it. Nothing that draws a count should
 * come here.
 */
export function storedIssueReport(db: CatalogDb): ChartIssueRow[] | null {
  if (!hasFinishedCheck(db)) return null
  const rows: ChartIssueRow[] = []
  let after = 0
  for (;;) {
    const part = storedFindingsAfter(db, after, 500)
    for (const row of part.rows) rows.push(row)
    if (part.last === null) return rows
    after = part.last
  }
}

/** Whether any check has ever run to the end. Until one has, there is no report to hand over. */
export function hasFinishedCheck(db: CatalogDb): boolean {
  return readMetaTime(db, CHECKED_AT) !== null
}

/**
 * The findings of the next `charts` charts after chart `after`, in the order they are stored,
 * and the id to continue from, which is null once there are no more.
 *
 * A part at a time so a caller can hand the event loop a turn between parts. Opening the whole
 * report is an inflate and a parse per chart, about 0.05 ms each, measured: nothing for 219
 * charts, a quarter of a second for 5,000 and over a second for 20,000, which is too long to
 * hold the window for a list somebody asked to see.
 */
export function storedFindingsAfter(
  db: CatalogDb,
  after: number,
  charts: number
): { rows: ChartIssueRow[]; last: number | null } {
  const part = db
    .prepare(
      `SELECT f.chart, h.path, f.findings
			FROM chart_findings f JOIN chart_health h ON h.id = f.chart
			WHERE f.chart > ? ORDER BY f.chart LIMIT ?`
    )
    .all(after, charts) as { chart: number; path: string; findings: Buffer }[]
  const rows: ChartIssueRow[] = []
  for (const chart of part) {
    for (const row of unpackFindings(chart.path, chart.findings)) rows.push(row)
  }
  return { rows, last: part.length < charts ? null : part[part.length - 1].chart }
}

/**
 * The summary, less whether a check is running, which only the runner knows.
 *
 * One pass over `chart_health`, a small row per chart: 1.1 ms for 5,000 charts and 4.3 ms for
 * 20,000, measured. Cheap enough to be asked on every change by everything that draws a count.
 */
export function healthSummary(db: CatalogDb): Omit<HealthSummary, 'running'> {
  // COALESCE throughout: SUM over no rows is NULL, and a library nobody has checked is the
  // ordinary first state, not an error.
  const totals = db
    .prepare(
      `SELECT COUNT(*) AS chartsChecked,
				COALESCE(SUM(blocking + quality + portability > 0), 0) AS chartsWithFindings,
				COALESCE(SUM(blocking > 0 OR fixable > 0), 0) AS attentionCharts,
				COALESCE(SUM(blocking > 0), 0) AS blockingCharts,
				COALESCE(SUM(blocking), 0) AS blockingFindings,
				COALESCE(SUM(quality > 0), 0) AS qualityCharts,
				COALESCE(SUM(quality), 0) AS qualityFindings,
				COALESCE(SUM(portability > 0), 0) AS portabilityCharts,
				COALESCE(SUM(portability), 0) AS portabilityFindings,
				COALESCE(SUM(fixable > 0), 0) AS fixableCharts,
				COALESCE(SUM(fixable), 0) AS fixableFindings
			FROM chart_health`
    )
    .get() as Record<string, number>
  const kind = readMeta(db, CHECKED_KIND)
  const checkedAt = readMetaTime(db, CHECKED_AT)
  return {
    checkedAt,
    checkedKind: checkedAt === null ? null : kind === 'full' ? 'full' : 'incremental',
    chartsChecked: totals.chartsChecked,
    chartsWithFindings: totals.chartsWithFindings,
    brokenCharts: totals.blockingCharts,
    attentionCharts: totals.attentionCharts,
    bySeverity: {
      blocking: { charts: totals.blockingCharts, findings: totals.blockingFindings },
      quality: { charts: totals.qualityCharts, findings: totals.qualityFindings },
      portability: { charts: totals.portabilityCharts, findings: totals.portabilityFindings }
    },
    fixable: { charts: totals.fixableCharts, findings: totals.fixableFindings }
  }
}

/**
 * The findings counted by group and by code.
 *
 * Two GROUP BYs over `chart_issue_codes`, which holds about a dozen rows a chart. Measured over
 * generated reports: 10 ms for 5,000 charts and 28 ms for 20,000, against 1 ms and 4 ms for the
 * summary. That is why it is not part of the summary, which the sidebar reads on every change,
 * and why the runner keeps the answer until the findings next change.
 */
export function healthBreakdown(db: CatalogDb): HealthBreakdown {
  const byGroup = (
    db
      .prepare(
        `SELECT grp AS "group", severity, SUM(findings) AS findings,
					COUNT(DISTINCT chart) AS charts
				FROM chart_issue_codes GROUP BY grp, severity`
      )
      .all() as (Omit<HealthGroupCount, 'severity'> & { severity: number })[]
  ).map((entry) => ({ ...entry, severity: severityAt(entry.severity) }))
  // A chart has one row per code and severity, so counting rows counts charts. A code has one
  // group on a given machine, so MIN picks the only value there is.
  const byCode = (
    db
      .prepare(
        `SELECT code, severity, MIN(grp) AS "group", SUM(findings) AS findings,
					COUNT(*) AS charts, SUM(fixable) AS fixable
				FROM chart_issue_codes GROUP BY severity, code ORDER BY findings DESC, code`
      )
      .all() as (Omit<HealthCodeCount, 'severity'> & { severity: number })[]
  ).map((entry) => ({ ...entry, severity: severityAt(entry.severity) }))
  return { byGroup, byCode }
}

const placeholders = (count: number): string => new Array(count).fill('?').join(', ')

/** How many kinds of finding a mark names. Three is what a row's tooltip has room for. */
const MARK_TOP = 3

/**
 * What each of these charts carries, for one page of Library rows in one call.
 *
 * A path with nothing stored is left out of the answer, which is how a caller tells a chart
 * nobody has looked at from one that was read and found clean. No chart's findings are opened:
 * the counts are on its row and the kinds are its dozen or so rows of `chart_issue_codes`.
 */
export function healthMarks(db: CatalogDb, paths: readonly string[]): HealthMark[] {
  if (paths.length === 0) return []
  const list = placeholders(paths.length)
  const charts = db
    .prepare(
      `SELECT id, path, blocking, quality, portability, fixable FROM chart_health
			WHERE path IN (${list})`
    )
    .all(...paths) as (Omit<HealthMark, 'worst' | 'top'> & { id: number })[]
  if (charts.length === 0) return []
  const kinds = db
    .prepare(
      `SELECT chart, code, severity, findings FROM chart_issue_codes
			WHERE chart IN (${placeholders(charts.length)})
			ORDER BY chart, severity, findings DESC, code`
    )
    .all(...charts.map((chart) => chart.id)) as {
    chart: number
    code: string
    severity: number
    findings: number
  }[]
  const top = new Map<number, HealthMarkFinding[]>()
  for (const { chart, code, severity, findings } of kinds) {
    const finding = { code, severity: severityAt(severity), findings }
    const named = top.get(chart)
    if (named === undefined) top.set(chart, [finding])
    else if (named.length < MARK_TOP) named.push(finding)
  }
  return charts.map(({ id, ...chart }) => ({
    ...chart,
    worst: HEALTH_SEVERITIES.find((severity) => chart[severity] > 0) ?? null,
    top: top.get(id) ?? []
  }))
}

/**
 * One page of findings, narrowed the way the request says, with the two counts for all of it.
 *
 * In the order of `chart_issue_codes`' key: worst severity first, then code by code, then chart
 * by chart, then as the check found them. That order is what makes a page cheap. The walk below
 * reads how many matching findings each chart holds for each code, skips whole charts until the
 * offset is used up, and opens only the charts the page actually lands in, so the page a
 * thousand rows into the charting notes costs the same as the first.
 *
 * Each finding is graded here, as it is read, by the rules of this build. The counts beside it
 * come from the table and were graded when the chart was stored; `regradeIfRulesChanged` is
 * what keeps the two from ever having been graded by different rules.
 */
export function healthRows(
  db: CatalogDb,
  request: HealthRowsRequest,
  platform: string
): HealthRowsPage {
  const where: string[] = []
  const args: (string | number)[] = []
  if (request.severity !== undefined) {
    where.push('k.severity = ?')
    args.push(rankOf(request.severity))
  }
  if (request.group !== undefined) {
    where.push('k.grp = ?')
    args.push(request.group)
  }
  if (request.codes !== undefined) {
    // An empty list names no code, so it matches nothing. Leaving the clause out would turn
    // "these codes: none" into "every code".
    if (request.codes.length === 0) return { rows: [], total: 0, charts: 0 }
    where.push(`k.code IN (${placeholders(request.codes.length)})`)
    args.push(...request.codes)
  }
  if (request.path !== undefined) {
    const chart = db.prepare('SELECT id FROM chart_health WHERE path = ?').get(request.path) as
      { id: number } | undefined
    if (chart === undefined) return { rows: [], total: 0, charts: 0 }
    where.push('k.chart = ?')
    args.push(chart.id)
  }
  // How many of a row's findings the request is about: all of them, the ones with a repair, or
  // the ones without.
  const matching =
    request.fixable === undefined
      ? 'k.findings'
      : request.fixable
        ? 'k.fixable'
        : 'k.findings - k.fixable'
  where.push(`${matching} > 0`)
  // Over `chart_issue_codes` alone. Its key leads with severity and code, so the two narrowings
  // a card makes most are a range of it, and nothing here touches a chart's row or its findings.
  const from = `FROM chart_issue_codes k WHERE ${where.join(' AND ')}`
  const counts = db
    .prepare(
      `SELECT COALESCE(SUM(${matching}), 0) AS total, COUNT(DISTINCT k.chart) AS charts ${from}`
    )
    .get(...args) as { total: number; charts: number }
  if (request.limit === 0 || counts.total === 0 || request.offset >= counts.total) {
    return { rows: [], ...counts }
  }

  const walk = db
    .prepare(
      `SELECT k.chart, k.severity, k.code, ${matching} AS matching ${from}
			ORDER BY k.severity, k.code, k.chart`
    )
    .iterate(...args) as IterableIterator<{
    chart: number
    severity: number
    code: string
    matching: number
  }>
  const stored = db.prepare(
    `SELECT h.path, f.findings
		 FROM chart_health h LEFT JOIN chart_findings f ON f.chart = h.id WHERE h.id = ?`
  )
  const opened = new Map<number, (ChartIssueRow & Grade)[]>()
  const open = (chart: number): (ChartIssueRow & Grade)[] => {
    let rows = opened.get(chart)
    if (rows === undefined) {
      const found = stored.get(chart) as { path: string; findings: Buffer | null } | undefined
      rows =
        found === undefined
          ? []
          : unpackFindings(found.path, found.findings).map((row) => ({
              ...row,
              ...grade(row, platform)
            }))
      opened.set(chart, rows)
    }
    return rows
  }

  const page: (ChartIssueRow & Grade)[] = []
  let skip = request.offset
  for (const entry of walk) {
    if (skip >= entry.matching) {
      skip -= entry.matching
      continue
    }
    const severity = severityAt(entry.severity)
    const here = open(entry.chart).filter(
      (row) =>
        row.code === entry.code &&
        row.severity === severity &&
        (request.fixable === undefined || (row.fixable !== null) === request.fixable)
    )
    for (const row of here.slice(skip)) {
      page.push(row)
      if (page.length === request.limit) break
    }
    skip = 0
    if (page.length === request.limit) break
  }

  const catalogRow = db.prepare(
    'SELECT chartType, name, artist, charter, albumArtMd5 FROM charts WHERE path = ?'
  )
  const listed = new Map<string, HealthRow['chart']>()
  const chartOf = (path: string): HealthRow['chart'] => {
    let chart = listed.get(path)
    if (chart === undefined) {
      chart = (catalogRow.get(path) as HealthRow['chart'] | undefined) ?? null
      listed.set(path, chart)
    }
    return chart
  }
  return {
    rows: page.map((row) => ({ ...row, chart: chartOf(row.chartPath) })),
    ...counts
  }
}
