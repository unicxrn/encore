/**
 * Chart import, as both sides of the IPC boundary name it.
 *
 * An import takes something the user dropped on the window or picked from a dialog and lands
 * the charts in it in the default library folder. main does all of it (main/import); the
 * renderer draws the snapshot below and never sees a path it did not get from the catalog.
 */

/**
 * The three shapes an import reads, and the only three.
 *
 * `.7z` and `.rar` are not here because nothing in Encore can open either: both need 7-Zip,
 * which Encore does not ship. They are named in `IMPORT_UNSUPPORTED` so the refusal can say why
 * instead of calling a 7z file "not a chart".
 */
export type ImportShape = 'folder' | 'sng' | 'zip'

/** File extensions the file picker offers, without the dot. Folders are picked separately. */
export const IMPORT_FILE_EXTENSIONS = ['zip', 'sng'] as const

/** Archive formats a user is likely to try that Encore cannot open, without the dot. */
export const IMPORT_UNSUPPORTED = ['7z', 'rar'] as const

/**
 * What the drop surface and the import dialog say they take.
 *
 * Written once because the surface, the dialog and the tests all quote it, and because it is a
 * promise: a format named here is one `importShapeOf` accepts. A test holds the two together.
 */
export const IMPORT_ACCEPTS =
  'Drop a .zip, a .sng or a chart folder anywhere on this window to import it'
export const IMPORT_CHECKED = 'Checked for problems on the way in'
export const IMPORT_NOT_YET =
  'Encore cannot open .7z or .rar archives. Unpack one first and drop the folder it makes.'

/**
 * Which shape a FILE is, by its name, or why it is none.
 *
 * By extension and not by content: the reader that opens it is what decides whether a `.zip`
 * really is one, and it says so in its own words when it is not. A folder never comes through
 * here, because whether a path is a folder is a question for the filesystem.
 */
export function importShapeOf(
  fileName: string
): { shape: 'sng' | 'zip' } | { shape: null; unsupported: string | null } {
  const dot = fileName.lastIndexOf('.')
  const extension = dot === -1 ? '' : fileName.slice(dot + 1).toLowerCase()
  if (extension === 'sng') return { shape: 'sng' }
  if (extension === 'zip') return { shape: 'zip' }
  const known = (IMPORT_UNSUPPORTED as readonly string[]).includes(extension)
  return { shape: null, unsupported: known ? extension : null }
}

/** What happened to one chart. Three outcomes, as the import report promises them. */
export type ImportOutcome = 'imported' | 'skipped' | 'refused'

/**
 * Why, as a closed list.
 *
 * The sentence the user reads is `ImportChartResult.message`, written in main where the
 * particulars are. The code is for anything that has to act on the reason without parsing a
 * sentence: the dialog offers "Import as a second copy" on `different-version` and on nothing
 * else.
 */
export type ImportChartCode =
  // imported
  | 'imported'
  | 'imported-renamed'
  | 'imported-second-copy'
  // skipped
  | 'already-present'
  | 'different-version'
  | 'repeated-in-import'
  // refused
  | 'no-notes'
  | 'unreadable'
  | 'has-link'
  | 'too-large'
  | 'no-space'
  | 'changed-while-copying'
  | 'no-free-name'
  | 'failed'

/** One chart an import met, and what became of it. */
export interface ImportChartResult {
  /** The chart as a person would name it: "Artist - Song", or the folder it came in. */
  label: string
  outcome: ImportOutcome
  code: ImportChartCode
  /** One or two whole sentences. Always present, so a row never has to invent its own words. */
  message: string
  /**
   * Where the chart is in the library: the new copy for `imported`, the one already there for
   * a skip that found one, null otherwise.
   */
  path: string | null
  /**
   * What scan-chart had to say about the chart's files, in its own words, for an imported
   * chart. The same findings Health lists. Empty for a chart with nothing to report and for
   * every chart that did not land.
   */
  problems: string[]
}

/**
 * One thing the user dropped or picked.
 *
 * - `queued`: waiting for the import ahead of it.
 * - `running`: being read, unpacked, copied or checked. Nothing of it is in the library yet.
 * - `placing`: checked and waiting in staging, or being moved into the library now.
 * - `done`: every chart in it has an outcome in `charts`.
 * - `refused`: the whole thing was turned away before any chart was looked at; `message` says
 *   why, and `charts` is empty.
 * - `canceled`: stopped by the user. Charts that had already landed stay landed and are listed.
 */
export type ImportSourceStatus = 'queued' | 'running' | 'placing' | 'done' | 'refused' | 'canceled'

export type ImportPhase = 'reading' | 'unpacking' | 'copying' | 'checking'

export interface ImportSource {
  /** Stable for the life of the process. What `import:keep-both` names a source by. */
  id: number
  /** The dropped item's own name, never its whole path. */
  name: string
  shape: ImportShape | null
  status: ImportSourceStatus
  /** What `running` is doing right now. Null in every other status. */
  phase: ImportPhase | null
  /** 0 to 100 while a phase can measure itself, null while it cannot. */
  percent: number | null
  /** Why the source was refused or canceled. Null otherwise. */
  message: string | null
  charts: ImportChartResult[]
}

/** Everything the import dialog draws. */
export interface ImportSnapshot {
  sources: ImportSource[]
  /** True while anything is queued, running or being placed. */
  busy: boolean
}

export const EMPTY_IMPORT_SNAPSHOT: ImportSnapshot = { sources: [], busy: false }

/** How many charts ended each way, for the one-line summary a source or a whole import gets. */
export interface ImportTally {
  imported: number
  skipped: number
  refused: number
}

export function tallyImport(charts: readonly ImportChartResult[]): ImportTally {
  const tally: ImportTally = { imported: 0, skipped: 0, refused: 0 }
  for (const chart of charts) tally[chart.outcome]++
  return tally
}

/**
 * The tally in words: "3 imported, 1 already in your library, 2 refused".
 *
 * Zero counts are left out, and the three are always in this order, so the line reads the same
 * way on every source. "Nothing to import" is the answer for a source that held no chart at
 * all, which only a caller that has already ruled out a refusal should print.
 */
export function describeTally(tally: ImportTally): string {
  const parts: string[] = []
  if (tally.imported > 0) parts.push(`${tally.imported} imported`)
  if (tally.skipped > 0) parts.push(`${tally.skipped} already in your library`)
  if (tally.refused > 0) parts.push(`${tally.refused} refused`)
  return parts.length === 0 ? 'Nothing to import' : parts.join(', ')
}

/**
 * Whether `value` is a snapshot this build can draw.
 *
 * The renderer holds the snapshot in a store, and a store handing a malformed value to a
 * subscriber that reads `sources.length` throws inside svelte/store's drain loop, which freezes
 * every store in the window (stores/duplicates.ts records the day that happened). So the shape
 * is checked at the door, as far down as anything is dereferenced without a guard.
 */
export function isImportSnapshot(value: unknown): value is ImportSnapshot {
  if (typeof value !== 'object' || value === null) return false
  const snapshot = value as { sources?: unknown; busy?: unknown }
  if (typeof snapshot.busy !== 'boolean' || !Array.isArray(snapshot.sources)) return false
  return snapshot.sources.every((source: unknown) => {
    if (typeof source !== 'object' || source === null) return false
    const s = source as Partial<ImportSource>
    return (
      typeof s.id === 'number' &&
      typeof s.name === 'string' &&
      typeof s.status === 'string' &&
      Array.isArray(s.charts) &&
      s.charts.every(
        (chart: unknown) =>
          typeof chart === 'object' &&
          chart !== null &&
          typeof (chart as ImportChartResult).label === 'string' &&
          typeof (chart as ImportChartResult).message === 'string' &&
          typeof (chart as ImportChartResult).outcome === 'string' &&
          Array.isArray((chart as ImportChartResult).problems)
      )
    )
  })
}

/**
 * The most paths one drop or one pick may name.
 *
 * Generous on purpose: selecting every `.sng` in a folder of two thousand and dragging the
 * selection is an ordinary thing to do. The cap is there so one call cannot queue a list of
 * arbitrary length, not to shape how people import.
 */
export const IMPORT_MAX_PATHS = 5000

/**
 * Which system dialog an import opens.
 *
 * Two, because no platform but macOS has one dialog that selects files and folders together:
 * on Windows and Linux a dialog asked for both shows folders only. `files` offers `.zip` and
 * `.sng`; `folder` offers folders, each of which may be one chart or a pack of them.
 */
export type ImportPickKind = 'files' | 'folder'
