import { describe, expect, it } from 'vitest'
import type { HealthSummary } from '../../../shared/health'
import type { LibraryComposition, LibraryStorage } from '../../../shared/library-stats'
import type { UpdateLibraryStatus } from '../../../shared/updates'
import {
  count,
  healthTile,
  libraryTile,
  musicLength,
  OUTDATED_MEANS,
  storageTile,
  updatesTile
} from './home-tiles'

const HOUR = 3_600_000

/** The two dashes a placeholder is usually drawn with, built here so this file holds neither. */
const DASHES = [String.fromCharCode(0x2014), String.fromCharCode(0x2013)]
const NOW = 1_798_000_000_000

const composition = (fields: Partial<LibraryComposition> = {}): LibraryComposition => ({
  chartCount: 1204,
  charterCount: 311,
  totalLengthMs: 78 * HOUR,
  chartsWithLength: 1204,
  genres: { top: [], otherValues: 0, otherCharts: 0, unknownCharts: 0 },
  charters: { top: [], otherValues: 0, otherCharts: 0, unknownCharts: 0 },
  decades: { known: [], unknownCharts: 0 },
  lengths: { buckets: [], unknownCharts: 0 },
  intensity: [],
  ...fields
})

const summary = (fields: Partial<HealthSummary> = {}): HealthSummary => ({
  checkedAt: NOW - HOUR,
  checkedKind: 'full',
  chartsChecked: 1204,
  chartsWithFindings: 900,
  brokenCharts: 3,
  attentionCharts: 12,
  bySeverity: {
    blocking: { charts: 3, findings: 4 },
    quality: { charts: 890, findings: 24_000 },
    portability: { charts: 6, findings: 6 }
  },
  fixable: { charts: 9, findings: 11 },
  running: null,
  ...fields
})

const status = (fields: Partial<UpdateLibraryStatus> = {}): UpdateLibraryStatus => ({
  lastRunAt: NOW - 5 * HOUR,
  lastOutcome: 'complete',
  lastCompleteAt: NOW - 5 * HOUR,
  checkable: 1204,
  checked: 1204,
  outdated: 7,
  ignored: 0,
  due: 0,
  running: null,
  nextAutoAt: null,
  ...fields
})

const disk = (fields: Partial<LibraryStorage> = {}): LibraryStorage => ({
  chartCount: 1204,
  measuredCharts: 1204,
  // Whole binary gigabytes, which is the unit `formatBytes` counts in.
  totalBytes: 40 * 1024 ** 3,
  videoBytes: 16 * 1024 ** 3,
  ...fields
})

/**
 * The rule the whole module keeps, asked of every state below: a tile whose `words` is set
 * prints no digit as its figure, and one whose `words` is not set prints a figure. A dash, an
 * empty string or a zero nobody counted would each get past a looser check.
 */
const isFigure = (value: string): boolean => /^[\d,.]+( [KMGT]?B)?$/.test(value)

describe('count and musicLength', () => {
  it('prints counts with separators', () => {
    expect(count(4000)).toBe('4,000')
    expect(count(0)).toBe('0')
  })

  it('says minutes under an hour and whole hours from there', () => {
    expect(musicLength(17 * 60_000)).toBe('17 min')
    expect(musicLength(59 * 60_000)).toBe('59 min')
    expect(musicLength(60 * 60_000)).toBe('1 h')
    expect(musicLength(262 * HOUR)).toBe('262 h')
    expect(musicLength(1500 * HOUR)).toBe('1,500 h')
  })
})

describe('the Library tile', () => {
  it('says it is counting, in a word, until the catalog has answered', () => {
    const tile = libraryTile(null, null, null)
    expect(tile).toMatchObject({ value: 'Counting', words: true, line: 'Reading the catalog' })
  })

  it('prints the count before the composition has answered', () => {
    const tile = libraryTile(4000, null, null)
    expect(tile).toMatchObject({ value: '4,000', words: false, line: 'Adding up the music' })
  })

  it('keeps the count when the composition failed, and says why on the hover', () => {
    const tile = libraryTile(4000, null, 'boom')
    expect(tile).toMatchObject({
      value: '4,000',
      line: 'The music could not be added up',
      title: 'boom'
    })
  })

  it('puts the music and the charters under the count', () => {
    expect(libraryTile(1204, composition(), null).line).toBe('78 h of music · 311 charters')
    expect(libraryTile(1, composition({ charterCount: 1 }), null).line).toBe(
      '78 h of music · 1 charter'
    )
  })

  it('leaves out a half it has no figure for and never prints it as zero', () => {
    expect(libraryTile(4, composition({ totalLengthMs: 0, chartsWithLength: 0 }), null).line).toBe(
      '311 charters'
    )
    expect(libraryTile(4, composition({ charterCount: 0 }), null).line).toBe('78 h of music')
    expect(
      libraryTile(4, composition({ totalLengthMs: 0, chartsWithLength: 0, charterCount: 0 }), null)
        .line
    ).toBe('No lengths or charters on record')
  })

  it('says on the hover that the music is a floor when some charts have no length', () => {
    expect(libraryTile(1204, composition({ chartsWithLength: 1200 }), null).title).toBe(
      '4 charts have no length stored, so the music is at least this long.'
    )
    expect(libraryTile(1204, composition({ chartsWithLength: 1203 }), null).title).toBe(
      '1 chart has no length stored, so the music is at least this long.'
    )
    expect(libraryTile(1204, composition(), null).title).toBe('')
  })
})

describe('the Health tile', () => {
  it('tells loading, failed, never checked and checked-clean apart', () => {
    expect(healthTile(null, null, null)).toMatchObject({ value: 'Loading', words: true })
    expect(healthTile(null, null, 'no bridge')).toMatchObject({
      value: 'Unavailable',
      words: true,
      title: 'no bridge'
    })
    expect(
      healthTile(summary({ checkedAt: null, checkedKind: null, brokenCharts: 0 }), null, null)
    ).toMatchObject({ value: 'Not checked', words: true, line: 'No check has finished yet' })
    expect(healthTile(summary({ brokenCharts: 0 }), null, null)).toMatchObject({
      value: '0',
      words: false,
      tone: 'good',
      line: 'broken of 1,204 checked'
    })
  })

  it('prints a zero only for a check that finished', () => {
    // The summary of a library nobody checked carries brokenCharts 0 as well. That zero was
    // not counted and must not be drawn.
    const never = healthTile(
      summary({ checkedAt: null, checkedKind: null, brokenCharts: 0 }),
      null,
      null
    )
    expect(never.value).not.toBe('0')
    expect(never.words).toBe(true)
  })

  it('warns when charts are broken and names the repairs on the hover', () => {
    const tile = healthTile(summary(), null, null)
    expect(tile).toMatchObject({ value: '3', tone: 'warn', line: 'broken of 1,204 checked' })
    expect(tile.title).toContain('Encore has a repair for 9 charts.')
    expect(
      healthTile(summary({ fixable: { charts: 0, findings: 0 } }), null, null).title
    ).not.toContain('repair')
  })

  it('draws a running check over a report it already has, keeping the figure', () => {
    const tile = healthTile(summary(), { kind: 'full', done: 301, total: 1204 }, null)
    expect(tile).toMatchObject({ value: '3', words: false, line: 'Checking now, 301 of 1,204' })
    expect(tile.progress).toBeCloseTo(0.25)
  })

  it('draws a first check as a word and its progress, with no figure', () => {
    const first = summary({ checkedAt: null, checkedKind: null, brokenCharts: 0 })
    for (const under of [first, null]) {
      const tile = healthTile(under, { kind: 'full', done: 10, total: 40 }, null)
      expect(tile).toMatchObject({
        value: 'Checking',
        words: true,
        line: '10 of 40 charts read',
        progress: 0.25
      })
    }
  })

  it('keeps the progress inside 0 to 1 whatever the counts say', () => {
    expect(healthTile(null, { kind: 'full', done: 9, total: 0 }, null).progress).toBe(0)
    expect(healthTile(null, { kind: 'full', done: 9, total: 3 }, null).progress).toBe(1)
  })
})

describe('the Updates tile', () => {
  it('tells loading, failed and never run apart', () => {
    expect(updatesTile(null, null, NOW)).toMatchObject({ value: 'Loading', words: true })
    expect(updatesTile(null, 'nope', NOW)).toMatchObject({
      value: 'Unavailable',
      words: true,
      title: 'nope'
    })
    expect(
      updatesTile(
        status({ lastRunAt: null, lastOutcome: null, checked: 0, outdated: 0 }),
        null,
        NOW
      )
    ).toMatchObject({
      value: 'Not checked',
      words: true,
      line: 'The daily check has not run yet'
    })
  })

  it('says so when no chart can be checked at all', () => {
    expect(
      updatesTile(
        status({ lastRunAt: null, lastOutcome: null, checkable: 0, checked: 0, outdated: 0 }),
        null,
        NOW
      ).line
    ).toBe('No chart here can be checked')
  })

  it('prints the outdated count and when the check last ran', () => {
    const tile = updatesTile(status(), null, NOW)
    expect(tile).toMatchObject({
      value: '7',
      words: false,
      tone: 'accent',
      line: 'different on Chorus · checked 5 h ago'
    })
    expect(tile.title).toContain(OUTDATED_MEANS)
  })

  it('prints a counted zero plainly', () => {
    expect(updatesTile(status({ outdated: 0 }), null, NOW)).toMatchObject({
      value: '0',
      words: false,
      tone: 'plain'
    })
  })

  it('counts what a cut-off run reached, and says it is partial', () => {
    const tile = updatesTile(
      status({ lastRunAt: null, lastOutcome: null, checked: 300, outdated: 2 }),
      null,
      NOW
    )
    expect(tile).toMatchObject({ value: '2', line: 'different on Chorus, of 300 checked' })
    expect(tile.title).toContain('300 of 1,204 charts have an answer so far.')
  })

  it('says on the hover when the last run stopped early', () => {
    expect(updatesTile(status({ lastOutcome: 'rate-limited' }), null, NOW).title).toContain(
      'The last run stopped before it finished.'
    )
    expect(updatesTile(status({ lastOutcome: 'failed' }), null, NOW).title).toContain(
      'The last run stopped before it finished.'
    )
    expect(updatesTile(status(), null, NOW).title).not.toContain('stopped')
  })

  it('draws a running check, over a figure when there is one', () => {
    const running = {
      phase: 'sweep' as const,
      requests: 4,
      chartsDone: 50,
      chartsTotal: 200,
      waitingUntil: null
    }
    expect(updatesTile(status({ running }), null, NOW)).toMatchObject({
      value: '7',
      line: 'Checking now, 50 of 200',
      progress: 0.25
    })
    expect(
      updatesTile(
        status({ lastRunAt: null, lastOutcome: null, checked: 0, outdated: 0, running }),
        null,
        NOW
      )
    ).toMatchObject({ value: 'Checking', words: true, line: 'Checking now, 50 of 200' })
    expect(
      updatesTile(status({ running: { ...running, waitingUntil: NOW + 30_000 } }), null, NOW).line
    ).toBe('Waiting on the Chorus Encore rate limit')
  })
})

describe('the Storage tile', () => {
  it('says it is measuring while there is no figure, failed or not, as long as a read is out', () => {
    expect(storageTile(null, true, null)).toMatchObject({ value: 'Measuring', words: true })
    expect(storageTile(null, false, null)).toMatchObject({ value: 'Measuring', words: true })
    expect(storageTile(null, true, 'earlier failure')).toMatchObject({ value: 'Measuring' })
  })

  it('says the library could not be measured when the read failed', () => {
    expect(storageTile(null, false, 'disk gone')).toMatchObject({
      value: 'Unavailable',
      words: true,
      title: 'disk gone'
    })
  })

  it('prints the size and how much of it is video', () => {
    expect(storageTile(disk(), false, null)).toMatchObject({
      value: '40 GB',
      words: false,
      line: '16 GB of it is video'
    })
  })

  it('says there is no video in words and never as zero bytes', () => {
    expect(storageTile(disk({ videoBytes: 0 }), false, null).line).toBe('No video in it')
  })

  it('counts the charts it could not measure', () => {
    const tile = storageTile(disk({ measuredCharts: 1200 }), false, null)
    expect(tile.line).toBe('16 GB of it is video · 4 unmeasured')
    expect(tile.title).toContain('4 charts could not be read')
    expect(storageTile(disk({ measuredCharts: 1203 }), false, null).title).toContain(
      '1 chart could not be read when the library was measured and is left out'
    )
  })

  it('refuses to print a size when nothing could be measured', () => {
    const tile = storageTile(
      disk({ chartCount: 3, measuredCharts: 0, totalBytes: 0, videoBytes: 0 }),
      false,
      null
    )
    expect(tile).toMatchObject({
      value: 'Not measured',
      words: true,
      line: '3 charts could not be read'
    })
  })

  it('prints a counted zero for a catalog with no charts in it', () => {
    const tile = storageTile(
      disk({ chartCount: 0, measuredCharts: 0, totalBytes: 0, videoBytes: 0 }),
      false,
      null
    )
    expect(tile.words).toBe(false)
  })
})

describe('no tile ever prints a dash, a blank or a figure nobody counted', () => {
  const never = summary({ checkedAt: null, checkedKind: null, brokenCharts: 0 })
  const unrun = status({ lastRunAt: null, lastOutcome: null, checked: 0, outdated: 0 })
  const tiles = [
    libraryTile(null, null, null),
    libraryTile(0, null, null),
    libraryTile(4000, null, 'x'),
    libraryTile(4000, composition(), null),
    healthTile(null, null, null),
    healthTile(null, null, 'x'),
    healthTile(never, null, null),
    healthTile(never, { kind: 'full', done: 1, total: 2 }, null),
    healthTile(summary(), null, null),
    healthTile(summary(), { kind: 'incremental', done: 1, total: 2 }, null),
    updatesTile(null, null, NOW),
    updatesTile(null, 'x', NOW),
    updatesTile(unrun, null, NOW),
    updatesTile(status(), null, NOW),
    storageTile(null, true, null),
    storageTile(null, false, 'x'),
    storageTile(disk(), false, null),
    storageTile(disk({ chartCount: 2, measuredCharts: 0 }), false, null)
  ]

  it('holds for every state', () => {
    for (const tile of tiles) {
      expect(tile.value).not.toBe('')
      expect(tile.line).not.toBe('')
      expect(DASHES.some((dash) => `${tile.value}${tile.line}`.includes(dash))).toBe(false)
      expect(`${tile.value}${tile.line}`).not.toMatch(/^-$|NaN|undefined|null/)
      expect(isFigure(tile.value)).toBe(!tile.words)
    }
  })
})
