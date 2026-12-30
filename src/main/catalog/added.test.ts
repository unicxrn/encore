import {
  cpSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { makeSng } from '../../../test/helpers/make-sng'
import { tmpDir } from '../../../test/helpers/tmp'
import { ChartRecordSchema, type ChartRecord } from '../../shared/schemas'
import { estimateAddedAt, pathCreatedAt } from './added'
import { openCatalog, type CatalogDb } from './db'
import { deleteChartByPath, getChartByPath, upsertChart } from './queries'
import { removeChart } from './remove-chart'
import { scanLibrary } from './scanner'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const FIXTURE = join(__dirname, '../../../test/fixtures/library/Test Artist - Test Song')

const DAY = 86_400_000
/** A fixed "today", and the days before it the cases below are set on. */
const NOW = Date.UTC(2026, 11, 29, 12)
const daysAgo = (days: number): number => NOW - days * DAY

const open = (): CatalogDb => openCatalog(join(tmpDir('added'), 'catalog.db'))

const chart = (path: string, fields: Partial<ChartRecord> = {}): ChartRecord =>
  ChartRecordSchema.parse({
    path,
    chartType: 'folder',
    name: 'YYZ',
    artist: 'Rush',
    charter: 'Ann',
    folderHash: 'h',
    modifiedTime: 1,
    ...fields
  })

/** Write a chart as a scan on the given day would, with no creation time to go on. */
const seen = (db: CatalogDb, record: ChartRecord, at: number): void =>
  upsertChart(db, record, { now: at, createdAt: () => null })

const added = (db: CatalogDb, path: string): number | null | undefined =>
  getChartByPath(db, path)?.addedAt

const entries = (db: CatalogDb): unknown[] =>
  db.prepare(`SELECT name, artist, charter, addedAt FROM chart_added ORDER BY name, charter`).all()

describe('pathCreatedAt', () => {
  it('dates a folder made a moment ago to a moment ago', () => {
    const before = Date.now()
    const dir = join(tmpDir('created'), 'chart')
    mkdirSync(dir)
    const at = pathCreatedAt(dir)
    // Two seconds of slack below, for a filesystem that keeps whole seconds.
    expect(at).toBeGreaterThanOrEqual(before - 2_000)
    expect(at).toBeLessThanOrEqual(Date.now())
  })

  it('is not moved by a file written into the folder later', async ({ skip }) => {
    // What separates this from the folder's modification time, which every asset Encore adds
    // moves: the date a chart ARRIVED must not change because it gained a cover.
    const dir = join(tmpDir('created'), 'chart')
    mkdirSync(dir)
    const first = pathCreatedAt(dir)
    await new Promise((resolve) => setTimeout(resolve, 30))
    writeFileSync(join(dir, 'album.png'), 'x')
    // A filesystem that keeps no birth time answers with the change time in its place, and the
    // write above has just moved that. There the property does not hold and is not claimed:
    // see `pathCreatedAt` on the fallback. Skipped out loud, not passed quietly.
    const { birthtimeMs, ctimeMs } = statSync(dir)
    if (birthtimeMs <= 0 || Math.floor(birthtimeMs) >= Math.floor(ctimeMs)) skip()
    expect(pathCreatedAt(dir)).toBe(first)
  })

  it('has nothing to say about a path that is not there, and does not throw', () => {
    expect(pathCreatedAt(join(tmpDir('created'), 'gone'))).toBeNull()
  })

  it('refuses a creation time later than the clock it is read against', () => {
    // A file from a machine whose clock ran ahead. Taken at face value it would be "added"
    // after every chart the user adds for as long as the clock was wrong by.
    const dir = join(tmpDir('created'), 'chart')
    mkdirSync(dir)
    expect(pathCreatedAt(dir, 1_000)).toBeNull()
  })
})

describe('estimateAddedAt', () => {
  it('takes the earlier of the two pieces of evidence', () => {
    expect(estimateAddedAt(daysAgo(30), daysAgo(400), NOW)).toBe(daysAgo(400))
    expect(estimateAddedAt(daysAgo(400), daysAgo(30), NOW)).toBe(daysAgo(400))
  })

  it('takes whichever one there is', () => {
    expect(estimateAddedAt(daysAgo(30), null, NOW)).toBe(daysAgo(30))
    expect(estimateAddedAt(null, daysAgo(30), NOW)).toBe(daysAgo(30))
  })

  it('answers now when neither is usable, and never with the unusable one', () => {
    expect(estimateAddedAt(null, null, NOW)).toBe(NOW)
    expect(estimateAddedAt(0, NOW + DAY, NOW)).toBe(NOW)
    expect(estimateAddedAt(-5, Number.NaN, NOW)).toBe(NOW)
  })
})

/**
 * The definition, one thing that happens to a chart at a time.
 *
 * Each case writes rows the way the scanner does, through `upsertChart`, on a day the test
 * names. catalog/added.ts states the rule; these are the cases it argues.
 */
describe('when a chart was added', () => {
  it('is the scan that first met it, when the disk has nothing earlier to say', () => {
    const db = open()
    seen(db, chart('/lib/yyz'), daysAgo(3))
    expect(added(db, '/lib/yyz')).toBe(daysAgo(3))
  })

  it('is the creation time of its path, when that is earlier than the scan that met it', () => {
    // Dropped into the library three weeks ago with Encore closed, scanned today.
    const db = open()
    upsertChart(db, chart('/lib/yyz'), { now: NOW, createdAt: () => daysAgo(21) })
    expect(added(db, '/lib/yyz')).toBe(daysAgo(21))
  })

  it('is never later than the scan that met it', () => {
    const db = open()
    upsertChart(db, chart('/lib/yyz'), { now: NOW, createdAt: () => NOW + DAY })
    expect(added(db, '/lib/yyz')).toBe(NOW)
  })

  it('is decided by the catalog: a date carried in on the record is ignored', () => {
    const db = open()
    seen(db, chart('/lib/yyz', { addedAt: 12345 }), daysAgo(3))
    expect(added(db, '/lib/yyz')).toBe(daysAgo(3))
  })

  it('survives a rescan', () => {
    const db = open()
    seen(db, chart('/lib/yyz'), daysAgo(300))
    seen(db, chart('/lib/yyz', { folderHash: 'changed', hasAlbumArt: true }), NOW)
    expect(added(db, '/lib/yyz')).toBe(daysAgo(300))
  })

  it('does not ask the disk about a chart it has already dated', () => {
    // The stat is for a chart Encore is meeting. A rescan is every write but the first, and
    // paying it there would put a stat per chart on every SCAN_VERSION bump.
    const db = open()
    seen(db, chart('/lib/yyz'), daysAgo(300))
    const createdAt = vi.fn(() => daysAgo(900))
    upsertChart(db, chart('/lib/yyz', { folderHash: 'changed' }), { now: NOW, createdAt })
    upsertChart(db, chart('/lib/moved/yyz'), { now: NOW, createdAt })
    expect(createdAt).not.toHaveBeenCalled()
    expect(added(db, '/lib/moved/yyz')).toBe(daysAgo(300))
  })

  it('survives a move, which the scanner sees as one row deleted and another written', () => {
    const db = open()
    seen(db, chart('/lib/yyz'), daysAgo(300))
    deleteChartByPath(db, '/lib/yyz')
    seen(db, chart('/lib/Rush/yyz'), NOW)
    expect(added(db, '/lib/Rush/yyz')).toBe(daysAgo(300))
  })

  it('survives a folder being replaced by a .sng', () => {
    const db = open()
    seen(db, chart('/lib/yyz'), daysAgo(300))
    deleteChartByPath(db, '/lib/yyz')
    seen(db, chart('/lib/yyz.sng', { chartType: 'sng' }), NOW)
    expect(added(db, '/lib/yyz.sng')).toBe(daysAgo(300))
  })

  it('survives a newer version being downloaded, old copy removed or not', () => {
    // Different bytes, so both chart identities moved; a different path; the same three names.
    // It is the chart the user already had, updated, and not a chart they just added.
    const db = open()
    seen(
      db,
      chart('/lib/yyz', { cloneHeroChecksum: 'a'.repeat(32), chartHash: 'v1' }),
      daysAgo(300)
    )
    seen(db, chart('/lib/yyz (1).sng', { cloneHeroChecksum: 'b'.repeat(32), chartHash: 'v2' }), NOW)
    expect(added(db, '/lib/yyz (1).sng')).toBe(daysAgo(300))
    deleteChartByPath(db, '/lib/yyz')
    seen(db, chart('/lib/yyz (1).sng', { cloneHeroChecksum: 'c'.repeat(32), chartHash: 'v3' }), NOW)
    expect(added(db, '/lib/yyz (1).sng')).toBe(daysAgo(300))
  })

  it('survives every row under a root being deleted and written back', () => {
    // A library drive that was not plugged in for one scan. scanLibrary deletes every row
    // under a root that walks to nothing, and the next scan writes them all back. With the
    // date on the row alone, that is the whole library added today.
    const db = open()
    const paths = ['/drive/a', '/drive/b', '/drive/c']
    paths.forEach((path, i) => seen(db, chart(path, { name: `Song ${i}` }), daysAgo(100 + i)))
    for (const path of paths) deleteChartByPath(db, path)
    paths.forEach((path, i) => seen(db, chart(path, { name: `Song ${i}` }), NOW))
    expect(paths.map((path) => added(db, path))).toEqual([daysAgo(100), daysAgo(101), daysAgo(102)])
  })

  it('is kept when the chart is removed through Encore and comes back later', async () => {
    // The choice catalog/added.ts owns up to: a chart trashed and downloaded again reads its
    // first date. Pinned so that changing it is a decision and not an accident.
    const db = open()
    seen(db, chart('/lib/yyz'), daysAgo(300))
    await removeChart(db, '/lib/yyz', [{ path: '/lib' }], {
      trash: async () => {},
      exists: () => true
    })
    expect(getChartByPath(db, '/lib/yyz')).toBeNull()
    seen(db, chart('/lib/yyz'), NOW)
    expect(added(db, '/lib/yyz')).toBe(daysAgo(300))
  })

  it('is one date for every copy of a chart', () => {
    const db = open()
    seen(db, chart('/lib/yyz'), daysAgo(300))
    seen(db, chart('/backup/yyz'), NOW)
    expect(added(db, '/backup/yyz')).toBe(daysAgo(300))
    expect(entries(db)).toHaveLength(1)
  })

  it('knows a chart by its readable names, whatever their capitals and markup', () => {
    const db = open()
    seen(db, chart('/lib/yyz', { charter: '<color=#8200f3>Ann</color>' }), daysAgo(300))
    deleteChartByPath(db, '/lib/yyz')
    seen(db, chart('/lib/again', { name: 'yyz', artist: 'RUSH', charter: 'ann' }), NOW)
    expect(added(db, '/lib/again')).toBe(daysAgo(300))
    expect(entries(db)).toEqual([
      { name: 'YYZ', artist: 'Rush', charter: 'Ann', addedAt: daysAgo(300) }
    ])
  })

  it('treats the same song by another charter as another chart', () => {
    const db = open()
    seen(db, chart('/lib/ann'), daysAgo(300))
    seen(db, chart('/lib/bo', { charter: 'Bo' }), NOW)
    expect(added(db, '/lib/bo')).toBe(NOW)
  })

  describe('across a metadata edit', () => {
    it('keeps its date when the names change at the same path', () => {
      const db = open()
      seen(db, chart('/lib/yyz', { artist: 'Rsuh' }), daysAgo(300))
      seen(db, chart('/lib/yyz', { artist: 'Rush', folderHash: 'edited' }), NOW)
      expect(added(db, '/lib/yyz')).toBe(daysAgo(300))
    })

    it('carries the date onto the new names, so a later move still finds it', () => {
      const db = open()
      seen(db, chart('/lib/yyz', { artist: 'Rsuh' }), daysAgo(300))
      seen(db, chart('/lib/yyz', { artist: 'Rush', folderHash: 'edited' }), daysAgo(10))
      deleteChartByPath(db, '/lib/yyz')
      seen(db, chart('/lib/Rush/yyz', { artist: 'Rush' }), NOW)
      expect(added(db, '/lib/Rush/yyz')).toBe(daysAgo(300))
    })

    it('takes the date of the chart it became, when the library already knew that one', () => {
      // The edit made this chart the same chart as another copy. One chart has one date, and
      // the one already entered is it, whichever way round the two dates are.
      const db = open()
      seen(db, chart('/lib/right', { artist: 'Rush' }), daysAgo(50))
      seen(db, chart('/lib/typo', { artist: 'Rsuh' }), daysAgo(300))
      seen(db, chart('/lib/typo', { artist: 'Rush', folderHash: 'edited' }), NOW)
      expect(added(db, '/lib/typo')).toBe(daysAgo(50))
      expect(added(db, '/lib/right')).toBe(daysAgo(50))
    })

    it('keeps the date when the title is cleared, and when it is typed back', () => {
      const db = open()
      seen(db, chart('/lib/yyz'), daysAgo(300))
      seen(db, chart('/lib/yyz', { name: null, folderHash: 'cleared' }), daysAgo(5))
      expect(added(db, '/lib/yyz')).toBe(daysAgo(300))
      seen(db, chart('/lib/yyz', { folderHash: 'restored' }), NOW)
      expect(added(db, '/lib/yyz')).toBe(daysAgo(300))
    })
  })

  describe('for a chart with no title', () => {
    const untitled = (path: string, fields: Partial<ChartRecord> = {}): ChartRecord =>
      chart(path, { name: null, artist: null, charter: null, ...fields })

    it('survives a rescan, on its row', () => {
      const db = open()
      seen(db, untitled('/lib/one'), daysAgo(300))
      seen(db, untitled('/lib/one', { folderHash: 'changed' }), NOW)
      expect(added(db, '/lib/one')).toBe(daysAgo(300))
    })

    it('is not shared with every other chart that has no title', () => {
      // The reason there is no entry for it: by its three names an untitled chart is every
      // untitled chart, and the second one would be dated by the first.
      const db = open()
      seen(db, untitled('/lib/one'), daysAgo(300))
      seen(db, untitled('/lib/two'), NOW)
      expect(added(db, '/lib/two')).toBe(NOW)
      expect(entries(db)).toEqual([])
    })

    it('is not shared between charts whose names are nothing but markup either', () => {
      const db = open()
      seen(db, untitled('/lib/one', { name: '<b></b>', artist: 'Rush' }), daysAgo(300))
      seen(db, untitled('/lib/two', { name: '<i></i>', artist: 'Rush' }), NOW)
      expect(added(db, '/lib/two')).toBe(NOW)
    })

    it('is worked out again after a move, from the creation time the move kept', () => {
      // What it gets wrong, stated: with no entry there is nothing for the new path to find.
      // A rename keeps the folder's creation time, so the usual answer is the same date back.
      const db = open()
      upsertChart(db, untitled('/lib/one'), { now: daysAgo(300), createdAt: () => daysAgo(300) })
      deleteChartByPath(db, '/lib/one')
      upsertChart(db, untitled('/lib/moved'), { now: NOW, createdAt: () => daysAgo(300) })
      expect(added(db, '/lib/moved')).toBe(daysAgo(300))
      upsertChart(db, untitled('/lib/copied'), { now: NOW, createdAt: () => null })
      expect(added(db, '/lib/copied')).toBe(NOW)
    })
  })

  it('enters nothing for a row that was never written', () => {
    // One transaction around the entry and the row. A date entered for a write that then
    // failed would be handed to the next chart of that name as if it had been seen.
    const db = open()
    const broken = { ...chart('/lib/yyz'), folderHash: null } as unknown as ChartRecord
    expect(() => seen(db, broken, daysAgo(3))).toThrow()
    expect(entries(db)).toEqual([])
    seen(db, chart('/lib/yyz'), NOW)
    expect(added(db, '/lib/yyz')).toBe(NOW)
  })
})

/**
 * The same claims through the real scanner and a real folder tree.
 *
 * The scanner takes no clock, so each case scans once, then rewrites the stored date to a year
 * ago as if that year had passed, and then does to the files what the case is about. A date
 * that survived reads a year ago; one that was worked out again reads today.
 */
describe('the added date through a real scan', () => {
  const art = (): { dir: string; encode: (data: Uint8Array) => Uint8Array } => ({
    dir: tmpDir('art'),
    encode: (data) => data
  })
  const YEAR_AGO = Date.now() - 365 * DAY

  const scan = (db: CatalogDb, root: string): Promise<unknown> =>
    scanLibrary(db, [root], () => {}, art())

  /** Let a year pass: move every stored date back, on the rows and on the entries. */
  const backdate = (db: CatalogDb): void => {
    db.prepare(`UPDATE charts SET addedAt = ?`).run(YEAR_AGO)
    db.prepare(`UPDATE chart_added SET addedAt = ?`).run(YEAR_AGO)
  }

  const library = (): { root: string; dir: string; db: CatalogDb } => {
    const root = tmpDir('addedscan')
    const dir = join(root, 'Song')
    cpSync(FIXTURE, dir, { recursive: true })
    return { root, dir, db: open() }
  }

  it('dates a chart it meets, at about now', async () => {
    const before = Date.now()
    const { root, dir, db } = library()
    await scan(db, root)
    const at = added(db, dir) as number
    expect(at).toBeGreaterThanOrEqual(before - 2_000)
    expect(at).toBeLessThanOrEqual(Date.now())
    expect(entries(db)).toEqual([
      { name: 'Test Song', artist: 'Test Artist', charter: 'Tester', addedAt: at }
    ])
  })

  it('survives a rescan that re-parses the chart', async () => {
    const { root, dir, db } = library()
    await scan(db, root)
    backdate(db)
    // An asset added outside Encore: the content stamp moves and the row is rewritten.
    writeFileSync(join(dir, 'album.png'), 'not really a png')
    const firstWrite = getChartByPath(db, dir)?.modifiedTime
    await new Promise((resolve) => setTimeout(resolve, 5))
    await scan(db, root)
    expect(getChartByPath(db, dir)?.modifiedTime).not.toBe(firstWrite)
    expect(added(db, dir)).toBe(YEAR_AGO)
  })

  it('survives the chart moving on disk', async () => {
    const { root, dir, db } = library()
    await scan(db, root)
    backdate(db)
    mkdirSync(join(root, 'Rock'))
    const moved = join(root, 'Rock', 'Song')
    renameSync(dir, moved)
    await scan(db, root)
    expect(getChartByPath(db, dir)).toBeNull()
    expect(added(db, moved)).toBe(YEAR_AGO)
  })

  it('survives the library root being unreadable for one scan', async () => {
    const { root, dir, db } = library()
    await scan(db, root)
    backdate(db)
    const away = `${root}-unplugged`
    renameSync(root, away)
    await scan(db, root)
    expect(getChartByPath(db, dir)).toBeNull()
    renameSync(away, root)
    await scan(db, root)
    expect(added(db, dir)).toBe(YEAR_AGO)
  })

  it('survives a newer version of the chart arriving as a different file', async () => {
    const { root, dir, db } = library()
    await scan(db, root)
    backdate(db)
    const firstChecksum = getChartByPath(db, dir)?.cloneHeroChecksum
    // The same three names in a .sng with different notes, and the old folder gone: what
    // downloading a charter's update and deleting the old copy leaves behind.
    const ini = readFileSync(join(dir, 'song.ini'))
    const notes = `${readFileSync(join(dir, 'notes.chart'), 'utf8')}\n[HardSingle]\n{\n  192 = N 1 0\n}\n`
    rmSync(dir, { recursive: true })
    const sng = join(root, 'Song v2.sng')
    writeFileSync(
      sng,
      makeSng([
        { fileName: 'song.ini', data: ini },
        { fileName: 'notes.chart', data: new TextEncoder().encode(notes) }
      ])
    )
    await scan(db, root)
    expect(getChartByPath(db, sng)?.cloneHeroChecksum).not.toBe(firstChecksum)
    expect(added(db, sng)).toBe(YEAR_AGO)
  })

  it('survives its title being edited in song.ini, and enters the new title', async () => {
    const { root, dir, db } = library()
    await scan(db, root)
    backdate(db)
    const ini = readFileSync(join(dir, 'song.ini'), 'utf8')
    writeFileSync(join(dir, 'song.ini'), ini.replace('name = Test Song', 'name = Test Song (Live)'))
    await scan(db, root)
    expect(getChartByPath(db, dir)?.name).toBe('Test Song (Live)')
    expect(added(db, dir)).toBe(YEAR_AGO)
    expect(entries(db)).toContainEqual({
      name: 'Test Song (Live)',
      artist: 'Test Artist',
      charter: 'Tester',
      addedAt: YEAR_AGO
    })
  })
})
