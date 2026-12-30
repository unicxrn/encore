import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { makeSng } from './make-sng'
import { makeZip, text, type ZipFixtureEntry } from './make-zip'

/**
 * Charts to import, in each of the shapes an import reads.
 *
 * One description of a chart (`ChartSpec`) and three ways to write it down: a folder, a `.sng`,
 * and entries for a zip. All three come from the same spec so a test can say "the same chart,
 * arriving another way" and mean it: the notes are byte for byte the same, so both multiplayer
 * identities are too.
 */
export interface ChartSpec {
  name: string
  artist: string
  charter: string
  /**
   * Which chart this is among charts sharing those three names. Each value is a different
   * note list, so two specs differing only here are two versions of one song by one charter.
   */
  version?: number
}

/** A chart file scan-chart parses, with `version` extra notes so each version hashes apart. */
export function notesChart(version = 0): string {
  const extra = Array.from({ length: version }, (_, i) => `  ${768 + i * 192} = N 3 0\n`).join('')
  return (
    '[Song]\n{\n  Resolution = 192\n}\n[SyncTrack]\n{\n  0 = TS 4\n  0 = B 120000\n}\n' +
    `[ExpertSingle]\n{\n  192 = N 0 0\n  384 = N 1 0\n  576 = N 2 96\n${extra}}\n`
  )
}

export function songIni(spec: ChartSpec): string {
  return `[song]\nname = ${spec.name}\nartist = ${spec.artist}\ncharter = ${spec.charter}\ndiff_guitar = 3\n`
}

/** Bytes standing in for audio. scan-chart only ever looks at the name. */
export const FAKE_AUDIO = new Uint8Array(2048).fill(7)

/** The files of a chart folder, by name. */
export function chartFiles(spec: ChartSpec): Record<string, Uint8Array> {
  return {
    'song.ini': text(songIni(spec)),
    'notes.chart': text(notesChart(spec.version)),
    'song.ogg': FAKE_AUDIO
  }
}

/** Write `files` under `dir`, making whatever folders the names need. */
export function writeTree(dir: string, files: Record<string, Uint8Array | string>): string {
  for (const [name, data] of Object.entries(files)) {
    const path = join(dir, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, data)
  }
  return dir
}

/** A chart folder at `dir`. */
export function writeChartFolder(dir: string, spec: ChartSpec): string {
  return writeTree(dir, chartFiles(spec))
}

/**
 * The chart as a `.sng`, shaped like the ones Chorus ships: no `song.ini` entry, the song's
 * details in the archive header.
 */
export function chartSng(spec: ChartSpec): Buffer {
  return makeSng(
    [
      { fileName: 'notes.chart', data: text(notesChart(spec.version)) },
      { fileName: 'song.ogg', data: FAKE_AUDIO }
    ],
    { name: spec.name, artist: spec.artist, charter: spec.charter, diff_guitar: '3' }
  )
}

/** Zip entries for a chart folder called `folder`, or for a chart at the archive's top level. */
export function chartZipEntries(folder: string, spec: ChartSpec): ZipFixtureEntry[] {
  const prefix = folder === '' ? '' : `${folder}/`
  return Object.entries(chartFiles(spec)).map(([name, data]) => ({ name: prefix + name, data }))
}

/** A zip holding each chart in a folder of its own name. */
export function packZip(charts: Record<string, ChartSpec>): Buffer {
  return makeZip(Object.entries(charts).flatMap(([folder, spec]) => chartZipEntries(folder, spec)))
}
