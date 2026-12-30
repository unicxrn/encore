import {
  appendFileSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeSng } from '../../../test/helpers/make-sng'
import { tmpDir } from '../../../test/helpers/tmp'
import type { HealthEvent } from '../../shared/health'
import type { JobProgress } from '../../shared/schemas'
import { openCatalog, type CatalogDb } from './db'
import type { HealthRowsPage, HealthRowsRequest } from '../../shared/health'
import { healthRows as healthRowsFor, healthSummary, storedIssueReport } from './health'
import { HealthRunner } from './health-runner'
import { cancelIssueScan, IssueScanCanceled, readIssues, type ChartIssueRow } from './issues'
import { deleteChartByPath, getChartByPath } from './queries'
import { contentStamp, scanLibrary, type ScanSummary } from './scanner'

const CHART =
  '[Song]\n{\n  Resolution = 192\n}\n[SyncTrack]\n{\n  0 = TS 4\n  0 = B 120000\n}\n[ExpertSingle]\n{\n  960 = N 0 0\n}\n'

const art = { dir: '', encode: (data: Uint8Array): Uint8Array => data }

const healthRows = (db: CatalogDb, request: HealthRowsRequest): HealthRowsPage =>
  healthRowsFor(db, request, 'linux')

/** A cheap, valid folder chart. It has no audio and no cover, so it always carries findings. */
function makeChart(root: string, name: string): string {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'song.ini'), `[song]\nname = ${name}\nartist = A\ncharter = C\n`)
  writeFileSync(join(dir, 'notes.chart'), CHART)
  return dir
}

function makeSngChart(root: string, name: string): string {
  const encoder = new TextEncoder()
  const path = join(root, `${name}.sng`)
  writeFileSync(
    path,
    makeSng([
      {
        fileName: 'song.ini',
        data: encoder.encode(`[song]\nname = ${name}\nartist = A\ncharter = C\n`)
      },
      { fileName: 'notes.chart', data: encoder.encode(CHART) }
    ])
  )
  return path
}

/** Not an archive at all: the scanner cannot parse it and neither can the check. */
function makeCorruptSng(root: string, name: string): string {
  const path = join(root, `${name}.sng`)
  writeFileSync(path, Buffer.from('NOTVALIDSNG!!!!CORRUPT', 'latin1'))
  return path
}

interface Rig {
  db: CatalogDb
  root: string
  runner: HealthRunner
  events: HealthEvent[]
  scanProgress: JobProgress[]
  clock: { now: number }
  /** Run a library scan to the end, and the check that follows it. */
  scan: () => Promise<ScanSummary>
  /** The most charts any check since the last call said it had to read. */
  read: () => number
}

function rig(platform = 'linux'): Rig {
  const root = tmpDir('health-lib')
  const db = openCatalog(join(tmpDir('health-db'), 'catalog.db'))
  const events: HealthEvent[] = []
  const scanProgress: JobProgress[] = []
  const clock = { now: 10_000 }
  const runner = new HealthRunner({
    db,
    roots: () => [root],
    platform,
    onEvent: (event) => events.push(event),
    onScanProgress: (p) => scanProgress.push(p),
    now: () => clock.now
  })
  art.dir = tmpDir('health-art')
  return {
    db,
    root,
    runner,
    events,
    scanProgress,
    clock,
    scan: async () => {
      const summary = await scanLibrary(db, [root], () => {}, art)
      await runner.afterScan(summary)
      return summary
    },
    read: () => {
      const most = Math.max(0, ...events.map((event) => event.check?.total ?? 0))
      events.length = 0
      return most
    }
  }
}

/** Change a chart the way an edit does: its bytes, and with them its size and mtime. */
function touch(dir: string): void {
  appendFileSync(join(dir, 'song.ini'), 'genre = Rock\n')
}

describe('the check that follows a library scan', () => {
  it('reads every chart the first time, because none has been read', async () => {
    const r = rig()
    for (let i = 0; i < 5; i++) makeChart(r.root, `Chart ${i}`)
    await r.scan()

    expect(r.read()).toBe(5)
    const summary = r.runner.summary()
    expect(summary.chartsChecked).toBe(5)
    expect(summary.checkedAt).toBe(10_000)
    expect(summary.checkedKind).toBe('incremental')
    expect(summary.running).toBeNull()
  })

  /**
   * The claim the whole feature rests on. A scan that found nothing changed must cost the check
   * no file: `read()` is the largest number of charts any check said it was about to open, and
   * it is zero.
   *
   * Mutation: make `runIncremental` push every listed chart onto `due` and this reads 5.
   */
  it('reads nothing when the scan touched nothing', async () => {
    const r = rig()
    for (let i = 0; i < 5; i++) makeChart(r.root, `Chart ${i}`)
    await r.scan()
    r.read()

    r.clock.now = 20_000
    await r.scan()

    expect(r.read()).toBe(0)
    // The library was still checked: every stored reading was confirmed against its stamp.
    expect(r.runner.summary().checkedAt).toBe(20_000)
  })

  it('reads the one chart that changed, and only that one', async () => {
    const r = rig()
    const dirs = [0, 1, 2, 3, 4].map((i) => makeChart(r.root, `Chart ${i}`))
    await r.scan()
    r.read()

    touch(dirs[2])
    await r.scan()

    expect(r.read()).toBe(1)
  })

  it('reads a .sng whose archive was rewritten, by its mtime', async () => {
    const r = rig()
    makeChart(r.root, 'Folder')
    const sng = makeSngChart(r.root, 'Archive')
    await r.scan()
    r.read()

    const later = new Date(statSync(sng).mtimeMs + 5_000)
    utimesSync(sng, later, later)
    await r.scan()

    expect(r.read()).toBe(1)
  })

  it('stores the stamp the scanner wrote, so the two can be compared at all', async () => {
    const r = rig()
    const dir = makeChart(r.root, 'Chart')
    await r.scan()

    const stored = r.db.prepare('SELECT stamp FROM chart_health WHERE path = ?').get(dir) as {
      stamp: string
    }
    const row = r.db.prepare('SELECT folderHash FROM charts WHERE path = ?').get(dir) as {
      folderHash: string
    }
    expect(stored.stamp).toBe(row.folderHash)
    expect(stored.stamp).toBe(contentStamp({ path: dir, type: 'folder' }))
  })

  it('picks up what the changed chart now says', async () => {
    const r = rig()
    const dir = makeChart(r.root, 'Chart')
    await r.scan()
    expect(healthRows(r.db, { codes: ['noAudio'], offset: 0, limit: 0 }).total).toBe(1)

    writeFileSync(join(dir, 'song.ogg'), 'not really audio, but named like it')
    await r.scan()

    expect(healthRows(r.db, { codes: ['noAudio'], offset: 0, limit: 0 }).total).toBe(0)
  })

  it('reads every chart again when the check itself has changed version', async () => {
    const r = rig()
    for (let i = 0; i < 3; i++) makeChart(r.root, `Chart ${i}`)
    await r.scan()
    r.read()

    // What a bump of ISSUE_CHECK_VERSION looks like to the rows written before it.
    r.db.prepare('UPDATE chart_health SET checkVersion = checkVersion - 1').run()
    await r.scan()

    expect(r.read()).toBe(3)
  })

  it('never reports under the Issues view jobId, which belongs to the scan somebody pressed', async () => {
    const r = rig()
    makeChart(r.root, 'Chart')
    await r.scan()
    expect(r.scanProgress).toEqual([])
  })

  it('says the report changed, so a screen knows to read it again', async () => {
    const r = rig()
    makeChart(r.root, 'Chart')
    await r.scan()
    expect(r.events.at(-1)).toEqual({ check: null, changed: true })
  })

  it('folds a burst of scans into one check', async () => {
    const r = rig()
    for (let i = 0; i < 3; i++) makeChart(r.root, `Chart ${i}`)
    const summary = await scanLibrary(r.db, [r.root], () => {}, art)

    const all = Promise.all([
      r.runner.afterScan(summary),
      r.runner.afterScan(summary),
      r.runner.afterScan(summary)
    ])
    await all

    const starts = r.events.filter((event) => event.check?.done === 0)
    expect(starts).toHaveLength(1)
  })
})

describe('a chart that is removed', () => {
  it('leaves the report with the scan that notices it has gone', async () => {
    const r = rig()
    const gone = makeChart(r.root, 'Gone')
    makeChart(r.root, 'Stays')
    await r.scan()

    rmSync(gone, { recursive: true })
    await r.scan()

    expect((await r.runner.report())?.some((row) => row.chartPath === gone)).toBe(false)
    expect(r.runner.summary().chartsChecked).toBe(1)
    // And it cost no read: the chart that stayed was not touched.
    r.read()
  })

  it('leaves the report at once when Encore removes it, before any scan', async () => {
    const r = rig()
    const gone = makeChart(r.root, 'Gone')
    await r.scan()

    // What chart:remove does once the Trash has taken the files.
    deleteChartByPath(r.db, gone)

    expect(r.runner.marks([gone])).toEqual([])
    expect(r.runner.summary().chartsChecked).toBe(0)
  })
})

describe('a chart that is moved', () => {
  it('is forgotten at its old path and read once at its new one', async () => {
    const r = rig()
    const from = makeChart(r.root, 'Before')
    makeChart(r.root, 'Other')
    await r.scan()
    r.read()

    const to = join(r.root, 'After')
    renameSync(from, to)
    await r.scan()

    expect(r.read()).toBe(1)
    expect(r.runner.marks([from, to]).map((mark) => mark.path)).toEqual([to])
    expect(r.runner.summary().chartsChecked).toBe(2)
  })
})

describe('a chart the library scan cannot parse', () => {
  it('is in the report all the same, as a chart that could not be read', async () => {
    const r = rig()
    const corrupt = makeCorruptSng(r.root, 'Corrupt')
    makeChart(r.root, 'Good')
    const summary = await r.scan()

    expect(summary.failedCharts).toEqual([{ path: corrupt, type: 'sng' }])
    expect(getChartByPath(r.db, corrupt)).toBeNull()
    expect(healthRows(r.db, { path: corrupt, offset: 0, limit: 10 }).rows).toMatchObject([
      { code: 'scanFailed', chart: null }
    ])
  })

  it('is tried again by every check, because a failed read vouches for nothing', async () => {
    const r = rig()
    makeCorruptSng(r.root, 'Corrupt')
    makeChart(r.root, 'Good')
    await r.scan()
    r.read()

    await r.scan()
    expect(r.read()).toBe(1)
  })

  it('leaves the report when it leaves the disk, though it never had a row for the trigger', async () => {
    const r = rig()
    const corrupt = makeCorruptSng(r.root, 'Corrupt')
    makeChart(r.root, 'Good')
    await r.scan()

    rmSync(corrupt)
    await r.scan()

    expect(healthRows(r.db, { path: corrupt, offset: 0, limit: 10 }).total).toBe(0)
    expect(r.runner.summary().chartsChecked).toBe(1)
  })

  /**
   * The check at launch is told about no scan, so it cannot tell a chart that never parses from
   * one that has gone, and must not guess. Pruning here would drop the unreadable chart from
   * the report at every launch and put it back after every scan.
   */
  it('is not pruned by a check that no scan came before', async () => {
    const r = rig()
    const corrupt = makeCorruptSng(r.root, 'Corrupt')
    makeChart(r.root, 'Good')
    await r.scan()

    await r.runner.incremental()

    expect(healthRows(r.db, { path: corrupt, offset: 0, limit: 10 }).total).toBe(1)
  })
})

describe('a chart under a folder that is no longer a library folder', () => {
  it('drops out of the report at the next check, before any scan has dropped its row', async () => {
    const root = tmpDir('health-lib')
    const other = tmpDir('health-other')
    const db = openCatalog(join(tmpDir('health-db'), 'catalog.db'))
    let roots = [root, other]
    const runner = new HealthRunner({
      db,
      roots: () => roots,
      platform: 'linux',
      onEvent: () => {},
      onScanProgress: () => {}
    })
    makeChart(root, 'Here')
    const there = makeChart(other, 'There')
    await runner.afterScan(await scanLibrary(db, roots, () => {}, art))
    expect(runner.summary().chartsChecked).toBe(2)

    roots = [root]
    await runner.incremental([])

    expect(getChartByPath(db, there)).not.toBeNull()
    expect(runner.summary().chartsChecked).toBe(1)
  })
})

describe('a repair', () => {
  const fixedRows = (chartPath: string): ChartIssueRow[] => [
    { chartPath, kind: 'folder', code: 'noAlbumArt', description: 'This chart has no album art.' }
  ]

  /**
   * "After a repair succeeds, the stored report must reflect it without a full rescan."
   *
   * Mutation: make `recordChart` a no-op and the count below stays at 1.
   */
  it('is in the report the moment it is recorded, with no chart read', async () => {
    const r = rig()
    const dir = makeChart(r.root, 'Chart')
    makeChart(r.root, 'Other')
    await r.scan()
    r.read()
    expect(healthRows(r.db, { path: dir, codes: ['noAudio'], offset: 0, limit: 0 }).total).toBe(1)

    r.runner.recordChart(dir, fixedRows(dir))

    expect(healthRows(r.db, { path: dir, offset: 0, limit: 10 }).rows.map((x) => x.code)).toEqual([
      'noAlbumArt'
    ])
    expect(r.read()).toBe(0)
    expect(r.events).toEqual([])
  })

  it('tells the renderer the report changed', async () => {
    const r = rig()
    const dir = makeChart(r.root, 'Chart')
    await r.scan()
    r.events.length = 0

    r.runner.recordChart(dir, fixedRows(dir))

    expect(r.events).toEqual([{ check: null, changed: true }])
  })

  it('does not move when the library was last checked', async () => {
    const r = rig()
    const dir = makeChart(r.root, 'Chart')
    await r.scan()
    r.clock.now = 99_000
    r.runner.recordChart(dir, fixedRows(dir))
    expect(r.runner.summary().checkedAt).toBe(10_000)
  })

  /**
   * The recorded rows carry no stamp, because none was taken before the repair read the chart.
   * So the chart is due, and the next check confirms what was recorded against the files, even
   * if the scan saw nothing change.
   */
  it('is confirmed by the next check, which reads that chart and no other', async () => {
    const r = rig()
    const dir = makeChart(r.root, 'Chart')
    makeChart(r.root, 'Other')
    await r.scan()
    r.runner.recordChart(dir, fixedRows(dir))
    r.read()

    await r.scan()

    expect(r.read()).toBe(1)
    // What is on disk won: the files were never changed in this test, so the audio is still
    // missing and the report says so again.
    expect(healthRows(r.db, { path: dir, codes: ['noAudio'], offset: 0, limit: 0 }).total).toBe(1)
  })
})

describe('the full check', () => {
  it('resolves with every finding and stores exactly those', async () => {
    const r = rig()
    for (let i = 0; i < 3; i++) makeChart(r.root, `Chart ${i}`)

    const rows = await r.runner.full()

    expect(rows.length).toBeGreaterThan(0)
    expect(storedIssueReport(r.db)).toEqual(rows)
    expect(r.runner.summary()).toMatchObject({
      chartsChecked: 3,
      checkedKind: 'full',
      checkedAt: 10_000
    })
  })

  it('reports as the Issues view expects, under issue-scan, ending on complete', async () => {
    const r = rig()
    makeChart(r.root, 'Chart')
    await r.runner.full()

    expect(r.scanProgress[0]).toMatchObject({ jobId: 'issue-scan', phase: 'discovering' })
    expect(r.scanProgress.at(-1)).toMatchObject({ phase: 'complete', percent: 100, status: 'done' })
  })

  it('finds a chart the catalog has never heard of, because it walks the disk itself', async () => {
    const r = rig()
    const dir = makeChart(r.root, 'Unscanned')

    await r.runner.full()

    expect(getChartByPath(r.db, dir)).toBeNull()
    expect(r.runner.marks([dir])).toHaveLength(1)
  })

  /**
   * What makes the full check worth keeping: it reads a chart whose stamp says nothing changed.
   * The stored findings are overwritten by hand here, which is what a same-size, same-mtime
   * edit amounts to as far as the stamp can tell.
   */
  it('reads a chart again even though its stamp has not moved', async () => {
    const r = rig()
    const dir = makeChart(r.root, 'Chart')
    await r.scan()
    r.db.exec('DELETE FROM chart_issue_codes; DELETE FROM chart_findings;')
    r.db.prepare('UPDATE chart_health SET blocking = 0, quality = 0 WHERE path = ?').run(dir)
    await r.scan()
    expect(healthRows(r.db, { path: dir, offset: 0, limit: 0 }).total).toBe(0)

    await r.runner.full()

    expect(healthRows(r.db, { path: dir, offset: 0, limit: 0 }).total).toBeGreaterThan(0)
  })

  it('leaves the check after the next scan with nothing to read', async () => {
    const r = rig()
    for (let i = 0; i < 3; i++) makeChart(r.root, `Chart ${i}`)
    await r.runner.full()
    r.read()

    await r.scan()

    expect(r.read()).toBe(0)
  })

  it('gives a second caller the check already running, not a second one', async () => {
    const r = rig()
    for (let i = 0; i < 3; i++) makeChart(r.root, `Chart ${i}`)

    const first = r.runner.full()
    const second = r.runner.full()

    expect(second).toBe(first)
    await first
    expect(r.scanProgress.filter((p) => p.phase === 'discovering')).toHaveLength(1)
  })
})

describe('the whole report, for the two callers that want every row', () => {
  it('is null until a check has finished', async () => {
    const r = rig()
    makeChart(r.root, 'Chart')
    expect(await r.runner.report()).toBeNull()
  })

  it('is every finding of every chart once one has', async () => {
    const r = rig()
    for (let i = 0; i < 3; i++) makeChart(r.root, `Chart ${i}`)
    const rows = await r.runner.full()
    expect(await r.runner.report()).toEqual(rows)
  })

  /**
   * Two views ask for this every time they mount. Opening it is an inflate per chart, so the
   * rows are kept and handed back as they are until the findings change. `toBe` is the claim:
   * the same array, not an equal one.
   */
  it('is the kept copy the second time, and across a scan that changed nothing', async () => {
    const r = rig()
    for (let i = 0; i < 3; i++) makeChart(r.root, `Chart ${i}`)
    await r.scan()
    const first = await r.runner.report()

    expect(await r.runner.report()).toBe(first)
    await r.scan()
    expect(await r.runner.report()).toBe(first)
  })

  it('is opened again once a repair has changed a chart', async () => {
    const r = rig()
    const dir = makeChart(r.root, 'Chart')
    await r.scan()
    const before = await r.runner.report()

    r.runner.recordChart(dir, [])

    const after = await r.runner.report()
    expect(after).not.toBe(before)
    expect(after).toEqual([])
  })

  /**
   * The one change to the findings this runner does not make itself: the trigger dropping a
   * chart's entries with its catalog row. Mutation: key the kept copy on the runner's own
   * writes alone and this hands back the removed chart's findings.
   */
  it('is opened again once a chart has left the catalog', async () => {
    const r = rig()
    const gone = makeChart(r.root, 'Gone')
    makeChart(r.root, 'Stays')
    await r.scan()
    expect((await r.runner.report())?.some((row) => row.chartPath === gone)).toBe(true)

    deleteChartByPath(r.db, gone)

    expect((await r.runner.report())?.some((row) => row.chartPath === gone)).toBe(false)
  })

  it('is opened again once a scan has changed a chart', async () => {
    const r = rig()
    const dir = makeChart(r.root, 'Chart')
    await r.scan()
    const before = await r.runner.report()

    writeFileSync(join(dir, 'song.ogg'), 'named like audio')
    await r.scan()

    const after = await r.runner.report()
    expect(before?.some((row) => row.code === 'noAudio')).toBe(true)
    expect(after?.some((row) => row.code === 'noAudio')).toBe(false)
  })
})

describe('the counts', () => {
  it('are worked out again when a chart leaves the catalog, though the runner wrote nothing', async () => {
    const r = rig()
    const gone = makeChart(r.root, 'Gone')
    makeChart(r.root, 'Stays')
    await r.scan()
    expect(r.runner.summary().chartsChecked).toBe(2)

    deleteChartByPath(r.db, gone)

    expect(r.runner.summary().chartsChecked).toBe(1)
  })

  /**
   * The breakdown is the one count that is not cheap at size, so the runner keeps it. `toBe` is
   * the claim that it was not worked out twice, and the two changes after it are the two ways
   * the findings can move: this runner writing them, and the trigger taking a chart's away.
   */
  it('keep the breakdown until the findings change, by a write or by a chart leaving', async () => {
    const r = rig()
    const dir = makeChart(r.root, 'Chart')
    const gone = makeChart(r.root, 'Gone')
    await r.scan()
    const first = r.runner.breakdown()
    const audio = (): number =>
      r.runner.breakdown().byCode.find((entry) => entry.code === 'noAudio')?.charts ?? 0

    expect(r.runner.breakdown()).toBe(first)
    await r.scan()
    expect(r.runner.breakdown()).toBe(first)
    expect(audio()).toBe(2)

    r.runner.recordChart(dir, [])
    expect(audio()).toBe(1)

    deleteChartByPath(r.db, gone)
    expect(audio()).toBe(0)
  })

  it('say a check is running while one is, without anything having been written', async () => {
    const r = rig()
    for (let i = 0; i < 30; i++) makeChart(r.root, `Chart ${i}`)
    await r.scan()
    const seen: (string | null)[] = []
    const runner = new HealthRunner({
      db: r.db,
      roots: () => [r.root],
      platform: 'linux',
      onEvent: () => seen.push(runner.summary().running?.kind ?? null),
      onScanProgress: () => {}
    })

    await runner.full()

    expect(seen).toContain('full')
    expect(seen.at(-1)).toBeNull()
  })
})

describe('cancelling', () => {
  function manyCharts(r: Rig, count: number): void {
    for (let i = 0; i < count; i++) makeChart(r.root, `Chart ${i}`)
  }

  /**
   * The guarantee the in-memory report gave, kept across the move to the catalog: a full check
   * that was stopped stores nothing, so the report on screen is still the last one that
   * finished.
   */
  it('rejects a full check and leaves the last complete report exactly as it was', async () => {
    const r = rig()
    makeChart(r.root, 'First')
    const complete = await r.runner.full()

    manyCharts(r, 60)
    let cancelled = false
    const stopped = new HealthRunner({
      db: r.db,
      roots: () => [r.root],
      platform: 'linux',
      onEvent: () => {},
      onScanProgress: (p) => {
        if (p.phase === 'scanning' && !cancelled) {
          cancelled = true
          stopped.cancel()
        }
      },
      now: () => 50_000
    })
    await expect(stopped.full()).rejects.toBeInstanceOf(IssueScanCanceled)

    expect(storedIssueReport(r.db)).toEqual(complete)
    expect(healthSummary(r.db).checkedAt).toBe(10_000)
    expect(healthSummary(r.db).chartsChecked).toBe(1)
  })

  it('keeps the charts a stopped check after a scan had read, and does not say it finished', async () => {
    const r = rig()
    manyCharts(r, 120)
    const summary = await scanLibrary(r.db, [r.root], () => {}, art)
    let cancelled = false
    const runner = new HealthRunner({
      db: r.db,
      roots: () => [r.root],
      platform: 'linux',
      onEvent: (event) => {
        // Once a whole batch has been stored, so there is something to keep.
        if (event.changed && event.check !== null && !cancelled) {
          cancelled = true
          runner.cancel()
        }
      },
      onScanProgress: () => {}
    })

    await runner.afterScan(summary)

    const stored = healthSummary(r.db)
    expect(stored.chartsChecked).toBeGreaterThanOrEqual(50)
    expect(stored.chartsChecked).toBeLessThan(120)
    expect(stored.checkedAt).toBeNull()
    // Not presented as a report: no check has finished.
    expect(await runner.report()).toBeNull()
  })

  it('picks up where a stopped check left off, reading only what it had not reached', async () => {
    const r = rig()
    manyCharts(r, 120)
    const summary = await scanLibrary(r.db, [r.root], () => {}, art)
    let cancelled = false
    const totals: number[] = []
    const runner = new HealthRunner({
      db: r.db,
      roots: () => [r.root],
      platform: 'linux',
      onEvent: (event) => {
        if (event.check !== null) totals.push(event.check.total)
        if (event.changed && event.check !== null && !cancelled) {
          cancelled = true
          runner.cancel()
        }
      },
      onScanProgress: () => {}
    })
    await runner.afterScan(summary)
    const reached = healthSummary(r.db).chartsChecked
    totals.length = 0

    await runner.afterScan(summary)

    expect(Math.max(...totals)).toBe(120 - reached)
    expect(healthSummary(r.db).chartsChecked).toBe(120)
    expect(healthSummary(r.db).checkedAt).not.toBeNull()
  })

  it('drops a check queued behind the one it stopped', async () => {
    const r = rig()
    manyCharts(r, 60)
    const summary = await scanLibrary(r.db, [r.root], () => {}, art)
    const starts: string[] = []
    let cancelled = false
    const runner = new HealthRunner({
      db: r.db,
      roots: () => [r.root],
      platform: 'linux',
      onEvent: (event) => {
        if (event.check?.done === 0) starts.push(event.check.kind)
      },
      onScanProgress: (p) => {
        if (p.phase === 'scanning' && !cancelled) {
          cancelled = true
          runner.cancel()
        }
      }
    })

    const full = runner.full()
    const queued = runner.afterScan(summary)
    await expect(full).rejects.toBeInstanceOf(IssueScanCanceled)
    await queued

    expect(starts).toEqual(['full'])
    expect(healthSummary(r.db).chartsChecked).toBe(0)
  })

  it('does not poison the next check', async () => {
    const r = rig()
    manyCharts(r, 10)
    r.runner.cancel()

    await r.scan()

    expect(r.runner.summary().chartsChecked).toBe(10)
  })

  it('still runs a check asked for after a cancel that dropped an earlier one', async () => {
    const r = rig()
    manyCharts(r, 60)
    const summary = await scanLibrary(r.db, [r.root], () => {}, art)
    let cancelled = false
    const runner = new HealthRunner({
      db: r.db,
      roots: () => [r.root],
      platform: 'linux',
      onEvent: () => {},
      onScanProgress: (p) => {
        if (p.phase === 'scanning' && !cancelled) {
          cancelled = true
          runner.cancel()
          // Asked for after the cancel, while the cancelled check is still unwinding.
          void runner.afterScan(summary)
        }
      }
    })

    const full = runner.full()
    const dropped = runner.afterScan(summary)
    await expect(full).rejects.toBeInstanceOf(IssueScanCanceled)
    await dropped
    await runner.incremental()

    expect(healthSummary(r.db).chartsChecked).toBe(60)
  })
})

describe('a full check asked for while the check after a scan is running', () => {
  it('stops that one and runs, and its report is the complete one', async () => {
    const r = rig()
    for (let i = 0; i < 80; i++) makeChart(r.root, `Chart ${i}`)
    const summary = await scanLibrary(r.db, [r.root], () => {}, art)
    const starts: string[] = []
    let full: Promise<ChartIssueRow[]> | null = null
    let reachedInBackground = 0
    const runner = new HealthRunner({
      db: r.db,
      roots: () => [r.root],
      platform: 'linux',
      onEvent: (event) => {
        if (event.check?.done === 0) starts.push(event.check.kind)
        if (event.check?.kind === 'incremental') {
          reachedInBackground = Math.max(reachedInBackground, event.check.done)
          if (event.check.done > 0 && full === null) full = runner.full()
        }
      },
      onScanProgress: () => {}
    })

    await runner.afterScan(summary)
    expect(full).not.toBeNull()
    const rows = await full!

    expect(starts).toEqual(['incremental', 'full'])
    // Stopped, not waited for: somebody who pressed the button is not made to sit through a
    // background check of the same charts first.
    expect(reachedInBackground).toBeLessThan(80)
    expect(storedIssueReport(r.db)).toEqual(rows)
    expect(healthSummary(r.db)).toMatchObject({ chartsChecked: 80, checkedKind: 'full' })
  })
})

describe('a chart that leaves the catalog while the check is reading it', () => {
  it('is not written back into the report', async () => {
    const r = rig()
    const dirs = Array.from({ length: 10 }, (_, i) => makeChart(r.root, `Chart ${i}`))
    const summary = await scanLibrary(r.db, [r.root], () => {}, art)
    let removed = false
    const runner = new HealthRunner({
      db: r.db,
      roots: () => [r.root],
      platform: 'linux',
      onEvent: (event) => {
        if (event.check !== null && !removed) {
          removed = true
          deleteChartByPath(r.db, dirs[9])
        }
      },
      onScanProgress: () => {}
    })

    await runner.afterScan(summary)

    expect(runner.marks([dirs[9]])).toEqual([])
    expect(healthSummary(r.db).chartsChecked).toBe(9)
  })
})

describe('forgetting a chart that was removed', () => {
  it('drops its findings and says the report changed, without a check', async () => {
    const r = rig()
    const dir = makeChart(r.root, 'Gone')
    makeChart(r.root, 'Stays')
    await r.scan()
    expect(healthSummary(r.db).brokenCharts).toBe(2)
    r.events.length = 0

    r.runner.forgetChart(dir)

    expect(healthSummary(r.db).brokenCharts).toBe(1)
    expect(r.events).toEqual([{ check: null, changed: true }])
  })
})

describe('grading for the machine', () => {
  it('regrades a stored report when the runner is built on another platform', async () => {
    const r = rig('linux')
    const dir = makeChart(r.root, 'Chart')
    writeFileSync(join(dir, 'video.mp4'), 'named like a video')
    await r.scan()
    expect(healthRows(r.db, { codes: ['badVideo'], offset: 0, limit: 1 }).rows[0].severity).toBe(
      'quality'
    )

    const elsewhere = new HealthRunner({
      db: r.db,
      roots: () => [r.root],
      platform: 'win32',
      onEvent: () => {},
      onScanProgress: () => {}
    })

    expect(elsewhere.rows({ codes: ['badVideo'], offset: 0, limit: 1 }).rows[0].severity).toBe(
      'portability'
    )
    expect(elsewhere.summary().bySeverity.portability.findings).toBe(1)
  })
})

describe('reading charts for issues', () => {
  it('stamps each chart with what the scanner would have written for it', async () => {
    const root = tmpDir('read-issues')
    const dir = makeChart(root, 'Folder')
    const sng = makeSngChart(root, 'Archive')

    const readings = await readIssues([
      { path: dir, type: 'folder' },
      { path: sng, type: 'sng' }
    ])

    const byPath = new Map(readings.map((reading) => [reading.path, reading]))
    expect(byPath.get(dir)?.stamp).toBe(contentStamp({ path: dir, type: 'folder' }))
    expect(byPath.get(sng)?.stamp).toBe(String(statSync(sng).mtimeMs))
  })

  it('gives a chart it could not read a finding and no stamp', async () => {
    const root = tmpDir('read-issues')
    const corrupt = makeCorruptSng(root, 'Corrupt')

    const [reading] = await readIssues([{ path: corrupt, type: 'sng' }])

    expect(reading.stamp).toBeNull()
    expect(reading.rows).toMatchObject([{ code: 'scanFailed', chartPath: corrupt }])
  })

  it('gives a chart that has gone a finding and no stamp, without throwing', async () => {
    const root = tmpDir('read-issues')
    const [reading] = await readIssues([{ path: join(root, 'never-there'), type: 'folder' }])

    expect(reading.stamp).toBeNull()
    expect(reading.rows[0].code).toBe('scanFailed')
  })

  it('hands each chart over as it finishes, and none after a cancel', async () => {
    const root = tmpDir('read-issues')
    const charts = Array.from({ length: 40 }, (_, i) => ({
      path: makeChart(root, `Chart ${i}`),
      type: 'folder' as const
    }))
    let handed = 0

    await expect(
      readIssues(charts, {
        concurrency: 2,
        yieldBetweenCharts: true,
        onReading: () => {
          handed += 1
          if (handed === 3) cancelIssueScan()
        }
      })
    ).rejects.toBeInstanceOf(IssueScanCanceled)

    // The charts already open when the cancel landed finish; nothing queued behind them starts.
    expect(handed).toBeGreaterThanOrEqual(3)
    expect(handed).toBeLessThanOrEqual(5)
  })

  it('reads nothing and resolves for an empty list', async () => {
    expect(await readIssues([])).toEqual([])
  })
})
