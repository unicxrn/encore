import { lstat, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { scanChartFolder } from 'scan-chart'
import { cloneHeroChecksum } from '../catalog/chart-checksum'
import type { FoundChart } from '../catalog/scanner'
import { isParsedByScanChart, readSngEntriesForScan } from '../downloads/sng-read-selective'
import { readRepackPlan } from '../downloads/sng-repack'
import { ImportRefused } from './refusal'

/**
 * What an import needs to know about a chart before it lets it into the library.
 *
 * Read the way the scanner reads a chart (the same files, through the same scan-chart call),
 * and deliberately not through `scanChart` itself: that function writes a catalog row, and a
 * chart sitting in staging, or still in the folder it was dropped from, must not have one.
 */
export interface ChartInspection {
  name: string | null
  artist: string | null
  charter: string | null
  /** scan-chart's `getChartHash`: the chart file and the seven `song.ini` gameplay keys. */
  chartHash: string | null
  /** The MD5 Clone Hero records for a play: the chart file's bytes alone. */
  cloneHeroChecksum: string | null
  /** What scan-chart reports about the chart's files, in its own words. */
  problems: string[]
}

/**
 * The most a file scan-chart parses may weigh before this refuses to load it.
 *
 * Those files are read whole into memory, in the main process. The largest chart file in the
 * reference library is a few megabytes; the ceiling is well past anything real and exists so a
 * 4 GiB file named `notes.chart` is a refusal and not an out-of-memory crash.
 */
const MAX_PARSED_BYTES = 128 * 1024 * 1024

const tooLarge = (name: string): ImportRefused =>
  new ImportRefused('unreadable', `"${name}" is far larger than a chart file ever is`)

async function readFolderForInspection(
  dir: string
): Promise<{ fileName: string; data: Uint8Array }[]> {
  const files: { fileName: string; data: Uint8Array }[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    // Ordinary files only. A link is not followed here any more than the copy follows one.
    if (!entry.isFile()) continue
    if (!isParsedByScanChart(entry.name)) {
      files.push({ fileName: entry.name, data: new Uint8Array(0) })
      continue
    }
    const path = join(dir, entry.name)
    if ((await lstat(path)).size > MAX_PARSED_BYTES) throw tooLarge(entry.name)
    files.push({ fileName: entry.name, data: new Uint8Array(await readFile(path)) })
  }
  return files
}

async function readSngForInspection(
  path: string
): Promise<{ fileName: string; data: Uint8Array }[]> {
  // The header first, for the sizes it declares: the selective read below fetches every parsed
  // entry at its declared length without asking how long that is.
  const plan = await readRepackPlan(path)
  for (const entry of plan.entries) {
    if (
      isParsedByScanChart(entry.fileName) &&
      entry.source.kind === 'copy' &&
      entry.source.byteLength > MAX_PARSED_BYTES
    ) {
      throw tooLarge(entry.fileName)
    }
  }
  return (await readSngEntriesForScan(path)).entries
}

/**
 * Reads a chart and says what it is, or refuses it.
 *
 * The bar for "a chart" is a `notes.chart` or `notes.mid` that scan-chart can parse. That is
 * lower than scan-chart's own `playable`, which also wants audio and metadata, and it is lower
 * on purpose: a chart with no audio is a chart with a problem, which the library already knows
 * how to hold and Health already knows how to list, while a folder with no readable notes is
 * not a chart at all and has no business in a song library. Everything short of that is
 * reported in `problems` and imported.
 *
 * Never returns a chart whose two identities are unknown: without them there is no way to say
 * whether the library already holds it, or to check that the copy that lands is the chart that
 * was inspected.
 */
export async function inspectChart(chart: FoundChart): Promise<ChartInspection> {
  let files: { fileName: string; data: Uint8Array }[]
  let scanned: ReturnType<typeof scanChartFolder>
  try {
    files =
      chart.type === 'folder'
        ? await readFolderForInspection(chart.path)
        : await readSngForInspection(chart.path)
    scanned = scanChartFolder(files, { includeMd5: false, includeBTrack: false })
  } catch (err) {
    if (err instanceof ImportRefused) throw err
    throw new ImportRefused(
      'unreadable',
      chart.type === 'sng'
        ? 'it could not be read as a .sng file'
        : 'it could not be read as a chart'
    )
  }
  const checksum = cloneHeroChecksum(files)
  if (!scanned.notesData || !scanned.chartHash || checksum === null) {
    throw new ImportRefused(
      'no-notes',
      'there is no notes.chart or notes.mid in it that Clone Hero can read'
    )
  }
  return {
    name: scanned.name ?? null,
    artist: scanned.artist ?? null,
    charter: scanned.charter ?? null,
    chartHash: scanned.chartHash,
    cloneHeroChecksum: checksum,
    problems: scanned.folderIssues.map((issue) => issue.description)
  }
}

/** Whether two inspections describe the same chart, by both multiplayer identities. */
export function sameIdentity(a: ChartInspection, b: ChartInspection): boolean {
  return a.chartHash === b.chartHash && a.cloneHeroChecksum === b.cloneHeroChecksum
}
