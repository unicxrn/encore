import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripRichText } from '../../src/shared/format'

/**
 * Every schema version a published build created a catalog at.
 *
 * 0.1.0 shipped at 4, so 4 is where the repository's history starts; `v1-catalog.ts` covers the
 * shape before that by hand. Each fixture in `test/fixtures/catalog-schemas/` is `sqlite_master`
 * as the revision that introduced the version wrote it, produced by running that revision's own
 * `openCatalog` and dumping the result, so a migration test opens the database a user really
 * has and not one reconstructed from this revision's idea of what the old one looked like.
 *
 * Adding a version: build a catalog with the revision that ships it, dump
 * `SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid` without the
 * `charts_fts_*` shadow tables, and add the number here.
 */
export const SHIPPED_SCHEMA_VERSIONS = [4, 5, 6, 7, 8, 9, 10, 12] as const
export type ShippedSchemaVersion = (typeof SHIPPED_SCHEMA_VERSIONS)[number]

const SCHEMA_DIR = join(fileURLToPath(new URL('.', import.meta.url)), '../fixtures/catalog-schemas')

/** A chart row as any of those builds could have written it: columns every version has. */
export interface ShippedRow {
  path: string
  chartType: 'folder' | 'sng'
  /** `Date.now()` when the scanner last wrote the row. See `estimateAddedAt` on why it matters. */
  modifiedTime: number
  name?: string | null
  artist?: string | null
  album?: string | null
  charter?: string | null
  genre?: string | null
}

/** The first version whose scanner wrote the four stripped twins beside the raw text. */
const STRIPPED_SINCE = 6

/**
 * Create and close a catalog exactly as a build at `version` left it, holding `rows`.
 *
 * From schema 6 on the four stripped columns are written with each row, because that is what
 * the build's own upsert did: leaving them null would be the state of a row written by an OLDER
 * build, which is a different fixture and one db.test.ts already has.
 */
export function createShippedCatalog(
  file: string,
  version: ShippedSchemaVersion,
  rows: ShippedRow[] = []
): void {
  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.exec(readFileSync(join(SCHEMA_DIR, `v${version}.sql`), 'utf8'))
  db.pragma(`user_version = ${version}`)
  const stripped = version >= STRIPPED_SINCE
  const columns = [
    'path',
    'chartType',
    'folderHash',
    'modifiedTime',
    'scanVersion',
    'name',
    'artist',
    'album',
    'charter',
    'genre',
    ...(stripped ? ['nameStripped', 'artistStripped', 'albumStripped', 'charterStripped'] : [])
  ]
  const insert = db.prepare(
    `INSERT INTO charts (${columns.join(', ')}) VALUES (${columns.map((c) => `@${c}`).join(', ')})`
  )
  const twin = (value: string | null | undefined): string | null =>
    value == null ? null : stripRichText(value)
  for (const row of rows) {
    insert.run({
      folderHash: 'h',
      scanVersion: 7,
      name: null,
      artist: null,
      album: null,
      charter: null,
      genre: null,
      ...row,
      nameStripped: twin(row.name),
      artistStripped: twin(row.artist),
      albumStripped: twin(row.album),
      charterStripped: twin(row.charter)
    })
  }
  db.close()
}
