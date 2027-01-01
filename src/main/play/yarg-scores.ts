import Database from 'better-sqlite3'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { PlayRecord } from './scorestats'

/**
 * Reads the plays YARG recorded, out of its own score database.
 *
 * `<persistent data>/<build>/scores/scores.db`, a SQLite file. The two tables and what goes in
 * them are from `GameManager.RecordScores`, `GameRecord.cs` and `PlayerScoreRecord.cs` at v0.15.0,
 * and the instrument and difficulty numbers from `InstrumentEnums.cs` in YARG.Core, which says
 * they never change. Checked against a real v0.15 database on 2026-12-31.
 *
 * Unlike Clone Hero's one-play file, this holds every play with its date, so plays from before
 * Encore was installed are here too.
 *
 * **The file is never opened in place.** Its bytes are read and the copy is opened in memory.
 * SQLite takes a lock to read, and YARG writes a score at the end of a song: a reader holding that
 * lock at the wrong moment is a score the user loses. A copy taken in the middle of a write can be
 * torn, which reads as a damaged database, answers null, and is read again on the next change.
 */

export const YARG_SCORES = join('scores', 'scores.db')

/** One YARG play, still under YARG's own chart checksum. */
export interface YargPlay extends Omit<PlayRecord, 'checksum'> {
  /** SHA-1 of the chart file, 40 upper hex digits. See game/yarg-id.ts. */
  yargChecksum: string
}

/** Clone Hero's words where both games have the part, so one breakdown counts them together. */
const INSTRUMENTS: Record<number, string> = {
  0: 'Guitar',
  1: 'Bass',
  2: 'Rhythm',
  3: 'Co-op Guitar',
  4: 'Keys',
  10: '6 Fret Guitar',
  11: '6 Fret Bass',
  12: '6 Fret Rhythm',
  13: '6 Fret Co-op Guitar',
  14: '6 Lane Keys',
  20: 'Drums',
  21: 'Pro Drums',
  22: '5 Lane Drums',
  23: 'Elite Drums',
  30: 'Pro Guitar',
  31: 'Pro Guitar',
  32: 'Pro Bass',
  33: 'Pro Bass',
  34: 'Pro Keys',
  40: 'Vocals',
  41: 'Harmony',
  42: 'Party Vocals'
}

const DIFFICULTIES: Record<number, string> = {
  0: 'Beginner',
  1: 'Easy',
  2: 'Medium',
  3: 'Hard',
  4: 'Expert',
  5: 'Expert+'
}

/** Ticks of 100 nanoseconds between year 1 and 1970, which is where the two clocks differ. */
const EPOCH_TICKS = 621355968000000000n

/**
 * A .NET tick count as the same kind of string Clone Hero writes.
 *
 * YARG stores `DateTime.Now`, the wall clock with no zone. Read back as this machine's own local
 * time, which is right unless the user has moved zones since. The seventh fractional digit is
 * kept, because the timestamp is half of what tells two plays apart.
 */
export function ticksToIso(ticks: bigint): string {
  const since = ticks - EPOCH_TICKS
  const wall = new Date(Number(since / 10000n))
  const local = new Date(
    wall.getUTCFullYear(),
    wall.getUTCMonth(),
    wall.getUTCDate(),
    wall.getUTCHours(),
    wall.getUTCMinutes(),
    wall.getUTCSeconds(),
    wall.getUTCMilliseconds()
  )
  const rest = (((since % 10000n) + 10000n) % 10000n).toString().padStart(4, '0')
  return local.toISOString().replace('Z', `${rest}Z`)
}

/** Past this a score file is not a score file: a play is about 400 bytes. */
const MAX_BYTES = 256 * 1024 * 1024

interface Row {
  date: bigint
  checksum: Buffer
  version: string | null
  name: string | null
  artist: string | null
  charter: string | null
  bandScore: bigint | null
  bandStars: bigint | null
  speed: number | null
  players: bigint
  player: string | null
  instrument: bigint
  difficulty: bigint
  score: bigint | null
  stars: bigint | null
  hit: bigint | null
  missed: bigint | null
  isFc: bigint | null
}

/**
 * Every play in one build's score database, oldest first, or null when it cannot be read now.
 *
 * An empty list means there is no database, which is the ordinary case. One row per game and not
 * one per player: a band is several people, and the best score of the band stands for it, since
 * nothing in the file says which of the profiles is the person at this computer.
 */
export function readYargPlays(buildDir: string): YargPlay[] | null {
  const file = join(buildDir, YARG_SCORES)
  if (!existsSync(file)) return []
  // The journal is there only while a write is under way.
  if (existsSync(`${file}-journal`)) return null
  let db: Database.Database | null = null
  try {
    if (statSync(file).size > MAX_BYTES) return null
    db = new Database(readFileSync(file))
    // A tick count is past what a double holds exactly.
    db.defaultSafeIntegers(true)
    const rows = db
      .prepare(
        `SELECT g.Date AS date, g.SongChecksum AS checksum, g.GameVersion AS version,
          g.SongName AS name, g.SongArtist AS artist, g.SongCharter AS charter,
          g.BandScore AS bandScore, g.BandStars AS bandStars, g.SongSpeed AS speed,
          count(*) AS players, u.Name AS player,
          p.Instrument AS instrument, p.Difficulty AS difficulty, max(p.Score) AS score,
          p.Stars AS stars, p.NotesHit AS hit, p.NotesMissed AS missed, p.IsFc AS isFc
        FROM GameRecords g
        JOIN PlayerScores p ON p.GameRecordId = g.Id
        LEFT JOIN Players u ON u.Id = p.PlayerId
        WHERE coalesce(p.IsReplay, 0) = 0 AND length(g.SongChecksum) = 20 AND g.Date > 0
        GROUP BY g.Id
        ORDER BY g.Date`
      )
      .all() as Row[]
    return rows.map(toPlay)
  } catch {
    // Damaged, half written, or a layout this does not know. None is the user's to fix.
    return null
  } finally {
    db?.close()
  }
}

const num = (value: bigint | null): number | null => (value === null ? null : Number(value))

function toPlay(row: Row): YargPlay {
  const hit = num(row.hit)
  const missed = num(row.missed)
  return {
    yargChecksum: row.checksum.toString('hex').toUpperCase(),
    playedAt: ticksToIso(row.date),
    songName: row.name,
    artistName: row.artist,
    charterName: row.charter,
    gameVersion: row.version,
    gameMode: null,
    playbackSpeed: row.speed === null ? null : Math.round(Number(row.speed) * 100),
    bandScore: num(row.bandScore),
    bandStars: num(row.bandStars),
    playerCount: Number(row.players),
    instrument: INSTRUMENTS[Number(row.instrument)] ?? null,
    difficulty: DIFFICULTIES[Number(row.difficulty)] ?? null,
    profileName: row.player,
    score: num(row.score),
    notesHit: hit,
    totalNotes: hit === null || missed === null ? null : hit + missed,
    maxStreak: null,
    isFc: row.isFc === 1n,
    isPfc: false,
    stars: num(row.stars),
    avgMultiplier: null
  }
}
