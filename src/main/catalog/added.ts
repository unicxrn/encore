import { statSync } from 'node:fs'
import type Database from 'better-sqlite3'
import { chartKey, namesAChart } from '../../shared/chart-key'
import type { CatalogDb } from './db'

/**
 * When a chart was added to the library, and how that survives everything a scan does to a row.
 *
 * ## What "added" means
 *
 * The earliest moment Encore can show the chart was in the library. For a chart Encore meets for
 * the first time that is the earlier of two things: the moment of the scan that met it, and the
 * creation time the filesystem records for the chart's own folder or `.sng`. After that the date
 * never moves.
 *
 * The scan time alone is the obvious meaning and is wrong for most charts, because nothing scans
 * on launch. A scan runs when the user presses Scan, when the watcher sees a change while Encore
 * is open, and at onboarding. Charts dropped into the library with Encore closed are all met by
 * whichever scan comes next, possibly weeks later and all in the same second. The creation time
 * is what spreads them back out, and it is also what a first scan of an existing library and a
 * scan after a deleted catalog both read, so neither one dates every chart "today".
 *
 * ## Whose date it is
 *
 * The chart's, not the row's. `charts.path` is the row's key and the scanner deletes the row
 * whenever the path stops existing, so a date kept only there would be lost to a reorganised
 * folder, a `.sng` replacing a folder, and a library drive that was not plugged in for one scan
 * (scanLibrary deletes every row under a root that walks to nothing). So the date is kept in
 * `chart_added`, keyed by the three readable names shared/chart-key.ts settled on for the heart
 * and the setlist, and no scan ever deletes from it. `charts.addedAt` is a copy of that entry,
 * there so sorting and filtering are a column read and not a join per row.
 *
 * What each thing that happens to a chart does:
 *
 * - **A rescan** rewrites the row at the same path. The names still have their entry, so the
 *   date is the one already there.
 * - **A move** deletes the row and writes one at the new path. Same names, same entry.
 * - **A newer version downloaded again** is a different file, often at a different path, under
 *   the same three names. Same entry: the chart was updated, not added, and a "Recently added"
 *   shelf that refilled whenever a charter published a fix would be a list of Chorus's news.
 * - **A metadata edit** changes the names at an unchanged path. If the new names have no entry
 *   the row keeps its date and the new names are entered under it, so the edit moves nothing.
 *   If they already have one, the chart has become a chart the library already knew, and it
 *   takes that chart's date: the entry wins, which is what keeps every copy of one chart on one
 *   date.
 *
 * ## What it gets wrong, and why that way round
 *
 * - A chart removed and downloaded again a year later reads its first date, not the second.
 *   Nothing on disk separates that from a move, both being a path that vanishes and the same
 *   names turning up later, and forgetting on removal would re-date a whole library the first
 *   time a drive was unplugged during a scan.
 * - A second copy of a chart reads the first copy's date. Same reason as the heart: it is one
 *   chart.
 * - A chart with no title has no entry, because every untitled chart would share one. Its date
 *   lives on its row alone, so it survives a rescan and is worked out afresh after a move. The
 *   creation time usually gives the same answer back, since a rename keeps it.
 * - A chart staged somewhere else on the same filesystem and moved in later carries the creation
 *   time of its staging, because a rename keeps that too. It reads as added when it was unpacked
 *   and not when it was moved in.
 * - Deleting the catalog loses every entry. The rebuilt dates come from creation times again,
 *   which is the same evidence, so most charts get the same date back; one that Encore had
 *   repacked since (see `pathCreatedAt`) gets the date of the repack.
 */

/** The 24 hours `addedWithinDays` counts in. */
export const DAY_MS = 86_400_000

/** Whether `ms` could be a moment something happened: a real time, not in the future. */
function plausible(ms: number | null | undefined, now: number): ms is number {
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 && ms <= now
}

/**
 * When the filesystem says this path came to exist, or null when it cannot say.
 *
 * The birth time, and not the modification time everything else in the scanner reads. An
 * archive extracted today restores the modification times its author's files had, so they say
 * when the charter last saved, which can be years before the chart reached this disk. The birth
 * time is set by the filesystem when the path is created here and ordinary copy and extract
 * tools do not write it, so it cannot claim a chart arrived before it did.
 *
 * It can claim a chart arrived LATER than it did, three ways, and all three only matter when
 * there is nothing better: for a chart with no entry in `chart_added`.
 *
 * - A library copied to a new disk was created there on the day of the copy.
 * - A `.sng` Encore has written to is a new file: every asset write and every metadata edit
 *   repacks the archive beside the old one and renames it over (assets/sng-asset.ts), and the
 *   replacement was born at that moment. A chart folder is not affected, since a write inside a
 *   folder does not recreate the folder.
 * - A filesystem with no birth time reports zero, or the status-change time in its place. Zero
 *   is refused below and the status-change time is used in its place: it moves on every rename
 *   and on every change to a folder's entries, so it is later still, and it cannot be backdated
 *   either.
 *
 * Never throws. A path that cannot be read has no evidence to give, which is an ordinary answer.
 */
export function pathCreatedAt(path: string, now: number = Date.now()): number | null {
  try {
    const stat = statSync(path)
    // Floored before the comparison, not after it. The filesystem keeps fractions of a
    // millisecond and `Date.now()` does not, so a folder made in the same millisecond as the
    // call reads as a fraction of a millisecond in the future and would be refused.
    const born = Math.floor(stat.birthtimeMs)
    if (plausible(born, now)) return born
    const changed = Math.floor(stat.ctimeMs)
    return plausible(changed, now) ? changed : null
  } catch {
    return null
  }
}

/**
 * The date a row gets when it was written before this column existed.
 *
 * Two pieces of evidence, both of them moments by which the chart was certainly here, so the
 * earlier one is the better estimate:
 *
 * - `created`, per `pathCreatedAt`.
 * - `modifiedTime`, which despite its name is `Date.now()` at the moment the scanner last wrote
 *   the row. Encore had read the chart by then. On its own it would date most of a library to
 *   one afternoon, because every SCAN_VERSION bump rewrites every row; it is here for the charts
 *   the creation time dates too late, where it is the earlier of the two.
 *
 * With neither, the answer is `now`: the upgrade itself is the first moment Encore can vouch for.
 */
export function estimateAddedAt(
  modifiedTime: number | null,
  created: number | null,
  now: number
): number {
  const known = [modifiedTime, created].filter((ms) => plausible(ms, now))
  return known.length === 0 ? now : Math.floor(Math.min(...known))
}

/** What `upsertChart` needs from its caller to date a chart it has not met. */
export interface AddedContext {
  /** The moment of this write. Defaults to the clock; a parameter so a test can hold it still. */
  now?: number
  /**
   * The creation time of the chart's path, asked for only when the chart is new to Encore.
   * Defaults to `pathCreatedAt`. A function so the stat is not paid for a rescan, which is
   * every write but the first.
   */
  createdAt?: (path: string, now: number) => number | null
}

interface Statements {
  entry: Database.Statement<[string, string, string]>
  enter: Database.Statement<[string, string, string, number]>
  row: Database.Statement<[string]>
}

/**
 * Prepared once per connection. `upsertChart` runs once per chart in a scan, and compiling three
 * statements each time is most of what this lookup would otherwise cost.
 */
const prepared = new WeakMap<CatalogDb, Statements>()

function statements(db: CatalogDb): Statements {
  let found = prepared.get(db)
  if (found === undefined) {
    found = {
      // The three columns are declared COLLATE NOCASE, so these compare the way a favourite does.
      entry: db.prepare(
        `SELECT addedAt FROM chart_added WHERE name = ? AND artist = ? AND charter = ?`
      ),
      enter: db.prepare(
        `INSERT OR IGNORE INTO chart_added (name, artist, charter, addedAt) VALUES (?, ?, ?, ?)`
      ),
      row: db.prepare(`SELECT addedAt FROM charts WHERE path = ?`)
    }
    prepared.set(db, found)
  }
  return found
}

/**
 * The added date for a chart about to be written, entering it under its names if they are new.
 *
 * The order is the definition above, read top to bottom: the names' own entry if there is one;
 * otherwise the date the row at this path already carries, which is what a metadata edit and an
 * untitled chart rely on; otherwise the chart is new, and it is dated now or at its creation,
 * whichever is earlier.
 *
 * The caller holds the transaction. This reads and then writes, and `upsertChart` wraps both
 * halves with the row itself so a date cannot be entered for a row that was never written.
 */
export function resolveAddedAt(
  db: CatalogDb,
  chart: { path: string; name: string | null; artist: string | null; charter: string | null },
  context: AddedContext = {}
): number {
  const { entry, enter, row } = statements(db)
  const key = chartKey(chart)
  const named = namesAChart(key)
  if (named) {
    const known = entry.get(key.name, key.artist, key.charter) as { addedAt: number } | undefined
    if (known !== undefined) return known.addedAt
  }
  const existing = row.get(chart.path) as { addedAt: number | null } | undefined
  let addedAt = existing?.addedAt ?? null
  if (addedAt === null) {
    const now = context.now ?? Date.now()
    const created = (context.createdAt ?? pathCreatedAt)(chart.path, now)
    addedAt = plausible(created, now) ? Math.min(now, created) : now
  }
  if (named) enter.run(key.name, key.artist, key.charter, addedAt)
  return addedAt
}
