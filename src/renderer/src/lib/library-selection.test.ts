import { describe, expect, it, vi } from 'vitest'
import { ChartRecordSchema, type CatalogFilter, type ChartRecord } from '../../../shared/schemas'
import {
  NO_SELECTION,
  WALK_PAGE,
  fetchEveryMatch,
  isSelected,
  resolveSelection,
  rowsBetween,
  selectEverything,
  selectedCount,
  setSelected
} from './library-selection'

const chart = (i: number): ChartRecord =>
  ChartRecordSchema.parse({
    path: `/library/chart-${i}`,
    chartType: 'folder',
    folderHash: String(i),
    modifiedTime: 0,
    name: `Chart ${i}`
  })

const charts = (count: number): ChartRecord[] => Array.from({ length: count }, (_, i) => chart(i))

/** A catalog that pages, which is the only kind worth walking. */
function catalog(rows: ChartRecord[]): {
  query: (f: Partial<CatalogFilter>) => Promise<ChartRecord[]>
  asked: Partial<CatalogFilter>[]
} {
  const asked: Partial<CatalogFilter>[] = []
  return {
    asked,
    query: (f) => {
      asked.push(f)
      const offset = f.offset ?? 0
      return Promise.resolve(rows.slice(offset, offset + (f.limit ?? 100)))
    }
  }
}

describe('ticking rows', () => {
  it('starts with nothing selected', () => {
    expect(selectedCount(NO_SELECTION, 1204)).toBe(0)
    expect(isSelected(NO_SELECTION, '/library/chart-0')).toBe(false)
  })

  it('holds the charts ticked by hand, and gives them up when unticked', () => {
    const two = setSelected(NO_SELECTION, [chart(1), chart(3)], true)
    expect(selectedCount(two, 1204)).toBe(2)
    expect(isSelected(two, chart(1).path)).toBe(true)
    expect(isSelected(two, chart(2).path)).toBe(false)

    const one = setSelected(two, [chart(1)], false)
    expect(selectedCount(one, 1204)).toBe(1)
    expect(isSelected(one, chart(1).path)).toBe(false)
  })

  it('never changes the value it was given', () => {
    const before = setSelected(NO_SELECTION, [chart(1)], true)
    setSelected(before, [chart(2)], true)
    expect(selectedCount(before, 10)).toBe(1)
    expect(selectedCount(NO_SELECTION, 10)).toBe(0)
  })

  it('ticking a chart twice counts it once', () => {
    const once = setSelected(NO_SELECTION, [chart(1)], true)
    expect(selectedCount(setSelected(once, [chart(1)], true), 10)).toBe(1)
  })
})

describe('a range', () => {
  const rows = charts(10)

  it('includes both ends', () => {
    expect(rowsBetween(rows, 2, 5).map((c) => c.path)).toEqual(rows.slice(2, 6).map((c) => c.path))
  })

  it('reads the same upward as downward', () => {
    expect(rowsBetween(rows, 5, 2)).toEqual(rowsBetween(rows, 2, 5))
  })

  it('stops at the rows that are loaded', () => {
    expect(rowsBetween(rows, 7, 40)).toHaveLength(3)
    expect(rowsBetween(rows, -3, 1)).toHaveLength(2)
  })
})

/**
 * The rule the whole selection exists for.
 *
 * "All" is every chart the view matches. The view has a page of them and a count of the rest,
 * so the count comes from the total and the charts come from the catalog, never from the page.
 */
describe('everything the view matches', () => {
  it('counts the view, not the rows that happen to be loaded', () => {
    // 1,204 match and nothing here knows or cares how many of them are on screen.
    expect(selectedCount(selectEverything(), 1204)).toBe(1204)
  })

  it('selects a chart it has never seen', () => {
    expect(isSelected(selectEverything(), '/library/somewhere-on-page-nine')).toBe(true)
  })

  it('takes unticked rows out of the count and out of the selection', () => {
    const most = setSelected(selectEverything(), [chart(4), chart(9)], false)
    expect(selectedCount(most, 1204)).toBe(1202)
    expect(isSelected(most, chart(4).path)).toBe(false)
    expect(isSelected(most, chart(5).path)).toBe(true)

    const back = setSelected(most, [chart(4)], true)
    expect(selectedCount(back, 1204)).toBe(1203)
    expect(isSelected(back, chart(4).path)).toBe(true)
  })

  it('never counts below nothing when the view shrank under it', () => {
    const most = setSelected(selectEverything(), [chart(1), chart(2), chart(3)], false)
    expect(selectedCount(most, 2)).toBe(0)
  })

  it('resolves to every match the catalog has, across as many pages as that takes', async () => {
    const rows = charts(1204)
    const { query, asked } = catalog(rows)

    const resolved = await resolveSelection(selectEverything(), () =>
      fetchEveryMatch(query, { search: '', favouritesOnly: true })
    )

    expect(resolved).toHaveLength(1204)
    expect(resolved[1203].path).toBe(rows[1203].path)
    // Three pages of five hundred, each carrying the filter it was given.
    expect(asked.map((f) => [f.offset, f.limit])).toEqual([
      [0, WALK_PAGE],
      [WALK_PAGE, WALK_PAGE],
      [2 * WALK_PAGE, WALK_PAGE]
    ])
    expect(asked.every((f) => f.favouritesOnly === true)).toBe(true)
  })

  it('leaves out what was unticked, wherever in the view it is', async () => {
    const rows = charts(1204)
    const most = setSelected(selectEverything(), [rows[3], rows[900]], false)

    const resolved = await resolveSelection(most, () => fetchEveryMatch(catalog(rows).query, {}))

    expect(resolved).toHaveLength(1202)
    expect(resolved.map((c) => c.path)).not.toContain(rows[900].path)
  })

  it('asks the catalog at the moment of the action, not when the box was ticked', async () => {
    const everyMatch = vi.fn(() => Promise.resolve(charts(3)))
    const all = selectEverything()
    expect(everyMatch).not.toHaveBeenCalled()

    await resolveSelection(all, everyMatch)
    expect(everyMatch).toHaveBeenCalledTimes(1)
  })

  it('does not ask the catalog at all for rows ticked by hand', async () => {
    const everyMatch = vi.fn(() => Promise.resolve(charts(500)))
    const two = setSelected(NO_SELECTION, [chart(1), chart(3)], true)

    const resolved = await resolveSelection(two, everyMatch)

    expect(resolved.map((c) => c.path)).toEqual([chart(1).path, chart(3).path])
    expect(everyMatch).not.toHaveBeenCalled()
  })
})

describe('walking a view', () => {
  it('stops at a short page', async () => {
    const { query, asked } = catalog(charts(WALK_PAGE + 20))
    expect(await fetchEveryMatch(query, {})).toHaveLength(WALK_PAGE + 20)
    expect(asked).toHaveLength(2)
  })

  it('asks once more after a full page, since a full page cannot say it was the last', async () => {
    const { query, asked } = catalog(charts(WALK_PAGE))
    expect(await fetchEveryMatch(query, {})).toHaveLength(WALK_PAGE)
    expect(asked).toHaveLength(2)
  })

  it('counts a chart once when the catalog moved it between two pages', async () => {
    const rows = charts(WALK_PAGE + 1)
    // The second page repeats a row of the first, as it would if a row above it had gone.
    const query = (f: Partial<CatalogFilter>): Promise<ChartRecord[]> =>
      Promise.resolve(
        f.offset === 0 ? rows.slice(0, WALK_PAGE) : [rows[WALK_PAGE - 1], rows[WALK_PAGE]]
      )
    const found = await fetchEveryMatch(query, {})
    expect(found).toHaveLength(WALK_PAGE + 1)
    expect(new Set(found.map((c) => c.path)).size).toBe(WALK_PAGE + 1)
  })

  it('ends even if the catalog never answers short', async () => {
    // A stub that ignores offset, which is every harness written before this walk existed.
    const page = charts(WALK_PAGE)
    const query = vi.fn(() => Promise.resolve(page))
    const found = await fetchEveryMatch(query, {})
    expect(found).toHaveLength(WALK_PAGE)
    expect(query.mock.calls.length).toBeLessThanOrEqual(400)
  })
})
