import type { CatalogFilter, ChartRecord } from '../../../shared/schemas'

/**
 * Which charts in the Library are ticked.
 *
 * The list is paged and filtered in SQL, so "everything matching this view" is a query and not
 * a list of rows: at any moment the view holds the first hundred of what may be twelve thousand.
 * A selection that was only ever a set of ticked rows could not say "all of them" without
 * meaning "the hundred you have scrolled past", which is the wrong hundred, and the one action
 * that takes charts away is the one that would act on it.
 *
 * So there are two shapes, and `all` says which one this is:
 *
 * - `all: false` is the charts ticked one at a time, held as records in `picked`. The records
 *   and not just their paths, because an action needs the chart and the row may no longer be
 *   among the pages on screen once the sort has changed.
 * - `all: true` is every chart the current view matches, loaded or not, less the ones unticked
 *   afterwards in `excluded`. Nothing is fetched to make this true. It is resolved against the
 *   catalog at the moment an action runs, by `resolveSelection`, and the count an action
 *   confirms is the length of that resolved list rather than a number worked out on the way.
 *
 * Immutable: every change returns a new value. The view holds one of these in state and swaps
 * it, which is what lets a test ask what a press did without rendering anything.
 */
export interface Selection {
  all: boolean
  picked: ReadonlyMap<string, ChartRecord>
  excluded: ReadonlySet<string>
}

export const NO_SELECTION: Selection = { all: false, picked: new Map(), excluded: new Set() }

/** Every chart the view matches, which is what the header checkbox means. */
export function selectEverything(): Selection {
  return { all: true, picked: new Map(), excluded: new Set() }
}

export function isSelected(selection: Selection, path: string): boolean {
  return selection.all ? !selection.excluded.has(path) : selection.picked.has(path)
}

/**
 * How many charts are selected, given how many the view matches.
 *
 * `total` is the catalog's count for the current view, the same number the header prints. In
 * the `all` shape this is that count less the exclusions, and it is the count of the FILTERED
 * SET: with a hundred rows loaded out of 1,204 it answers 1,204.
 */
export function selectedCount(selection: Selection, total: number): number {
  return selection.all ? Math.max(0, total - selection.excluded.size) : selection.picked.size
}

/** Tick or untick charts, in whichever shape the selection is in. */
export function setSelected(
  selection: Selection,
  charts: readonly ChartRecord[],
  on: boolean
): Selection {
  if (selection.all) {
    const excluded = new Set(selection.excluded)
    for (const chart of charts) {
      if (on) excluded.delete(chart.path)
      else excluded.add(chart.path)
    }
    return { ...selection, excluded }
  }
  const picked = new Map(selection.picked)
  for (const chart of charts) {
    if (on) picked.set(chart.path, chart)
    else picked.delete(chart.path)
  }
  return { ...selection, picked }
}

/**
 * The rows between two positions in the loaded list, both ends included, in either order.
 *
 * What a shift-click selects. It can only ever span rows that are loaded, which is all a click
 * can reach; the charts past the last page are reached by the header checkbox and by nothing
 * else.
 */
export function rowsBetween(rows: readonly ChartRecord[], from: number, to: number): ChartRecord[] {
  const start = Math.max(0, Math.min(from, to))
  const end = Math.min(rows.length - 1, Math.max(from, to))
  return rows.slice(start, end + 1)
}

/**
 * The largest page `catalog:query` hands back, which is the schema's own cap on `limit`.
 *
 * Walking a whole view costs one round trip per this many charts, so it is as large as the
 * channel allows.
 */
export const WALK_PAGE = 500

/**
 * A stop for the walk below, far past any library and short of forever.
 *
 * A catalog that kept answering full pages, because rows were being written under the walk or
 * because a stub in a harness ignores `offset`, would otherwise never end.
 */
const WALK_MAX_PAGES = 400

/**
 * Every chart a filter matches, in the order the filter asks for, a page at a time.
 *
 * This is how "all of them" becomes charts: the same query the list runs, with its page moved
 * along until an answer comes back short. `filter` carries no page of its own; the offset and
 * limit are this function's.
 */
export async function fetchEveryMatch(
  query: (filter: Partial<CatalogFilter>) => Promise<ChartRecord[]>,
  filter: Partial<CatalogFilter>
): Promise<ChartRecord[]> {
  const found: ChartRecord[] = []
  const seen = new Set<string>()
  for (let page = 0; page < WALK_MAX_PAGES; page++) {
    const rows = await query({ ...filter, offset: page * WALK_PAGE, limit: WALK_PAGE })
    for (const row of rows) {
      // A chart the catalog moved between two pages while the walk was running would arrive
      // twice. Once is the only count an action should ever act on.
      if (seen.has(row.path)) continue
      seen.add(row.path)
      found.push(row)
    }
    if (rows.length < WALK_PAGE) break
  }
  return found
}

/**
 * The charts an action is about to act on.
 *
 * For ticked rows that is the rows. For "all of them" it is `everyMatch()`, which asks the
 * catalog now rather than trusting a count taken when the box was ticked, less whatever was
 * unticked since. The caller shows the length of this list before doing anything that cannot be
 * walked back, and then acts on this list and no other.
 */
export async function resolveSelection(
  selection: Selection,
  everyMatch: () => Promise<ChartRecord[]>
): Promise<ChartRecord[]> {
  if (!selection.all) return [...selection.picked.values()]
  const all = await everyMatch()
  return all.filter((chart) => !selection.excluded.has(chart.path))
}
