import { lstatSync, renameSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { resolveChartFolderName } from '../../shared/naming'
import { chartKey, namesAChart } from '../../shared/chart-key'
import { ImportRefused } from './refusal'

/**
 * The folder or file name an imported chart gets in the library, before any clash is resolved.
 *
 * The same template and the same sanitiser a download goes through, so an imported chart and a
 * downloaded one sit side by side under names of one shape. The one difference is a chart that
 * does not name itself: a download always has a title from Chorus, while a chart folder with no
 * `song.ini` does not, and the template would call every such chart "Unknown Artist - Unknown
 * Name (Unknown Charter)". The name it arrived under is better evidence than that, so it is
 * used instead, through the same sanitiser.
 */
export function importFolderName(
  template: string,
  meta: { name: string | null; artist: string | null; charter: string | null },
  arrivedAs: string
): string {
  if (namesAChart(chartKey(meta))) return resolveChartFolderName(template, meta)
  return resolveChartFolderName('{name}', { name: arrivedAs })
}

/** How many numbered names are tried before the import gives up on a chart. */
const MAX_SUFFIX = 99

/** Whether anything at all is at `path`, a dangling link included. */
export function pathTaken(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined
}

export interface Destination {
  /** The full path the chart will be moved to. */
  path: string
  /** Its last segment, with `.sng` for an archive. */
  name: string
  /** True when `base` was taken and a numbered name was chosen instead. */
  renamed: boolean
}

/**
 * A path in `libraryDir` for a chart called `base`, that nothing is using.
 *
 * `base`, then `base (2)`, `base (3)` and so on. A name counts as used when something is on
 * disk under it or when `reserved` says a download in flight is going to land there: the
 * download path decided on its destination when it started and renames over it when it ends,
 * so a chart imported onto that name in between would be replaced without a word.
 *
 * The name is a single path segment by construction (`resolveChartFolderName` strips every
 * separator), and that is asserted here anyway, because this is the one place an import joins
 * a name to the library folder and a name that climbed out of it would land a chart anywhere.
 */
export function chooseDestination(
  libraryDir: string,
  base: string,
  shape: 'folder' | 'sng',
  reserved: ReadonlySet<string> = new Set()
): Destination {
  const dir = resolve(libraryDir)
  const extension = shape === 'sng' ? '.sng' : ''
  for (let attempt = 1; attempt <= MAX_SUFFIX; attempt++) {
    const name = `${attempt === 1 ? base : `${base} (${attempt})`}${extension}`
    const path = join(dir, name)
    if (dirname(path) !== dir || name === '.' || name === '..') {
      throw new ImportRefused('no-free-name', `"${name}" is not a name a chart can have`)
    }
    if (reserved.has(name.toLowerCase()) || pathTaken(path)) continue
    return { path, name, renamed: attempt > 1 }
  }
  throw new ImportRefused(
    'no-free-name',
    `the library already holds ${MAX_SUFFIX} charts named "${base}"`
  )
}

/**
 * Moves a staged chart to its place in the library, and never onto anything.
 *
 * `rename` replaces a file that is already there without saying so, and replaces an empty
 * folder the same way, so the check comes first. The two calls are synchronous and adjacent
 * with no await between them: nothing else in this process can run in the gap, which closes
 * the window against a download finishing or a second import landing. Another program writing
 * the same name in that same instant is not covered, and could not be without a filesystem
 * primitive `rename` does not offer portably.
 *
 * Staging is inside the library folder, so this is a rename within one volume: it either
 * happens whole or not at all, and a chart is never half in the library.
 */
export function moveIntoPlace(staged: string, destination: string): void {
  if (pathTaken(destination)) {
    throw new ImportRefused('no-free-name', 'something appeared under its name while it was copied')
  }
  renameSync(staged, destination)
}
