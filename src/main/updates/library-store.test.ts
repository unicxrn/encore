import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { addLocalChart } from '../../../test/helpers/fake-chorus'
import { tmpDir } from '../../../test/helpers/tmp'
import type { ChartVerdict, LocalChartIdentity, RemoteChart } from '../../shared/updates'
import { openCatalog, type CatalogDb } from '../catalog/db'
import { deleteChartByPath } from '../catalog/queries'
import {
  expireVerdicts,
  localCharts,
  forgetIgnoredOffers,
  ignoredCount,
  ignoreOffers,
  outdatedCharts,
  storedOffer,
  outdatedCount,
  readRunRecord,
  recordAutoStart,
  recordDeltaWatermark,
  recordRunEnd,
  storedVerdicts,
  updateMarks,
  writeVerdicts
} from './library-store'

function open(): CatalogDb {
  return openCatalog(join(tmpDir('updates-store'), 'catalog.db'))
}

const local = (path: string, chartHash: string | null = 'local-hash'): LocalChartIdentity => ({
  path,
  name: 'Song',
  artist: 'Artist',
  charter: 'Charter',
  chartHash,
  tempoMapHash: null
})

const remote = (fields: Partial<RemoteChart> = {}): RemoteChart => ({
  chartId: 7,
  name: 'Song',
  artist: 'Artist',
  charter: 'Charter',
  chartHash: 'remote-hash',
  md5: 'a'.repeat(32),
  modifiedTime: '2026-12-12T00:00:00.000Z',
  tempoMapHash: null,
  noteCount: 1200,
  hasVideoBackground: true,
  ...fields
})

const alternate = (path: string, alternates = [remote()]): ChartVerdict => ({
  kind: 'alternate',
  local: local(path),
  alternates
})

function seed(db: CatalogDb, ...paths: string[]): void {
  for (const path of paths) {
    addLocalChart(db, { path, name: 'Song', charter: 'Charter', chartHash: 'local-hash' })
  }
}

describe('stored verdicts', () => {
  it('reads the catalog in the fields the matcher takes', () => {
    const db = open()
    addLocalChart(db, {
      path: '/lib/a.sng',
      name: 'Song',
      charter: 'Charter',
      chartHash: 'h',
      tempoMapHash: 't'
    })
    expect(localCharts(db)).toEqual([
      {
        path: '/lib/a.sng',
        name: 'Song',
        artist: 'Artist',
        charter: 'Charter',
        chartHash: 'h',
        tempoMapHash: 't'
      }
    ])
  })

  it('keeps a verdict with the notes it was about and when it was reached', () => {
    const db = open()
    seed(db, '/lib/a.sng', '/lib/b.sng')
    writeVerdicts(
      db,
      [{ kind: 'current', local: local('/lib/a.sng') }, alternate('/lib/b.sng')],
      5_000
    )

    expect(storedVerdicts(db).get('/lib/a.sng')).toEqual({
      chartHash: 'local-hash',
      verdict: 'current',
      checkedAt: 5_000
    })
    expect(storedVerdicts(db).get('/lib/b.sng')?.verdict).toBe('alternate')
  })

  it('replaces an older verdict about the same chart', () => {
    const db = open()
    seed(db, '/lib/a.sng')
    writeVerdicts(db, [alternate('/lib/a.sng')], 1_000)
    writeVerdicts(db, [{ kind: 'current', local: local('/lib/a.sng') }], 2_000)

    expect(storedVerdicts(db).get('/lib/a.sng')).toMatchObject({
      verdict: 'current',
      checkedAt: 2_000
    })
    expect(outdatedCount(db)).toBe(0)
  })

  it('drops a verdict about a chart with no hash, which has nothing to be recorded against', () => {
    const db = open()
    addLocalChart(db, { path: '/lib/a.sng', name: 'Song', charter: 'Charter', chartHash: null })
    writeVerdicts(db, [{ kind: 'unknown', local: local('/lib/a.sng', null) }], 1_000)
    expect(storedVerdicts(db).size).toBe(0)
  })

  it('writes nothing for a chart that has left the catalog while Chorus was being asked', () => {
    const db = open()
    writeVerdicts(db, [alternate('/lib/removed.sng')], 1_000)
    expect(storedVerdicts(db).size).toBe(0)
  })

  it('survives the catalog being closed and opened again', () => {
    const file = join(tmpDir('updates-reopen'), 'catalog.db')
    const first = openCatalog(file)
    seed(first, '/lib/a.sng')
    writeVerdicts(first, [alternate('/lib/a.sng')], 1_000)
    recordRunEnd(first, 2_000, 'complete')
    first.close()

    const second = openCatalog(file)
    expect(outdatedCount(second)).toBe(1)
    expect(readRunRecord(second).lastCompleteAt).toBe(2_000)
  })
})

describe('what counts as outdated', () => {
  it('lists an outdated chart with its catalog row and what is on offer', () => {
    const db = open()
    seed(db, '/lib/a.sng')
    writeVerdicts(db, [alternate('/lib/a.sng')], 5_000)

    expect(outdatedCharts(db)).toEqual([
      {
        path: '/lib/a.sng',
        chartType: 'sng',
        name: 'Song',
        artist: 'Artist',
        charter: 'Charter',
        albumArtMd5: null,
        checkedAt: 5_000,
        noteCount: 0,
        hasVideo: false,
        offers: [remote()]
      }
    ])
    expect(outdatedCount(db)).toBe(1)
  })

  it('does not list a chart Chorus still serves, or one it has never heard of', () => {
    const db = open()
    seed(db, '/lib/a.sng', '/lib/b.sng')
    writeVerdicts(
      db,
      [
        { kind: 'current', local: local('/lib/a.sng') },
        { kind: 'unknown', local: local('/lib/b.sng') }
      ],
      1_000
    )
    expect(outdatedCharts(db)).toEqual([])
    expect(outdatedCount(db)).toBe(0)
  })

  /**
   * The answer to "a stale badge restored from disk". An offer is a claim about one set of
   * notes. Once the chart holds other notes, because the user took the update or edited the
   * chart, the stored row describes something that is not on disk and has to count for nothing.
   *
   * Mutation: drop `AND c.chartHash = u.chartHash` from the three reads and all three
   * assertions fail.
   */
  it('stops counting an offer the moment the chart holds other notes', () => {
    const db = open()
    seed(db, '/lib/a.sng')
    writeVerdicts(db, [alternate('/lib/a.sng')], 1_000)

    db.prepare('UPDATE charts SET chartHash = ? WHERE path = ?').run('new-notes', '/lib/a.sng')

    expect(outdatedCharts(db)).toEqual([])
    expect(outdatedCount(db)).toBe(0)
    expect(updateMarks(db, ['/lib/a.sng'])).toEqual([])
  })

  it('forgets a chart with its catalog row', () => {
    const db = open()
    seed(db, '/lib/a.sng', '/lib/b.sng')
    writeVerdicts(db, [alternate('/lib/a.sng'), alternate('/lib/b.sng')], 1_000)

    deleteChartByPath(db, '/lib/a.sng')

    expect(storedVerdicts(db).has('/lib/a.sng')).toBe(false)
    expect(outdatedCount(db)).toBe(1)
  })

  it('leaves out an offer whose stored uploads do not read as a list', () => {
    const db = open()
    seed(db, '/lib/a.sng')
    writeVerdicts(db, [alternate('/lib/a.sng')], 1_000)
    db.prepare('UPDATE chart_updates SET alternates = ?').run('not json')

    expect(outdatedCharts(db)).toEqual([])
    expect(outdatedCount(db)).toBe(0)
  })

  it('lists by the name on screen', () => {
    const db = open()
    addLocalChart(db, { path: '/lib/1.sng', name: 'zebra', charter: 'C', chartHash: 'h' })
    addLocalChart(db, { path: '/lib/2.sng', name: 'Apple', charter: 'C', chartHash: 'h' })
    const of = (path: string): ChartVerdict => ({
      kind: 'alternate',
      local: { ...local(path), chartHash: 'h' },
      alternates: [remote()]
    })
    writeVerdicts(db, [of('/lib/1.sng'), of('/lib/2.sng')], 1_000)

    expect(outdatedCharts(db).map((c) => c.name)).toEqual(['Apple', 'zebra'])
  })
})

describe('which versions are still on offer', () => {
  const other = remote({ chartHash: 'other-hash', md5: 'b'.repeat(32) })

  it('counts the notes on disk the way Chorus counts its own', () => {
    const db = open()
    seed(db, '/lib/a.sng')
    db.prepare('UPDATE charts SET noteCounts = ?, hasVideo = 1').run(
      JSON.stringify([
        { instrument: 'guitar', difficulty: 'expert', count: 900 },
        { instrument: 'bass', difficulty: 'expert', count: 300 }
      ])
    )
    writeVerdicts(db, [alternate('/lib/a.sng')], 1_000)
    expect(outdatedCharts(db)).toMatchObject([{ noteCount: 1200, hasVideo: true }])
  })

  /**
   * Keep both leaves the old copy with its verdict and puts the version it was offered in the
   * library. Listing it again would ask the user the question they have just answered.
   *
   * Mutation: drop the NOT IN clause from `openOffers` and both halves fail.
   */
  it('leaves out a version the library already holds, wherever it is', () => {
    const db = open()
    seed(db, '/lib/a.sng')
    writeVerdicts(db, [alternate('/lib/a.sng', [remote(), other])], 1_000)
    addLocalChart(db, { path: '/lib/b', name: 'Song', charter: 'Charter', chartHash: 'other-hash' })
    expect(outdatedCharts(db).map((c) => c.offers.map((o) => o.chartHash))).toEqual([
      ['remote-hash']
    ])

    addLocalChart(db, { path: '/lib/c', name: 'x', charter: 'y', chartHash: 'remote-hash' })
    expect(outdatedCharts(db)).toEqual([])
    expect(outdatedCount(db)).toBe(0)
  })

  it('stops listing what was ignored, says how many, and lists it again when asked', () => {
    const db = open()
    seed(db, '/lib/a.sng')
    writeVerdicts(db, [alternate('/lib/a.sng', [remote(), other])], 1_000)
    ignoreOffers(db, '/lib/a.sng', 2_000)
    ignoreOffers(db, '/lib/a.sng', 3_000)
    expect(outdatedCharts(db)).toEqual([])
    expect([outdatedCount(db), ignoredCount(db)]).toEqual([0, 1])

    forgetIgnoredOffers(db)
    expect([outdatedCount(db), ignoredCount(db)]).toEqual([1, 0])
  })

  it('lists a version that appears after the others were ignored', () => {
    const db = open()
    seed(db, '/lib/a.sng')
    writeVerdicts(db, [alternate('/lib/a.sng')], 1_000)
    ignoreOffers(db, '/lib/a.sng', 2_000)
    writeVerdicts(db, [alternate('/lib/a.sng', [remote(), other])], 3_000)
    expect(outdatedCharts(db).flatMap((c) => c.offers)).toEqual([other])
    expect(ignoredCount(db)).toBe(0)
  })

  it('ignores for one chart and not for another offered the same version', () => {
    const db = open()
    seed(db, '/lib/a.sng')
    addLocalChart(db, { path: '/lib/b', name: 'Song', charter: 'Charter', chartHash: 'second' })
    const second: ChartVerdict = {
      kind: 'alternate',
      local: local('/lib/b', 'second'),
      alternates: [remote()]
    }
    writeVerdicts(db, [alternate('/lib/a.sng'), second], 1_000)
    ignoreOffers(db, '/lib/a.sng', 2_000)
    expect(outdatedCharts(db).map((c) => c.path)).toEqual(['/lib/b'])
  })

  it('finds an offer by chart and upload, and nothing that is not one', () => {
    const db = open()
    seed(db, '/lib/a.sng', '/lib/b.sng')
    writeVerdicts(
      db,
      [alternate('/lib/a.sng'), { kind: 'current', local: local('/lib/b.sng') }],
      1_000
    )
    const md5 = 'a'.repeat(32)
    expect(storedOffer(db, '/lib/a.sng', md5)).toEqual({
      local: { path: '/lib/a.sng', chartType: 'sng', chartHash: 'local-hash' },
      remote: remote()
    })
    expect(storedOffer(db, '/lib/a.sng', 'c'.repeat(32))).toBeNull()
    expect(storedOffer(db, '/lib/b.sng', md5)).toBeNull()
    expect(storedOffer(db, '/lib/gone.sng', md5)).toBeNull()
    db.prepare("UPDATE charts SET chartHash = 'edited' WHERE path = '/lib/a.sng'").run()
    expect(storedOffer(db, '/lib/a.sng', md5)).toBeNull()
  })
})

describe('marks for a page of charts', () => {
  it('answers for the charts that have a verdict and leaves the rest out', () => {
    const db = open()
    seed(db, '/lib/a.sng', '/lib/b.sng', '/lib/c.sng')
    writeVerdicts(
      db,
      [
        alternate('/lib/a.sng', [remote(), remote({ chartHash: 'other', chartId: 8 })]),
        { kind: 'current', local: local('/lib/b.sng') }
      ],
      3_000
    )

    const marks = updateMarks(db, ['/lib/a.sng', '/lib/b.sng', '/lib/c.sng'])
    expect(marks).toEqual([
      { path: '/lib/a.sng', verdict: 'alternate', checkedAt: 3_000, offers: 2 },
      { path: '/lib/b.sng', verdict: 'current', checkedAt: 3_000, offers: 0 }
    ])
  })

  it('answers an empty page with nothing', () => {
    expect(updateMarks(open(), [])).toEqual([])
  })
})

describe('making verdicts due again', () => {
  it('ages every verdict but an offer, which has a schedule of its own', () => {
    const db = open()
    seed(db, '/lib/a.sng', '/lib/b.sng')
    writeVerdicts(
      db,
      [{ kind: 'current', local: local('/lib/a.sng') }, alternate('/lib/b.sng')],
      9_000
    )

    expireVerdicts(db)

    expect(storedVerdicts(db).get('/lib/a.sng')?.checkedAt).toBe(0)
    expect(storedVerdicts(db).get('/lib/b.sng')?.checkedAt).toBe(9_000)
  })

  it('ages only the charts it is given', () => {
    const db = open()
    seed(db, '/lib/a.sng', '/lib/b.sng')
    writeVerdicts(
      db,
      [
        { kind: 'current', local: local('/lib/a.sng') },
        { kind: 'current', local: local('/lib/b.sng') }
      ],
      9_000
    )

    expireVerdicts(db, ['/lib/a.sng'])

    expect(storedVerdicts(db).get('/lib/a.sng')?.checkedAt).toBe(0)
    expect(storedVerdicts(db).get('/lib/b.sng')?.checkedAt).toBe(9_000)
  })
})

describe('what is remembered about the runs', () => {
  it('knows nothing before the first one', () => {
    expect(readRunRecord(open())).toEqual({
      lastRunAt: null,
      lastOutcome: null,
      lastCompleteAt: null,
      lastAutoAt: null,
      deltaWatermark: null
    })
  })

  it('records how a run ended, and a complete one separately', () => {
    const db = open()
    recordRunEnd(db, 1_000, 'complete')
    recordRunEnd(db, 2_000, 'budget')
    recordAutoStart(db, 1_500)
    recordDeltaWatermark(db, 1_400)

    expect(readRunRecord(db)).toEqual({
      lastRunAt: 2_000,
      lastOutcome: 'budget',
      lastCompleteAt: 1_000,
      lastAutoAt: 1_500,
      deltaWatermark: 1_400
    })
  })

  it('reads a stored outcome it does not recognise as none', () => {
    const db = open()
    db.prepare(
      `INSERT INTO catalog_meta (key, value) VALUES ('updates.lastOutcome', 'exploded')`
    ).run()
    expect(readRunRecord(db).lastOutcome).toBeNull()
  })
})
