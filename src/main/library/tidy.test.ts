import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { chartSng, writeChartFolder, type ChartSpec } from '../../../test/helpers/import-charts'
import { tmpDir } from '../../../test/helpers/tmp'
import { openCatalog, type CatalogDb } from '../catalog/db'
import { getChartByPath } from '../catalog/queries'
import { listFavourites, setFavourite } from '../catalog/favourites'
import { scanLibrary } from '../catalog/scanner'
import { ScanRunner } from '../catalog/scan-runner'
import { inspectChart } from '../import/inspect'
import {
  lastTidy,
  planTidy,
  runTidy,
  undoTidy,
  type PlannedMove,
  type PlanOptions,
  type TidyDeps
} from './tidy'
import { TidyRunner } from './tidy-runner'

let db: CatalogDb
let lib: string
let deps: TidyDeps
const go = new AbortController().signal

beforeEach(() => {
  db = openCatalog(join(tmpDir('tidy-db-'), 'catalog.db'))
  lib = tmpDir('tidy-lib-')
  deps = { db, libraryFolders: [{ path: lib }], moveBackups: vi.fn() }
})

const scan = async (): Promise<void> => {
  await scanLibrary(db, [lib], () => {}, { dir: tmpDir('tidy-art-'), encode: () => null } as never)
}
const plan = (options?: PlanOptions): ReturnType<typeof planTidy> => planTidy(db, [lib], options)
const moves = (): Record<string, string> =>
  Object.fromEntries(plan().moves.map((m) => [relative(lib, m.from), relative(lib, m.to)]))
const run = (list: readonly PlannedMove[] = plan().moves): ReturnType<typeof runTidy> =>
  runTidy(list, deps, () => {}, go)
const undo = (): ReturnType<typeof undoTidy> => undoTidy(deps, () => {}, go)

/** Every file under a folder with its bytes, which is what must be the same after a move. */
function contents(dir: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const path = join(entry.parentPath, entry.name)
        return [relative(dir, path), readFileSync(path).toString('base64')]
      })
  )
}
const paths = (): string[] =>
  (db.prepare('SELECT path FROM charts ORDER BY path').all() as { path: string }[]).map((row) =>
    relative(lib, row.path)
  )

/** Put a folder chart or a .sng in the library under any name. */
function add(
  at: string,
  { name = 'S', artist = 'A', charter = '' }: Partial<ChartSpec> = {},
  type: 'folder' | 'sng' = 'folder'
): void {
  const spec = { name, artist, charter }
  const path = join(lib, at)
  mkdirSync(dirname(path), { recursive: true })
  if (type === 'folder') writeChartFolder(path, spec)
  else writeFileSync(path, chartSng(spec))
}

describe('planTidy', () => {
  it('puts every song under its artist, folders and .sng files alike', async () => {
    add('a pack/x', { name: 'Limelight', artist: 'Rush', charter: 'Al' })
    add('y.sng', { name: 'Tom Sawyer', artist: 'Rush', charter: 'Al' }, 'sng')
    add('z', { name: 'Roundabout', artist: 'Yes', charter: '' })
    await scan()
    expect(moves()).toEqual({
      [join('a pack', 'x')]: join('Rush', 'Limelight (Al)'),
      'y.sng': join('Rush', 'Tom Sawyer (Al).sng'),
      z: join('Yes', 'Roundabout')
    })
  })

  it('plans nothing for a tidy library, numbered copies included', async () => {
    for (const at of ['one', 'two', 'three']) add(at, { name: 'S', artist: 'A', charter: 'C' })
    await scan()
    expect(Object.values(moves()).sort()).toEqual([
      join('A', 'S (C)'),
      join('A', 'S (C) (2)'),
      join('A', 'S (C) (3)')
    ])
    await run()
    await scan()
    expect(plan()).toMatchObject({ moves: [], settled: 3, skipped: [] })
  })

  it('keeps one folder for an artist typed two ways, and the one that is there already', async () => {
    mkdirSync(join(lib, 'RUSH'))
    add('one', { name: 'S', artist: 'Rush', charter: 'C' })
    add('two', { name: 'T', artist: 'rush', charter: 'C' })
    await scan()
    expect(Object.values(moves()).sort()).toEqual([join('RUSH', 'S (C)'), join('RUSH', 'T (C)')])
  })

  it('never lands on something that is there, whatever it is', async () => {
    mkdirSync(join(lib, 'A', 'S (C)'), { recursive: true })
    writeFileSync(join(lib, 'A', 'S (C)', 'keep.txt'), 'mine')
    add('one', { name: 'S', artist: 'A', charter: 'C' })
    await scan()
    expect(moves()).toEqual({ one: join('A', 'S (C) (2)') })
  })

  it('does not put a song inside a folder that is itself a song', async () => {
    add('Rush', { name: 'Rush', artist: 'Big Audio', charter: 'C' })
    add('one', { name: 'Limelight', artist: 'Rush', charter: 'C' })
    await scan()
    expect(plan().skipped).toEqual([{ path: join(lib, 'one'), why: 'nameTaken' }])
    expect(moves()).toEqual({ Rush: join('Big Audio', 'Rush (C)') })
  })

  it('leaves alone what it cannot name, cannot find or does not own', async () => {
    add('gone', { name: 'Gone', artist: 'A' })
    add('nameless', { name: '', artist: 'A' })
    const outside = tmpDir('tidy-elsewhere-')
    writeChartFolder(join(outside, 'far'), { name: 'Far', artist: 'A', charter: '' })
    symlinkSync(join(outside, 'far'), join(lib, 'linked'))
    symlinkSync(outside, join(lib, 'linked pack'))
    await scan()
    renameSync(join(lib, 'gone'), join(outside, 'gone'))
    const why = Object.fromEntries(plan().skipped.map((s) => [relative(lib, s.path), s.why]))
    expect(why).toMatchObject({ gone: 'missing', nameless: 'noTitle' })
    expect(plan().moves).toEqual([])
    expect(Object.values(why).filter((reason) => reason === 'link').length).toBeGreaterThan(0)
  })

  it('can leave songs that are in a folder already', async () => {
    add('my pack/one', { name: 'S', artist: 'A' })
    add('two', { name: 'T', artist: 'B' })
    await scan()
    const { moves: planned, settled } = plan({ keepFolders: true })
    expect(planned.map((m) => relative(lib, m.from))).toEqual(['two'])
    expect(settled).toBe(1)
  })

  it('makes a name that stays inside the library out of any artist', async () => {
    add('one', { name: '../../up', artist: '..', charter: 'C' })
    add('two', { name: 'S', artist: '...And More', charter: 'C' })
    await scan()
    for (const to of Object.values(moves())) {
      expect(to.split(/[\\/]/)).toHaveLength(2)
      expect(to).not.toMatch(/^\./)
    }
  })

  it('leaves a song whose name no disk would take, and plans the rest', async () => {
    add('one', { name: 'N'.repeat(300) })
    add('two', { name: 'T', artist: 'B' })
    await scan()
    expect(plan().skipped).toEqual([{ path: join(lib, 'one'), why: 'tooLong' }])
    expect(moves()).toEqual({ two: join('B', 'T') })
  })

  it('leaves a song whose new path Clone Hero could not open on Windows', async () => {
    add('one', { name: 'N'.repeat(120), artist: 'A'.repeat(120), charter: 'C' })
    await scan()
    expect(plan({ platform: 'win32' }).skipped).toEqual([
      { path: join(lib, 'one'), why: 'tooLong' }
    ])
    expect(plan({ platform: 'linux' }).moves).toHaveLength(1)
  })
})

describe('runTidy', () => {
  it('moves the songs byte for byte and takes everything known about them along', async () => {
    add('pack/one', { name: 'Limelight', artist: 'Rush', charter: 'Al' })
    add('two.sng', { name: 'Tom Sawyer', artist: 'Rush', charter: 'Al' }, 'sng')
    await scan()
    setFavourite(db, { name: 'limelight', artist: 'rush', charter: 'al' }, true)
    db.prepare(
      'INSERT INTO chart_health (path, stamp, checkVersion, checkedAt, blocking) VALUES (?, ?, 1, 1, 2)'
    ).run(join(lib, 'pack/one'), 's')
    db.prepare("INSERT INTO chart_updates VALUES (?, 'h', 'current', 1, '[]')").run(
      join(lib, 'pack/one')
    )
    const files = contents(join(lib, 'pack/one'))
    const sng = readFileSync(join(lib, 'two.sng'))
    const before = getChartByPath(db, join(lib, 'pack/one'))
    const was = await inspectChart({ path: join(lib, 'two.sng'), type: 'sng' })

    expect(await run()).toMatchObject({ moved: 2, failed: [], stopped: false, last: { songs: 2 } })

    const at = join(lib, 'Rush', 'Limelight (Al)')
    expect(contents(at)).toEqual(files)
    expect(readFileSync(join(lib, 'Rush', 'Tom Sawyer (Al).sng')).equals(sng)).toBe(true)
    expect(
      await inspectChart({ path: join(lib, 'Rush', 'Tom Sawyer (Al).sng'), type: 'sng' })
    ).toEqual(was)
    // The same row, so a scan has nothing to read again.
    expect(getChartByPath(db, at)).toEqual({ ...before, path: at })
    expect(paths()).toEqual([join('Rush', 'Limelight (Al)'), join('Rush', 'Tom Sawyer (Al).sng')])
    expect(listFavourites(db)).toHaveLength(1)
    expect(db.prepare('SELECT path, blocking FROM chart_health').all()).toEqual([
      { path: at, blocking: 2 }
    ])
    expect(db.prepare('SELECT path FROM chart_updates').all()).toEqual([{ path: at }])
    expect(deps.moveBackups).toHaveBeenCalledWith(join(lib, 'pack/one'), at)
    // The pack folder is empty now, so it goes.
    expect(readdirSync(lib)).toEqual(['Rush'])
  })

  it('leaves a folder that still holds something', async () => {
    add('pack/one', { name: 'S', artist: 'A' })
    writeFileSync(join(lib, 'pack', 'readme.txt'), 'thanks')
    await scan()
    await run()
    expect(readdirSync(join(lib, 'pack'))).toEqual(['readme.txt'])
  })

  it('puts a song back when either identity is not what it was, and says so', async () => {
    for (const field of ['chartHash', 'cloneHeroChecksum'] as const) {
      add('one', { name: 'S', artist: 'A' })
      await scan()
      let reads = 0
      const result = await runTidy(
        plan().moves,
        {
          ...deps,
          inspect: async (chart) => {
            const seen = await inspectChart(chart)
            return ++reads === 2 ? { ...seen, [field]: 'f'.repeat(32) } : seen
          }
        },
        () => {},
        go
      )
      expect(result.moved, field).toBe(0)
      expect(result.failed[0].error).toMatch(/put back/)
      expect(readdirSync(lib)).toEqual(['one'])
      expect(paths()).toEqual(['one'])
      expect(lastTidy(db)).toBeNull()
    }
    expect(deps.moveBackups).not.toHaveBeenCalled()
  })

  it('goes on past a song that cannot be moved', async () => {
    add('one', { name: 'S', artist: 'A' })
    add('two', { name: 'T', artist: 'B' })
    await scan()
    const result = await runTidy(
      plan().moves,
      {
        ...deps,
        move: (from, to) => {
          if (from.endsWith('one')) throw new Error('EBUSY')
          renameSync(from, to)
        }
      },
      () => {},
      go
    )
    expect(result).toMatchObject({ moved: 1, failed: [{ path: join(lib, 'one'), error: 'EBUSY' }] })
    expect(readdirSync(lib).sort()).toEqual(['B', 'one'])
    expect(paths()).toEqual([join('B', 'T'), 'one'].sort())
  })

  it('does not overwrite what appeared after the plan was made', async () => {
    add('one', { name: 'S', artist: 'A' })
    await scan()
    const { moves: planned } = plan()
    mkdirSync(planned[0].to, { recursive: true })
    expect((await run(planned)).moved).toBe(0)
    expect(existsSync(join(lib, 'one', 'notes.chart'))).toBe(true)
  })

  it('refuses to move anything out of the library, or in from outside', async () => {
    const outside = tmpDir('tidy-elsewhere-')
    writeChartFolder(join(outside, 'x'), { name: 'X', artist: 'A', charter: '' })
    add('one', { name: 'S', artist: 'A' })
    await scan()
    const move = (from: string, to: string): PlannedMove => ({
      root: lib,
      from,
      to,
      type: 'folder'
    })
    const result = await run([
      move(join(lib, 'one'), join(outside, 'one')),
      move(join(outside, 'x'), join(lib, 'x'))
    ])
    expect(result.moved).toBe(0)
    expect(result.failed).toHaveLength(2)
  })

  it('stops between two songs and keeps what has moved', async () => {
    for (const n of ['1', '2', '3']) add(n, { name: n, artist: 'A' })
    await scan()
    const control = new AbortController()
    const result = await runTidy(plan().moves, deps, () => control.abort(), control.signal)
    expect(result).toMatchObject({ moved: 1, stopped: true, last: { songs: 1 } })
    expect(plan()).toMatchObject({ settled: 1 })
  })
})

describe('undoTidy', () => {
  it('puts everything back as it was, folders included', async () => {
    add('pack/deep/one', { name: 'S', artist: 'A' })
    add('two.sng', { name: 'T', artist: 'B' }, 'sng')
    await scan()
    const before = contents(lib)
    await run()
    expect(contents(lib)).not.toEqual(before)
    expect(await undo()).toMatchObject({ moved: 2, failed: [], last: null })
    expect(contents(lib)).toEqual(before)
    expect(readdirSync(lib).sort()).toEqual(['pack', 'two.sng'])
    expect(paths()).toEqual([join('pack', 'deep', 'one'), 'two.sng'])
  })

  it('reports a song that has gone since and puts the others back', async () => {
    add('one', { name: 'S', artist: 'A' })
    add('two', { name: 'T', artist: 'B' })
    await scan()
    await run()
    renameSync(join(lib, 'A', 'S'), join(tmpDir('tidy-elsewhere-'), 'x'))
    expect(await undo()).toMatchObject({ moved: 1, failed: [{ path: join(lib, 'A', 'S') }] })
    expect(existsSync(join(lib, 'two'))).toBe(true)
    expect(lastTidy(db)).toBeNull()
  })

  it('knows a move that was written down and never made', async () => {
    add('one', { name: 'S', artist: 'A' })
    await scan()
    db.prepare("INSERT INTO tidy_moves (source, destination, type) VALUES (?, ?, 'folder')").run(
      join(lib, 'one'),
      join(lib, 'A', 'S')
    )
    expect(await undo()).toMatchObject({ moved: 0, failed: [] })
    expect(existsSync(join(lib, 'one'))).toBe(true)
  })

  it('goes back one tidy up, and keeps it when the next one moves nothing', async () => {
    add('one', { name: 'S', artist: 'A' })
    await scan()
    await run()
    add('two', { name: 'T', artist: 'B' })
    await scan()
    await runTidy(
      plan().moves,
      {
        ...deps,
        move: () => {
          throw new Error('no')
        }
      },
      () => {},
      go
    )
    expect(lastTidy(db)).toMatchObject({ songs: 1 })
    await run()
    expect(lastTidy(db)).toMatchObject({ songs: 1 })
    await undo()
    expect(paths()).toEqual([join('A', 'S'), 'two'])
  })
})

describe('TidyRunner', () => {
  const watcher = {
    stop: vi.fn(() => Promise.resolve()),
    start: vi.fn<(roots: string[]) => Promise<void>>(() => Promise.resolve())
  }

  it('runs only the last plan shown, holds scans meanwhile and runs one after', async () => {
    add('one', { name: 'S', artist: 'A' })
    await scan()
    const scans = vi.fn(() => Promise.resolve())
    const scanner = new ScanRunner({ run: scans, abort: () => {}, onError: () => {} })
    const seen: unknown[] = []
    const tidy = new TidyRunner({
      deps: () => deps,
      scanner,
      watcher,
      busy: () => null,
      onProgress: (p) => {
        scanner.start()
        seen.push(p, scans.mock.calls.length)
      }
    })
    add('nameless', { name: '' })
    await scan()
    const old = tidy.plan()
    expect(old.skipped).toEqual([{ path: 'nameless', why: 'noTitle' }])
    const shown = tidy.plan()
    expect(shown.moves).toEqual([{ from: 'one', to: join('A', 'S') }])
    await expect(tidy.run(old.id)).rejects.toThrow(/out of date/)
    const running = tidy.run(shown.id)
    await expect(tidy.undo()).rejects.toThrow(/still moving/)
    expect(await running).toMatchObject({ moved: 1 })
    expect(seen).toEqual([{ done: 1, total: 1 }, 0])
    expect(scans).toHaveBeenCalledTimes(1)
    await expect(tidy.run(shown.id)).rejects.toThrow(/out of date/)
  })

  it('waits for no scan: it says one is running', async () => {
    const scanner = new ScanRunner({
      run: () => new Promise(() => {}),
      abort: () => {},
      onError: () => {}
    })
    scanner.start()
    const tidy = new TidyRunner({
      deps: () => deps,
      scanner,
      watcher,
      busy: () => null,
      onProgress: () => {}
    })
    await expect(tidy.undo()).rejects.toThrow(/still scanning/)
  })

  it('does not start beside a download, and stops watching the folders while it moves', async () => {
    add('one', { name: 'S', artist: 'A' })
    await scan()
    let busy: string | null = 'Encore is still downloading songs.'
    const order: string[] = []
    watcher.stop.mockImplementation(async () => void order.push('stop'))
    watcher.start.mockImplementation(async (roots) => void order.push(`start ${roots.join()}`))
    const tidy = new TidyRunner({
      deps: () => deps,
      scanner: { hold: () => true, release: () => void order.push('scan') },
      watcher,
      busy: () => busy,
      onProgress: () => order.push('move')
    })
    const { id } = tidy.plan()
    await expect(tidy.run(id)).rejects.toThrow(/downloading/)
    expect(order).toEqual([])
    busy = null
    await tidy.run(id)
    expect(order).toEqual(['stop', 'move', `start ${lib}`, 'scan'])
  })
})
