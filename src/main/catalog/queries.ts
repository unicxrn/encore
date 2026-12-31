import type { CatalogGroup, CatalogGroups } from '../../shared/catalog-groups'
import { LEVELS, LEVEL_EDGES, levelRange } from '../../shared/levels'
import {
  ChartRecordSchema,
  type CatalogFacets,
  type CatalogFilter,
  type CatalogGroupsRequest,
  type CatalogSortField,
  type ChartRecord
} from '../../shared/schemas'
import { stripRichText } from '../../shared/format'
import { BLANK_FIELD_NAMES, EDITABLE_INI_KEYS } from '../../shared/metadata-fields'
import { chartKey, namesAChart } from '../../shared/chart-key'
import { songKey } from '../../shared/song-key'
import { DAY_MS, resolveAddedAt, type AddedContext } from './added'
import {
  identityColumn,
  readableColumn,
  STRIPPED_COLUMN,
  type CatalogDb,
  type StrippedSource
} from './db'

/** The names of every boolean field on ChartRecord, so BOOL_COLUMNS cannot drift from the schema. */
type BoolKeys = {
  [K in keyof ChartRecord]-?: ChartRecord[K] extends boolean ? K : never
}[keyof ChartRecord]

const COLUMNS = [
  'path',
  'chartType',
  'name',
  'artist',
  'album',
  'genre',
  'year',
  'charter',
  'diffGuitar',
  'diffBass',
  'diffDrums',
  'diffKeys',
  'diffVocals',
  'songLength',
  'hasVideo',
  'hasBackground',
  'hasAlbumArt',
  'hasLyrics',
  'folderHash',
  'modifiedTime',
  'scanVersion',
  'albumArtMd5',
  'albumTrack',
  'diffBand',
  'diffBassGhl',
  'diffDrumsReal',
  'diffGuitarCoop',
  'diffGuitarCoopGhl',
  'diffGuitarGhl',
  'diffRhythm',
  'diffRhythmGhl',
  'drumType',
  'fiveLaneDrums',
  'has2xKick',
  'hasFlexLanes',
  'hasForcedNotes',
  'hasOpenNotes',
  'hasSoloSections',
  'hasTapNotes',
  'hasVocals',
  'icon',
  'instruments',
  'loadingPhrase',
  'maxNps',
  'modchart',
  'noteCounts',
  'playlistTrack',
  'previewStartTime',
  'proDrums',
  'chartHash',
  'tempoMapHash',
  'cloneHeroChecksum',
  // Written, but never from the record: `upsertChart` replaces it with what catalog/added.ts
  // works out. It is in this list so it is read back and so the check below still covers it.
  'addedAt'
] as const satisfies readonly (keyof ChartRecord)[]

/**
 * Fails to compile if a ChartRecordSchema field is missing from COLUMNS, naming the offender.
 *
 * Without this a dropped column is invisible: it is absent from the generated upsert, so the
 * value is never written, and on read zod's .default() fills in null/false/[]. The row looks
 * plausible and every test still passes: the user just silently loses that field.
 */
type Uncovered = Exclude<keyof ChartRecord, (typeof COLUMNS)[number]>
const _allColumnsPersisted: Uncovered extends never ? true : Uncovered = true
void _allColumnsPersisted

const BOOL_COLUMNS = [
  'hasVideo',
  'hasBackground',
  'hasAlbumArt',
  'hasLyrics',
  'modchart',
  'proDrums',
  'fiveLaneDrums',
  'has2xKick',
  'hasSoloSections',
  'hasVocals',
  'hasOpenNotes',
  'hasTapNotes',
  'hasForcedNotes',
  'hasFlexLanes'
] as const satisfies readonly BoolKeys[]

/** Stored as JSON text: SQLite has no array type and these are read whole, never queried into. */
const JSON_COLUMNS = ['instruments', 'noteCounts', 'maxNps'] as const

/**
 * Decodes one JSON-text column, separating damaged user data from a caller mistake.
 *
 * Damaged data degrades to an empty list. fromRow() runs per row inside queryCharts() and
 * nothing between it and the IPC boundary catches, so a single unreadable value would
 * otherwise empty the user's entire library list instead of blanking one field on one chart.
 * Two cases count as damaged: text that will not parse, and JSON that decodes to something
 * other than an array. These columns are only ever written from arrays, so anything else
 * means the stored value is corrupt. Wrong-shaped ELEMENTS still reach the
 * ChartRecordSchema.parse() below and throw there; validating those here would mean
 * restating the schema in the decoder.
 *
 * A missing column is the caller's mistake, not corruption, and fails loudly instead: it can
 * only happen by selecting a subset of columns and handing the row to fromRow() anyway, and
 * quietly reporting every chart as having no instruments would bury that.
 */
function parseJsonColumn(column: string, value: unknown): unknown {
  if (typeof value !== 'string') throw new Error(`row is missing the ${column} column`)
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/**
 * The stripped twins, written here rather than carried on ChartRecord.
 *
 * They are an index over `name`, `artist`, `album`, `charter` and `genre`, not a field of a
 * chart, and deriving them at the one write path is what guarantees they cannot disagree with
 * the raw text they came from. On ChartRecord they would instead be five more strings for the
 * scanner to remember to set, five more crossing IPC to a renderer that strips for display
 * anyway, and a row written by any other route could carry a stripped name that was never that
 * chart's name.
 */
const DERIVED_COLUMNS = [
  STRIPPED_COLUMN.name,
  STRIPPED_COLUMN.artist,
  STRIPPED_COLUMN.album,
  STRIPPED_COLUMN.charter,
  STRIPPED_COLUMN.genre
] as const

/**
 * What a chart weighs on disk, written beside the row and not carried on ChartRecord.
 *
 * Off the record for the reason the stripped twins are: nothing that draws one chart reads
 * these, they exist to be summed across the library (catalog/storage.ts), and two more numbers
 * on every row crossing IPC would be paid by every list for a figure one tile shows.
 *
 * They are written by EVERY upsert, as null when the caller has no measurement. A row is
 * rewritten because the chart's files changed or the scanner did, and in the first case
 * whatever changed may have changed the size, so a rewrite that kept the old numbers would be
 * the catalog vouching for a measurement of files that are no longer there. The scanner
 * measures on every write, so this is for a caller that did not. Null is "not measured", and
 * storage.ts measures it again.
 */
const MEASURED_COLUMNS = ['sizeBytes', 'videoBytes'] as const

/** The bytes a chart occupies and how many of them are video. See MEASURED_COLUMNS. */
export interface ChartSizes {
  sizeBytes: number
  videoBytes: number
}

/** What `upsertChart` takes besides the record: how to date the chart, and what it weighs. */
export interface UpsertContext extends AddedContext {
  /** Omitted or null writes "not measured", which is the right answer for a caller that did not. */
  sizes?: ChartSizes | null
}

/** Null in, null out: an absent name has no stripped form, and '' would claim it has an empty one. */
function strippedOrNull(value: string | null): string | null {
  return value === null ? null : stripRichText(value)
}

function toRow(record: ChartRecord): Record<string, unknown> {
  const row: Record<string, unknown> = { ...record }
  for (const col of BOOL_COLUMNS) row[col] = record[col] ? 1 : 0
  for (const col of JSON_COLUMNS) row[col] = JSON.stringify(record[col])
  row[STRIPPED_COLUMN.name] = strippedOrNull(record.name)
  row[STRIPPED_COLUMN.artist] = strippedOrNull(record.artist)
  row[STRIPPED_COLUMN.album] = strippedOrNull(record.album)
  row[STRIPPED_COLUMN.charter] = strippedOrNull(record.charter)
  row[STRIPPED_COLUMN.genre] = strippedOrNull(record.genre)
  return row
}

function fromRow(row: Record<string, unknown>): ChartRecord {
  const out: Record<string, unknown> = { ...row }
  for (const col of BOOL_COLUMNS) out[col] = row[col] === 1
  for (const col of JSON_COLUMNS) out[col] = parseJsonColumn(col, row[col])
  delete out.id
  return ChartRecordSchema.parse(out)
}

// Hoisted: cols/placeholders/updates are invariant, so build the SQL once at module load.
const WRITTEN_COLUMNS: readonly string[] = [...COLUMNS, ...DERIVED_COLUMNS, ...MEASURED_COLUMNS]
const UPSERT_COLS = WRITTEN_COLUMNS.join(', ')
const UPSERT_PLACEHOLDERS = WRITTEN_COLUMNS.map((c) => `@${c}`).join(', ')
const UPSERT_UPDATES = WRITTEN_COLUMNS.filter((c) => c !== 'path')
  .map((c) => `${c} = @${c}`)
  .join(', ')
const UPSERT_SQL = `INSERT INTO charts (${UPSERT_COLS}) VALUES (${UPSERT_PLACEHOLDERS})
	 ON CONFLICT(path) DO UPDATE SET ${UPSERT_UPDATES}`

/**
 * Write one chart's row, and with it the two things about a chart only the catalog decides.
 *
 * The added date is worked out here and nowhere else, from the names the record carries, the
 * row already at this path and the date `chart_added` holds (catalog/added.ts). One transaction
 * around the lookup, the entry and the row, so an interrupted write cannot leave a date entered
 * for a chart that was never written, or a row written with a date its names do not have.
 */
export function upsertChart(db: CatalogDb, record: ChartRecord, context: UpsertContext = {}): void {
  db.transaction(() => {
    const row = toRow(record)
    row.addedAt = resolveAddedAt(db, record, context)
    row.sizeBytes = context.sizes?.sizeBytes ?? null
    row.videoBytes = context.sizes?.videoBytes ?? null
    upsertStatement(db).run(row)
  })()
}

/**
 * The upsert, compiled once per connection.
 *
 * It used to be compiled on every call. At sixty columns that is most of what writing a row
 * costs, and keeping it is what pays for the two lookups the added date needs. Writing 20,000
 * generated rows in one transaction took 4.6 s with neither change and takes about 2.1 s with
 * both; rewriting all of them, which is the shape of a SCAN_VERSION bump, went from 3.8 s to
 * about 1.2 s.
 */
const upserts = new WeakMap<CatalogDb, ReturnType<CatalogDb['prepare']>>()

function upsertStatement(db: CatalogDb): ReturnType<CatalogDb['prepare']> {
  let statement = upserts.get(db)
  if (statement === undefined) {
    statement = db.prepare(UPSERT_SQL)
    upserts.set(db, statement)
  }
  return statement
}

/**
 * Quote each term so FTS5 operators in user input can't break the query.
 * Quotes and NUL bytes are stripped first: either would terminate the quoted
 * phrase early and make FTS5 throw "unterminated string".
 *
 * The search text goes through the same stripper as the index. That is what keeps a raw paste out
 * of song.ini working now that the index holds only the readable form: the quoting below turns
 * `<color=#8200f3>SirMonkfish</color>` into a phrase of the tag's own tokens with the name buried
 * among them, and the index holds the name alone. Without this, the one search certain to contain
 * the name would be the one search that finds nothing.
 */
function ftsQuery(search: string): string {
  return stripRichText(search)
    .split(/\s+/)
    .map((term) => term.replace(/["\0]/g, '').trim())
    .filter(Boolean)
    .map((term) => `"${term}"*`)
    .join(' ')
}

// Maps the filter's missing-asset kinds to catalog columns. Column names come
// from this closed map (kinds are zod-enum validated), never from user input,
// so interpolating them into SQL is safe.
const MISSING_COLUMN = {
  video: 'hasVideo',
  background: 'hasBackground',
  albumArt: 'hasAlbumArt',
  lyrics: 'hasLyrics'
} as const

/**
 * One fragment of a WHERE clause, with the values its placeholders stand for.
 *
 * Constraints carry parameters now that they compare against user-supplied text, so they cannot
 * be plain strings any more. Every clause builder below returns this shape and `constraintClause`
 * concatenates them, which is what keeps the SQL and the parameter list in the same order: get
 * them out of step and better-sqlite3 binds the artist into the album's placeholder.
 */
interface Clause {
  sql: string
  params: unknown[]
}

const NO_CLAUSE: Clause = { sql: '', params: [] }

function joinClauses(clauses: Clause[]): Clause {
  return {
    sql: clauses.map((c) => c.sql).join(''),
    params: clauses.flatMap((c) => c.params)
  }
}

/**
 * `AND hasX = 0` per requested missing kind (empty string when none).
 *
 * 'all' chains the conditions with AND: every listed asset must be absent. 'any' wraps
 * them in a single parenthesised OR, so one absent asset is enough; the parentheses matter
 * because this clause is concatenated onto a WHERE that already has other AND terms.
 */
function missingClause(filter: CatalogFilter, prefix = ''): Clause {
  const { missing, missingMode } = filter
  if (!missing?.length) return NO_CLAUSE
  const conditions = missing.map((kind) => `${prefix}${MISSING_COLUMN[kind]} = 0`)
  return {
    sql:
      missingMode === 'any'
        ? ` AND (${conditions.join(' OR ')})`
        : conditions.map((c) => ` AND ${c}`).join(''),
    params: []
  }
}

/**
 * `AND` at least one editable detail is blank (empty when the filter does not ask).
 *
 * Built from the editor's own list of fields, whose names are the catalog's column names. The raw
 * column and not its readable form: a title that is nothing but colour tags has something in it,
 * and offering to fill it in would be calling the user's own text missing.
 */
function missingDetailsClause(filter: CatalogFilter, prefix = ''): Clause {
  if (!filter.missingDetails) return NO_CLAUSE
  const blank = EDITABLE_INI_KEYS.map((key) => `TRIM(COALESCE(${prefix}${key}, '')) IN ('', ?)`)
  return {
    sql: ` AND (${blank.join(' OR ')})`,
    params: EDITABLE_INI_KEYS.map((key) => BLANK_FIELD_NAMES[key])
  }
}

/**
 * `AND` nothing has a record of this chart being played (empty when the filter does not ask).
 *
 * TWO sources have to be silent, not one. `plays` is what Encore watched happen, which starts
 * when Encore was installed. `score_charts` is what Clone Hero's own score files say, which goes
 * back to whenever the user first played the chart, and is why this filter now means roughly what
 * its name has always claimed. A chart matching only the first test was the old behaviour and was
 * wrong for anyone who played before installing Encore, which is everyone.
 *
 * A chart with no `cloneHeroChecksum` matches, and must: nothing can ever join either source to
 * it, so excluding it would hide it from both halves of a played/unplayed split. Both tests are
 * correlated subqueries rather than LEFT JOINs so this composes with both query shapes below
 * without changing either one's column list or its `charts.*` select, and both are index lookups.
 *
 * The `score_charts` test asks for a play count or a score row rather than for the mere presence
 * of a record. The game writes a record because a chart was played, so the distinction is
 * theoretical, but a record carrying neither would be evidence of nothing and must not hide a
 * chart from this list.
 *
 * See CatalogFilterSchema for what this still cannot see, which is a play on another machine.
 */
function neverPlayedClause(filter: CatalogFilter, prefix = ''): Clause {
  if (!filter.neverPlayed) return NO_CLAUSE
  return {
    sql: ` AND (${prefix}cloneHeroChecksum IS NULL OR (NOT EXISTS (
		SELECT 1 FROM plays WHERE plays.checksum = ${prefix}cloneHeroChecksum
	) AND NOT EXISTS (
		SELECT 1 FROM score_charts WHERE score_charts.checksum = ${prefix}cloneHeroChecksum
			AND (score_charts.playCount > 0 OR score_charts.rowCount > 0)
	)))`,
    params: []
  }
}

/**
 * `AND` this chart is one the user hearted (empty when the filter does not ask).
 *
 * The join is on `identityColumn`, the one expression this app compares a chart's three names
 * through: see shared/favourites.ts for why a favourite is attached to the chart rather than to a
 * path or to either chart hash, and shared/chart-key.ts for why the comparison is over the readable
 * text. Its `COALESCE(..., '')` is the other half of the rule the writer applies, where a chart
 * with no charter is favourited as a chart whose charter is ''.
 *
 * The comparison's case rule comes from the favourites columns, which are declared COLLATE NOCASE:
 * in SQLite a binary comparison takes the collation of its left operand's column, so putting the
 * favourite on the left is what makes this case-insensitive, and it is the same rule the PRIMARY
 * KEY dedupes by. Written as EXISTS rather than a join so it composes onto both query shapes
 * without touching either one's column list, exactly as `neverPlayedClause` does.
 *
 * One favourite can match several rows, and that is the definition working rather than a leak: two
 * copies of one charter's chart of one song are one chart hearted twice over, which is what
 * `catalog:duplicates` already calls an exact duplicate.
 */
function favouritesClause(filter: CatalogFilter, prefix = ''): Clause {
  if (!filter.favouritesOnly) return NO_CLAUSE
  const field = (column: StrippedSource): string => identityColumn(column, prefix)
  return {
    sql: ` AND EXISTS (SELECT 1 FROM favourites WHERE favourites.name = ${field('name')}
		AND favourites.artist = ${field('artist')} AND favourites.charter = ${field('charter')})`,
    params: []
  }
}

/**
 * `AND LOWER(col) = LOWER(?)`, or nothing for an absent or blank value.
 *
 * Blank counts as absent so a picker reset to its "any" option (which posts an empty string)
 * clears the filter instead of asking for charts whose artist is literally "". NULL columns
 * never match, which they should not: an unknown artist is not the artist you picked.
 *
 * `expression` is SQL built here or in db.ts, never user input.
 */
function exactTextClause(expression: string, value: string | undefined): Clause {
  const trimmed = value?.trim()
  if (!trimmed) return NO_CLAUSE
  return { sql: ` AND LOWER(${expression}) = LOWER(?)`, params: [trimmed] }
}

/**
 * Escape the wildcards LIKE would otherwise read as syntax.
 *
 * Without this, a user searching for an album with an underscore in it gets a single-character
 * wildcard, and one containing '%' matches the whole library. The backslash has to be escaped
 * first or it would escape the escapes added after it.
 */
function likeContains(value: string): string {
  return `%${value.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`
}

/** `AND LOWER(album) LIKE %value%`. See CatalogFilterSchema on why album is a substring match. */
function albumClause(filter: CatalogFilter, prefix = ''): Clause {
  const value = filter.album?.trim()
  if (!value) return NO_CLAUSE
  return {
    sql: ` AND LOWER(${readableColumn('album', prefix)}) LIKE LOWER(?) ESCAPE '\\'`,
    params: [likeContains(value)]
  }
}

/**
 * Inclusive `>=` / `<=` bounds on a numeric column, either end optional.
 *
 * A NULL column fails both comparisons in SQL, so a chart with no year or no stored length drops
 * out as soon as either bound is set. That is deliberate: an unknown value cannot be shown to be
 * inside the range the user asked for, and quietly including it would put three-hour charts in a
 * "under four minutes" list.
 */
function rangeClause(
  column: string,
  min: number | undefined,
  max: number | undefined,
  prefix: string
): Clause {
  const parts: Clause[] = []
  if (min !== undefined) parts.push({ sql: ` AND ${prefix}${column} >= ?`, params: [min] })
  if (max !== undefined) parts.push({ sql: ` AND ${prefix}${column} <= ?`, params: [max] })
  return joinClauses(parts)
}

/**
 * `AND` this chart was added within the last N days (empty when the filter does not ask).
 *
 * The cutoff is computed here, from the clock of the process that owns the catalog, and bound as
 * a parameter: the renderer names a number of days and never a timestamp, so two windows cannot
 * disagree about what "now" was. A NULL `addedAt` fails the comparison, which is the intent: see
 * `ChartRecord.addedAt`.
 *
 * The two pages of one list are asked for a moment apart and so against cutoffs a moment apart.
 * A chart could in principle leave the window between them. It would have to have been added
 * exactly N days ago to the second, and the cost is one row missing from a page the user has to
 * scroll to; holding a cutoff across requests would need the renderer to send one, which is the
 * thing the first paragraph rules out.
 */
function addedWithinClause(filter: CatalogFilter, prefix: string, now: number): Clause {
  if (filter.addedWithinDays === undefined) return NO_CLAUSE
  return {
    sql: ` AND ${prefix}addedAt >= ?`,
    params: [now - filter.addedWithinDays * DAY_MS]
  }
}

/** Notes a second on a part's Expert track, or NULL without one. Takes the part as a parameter. */
const notesPerSecond = (prefix: string): string =>
  `(SELECT json_extract(track.value, '$.count') * 1000.0 / NULLIF(${prefix}songLength, 0)
		FROM json_each(${prefix}noteCounts) AS track
		WHERE json_extract(track.value, '$.instrument') = ?
			AND json_extract(track.value, '$.difficulty') = 'expert'
			AND json_extract(track.value, '$.count') > 0)`

/** `AND` this chart is of one level. The lower end is in and the upper is not. */
function levelClause(filter: CatalogFilter, prefix = ''): Clause {
  if (!filter.level) return NO_CLAUSE
  const { part, level } = filter.level
  const [min, max] = levelRange(part, level)
  const speed = notesPerSecond(prefix)
  const parts: Clause[] = []
  if (min !== null) parts.push({ sql: ` AND ${speed} >= ?`, params: [part, min] })
  if (max !== null) parts.push({ sql: ` AND ${speed} < ?`, params: [part, max] })
  return joinClauses(parts)
}

/**
 * Every non-search constraint, in the order they are ANDed onto a WHERE that already has a term.
 *
 * Artist and charter compare the readable form, because that is what `chartFacets` offers and the
 * two have to agree: a picker listing `SirMonkfish` and a filter matching only
 * `<color=#8200f3>SirMonkfish</color>` is an option that returns nothing. Genre compares the
 * readable form too, since schema 11. It compared the raw text while nothing counted genres;
 * `libraryComposition` now does, on the readable form, and a bar reading "Rock, 241" over a
 * filter that returned 239 would be this same disagreement with a number on it.
 */
function constraintClause(filter: CatalogFilter, prefix = '', now: number = Date.now()): Clause {
  return joinClauses([
    missingClause(filter, prefix),
    missingDetailsClause(filter, prefix),
    neverPlayedClause(filter, prefix),
    favouritesClause(filter, prefix),
    exactTextClause(readableColumn('artist', prefix), filter.artist),
    exactTextClause(readableColumn('genre', prefix), filter.genre),
    exactTextClause(readableColumn('charter', prefix), filter.charter),
    albumClause(filter, prefix),
    rangeClause('year', filter.yearMin, filter.yearMax, prefix),
    rangeClause('songLength', filter.lengthMinMs, filter.lengthMaxMs, prefix),
    addedWithinClause(filter, prefix, now),
    levelClause(filter, prefix)
  ])
}

/**
 * Whether an FTS query has to join `charts` to answer this filter.
 *
 * The FTS table carries only the four indexed text columns, so any constraint reading a real
 * chart column needs the join. Adding a constraint without adding it here costs a SQL error on
 * the search path only, which is exactly the path the cheaper count was written to avoid.
 *
 * Written as "is the constraint clause empty" rather than as a second list of the filter's
 * fields, because the second list is the one that gets forgotten.
 */
function needsChartsJoin(filter: CatalogFilter): boolean {
  return constraintClause(filter, 'charts.').sql !== ''
}

/**
 * The catalog column each sort option orders by, and whether it sorts as text.
 *
 * A closed map keyed by the zod enum, so the ORDER BY is always built from a literal here and
 * never from anything that crossed the IPC boundary. `satisfies` is what makes a new enum member
 * a compile error rather than an undefined column name spliced into SQL.
 */
const SORT_COLUMN = {
  title: 'name',
  artist: 'artist',
  album: 'album',
  charter: 'charter',
  year: 'year',
  length: 'songLength',
  added: 'addedAt'
} as const satisfies Record<CatalogSortField, keyof ChartRecord>

/**
 * The sorts whose column holds text, mapped to the raw column whose readable form they order by.
 *
 * Membership of this map is what decides both the case-insensitive collation and whether the sort
 * reads the stripped twin, which is right: the two go together, and a text column with no
 * stripped twin is a column this map must not carry.
 */
const TEXT_SORTS = {
  title: 'name',
  artist: 'artist',
  album: 'album',
  charter: 'charter'
} as const satisfies Partial<Record<CatalogSortField, StrippedSource>>

/** The SQL a sort orders by, and whether it is text. */
function sortExpression(sort: CatalogSortField, prefix: string): { sql: string; text: boolean } {
  const source: StrippedSource | undefined = (
    TEXT_SORTS as Partial<Record<CatalogSortField, StrippedSource>>
  )[sort]
  return source === undefined
    ? { sql: `${prefix}${SORT_COLUMN[sort]}`, text: false }
    : { sql: readableColumn(source, prefix), text: true }
}

/**
 * The ORDER BY body for a page of this filter.
 *
 * Three things are going on, and all three are about paging rather than about one screen:
 *
 * - Nulls always sort last, in both directions (`col IS NULL` first in the key). SQLite puts
 *   them first ascending, so "by year, oldest first" would otherwise open on the six charts
 *   whose year nobody knows.
 * - `path` ends every key. It is UNIQUE, so the order is total. Without a tiebreaker SQLite may
 *   return tied rows in any order it likes, and it need not pick the same one twice: with
 *   LIMIT/OFFSET paging that loses rows off the end of one page and repeats them on the next.
 *   Ninety-two of a real 222-chart library share an artist with something else, so ties are the
 *   normal case for every sort but length.
 * - No sort named keeps what each query shape did before: relevance for a search, title order
 *   for the plain list.
 *
 * Every text sort orders by the readable form. Sorting the raw one files a title that opens with
 * a colour tag under `<`, which is to say at the very top of the Installed list, nowhere near
 * where the name on screen says it belongs.
 *
 * One sort leaves the `IS NULL` term out, in one direction: newest added first. SQLite orders
 * NULL below every value, so a descending sort already puts it last and the term changes
 * nothing about the rows. What it changes is the plan. With the term in front, no index can
 * serve the ORDER BY and every row in the library goes through the sorter; without it SQLite
 * walks `charts_added` backwards and stops after a page. That is the list Home and the Library
 * open on, and it is the sorter's worst case as well, because a catalog's rows sit roughly in
 * the order they were added and each one read displaces something already in the top hundred.
 * Measured over a generated 20,000 row catalog: the first page took 65 to 80 ms through the
 * sorter and takes 2.3 ms off the index. Oldest first stays with the sorter at 21 ms, the same
 * as the year and length sorts, and is the sorter's good case for the same reason newest first
 * is its bad one.
 *
 * The other sorts keep the term in both directions. None of them has an index to walk, so
 * dropping it would change their SQL and buy nothing.
 */
function orderClause(filter: CatalogFilter, prefix: string, fallback: string): string {
  const sort = filter.sort
  if (!sort) return fallback
  const { sql: column, text } = sortExpression(sort, prefix)
  const collate = text ? ' COLLATE NOCASE' : ''
  const direction = filter.direction === 'desc' ? 'DESC' : 'ASC'
  const tiebreak = `${readableColumn('name', prefix)} COLLATE NOCASE, ${prefix}path`
  const nullsLast = sort === 'added' && direction === 'DESC' ? '' : `${column} IS NULL, `
  return `${nullsLast}${column}${collate} ${direction}, ${tiebreak}`
}

/**
 * `now` is the clock `addedWithinDays` counts back from, and a parameter on both readers for one
 * reason: a test that holds it still. Nothing else may pass it.
 */
export function queryCharts(
  db: CatalogDb,
  filter: CatalogFilter,
  now: number = Date.now()
): ChartRecord[] {
  const fts = ftsQuery(filter.search)
  const rows = fts
    ? ((): unknown[] => {
        const constraint = constraintClause(filter, 'charts.', now)
        const order = orderClause(filter, 'charts.', 'rank')
        return db
          .prepare(
            `SELECT charts.* FROM charts_fts JOIN charts ON charts.id = charts_fts.rowid
				 WHERE charts_fts MATCH ?${constraint.sql} ORDER BY ${order} LIMIT ? OFFSET ?`
          )
          .all(fts, ...constraint.params, filter.limit, filter.offset)
      })()
    : ((): unknown[] => {
        const constraint = constraintClause(filter, '', now)
        // The unsorted Installed list is the default view, so its fallback order is the one a
        // marked-up title was landing at the top of.
        const order = orderClause(filter, '', `${readableColumn('name')} COLLATE NOCASE, path`)
        return db
          .prepare(
            `SELECT * FROM charts WHERE 1 = 1${constraint.sql}
				 ORDER BY ${order} LIMIT ? OFFSET ?`
          )
          .all(...constraint.params, filter.limit, filter.offset)
      })()
  return (rows as Record<string, unknown>[]).map(fromRow)
}

export function countCharts(
  db: CatalogDb,
  filter: CatalogFilter,
  now: number = Date.now()
): number {
  const fts = ftsQuery(filter.search)
  // The FTS count needs the charts join only when has-column constraints apply.
  let row: unknown
  if (fts) {
    const constraint = constraintClause(filter, 'charts.', now)
    row = needsChartsJoin(filter)
      ? db
          .prepare(
            `SELECT count(*) AS n FROM charts_fts JOIN charts ON charts.id = charts_fts.rowid
						 WHERE charts_fts MATCH ?${constraint.sql}`
          )
          .get(fts, ...constraint.params)
      : db.prepare(`SELECT count(*) AS n FROM charts_fts WHERE charts_fts MATCH ?`).get(fts)
  } else {
    const constraint = constraintClause(filter, '', now)
    row = db
      .prepare(`SELECT count(*) AS n FROM charts WHERE 1 = 1${constraint.sql}`)
      .get(...constraint.params)
  }
  return (row as { n: number }).n
}

/**
 * The charts a filter keeps, gathered by artist, genre or level, each with a count.
 *
 * Grouped on the expression the matching filter compares, so a group reading "Rock, 241" opens
 * on 241 charts. Text groups come biggest first and levels easiest first; every level is
 * answered, with a zero where the library has none, since four fixed steps with one missing
 * read as a mistake.
 */
export function catalogGroups(
  db: CatalogDb,
  { by, part, filter }: CatalogGroupsRequest,
  now: number = Date.now()
): CatalogGroups {
  const fts = ftsQuery(filter.search)
  const prefix = fts ? 'charts.' : ''
  const constraint = constraintClause(filter, prefix, now)
  const from = fts
    ? `charts_fts JOIN charts ON charts.id = charts_fts.rowid WHERE charts_fts MATCH ?`
    : `charts WHERE 1 = 1`
  const [low, middle, high] = LEVEL_EDGES[part]
  const value =
    by === 'level'
      ? `(SELECT CASE WHEN speed < ? THEN 'relaxed' WHEN speed < ? THEN 'medium'
					WHEN speed < ? THEN 'hard' WHEN speed IS NOT NULL THEN 'intense' END
				FROM (SELECT ${notesPerSecond(prefix)} AS speed))`
      : `NULLIF(${readableColumn(by, prefix)}, '')`
  const rows = db
    .prepare(
      `SELECT value, COUNT(*) AS count, MAX(art) AS art FROM (
				SELECT ${value} AS value, ${prefix}albumArtMd5 AS art FROM ${from}${constraint.sql}
			) GROUP BY value COLLATE NOCASE ORDER BY count DESC, value COLLATE NOCASE`
    )
    .all(
      ...(by === 'level' ? [low, middle, high, part] : []),
      ...(fts ? [fts] : []),
      ...constraint.params
    ) as (Omit<CatalogGroup, 'value'> & { value: string | null })[]
  const groups = rows.filter((row): row is CatalogGroup => row.value !== null)
  return {
    groups:
      by === 'level'
        ? LEVELS.map(
            ({ id }) =>
              groups.find((group) => group.value === id) ?? { value: id, count: 0, art: null }
          )
        : groups,
    ungrouped: rows.find((row) => row.value === null)?.count ?? 0
  }
}

/**
 * The distinct values behind the Installed view's pickers.
 *
 * Read from the catalog rather than from a fixed list, so a picker can only ever offer a choice
 * that some chart actually has and every option returns at least one row. Grouped case-insensitively
 * because the filters match that way: two rows spelling one charter differently would otherwise
 * be two entries that return the same charts.
 *
 * Blank and whitespace-only values are dropped. song.ini carries plenty of `genre = ` lines, and
 * an empty option in a dropdown is a choice nobody can read.
 *
 * All three group on the readable form, so one charter who styles their name differently in two
 * charts is one option rather than two that each return half their work. The value offered is the
 * readable one too, which is what the filter clauses compare against.
 *
 * No album list, by design: see CatalogFacets.
 */
export function chartFacets(db: CatalogDb): CatalogFacets {
  const distinctText = (column: 'artist' | 'genre' | 'charter'): string[] => {
    const value = readableColumn(column)
    return (
      db
        .prepare(
          `SELECT ${value} AS v FROM charts
					 WHERE ${value} IS NOT NULL AND TRIM(${value}) <> ''
					 GROUP BY ${value} COLLATE NOCASE
					 ORDER BY ${value} COLLATE NOCASE`
        )
        .all() as { v: string }[]
    ).map((r) => r.v)
  }
  const years = (
    db
      .prepare(`SELECT DISTINCT year AS v FROM charts WHERE year IS NOT NULL ORDER BY year DESC`)
      .all() as { v: number }[]
  ).map((r) => r.v)
  return {
    artists: distinctText('artist'),
    genres: distinctText('genre'),
    charters: distinctText('charter'),
    years
  }
}

export function getChartByPath(db: CatalogDb, path: string): ChartRecord | null {
  const row = db.prepare(`SELECT * FROM charts WHERE path = ?`).get(path)
  return row ? fromRow(row as Record<string, unknown>) : null
}

/** The two stored values a staleness comparison reads. */
export interface ChartFreshness {
  folderHash: string
  scanVersion: number
}

/**
 * Reads just the freshness stamps for a path, with no schema parse.
 *
 * Deliberately narrow rather than a getChartByPath() call: parsing the whole record would let
 * damaged data in a column the comparison never reads throw first. In the scanner that throw
 * is swallowed by per-chart error isolation, which skips the chart, so the row that most
 * needs rewriting becomes the one row a rescan can never reach. Reading only these two
 * columns keeps the check answerable no matter what else in the row is damaged.
 */
export function getChartFreshness(db: CatalogDb, path: string): ChartFreshness | null {
  const row = db.prepare(`SELECT folderHash, scanVersion FROM charts WHERE path = ?`).get(path)
  return (row as ChartFreshness | undefined) ?? null
}

export function deleteChartByPath(db: CatalogDb, path: string): void {
  db.prepare(`DELETE FROM charts WHERE path = ?`).run(path)
}

/**
 * The one WHERE that answers "is this chart in my library", shared by the two queries that ask.
 *
 * Written once and interpolated twice, because these two used to be two spellings of the same
 * question: this clause compared `LOWER(name)` against the RAW `song.ini` text while
 * `CHART_BY_META_SQL` below and `favouritesClause` above compared the readable form, so a chart
 * whose Chorus copy carries colour markup in its title and whose local copy has had it edited out
 * was one chart to a heart and two to Hide owned. shared/chart-key.ts argues why the readable form
 * is the right one of the two; `identityColumn` in db.ts is the expression, and `charts_meta` is
 * the index built from that same expression so this is a lookup rather than a scan.
 *
 * A NULL column still never matches a key that names something: `identityColumn` reads it as '',
 * and a key of '' is refused by `namesAChart` before it reaches here.
 */
const IDENTITY_WHERE = `${identityColumn('name')} = ? COLLATE NOCASE
		 AND ${identityColumn('artist')} = ? COLLATE NOCASE
		 AND ${identityColumn('charter')} = ? COLLATE NOCASE`

// Hoisted like UPSERT_SQL: built once at module load.
const EXISTS_BY_META_SQL = `SELECT 1 FROM charts WHERE ${IDENTITY_WHERE} LIMIT 1`

/**
 * For each key (in input order), returns true if any catalog row is that chart.
 *
 * What Explore's Hide owned and the chart page's IN LIBRARY badge are: a Chorus result held up
 * against the catalog. A metadata match means "this song by this charter is in your library", not
 * this exact chart version, and it is the same match a favourite and a setlist entry make.
 *
 * Keys are normalised here rather than at the call sites. Chorus hands over whatever the charter
 * typed, markup included, and the columns this compares against hold the readable form, so a raw
 * key would compare a colour tag against a name and find nothing. `chartKey` is idempotent, so a
 * caller that already normalised loses nothing by passing through it again.
 *
 * A key that names no chart is false without asking the database. "Do I have this" is not
 * answerable about a chart with no title, for the reason `namesAChart` gives: the name such a chart
 * would be matched under is its folder's, which is a display fallback and not an identity.
 */
export function chartsExistByMeta(
  db: CatalogDb,
  keys: { name: string; artist: string; charter: string }[]
): boolean[] {
  const stmt = db.prepare(EXISTS_BY_META_SQL)
  return keys.map((raw) => {
    const key = chartKey(raw)
    if (!namesAChart(key)) return false
    return stmt.get(key.name, key.artist, key.charter) !== undefined
  })
}

/**
 * For each song (in input order), whether the library has it from any charter.
 *
 * What Discover, Home's new songs and Surprise me ask, where `chartsExistByMeta` is the wrong
 * question: a song the player has from one charter is not new because another charted it too.
 *
 * Reads every title, because the comparison is looser than any index here can answer.
 */
export function songsOwned(db: CatalogDb, songs: { name: string; artist: string }[]): boolean[] {
  const rows = db
    .prepare(
      'SELECT DISTINCT name, artist FROM charts WHERE name IS NOT NULL AND artist IS NOT NULL'
    )
    .all() as { name: string; artist: string }[]
  const held = new Set(rows.map(songKey))
  return songs.map((song) => held.has(songKey(song)))
}

/**
 * The library's row for each of these charts, in the order asked, or null where it holds none.
 *
 * What a setlist is drawn from. A setlist entry is three names and no path (shared/setlists.ts says
 * why), so the screen that lists one has to ask the catalog what it currently has under those
 * names: which entries the user can actually play, how long each runs, and what art to draw.
 *
 * `IDENTITY_WHERE`, which is the same test `chartsExistByMeta` makes and the same one
 * `favouritesClause` makes. An entry is stored as the words on screen, so it has to be matched by
 * them, or a setlist would lose a chart the user can see in their own library; that used to be true
 * of this query and not of `chartsExistByMeta`, and the two are now one clause.
 *
 * One row even when several match. Two copies of one charter's chart of one song are one chart,
 * which is what `catalog:duplicates` calls an exact duplicate, and a setlist naming it twice would
 * be the list reporting on the filesystem instead of on the music. `ORDER BY path` makes which
 * copy comes back the same answer twice running rather than whatever the query planner reached
 * first.
 */
const CHART_BY_META_SQL = `SELECT * FROM charts
	 WHERE ${IDENTITY_WHERE}
	 ORDER BY path LIMIT 1`

export function chartsByMeta(
  db: CatalogDb,
  keys: { name: string; artist: string; charter: string }[]
): (ChartRecord | null)[] {
  const stmt = db.prepare(CHART_BY_META_SQL)
  return keys.map((raw) => {
    const key = chartKey(raw)
    if (!namesAChart(key)) return null
    const row = stmt.get(key.name, key.artist, key.charter)
    return row ? fromRow(row as Record<string, unknown>) : null
  })
}
