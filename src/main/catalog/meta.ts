import type { CatalogDb } from './db'

/**
 * Single values about the catalog as a whole, kept in `catalog_meta`.
 *
 * Two features write here, the issue report (catalog/health.ts) and the library-wide update
 * check (updates/library-store.ts), and both store the same kind of thing: when something last
 * finished, and by which rules. Values are text because that is what both of them have; a caller
 * that keeps a number parses it, and treats one that does not parse as absent.
 */
export function readMeta(db: CatalogDb, key: string): string | null {
  const row = db.prepare('SELECT value FROM catalog_meta WHERE key = ?').get(key) as
    { value: string } | undefined
  return row?.value ?? null
}

export function writeMeta(db: CatalogDb, key: string, value: string): void {
  db.prepare(
    'INSERT INTO catalog_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value)
}

export function deleteMeta(db: CatalogDb, key: string): void {
  db.prepare('DELETE FROM catalog_meta WHERE key = ?').run(key)
}

/** A stored time in milliseconds, or null when the key is absent or holds something else. */
export function readMetaTime(db: CatalogDb, key: string): number | null {
  const raw = readMeta(db, key)
  if (raw === null) return null
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : null
}
