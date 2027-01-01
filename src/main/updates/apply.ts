import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ENCORE_TMP_DIR } from '../../shared/constants'
import { chartKey } from '../../shared/chart-key'
import type { ChartRecord, DownloadInput, VersionTarget } from '../../shared/schemas'
import type { ChartVerdict } from '../../shared/updates'
import { isUnderLibrary } from '../assets/library-guard'
import { withChartLock } from '../assets/write'
import type { CatalogDb } from '../catalog/db'
import { deleteChartByPath, getChartByPath } from '../catalog/queries'
import { rekeyChartLists } from '../catalog/rekey'
import { scanChart, type ArtCacheOptions } from '../catalog/scanner'
import { runDownload } from '../downloads/download'
import { inspectChart, sameIdentity, type ChartInspection } from '../import/inspect'
import { chooseDestination, moveIntoPlace, pathTaken } from '../import/place'
import type { JobProgress } from '../shared-types'
import { writeVerdicts } from './library-store'

/**
 * Taking another version of a chart from Chorus: in place of the copy on disk, or beside it.
 *
 * An ordinary download cannot do the first. It refuses a destination that exists, and a new
 * version of a chart Encore downloaded resolves to the very name the old one has, so the usual
 * case ended at "move or remove it first".
 *
 * The order is the safety argument:
 *
 * 1. Download into the library's staging folder. Nothing in the library has changed.
 * 2. Read what arrived and compare its notes with the ones Chorus listed. Anything else is
 *    thrown away with the library still untouched.
 * 3. For a replacement, read the copy on disk again. If its notes are not the ones the user was
 *    shown, somebody has replaced or edited it since, and it is not ours to throw away.
 * 4. The old copy goes to the Trash, whole. If that fails, stop: the chart is where it was.
 * 5. The new one is renamed into the old one's exact place, and read once more. A replacement
 *    is meant to change both multiplayer identities, so what is asserted is that the chart in
 *    place has the identities of the one that was verified in step 2.
 *
 * The new chart takes the path and the shape (folder or `.sng`) of the one it replaces, and not
 * the ones a download would get from Settings, because the user has already decided where this
 * chart lives.
 */
export interface ApplyVersionDeps {
  libraryFolders: { path: string }[]
  /** `shell.trashItem`, and the only disposal there is. See catalog/remove-chart.ts. */
  trash: (path: string) => Promise<void>
  /** Names downloads in flight will land on, lower case. */
  reserved?: ReadonlySet<string>
  /** Seams for the suite. */
  download?: typeof runDownload
  place?: (staged: string, destination: string) => void
}

/** Read a chart's identities, or say in a sentence of its own which chart could not be read. */
async function identify(
  path: string,
  type: 'folder' | 'sng',
  failure: string
): Promise<ChartInspection> {
  try {
    return await inspectChart({ path, type })
  } catch (err) {
    throw new Error(`${failure}: ${asMessage(err)}`, { cause: err })
  }
}

const asMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

export async function applyVersion(
  input: DownloadInput & { version: VersionTarget },
  deps: ApplyVersionDeps,
  onProgress: (p: JobProgress) => void,
  signal: AbortSignal
): Promise<string> {
  const { path, chartType, how, localHash, remoteHash } = input.version
  const root = deps.libraryFolders.find((folder) => isUnderLibrary(path, [folder]))
  if (root === undefined) {
    throw new Error(`Refusing to change a chart outside the library folders: ${path}`)
  }
  const parent = dirname(path)
  if (!existsSync(parent) || (how === 'replace' && !existsSync(path))) {
    throw new Error('The chart is not where it was. Scan the library and try again.')
  }
  const tmpDir = join(root.path, ENCORE_TMP_DIR)
  // Its own folder, so the staged chart cannot meet anything else that is staged there.
  const staging = join(tmpDir, `version-${input.md5}`)
  const clear = (): void => rmSync(staging, { recursive: true, force: true })
  clear()
  mkdirSync(staging, { recursive: true })
  try {
    // Now and not after the Trash: a rename across drives fails, and finding that out with the
    // old copy already gone would leave the library without the chart.
    if (statSync(staging).dev !== statSync(parent).dev) {
      throw new Error('This chart is on a different drive from its library folder.')
    }
    const staged = await (deps.download ?? runDownload)(
      {
        url: input.url,
        folderName: 'chart',
        format: chartType,
        destDir: staging,
        tmpDir,
        tmpKey: input.md5,
        signal
      },
      onProgress
    )
    const arrived = await identify(staged, chartType, 'What Chorus sent could not be read')
    if (arrived.chartHash !== remoteHash) {
      throw new Error('Chorus sent a different chart from the one it listed. Nothing was changed.')
    }

    const land = async (destination: string): Promise<string> => {
      ;(deps.place ?? moveIntoPlace)(staged, destination)
      const placed = await identify(destination, chartType, 'The new version could not be read')
      if (!sameIdentity(placed, arrived)) throw new Error('The new version did not arrive intact')
      return destination
    }
    /** The first free name beside the chart. */
    const beside = (): string =>
      chooseDestination(parent, input.folderName, chartType, deps.reserved).path

    if (how === 'keep') {
      signal.throwIfAborted()
      return await land(beside())
    }
    return await withChartLock(path, async () => {
      const current = await identify(path, chartType, 'The copy you have could not be read')
      if (current.chartHash !== localHash) {
        throw new Error('This chart has changed since Encore compared it. Nothing was changed.')
      }
      // The last moment a cancel can mean anything.
      signal.throwIfAborted()
      await deps.trash(path)
      try {
        // Free, unless something took the name while the Trash was working. Landing beside it
        // is better than failing with the old copy gone.
        return await land(pathTaken(path) ? beside() : path)
      } catch (err) {
        throw new Error(`${asMessage(err)}. Your old copy is in the Trash.`, { cause: err })
      }
    })
  } finally {
    clear()
  }
}

/**
 * Bring the catalog up to date with a version that has just landed at `landed`.
 *
 * `before` is the replaced chart's row, read before anything moved: the library watcher can
 * notice the chart leave and drop the row while the new one is being put in place.
 *
 * The verdict is written here because it is already known. Without it the chart would read as
 * never asked about until the next check spent a request on finding out what this just did.
 */
export async function recordVersion(
  db: CatalogDb,
  version: VersionTarget,
  before: ChartRecord | null,
  landed: string,
  art: ArtCacheOptions,
  now: number
): Promise<ChartVerdict | null> {
  await scanChart(db, { path: landed, type: version.chartType }, art)
  const row = getChartByPath(db, landed)
  if (row === null) return null
  const { path, name, artist, charter, chartHash, tempoMapHash } = row
  const verdict: ChartVerdict = {
    kind: 'current',
    local: { path, name, artist, charter, chartHash, tempoMapHash }
  }
  writeVerdicts(db, [verdict], now)
  if (version.how === 'replace') {
    if (landed !== version.path) deleteChartByPath(db, version.path)
    // Chorus and song.ini can spell a name with different spacing and still be one chart.
    if (before !== null) rekeyChartLists(db, chartKey(before), chartKey(row))
  }
  return verdict
}
