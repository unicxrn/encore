import { describe, expect, it } from 'vitest'
import { advancedBody } from './api/advanced'
import type { ChartData } from './api/enchor'
import { looseName, songKey } from '../../../shared/song-key'
import {
  ANY_MIX,
  DRAW_COUNT,
  GENRES,
  LEVELS,
  READY_LISTS,
  askFor,
  mixTitle,
  pickSongs,
  planList,
  suggestLevel,
  type Ask
} from './discover'

const body = (ask: Ask): Record<string, unknown> => advancedBody(ask.advanced!)
const chart = (artist: string, name: string, chartId = 0): ChartData =>
  ({ artist, name, chartId }) as ChartData
const list = (id: string): (typeof READY_LISTS)[number] => READY_LISTS.find((l) => l.id === id)!
const inOrder = (names: readonly string[]): string[] => [...names]

describe('what a mix asks Chorus for', () => {
  it('asks for nothing it was not told, except that a song is not a whole album', () => {
    expect(body(askFor('guitar', ANY_MIX))).toEqual({ maxLength: 10 })
    expect(body(askFor('guitar', { length: 'long' }))).toEqual({ minLength: 5, maxLength: 15 })
    expect(body(askFor('guitar', { artistContains: 'Muse' }))).not.toHaveProperty('maxLength')
    expect(askFor('drums', ANY_MIX)).toMatchObject({ instrument: 'drums', difficulty: 'expert' })
  })

  it('turns each answer into the filter it stands for', () => {
    expect(
      body(askFor('guitar', { genre: 'Metalcore', level: 'medium', length: 'short', era: '80s' }))
    ).toEqual({
      genre: { value: 'Metalcore', exact: false, exclude: false },
      minAverageNPS: 2.5,
      maxAverageNPS: 4,
      maxLength: 3,
      minYear: 1980,
      maxYear: 1989
    })
  })

  it('leaves the easiest and hardest level open at the far end', () => {
    expect(body(askFor('guitar', { level: 'relaxed' }))).toEqual({
      maxAverageNPS: 2.5,
      maxLength: 10
    })
    expect(body(askFor('guitar', { level: 'intense' }))).toEqual({
      minAverageNPS: 6,
      maxLength: 10
    })
  })

  it('measures each part on its own scale, with no gap between levels', () => {
    for (const part of ['guitar', 'bass', 'drums', 'keys'] as const) {
      const bands = LEVELS.map(({ id }) => body(askFor(part, { level: id })))
      for (let i = 1; i < bands.length; i++) {
        expect(bands[i].minAverageNPS).toBe(bands[i - 1].maxAverageNPS)
      }
    }
    expect(body(askFor('drums', { level: 'relaxed' }))).toEqual({ maxAverageNPS: 6, maxLength: 10 })
  })

  it('names a mix by what was chosen', () => {
    expect(mixTitle(ANY_MIX)).toBe('A bit of everything')
    expect(mixTitle({ genre: 'Rock', level: 'hard', length: null, era: '90s' })).toBe(
      'Rock, Hard, 90s'
    )
  })
})

describe('the ready-made lists', () => {
  it('gives each a title and a question of its own', () => {
    expect(new Set(READY_LISTS.map((l) => l.id)).size).toBe(READY_LISTS.length)
    for (const l of READY_LISTS) {
      expect(l.title.length * l.about.length, l.id).toBeGreaterThan(0)
      expect(Boolean(l.artists ?? l.charters ?? l.mix ?? l.days), l.id).toBe(true)
      expect(new Set(l.artists).size, l.id).toBe(l.artists?.length ?? 0)
    }
    expect(new Set(GENRES).size).toBe(GENRES.length)
  })

  it('names in its description only bands that are on the list', () => {
    for (const l of READY_LISTS) {
      if (l.artists) for (const band of l.about.split(', ')) expect(l.artists, l.id).toContain(band)
    }
  })

  // Chorus allows 50 requests a minute, and each planned ask is one or two.
  it('asks about a few bands at a time, by their exact names, at the level chosen', () => {
    const plan = planList(list('metal'), 'guitar', 'hard', inOrder, 0)
    expect(plan).toHaveLength(6)
    expect(plan.reduce((sum, p) => sum + p.take, 0)).toBe(DRAW_COUNT)
    expect(body(plan[0].ask)).toEqual({
      artist: { value: 'Metallica', exact: true, exclude: false },
      minAverageNPS: 4,
      maxAverageNPS: 6,
      maxLength: 10
    })
  })

  it('counts New on Chorus back from today', () => {
    const [only] = planList(list('fresh'), 'guitar', null, inOrder, Date.UTC(2026, 11, 31, 12))
    expect(body(only.ask)).toEqual({ modifiedAfter: '2026-12-17', maxLength: 10 })
  })
})

describe('picking songs', () => {
  it('reads names the way a person does', () => {
    expect(looseName('blink-182')).toBe(looseName('Blink 182'))
    expect(looseName('The Killers')).toBe(looseName('killers'))
    expect(looseName('<color=#f00>Rush</color>')).toBe('rush')
    expect(looseName('ヨルシカ')).toBe('ヨルシカ')
  })

  it('takes one version of a song, whoever charted it, and none already shown', () => {
    const rows = [chart('Rush', 'YYZ', 1), chart('RUSH', 'yyz', 2), chart('Rush', 'Limelight', 3)]
    expect(pickSongs(rows, 9, 9, new Set()).map((c) => c.chartId)).toEqual([1, 3])
    expect(pickSongs(rows, 9, 9, new Set([songKey(rows[0])])).map((c) => c.chartId)).toEqual([3])
  })

  it('holds each artist to their share, and stops when it has enough', () => {
    const rows = [chart('A', '1'), chart('A', '2'), chart('B', '3'), chart('C', '4')]
    expect(pickSongs(rows, 2, 1, new Set()).map((c) => c.name)).toEqual(['1', '3'])
  })
})

describe('the level the scores point at', () => {
  const scores = (rates: number[], percent = 95): { notesPerSecond: number; percent: number }[] =>
    rates.map((notesPerSecond) => ({ notesPerSecond, percent }))

  it('says nothing on too few good scores', () => {
    expect(suggestLevel(scores([3, 3, 3, 3]))).toBeNull()
    expect(suggestLevel([...scores([3, 3, 3, 3]), ...scores([9, 9, 9], 60)])).toBeNull()
  })

  it('goes by the busiest of what was played well', () => {
    expect(suggestLevel(scores([1, 1, 1, 2, 2]))).toBe('relaxed')
    expect(suggestLevel(scores([2, 2, 3, 3.5, 5]))).toBe('medium')
    expect(suggestLevel(scores([3, 4, 5, 5, 5]))).toBe('hard')
    expect(suggestLevel(scores([6, 7, 8, 8, 9]))).toBe('intense')
  })
})
