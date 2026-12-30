import type { RemoteChart } from './match'

export const ENCHOR_API = 'https://api.enchor.us'

/**
 * The largest `per_page` the API honours. 25 is what the Explore client asks for; the search
 * endpoint accepts 100 and returns it (verified live: "Asking Alexandria" returned 58 rows in one
 * response), which is the difference between one request per artist and four.
 */
const PER_PAGE = 100

/** Shape of the fields this reads off a search response. The endpoint returns far more. */
interface RawChart {
  chartId: number
  name: string | null
  artist: string | null
  charter: string | null
  chartHash: string | null
  md5: string | null
  modifiedTime?: string | null
  hasVideoBackground?: boolean
  notesData?: {
    tempoMapHash?: string | null
    noteCounts?: { count: number }[]
  } | null
}

/**
 * Map one search row, or null if it is unusable.
 *
 * A row without `chartHash` or `md5` cannot be compared or downloaded, and the API does return
 * such rows: `notesData` is null on charts it has not finished processing.
 */
function toRemoteChart(raw: RawChart): RemoteChart | null {
  if (!raw.chartHash || !raw.md5) return null
  return {
    chartId: raw.chartId,
    name: raw.name ?? '',
    artist: raw.artist ?? '',
    charter: raw.charter ?? '',
    chartHash: raw.chartHash,
    md5: raw.md5,
    modifiedTime: raw.modifiedTime ?? null,
    tempoMapHash: raw.notesData?.tempoMapHash ?? null,
    noteCount: (raw.notesData?.noteCounts ?? []).reduce((sum, n) => sum + n.count, 0),
    hasVideoBackground: raw.hasVideoBackground ?? false
  }
}

export interface SearchOpts {
  signal?: AbortSignal
  /** Pages to pull per query. Charts beyond this are simply not considered. */
  maxPages?: number
}

/**
 * Search api.enchor.us and return the rows in the shape the matcher wants.
 *
 * `fetchFn` is injected so the suite never touches the network.
 *
 * A 4xx is terminal and throws, because retrying a 429 is what turns a rate-limited sweep into
 * a stuck one, the same reasoning the renderer's Explore client documents. This deliberately
 * does NOT retry 5xx either: the caller sweeps hundreds of charts and owns the pacing, so a
 * retry here would multiply requests underneath a budget it cannot see.
 */
export async function searchCharts(
  query: string,
  fetchFn: typeof fetch,
  opts: SearchOpts = {}
): Promise<RemoteChart[]> {
  const out: RemoteChart[] = []
  const maxPages = opts.maxPages ?? 2
  // Counts rows the server sent, not rows that survived mapping. Comparing the mapped total
  // against `found` would never catch up on a query whose results include unprocessed charts,
  // and the loop would ask for every page up to maxPages every time.
  let seen = 0
  for (let page = 1; page <= maxPages; page++) {
    const response = await fetchFn(`${ENCHOR_API}/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        search: query,
        per_page: PER_PAGE,
        page,
        instrument: null,
        difficulty: null,
        drumType: null,
        drumsReviewed: true,
        sort: null,
        source: 'api'
      }),
      signal: opts.signal
    })
    if (!response.ok) {
      throw new Error(
        response.status === 429
          ? 'Chorus Encore is rate-limiting the update check. Wait a minute and try again.'
          : `Update check failed: ${response.status}`
      )
    }
    const body = (await response.json()) as { found?: number; data?: RawChart[] }
    const rows = body.data ?? []
    seen += rows.length
    for (const raw of rows) {
      const mapped = toRemoteChart(raw)
      if (mapped) out.push(mapped)
    }
    if (rows.length === 0 || seen >= (body.found ?? 0)) break
  }
  return out
}

/**
 * What a library-wide check asks `/search/advanced` to narrow by.
 *
 * Verified against the live service on 2026-12-29, six requests in all:
 *
 * - A text filter with `exact: true` compares the whole field and ignores case: `charter`
 *   "harmonix" and "Harmonix" both answered 2,628.
 * - Two exact filters combine. `charter` and `name` together answered with the one chart they
 *   name, a title with parentheses and square brackets included, in a 6 KB body.
 * - `per_page: 100` is honoured here as it is on `/search`. One such page is 812 KB before
 *   compression, because every row carries its whole `notesData`.
 * - `modifiedAfter` takes a date or a full ISO time and compares `modifiedTime`. With
 *   `sort: modifiedTime` it pages in order. It answered 91 charts for the two days before the
 *   probe and 595 for the eight before it, so a day of the whole index is one page.
 * - `hash` is NOT a way to ask "do you still serve these notes". It takes the upload's MD5 and
 *   answers 400 for a `chartHash`, and the catalog stores no MD5 of an upload.
 * - Every answer carries `x-ratelimit-limit: 50`, `x-ratelimit-remaining` and
 *   `x-ratelimit-reset` (seconds since the epoch), and the service exposes `Retry-After` and
 *   `X-Search-Backoff-Ms` to browsers, which is where a 429 says how long to wait.
 */
export interface AdvancedFilters {
  /** Whole-field match on the charter, ignoring case. */
  charter?: string
  /** Whole-field match on the title, ignoring case. */
  name?: string
  /** Only uploads whose `modifiedTime` is later than this ISO time. */
  modifiedAfter?: string
}

/** What the service said about the budget, read off a response's headers. */
export interface RateLimit {
  /** Requests left in the current window. */
  remaining: number
  /** When the window resets, in milliseconds since the epoch. */
  resetAt: number
}

export interface AdvancedPage {
  rows: RemoteChart[]
  /** How many uploads match across every page. */
  found: number
  /** Rows the server sent on this page, counted before the unusable ones were dropped. */
  received: number
  /** Null when the response carried no usable rate-limit headers. */
  rateLimit: RateLimit | null
}

/**
 * A 429. Carries when the service said to come back, when it said.
 *
 * A class of its own because the caller's answer to it is different in kind from its answer to
 * any other failure: it waits and asks the same thing again, where everything else is a chart to
 * leave for the next run.
 */
export class RateLimitedError extends Error {
  constructor(
    /** Milliseconds since the epoch, or null when no header said. */
    public readonly retryAt: number | null
  ) {
    super('Chorus Encore is rate-limiting the update check.')
    this.name = 'RateLimitedError'
  }
}

/** A header as a finite number, or null. */
function headerNumber(headers: Headers, name: string): number | null {
  const raw = headers.get(name)
  if (raw === null || raw.trim() === '') return null
  const value = Number(raw)
  return Number.isFinite(value) ? value : null
}

function readRateLimit(headers: Headers): RateLimit | null {
  const remaining = headerNumber(headers, 'x-ratelimit-remaining')
  const reset = headerNumber(headers, 'x-ratelimit-reset')
  if (remaining === null || reset === null) return null
  return { remaining, resetAt: reset * 1000 }
}

/**
 * When a 429 says to come back, from whichever header says so.
 *
 * `X-Search-Backoff-Ms` first because it is the finer of the two, then `Retry-After` in seconds
 * (an HTTP date there is not something this service has been seen to send, and is treated as
 * absent), then the window's own reset.
 */
function readRetryAt(headers: Headers, now: number): number | null {
  const backoff = headerNumber(headers, 'x-search-backoff-ms')
  if (backoff !== null && backoff >= 0) return now + backoff
  const retryAfter = headerNumber(headers, 'retry-after')
  if (retryAfter !== null && retryAfter >= 0) return now + retryAfter * 1000
  return readRateLimit(headers)?.resetAt ?? null
}

/**
 * One page of `/search/advanced`, in the shape the matcher wants, with what the service said
 * about the budget.
 *
 * One page per call and no retry, for the reason `searchCharts` gives: the caller owns the
 * pacing and the budget, and a loop in here would spend requests underneath both. Unlike that
 * function this one hands the rate-limit headers back, because a library-wide check is long
 * enough to need them: it slows down before the window is spent and not after.
 *
 * `search` is the wildcard. The endpoint ignores a term (measured, see the renderer's
 * api/enchor.ts), so sending one would put a question in the body the answer does not honour.
 */
export async function searchAdvancedPage(
  filters: AdvancedFilters,
  page: number,
  fetchFn: typeof fetch,
  opts: { signal?: AbortSignal; now?: () => number } = {}
): Promise<AdvancedPage> {
  const text = (value: string): { value: string; exact: boolean; exclude: boolean } => ({
    value,
    exact: true,
    exclude: false
  })
  const response = await fetchFn(`${ENCHOR_API}/search/advanced`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      search: '*',
      per_page: PER_PAGE,
      page,
      instrument: null,
      difficulty: null,
      drumType: null,
      drumsReviewed: true,
      // Oldest first when walking what changed, so a walk that is cut short has seen a
      // contiguous stretch of time and not a sample of it.
      sort: filters.modifiedAfter === undefined ? null : { type: 'modifiedTime', direction: 'asc' },
      source: 'api',
      ...(filters.charter === undefined ? {} : { charter: text(filters.charter) }),
      ...(filters.name === undefined ? {} : { name: text(filters.name) }),
      ...(filters.modifiedAfter === undefined ? {} : { modifiedAfter: filters.modifiedAfter })
    }),
    signal: opts.signal
  })
  if (response.status === 429) {
    throw new RateLimitedError(readRetryAt(response.headers, (opts.now ?? Date.now)()))
  }
  if (!response.ok) throw new Error(`Update check failed: ${response.status}`)
  const body = (await response.json()) as { found?: number; data?: RawChart[] }
  const raw = body.data ?? []
  const rows: RemoteChart[] = []
  for (const row of raw) {
    const mapped = toRemoteChart(row)
    if (mapped) rows.push(mapped)
  }
  return {
    rows,
    found: body.found ?? 0,
    received: raw.length,
    rateLimit: readRateLimit(response.headers)
  }
}
