import { existsSync, lstatSync, mkdirSync, readdirSync, rmdirSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { resolveChartFolderName, statedName } from '../../shared/naming'
import type { TidyPlan, TidyProgress, TidyResult, TidySkip } from '../../shared/tidy'
import { assertUnderLibrary, isUnderLibrary } from '../assets/library-guard'
import { withChartLock } from '../assets/write'
import type { CatalogDb } from '../catalog/db'
import { deleteMeta, readMetaTime, writeMeta } from '../catalog/meta'
import { deleteChartByPath } from '../catalog/queries'
import { isChartFolder } from '../catalog/scanner'
import { collisionKey } from '../import/entry-name'
import { inspectChart, sameIdentity, type ChartInspection } from '../import/inspect'
import { moveIntoPlace, pathTaken } from '../import/place'

/**
 * Sorting song folders into Artist / Song (Charter).
 *
 * A song is moved with one rename and nothing in it is opened for writing, so it stays the same
 * song to Clone Hero, to YARG and to everyone it is played with. That is still checked: both
 * multiplayer identities are read before and after, and a song whose identity moved is put back.
 *
 * Nothing is ever moved onto something else, nothing is deleted but folders the moves left empty,
 * and every move is written down before it is made, so all of it can be undone, after a restart
 * and after a crash too.
 */

interface CatalogRow {
  path: string
  chartType: 'folder' | 'sng'
  name: string | null
  artist: string | null
  charter: string | null
}

export interface PlannedMove {
  root: string
  from: string
  to: string
  type: 'folder' | 'sng'
}

export interface Planned {
  moves: PlannedMove[]
  settled: number
  skipped: TidyPlan['skipped']
}

/** The same path to a filesystem that ignores case, which is most people's. */
const same = (path: string): string => collisionKey(path.split(sep))

/** Clone Hero opens files through a call that stops at 260 characters on Windows. */
const WINDOWS_PATH_MAX = 259

/** The longest name a disk takes, in bytes, less the room for a number and an extension. */
const NAME_BYTES_MAX = 255 - ' (99).sng'.length

/** The song's own folder name. A charter nobody named is left out, not called unknown. */
function songName(row: CatalogRow): string {
  const charter = statedName('charter', row.charter)
  return resolveChartFolderName(charter ? '{name} ({charter})' : '{name}', row)
}

/** The artist's folder. A leading dot would hide it from most file managers. */
const artistName = (row: CatalogRow): string =>
  resolveChartFolderName('{artist}', row).replace(/^[. ]+/, '') || 'Unknown Artist'

/** The longest path inside a chart, counted from the chart's own folder. */
function longestInside(path: string, type: 'folder' | 'sng'): number {
  if (type === 'sng') return 0
  return Math.max(0, ...readdirSync(path).map((name) => name.length + 1))
}

export interface PlanOptions {
  /** Leave songs that are already in a folder of some kind, such as a pack, and sort the rest. */
  keepFolders?: boolean
  platform?: NodeJS.Platform
}

/**
 * Where every song would go. Reads the catalog and looks at names on disk; changes nothing.
 *
 * Songs already in the right place are counted first and keep their names, so running this on a
 * tidy library plans nothing, and two charts of one song by one charter keep the numbers they
 * were given.
 */
export function planTidy(
  db: CatalogDb,
  roots: readonly string[],
  { keepFolders = false, platform = process.platform }: PlanOptions = {}
): Planned {
  const rows = db
    .prepare('SELECT path, chartType, name, artist, charter FROM charts ORDER BY path')
    .all() as CatalogRow[]
  // The deepest first, so a library folder inside another one keeps its own songs.
  const libraries = [...roots].sort((a, b) => b.length - a.length)
  const folders = libraries.map((path) => ({ path }))
  const plan: Planned = { moves: [], settled: 0, skipped: [] }
  const skip = (path: string, why: TidySkip): void => void plan.skipped.push({ path, why })

  /** One folder per artist, whichever way each song spells the name. */
  const artists = new Map<string, string>()
  const artistFolder = (root: string, row: CatalogRow): string => {
    const wanted = join(root, artistName(row))
    const known = artists.get(same(wanted))
    if (known !== undefined) return known
    artists.set(same(wanted), wanted)
    return wanted
  }
  for (const root of libraries) {
    // The spelling already on disk wins, or Linux would end up with "Rush" and "RUSH".
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        const path = join(root, entry.name)
        if (entry.isDirectory() && !artists.has(same(path))) artists.set(same(path), path)
      }
    } catch {
      // A library folder that is not there has no songs to move either: they come out as missing.
    }
  }

  const taken = new Set<string>()
  const waiting: { row: CatalogRow; root: string; base: string }[] = []
  for (const row of rows) {
    const root = libraries.find((folder) =>
      row.path.startsWith(folder.endsWith(sep) ? folder : folder + sep)
    )
    // A library folder that is itself one song has nowhere to be sorted into.
    if (root === undefined) continue
    if (keepFolders && dirname(row.path) !== root) {
      taken.add(same(row.path))
      plan.settled += 1
      continue
    }
    if (statedName('name', row.name) === '') {
      skip(row.path, 'noTitle')
      continue
    }
    const base = join(artistFolder(root, row), songName(row))
    const at = base + (row.chartType === 'sng' ? '.sng' : '')
    if (same(row.path) === same(at)) {
      taken.add(same(at))
      plan.settled += 1
    } else {
      waiting.push({ row, root, base })
    }
  }

  for (const { row, root, base } of waiting) {
    const { path, chartType: type } = row
    const extension = type === 'sng' ? '.sng' : ''
    const link = lstatSync(path, { throwIfNoEntry: false })
    if (link === undefined) {
      skip(path, 'missing')
      continue
    }
    // The song itself, or a folder on the way to it, that lives outside the library.
    if (link.isSymbolicLink() || !isUnderLibrary(path, folders)) {
      skip(path, 'link')
      continue
    }
    if (link.dev !== statSync(root).dev) {
      skip(path, 'otherDrive')
      continue
    }
    if (
      [basename(base), basename(dirname(base))].some((n) => Buffer.byteLength(n) > NAME_BYTES_MAX)
    ) {
      skip(path, 'tooLong')
      continue
    }
    // A song inside a folder that is itself a song is a song nothing would ever find again.
    const artist = dirname(base)
    const holder = lstatSync(artist, { throwIfNoEntry: false })
    if (holder !== undefined && (!holder.isDirectory() || isChartFolder(artist))) {
      skip(path, 'nameTaken')
      continue
    }
    let to: string | null = null
    for (let n = 1; n <= 99 && to === null; n += 1) {
      const candidate = `${base}${n === 1 ? '' : ` (${n})`}${extension}`
      if (same(candidate) === same(path)) to = path
      else if (!taken.has(same(candidate)) && !pathTaken(candidate)) to = candidate
    }
    if (to === null) {
      skip(path, 'nameTaken')
      continue
    }
    taken.add(same(to))
    if (to === path) {
      plan.settled += 1
      continue
    }
    if (platform === 'win32' && to.length > path.length) {
      if (to.length + longestInside(path, type) > WINDOWS_PATH_MAX) {
        skip(path, 'tooLong')
        continue
      }
    }
    plan.moves.push({ root, from: path, to, type })
  }
  return plan
}

export interface TidyDeps {
  db: CatalogDb
  libraryFolders: { path: string }[]
  /** Point the undo of a repair at the chart's new place. See issues/backup-store.ts. */
  moveBackups: (from: string, to: string) => void
  /** Seams for the tests: the filesystem call, and what a song is. */
  move?: (from: string, to: string) => void
  inspect?: (chart: { path: string; type: 'folder' | 'sng' }) => Promise<ChartInspection>
}

/** Every table that knows a chart by where it is. The user's lists go by name and need nothing. */
function rePath(db: CatalogDb, from: string, to: string): void {
  db.transaction(() => {
    // Left by a chart that was once here and is gone. Its rows would be in the way.
    deleteChartByPath(db, to)
    for (const table of ['charts', 'chart_health', 'chart_updates']) {
      db.prepare(`DELETE FROM ${table} WHERE path = ?`).run(to)
      db.prepare(`UPDATE ${table} SET path = ? WHERE path = ?`).run(to, from)
    }
  })()
}

/** Move one song and everything that describes it, or leave all of it as it was. */
async function moveChart(
  { from, to, type }: Omit<PlannedMove, 'root'>,
  deps: TidyDeps
): Promise<void> {
  const move = deps.move ?? moveIntoPlace
  const inspect = deps.inspect ?? inspectChart
  assertUnderLibrary(from, deps.libraryFolders)
  assertUnderLibrary(to, deps.libraryFolders)
  await withChartLock(from, async () => {
    if (!existsSync(from)) throw new Error('It is not where it was.')
    const before = await inspect({ path: from, type })
    mkdirSync(dirname(to), { recursive: true })
    // No await between the rename and the rows, so nothing in Encore can see one without the
    // other.
    move(from, to)
    try {
      rePath(deps.db, from, to)
    } catch (err) {
      move(to, from)
      throw err
    }
    const after = await inspect({ path: to, type }).catch(() => null)
    if (after === null || !sameIdentity(before, after)) {
      move(to, from)
      rePath(deps.db, to, from)
      throw new Error('It did not read as the same song afterwards, so it was put back.')
    }
    deps.moveBackups(from, to)
  })
}

/** Remove the folders the moves emptied, up to the library folder. One with anything in it stays. */
function removeEmpty(parents: Iterable<string>, roots: readonly string[]): void {
  for (const parent of parents) {
    let dir = parent
    while (
      roots.some((root) => dir !== root && dir.startsWith(root.endsWith(sep) ? root : root + sep))
    ) {
      try {
        // Refuses a folder that holds anything, which is the whole check.
        rmdirSync(dir)
      } catch {
        break
      }
      dir = dirname(dir)
    }
  }
}

const LAST_TIDY = 'tidy:at'

/** The last tidy up, while any of it can be undone. */
export function lastTidy(db: CatalogDb): TidyPlan['last'] {
  const { songs } = db.prepare('SELECT COUNT(*) AS songs FROM tidy_moves').get() as {
    songs: number
  }
  return songs === 0 ? null : { songs, at: readMetaTime(db, LAST_TIDY) ?? 0 }
}

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

type Report = (progress: TidyProgress) => void

/** Make the moves of a plan, one after the other. A song that cannot be moved stops nothing. */
export async function runTidy(
  moves: readonly PlannedMove[],
  deps: TidyDeps,
  onProgress: Report,
  signal: AbortSignal,
  now: number = Date.now()
): Promise<TidyResult> {
  const { db } = deps
  const result: TidyResult = { moved: 0, failed: [], stopped: false, last: null }
  const note = db.prepare('INSERT INTO tidy_moves (source, destination, type) VALUES (?, ?, ?)')
  const forget = db.prepare('DELETE FROM tidy_moves WHERE id = ?')
  const { before } = db.prepare('SELECT COALESCE(MAX(id), 0) AS before FROM tidy_moves').get() as {
    before: number
  }
  const left = new Set<string>()
  for (const [i, move] of moves.entries()) {
    if (signal.aborted) {
      result.stopped = true
      break
    }
    const { lastInsertRowid } = note.run(move.from, move.to, move.type)
    try {
      await moveChart(move, deps)
      result.moved += 1
      left.add(dirname(move.from))
      // The first song that moves is what ends the undo of the tidy up before this one.
      if (result.moved === 1) {
        db.prepare('DELETE FROM tidy_moves WHERE id <= ?').run(before)
        writeMeta(db, LAST_TIDY, String(now))
      }
    } catch (err) {
      forget.run(lastInsertRowid)
      left.add(dirname(move.to))
      result.failed.push({ path: move.from, error: reasonOf(err) })
    }
    onProgress({ done: i + 1, total: moves.length })
  }
  removeEmpty(
    left,
    deps.libraryFolders.map((folder) => folder.path)
  )
  result.last = lastTidy(db)
  return result
}

/**
 * Put the last tidy up's songs back where they came from, the last one first.
 *
 * A song that has been moved, replaced or removed since is reported and left alone, and its line
 * is dropped: it cannot be put back later either. Stopping keeps the lines not reached yet.
 */
export async function undoTidy(
  deps: TidyDeps,
  onProgress: Report,
  signal: AbortSignal
): Promise<TidyResult> {
  const { db } = deps
  const rows = db
    .prepare('SELECT id, source, destination, type FROM tidy_moves ORDER BY id DESC')
    .all() as { id: number; source: string; destination: string; type: 'folder' | 'sng' }[]
  const result: TidyResult = { moved: 0, failed: [], stopped: false, last: null }
  const left = new Set<string>()
  for (const [i, row] of rows.entries()) {
    if (signal.aborted) {
      result.stopped = true
      break
    }
    // Written down, and then Encore was closed before the move was made.
    const neverMoved = existsSync(row.source) && !existsSync(row.destination)
    try {
      if (!neverMoved) {
        await moveChart({ from: row.destination, to: row.source, type: row.type }, deps)
        result.moved += 1
        left.add(dirname(row.destination))
      }
    } catch (err) {
      result.failed.push({ path: row.destination, error: reasonOf(err) })
    }
    db.prepare('DELETE FROM tidy_moves WHERE id = ?').run(row.id)
    onProgress({ done: i + 1, total: rows.length })
  }
  removeEmpty(
    left,
    deps.libraryFolders.map((folder) => folder.path)
  )
  result.last = lastTidy(db)
  if (result.last === null) deleteMeta(db, LAST_TIDY)
  return result
}

/** A path as the user is shown it: from the library folder down. */
export function fromLibrary(path: string, roots: readonly string[]): string {
  const inside = roots
    .map((root) => relative(root, path))
    .filter((shown) => shown !== '' && !shown.startsWith('..') && !isAbsolute(shown))
  // The deepest library folder that holds it, when one is inside another.
  return inside.sort((a, b) => a.length - b.length)[0] ?? path
}
