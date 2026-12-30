import { get, writable } from 'svelte/store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LibraryStorage } from '../../../../shared/library-stats'
import type { JobProgress } from '../../../../shared/schemas'
import { initStorage, loadStorage, storage, storageError, storageLoading } from './library-storage'
import { scanProgress } from './scan'

const figure = (fields: Partial<LibraryStorage> = {}): LibraryStorage => ({
  chartCount: 1204,
  measuredCharts: 1204,
  totalBytes: 41_200_000_000,
  videoBytes: 28_000_000_000,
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
  const catalogStorage = vi.fn(reply)
  ;(globalThis as Record<string, unknown>).window = { encore: { catalogStorage } }
  return catalogStorage
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window
  storage.set(null)
  storageError.set(null)
  scanProgress.set(null)
})

describe('the library storage store', () => {
  it('holds nothing until main answers, which is not a library of zero bytes', () => {
    expect(get(storage)).toBeNull()
  })

  it('holds what main answered', async () => {
    stub(() => Promise.resolve(figure()))
    await loadStorage()

    expect(get(storage)).toEqual(figure())
    expect(get(storageError)).toBeNull()
  })

  it('says a read is in flight for as long as it is, and not after', async () => {
    let release: (value: unknown) => void = () => {}
    stub(() => new Promise((resolve) => (release = resolve)))
    const read = loadStorage()
    expect(get(storageLoading)).toBe(true)
    release(figure())
    await read

    expect(get(storageLoading)).toBe(false)
  })

  it('stops saying so when the read fails', async () => {
    stub(() => Promise.reject(new Error('no ipc')))
    await loadStorage()

    expect(get(storageLoading)).toBe(false)
  })

  it('makes one request for two callers asking at once', async () => {
    let release: (value: unknown) => void = () => {}
    const call = stub(() => new Promise((resolve) => (release = resolve)))
    const first = loadStorage()
    const second = loadStorage()
    release(figure())
    await Promise.all([first, second])

    expect(call).toHaveBeenCalledTimes(1)
    // And is not stuck sharing a finished read: the next ask is a new request.
    stub(() => Promise.resolve(figure({ totalBytes: 1 })))
    await loadStorage()
    expect(get(storage)?.totalBytes).toBe(1)
  })

  it('reads again after a bridge that threw before it could be asked', async () => {
    // No channel at all, so the call throws where it stands instead of rejecting later. The
    // read is over before `loadStorage` has returned, and the next one must still be made.
    ;(globalThis as Record<string, unknown>).window = { encore: {} }
    await loadStorage()
    expect(get(storageError)).not.toBeNull()
    expect(get(storageLoading)).toBe(false)

    const catalogStorage = stub(() => Promise.resolve(figure()))
    await loadStorage()

    expect(catalogStorage).toHaveBeenCalledTimes(1)
    expect(get(storage)).toEqual(figure())
    expect(get(storageLoading)).toBe(false)
  })

  it('leaves the last figure alone when a read fails, and says why', async () => {
    stub(() => Promise.resolve(figure()))
    await loadStorage()
    stub(() => Promise.reject(new Error('no ipc')))
    await loadStorage()

    expect(get(storageError)).toBe('no ipc')
    expect(get(storage)).toEqual(figure())
  })

  it('clears an earlier failure once a read answers', async () => {
    stub(() => Promise.reject(new Error('no ipc')))
    await loadStorage()
    stub(() => Promise.resolve(figure()))
    await loadStorage()

    expect(get(storageError)).toBeNull()
  })
})

describe('reading again after a scan', () => {
  it('reads at launch, and once more when a scan stops', async () => {
    const call = stub(() => Promise.resolve(figure()))
    const stop = initStorage()
    await Promise.resolve()
    await Promise.resolve()
    expect(call).toHaveBeenCalledTimes(1)

    scanProgress.set(job('running'))
    expect(call).toHaveBeenCalledTimes(1)
    scanProgress.set(job('done'))
    expect(call).toHaveBeenCalledTimes(2)
    stop()
  })
})

/**
 * An answer that is not a storage figure.
 *
 * This is read at launch and handed to subscribers inside a store notification. svelte/store's
 * notification queue is module-global, so an exception escaping one leaves it non-empty and every
 * `set` in the renderer afterwards notifies nobody: the window is frozen before the user has
 * pressed anything. The canary at the end of each case is the whole point.
 */
describe('a storage read answered with something that is not a figure', () => {
  const badAnswers: [string, unknown][] = [
    ['nothing at all', undefined],
    ['null', null],
    ['a bare number', 41_200_000_000],
    ['no total', { chartCount: 1, measuredCharts: 1, videoBytes: 0 }],
    ['a total that is not a number', { ...figure(), totalBytes: '41.2 GB' }],
    ['a total that is not finite', { ...figure(), totalBytes: Number.NaN }],
    ['a negative video share', { ...figure(), videoBytes: -1 }]
  ]
  for (const [what, bad] of badAnswers) {
    it(`reports ${what} as a failed read and leaves the last figure alone`, async () => {
      stub(() => Promise.resolve(figure()))
      await loadStorage()
      // A subscriber that does what a tile does with the figure: arithmetic on its fields.
      const shares: number[] = []
      const stop = storage.subscribe((s) => {
        if (s !== null) shares.push(s.videoBytes.toFixed(0).length + s.totalBytes.toFixed(0).length)
      })

      stub(() => Promise.resolve(bad))
      await loadStorage()

      expect(get(storageError)).toContain('invalid answer')
      expect(get(storage)).toEqual(figure())
      expect(shares).toHaveLength(1)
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
