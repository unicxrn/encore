import { describe, expect, it } from 'vitest'
import type { ChartRecord } from '../../../shared/schemas'
import {
  cardLine,
  chartCount,
  mosaicCovers,
  runningTime,
  setlistTotals,
  totalsParts,
  type Held
} from './setlist-view'

const chart = (songLength: number | null, albumArtMd5: string | null = null): ChartRecord =>
  ({ path: '/lib/x', chartType: 'folder', songLength, albumArtMd5 }) as unknown as ChartRecord

describe('runningTime', () => {
  it('writes minutes and seconds under an hour, as every length in the app is written', () => {
    expect(runningTime(0)).toBe('0:00')
    expect(runningTime(59_400)).toBe('0:59')
    expect(runningTime(754_000)).toBe('12:34')
    expect(runningTime(3_599_000)).toBe('59:59')
  })

  it('writes hours and minutes from an hour up, not a minute count a reader has to divide', () => {
    expect(runningTime(3_600_000)).toBe('1 h 0 min')
    expect(runningTime(11_262_000)).toBe('3 h 8 min')
  })

  // 1 h 59 min 40 s is nearer two hours than 1 h 59, and "1 h 60 min" is not a time.
  it('never prints sixty minutes', () => {
    expect(runningTime(7_180_000)).toBe('2 h 0 min')
  })

  it('answers zero for a negative sum rather than a negative time', () => {
    expect(runningTime(-5000)).toBe('0:00')
  })
})

describe('setlistTotals', () => {
  it('counts nothing as held or missing before the library has answered', () => {
    const totals = setlistTotals([undefined, undefined])
    expect(totals).toEqual({ total: 2, known: false, held: 0, missing: 0, timed: 0, ms: 0 })
  })

  it('tells an entry the library does not hold from one it has not answered for', () => {
    const totals = setlistTotals([chart(1000), null, undefined])
    expect(totals.held).toBe(1)
    expect(totals.missing).toBe(1)
    expect(totals.known).toBe(false)
  })

  it('is known once every entry has an answer, whatever the answers are', () => {
    expect(setlistTotals([chart(1000), null]).known).toBe(true)
    expect(setlistTotals([]).known).toBe(true)
  })

  // The mutation this exists for: counting a chart with no length as zero would give a running
  // time that is wrong instead of one that says it is partial.
  it('leaves a held chart with no length out of the sum and out of the timed count', () => {
    const totals = setlistTotals([chart(200_000), chart(null), chart(100_000)])
    expect(totals.held).toBe(3)
    expect(totals.timed).toBe(2)
    expect(totals.ms).toBe(300_000)
  })

  it('does not let a negative length take time off the others', () => {
    const totals = setlistTotals([chart(200_000), chart(-1)])
    expect(totals.timed).toBe(1)
    expect(totals.ms).toBe(200_000)
  })
})

describe('totalsParts', () => {
  const parts = (records: Held[]): string[] => totalsParts(setlistTotals(records))

  it('says an empty setlist is empty rather than printing a zero', () => {
    expect(parts([])).toEqual(['No charts yet'])
  })

  it('prints the count and the time when every chart is held and timed', () => {
    expect(parts([chart(200_000), chart(250_000)])).toEqual(['2 charts', '7:30'])
    expect(parts([chart(200_000)])).toEqual(['1 chart', '3:20'])
  })

  it('says how many are missing, and how many the time covers', () => {
    expect(parts([chart(250_000), null])).toEqual([
      '2 charts',
      '1 not in your library',
      '4:10 across the 1 timed'
    ])
  })

  it('prints no time at all when nothing held has a length', () => {
    expect(parts([chart(null), chart(null)])).toEqual(['2 charts'])
  })

  it('prints only the count before the library has answered', () => {
    expect(parts([undefined, undefined])).toEqual(['2 charts'])
  })

  // A time over part of the list must never be printed as the time of the list.
  it('marks the time as partial while some entries are still unanswered', () => {
    expect(parts([chart(250_000), undefined])).toEqual(['2 charts', '4:10 across the 1 timed'])
  })
})

describe('cardLine', () => {
  it('reads Empty, a count, or a count and a time', () => {
    expect(cardLine(setlistTotals([]))).toBe('Empty')
    expect(cardLine(setlistTotals([undefined]))).toBe('1 chart')
    expect(cardLine(setlistTotals([chart(200_000), chart(250_000)]))).toBe('2 charts · 7:30')
  })

  it('marks a time that does not cover every chart', () => {
    expect(cardLine(setlistTotals([chart(200_000), null]))).toBe('2 charts · 3:20+')
    expect(cardLine(setlistTotals([chart(200_000), chart(null)]))).toBe('2 charts · 3:20+')
  })
})

describe('chartCount', () => {
  it('groups thousands and agrees in number', () => {
    expect(chartCount(1)).toBe('1 chart')
    expect(chartCount(0)).toBe('0 charts')
    expect(chartCount(1204)).toBe(`${(1204).toLocaleString()} charts`)
  })
})

describe('mosaicCovers', () => {
  const none = new Set<string>()

  it('takes the first four covers in the setlist order', () => {
    const records = ['a', 'b', 'c', 'd', 'e'].map((md5) => chart(1, md5))
    expect(mosaicCovers(records, none)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('steps over entries with no cover, no chart and no answer', () => {
    expect(mosaicCovers([null, chart(1, null), undefined, chart(1, 'a')], none)).toEqual(['a'])
  })

  it('draws one album once, however many of its charts lead the list', () => {
    const records = ['a', 'a', 'a', 'b'].map((md5) => chart(1, md5))
    expect(mosaicCovers(records, none)).toEqual(['a', 'b'])
  })

  it('steps over a cover that failed to load and takes the next', () => {
    const records = ['a', 'b', 'c', 'd', 'e'].map((md5) => chart(1, md5))
    expect(mosaicCovers(records, new Set(['b']))).toEqual(['a', 'c', 'd', 'e'])
  })

  it('answers nothing for an empty setlist', () => {
    expect(mosaicCovers([], none)).toEqual([])
  })
})
