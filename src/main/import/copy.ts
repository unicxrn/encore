import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { volumeFreeBytes } from '../assets/free-space'
import { ImportRefused, throwIfCanceled } from './refusal'

/**
 * What a copy may still use. One budget is shared by everything a dropped item brings in, so a
 * pack of a thousand charts is held to the same ceiling as one archive of the same size.
 */
export interface CopyBudget {
  /** Bytes left under the import's own ceiling. */
  bytesLeft: number
  /** Files left under the import's own ceiling. */
  filesLeft: number
  /** The folder whose volume the bytes are landing on, asked for its free space as it goes. */
  volume: string
  /** Free bytes the import leaves alone, so it cannot be the thing that fills the disk. */
  reserveBytes: number
  /** Seam for the free-space question. Defaults to the real filesystem. */
  freeBytes?: (dir: string) => number | undefined
}

/** How deep a chart folder's own subfolders are copied. Charts are flat; two is generous. */
const MAX_CHART_DEPTH = 6

/**
 * Charges `size` bytes and one file to the budget, or refuses.
 *
 * Free space is asked for again on every file, not once at the start: other things write to
 * the same disk while a long import runs, a download for one. A volume that will not say how
 * much is free is not treated as full, for the reason assets/free-space.ts gives.
 */
export function chargeBudget(budget: CopyBudget, size: number, name: string): void {
  if (budget.filesLeft <= 0) {
    throw new ImportRefused('too-large', 'it holds more files than Encore will import at once')
  }
  if (size > budget.bytesLeft) {
    throw new ImportRefused('too-large', 'it is larger than Encore will import at once')
  }
  const free = (budget.freeBytes ?? volumeFreeBytes)(budget.volume)
  if (free !== undefined && size > free - budget.reserveBytes) {
    throw new ImportRefused(
      'no-space',
      `there is not enough free space in the library folder to copy "${name}"`
    )
  }
  budget.filesLeft--
  budget.bytesLeft -= size
}

/**
 * Copies one file that must not already exist at `dest`.
 *
 * `COPYFILE_EXCL` is the no-overwrite guarantee. Staging is a fresh directory, so the only way
 * to meet an existing file is two source names that are distinct where they came from and one
 * name here: `Song.ini` and `song.ini` copied from a case-sensitive disk to a library on a
 * case-insensitive one. That fails, loudly, instead of one quietly replacing the other.
 */
async function copyExclusive(source: string, dest: string): Promise<void> {
  try {
    await copyFile(source, dest, constants.COPYFILE_EXCL)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new ImportRefused(
        'unreadable',
        'two of its files have names this disk treats as the same name'
      )
    }
    throw err
  }
}

/**
 * Copies a chart folder to `dest`, which must not exist.
 *
 * Ordinary files and folders only. A link is refused, not followed and not skipped: following
 * one copies a file the user did not drop, and skipping one imports a chart with a hole in it
 * that looks whole. Anything else that is not a file (a pipe, a socket, a device) is refused
 * for a plainer reason, which is that reading it may never return.
 *
 * Nothing is renamed and nothing is left out. Whatever the charter put in the folder arrives
 * as it was, including files Clone Hero never reads.
 */
export async function copyChartFolder(
  source: string,
  dest: string,
  budget: CopyBudget,
  signal?: AbortSignal,
  depth = 0
): Promise<void> {
  await mkdir(dest)
  for (const entry of await readdir(source, { withFileTypes: true })) {
    throwIfCanceled(signal)
    const from = join(source, entry.name)
    const to = join(dest, entry.name)
    if (entry.isSymbolicLink()) {
      throw new ImportRefused(
        'has-link',
        `it contains a link to somewhere else ("${entry.name}"), and Encore does not follow links out of a chart`
      )
    }
    if (entry.isDirectory()) {
      if (depth >= MAX_CHART_DEPTH) {
        throw new ImportRefused('unreadable', 'its folders are nested deeper than any chart is')
      }
      await copyChartFolder(from, to, budget, signal, depth + 1)
    } else if (entry.isFile()) {
      chargeBudget(budget, (await lstat(from)).size, entry.name)
      await copyExclusive(from, to)
    } else {
      throw new ImportRefused(
        'unreadable',
        `it contains something that is not a file ("${entry.name}")`
      )
    }
  }
}

/** Copies one `.sng` to `dest`, which must not exist, under the same budget a folder is. */
export async function copySngFile(source: string, dest: string, budget: CopyBudget): Promise<void> {
  const stat = await lstat(source)
  if (!stat.isFile()) {
    throw new ImportRefused('unreadable', 'it is not an ordinary file')
  }
  chargeBudget(budget, stat.size, 'this chart')
  await copyExclusive(source, dest)
}
