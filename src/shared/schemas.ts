import { GROUP_KINDS } from './catalog-groups'
import { LEVEL_IDS, PART_IDS } from './levels'
import { z } from 'zod'
import {
  EXPLORE_LAYOUTS,
  INTERFACE_SIZES,
  PLAYED_PARTS,
  SETTINGS_DEFAULTS,
  THEMES
} from './settings-defaults'

export const LibraryFolderSchema = z.object({
  path: z.string(),
  isDefault: z.boolean()
})

/** One set of answers saved from Discover. Null is "any". */
export const SavedMixSchema = z.object({
  genre: z.string().nullable(),
  level: z.string().nullable(),
  length: z.string().nullable(),
  era: z.string().nullable()
})

// The default values live in settings-defaults.ts so the renderer can seed its
// store without pulling zod into its startup bundle; the test below pins
// SettingsSchema.parse({}) to defaultSettings() so the two cannot drift.
export const SettingsSchema = z.object({
  libraryFolders: z.array(LibraryFolderSchema).default([]),
  downloadFormat: z.enum(['sng', 'folder']).default(SETTINGS_DEFAULTS.downloadFormat),
  downloadConcurrency: z
    .number()
    .int()
    .min(1)
    .max(8)
    .default(SETTINGS_DEFAULTS.downloadConcurrency),
  downloadVideos: z.boolean().default(SETTINGS_DEFAULTS.downloadVideos),
  chartFolderName: z.string().default(SETTINGS_DEFAULTS.chartFolderName),
  previewVolume: z.number().min(0).max(100).default(SETTINGS_DEFAULTS.previewVolume),
  // A schema field, not a loose key: this object strips anything it does not name on both the
  // IPC boundary and the save, so a flag written anywhere else would not survive to disk.
  tourSeen: z.boolean().default(SETTINGS_DEFAULTS.tourSeen),
  lastSeenVersion: z.string().default(SETTINGS_DEFAULTS.lastSeenVersion),
  // Read only, and only ever by the score-file watcher. Empty means the probe decides.
  scoreFolder: z.string().default(SETTINGS_DEFAULTS.scoreFolder),
  // The program the Launch button starts. Empty means nothing has been chosen; there is no probe
  // behind it, so empty is not "look for it" the way scoreFolder's empty is.
  gamePath: z.string().default(SETTINGS_DEFAULTS.gamePath),
  // YARG's program, beside Clone Hero's. The default is what lets a settings.json from before
  // the field existed load at all, and it loads as "not chosen".
  yargPath: z.string().default(SETTINGS_DEFAULTS.yargPath),
  // The three appearance fields fall back instead of failing, which no other field here does.
  // `loadSettings` treats a file that does not parse as unreadable: it renames it aside and
  // starts from defaults, library folders included. A theme name this build has never heard of
  // (a settings.json written by a later Encore and opened by this one) must not cost somebody
  // the folders their catalog is scoped to, so an unknown value reads as the default.
  theme: z.enum(THEMES).default(SETTINGS_DEFAULTS.theme).catch(SETTINGS_DEFAULTS.theme),
  interfaceSize: z
    .enum(INTERFACE_SIZES)
    .default(SETTINGS_DEFAULTS.interfaceSize)
    .catch(SETTINGS_DEFAULTS.interfaceSize),
  exploreLayout: z
    .enum(EXPLORE_LAYOUTS)
    .default(SETTINGS_DEFAULTS.exploreLayout)
    .catch(SETTINGS_DEFAULTS.exploreLayout),
  // Discover's three. They fall back for the same reason: none is worth losing the folders over.
  playedPart: z
    .enum(PLAYED_PARTS)
    .default(SETTINGS_DEFAULTS.playedPart)
    .catch(SETTINGS_DEFAULTS.playedPart),
  /** Artists nobody had charted when the user looked, in the words they typed. */
  waitingArtists: z.array(z.string()).default([]).catch([]),
  /** Discover's saved answers. The ids are Discover's own, and it ignores one it does not know. */
  savedMixes: z.array(SavedMixSchema).default([]).catch([])
})
export type Settings = z.infer<typeof SettingsSchema>
export { defaultSettings } from './settings-defaults'

export const ChartRecordSchema = z.object({
  path: z.string(),
  chartType: z.enum(['folder', 'sng']),
  name: z.string().nullable().default(null),
  artist: z.string().nullable().default(null),
  album: z.string().nullable().default(null),
  genre: z.string().nullable().default(null),
  year: z.number().int().nullable().default(null),
  charter: z.string().nullable().default(null),
  diffGuitar: z.number().int().nullable().default(null),
  diffBass: z.number().int().nullable().default(null),
  diffDrums: z.number().int().nullable().default(null),
  diffKeys: z.number().int().nullable().default(null),
  diffVocals: z.number().int().nullable().default(null),
  songLength: z.number().int().nullable().default(null),
  hasVideo: z.boolean().default(false),
  hasBackground: z.boolean().default(false),
  hasAlbumArt: z.boolean().default(false),
  hasLyrics: z.boolean().default(false),
  /**
   * MD5 of the chart's SOURCE cover image, which also names its file in the art cache.
   *
   * scan-chart hands the cover file back untouched, so the source is whatever the charter
   * shipped: PNG or JPEG, at any size. The cached file under this name holds our own
   * re-encoded rendition (see main/art-encode.ts), so this is deliberately not a hash of the
   * bytes it labels: hashing the source is what lets a rescan skip the decode for a cover the
   * cache already holds.
   */
  albumArtMd5: z.string().nullable().default(null),
  /** Instruments with more than zero notes. Distinguishes "unrated" from "not charted". */
  instruments: z.array(z.string()).default([]),
  /** Per instrument+difficulty note totals. This is the input diffMatrix() already expects. */
  noteCounts: z
    .array(z.object({ instrument: z.string(), difficulty: z.string(), count: z.number().int() }))
    .default([]),
  /** Peak notes-per-second per instrument+difficulty. */
  maxNps: z
    .array(z.object({ instrument: z.string(), difficulty: z.string(), nps: z.number() }))
    .default([]),
  diffBand: z.number().int().nullable().default(null),
  diffRhythm: z.number().int().nullable().default(null),
  diffGuitarCoop: z.number().int().nullable().default(null),
  diffDrumsReal: z.number().int().nullable().default(null),
  diffGuitarGhl: z.number().int().nullable().default(null),
  diffBassGhl: z.number().int().nullable().default(null),
  diffRhythmGhl: z.number().int().nullable().default(null),
  diffGuitarCoopGhl: z.number().int().nullable().default(null),
  /** Charter's chosen preview start, in ms. Used by the in-app preview. */
  previewStartTime: z.number().int().nullable().default(null),
  icon: z.string().nullable().default(null),
  loadingPhrase: z.string().nullable().default(null),
  albumTrack: z.number().int().nullable().default(null),
  playlistTrack: z.number().int().nullable().default(null),
  drumType: z.string().nullable().default(null),
  modchart: z.boolean().default(false),
  proDrums: z.boolean().default(false),
  fiveLaneDrums: z.boolean().default(false),
  has2xKick: z.boolean().default(false),
  hasSoloSections: z.boolean().default(false),
  hasVocals: z.boolean().default(false),
  hasOpenNotes: z.boolean().default(false),
  hasTapNotes: z.boolean().default(false),
  hasForcedNotes: z.boolean().default(false),
  hasFlexLanes: z.boolean().default(false),
  /**
   * scan-chart's hash of the chart file's bytes plus the seven gameplay ini keys that differ from
   * their defaults (`getChartHash`, scan-chart/dist/index.js:2572). It is the same value
   * api.enchor.us returns as `chartHash`, which is what makes the two comparable.
   *
   * Deliberately excludes audio, album art, video, background, lyrics and every metadata key
   * except those seven. That is why adding artwork to a chart, or letting a repair rewrite its
   * metadata, leaves this untouched: a customised chart still matches its Chorus original.
   */
  chartHash: z.string().nullable().default(null),
  /**
   * scan-chart's md5 over the chart's tempo markers and time signatures. Corroborates a
   * `chartHash` mismatch: a revision edits notes but almost never re-times the song, so an
   * unchanged tempo map is evidence that two differing charts are the same chart. Weak on its
   * own: a constant-tempo chart shares its map with every other constant-tempo chart.
   */
  tempoMapHash: z.string().nullable().default(null),
  /**
   * Clone Hero's own identity for this chart: MD5 over the bytes of `notes.mid`/`notes.chart`
   * alone, lower-hex. This is the value the game writes as `checksum` into scorestats.json, and
   * the only key that joins a recorded play to this row.
   *
   * Distinct from both hashes above and not derivable from either: `chartHash` is scan-chart's
   * base64 SHA-256 over the chart file plus seven song.ini keys. See main/catalog/chart-checksum.ts
   * for the derivation and the install it was verified against.
   *
   * Null for a chart with no readable chart file, which simply never matches a play.
   */
  cloneHeroChecksum: z.string().nullable().default(null),
  /**
   * When this chart came into the library, in milliseconds since the epoch.
   *
   * The catalog's to decide and never the scanner's: whatever a record carries here on the way
   * IN is ignored, and `upsertChart` writes the value main/catalog/added.ts works out. That
   * module says what "added" means and what it does about a rescan, a move and a re-download.
   *
   * Null only on a row an older build wrote while it was the one running, which is repaired the
   * next time this build opens the catalog. Until then the row sorts last by this field and is
   * outside every "added in the last N days" window, because a date nobody worked out is not a
   * recent one.
   */
  addedAt: z.number().int().nullable().default(null),
  folderHash: z.string(),
  modifiedTime: z.number(),
  // Parsing-logic version that produced this row (see SCAN_VERSION in main/catalog/db.ts).
  // Rows below the current version are re-parsed even when their content is unchanged.
  scanVersion: z.number().int().default(0)
})
export type ChartRecord = z.infer<typeof ChartRecordSchema>

export const JobProgressSchema = z.object({
  jobId: z.string(),
  kind: z.enum(['scan', 'download', 'asset']),
  phase: z.string(),
  percent: z.number().min(0).max(100).nullable(),
  message: z.string().nullable(),
  status: z.enum(['running', 'done', 'error', 'canceled'])
})
export type JobProgress = z.infer<typeof JobProgressSchema>

/**
 * The columns the Installed list can be ordered by.
 *
 * A closed set, not a column name: `queries.ts` maps each of these to a SQL expression from its
 * own table, so nothing the user types ever reaches an ORDER BY clause. `title` is the record's
 * `name` column under the word the UI uses for it, and `added` is its `addedAt`.
 */
export const CatalogSortFieldSchema = z.enum([
  'title',
  'artist',
  'album',
  'charter',
  'year',
  'length',
  'added'
])
export type CatalogSortField = z.infer<typeof CatalogSortFieldSchema>

export const SortDirectionSchema = z.enum(['asc', 'desc'])
export type SortDirection = z.infer<typeof SortDirectionSchema>

export const CatalogFilterSchema = z.object({
  search: z.string().default(''),
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(500).default(100),
  // Each entry adds an "asset absent" constraint. The default (and omitted) mode is 'all':
  // a chart matches only when EVERY listed asset is missing. 'any' matches when at least one
  // is, which is how Asset Studio asks for "charts that still need work".
  missing: z.array(z.enum(['video', 'background', 'albumArt', 'lyrics'])).optional(),
  missingMode: z.enum(['all', 'any']).optional(),
  /**
   * When true, keep only charts with at least one of the six details the metadata editor fills in
   * (`EDITABLE_INI_KEYS`) left blank. How Health counts and lists the charts it offers to open
   * there, so the offer and the editor cannot disagree about which fields those are.
   */
  missingDetails: z.boolean().optional(),
  /**
   * When true, keep only charts nothing has a record of the user playing.
   *
   * Two sources have to be silent. Encore's own play log, which starts when Encore was installed,
   * and Clone Hero's score files, which carry a lifetime play count per chart from long before
   * that (see shared/play.ts). The second is what lets this mean roughly what its name says: a
   * chart worn out last year and untouched since no longer shows up here.
   *
   * Roughly, and not more than that. Two gaps remain, and a UI offering this filter should not
   * claim they are closed. A chart played on another machine, or under a Clone Hero install whose
   * score files are not the ones Encore found, is unknown here and matches. And a chart whose
   * `cloneHeroChecksum` is null matches whatever the user has done with it, because nothing can
   * ever join either source to it; that is also the only answer available, and it puts the chart
   * in the "show me what I have not got round to" pile, which is what the filter is for.
   */
  neverPlayed: z.boolean().optional(),
  /**
   * When true, keep only charts the user hearted.
   *
   * Applied in SQL like every other constraint here, and for the sharpest version of the reason
   * the sort carries: the Installed view is paged, and picking the favourites out of the hundred
   * rows that came back is not picking them out of the library.
   *
   * This is a filter over what the library HOLDS, so it can only ever show favourites that match
   * a chart on disk. A favourite of a chart that was hearted on Chorus and not downloaded, or one
   * whose chart has since gone to the Trash, is still stored and still draws a filled heart in
   * the rail when the user meets that chart again; it simply is not a row in a list of installed
   * charts. Any UI offering this filter should say so, because a list that silently omits part of
   * the thing it is named after is the misleading half of the feature.
   */
  favouritesOnly: z.boolean().optional(),
  /**
   * Exact artist, case-insensitively. Exact rather than a substring because the value comes from
   * a picker over the artists the catalog actually holds (see `catalog:facets`), so "Rush" must
   * not also drag in "Rush Hour". Free-text matching across artist is what `search` already is.
   */
  artist: z.string().optional(),
  /**
   * Album, as a case-insensitive substring.
   *
   * The one text field among the metadata filters, and deliberately so: in a real 222-chart
   * library album carries 154 distinct values, so a picker over it would be a list almost as
   * long as the library itself and nearly every entry would select one chart. Substring is what
   * makes it usable at that cardinality ("live" finds every live album).
   */
  album: z.string().optional(),
  /** Exact genre, case-insensitively. A picker value, like `artist`. */
  genre: z.string().optional(),
  /** Exact charter, case-insensitively. A picker value, like `artist`. */
  charter: z.string().optional(),
  /**
   * Inclusive release-year bounds. Either end alone is a valid half-open range.
   *
   * A range rather than one exact year because years cluster: picking 2003 answers a question
   * almost nobody has, while "1980 to 1989" is the one people ask. Charts with no year never
   * match either bound, which is right: a null year is unknown, not zero.
   */
  yearMin: z.number().int().optional(),
  yearMax: z.number().int().optional(),
  /**
   * Inclusive song-length bounds, in milliseconds.
   *
   * A range and never a picker: length is continuous (217 distinct values across 220 charts that
   * have one), so every picker entry would select exactly one chart. Charts with no stored length
   * never match either bound.
   */
  lengthMinMs: z.number().int().min(0).optional(),
  lengthMaxMs: z.number().int().min(0).optional(),
  /**
   * Keep only charts added in the last this-many days.
   *
   * A day is 24 hours and the window ends at the moment the query runs, so 7 is "the last 168
   * hours" and not "since Monday". That is the reading a count labelled "added this week" can
   * honour at any hour of any day without a calendar or a time zone in the catalog.
   *
   * Applied in SQL for the reason every constraint here is: the list is paged. A chart whose
   * added date was never worked out (see `ChartRecord.addedAt`) is outside every window.
   *
   * Capped at ten years, which is longer than Encore has existed and short enough that the
   * arithmetic cannot leave the range a date fits in.
   */
  addedWithinDays: z.number().int().min(1).max(3650).optional(),
  /**
   * Keep only charts of one level on one part's Expert track. See shared/levels.ts.
   *
   * A chart without that track, or without a length to divide its notes by, matches no level.
   */
  level: z.object({ part: z.enum(PART_IDS), level: z.enum(LEVEL_IDS) }).optional(),
  /**
   * Which column orders the page, and which way.
   *
   * Omitted means the existing default and is not the same order in both query shapes: a search
   * keeps FTS relevance ranking, and an unfiltered list stays alphabetical by title. Naming a
   * sort overrides both, including relevance, because a user who asked for "longest first" meant
   * it.
   *
   * This has to be applied in SQL rather than in the renderer: the list is paged (`limit` /
   * `offset`), and sorting the hundred rows that came back is not sorting the library.
   */
  sort: CatalogSortFieldSchema.optional(),
  direction: SortDirectionSchema.optional()
})
export type CatalogFilter = z.infer<typeof CatalogFilterSchema>

/** What to gather the library by, over the charts `filter` keeps. `part` is only read for levels. */
export const CatalogGroupsSchema = z.object({
  by: z.enum(GROUP_KINDS),
  part: z.enum(PART_IDS).default('guitar'),
  filter: CatalogFilterSchema
})
export type CatalogGroupsRequest = z.infer<typeof CatalogGroupsSchema>

export const DownloadRequestSchema = z.object({
  md5: z.string().regex(/^[a-f0-9]{32}$/i),
  hasVideoBackground: z.boolean().default(false),
  meta: z.object({
    name: z.string().nullable().default(null),
    artist: z.string().nullable().default(null),
    charter: z.string().nullable().default(null)
  })
})
export type DownloadRequest = z.infer<typeof DownloadRequestSchema>

/**
 * What a download is for when it is another version of a chart the library already holds.
 *
 * `path` is that chart. `localHash` is the notes it held when the user chose, and `remoteHash`
 * the notes Chorus listed for this upload: main checks both before it moves anything.
 */
export interface VersionTarget {
  path: string
  chartType: 'folder' | 'sng'
  /** `replace` takes the chart's place and sends it to the Trash. `keep` lands beside it. */
  how: 'replace' | 'keep'
  localHash: string
  remoteHash: string
}

export interface QueuedDownload {
  md5: string
  url: string
  folderName: string
  version?: VersionTarget
  status: 'queued' | 'running' | 'done' | 'error' | 'canceled'
  percent: number | null
  message: string | null
  finalPath: string | null
}

export interface DownloadInput {
  md5: string
  url: string
  folderName: string
  version?: VersionTarget
}

/**
 * The values the Installed view's pickers offer, read from the catalog rather than hardcoded.
 *
 * Only values some chart actually has, so a picker can never offer a choice that returns nothing.
 * Nulls and blanks are dropped by the query, and each list is sorted for display: the three text
 * lists case-insensitively ascending, `years` newest first, which is the order someone scanning
 * for a decade wants.
 *
 * Album is deliberately absent. At 154 distinct values across 222 charts it is close to unique
 * per chart, so a list of them is a list of the library; the album filter is a substring match
 * instead, with no picker to populate.
 */
export interface CatalogFacets {
  artists: string[]
  genres: string[]
  charters: string[]
  years: number[]
}
