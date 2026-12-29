import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpDir } from '../../../test/helpers/tmp'
import { partState } from '../../shared/format'
import {
  INTENSITY_INSTRUMENTS,
  INTENSITY_OPEN_FROM,
  LENGTH_BUCKET_EDGES_MS,
  isLibraryComposition,
  type IntensityDistribution,
  type IntensityInstrument
} from '../../shared/library-stats'
import { CatalogFilterSchema, ChartRecordSchema, type ChartRecord } from '../../shared/schemas'
import { libraryComposition, ranked, type CompositionRow } from './composition'
import { openCatalog, type CatalogDb } from './db'
import { countCharts, upsertChart } from './queries'

let db: CatalogDb
let next = 0

beforeEach(() => {
  db = openCatalog(join(tmpDir('composition'), 'catalog.db'))
  next = 0
})

/** One chart with these fields and a path of its own. */
const add = (fields: Partial<ChartRecord> = {}): void =>
  upsertChart(
    db,
    ChartRecordSchema.parse({
      path: `/lib/${next++}`,
      chartType: 'folder',
      folderHash: 'h',
      modifiedTime: 1,
      ...fields
    })
  )

const addMany = (times: number, fields: Partial<ChartRecord>): void => {
  for (let i = 0; i < times; i++) add(fields)
}

const part = (instrument: IntensityInstrument): IntensityDistribution =>
  libraryComposition(db).intensity.find((p) => p.instrument === instrument) as IntensityDistribution

const count = (filter: object): number => countCharts(db, CatalogFilterSchema.parse(filter))

describe('an empty library', () => {
  it('is all zeros in the full shape, not a shape with pieces missing', () => {
    const empty = libraryComposition(db)
    expect(empty).toEqual({
      chartCount: 0,
      charterCount: 0,
      totalLengthMs: 0,
      chartsWithLength: 0,
      genres: { top: [], otherValues: 0, otherCharts: 0, unknownCharts: 0 },
      charters: { top: [], otherValues: 0, otherCharts: 0, unknownCharts: 0 },
      decades: { known: [], unknownCharts: 0 },
      lengths: {
        buckets: [
          { minMs: 0, maxMs: 120_000, count: 0 },
          { minMs: 120_000, maxMs: 180_000, count: 0 },
          { minMs: 180_000, maxMs: 240_000, count: 0 },
          { minMs: 240_000, maxMs: 300_000, count: 0 },
          { minMs: 300_000, maxMs: 420_000, count: 0 },
          { minMs: 420_000, maxMs: null, count: 0 }
        ],
        unknownCharts: 0
      },
      intensity: INTENSITY_INSTRUMENTS.map((instrument) => ({
        instrument,
        charted: 0,
        unrated: 0,
        ratings: [0, 1, 2, 3, 4, 5, 6].map((rating) => ({ rating, count: 0 })),
        open: { from: 7, count: 0, max: null }
      }))
    })
    // The check the renderer makes before it stores an answer, held to the real thing.
    expect(isLibraryComposition(empty)).toBe(true)
  })
})

describe('the totals', () => {
  it('counts rows, so two copies of one chart are two', () => {
    addMany(2, { name: 'YYZ', artist: 'Rush', charter: 'Ann' })
    add({ name: 'Limelight', artist: 'Rush', charter: 'Ann' })
    expect(libraryComposition(db).chartCount).toBe(3)
  })

  it('counts each charter once, whatever capitals and markup their charts spell them with', () => {
    add({ charter: 'SirMonkfish' })
    add({ charter: 'sirmonkfish' })
    add({ charter: '<color=#8200f3>SirMonkfish</color>' })
    add({ charter: 'Ann' })
    add({ charter: null })
    add({ charter: '   ' })
    expect(libraryComposition(db).charterCount).toBe(2)
  })

  it('adds up the lengths that exist and says how many that was', () => {
    add({ songLength: 200_000 })
    add({ songLength: 100_000 })
    add({ songLength: null })
    const made = libraryComposition(db)
    expect(made.totalLengthMs).toBe(300_000)
    expect(made.chartsWithLength).toBe(2)
    expect(made.lengths.unknownCharts).toBe(1)
  })

  it('does not let a length of zero or less into the sum or into a bucket', () => {
    // The scanner stores song.ini's 0 as null now. A row written before that rule, or by a
    // chart declaring a negative length, would otherwise be a chart "under two minutes" and a
    // subtraction from the library's total.
    add({ songLength: 200_000 })
    add()
    add()
    db.prepare(`UPDATE charts SET songLength = 0 WHERE path = '/lib/1'`).run()
    db.prepare(`UPDATE charts SET songLength = -5000 WHERE path = '/lib/2'`).run()
    const made = libraryComposition(db)
    expect(made.totalLengthMs).toBe(200_000)
    expect(made.chartsWithLength).toBe(1)
    expect(made.lengths.buckets.map((b) => b.count)).toEqual([0, 0, 1, 0, 0, 0])
    expect(made.lengths.unknownCharts).toBe(2)
  })
})

describe('the ranked lists', () => {
  it('counts a genre on the text a reader sees, without regard to case', () => {
    addMany(3, { genre: 'Rock' })
    add({ genre: 'rock' })
    add({ genre: '<color=#ff0000>Rock</color>' })
    addMany(2, { genre: 'Metal' })
    expect(libraryComposition(db).genres.top).toEqual([
      { value: 'Rock', count: 5 },
      { value: 'Metal', count: 2 }
    ])
  })

  it('labels a group with the spelling most of its charts use', () => {
    // Not whichever row SQLite reached first, and not the one that sorts first: `ROCK` sorts
    // ahead of `Rock` and would label 241 charts by the one that shouts.
    add({ genre: 'ROCK' })
    addMany(3, { genre: 'Rock' })
    add({ genre: 'rock' })
    expect(libraryComposition(db).genres.top).toEqual([{ value: 'Rock', count: 5 }])
  })

  it('orders by count, and ties by the label, so the list is the same list twice', () => {
    for (const genre of ['Punk', 'blues', 'Jazz', 'Ambient']) addMany(2, { genre })
    add({ genre: 'Zydeco' })
    addMany(3, { genre: 'Rock' })
    const order = (): string[] => libraryComposition(db, 10).genres.top.map((g) => g.value)
    expect(order()).toEqual(['Rock', 'Ambient', 'blues', 'Jazz', 'Punk', 'Zydeco'])
    expect(order()).toEqual(order())
  })

  it('breaks a tie the same way whatever order the groups arrive in', () => {
    // Through the query this cannot be told from luck: SQLite groups by sorting, so the rows
    // reach `ranked` already in label order and a missing tiebreak changes nothing. Handed the
    // same groups shuffled, the list still has to come out one way.
    const group = (label: string, count: number): CompositionRow => ({
      kind: 'genre',
      label,
      count,
      extra: null
    })
    const groups = [group('Punk', 2), group('blues', 2), group('Rock', 3), group('Ambient', 2)]
    const expected = ['Rock', 'Ambient', 'blues', 'Punk']
    expect(ranked(groups, 10, 9).top.map((g) => g.value)).toEqual(expected)
    expect(ranked([...groups].reverse(), 10, 9).top.map((g) => g.value)).toEqual(expected)
    // Two labels that differ only in case are two groups only if SQL said so; here they are
    // ordered by the label itself once the fold has nothing left to separate them with.
    expect(ranked([group('rock', 1), group('Rock', 1)], 10, 2).top.map((g) => g.value)).toEqual([
      'Rock',
      'rock'
    ])
  })

  it('names the top few and sums the rest', () => {
    addMany(5, { charter: 'A' })
    addMany(4, { charter: 'B' })
    addMany(3, { charter: 'C' })
    addMany(2, { charter: 'D' })
    add({ charter: 'E' })
    add({ charter: null })
    const { charters, charterCount } = libraryComposition(db, 2)
    expect(charters).toEqual({
      top: [
        { value: 'A', count: 5 },
        { value: 'B', count: 4 }
      ],
      otherValues: 3,
      otherCharts: 6,
      unknownCharts: 1
    })
    // Counted over every charter, not over the ones that were named.
    expect(charterCount).toBe(5)
  })

  it('names five when the caller does not say, which is what the design draws', () => {
    for (let i = 0; i < 8; i++) addMany(8 - i, { genre: `Genre ${i}` })
    const { genres } = libraryComposition(db)
    expect(genres.top).toHaveLength(5)
    expect(genres.otherValues).toBe(3)
  })

  it('has nothing left over when the caller asks for more than there are', () => {
    add({ genre: 'Rock' })
    add({ genre: 'Metal' })
    const { genres } = libraryComposition(db, 50)
    expect(genres.top).toHaveLength(2)
    expect(genres).toMatchObject({ otherValues: 0, otherCharts: 0 })
  })

  it('counts a missing or blank value as unknown, and never as a genre', () => {
    add({ genre: 'Rock' })
    add({ genre: null })
    add({ genre: '' })
    add({ genre: '   ' })
    add({ genre: '<b></b>' })
    expect(libraryComposition(db).genres).toEqual({
      top: [{ value: 'Rock', count: 1 }],
      otherValues: 0,
      otherCharts: 0,
      unknownCharts: 4
    })
  })

  it('adds up to the library: named, the rest and unknown are every chart', () => {
    for (let i = 0; i < 9; i++) addMany(i + 1, { genre: `G${i}`, charter: i % 3 ? `C${i}` : null })
    addMany(4, {})
    const made = libraryComposition(db, 3)
    for (const list of [made.genres, made.charters]) {
      const named = list.top.reduce((sum, entry) => sum + entry.count, 0)
      expect(named + list.otherCharts + list.unknownCharts).toBe(made.chartCount)
    }
  })

  /**
   * The claim shared/library-stats.ts makes, and the reason the genre filter moved to the
   * readable column: a count drawn on Insights is the number of rows the Library returns when
   * that value is picked. A screen is built on being able to send a bar's label to the filter.
   */
  it('counts what the Library filter returns for the same value', () => {
    addMany(3, { genre: 'Rock', charter: 'SirMonkfish' })
    add({ genre: '<color=#ff0000>ROCK</color>', charter: '<color=#8200f3>sirmonkfish</color>' })
    addMany(2, { genre: 'Metal', charter: 'Ann' })
    add({ genre: ' Jazz ', charter: ' Bo ' })
    const made = libraryComposition(db)
    for (const { value, count: counted } of made.genres.top) {
      expect(count({ genre: value }), `genre ${value}`).toBe(counted)
    }
    for (const { value, count: counted } of made.charters.top) {
      expect(count({ charter: value }), `charter ${value}`).toBe(counted)
    }
  })
})

describe('the decades', () => {
  it('groups by the decade a year falls in, oldest first', () => {
    for (const year of [1979, 1980, 1989, 1994, 2003, 2009, 2010, 2026]) add({ year })
    expect(libraryComposition(db).decades.known).toEqual([
      { decade: 1970, count: 1 },
      { decade: 1980, count: 2 },
      { decade: 1990, count: 1 },
      { decade: 2000, count: 2 },
      { decade: 2010, count: 1 },
      { decade: 2020, count: 1 }
    ])
  })

  it('counts a chart with no year as unknown, and a year of zero or less with it', () => {
    add({ year: 1999 })
    add({ year: null })
    add()
    add()
    db.prepare(`UPDATE charts SET year = 0 WHERE path = '/lib/2'`).run()
    db.prepare(`UPDATE charts SET year = -1 WHERE path = '/lib/3'`).run()
    expect(libraryComposition(db).decades).toEqual({
      known: [{ decade: 1990, count: 1 }],
      unknownCharts: 3
    })
  })

  it('reports a decade nobody would draw instead of hiding it', () => {
    // song.ini is free text and somebody has typed 19 for 2019. The catalog says what it holds;
    // which decades are worth a bar is the screen's decision, made with the outlier in view.
    add({ year: 19 })
    add({ year: 2019 })
    expect(libraryComposition(db).decades.known).toEqual([
      { decade: 10, count: 1 },
      { decade: 2010, count: 1 }
    ])
  })
})

describe('the length buckets', () => {
  it('puts a chart on an edge into the bucket that starts there', () => {
    // The first and the last millisecond of every bucket, so each edge is tested from both sides.
    const firstAndLast = [
      [1, 119_999],
      [120_000, 179_999],
      [180_000, 239_999],
      [240_000, 299_999],
      [300_000, 419_999],
      [420_000, 3_600_000]
    ]
    for (const songLength of firstAndLast.flat()) add({ songLength })
    expect(libraryComposition(db).lengths.buckets.map((b) => b.count)).toEqual([2, 2, 2, 2, 2, 2])
    // One more on a single edge: it lands in the bucket that starts there, not the one before.
    add({ songLength: 180_000 })
    expect(libraryComposition(db).lengths.buckets.map((b) => b.count)).toEqual([2, 2, 3, 2, 2, 2])
  })

  it('has no ceiling on the last one', () => {
    add({ songLength: 86_400_000 })
    const last = libraryComposition(db).lengths.buckets.at(-1)
    expect(last).toEqual({ minMs: 420_000, maxMs: null, count: 1 })
  })

  it('draws its edges from the list the screen labels its bars with', () => {
    const { buckets } = libraryComposition(db).lengths
    expect(buckets.map((b) => b.minMs)).toEqual([...LENGTH_BUCKET_EDGES_MS])
    expect(buckets.map((b) => b.maxMs)).toEqual([...LENGTH_BUCKET_EDGES_MS.slice(1), null])
  })

  it('counts what the Library length filter returns for the same bucket', () => {
    for (const songLength of [60_000, 120_000, 150_000, 240_000, 299_999, 300_000, 900_000]) {
      add({ songLength })
    }
    add({ songLength: null })
    for (const bucket of libraryComposition(db).lengths.buckets) {
      const filter =
        bucket.maxMs === null
          ? { lengthMinMs: bucket.minMs }
          : { lengthMinMs: bucket.minMs, lengthMaxMs: bucket.maxMs - 1 }
      expect(count(filter), `from ${bucket.minMs}`).toBe(bucket.count)
    }
  })
})

describe('the intensity of one part', () => {
  it('counts each rating from 0 to 6 in a bar of its own', () => {
    for (const diffGuitar of [0, 1, 1, 2, 3, 3, 3, 4, 5, 6, 6]) {
      add({ instruments: ['guitar'], diffGuitar })
    }
    expect(part('guitar').ratings).toEqual([
      { rating: 0, count: 1 },
      { rating: 1, count: 2 },
      { rating: 2, count: 1 },
      { rating: 3, count: 3 },
      { rating: 4, count: 1 },
      { rating: 5, count: 1 },
      { rating: 6, count: 2 }
    ])
  })

  it('puts everything past the nominal ceiling in one open bucket, and says how far it goes', () => {
    // Real charts carry 7s, 8s and a 20. Nothing here knows what the highest rating is, and
    // the bucket reports the highest one it actually holds.
    for (const diffGuitar of [6, 7, 7, 8, 20]) add({ instruments: ['guitar'], diffGuitar })
    expect(part('guitar').open).toEqual({ from: INTENSITY_OPEN_FROM, count: 4, max: 20 })
    expect(part('guitar').ratings.at(-1)).toEqual({ rating: 6, count: 1 })
  })

  it('has no ceiling: a rating of a thousand is counted and reported', () => {
    add({ instruments: ['guitar'], diffGuitar: 1000 })
    expect(part('guitar').open).toEqual({ from: INTENSITY_OPEN_FROM, count: 1, max: 1000 })
  })

  it('has no highest rating when nothing is past the ceiling', () => {
    add({ instruments: ['guitar'], diffGuitar: 3 })
    expect(part('guitar').open).toEqual({ from: INTENSITY_OPEN_FROM, count: 0, max: null })
  })

  it('counts a part that is charted and unrated as unrated, never as a zero', () => {
    add({ instruments: ['guitar', 'bass'], diffGuitar: 0, diffBass: null })
    add({ instruments: ['bass'], diffBass: null })
    const bass = part('bass')
    expect(bass.unrated).toBe(2)
    expect(bass.ratings[0]).toEqual({ rating: 0, count: 0 })
    expect(bass.charted).toBe(2)
    // And the zero that IS a rating is a zero.
    expect(part('guitar').ratings[0]).toEqual({ rating: 0, count: 1 })
    expect(part('guitar').unrated).toBe(0)
  })

  it('does not count a rating written for a part the notes do not carry', () => {
    // scan-chart's `extraValue`: a Rock Band conversion that copied a drums rating onto a
    // chart with no drums. A row draws that part as absent, so it is not a bar here.
    add({ instruments: ['guitar'], diffGuitar: 4, diffDrums: 5 })
    expect(part('drums').charted).toBe(0)
    expect(part('guitar').charted).toBe(1)
  })

  it('does not find guitar inside guitarcoop', () => {
    add({ instruments: ['guitarcoop', 'guitarghl'], diffGuitar: 4, diffGuitarCoop: 2 })
    expect(part('guitar').charted).toBe(0)
    expect(part('guitarcoop').ratings[2].count).toBe(1)
    expect(part('guitarghl').unrated).toBe(1)
    expect(part('guitarcoopghl').charted).toBe(0)
  })

  it('falls back to the rating for a row whose notes were never read', () => {
    // An empty instruments list is "we have not looked". Such a row counts where it has a
    // rating, and says nothing about the parts it has none for.
    add({ instruments: [], diffGuitar: 5, diffBass: null })
    expect(part('guitar').ratings[5].count).toBe(1)
    expect(part('bass').charted).toBe(0)
  })

  it('reads a negative rating as no rating', () => {
    add({ instruments: ['guitar'] })
    add({ instruments: [] })
    db.prepare(`UPDATE charts SET diffGuitar = -1`).run()
    expect(part('guitar')).toMatchObject({ charted: 1, unrated: 1 })
  })

  it('is charted exactly as often as its bars and its unrated count add up to', () => {
    for (const diffDrums of [null, 0, 3, 3, 6, 7, 9, null])
      add({ instruments: ['drums'], diffDrums })
    const drums = part('drums')
    const bars = drums.ratings.reduce((sum, r) => sum + r.count, 0)
    expect(drums.charted).toBe(8)
    expect(drums.unrated + bars + drums.open.count).toBe(drums.charted)
  })

  it('answers for all ten parts, in the order the constant lists them', () => {
    add({ instruments: ['keys'], diffKeys: 2 })
    const made = libraryComposition(db)
    expect(made.intensity.map((p) => p.instrument)).toEqual([...INTENSITY_INSTRUMENTS])
    expect(made.intensity.filter((p) => p.charted > 0).map((p) => p.instrument)).toEqual(['keys'])
  })

  /**
   * The bars against the badge. `partState` is what draws one chart's part on a row, and the
   * SQL here restates it. Every combination of "is the part listed", "is anything listed" and
   * "what is the rating", for every part, counted both ways.
   */
  it('agrees with partState on every chart, for every part', () => {
    const ratings = [null, 0, 3, 6, 7, 20]
    const charts: { instruments: string[]; ratings: (number | null)[] }[] = []
    for (const [i, instrument] of INTENSITY_INSTRUMENTS.entries()) {
      for (const rating of ratings) {
        const one = INTENSITY_INSTRUMENTS.map((_, k) => (k === i ? rating : null))
        charts.push({ instruments: [instrument], ratings: one })
        charts.push({ instruments: [], ratings: one })
        charts.push({
          instruments: INTENSITY_INSTRUMENTS.filter((other) => other !== instrument),
          ratings: one
        })
      }
    }
    const column = [
      'diffGuitar',
      'diffBass',
      'diffDrums',
      'diffKeys',
      'diffRhythm',
      'diffGuitarCoop',
      'diffGuitarGhl',
      'diffBassGhl',
      'diffRhythmGhl',
      'diffGuitarCoopGhl'
    ] as const
    for (const made of charts) {
      add({
        instruments: made.instruments,
        ...Object.fromEntries(column.map((name, k) => [name, made.ratings[k]]))
      })
    }
    const counted = libraryComposition(db).intensity
    for (const [i, instrument] of INTENSITY_INSTRUMENTS.entries()) {
      const expected = { unrated: 0, open: 0, ratings: Array<number>(INTENSITY_OPEN_FROM).fill(0) }
      for (const made of charts) {
        const state = partState(made.instruments, instrument, made.ratings[i])
        // The one place the two differ on purpose: a row whose notes were never read and that
        // has no rating is drawn as "unrated" on its own row, because a row has to draw
        // something, and is left out of the library's bars, because nothing says the part is
        // there at all.
        if (state.kind === 'unrated' && made.instruments.length > 0) expected.unrated++
        if (state.kind !== 'rated') continue
        if (state.tier >= INTENSITY_OPEN_FROM) expected.open++
        else expected.ratings[state.tier]++
      }
      expect(counted[i].unrated, `${instrument} unrated`).toBe(expected.unrated)
      expect(counted[i].open.count, `${instrument} open`).toBe(expected.open)
      expect(
        counted[i].ratings.map((r) => r.count),
        `${instrument} ratings`
      ).toEqual(expected.ratings)
    }
  })
})

describe('the answer as the renderer receives it', () => {
  it('passes the check the store makes before holding it', () => {
    // The guard and the query are written in two files by hand. A field renamed in one and
    // not the other would make every Insights load a failed read, and only this would say so.
    addMany(3, { genre: 'Rock', charter: 'Ann', year: 1994, songLength: 200_000 })
    add({ instruments: ['guitar', 'drums'], diffGuitar: 20, diffDrums: null })
    expect(isLibraryComposition(libraryComposition(db))).toBe(true)
    expect(isLibraryComposition(libraryComposition(db, 1))).toBe(true)
  })
})

describe('how it is computed', () => {
  it('reads the table once, whatever it counts', () => {
    // The whole reason this is one statement: a pass over `charts` costs the same 20 ms on a
    // 20,000 chart library whether it computes one number or all of them, and fourteen
    // separate statements were fourteen passes. Nothing else would notice a second scan, since
    // the answer is the same either way.
    const prepare = vi.spyOn(db, 'prepare')
    libraryComposition(db)
    expect(prepare).toHaveBeenCalledTimes(1)
    const sql = String(prepare.mock.calls[0][0])
    prepare.mockRestore()
    const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map(
      (row) => row.detail
    )
    expect(plan.filter((step) => /^SCAN charts\b/.test(step))).toHaveLength(1)
    expect(plan).toContain('MATERIALIZE parts')
  })
})
