import { get, writable } from 'svelte/store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OutdatedChart, UpdateLibraryStatus, UpdateMark } from '../../../../shared/updates'
import {
  cancelLibraryUpdates,
  checkLibraryUpdates,
  initLibraryUpdates,
  loadOutdated,
  loadUpdateStatus,
  outdated,
  outdatedError,
  refreshUpdateMarks,
  resetLibraryUpdates,
  updateMarks,
  updateStatus,
  updateStatusError
} from './library-updates'

const status = (fields: Partial<UpdateLibraryStatus> = {}): UpdateLibraryStatus => ({
  lastRunAt: 1_798_000_000_000,
  lastOutcome: 'complete',
  lastCompleteAt: 1_798_000_000_000,
  checkable: 1204,
  checked: 1204,
  outdated: 1,
  ignored: 0,
  due: 0,
  running: null,
  nextAutoAt: 1_798_086_400_000,
  ...fields
})

const chart = (path: string): OutdatedChart => ({
  path,
  chartType: 'sng',
  name: 'Hypa Hypa',
  artist: 'Electric Callboy',
  charter: 'Wagsii',
  albumArtMd5: null,
  checkedAt: 1_798_000_000_000,
  noteCount: 1204,
  hasVideo: false,
  offers: [
    {
      chartId: 802_000,
      name: 'Hypa Hypa',
      artist: 'Electric Callboy',
      charter: 'Wagsii',
      chartHash: 'new',
      md5: 'a'.repeat(32),
      modifiedTime: '2026-12-12T00:00:00.000Z',
      tempoMapHash: null,
      noteCount: 1200,
      hasVideoBackground: false
    }
  ]
})

const mark = (path: string, fields: Partial<UpdateMark> = {}): UpdateMark => ({
  path,
  verdict: 'alternate',
  checkedAt: 1_798_000_000_000,
  offers: 1,
  ...fields
})

type Bridge = Record<string, unknown>
let emit: ((raw: unknown) => void) | null = null

/** The bridge as these stores see it. This project runs under node, where there is no window. */
function stub(bridge: Bridge): Bridge {
  const full: Bridge = {
    onUpdatesLibrary: (callback: (raw: unknown) => void) => {
      emit = callback
      return () => {
        emit = null
      }
    },
    ...bridge
  }
  ;(globalThis as Record<string, unknown>).window = { encore: full }
  return full
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

/** One throw inside a notification stops every store in the renderer. This proves none did. */
function expectStoresStillNotify(): void {
  const canary = writable(0)
  let heard = 0
  const stop = canary.subscribe((value) => (heard = value))
  canary.set(7)
  stop()
  expect(heard).toBe(7)
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window
  emit = null
  resetLibraryUpdates()
})

describe('the library update status store', () => {
  it('holds nothing until main answers, which is not the same as nothing outdated', () => {
    expect(get(updateStatus)).toBeNull()
    expect(get(outdated)).toBeNull()
  })

  it('holds what main answered', async () => {
    stub({ updatesLibraryStatus: vi.fn(() => Promise.resolve(status())) })
    await loadUpdateStatus()

    expect(get(updateStatus)?.outdated).toBe(1)
    expect(get(updateStatusError)).toBeNull()
  })

  it('holds a library that has never been checked as exactly that', async () => {
    stub({
      updatesLibraryStatus: vi.fn(() =>
        Promise.resolve(
          status({
            lastRunAt: null,
            lastOutcome: null,
            lastCompleteAt: null,
            checked: 0,
            due: 1204
          })
        )
      )
    })
    await loadUpdateStatus()

    expect(get(updateStatus)?.lastRunAt).toBeNull()
  })

  it('leaves the last status alone when a read fails, and says why', async () => {
    stub({ updatesLibraryStatus: vi.fn(() => Promise.resolve(status())) })
    await loadUpdateStatus()
    stub({ updatesLibraryStatus: vi.fn(() => Promise.reject(new Error('no ipc'))) })
    await loadUpdateStatus()

    expect(get(updateStatusError)).toBe('no ipc')
    expect(get(updateStatus)?.outdated).toBe(1)
  })

  it('clears an earlier failure once a read answers', async () => {
    stub({ updatesLibraryStatus: vi.fn(() => Promise.reject(new Error('no ipc'))) })
    await loadUpdateStatus()
    stub({ updatesLibraryStatus: vi.fn(() => Promise.resolve(status())) })
    await loadUpdateStatus()

    expect(get(updateStatusError)).toBeNull()
  })
})

/**
 * A status that is not one, whether it answered a call or arrived as an event.
 *
 * Whatever this store holds is handed to its subscribers inside a store notification, and a
 * Home tile reads counts and the running run off it there. svelte/store's notification queue is
 * module-global, so an exception escaping one leaves it non-empty and every `set` in the
 * renderer afterwards notifies nobody. The canary at the end of each case is the whole point.
 */
describe('a status that is not one', () => {
  const bad: [string, unknown][] = [
    ['nothing at all', undefined],
    ['null', null],
    ['a list', []],
    ['a count that is text', { ...status(), outdated: '7' }],
    ['a negative count', { ...status(), due: -1 }],
    ['an outcome nobody sends', { ...status(), lastOutcome: 'exploded' }],
    ['a run time that is text', { ...status(), lastRunAt: 'today' }],
    ['no running field', { ...status(), running: undefined }],
    ['a run with no request count', { ...status(), running: { phase: 'sweep', chartsDone: 1 } }],
    [
      'a run in a phase nobody defines',
      {
        ...status(),
        running: { phase: 'x', requests: 1, chartsDone: 0, chartsTotal: 1, waitingUntil: null }
      }
    ]
  ]

  /** What a tile does with the status, inside the notification. */
  const read = (s: UpdateLibraryStatus | null): number =>
    s === null ? -1 : s.outdated + s.checked + (s.running === null ? 0 : s.running.requests)

  for (const [what, answer] of bad) {
    it(`reports ${what} as a failed read and leaves the last status alone`, async () => {
      stub({ updatesLibraryStatus: vi.fn(() => Promise.resolve(status())) })
      await loadUpdateStatus()
      const seen: number[] = []
      const stop = updateStatus.subscribe((s) => seen.push(read(s)))

      stub({ updatesLibraryStatus: vi.fn(() => Promise.resolve(answer)) })
      await loadUpdateStatus()

      expect(get(updateStatusError)).toContain('invalid answer')
      expect(get(updateStatus)?.outdated).toBe(1)
      expect(seen).toHaveLength(1)
      stop()
      expectStoresStillNotify()
    })

    it(`drops ${what} arriving as an event and changes nothing`, async () => {
      stub({ updatesLibraryStatus: vi.fn(() => Promise.resolve(status())) })
      const off = initLibraryUpdates()
      await settle()
      const seen: number[] = []
      const stop = updateStatus.subscribe((s) => seen.push(read(s)))

      expect(() => emit?.(answer)).not.toThrow()

      expect(get(updateStatus)?.outdated).toBe(1)
      expect(seen).toHaveLength(1)
      stop()
      off()
      expectStoresStillNotify()
    })

    it(`reports ${what} answering a check as a failure and stores none of it`, async () => {
      stub({ updatesLibraryCheck: vi.fn(() => Promise.resolve(answer)) })
      await checkLibraryUpdates()

      expect(get(updateStatusError)).toContain('invalid answer')
      expect(get(updateStatus)).toBeNull()
      expectStoresStillNotify()
    })
  }
})

describe('listening to main', () => {
  /**
   * A version taken from the chart page changes what that page and the Library badge should
   * say, and the only word of it the renderer gets is the status main sends afterwards.
   */
  it("reads the session's verdicts again for a status outside a run, and not during one", async () => {
    const updatesLast = vi.fn(() => Promise.resolve([]))
    stub({ updatesLibraryStatus: vi.fn(() => Promise.resolve(status())), updatesLast })
    const off = initLibraryUpdates()
    await settle()
    const running = {
      phase: 'sweep' as const,
      requests: 1,
      chartsDone: 1,
      chartsTotal: 9,
      waitingUntil: null
    }
    emit?.(status({ running }))
    expect(updatesLast).not.toHaveBeenCalled()
    emit?.(status())
    expect(updatesLast).toHaveBeenCalledTimes(1)
    off()
  })

  it('reads once when it starts and takes every status main sends after', async () => {
    const bridge = stub({ updatesLibraryStatus: vi.fn(() => Promise.resolve(status())) })
    const off = initLibraryUpdates()
    await settle()

    emit?.(
      status({
        running: {
          phase: 'sweep',
          requests: 12,
          chartsDone: 30,
          chartsTotal: 400,
          waitingUntil: null
        }
      })
    )

    expect(bridge.updatesLibraryStatus).toHaveBeenCalledTimes(1)
    expect(get(updateStatus)?.running?.requests).toBe(12)
    off()
  })

  it('stops hearing once it is told to', async () => {
    stub({ updatesLibraryStatus: vi.fn(() => Promise.resolve(status())) })
    initLibraryUpdates()()
    expect(emit).toBeNull()
  })

  it('reports a bridge that cannot be listened to, and still holds the read', async () => {
    ;(globalThis as Record<string, unknown>).window = {
      encore: { updatesLibraryStatus: vi.fn(() => Promise.resolve(status())) }
    }
    const off = initLibraryUpdates()
    await settle()

    expect(get(updateStatus)?.outdated).toBe(1)
    off()
    expectStoresStillNotify()
  })
})

describe('the outdated list', () => {
  it('is not read until somebody asks for it', async () => {
    const bridge = stub({
      updatesLibraryStatus: vi.fn(() => Promise.resolve(status())),
      updatesOutdated: vi.fn(() => Promise.resolve([chart('/lib/a.sng')]))
    })
    const off = initLibraryUpdates()
    await settle()

    expect(bridge.updatesOutdated).not.toHaveBeenCalled()
    off()
  })

  it('holds the charts and what is on offer for each', async () => {
    stub({ updatesOutdated: vi.fn(() => Promise.resolve([chart('/lib/a.sng')])) })
    await loadOutdated()

    expect(get(outdated)?.[0].offers[0].noteCount).toBe(1200)
    expect(get(outdatedError)).toBeNull()
  })

  it('holds an empty list as nothing outdated, which is not the same as not asked', async () => {
    stub({ updatesOutdated: vi.fn(() => Promise.resolve([])) })
    await loadOutdated()
    expect(get(outdated)).toEqual([])
  })

  it('is read again when a run ends, because an offer can change with the count unmoved', async () => {
    const bridge = stub({
      updatesLibraryStatus: vi.fn(() =>
        Promise.resolve(
          status({
            running: {
              phase: 'sweep',
              requests: 1,
              chartsDone: 0,
              chartsTotal: 4,
              waitingUntil: null
            }
          })
        )
      ),
      updatesOutdated: vi.fn(() => Promise.resolve([chart('/lib/a.sng')]))
    })
    const off = initLibraryUpdates()
    await settle()
    await loadOutdated()
    expect(bridge.updatesOutdated).toHaveBeenCalledTimes(1)

    emit?.(status({ running: null }))
    await settle()

    expect(bridge.updatesOutdated).toHaveBeenCalledTimes(2)
    off()
  })

  it('is read again when the count no longer matches it', async () => {
    const bridge = stub({
      updatesLibraryStatus: vi.fn(() => Promise.resolve(status())),
      updatesOutdated: vi.fn(() => Promise.resolve([chart('/lib/a.sng')]))
    })
    const off = initLibraryUpdates()
    await settle()
    await loadOutdated()

    emit?.(status({ outdated: 2 }))
    await settle()

    expect(bridge.updatesOutdated).toHaveBeenCalledTimes(2)
    off()
  })

  it('is left alone by a status that says nothing about it has moved', async () => {
    const bridge = stub({
      updatesLibraryStatus: vi.fn(() => Promise.resolve(status())),
      updatesOutdated: vi.fn(() => Promise.resolve([chart('/lib/a.sng')]))
    })
    const off = initLibraryUpdates()
    await settle()
    await loadOutdated()

    emit?.(status())
    await settle()

    expect(bridge.updatesOutdated).toHaveBeenCalledTimes(1)
    off()
  })

  it('leaves the last list alone when a read fails, and says why', async () => {
    stub({ updatesOutdated: vi.fn(() => Promise.resolve([chart('/lib/a.sng')])) })
    await loadOutdated()
    stub({ updatesOutdated: vi.fn(() => Promise.reject(new Error('no ipc'))) })
    await loadOutdated()

    expect(get(outdatedError)).toBe('no ipc')
    expect(get(outdated)).toHaveLength(1)
  })

  describe('an answer that is not a list of outdated charts', () => {
    const one = chart('/lib/a.sng')
    const bad: [string, unknown][] = [
      ['nothing at all', undefined],
      ['an object', {}],
      ['a list holding null', [null]],
      ['a chart with no path', [{ ...one, path: undefined }]],
      ['a chart of no type', [{ ...one, chartType: 'zip' }]],
      ['offers that are not a list', [{ ...one, offers: null }]],
      ['an offer that is nothing', [{ ...one, offers: [null] }]],
      ['an offer with no md5 to ask for', [{ ...one, offers: [{ ...one.offers[0], md5: 7 }] }]],
      ['a chart that does not say how many notes it has', [{ ...one, noteCount: undefined }]]
    ]
    for (const [what, answer] of bad) {
      it(`reports ${what} as a failed read and leaves the last list alone`, async () => {
        stub({ updatesOutdated: vi.fn(() => Promise.resolve([one])) })
        await loadOutdated()
        const seen: number[] = []
        // What a list does with it, inside the notification: every offer of every chart.
        const stop = outdated.subscribe((list) => {
          if (list === null) return
          seen.push(
            list.reduce(
              (n, c) => n + c.path.length + c.offers.reduce((m, o) => m + o.md5.length, 0),
              0
            )
          )
        })

        stub({ updatesOutdated: vi.fn(() => Promise.resolve(answer)) })
        await loadOutdated()

        expect(get(outdatedError)).toContain('invalid answer')
        expect(get(outdated)).toHaveLength(1)
        expect(seen).toHaveLength(1)
        stop()
        expectStoresStillNotify()
      })
    }
  })
})

describe('checking now', () => {
  it('holds the status the run ends on, whatever its outcome', async () => {
    const bridge = stub({
      updatesLibraryCheck: vi.fn(() => Promise.resolve(status({ lastOutcome: 'rate-limited' })))
    })
    await checkLibraryUpdates()

    expect(bridge.updatesLibraryCheck).toHaveBeenCalledWith(false)
    expect(get(updateStatus)?.lastOutcome).toBe('rate-limited')
    expect(get(updateStatusError)).toBeNull()
  })

  it('asks about every chart again only when told to', async () => {
    const bridge = stub({ updatesLibraryCheck: vi.fn(() => Promise.resolve(status())) })
    await checkLibraryUpdates(true)
    expect(bridge.updatesLibraryCheck).toHaveBeenCalledWith(true)
  })

  it('reports a call the bridge did not carry as a failed read, not as an exception', async () => {
    stub({ updatesLibraryCheck: vi.fn(() => Promise.reject(new Error('no ipc'))) })
    await expect(checkLibraryUpdates()).resolves.toBeUndefined()
    expect(get(updateStatusError)).toBe('no ipc')
  })

  it('cancels through main', async () => {
    const bridge = stub({ updatesLibraryCancel: vi.fn(() => Promise.resolve()) })
    await cancelLibraryUpdates()
    expect(bridge.updatesLibraryCancel).toHaveBeenCalledTimes(1)
  })
})

describe('marks for a page of charts', () => {
  it('asks once for the whole page and holds the answer by path', async () => {
    const bridge = stub({
      updatesMarks: vi.fn(() =>
        Promise.resolve([mark('/lib/a.sng'), mark('/lib/b.sng', { verdict: 'current', offers: 0 })])
      )
    })
    await refreshUpdateMarks(['/lib/a.sng', '/lib/b.sng', '/lib/c.sng'])

    expect(bridge.updatesMarks).toHaveBeenCalledTimes(1)
    expect(get(updateMarks).get('/lib/a.sng')?.verdict).toBe('alternate')
    expect(get(updateMarks).get('/lib/b.sng')?.verdict).toBe('current')
    // Not asked about is no entry, which is not the same as current.
    expect(get(updateMarks).has('/lib/c.sng')).toBe(false)
  })

  it('keeps the newest page when an older answer arrives after it', async () => {
    let answerFirst: (marks: UpdateMark[]) => void = () => {}
    const calls = [
      new Promise<UpdateMark[]>((resolve) => (answerFirst = resolve)),
      Promise.resolve([mark('/lib/page-2.sng')])
    ]
    stub({ updatesMarks: vi.fn(() => calls.shift()) })

    const first = refreshUpdateMarks(['/lib/page-1.sng'])
    await refreshUpdateMarks(['/lib/page-2.sng'])
    answerFirst([mark('/lib/page-1.sng')])
    await first

    expect([...get(updateMarks).keys()]).toEqual(['/lib/page-2.sng'])
  })

  it('leaves the marks alone when the read fails', async () => {
    stub({ updatesMarks: vi.fn(() => Promise.resolve([mark('/lib/a.sng')])) })
    await refreshUpdateMarks(['/lib/a.sng'])
    stub({ updatesMarks: vi.fn(() => Promise.reject(new Error('no ipc'))) })
    await refreshUpdateMarks(['/lib/a.sng'])

    expect(get(updateMarks).has('/lib/a.sng')).toBe(true)
  })

  describe('an answer that is not a list of marks', () => {
    const bad: [string, unknown][] = [
      ['nothing at all', undefined],
      ['an object', {}],
      ['a list holding null', [null]],
      ['a mark with no path', [{ ...mark('/lib/a.sng'), path: 4 }]],
      ['a verdict nobody defines', [{ ...mark('/lib/a.sng'), verdict: 'newer' }]],
      ['an offer count that is text', [{ ...mark('/lib/a.sng'), offers: 'one' }]]
    ]
    for (const [what, answer] of bad) {
      it(`refuses ${what} and keeps the last page`, async () => {
        stub({ updatesMarks: vi.fn(() => Promise.resolve([mark('/lib/a.sng')])) })
        await refreshUpdateMarks(['/lib/a.sng'])
        const seen: number[] = []
        const stop = updateMarks.subscribe((marks) => {
          let n = 0
          for (const m of marks.values()) n += m.path.length + m.verdict.length + m.offers
          seen.push(n)
        })

        stub({ updatesMarks: vi.fn(() => Promise.resolve(answer)) })
        await refreshUpdateMarks(['/lib/a.sng'])

        expect(get(updateMarks).has('/lib/a.sng')).toBe(true)
        expect(seen).toHaveLength(1)
        stop()
        expectStoresStillNotify()
      })
    }
  })
})
