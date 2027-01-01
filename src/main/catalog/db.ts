import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { stripRichText } from '../../shared/format'
import { estimateAddedAt, pathCreatedAt } from './added'

export type CatalogDb = Database.Database

/**
 * Version of the scanner's parsing logic, stamped onto every row it writes.
 *
 * Bump this whenever the scanner's OUTPUT changes (a better parser, a new field, a fixed
 * bug), so already-scanned charts are re-parsed on the next scan. Without it, the content
 * checks (folderHash / mtime) match unchanged files forever and stale rows are stuck:
 * .sng charts scanned before M1c kept their path-only metadata and showed as raw paths
 * with empty difficulty columns no matter how many times the user rescanned.
 *
 * 3: .sng extraction now generates song.ini from the archive header. This changes the parse
 *    for every .sng (all of them lose a phantom "no metadata" finding) and is the only way
 *    charts whose title exists nowhere else get one at all.
 *
 * 4: difficulty ratings of -1 (song.ini's "unrated" sentinel) are stored as null instead of
 *    being passed through and displayed as a literal "-1".
 *
 * 5: most of what scan-chart returns is now stored: album art, instruments, per-difficulty
 *    note counts, peak NPS and the bulk of the song.ini metadata. Not stored, because nothing
 *    displays them: chartHash, playable, the issue arrays, track hashes, and the .mid parsing
 *    modifiers. Stored but lossy: maxNps keeps only instrument/difficulty/nps, and the schema
 *    drops upstream's `time`. Existing rows carry none of the new fields and must be re-parsed.
 *
 * 7: cloneHeroChecksum is computed and stored. It is Clone Hero's own identity for a chart and
 *    the only key that joins a recorded play to a catalog row, so every existing chart has to be
 *    re-parsed to get one; the column alone would stay null forever otherwise.
 *
 * Nothing enforces a bump: a scanner change that forgets one leaves the tests green and the
 * user's rows stale. It is convention, checked in review.
 *
 * NOT bumped for the stripped-name columns added at schema 6, and that is the interesting case.
 * The usual rule is that a new column needs a bump too, because the column alone stays null until
 * a rescan refills it. It holds for every column above: each one carries something only a re-read
 * of the chart's files can produce. A stripped name is different in kind. It is a pure function
 * of text the row already stores, so `migrate` below fills it in SQL, and the scanner would have
 * nothing to add that the migration has not already written. Bumping anyway would make every user
 * re-parse their whole library for a value that is correct before they open the app.
 *
 * The thing that makes that safe is that the catalog is never asked for a rescan to repair those
 * columns: see BACKFILL_SQL, which runs on every open and is what closes the hole a downgrade would
 * otherwise leave. A change to stripRichText's rules is the one case that needs more: the stored
 * values go stale, and the fix is to null the stripped columns in a migration step so the
 * backfill recomputes them, not to bump this.
 *
 * NOT bumped for schema 11 either, which added four columns at once, and each of the four is
 * its own case of the rule above:
 *
 * - `genreStripped` is the fifth stripped twin and is filled by the same backfill as the others.
 * - `addedAt` is not something a chart's files say at all. It is a fact about the library, and
 *   the migration works it out from the row and one stat of the chart's path; re-reading and
 *   re-parsing every chart would produce the same number at many thousand times the cost.
 * - `sizeBytes` and `videoBytes` ARE read from disk, and are still not a reason: they are
 *   measured from a directory listing or an archive's file table and never from a parse, so
 *   `catalog/storage.ts` fills in whichever rows lack them when the figure is first asked for,
 *   and the scanner writes them for every chart it parses from then on.
 *
 * This is deliberately separate from SCHEMA_VERSION: table shape and parse output change
 * for different reasons and on different schedules.
 */
export const SCAN_VERSION = 7

/**
 * Shape of the catalog's tables. Bump when a migration is added below.
 *
 * Exported for the tests alone, which assert against it rather than against a literal: a bump
 * used to mean editing four hard-coded 4s in db.test.ts, and the version this stamps is not
 * itself the thing those tests are about.
 *
 * 6: the four stripped-name columns, the `charts_search` view and an FTS index rebuilt over it.
 *
 * 7: `score_charts` and `score_bests`, holding what Clone Hero's own score files say. No
 *    SCAN_VERSION bump goes with this one, and that is not an oversight: nothing in either table
 *    comes from reading a chart, so a rescan could not fill them and asking every user for one
 *    would re-read their whole library to learn nothing. The import fills them instead.
 *
 * 8: `favourites`. No SCAN_VERSION bump either, for a stronger version of the same reason: a
 *    favourite is something the user did, not something a chart says, so there is no chart on disk
 *    a rescan could read one out of. Bumping would re-read every user's whole library to recompute
 *    values that were already correct and learn nothing new about a single chart.
 *
 * 9: `setlists` and `setlist_entries`. No SCAN_VERSION bump, and this one is not even a close
 *    call. A setlist is something the user made here and no chart file mentions one, so a bump
 *    would re-read every user's whole library to learn nothing at all.
 *
 * 10: `charts_meta`, the index over the identity expression. No SCAN_VERSION bump, and this one is
 *     the clearest of the four: an index is not a column, it holds nothing a chart's files say, and
 *     every value in it is derived by SQLite from columns the rows already carry. `CREATE INDEX`
 *     fills it completely the moment it runs, so there is nothing left for a rescan to do.
 *
 * 11: `addedAt` and the `chart_added` table it is copied from, `genreStripped`, `sizeBytes` and
 *     `videoBytes`, and the `charts_added` index. No SCAN_VERSION bump; SCAN_VERSION's own
 *     comment takes the four columns one at a time.
 *
 * 12: `chart_health`, `chart_findings` and `chart_issue_codes`, which keep the issue report
 *     across a restart,
 *     `chart_updates`, which keeps what Chorus said about each chart's version, `catalog_meta`,
 *     and the `charts_reports_ad` trigger that takes a chart's entries in all three with its
 *     row. No SCAN_VERSION bump: none of it is a column of `charts`, and none of it is anything
 *     the library scan reads. The issue report is filled by its own check, which runs after a
 *     scan and has its own version (`ISSUE_CHECK_VERSION` in catalog/health.ts), and the update
 *     verdicts are answers from a remote service that no reading of a chart could produce.
 *
 * 13: `update_ignores`, the versions on Chorus the user has said they do not want. No
 *     SCAN_VERSION bump: it is something the user did, and no chart file says it.
 *
 * 14: `plays.game`, which game recorded the play. No SCAN_VERSION bump: every row written before
 *     this came from Clone Hero, so the column's default is the right answer for all of them.
 */
export const SCHEMA_VERSION = 14

/**
 * The text columns stored twice: once as the chart says it, once as a reader sees it.
 *
 * Clone Hero renders TextMeshPro markup in the first four, and charters use it: a charter whose
 * song.ini name is one colour tag per letter reads as `WIlIMayI` on screen and as eight colour
 * tags in the file. Searching and sorting over the raw string therefore answers questions about text
 * nobody can see. The stripped column is what search and sort read; the raw column stays exactly
 * as the chart wrote it, because it is the chart's own data and Encore does not get to edit it.
 *
 * Keyed by the raw column, valued by its stripped twin, so queries.ts and the DDL below cannot
 * disagree about a name.
 */
export const STRIPPED_COLUMN = {
  name: 'nameStripped',
  artist: 'artistStripped',
  album: 'albumStripped',
  charter: 'charterStripped',
  // The fifth, added at schema 11 and for a different reason from the four above: genre is not
  // searched and not sorted, but it is COUNTED. A library's genres are drawn as a ranked list,
  // and counting the raw text would make `<color=#f00>Rock</color>` a genre of its own with one
  // chart in it. The search view and the FTS triggers name their four columns explicitly, so
  // genre joining this map does not put it in the index.
  genre: 'genreStripped'
} as const

export type StrippedSource = keyof typeof STRIPPED_COLUMN

/**
 * The value a reader sees for one of those columns, falling back to the raw text.
 *
 * The fallback is the whole half-migrated story in one expression. A stripped column is null on
 * any row written before schema 6 and on any row a downgraded build wrote since, and a null there
 * means "not computed", never "empty". Coalescing to the raw column keeps such a row searchable
 * and sortable exactly as well as it was before this feature existed, rather than dropping it out
 * of the index and off the end of every sort.
 */
export function readableColumn(column: StrippedSource, prefix = ''): string {
  return `COALESCE(${prefix}${STRIPPED_COLUMN[column]}, ${prefix}${column})`
}

/**
 * The expression a chart's identity is compared through: its readable text, with null as ''.
 *
 * One definition, because three features compare these three columns and they were three spellings
 * in one release. `catalog:exists-by-meta` compared `LOWER(name)` against the RAW column while a
 * favourite and a setlist entry compared the readable one, so a chart whose Chorus copy carries
 * colour markup in its title and whose local copy has had it edited out was one chart to a heart
 * and two to Hide owned. shared/chart-key.ts is the rule; this is how SQL says it.
 *
 * The '' is the other half of what the writer does. A favourite stores '' for a chart that credits
 * nobody, and a NULL column in SQL compares equal to nothing at all, itself included, so without it
 * every chart missing one of the three would be unmatchable in practice.
 *
 * Callers state `COLLATE NOCASE` on the comparison rather than inheriting it, because neither side
 * is a column declared with it. That collation folds A-Z and nothing else, which is exactly what
 * `chartKeyId` folds, and it is what `charts_meta` below is built with.
 */
export function identityColumn(column: StrippedSource, prefix = ''): string {
  return `COALESCE(${readableColumn(column, prefix)}, '')`
}

/**
 * The index every "is this chart in my library" lookup reads, over the identity expression itself.
 *
 * An expression index rather than one over the four raw columns, because the comparison is over
 * `COALESCE(COALESCE(nameStripped, name), '') COLLATE NOCASE` and a plain column index cannot
 * answer that. Built from `identityColumn` so it cannot drift from the queries that use it: change
 * the expression there and this follows, and a mismatch would not be an error, it would be a silent
 * return to scanning.
 *
 * Worth its cost, measured over a generated 20,000 row catalog. A batch of 100 keys, which is what
 * one Explore page and the Surprise picker each send, took 76 ms scanning through the old
 * `LOWER(col) = LOWER(?)`, 40 ms scanning through this expression, and 1.1 ms through this index.
 * Against that: 868 KB on disk, 6 ms added to a 20,000 row scan's inserts (56 ms to 62 ms), and
 * 13 ms once in the migration that creates it.
 */
const IDENTITY_INDEX_SQL = `CREATE INDEX IF NOT EXISTS charts_meta ON charts(
			${identityColumn('name')} COLLATE NOCASE,
			${identityColumn('artist')} COLLATE NOCASE,
			${identityColumn('charter')} COLLATE NOCASE
		)`

/**
 * The index behind "added in the last N days" and behind the backfill that dates undated rows.
 *
 * Three things read it, and it is worth its cost for each. Measured over a generated 20,000 row
 * catalog whose `charts` table is 72 MB:
 *
 * - Counting the charts added in the last week, which is a badge the Library header and Home
 *   both redraw: 0.1 ms through this, 16 to 23 ms as a scan of the table.
 * - The first page of the library newest first: 2.3 ms through this, 65 to 80 ms through the
 *   sorter. `orderClause` in queries.ts says why that sort is the sorter's worst case.
 * - The backfill's `WHERE addedAt IS NULL`, which runs on every open: 0.02 ms through this,
 *   17 to 21 ms as a scan.
 *
 * Against that: 0.3 MB on disk and 29 ms once in the migration that creates it. It added
 * nothing measurable to writing a row.
 */
const ADDED_INDEX_SQL = `CREATE INDEX IF NOT EXISTS charts_added ON charts(addedAt)`

/**
 * The view the FTS index is built from, and the only definition of what gets indexed.
 *
 * FTS5's `content=` table is read by 'rebuild' and 'integrity-check', so pointing it at `charts`
 * while the triggers fed it something else would leave a rebuild silently reverting the index to
 * the raw names. A view carrying the coalesced values makes both halves read the same expression.
 *
 * Created even on a database that predates the stripped columns: SQLite resolves a view's columns
 * when the view is used, not when it is created, and `migrate` runs the ALTERs before anything
 * selects from it.
 */
const SEARCH_VIEW_SQL = `CREATE VIEW IF NOT EXISTS charts_search AS
		SELECT id,
			${readableColumn('name')} AS name,
			${readableColumn('artist')} AS artist,
			${readableColumn('album')} AS album,
			${readableColumn('charter')} AS charter
		FROM charts;`

/**
 * Marks a `charts_fts` built over the view rather than straight over `charts`.
 *
 * An FTS5 table's columns and content source cannot be altered, so a database from before
 * schema 6 has to have the index dropped and rebuilt. This substring in the stored CREATE
 * statement is how `migrate` tells the two apart.
 */
const SEARCH_CONTENT = "content='charts_search'"

const FTS_SQL = `CREATE VIRTUAL TABLE IF NOT EXISTS charts_fts USING fts5(
			name, artist, album, charter, ${SEARCH_CONTENT}, content_rowid='id'
		);`

/**
 * Keeping the index in step with `charts`, row by row.
 *
 * The values repeat the view's COALESCE rather than selecting from it: a trigger sees `new`/`old`
 * as rows, not as something the view can be joined against, and the delete half in particular has
 * to reproduce what was indexed when the row went in or FTS5 corrupts. Reproducing it from `old`
 * is what makes the backfill below safe: for a row whose stripped columns are still null the
 * expression yields the raw name, which is exactly what the pre-schema-6 triggers indexed.
 *
 * Writes must use ON CONFLICT upserts, never INSERT OR REPLACE: REPLACE's implicit delete bypasses
 * these triggers and desyncs the FTS index.
 */
const FTS_TRIGGERS_SQL = `
		CREATE TRIGGER IF NOT EXISTS charts_ai AFTER INSERT ON charts BEGIN
			INSERT INTO charts_fts(rowid, name, artist, album, charter)
			VALUES (new.id, ${readableColumn('name', 'new.')}, ${readableColumn('artist', 'new.')},
				${readableColumn('album', 'new.')}, ${readableColumn('charter', 'new.')});
		END;
		CREATE TRIGGER IF NOT EXISTS charts_ad AFTER DELETE ON charts BEGIN
			INSERT INTO charts_fts(charts_fts, rowid, name, artist, album, charter)
			VALUES ('delete', old.id, ${readableColumn('name', 'old.')}, ${readableColumn('artist', 'old.')},
				${readableColumn('album', 'old.')}, ${readableColumn('charter', 'old.')});
		END;
		CREATE TRIGGER IF NOT EXISTS charts_au AFTER UPDATE ON charts BEGIN
			INSERT INTO charts_fts(charts_fts, rowid, name, artist, album, charter)
			VALUES ('delete', old.id, ${readableColumn('name', 'old.')}, ${readableColumn('artist', 'old.')},
				${readableColumn('album', 'old.')}, ${readableColumn('charter', 'old.')});
			INSERT INTO charts_fts(rowid, name, artist, album, charter)
			VALUES (new.id, ${readableColumn('name', 'new.')}, ${readableColumn('artist', 'new.')},
				${readableColumn('album', 'new.')}, ${readableColumn('charter', 'new.')});
		END;`

/** The SQL name of the stripper, registered per connection by `migrate`. */
const STRIP_FUNCTION = 'encore_strip_rich_text'

/**
 * Fill in stripped columns that have never been computed, and only those.
 *
 * Runs on every open, not once at the version bump. A build that predates schema 6 can still be
 * installed over one that does not, and it writes rows knowing nothing about these columns; a
 * version-gated backfill would skip them for good, because `user_version` is already 6 by then.
 * The condition is what makes repeated runs free: a row whose raw column is null keeps a null
 * stripped column and must not match again, or every open would rewrite it. Measured on a
 * generated 20,000 row catalog: 81 ms the once, 4 ms per open after that.
 *
 * What it deliberately does not do is re-derive a stripped column that already has a value. One
 * case survives that: an older build is installed over this one, rescans a chart whose name has
 * changed on disk, and writes the new raw name beside the stripped form of the old one. Nothing
 * here repairs that afterwards, because telling a stale value from a current one means computing
 * every row on every open, and the price of that is the 81 ms above at every launch plus the
 * write traffic to go with it. The chart reads correctly again after anything rewrites its row.
 */
const BACKFILL_SQL = `UPDATE charts SET
		nameStripped = ${STRIP_FUNCTION}(name),
		artistStripped = ${STRIP_FUNCTION}(artist),
		albumStripped = ${STRIP_FUNCTION}(album),
		charterStripped = ${STRIP_FUNCTION}(charter),
		genreStripped = ${STRIP_FUNCTION}(genre)
	WHERE (nameStripped IS NULL AND name IS NOT NULL)
		OR (artistStripped IS NULL AND artist IS NOT NULL)
		OR (albumStripped IS NULL AND album IS NOT NULL)
		OR (charterStripped IS NULL AND charter IS NOT NULL)
		OR (genreStripped IS NULL AND genre IS NOT NULL)`

/** The SQL name of the added-date estimate, registered per connection by `migrate`. */
const ADDED_FUNCTION = 'encore_added_estimate'

/**
 * Date every row that has no added date, and only those, each from its own evidence.
 *
 * On every open and not once at the version bump, for the reason BACKFILL_SQL gives: a build
 * that predates schema 11 can be installed over this one, and the rows it inserts know nothing
 * about the column. The condition is an index seek on `charts_added`, so an open with nothing to
 * do costs nothing measurable.
 *
 * The estimate is the one catalog/added.ts defines. It always answers, so no row is left to
 * match again. It does not look at `chart_added`, and does not need to: the two statements
 * below run straight after it and are where an entry that already exists gets its say.
 *
 * What the upgrade to schema 11 costs, measured over a generated 20,000 row catalog (a 72 MB
 * table) whose 20,000 chart folders are real: 0.9 to 1.0 s, once, before the window opens.
 * About 0.1 s of that is the 20,000 stats, on a warm disk. The rest is two rewrites of every
 * row, this one and the stripped backfill filling `genreStripped`, at roughly half a second
 * each with the search triggers live. It scales with the library: a tenth of the charts is a
 * tenth of the time. A cold disk was not measured, and there the stats are the part that grows.
 */
const ADDED_BACKFILL_SQL = `UPDATE charts SET addedAt = ${ADDED_FUNCTION}(path, modifiedTime)
	WHERE addedAt IS NULL`

/**
 * Enter every titled chart that has a date and no entry, under the earliest date among its copies.
 *
 * Run only after the backfill above changed something. On the upgrade to schema 11 that is the
 * whole library, and it is what turns the dates the migration estimated into entries a later
 * move can find. On an ordinary open nothing was filled and this is skipped: `upsertChart` is
 * the only other writer of `charts.addedAt` and it enters as it writes.
 *
 * A chart with no title is left out. By its three names it is every untitled chart, and
 * catalog/added.ts says why they do not share a date.
 */
const ADDED_ENTER_SQL = `INSERT OR IGNORE INTO chart_added (name, artist, charter, addedAt)
	SELECT name, artist, charter, MIN(addedAt) FROM (
		SELECT ${identityColumn('name')} AS name, ${identityColumn('artist')} AS artist,
			${identityColumn('charter')} AS charter, addedAt
		FROM charts WHERE addedAt IS NOT NULL
	) WHERE name <> ''
	GROUP BY name COLLATE NOCASE, artist COLLATE NOCASE, charter COLLATE NOCASE`

/**
 * Bring every titled row onto its entry's date.
 *
 * Two cases, and both are a row the backfill dated from its own evidence when the chart already
 * had a better answer. Two copies of one chart are estimated separately and can disagree, and
 * the entry took the earlier of the two. And a chart an older build moved to a new path while
 * it was the one running arrives as a new row with no date, whose names still have the entry
 * they were given before the move. Either way the entry is the chart's date, which is what makes
 * "a chart has one added date, however many copies of it there are" true of a migrated catalog
 * as well as of one written since.
 *
 * The comparison takes its case rule from the `chart_added` columns on the left, which are
 * declared COLLATE NOCASE, exactly as `favouritesClause` in queries.ts does for a favourite.
 */
const ADDED_ALIGN_SQL = `UPDATE charts SET addedAt = entry.addedAt FROM chart_added AS entry
	WHERE entry.name = ${identityColumn('name', 'charts.')}
		AND entry.artist = ${identityColumn('artist', 'charts.')}
		AND entry.charter = ${identityColumn('charter', 'charts.')}
		AND ${identityColumn('name', 'charts.')} <> ''
		AND charts.addedAt IS NOT entry.addedAt`

/** The columns `charts` currently has: the lookup that makes the ALTER migrations re-runnable. */
function existingColumns(db: CatalogDb): Set<string> {
  return new Set((db.pragma('table_info(charts)') as { name: string }[]).map((c) => c.name))
}

/** Whether `charts_fts` is the one built over `charts_search`, or the older one over `charts`. */
function searchIndexIsCurrent(db: CatalogDb): boolean {
  const row = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'charts_fts'`)
    .get() as { sql: string | null } | undefined
  return row?.sql?.includes(SEARCH_CONTENT) === true
}

/** Columns added after v1, with the exact DDL fragment each needs. */
const ADDED_COLUMNS: { name: string; ddl: string }[] = [
  { name: 'scanVersion', ddl: 'scanVersion INTEGER NOT NULL DEFAULT 0' },
  { name: 'albumArtMd5', ddl: 'albumArtMd5 TEXT' },
  { name: 'instruments', ddl: "instruments TEXT NOT NULL DEFAULT '[]'" },
  { name: 'noteCounts', ddl: "noteCounts TEXT NOT NULL DEFAULT '[]'" },
  { name: 'maxNps', ddl: "maxNps TEXT NOT NULL DEFAULT '[]'" },
  { name: 'diffBand', ddl: 'diffBand INTEGER' },
  { name: 'diffRhythm', ddl: 'diffRhythm INTEGER' },
  { name: 'diffGuitarCoop', ddl: 'diffGuitarCoop INTEGER' },
  { name: 'diffDrumsReal', ddl: 'diffDrumsReal INTEGER' },
  { name: 'diffGuitarGhl', ddl: 'diffGuitarGhl INTEGER' },
  { name: 'diffBassGhl', ddl: 'diffBassGhl INTEGER' },
  { name: 'diffRhythmGhl', ddl: 'diffRhythmGhl INTEGER' },
  { name: 'diffGuitarCoopGhl', ddl: 'diffGuitarCoopGhl INTEGER' },
  { name: 'previewStartTime', ddl: 'previewStartTime INTEGER' },
  { name: 'icon', ddl: 'icon TEXT' },
  { name: 'loadingPhrase', ddl: 'loadingPhrase TEXT' },
  { name: 'albumTrack', ddl: 'albumTrack INTEGER' },
  { name: 'playlistTrack', ddl: 'playlistTrack INTEGER' },
  { name: 'drumType', ddl: 'drumType TEXT' },
  { name: 'modchart', ddl: 'modchart INTEGER NOT NULL DEFAULT 0' },
  { name: 'proDrums', ddl: 'proDrums INTEGER NOT NULL DEFAULT 0' },
  { name: 'fiveLaneDrums', ddl: 'fiveLaneDrums INTEGER NOT NULL DEFAULT 0' },
  { name: 'has2xKick', ddl: 'has2xKick INTEGER NOT NULL DEFAULT 0' },
  { name: 'hasSoloSections', ddl: 'hasSoloSections INTEGER NOT NULL DEFAULT 0' },
  { name: 'hasVocals', ddl: 'hasVocals INTEGER NOT NULL DEFAULT 0' },
  { name: 'hasOpenNotes', ddl: 'hasOpenNotes INTEGER NOT NULL DEFAULT 0' },
  { name: 'hasTapNotes', ddl: 'hasTapNotes INTEGER NOT NULL DEFAULT 0' },
  { name: 'hasForcedNotes', ddl: 'hasForcedNotes INTEGER NOT NULL DEFAULT 0' },
  { name: 'hasFlexLanes', ddl: 'hasFlexLanes INTEGER NOT NULL DEFAULT 0' },
  { name: 'chartHash', ddl: 'chartHash TEXT' },
  { name: 'tempoMapHash', ddl: 'tempoMapHash TEXT' },
  { name: 'cloneHeroChecksum', ddl: 'cloneHeroChecksum TEXT' },
  // Nullable on purpose, and null means "never computed". A chart whose name is nothing but
  // markup strips to '', which is a different fact and has to stay tellable from this one.
  { name: 'nameStripped', ddl: 'nameStripped TEXT' },
  { name: 'artistStripped', ddl: 'artistStripped TEXT' },
  { name: 'albumStripped', ddl: 'albumStripped TEXT' },
  { name: 'charterStripped', ddl: 'charterStripped TEXT' },
  { name: 'genreStripped', ddl: 'genreStripped TEXT' },
  // Milliseconds since the epoch. Null means "not worked out", which only a row written by a
  // build that predates the column can be, and only until this build next opens the file.
  { name: 'addedAt', ddl: 'addedAt INTEGER' },
  // Null means "not measured", never "empty": see catalog/storage.ts, which measures on demand.
  { name: 'sizeBytes', ddl: 'sizeBytes INTEGER' },
  { name: 'videoBytes', ddl: 'videoBytes INTEGER' }
]

/**
 * Bring an existing database up to SCHEMA_VERSION.
 *
 * Every step is an additive ALTER guarded by a column-existence check, so this is safe to run
 * repeatedly and safe on a freshly created database where CREATE TABLE already produced the
 * final shape. Rows keep their data; a SCAN_VERSION bump is what refills a column only a re-read
 * of the chart's files can produce, and the backfill here is what fills the ones it cannot.
 *
 * One transaction, because the search index is briefly not there. A crash between dropping the
 * old `charts_fts` and rebuilding the new one would leave a catalog whose triggers write into a
 * table that does not exist, and every scan after it would fail on the first row.
 *
 * `user_version` only ever moves forward. A database written by a NEWER build carries a higher
 * version, and stamping SCHEMA_VERSION over it would destroy the only record of what shape it
 * is in. That is harmless while every migration here is additive and idempotent, but the first
 * version-gated migration would then silently skip on that database.
 */
function migrate(db: CatalogDb, options: CatalogOptions): void {
  const now = (options.now ?? Date.now)()
  const createdAt = options.pathCreatedAt ?? pathCreatedAt
  // The one step here that leaves the database file: it stats the chart's path. Registered as a
  // function so the backfill stays one statement over the rows that need it, and so the rule is
  // the one catalog/added.ts states and not a second copy of it in SQL.
  db.function(ADDED_FUNCTION, (path: unknown, modifiedTime: unknown) =>
    estimateAddedAt(
      typeof modifiedTime === 'number' ? modifiedTime : null,
      typeof path === 'string' ? createdAt(path, now) : null,
      now
    )
  )
  // Registered on the connection rather than inlined as SQL because the rules live in one place:
  // a second, SQL-shaped stripper would drift from the one the screen uses, and the two
  // disagreeing means a name the user can see and cannot find.
  db.function(STRIP_FUNCTION, { deterministic: true }, (value: unknown) =>
    value === null || value === undefined ? null : stripRichText(String(value))
  )
  db.transaction(() => {
    const columns = existingColumns(db)
    for (const { name, ddl } of ADDED_COLUMNS) {
      if (!columns.has(name)) db.exec(`ALTER TABLE charts ADD COLUMN ${ddl}`)
    }
    const playColumns = db.pragma('table_info(plays)') as { name: string }[]
    if (!playColumns.some((column) => column.name === 'game')) {
      db.exec(`ALTER TABLE plays ADD COLUMN game TEXT NOT NULL DEFAULT 'cloneHero'`)
    }
    // After the ALTERs, never in openCatalog's CREATE block: on a database written before v5 the
    // column does not exist yet when that block runs, and CREATE INDEX would throw rather than
    // being skipped by its IF NOT EXISTS. This is the lookup every play join makes.
    db.exec('CREATE INDEX IF NOT EXISTS charts_checksum ON charts(cloneHeroChecksum)')
    // Here for the same reason, and more sharply: this one is over the four stripped columns, which
    // a database written before schema 6 does not have at all until the ALTERs above have run.
    db.exec(IDENTITY_INDEX_SQL)
    // Here because the column is one of the ALTERs. See ADDED_INDEX_SQL for what it is worth.
    db.exec(ADDED_INDEX_SQL)
    // A database opened by a build that predates the view has none: openCatalog's IF NOT EXISTS
    // created it a moment ago only if this is a fresh file.
    db.exec(SEARCH_VIEW_SQL)
    if (searchIndexIsCurrent(db)) {
      // Steps in place: the triggers carry the backfill's rows into the index as it writes them.
      db.exec(BACKFILL_SQL)
    } else {
      // The index still holds the raw names. Dropping the triggers first means the backfill does
      // not pay to update an index that is about to be thrown away. Over a generated 20,000 row
      // catalog: 81 ms for the backfill plus 20 ms for the rebuild, against 134 ms for the same
      // backfill with the triggers live, which would still leave the index to swap afterwards.
      db.exec('DROP TRIGGER IF EXISTS charts_ai; DROP TRIGGER IF EXISTS charts_ad;')
      db.exec('DROP TRIGGER IF EXISTS charts_au; DROP TABLE IF EXISTS charts_fts;')
      db.exec(BACKFILL_SQL)
      db.exec(FTS_SQL)
      db.exec(FTS_TRIGGERS_SQL)
      db.exec(`INSERT INTO charts_fts(charts_fts) VALUES('rebuild')`)
    }
    // After the stripped backfill, because an entry is keyed on the readable names and a row
    // whose stripped columns were still null a moment ago would otherwise be entered under its
    // markup, where no later scan of the chart would find it. The other two statements run only
    // when this one dated something: its row count is what says there is anything to enter.
    if (db.prepare(ADDED_BACKFILL_SQL).run().changes > 0) {
      db.exec(ADDED_ENTER_SQL)
      db.exec(ADDED_ALIGN_SQL)
    }
    const version = db.pragma('user_version', { simple: true }) as number
    if (version < SCHEMA_VERSION) db.pragma(`user_version = ${SCHEMA_VERSION}`)
  })()
}

/** What `openCatalog` can be told. Everything here has a default that is the real thing. */
export interface CatalogOptions {
  /**
   * When the filesystem says a chart's path was created, for dating rows that predate `addedAt`.
   * Defaults to `pathCreatedAt` in catalog/added.ts. A parameter so a test can migrate a catalog
   * whose paths are not on any disk and still say what the dates should come out as.
   */
  pathCreatedAt?: (path: string, now: number) => number | null
  /** The clock the same estimate reads. Defaults to `Date.now`. */
  now?: () => number
}

export function openCatalog(filePath: string, options: CatalogOptions = {}): CatalogDb {
  mkdirSync(dirname(filePath), { recursive: true })
  const db = new Database(filePath)
  db.pragma('journal_mode = WAL')
  db.exec(`
		CREATE TABLE IF NOT EXISTS charts (
			id INTEGER PRIMARY KEY,
			path TEXT UNIQUE NOT NULL,
			chartType TEXT NOT NULL,
			name TEXT, artist TEXT, album TEXT, genre TEXT, year INTEGER, charter TEXT,
			diffGuitar INTEGER, diffBass INTEGER, diffDrums INTEGER, diffKeys INTEGER, diffVocals INTEGER,
			songLength INTEGER,
			hasVideo INTEGER NOT NULL DEFAULT 0,
			hasBackground INTEGER NOT NULL DEFAULT 0,
			hasAlbumArt INTEGER NOT NULL DEFAULT 0,
			hasLyrics INTEGER NOT NULL DEFAULT 0,
			folderHash TEXT NOT NULL,
			modifiedTime INTEGER NOT NULL,
			scanVersion INTEGER NOT NULL DEFAULT 0,
			albumArtMd5 TEXT,
			instruments TEXT NOT NULL DEFAULT '[]',
			noteCounts TEXT NOT NULL DEFAULT '[]',
			maxNps TEXT NOT NULL DEFAULT '[]',
			diffBand INTEGER, diffRhythm INTEGER, diffGuitarCoop INTEGER, diffDrumsReal INTEGER,
			diffGuitarGhl INTEGER, diffBassGhl INTEGER, diffRhythmGhl INTEGER, diffGuitarCoopGhl INTEGER,
			previewStartTime INTEGER, icon TEXT, loadingPhrase TEXT,
			albumTrack INTEGER, playlistTrack INTEGER, drumType TEXT,
			modchart INTEGER NOT NULL DEFAULT 0,
			proDrums INTEGER NOT NULL DEFAULT 0,
			fiveLaneDrums INTEGER NOT NULL DEFAULT 0,
			has2xKick INTEGER NOT NULL DEFAULT 0,
			hasSoloSections INTEGER NOT NULL DEFAULT 0,
			hasVocals INTEGER NOT NULL DEFAULT 0,
			hasOpenNotes INTEGER NOT NULL DEFAULT 0,
			hasTapNotes INTEGER NOT NULL DEFAULT 0,
			hasForcedNotes INTEGER NOT NULL DEFAULT 0,
			hasFlexLanes INTEGER NOT NULL DEFAULT 0,
			chartHash TEXT,
			tempoMapHash TEXT,
			cloneHeroChecksum TEXT,
			nameStripped TEXT,
			artistStripped TEXT,
			albumStripped TEXT,
			charterStripped TEXT,
			genreStripped TEXT,
			addedAt INTEGER,
			sizeBytes INTEGER,
			videoBytes INTEGER
		);
		-- One row per play Clone Hero recorded, accumulated by watching its scorestats.json.
		-- That file only ever holds the MOST RECENT play, so this table is the only history
		-- there is: a play missed while Encore was not running is gone for good.
		--
		-- The checksum column is Clone Hero's own chart identity, stored lower-hex to match
		-- charts.cloneHeroChecksum (the game writes upper). It is deliberately NOT a foreign key
		-- to charts: a play of a chart the user has since deleted, or has not scanned yet, is
		-- still a play, and losing it to a constraint would be worse than an orphan row.
		--
		-- UNIQUE(checksum, playedAt) is the "already recorded" rule. Clone Hero stamps
		-- score_timestamp to sub-millisecond precision, so two plays of one chart cannot collide
		-- while re-reading the same unchanged file always does. Writes use INSERT OR IGNORE.
		CREATE TABLE IF NOT EXISTS plays (
			id INTEGER PRIMARY KEY,
			checksum TEXT NOT NULL,
			playedAt TEXT NOT NULL,
			songName TEXT, artistName TEXT, charterName TEXT,
			gameVersion TEXT, gameMode TEXT,
			playbackSpeed INTEGER,
			bandScore INTEGER, bandStars INTEGER, playerCount INTEGER,
			instrument TEXT, difficulty TEXT, profileName TEXT,
			score INTEGER, notesHit INTEGER, totalNotes INTEGER, maxStreak INTEGER,
			isFc INTEGER NOT NULL DEFAULT 0,
			isPfc INTEGER NOT NULL DEFAULT 0,
			stars INTEGER,
			avgMultiplier REAL,
			-- 'cloneHero' or 'yarg'. Clone Hero's own lifetime count covers only the first, so any
			-- comparison with score_charts has to leave the second out.
			game TEXT NOT NULL DEFAULT 'cloneHero',
			UNIQUE(checksum, playedAt)
		);
		CREATE INDEX IF NOT EXISTS plays_checksum ON plays(checksum);
		-- What Clone Hero's own score files say about each chart, imported from scoredata.bin and
		-- scoresext.bin (play/scoredata.ts decodes them, play/score-store.ts writes these rows).
		--
		-- SEPARATE FROM plays ON PURPOSE, and the two must never be merged. plays is a log of
		-- plays Encore watched happen, one row per play, each with the timestamp the game wrote.
		-- These two tables are a table of BESTS with no dates at all, and playCount is a lifetime
		-- running total that ALREADY INCLUDES every play plays holds. Writing these rows into
		-- plays would double count every play Encore has seen, invent dates for plays that have
		-- none, and corrupt every total and every day of the activity chart. Keeping them apart is
		-- also what lets a screen show the two side by side and say which is which.
		--
		-- The checksum is Clone Hero's own chart identity, lower hex, joinable to
		-- charts.cloneHeroChecksum through the charts_checksum index. Not a foreign key, for the
		-- same reason plays is not: the game has records for charts this library never had.
		--
		-- One row per chart the game has a record of. rowCount and hasOnlyConfirmedVariants are
		-- derived from the score rows, and stored rather than re-derived by a join: a chart can have
		-- a play count and no score rows at all, and the rule for which variants are confirmed
		-- lives in the parser. One writer (the import) replaces both tables inside one
		-- transaction, so they cannot disagree.
		CREATE TABLE IF NOT EXISTS score_charts (
			checksum TEXT PRIMARY KEY,
			playCount INTEGER NOT NULL,
			rowCount INTEGER NOT NULL,
			hasOnlyConfirmedVariants INTEGER NOT NULL
		);
		-- One row per chart per variant: the game's own key for the several scores it keeps for one
		-- chart. See play/scoredata.ts on what a variant is not known to mean, and why a score from
		-- an unconfirmed variant must not be shown beside a confirmed one.
		CREATE TABLE IF NOT EXISTS score_bests (
			checksum TEXT NOT NULL,
			variant INTEGER NOT NULL,
			difficulty INTEGER NOT NULL,
			percent INTEGER NOT NULL,
			isFullCombo INTEGER NOT NULL DEFAULT 0,
			playbackSpeed INTEGER NOT NULL,
			stars INTEGER NOT NULL,
			score INTEGER NOT NULL,
			scoreWithoutCleanPlayBonus INTEGER NOT NULL,
			PRIMARY KEY (checksum, variant)
		);
		-- One row per chart the user hearted, keyed by what the chart IS rather than by where a
		-- copy of it sits. See shared/favourites.ts for the three keys that were weighed and why
		-- name/artist/charter is the one that survives a move, a re-download and a rebuilt catalog.
		--
		-- DELIBERATELY NOT A FOREIGN KEY TO charts, and this is the whole design rather than a
		-- detail. Encore's rail draws the heart over Chorus results as well as over the library, so
		-- a favourite of a chart the user has not downloaded yet has to be storable; and a chart
		-- moved to the Trash, or a catalog deleted and scanned again from nothing, must not take
		-- the user's own list with it. The join happens at read time, in favouritesClause, and a
		-- favourite that matches no row today matches again the moment the chart arrives.
		--
		-- COLLATE NOCASE on all three key columns is what makes the PRIMARY KEY the rule "one
		-- favourite per chart": the same chart met once on Chorus and once in the library differs
		-- in case often enough that without it a user could heart one chart twice and un-heart it
		-- once. It is the same case rule catalog:exists-by-meta and catalog:facets compare these
		-- fields by. The stored text is the readable form (shared/chart-key.ts strips the markup),
		-- so it compares against the stripped columns rather than against the raw ones, which is
		-- what exists-by-meta was fixed to do rather than the other way round.
		CREATE TABLE IF NOT EXISTS favourites (
			name TEXT NOT NULL COLLATE NOCASE,
			artist TEXT NOT NULL COLLATE NOCASE,
			charter TEXT NOT NULL COLLATE NOCASE,
			addedAt TEXT NOT NULL,
			PRIMARY KEY (name, artist, charter)
		);
		-- The setlists the user built. Encore's own rows; a game gets a copy when the user sends
		-- one (game/setlist-files.ts).
		--
		-- The id is opaque and generated in main rather than being the name, because renaming a
		-- setlist must not detach its entries and two setlists are two setlists while both are still
		-- called "Untitled". The name is UNIQUE COLLATE NOCASE all the same: the id is the identity,
		-- but a sidebar listing "Friday night" twice is a list the user cannot tell apart, and
		-- refusing the second is cheaper than a screen that explains it.
		CREATE TABLE IF NOT EXISTS setlists (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL UNIQUE COLLATE NOCASE,
			createdAt TEXT NOT NULL
		);
		-- One row per chart in a setlist, keyed by the chart the same way a favourite is, through
		-- the same functions. See shared/setlists.ts.
		--
		-- The PRIMARY KEY carries setlistId, and that is the difference from favourites rather
		-- than a detail of it. Favourites are one list, so the three names alone are its key; a
		-- chart has to be able to sit in two setlists at once, and the same key without the id
		-- would make the second add collide with the first. Inside ONE setlist the three names
		-- are the key again, so a chart cannot be added to the same setlist twice, and the same
		-- song by two charters is two rows because the charter differs.
		--
		-- NOT a foreign key in either direction, and both halves are deliberate. Against charts,
		-- for every reason favourites gives: a setlist may hold a chart from Chorus the user has
		-- not downloaded, and a chart moved to the Trash must not take the user's own list with it.
		-- Against setlists, because SQLite leaves PRAGMA foreign_keys off unless a connection
		-- turns it on and this one does not; a declared ON DELETE CASCADE would read as a promise
		-- nothing keeps. Deleting a setlist deletes its entries explicitly, in one transaction, in
		-- catalog/setlists.ts.
		--
		-- position is dense and zero-based within a setlist, renumbered by every write, so the
		-- order is the rows themselves rather than a claim about them that can drift.
		CREATE TABLE IF NOT EXISTS setlist_entries (
			setlistId TEXT NOT NULL,
			name TEXT NOT NULL COLLATE NOCASE,
			artist TEXT NOT NULL COLLATE NOCASE,
			charter TEXT NOT NULL COLLATE NOCASE,
			position INTEGER NOT NULL,
			addedAt TEXT NOT NULL,
			PRIMARY KEY (setlistId, name, artist, charter)
		);
		CREATE INDEX IF NOT EXISTS setlist_entries_list ON setlist_entries(setlistId, position);
		-- When each chart was added to the library, keyed by what the chart IS, the same way a
		-- favourite and a setlist entry are and through the same functions. catalog/added.ts says
		-- what "added" means and argues every case; this is where the answer is kept.
		--
		-- A table of its own because charts.addedAt cannot hold it alone. The scanner deletes a
		-- row whenever its path stops existing, which is what a moved chart, a .sng replacing a
		-- folder and a library drive that was unplugged for one scan all look like, and each of
		-- those would otherwise come back dated today. NOT a foreign key to charts for that reason,
		-- and nothing here is ever deleted by a scan or by removing a chart.
		--
		-- addedAt is milliseconds since the epoch, an INTEGER where favourites keeps an ISO string,
		-- because this one is compared against a cutoff and sorted across the whole library in
		-- SQL, and charts.addedAt is a copy of it.
		--
		-- WITHOUT ROWID, which favourites is not, because this table has a row for every chart
		-- the library has ever held and is only ever reached through its key. Stored the ordinary
		-- way it is the rows plus an index repeating all three names: 3.4 MB for 20,000 charts
		-- against 1.7 MB this way, and one tree to walk per lookup where there would be two.
		CREATE TABLE IF NOT EXISTS chart_added (
			name TEXT NOT NULL COLLATE NOCASE,
			artist TEXT NOT NULL COLLATE NOCASE,
			charter TEXT NOT NULL COLLATE NOCASE,
			addedAt INTEGER NOT NULL,
			PRIMARY KEY (name, artist, charter)
		) WITHOUT ROWID;
		-- What the issue check last read off each chart, one row per chart it has read. Kept so
		-- the report survives a restart: it used to live in a module variable, so the health marks
		-- and the sidebar's count were blank on every launch until somebody ran the scan again.
		--
		-- A chart with nothing wrong has a row here and nothing else, and that is the point of
		-- the table: it is how "1,192 of 1,204 charts are clean" becomes sayable, and how the
		-- check after a scan knows which charts it has already read.
		--
		-- stamp is the scanner's own content stamp (charts.folderHash: a digest of names, sizes and
		-- mtimes for a folder, the mtime for a .sng), taken just BEFORE the chart was read. A row
		-- whose stamp equals the catalog's is a chart the scan did not touch, and is not read
		-- again. NULL means "read, but not against a stamp anybody can vouch for", which is what a
		-- repair writes: the next check reads that chart once more. catalog/health.ts argues it.
		--
		-- The four counts are stored because the tally, the sidebar's count and a Library page's
		-- marks are asked for constantly and are each one seek or one short scan here. One writer
		-- (catalog/health.ts) replaces a chart's row, its codes and its findings inside one
		-- transaction, so the three cannot disagree.
		--
		-- NOT a foreign key to charts: a chart the library scan could not parse has no catalog
		-- row and is exactly the chart this report most needs to name.
		CREATE TABLE IF NOT EXISTS chart_health (
			id INTEGER PRIMARY KEY,
			path TEXT NOT NULL UNIQUE,
			stamp TEXT,
			checkVersion INTEGER NOT NULL,
			checkedAt INTEGER NOT NULL,
			blocking INTEGER NOT NULL DEFAULT 0,
			quality INTEGER NOT NULL DEFAULT 0,
			portability INTEGER NOT NULL DEFAULT 0,
			fixable INTEGER NOT NULL DEFAULT 0
		);
		-- Every finding on a chart, exactly as the check flattened it, as one value of deflated
		-- JSON, for the charts that have any. chart is chart_health.id.
		--
		-- One value per chart and not one row per finding, because a real library carries about
		-- 110 findings a chart (24,151 on 219), nearly all of them charting notes that differ only
		-- in a timestamp. As rows that is about 20 KB a chart, several times the catalog it would
		-- sit in. Kept this way the whole report, these three tables and their indexes together,
		-- measured 1.4 KB a chart over 20,000 generated charts with 108 findings each.
		--
		-- A table of its own and not a column of chart_health, because nothing counts from it:
		-- every count is in chart_health and chart_issue_codes, and this is opened only to list
		-- findings. As a column it sat on the same pages as the counts, so every pass over the
		-- counts read the findings as well, and they are most of the report's bytes.
		CREATE TABLE IF NOT EXISTS chart_findings (
			chart INTEGER PRIMARY KEY,
			findings BLOB NOT NULL
		);
		-- How many findings of each code a chart carries, one row per chart, code and severity:
		-- about a dozen a chart where the findings themselves are a hundred. Every count a
		-- Health page draws by group or by code is a GROUP BY over this, and paging through the
		-- findings walks it to learn which charts to open and how far into each to start.
		--
		-- severity is the position in HEALTH_SEVERITIES (shared/health.ts), an integer so the
		-- primary key reads worst first. severity, grp and fixable are Encore's grading of the
		-- findings (shared/issue-labels.ts and shared/issue-fixes.ts); a change to those rules
		-- rebuilds this table from the stored findings and re-reads no chart. See
		-- regradeIfRulesChanged in catalog/health.ts.
		--
		-- chart is chart_health.id. WITHOUT ROWID because it is only ever reached through its
		-- key or through the index below, which is what replacing or dropping one chart uses.
		CREATE TABLE IF NOT EXISTS chart_issue_codes (
			severity INTEGER NOT NULL,
			code TEXT NOT NULL,
			chart INTEGER NOT NULL,
			grp TEXT NOT NULL,
			findings INTEGER NOT NULL,
			fixable INTEGER NOT NULL DEFAULT 0,
			PRIMARY KEY (severity, code, chart)
		) WITHOUT ROWID;
		CREATE INDEX IF NOT EXISTS chart_issue_codes_chart ON chart_issue_codes(chart);
		-- What Chorus said about each chart's version when the library was last checked against
		-- it. See updates/library-store.ts.
		--
		-- chartHash is the local notes the verdict was reached about, and every read joins on it
		-- as well as on the path: a chart that has since been replaced or edited carries a row
		-- that describes something no longer on disk, and that row must count for nothing until
		-- the chart is checked again. alternates is the JSON of the uploads on offer, and is '[]'
		-- for every verdict but 'alternate'.
		CREATE TABLE IF NOT EXISTS chart_updates (
			path TEXT PRIMARY KEY,
			chartHash TEXT NOT NULL,
			verdict TEXT NOT NULL,
			checkedAt INTEGER NOT NULL,
			alternates TEXT NOT NULL DEFAULT '[]'
		) WITHOUT ROWID;
		-- Versions on Chorus the user chose to ignore. Keyed by the two sets of notes and not by
		-- the path, so it survives a move, and stops applying by itself when either the chart or
		-- what Chorus offers for it becomes something the user has not judged.
		CREATE TABLE IF NOT EXISTS update_ignores (
			localHash TEXT NOT NULL,
			remoteHash TEXT NOT NULL,
			ignoredAt INTEGER NOT NULL,
			PRIMARY KEY (localHash, remoteHash)
		) WITHOUT ROWID;
		-- The moves of the last tidy up, so it can be undone. A line is written before its move is
		-- made and goes when the move is undone or did not happen. See library/tidy.ts.
		CREATE TABLE IF NOT EXISTS tidy_moves (
			id INTEGER PRIMARY KEY,
			source TEXT NOT NULL,
			destination TEXT NOT NULL,
			type TEXT NOT NULL
		);
		-- A handful of single values that describe the catalog as a whole: when the issue check
		-- and the update check last finished, and which grading rules the stored findings were
		-- graded by. A table of its own because user_version holds one number and these are not
		-- about the shape of anything.
		CREATE TABLE IF NOT EXISTS catalog_meta (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL
		) WITHOUT ROWID;
		-- A chart's reports go when its row goes, in the statement that removes the row.
		--
		-- A trigger and not a call beside each delete, because two callers already delete a row
		-- (the scan, for a chart that has left the disk and for everything under a folder that is
		-- not mounted, and chart:remove) and the next one would have to remember. A finding about
		-- a chart that is not in the library, drawn beside one that is, is the report lying, and
		-- this makes it something the database cannot be left saying.
		--
		-- It does not cover a chart that never had a row. The check prunes those itself: see
		-- pruneHealth in catalog/health.ts.
		CREATE TRIGGER IF NOT EXISTS charts_reports_ad AFTER DELETE ON charts BEGIN
			DELETE FROM chart_issue_codes
				WHERE chart IN (SELECT id FROM chart_health WHERE path = old.path);
			DELETE FROM chart_findings
				WHERE chart IN (SELECT id FROM chart_health WHERE path = old.path);
			DELETE FROM chart_health WHERE path = old.path;
			DELETE FROM chart_updates WHERE path = old.path;
		END;
		${SEARCH_VIEW_SQL}
		${FTS_SQL}
		${FTS_TRIGGERS_SQL}
	`)
  migrate(db, options)
  return db
}
