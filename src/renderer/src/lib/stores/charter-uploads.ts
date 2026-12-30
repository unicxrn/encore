import { get, writable, type Writable } from 'svelte/store'
import { emptyAdvanced } from '../api/advanced'
import { searchCharts, type ChartData } from '../api/enchor'
import { encore } from './bridge'

/**
 * What Chorus Encore's newest uploads are from the charters the library holds most of.
 *
 * The budget is the design. Chorus allows 50 requests a minute and Explore needs them, so this
 * sends at most one request each time it is asked, and it is asked once per visit to Home. Each
 * request is about one charter, because the exact charter filter takes one name. The first visit
 * asks about the charter with the most charts, the next visit about the next one down, and a
 * charter that has answered is never asked about again in this launch. Nothing here runs on a
 * timer, and a library that names no charter sends nothing at all.
 */
export interface CharterUploads {
  /**
   * `idle` before anything has been asked, `loading` while the one request is out, `ready` once
   * some request has answered and `failed` when the last one did not.
   */
  status: 'idle' | 'loading' | 'ready' | 'failed'
  /** Uploads the library does not hold, newest first, from every charter that has answered. */
  charts: ChartData[]
  /** The charters that have answered, in the spelling the library uses, in the order asked. */
  charters: string[]
  /** Why the last request failed, and null when it did not. */
  error: string | null
  /** False when the ownership check itself failed, so `charts` may include charts already owned. */
  ownershipChecked: boolean
}

const EMPTY: CharterUploads = {
  status: 'idle',
  charts: [],
  charters: [],
  error: null,
  ownershipChecked: true
}

export const charterUploads: Writable<CharterUploads> = writable({ ...EMPTY })

/** Every answer this launch, by the charter's name in lower case. The session's whole cache. */
const answers = new Map<string, { charter: string; charts: ChartData[] }>()
let inFlight: Promise<void> | null = null

const keyOf = (charter: string): string => charter.trim().toLowerCase()

/**
 * Whether one search row can be drawn, queued for download and asked about by `existsByMeta`.
 *
 * Chorus does send rows short of this: a chart it has not finished processing carries nulls
 * where the names go. Such a row is left out, not passed on, because everything downstream
 * reads these five as what the type says they are and one of those readers is a subscriber
 * inside a store notification. stores/duplicates.ts says what a throw there costs.
 */
function isUsableChart(value: unknown): value is ChartData {
  if (typeof value !== 'object' || value === null) return false
  const row = value as Record<string, unknown>
  return (
    typeof row.chartId === 'number' &&
    typeof row.md5 === 'string' &&
    typeof row.name === 'string' &&
    typeof row.artist === 'string' &&
    typeof row.charter === 'string'
  )
}

/** When Chorus says the upload last changed, as a number, and 0 where it does not say. */
function uploadedAt(chart: ChartData): number {
  const at = typeof chart.modifiedTime === 'string' ? Date.parse(chart.modifiedTime) : NaN
  return Number.isNaN(at) ? 0 : at
}

/**
 * One request about one charter, and never a second.
 *
 * `searchCharts` retries a failed request three more times, which is right for a search someone
 * typed and wrong here: the budget is one request, and a Chorus that is down would be asked four
 * times on behalf of a list nobody is waiting for. The wrapper lets the first attempt out and
 * aborts the signal the moment that attempt fails, so the client's own check after its backoff
 * stops it. A 4xx never reaches that path: the client throws for one at once, with a sentence
 * worth showing, and that error is passed on as it is.
 */
async function askOnce(charter: string, fetchFn: typeof fetch): Promise<ChartData[]> {
  const stop = new AbortController()
  let failure: Error | null = null
  const once: typeof fetch = async (input, init) => {
    try {
      const response = await fetchFn(input, init)
      if (!response.ok && response.status >= 500) {
        failure = new Error(`Search failed: ${response.status}`)
        stop.abort()
      }
      return response
    } catch (err) {
      failure = err instanceof Error ? err : new Error(String(err))
      stop.abort()
      throw err
    }
  }
  const advanced = emptyAdvanced()
  advanced.text.charter = { value: charter, exact: true, exclude: false }
  try {
    const result: unknown = await searchCharts(
      { search: '*', page: 1, sort: { type: 'modifiedTime', direction: 'desc' }, advanced },
      once,
      { signal: stop.signal, retryDelayMs: 0 }
    )
    const data = (result as { data?: unknown } | null)?.data
    if (!Array.isArray(data)) throw new Error('Charter uploads: invalid answer')
    return data.filter(isUsableChart)
  } catch (err) {
    throw failure ?? err
  }
}

/**
 * Put what the session holds on the store, without the charts the library already has.
 *
 * `existsByMeta` is the app's one ownership test, the same one Explore's Hide owned reads, and
 * it is asked again on every visit because a chart downloaded from this list a minute ago is in
 * the library now. It is a local call and costs Chorus nothing. If it fails the charts are
 * shown anyway and `ownershipChecked` says the check did not happen.
 */
async function publish(status: 'ready' | 'failed', error: string | null): Promise<void> {
  const seen = new Set<number>()
  const all: ChartData[] = []
  for (const { charts } of answers.values()) {
    for (const chart of charts) {
      if (seen.has(chart.chartId)) continue
      seen.add(chart.chartId)
      all.push(chart)
    }
  }
  let free = all
  let ownershipChecked = true
  if (all.length > 0) {
    try {
      const flags: unknown = await encore().existsByMeta(
        all.map((c) => ({ name: c.name, artist: c.artist, charter: c.charter }))
      )
      if (!Array.isArray(flags) || flags.length !== all.length) {
        throw new Error('Ownership check: invalid answer')
      }
      free = all.filter((_, i) => flags[i] !== true)
    } catch {
      ownershipChecked = false
    }
  }
  charterUploads.set({
    status,
    charts: [...free].sort((a, b) => uploadedAt(b) - uploadedAt(a)),
    charters: [...answers.values()].map((a) => a.charter),
    error,
    ownershipChecked
  })
}

/**
 * Ask about the first of `charters` that has not answered yet, if there is one.
 *
 * `charters` is the library's own ranking, most charts first. One call sends at most one request
 * and a call made while one is out joins it. With every charter answered it sends nothing and
 * only re-reads which of the held charts the library has since gained. An empty list does
 * nothing at all, which is the library that names no charter.
 */
export function loadCharterUploads(
  charters: readonly string[],
  fetchFn: typeof fetch = fetch
): Promise<void> {
  if (inFlight !== null) return inFlight
  const named = charters.filter((c) => typeof c === 'string' && c.trim() !== '')
  if (named.length === 0) return Promise.resolve()
  const next = named.find((c) => !answers.has(keyOf(c)))
  const before = get(charterUploads)
  inFlight = (async () => {
    if (next === undefined) {
      await publish('ready', null)
      return
    }
    charterUploads.set({ ...before, status: 'loading', error: null })
    try {
      answers.set(keyOf(next), { charter: next.trim(), charts: await askOnce(next, fetchFn) })
      await publish('ready', null)
    } catch (err) {
      await publish('failed', err instanceof Error ? err.message : String(err))
    }
  })().finally(() => {
    inFlight = null
  })
  return inFlight
}

/** Forget the session's answers. For tests; nothing in the app calls it. */
export function resetCharterUploads(): void {
  answers.clear()
  inFlight = null
  charterUploads.set({ ...EMPTY })
}
