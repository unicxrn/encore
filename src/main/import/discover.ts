import type { Dirent } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { ENCORE_TMP_DIR } from '../../shared/constants'
import type { FoundChart } from '../catalog/scanner'
import { ImportRefused, throwIfCanceled } from './refusal'

/**
 * The file names that make a folder a chart folder.
 *
 * The same rule `findChartPaths` in catalog/scanner.ts walks by, restated here because that
 * one is private to the scanner and follows symlinks, which this walk must not.
 * discover.test.ts runs both over the same trees and fails if they ever disagree about a tree
 * with no links in it, so the two cannot drift apart unnoticed.
 */
const CHART_FILES = /^(notes\.(chart|mid)|song\.ini)$/i

/**
 * Folders a walk has no reason to enter.
 *
 * `__MACOSX` is where a zip made on a Mac keeps resource forks, as files named after the real
 * ones with `._` in front. None of them is a chart, and a pack of five hundred charts has five
 * hundred folders of them.
 */
const SKIPPED_DIRECTORIES = new Set([ENCORE_TMP_DIR, '__MACOSX'])

export interface DiscoverOptions {
  signal?: AbortSignal
  /** Folders the walk may open before it gives up. */
  maxDirectories: number
  /** Called with each folder's path before it is opened; true leaves it unopened. */
  skip?: (dir: string) => boolean
}

/** How deep a chart may sit under what was dropped. A song pack is two or three. */
const MAX_DEPTH = 12

/**
 * Every chart under `root`, without following a single link.
 *
 * `findChartPaths` follows links because a library is the user's own arrangement and some
 * people keep one on another drive behind a link. Something dropped on the window is not that:
 * a link in it leads wherever its author pointed it, and a walk that followed one out of a
 * dropped folder would be reading, and then copying, files the user never dropped. A linked
 * folder is passed over; a chart folder that holds a link is found here and refused by the copy.
 *
 * Bounded, because a folder can be dropped by accident and the home directory is a folder. The
 * walk stops with a refusal once it has opened `maxDirectories` of them, and goes no deeper
 * than `MAX_DEPTH`.
 *
 * Results are in name order, folder by folder, so a pack imports in the order it reads in a
 * file manager and two runs over one tree report the same thing.
 */
export async function findChartsNoFollow(
  root: string,
  options: DiscoverOptions
): Promise<FoundChart[]> {
  const found: FoundChart[] = []
  let opened = 0

  const walk = async (dir: string, depth: number): Promise<void> => {
    throwIfCanceled(options.signal)
    if (options.skip?.(dir) === true) return
    if (++opened > options.maxDirectories) {
      throw new ImportRefused(
        'too-much-to-search',
        `it holds more than ${options.maxDirectories.toLocaleString('en-US')} folders, which is more than Encore will search for charts`
      )
    }
    let entries: Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      // Unreadable is the same as empty here: there is nothing in it this can import.
      return
    }
    // `isFile` on a Dirent is false for a link, whatever the link points at.
    if (entries.some((entry) => entry.isFile() && CHART_FILES.test(entry.name))) {
      found.push({ path: dir, type: 'folder' })
      return
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name) || depth >= MAX_DEPTH) continue
        await walk(join(dir, entry.name), depth + 1)
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.sng')) {
        found.push({ path: join(dir, entry.name), type: 'sng' })
      }
    }
  }

  await walk(root, 0)
  return found
}
