import { get, writable } from 'svelte/store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  HealthBreakdown,
  HealthEvent,
  HealthMark,
  HealthRowsPage,
  HealthSummary
} from '../../../../shared/health'
import {
  cancelHealthCheck,
  fetchHealthRows,
  healthBreakdown,
  healthBreakdownError,
  healthCheck,
  healthError,
  healthMarks,
  healthRevision,
  healthSummary,
  initHealth,
  loadHealthBreakdown,
  loadHealthSummary,
  refreshHealthMarks,
  resetHealth,
  runHealthCheck
} from './health'

const summary = (fields: Partial<HealthSummary> = {}): HealthSummary => ({
  checkedAt: 1_798_000_000_000,
  checkedKind: 'incremental',
  chartsChecked: 1204,
  chartsWithFindings: 900,
  brokenCharts: 3,
  attentionCharts: 12,
  bySeverity: {
    blocking: { charts: 3, findings: 4 },
    quality: { charts: 890, findings: 24_000 },
    portability: { charts: 6, findings: 6 }
  },
  fixable: { charts: 9, findings: 11 },
  running: null,
  ...fields
})

const counted = (fields: Partial<HealthBreakdown> = {}): HealthBreakdown => ({
  byGroup: [{ group: 'missing', severity: 'blocking', charts: 3, findings: 4 }],
  byCode: [
    { code: 'noAudio', group: 'missing', severity: 'blocking', charts: 3, findings: 4, fixable: 0 }
  ],
  ...fields
})

const mark = (path: string, fields: Partial<HealthMark> = {}): HealthMark => ({
  path,
  blocking: 1,
  quality: 2,
  portability: 0,
  fixable: 0,
  worst: 'blocking',
  top: [{ code: 'noAudio', severity: 'blocking', findings: 1 }],
  ...fields
})

const page = (fields: Partial<HealthRowsPage> = {}): HealthRowsPage => ({
  rows: [
    {
      chartPath: '/lib/a',
      kind: 'folder',
      code: 'noAudio',
      description: 'This chart has no audio.',
      severity: 'blocking',
      group: 'missing',
      fixable: null,
      chart: { chartType: 'folder', name: 'A', artist: 'B', charter: 'C', albumArtMd5: null }
    }
  ],
  total: 1,
  charts: 1,
  ...fields
})

type Bridge = Record<string, unknown>
let emit: ((event: unknown) => void) | null = null

/** The bridge as these stores see it. This project runs under node, where there is no window. */
function stub(bridge: Bridge): Bridge {
  const full: Bridge = {
    onHealth: (callback: (event: unknown) => void) => {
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

/** Let the promise an event handler started run to its end. */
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
  resetHealth()
})

describe('the health summary store', () => {
  it('holds nothing until main answers, which is not the same as a clean library', () => {
    expect(get(healthSummary)).toBeNull()
  })

  it('holds what main answered', async () => {
    stub({ healthSummary: vi.fn(() => Promise.resolve(summary())) })
    await loadHealthSummary()

    expect(get(healthSummary)?.brokenCharts).toBe(3)
    expect(get(healthError)).toBeNull()
  })

  it('holds a library no check has finished on as exactly that', async () => {
    stub({
      healthSummary: vi.fn(() =>
        Promise.resolve(summary({ checkedAt: null, checkedKind: null, chartsChecked: 0 }))
      )
    })
    await loadHealthSummary()

    expect(get(healthSummary)?.checkedAt).toBeNull()
  })

  it('takes the running check off the summary, so a screen mounted mid-check shows it', async () => {
    stub({
      healthSummary: vi.fn(() =>
        Promise.resolve(summary({ running: { kind: 'full', done: 30, total: 1204 } }))
      )
    })
    await loadHealthSummary()

    expect(get(healthCheck)).toEqual({ kind: 'full', done: 30, total: 1204 })
  })

  it('leaves the last summary alone when a read fails, and says why', async () => {
    stub({ healthSummary: vi.fn(() => Promise.resolve(summary())) })
    await loadHealthSummary()
    stub({ healthSummary: vi.fn(() => Promise.reject(new Error('no ipc'))) })
    await loadHealthSummary()

    expect(get(healthError)).toBe('no ipc')
    expect(get(healthSummary)?.brokenCharts).toBe(3)
  })

  it('clears an earlier failure once a read answers', async () => {
    stub({ healthSummary: vi.fn(() => Promise.reject(new Error('no ipc'))) })
    await loadHealthSummary()
    stub({ healthSummary: vi.fn(() => Promise.resolve(summary())) })
    await loadHealthSummary()

    expect(get(healthError)).toBeNull()
  })
})

/**
 * An answer that is not a summary.
 *
 * Whatever this store holds is handed to its subscribers inside a store notification, and the
 * sidebar, Home and Health all read counts off it there. svelte/store's notification queue is
 * module-global, so an exception escaping one leaves it non-empty and every `set` in the
 * renderer afterwards notifies nobody: the app keeps running and stops redrawing. The canary at
 * the end of each case is the whole point.
 */
describe('a summary read answered with something that is not one', () => {
  const bad: [string, unknown][] = [
    ['nothing at all', undefined],
    ['null', null],
    ['a list', []],
    ['a count that is not a number', { ...summary(), brokenCharts: '3' }],
    ['a negative count', { ...summary(), chartsChecked: -1 }],
    ['a check time that is text', { ...summary(), checkedAt: 'yesterday' }],
    ['a kind nobody sends', { ...summary(), checkedKind: 'partial' }],
    ['no severities', { ...summary(), bySeverity: undefined }],
    ['a severity missing', { ...summary(), bySeverity: { blocking: { charts: 1, findings: 1 } } }],
    [
      'a severity with no findings count',
      { ...summary(), bySeverity: { ...summary().bySeverity, quality: { charts: 1 } } }
    ],
    ['no fixable count', { ...summary(), fixable: null }],
    ['a running check with no total', { ...summary(), running: { kind: 'full', done: 1 } }],
    ['no running field at all', { ...summary(), running: undefined }]
  ]
  for (const [what, answer] of bad) {
    it(`reports ${what} as a failed read and leaves the last summary alone`, async () => {
      stub({ healthSummary: vi.fn(() => Promise.resolve(summary())) })
      await loadHealthSummary()
      // A subscriber that does what a screen does: read every count and every list. It runs
      // inside the notification, which is what makes a bad answer dangerous and not merely wrong.
      const seen: number[] = []
      const stop = healthSummary.subscribe((s) => {
        if (s === null) return
        seen.push(
          s.bySeverity.blocking.charts +
            s.bySeverity.quality.findings +
            s.bySeverity.portability.charts +
            s.fixable.findings +
            (s.running === null ? 0 : s.running.total)
        )
      })

      stub({ healthSummary: vi.fn(() => Promise.resolve(answer)) })
      await loadHealthSummary()

      expect(get(healthError)).toContain('invalid answer')
      expect(get(healthSummary)?.brokenCharts).toBe(3)
      expect(seen).toHaveLength(1)
      stop()
      expectStoresStillNotify()
    })
  }
})

describe('the breakdown by group and by code', () => {
  it('is not read until somebody asks for it', async () => {
    const bridge = stub({
      healthSummary: vi.fn(() => Promise.resolve(summary())),
      healthBreakdown: vi.fn(() => Promise.resolve(counted()))
    })
    const stop = initHealth()
    await settle()
    emit?.({ check: null, changed: true })
    await settle()

    expect(bridge.healthBreakdown).not.toHaveBeenCalled()
    expect(get(healthBreakdown)).toBeNull()
    stop()
  })

  it('holds what main answered', async () => {
    stub({ healthBreakdown: vi.fn(() => Promise.resolve(counted())) })
    await loadHealthBreakdown()

    expect(get(healthBreakdown)?.byCode[0].code).toBe('noAudio')
    expect(get(healthBreakdownError)).toBeNull()
  })

  it('is kept in step with the report once it has been asked for', async () => {
    const answers = [counted(), counted({ byCode: [] })]
    const bridge = stub({
      healthSummary: vi.fn(() => Promise.resolve(summary())),
      healthBreakdown: vi.fn(() => Promise.resolve(answers.shift()))
    })
    const stop = initHealth()
    await loadHealthBreakdown()

    emit?.({ check: null, changed: true })
    await settle()

    expect(bridge.healthBreakdown).toHaveBeenCalledTimes(2)
    expect(get(healthBreakdown)?.byCode).toEqual([])
    stop()
  })

  it('is not read again for a check that changed nothing', async () => {
    const bridge = stub({
      healthSummary: vi.fn(() => Promise.resolve(summary())),
      healthBreakdown: vi.fn(() => Promise.resolve(counted()))
    })
    const stop = initHealth()
    await loadHealthBreakdown()

    emit?.({ check: { kind: 'incremental', done: 1, total: 2 }, changed: false })
    emit?.({ check: null, changed: false })
    await settle()

    expect(bridge.healthBreakdown).toHaveBeenCalledTimes(1)
    stop()
  })

  it('leaves the last answer alone when a read fails, and says why', async () => {
    stub({ healthBreakdown: vi.fn(() => Promise.resolve(counted())) })
    await loadHealthBreakdown()
    stub({ healthBreakdown: vi.fn(() => Promise.reject(new Error('no ipc'))) })
    await loadHealthBreakdown()

    expect(get(healthBreakdownError)).toBe('no ipc')
    expect(get(healthBreakdown)?.byCode).toHaveLength(1)
  })

  describe('an answer that is not one', () => {
    const bad: [string, unknown][] = [
      ['nothing at all', undefined],
      ['null', null],
      ['groups that are not a list', { ...counted(), byGroup: {} }],
      [
        'a group nobody defines',
        { ...counted(), byGroup: [{ ...counted().byGroup[0], group: 'x' }] }
      ],
      [
        'a group with no chart count',
        { ...counted(), byGroup: [{ group: 'missing', severity: 'blocking', findings: 1 }] }
      ],
      ['codes that are not a list', { ...counted(), byCode: 7 }],
      [
        'a code entry with no code',
        { ...counted(), byCode: [{ ...counted().byCode[0], code: 9 }] }
      ],
      [
        'a code of a severity nobody defines',
        { ...counted(), byCode: [{ ...counted().byCode[0], severity: 'fatal' }] }
      ],
      [
        'a code with no repair count',
        { ...counted(), byCode: [{ ...counted().byCode[0], fixable: undefined }] }
      ]
    ]
    for (const [what, answer] of bad) {
      it(`reports ${what} as a failed read and leaves the last answer alone`, async () => {
        stub({ healthBreakdown: vi.fn(() => Promise.resolve(counted())) })
        await loadHealthBreakdown()
        const seen: number[] = []
        // What a page does with it, inside the notification: every entry of both lists.
        const stop = healthBreakdown.subscribe((b) => {
          if (b === null) return
          seen.push(
            b.byGroup.reduce((n, g) => n + g.group.length + g.charts, 0) +
              b.byCode.reduce((n, c) => n + c.code.length + c.fixable, 0)
          )
        })

        stub({ healthBreakdown: vi.fn(() => Promise.resolve(answer)) })
        await loadHealthBreakdown()

        expect(get(healthBreakdownError)).toContain('invalid answer')
        expect(get(healthBreakdown)?.byCode).toHaveLength(1)
        expect(seen).toHaveLength(1)
        stop()
        expectStoresStillNotify()
      })
    }
  })
})

describe('listening to main', () => {
  it('reads once when it starts', async () => {
    const bridge = stub({ healthSummary: vi.fn(() => Promise.resolve(summary())) })
    const stop = initHealth()
    await settle()

    expect(bridge.healthSummary).toHaveBeenCalledTimes(1)
    expect(get(healthSummary)?.brokenCharts).toBe(3)
    stop()
  })

  it('reads again when main says the report changed, and counts the change', async () => {
    const answers = [summary(), summary({ brokenCharts: 2 })]
    const bridge = stub({ healthSummary: vi.fn(() => Promise.resolve(answers.shift())) })
    const stop = initHealth()
    await settle()

    emit?.({ check: null, changed: true } satisfies HealthEvent)
    await settle()

    expect(bridge.healthSummary).toHaveBeenCalledTimes(2)
    expect(get(healthSummary)?.brokenCharts).toBe(2)
    expect(get(healthRevision)).toBe(1)
    stop()
  })

  it('follows a check as it moves without reading the summary for every step', async () => {
    const bridge = stub({ healthSummary: vi.fn(() => Promise.resolve(summary())) })
    const stop = initHealth()
    await settle()

    emit?.({ check: { kind: 'incremental', done: 4, total: 9 }, changed: false })
    expect(get(healthCheck)).toEqual({ kind: 'incremental', done: 4, total: 9 })
    emit?.({ check: { kind: 'incremental', done: 8, total: 9 }, changed: false })

    expect(bridge.healthSummary).toHaveBeenCalledTimes(1)
    expect(get(healthRevision)).toBe(0)
    stop()
  })

  /**
   * A check that found nothing to read changed no finding, and still moved the one thing a
   * Health page says in words: when the library was last checked.
   */
  it('reads the summary when a check ends, even one that changed nothing', async () => {
    const answers = [summary({ checkedAt: 1_000 }), summary({ checkedAt: 2_000 })]
    const bridge = stub({ healthSummary: vi.fn(() => Promise.resolve(answers.shift())) })
    const stop = initHealth()
    await settle()

    emit?.({ check: null, changed: false })
    await settle()

    expect(get(healthCheck)).toBeNull()
    expect(bridge.healthSummary).toHaveBeenCalledTimes(2)
    expect(get(healthSummary)?.checkedAt).toBe(2_000)
    // Nothing a page of marks or findings was drawn from has moved.
    expect(get(healthRevision)).toBe(0)
    stop()
  })

  it('shares one subscription between two listeners, and keeps it until the last has gone', async () => {
    const off = vi.fn()
    const onHealth = vi.fn(() => off)
    stub({ healthSummary: vi.fn(() => Promise.resolve(summary())), onHealth })

    const first = initHealth()
    const second = initHealth()
    expect(onHealth).toHaveBeenCalledTimes(1)

    first()
    // Stopping twice is one stop: the second listener is still there.
    first()
    expect(off).not.toHaveBeenCalled()
    second()
    expect(off).toHaveBeenCalledTimes(1)
  })

  it('stops hearing once the last listener has gone', async () => {
    const bridge = stub({ healthSummary: vi.fn(() => Promise.resolve(summary())) })
    initHealth()()
    await settle()

    expect(emit).toBeNull()
    expect(bridge.healthSummary).toHaveBeenCalledTimes(1)
  })

  it('reports a bridge that cannot be listened to, and still holds the read', async () => {
    ;(globalThis as Record<string, unknown>).window = {
      encore: { healthSummary: vi.fn(() => Promise.resolve(summary())) }
    }
    const stop = initHealth()
    await settle()

    expect(get(healthSummary)?.brokenCharts).toBe(3)
    stop()
    expectStoresStillNotify()
  })

  /**
   * An event that is not one arrives inside an IPC callback. Storing it would hand a subscriber
   * something to throw on; throwing here would be an unhandled error in the listener. It is
   * dropped, and the stores go on notifying.
   */
  describe('an event that is not one', () => {
    const bad: [string, unknown][] = [
      ['nothing at all', undefined],
      ['null', null],
      ['a string', 'changed'],
      ['no changed flag', { check: null }],
      ['a check with no kind', { check: { done: 1, total: 2 }, changed: true }],
      ['a check that is a number', { check: 4, changed: false }]
    ]
    for (const [what, event] of bad) {
      it(`drops ${what} and changes nothing`, async () => {
        const bridge = stub({ healthSummary: vi.fn(() => Promise.resolve(summary())) })
        const stop = initHealth()
        await settle()
        const heard: unknown[] = []
        const stopCheck = healthCheck.subscribe((check) => {
          heard.push(check === null ? null : check.done + check.total)
        })

        expect(() => emit?.(event)).not.toThrow()
        await settle()

        expect(heard).toEqual([null])
        expect(get(healthRevision)).toBe(0)
        expect(bridge.healthSummary).toHaveBeenCalledTimes(1)
        stopCheck()
        stop()
        expectStoresStillNotify()
      })
    }
  })
})

describe('marks for a page of charts', () => {
  it('asks once for the whole page and holds the answer by path', async () => {
    const bridge = stub({
      healthMarks: vi.fn(() => Promise.resolve([mark('/lib/a'), mark('/lib/b', { worst: null })]))
    })
    await refreshHealthMarks(['/lib/a', '/lib/b', '/lib/c'])

    expect(bridge.healthMarks).toHaveBeenCalledTimes(1)
    expect(bridge.healthMarks).toHaveBeenCalledWith(['/lib/a', '/lib/b', '/lib/c'])
    expect(get(healthMarks).get('/lib/a')?.worst).toBe('blocking')
    // Checked and clean is an entry. Never checked is no entry.
    expect(get(healthMarks).get('/lib/b')?.worst).toBeNull()
    expect(get(healthMarks).has('/lib/c')).toBe(false)
  })

  it('replaces the last page rather than adding to it', async () => {
    stub({ healthMarks: vi.fn(() => Promise.resolve([mark('/lib/a')])) })
    await refreshHealthMarks(['/lib/a'])
    stub({ healthMarks: vi.fn(() => Promise.resolve([mark('/lib/z')])) })
    await refreshHealthMarks(['/lib/z'])

    expect([...get(healthMarks).keys()]).toEqual(['/lib/z'])
  })

  it('keeps the newest page when an older answer arrives after it', async () => {
    let answerFirst: (marks: HealthMark[]) => void = () => {}
    const calls = [
      new Promise<HealthMark[]>((resolve) => (answerFirst = resolve)),
      Promise.resolve([mark('/lib/page-2')])
    ]
    stub({ healthMarks: vi.fn(() => calls.shift()) })

    const first = refreshHealthMarks(['/lib/page-1'])
    await refreshHealthMarks(['/lib/page-2'])
    answerFirst([mark('/lib/page-1')])
    await first

    expect([...get(healthMarks).keys()]).toEqual(['/lib/page-2'])
  })

  it('leaves the marks alone when the read fails, because the list is whole without them', async () => {
    stub({ healthMarks: vi.fn(() => Promise.resolve([mark('/lib/a')])) })
    await refreshHealthMarks(['/lib/a'])
    stub({ healthMarks: vi.fn(() => Promise.reject(new Error('no ipc'))) })
    await refreshHealthMarks(['/lib/a'])

    expect(get(healthMarks).has('/lib/a')).toBe(true)
  })

  describe('an answer that is not a list of marks', () => {
    const bad: [string, unknown][] = [
      ['nothing at all', undefined],
      ['an object', {}],
      ['a list holding null', [null]],
      ['a mark with no path', [{ ...mark('/lib/a'), path: undefined }]],
      ['a mark whose counts are text', [{ ...mark('/lib/a'), blocking: '1' }]],
      ['a severity nobody defines', [{ ...mark('/lib/a'), worst: 'fatal' }]],
      ['findings that are not a list', [{ ...mark('/lib/a'), top: null }]],
      [
        'a finding with no code',
        [{ ...mark('/lib/a'), top: [{ severity: 'blocking', findings: 1 }] }]
      ],
      [
        'a finding with no count',
        [{ ...mark('/lib/a'), top: [{ code: 'noAudio', severity: 'blocking' }] }]
      ]
    ]
    for (const [what, answer] of bad) {
      it(`refuses ${what} and keeps the last page`, async () => {
        stub({ healthMarks: vi.fn(() => Promise.resolve([mark('/lib/a')])) })
        await refreshHealthMarks(['/lib/a'])
        const seen: number[] = []
        // What a row does with its mark, inside the notification.
        const stop = healthMarks.subscribe((marks) => {
          let n = 0
          for (const m of marks.values())
            n += m.path.length + m.top.reduce((t, f) => t + f.code.length, 0)
          seen.push(n)
        })

        stub({ healthMarks: vi.fn(() => Promise.resolve(answer)) })
        await refreshHealthMarks(['/lib/a'])

        expect(get(healthMarks).has('/lib/a')).toBe(true)
        expect(seen).toHaveLength(1)
        stop()
        expectStoresStillNotify()
      })
    }
  })
})

describe('findings a page at a time', () => {
  it('hands back the page main answered with', async () => {
    const bridge = stub({ healthRows: vi.fn(() => Promise.resolve(page())) })
    const answer = await fetchHealthRows({ severity: 'blocking', limit: 50 })

    expect(bridge.healthRows).toHaveBeenCalledWith({ severity: 'blocking', limit: 50 })
    expect(answer.rows[0].code).toBe('noAudio')
  })

  it('accepts a finding about a chart the catalog has no row for', async () => {
    stub({
      healthRows: vi.fn(() => Promise.resolve(page({ rows: [{ ...page().rows[0], chart: null }] })))
    })
    expect((await fetchHealthRows()).rows[0].chart).toBeNull()
  })

  const bad: [string, unknown][] = [
    ['nothing at all', undefined],
    ['rows that are not a list', { rows: null, total: 0, charts: 0 }],
    ['no total', { rows: [], charts: 0 }],
    ['a row with no path', { ...page(), rows: [{ ...page().rows[0], chartPath: 3 }] }],
    ['a row of a kind nobody defines', { ...page(), rows: [{ ...page().rows[0], kind: 'x' }] }],
    ['a repair nobody defines', { ...page(), rows: [{ ...page().rows[0], fixable: 'magic' }] }],
    ['a chart with no type', { ...page(), rows: [{ ...page().rows[0], chart: { name: 'A' } }] }]
  ]
  for (const [what, answer] of bad) {
    it(`rejects ${what} rather than handing it on`, async () => {
      stub({ healthRows: vi.fn(() => Promise.resolve(answer)) })
      await expect(fetchHealthRows()).rejects.toThrow('invalid answer')
    })
  }
})

describe('checking now', () => {
  it('holds the summary the check ends on', async () => {
    stub({ healthCheck: vi.fn(() => Promise.resolve(summary({ brokenCharts: 0 }))) })
    await runHealthCheck()
    expect(get(healthSummary)?.brokenCharts).toBe(0)
  })

  it('rejects when the check was cancelled and leaves the summary as it was', async () => {
    stub({ healthSummary: vi.fn(() => Promise.resolve(summary())) })
    await loadHealthSummary()
    stub({ healthCheck: vi.fn(() => Promise.reject(new Error('Issue scan canceled'))) })

    await expect(runHealthCheck()).rejects.toThrow(/cancel/i)
    expect(get(healthSummary)?.brokenCharts).toBe(3)
  })

  it('rejects an answer that is not a summary and stores none of it', async () => {
    stub({ healthCheck: vi.fn(() => Promise.resolve({ brokenCharts: 1 })) })
    await expect(runHealthCheck()).rejects.toThrow('invalid answer')
    expect(get(healthSummary)).toBeNull()
    expectStoresStillNotify()
  })

  it('stops a check through the one cancel main has for every kind of it', async () => {
    const bridge = stub({ issuesScanCancel: vi.fn(() => Promise.resolve()) })
    await cancelHealthCheck()
    expect(bridge.issuesScanCancel).toHaveBeenCalledTimes(1)
  })
})
