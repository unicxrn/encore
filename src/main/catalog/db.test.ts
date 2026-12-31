import Database from 'better-sqlite3'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { mkdirSync } from 'node:fs'
import {
  createShippedCatalog,
  SHIPPED_SCHEMA_VERSIONS,
  type ShippedRow
} from '../../../test/helpers/schema-catalog'
import { createV1Catalog } from '../../../test/helpers/v1-catalog'
import { openCatalog, SCAN_VERSION, SCHEMA_VERSION } from './db'
import {
  EIGHT_TAG_CHARTER,
  EIGHT_TAG_CHARTER_TEXT,
  TAGGED_CHARTER,
  TAGGED_CHARTER_TEXT
} from '../../../test/helpers/marked-up-names'
import { tmpDir } from '../../../test/helpers/tmp'

const tmpDb = (): string => join(tmpDir('db'), 'catalog.db')

/** A user_version 1 catalog carrying one pre-existing path-only row. */
const makeV1Db = (file: string): void =>
  createV1Catalog(file, [
    { path: '/lib/legacy.sng', chartType: 'sng', folderHash: '1700000000000' }
  ])

/** A user_version 2 catalog: the v1 shape plus scanVersion, exactly as M1c left it. */
const makeV2Db = (file: string, rowCount: number): void => {
  createV1Catalog(
    file,
    Array.from({ length: rowCount }, (_, i) => ({
      path: `/lib/legacy-${i}.sng`,
      chartType: 'sng' as const,
      folderHash: '1700000000000'
    }))
  )
  const db = new Database(file)
  db.exec(`ALTER TABLE charts ADD COLUMN scanVersion INTEGER NOT NULL DEFAULT 0`)
  db.pragma('user_version = 2')
  db.close()
}

const columnNames = (db: Database.Database): string[] =>
  (db.pragma('table_info(charts)') as { name: string }[]).map((c) => c.name)

const indexNames = (db: Database.Database): string[] =>
  (
    db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'charts'`)
      .all() as { name: string }[]
  ).map((row) => row.name)

describe('openCatalog', () => {
  it('creates the charts table and FTS index', () => {
    const db = openCatalog(tmpDb())
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type IN ('table','trigger')")
      .all() as Array<{ name: string }>
    const names = tables.map((r) => r.name)
    expect(names).toContain('charts')
    expect(names).toContain('charts_fts')
    expect(names).toContain('charts_ai')
    db.close()
  })
  it('is idempotent (safe to open twice)', () => {
    const file = tmpDb()
    openCatalog(file).close()
    expect(() => openCatalog(file).close()).not.toThrow()
  })
  it('creates the score tables the Clone Hero score files are imported into', () => {
    // Separate tables from `plays`, which is the rule the whole feature rests on: these hold
    // lifetime bests with no dates and a count that already includes every observed play.
    const db = openCatalog(tmpDb())
    const names = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
        name: string
      }[]
    ).map((r) => r.name)
    expect(names).toContain('score_charts')
    expect(names).toContain('score_bests')
    db.close()
  })
  it('adds the score tables to a database that predates them', () => {
    // They are created outside `migrate`, by the CREATE block that runs on every open, so an
    // existing catalog picks them up without a version-gated step.
    const file = tmpDb()
    makeV1Db(file)
    const db = openCatalog(file)
    expect(() => db.prepare('SELECT count(*) FROM score_charts').get()).not.toThrow()
    expect(() => db.prepare('SELECT count(*) FROM score_bests').get()).not.toThrow()
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)
    db.close()
  })
  it('creates the favourites table', () => {
    const db = openCatalog(tmpDb())
    const names = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
        name: string
      }[]
    ).map((r) => r.name)
    expect(names).toContain('favourites')
    db.close()
  })
  it('keys favourites case-insensitively, so one chart cannot be hearted twice', () => {
    // The COLLATE NOCASE on the three key columns, read back off the PRIMARY KEY itself rather
    // than off the DDL: an index that compares case-sensitively is a table where the same chart
    // met on Chorus and in the library is two rows, and one press un-hearts only one of them.
    const db = openCatalog(tmpDb())
    const insert = db.prepare(
      `INSERT OR IGNORE INTO favourites (name, artist, charter, addedAt) VALUES (?, ?, ?, ?)`
    )
    insert.run('Everlong', 'Foo Fighters', 'Neversoft', 'now')
    insert.run('EVERLONG', 'foo fighters', 'NEVERSOFT', 'later')
    expect(db.prepare('SELECT count(*) AS n FROM favourites').get()).toEqual({ n: 1 })
    db.close()
  })
  it('adds the favourites table to a database that predates it, keeping its rows', () => {
    // Created outside `migrate` by the CREATE block that runs on every open, exactly as the score
    // tables are: a new table needs no ALTER, and the version bump is what records the shape.
    const file = tmpDb()
    makeV1Db(file)
    const db = openCatalog(file)
    expect(() => db.prepare('SELECT count(*) FROM favourites').get()).not.toThrow()
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)
    expect(db.prepare('SELECT count(*) AS n FROM charts').get()).toEqual({ n: 1 })
    db.close()
  })
  it('keeps favourites across a close and a re-open', () => {
    const file = tmpDb()
    const first = openCatalog(file)
    first
      .prepare(`INSERT INTO favourites (name, artist, charter, addedAt) VALUES (?, ?, ?, ?)`)
      .run('Everlong', 'Foo Fighters', 'Neversoft', 'now')
    first.close()
    const db = openCatalog(file)
    expect(db.prepare('SELECT count(*) AS n FROM favourites').get()).toEqual({ n: 1 })
    db.close()
  })
  it('creates the setlist tables', () => {
    const db = openCatalog(tmpDb())
    const names = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
        name: string
      }[]
    ).map((r) => r.name)
    expect(names).toContain('setlists')
    expect(names).toContain('setlist_entries')
    db.close()
  })
  it('refuses two setlists by one name, whatever their capitals', () => {
    // The UNIQUE COLLATE NOCASE on `setlists.name`, read off the constraint rather than off the
    // DDL. catalog/setlists.ts checks first so the user gets a sentence, but this is what holds
    // if a second writer ever appears, and a sidebar listing one name twice is unreadable.
    const db = openCatalog(tmpDb())
    const insert = db.prepare(`INSERT INTO setlists (id, name, createdAt) VALUES (?, ?, ?)`)
    insert.run('a', 'Friday night', 'now')
    expect(() => insert.run('b', 'FRIDAY NIGHT', 'now')).toThrow()
    db.close()
  })
  it('keys a setlist entry case-insensitively, so one chart cannot be added twice', () => {
    const db = openCatalog(tmpDb())
    const insert = db.prepare(
      `INSERT OR IGNORE INTO setlist_entries
			 (setlistId, name, artist, charter, position, addedAt) VALUES (?, ?, ?, ?, ?, ?)`
    )
    insert.run('a', 'Everlong', 'Foo Fighters', 'Neversoft', 0, 'now')
    insert.run('a', 'EVERLONG', 'foo fighters', 'NEVERSOFT', 1, 'later')
    expect(db.prepare('SELECT count(*) AS n FROM setlist_entries').get()).toEqual({ n: 1 })
    db.close()
  })
  it('lets two setlists hold the same chart, which the favourites key alone could not', () => {
    // The setlistId in the PRIMARY KEY, proved at the table rather than above it: without it the
    // second of these two INSERTs is the one the first already wrote.
    const db = openCatalog(tmpDb())
    const insert = db.prepare(
      `INSERT OR IGNORE INTO setlist_entries
			 (setlistId, name, artist, charter, position, addedAt) VALUES (?, ?, ?, ?, ?, ?)`
    )
    insert.run('a', 'Everlong', 'Foo Fighters', 'Neversoft', 0, 'now')
    insert.run('b', 'Everlong', 'Foo Fighters', 'Neversoft', 0, 'now')
    expect(db.prepare('SELECT count(*) AS n FROM setlist_entries').get()).toEqual({ n: 2 })
    db.close()
  })
  it('adds the setlist tables to a database that predates them, keeping its rows', () => {
    // Created outside `migrate` by the CREATE block that runs on every open, exactly as the score
    // and favourites tables are. The version bump is what records the shape.
    const file = tmpDb()
    makeV1Db(file)
    const db = openCatalog(file)
    expect(() => db.prepare('SELECT count(*) FROM setlists').get()).not.toThrow()
    expect(() => db.prepare('SELECT count(*) FROM setlist_entries').get()).not.toThrow()
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)
    expect(db.prepare('SELECT count(*) AS n FROM charts').get()).toEqual({ n: 1 })
    db.close()
  })
  it('keeps setlists across a close and a re-open', () => {
    const file = tmpDb()
    const first = openCatalog(file)
    first
      .prepare(`INSERT INTO setlists (id, name, createdAt) VALUES (?, ?, ?)`)
      .run('a', 'F', 'now')
    first
      .prepare(
        `INSERT INTO setlist_entries (setlistId, name, artist, charter, position, addedAt)
				 VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run('a', 'Everlong', 'Foo Fighters', 'Neversoft', 0, 'now')
    first.close()
    const db = openCatalog(file)
    expect(db.prepare('SELECT count(*) AS n FROM setlist_entries').get()).toEqual({ n: 1 })
    db.close()
  })
  it('creates the report tables, and the trigger that ties them to a chart row', () => {
    const db = openCatalog(tmpDb())
    const named = (type: string): string[] =>
      (
        db.prepare('SELECT name FROM sqlite_master WHERE type = ?').all(type) as { name: string }[]
      ).map((r) => r.name)
    expect(named('table')).toEqual(
      expect.arrayContaining(['chart_health', 'chart_issue_codes', 'chart_updates', 'catalog_meta'])
    )
    expect(named('trigger')).toContain('charts_reports_ad')
    expect(named('index')).toContain('chart_issue_codes_chart')
    db.close()
  })
  it('adds the report tables to a database that predates them, keeping its rows', () => {
    // Created by the CREATE block that runs on every open, as favourites and setlists are, so
    // the oldest catalog there is gets them without an ALTER.
    const file = tmpDb()
    makeV1Db(file)
    const db = openCatalog(file)
    for (const table of ['chart_health', 'chart_issue_codes', 'chart_updates', 'catalog_meta']) {
      expect(() => db.prepare(`SELECT count(*) FROM ${table}`).get()).not.toThrow()
    }
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)
    expect(db.prepare('SELECT count(*) AS n FROM charts').get()).toEqual({ n: 1 })
    db.close()
  })
  /**
   * Schema 11 never shipped: it is what a build of this branch from before the report was kept
   * wrote. It is the one catalog that reaches 12 with every column of `charts` already in
   * place, so nothing in `migrate` has an ALTER to do, and the report tables have to arrive
   * anyway. Rebuilt here by taking them back out of a current catalog.
   */
  it('brings a schema 11 catalog up to date, keeping its charts, favourites and dates', () => {
    const file = tmpDb()
    const before = openCatalog(file)
    before
      .prepare(
        `INSERT INTO charts (path, chartType, folderHash, modifiedTime, name, addedAt)
				 VALUES ('/lib/a', 'folder', 'h', 1, 'Everlong', 123)`
      )
      .run()
    before
      .prepare(`INSERT INTO favourites (name, artist, charter, addedAt) VALUES (?, ?, ?, ?)`)
      .run('Everlong', '', '', 'now')
    before.exec(`
			DROP TRIGGER charts_reports_ad;
			DROP TABLE chart_health; DROP TABLE chart_issue_codes;
			DROP TABLE chart_updates; DROP TABLE catalog_meta;
		`)
    before.pragma('user_version = 11')
    before.close()

    const db = openCatalog(file)
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)
    expect(db.prepare('SELECT path, name, addedAt FROM charts').all()).toEqual([
      { path: '/lib/a', name: 'Everlong', addedAt: 123 }
    ])
    expect(db.prepare('SELECT count(*) AS n FROM favourites').get()).toEqual({ n: 1 })
    expect(db.prepare('SELECT count(*) AS n FROM chart_health').get()).toEqual({ n: 0 })
    db.close()
  })
  it('keeps the report across a close and a re-open', () => {
    const file = tmpDb()
    const first = openCatalog(file)
    first
      .prepare(
        `INSERT INTO chart_health (path, stamp, checkVersion, checkedAt) VALUES (?, ?, 1, 5)`
      )
      .run('/lib/a', 's')
    first
      .prepare(
        `INSERT INTO chart_issue_codes (severity, code, chart, grp, findings)
				 VALUES (0, 'noAudio', 1, 'missing', 1)`
      )
      .run()
    first.prepare(`INSERT INTO catalog_meta (key, value) VALUES ('health.checkedAt', '5')`).run()
    first.close()
    const db = openCatalog(file)
    expect(db.prepare('SELECT count(*) AS n FROM chart_health').get()).toEqual({ n: 1 })
    expect(db.prepare('SELECT count(*) AS n FROM chart_issue_codes').get()).toEqual({ n: 1 })
    expect(db.prepare('SELECT value FROM catalog_meta').get()).toEqual({ value: '5' })
    db.close()
  })
  it('enables WAL mode', () => {
    const db = openCatalog(tmpDb())
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal')
    db.close()
  })
})

describe('scanVersion migration', () => {
  it('creates a fresh database with the scanVersion column at the current user_version', () => {
    const db = openCatalog(tmpDb())
    expect(columnNames(db)).toContain('scanVersion')
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)
    db.close()
  })

  it('adds scanVersion to a v1 database, preserving existing rows at version 0', () => {
    const file = tmpDb()
    makeV1Db(file)
    const db = openCatalog(file)
    expect(columnNames(db)).toContain('scanVersion')
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)
    const rows = db.prepare(`SELECT path, scanVersion FROM charts`).all()
    // The pre-existing row survives and lands below SCAN_VERSION, so it gets re-parsed.
    expect(rows).toEqual([{ path: '/lib/legacy.sng', scanVersion: 0 }])
    db.close()
  })

  it('is idempotent: migrating an already-migrated database is a no-op', () => {
    const file = tmpDb()
    makeV1Db(file)
    openCatalog(file).close()
    expect(() => openCatalog(file).close()).not.toThrow()
    const db = openCatalog(file)
    expect(columnNames(db).filter((c) => c === 'scanVersion')).toHaveLength(1)
    expect(db.prepare(`SELECT count(*) AS n FROM charts`).get()).toEqual({ n: 1 })
    db.close()
  })
})

describe('full chart data migration', () => {
  it('adds the M5 columns to a v2 database without dropping rows', () => {
    const file = tmpDb()
    makeV2Db(file, 3)
    const db = openCatalog(file)
    const cols = columnNames(db)
    expect(cols).toContain('albumArtMd5')
    expect(cols).toContain('instruments')
    expect(cols).toContain('noteCounts')
    expect(cols).toContain('previewStartTime')
    expect(db.prepare('SELECT COUNT(*) AS n FROM charts').get()).toEqual({ n: 3 })
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)
    db.close()
  })

  // The update checker reads these two off the catalog rather than re-parsing every chart, so a
  // database that predates them has to gain them on open. Otherwise the columns exist only for
  // libraries scanned after this build and the feature silently does nothing on an older one.
  it('adds the update-matching hash columns to a v2 database', () => {
    const file = tmpDb()
    makeV2Db(file, 1)
    const db = openCatalog(file)
    const cols = columnNames(db)
    expect(cols).toContain('chartHash')
    expect(cols).toContain('tempoMapHash')
    expect(db.prepare('SELECT COUNT(*) AS n FROM charts').get()).toEqual({ n: 1 })
    db.close()
  })

  // The spot-checks above name four columns; this pins all of them, so ADDED_COLUMNS and
  // CREATE TABLE cannot drift apart as later milestones add fields to both.
  it('migrates to exactly the shape CREATE TABLE produces', () => {
    const file = tmpDb()
    makeV2Db(file, 1)
    const migrated = openCatalog(file)
    const fresh = openCatalog(tmpDb())
    expect(columnNames(migrated).sort()).toEqual(columnNames(fresh).sort())
    migrated.close()
    fresh.close()
  })

  /**
   * The identity index, on both of the shapes a user can arrive with.
   *
   * It is an expression index over the four stripped columns, which a database written before
   * schema 6 does not have at all until the ALTERs have run, so it cannot be created in
   * openCatalog's CREATE block the way an ordinary index could. That is the same trap
   * charts_checksum is in, and the reason both are created in migrate().
   */
  it('creates the identity index on a fresh database and on a v1 one', () => {
    const fresh = openCatalog(tmpDb())
    expect(indexNames(fresh)).toContain('charts_meta')
    fresh.close()

    const file = tmpDb()
    makeV1Db(file)
    const migrated = openCatalog(file)
    expect(indexNames(migrated)).toContain('charts_meta')
    // The row a v1 database arrives with is in the index, not merely alongside it: CREATE INDEX
    // fills it completely, which is the whole reason this needs no SCAN_VERSION bump.
    expect(
      migrated
        .prepare(
          `SELECT path FROM charts
					 WHERE COALESCE(COALESCE(nameStripped, name), '') = '' COLLATE NOCASE`
        )
        .all()
    ).toEqual([{ path: '/lib/legacy.sng' }])
    migrated.close()
  })

  it('leaves a database written by a newer build at its own version', () => {
    const file = tmpDb()
    openCatalog(file).close()
    const ahead = new Database(file)
    // Deliberately ahead of this build, not merely equal to it: the point is that migrate()
    // never stamps its own version over a higher one.
    ahead.pragma(`user_version = ${SCHEMA_VERSION + 1}`)
    ahead.close()
    const db = openCatalog(file)
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION + 1)
    db.close()
  })
})

/**
 * The catalog stores a readable twin of the four text columns Clone Hero renders markup in, and
 * the interesting half is the state a user is in between installing this build and rescanning.
 * That state is not a window: nothing starts a scan on its own (only the Scan button, the
 * onboarding screen, and a filesystem change under a library root), so a catalog left waiting for
 * a rescan waits indefinitely. Hence the backfill these pin, which runs on open instead.
 */
describe('stripped name migration', () => {
  /** A pre-column catalog holding the two names verbatim, exactly as a user's does. */
  const makeMarkedUpV1Db = (file: string): void =>
    createV1Catalog(file, [
      {
        path: '/lib/firestarter',
        chartType: 'folder',
        folderHash: 'h1',
        name: `${TAGGED_CHARTER} theme`,
        artist: 'The Prodigy',
        charter: EIGHT_TAG_CHARTER
      },
      { path: '/lib/plain', chartType: 'folder', folderHash: 'h2', name: 'Everlong' }
    ])

  const search = (db: Database.Database, term: string): string[] =>
    (
      db
        .prepare(
          `SELECT charts.path AS p FROM charts_fts JOIN charts ON charts.id = charts_fts.rowid
					 WHERE charts_fts MATCH ? ORDER BY charts.path`
        )
        .all(`"${term}"*`) as { p: string }[]
    ).map((r) => r.p)

  it('fills the stripped columns for rows that predate them, without touching the raw text', () => {
    const file = tmpDb()
    makeMarkedUpV1Db(file)
    const db = openCatalog(file)
    const row = db
      .prepare(`SELECT name, charter, nameStripped, charterStripped FROM charts WHERE path = ?`)
      .get('/lib/firestarter')
    expect(row).toEqual({
      name: `${TAGGED_CHARTER} theme`,
      charter: EIGHT_TAG_CHARTER,
      nameStripped: `${TAGGED_CHARTER_TEXT} theme`,
      charterStripped: EIGHT_TAG_CHARTER_TEXT
    })
    db.close()
  })

  it('rebuilds the search index over the stripped names', () => {
    const file = tmpDb()
    makeMarkedUpV1Db(file)
    const db = openCatalog(file)
    // The name on screen, which the raw index could not answer: every letter of the charter was
    // its own token, and `color` was a term the whole library shared.
    expect(search(db, EIGHT_TAG_CHARTER_TEXT)).toEqual(['/lib/firestarter'])
    expect(search(db, 'color')).toEqual([])
    expect(search(db, 'Everlong')).toEqual(['/lib/plain'])
    db.close()
  })

  it('leaves a null name with a null stripped twin, and does not rewrite it on every open', () => {
    const file = tmpDb()
    createV1Catalog(file, [{ path: '/lib/nameless.sng', chartType: 'sng', folderHash: 'h' }])
    openCatalog(file).close()
    const db = openCatalog(file)
    expect(db.prepare(`SELECT name, nameStripped FROM charts`).get()).toEqual({
      name: null,
      nameStripped: null
    })
    // A row that keeps matching the backfill's WHERE would be rewritten, and re-indexed, by every
    // open the user ever performs.
    expect(db.prepare(`SELECT changes() AS n`).get()).toEqual({ n: 0 })
    db.close()
  })

  it('swaps the index onto the view exactly once', () => {
    const file = tmpDb()
    makeMarkedUpV1Db(file)
    openCatalog(file).close()
    openCatalog(file).close()
    const db = openCatalog(file)
    const sql = db
      .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'charts_fts'`)
      .get() as { sql: string }
    expect(sql.sql).toContain("content='charts_search'")
    expect(search(db, EIGHT_TAG_CHARTER_TEXT)).toEqual(['/lib/firestarter'])
    db.close()
  })

  /**
   * What a build that predates schema 6 leaves behind if it is installed over one that does not:
   * rows with a null stripped column in a catalog whose user_version is already 6. A
   * version-gated backfill would never look at them again.
   */
  describe('a row written by an older build', () => {
    const insertRaw = (file: string): void => {
      const raw = new Database(file)
      raw
        .prepare(
          `INSERT INTO charts (path, chartType, name, charter, folderHash, modifiedTime)
					 VALUES (?, 'folder', ?, ?, 'h', 1)`
        )
        .run('/lib/late', `${TAGGED_CHARTER} theme`, EIGHT_TAG_CHARTER)
      raw.close()
    }

    it('stays searchable by its raw name until the next open', () => {
      const file = tmpDb()
      openCatalog(file).close()
      insertRaw(file)
      const db = new Database(file)
      // Not openCatalog: that would backfill. This is the state the user is actually in while
      // the older build is the one running.
      expect(search(db, 'SirMonkfish')).toEqual(['/lib/late'])
      expect(db.prepare(`SELECT nameStripped FROM charts`).get()).toEqual({ nameStripped: null })
      db.close()
    })

    it('is repaired by the next open, index included', () => {
      const file = tmpDb()
      openCatalog(file).close()
      insertRaw(file)
      const db = openCatalog(file)
      expect(db.prepare(`SELECT nameStripped, charterStripped FROM charts`).get()).toEqual({
        nameStripped: `${TAGGED_CHARTER_TEXT} theme`,
        charterStripped: EIGHT_TAG_CHARTER_TEXT
      })
      expect(search(db, EIGHT_TAG_CHARTER_TEXT)).toEqual(['/lib/late'])
      expect(search(db, 'color')).toEqual([])
      db.close()
    })
  })
})

/**
 * Schema 11 against the catalogs users actually have.
 *
 * `test/fixtures/catalog-schemas/` holds `sqlite_master` as each published revision's own
 * `openCatalog` wrote it, so these open the real thing at every version from 0.1.0's 4 to the
 * 12 that 0.5.0 shipped, and not a shape rebuilt from this revision's memory of it.
 */
describe('a catalog left behind by every published schema version', () => {
  const NOW = Date.UTC(2026, 11, 29, 12)
  const rows: ShippedRow[] = [
    {
      path: '/lib/firestarter',
      chartType: 'folder',
      modifiedTime: NOW - 5_000,
      name: `${TAGGED_CHARTER} theme`,
      artist: 'The Prodigy',
      charter: EIGHT_TAG_CHARTER,
      genre: '<color=#ff0000>Big Beat</color>'
    },
    { path: '/lib/plain.sng', chartType: 'sng', modifiedTime: NOW - 9_000, name: 'Everlong' },
    { path: '/lib/untitled', chartType: 'folder', modifiedTime: NOW - 7_000 }
  ]

  for (const version of SHIPPED_SCHEMA_VERSIONS) {
    describe(`version ${version}`, () => {
      const open = (): Database.Database => {
        const file = tmpDb()
        createShippedCatalog(file, version, rows)
        return openCatalog(file, { now: () => NOW, pathCreatedAt: () => null })
      }

      it('opens into exactly the shape a fresh catalog has, at the current version', () => {
        const db = open()
        const fresh = openCatalog(tmpDb())
        expect(columnNames(db).sort()).toEqual(columnNames(fresh).sort())
        expect(indexNames(db).sort()).toEqual(indexNames(fresh).sort())
        expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)
        const tables = (d: Database.Database): string[] =>
          (
            d
              .prepare(`SELECT name FROM sqlite_master WHERE type IN ('table', 'view', 'trigger')`)
              .all() as { name: string }[]
          )
            .map((r) => r.name)
            .sort()
        expect(tables(db)).toEqual(tables(fresh))
        db.close()
        fresh.close()
      })

      it('keeps every row, and what each one said', () => {
        const db = open()
        expect(
          db.prepare(`SELECT path, name, charter, genre FROM charts ORDER BY path`).all()
        ).toEqual([
          {
            path: '/lib/firestarter',
            name: `${TAGGED_CHARTER} theme`,
            charter: EIGHT_TAG_CHARTER,
            genre: '<color=#ff0000>Big Beat</color>'
          },
          { path: '/lib/plain.sng', name: 'Everlong', charter: null, genre: null },
          { path: '/lib/untitled', name: null, charter: null, genre: null }
        ])
        db.close()
      })

      it('leaves the rows at the scan version they had, so nothing is re-read', () => {
        // The claim SCAN_VERSION's comment makes for schema 11, held to: the migration fills
        // every new column that can be filled without a scan, and asks for no scan to do it.
        expect(SCAN_VERSION).toBe(7)
        const db = open()
        expect(db.prepare(`SELECT DISTINCT scanVersion AS v FROM charts`).all()).toEqual([{ v: 7 }])
        db.close()
      })

      it('finds a chart by the name on screen', () => {
        const db = open()
        const found = db
          .prepare(
            `SELECT charts.path AS p FROM charts_fts JOIN charts ON charts.id = charts_fts.rowid
						 WHERE charts_fts MATCH ?`
          )
          .all(`"${EIGHT_TAG_CHARTER_TEXT}"*`)
        expect(found).toEqual([{ p: '/lib/firestarter' }])
        db.close()
      })

      it('dates every row, strips every genre, and measures nothing', () => {
        const db = open()
        expect(
          db
            .prepare(
              `SELECT path, addedAt, genreStripped, sizeBytes, videoBytes FROM charts ORDER BY path`
            )
            .all()
        ).toEqual([
          {
            path: '/lib/firestarter',
            addedAt: NOW - 5_000,
            genreStripped: 'Big Beat',
            sizeBytes: null,
            videoBytes: null
          },
          {
            path: '/lib/plain.sng',
            addedAt: NOW - 9_000,
            genreStripped: null,
            sizeBytes: null,
            videoBytes: null
          },
          {
            path: '/lib/untitled',
            addedAt: NOW - 7_000,
            genreStripped: null,
            sizeBytes: null,
            videoBytes: null
          }
        ])
        db.close()
      })

      it('enters each titled chart under its readable names, and the untitled one not at all', () => {
        // Readable even from a version that predates the stripped columns: the entry is made
        // after the backfill that computes them, or this chart would be entered under eight
        // colour tags and no later scan of it would find the entry.
        const db = open()
        expect(
          db.prepare(`SELECT name, artist, charter, addedAt FROM chart_added ORDER BY name`).all()
        ).toEqual([
          { name: 'Everlong', artist: '', charter: '', addedAt: NOW - 9_000 },
          {
            name: `${TAGGED_CHARTER_TEXT} theme`,
            artist: 'The Prodigy',
            charter: EIGHT_TAG_CHARTER_TEXT,
            addedAt: NOW - 5_000
          }
        ])
        db.close()
      })

      /**
       * The trigger is created by the same block as the tables, so a catalog from any version
       * has it from its first open. This is the property it exists for, checked on a database
       * that did not have it a moment ago: a chart's reports go in the statement that removes
       * its row, and nobody else's do.
       */
      it("drops a chart's reports with its row, and only that chart's", () => {
        const db = open()
        const health = db.prepare(
          `INSERT INTO chart_health (path, stamp, checkVersion, checkedAt)
					 VALUES (?, 's', 1, 1) RETURNING id`
        )
        const code = db.prepare(
          `INSERT INTO chart_issue_codes (severity, code, chart, grp, findings)
					 VALUES (0, 'noAudio', ?, 'missing', 1)`
        )
        const update = db.prepare(
          `INSERT INTO chart_updates (path, chartHash, verdict, checkedAt)
					 VALUES (?, 'h', 'current', 1)`
        )
        const ids = new Map<string, number>()
        for (const path of ['/lib/firestarter', '/lib/plain.sng']) {
          const { id } = health.get(path) as { id: number }
          ids.set(path, id)
          code.run(id)
          update.run(path)
        }

        db.prepare('DELETE FROM charts WHERE path = ?').run('/lib/firestarter')

        for (const table of ['chart_health', 'chart_updates']) {
          expect(db.prepare(`SELECT path FROM ${table}`).all()).toEqual([
            { path: '/lib/plain.sng' }
          ])
        }
        expect(db.prepare('SELECT chart FROM chart_issue_codes').all()).toEqual([
          { chart: ids.get('/lib/plain.sng') }
        ])
        db.close()
      })

      it('changes nothing the second time it is opened', () => {
        const file = tmpDb()
        createShippedCatalog(file, version, rows)
        openCatalog(file, { now: () => NOW, pathCreatedAt: () => null }).close()
        const before = new Database(file)
        const snapshot = before.prepare(`SELECT * FROM charts ORDER BY path`).all()
        const entries = before.prepare(`SELECT * FROM chart_added ORDER BY name`).all()
        before.close()
        // A different clock and different evidence, both earlier: a second open that
        // re-estimated would move every date.
        const db = openCatalog(file, { now: () => NOW - 60_000, pathCreatedAt: () => 1 })
        expect(db.prepare(`SELECT changes() AS n`).get()).toEqual({ n: 0 })
        expect(db.prepare(`SELECT * FROM charts ORDER BY path`).all()).toEqual(snapshot)
        expect(db.prepare(`SELECT * FROM chart_added ORDER BY name`).all()).toEqual(entries)
        db.close()
      })
    })
  }
})

/**
 * What a library sees the first time 0.5 opens it: when each chart was added.
 *
 * Nothing recorded that before schema 11, so the migration has to estimate it, and the estimate
 * that makes the feature useless is the easy one: every chart dated at the moment of the
 * upgrade. catalog/added.ts says what is used instead and why. The clock and the filesystem are
 * both handed in here, so each case states its evidence and nothing depends on the disk the
 * suite happens to run on.
 */
describe('dating the charts of a catalog that predates the added date', () => {
  const NOW = Date.UTC(2026, 11, 29, 12)
  const DAY = 86_400_000

  const migrate = (
    rows: ShippedRow[],
    created: Record<string, number | null> = {}
  ): Database.Database => {
    const file = tmpDb()
    createShippedCatalog(file, 10, rows)
    return openCatalog(file, { now: () => NOW, pathCreatedAt: (path) => created[path] ?? null })
  }

  const dates = (db: Database.Database): Record<string, number | null> =>
    Object.fromEntries(
      (
        db.prepare(`SELECT path, addedAt FROM charts`).all() as { path: string; addedAt: number }[]
      ).map((r) => [r.path, r.addedAt])
    )

  const chart = (path: string, name: string | null, modifiedTime: number): ShippedRow => ({
    path,
    chartType: 'folder',
    name,
    artist: name === null ? null : 'Rush',
    charter: name === null ? null : 'Ann',
    modifiedTime
  })

  it('uses the creation time of the path when that is the earlier evidence', () => {
    // The ordinary case, and the reason the migration looks at the disk at all. Every one of
    // these rows was last written on the same afternoon (a SCAN_VERSION bump rewrites the whole
    // library), and the charts arrived over two years.
    const rescanned = NOW - 30 * DAY
    const db = migrate(
      [
        chart('/lib/a', 'A', rescanned),
        chart('/lib/b', 'B', rescanned + 1),
        chart('/lib/c', 'C', rescanned + 2)
      ],
      { '/lib/a': NOW - 700 * DAY, '/lib/b': NOW - 400 * DAY, '/lib/c': NOW - 31 * DAY }
    )
    expect(dates(db)).toEqual({
      '/lib/a': NOW - 700 * DAY,
      '/lib/b': NOW - 400 * DAY,
      '/lib/c': NOW - 31 * DAY
    })
    db.close()
  })

  it('uses the time the row was last written when that is earlier than the path', () => {
    // A library copied to a new disk last week: every path was created then, and Encore had
    // already read each chart months before.
    const db = migrate([chart('/lib/a', 'A', NOW - 200 * DAY)], { '/lib/a': NOW - 7 * DAY })
    expect(dates(db)).toEqual({ '/lib/a': NOW - 200 * DAY })
    db.close()
  })

  it('falls back to the time the row was written when the path cannot be read', () => {
    // An unplugged library drive at the moment of the upgrade. Not today, and not null.
    const db = migrate([chart('/lib/a', 'A', NOW - 200 * DAY)])
    expect(dates(db)).toEqual({ '/lib/a': NOW - 200 * DAY })
    db.close()
  })

  it('does not date the whole library today', () => {
    const db = migrate(
      Array.from({ length: 50 }, (_, i) => chart(`/lib/${i}`, `Song ${i}`, NOW - (i + 1) * DAY))
    )
    const all = Object.values(dates(db))
    expect(all.filter((at) => at === NOW)).toEqual([])
    expect(new Set(all).size).toBe(50)
    db.close()
  })

  it('refuses evidence from the future, and a time that is no time', () => {
    // A clock that was wrong when the file was made, and a filesystem that reports zero for a
    // birth time it does not keep. Either one taken at face value sorts the chart to the wrong
    // end of the library for good.
    const db = migrate(
      [chart('/lib/future', 'A', NOW - 3 * DAY), chart('/lib/zero', 'B', NOW - 4 * DAY)],
      { '/lib/future': NOW + DAY, '/lib/zero': 0 }
    )
    expect(dates(db)).toEqual({ '/lib/future': NOW - 3 * DAY, '/lib/zero': NOW - 4 * DAY })
    db.close()
  })

  it('dates a row at the upgrade itself when it has no usable evidence at all', () => {
    const db = migrate([chart('/lib/a', 'A', NOW + 5 * DAY)])
    expect(dates(db)).toEqual({ '/lib/a': NOW })
    db.close()
  })

  it('gives every copy of one chart the earliest date among them', () => {
    // One chart, three paths, and the names differ only in capitals and markup. The identity
    // every other feature uses says that is one chart, so it has one date.
    const db = migrate(
      [
        chart('/lib/copy-1', 'YYZ', NOW - 10 * DAY),
        chart('/lib/copy-2', 'yyz', NOW - 90 * DAY),
        { ...chart('/lib/copy-3', '<b>YYZ</b>', NOW - 40 * DAY) }
      ],
      { '/lib/copy-1': NOW - 5 * DAY }
    )
    expect(dates(db)).toEqual({
      '/lib/copy-1': NOW - 90 * DAY,
      '/lib/copy-2': NOW - 90 * DAY,
      '/lib/copy-3': NOW - 90 * DAY
    })
    expect(db.prepare(`SELECT addedAt FROM chart_added`).all()).toEqual([
      { addedAt: NOW - 90 * DAY }
    ])
    db.close()
  })

  it('dates two untitled charts separately, and enters neither', () => {
    const db = migrate([
      chart('/lib/one', null, NOW - 10 * DAY),
      chart('/lib/two', null, NOW - 20 * DAY)
    ])
    expect(dates(db)).toEqual({ '/lib/one': NOW - 10 * DAY, '/lib/two': NOW - 20 * DAY })
    expect(db.prepare(`SELECT count(*) AS n FROM chart_added`).get()).toEqual({ n: 0 })
    db.close()
  })

  it('reads the real filesystem when nothing is handed in', () => {
    // The one case here that touches the disk, to hold the default to the same contract the
    // injected one is held to: a folder made a moment ago is dated a moment ago, and not at
    // the year-old time its row claims.
    const dir = join(tmpDir('added'), 'chart')
    const before = Date.now()
    mkdirSync(dir)
    const file = tmpDb()
    createShippedCatalog(file, 10, [
      chart(dir, 'A', before - 400 * DAY),
      chart('/lib/gone', 'B', before - 400 * DAY)
    ])
    const db = openCatalog(file)
    const all = dates(db)
    // The row's own time is the earlier evidence for both, so both land on it: the folder's
    // creation a moment ago does not pull the first one forward.
    expect(all[dir]).toBe(before - 400 * DAY)
    expect(all['/lib/gone']).toBe(before - 400 * DAY)
    db.close()

    const second = tmpDb()
    createShippedCatalog(second, 10, [chart(dir, 'A', before + 400 * DAY)])
    const fromDisk = openCatalog(second)
    const at = dates(fromDisk)[dir] as number
    // Here the row's time is unusable (it is in the future), so the folder's own creation is
    // all there is. Two seconds of slack below for filesystems that keep whole seconds.
    expect(at).toBeGreaterThanOrEqual(before - 2_000)
    expect(at).toBeLessThanOrEqual(Date.now())
    fromDisk.close()
  })

  /**
   * A build that predates schema 11 installed over this one. It inserts rows knowing nothing
   * about `addedAt`, in a catalog whose user_version is already 11, so a version-gated
   * migration would never look at them again.
   */
  describe('a row written since by an older build', () => {
    const insertRaw = (file: string, path: string, name: string, modifiedTime: number): void => {
      const raw = new Database(file)
      raw
        .prepare(
          `INSERT INTO charts (path, chartType, name, artist, charter, folderHash, modifiedTime)
					 VALUES (?, 'folder', ?, 'Rush', 'Ann', 'h', ?)`
        )
        .run(path, name, modifiedTime)
      raw.close()
    }

    it('is dated by the next open, from the same evidence', () => {
      const file = tmpDb()
      openCatalog(file).close()
      insertRaw(file, '/lib/late', 'Late', NOW - 3 * DAY)
      const db = openCatalog(file, { now: () => NOW, pathCreatedAt: () => null })
      expect(dates(db)).toEqual({ '/lib/late': NOW - 3 * DAY })
      expect(db.prepare(`SELECT name, addedAt FROM chart_added`).all()).toEqual([
        { name: 'Late', addedAt: NOW - 3 * DAY }
      ])
      db.close()
    })

    it('gets its own date back when the older build only moved a chart this one had dated', () => {
      // The older build's scan deleted the row at the old path and inserted one at the new
      // path, today. The names still have their entry, and the entry is what the chart gets.
      const file = tmpDb()
      createShippedCatalog(file, 10, [chart('/lib/old-place', 'YYZ', NOW - 300 * DAY)])
      openCatalog(file, { now: () => NOW, pathCreatedAt: () => null }).close()
      const raw = new Database(file)
      raw.prepare(`DELETE FROM charts WHERE path = ?`).run('/lib/old-place')
      raw.close()
      insertRaw(file, '/lib/new-place', 'YYZ', NOW)
      const db = openCatalog(file, { now: () => NOW, pathCreatedAt: () => NOW })
      expect(dates(db)).toEqual({ '/lib/new-place': NOW - 300 * DAY })
      db.close()
    })
  })
})
