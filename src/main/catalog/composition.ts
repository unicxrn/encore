import {
  COMPOSITION_TOP_DEFAULT,
  INTENSITY_INSTRUMENTS,
  INTENSITY_OPEN_FROM,
  LENGTH_BUCKET_EDGES_MS,
  type CountedValue,
  type IntensityDistribution,
  type IntensityInstrument,
  type LibraryComposition,
  type RankedCounts
} from '../../shared/library-stats'
import { readableColumn, type CatalogDb } from './db'

/**
 * What the library is made of, counted in SQL.
 *
 * Every number the Insights screen draws that is about the catalog and not about plays. Before
 * this the only aggregate on offer was `chartFacets`, which lists distinct values with no counts,
 * so a library with no play data had nothing to show for itself.
 *
 * ONE statement, and its shape is the result of measuring three. Over a generated 20,000 row
 * catalog whose table is 72 MB:
 *
 * - Fourteen separate statements, one per list, took about 300 ms. Each is a pass
 *   over `charts`, and a pass costs about 20 ms whatever it computes, because the rows are wide
 *   (two JSON columns of note counts) and the scan reads all of every one.
 * - The same fourteen under a covering index over the seventeen columns they read took
 *   37 ms, for 2.1 MB of index and 55 ms to build it.
 * - This statement took 65 ms with no index at all. It reads `charts` once into
 *   a narrow materialised projection and runs every aggregate over that.
 *
 * The index was not added. It would buy about 30 ms on a screen that asks once per visit, and
 * it would have to list every column any of these aggregates reads: adding a bar to Insights
 * would mean a migration that drops and rebuilds an index, and forgetting would be silent,
 * because the query would go back to scanning the table and still return the right answer.
 */

/**
 * The rating column behind each part. Column names come from this closed map, never from the
 * caller, so interpolating them into SQL is safe.
 */
const RATING_COLUMN: Record<IntensityInstrument, string> = {
  guitar: 'diffGuitar',
  bass: 'diffBass',
  drums: 'diffDrums',
  keys: 'diffKeys',
  rhythm: 'diffRhythm',
  guitarcoop: 'diffGuitarCoop',
  guitarghl: 'diffGuitarGhl',
  bassghl: 'diffBassGhl',
  rhythmghl: 'diffRhythmGhl',
  guitarcoopghl: 'diffGuitarCoopGhl'
}

/**
 * What one chart says about one part, as a single number: null when the part is not counted,
 * -1 when it is charted and unrated, and the rating otherwise.
 *
 * This is `partState` from shared/format.ts in SQL, and the two have to keep agreeing because a
 * bar here and a badge on a row are the same claim. `instruments` is JSON text and the part is
 * looked for with its quotes on, so `"guitar"` does not find itself inside `"guitarcoop"`. A part
 * the notes do not carry is not counted whatever song.ini rates it: that rating is a conversion
 * artifact. An empty list means the notes were never read, and such a row counts only if it has
 * a rating, since without one nothing says the part exists.
 *
 * A negative rating is song.ini's "unset". The scanner stores it as null; the test is repeated
 * here so a row written before that rule reads as unrated and not as a bar at -1.
 */
function partStateSql(instrument: IntensityInstrument): string {
  const rating = RATING_COLUMN[instrument]
  return `CASE
			WHEN instr(instruments, '"${instrument}"') > 0
				THEN CASE WHEN ${rating} >= 0 THEN ${rating} ELSE -1 END
			WHEN instruments = '[]' AND ${rating} >= 0 THEN ${rating}
		END`
}

/**
 * The length bucket a chart falls in, as an index into `LENGTH_BUCKET_EDGES_MS`.
 *
 * Built from the edges, so the SQL and the constant the screen labels its bars from are one
 * list. Evaluated top down, so each test only has to name its upper edge.
 */
const LENGTH_BUCKET_SQL = ((): string => {
  const uppers = LENGTH_BUCKET_EDGES_MS.slice(1)
  const whens = uppers.map((upper, i) => `WHEN length < ${upper} THEN ${i}`)
  return `CASE ${whens.join(' ')} ELSE ${uppers.length} END`
})()

/**
 * One text column's values with their chart counts.
 *
 * Two levels of grouping, and the inner one is what picks the label. Grouping straight to
 * `COLLATE NOCASE` leaves the spelling of each group to whichever row SQLite happened to visit,
 * so 240 charts tagged `Rock` and one tagged `ROCK` could be drawn as "ROCK, 241". The inner
 * query counts each exact spelling and the outer one folds case over those counts with a single
 * `MAX()`: SQLite takes a bare column from the row holding the maximum when a query has exactly
 * one, which makes `label` the spelling most of the group's charts use.
 *
 * Blank and missing values are left out and counted by subtraction in `ranked`. They are not a
 * value, and a bar labelled with nothing is a bar nobody can read.
 *
 * The text grouped is `readableColumn`, the very expression the Library's genre and charter
 * filters compare, with nothing done to it on the way. That is what makes a count here the
 * number of rows the filter returns for the same value, and not merely close to it.
 */
function rankedSql(kind: 'genre' | 'charter'): string {
  return `SELECT '${kind}', label, SUM(n), MAX(n) FROM (
			SELECT ${kind} AS label, COUNT(*) AS n FROM parts WHERE ${kind} <> '' GROUP BY ${kind}
		) GROUP BY label COLLATE NOCASE`
}

/**
 * `parts` is the narrow projection: one row per chart, holding only what is counted, each value
 * already in the form it is counted in. MATERIALIZED so SQLite reads `charts` once and keeps the
 * result. Left to itself it would fold the projection back into each arm below, re-reading the
 * table and re-evaluating every `instr()` fourteen times, which is the slow shape this replaced.
 *
 * Every arm answers with the same four columns: which list the row belongs to, its label, its
 * count, and one spare number that means something different per list (the summed length for
 * the totals, the highest rating for an intensity bucket). A zero or negative year or length is
 * not a year or a length, and is nulled in the projection so no arm has to remember that.
 */
const COMPOSITION_SQL = `WITH parts AS MATERIALIZED (
		SELECT ${readableColumn('genre')} AS genre, ${readableColumn('charter')} AS charter,
			CASE WHEN year > 0 THEN (year / 10) * 10 END AS decade,
			CASE WHEN songLength > 0 THEN songLength END AS length,
			${INTENSITY_INSTRUMENTS.map((instrument, i) => `${partStateSql(instrument)} AS part${i}`).join(',\n\t\t\t')}
		FROM charts
	)
	SELECT 'totals' AS kind, NULL AS label, COUNT(*) AS count, COALESCE(SUM(length), 0) AS extra
		FROM parts
	UNION ALL
	SELECT 'length', ${LENGTH_BUCKET_SQL} AS bucket, COUNT(*), NULL
		FROM parts WHERE length IS NOT NULL GROUP BY bucket
	UNION ALL
	SELECT 'decade', decade, COUNT(*), NULL FROM parts WHERE decade IS NOT NULL GROUP BY decade
	UNION ALL
	${rankedSql('genre')}
	UNION ALL
	${rankedSql('charter')}
	${INTENSITY_INSTRUMENTS.map(
    (instrument, i) => `UNION ALL
	SELECT '${instrument}',
			CASE WHEN part${i} >= ${INTENSITY_OPEN_FROM} THEN ${INTENSITY_OPEN_FROM} ELSE part${i} END AS bucket,
			COUNT(*), MAX(part${i})
		FROM parts WHERE part${i} IS NOT NULL GROUP BY bucket`
  ).join('\n\t')}`

/** One row of the statement above. `label` is text for a genre or a charter and a number else. */
export interface CompositionRow {
  kind: string
  label: string | number | null
  count: number
  extra: number | null
}

/**
 * The top `top` values and the remainder.
 *
 * Sorted here and not in SQL: an ORDER BY inside one arm of a UNION ALL is not allowed, and the
 * order has to be total for the list to be the same list twice. Most charts first, then the
 * label under the same A-to-Z fold the grouping used, then the label itself.
 *
 * Exported for its test alone. SQLite happens to hand the groups over already in label order,
 * because that is how it groups, so through the query a missing tiebreak cannot be seen: the
 * test has to hand this the rows in an order SQL makes no promise against.
 */
export function ranked(rows: CompositionRow[], top: number, chartCount: number): RankedCounts {
  const values: CountedValue[] = rows.map((row) => ({ value: String(row.label), count: row.count }))
  const fold = (text: string): string => text.replace(/[A-Z]/g, (ch) => ch.toLowerCase())
  values.sort((a, b) => {
    if (a.count !== b.count) return b.count - a.count
    const [x, y] = [fold(a.value), fold(b.value)]
    return x < y ? -1 : x > y ? 1 : a.value < b.value ? -1 : a.value > b.value ? 1 : 0
  })
  const tail = values.slice(top)
  return {
    top: values.slice(0, top),
    otherValues: tail.length,
    otherCharts: tail.reduce((sum, value) => sum + value.count, 0),
    unknownCharts: chartCount - values.reduce((sum, value) => sum + value.count, 0)
  }
}

function intensity(instrument: IntensityInstrument, rows: CompositionRow[]): IntensityDistribution {
  const byBucket = new Map(rows.map((row) => [row.label, row]))
  const open = byBucket.get(INTENSITY_OPEN_FROM)
  return {
    instrument,
    charted: rows.reduce((sum, row) => sum + row.count, 0),
    unrated: byBucket.get(-1)?.count ?? 0,
    ratings: Array.from({ length: INTENSITY_OPEN_FROM }, (_, rating) => ({
      rating,
      count: byBucket.get(rating)?.count ?? 0
    })),
    open: { from: INTENSITY_OPEN_FROM, count: open?.count ?? 0, max: open?.extra ?? null }
  }
}

/**
 * The whole answer to `catalog:composition`.
 *
 * `top` is how many genres and how many charters are named before the rest are summed. The
 * slicing is done here because the remainder needs every group anyway and the full list is
 * short: a library of 20,000 charts has a few thousand charters and a few hundred genres.
 *
 * One statement is also one snapshot. A scan writing rows while this runs cannot produce a
 * genre list that adds up to a different library than the count beside it.
 */
export function libraryComposition(
  db: CatalogDb,
  top: number = COMPOSITION_TOP_DEFAULT
): LibraryComposition {
  const rows = db.prepare(COMPOSITION_SQL).all() as CompositionRow[]
  const of = (kind: string): CompositionRow[] => rows.filter((row) => row.kind === kind)
  const totals = of('totals')[0]
  const chartCount = totals.count
  const lengthRows = of('length')
  const decadeRows = of('decade')
  const charters = ranked(of('charter'), top, chartCount)
  const chartsWithLength = lengthRows.reduce((sum, row) => sum + row.count, 0)
  const edges = LENGTH_BUCKET_EDGES_MS
  return {
    chartCount,
    charterCount: charters.top.length + charters.otherValues,
    totalLengthMs: totals.extra ?? 0,
    chartsWithLength,
    genres: ranked(of('genre'), top, chartCount),
    charters,
    decades: {
      known: decadeRows
        .map((row) => ({ decade: Number(row.label), count: row.count }))
        .sort((a, b) => a.decade - b.decade),
      unknownCharts: chartCount - decadeRows.reduce((sum, row) => sum + row.count, 0)
    },
    lengths: {
      buckets: edges.map((minMs, i) => ({
        minMs,
        maxMs: edges[i + 1] ?? null,
        count: lengthRows.find((row) => row.label === i)?.count ?? 0
      })),
      unknownCharts: chartCount - chartsWithLength
    },
    intensity: INTENSITY_INSTRUMENTS.map((instrument) => intensity(instrument, of(instrument)))
  }
}
