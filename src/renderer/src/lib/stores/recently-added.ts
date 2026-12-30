import { writable, type Writable } from 'svelte/store'
import type { ChartRecord } from '../../../../shared/schemas'
import { encore } from './bridge'
import { isCatalogRowList } from './catalog-rows'
import { downloads } from './downloads'
import { importLandedAt } from './import'
import { scanProgress } from './scan'

/** How many charts the Recently added list on Home draws. */
export const RECENTLY_ADDED_COUNT = 5

/**
 * The newest charts in the library and how many charts it holds, as main last answered.
 *
 * `total` is the whole catalog, not the length of `charts`: it is the number Home's Library tile
 * prints and the one that decides between the page and the first-run screen.
 */
export interface RecentlyAdded {
  total: number
  charts: ChartRecord[]
}

/**
 * Null until main has answered, which is not an empty library and must not be drawn as one.
 *
 * Module-scoped for the reason the duplicate report is: App destroys and recreates Home on every
 * navigation, and a component-owned copy would open each visit on nothing and fill in a moment
 * later. Held here, the last answer is on screen at once and a newer one replaces it.
 */
export const recentlyAdded: Writable<RecentlyAdded | null> = writable(null)

/** Why the last read failed, and null when it did not. A failure leaves the last answer alone. */
export const recentlyAddedError: Writable<string | null> = writable(null)

let asked = 0

/**
 * Ask the catalog for its newest charts and its size, and hold both.
 *
 * Sorted in SQL, by the date the catalog itself decided each chart arrived (see
 * `ChartRecord.addedAt`), so this is the newest of the library and not of a page of it. The
 * count rides along in the same tick because the two describe one catalog at one moment.
 *
 * Checked before it is stored, by the rule stores/duplicates.ts states. Only the newest
 * request's answer is kept: a scan ending while an import lands sends two, and the older one
 * arriving second would put a stale list under a fresh count.
 */
export async function loadRecentlyAdded(limit = RECENTLY_ADDED_COUNT): Promise<void> {
  const mine = ++asked
  try {
    const [rows, total]: [unknown, unknown] = await Promise.all([
      encore().catalogQuery({ search: '', sort: 'added', direction: 'desc', offset: 0, limit }),
      encore().catalogCount({})
    ])
    if (mine !== asked) return
    if (!isCatalogRowList(rows)) throw new Error('Recently added: invalid answer')
    if (typeof total !== 'number' || !Number.isInteger(total) || total < 0) {
      throw new Error('Library count: invalid answer')
    }
    recentlyAdded.set({ total, charts: rows.slice(0, limit) })
    recentlyAddedError.set(null)
  } catch (err) {
    if (mine !== asked) return
    recentlyAddedError.set(err instanceof Error ? err.message : String(err))
  }
}

/**
 * Read now, and again whenever the library gains or loses charts while the caller is mounted.
 *
 * Three things move the catalog under a page that is open. A scan stopping, cancelled included,
 * because a cancelled scan keeps every row it wrote. An import landing a chart. And a download
 * finishing, which is counted off the queue: the list is re-read when more entries are done
 * than were a moment ago.
 *
 * Each subscription is told the current value as it subscribes, and that first call is the
 * baseline and reads nothing: the read on the first line is the one for now.
 */
export function initRecentlyAdded(limit = RECENTLY_ADDED_COUNT): () => void {
  void loadRecentlyAdded(limit)

  let lastStatus: string | null | undefined
  const stopScan = scanProgress.subscribe((progress) => {
    const status = progress?.status ?? null
    const settled = status === 'done' || status === 'canceled'
    if (lastStatus !== undefined && settled && status !== lastStatus) void loadRecentlyAdded(limit)
    lastStatus = status
  })

  let lastLanded: number | undefined
  const stopImport = importLandedAt.subscribe((at) => {
    if (lastLanded !== undefined && at !== lastLanded) void loadRecentlyAdded(limit)
    lastLanded = at
  })

  let lastDone: number | undefined
  const stopDownloads = downloads.subscribe((items) => {
    const done = items.filter((item) => item.status === 'done').length
    if (lastDone !== undefined && done > lastDone) void loadRecentlyAdded(limit)
    lastDone = done
  })

  return () => {
    stopScan()
    stopImport()
    stopDownloads()
  }
}

/** Forget the answer. For tests; nothing in the app calls it. */
export function resetRecentlyAdded(): void {
  asked += 1
  recentlyAdded.set(null)
  recentlyAddedError.set(null)
}
