import { beforeEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { tmpDir } from '../../../test/helpers/tmp'
import { goalLine } from '../../shared/goals'
import { openCatalog, type CatalogDb } from '../catalog/db'
import { playGoals } from './goals'
import { recordPlay } from './store'
import type { PlayRecord } from './scorestats'

const NOW = Date.parse('2026-12-31T12:00:00Z')
const DAY = 86_400_000

let db: CatalogDb
beforeEach(() => {
  db = openCatalog(join(tmpDir('goals-'), 'catalog.db'))
})

const sum = (n: number): string => n.toString(16).padStart(32, '0')

/** Song `n`, with guitar notes on the difficulties named. */
function song(n: number, levels = ['easy', 'medium', 'hard', 'expert'], rating = 2): void {
  const counts = levels.map((difficulty) => ({ instrument: 'guitar', difficulty, count: 600 }))
  db.prepare(
    `INSERT INTO charts (path, chartType, name, folderHash, modifiedTime, cloneHeroChecksum,
      noteCounts, diffGuitar, songLength) VALUES (?, 'folder', ?, 'x', 0, ?, ?, ?, 200000)`
  ).run(`/songs/${n}`, `Song ${n}`, sum(n), JSON.stringify(counts), rating)
}

/** What Clone Hero's own table holds for song `n`. */
function best(n: number, difficulty: number, percent: number, fc = 0, variant = 0): void {
  db.prepare(`INSERT OR IGNORE INTO score_charts VALUES (?, 1, 1, 1)`).run(sum(n))
  db.prepare(`INSERT INTO score_bests VALUES (?, ?, ?, ?, ?, 100, 4, 1000, 900)`).run(
    sum(n),
    variant,
    difficulty,
    percent,
    fc
  )
}

function play(n: number, daysAgo: number, fields: Partial<PlayRecord> = {}, game?: 'yarg'): void {
  recordPlay(
    db,
    {
      checksum: sum(n),
      playedAt: new Date(NOW - daysAgo * DAY).toISOString(),
      songName: `Song ${n}`,
      artistName: null,
      charterName: null,
      gameVersion: null,
      gameMode: null,
      playbackSpeed: 100,
      bandScore: null,
      bandStars: null,
      playerCount: 1,
      instrument: 'Guitar',
      difficulty: 'Expert',
      profileName: null,
      score: 1,
      notesHit: 50,
      totalNotes: 100,
      maxStreak: null,
      isFc: false,
      isPfc: false,
      stars: 1,
      avgMultiplier: null,
      ...fields
    },
    game
  )
}

const lines = (): string[] =>
  playGoals(db, NOW).goals.map((goal) => `${goal.chart.name}: ${goalLine(goal, NOW)}`)

describe('playGoals', () => {
  it('has nothing to say without a score', () => {
    song(1)
    expect(playGoals(db, NOW)).toEqual({ goals: [], levelScores: [] })
  })

  it('goes for a full combo that was nearly one, in either game', () => {
    song(1)
    best(1, 3, 97)
    song(2)
    play(2, 1, { notesHit: 98, totalNotes: 100, difficulty: 'Expert' }, 'yarg')
    expect(lines().sort()).toEqual([
      'Song 1: 97% on Expert. Go for the full combo.',
      'Song 2: 98% on Expert. Go for the full combo.'
    ])
  })

  it('leaves a full combo alone, and one already made on a later try', () => {
    song(1)
    best(1, 3, 100, 1)
    song(2)
    best(2, 3, 97)
    play(2, 1, { notesHit: 100, totalNotes: 100, isFc: true })
    expect(lines()).toEqual([])
  })

  it('moves a song up a difficulty, and only to one the chart has', () => {
    song(1)
    best(1, 2, 93)
    song(2, ['easy', 'medium'])
    best(2, 1, 93)
    expect(lines()).toEqual(['Song 1: 93% on Hard. Try it on Expert.'])
  })

  it('goes by the hardest difficulty played, not by the easiest', () => {
    song(1)
    best(1, 1, 99)
    play(1, 1, { notesHit: 60, totalNotes: 100, difficulty: 'Expert' })
    expect(lines()).toEqual([])
  })

  it('brings back a song played more than once and not for a while', () => {
    for (const n of [1, 2, 3]) song(n)
    play(1, 100)
    play(1, 101)
    play(2, 100)
    play(3, 100)
    play(3, 2)
    expect(lines()).toEqual(['Song 1: Played twice, but not for 3 months.'])
  })

  it('offers an unplayed song a step above what goes well', () => {
    for (const n of [1, 2, 3, 4, 5]) {
      song(n, undefined, 3)
      best(n, 3, 88)
    }
    song(6, undefined, 4)
    song(7, undefined, 5)
    // Without a dated play on guitar nothing says these scores are guitar scores.
    expect(lines()).toEqual([])
    play(1, 1)
    expect(lines()).toEqual(['Song 6: Not played yet, and a step up from your usual songs.'])
  })

  it('ignores a slowed down play and a score whose meaning is not confirmed', () => {
    song(1)
    play(1, 1, { notesHit: 98, totalNotes: 100, playbackSpeed: 70 })
    song(2)
    best(2, 3, 97, 0, 8)
    expect(lines()).toEqual([])
  })

  it('leaves out a song the library no longer holds', () => {
    best(1, 3, 97)
    expect(lines()).toEqual([])
  })

  it('names a song once, and one goal of each kind before a second of any', () => {
    for (const n of [1, 2, 3, 4]) song(n)
    for (const n of [1, 2]) best(n, 3, 97)
    for (const n of [3, 4]) best(n, 2, 92)
    play(1, 100)
    play(1, 101)
    const goals = playGoals(db, NOW).goals
    expect(goals.map((goal) => goal.kind)).toEqual(['almost', 'stepUp', 'almost', 'stepUp'])
    expect(new Set(goals.map((goal) => goal.chart.path)).size).toBe(4)
  })

  it('answers the same all day', () => {
    for (let n = 1; n <= 12; n += 1) {
      song(n)
      best(n, 3, 97)
    }
    const names = (at: number): string[] =>
      playGoals(db, at).goals.map((goal) => goal.chart.name ?? '')
    expect(names(NOW + 3_600_000)).toEqual(names(NOW))
    const days = [1, 2, 3, 4, 5].map((day) => names(NOW + day * DAY).join())
    expect(new Set(days).size).toBeGreaterThan(1)
  })

  it('gives Discover the Expert guitar scores with how busy each chart is', () => {
    song(1)
    best(1, 3, 88)
    play(1, 1, { notesHit: 90 })
    expect(playGoals(db, NOW).levelScores).toEqual([{ percent: 90, notesPerSecond: 3 }])
    for (const day of [2, 3, 4]) play(1, day, { instrument: 'Drums' })
    expect(playGoals(db, NOW).levelScores).toEqual([])
  })
})
