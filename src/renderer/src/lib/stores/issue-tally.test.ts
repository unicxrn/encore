import { get, writable } from 'svelte/store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HealthSummary } from '../../../../shared/health'
import { healthSummary, resetHealth } from './health'
import { issueTally } from './issue-tally'

const summary = (fields: Partial<HealthSummary> = {}): HealthSummary => ({
  checkedAt: 1_798_000_000_000,
  checkedKind: 'incremental',
  chartsChecked: 1204,
  chartsWithFindings: 900,
  brokenCharts: 12,
  attentionCharts: 12,
  bySeverity: {
    blocking: { charts: 12, findings: 14 },
    quality: { charts: 890, findings: 24_000 },
    portability: { charts: 0, findings: 0 }
  },
  fixable: { charts: 0, findings: 0 },
  running: null,
  ...fields
})

let emit: ((event: unknown) => void) | null = null

function stub(answer: () => Promise<unknown>): { healthSummary: ReturnType<typeof vi.fn> } {
  const bridge = {
    healthSummary: vi.fn(answer),
    onHealth: (callback: (event: unknown) => void) => {
      emit = callback
      return () => {
        emit = null
      }
    }
  }
  ;(globalThis as Record<string, unknown>).window = { encore: bridge }
  return bridge
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window
  emit = null
  issueTally.set(null)
  resetHealth()
})

describe('the sidebar tally', () => {
  /**
   * The bug this replaces: the count was handed over by the Health view from rows it had in
   * memory, so on every launch it was blank until somebody opened that view and scanned. Now
   * the first thing to subscribe, which is the sidebar, is what asks main.
   */
  it('asks main as soon as something is listening, with no view open', async () => {
    const bridge = stub(() => Promise.resolve(summary()))
    const stop = issueTally.subscribe(() => {})
    await settle()

    expect(bridge.healthSummary).toHaveBeenCalledTimes(1)
    expect(get(issueTally)).toEqual({ brokenCharts: 12 })
    stop()
  })

  it('reaches for nothing while nobody is listening', () => {
    const bridge = stub(() => Promise.resolve(summary()))
    expect(get(healthSummary)).toBeNull()
    expect(bridge.healthSummary).not.toHaveBeenCalled()
  })

  it('follows the report as main changes it', async () => {
    const answers = [summary(), summary({ brokenCharts: 11 })]
    stub(() => Promise.resolve(answers.shift()))
    const stop = issueTally.subscribe(() => {})
    await settle()

    emit?.({ check: null, changed: true })
    await settle()

    expect(get(issueTally)).toEqual({ brokenCharts: 11 })
    stop()
  })

  /**
   * Null is drawn as nothing at all, and that has to be what a library nobody has finished
   * checking gets. A check stopped partway has read some charts, and the broken ones among
   * those are not the library's count.
   */
  it('publishes nothing for a library no check has finished on', async () => {
    stub(() => Promise.resolve(summary({ checkedAt: null, checkedKind: null, brokenCharts: 2 })))
    const stop = issueTally.subscribe(() => {})
    await settle()

    expect(get(issueTally)).toBeNull()
    stop()
  })

  it('publishes a zero for a library that was checked and is clean, which is not the same as null', async () => {
    stub(() => Promise.resolve(summary({ brokenCharts: 0 })))
    const stop = issueTally.subscribe(() => {})
    await settle()

    expect(get(issueTally)).toEqual({ brokenCharts: 0 })
    stop()
  })

  it('stops listening to main when the last subscriber leaves', async () => {
    stub(() => Promise.resolve(summary()))
    const stop = issueTally.subscribe(() => {})
    await settle()
    expect(emit).not.toBeNull()

    stop()

    expect(emit).toBeNull()
  })

  /**
   * The Health view still sets this from its own rows when it loads a report. Both writers
   * count distinct charts with a blocking finding, so they agree; what must hold is that the
   * view's write is accepted, and that the next word from main is too.
   */
  it('still takes a figure the Health view publishes, and main can follow it', async () => {
    const answers = [summary(), summary({ brokenCharts: 9 })]
    stub(() => Promise.resolve(answers.shift()))
    const stop = issueTally.subscribe(() => {})
    await settle()

    issueTally.set({ brokenCharts: 10 })
    expect(get(issueTally)).toEqual({ brokenCharts: 10 })

    emit?.({ check: null, changed: true })
    await settle()
    expect(get(issueTally)).toEqual({ brokenCharts: 9 })
    stop()
  })

  it('keeps a published figure when main cannot be reached', async () => {
    stub(() => Promise.reject(new Error('no ipc')))
    issueTally.set({ brokenCharts: 33 })
    const stop = issueTally.subscribe(() => {})
    await settle()

    expect(get(issueTally)).toEqual({ brokenCharts: 33 })
    stop()
  })

  it('does not throw into whoever subscribes when there is no bridge at all', () => {
    ;(globalThis as Record<string, unknown>).window = {}
    expect(() => issueTally.subscribe(() => {})()).not.toThrow()
  })

  /**
   * The sidebar reads `brokenCharts` inside the notification. An answer that is not a summary
   * must never get as far as this store, or the read throws there and every store stops.
   */
  it('publishes nothing for an answer that is not a summary, and the stores go on notifying', async () => {
    stub(() => Promise.resolve({ brokenCharts: 'many' }))
    const seen: (number | null)[] = []
    const stop = issueTally.subscribe((tally) =>
      seen.push(tally === null ? null : tally.brokenCharts)
    )
    await settle()

    expect(seen).toEqual([null])
    stop()

    const canary = writable(0)
    let heard = 0
    const stopCanary = canary.subscribe((value) => (heard = value))
    canary.set(7)
    stopCanary()
    expect(heard).toBe(7)
  })
})
