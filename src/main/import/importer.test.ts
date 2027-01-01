import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { join, relative } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  chartFiles,
  chartSng,
  chartZipEntries,
  notesChart,
  packZip,
  writeChartFolder,
  writeTree,
  type ChartSpec
} from '../../../test/helpers/import-charts'
import { buildArchiveWorker, make7z, makeRar } from '../../../test/helpers/make-packed'
import { makeZip, text } from '../../../test/helpers/make-zip'
import { tmpDir } from '../../../test/helpers/tmp'
import { ENCORE_TMP_DIR } from '../../shared/constants'
import type { ImportSnapshot, ImportSource } from '../../shared/import'
import { openCatalog, type CatalogDb } from '../catalog/db'
import { getChartByPath } from '../catalog/queries'
import { findChartPaths, scanChart, scanLibrary } from '../catalog/scanner'
import { LibraryWatcher } from '../catalog/watcher'
import { sweepTmpDir } from '../downloads/sweep'
import { ChartImporter, type ImporterDeps } from './importer'
import { inspectChart } from './inspect'

const TEMPLATE = '{artist} - {name} ({charter})'

const ALPHA: ChartSpec = { name: 'Alpha', artist: 'First Band', charter: 'Ann' }
// Different songs have different notes. Two specs with the same `version` are one chart file,
// and an import would rightly call the second a copy of the first.
const BRAVO: ChartSpec = { name: 'Bravo', artist: 'Second Band', charter: 'Bob', version: 11 }
const CHARLIE: ChartSpec = { name: 'Charlie', artist: 'Third Band', charter: 'Cy', version: 12 }

const ALPHA_FOLDER = 'First Band - Alpha (Ann)'
const BRAVO_FOLDER = 'Second Band - Bravo (Bob)'
const CHARLIE_FOLDER = 'Third Band - Charlie (Cy)'

/**
 * A library, a catalog and an importer over them, inside a directory this test owns.
 *
 * `outer` holds the library and one bystander file, and nothing else is ever written there by
 * a correct import. "Nothing landed outside the library" is therefore a listing of `outer`.
 * Things to import are made under `drop`, which is somewhere else entirely.
 */
interface World {
  outer: string
  library: string
  drop: string
  db: CatalogDb
  importer: ChartImporter
  updates: ImportSnapshot[]
  run: (paths: string[], options?: { keepBoth?: boolean }) => Promise<ImportSource[]>
}

let archiveWorker = ''
beforeAll(async () => {
  archiveWorker = await buildArchiveWorker()
})

function world(
  overrides: Partial<ImporterDeps> & { format?: 'sng' | 'folder'; template?: string } = {}
): World {
  const outer = tmpDir('import')
  const library = join(outer, 'library')
  mkdirSync(library)
  writeFileSync(join(outer, 'bystander.txt'), 'untouched')
  const db = openCatalog(join(tmpDir('import-db'), 'catalog.db'))
  const updates: ImportSnapshot[] = []
  const { format, template, ...deps } = overrides
  const importer = new ChartImporter({
    db,
    archiveWorker,
    settings: () => ({
      libraryFolders: [{ path: library, isDefault: true }],
      downloadFormat: format ?? 'sng',
      chartFolderName: template ?? TEMPLATE
    }),
    art: { dir: tmpDir('import-art'), encode: (data) => data },
    onUpdate: (snapshot) => updates.push(snapshot),
    notifyIntervalMs: 1,
    ...deps
  })
  return {
    outer,
    library,
    drop: tmpDir('import-drop'),
    db,
    importer,
    updates,
    run: async (paths, options) => {
      const first = importer.list().sources.length
      importer.add(paths, options)
      await importer.idle()
      return importer.list().sources.slice(first)
    }
  }
}

/** Every path under `root`, links named and not followed. */
function everything(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      const stat = lstatSync(path)
      const kind = stat.isSymbolicLink() ? 'link' : stat.isDirectory() ? 'dir' : 'file'
      out.push(`${kind} ${relative(root, path)}`)
      if (kind === 'dir') walk(path)
    }
  }
  walk(root)
  return out
}

/** What is in the library, staging aside. */
const landed = (w: World): string[] =>
  readdirSync(w.library)
    .filter((name) => name !== ENCORE_TMP_DIR)
    .sort()

/** Staging directories left behind. A finished import leaves none. */
const stagingLeft = (w: World): string[] => {
  const tmp = join(w.library, ENCORE_TMP_DIR)
  return existsSync(tmp) ? readdirSync(tmp) : []
}

const rowCount = (db: CatalogDb): number =>
  (db.prepare('SELECT COUNT(*) AS n FROM charts').get() as { n: number }).n

/** The library is as empty as it started, the catalog holds nothing, and staging is gone. */
function expectNothingLanded(w: World): void {
  expect(landed(w)).toEqual([])
  expect(stagingLeft(w)).toEqual([])
  expect(rowCount(w.db)).toBe(0)
  expect(everything(w.outer).filter((line) => !line.includes(ENCORE_TMP_DIR))).toEqual([
    'file bystander.txt',
    'dir library'
  ])
}

/** Put a chart in the library and the catalog, as a scan would have. */
async function install(w: World, folder: string, spec: ChartSpec): Promise<string> {
  const path = writeChartFolder(join(w.library, folder), spec)
  await scanChart(w.db, { path, type: 'folder' }, { dir: tmpDir('art'), encode: (d) => d })
  return path
}

const codes = (source: ImportSource): string[] => source.charts.map((chart) => chart.code)

describe('importing a chart', () => {
  it('copies a chart folder into the library under the download template, byte for byte', async () => {
    const w = world()
    const source = writeChartFolder(join(w.drop, 'whatever it was called'), ALPHA)
    const before = everything(w.drop)

    const [result] = await w.run([source])

    expect(result.status).toBe('done')
    expect(result.shape).toBe('folder')
    expect(codes(result)).toEqual(['imported'])
    expect(result.charts[0].label).toBe('First Band - Alpha')
    expect(result.charts[0].message).toBe('Imported.')
    expect(landed(w)).toEqual([ALPHA_FOLDER])
    for (const [name, data] of Object.entries(chartFiles(ALPHA))) {
      expect(readFileSync(join(w.library, ALPHA_FOLDER, name))).toEqual(Buffer.from(data))
    }
    expect(result.charts[0].path).toBe(join(w.library, ALPHA_FOLDER))
    // Copied, not moved: what was dropped is exactly as it was.
    expect(everything(w.drop)).toEqual(before)
    expect(stagingLeft(w)).toEqual([])
  })

  it('puts the chart in the catalog without a library scan', async () => {
    const w = world()
    await w.run([writeChartFolder(join(w.drop, 'a'), ALPHA)])

    const row = getChartByPath(w.db, join(w.library, ALPHA_FOLDER))
    expect(row).not.toBeNull()
    expect(row).toMatchObject({ name: 'Alpha', artist: 'First Band', charter: 'Ann' })
    expect(row?.chartType).toBe('folder')
    expect(row?.cloneHeroChecksum).toMatch(/^[0-9a-f]{32}$/)
  })

  it('lands a .sng as a .sng when downloads are set to .sng, unchanged', async () => {
    const w = world({ format: 'sng' })
    const bytes = chartSng(ALPHA)
    const source = join(w.drop, 'download.sng')
    writeFileSync(source, bytes)

    const [result] = await w.run([source])

    expect(result.shape).toBe('sng')
    expect(codes(result)).toEqual(['imported'])
    expect(landed(w)).toEqual([`${ALPHA_FOLDER}.sng`])
    expect(readFileSync(join(w.library, `${ALPHA_FOLDER}.sng`))).toEqual(bytes)
    expect(getChartByPath(w.db, join(w.library, `${ALPHA_FOLDER}.sng`))?.chartType).toBe('sng')
  })

  it('unpacks a .sng into a folder when downloads are set to folders, and the chart is the same chart', async () => {
    const w = world({ format: 'folder' })
    const source = join(w.drop, 'download.sng')
    writeFileSync(source, chartSng(ALPHA))
    const archive = await inspectChart({ path: source, type: 'sng' })

    const [result] = await w.run([source])

    expect(codes(result)).toEqual(['imported'])
    expect(landed(w)).toEqual([ALPHA_FOLDER])
    const folder = join(w.library, ALPHA_FOLDER)
    expect(readdirSync(folder).sort()).toEqual(['notes.chart', 'song.ini', 'song.ogg'])
    // The chart file is the archive's own bytes, and both identities survived the unpacking.
    expect(readFileSync(join(folder, 'notes.chart'), 'utf8')).toBe(notesChart())
    const unpacked = await inspectChart({ path: folder, type: 'folder' })
    expect(unpacked.chartHash).toBe(archive.chartHash)
    expect(unpacked.cloneHeroChecksum).toBe(archive.cloneHeroChecksum)
    expect(getChartByPath(w.db, folder)?.chartType).toBe('folder')
  })

  it('leaves a chart folder as a folder even when downloads are set to .sng', async () => {
    const w = world({ format: 'sng' })
    await w.run([writeChartFolder(join(w.drop, 'a'), ALPHA)])
    expect(landed(w)).toEqual([ALPHA_FOLDER])
    expect(lstatSync(join(w.library, ALPHA_FOLDER)).isDirectory()).toBe(true)
  })

  it('imports a chart from a zip, whether it sits in a folder or at the top level', async () => {
    const w = world()
    const inFolder = join(w.drop, 'in-folder.zip')
    const atTop = join(w.drop, 'at-top.zip')
    writeFileSync(inFolder, packZip({ 'Some Folder': ALPHA }))
    writeFileSync(atTop, makeZip(chartZipEntries('', BRAVO)))

    const [first, second] = await w.run([inFolder, atTop])

    expect(first.shape).toBe('zip')
    expect(codes(first)).toEqual(['imported'])
    expect(codes(second)).toEqual(['imported'])
    expect(landed(w)).toEqual([ALPHA_FOLDER, BRAVO_FOLDER])
    expect(readFileSync(join(w.library, BRAVO_FOLDER, 'notes.chart'), 'utf8')).toBe(notesChart(11))
    expect(rowCount(w.db)).toBe(2)
    expect(stagingLeft(w)).toEqual([])
  })

  it('names a chart that does not name itself after what it arrived as', async () => {
    const w = world()
    // No song.ini at all, so there is no title, artist or charter for the template to use.
    const source = writeTree(join(w.drop, 'Mystery Chart (from a friend)'), {
      'notes.chart': notesChart(),
      'song.ogg': 'x'
    })
    const [result] = await w.run([source])
    expect(codes(result)).toEqual(['imported'])
    expect(landed(w)).toEqual(['Mystery Chart (from a friend)'])
    expect(result.charts[0].label).toBe('Mystery Chart (from a friend)')
  })

  it('reports what scan-chart found wrong with a chart it imported anyway', async () => {
    const w = world()
    // A chart with no audio is a chart with a problem, not something to turn away.
    const source = writeTree(join(w.drop, 'silent'), {
      'song.ini': '[song]\nname = Silent\nartist = Nobody\ncharter = Me\n',
      'notes.chart': notesChart()
    })
    const [result] = await w.run([source])
    expect(codes(result)).toEqual(['imported'])
    expect(result.charts[0].problems.join(' ')).toMatch(/audio/i)
  })
})

describe('importing several charts at once', () => {
  it('imports every chart in a folder of folders, loose .sng files included', async () => {
    const w = world()
    const pack = join(w.drop, 'My Pack')
    writeChartFolder(join(pack, 'one'), ALPHA)
    writeChartFolder(join(pack, 'nested/deeper/two'), BRAVO)
    writeTree(pack, { 'three.sng': chartSng(CHARLIE), 'readme.txt': 'hello' })

    const [result] = await w.run([pack])

    expect(result.status).toBe('done')
    expect(codes(result)).toEqual(['imported', 'imported', 'imported'])
    expect(landed(w)).toEqual([ALPHA_FOLDER, BRAVO_FOLDER, `${CHARLIE_FOLDER}.sng`])
    expect(rowCount(w.db)).toBe(3)
    expect(stagingLeft(w)).toEqual([])
  })

  it('imports every chart in a zip that holds a pack', async () => {
    const w = world()
    const zip = join(w.drop, 'pack.zip')
    writeFileSync(
      zip,
      makeZip([
        ...chartZipEntries('Pack/A', ALPHA),
        ...chartZipEntries('Pack/B', BRAVO),
        { name: 'Pack/c.sng', data: chartSng(CHARLIE), method: 'store' },
        { name: 'Pack/readme.txt', data: text('not a chart') },
        // What a Mac leaves in every zip it makes.
        { name: '__MACOSX/Pack/A/._song.ini', data: text('resource fork') }
      ])
    )

    const [result] = await w.run([zip])

    expect(codes(result)).toEqual(['imported', 'imported', 'imported'])
    expect(landed(w)).toEqual([ALPHA_FOLDER, BRAVO_FOLDER, `${CHARLIE_FOLDER}.sng`])
    expect(rowCount(w.db)).toBe(3)
    expect(stagingLeft(w)).toEqual([])
  })

  it('takes a drop of several things, and one bad one does not stop the rest', async () => {
    const w = world()
    const folder = writeChartFolder(join(w.drop, 'a'), ALPHA)
    const sng = join(w.drop, 'b.sng')
    writeFileSync(sng, chartSng(BRAVO))
    const hostile = join(w.drop, 'hostile.zip')
    writeFileSync(hostile, makeZip([{ name: '../escaped.txt', data: text('x') }]))
    const zip = join(w.drop, 'c.zip')
    writeFileSync(zip, packZip({ C: CHARLIE }))

    const results = await w.run([folder, sng, hostile, zip])

    expect(results.map((r) => r.status)).toEqual(['done', 'done', 'refused', 'done'])
    expect(landed(w)).toEqual([ALPHA_FOLDER, `${BRAVO_FOLDER}.sng`, CHARLIE_FOLDER])
    expect(existsSync(join(w.outer, 'escaped.txt'))).toBe(false)
  })

  it('imports the same thing once when it is named twice in one drop', async () => {
    const w = world()
    const source = writeChartFolder(join(w.drop, 'a'), ALPHA)
    const results = await w.run([source, source])
    expect(results).toHaveLength(1)
    expect(landed(w)).toEqual([ALPHA_FOLDER])
  })

  it.each([
    ['pack.7z', make7z],
    ['pack.rar', makeRar]
  ])('lands every chart in %s, the same charts byte for byte', async (name, make) => {
    const w = world()
    const source = join(w.drop, name)
    const entries = [...chartZipEntries('One', ALPHA), ...chartZipEntries('Two', BRAVO)]
    writeFileSync(source, make(entries.map(({ name, data }) => ({ name: String(name), data }))))
    const [result] = await w.run([source])
    expect(result).toMatchObject({ status: 'done' })
    expect(codes(result)).toEqual(['imported', 'imported'])
    expect(readdirSync(w.library)).toEqual(expect.arrayContaining([ALPHA_FOLDER, BRAVO_FOLDER]))
    for (const { name, data } of chartZipEntries('', ALPHA)) {
      expect(readFileSync(join(w.library, ALPHA_FOLDER, String(name)))).toEqual(Buffer.from(data!))
    }
  })
})

/**
 * Hostile archives, through the whole import and not only the extractor.
 *
 * zip.test.ts proves the extractor refuses each of these. These prove what the user is left
 * with: a refusal that says why, a library exactly as it was, an empty catalog, no staging, and
 * nothing anywhere outside the library folder.
 */
describe('importing a hostile archive', () => {
  async function expectRefused(bytes: Buffer, saying: RegExp, w = world()): Promise<World> {
    const zip = join(w.drop, 'hostile.zip')
    writeFileSync(zip, bytes)
    const [result] = await w.run([zip])
    expect(result.status).toBe('refused')
    expect(result.message).toMatch(saying)
    expect(result.charts).toEqual([])
    expectNothingLanded(w)
    return w
  }

  it('refuses an archive with a traversal entry, valid chart beside it or not', async () => {
    const w = await expectRefused(
      makeZip([
        ...chartZipEntries('Good', ALPHA),
        { name: '../../escaped.txt', data: text('outside') }
      ]),
      /points outside the archive/
    )
    expect(existsSync(join(w.outer, 'escaped.txt'))).toBe(false)
    expect(existsSync(join(w.outer, '..', 'escaped.txt'))).toBe(false)
  })

  it('refuses an archive with an absolute path, and the path is not written', async () => {
    const w = world()
    const target = join(w.outer, 'escaped-absolute.txt')
    await expectRefused(
      makeZip([...chartZipEntries('Good', ALPHA), { name: target, data: text('outside') }]),
      /absolute path/,
      w
    )
    expect(existsSync(target)).toBe(false)
  })

  it('refuses an archive with a symlink in it', async () => {
    const w = world()
    await expectRefused(
      makeZip([
        ...chartZipEntries('Good', ALPHA),
        { name: 'Good/out', data: text(w.outer), mode: 0o120777, method: 'store' },
        { name: 'Good/out/escaped.txt', data: text('outside') }
      ]),
      /holds a link/,
      w
    )
    expect(existsSync(join(w.outer, 'escaped.txt'))).toBe(false)
  })

  it('refuses an archive that unpacks past the ceiling', async () => {
    const w = world({ limits: { maxTotalBytes: 1024 * 1024 } })
    await expectRefused(
      makeZip([
        ...chartZipEntries('Good', ALPHA),
        { name: 'Good/video.webm', data: new Uint8Array(3 * 1024 * 1024) }
      ]),
      /unpacks to more than 1 MB/,
      w
    )
  })

  it('refuses an archive that lies about its size, and removes what it had unpacked', async () => {
    const w = world({ limits: { maxTotalBytes: 1024 * 1024 } })
    await expectRefused(
      makeZip([
        ...chartZipEntries('Good', ALPHA),
        { name: 'Good/bomb.bin', data: new Uint8Array(4 * 1024 * 1024), declaredSize: 10 }
      ]),
      /unpacks to more than the 10 bytes it declares/,
      w
    )
  })

  it('refuses an archive with more entries than the ceiling', async () => {
    const w = world({ limits: { maxEntries: 20 } })
    await expectRefused(
      makeZip(Array.from({ length: 21 }, (_, i) => ({ name: `f${i}.txt` }))),
      /holds more than 20 entries/,
      w
    )
  })

  it('refuses two entries that would land on one file', async () => {
    await expectRefused(
      makeZip([
        ...chartZipEntries('Good', ALPHA),
        { name: 'Good/NOTES.CHART', data: text(notesChart(3)) }
      ]),
      /differ only by capital letters/
    )
  })

  it('refuses when the disk has no room for what the archive declares', async () => {
    const w = world({ freeBytes: () => 1000, limits: { reserveBytes: 0 } })
    await expectRefused(packZip({ Good: ALPHA }), /not enough free space/, w)
  })
})

describe('importing something with no chart in it', () => {
  it('says so for a zip, and leaves nothing behind', async () => {
    const w = world()
    const zip = join(w.drop, 'holiday-photos.zip')
    writeFileSync(
      zip,
      makeZip([
        { name: 'photos/beach.jpg', data: new Uint8Array(4000) },
        { name: 'photos/notes.txt', data: text('not a chart') }
      ])
    )
    const [result] = await w.run([zip])
    expect(result.status).toBe('refused')
    expect(result.message).toMatch(/^No chart was found in it\./)
    expectNothingLanded(w)
  })

  it('says so for a folder, an empty folder included', async () => {
    const w = world()
    const documents = writeTree(join(w.drop, 'documents'), { 'a/b/letter.txt': 'dear' })
    const empty = join(w.drop, 'empty')
    mkdirSync(empty)
    const results = await w.run([documents, empty])
    expect(results.map((r) => r.status)).toEqual(['refused', 'refused'])
    expect(results[0].message).toMatch(/^No chart was found in it\./)
    expectNothingLanded(w)
  })

  it('refuses a folder that has a song.ini and no notes', async () => {
    const w = world()
    const source = writeTree(join(w.drop, 'half'), {
      'song.ini': '[song]\nname = Half\nartist = A\ncharter = C\n',
      'song.ogg': 'x'
    })
    const [result] = await w.run([source])
    expect(result.status).toBe('done')
    expect(codes(result)).toEqual(['no-notes'])
    expect(result.charts[0].outcome).toBe('refused')
    expect(result.charts[0].message).toBe(
      'Refused: There is no notes.chart or notes.mid in it that Clone Hero can read.'
    )
    expectNothingLanded(w)
  })

  it('refuses a notes file that is not a chart', async () => {
    const w = world()
    const source = writeTree(join(w.drop, 'garbage'), {
      'song.ini': '[song]\nname = Garbage\nartist = A\ncharter = C\n',
      'notes.chart': 'this is not a chart file at all',
      'song.ogg': 'x'
    })
    const [result] = await w.run([source])
    expect(codes(result)).toEqual(['no-notes'])
    expectNothingLanded(w)
  })

  it('refuses a .sng that is not one, without hanging', async () => {
    const w = world()
    const source = join(w.drop, 'renamed.sng')
    writeFileSync(source, 'this was a text file a moment ago')
    const [result] = await w.run([source])
    expect(result.status).toBe('done')
    expect(result.charts[0].outcome).toBe('refused')
    expectNothingLanded(w)
  })

  it('says which formats it takes, and when a file is not what it is called', async () => {
    const w = world()
    const names = ['pack.7z', 'pack.RAR', 'song.mp3']
    const paths = names.map((name) => join(w.drop, name))
    for (const path of paths) writeFileSync(path, 'x')
    const results = await w.run(paths)
    expect(results.map((r) => r.status)).toEqual(['refused', 'refused', 'refused'])
    expect(results[0].message).toBe('It is not a .7z or .rar archive.')
    expect(results[1].message).toBe('It is not a .7z or .rar archive.')
    expect(results[2].message).toBe(
      'Encore imports a chart folder, or a .sng, .zip, .7z or .rar file, and this is none of those.'
    )
    expectNothingLanded(w)
  })
})

describe('importing a chart the library already has', () => {
  it('skips the same chart, says where the copy it has is, and touches nothing', async () => {
    const w = world()
    const have = await install(w, 'Already Here', ALPHA)
    const before = everything(w.library)

    const [result] = await w.run([writeChartFolder(join(w.drop, 'again'), ALPHA)])

    expect(codes(result)).toEqual(['already-present'])
    expect(result.charts[0].outcome).toBe('skipped')
    expect(result.charts[0].path).toBe(have)
    expect(result.charts[0].message).toBe(
      'Already in your library. The copy you have is the same chart, note for note.'
    )
    expect(everything(w.library).filter((l) => !l.includes(ENCORE_TMP_DIR))).toEqual(before)
    expect(rowCount(w.db)).toBe(1)
  })

  it('skips the same chart arriving in another shape', async () => {
    const w = world()
    await install(w, 'Already Here', ALPHA)
    const sng = join(w.drop, 'again.sng')
    writeFileSync(sng, chartSng(ALPHA))
    const zip = join(w.drop, 'again.zip')
    writeFileSync(zip, packZip({ Again: ALPHA }))

    const results = await w.run([sng, zip])

    expect(results.map(codes)).toEqual([['already-present'], ['already-present']])
    expect(landed(w)).toEqual(['Already Here'])
  })

  it('skips the same notes under a different title, and names the chart it matched', async () => {
    const w = world()
    await install(w, 'Already Here', ALPHA)
    const retitled = writeTree(join(w.drop, 'retitled'), {
      ...chartFiles(ALPHA),
      'song.ini':
        '[song]\nname = Alpha (Remastered)\nartist = First Band\ncharter = Ann\ndiff_guitar = 3\n'
    })
    const [result] = await w.run([retitled])
    expect(codes(result)).toEqual(['already-present'])
    expect(result.charts[0].message).toBe(
      'Already in your library as "First Band - Alpha". The notes are the same, so Clone Hero would treat the two as one chart.'
    )
    expect(landed(w)).toEqual(['Already Here'])
  })

  it('skips a different version by default, and says it cannot tell which is newer', async () => {
    const w = world()
    const have = await install(w, ALPHA_FOLDER, ALPHA)
    const before = readFileSync(join(have, 'notes.chart'), 'utf8')

    const [result] = await w.run([writeChartFolder(join(w.drop, 'v2'), { ...ALPHA, version: 2 })])

    expect(codes(result)).toEqual(['different-version'])
    expect(result.charts[0].outcome).toBe('skipped')
    expect(result.charts[0].path).toBe(have)
    expect(result.charts[0].message).toMatch(/cannot tell which of the two is newer/)
    expect(landed(w)).toEqual([ALPHA_FOLDER])
    // The one already there is exactly as it was.
    expect(readFileSync(join(have, 'notes.chart'), 'utf8')).toBe(before)
  })

  it('lands a different version beside the old one when asked to keep both', async () => {
    const w = world()
    const have = await install(w, ALPHA_FOLDER, ALPHA)
    const source = writeChartFolder(join(w.drop, 'v2'), { ...ALPHA, version: 2 })
    const [skipped] = await w.run([source])

    expect(w.importer.keepBoth(skipped.id)).toBe(true)
    await w.importer.idle()
    const sources = w.importer.list().sources

    // One answer per dropped item: the skip was replaced by the import.
    expect(sources).toHaveLength(1)
    expect(codes(sources[0])).toEqual(['imported-second-copy'])
    expect(sources[0].charts[0].message).toBe(
      `Imported as "${ALPHA_FOLDER} (2)", beside the version you already had.`
    )
    expect(landed(w)).toEqual([ALPHA_FOLDER, `${ALPHA_FOLDER} (2)`])
    expect(readFileSync(join(have, 'notes.chart'), 'utf8')).toBe(notesChart(0))
    expect(readFileSync(join(w.library, `${ALPHA_FOLDER} (2)`, 'notes.chart'), 'utf8')).toBe(
      notesChart(2)
    )
    expect(rowCount(w.db)).toBe(2)
  })

  it('offers to keep both only for a source that was skipped as a different version', async () => {
    const w = world()
    await install(w, ALPHA_FOLDER, ALPHA)
    const [same] = await w.run([writeChartFolder(join(w.drop, 'same'), ALPHA)])
    expect(w.importer.keepBoth(same.id)).toBe(false)
    expect(w.importer.keepBoth(99_999)).toBe(false)
    expect(landed(w)).toEqual([ALPHA_FOLDER])
  })

  it('never lands on a folder name something else holds, catalogued or not', async () => {
    const w = world()
    // On disk under the very name the template will produce, and unknown to the catalog.
    const squatter = writeTree(join(w.library, ALPHA_FOLDER), { 'keep.txt': 'mine' })

    const [result] = await w.run([writeChartFolder(join(w.drop, 'a'), ALPHA)])

    expect(codes(result)).toEqual(['imported-renamed'])
    expect(result.charts[0].message).toBe(
      `Imported as "${ALPHA_FOLDER} (2)", because a different chart already uses the name "${ALPHA_FOLDER}".`
    )
    expect(readdirSync(squatter)).toEqual(['keep.txt'])
    expect(readFileSync(join(squatter, 'keep.txt'), 'utf8')).toBe('mine')
    expect(landed(w)).toEqual([ALPHA_FOLDER, `${ALPHA_FOLDER} (2)`])
  })

  it('gives two different charts that resolve to one name a name each', async () => {
    // A template of the title alone: two songs called the same thing by different artists.
    const w = world({ template: '{name}' })
    const results = await w.run([
      writeChartFolder(join(w.drop, 'a'), { name: 'Intro', artist: 'One', charter: 'X' }),
      writeChartFolder(join(w.drop, 'b'), {
        name: 'Intro',
        artist: 'Two',
        charter: 'Y',
        version: 1
      })
    ])
    expect(results.map(codes)).toEqual([['imported'], ['imported-renamed']])
    expect(landed(w)).toEqual(['Intro', 'Intro (2)'])
  })

  it('stays off a name a download in flight is about to take', async () => {
    const w = world({ reservedNames: () => [ALPHA_FOLDER.toUpperCase()] })
    const [result] = await w.run([writeChartFolder(join(w.drop, 'a'), ALPHA)])
    expect(codes(result)).toEqual(['imported-renamed'])
    expect(landed(w)).toEqual([`${ALPHA_FOLDER} (2)`])
  })

  it('leaves out the second copy of a chart that is in one drop twice', async () => {
    const w = world()
    const pack = join(w.drop, 'pack')
    writeChartFolder(join(pack, 'first'), ALPHA)
    writeChartFolder(join(pack, 'second'), ALPHA)
    const [result] = await w.run([pack])
    // The skip is recorded while staging and the import when it lands, so the skip comes first.
    expect(codes(result)).toEqual(['repeated-in-import', 'imported'])
    expect(result.charts[0].message).toBe(
      'The same chart appears earlier in this import, so this copy was left out.'
    )
    expect(landed(w)).toEqual([ALPHA_FOLDER])
    expect(rowCount(w.db)).toBe(1)
  })

  it('imports a chart whose only copy in the catalog has left the disk', async () => {
    const w = world()
    const gone = await install(w, 'Gone', ALPHA)
    cpSync(gone, join(w.drop, 'kept-elsewhere'), { recursive: true })
    // Deleted in a file manager; the catalog has not been told.
    rmSync(gone, { recursive: true })

    const [result] = await w.run([join(w.drop, 'kept-elsewhere')])
    expect(codes(result)).toEqual(['imported'])
    expect(landed(w)).toEqual([ALPHA_FOLDER])
  })

  it('refuses something that is already inside the library folder', async () => {
    const w = world()
    const have = await install(w, 'Already Here', ALPHA)
    const [result] = await w.run([have])
    expect(result.status).toBe('refused')
    expect(result.message).toMatch(/^It is already inside your library folder\./)
    expect(landed(w)).toEqual(['Already Here'])
  })
})

describe('what an import refuses to read', () => {
  it('refuses a path that is not absolute, or is not there', async () => {
    const w = world()
    const results = await w.run(['relative/path', join(w.drop, 'never-existed')])
    expect(results.map((r) => r.status)).toEqual(['refused', 'refused'])
    expect(results[0].message).toBe('It is not something on this computer.')
    expect(results[1].message).toBe('It is not there any more.')
    expectNothingLanded(w)
  })

  it('refuses a chart that holds a link, and copies nothing through it', async () => {
    const w = world()
    const secret = join(w.drop, 'secret.txt')
    writeFileSync(secret, 'not part of any chart')
    const source = writeChartFolder(join(w.drop, 'linked'), ALPHA)
    symlinkSync(secret, join(source, 'album.png'))

    const [result] = await w.run([source])

    expect(codes(result)).toEqual(['has-link'])
    expect(result.charts[0].message).toMatch(/contains a link to somewhere else \("album\.png"\)/)
    expectNothingLanded(w)
  })

  it('does not follow a linked folder to find charts in it', async () => {
    const w = world()
    const elsewhere = writeChartFolder(join(w.drop, 'elsewhere/real'), BRAVO)
    const pack = join(w.drop, 'pack')
    writeChartFolder(join(pack, 'one'), ALPHA)
    symlinkSync(elsewhere, join(pack, 'two'))

    const [result] = await w.run([pack])

    expect(codes(result)).toEqual(['imported'])
    expect(landed(w)).toEqual([ALPHA_FOLDER])
  })

  it('follows the dropped item itself when that is a link, since it is what was pointed at', async () => {
    const w = world()
    const real = writeChartFolder(join(w.drop, 'real'), ALPHA)
    const link = join(w.drop, 'shortcut')
    symlinkSync(real, link)
    const [result] = await w.run([link])
    expect(codes(result)).toEqual(['imported'])
  })

  it('refuses a chart larger than the ceiling, and one the disk has no room for', async () => {
    const small = world({ limits: { maxTotalBytes: 1000 } })
    const [tooLarge] = await small.run([writeChartFolder(join(small.drop, 'a'), ALPHA)])
    expect(codes(tooLarge)).toEqual(['too-large'])
    expectNothingLanded(small)

    const full = world({ freeBytes: () => 100, limits: { reserveBytes: 0 } })
    const [noSpace] = await full.run([writeChartFolder(join(full.drop, 'a'), ALPHA)])
    expect(codes(noSpace)).toEqual(['no-space'])
    expectNothingLanded(full)
  })

  it('gives up on a folder with more folders in it than it will search', async () => {
    const w = world({ limits: { maxDirectories: 5 } })
    const big = join(w.drop, 'home')
    for (let i = 0; i < 10; i++) mkdirSync(join(big, `d${i}`), { recursive: true })
    const [result] = await w.run([big])
    expect(result.status).toBe('refused')
    expect(result.message).toMatch(/more than 5 folders/)
  })

  it('searches around the library when the dropped folder contains it', async () => {
    const w = world()
    await install(w, 'Already Here', ALPHA)
    writeChartFolder(join(w.outer, 'beside the library'), BRAVO)
    const [result] = await w.run([w.outer])
    // The chart in the library is not found and reported as a duplicate of itself.
    expect(codes(result)).toEqual(['imported'])
    expect(landed(w)).toEqual(['Already Here', BRAVO_FOLDER])
  })
})

describe('when there is nowhere to import to', () => {
  it('says to add a library folder when none is set up', async () => {
    const w = world({
      settings: () => ({ libraryFolders: [], downloadFormat: 'sng', chartFolderName: TEMPLATE })
    })
    const [result] = await w.run([writeChartFolder(join(w.drop, 'a'), ALPHA)])
    expect(result.status).toBe('refused')
    expect(result.message).toBe(
      'There is no library folder to import into. Add one in Settings first.'
    )
  })

  it('does not create a library folder that is missing', async () => {
    const missing = join(tmpDir('import-unmounted'), 'not-mounted')
    const w = world({
      settings: () => ({
        libraryFolders: [{ path: missing, isDefault: true }],
        downloadFormat: 'sng',
        chartFolderName: TEMPLATE
      })
    })
    const [result] = await w.run([writeChartFolder(join(w.drop, 'a'), ALPHA)])
    expect(result.status).toBe('refused')
    expect(result.message).toMatch(/^The library folder is not there/)
    // A drive that is not plugged in must not get a folder made where it mounts.
    expect(existsSync(missing)).toBe(false)
  })

  it('refuses a library folder that turns out to be a file', async () => {
    const notAFolder = join(tmpDir('import-file-lib'), 'library')
    writeFileSync(notAFolder, 'a file where the folder should be')
    const w = world({
      settings: () => ({
        libraryFolders: [{ path: notAFolder, isDefault: true }],
        downloadFormat: 'sng',
        chartFolderName: TEMPLATE
      })
    })
    const [result] = await w.run([writeChartFolder(join(w.drop, 'a'), ALPHA)])
    expect(result.status).toBe('refused')
    expect(result.message).toMatch(/^The library folder is not there/)
  })

  it('uses the default folder when there are several', async () => {
    const other = tmpDir('import-other-lib')
    const w = world()
    const importer = new ChartImporter({
      db: w.db,
      archiveWorker,
      settings: () => ({
        libraryFolders: [
          { path: other, isDefault: false },
          { path: w.library, isDefault: true }
        ],
        downloadFormat: 'sng',
        chartFolderName: TEMPLATE
      }),
      art: { dir: tmpDir('art'), encode: (d) => d },
      onUpdate: () => {}
    })
    importer.add([writeChartFolder(join(w.drop, 'a'), ALPHA)])
    await importer.idle()
    expect(landed(w)).toEqual([ALPHA_FOLDER])
    expect(readdirSync(other)).toEqual([])
  })
})

describe('an import that is interrupted', () => {
  it('lands nothing when it is canceled while charts are still being staged', async () => {
    let staged = 0
    const w: World = world({
      // Fires once per chart, after it was inspected and before it is copied.
      beforeCopy: () => {
        if (++staged === 2) w.importer.cancel()
      }
    })
    const pack = join(w.drop, 'pack')
    writeChartFolder(join(pack, 'a'), ALPHA)
    writeChartFolder(join(pack, 'b'), BRAVO)
    writeChartFolder(join(pack, 'c'), CHARLIE)

    const [result] = await w.run([pack])

    expect(result.status).toBe('canceled')
    expect(result.message).toBe('Canceled. Nothing from it was imported.')
    expect(result.charts).toEqual([])
    expectNothingLanded(w)
  })

  it('keeps what had landed when it is canceled while charts are being placed', async () => {
    const w: World = world({
      index: async (db, chart, art) => {
        await scanChart(db, chart, art)
        w.importer.cancel()
      }
    })
    const pack = join(w.drop, 'pack')
    writeChartFolder(join(pack, 'a'), ALPHA)
    writeChartFolder(join(pack, 'b'), BRAVO)
    writeChartFolder(join(pack, 'c'), CHARLIE)

    const [result] = await w.run([pack])

    expect(result.status).toBe('canceled')
    expect(result.message).toBe(
      'Canceled. 1 chart had already been imported and is in your library.'
    )
    // The one that landed is whole and catalogued; the other two never left staging.
    expect(landed(w)).toEqual([ALPHA_FOLDER])
    expect(codes(result)).toEqual(['imported'])
    expect(rowCount(w.db)).toBe(1)
    expect(stagingLeft(w)).toEqual([])
  })

  it('cancels what was queued behind the running import as well', async () => {
    const w: World = world({ beforeCopy: () => w.importer.cancel() })
    w.importer.add([writeChartFolder(join(w.drop, 'a'), ALPHA)])
    w.importer.add([writeChartFolder(join(w.drop, 'b'), BRAVO)])
    await w.importer.idle()
    expect(w.importer.list().sources.map((s) => s.status)).toEqual(['canceled', 'canceled'])
    expect(w.importer.list().busy).toBe(false)
    expectNothingLanded(w)
  })

  it('leaves a canceled zip with nothing unpacked anywhere', async () => {
    let canceled = false
    const w: World = world({
      onUpdate: (snapshot) => {
        if (!canceled && snapshot.sources.some((s) => s.phase === 'unpacking')) {
          canceled = true
          w.importer.cancel()
        }
      }
    })
    const zip = join(w.drop, 'big.zip')
    writeFileSync(
      zip,
      makeZip([
        ...chartZipEntries('Good', ALPHA),
        ...Array.from({ length: 200 }, (_, i) => ({
          name: `Good/extra${i}.bin`,
          data: new Uint8Array(20_000).fill(i)
        }))
      ])
    )
    const [result] = await w.run([zip])
    expect(result.status).toBe('canceled')
    expectNothingLanded(w)
  })

  /**
   * A crash cannot be staged in a test, so this takes the two halves separately and joins them
   * on the one thing they share, which is the name of the staging directory.
   *
   * First half: what staging really looks like mid-import is copied aside, from inside a
   * running import, so the leftover is a real one and not a guess at its name. Second half:
   * the sweep that runs at every start is pointed at it. If staging ever moved, or took a name
   * the sweep keeps, the copy would survive and this would fail.
   */
  it('leaves a crash nothing the startup sweep does not remove', async () => {
    let leftover = ''
    const w: World = world({
      index: async (db, chart, art) => {
        const tmp = join(w.library, ENCORE_TMP_DIR)
        const [staging] = readdirSync(tmp)
        expect(staging).toMatch(/^import-/)
        leftover = join(tmp, 'import-crashed')
        cpSync(join(tmp, staging), leftover, { recursive: true })
        await scanChart(db, chart, art)
      }
    })
    const pack = join(w.drop, 'pack')
    writeChartFolder(join(pack, 'a'), ALPHA)
    writeChartFolder(join(pack, 'b'), BRAVO)
    await w.run([pack])

    // What a killed process leaves: a staging directory with a chart still in it.
    expect(readdirSync(leftover).length).toBeGreaterThan(0)
    const resumable = join(w.library, ENCORE_TMP_DIR, `${'a'.repeat(32)}.part`)
    writeFileSync(resumable, 'half a download')

    sweepTmpDir(join(w.library, ENCORE_TMP_DIR))

    expect(existsSync(leftover)).toBe(false)
    // The sweep still keeps what it exists to keep.
    expect(existsSync(resumable)).toBe(true)
    // And the scanner never saw the leftover as a chart while it was there.
    expect(landed(w)).toEqual([ALPHA_FOLDER, BRAVO_FOLDER])
  })

  it('reports an import whose catalog write failed as imported, and says a scan will find it', async () => {
    const w = world({
      index: async () => {
        throw new Error('database is locked')
      }
    })
    const [result] = await w.run([writeChartFolder(join(w.drop, 'a'), ALPHA)])
    expect(codes(result)).toEqual(['imported'])
    expect(result.charts[0].message).toBe(
      'Imported. Encore could not read it back into the catalog; a library scan will.'
    )
    expect(landed(w)).toEqual([ALPHA_FOLDER])
  })
})

describe('what the renderer is told', () => {
  it('ends on a snapshot that is not busy and carries every result', async () => {
    const w = world()
    await w.run([writeChartFolder(join(w.drop, 'a'), ALPHA)])
    const last = w.updates.at(-1)
    expect(last?.busy).toBe(false)
    expect(last?.sources.map((s) => s.status)).toEqual(['done'])
    expect(last?.sources[0].charts).toHaveLength(1)
    // It was busy at some point on the way.
    expect(w.updates.some((snapshot) => snapshot.busy)).toBe(true)
  })

  it('never sends the path of what was dropped, only its name', async () => {
    const w = world()
    const source = writeChartFolder(join(w.drop, 'a folder name'), ALPHA)
    await w.run([source])
    for (const snapshot of w.updates) {
      expect(JSON.stringify(snapshot)).not.toContain(w.drop)
      expect(snapshot.sources[0].name).toBe('a folder name')
    }
  })

  it('forgets finished sources when asked, and only those', async () => {
    const w = world()
    await w.run([writeChartFolder(join(w.drop, 'a'), ALPHA)])
    w.importer.clearFinished()
    expect(w.importer.list()).toEqual({ sources: [], busy: false })
  })
})

/**
 * The library watcher rescans the whole library two seconds after the last change it sees. An
 * import lands its charts in one burst for that reason, and this counts what the watcher makes
 * of it: a real chokidar watcher on the real library folder, a pack and an archive imported
 * together.
 */
describe('an import and the library watcher', () => {
  it('causes one rescan for a whole drop, and that rescan rewrites no row', async () => {
    const w = world()
    let changes = 0
    const watcher = new LibraryWatcher({ debounceMs: 1000, onChange: () => changes++ })
    await watcher.start([w.library])
    try {
      const pack = join(w.drop, 'pack')
      for (let i = 0; i < 8; i++) {
        writeChartFolder(join(pack, `c${i}`), {
          name: `Song ${i}`,
          artist: 'Band',
          charter: 'X',
          version: i + 20
        })
      }
      const zip = join(w.drop, 'more.zip')
      writeFileSync(zip, packZip({ A: ALPHA, B: BRAVO, C: CHARLIE }))

      w.importer.add([pack, zip])
      // Staging goes on inside .encore-tmp, which the watcher ignores: nothing fires for it.
      await w.importer.idle()
      for (const source of w.importer.list().sources) {
        for (const chart of source.charts) expect(chart.code).toBe('imported')
      }
      // Well past the debounce, so a second event would have had time to arrive.
      await new Promise((resolve) => setTimeout(resolve, 2500))
      expect(changes).toBe(1)

      // The rescan that one event causes finds every chart already indexed and current.
      const stamps = (): unknown[] =>
        w.db.prepare('SELECT path, modifiedTime FROM charts ORDER BY path').all()
      const before = stamps()
      expect(before).toHaveLength(11)
      const summary = await scanLibrary(w.db, [w.library], () => {}, {
        dir: tmpDir('art'),
        encode: (d) => d
      })
      expect(summary).toEqual({ found: 11, failed: 0, failedCharts: [] })
      expect(stamps()).toEqual(before)
    } finally {
      await watcher.stop()
    }
  })

  it('stages where neither the watcher nor the scanner looks', async () => {
    const seenByScanner: string[][] = []
    const w: World = world({
      index: async (db, chart, art) => {
        seenByScanner.push(findChartPaths(w.library).map((found) => found.path))
        await scanChart(db, chart, art)
      }
    })
    const pack = join(w.drop, 'pack')
    writeChartFolder(join(pack, 'a'), ALPHA)
    writeChartFolder(join(pack, 'b'), BRAVO)
    await w.run([pack])
    // The first chart has just landed and the second is still in staging, with a notes.chart
    // and a song.ini in it. A walk of the library finds the one that landed and nothing else.
    expect(seenByScanner[0]).toEqual([join(w.library, ALPHA_FOLDER)])
    expect(seenByScanner[1].sort()).toEqual([
      join(w.library, ALPHA_FOLDER),
      join(w.library, BRAVO_FOLDER)
    ])
  })
})

/**
 * MUTATION: the check on the copy, provoked on its own.
 *
 * A chart is inspected where it was dropped and again once copied, and only the second
 * inspection decides whether it lands. Nothing an ordinary import does makes the two differ,
 * so a test of ordinary imports passes with the second inspection deleted. This changes the
 * chart between the two, through the seam that exists for it: the copy is then a different
 * chart from the one that was checked, and the import has to notice.
 */
describe('MUTATION: the copy is what gets checked, not the original', () => {
  it('refuses a chart that changed between being checked and being copied', async () => {
    const w = world({
      beforeCopy: (path) => writeFileSync(join(path, 'notes.chart'), notesChart(5))
    })
    const [result] = await w.run([writeChartFolder(join(w.drop, 'shifty'), ALPHA)])
    expect(codes(result)).toEqual(['changed-while-copying'])
    expect(result.charts[0].outcome).toBe('refused')
    expectNothingLanded(w)
  })

  it('refuses a chart whose notes stopped being a chart before the copy', async () => {
    const w = world({
      beforeCopy: (path) => writeFileSync(join(path, 'notes.chart'), 'no longer a chart')
    })
    const [result] = await w.run([writeChartFolder(join(w.drop, 'shifty'), ALPHA)])
    expect(result.charts[0].outcome).toBe('refused')
    expectNothingLanded(w)
  })
})
