import { get, writable } from 'svelte/store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChartRecord, JobProgress } from '../../../../shared/schemas'
import { ChartRecordSchema } from '../../../../shared/schemas'
import { downloads } from './downloads'
import { importLandedAt } from './import'
import {
  initRecentlyAdded,
  loadRecentlyAdded,
  RECENTLY_ADDED_COUNT,
  recentlyAdded,
  recentlyAddedError,
  resetRecentlyAdded
} from './recently-added'
import { scanProgress } from './scan'

const chart = (path: string): ChartRecord =>
  ChartRecordSchema.parse({
    path,
    name: path,
    chartType: 'folder',
    folderHash: path,
    modifiedTime: 0
  })

const job = (status: JobProgress['status']): JobProgress => ({
  jobId: 'scan',
  kind: 'scan',
  phase: 'scanning',
  percent: 100,
  message: null,
  status
})

/** The bridge as this store sees it: this project runs under node, where there is no window. */
function stub(
  rows: () => Promise<unknown>,
  total: () => Promise<unknown> = () => Promise.resolve(2)
): { catalogQuery: ReturnType<typeof vi.fn>; catalogCount: ReturnType<typeof vi.fn> } {
  const bridge = { catalogQuery: vi.fn(rows), catalogCount: vi.fn(total) }
  ;(globalThis as Record<string, unknown>).window = { encore: bridge }
  return bridge
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window
  resetRecentlyAdded()
  scanProgress.set(null)
  importLandedAt.set(0)
  downloads.set([])
})

describe('the recently added store', () => {
  it('holds nothing until main answers, which is not an empty library', () => {
    expect(get(recentlyAdded)).toBeNull()
  })

  it('asks for the newest charts, sorted in SQL, and for the size of the whole catalog', async () => {
    const bridge = stub(
      () => Promise.resolve([chart('/a'), chart('/b')]),
      () => Promise.resolve(4000)
    )
    await loadRecentlyAdded()

    expect(bridge.catalogQuery).toHaveBeenCalledWith({
      search: '',
      sort: 'added',
      direction: 'desc',
      offset: 0,
      limit: RECENTLY_ADDED_COUNT
    })
    expect(bridge.catalogCount).toHaveBeenCalledWith({})
    expect(get(recentlyAdded)).toEqual({ total: 4000, charts: [chart('/a'), chart('/b')] })
    expect(get(recentlyAddedError)).toBeNull()
  })

  it('keeps no more rows than it asked for, whatever main sends', async () => {
    stub(() => Promise.resolve(['/a', '/b', '/c'].map(chart)))
    await loadRecentlyAdded(2)
    expect(get(recentlyAdded)?.charts.map((c) => c.path)).toEqual(['/a', '/b'])
  })

  it('holds an empty library as an answer: zero charts, counted', async () => {
    stub(
      () => Promise.resolve([]),
      () => Promise.resolve(0)
    )
    await loadRecentlyAdded()
    expect(get(recentlyAdded)).toEqual({ total: 0, charts: [] })
  })

  it('reports a failed read and leaves the last answer alone', async () => {
    stub(
      () => Promise.resolve([chart('/a')]),
      () => Promise.resolve(1)
    )
    await loadRecentlyAdded()
    stub(() => Promise.reject(new Error('database is locked')))
    await loadRecentlyAdded()

    expect(get(recentlyAddedError)).toBe('database is locked')
    expect(get(recentlyAdded)).toEqual({ total: 1, charts: [chart('/a')] })
  })

  it('clears the error once a read answers', async () => {
    stub(() => Promise.reject(new Error('nope')))
    await loadRecentlyAdded()
    stub(() => Promise.resolve([]))
    await loadRecentlyAdded()
    expect(get(recentlyAddedError)).toBeNull()
  })

  it('keeps the newest request and drops an older one that answers late', async () => {
    let releaseOld: (rows: unknown) => void = () => {}
    stub(() => new Promise((resolve) => (releaseOld = resolve)))
    const old = loadRecentlyAdded()
    stub(
      () => Promise.resolve([chart('/new')]),
      () => Promise.resolve(1)
    )
    await loadRecentlyAdded()

    releaseOld([chart('/old')])
    await old
    expect(get(recentlyAdded)?.charts.map((c) => c.path)).toEqual(['/new'])
  })
})

/**
 * What this store holds is handed to Home inside a store notification, and Home reads `.path`
 * and `.total` off it there. stores/duplicates.ts says what a throw in a notification costs.
 */
describe('a read answered with something that is not rows and a count', () => {
  const bad: [string, unknown, unknown][] = [
    ['nothing for the rows', undefined, 2],
    ['rows that are not a list', { rows: [] }, 2],
    ['a row that is null', [null], 2],
    ['a row with no path', [{ name: 'A', chartType: 'folder' }], 2],
    ['a count that is text', [], '2'],
    ['a count below zero', [], -1],
    ['a count that is not whole', [], 1.5],
    ['no count at all', [], undefined]
  ]
  for (const [what, rows, total] of bad) {
    it(`reports ${what} as a failed read and stores nothing`, async () => {
      stub(
        () => Promise.resolve(rows),
        () => Promise.resolve(total)
      )
      await loadRecentlyAdded()

      expect(get(recentlyAdded)).toBeNull()
      expect(get(recentlyAddedError)).toMatch(/invalid answer/)

      // One throw inside a notification stops every store in the renderer, this one included.
      const canary = writable(0)
      let heard = 0
      const stopCanary = canary.subscribe((v) => (heard = v))
      canary.set(7)
      stopCanary()
      expect(heard).toBe(7)
    })
  }
})

describe('keeping the list in step while a page is open', () => {
  it('reads once on start and not again for the values the stores already hold', async () => {
    const bridge = stub(() => Promise.resolve([]))
    const stop = initRecentlyAdded()
    await settle()
    stop()
    expect(bridge.catalogQuery).toHaveBeenCalledTimes(1)
  })

  it('reads again when a scan finishes or is cancelled, and not while one runs', async () => {
    const bridge = stub(() => Promise.resolve([]))
    const stop = initRecentlyAdded()
    await settle()

    scanProgress.set(job('running'))
    await settle()
    expect(bridge.catalogQuery).toHaveBeenCalledTimes(1)

    scanProgress.set(job('done'))
    await settle()
    expect(bridge.catalogQuery).toHaveBeenCalledTimes(2)

    scanProgress.set(job('running'))
    scanProgress.set(job('canceled'))
    await settle()
    expect(bridge.catalogQuery).toHaveBeenCalledTimes(3)
    stop()
  })

  it('reads again when an import lands a chart', async () => {
    const bridge = stub(() => Promise.resolve([]))
    const stop = initRecentlyAdded()
    await settle()
    importLandedAt.set(123)
    await settle()
    expect(bridge.catalogQuery).toHaveBeenCalledTimes(2)
    stop()
  })

  it('reads again when one more download is done, and not for progress on one', async () => {
    const item = (status: string): never => ({ md5: 'a', status }) as never
    const bridge = stub(() => Promise.resolve([]))
    const stop = initRecentlyAdded()
    await settle()

    downloads.set([item('downloading')])
    await settle()
    expect(bridge.catalogQuery).toHaveBeenCalledTimes(1)

    downloads.set([item('done')])
    await settle()
    expect(bridge.catalogQuery).toHaveBeenCalledTimes(2)

    // Clearing finished downloads lowers the count, and a lower count is not a new chart.
    downloads.set([])
    await settle()
    expect(bridge.catalogQuery).toHaveBeenCalledTimes(2)
    stop()
  })

  it('stops listening when the caller leaves', async () => {
    const bridge = stub(() => Promise.resolve([]))
    const stop = initRecentlyAdded()
    await settle()
    stop()

    scanProgress.set(job('done'))
    importLandedAt.set(5)
    await settle()
    expect(bridge.catalogQuery).toHaveBeenCalledTimes(1)
  })
})
