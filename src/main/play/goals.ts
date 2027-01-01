import type { Goal, GoalKind, LevelScore, PlayGoals } from '../../shared/goals'
import type { ChartRecord } from '../../shared/schemas'
import type { CatalogDb } from '../catalog/db'
import { getChartByPath } from '../catalog/queries'
import { CONFIRMED_VARIANT } from './scoredata'

/**
 * Goals out of the scores both games keep.
 *
 * Every score there is goes into one table of (chart, difficulty, best percent, full combo): the
 * rows of Clone Hero's own high score table whose meaning is confirmed, and every play in
 * `plays`, which holds Clone Hero's recent ones and YARG's whole history. Only charts the library
 * holds count, because a goal has to be a song that can be played now.
 */

const DIFFICULTIES = ['Easy', 'Medium', 'Hard', 'Expert']

/** Close enough that the full combo is the next thing to try. */
const ALMOST_PERCENT = 95
/** Done well enough that the next difficulty is not out of reach. */
const READY_PERCENT = 90
/** Below this a score says a chart was too hard, not that it is what the player plays. */
const COMFORTABLE_PERCENT = 85
/** Fewer comfortable charts than this and their middle says nothing. */
const ENOUGH_CHARTS = 5
const AWAY_DAYS = 45
/** How many of each kind to pick from, so the same three are not there every day. */
const POOL = 12

interface Best {
  path: string
  checksum: string
  level: number
  percent: number
  fc: number
  instruments: string
}

const SCORES_SQL = `
  WITH scores AS (
    SELECT checksum, difficulty AS level, percent, isFullCombo AS fc FROM score_bests
      WHERE variant = ${CONFIRMED_VARIANT} AND playbackSpeed >= 100
    UNION ALL
    SELECT checksum,
      CASE lower(difficulty) WHEN 'easy' THEN 0 WHEN 'medium' THEN 1 WHEN 'hard' THEN 2
        WHEN 'expert' THEN 3 WHEN 'expert+' THEN 3 END,
      CAST(100.0 * notesHit / totalNotes AS INTEGER), isFc
      FROM plays
      WHERE totalNotes > 0 AND notesHit IS NOT NULL AND coalesce(playbackSpeed, 100) >= 100
  )
  SELECT min(c.path) AS path, s.checksum, s.level, max(s.percent) AS percent, max(s.fc) AS fc,
    c.noteCounts AS instruments
  FROM scores s JOIN charts c ON c.cloneHeroChecksum = s.checksum
  WHERE s.level IS NOT NULL
  GROUP BY s.checksum, s.level`

interface NoteCount {
  instrument: string
  difficulty: string
  count: number
}

/**
 * A number from a chart and a day, for an order that holds all day and differs tomorrow.
 *
 * FNV-1a. Nothing here needs more from it than that two charts seldom tie.
 */
function daily(path: string, day: number): number {
  let hash = 0x811c9dc5 ^ day
  for (let i = 0; i < path.length; i += 1) {
    hash = Math.imul(hash ^ path.charCodeAt(i), 0x01000193)
  }
  return hash >>> 0
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

export function playGoals(db: CatalogDb, now: number = Date.now(), each = 2): PlayGoals {
  const day = Math.floor(now / 86_400_000)
  const bests = db.prepare(SCORES_SQL).all() as Best[]
  const taken = new Set<string>()
  const goals: Goal[] = []

  const add = (
    kind: GoalKind,
    pool: { path: string; checksum: string }[],
    facts: (index: number) => Partial<Goal>,
    limit = each
  ): number => {
    const order = pool
      .map((row, index) => ({ row, index, at: daily(row.path, day) }))
      .sort((a, b) => a.at - b.at)
    let added = 0
    for (const { row, index } of order) {
      if (added >= limit) break
      if (taken.has(row.checksum)) continue
      const chart: ChartRecord | null = getChartByPath(db, row.path)
      if (chart === null) continue
      taken.add(row.checksum)
      added += 1
      goals.push({
        kind,
        chart,
        percent: null,
        difficulty: null,
        next: null,
        timesPlayed: 0,
        lastPlayedAt: null,
        ...facts(index)
      })
    }
    return added
  }

  // The highest difficulty played is the one worth finishing: a full combo on Easy is not a goal
  // for somebody who already plays the song on Hard.
  const top = new Map<string, Best>()
  for (const best of bests) {
    const held = top.get(best.checksum)
    if (held === undefined || best.level > held.level) top.set(best.checksum, best)
  }
  const highest = [...top.values()].sort((a, b) => b.percent - a.percent || b.level - a.level)

  const almost = highest
    .filter((best) => best.fc === 0 && best.percent >= ALMOST_PERCENT)
    .slice(0, POOL)
  add('almost', almost, (i) => ({
    percent: almost[i].percent,
    difficulty: DIFFICULTIES[almost[i].level]
  }))

  const stepUp = highest
    .filter((best) => {
      if (best.level >= 3 || best.percent < READY_PERCENT) return false
      const next = DIFFICULTIES[best.level + 1].toLowerCase()
      return (JSON.parse(best.instruments) as NoteCount[]).some(
        (n) => n.difficulty === next && n.count > 0
      )
    })
    .slice(0, POOL)
  const stepped = add('stepUp', stepUp, (i) => ({
    percent: stepUp[i].percent,
    difficulty: DIFFICULTIES[stepUp[i].level],
    next: DIFFICULTIES[stepUp[i].level + 1]
  }))

  const guitar = playsGuitar(db)
  if (guitar && stepped < each) {
    const harder = harderCharts(db, highest)
    add('harder', harder, () => ({}), each - stepped)
  }

  const again = db
    .prepare(
      `SELECT min(c.path) AS path, p.checksum AS checksum, p.n AS n, p.last AS last
        FROM (SELECT checksum, count(*) AS n, max(playedAt) AS last FROM plays GROUP BY checksum) p
        JOIN charts c ON c.cloneHeroChecksum = p.checksum
        WHERE p.n >= 2 AND p.last < ?
        GROUP BY p.checksum ORDER BY p.n DESC, p.last LIMIT ${POOL}`
    )
    .all(new Date(now - AWAY_DAYS * 86_400_000).toISOString()) as {
    path: string
    checksum: string
    n: number
    last: string
  }[]
  add('again', again, (i) => ({ timesPlayed: again[i].n, lastPlayedAt: again[i].last }))

  // One of each kind before a second of any, so a page with room for four shows different ones.
  const nth = new Map<GoalKind, number>()
  const turn = new Map(
    goals.map((goal) => {
      const at = nth.get(goal.kind) ?? 0
      nth.set(goal.kind, at + 1)
      return [goal, at] as const
    })
  )
  goals.sort((a, b) => (turn.get(a) ?? 0) - (turn.get(b) ?? 0))

  return { goals, levelScores: guitar ? levelScores(db, bests) : [] }
}

/**
 * Whether guitar is what this player mostly plays.
 *
 * Clone Hero's own table does not say which instrument a score was on, so its scores are only
 * measured against guitar charts for somebody whose dated plays are mostly guitar.
 */
function playsGuitar(db: CatalogDb): boolean {
  const row = db
    .prepare(
      `SELECT instrument FROM plays WHERE instrument IS NOT NULL
        GROUP BY instrument ORDER BY count(*) DESC LIMIT 1`
    )
    .get() as { instrument: string } | undefined
  return row !== undefined && /guitar/i.test(row.instrument)
}

/** Charts never played whose guitar rating is one above the middle of the comfortable ones. */
function harderCharts(db: CatalogDb, highest: Best[]): { path: string; checksum: string }[] {
  const rating = db.prepare(`SELECT diffGuitar AS value FROM charts WHERE path = ?`)
  const ratings = highest
    .filter((best) => best.level === 3 && best.percent >= COMFORTABLE_PERCENT)
    .map((best) => (rating.get(best.path) as { value: number | null } | undefined)?.value ?? null)
    .filter((value): value is number => value !== null && value >= 0)
  if (ratings.length < ENOUGH_CHARTS) return []
  return db
    .prepare(
      `SELECT min(path) AS path, cloneHeroChecksum AS checksum FROM charts c
        WHERE diffGuitar = ? AND cloneHeroChecksum IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM plays p WHERE p.checksum = c.cloneHeroChecksum)
          AND NOT EXISTS (SELECT 1 FROM score_charts s WHERE s.checksum = c.cloneHeroChecksum)
        GROUP BY cloneHeroChecksum`
    )
    .all(median(ratings) + 1) as { path: string; checksum: string }[]
}

function levelScores(db: CatalogDb, bests: Best[]): LevelScore[] {
  const length = db.prepare(`SELECT songLength AS value FROM charts WHERE path = ?`)
  const scores: LevelScore[] = []
  for (const best of bests) {
    if (best.level !== 3) continue
    const ms = (length.get(best.path) as { value: number | null } | undefined)?.value
    const notes = (JSON.parse(best.instruments) as NoteCount[]).find(
      (n) => n.instrument === 'guitar' && n.difficulty === 'expert'
    )
    if (!ms || notes === undefined) continue
    scores.push({ percent: best.percent, notesPerSecond: notes.count / (ms / 1000) })
  }
  return scores
}
