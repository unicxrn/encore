import { get, writable } from 'svelte/store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RecentPlay } from '../../../../shared/play'
import type { ChartRecord, JobProgress } from '../../../../shared/schemas'
import { ChartRecordSchema } from '../../../../shared/schemas'
import {
  initJumpBack,
  JUMP_BACK_COUNT,
  jumpBack,
  jumpBackError,
  loadJumpBack,
  resetJumpBack
} from './jump-back'
import { scanProgress } from './scan'

const chart = (name: string, checksum: string, artist = 'Glass Harbor'): ChartRecord =>
  ChartRecordSchema.parse({
    path: `/lib/${name} (${checksum})`,
    name,
    artist,
    chartType: 'folder',
    folderHash: checksum,
    modifiedTime: 0,
    cloneHeroChecksum: checksum
  })

const play = (
  songName: string | null,
  checksum: string,
  fields: Partial<RecentPlay> = {}
): RecentPlay => ({
  checksum,
  playedAt: '2026-12-30T10:00:00.000Z',
  songName,
  artistName: 'Glass Harbor',
  charterName: 'Ashgrove',
  instrument: 'guitar',
  difficulty: 'expert',
  score: 100_000,
  accuracy: 0.96,
  isFc: false,
  isPfc: false,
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

interface Bridge {
  playStatus: ReturnType<typeof vi.fn>
  playInsights: ReturnType<typeof vi.fn>
  catalogQuery: ReturnType<typeof vi.fn>
  onPlayRecorded?: ReturnType<typeof vi.fn>
}

/**
 * A bridge over a library of `library` whose log holds `recent`. The search is the one main
 * runs, reduced to what matters here: every word asked for has to be in the title or the artist.
 */
function stub(
  recent: unknown,
  library: ChartRecord[],
  fields: Record<string, unknown> = {}
): Bridge {
  const bridge: Bridge = {
    playStatus: vi.fn(() =>
      Promise.resolve({ available: true, reason: 'ok', path: '/s', plays: 3 })
    ),
    playInsights: vi.fn(() => Promise.resolve({ recent })),
    catalogQuery: vi.fn((query: { search: string }) => {
      const words = query.search.toLowerCase().split(/\s+/)
      return Promise.resolve(
        library.filter((row) => {
          const text = `${row.name ?? ''} ${row.artist ?? ''}`.toLowerCase()
          return words.every((word) => text.includes(word))
        })
      )
    }),
    ...fields
  }
  ;(globalThis as Record<string, unknown>).window = { encore: bridge }
  return bridge
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window
  resetJumpBack()
  scanProgress.set(null)
})

describe('the jump back in store', () => {
  it('holds nothing until main answers', () => {
    expect(get(jumpBack)).toBeNull()
  })

  for (const reason of ['ok', 'noFile', 'unknownPlatform', 'unreadable'] as const) {
    it(`holds "${reason}" as a state and not an error when no play is on record`, async () => {
      const bridge = stub([], [], {
        playStatus: vi.fn(() => Promise.resolve({ available: false, reason, path: null, plays: 0 }))
      })
      await loadJumpBack()

      expect(get(jumpBack)).toEqual({ kind: 'none', reason })
      expect(get(jumpBackError)).toBeNull()
      // The gate is the point: with nothing recorded there is nothing to read and nothing to join.
      expect(bridge.playInsights).not.toHaveBeenCalled()
      expect(bridge.catalogQuery).not.toHaveBeenCalled()
    })
  }

  it('pairs each play with the chart whose checksum it carries, newest first', async () => {
    const a = chart('Paper Lanterns', 'aaa')
    const b = chart('Undertow', 'bbb')
    stub([play('Undertow', 'bbb'), play('Paper Lanterns', 'aaa')], [a, b])
    await loadJumpBack()

    const state = get(jumpBack)
    expect(state?.kind).toBe('plays')
    if (state?.kind !== 'plays') return
    expect(state.entries.map((e) => e.record.path)).toEqual([b.path, a.path])
    expect(state.entries[0].play.checksum).toBe('bbb')
  })

  it('tells two versions of one song apart by the checksum, not by the title', async () => {
    const mine = chart('Undertow', 'mine')
    const other = chart('Undertow', 'other')
    stub([play('Undertow', 'mine')], [other, mine])
    await loadJumpBack()

    const state = get(jumpBack)
    expect(state?.kind === 'plays' && state.entries.map((e) => e.record.path)).toEqual([mine.path])
  })

  it('shows a chart once, under its newest play, however often it was played', async () => {
    stub(
      [
        play('Undertow', 'bbb', { playedAt: '2026-12-30T12:00:00.000Z', accuracy: 0.99 }),
        play('Undertow', 'bbb', { playedAt: '2026-12-30T11:00:00.000Z', accuracy: 0.5 })
      ],
      [chart('Undertow', 'bbb')]
    )
    await loadJumpBack()

    const state = get(jumpBack)
    if (state?.kind !== 'plays') throw new Error('expected plays')
    expect(state.entries).toHaveLength(1)
    expect(state.entries[0].play.accuracy).toBe(0.99)
  })

  it('leaves out a play of a chart the library no longer holds, and keeps the rest', async () => {
    const a = chart('Paper Lanterns', 'aaa')
    stub([play('Gone', 'zzz'), play('Paper Lanterns', 'aaa')], [a])
    await loadJumpBack()

    const state = get(jumpBack)
    expect(state?.kind === 'plays' && state.entries.map((e) => e.record.path)).toEqual([a.path])
  })

  it('answers with plays and no entries when none of them is in the library', async () => {
    stub([play('Gone', 'zzz'), play(null, 'yyy')], [])
    await loadJumpBack()
    expect(get(jumpBack)).toEqual({ kind: 'plays', entries: [] })
  })

  it('finds a chart whose artist was edited since the play, by the title alone', async () => {
    const renamed = chart('Paper Lanterns', 'aaa', 'Somebody Else')
    const bridge = stub([play('Paper Lanterns', 'aaa')], [renamed])
    await loadJumpBack()

    const state = get(jumpBack)
    expect(state?.kind === 'plays' && state.entries.map((e) => e.record.path)).toEqual([
      renamed.path
    ])
    expect(bridge.catalogQuery.mock.calls.map(([q]) => (q as { search: string }).search)).toEqual([
      'Paper Lanterns Glass Harbor',
      'Paper Lanterns'
    ])
  })

  it('treats a search that throws as a chart not found, and keeps the others', async () => {
    const a = chart('Paper Lanterns', 'aaa')
    stub([play('"((', 'bad'), play('Paper Lanterns', 'aaa')], [a], {
      catalogQuery: vi.fn((query: { search: string }) =>
        query.search.includes('"')
          ? Promise.reject(new Error('fts5: syntax error'))
          : Promise.resolve([a])
      )
    })
    await loadJumpBack()

    const state = get(jumpBack)
    expect(state?.kind === 'plays' && state.entries.map((e) => e.record.path)).toEqual([a.path])
    expect(get(jumpBackError)).toBeNull()
  })

  it('draws no more cards than it was asked for', async () => {
    const names = ['One', 'Two', 'Three', 'Four', 'Five', 'Six']
    stub(
      names.map((n) => play(n, n)),
      names.map((n) => chart(n, n))
    )
    await loadJumpBack()

    const state = get(jumpBack)
    if (state?.kind !== 'plays') throw new Error('expected plays')
    expect(state.entries.map((e) => e.record.name)).toEqual(names.slice(0, JUMP_BACK_COUNT))
  })

  it('reports a failed read and leaves the last answer alone', async () => {
    stub([play('Undertow', 'bbb')], [chart('Undertow', 'bbb')])
    await loadJumpBack()
    const before = get(jumpBack)
    stub([], [], { playStatus: vi.fn(() => Promise.reject(new Error('no such channel'))) })
    await loadJumpBack()

    expect(get(jumpBackError)).toBe('no such channel')
    expect(get(jumpBack)).toEqual(before)
  })
})

describe('a play read answered with something that is not one', () => {
  const badStatus: [string, unknown][] = [
    ['no status', undefined],
    ['a status with no reason', { available: false }],
    ['a reason nothing sends', { available: false, reason: 'gone' }],
    ['availability as text', { available: 'yes', reason: 'ok' }]
  ]
  const badRecent: [string, unknown][] = [
    ['no insights', undefined],
    ['plays that are not a list', { recent: {} }],
    ['a play that is null', { recent: [null] }],
    ['a play with no checksum', { recent: [{ ...play('A', 'a'), checksum: undefined }] }],
    ['a play whose date is a number', { recent: [{ ...play('A', 'a'), playedAt: 5 }] }],
    ['a play whose accuracy is text', { recent: [{ ...play('A', 'a'), accuracy: '96%' }] }],
    ['a play with no full-combo flag', { recent: [{ ...play('A', 'a'), isFc: undefined }] }]
  ]
  const canarySings = (): void => {
    const canary = writable(0)
    let heard = 0
    const stopCanary = canary.subscribe((v) => (heard = v))
    canary.set(7)
    stopCanary()
    expect(heard).toBe(7)
  }

  for (const [what, answer] of badStatus) {
    it(`reports ${what} as a failed read and stores nothing`, async () => {
      stub([], [], { playStatus: vi.fn(() => Promise.resolve(answer)) })
      await loadJumpBack()
      expect(get(jumpBack)).toBeNull()
      expect(get(jumpBackError)).toBe('Play status: invalid answer')
      canarySings()
    })
  }
  for (const [what, answer] of badRecent) {
    it(`reports ${what} as a failed read and stores nothing`, async () => {
      stub([], [chart('A', 'a')], { playInsights: vi.fn(() => Promise.resolve(answer)) })
      await loadJumpBack()
      expect(get(jumpBack)).toBeNull()
      expect(get(jumpBackError)).toBe('Recent plays: invalid answer')
      canarySings()
    })
  }

  it('skips a search result that is not a row and still finds the one that is', async () => {
    const a = chart('Undertow', 'bbb')
    stub([play('Undertow', 'bbb')], [], {
      catalogQuery: vi.fn(() => Promise.resolve([null, { cloneHeroChecksum: 'bbb' }, a]))
    })
    await loadJumpBack()
    const state = get(jumpBack)
    expect(state?.kind === 'plays' && state.entries.map((e) => e.record.path)).toEqual([a.path])
  })
})

describe('keeping the row in step while a page is open', () => {
  it('reads again when main says a play was recorded, and stops when the caller leaves', async () => {
    let heard: (() => void) | null = null
    const off = vi.fn()
    const bridge = stub([], [], {
      onPlayRecorded: vi.fn((listener: () => void) => {
        heard = listener
        return off
      })
    })
    const stop = initJumpBack()
    await settle()
    expect(bridge.playStatus).toHaveBeenCalledTimes(1)

    ;(heard as unknown as () => void)()
    await settle()
    expect(bridge.playStatus).toHaveBeenCalledTimes(2)

    stop()
    expect(off).toHaveBeenCalledTimes(1)
  })

  it('reads again when a scan stops, since a played chart may only now have a row', async () => {
    const bridge = stub([], [])
    const stop = initJumpBack()
    await settle()
    scanProgress.set(job('running'))
    await settle()
    expect(bridge.playStatus).toHaveBeenCalledTimes(1)
    scanProgress.set(job('done'))
    await settle()
    expect(bridge.playStatus).toHaveBeenCalledTimes(2)
    stop()
    scanProgress.set(job('canceled'))
    await settle()
    expect(bridge.playStatus).toHaveBeenCalledTimes(2)
  })

  it('still answers on a bridge that has no play event', async () => {
    // `stub` gives no onPlayRecorded, so the call throws where it stands.
    stub([play('Undertow', 'bbb')], [chart('Undertow', 'bbb')])
    const stop = initJumpBack()
    await settle()
    expect(get(jumpBack)?.kind).toBe('plays')
    stop()
  })
})
