import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { SetlistGame, SetlistGames, SetlistSent } from '../../shared/setlist-send'
import type { CatalogDb } from '../catalog/db'
import { readMeta, writeMeta } from '../catalog/meta'
import { yargSettingsCandidates } from './yarg-folders'
import { yargChecksum } from './yarg-id'

/**
 * Writes a setlist into Clone Hero or YARG, in the file format each one writes itself.
 *
 * ## Clone Hero
 *
 * `<user data>/Setlists/<name>.setlist`, the name being the only place the game keeps one. Bytes
 * `EA EC 33 01`, a little-endian count, then 35 bytes per song: a length byte of 32, the MD5 of
 * the chart file as 32 upper hex digits, the song speed as a percent, and a zero. There is no
 * documentation for this and the public tools disagree about the length of an entry, so it was
 * read off a file Clone Hero v1.1.0.6169 saved on 2026-12-31, and a file written this way was then
 * loaded in that build. The game lists the folder each time its Load Setlist menu is opened, so a
 * new file needs no restart.
 *
 * ## YARG
 *
 * `<persistent data>/<build>/playlists/<name>.<id>.json`, from `PlaylistContainer.cs` at v0.15.0.
 * Read once at start-up. Songs are SHA-1 checksums (see yarg-id.ts). Encore's setlist id is a
 * UUID, so it serves as the playlist's own id and the same setlist is the same playlist each time
 * it is sent.
 *
 * ## What is never overwritten
 *
 * A file Encore did not write, and a file it did write that has changed since. The user can edit
 * a setlist in the game, and that edit is theirs. In both cases the setlist goes in beside it
 * under the next free name, and the answer says which name that was.
 */

export interface GameFolders {
  /** Clone Hero's user data folder, or null when there is none here. */
  cloneHero: string | null
  /** YARG's per-build folders that exist. A stable and a nightly build keep one each. */
  yarg: string[]
}

/**
 * Where the two games keep their setlists on this computer.
 *
 * `scoreStats` is the scorestats.json path `play/location.ts` settled on, whose folder is the user
 * data folder this needs. On Windows its second candidate is Unity's folder, where setlists are
 * not kept, so the folder has to be one that looks like the user data root: it holds `Songs` or
 * `settings.ini`.
 */
export function gameFolders(
  scoreStats: readonly string[],
  home: string,
  platform: NodeJS.Platform,
  exists: (path: string) => boolean = existsSync
): GameFolders {
  const cloneHero =
    scoreStats
      .map((path) => dirname(path))
      .find((dir) => exists(join(dir, 'settings.ini')) || exists(join(dir, 'Songs'))) ?? null
  const yarg = yargSettingsCandidates(home, platform)
    .map((path) => dirname(path))
    .filter(exists)
  return { cloneHero, yarg }
}

export function availableGames(folders: GameFolders): SetlistGames {
  return { cloneHero: folders.cloneHero !== null, yarg: folders.yarg.length > 0 }
}

const MAGIC = Buffer.from([0xea, 0xec, 0x33, 0x01])
const FULL_SPEED = 100

/** A Clone Hero setlist file holding these charts, by the MD5 the catalog stores for each. */
export function cloneHeroSetlist(checksums: readonly string[]): Buffer {
  const count = Buffer.alloc(4)
  count.writeUInt32LE(checksums.length)
  return Buffer.concat([
    MAGIC,
    count,
    ...checksums.map((checksum) =>
      Buffer.concat([
        Buffer.from([32]),
        Buffer.from(checksum.toUpperCase(), 'ascii'),
        Buffer.from([FULL_SPEED, 0])
      ])
    )
  ])
}

/** A YARG playlist file. The keys, their order and the indent are what YARG itself writes. */
export function yargPlaylist(id: string, name: string, hashes: readonly string[]): string {
  return JSON.stringify(
    {
      Name: name,
      Author: 'You',
      Id: id,
      SongHashes: hashes,
      Ephemeral: false,
      Count: hashes.length
    },
    null,
    2
  )
}

/** The file name YARG gives a playlist, so that renaming or deleting it there finds this file. */
export function yargPlaylistFile(id: string, name: string): string {
  return `${name.slice(0, 20).replace(/[^a-zA-Z0-9]/g, '_')}.${id.slice(0, 8)}.json`
}

/** Names Windows reserves for devices, whatever extension follows them. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i

/** A setlist name as a file name on every system, since the file name is the name in the game. */
export function setlistFileStem(name: string): string {
  // Control characters are among what Windows refuses in a name.
  // eslint-disable-next-line no-control-regex
  const safe = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ')
  const stem = safe.replace(/^[ .]+|[ .]+$/g, '')
  if (stem === '') return 'Setlist'
  return RESERVED.test(stem) ? `${stem} setlist` : stem
}

interface Written {
  path: string
  sha1: string
}

const digest = (data: string | Buffer): string => createHash('sha1').update(data).digest('hex')

async function readOrNull(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

function readWritten(db: CatalogDb, key: string): Written | null {
  try {
    const value = JSON.parse(readMeta(db, key) ?? 'null') as Partial<Written> | null
    if (typeof value?.path !== 'string' || typeof value.sha1 !== 'string') return null
    return { path: value.path, sha1: value.sha1 }
  } catch {
    return null
  }
}

/**
 * Write one file, never over anything but Encore's own unchanged last copy.
 *
 * `candidate(n)` names the n-th file to try. Returns the attempt that was used. The previous copy
 * goes when the setlist has been renamed since, or the game would list both; a previous copy that
 * has changed is left, because by then it is the user's.
 */
async function writeOwned(
  db: CatalogDb,
  key: string,
  candidate: (attempt: number) => { path: string; data: string | Buffer }
): Promise<number> {
  const before = readWritten(db, key)
  const held = before === null ? null : await readOrNull(before.path)
  const ours = before !== null && held !== null && digest(held) === before.sha1
  for (let attempt = 1; attempt <= 99; attempt += 1) {
    const { path, data } = candidate(attempt)
    if (existsSync(path) && !(ours && before.path === path)) {
      // Byte for byte what is about to be written: already there, and nothing to add beside it.
      const there = await readOrNull(path)
      if (there === null || digest(there) !== digest(data)) continue
    }
    await mkdir(dirname(path), { recursive: true })
    const temp = `${path}.encore-tmp`
    try {
      await writeFile(temp, data)
      await rename(temp, path)
    } catch (err) {
      await rm(temp, { force: true })
      throw err
    }
    if (ours && before.path !== path) await rm(before.path, { force: true })
    writeMeta(db, key, JSON.stringify({ path, sha1: digest(data) } satisfies Written))
    return attempt
  }
  throw new Error('The game already has too many setlists with this name.')
}

/** The chart fields a send needs. A `ChartRecord` has them all. */
export interface SendableChart {
  path: string
  chartType: string
  cloneHeroChecksum: string | null
}

const numbered = (name: string, attempt: number): string =>
  attempt === 1 ? name : `${name} ${attempt}`

export async function sendSetlist(
  db: CatalogDb,
  folders: GameFolders,
  game: SetlistGame,
  list: { id: string; name: string },
  charts: readonly (SendableChart | null)[]
): Promise<SetlistSent> {
  const ids: string[] = []
  for (const chart of charts) {
    if (chart === null) continue
    // A chart whose file has gone since the scan is left out and counted, not a failed send.
    const id =
      game === 'cloneHero'
        ? chart.cloneHeroChecksum
        : await yargChecksum(chart).catch((): null => null)
    if (id !== null) ids.push(id)
  }
  if (ids.length === 0) throw new Error('None of these songs are in your library yet.')

  let attempt = 1
  let name = list.name
  if (game === 'cloneHero') {
    if (folders.cloneHero === null) throw new Error('Encore could not find Clone Hero here.')
    const dir = join(folders.cloneHero, 'Setlists')
    const data = cloneHeroSetlist(ids)
    name = setlistFileStem(list.name)
    attempt = await writeOwned(db, `setlist-file:cloneHero:${list.id}`, (n) => ({
      path: join(dir, `${numbered(name, n)}.setlist`),
      data
    }))
  } else {
    if (folders.yarg.length === 0) throw new Error('Encore could not find YARG here.')
    for (const build of folders.yarg) {
      const used = await writeOwned(db, `setlist-file:yarg:${build}:${list.id}`, (n) => {
        // A second copy needs an id of its own: YARG tells playlists apart by nothing else.
        const id = n === 1 ? list.id : numberedId(list.id, n)
        const shown = numbered(list.name, n)
        return {
          path: join(build, 'playlists', yargPlaylistFile(id, shown)),
          data: yargPlaylist(id, shown, ids)
        }
      })
      attempt = Math.max(attempt, used)
    }
  }
  return {
    game,
    name: numbered(name, attempt),
    songs: ids.length,
    left: charts.length - ids.length
  }
}

/** A different UUID for the n-th copy, the same one each time so a retry finds the same file. */
function numberedId(id: string, attempt: number): string {
  const hex = digest(`${id}:${attempt}`)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}
