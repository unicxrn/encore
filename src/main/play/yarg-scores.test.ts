import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpDir } from '../../../test/helpers/tmp'
import { openCatalog, type CatalogDb } from '../catalog/db'
import { importYargPlays, YargScoreWatcher } from './yarg-import'
import { readYargPlays, ticksToIso, YARG_SCORES } from './yarg-scores'
import { chartPlaySummaries, playStats, recordPlay } from './store'
import { lifetimeTotals } from './score-store'

/** The two CREATE statements are the ones in a database YARG v0.15 made. */
const SCHEMA = `
CREATE TABLE "GameRecords" ("Id" integer primary key autoincrement not null, "Date" bigint,
  "SongChecksum" blob, "GameVersion" varchar, "SongName" varchar, "SongArtist" varchar,
  "SongCharter" varchar, "ReplayFileName" varchar, "ReplayChecksum" blob, "BandScore" integer,
  "BandStars" integer, "SongSpeed" float, "PlayedWithReplay" integer, "HasBots" integer);
CREATE TABLE "PlayerScores" ("Id" integer primary key autoincrement not null,
  "GameRecordId" integer, "PlayerId" varchar(36), "Instrument" integer, "Difficulty" integer,
  "EnginePresetId" varchar(36), "Score" integer, "Stars" integer, "NotesHit" integer,
  "NotesMissed" integer, "IsFc" integer, "IsReplay" integer, "Percent" float);
CREATE TABLE "Players" ("Id" varchar(36) primary key not null, "Name" varchar);`

const NOTES = 'the notes of one chart'
const SHA1 = createHash('sha1').update(NOTES).digest()
const MD5 = createHash('md5').update(NOTES).digest('hex')
/** 2026-09-04 21:15:26.0848120, as the database holds it. */
const TICKS = 639241533260848120n

let root: string
let build: string
let db: CatalogDb

interface Game {
  ticks?: bigint
  checksum?: Buffer
  name?: string
  scores?: { player?: string; score?: number; replay?: number; difficulty?: number; fc?: number }[]
}

function writeScores(games: Game[]): void {
  const file = join(build, YARG_SCORES)
  mkdirSync(join(build, 'scores'), { recursive: true })
  const yarg = new Database(':memory:')
  yarg.exec(SCHEMA)
  yarg.prepare(`INSERT INTO Players VALUES ('p1', 'Sam')`).run()
  for (const game of games) {
    const { lastInsertRowid } = yarg
      .prepare(
        `INSERT INTO GameRecords (Date, SongChecksum, GameVersion, SongName, SongArtist,
          SongCharter, BandScore, BandStars, SongSpeed, PlayedWithReplay, HasBots)
          VALUES (?, ?, 'v0.15', ?, 'Radiohead', 'Harmonix', 100816, 4, 1.0, 0, 0)`
      )
      .run(game.ticks ?? TICKS, game.checksum ?? SHA1, game.name ?? 'My Iron Lung')
    for (const score of game.scores ?? [{}]) {
      yarg
        .prepare(
          `INSERT INTO PlayerScores (GameRecordId, PlayerId, Instrument, Difficulty, Score, Stars,
            NotesHit, NotesMissed, IsFc, IsReplay, Percent)
            VALUES (?, ?, 0, ?, ?, 4, 534, 43, ?, ?, 0.92)`
        )
        .run(
          lastInsertRowid,
          score.player ?? 'p1',
          score.difficulty ?? 2,
          score.score ?? 100816,
          score.fc ?? 0,
          score.replay ?? 0
        )
    }
  }
  writeFileSync(file, yarg.serialize())
  yarg.close()
}

function addChart(folder: string, name: string, notes: string): void {
  const path = join(root, 'songs', folder)
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'notes.mid'), notes)
  db.prepare(
    `INSERT INTO charts (path, chartType, name, nameStripped, cloneHeroChecksum, folderHash,
      modifiedTime, scanVersion)
      VALUES (?, 'folder', ?, ?, ?, 'x', 0, 1)`
  ).run(path, name, name, createHash('md5').update(notes).digest('hex'))
}

beforeEach(() => {
  root = tmpDir('yarg-scores-')
  build = join(root, 'release')
  db = openCatalog(join(root, 'catalog.db'))
})

describe('readYargPlays', () => {
  it('reads a play as YARG recorded it', () => {
    writeScores([{}])
    const [play] = readYargPlays(build) ?? []
    expect(play).toMatchObject({
      yargChecksum: SHA1.toString('hex').toUpperCase(),
      songName: 'My Iron Lung',
      artistName: 'Radiohead',
      charterName: 'Harmonix',
      gameVersion: 'v0.15',
      playbackSpeed: 100,
      playerCount: 1,
      instrument: 'Guitar',
      difficulty: 'Medium',
      profileName: 'Sam',
      score: 100816,
      stars: 4,
      notesHit: 534,
      totalNotes: 577,
      isFc: false
    })
  })

  it('leaves replays out and takes the best score of a band', () => {
    writeScores([
      { scores: [{ replay: 1 }] },
      {
        ticks: TICKS + 1n,
        scores: [
          { score: 10, difficulty: 1 },
          { score: 20, difficulty: 4 }
        ]
      }
    ])
    const plays = readYargPlays(build) ?? []
    expect(plays).toHaveLength(1)
    expect(plays[0]).toMatchObject({ score: 20, difficulty: 'Expert', playerCount: 2 })
  })

  it('answers nothing without a database, and not known for one it cannot read', () => {
    expect(readYargPlays(build)).toEqual([])
    writeScores([{}])
    const file = join(build, YARG_SCORES)
    writeFileSync(`${file}-journal`, 'a write is under way')
    expect(readYargPlays(build)).toBeNull()
  })

  it('answers not known for a torn file', () => {
    writeScores([{}])
    const file = join(build, YARG_SCORES)
    writeFileSync(file, readFileSync(file).subarray(0, 5000))
    expect(readYargPlays(build)).toBeNull()
  })

  it('leaves the file and its folder as they were', () => {
    writeScores([{}])
    const file = join(build, YARG_SCORES)
    const before = readFileSync(file)
    readYargPlays(build)
    expect(readFileSync(file).equals(before)).toBe(true)
    expect(existsSync(`${file}-journal`) || existsSync(`${file}-wal`)).toBe(false)
  })
})

describe('ticksToIso', () => {
  it('reads the ticks as this machine local time and keeps all seven digits', () => {
    const iso = ticksToIso(TICKS)
    expect(iso).toMatch(/^2026-09-0\dT\d\d:15:26\.0848120Z$/)
    expect(new Date(iso).getHours()).toBe(21)
  })
})

describe('importYargPlays', () => {
  it('gives the play to the chart that was played, not to another of the same name', async () => {
    addChart('other', 'My Iron Lung', 'the notes of another chart')
    addChart('played', 'My Iron Lung', NOTES)
    writeScores([{}])
    expect(await importYargPlays(db, readYargPlays(build) ?? [])).toBe(1)
    expect(chartPlaySummaries(db, [MD5])).toMatchObject([{ checksum: MD5, timesPlayed: 1 }])
    expect(playStats(db).byGame).toEqual([{ key: 'yarg', plays: 1 }])
  })

  it('adds a play once, and one whose song arrives later when it does', async () => {
    writeScores([{}])
    const plays = readYargPlays(build) ?? []
    expect(await importYargPlays(db, plays)).toBe(0)
    addChart('played', 'My Iron Lung', NOTES)
    expect(await importYargPlays(db, plays)).toBe(1)
    expect(await importYargPlays(db, plays)).toBe(0)
  })

  it("stays out of the figures that are compared with Clone Hero's own count", async () => {
    addChart('played', 'My Iron Lung', NOTES)
    writeScores([{}])
    await importYargPlays(db, readYargPlays(build) ?? [])
    expect(lifetimeTotals(db)).toMatchObject({ observedPlays: 0, observedCharts: 0 })
    const [play] = readYargPlays(build) ?? []
    recordPlay(db, { ...play, checksum: MD5, playedAt: '2026-10-01T10:00:00.0000000Z' })
    expect(lifetimeTotals(db)).toMatchObject({ observedPlays: 1, observedCharts: 1 })
  })
})

describe('YargScoreWatcher', () => {
  it('imports at the start and again when YARG saves a play', async () => {
    addChart('played', 'My Iron Lung', NOTES)
    writeScores([{}])
    const onImport = vi.fn()
    const watcher = new YargScoreWatcher({ db, builds: () => [build], onImport, settleMs: 20 })
    await watcher.start()
    expect(onImport).toHaveBeenCalledTimes(1)
    await new Promise((resolve) => setTimeout(resolve, 200))
    writeScores([{}, { ticks: TICKS + 900000000n }])
    await vi.waitFor(() => expect(playStats(db).totalPlays).toBe(2), { timeout: 5000 })
    await watcher.stop()
  })
})
