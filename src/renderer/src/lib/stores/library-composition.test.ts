import { get, writable } from 'svelte/store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LibraryComposition } from '../../../../shared/library-stats'
import type { JobProgress } from '../../../../shared/schemas'
import {
  composition,
  compositionError,
  initComposition,
  loadComposition,
  resetComposition
} from './library-composition'
import { scanProgress } from './scan'

const answer = (fields: Partial<LibraryComposition> = {}): LibraryComposition => ({
  chartCount: 1204,
  charterCount: 311,
  totalLengthMs: 280_800_000,
  chartsWithLength: 1200,
  genres: {
    top: [{ value: 'Metalcore', count: 318 }],
    otherValues: 40,
    otherCharts: 880,
    unknownCharts: 6
  },
  charters: {
    top: [{ value: 'SanicStudios', count: 142 }],
    otherValues: 310,
    otherCharts: 1062,
    unknownCharts: 0
  },
  decades: { known: [{ decade: 2010, count: 431 }], unknownCharts: 12 },
  lengths: { buckets: [{ minMs: 0, maxMs: 120_000, count: 38 }], unknownCharts: 4 },
  intensity: [
    {
      instrument: 'guitar',
      charted: 1204,
      unrated: 0,
      ratings: [{ rating: 0, count: 64 }],
      open: { from: 7, count: 34, max: 20 }
    }
  ],
  ...fields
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
function stub(reply: () => Promise<unknown>): ReturnType<typeof vi.fn> {
  const catalogComposition = vi.fn(reply)
  ;(globalThis as Record<string, unknown>).window = { encore: { catalogComposition } }
  return catalogComposition
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window
  resetComposition()
  scanProgress.set(null)
})

describe('the library composition store', () => {
  it('holds nothing until a read answers, which is not the same as an empty library', () => {
    expect(get(composition)).toBeNull()
  })

  it('holds what main answered', async () => {
    stub(() => Promise.resolve(answer()))
    await loadComposition()

    expect(get(composition)?.chartCount).toBe(1204)
    expect(get(compositionError)).toBeNull()
  })

  it('sends no top when the caller names none, so main decides the default', async () => {
    const call = stub(() => Promise.resolve(answer()))
    await loadComposition()

    expect(call).toHaveBeenCalledWith({})
  })

  it('leaves the last answer alone when a read fails, and says why', async () => {
    stub(() => Promise.resolve(answer()))
    await loadComposition()
    stub(() => Promise.reject(new Error('no ipc')))
    await loadComposition()

    expect(get(compositionError)).toBe('no ipc')
    expect(get(composition)?.chartCount).toBe(1204)
  })

  it('clears an earlier failure once a read answers', async () => {
    stub(() => Promise.reject(new Error('no ipc')))
    await loadComposition()
    stub(() => Promise.resolve(answer()))
    await loadComposition()

    expect(get(compositionError)).toBeNull()
  })
})

describe('recounting after a scan', () => {
  it('does not count the library for nobody', async () => {
    const call = stub(() => Promise.resolve(answer()))
    const stop = initComposition()
    scanProgress.set(job('done'))
    await Promise.resolve()
    stop()

    expect(call).not.toHaveBeenCalled()
  })

  it('recounts once a scan stops, with the top the screen last asked for', async () => {
    const call = stub(() => Promise.resolve(answer()))
    await loadComposition(8)
    const stop = initComposition()

    scanProgress.set(job('running'))
    expect(call).toHaveBeenCalledTimes(1)
    scanProgress.set(job('done'))
    expect(call).toHaveBeenCalledTimes(2)
    expect(call).toHaveBeenLastCalledWith({ top: 8 })
    // The same terminal status arriving twice is one scan, not two.
    scanProgress.set(job('done'))
    expect(call).toHaveBeenCalledTimes(2)
    stop()
  })

  it('recounts after a cancelled scan too, because the rows it wrote are kept', async () => {
    const call = stub(() => Promise.resolve(answer()))
    await loadComposition()
    const stop = initComposition()
    scanProgress.set(job('canceled'))
    stop()

    expect(call).toHaveBeenCalledTimes(2)
  })
})

/**
 * An answer that is not a composition.
 *
 * Whatever this store holds is handed to its subscribers inside a store notification, and a
 * screen drawing Insights reads lists off it there. svelte/store's notification queue is
 * module-global, so an exception escaping one leaves it non-empty and every `set` in the renderer
 * afterwards notifies nobody: the app keeps running and stops redrawing. The canary at the end of
 * each case is the whole point.
 */
describe('a composition read answered with something that is not one', () => {
  const badAnswers: [string, unknown][] = [
    ['nothing at all', undefined],
    ['null', null],
    ['a list', []],
    ['no genres', { ...answer(), genres: undefined }],
    ['genres with no top', { ...answer(), genres: { otherValues: 0, otherCharts: 0 } }],
    ['a top entry with no value', { ...answer(), charters: { ...answer().charters, top: [{}] } }],
    ['a count that is not a number', { ...answer(), chartCount: '1204' }],
    ['a negative count', { ...answer(), totalLengthMs: -1 }],
    ['decades that are not a list', { ...answer(), decades: { known: null, unknownCharts: 0 } }],
    ['a length bucket with no edge', { ...answer(), lengths: { buckets: [{}], unknownCharts: 0 } }],
    ['intensity that is not a list', { ...answer(), intensity: {} }],
    [
      'an intensity entry with no open bucket',
      { ...answer(), intensity: [{ ...answer().intensity[0], open: undefined }] }
    ],
    [
      'an intensity entry whose ratings are not a list',
      { ...answer(), intensity: [{ ...answer().intensity[0], ratings: 7 }] }
    ]
  ]
  for (const [what, bad] of badAnswers) {
    it(`reports ${what} as a failed read and leaves the last answer alone`, async () => {
      stub(() => Promise.resolve(answer()))
      await loadComposition()
      // A subscriber that does what a screen does: read every list. It runs inside the
      // notification, which is what makes a bad answer dangerous and not merely wrong.
      const seen: number[] = []
      const stop = composition.subscribe((c) => {
        if (c === null) return
        seen.push(
          c.genres.top.length +
            c.charters.top.length +
            c.decades.known.length +
            c.lengths.buckets.length +
            c.intensity.reduce((n, part) => n + part.ratings.length + part.open.count, 0)
        )
      })

      stub(() => Promise.resolve(bad))
      await loadComposition()

      expect(get(compositionError)).toContain('invalid answer')
      expect(get(composition)?.chartCount).toBe(1204)
      expect(seen).toHaveLength(1)
      stop()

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
