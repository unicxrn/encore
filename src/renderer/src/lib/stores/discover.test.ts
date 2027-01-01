import { get } from 'svelte/store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultSettings } from '../../../../shared/settings-defaults'
import type { ChartData } from '../api/enchor'
import { ANY_MIX, READY_LISTS } from '../discover'
import {
  arrived,
  checkWaiting,
  downloadAsSetlist,
  dropOwned,
  draw,
  forYou,
  loadForYou,
  resetDiscover,
  results,
  stopWaiting,
  suggested,
  waitFor,
  WAITING_MAX,
  type Source
} from './discover'
import { setlists } from './setlists'
import { settings } from './settings'

const row = (id: number, fields: Partial<ChartData> = {}): ChartData =>
  ({
    chartId: id,
    md5: `m${id}`,
    name: `Song ${id}`,
    artist: `Band ${id}`,
    charter: 'Ann',
    hasVideoBackground: false,
    notesData: { noteCounts: [{ instrument: 'guitar', difficulty: 'expert', count: 9 }] },
    ...fields
  }) as ChartData
const rows = (from: number, count: number): ChartData[] =>
  Array.from({ length: count }, (_, i) => row(from + i))

type Body = Record<string, unknown> & { page: number; artist?: { value: string } }
let asked: Body[]
/** How many requests are out now, and the most there have ever been. */
let out: number
let most: number
let answer: (body: Body) => { found: number; data: ChartData[] } | Error
let encore: Record<string, ReturnType<typeof vi.fn> | string>

const mixOf = (genre: string | null = null): Source => ({
  kind: 'mix',
  part: 'guitar',
  mix: { ...ANY_MIX, genre }
})

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 200 })
  asked = []
  out = most = 0
  answer = () => ({ found: 3, data: rows(1, 3) })
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as Body
    asked.push(body)
    most = Math.max(most, ++out)
    await Promise.resolve()
    out--
    const said = answer(body)
    if (said instanceof Error) return new Response('', { status: 429 })
    return new Response(JSON.stringify(said), { status: 201 })
  })
  encore = {
    platform: 'linux',
    ownsSongs: vi.fn(async (keys: unknown[]) => keys.map(() => false)),
    settingsSet: vi.fn().mockResolvedValue(undefined),
    downloadAdd: vi.fn().mockResolvedValue(undefined),
    playStats: vi.fn().mockResolvedValue({ topCharts: [], byInstrument: [] }),
    playGoals: vi.fn().mockResolvedValue({ goals: [], levelScores: [] }),
    catalogCount: vi.fn().mockResolvedValue(0),
    catalogQuery: vi.fn().mockResolvedValue([]),
    catalogComposition: vi.fn().mockResolvedValue({ genres: { top: [] } })
  }
  ;(globalThis as Record<string, unknown>).window = { encore }
  settings.set(defaultSettings())
  setlists.set([])
  resetDiscover()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('drawing songs', () => {
  it('leaves out what the library holds, what cannot be played and what has no name', async () => {
    answer = () => ({
      found: 4,
      data: [row(1), row(2), row(3, { notesData: null }), row(4, { artist: null as never })]
    })
    encore.ownsSongs = vi.fn(async () => [true, false])
    await draw(mixOf())
    expect(get(results)?.charts.map((c) => c.chartId)).toEqual([2])
    expect(get(results)).toMatchObject({ status: 'ready', total: 4, error: null, checked: true })
  })

  it('reads a second page from anywhere when there is one, and later only one page', async () => {
    answer = ({ page }) => ({ found: 5000, data: rows(page * 100, 50) })
    await draw(mixOf())
    expect(asked.map((b) => b.page)[0]).toBe(1)
    expect(asked[1].page).toBeGreaterThan(1)
    expect(asked[1].page).toBeLessThanOrEqual(100)
    expect(get(results)?.charts).toHaveLength(12)
    await draw(mixOf(), 'shown')
    expect(asked).toHaveLength(3)
  })

  it('never has two requests out at once', async () => {
    answer = ({ artist }) => ({ found: 1, data: [row(1, { name: artist?.value })] })
    const list = READY_LISTS.find((l) => l.id === 'metal')!
    await Promise.all([
      draw({ kind: 'list', part: 'guitar', list, level: null }),
      loadForYou('guitar')
    ])
    expect(asked.length).toBeGreaterThanOrEqual(6)
    expect(most).toBe(1)
  })

  it('gives others when asked for others, and keeps the first when asked for more', async () => {
    answer = () => ({ found: 20, data: rows(1, 20) })
    await draw(mixOf())
    const first = get(results)!.charts.map((c) => c.chartId)
    await draw(mixOf(), 'shown')
    const second = get(results)!.charts.map((c) => c.chartId)
    expect(second).toHaveLength(8)
    expect(second.filter((id) => first.includes(id))).toEqual([])
    await draw(mixOf())
    await draw(mixOf(), 'songs')
    expect(get(results)?.charts).toHaveLength(20)
  })

  it('drops an answer to a question nobody is waiting for any more', async () => {
    answer = ({ genre }) => ({ found: 1, data: [row(genre ? 2 : 1)] })
    await Promise.all([draw(mixOf()), draw(mixOf('Rock'))])
    expect(get(results)?.title).toBe('Rock')
    expect(get(results)?.charts.map((c) => c.chartId)).toEqual([2])
  })

  it('shows a failure only when it left nothing to show', async () => {
    let turn = 0
    answer = ({ artist }) =>
      turn++ === 0 ? new Error('busy') : { found: 1, data: [row(turn, { name: artist?.value })] }
    const list = READY_LISTS.find((l) => l.id === 'metal')!
    await draw({ kind: 'list', part: 'guitar', list, level: null })
    expect(get(results)?.charts).toHaveLength(5)
    expect(get(results)?.error).toBeNull()

    answer = () => new Error('busy')
    await draw(mixOf('Punk'))
    expect(get(results)?.error).toMatch(/Too many searches/)
  })

  it('says so when the library could not be read', async () => {
    encore.ownsSongs = vi.fn().mockRejectedValue(new Error('no'))
    await draw(mixOf())
    expect(get(results)).toMatchObject({ checked: false, status: 'ready' })
    expect(get(results)?.charts).toHaveLength(3)
  })

  it('looks for an artist on every instrument, and counts nobody as nobody', async () => {
    answer = () => ({ found: 0, data: [] })
    await draw({ kind: 'artist', part: 'drums', name: 'Zzqq' })
    expect(asked[0]).toMatchObject({ instrument: null, difficulty: null })
    expect(asked[0].artist).toEqual({ value: 'Zzqq', exact: false, exclude: false })
    expect(get(results)?.total).toBe(0)
  })
})

describe('for you', () => {
  const record = (n: number): object => ({
    path: `/l/${n}`,
    chartType: 'sng',
    name: `Own ${n}`,
    artist: `Mine ${n}`,
    cloneHeroChecksum: `c${n}`,
    songLength: 100_000,
    noteCounts: [{ instrument: 'guitar', difficulty: 'expert', count: 300 }],
    instruments: [],
    maxNps: []
  })

  it('starts from what is played, what is owned and what was never opened', async () => {
    encore.playStats = vi.fn().mockResolvedValue({
      topCharts: [{ artistName: 'Rush' }, { artistName: 'RUSH' }, { artistName: null }],
      byInstrument: [{ key: 'guitar', plays: 9 }]
    })
    encore.playGoals = vi.fn().mockResolvedValue({
      goals: [],
      levelScores: [1, 2, 3, 4, 5].map(() => ({ percent: 97, notesPerSecond: 3 }))
    })
    encore.catalogCount = vi.fn().mockResolvedValue(5)
    encore.catalogQuery = vi.fn().mockResolvedValue([1, 2, 3, 4, 5].map(record))
    encore.catalogComposition = vi.fn().mockResolvedValue({
      genres: { top: [{ value: 'Unknown Genre' }, { value: 'Prog' }] }
    })
    await loadForYou('guitar')
    expect(get(forYou).shelves.map((s) => s.title)).toEqual([
      'You have these and never played them',
      'Because you play Rush',
      'More Prog, which you have most of'
    ])
    expect(get(suggested)).toBe('medium')
    expect(asked.at(-1)).toMatchObject({ minAverageNPS: 2.5, maxAverageNPS: 4 })
  })

  it('takes a song out once the library has it, and a shelf with nothing left', async () => {
    encore.catalogCount = vi.fn().mockResolvedValue(1)
    encore.catalogQuery = vi.fn().mockResolvedValue([record(1)])
    encore.catalogComposition = vi.fn().mockResolvedValue({ genres: { top: [{ value: 'Prog' }] } })
    answer = ({ artist }) => ({ found: 2, data: artist ? rows(1, 1) : rows(2, 2) })
    await loadForYou('guitar')
    expect(get(forYou).shelves).toHaveLength(2)
    encore.ownsSongs = vi.fn(async (songs: { name: string }[]) =>
      songs.map((song) => song.name !== 'Song 3')
    )
    await dropOwned()
    const left = get(forYou).shelves.flatMap((s) => (s.kind === 'remote' ? s.charts : []))
    expect(left.map((c) => c.name)).toEqual(['Song 3'])
    expect(get(forYou).shelves).toHaveLength(1)
  })

  it('suggests no level when no score can be measured against guitar', async () => {
    await loadForYou('drums')
    expect(get(suggested)).toBeNull()
  })

  it('goes by the library when no play is on record, and says that is why', async () => {
    encore.catalogCount = vi.fn().mockResolvedValue(1)
    encore.catalogQuery = vi.fn().mockResolvedValue([record(1)])
    await loadForYou('guitar')
    expect(get(forYou).shelves.map((s) => s.title)).toEqual(['Because you have Mine 1'])
  })

  it('offers nothing to somebody it knows nothing about, and asks Chorus nothing', async () => {
    await loadForYou('guitar')
    expect(get(forYou)).toEqual({ shelves: [], status: 'ready', error: null })
    expect(asked).toHaveLength(0)
  })

  it('leaves out a shelf that fails and keeps the rest', async () => {
    encore.playStats = vi.fn().mockRejectedValue(new Error('no'))
    encore.catalogComposition = vi.fn().mockResolvedValue({ genres: { top: [{ value: 'Prog' }] } })
    await loadForYou('guitar')
    expect(get(forYou).shelves.map((s) => s.id)).toEqual(['genre'])
    expect(get(forYou).status).toBe('ready')
  })
})

describe('waiting for an artist', () => {
  it('keeps a name once however it is typed, and forgets it on request', async () => {
    await waitFor('  blink-182 ')
    await waitFor('Blink 182')
    expect(get(settings).waitingArtists).toEqual(['blink-182'])
    await stopWaiting('blink-182')
    expect(get(settings).waitingArtists).toEqual([])
  })

  it('refuses one more than a launch may ask about', async () => {
    const full = Array.from({ length: WAITING_MAX }, (_, i) => `band ${i}`)
    settings.set({ ...defaultSettings(), waitingArtists: full })
    await expect(waitFor('another')).rejects.toThrow(/20 artists at a time/)
  })

  it('reports the ones that have charts now, and says nothing about one it could not ask', async () => {
    settings.set({ ...defaultSettings(), waitingArtists: ['Here', 'Not here', 'Busy'] })
    answer = ({ artist }) =>
      artist?.value === 'Busy'
        ? new Error('busy')
        : { found: artist?.value === 'Here' ? 4 : 0, data: [] }
    await checkWaiting()
    expect([...get(arrived)]).toEqual([['Here', 4]])
  })

  it('sends nothing for somebody waiting for nobody', async () => {
    await checkWaiting()
    expect(asked).toHaveLength(0)
  })
})

describe('taking a whole list', () => {
  it('makes a setlist with a name of its own, then queues and lists every song in order', async () => {
    const held = { id: 'a', name: 'Rock', entries: [] }
    setlists.set([held] as never)
    const made = { id: 'b', name: 'Rock 2', entries: [] as object[] }
    encore.setlistsCreate = vi.fn(async () => [held, made])
    encore.setlistsSetEntry = vi.fn(async (entry: object) => {
      made.entries = [...made.entries, entry]
      return [held, { ...made }]
    })
    expect(await downloadAsSetlist('Rock', rows(1, 3))).toBe('Rock 2')
    expect(encore.setlistsCreate).toHaveBeenCalledExactlyOnceWith({ name: 'Rock 2' })
    const queue = vi.mocked(encore.downloadAdd as ReturnType<typeof vi.fn>).mock.calls
    expect(queue.map(([r]) => r.md5)).toEqual(['m1', 'm2', 'm3'])
    const entries = vi.mocked(encore.setlistsSetEntry).mock.calls
    expect(entries.map(([e]) => (e as { name: string }).name)).toEqual([
      'Song 1',
      'Song 2',
      'Song 3'
    ])
  })

  it('queues nothing when the setlist is refused', async () => {
    encore.setlistsCreate = vi.fn().mockRejectedValue(new Error('no'))
    await expect(downloadAsSetlist('Rock', rows(1, 2))).rejects.toThrow('no')
    expect(encore.downloadAdd).not.toHaveBeenCalled()
  })
})
