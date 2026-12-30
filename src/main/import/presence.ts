import { existsSync } from 'node:fs'
import { chartKey, namesAChart } from '../../shared/chart-key'
import { stripRichText } from '../../shared/format'
import { identityColumn, type CatalogDb } from '../catalog/db'
import type { ChartInspection } from './inspect'

/**
 * Whether the library already holds a chart, and in what sense.
 *
 * Three answers, because "already there" is two different things and an import does something
 * different about each:
 *
 * - `identical`: a chart in the library has the same two multiplayer identities. It is the
 *   same notes read under the same seven gameplay keys, so Clone Hero cannot tell the two
 *   apart and nothing would be gained by a second one. This is asked first and does not look
 *   at names at all, which is deliberate: a copy whose `song.ini` title was tidied is still
 *   the chart the user has.
 * - `other-version`: the three readable names match (shared/chart-key.ts, the same question the
 *   heart and Hide owned ask) and the identities do not. A charter's update, or the older chart
 *   it replaced. Encore cannot say which of the two is newer, because neither carries a version
 *   and file dates say when a copy was made.
 * - `absent`.
 *
 * A row counts only if its chart is still on disk. The catalog is as old as the last scan, and
 * a chart the user deleted in a file manager a minute ago still has its row; refusing to import
 * a chart because of a copy that is gone would be the catalog arguing with the disk.
 */
export type Presence =
  | { kind: 'absent' }
  | { kind: 'identical'; path: string; label: string }
  | { kind: 'other-version'; path: string }

interface PresenceRow {
  path: string
  name: string | null
  artist: string | null
}

const IDENTICAL_SQL = `SELECT path, name, artist FROM charts
	 WHERE cloneHeroChecksum = ? AND chartHash = ?
	 ORDER BY path`

const SAME_NAMES_SQL = `SELECT path, name, artist FROM charts
	 WHERE ${identityColumn('name')} = ? COLLATE NOCASE
	 AND ${identityColumn('artist')} = ? COLLATE NOCASE
	 AND ${identityColumn('charter')} = ? COLLATE NOCASE
	 ORDER BY path`

/** "Artist - Song" as a person would say it, or whatever of the two the chart has. */
export function chartLabel(
  meta: { name?: string | null; artist?: string | null },
  fallback: string
): string {
  const name = stripRichText(meta.name)
  const artist = stripRichText(meta.artist)
  if (name === '') return fallback
  return artist === '' ? name : `${artist} - ${name}`
}

export function findInLibrary(
  db: CatalogDb,
  chart: ChartInspection,
  exists: (path: string) => boolean = existsSync
): Presence {
  if (chart.cloneHeroChecksum !== null && chart.chartHash !== null) {
    const rows = db
      .prepare(IDENTICAL_SQL)
      .all(chart.cloneHeroChecksum, chart.chartHash) as PresenceRow[]
    const held = rows.find((row) => exists(row.path))
    if (held !== undefined) {
      return { kind: 'identical', path: held.path, label: chartLabel(held, held.path) }
    }
  }
  const key = chartKey(chart)
  // A chart with no title has no name to be matched by: every untitled chart would be one chart.
  if (!namesAChart(key)) return { kind: 'absent' }
  const rows = db.prepare(SAME_NAMES_SQL).all(key.name, key.artist, key.charter) as PresenceRow[]
  const held = rows.find((row) => exists(row.path))
  return held === undefined ? { kind: 'absent' } : { kind: 'other-version', path: held.path }
}
