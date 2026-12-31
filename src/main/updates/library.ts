import type {
  ChartVerdict,
  LocalChartIdentity,
  RemoteChart,
  UpdateLibraryStatus,
  UpdateRunOutcome,
  UpdateRunProgress
} from '../../shared/updates'
import type { CatalogDb } from '../catalog/db'
import {
  RateLimitedError,
  searchAdvancedPage,
  type AdvancedFilters,
  type AdvancedPage
} from './client'
import {
  expireVerdicts,
  ignoredCount,
  localCharts,
  outdatedCount,
  readRunRecord,
  recordAutoStart,
  recordDeltaWatermark,
  recordRunEnd,
  storedVerdicts,
  writeVerdicts,
  type StoredVerdict
} from './library-store'
import { classifyChart, isCheckable } from './match'

/**
 * Checking a whole library against Chorus without asking about every chart every time.
 *
 * The service allows 50 requests a minute, so the question that matters is how few requests a
 * truthful answer can be had for. Three things it can answer in bulk decide the design; each was
 * confirmed against the live service (see `AdvancedFilters` in client.ts) and none is assumed.
 *
 * **1. What changed, for everybody, in one page.** `modifiedAfter` lists the uploads modified
 * since a time, and a day of the whole index is under a hundred of them. So the daily question
 * is not "has any of my 4,000 charts changed" but "what changed on Chorus, and is any of it
 * mine", and it costs the same two or three requests for a library of any size. A local chart
 * with a same-chart upload among them under other notes is then asked about on its own.
 *
 * **2. A whole charter in one page.** An exact `charter` filter lists everything that charter
 * has on Chorus, a hundred to a page. Most charters have fewer, so every chart a library holds
 * by one of them is settled by one request.
 *
 * **3. One chart, exactly.** `charter` and `name` together, both exact, list every upload of one
 * chart in a few kilobytes. That is the fallback for a charter too prolific to page (the largest
 * probed had 2,628 uploads, 27 pages) and it is never worse than one request a chart.
 *
 * The verdict itself is `classifyChart`, unchanged: the same rule the chart page uses, given a
 * pool that is now complete for the chart in question, where the free-text search it was
 * written against could only ever be a sample.
 *
 * ## What a run does
 *
 * 1. **The delta**, when there is a baseline to be a delta from: walk `modifiedAfter` from the
 *    last walk, less an overlap, and mark as due every chart it touches.
 * 2. **The sweep**: every due chart, grouped by charter, each group settled by whichever of 2
 *    and 3 above costs fewer requests. A chart is due when it has no verdict about the notes it
 *    holds now, when the delta touched it, when its offer is over a week old, or when any other
 *    verdict is over a month old.
 *
 * Every verdict is stored as it is reached, so a run that is stopped, by the user, by its
 * budget, by the rate limit or by quitting, has lost nothing: the charts it did not reach are
 * still due and the next run starts with them.
 *
 * ## What it costs
 *
 * The daily run of a library that has been checked before is the delta, 2 or 3 requests, plus
 * one for each chart the delta touched and each offer that has aged. That does not grow with
 * the library.
 *
 * The first run, and the monthly re-asking, is the sweep. Its floor is one request per charter
 * and its ceiling is one per chart plus one per charter with several. Where a real library falls
 * between those depends on how many of its charters fit in one page, which has not been
 * measured: it would take the user's own catalog or a sample of the index too large to take
 * politely. An automatic run spends at most `AUTO_REQUEST_BUDGET` requests and leaves the rest
 * for the next day; a run the user asks for has no budget and goes on until it is done.
 *
 * ## What it can miss
 *
 * The delta sees an upload by its Drive modification time, and that is the file's time, not the
 * moment Chorus indexed it. A revision uploaded today from a file last saved a year ago is
 * outside every recent window. The overlap covers a short lag and nothing covers a long one
 * except the sweep coming round again, which is why verdicts age at all. An upload withdrawn
 * with nothing put in its place is the same: the index loses a row and no list of changes
 * mentions it.
 *
 * Neither produces a wrong "outdated". Both delay a right one by up to a month.
 */

/**
 * The least time between two requests. The same figure the chart page's check uses, for the same
 * reason: the measured ceiling is 50 a minute, and 1.4 s leaves about 43, so a sweep running
 * beside an Explore search the user is typing does not push the pair over the line.
 */
const REQUEST_INTERVAL_MS = 1400

/**
 * Requests left in the window at which the check stops and waits for it to reset.
 *
 * The pacing above assumes the check is alone, and it is not: Explore, the chart page and the
 * newest-charts list all spend the same 50. So the check reads how many the service says are
 * left and steps aside while there are still enough for a person to search with.
 */
const RESERVE_REQUESTS = 10

/** The most an automatic run spends. About seven minutes of pacing, once a day. */
export const AUTO_REQUEST_BUDGET = 300

/** An automatic run starts no sooner than this after the last one started. */
export const AUTO_INTERVAL_MS = 24 * 60 * 60 * 1000

/** How old a `current` or `unknown` verdict gets before the chart is asked about again. */
export const VERDICT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

/**
 * How old an offer gets before it is confirmed again. Shorter than the rest because it is the
 * one verdict a screen invites the user to act on, and there are few of them: one chart of the
 * 219 in the library this was first measured on.
 */
export const OFFER_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

/**
 * How far before the last walk the next one starts.
 *
 * It covers the gap between a file being modified and Chorus listing it. The one upload whose
 * lag could be read off a probe was listed within 33 minutes of its modification time; two days
 * is that with a wide margin, and at about 75 uploads a day it keeps the walk to two or three
 * pages. It rests on that one observation and on reasoning, not on a measured distribution.
 */
const DELTA_OVERLAP_MS = 2 * 24 * 60 * 60 * 1000

/**
 * The longest walk worth making. Thirty pages is about forty days of the index, which is longer
 * than a verdict lives anyway: past that the stored answers are expired and the sweep asks.
 */
const DELTA_MAX_PAGES = 30

/** Rows to a page. What client.ts asks for, restated because the paging arithmetic needs it. */
const PAGE_SIZE = 100

/** Pages asked for one chart before its pool is called incomplete. One is nearly always all. */
const CHART_MAX_PAGES = 2

/** How many times in a row a 429 is waited out before the run gives up until tomorrow. */
const MAX_RATE_LIMIT_WAITS = 3

/** The longest single wait a header can ask for. Anything longer ends the run instead. */
const MAX_WAIT_MS = 2 * 60 * 1000

/** Failures in a row, other than a 429, after which the run stops. */
const MAX_FAILURES = 5

/** The least time between two status events while a run is going. */
const STATUS_INTERVAL_MS = 500

export interface LibraryUpdateCheckDeps {
  db: CatalogDb
  /** Every change to the run or to what is stored, for `ev:updates-library`. */
  onStatus: (status: UpdateLibraryStatus) => void
  /** Injected so the suite never reaches the network; production passes global fetch. */
  fetchFn?: typeof fetch
  now?: () => number
  /** Injected so the suite never sleeps. Must reject with an AbortError when the signal fires. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

/** A run ending early, for a reason that is an outcome and not a fault. */
class RunStopped extends Error {
  constructor(public readonly outcome: Exclude<UpdateRunOutcome, 'complete'>) {
    super(`Update check stopped: ${outcome}`)
    this.name = 'RunStopped'
  }
}

const isAbort = (err: unknown): boolean => err instanceof DOMException && err.name === 'AbortError'

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new DOMException('Aborted', 'AbortError'))
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * The spelling a group of charts shares, for the one request that asks about all of them.
 *
 * Trimmed and lower-cased and nothing more. The service's exact match ignores case, which was
 * measured; whether it also ignores a run of spaces was not, so two spellings that differ that
 * way are two groups and each is asked about under its own.
 */
const spelling = (value: string | null): string => (value ?? '').trim().toLowerCase()

export class LibraryUpdateCheck {
  private run: Promise<UpdateLibraryStatus> | null = null
  private controller: AbortController | null = null
  private progress: UpdateRunProgress | null = null
  /** Null for a run the user asked for. */
  private budget: number | null = null
  private lastRequestAt = 0
  private notBefore = 0
  private rateLimitWaits = 0
  private failures = 0
  private lastStatusAt = 0

  constructor(private readonly deps: LibraryUpdateCheckDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  /** Requests sent so far this run. */
  private get requests(): number {
    return this.progress?.requests ?? 0
  }

  /** Move the running run's progress on. Outside a run there is nothing to move. */
  private advance(patch: Partial<UpdateRunProgress>): void {
    if (this.progress !== null) this.progress = { ...this.progress, ...patch }
  }

  /** Where things stand, counted from the catalog. Costs no request. */
  status(): UpdateLibraryStatus {
    const { db } = this.deps
    const now = this.now()
    const record = readRunRecord(db)
    const stored = storedVerdicts(db)
    let checkable = 0
    let checked = 0
    let due = 0
    for (const chart of localCharts(db)) {
      if (!isCheckable(chart)) continue
      checkable += 1
      const verdict = currentVerdict(stored, chart)
      if (verdict !== null) checked += 1
      if (verdict === null || isAged(verdict, now)) due += 1
    }
    const nextAutoAt = record.lastAutoAt === null ? null : record.lastAutoAt + AUTO_INTERVAL_MS
    return {
      lastRunAt: record.lastRunAt,
      lastOutcome: record.lastOutcome,
      lastCompleteAt: record.lastCompleteAt,
      checkable,
      checked,
      outdated: outdatedCount(db),
      ignored: ignoredCount(db),
      due,
      running: this.progress,
      nextAutoAt: nextAutoAt !== null && nextAutoAt > now ? nextAutoAt : null
    }
  }

  /** Whether the once-a-day rule lets an automatic run start now. */
  autoDue(): boolean {
    const { lastAutoAt } = readRunRecord(this.deps.db)
    return lastAutoAt === null || this.now() - lastAutoAt >= AUTO_INTERVAL_MS
  }

  /**
   * Run the check and resolve with where it left things. Never rejects: a run that was stopped,
   * ran out of budget or was refused by the service is a status to draw, and its outcome is in
   * it.
   *
   * `auto` is the run nobody asked for. It is refused, by resolving at once, when one has
   * started in the last day, and it spends at most `AUTO_REQUEST_BUDGET` requests. A run the
   * user asked for has neither limit. Asked for while an automatic one is going, it joins that
   * run and lifts its budget, so the user gets the whole answer from the run already in flight
   * and not a second one racing it.
   *
   * `full` asks about every chart again whatever is stored. It is ignored by a call that joins
   * a run in flight.
   */
  check(options: { auto: boolean; full?: boolean }): Promise<UpdateLibraryStatus> {
    if (this.run !== null) {
      if (!options.auto) this.budget = null
      return this.run
    }
    if (options.auto && !this.autoDue()) return Promise.resolve(this.status())
    const run = this.start(options.auto, options.full === true)
    this.run = run
    const clear = (): void => {
      if (this.run === run) this.run = null
    }
    void run.then(clear, clear)
    return run
  }

  /** Stop the running check. A no-op when there is none. What it had stored stays stored. */
  cancel(): void {
    this.controller?.abort()
  }

  private emit(force = false): void {
    const now = Date.now()
    if (!force && now - this.lastStatusAt < STATUS_INTERVAL_MS) return
    this.lastStatusAt = now
    this.deps.onStatus(this.status())
  }

  private async start(auto: boolean, full: boolean): Promise<UpdateLibraryStatus> {
    const { db } = this.deps
    const controller = new AbortController()
    this.controller = controller
    this.budget = auto ? AUTO_REQUEST_BUDGET : null
    this.rateLimitWaits = 0
    this.failures = 0
    this.progress = {
      phase: 'sweep',
      requests: 0,
      chartsDone: 0,
      chartsTotal: 0,
      waitingUntil: null
    }
    // At the start, not the end. The rule is "never more than once a day unless asked", and a
    // run that was cut short by a quit would otherwise leave no mark and start again at every
    // launch, which on a large library is the hammering the rule exists to prevent.
    if (auto) recordAutoStart(db, this.now())
    let outcome: UpdateRunOutcome = 'complete'
    try {
      await this.execute(full, controller.signal)
    } catch (err) {
      if (err instanceof RunStopped) outcome = err.outcome
      else if (isAbort(err)) outcome = 'canceled'
      else {
        outcome = 'failed'
        console.error('Library update check failed:', err)
      }
    }
    this.controller = null
    this.progress = null
    // Quitting cancels the run and closes the catalog in the same turn, so a run unwinding from
    // that cancel arrives here with nowhere to write. Its verdicts were stored as they were
    // reached; all that is lost is the note that a run ended, and the next launch does not
    // need it.
    if (!db.open) return closedStatus(outcome)
    recordRunEnd(db, this.now(), outcome)
    this.emit(true)
    return this.status()
  }

  private async execute(full: boolean, signal: AbortSignal): Promise<void> {
    const { db } = this.deps
    const startedAt = this.now()
    const charts = localCharts(db).filter(isCheckable)
    const record = readRunRecord(db)
    let stored = storedVerdicts(db)
    const touched = new Set<string>()

    // The delta needs a baseline to be a delta from: with no verdicts there is nothing it could
    // mark that is not already due, and a full run is about to ask about everything anyway.
    const hasBaseline = charts.some((chart) => currentVerdict(stored, chart) !== null)
    if (!full && hasBaseline && record.deltaWatermark !== null) {
      this.advance({ phase: 'delta' })
      this.emit(true)
      const pool = await this.walkChanges(record.deltaWatermark - DELTA_OVERLAP_MS, signal)
      if (pool === null) {
        // Away too long to walk. Every stored answer may have been overtaken, so all of them
        // are made due, and in the rows, where a run that is cut short cannot forget it.
        expireVerdicts(db)
        stored = storedVerdicts(db)
      } else {
        for (const chart of charts) {
          const verdict = currentVerdict(stored, chart)
          // An offer is confirmed on its own schedule, and a chart with no verdict is due
          // already. For the rest, a same-chart upload under other notes among the changes is
          // exactly what would turn `current` into `alternate`, or `unknown` into either.
          if (verdict === null || verdict.verdict === 'alternate') continue
          if (classifyChart(chart, pool).kind === 'alternate') touched.add(chart.path)
        }
        // In the rows as well as in memory, for the same reason: the watermark is about to
        // move past these changes, and a run cut short before it reached these charts must
        // leave them due for the next one.
        expireVerdicts(db, [...touched])
        stored = storedVerdicts(db)
      }
    }
    // Moved whether or not the walk happened: a run with no baseline asks about everything, and
    // an answer reached today already reflects whatever changed before today.
    recordDeltaWatermark(db, startedAt)

    const isDue = (chart: LocalChartIdentity): boolean => {
      const verdict = currentVerdict(stored, chart)
      return full || verdict === null || touched.has(chart.path) || isAged(verdict, startedAt)
    }
    const due = charts.filter(isDue)
    this.advance({ phase: 'sweep', chartsTotal: due.length })
    this.emit(true)
    if (due.length === 0) return

    // Every chart by a charter, due or not: a request that lists the charter settles all of
    // them, and taking the free answers resets their age so the next sweep has less to do.
    const byCharter = new Map<string, LocalChartIdentity[]>()
    for (const chart of charts) {
      const key = spelling(chart.charter)
      const group = byCharter.get(key)
      if (group === undefined) byCharter.set(key, [chart])
      else group.push(chart)
    }
    const dueByCharter = new Map<string, LocalChartIdentity[]>()
    for (const chart of due) {
      const key = spelling(chart.charter)
      const group = dueByCharter.get(key)
      if (group === undefined) dueByCharter.set(key, [chart])
      else group.push(chart)
    }
    // What a budget is spent on first: charts the delta touched and offers that have aged, which
    // are few and are what a screen is showing, then charts never asked about, then the oldest.
    const urgency = (chart: LocalChartIdentity): number => {
      const verdict = currentVerdict(stored, chart)
      if (touched.has(chart.path) || verdict?.verdict === 'alternate') return -1
      return verdict?.checkedAt ?? 0
    }
    const groups = [...dueByCharter.entries()]
      .map(([key, group]) => ({ key, group, urgency: Math.min(...group.map(urgency)) }))
      .sort((a, b) => a.urgency - b.urgency)

    const dueLeft = new Set(due.map((chart) => chart.path))
    let done = 0
    const settle = (verdicts: ChartVerdict[]): void => {
      writeVerdicts(db, verdicts, this.now())
      for (const verdict of verdicts) if (dueLeft.delete(verdict.local.path)) done += 1
      this.advance({ chartsDone: done })
      this.emit()
    }

    for (const { key, group } of groups) {
      try {
        await this.settleCharter(group, byCharter.get(key) ?? group, settle, signal)
        this.failures = 0
      } catch (err) {
        if (err instanceof RunStopped || isAbort(err)) throw err
        // One charter's request failing must not lose the rest. Its charts stay due, which is
        // the honest state for a chart nobody could be asked about, and the next run retries.
        this.failures += 1
        if (this.failures >= MAX_FAILURES) throw new RunStopped('failed')
      }
    }
  }

  /**
   * Everything Chorus says was modified since `since`, or null when that is too much to walk.
   *
   * Null is decided off the first page, which says how many there are, so finding out costs one
   * request and not thirty.
   */
  private async walkChanges(since: number, signal: AbortSignal): Promise<RemoteChart[] | null> {
    const filters: AdvancedFilters = { modifiedAfter: new Date(since).toISOString() }
    const pool: RemoteChart[] = []
    let seen = 0
    for (let page = 1; page <= DELTA_MAX_PAGES; page++) {
      const answer = await this.request(filters, page, signal)
      if (answer.found > DELTA_MAX_PAGES * PAGE_SIZE) return null
      pool.push(...answer.rows)
      seen += answer.received
      if (answer.received === 0 || seen >= answer.found) return pool
    }
    return null
  }

  /**
   * Settle the due charts of one charter, by whichever way costs fewer requests.
   *
   * One due title is asked about by name, since a page of its charter could not cost less. More
   * than one starts with the charter's first page, which says how many uploads there are. If that
   * page is all of them, every chart the library holds by this charter is settled by it. If not,
   * the page has still proved some charts `current`, and what is left is asked about by paging
   * on or by name, whichever is fewer requests.
   *
   * Only `current` is ever concluded from part of a pool, for the reason check.ts gives: it
   * rests on a hash that is present, which no later page can contradict, while the other two
   * verdicts are statements about absence.
   */
  private async settleCharter(
    due: LocalChartIdentity[],
    all: LocalChartIdentity[],
    settle: (verdicts: ChartVerdict[]) => void,
    signal: AbortSignal
  ): Promise<void> {
    // Copies of one chart are one title, and one title is one request by name.
    if (new Set(due.map((chart) => spelling(chart.name))).size === 1) {
      await this.settleByName(due, all, settle, signal)
      return
    }
    const charter = (due[0].charter ?? '').trim()
    const first = await this.request({ charter }, 1, signal)
    const pool = [...first.rows]
    if (first.received === 0 || first.received >= first.found) {
      settle(all.map((chart) => classifyChart(chart, pool)))
      return
    }
    // Stored as each page arrives, so a run stopped partway keeps what the pages proved.
    const proven = new Set<string>()
    const settleProven = (): void => {
      const fresh = all.filter(
        (chart) => !proven.has(chart.path) && classifyChart(chart, pool).kind === 'current'
      )
      for (const chart of fresh) proven.add(chart.path)
      settle(fresh.map((chart) => ({ kind: 'current', local: chart })))
    }
    settleProven()
    const left = due.filter((chart) => !proven.has(chart.path))
    if (left.length === 0) return

    const pagesLeft = Math.ceil(first.found / PAGE_SIZE) - 1
    const namesLeft = new Set(left.map((chart) => spelling(chart.name))).size
    const affordable = this.budget === null || this.budget - this.requests >= pagesLeft
    if (pagesLeft <= namesLeft && affordable) {
      let seen = first.received
      for (let page = 2; seen < first.found; page++) {
        const answer = await this.request({ charter }, page, signal)
        if (answer.received === 0) break
        pool.push(...answer.rows)
        seen += answer.received
        settleProven()
      }
      // Only a walk that reached the end may speak about absence.
      if (seen >= first.found) settle(all.map((chart) => classifyChart(chart, pool)))
      return
    }
    await this.settleByName(left, all, settle, signal)
  }

  /**
   * Ask about charts one title at a time: every upload by this charter under this title.
   *
   * One request settles every copy the library holds of that chart, which is why `all` is
   * consulted: two copies of one chart are one question.
   */
  private async settleByName(
    due: LocalChartIdentity[],
    all: LocalChartIdentity[],
    settle: (verdicts: ChartVerdict[]) => void,
    signal: AbortSignal
  ): Promise<void> {
    const asked = new Set<string>()
    for (const chart of due) {
      const key = spelling(chart.name)
      if (asked.has(key)) continue
      asked.add(key)
      const filters = { charter: (chart.charter ?? '').trim(), name: (chart.name ?? '').trim() }
      const pool: RemoteChart[] = []
      let seen = 0
      let complete = false
      for (let page = 1; page <= CHART_MAX_PAGES && !complete; page++) {
        const answer = await this.request(filters, page, signal)
        pool.push(...answer.rows)
        seen += answer.received
        complete = answer.received === 0 || seen >= answer.found
      }
      settle(
        all
          .filter((other) => spelling(other.name) === key)
          .map((other) => classifyChart(other, pool))
          // A pool that was cut short proves `current` and nothing else. A chart it does not
          // settle is left due and asked about again, which is better than a guess stored for
          // a month.
          .filter((verdict) => complete || verdict.kind === 'current')
      )
    }
  }

  /**
   * One request, paced, counted against the budget, and waited for when the service says wait.
   *
   * Throws `RunStopped` when the run should end and an AbortError when it was cancelled. Any
   * other failure is thrown as it is, for the caller to count.
   */
  private async request(
    filters: AdvancedFilters,
    page: number,
    signal: AbortSignal
  ): Promise<AdvancedPage> {
    const sleep = this.deps.sleep ?? defaultSleep
    for (;;) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
      if (this.budget !== null && this.requests >= this.budget) throw new RunStopped('budget')
      const wait = Math.max(this.lastRequestAt + REQUEST_INTERVAL_MS, this.notBefore) - this.now()
      if (wait > MAX_WAIT_MS) throw new RunStopped('rate-limited')
      if (wait > 0) {
        // Only a wait the rate limit asked for is worth telling a screen about; the ordinary
        // gap between two requests is not a state anybody needs to see.
        if (wait > REQUEST_INTERVAL_MS) {
          this.advance({ waitingUntil: this.now() + wait })
          this.emit(true)
        }
        await sleep(wait, signal)
        this.advance({ waitingUntil: null })
      }
      this.lastRequestAt = this.now()
      this.advance({ requests: this.requests + 1 })
      try {
        const answer = await searchAdvancedPage(filters, page, this.deps.fetchFn ?? fetch, {
          signal,
          now: () => this.now()
        })
        this.rateLimitWaits = 0
        if (answer.rateLimit !== null && answer.rateLimit.remaining <= RESERVE_REQUESTS) {
          this.notBefore = answer.rateLimit.resetAt
        }
        return answer
      } catch (err) {
        if (!(err instanceof RateLimitedError)) throw err
        this.rateLimitWaits += 1
        if (this.rateLimitWaits > MAX_RATE_LIMIT_WAITS) throw new RunStopped('rate-limited')
        // A minute when no header said: the window is a minute long, so it has reset by then.
        this.notBefore = err.retryAt ?? this.now() + 60_000
      }
    }
  }
}

/** What a run reports when the catalog was closed under it: its outcome, and no counts. */
function closedStatus(outcome: UpdateRunOutcome): UpdateLibraryStatus {
  return {
    lastRunAt: null,
    lastOutcome: outcome,
    lastCompleteAt: null,
    checkable: 0,
    checked: 0,
    outdated: 0,
    ignored: 0,
    due: 0,
    running: null,
    nextAutoAt: null
  }
}

/** The stored verdict for a chart, if it is about the notes the chart holds now. */
function currentVerdict(
  stored: ReadonlyMap<string, StoredVerdict>,
  chart: LocalChartIdentity
): StoredVerdict | null {
  const verdict = stored.get(chart.path)
  return verdict !== undefined && verdict.chartHash === chart.chartHash ? verdict : null
}

/** Whether a verdict is old enough for its chart to be asked about again. */
function isAged(verdict: StoredVerdict, now: number): boolean {
  const limit = verdict.verdict === 'alternate' ? OFFER_MAX_AGE_MS : VERDICT_MAX_AGE_MS
  return now - verdict.checkedAt >= limit
}
