/**
 * What the library is made of, and how much disk it takes: the two answers the Insights and Home
 * screens read that are about the catalog itself rather than about plays.
 *
 * Types, the bucket edges, and the two shape checks the renderer makes before it stores an answer.
 * No zod here: the renderer imports this at startup and the request schema lives with the handler
 * in main/ipc.ts, exactly as every other request schema does.
 *
 * Every count in this file is a count of CHARTS, which is to say catalog rows. Two copies of one
 * chart are two rows and count twice, in every list here, because they are two things on disk and
 * the totals have to add up to the number the Library header prints.
 */

/**
 * Where each length bucket starts, in milliseconds. A bucket runs from its own edge up to, but
 * not including, the next one, and the last has no upper end.
 *
 * Fixed here rather than sent by the caller so the screen that labels a bar and the SQL that
 * counted it cannot disagree about where 3:00 belongs. It belongs to the bucket that starts there.
 */
export const LENGTH_BUCKET_EDGES_MS = [0, 120_000, 180_000, 240_000, 300_000, 420_000] as const

/**
 * The first rating the open-ended intensity bucket holds.
 *
 * Clone Hero's own scale is 0 to 6 and nothing enforces it. A real library carries 7s, 8s and a
 * 20, so every rating below this gets a bar of its own and everything from here up shares one.
 * That last bar is "7 and above", never "7": its `max` says how far above the library really goes.
 */
export const INTENSITY_OPEN_FROM = 7

/**
 * The parts an intensity distribution is drawn for, under scan-chart's own names for them.
 *
 * These ten are the ones a chart's notes can answer "is this part charted" about, which is what
 * separates a part nobody rated from a part that is not there. Three ratings the catalog stores
 * are deliberately absent. `band` is not a part. `drums_real` is a second rating of the drums
 * part, not a second part. `vocals` is metadata in this app, not a playable track (see
 * renderer/lib/matrix.ts), and the catalog has no note count to check a vocals rating against.
 */
export const INTENSITY_INSTRUMENTS = [
  'guitar',
  'bass',
  'drums',
  'keys',
  'rhythm',
  'guitarcoop',
  'guitarghl',
  'bassghl',
  'rhythmghl',
  'guitarcoopghl'
] as const
export type IntensityInstrument = (typeof INTENSITY_INSTRUMENTS)[number]

/** How many genres and how many charters are named when the caller does not say. */
export const COMPOSITION_TOP_DEFAULT = 5

/**
 * The most a caller may ask to have named. Past this it wants the whole list, which is
 * `catalog:facets`, and a ranked list a hundred bars long is not something a screen draws.
 */
export const COMPOSITION_TOP_MAX = 100

/** One value and how many charts carry it. */
export interface CountedValue {
  /** The readable text, markup out, in the spelling most of those charts use. */
  value: string
  count: number
}

/**
 * The most common values of one text field, and what is left over.
 *
 * `top` is ordered most charts first, ties by the value's own text. Everything is grouped on the
 * readable form without regard to case, so `<color=#f00>Rock</color>`, `Rock` and `rock` are one
 * entry, and that is the same comparison the Library's genre and charter filters make: a count
 * here is the number of rows that filter returns.
 *
 * `top` + `otherCharts` + `unknownCharts` is every chart in the library.
 */
export interface RankedCounts {
  top: CountedValue[]
  /** Distinct values that did not make `top`. */
  otherValues: number
  /** Charts carrying one of those values. */
  otherCharts: number
  /** Charts whose field is missing or blank. Not a value, so never in `top`. */
  unknownCharts: number
}

/** Charts released in one decade. `decade` is its first year: 1990 for 1990 to 1999. */
export interface DecadeCount {
  decade: number
  count: number
}

/** Charts whose length is at least `minMs` and under `maxMs`. A null `maxMs` is "and longer". */
export interface LengthBucket {
  minMs: number
  maxMs: number | null
  count: number
}

/**
 * How one part's ratings are spread across the library.
 *
 * A chart is counted for a part only when its notes carry that part, which is the rule
 * `partState` in shared/format.ts draws a single chart by: a rating written for a part the notes
 * do not contain is a conversion artifact and is not counted here at all. A row whose notes were
 * never read (an empty instruments list) falls back to its rating, as it does there.
 *
 * `charted` is `unrated` plus every count in `ratings` plus `open.count`.
 */
export interface IntensityDistribution {
  instrument: IntensityInstrument
  /** Charts whose notes carry this part. */
  charted: number
  /**
   * Charts that carry the part with no rating written down. Not a zero: a rating of 0 is a
   * claim that the part is easy, and these charts make no claim. Draw it apart from the bars.
   */
  unrated: number
  /** One entry for each rating from 0 up to `INTENSITY_OPEN_FROM - 1`, in order, zeros included. */
  ratings: { rating: number; count: number }[]
  /**
   * Every rating at or above `from`, in one bucket with no ceiling.
   *
   * `max` is the highest rating any counted chart carries for this part, and null when the
   * bucket is empty. It is there so the bar can be labelled with what it really holds.
   */
  open: { from: number; count: number; max: number | null }
}

/** The answer to `catalog:composition`. */
export interface LibraryComposition {
  /** Rows in the catalog. The number the Library header prints. */
  chartCount: number
  /** Distinct charters, by the same grouping `charters` uses. Blank and missing are not one. */
  charterCount: number
  /**
   * The lengths of every chart that has one, added up, in milliseconds.
   *
   * `chartsWithLength` says how many charts that covers. A chart with no stored length adds
   * nothing, so on a library where some are missing this is a floor and the screen can say so.
   */
  totalLengthMs: number
  chartsWithLength: number
  genres: RankedCounts
  charters: RankedCounts
  /** Every decade some chart was released in, oldest first, and the charts with no year. */
  decades: { known: DecadeCount[]; unknownCharts: number }
  /** One entry per bucket of `LENGTH_BUCKET_EDGES_MS`, in order, zeros included. */
  lengths: { buckets: LengthBucket[]; unknownCharts: number }
  /** One entry per `INTENSITY_INSTRUMENTS`, in that order, parts nobody charted included. */
  intensity: IntensityDistribution[]
}

/** The answer to `catalog:storage`. */
export interface LibraryStorage {
  /** Rows in the catalog. */
  chartCount: number
  /**
   * How many of them the two totals below cover.
   *
   * Less than `chartCount` only when a chart could not be read when it was measured: a library
   * drive that is not mounted, a folder behind a permission. Those charts are left out of the
   * totals, not counted as empty, and are tried again the next time this is asked.
   */
  measuredCharts: number
  /** Bytes the measured charts occupy: a `.sng` file's size, or the sum of a chart folder's tree. */
  totalBytes: number
  /**
   * How much of `totalBytes` is video.
   *
   * A video Clone Hero would play, and also one that has been switched off by renaming it
   * (`video.mp4.disabled`): the second kind is not a video to the game, but it is video on the
   * disk, and that is the question this number answers.
   */
  videoBytes: number
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isRanked(value: unknown): value is RankedCounts {
  return (
    isRecord(value) &&
    Array.isArray(value.top) &&
    value.top.every((e) => isRecord(e) && typeof e.value === 'string' && isCount(e.count)) &&
    isCount(value.otherValues) &&
    isCount(value.otherCharts) &&
    isCount(value.unknownCharts)
  )
}

function isIntensity(value: unknown): value is IntensityDistribution {
  if (!isRecord(value) || typeof value.instrument !== 'string') return false
  if (!isCount(value.charted) || !isCount(value.unrated)) return false
  if (!Array.isArray(value.ratings)) return false
  if (!value.ratings.every((r) => isRecord(r) && isCount(r.rating) && isCount(r.count))) {
    return false
  }
  const open = value.open
  return (
    isRecord(open) &&
    isCount(open.from) &&
    isCount(open.count) &&
    (open.max === null || isCount(open.max))
  )
}

/**
 * Whether main's answer is a composition a screen can draw without checking it again.
 *
 * Every field, down to the entries of every list, because the store hands this to subscribers and
 * a subscriber that reads `genres.top[0].value` off something else throws inside a store
 * notification. renderer/lib/stores/duplicates.ts says what that costs the whole window.
 */
export function isLibraryComposition(value: unknown): value is LibraryComposition {
  if (!isRecord(value)) return false
  if (!isCount(value.chartCount) || !isCount(value.charterCount)) return false
  if (!isCount(value.totalLengthMs) || !isCount(value.chartsWithLength)) return false
  if (!isRanked(value.genres) || !isRanked(value.charters)) return false
  const { decades, lengths, intensity } = value
  if (!isRecord(decades) || !Array.isArray(decades.known) || !isCount(decades.unknownCharts)) {
    return false
  }
  if (!decades.known.every((d) => isRecord(d) && isCount(d.decade) && isCount(d.count))) {
    return false
  }
  if (!isRecord(lengths) || !Array.isArray(lengths.buckets) || !isCount(lengths.unknownCharts)) {
    return false
  }
  const bucketOk = (b: unknown): boolean =>
    isRecord(b) && isCount(b.minMs) && (b.maxMs === null || isCount(b.maxMs)) && isCount(b.count)
  if (!lengths.buckets.every(bucketOk)) return false
  return Array.isArray(intensity) && intensity.every(isIntensity)
}

/** Whether main's answer is a storage figure: four counts, none of them negative or missing. */
export function isLibraryStorage(value: unknown): value is LibraryStorage {
  return (
    isRecord(value) &&
    isCount(value.chartCount) &&
    isCount(value.measuredCharts) &&
    isCount(value.totalBytes) &&
    isCount(value.videoBytes)
  )
}
