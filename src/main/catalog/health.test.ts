import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { tmpDir } from '../../../test/helpers/tmp'
import { fixForRow } from '../../shared/issue-fixes'
import { explainIssue } from '../../shared/issue-labels'
import { openCatalog, type CatalogDb } from './db'
import type { HealthRowsPage, HealthRowsRequest } from '../../shared/health'
import {
  catalogPaths,
  dropHealth,
  dueCharts,
  HEALTH_GRADING_VERSION,
  healthBreakdown,
  healthMarks,
  healthRows as healthRowsFor,
  healthSummary,
  ISSUE_CHECK_VERSION,
  markHealthChecked,
  pruneHealth,
  readingStamp,
  regradeIfRulesChanged,
  storedIssueReport,
  writeHealthReadings,
  type ChartReading
} from './health'
import type { ChartIssueRow } from './issues'
import { deleteChartByPath } from './queries'

const LINUX = { platform: 'linux', now: 1_000 }

function open(): CatalogDb {
  return openCatalog(join(tmpDir('health'), 'catalog.db'))
}

/** Findings graded for Linux, the platform every test here that does not say otherwise is on. */
const healthRows = (db: CatalogDb, request: HealthRowsRequest): HealthRowsPage =>
  healthRowsFor(db, request, 'linux')

/**
 * What a full check does with what it read, in one step: store every chart, drop every chart
 * it did not find, and record that a check finished. The runner does the same three things with
 * the event loop given a turn between batches.
 */
function replaceHealthReport(
  db: CatalogDb,
  readings: ChartReading[],
  options: { platform: string; now: number }
): void {
  writeHealthReadings(db, readings, options)
  pruneHealth(db, new Set(readings.map((r) => r.path)))
  markHealthChecked(db, options.now, 'full')
}

/** A catalog row with the fields a health read joins on, and nothing a scan would add. */
function addChart(db: CatalogDb, path: string, fields: Record<string, unknown> = {}): void {
  const row = {
    path,
    chartType: path.endsWith('.sng') ? 'sng' : 'folder',
    folderHash: 'stamp-1',
    modifiedTime: 1,
    name: 'Song',
    artist: 'Artist',
    charter: 'Charter',
    ...fields
  }
  const columns = Object.keys(row)
  db.prepare(
    `INSERT INTO charts (${columns.join(', ')}) VALUES (${columns.map((c) => `@${c}`).join(', ')})`
  ).run(row)
}

const noAudio = (chartPath: string): ChartIssueRow => ({
  chartPath,
  kind: 'folder',
  code: 'noAudio',
  description: 'This chart has no audio.'
})
const shortSustain = (chartPath: string, at: number): ChartIssueRow => ({
  chartPath,
  kind: 'chart',
  code: 'babySustain',
  description: `[instrument: guitar, difficulty: expert] Sustain at ${at} is too short.`
})
const bigArt = (chartPath: string): ChartIssueRow => ({
  chartPath,
  kind: 'folder',
  code: 'albumArtSize',
  description: 'Album art is 2048x2048, not 512x512.'
})
const mp4Video = (chartPath: string): ChartIssueRow => ({
  chartPath,
  kind: 'folder',
  code: 'badVideo',
  description: '"video.mp4" will not work on Linux and should be converted to .webm.'
})
const unratedDrums = (chartPath: string): ChartIssueRow => ({
  chartPath,
  kind: 'metadata',
  code: 'missingValue',
  description: 'Metadata is missing a "diff_drums" value.'
})

const reading = (
  path: string,
  rows: ChartIssueRow[],
  stamp: string | null = 's'
): ChartReading => ({
  path,
  stamp,
  rows
})

/**
 * Three charts: one broken with a pile of charting notes, one with a repairable cover, one clean.
 * The shape of a real report in miniature, where the notes outnumber the faults.
 */
function threeCharts(db: CatalogDb): void {
  for (const path of ['/lib/broken', '/lib/cover', '/lib/clean.sng']) addChart(db, path)
  replaceHealthReport(
    db,
    [
      reading('/lib/broken', [
        shortSustain('/lib/broken', 1),
        noAudio('/lib/broken'),
        shortSustain('/lib/broken', 2),
        shortSustain('/lib/broken', 3)
      ]),
      reading('/lib/cover', [bigArt('/lib/cover'), shortSustain('/lib/cover', 9)]),
      reading('/lib/clean.sng', [])
    ],
    LINUX
  )
}

describe('the stored issue report', () => {
  it('is null before any check has finished, which is not the same as an empty report', () => {
    const db = open()
    expect(storedIssueReport(db)).toBeNull()
    expect(healthSummary(db).checkedAt).toBeNull()
    expect(healthSummary(db).chartsChecked).toBe(0)
  })

  it('hands a full check back as the rows it was given, in their order', () => {
    const db = open()
    threeCharts(db)
    expect(storedIssueReport(db)).toEqual([
      shortSustain('/lib/broken', 1),
      noAudio('/lib/broken'),
      shortSustain('/lib/broken', 2),
      shortSustain('/lib/broken', 3),
      bigArt('/lib/cover'),
      shortSustain('/lib/cover', 9)
    ])
  })

  it('is an empty list, not null, once a check has found nothing wrong', () => {
    const db = open()
    addChart(db, '/lib/clean')
    replaceHealthReport(db, [reading('/lib/clean', [])], LINUX)
    expect(storedIssueReport(db)).toEqual([])
  })

  it('survives the catalog being closed and opened again', () => {
    const file = join(tmpDir('health-reopen'), 'catalog.db')
    const first = openCatalog(file)
    threeCharts(first)
    first.close()

    const second = openCatalog(file)
    expect(storedIssueReport(second)).toHaveLength(6)
    expect(healthSummary(second).brokenCharts).toBe(1)
    expect(healthSummary(second).checkedAt).toBe(1_000)
  })

  /**
   * The guarantee the in-memory report gave, kept: a report that stopped partway is never
   * presented as one that finished. Charts read by a check that has not reached the end are
   * stored, because each is true of its own chart, but the whole-report read stays null.
   */
  it('stays null while charts have been read but no check has finished', () => {
    const db = open()
    addChart(db, '/lib/a')
    writeHealthReadings(db, [reading('/lib/a', [noAudio('/lib/a')])], LINUX)

    expect(storedIssueReport(db)).toBeNull()
    expect(healthSummary(db).chartsChecked).toBe(1)
    expect(healthSummary(db).checkedAt).toBeNull()
  })

  it('replaces everything stored, so a chart a full check did not find is gone', () => {
    const db = open()
    threeCharts(db)
    replaceHealthReport(db, [reading('/lib/cover', [bigArt('/lib/cover')])], {
      platform: 'linux',
      now: 2_000
    })

    expect(storedIssueReport(db)).toEqual([bigArt('/lib/cover')])
    expect(healthSummary(db).chartsChecked).toBe(1)
    expect(healthSummary(db).checkedAt).toBe(2_000)
  })
})

describe('the summary', () => {
  it('counts charts and findings by severity, with a chart counted once per severity it carries', () => {
    const db = open()
    threeCharts(db)
    const summary = healthSummary(db)

    expect(summary.chartsChecked).toBe(3)
    expect(summary.chartsWithFindings).toBe(2)
    expect(summary.brokenCharts).toBe(1)
    expect(summary.bySeverity).toEqual({
      blocking: { charts: 1, findings: 1 },
      // The broken chart is counted here too: it carries three notes as well as its fault.
      quality: { charts: 2, findings: 5 },
      portability: { charts: 0, findings: 0 }
    })
    expect(summary.checkedKind).toBe('full')
  })

  it('counts what Encore can repair, and a chart needing attention once however it needs it', () => {
    const db = open()
    addChart(db, '/lib/both')
    addChart(db, '/lib/cover')
    addChart(db, '/lib/notes')
    replaceHealthReport(
      db,
      [
        // Broken and repairable: one chart needing attention, not two.
        reading('/lib/both', [noAudio('/lib/both'), bigArt('/lib/both')]),
        reading('/lib/cover', [bigArt('/lib/cover')]),
        reading('/lib/notes', [shortSustain('/lib/notes', 1)])
      ],
      LINUX
    )
    const summary = healthSummary(db)

    expect(summary.fixable).toEqual({ charts: 2, findings: 2 })
    expect(summary.attentionCharts).toBe(2)
  })

  it('counts by group and by code, most findings first', () => {
    const db = open()
    threeCharts(db)
    const summary = healthBreakdown(db)

    expect(summary.byCode).toEqual([
      {
        code: 'babySustain',
        severity: 'quality',
        group: 'chart',
        findings: 4,
        charts: 2,
        fixable: 0
      },
      {
        code: 'albumArtSize',
        severity: 'quality',
        group: 'damaged',
        findings: 1,
        charts: 1,
        fixable: 1
      },
      {
        code: 'noAudio',
        severity: 'blocking',
        group: 'missing',
        findings: 1,
        charts: 1,
        fixable: 0
      }
    ])
    expect(summary.byGroup).toContainEqual({
      group: 'missing',
      severity: 'blocking',
      findings: 1,
      charts: 1
    })
    expect(summary.byGroup).toContainEqual({
      group: 'chart',
      severity: 'quality',
      findings: 4,
      charts: 2
    })
  })

  it('counts a blank property and an unset rating alike, as notes about a chart that plays', () => {
    const db = open()
    addChart(db, '/lib/a')
    replaceHealthReport(
      db,
      [
        reading('/lib/a', [
          unratedDrums('/lib/a'),
          {
            chartPath: '/lib/a',
            kind: 'metadata',
            code: 'missingValue',
            description: 'Metadata is missing the "name" property.'
          }
        ])
      ],
      LINUX
    )
    expect(healthSummary(db).brokenCharts).toBe(0)
    expect(healthSummary(db).bySeverity.quality.findings).toBe(2)
    expect(healthBreakdown(db).byCode.map((c) => `${c.code}:${c.severity}`)).toEqual([
      'missingValue:quality'
    ])
  })
})

describe('marks for a page of charts', () => {
  it('gives each chart its counts, its worst severity and up to three findings to name', () => {
    const db = open()
    threeCharts(db)
    const marks = healthMarks(db, ['/lib/broken', '/lib/cover', '/lib/clean.sng'])
    const byPath = new Map(marks.map((mark) => [mark.path, mark]))

    expect(byPath.get('/lib/broken')).toEqual({
      path: '/lib/broken',
      blocking: 1,
      quality: 3,
      portability: 0,
      fixable: 0,
      worst: 'blocking',
      // The fault first, though the report listed a note before it, and one line for three
      // sustains.
      top: [
        { code: 'noAudio', severity: 'blocking', findings: 1 },
        { code: 'babySustain', severity: 'quality', findings: 3 }
      ]
    })
    expect(byPath.get('/lib/cover')?.worst).toBe('quality')
    expect(byPath.get('/lib/cover')?.fixable).toBe(1)
  })

  it('marks a clean chart as checked and clean, and leaves an unchecked one out', () => {
    const db = open()
    threeCharts(db)
    addChart(db, '/lib/new')
    const marks = healthMarks(db, ['/lib/clean.sng', '/lib/new'])

    expect(marks).toEqual([
      {
        path: '/lib/clean.sng',
        blocking: 0,
        quality: 0,
        portability: 0,
        fixable: 0,
        worst: null,
        top: []
      }
    ])
  })

  it('names at most three findings however many codes a chart has', () => {
    const db = open()
    addChart(db, '/lib/a')
    replaceHealthReport(
      db,
      [
        reading('/lib/a', [
          shortSustain('/lib/a', 1),
          bigArt('/lib/a'),
          unratedDrums('/lib/a'),
          noAudio('/lib/a'),
          mp4Video('/lib/a')
        ])
      ],
      LINUX
    )
    const [mark] = healthMarks(db, ['/lib/a'])
    // The fault, then the first two of the four kinds of note.
    expect(mark.top.map((f) => f.code)).toEqual(['noAudio', 'albumArtSize', 'babySustain'])
  })

  it('answers an empty page with nothing, without a query', () => {
    expect(healthMarks(open(), [])).toEqual([])
  })
})

describe('findings a page at a time', () => {
  it('lists the worst first, then code by code, and says how many there are in all', () => {
    const db = open()
    threeCharts(db)
    const page = healthRows(db, { offset: 0, limit: 2 })

    expect(page.total).toBe(6)
    expect(page.charts).toBe(2)
    expect(page.rows.map((r) => r.code)).toEqual(['noAudio', 'albumArtSize'])
    expect(healthRows(db, { offset: 0, limit: 100 }).rows.map((r) => r.description)).toEqual([
      noAudio('/lib/broken').description,
      bigArt('/lib/cover').description,
      // One code across two charts: chart by chart, and within a chart as the check found them.
      shortSustain('/lib/broken', 1).description,
      shortSustain('/lib/broken', 2).description,
      shortSustain('/lib/broken', 3).description,
      shortSustain('/lib/cover', 9).description
    ])
    expect(page.rows[0]).toEqual({
      ...noAudio('/lib/broken'),
      severity: 'blocking',
      group: 'missing',
      fixable: null,
      chart: {
        chartType: 'folder',
        name: 'Song',
        artist: 'Artist',
        charter: 'Charter',
        albumArtMd5: null
      }
    })
  })

  /**
   * A page is found by skipping whole charts off the counts and opening only the ones it lands
   * in, so the thing to get wrong is the arithmetic at the edges: a page that starts or ends
   * partway through one chart's findings of one code. Every page size is walked here against
   * the list taken in one piece.
   */
  it('pages through at any size without repeating, dropping or reordering a row', () => {
    const db = open()
    threeCharts(db)
    const whole = healthRows(db, { offset: 0, limit: 100 }).rows.map((r) => r.description)
    for (let limit = 1; limit <= 7; limit++) {
      const seen: string[] = []
      for (let offset = 0; offset < 6; offset += limit) {
        for (const row of healthRows(db, { offset, limit }).rows) seen.push(row.description)
      }
      expect(seen).toEqual(whole)
    }
  })

  it('answers a page past the end with no rows and the same counts', () => {
    const db = open()
    threeCharts(db)
    expect(healthRows(db, { offset: 6, limit: 10 })).toEqual({ rows: [], total: 6, charts: 2 })
  })

  it('pages the same way through a narrowed list', () => {
    const db = open()
    threeCharts(db)
    const request = { codes: ['babySustain'], offset: 0, limit: 100 }
    const whole = healthRows(db, request).rows.map((r) => r.description)
    expect(whole).toHaveLength(4)
    const seen: string[] = []
    for (let offset = 0; offset < 4; offset += 3) {
      for (const row of healthRows(db, { ...request, offset, limit: 3 }).rows) {
        seen.push(row.description)
      }
    }
    expect(seen).toEqual(whole)
  })

  it('narrows by severity, group, code, repairability and chart, and combines them', () => {
    const db = open()
    threeCharts(db)

    expect(healthRows(db, { severity: 'blocking', offset: 0, limit: 100 }).total).toBe(1)
    expect(healthRows(db, { group: 'damaged', offset: 0, limit: 100 }).rows[0].code).toBe(
      'albumArtSize'
    )
    expect(healthRows(db, { codes: ['babySustain'], offset: 0, limit: 100 })).toMatchObject({
      total: 4,
      charts: 2
    })
    expect(healthRows(db, { fixable: true, offset: 0, limit: 100 }).rows).toMatchObject([
      { code: 'albumArtSize', fixable: 'albumArtSize' }
    ])
    expect(healthRows(db, { fixable: false, offset: 0, limit: 100 }).total).toBe(5)
    expect(healthRows(db, { path: '/lib/cover', offset: 0, limit: 100 }).total).toBe(2)
    expect(
      healthRows(db, { path: '/lib/cover', severity: 'blocking', offset: 0, limit: 100 }).total
    ).toBe(0)
  })

  it('answers a limit of zero with the two counts and no rows, which is how a card asks', () => {
    const db = open()
    threeCharts(db)
    expect(healthRows(db, { severity: 'quality', offset: 0, limit: 0 })).toEqual({
      rows: [],
      total: 5,
      charts: 2
    })
  })

  it('treats an empty list of codes as naming none, not as naming all', () => {
    const db = open()
    threeCharts(db)
    expect(healthRows(db, { codes: [], offset: 0, limit: 100 }).total).toBe(0)
  })

  it('carries no catalog row for a chart the library scan never indexed', () => {
    const db = open()
    replaceHealthReport(
      db,
      [
        reading(
          '/lib/corrupt.sng',
          [
            {
              chartPath: '/lib/corrupt.sng',
              kind: 'chart',
              code: 'scanFailed',
              description: 'Not a .sng file'
            }
          ],
          null
        )
      ],
      LINUX
    )
    expect(healthRows(db, { offset: 0, limit: 100 }).rows[0].chart).toBeNull()
  })
})

describe('writing one chart at a time', () => {
  it('replaces that chart alone and leaves the others as they were', () => {
    const db = open()
    threeCharts(db)
    writeHealthReadings(db, [reading('/lib/broken', [shortSustain('/lib/broken', 1)])], {
      platform: 'linux',
      now: 5_000
    })

    const summary = healthSummary(db)
    expect(summary.brokenCharts).toBe(0)
    // One sustain left on the repaired chart, and the cover chart's two notes untouched.
    expect(summary.bySeverity.quality).toEqual({ charts: 2, findings: 3 })
    // A repair is not a check: when the library was last checked has not moved.
    expect(summary.checkedAt).toBe(1_000)
    expect(healthRows(db, { path: '/lib/cover', offset: 0, limit: 100 }).total).toBe(2)
  })

  it('keeps a chart that came back clean as a checked chart', () => {
    const db = open()
    threeCharts(db)
    writeHealthReadings(db, [reading('/lib/broken', [])], LINUX)

    expect(healthSummary(db).chartsChecked).toBe(3)
    expect(healthMarks(db, ['/lib/broken'])[0].worst).toBeNull()
  })
})

describe('which charts are due a read', () => {
  it('is every chart in the catalog until something has been read', () => {
    const db = open()
    addChart(db, '/lib/a', { folderHash: 'aaa' })
    addChart(db, '/lib/b.sng', { folderHash: '123.5' })
    expect(dueCharts(db)).toEqual([
      { path: '/lib/a', type: 'folder' },
      { path: '/lib/b.sng', type: 'sng' }
    ])
    expect(catalogPaths(db).sort()).toEqual(['/lib/a', '/lib/b.sng'])
  })

  /**
   * The four ways a chart is due and the one way it is not. This is the rule the check after a
   * scan skips by, so each line is a claim: only a reading taken by this version of the check,
   * against the very stamp the scanner last wrote, lets a chart go unread.
   */
  it('is every chart whose reading cannot vouch for what the scanner last saw', () => {
    const db = open()
    for (const path of ['/lib/current', '/lib/changed', '/lib/repaired', '/lib/old', '/lib/new']) {
      addChart(db, path, { folderHash: 'stamp-now' })
    }
    writeHealthReadings(
      db,
      [
        reading('/lib/current', [], 'stamp-now'),
        reading('/lib/changed', [], 'stamp-before'),
        // What a repair writes: rows with nothing to vouch for them.
        reading('/lib/repaired', [], null),
        reading('/lib/old', [], 'stamp-now')
      ],
      LINUX
    )
    db.prepare('UPDATE chart_health SET checkVersion = ? WHERE path = ?').run(
      ISSUE_CHECK_VERSION - 1,
      '/lib/old'
    )

    expect(
      dueCharts(db)
        .map((chart) => chart.path)
        .sort()
    ).toEqual(['/lib/changed', '/lib/new', '/lib/old', '/lib/repaired'])
  })

  it('is nothing once every chart has been read against its stamp', () => {
    const db = open()
    addChart(db, '/lib/a', { folderHash: 'aaa' })
    writeHealthReadings(db, [reading('/lib/a', [noAudio('/lib/a')], 'aaa')], LINUX)
    expect(dueCharts(db)).toEqual([])
  })

  it('vouches for one chart only with a stamp taken by this version of the check', () => {
    const db = open()
    writeHealthReadings(
      db,
      [
        reading('/lib/stamped', [], 'aaa'),
        reading('/lib/repaired', [], null),
        reading('/lib/old', [], 'bbb')
      ],
      LINUX
    )
    db.prepare('UPDATE chart_health SET checkVersion = ? WHERE path = ?').run(
      ISSUE_CHECK_VERSION - 1,
      '/lib/old'
    )

    expect(readingStamp(db, '/lib/stamped')).toBe('aaa')
    expect(readingStamp(db, '/lib/repaired')).toBeNull()
    expect(readingStamp(db, '/lib/old')).toBeNull()
    expect(readingStamp(db, '/lib/never-read')).toBeNull()
  })
})

describe('how the findings are kept', () => {
  it('keeps one value for a chart however many findings it has, and none for a clean one', () => {
    const db = open()
    threeCharts(db)
    const stored = db
      .prepare(
        `SELECT h.path, COUNT(f.chart) AS kept
				FROM chart_health h LEFT JOIN chart_findings f ON f.chart = h.id
				GROUP BY h.path ORDER BY h.path`
      )
      .all()
    expect(stored).toEqual([
      { path: '/lib/broken', kept: 1 },
      { path: '/lib/clean.sng', kept: 0 },
      { path: '/lib/cover', kept: 1 }
    ])
  })

  it('hands back text exactly as it went in, markup, quotes and other alphabets included', () => {
    const db = open()
    const awkward: ChartIssueRow[] = [
      {
        chartPath: '/lib/a',
        kind: 'folder',
        code: 'badIniLine',
        description: 'Unsupported type of line: "<color=#f00>ｎａｍｅ</color> = \\ \u0000 ☃"'
      },
      { chartPath: '/lib/a', kind: 'metadata', code: 'invalidValue', description: '' }
    ]
    replaceHealthReport(db, [reading('/lib/a', awkward)], LINUX)
    expect(storedIssueReport(db)).toEqual(awkward)
  })

  /**
   * The reason the findings are one deflated value and not a row each. A real chart carries
   * about a hundred charting notes that differ only in a timestamp; as rows that is roughly
   * 20 KB a chart. The bound here is generous and is still a tenth of that.
   */
  it('keeps a hundred charting notes on one chart in under two kilobytes', () => {
    const db = open()
    const notes = Array.from({ length: 110 }, (_, i) => ({
      chartPath: '/lib/a',
      kind: 'chart' as const,
      code: 'babySustain',
      description: `[instrument: guitar, difficulty: expert] [${Math.floor(i / 60)}:${String(i % 60).padStart(2, '0')}.${String((i * 137) % 1000).padStart(3, '0')}]: Sustain is too short.`
    }))
    replaceHealthReport(db, [reading('/lib/a', notes)], LINUX)

    const { bytes } = db.prepare('SELECT LENGTH(findings) AS bytes FROM chart_findings').get() as {
      bytes: number
    }
    expect(bytes).toBeLessThan(2048)
    expect(storedIssueReport(db)).toEqual(notes)
  })

  it('reads a value it cannot open as no findings rather than failing the whole report', () => {
    const db = open()
    threeCharts(db)
    db.prepare(
      `UPDATE chart_findings SET findings = ?
			 WHERE chart = (SELECT id FROM chart_health WHERE path = ?)`
    ).run(Buffer.from('not deflate'), '/lib/broken')

    expect(storedIssueReport(db)).toEqual([bigArt('/lib/cover'), shortSustain('/lib/cover', 9)])
    expect(() => healthRows(db, { offset: 0, limit: 100 })).not.toThrow()
  })

  it("replaces a chart's codes with its findings, leaving none behind from the last reading", () => {
    const db = open()
    threeCharts(db)
    writeHealthReadings(db, [reading('/lib/broken', [bigArt('/lib/broken')])], LINUX)

    const codes = db
      .prepare(
        `SELECT k.code FROM chart_issue_codes k JOIN chart_health h ON h.id = k.chart
				WHERE h.path = '/lib/broken'`
      )
      .all()
    expect(codes).toEqual([{ code: 'albumArtSize' }])
  })
})

describe('a chart that leaves the catalog', () => {
  /**
   * The mutation that proves this can fire: drop `charts_reports_ad` from db.ts and the three
   * assertions after the delete all fail, with the findings, the mark and the count still there.
   */
  it('takes its findings with it, in the statement that removes its row', () => {
    const db = open()
    threeCharts(db)
    deleteChartByPath(db, '/lib/broken')

    expect(storedIssueReport(db)?.some((row) => row.chartPath === '/lib/broken')).toBe(false)
    expect(healthMarks(db, ['/lib/broken'])).toEqual([])
    expect(healthSummary(db).brokenCharts).toBe(0)
    expect(healthSummary(db).chartsChecked).toBe(2)
  })

  it('leaves every other chart alone', () => {
    const db = open()
    threeCharts(db)
    deleteChartByPath(db, '/lib/broken')
    expect(healthRows(db, { path: '/lib/cover', offset: 0, limit: 100 }).total).toBe(2)
  })

  it('is dropped by a prune when it never had a row for the trigger to fire on', () => {
    const db = open()
    addChart(db, '/lib/kept')
    writeHealthReadings(
      db,
      [reading('/lib/kept', [noAudio('/lib/kept')]), reading('/gone.sng', [noAudio('/gone.sng')])],
      LINUX
    )

    expect(pruneHealth(db, new Set(['/lib/kept']))).toBe(1)
    expect(healthSummary(db).chartsChecked).toBe(1)
    expect(healthRows(db, { path: '/gone.sng', offset: 0, limit: 100 }).total).toBe(0)
    expect(pruneHealth(db, new Set(['/lib/kept']))).toBe(0)
  })
})

describe('forgetting one chart', () => {
  it('drops what is stored for that chart, counts included, and nothing else', () => {
    const db = open()
    threeCharts(db)
    dropHealth(db, '/lib/broken')

    const summary = healthSummary(db)
    expect(summary.brokenCharts).toBe(0)
    expect(summary.chartsChecked).toBe(2)
    expect(storedIssueReport(db)?.map((row) => row.chartPath)).toEqual(['/lib/cover', '/lib/cover'])
    expect(healthBreakdown(db).byCode.map((c) => c.code)).not.toContain('noAudio')
  })

  it('does it for a chart the catalog never had a row for', () => {
    // A file nothing can read is reported and never indexed, so no trigger fires for it.
    const db = open()
    replaceHealthReport(db, [reading('/lib/corrupt.sng', [noAudio('/lib/corrupt.sng')])], LINUX)
    expect(healthSummary(db).brokenCharts).toBe(1)
    dropHealth(db, '/lib/corrupt.sng')
    expect(healthSummary(db).brokenCharts).toBe(0)
  })

  it('does nothing for a path it holds nothing about', () => {
    const db = open()
    threeCharts(db)
    dropHealth(db, '/lib/brok')
    expect(healthSummary(db).chartsChecked).toBe(3)
  })
})

describe('regrading when the rules change', () => {
  it('does nothing when the report was graded by these rules on this machine', () => {
    const db = open()
    expect(regradeIfRulesChanged(db, 'linux')).toBe(true)
    expect(regradeIfRulesChanged(db, 'linux')).toBe(false)
  })

  /**
   * `badVideo` is the one finding whose grade depends on the machine: a repair to make on Linux, a
   * note about other platforms everywhere else. A catalog carried from one to the other is the case
   * that makes the stored grade wrong without a single chart having changed, and the regrade is
   * what repairs it from the row's own text.
   */
  it('regrades a report carried to another platform, counts included, without reading a chart', () => {
    const db = open()
    regradeIfRulesChanged(db, 'linux')
    addChart(db, '/lib/a')
    replaceHealthReport(db, [reading('/lib/a', [mp4Video('/lib/a')])], LINUX)
    expect(healthSummary(db).bySeverity.quality).toEqual({ charts: 1, findings: 1 })

    expect(regradeIfRulesChanged(db, 'win32')).toBe(true)

    const summary = healthSummary(db)
    expect(summary.bySeverity.quality).toEqual({ charts: 0, findings: 0 })
    expect(summary.bySeverity.portability).toEqual({ charts: 1, findings: 1 })
    expect(healthMarks(db, ['/lib/a'])[0]).toMatchObject({
      blocking: 0,
      portability: 1,
      worst: 'portability'
    })
    expect(healthRowsFor(db, { offset: 0, limit: 1 }, 'win32').rows[0]).toMatchObject({
      severity: 'portability',
      group: 'portability',
      // Still repairable: the conversion is offered on every platform.
      fixable: 'badVideo'
    })
    // The rows themselves are untouched. Only Encore's reading of them moved.
    expect(storedIssueReport(db)).toEqual([mp4Video('/lib/a')])
  })

  it('leaves the time of the last check alone, because nothing was checked', () => {
    const db = open()
    regradeIfRulesChanged(db, 'linux')
    addChart(db, '/lib/a')
    replaceHealthReport(db, [reading('/lib/a', [mp4Video('/lib/a')])], LINUX)
    regradeIfRulesChanged(db, 'win32')
    expect(healthSummary(db).checkedAt).toBe(1_000)
  })
})

/**
 * The teeth behind `HEALTH_GRADING_VERSION`.
 *
 * Stored findings carry the grade they were given when they were written. A change to how a
 * finding is graded therefore has to be announced, or every catalog keeps the old grades until
 * each chart happens to be read again. The announcement is a bump of that constant; this digest
 * is what makes forgetting it a red suite. It covers every code scan-chart can raise, both
 * flavours of the one code graded by its text, all three platform answers, and whether Encore
 * offers a repair.
 *
 * When this fails, the rules in shared/issue-labels.ts or shared/issue-fixes.ts have changed
 * what they say about some finding. Bump `HEALTH_GRADING_VERSION` in catalog/health.ts, then
 * put the new digest and the new version here.
 */
describe('the grading rules a stored report depends on', () => {
  const CODES: [ChartIssueRow['kind'], string, string][] = [
    ['folder', 'noMetadata', ''],
    ['folder', 'invalidIni', '"notes.ini" is not named "song.ini".'],
    ['folder', 'invalidMetadata', ''],
    ['folder', 'badIniLine', ''],
    ['folder', 'multipleIniFiles', ''],
    ['folder', 'noAlbumArt', ''],
    ['folder', 'albumArtSize', ''],
    ['folder', 'badAlbumArt', ''],
    ['folder', 'multipleAlbumArt', ''],
    ['folder', 'noAudio', ''],
    ['folder', 'invalidAudio', ''],
    ['folder', 'badAudio', ''],
    ['folder', 'multipleAudio', ''],
    ['folder', 'noChart', ''],
    ['folder', 'invalidChart', ''],
    ['folder', 'badChart', ''],
    ['folder', 'multipleChart', ''],
    ['folder', 'badVideo', '"video.mp4" will not work on Linux and should be converted to .webm.'],
    ['folder', 'multipleVideo', ''],
    ['metadata', 'missingValue', 'Metadata is missing the "name" property.'],
    ['metadata', 'missingValue', 'Metadata is missing a "diff_guitar" value.'],
    ['metadata', 'invalidValue', ''],
    ['metadata', 'extraValue', 'Metadata contains "diff_keys", but keys is not charted.'],
    ['metadata', 'extraValue', 'something scan-chart did not write'],
    ['chart', 'misalignedTimeSignature', ''],
    ['chart', 'noNotes', ''],
    ['chart', 'noExpert', ''],
    ['chart', 'difficultyNotReduced', ''],
    ['chart', 'isDefaultBPM', ''],
    ['chart', 'noSections', ''],
    ['chart', 'badEndEvent', ''],
    ['chart', 'smallLeadingSilence', ''],
    ['chart', 'noStarPower', ''],
    ['chart', 'emptyStarPower', ''],
    ['chart', 'badStarPower', ''],
    ['chart', 'emptySoloSection', ''],
    ['chart', 'noDrumActivationLanes', ''],
    ['chart', 'emptyFlexLane', ''],
    ['chart', 'difficultyForbiddenNote', ''],
    ['chart', 'invalidChord', ''],
    ['chart', 'brokenNote', ''],
    ['chart', 'badSustainGap', ''],
    ['chart', 'babySustain', ''],
    ['chart', 'scanFailed', ''],
    ['chart', 'aCodeNobodyHasSeenYet', '']
  ]

  it('are the rules version 2 was written against', () => {
    const lines: string[] = []
    for (const platform of ['linux', 'win32', 'darwin']) {
      for (const [kind, code, description] of CODES) {
        const { severity, group } = explainIssue(code, description, platform)
        const fixable = fixForRow({ kind, code, description })?.actionCode ?? '-'
        lines.push([platform, kind, code, description, severity, group, fixable].join('|'))
      }
    }
    const digest = createHash('sha256').update(lines.join('\n')).digest('hex')

    expect({ version: HEALTH_GRADING_VERSION, digest }).toEqual({
      version: 2,
      digest: 'e62782c25dd076f8e35662b4b41f5ac0792629640d0e90ed54eb10d156517f3c'
    })
  })
})

describe('recording that a check finished', () => {
  it('says when and which kind', () => {
    const db = open()
    markHealthChecked(db, 7_000, 'incremental')
    expect(healthSummary(db)).toMatchObject({ checkedAt: 7_000, checkedKind: 'incremental' })
    markHealthChecked(db, 9_000, 'full')
    expect(healthSummary(db)).toMatchObject({ checkedAt: 9_000, checkedKind: 'full' })
  })
})
