import { appendFileSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { makeSng } from '../../../test/helpers/make-sng'
import { createShippedCatalog } from '../../../test/helpers/schema-catalog'
import { tmpDir } from '../../../test/helpers/tmp'
import { isLibraryStorage } from '../../shared/library-stats'
import { ChartRecordSchema, type ChartRecord } from '../../shared/schemas'
import { openCatalog, type CatalogDb } from './db'
import { upsertChart, type ChartSizes } from './queries'
import { scanLibrary } from './scanner'
import { libraryStorage, measureChart, storedStorage, type UnmeasuredChart } from './storage'

const CHART =
  '[Song]\n{\n  Resolution = 192\n}\n[SyncTrack]\n{\n  0 = TS 4\n  0 = B 120000\n}\n[ExpertSingle]\n{\n  192 = N 0 0\n}\n'

const open = (): CatalogDb => openCatalog(join(tmpDir('storage'), 'catalog.db'))

const row = (path: string, fields: Partial<ChartRecord> = {}): ChartRecord =>
  ChartRecordSchema.parse({
    path,
    chartType: 'folder',
    name: path.split('/').pop(),
    folderHash: 'stamp-1',
    modifiedTime: 1,
    ...fields
  })

/** A real chart folder holding exactly these files, each of the size given. */
const makeFolder = (root: string, name: string, files: Record<string, number>): string => {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  for (const [file, bytes] of Object.entries(files))
    writeFileSync(join(dir, file), 'x'.repeat(bytes))
  return dir
}

const sizes = (db: CatalogDb, path: string): unknown =>
  db.prepare(`SELECT sizeBytes, videoBytes FROM charts WHERE path = ?`).get(path)

/** A stand-in for the disk that answers from a table and counts what it was asked. */
const fakeDisk = (
  known: Record<string, ChartSizes | null>
): { measure: (chart: UnmeasuredChart) => Promise<ChartSizes | null>; asked: string[] } => {
  const asked: string[] = []
  return {
    asked,
    measure: (chart) => {
      asked.push(chart.path)
      return Promise.resolve(known[chart.path] ?? null)
    }
  }
}

describe('the stored figure', () => {
  it('is zero charts and zero bytes for an empty catalog, in the shape the renderer checks', () => {
    const figure = storedStorage(open())
    expect(figure).toEqual({ chartCount: 0, measuredCharts: 0, totalBytes: 0, videoBytes: 0 })
    expect(isLibraryStorage(figure)).toBe(true)
  })

  it('adds up the sizes on the rows, and says how many rows had one', () => {
    const db = open()
    upsertChart(db, row('/lib/a'), { sizes: { sizeBytes: 1000, videoBytes: 600 } })
    upsertChart(db, row('/lib/b'), { sizes: { sizeBytes: 500, videoBytes: 0 } })
    upsertChart(db, row('/lib/c'))
    expect(storedStorage(db)).toEqual({
      chartCount: 3,
      measuredCharts: 2,
      totalBytes: 1500,
      videoBytes: 600
    })
  })
})

describe('asking how big the library is', () => {
  it('opens nothing when every chart already has a size', async () => {
    // The affordability claim. The figure is asked for at every launch, and what it must not
    // do then is touch the library: this is one SUM and no measurement at all.
    const db = open()
    upsertChart(db, row('/lib/a'), { sizes: { sizeBytes: 1000, videoBytes: 600 } })
    upsertChart(db, row('/lib/b'), { sizes: { sizeBytes: 500, videoBytes: 0 } })
    const disk = fakeDisk({})
    const prepare = vi.spyOn(db, 'prepare')
    expect(await libraryStorage(db, disk)).toEqual({
      chartCount: 2,
      measuredCharts: 2,
      totalBytes: 1500,
      videoBytes: 600
    })
    expect(disk.asked).toEqual([])
    // And one statement, not three: no second pass over the table looking for rows to measure
    // when the sum has already said there are none.
    expect(prepare).toHaveBeenCalledTimes(1)
    prepare.mockRestore()
  })

  it('measures the charts that have no size, stores what it found, and answers with all of it', async () => {
    const db = open()
    upsertChart(db, row('/lib/a'), { sizes: { sizeBytes: 1000, videoBytes: 600 } })
    upsertChart(db, row('/lib/b'))
    upsertChart(db, row('/lib/c'))
    const disk = fakeDisk({
      '/lib/b': { sizeBytes: 200, videoBytes: 50 },
      '/lib/c': { sizeBytes: 30, videoBytes: 0 }
    })
    expect(await libraryStorage(db, disk)).toEqual({
      chartCount: 3,
      measuredCharts: 3,
      totalBytes: 1230,
      videoBytes: 650
    })
    expect(disk.asked.sort()).toEqual(['/lib/b', '/lib/c'])
    expect(sizes(db, '/lib/b')).toEqual({ sizeBytes: 200, videoBytes: 50 })
  })

  it('measures each chart once: the second ask finds nothing left to do', async () => {
    const db = open()
    upsertChart(db, row('/lib/a'))
    const disk = fakeDisk({ '/lib/a': { sizeBytes: 200, videoBytes: 50 } })
    await libraryStorage(db, disk)
    await libraryStorage(db, disk)
    expect(disk.asked).toEqual(['/lib/a'])
  })

  it('stores a chart that is empty as zero bytes, which is a measurement and not a gap', async () => {
    const db = open()
    upsertChart(db, row('/lib/empty'))
    const disk = fakeDisk({ '/lib/empty': { sizeBytes: 0, videoBytes: 0 } })
    const figure = await libraryStorage(db, disk)
    expect(figure).toMatchObject({ measuredCharts: 1, totalBytes: 0 })
    await libraryStorage(db, disk)
    expect(disk.asked).toEqual(['/lib/empty'])
  })

  it('leaves a chart it cannot read out of the totals, says so, and tries again next time', async () => {
    // A library drive that is not mounted. Not zero bytes, and not an error: the answer covers
    // what could be read and counts what could not.
    const db = open()
    upsertChart(db, row('/lib/here'))
    upsertChart(db, row('/drive/away'))
    const known: Record<string, ChartSizes | null> = {
      '/lib/here': { sizeBytes: 700, videoBytes: 0 }
    }
    const disk = fakeDisk(known)
    expect(await libraryStorage(db, disk)).toEqual({
      chartCount: 2,
      measuredCharts: 1,
      totalBytes: 700,
      videoBytes: 0
    })
    expect(sizes(db, '/drive/away')).toEqual({ sizeBytes: null, videoBytes: null })

    known['/drive/away'] = { sizeBytes: 300, videoBytes: 100 }
    expect(await libraryStorage(db, disk)).toEqual({
      chartCount: 2,
      measuredCharts: 2,
      totalBytes: 1000,
      videoBytes: 100
    })
    // The readable chart was not measured a second time on the way.
    expect(disk.asked).toEqual(['/lib/here', '/drive/away', '/drive/away'])
  })

  it('runs one measuring pass for two screens asking at once', async () => {
    const db = open()
    upsertChart(db, row('/lib/a'))
    upsertChart(db, row('/lib/b'))
    const disk = fakeDisk({
      '/lib/a': { sizeBytes: 10, videoBytes: 0 },
      '/lib/b': { sizeBytes: 20, videoBytes: 0 }
    })
    const [first, second] = await Promise.all([libraryStorage(db, disk), libraryStorage(db, disk)])
    expect(first).toEqual(second)
    expect(first.totalBytes).toBe(30)
    expect(disk.asked).toHaveLength(2)
  })

  it('lets the rest of the process have a turn during a long pass', async () => {
    // A first ask over a large library must not hold the main process for its whole length.
    // Each fake measurement burns 5 ms, so twelve of them is several slices.
    const db = open()
    for (let i = 0; i < 12; i++) upsertChart(db, row(`/lib/${i}`))
    let turns = 0
    let finished = false
    const tick = (): void => {
      if (finished) return
      turns++
      setImmediate(tick)
    }
    setImmediate(tick)
    await libraryStorage(db, {
      measure: () => {
        const until = Date.now() + 5
        while (Date.now() < until);
        return Promise.resolve({ sizeBytes: 1, videoBytes: 0 })
      }
    })
    finished = true
    expect(turns).toBeGreaterThan(1)
  })
})

/**
 * A scan can run while a measuring pass does. Each of the two writes a size onto a row, and the
 * rule for which one stands is: the scan's, always, because the scan measured the files as they
 * are now and the pass may have measured them as they were.
 */
describe('a scan rewriting a row while it is being measured', () => {
  /** A disk whose measurement of `/lib/a` is interrupted by `during`, as a scan would. */
  const interrupted = (during: () => void): { measure: () => Promise<ChartSizes> } => ({
    measure: () => {
      during()
      return Promise.resolve({ sizeBytes: 111, videoBytes: 11 })
    }
  })

  it('keeps the size the scan wrote', async () => {
    const db = open()
    upsertChart(db, row('/lib/a'))
    const figure = await libraryStorage(
      db,
      interrupted(() =>
        upsertChart(db, row('/lib/a', { folderHash: 'stamp-2' }), {
          sizes: { sizeBytes: 999, videoBytes: 99 }
        })
      )
    )
    expect(sizes(db, '/lib/a')).toEqual({ sizeBytes: 999, videoBytes: 99 })
    expect(figure.totalBytes).toBe(999)
  })

  it('keeps the size the scan wrote even when the content stamp did not move', async () => {
    const db = open()
    upsertChart(db, row('/lib/a'))
    await libraryStorage(
      db,
      interrupted(() =>
        upsertChart(db, row('/lib/a'), { sizes: { sizeBytes: 999, videoBytes: 99 } })
      )
    )
    expect(sizes(db, '/lib/a')).toEqual({ sizeBytes: 999, videoBytes: 99 })
  })

  it('drops its own measurement when the chart changed under it and was left unmeasured', async () => {
    // The scan re-parsed the chart and had no size to write. The measurement in hand is of
    // files that have since changed, so it is not stored; the row stays unmeasured and the
    // next ask measures what is there now.
    const db = open()
    upsertChart(db, row('/lib/a'))
    const figure = await libraryStorage(
      db,
      interrupted(() => upsertChart(db, row('/lib/a', { folderHash: 'stamp-2' })))
    )
    expect(sizes(db, '/lib/a')).toEqual({ sizeBytes: null, videoBytes: null })
    expect(figure).toMatchObject({ chartCount: 1, measuredCharts: 0, totalBytes: 0 })
  })

  it('writes nothing for a chart the scan removed', async () => {
    const db = open()
    upsertChart(db, row('/lib/a'))
    const figure = await libraryStorage(
      db,
      interrupted(() => db.prepare(`DELETE FROM charts WHERE path = '/lib/a'`).run())
    )
    expect(figure).toEqual({ chartCount: 0, measuredCharts: 0, totalBytes: 0, videoBytes: 0 })
  })
})

describe('measuring one chart from disk', () => {
  it('measures a chart folder', async () => {
    const dir = makeFolder(tmpDir('measure-one'), 'Song', { 'notes.chart': 100, 'video.mp4': 900 })
    expect(await measureChart({ path: dir, chartType: 'folder' })).toEqual({
      sizeBytes: 1000,
      videoBytes: 900
    })
  })

  it('measures a .sng from its size and the file table in its header, reading no video', async () => {
    const video = new Uint8Array(200_000)
    const path = join(tmpDir('measure-sng'), 'song.sng')
    writeFileSync(
      path,
      makeSng([
        { fileName: 'notes.chart', data: new TextEncoder().encode(CHART) },
        { fileName: 'video.webm', data: video },
        { fileName: 'song.opus', data: new Uint8Array(5_000) }
      ])
    )
    expect(await measureChart({ path, chartType: 'sng' })).toEqual({
      sizeBytes: statSync(path).size,
      videoBytes: 200_000
    })
  })

  it('has no measurement for a chart that is not there, and does not throw', async () => {
    const missing = join(tmpDir('measure-gone'), 'gone')
    expect(await measureChart({ path: missing, chartType: 'folder' })).toBeNull()
    expect(await measureChart({ path: `${missing}.sng`, chartType: 'sng' })).toBeNull()
  })

  it('has no measurement for a .sng that is not an archive', async () => {
    const path = join(tmpDir('measure-bad'), 'broken.sng')
    writeFileSync(path, 'this is not an archive')
    expect(await measureChart({ path, chartType: 'sng' })).toBeNull()
  })
})

/**
 * The whole path, on a real folder tree: what a scan stores, what the figure reads, and what
 * happens when the files change with nobody telling Encore.
 */
describe('the figure against a real library', () => {
  const art = (): { dir: string; encode: (data: Uint8Array) => Uint8Array } => ({
    dir: tmpDir('art'),
    encode: (data) => data
  })

  const library = (): { root: string; folder: string; sng: string; expected: ChartSizes } => {
    const root = tmpDir('storage-lib')
    const folder = makeFolder(root, 'Folder Song', { 'song.ogg': 4000, 'video.mp4': 9000 })
    writeFileSync(join(folder, 'notes.chart'), CHART)
    writeFileSync(join(folder, 'song.ini'), '[song]\nname = Folder Song\nartist = A\ncharter = C\n')
    const sng = join(root, 'archive.sng')
    writeFileSync(
      sng,
      makeSng([
        {
          fileName: 'song.ini',
          data: new TextEncoder().encode('[song]\nname = Sng Song\nartist = A\ncharter = C\n')
        },
        { fileName: 'notes.chart', data: new TextEncoder().encode(CHART) },
        { fileName: 'video.webm', data: new Uint8Array(30_000) }
      ])
    )
    const folderBytes = 4000 + 9000 + CHART.length + statSync(join(folder, 'song.ini')).size
    return {
      root,
      folder,
      sng,
      expected: {
        sizeBytes: folderBytes + statSync(sng).size,
        videoBytes: 9000 + 30_000
      }
    }
  }

  it('is complete straight after a scan, with nothing left to measure', async () => {
    const { root, expected } = library()
    const db = open()
    await scanLibrary(db, [root], () => {}, art())
    const disk = fakeDisk({})
    expect(await libraryStorage(db, disk)).toEqual({
      chartCount: 2,
      measuredCharts: 2,
      totalBytes: expected.sizeBytes,
      videoBytes: expected.videoBytes
    })
    expect(disk.asked).toEqual([])
  })

  it('follows a file that changed outside Encore, at the next scan', async () => {
    const { root, folder, sng, expected } = library()
    const db = open()
    await scanLibrary(db, [root], () => {}, art())
    // Somebody swaps in a longer video and switches the old one off, by hand.
    renameSync(join(folder, 'video.mp4'), join(folder, 'video.mp4.disabled'))
    writeFileSync(join(folder, 'video.webm'), 'v'.repeat(50_000))
    appendFileSync(join(folder, 'song.ogg'), 'x'.repeat(1000))
    // Until a scan the catalog has not noticed, and says what it last knew.
    expect(storedStorage(db).totalBytes).toBe(expected.sizeBytes)
    await scanLibrary(db, [root], () => {}, art())
    expect(storedStorage(db)).toEqual({
      chartCount: 2,
      measuredCharts: 2,
      totalBytes: expected.sizeBytes + 50_000 + 1000,
      // The switched-off video still counts: it is still video on the disk.
      videoBytes: expected.videoBytes + 50_000
    })
    void sng
  })

  it('fills in a library that was scanned before sizes were stored, without a scan', async () => {
    // Every user on the day they upgrade: rows at the current scan version, no sizes, and
    // nothing that will start a scan on its own.
    const { root, folder, sng, expected } = library()
    const file = join(tmpDir('storage-legacy'), 'catalog.db')
    createShippedCatalog(file, 10, [
      { path: folder, chartType: 'folder', modifiedTime: 1, name: 'Folder Song' },
      { path: sng, chartType: 'sng', modifiedTime: 1, name: 'Sng Song' }
    ])
    const db = openCatalog(file)
    expect(storedStorage(db)).toMatchObject({ chartCount: 2, measuredCharts: 0 })
    const measure = vi.fn(measureChart)
    expect(await libraryStorage(db, { measure })).toEqual({
      chartCount: 2,
      measuredCharts: 2,
      totalBytes: expected.sizeBytes,
      videoBytes: expected.videoBytes
    })
    expect(measure).toHaveBeenCalledTimes(2)
    void root
  })
})
