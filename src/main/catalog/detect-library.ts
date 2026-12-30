import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { yargSongFolders } from '../game/yarg-folders'
import { findChartPaths } from './scanner'

/**
 * How many charts the first-run probe will count before it gives up on an exact number.
 *
 * This runs before the window has drawn, so the walk has to be bounded: the cost is roughly one
 * readdir per directory, which is nothing on a warm cache (the 207-chart reference library walks
 * in ~1.5 ms) but is real I/O on a cold spinning disk. 1000 is above the size of most Clone Hero
 * libraries, so the common case still gets an exact count, while the worst case stays around a
 * second rather than unbounded.
 */
export const CHART_COUNT_CAP = 1000

/**
 * The most folders from YARG's settings that are counted and offered.
 *
 * Each one is a bounded walk of its own, on the same first-run screen CHART_COUNT_CAP protects,
 * and a list of song folders has no natural limit: somebody with a folder per pack has dozens.
 * Three is what the welcome card has room to list beside Clone Hero's own, and anything past it
 * is added from Settings the way every folder was before this existed.
 */
export const YARG_CANDIDATE_CAP = 3

export interface LibraryCandidate {
  /** The songs folder itself: the path that would be added to `libraryFolders`. */
  path: string
  /**
   * How Encore knows about the folder, so the offer can say so.
   *
   * `cloneHero` is the game's default songs folder for this platform, found by looking where
   * the game puts it. `yarg` is a folder YARG's own settings file lists, found by reading that
   * file (game/yarg-folders.ts). The two are different kinds of evidence and the user is told
   * which: a folder nobody recognises, offered with no word about where it came from, reads as
   * Encore having gone looking through the disk.
   */
  source: 'cloneHero' | 'yarg'
  /** Charts found, counted no further than CHART_COUNT_CAP. */
  chartCount: number
  /**
   * True when counting stopped at the cap, making `chartCount` a floor rather than a total.
   * The UI must say "1000+" for these; presenting the cap as an exact count would be a lie.
   */
  countCapped: boolean
}

/**
 * Where Clone Hero v1.x keeps its songs, per the game's own wiki.
 *
 * - Linux `~/.clonehero/Songs`, verified against a real install.
 * - macOS `~/Clone Hero/Songs` (wiki.clonehero.net, "Adding Custom Songs"): "On Mac, your Songs
 *   folder will be located in your home folder inside of the Clone Hero folder (~/Clone Hero)."
 *   Note this is NOT `~/Library/Application Support/...`, which is widely repeated but is the
 *   pre-v1.0 location and is now only the support directory (scores, song cache).
 * - Windows `<Documents>/Clone Hero/Songs` (wiki.clonehero.net, "Installation"): a typical
 *   install puts "settings, profiles, custom content, and songs" in "Documents > Clone Hero".
 *
 * None of these is Unity's `Application.persistentDataPath`; Clone Hero moved its user data out
 * of it in v1.0, so these cannot be derived from the engine's defaults.
 *
 * Two documented cases this cannot reach, both of which fall through to the folder picker:
 * a portable-mode Windows install, which keeps songs in `<install dir>/PlayerData` and has no
 * fixed path; and an install still on a pre-v1.0 version.
 *
 * An unrecognised platform yields no candidates rather than a guess, because a probe of an
 * invented path finds nothing and leaves the user with no explanation of why.
 */
function songsDir(home: string, platform: NodeJS.Platform, documents: string): string | null {
  switch (platform) {
    case 'linux':
      return join(home, '.clonehero', 'Songs')
    case 'darwin':
      return join(home, 'Clone Hero', 'Songs')
    case 'win32':
      return join(documents, 'Clone Hero', 'Songs')
    default:
      return null
  }
}

/**
 * Candidate chart libraries for a first run: Clone Hero's default songs folder when it exists,
 * then the folders YARG's settings list, up to YARG_CANDIDATE_CAP of them. Clone Hero's leads
 * because it is the one a first run has always offered. The `[directories]` list in Clone
 * Hero's settings.ini, which holds the extra song folders a user with a split library added
 * in-game, is still not read.
 *
 * A YARG folder is offered only if it exists now, and only once: a YARG pointed at Clone Hero's
 * own songs folder, which is the ordinary way to share one library between the two, is that
 * folder and not a second offer of it.
 *
 * `home`, `platform` and `exists` are parameters rather than reads of `os.homedir()` and
 * `process.platform` so tests can drive every platform's path without a real install of it.
 * Counting still touches the disk: it is `findChartPaths`, the scanner's own walker, so that
 * "what counts as a chart" has exactly one definition and the count the user is offered here
 * matches the one the scan will produce.
 *
 * `documents` matters only on Windows, where OneDrive commonly redirects the Documents folder
 * away from `<home>/Documents`. Clone Hero's own troubleshooting page treats that redirected
 * folder as the game's real directory, so main passes Electron's resolved known folder and the
 * `<home>/Documents` default is only a fallback.
 *
 * Note `join` uses the separator of the platform the process is running on, not of `platform`.
 * That is correct in production, where the two are always the same, and it is why the tests
 * build their expected Windows paths with `join` too rather than with literal backslashes.
 *
 * `yargFolders` is what YARG's settings list, already read. It defaults to reading them for the
 * same `home` and `platform`, so main passes nothing, and a test either names a home that is not
 * the machine's or passes the list it means. Either way no test here depends on whatever YARG
 * the machine running it has.
 */
export function detectChartLibraries(
  home: string,
  platform: NodeJS.Platform,
  exists: (path: string) => boolean = existsSync,
  documents: string = join(home, 'Documents'),
  yargFolders: readonly string[] = yargSongFolders(home, platform)
): LibraryCandidate[] {
  const candidates: LibraryCandidate[] = []
  const counted = (path: string, source: LibraryCandidate['source']): LibraryCandidate => {
    const found = findChartPaths(path, CHART_COUNT_CAP)
    return { path, source, chartCount: found.length, countCapped: found.length === CHART_COUNT_CAP }
  }

  const cloneHero = songsDir(home, platform, documents)
  if (cloneHero && exists(cloneHero)) candidates.push(counted(cloneHero, 'cloneHero'))

  // Compared resolved, so a trailing separator in YARG's file does not make Clone Hero's folder
  // look like a different one.
  const offered = new Set(candidates.map((c) => resolve(c.path)))
  let fromYarg = 0
  for (const folder of yargFolders) {
    if (fromYarg === YARG_CANDIDATE_CAP) break
    const key = resolve(folder)
    if (offered.has(key) || !exists(folder)) continue
    offered.add(key)
    candidates.push(counted(folder, 'yarg'))
    fromYarg++
  }
  return candidates
}
