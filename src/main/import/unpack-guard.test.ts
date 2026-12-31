import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { chartSng, notesChart, songIni, type ChartSpec } from '../../../test/helpers/import-charts'
import { tmpDir } from '../../../test/helpers/tmp'
import { ENCORE_TMP_DIR } from '../../shared/constants'
import { openCatalog } from '../catalog/db'

/**
 * MUTATION: an unpacker that gives back a different chart.
 *
 * Unpacking a `.sng` into a folder is the one thing an import does that is more than a copy,
 * so its result is held to both of the archive's multiplayer identities before it is allowed
 * to land. The real unpacker preserves them, which means nothing in importer.test.ts can show
 * the check firing: delete the comparison and every test there still passes.
 *
 * So the unpacker is replaced, here, by ones that get it wrong in each of the two ways the
 * identities can tell apart. Both write a folder that scans as a perfectly good chart. With the
 * comparison in place the folder is discarded and the archive lands as it came, with a note;
 * without it, the wrong chart lands under the right name.
 *
 * In its own file because the mock replaces the module for every test beside it.
 */
const SPEC: ChartSpec = { name: 'Alpha', artist: 'First Band', charter: 'Ann' }

const unpack = vi.hoisted(() => ({ write: (() => {}) as (dest: string) => void }))
vi.mock('./unpack-sng', () => ({
  unpackSng: async (_sng: string, dest: string) => {
    unpack.write(dest)
  }
}))

const { ChartImporter } = await import('./importer')

async function importWith(write: (dest: string) => void): Promise<{
  library: string
  message: string
  code: string
}> {
  unpack.write = write
  const library = tmpDir('unpack-guard-lib')
  const source = join(tmpDir('unpack-guard-drop'), 'chart.sng')
  writeFileSync(source, chartSng(SPEC))
  const importer = new ChartImporter({
    archiveWorker: '',
    db: openCatalog(join(tmpDir('unpack-guard-db'), 'catalog.db')),
    settings: () => ({
      libraryFolders: [{ path: library, isDefault: true }],
      // Folders, so the importer reaches for the unpacker at all.
      downloadFormat: 'folder',
      chartFolderName: '{artist} - {name} ({charter})'
    }),
    art: { dir: tmpDir('unpack-guard-art'), encode: (data) => data },
    onUpdate: () => {}
  })
  importer.add([source])
  await importer.idle()
  const [chart] = importer.list().sources[0].charts
  return { library, message: chart.message, code: chart.code }
}

const NOTE = 'It was left as a .sng because unpacking it would not have given back the same chart.'

describe('MUTATION: an unpacked .sng is held to the archive it came from', () => {
  it("discards a folder whose notes are not the archive's notes", async () => {
    // Moves Clone Hero's checksum, and scan-chart's hash with it.
    const { library, message, code } = await importWith((dest) => {
      mkdirSync(dest)
      writeFileSync(join(dest, 'notes.chart'), notesChart(4))
      writeFileSync(join(dest, 'song.ini'), songIni(SPEC))
      writeFileSync(join(dest, 'song.ogg'), 'x')
    })
    expect(code).toBe('imported')
    expect(message).toBe(`Imported. ${NOTE}`)
    // What landed is the archive, byte for byte, and no folder.
    expect(readdirSync(library).filter((n) => n !== ENCORE_TMP_DIR)).toEqual([
      'First Band - Alpha (Ann).sng'
    ])
    expect(readFileSync(join(library, 'First Band - Alpha (Ann).sng'))).toEqual(chartSng(SPEC))
  })

  it('discards a folder with the right notes and a gameplay key the archive never had', async () => {
    // The chart file is identical, so Clone Hero's checksum does not move. Only scan-chart's
    // hash, which covers the seven song.ini keys that change how a chart plays, can see this.
    const { library, message } = await importWith((dest) => {
      mkdirSync(dest)
      writeFileSync(join(dest, 'notes.chart'), notesChart())
      writeFileSync(join(dest, 'song.ini'), `${songIni(SPEC)}hopo_frequency = 170\n`)
      writeFileSync(join(dest, 'song.ogg'), 'x')
    })
    expect(message).toBe(`Imported. ${NOTE}`)
    expect(readdirSync(library).filter((n) => n !== ENCORE_TMP_DIR)).toEqual([
      'First Band - Alpha (Ann).sng'
    ])
  })

  it('lands the archive as it came when the unpacker fails outright', async () => {
    const { library, message } = await importWith(() => {
      throw new Error('disk on fire')
    })
    expect(message).toBe(`Imported. ${NOTE}`)
    expect(readdirSync(library).filter((n) => n !== ENCORE_TMP_DIR)).toEqual([
      'First Band - Alpha (Ann).sng'
    ])
  })

  it('accepts a folder that really is the same chart', async () => {
    // The control: the same mock, writing what the real unpacker writes.
    const { library, message } = await importWith((dest) => {
      mkdirSync(dest)
      writeFileSync(join(dest, 'notes.chart'), notesChart())
      writeFileSync(join(dest, 'song.ini'), songIni(SPEC))
      writeFileSync(join(dest, 'song.ogg'), 'x')
    })
    expect(message).toBe('Imported.')
    expect(readdirSync(library).filter((n) => n !== ENCORE_TMP_DIR)).toEqual([
      'First Band - Alpha (Ann)'
    ])
  })
})
