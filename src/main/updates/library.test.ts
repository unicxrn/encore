import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  addLocalChart,
  fakeChorus,
  upload,
  type FakeChorus,
  type FakeUpload
} from '../../../test/helpers/fake-chorus'
import { tmpDir } from '../../../test/helpers/tmp'
import type { UpdateLibraryStatus } from '../../shared/updates'
import { openCatalog, type CatalogDb } from '../catalog/db'
import { AUTO_INTERVAL_MS, AUTO_REQUEST_BUDGET, LibraryUpdateCheck } from './library'
import { outdatedCharts, storedVerdicts, updateMarks } from './library-store'

const DAY = 24 * 60 * 60 * 1000
/** 2026-12-01T00:00:00Z, so the fake's ISO times and this clock can be compared by eye. */
const START = Date.parse('2026-12-01T00:00:00.000Z')

interface Rig {
  db: CatalogDb
  chorus: FakeChorus
  check: LibraryUpdateCheck
  clock: { now: number }
  statuses: UpdateLibraryStatus[]
  /** How long the check slept in all, which is the time a real run would have taken. */
  slept: () => number
  /** Requests since the last call. */
  spent: () => number
}

function rig(): Rig {
  const db = openCatalog(join(tmpDir('library-updates'), 'catalog.db'))
  const clock = { now: START }
  const chorus = fakeChorus(clock)
  // A window that reset long ago and a full budget: the rate limit is out of the way unless a
  // test puts it in the way.
  chorus.remaining = 1_000_000
  const statuses: UpdateLibraryStatus[] = []
  let slept = 0
  let counted = 0
  const check = new LibraryUpdateCheck({
    db,
    fetchFn: chorus.fetchFn,
    now: () => clock.now,
    sleep: async (ms, signal) => {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
      slept += ms
      clock.now += ms
    },
    onStatus: (status) => statuses.push(status)
  })
  return {
    db,
    chorus,
    check,
    clock,
    statuses,
    slept: () => slept,
    spent: () => {
      const spent = chorus.requests.length - counted
      counted = chorus.requests.length
      return spent
    }
  }
}

/** A chart in the library and the same notes on Chorus. */
function owned(r: Rig, charter: string, name: string, extra: Partial<FakeUpload> = {}): string {
  const path = `/lib/${charter} - ${name}.sng`
  const served = upload({ charter, name, ...extra })
  r.chorus.uploads.push(served)
  addLocalChart(r.db, { path, name, charter, chartHash: served.chartHash })
  return path
}

/** `count` uploads by one charter that the library does not hold. */
function catalogue(r: Rig, charter: string, count: number): void {
  for (let i = 0; i < count; i++) r.chorus.uploads.push(upload({ charter, name: `Other ${i}` }))
}

const verdictOf = (r: Rig, path: string): string | undefined =>
  storedVerdicts(r.db).get(path)?.verdict

describe('the first run over a library', () => {
  it('settles every chart a small charter has in the library with one request', async () => {
    const r = rig()
    const paths = [1, 2, 3, 4, 5].map((i) => owned(r, 'Wagsii', `Song ${i}`))
    catalogue(r, 'Wagsii', 40)

    const status = await r.check.check({ auto: false })

    expect(r.spent()).toBe(1)
    expect(r.chorus.requests[0]).toMatchObject({ charter: 'Wagsii', name: null, page: 1 })
    expect(paths.map((path) => verdictOf(r, path))).toEqual(new Array(5).fill('current'))
    expect(status).toMatchObject({
      lastOutcome: 'complete',
      checkable: 5,
      checked: 5,
      outdated: 0,
      due: 0,
      running: null
    })
  })

  it('asks about a charter with one chart in the library by that chart, in a few kilobytes', async () => {
    const r = rig()
    owned(r, 'Harmonix', 'Psychobilly Freakout')
    catalogue(r, 'Harmonix', 2_600)

    await r.check.check({ auto: false })

    expect(r.spent()).toBe(1)
    expect(r.chorus.requests[0]).toMatchObject({
      charter: 'Harmonix',
      name: 'Psychobilly Freakout'
    })
  })

  /**
   * A prolific charter and a few of their charts. Paging 27 pages to settle three charts would
   * be nine times the requests asking by name costs, so after the first page (which is how the
   * check learns there are 27) it asks by name for whatever that page did not already prove.
   */
  it('does not page a prolific charter for the sake of a few charts', async () => {
    const r = rig()
    catalogue(r, 'Harmonix', 2_600)
    const paths = ['A', 'B', 'C'].map((name) => owned(r, 'Harmonix', name))

    await r.check.check({ auto: false })

    // One page of the charter, then one request for each of the three titles.
    expect(r.chorus.requests.map((q) => q.name)).toEqual([null, 'A', 'B', 'C'])
    expect(paths.map((path) => verdictOf(r, path))).toEqual(['current', 'current', 'current'])
  })

  it('takes for free whatever the first page of a prolific charter already proves', async () => {
    const r = rig()
    // Uploaded first, so they are on the first page of the charter's list.
    const early = ['A', 'B'].map((name) => owned(r, 'Harmonix', name))
    catalogue(r, 'Harmonix', 2_600)
    const late = owned(r, 'Harmonix', 'Z')

    await r.check.check({ auto: false })

    expect(r.chorus.requests.map((q) => q.name)).toEqual([null, 'Z'])
    expect([...early, late].map((path) => verdictOf(r, path))).toEqual([
      'current',
      'current',
      'current'
    ])
  })

  /**
   * Only `current` may be concluded from part of a charter's list. Here the first page holds
   * another cut of the user's song and not the user's own, which sits two pages on: read as
   * the whole list, that page says "other notes are served and yours are not", which is the
   * definition of outdated and is false.
   *
   * Mutation: settle every chart from the first page in `settleCharter` and this chart is
   * stored as outdated.
   */
  it("never calls a chart outdated from part of a charter's list", async () => {
    const r = rig()
    r.chorus.uploads.push(upload({ charter: 'Prolific', name: 'Mine', chartHash: 'other-cut' }))
    catalogue(r, 'Prolific', 250)
    const mine = owned(r, 'Prolific', 'Mine')
    const also = owned(r, 'Prolific', 'Also Mine')

    const status = await r.check.check({ auto: false })

    expect(verdictOf(r, mine)).toBe('current')
    expect(verdictOf(r, also)).toBe('current')
    expect(status.outdated).toBe(0)
  })

  it('leaves a chart due when its own title has more uploads than the check will read', async () => {
    const r = rig()
    // Three pages under one title by one charter, which is past what one chart is worth.
    for (let i = 0; i < 250; i++)
      r.chorus.uploads.push(upload({ charter: 'Prolific', name: 'Mine' }))
    addLocalChart(r.db, {
      path: '/lib/mine.sng',
      name: 'Mine',
      charter: 'Prolific',
      chartHash: 'not-in-the-first-two-pages'
    })

    const status = await r.check.check({ auto: false })

    // Absent from the part that was read is not absent, so no verdict is stored at all.
    expect(verdictOf(r, '/lib/mine.sng')).toBeUndefined()
    expect(status.outdated).toBe(0)
  })

  it('pages a charter when the library holds more of their charts than they have pages', async () => {
    const r = rig()
    catalogue(r, 'Prolific', 250)
    // Spread through the charter's list, so the first page cannot settle them.
    for (let i = 0; i < 12; i++) {
      owned(r, 'Prolific', `Mine ${i}`)
      catalogue(r, 'Prolific', 4)
    }

    await r.check.check({ auto: false })

    // 310 uploads is four pages, against twelve titles asked for one at a time.
    expect(r.chorus.requests.map((q) => [q.name, q.page])).toEqual([
      [null, 1],
      [null, 2],
      [null, 3],
      [null, 4]
    ])
    expect(r.check.status().checked).toBe(12)
  })

  it('asks once for two copies of one chart', async () => {
    const r = rig()
    const served = upload({ charter: 'Solo', name: 'Twice' })
    r.chorus.uploads.push(served)
    for (const path of ['/lib/a.sng', '/lib/copy/a.sng']) {
      addLocalChart(r.db, { path, name: 'Twice', charter: 'Solo', chartHash: served.chartHash })
    }

    await r.check.check({ auto: false })

    expect(r.spent()).toBe(1)
    expect(verdictOf(r, '/lib/a.sng')).toBe('current')
    expect(verdictOf(r, '/lib/copy/a.sng')).toBe('current')
  })

  it('spends nothing on a chart with no hash, no charter or no title', async () => {
    const r = rig()
    addLocalChart(r.db, { path: '/lib/a', name: 'Song', charter: 'C', chartHash: null })
    addLocalChart(r.db, { path: '/lib/b', name: 'Song', charter: '  ', chartHash: 'h' })
    addLocalChart(r.db, { path: '/lib/c', name: null, charter: 'C', chartHash: 'h' })

    const status = await r.check.check({ auto: false })

    expect(r.spent()).toBe(0)
    expect(status).toMatchObject({ checkable: 0, checked: 0, lastOutcome: 'complete' })
  })

  it('does not walk what changed, because with no verdicts there is nothing it could add', async () => {
    const r = rig()
    owned(r, 'Solo', 'Song')
    await r.check.check({ auto: false })
    expect(r.chorus.requests.some((q) => q.modifiedAfter !== null)).toBe(false)
  })

  it('groups two spellings of one charter that differ only in case', async () => {
    const r = rig()
    const a = owned(r, 'Wagsii', 'One')
    r.chorus.uploads.push(upload({ charter: 'Wagsii', name: 'Two', chartHash: 'two' }))
    addLocalChart(r.db, { path: '/lib/two.sng', name: 'Two', charter: 'WAGSII', chartHash: 'two' })

    await r.check.check({ auto: false })

    expect(r.spent()).toBe(1)
    expect(verdictOf(r, a)).toBe('current')
    expect(verdictOf(r, '/lib/two.sng')).toBe('current')
  })
})

describe('the verdicts it stores', () => {
  it('calls a chart outdated when Chorus serves other notes for it and no longer serves these', async () => {
    const r = rig()
    addLocalChart(r.db, {
      path: '/lib/old.sng',
      name: 'Hypa Hypa',
      charter: 'Wagsii',
      chartHash: 'old'
    })
    const revised = upload({ charter: 'Wagsii', name: 'Hypa Hypa', chartHash: 'new' })
    r.chorus.uploads.push(revised)

    const status = await r.check.check({ auto: false })

    expect(status.outdated).toBe(1)
    const [chart] = outdatedCharts(r.db, null, () => false)
    expect(chart.path).toBe('/lib/old.sng')
    expect(chart.offers.map((offer) => offer.remote.md5)).toEqual([revised.md5])
  })

  /**
   * The rule is the chart page's, unchanged, and this is the half of it that is easy to get
   * wrong: when Chorus still lists the user's exact notes, a second upload under the same title
   * is not an update. On the library the rule was measured against, treating it as one produced
   * four wrong prompts and no extra right ones.
   */
  it('calls a chart current while Chorus still serves its notes, whatever else is listed', async () => {
    const r = rig()
    const path = owned(r, 'Wagsii', 'Hypa Hypa')
    r.chorus.uploads.push(upload({ charter: 'Wagsii', name: 'Hypa Hypa', chartHash: 'other-cut' }))

    const status = await r.check.check({ auto: false })

    expect(verdictOf(r, path)).toBe('current')
    expect(status.outdated).toBe(0)
  })

  it('calls a chart unknown when Chorus has nothing by that charter under that title', async () => {
    const r = rig()
    addLocalChart(r.db, {
      path: '/lib/mine.sng',
      name: 'My Own Chart',
      charter: 'Me',
      chartHash: 'h'
    })

    const status = await r.check.check({ auto: false })

    expect(verdictOf(r, '/lib/mine.sng')).toBe('unknown')
    expect(status).toMatchObject({ checked: 1, outdated: 0 })
  })

  it('does not match an upload of the same title by the same charter for another artist', async () => {
    const r = rig()
    addLocalChart(r.db, {
      path: '/lib/a.sng',
      name: 'Intro',
      artist: 'Band One',
      charter: 'Solo',
      chartHash: 'mine'
    })
    r.chorus.uploads.push(upload({ charter: 'Solo', name: 'Intro', artist: 'Band Two' }))

    await r.check.check({ auto: false })

    expect(verdictOf(r, '/lib/a.sng')).toBe('unknown')
  })

  it('offers each distinct set of notes once, however many mirrors carry it', async () => {
    const r = rig()
    addLocalChart(r.db, { path: '/lib/old.sng', name: 'Song', charter: 'Solo', chartHash: 'old' })
    r.chorus.uploads.push(
      upload({ charter: 'Solo', name: 'Song', chartHash: 'new', noteCount: 900 }),
      upload({ charter: 'Solo', name: 'Song', chartHash: 'new', noteCount: 900 }),
      upload({ charter: 'Solo', name: 'Song', chartHash: 'newer', noteCount: 950 })
    )

    await r.check.check({ auto: false })

    const [chart] = outdatedCharts(r.db, null, () => false)
    // Most notes first, the order the chart page lists them in.
    expect(chart.offers.map((offer) => offer.remote.chartHash)).toEqual(['newer', 'new'])
    expect(updateMarks(r.db, ['/lib/old.sng'])[0].offers).toBe(2)
  })
})

describe('the daily run of a library that has been checked', () => {
  /** A library of `charters` charters with `each` charts apiece, checked once. */
  async function checked(r: Rig, charters: number, each: number): Promise<string[]> {
    const paths: string[] = []
    for (let c = 0; c < charters; c++) {
      for (let i = 0; i < each; i++) paths.push(owned(r, `Charter ${c}`, `Song ${i}`))
    }
    await r.check.check({ auto: false })
    r.spent()
    return paths
  }

  /**
   * The number the design turns on. A day on, with nothing of the user's changed, the whole
   * check is the walk of what changed on Chorus, and that does not grow with the library: the
   * same single request for 30 charts as for 3,000.
   */
  it('costs one request when nothing of the user changed, whatever the size of the library', async () => {
    for (const [charters, each] of [
      [10, 3],
      [300, 10]
    ]) {
      const r = rig()
      await checked(r, charters, each)
      r.clock.now += DAY
      // Seventy charts by other people, modified since: an ordinary day on Chorus.
      for (let i = 0; i < 70; i++) {
        r.chorus.uploads.push(
          upload({
            charter: 'Somebody Else',
            name: `New ${i}`,
            modifiedTime: new Date(r.clock.now - 3_600_000).toISOString()
          })
        )
      }

      const status = await r.check.check({ auto: true })

      expect(r.spent()).toBe(1)
      expect(r.chorus.requests.at(-1)?.modifiedAfter).not.toBeNull()
      expect(status).toMatchObject({ lastOutcome: 'complete', due: 0, checked: charters * each })
    }
  })

  it('asks about the one chart a change on Chorus touches, and finds it outdated', async () => {
    const r = rig()
    const paths = await checked(r, 10, 3)
    r.clock.now += DAY
    // The charter replaces their upload: the old notes go and new ones arrive, modified today.
    const old = r.chorus.uploads.find((u) => u.charter === 'Charter 4' && u.name === 'Song 1')!
    r.chorus.uploads.splice(r.chorus.uploads.indexOf(old), 1)
    r.chorus.uploads.push(
      upload({
        charter: 'Charter 4',
        name: 'Song 1',
        chartHash: 'revised',
        modifiedTime: new Date(r.clock.now - 3_600_000).toISOString()
      })
    )

    const status = await r.check.check({ auto: true })

    // The walk, then that one title. The other 29 charts cost nothing.
    expect(r.chorus.requests.slice(-2).map((q) => [q.modifiedAfter !== null, q.name])).toEqual([
      [true, null],
      [false, 'Song 1']
    ])
    expect(r.spent()).toBe(2)
    expect(status.outdated).toBe(1)
    expect(outdatedCharts(r.db, null, () => false)[0].path).toBe(
      paths.find((p) => p.includes('Charter 4 - Song 1'))
    )
  })

  it('leaves a chart current when the change is a second upload beside notes still served', async () => {
    const r = rig()
    const paths = await checked(r, 3, 2)
    r.clock.now += DAY
    r.chorus.uploads.push(
      upload({
        charter: 'Charter 1',
        name: 'Song 0',
        chartHash: 'another-cut',
        modifiedTime: new Date(r.clock.now - 3_600_000).toISOString()
      })
    )

    const status = await r.check.check({ auto: true })

    expect(r.spent()).toBe(2)
    expect(status.outdated).toBe(0)
    expect(
      verdictOf(
        r,
        paths.find((p) => p.includes('Charter 1 - Song 0'))!
      )
    ).toBe('current')
  })

  /**
   * What the walk found has to outlive the run that walked. The watermark moves as soon as the
   * walk is done, so a run stopped before it reached a chart the walk touched would otherwise
   * leave that chart with a verdict that looks a day old and a change no later walk will see.
   * The next run here starts three days on, past the overlap, and still asks.
   *
   * Mutation: drop `expireVerdicts(db, [...touched])` and the chart is never asked about again.
   */
  it('still asks about a chart the walk touched when the run was stopped before reaching it', async () => {
    const r = rig()
    const paths = await checked(r, 4, 2)
    const touchedPath = paths.find((p) => p.includes('Charter 2 - Song 1'))!
    const old = r.chorus.uploads.find((u) => u.charter === 'Charter 2' && u.name === 'Song 1')!
    r.chorus.uploads.splice(r.chorus.uploads.indexOf(old), 1)
    r.chorus.uploads.push(
      upload({
        charter: 'Charter 2',
        name: 'Song 1',
        chartHash: 'revised',
        modifiedTime: new Date(START + 3_600_000).toISOString()
      })
    )
    r.clock.now += 5 * DAY
    // Stopped on the first request after the walk, which is the one about the touched chart.
    r.chorus.onRequest = (request) => {
      if (request.modifiedAfter === null) r.check.cancel()
    }
    const stopped = await r.check.check({ auto: false })
    expect(stopped.lastOutcome).toBe('canceled')
    expect(verdictOf(r, touchedPath)).toBe('current')
    r.chorus.onRequest = null
    r.chorus.requests.length = 0

    r.clock.now += 3 * DAY
    const status = await r.check.check({ auto: false })

    // This walk starts after the change, so it is not what found it.
    const walk = r.chorus.requests.find((q) => q.modifiedAfter !== null)!
    expect(Date.parse(walk.modifiedAfter!)).toBeGreaterThan(START + 3_600_000)
    expect(r.chorus.requests.some((q) => q.name === 'Song 1')).toBe(true)
    expect(status.outdated).toBe(1)
  })

  it('walks from the last walk less the overlap, so a late listing is not missed', async () => {
    const r = rig()
    await checked(r, 2, 2)
    const firstRun = START
    r.clock.now += DAY

    await r.check.check({ auto: true })

    const since = Date.parse(r.chorus.requests.at(-1)!.modifiedAfter!)
    expect(since).toBe(firstRun - 2 * DAY)
  })

  it('takes as many pages as a busy stretch needs', async () => {
    const r = rig()
    await checked(r, 2, 2)
    r.clock.now += DAY
    for (let i = 0; i < 250; i++) {
      r.chorus.uploads.push(
        upload({
          charter: 'Somebody Else',
          name: `New ${i}`,
          modifiedTime: new Date(r.clock.now - 3_600_000 + i).toISOString()
        })
      )
    }

    await r.check.check({ auto: true })

    expect(r.spent()).toBe(3)
  })

  it('asks about a chart added to the library since, and nothing else', async () => {
    const r = rig()
    await checked(r, 5, 4)
    r.clock.now += DAY
    owned(r, 'Newcomer', 'Fresh Download')

    await r.check.check({ auto: true })

    expect(r.chorus.requests.slice(-2).map((q) => q.name)).toEqual([null, 'Fresh Download'])
    expect(r.spent()).toBe(2)
  })

  it('asks again about a chart whose notes have changed on disk', async () => {
    const r = rig()
    const [path] = await checked(r, 2, 1)
    r.clock.now += DAY
    r.db.prepare('UPDATE charts SET chartHash = ? WHERE path = ?').run('edited', path)

    const status = await r.check.check({ auto: true })

    // The walk, then the one chart whose stored verdict is about notes it no longer holds.
    expect(r.spent()).toBe(2)
    // The upload Chorus holds is now a different set of notes from the edited chart.
    expect(status.outdated).toBe(1)
  })

  it('asks again about everything once a month has passed', async () => {
    const r = rig()
    await checked(r, 4, 3)
    r.clock.now += 31 * DAY

    await r.check.check({ auto: true })

    // One page of changes (none of them the user's), then one page per charter.
    expect(r.spent()).toBe(5)
    expect(r.check.status().due).toBe(0)
  })

  it('confirms an offer again after a week, and drops it if Chorus has withdrawn it', async () => {
    const r = rig()
    addLocalChart(r.db, { path: '/lib/old.sng', name: 'Song', charter: 'Solo', chartHash: 'old' })
    const revised = upload({ charter: 'Solo', name: 'Song', chartHash: 'new' })
    r.chorus.uploads.push(revised)
    await r.check.check({ auto: false })
    expect(r.check.status().outdated).toBe(1)
    r.spent()

    r.clock.now += 6 * DAY
    await r.check.check({ auto: true })
    expect(r.spent()).toBe(1)

    r.clock.now += 2 * DAY
    r.chorus.uploads.splice(r.chorus.uploads.indexOf(revised), 1)
    const status = await r.check.check({ auto: true })

    expect(r.spent()).toBe(2)
    expect(status.outdated).toBe(0)
    expect(verdictOf(r, '/lib/old.sng')).toBe('unknown')
  })

  it('gives up the walk after a long absence and makes every verdict due instead', async () => {
    const r = rig()
    await checked(r, 3, 2)
    // Ten days away with a very busy index: more than thirty pages of changes.
    r.clock.now += 10 * DAY
    for (let i = 0; i < 3_100; i++) {
      r.chorus.uploads.push(
        upload({
          charter: 'Somebody Else',
          name: `New ${i}`,
          modifiedTime: new Date(r.clock.now - 3_600_000 + i).toISOString()
        })
      )
    }

    await r.check.check({ auto: true })

    // One page to learn the walk is too long, then the sweep: one page per charter.
    expect(r.spent()).toBe(4)
    expect(r.check.status().due).toBe(0)
  })
})

describe('never more than once a day unless asked', () => {
  it('refuses an automatic run inside a day of the last one, without a request', async () => {
    const r = rig()
    owned(r, 'Solo', 'Song')
    await r.check.check({ auto: true })
    r.spent()
    r.clock.now += AUTO_INTERVAL_MS - 1

    expect(r.check.autoDue()).toBe(false)
    const status = await r.check.check({ auto: true })

    expect(r.spent()).toBe(0)
    expect(status.nextAutoAt).toBe(START + AUTO_INTERVAL_MS)
  })

  it('lets one start once the day is up', async () => {
    const r = rig()
    owned(r, 'Solo', 'Song')
    await r.check.check({ auto: true })
    r.spent()
    r.clock.now += AUTO_INTERVAL_MS

    expect(r.check.autoDue()).toBe(true)
    await r.check.check({ auto: true })

    expect(r.spent()).toBe(1)
  })

  it('runs when asked, however recently an automatic run started', async () => {
    const r = rig()
    owned(r, 'Solo', 'Song')
    await r.check.check({ auto: true })
    r.spent()
    r.clock.now += 60_000

    await r.check.check({ auto: false, full: true })

    expect(r.spent()).toBe(1)
  })

  /**
   * The day is counted from when an automatic run STARTED. Counted from its end, a run cut
   * short by a quit would leave no mark, and a large library would be swept from the top at
   * every launch.
   */
  it('counts the day from the start of a run that never finished', async () => {
    const r = rig()
    for (let i = 0; i < 6; i++) owned(r, `Charter ${i}`, 'Song')
    r.chorus.onRequest = () => {
      if (r.chorus.requests.length === 2) r.check.cancel()
    }
    const stopped = await r.check.check({ auto: true })
    expect(stopped.lastOutcome).toBe('canceled')
    r.chorus.onRequest = null
    r.spent()

    await r.check.check({ auto: true })

    expect(r.spent()).toBe(0)
  })

  it('does not count a run the user asked for against the day', async () => {
    const r = rig()
    owned(r, 'Solo', 'Song')
    await r.check.check({ auto: false })
    expect(r.check.autoDue()).toBe(true)
  })
})

describe('the budget of an automatic run', () => {
  it('stops at the budget with charts still due, and says so', async () => {
    const r = rig()
    for (let i = 0; i < AUTO_REQUEST_BUDGET + 50; i++) owned(r, `Charter ${i}`, 'Song')

    const status = await r.check.check({ auto: true })

    expect(r.spent()).toBe(AUTO_REQUEST_BUDGET)
    expect(status).toMatchObject({
      lastOutcome: 'budget',
      checked: AUTO_REQUEST_BUDGET,
      due: 50,
      lastCompleteAt: null
    })
  })

  it('finishes the rest the next day, asking about nothing it already has an answer for', async () => {
    const r = rig()
    for (let i = 0; i < AUTO_REQUEST_BUDGET + 50; i++) owned(r, `Charter ${i}`, 'Song')
    await r.check.check({ auto: true })
    r.spent()
    r.clock.now += DAY

    const status = await r.check.check({ auto: true })

    // The walk of what changed, then the fifty that were left.
    expect(r.spent()).toBe(51)
    expect(status).toMatchObject({ lastOutcome: 'complete', due: 0 })
  })

  it('has no budget when the user asked', async () => {
    const r = rig()
    for (let i = 0; i < AUTO_REQUEST_BUDGET + 50; i++) owned(r, `Charter ${i}`, 'Song')

    const status = await r.check.check({ auto: false })

    expect(r.spent()).toBe(AUTO_REQUEST_BUDGET + 50)
    expect(status.lastOutcome).toBe('complete')
  })

  it('lifts the budget of an automatic run the user joins, instead of starting a second', async () => {
    const r = rig()
    for (let i = 0; i < AUTO_REQUEST_BUDGET + 50; i++) owned(r, `Charter ${i}`, 'Song')
    let joined: Promise<UpdateLibraryStatus> | null = null
    r.chorus.onRequest = () => {
      if (r.chorus.requests.length === 5 && joined === null) {
        joined = r.check.check({ auto: false })
      }
    }

    const status = await r.check.check({ auto: true })

    expect(await joined).toEqual(status)
    expect(r.spent()).toBe(AUTO_REQUEST_BUDGET + 50)
    expect(status.lastOutcome).toBe('complete')
  })

  it('spends the budget on what the screen is showing first: offers, then charts never asked about', async () => {
    const r = rig()
    // An offer, already a week old, among a library that is otherwise a month stale.
    addLocalChart(r.db, { path: '/lib/old.sng', name: 'Song', charter: 'Zed', chartHash: 'old' })
    r.chorus.uploads.push(upload({ charter: 'Zed', name: 'Song', chartHash: 'new' }))
    for (let i = 0; i < 5; i++) owned(r, `Charter ${i}`, 'Song')
    await r.check.check({ auto: false })
    r.spent()
    r.clock.now += 40 * DAY
    owned(r, 'Newcomer', 'Fresh')
    r.chorus.requests.length = 0

    await r.check.check({ auto: false })

    const asked = r.chorus.requests.filter((q) => q.modifiedAfter === null).map((q) => q.charter)
    expect(asked[0]).toBe('Zed')
    expect(asked[1]).toBe('Newcomer')
  })
})

describe('cancelling and resuming', () => {
  it('ends on canceled, keeps every verdict it had reached, and leaves the rest due', async () => {
    const r = rig()
    for (let i = 0; i < 10; i++) owned(r, `Charter ${i}`, 'Song')
    r.chorus.onRequest = () => {
      if (r.chorus.requests.length === 4) r.check.cancel()
    }

    const status = await r.check.check({ auto: false })

    expect(status).toMatchObject({ lastOutcome: 'canceled', checked: 3, due: 7, running: null })
    expect(storedVerdicts(r.db).size).toBe(3)
  })

  it('resumes with the charts it had not reached, and asks about none of the others', async () => {
    const r = rig()
    for (let i = 0; i < 10; i++) owned(r, `Charter ${i}`, 'Song')
    r.chorus.onRequest = () => {
      if (r.chorus.requests.length === 4) r.check.cancel()
    }
    await r.check.check({ auto: false })
    const answered = new Set(r.chorus.requests.slice(0, 3).map((q) => q.charter ?? q.name ?? ''))
    r.chorus.onRequest = null
    r.chorus.requests.length = 0

    const status = await r.check.check({ auto: false })

    const sweep = r.chorus.requests.filter((q) => q.modifiedAfter === null)
    expect(sweep).toHaveLength(7)
    expect(sweep.some((q) => answered.has(q.charter ?? ''))).toBe(false)
    expect(status).toMatchObject({ lastOutcome: 'complete', checked: 10, due: 0 })
  })

  it('stops while it is waiting between requests, not only between charts', async () => {
    const r = rig()
    for (let i = 0; i < 10; i++) owned(r, `Charter ${i}`, 'Song')
    const db = r.db
    const clock = r.clock
    let sleeps = 0
    const check = new LibraryUpdateCheck({
      db,
      fetchFn: r.chorus.fetchFn,
      now: () => clock.now,
      onStatus: () => {},
      sleep: async (ms, signal) => {
        sleeps += 1
        if (sleeps === 2) check.cancel()
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
        clock.now += ms
      }
    })

    const status = await check.check({ auto: false })

    expect(status.lastOutcome).toBe('canceled')
    expect(r.chorus.requests).toHaveLength(2)
  })

  it('is a no-op with nothing running', () => {
    expect(() => rig().check.cancel()).not.toThrow()
  })
})

describe('the rate limit', () => {
  it('spaces its requests at least 1.4 s apart', async () => {
    const r = rig()
    for (let i = 0; i < 8; i++) owned(r, `Charter ${i}`, 'Song')

    await r.check.check({ auto: false })

    const gaps = r.chorus.requests.slice(1).map((q, i) => q.at - r.chorus.requests[i].at)
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(1400)
    // Seven gaps: the time a real run of eight requests takes.
    expect(r.slept()).toBe(7 * 1400)
  })

  /**
   * Backing off politely. A 429 is answered by waiting as long as the service said and asking
   * the SAME thing again: the chart it was about is not skipped, and nothing else is asked in
   * the meantime.
   */
  it('waits as long as a 429 says and then asks the same question again', async () => {
    const r = rig()
    owned(r, 'Solo', 'Song')
    owned(r, 'Duo', 'Song')
    r.chorus.rateLimitNext(1, { 'Retry-After': '30' })

    const status = await r.check.check({ auto: false })

    expect(r.chorus.requests.map((q) => q.charter)).toEqual(['Solo', 'Solo', 'Duo'])
    expect(r.chorus.requests[1].at - r.chorus.requests[0].at).toBe(30_000)
    expect(status).toMatchObject({ lastOutcome: 'complete', checked: 2 })
  })

  it('reads the finer header when the service sends it', async () => {
    const r = rig()
    owned(r, 'Solo', 'Song')
    r.chorus.rateLimitNext(1, { 'X-Search-Backoff-Ms': '4500', 'Retry-After': '30' })

    await r.check.check({ auto: false })

    expect(r.chorus.requests[1].at - r.chorus.requests[0].at).toBe(4_500)
  })

  it('waits out the window when a 429 says nothing about how long', async () => {
    const r = rig()
    owned(r, 'Solo', 'Song')
    r.chorus.rateLimitNext(1)

    await r.check.check({ auto: false })

    expect(r.chorus.requests[1].at - r.chorus.requests[0].at).toBe(60_000)
  })

  it('gives up for the day when the service keeps refusing, with what it had stored kept', async () => {
    const r = rig()
    owned(r, 'Aaa', 'Song')
    owned(r, 'Bbb', 'Song')
    r.chorus.onRequest = () => {
      if (r.chorus.requests.length === 2) r.chorus.rateLimitNext(100, { 'Retry-After': '5' })
    }

    const status = await r.check.check({ auto: false })

    // The first chart, then the refused one tried four times: once and three waits.
    expect(r.chorus.requests).toHaveLength(5)
    expect(status).toMatchObject({ lastOutcome: 'rate-limited', checked: 1, due: 1 })
  })

  it('ends the run when a header asks for a longer wait than it will make', async () => {
    const r = rig()
    owned(r, 'Solo', 'Song')
    r.chorus.rateLimitNext(1, { 'Retry-After': '3600' })

    const status = await r.check.check({ auto: false })

    expect(status.lastOutcome).toBe('rate-limited')
    expect(r.slept()).toBe(0)
  })

  /**
   * Stepping aside before the window is spent. Explore and the chart page spend the same fifty
   * requests a minute, so when the service says ten or fewer are left the check waits for the
   * reset and leaves them for whoever is typing.
   */
  it('stops when the window is nearly spent and waits for it to reset', async () => {
    const r = rig()
    for (let i = 0; i < 4; i++) owned(r, `Charter ${i}`, 'Song')
    r.chorus.remaining = 12
    r.chorus.resetAt = START + 40_000

    await r.check.check({ auto: false })

    // 12 left: the first answer says 11, the second says 10, and the third waits for the reset.
    const at = r.chorus.requests.map((q) => q.at - START)
    expect(at[1]).toBe(1400)
    expect(at[2]).toBe(40_000)
  })

  it('says it is waiting, and until when, while it waits', async () => {
    const r = rig()
    owned(r, 'Solo', 'Song')
    r.chorus.rateLimitNext(1, { 'Retry-After': '30' })

    await r.check.check({ auto: false })

    expect(r.statuses.some((s) => s.running?.waitingUntil === START + 30_000)).toBe(true)
    expect(r.statuses.at(-1)?.running).toBeNull()
  })
})

describe('when a request fails', () => {
  it('leaves that charter due and goes on to the rest', async () => {
    const r = rig()
    const good = owned(r, 'Good', 'Song')
    const bad = owned(r, 'Bad', 'Song')
    r.chorus.failWhen((q) => q.charter === 'Bad')

    const status = await r.check.check({ auto: false })

    expect(verdictOf(r, good)).toBe('current')
    // Not stored as anything: a chart nobody could be asked about has no verdict, and a failed
    // lookup must never read as "up to date".
    expect(verdictOf(r, bad)).toBeUndefined()
    expect(status).toMatchObject({ lastOutcome: 'complete', checked: 1, due: 1 })
  })

  it('stops after five failures in a row, which is a service that is down', async () => {
    const r = rig()
    for (let i = 0; i < 20; i++) owned(r, `Charter ${i}`, 'Song')
    r.chorus.failWhen(() => true)

    const status = await r.check.check({ auto: false })

    expect(r.spent()).toBe(5)
    expect(status).toMatchObject({ lastOutcome: 'failed', checked: 0, due: 20 })
  })

  it('never rejects, whatever the network does', async () => {
    const r = rig()
    owned(r, 'Solo', 'Song')
    const check = new LibraryUpdateCheck({
      db: r.db,
      fetchFn: (() => Promise.reject(new TypeError('fetch failed'))) as typeof fetch,
      now: () => r.clock.now,
      sleep: async () => {},
      onStatus: () => {}
    })

    await expect(check.check({ auto: false })).resolves.toMatchObject({ checked: 0, due: 1 })
  })
})

describe('the status', () => {
  it('says nothing has run before the first run, and how much there is to do', () => {
    const r = rig()
    owned(r, 'Solo', 'Song')
    addLocalChart(r.db, { path: '/lib/x', name: 'Song', charter: 'C', chartHash: null })

    expect(r.check.status()).toEqual({
      lastRunAt: null,
      lastOutcome: null,
      lastCompleteAt: null,
      checkable: 1,
      checked: 0,
      outdated: 0,
      due: 1,
      running: null,
      nextAutoAt: null
    })
  })

  it('reports the run in flight: its phase, its requests and how far it has got', async () => {
    const r = rig()
    for (let i = 0; i < 3; i++) owned(r, `Charter ${i}`, 'Song')
    const seen: UpdateLibraryStatus['running'][] = []
    r.chorus.onRequest = () => seen.push(r.check.status().running)

    await r.check.check({ auto: false })

    expect(seen).toEqual([
      { phase: 'sweep', requests: 1, chartsDone: 0, chartsTotal: 3, waitingUntil: null },
      { phase: 'sweep', requests: 2, chartsDone: 1, chartsTotal: 3, waitingUntil: null },
      { phase: 'sweep', requests: 3, chartsDone: 2, chartsTotal: 3, waitingUntil: null }
    ])
  })

  it('sends the final status when a run ends', async () => {
    const r = rig()
    owned(r, 'Solo', 'Song')
    const status = await r.check.check({ auto: false })
    expect(r.statuses.at(-1)).toEqual(status)
  })

  it('gives a second caller the run already going', async () => {
    const r = rig()
    for (let i = 0; i < 3; i++) owned(r, `Charter ${i}`, 'Song')

    const [first, second] = await Promise.all([
      r.check.check({ auto: false }),
      r.check.check({ auto: false })
    ])

    expect(second).toEqual(first)
    expect(r.spent()).toBe(3)
  })

  it('asks about every chart again when told to, whatever is stored', async () => {
    const r = rig()
    for (let i = 0; i < 3; i++) owned(r, `Charter ${i}`, 'Song')
    await r.check.check({ auto: false })
    r.spent()

    await r.check.check({ auto: false, full: true })

    expect(r.spent()).toBe(3)
  })
})
