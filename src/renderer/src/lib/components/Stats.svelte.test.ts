import { fireEvent, render, waitFor } from '@testing-library/svelte'
import { get } from 'svelte/store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  INTENSITY_INSTRUMENTS,
  LENGTH_BUCKET_EDGES_MS,
  type IntensityDistribution,
  type IntensityInstrument,
  type LibraryComposition,
  type LibraryStorage
} from '../../../../shared/library-stats'
import type {
  LifetimeScores,
  PlayDataStatus,
  PlayInsights,
  PlayStats
} from '../../../../shared/play'
import { localDay } from '../play-activity'
import { resetComposition } from '../stores/library-composition'
import { EMPTY_LIBRARY_FILTER, libraryFilter } from '../stores/library-filter'
import { storage, storageError } from '../stores/library-storage'
import Stats from './Stats.svelte'

/**
 * What these can and cannot check.
 *
 * jsdom applies no stylesheet and computes no layout, so nothing here sees a card row wrap, a
 * column chart's bars have any height, two counts above neighbouring bars run into each other,
 * or the legend sit above the figures in the rendered page. Those rest on
 * scripts/measure-stats-page.mjs, which drives the built renderer in a real engine. What IS
 * checked is the thing this page is actually risky about: which figure it draws in which state,
 * that every number is one the data holds, that what a ranking or a chart leaves out is still
 * on the page, and that no play figure is drawn without the record it came from being named.
 */

const status = (over: Partial<PlayDataStatus> = {}): PlayDataStatus => ({
  available: false,
  reason: 'ok',
  path: '/home/player/.clonehero/scorestats.json',
  playCount: 0,
  ...over
})

const stats = (over: Partial<PlayStats> = {}): PlayStats => ({
  totalPlays: 0,
  chartsPlayed: 0,
  fcCount: 0,
  pfcCount: 0,
  notesHit: 0,
  totalNotes: 0,
  bestScore: null,
  longestStreak: null,
  firstPlayedAt: null,
  lastPlayedAt: null,
  byInstrument: [],
  byDifficulty: [],
  byGame: [],
  topCharts: [],
  ...over
})

const insights = (over: Partial<PlayInsights> = {}): PlayInsights => ({
  days: [],
  coverage: { inLibrary: 0, identified: 0, withPlay: 0, playsOffLibrary: 0 },
  topCharters: [],
  recent: [],
  ...over
})

/**
 * Clone Hero's own record, which is the other of the two the page draws from.
 *
 * Defaults to the unavailable state, because that is the answer most users get: only the Linux
 * location has been verified and the other two are Unity convention (see main/play/location.ts).
 */
const lifetime = (over: Partial<LifetimeScores> = {}): LifetimeScores => ({
  status: {
    available: false,
    reason: 'noFile',
    scoreDataPath: '/home/player/.config/unity3d/srylain Inc_/Clone Hero/scoredata.bin',
    scoresExtPath: '/home/player/.config/unity3d/srylain Inc_/Clone Hero/scoresext.bin',
    lastImportAt: null,
    usedBackup: false,
    pairRefused: false,
    folderSource: 'probe' as const
  },
  totals: {
    charts: 0,
    lifetimePlays: 0,
    chartsInLibrary: 0,
    chartsNotInLibrary: 0,
    chartsWithUnconfirmedRows: 0,
    bestScore: null,
    observedPlays: 0,
    observedCharts: 0
  },
  charts: [],
  ...over
})

/** One part's distribution, built so `charted` is what the type says it is: the sum. */
const part = (
  instrument: IntensityInstrument,
  ratings: number[],
  open: { count: number; max: number | null } = { count: 0, max: null },
  unrated = 0
): IntensityDistribution => ({
  instrument,
  charted: ratings.reduce((sum, n) => sum + n, 0) + open.count + unrated,
  unrated,
  ratings: ratings.map((count, rating) => ({ rating, count })),
  open: { from: 7, ...open }
})

const NO_RATINGS = [0, 0, 0, 0, 0, 0, 0]

/** Every part in scan-chart's order, the ones not named being parts nobody charted. */
const intensity = (
  given: Partial<Record<IntensityInstrument, IntensityDistribution>>
): IntensityDistribution[] =>
  INTENSITY_INSTRUMENTS.map((instrument) => given[instrument] ?? part(instrument, NO_RATINGS))

const buckets = (counts: number[]): LibraryComposition['lengths']['buckets'] =>
  LENGTH_BUCKET_EDGES_MS.map((minMs, i) => ({
    minMs,
    maxMs: LENGTH_BUCKET_EDGES_MS[i + 1] ?? null,
    count: counts[i]
  }))

/**
 * A library of 4,210 charts, the same size as `populatedInsights` below says it is.
 *
 * Every list adds up to that number, which is the contract shared/library-stats.ts states for
 * them: five named values, the remainder, and the charts with no value at all. Guitar is the
 * part most of it carries. Its ratings start at 0, eighteen charts are rated past the scale as
 * far as 20, and 310 carry the part with no rating, so every one of the three things the
 * intensity chart must not get wrong is in the default fixture.
 */
const library = (over: Partial<LibraryComposition> = {}): LibraryComposition => ({
  chartCount: 4210,
  charterCount: 311,
  totalLengthMs: 944_550_000,
  chartsWithLength: 4198,
  genres: {
    top: [
      { value: 'Metalcore', count: 1104 },
      { value: 'Rock', count: 842 },
      { value: 'Deathcore', count: 574 },
      { value: 'Pop punk', count: 427 },
      { value: 'Alternative', count: 339 }
    ],
    otherValues: 37,
    otherCharts: 880,
    unknownCharts: 44
  },
  charters: {
    top: [
      { value: 'SanicStudios', count: 497 },
      { value: 'Miscellany', count: 343 },
      { value: 'SucreMondes', count: 248 },
      { value: 'OCBG0LD', count: 224 },
      { value: 'Wagsii', count: 182 }
    ],
    otherValues: 306,
    otherCharts: 2704,
    unknownCharts: 12
  },
  decades: {
    known: [
      { decade: 1960, count: 12 },
      { decade: 1970, count: 77 },
      { decade: 1980, count: 213 },
      { decade: 1990, count: 518 },
      { decade: 2000, count: 1197 },
      { decade: 2010, count: 1508 },
      { decade: 2020, count: 601 }
    ],
    unknownCharts: 84
  },
  lengths: { buckets: buckets([133, 742, 1700, 1053, 458, 112]), unknownCharts: 12 },
  intensity: intensity({
    guitar: part('guitar', [96, 224, 493, 1008, 1197, 560, 104], { count: 18, max: 20 }, 310),
    bass: part('bass', [150, 400, 700, 800, 400, 200, 50], { count: 0, max: null }, 420),
    drums: part('drums', [40, 160, 380, 560, 480, 220, 58], { count: 2, max: 7 }, 80),
    guitarghl: part('guitarghl', [2, 6, 10, 12, 8, 2, 0], { count: 0, max: null }, 4)
  }),
  ...over
})

/** A catalog with no rows. Every list is empty and every bucket is a zero, as main sends it. */
const emptyLibrary = (): LibraryComposition => ({
  chartCount: 0,
  charterCount: 0,
  totalLengthMs: 0,
  chartsWithLength: 0,
  genres: { top: [], otherValues: 0, otherCharts: 0, unknownCharts: 0 },
  charters: { top: [], otherValues: 0, otherCharts: 0, unknownCharts: 0 },
  decades: { known: [], unknownCharts: 0 },
  lengths: { buckets: buckets([0, 0, 0, 0, 0, 0]), unknownCharts: 0 },
  intensity: intensity({})
})

/** 61.3 GB of which 21.4 GB is video, in the binary steps `formatBytes` counts in. */
const disk = (over: Partial<LibraryStorage> = {}): LibraryStorage => ({
  chartCount: 4210,
  measuredCharts: 4210,
  totalBytes: 65_820_000_000,
  videoBytes: 22_980_000_000,
  ...over
})

interface LibraryStub {
  /** What `catalog:composition` answers. An Error rejects; a promise is a read still in flight. */
  composition?: LibraryComposition | Error | Promise<LibraryComposition>
  /** What `catalog:storage` answers, on the same terms. */
  storage?: LibraryStorage | Error | Promise<LibraryStorage>
  /** The prop App hands the page. Left off, the page has nowhere to send a count. */
  onNavigate?: (id: string) => void
}

const answer = <T>(value: T | Error | Promise<T>): Promise<T> =>
  value instanceof Error ? Promise.reject(value) : Promise.resolve(value)

/**
 * A read the test holds open and settles itself.
 *
 * Settled, never abandoned: `loadStorage` shares one read between callers, so a promise left
 * pending by one test is the read every later test in this file would be handed.
 */
function held<T>(): { promise: Promise<T>; settle: (value: T) => void } {
  let settle: (value: T) => void = () => {}
  const promise = new Promise<T>((resolve) => {
    settle = resolve
  })
  return { promise, settle }
}

/** The two catalog channels, for a test that stubs the bridge by hand. */
const libraryChannels = (
  stub: LibraryStub = {}
): {
  catalogComposition: ReturnType<typeof vi.fn>
  catalogStorage: ReturnType<typeof vi.fn>
} => ({
  catalogComposition: vi.fn(() => answer(stub.composition ?? library())),
  catalogStorage: vi.fn(() => answer(stub.storage ?? disk()))
})

/**
 * `encore()` reads `window.encore`, and under jsdom `globalThis` *is* `window`. Both aggregate
 * calls are given to every stub whether or not the test expects them to be made, so that "was
 * it called" is a question these tests can ask rather than a crash.
 *
 * `playLifetime` is the exception: passing nothing leaves the channel OFF the stub entirely, so
 * the call throws and the page falls back to Encore's log alone. That is the bridge a build
 * before the score files were read had.
 *
 * The catalog always answers unless a test says otherwise, with the library above. A page whose
 * library half failed to load is a state of its own and has its own tests.
 */
function renderStats(
  playStatus: PlayDataStatus,
  playStats: PlayStats = stats(),
  playInsights: PlayInsights = insights(),
  playLifetime: LifetimeScores | null = null,
  stub: LibraryStub = {}
): {
  playStats: ReturnType<typeof vi.fn>
  playInsights: ReturnType<typeof vi.fn>
  playStatus: ReturnType<typeof vi.fn>
  playLifetime: ReturnType<typeof vi.fn>
  catalogComposition: ReturnType<typeof vi.fn>
  catalogStorage: ReturnType<typeof vi.fn>
} {
  const statusFn = vi.fn(() => Promise.resolve(playStatus))
  const statsFn = vi.fn(() => Promise.resolve(playStats))
  const insightsFn = vi.fn(() => Promise.resolve(playInsights))
  const lifetimeFn = vi.fn(() => Promise.resolve(playLifetime))
  const channels = libraryChannels(stub)
  vi.stubGlobal('encore', {
    playStatus: statusFn,
    playStats: statsFn,
    playInsights: insightsFn,
    ...(playLifetime === null ? {} : { playLifetime: lifetimeFn }),
    ...channels,
    // Returns the unsubscribe the component hands back from onMount.
    onPlayRecorded: () => () => {}
  })
  render(Stats, stub.onNavigate ? { onNavigate: stub.onNavigate } : {})
  return {
    playStats: statsFn,
    playInsights: insightsFn,
    playStatus: statusFn,
    playLifetime: lifetimeFn,
    ...channels
  }
}

// The two catalog stores are module-scoped on purpose (see their own comments), so what one
// test loaded is what the next would open on. The filter is the same kind of store.
afterEach(() => {
  vi.unstubAllGlobals()
  resetComposition()
  storage.set(null)
  storageError.set(null)
  libraryFilter.set({ ...EMPTY_LIBRARY_FILTER })
})

const squash = (text: string | null | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim()

/** The page's text, whitespace-collapsed, once both halves have settled. */
async function pageText(): Promise<string> {
  const page = await waitFor(() => {
    const found = document.querySelector('.stats')
    if (!found) throw new Error('no page rendered')
    if (/LOADING|COUNTING/.test(found.textContent ?? '')) throw new Error('still loading')
    // The size on disk is a third read with its own state. A test about that state waits for
    // it by name; every other test wants the page after it.
    if (/Measuring/.test(found.querySelector('.headline')?.textContent ?? '')) {
      throw new Error('still measuring')
    }
    return found
  })
  return squash(page.textContent)
}

interface Figure {
  label: string
  value: string
  note: string
  /** The source tag beside the label, when the page is drawing both records. */
  tag: string | null
}

/** The figures the page opens with, in order, each label without the tag that follows it. */
function headline(): Figure[] {
  return [...document.querySelectorAll('.headline .figure')].map((el) => {
    const tag = squash(el.querySelector('.src')?.textContent) || null
    const whole = squash(el.querySelector('.f-label')?.textContent)
    return {
      label: tag ? whole.slice(0, whole.length - tag.length).trim() : whole,
      value: squash(el.querySelector('.f-value')?.textContent),
      note: squash(el.querySelector('.f-note')?.textContent),
      tag
    }
  })
}

/** A card, found by the heading it is labelled with. */
function card(heading: string): Element {
  const found = [...document.querySelectorAll('.stats h2')].find((h) =>
    squash(h.textContent).startsWith(heading)
  )
  const section = found?.closest('section')
  if (!section) throw new Error(`no card headed "${heading}"`)
  return section
}

interface DrawnColumn {
  label: string
  count: string
  /** The column in words, which is what a screen reader is given in place of the bar. */
  spoken: string
  bar: HTMLElement
  button: HTMLButtonElement | null
}

/** One column chart's columns, as drawn, left to right. */
function columns(heading: string): DrawnColumn[] {
  return [...card(heading).querySelectorAll('.c-col')].map((col) => ({
    label: squash(col.querySelector('.c-label')?.textContent),
    count: squash(col.querySelector('.c-count')?.textContent),
    spoken: squash(col.querySelector('.sr-only')?.textContent),
    bar: col.querySelector('.c-bar') as HTMLElement,
    button: col.querySelector('button')
  }))
}

/**
 * How much of the plot a bar is given, from 0 to 1.
 *
 * The height is `calc((100% - 18px) * share)`, and jsdom rewrites a calc() as it stores it, so
 * the share is read back out of whatever order the factors ended up in rather than compared as
 * a string.
 */
function barShare(bar: HTMLElement): number {
  const height = bar.style.height
  if (!height.includes('100% - 18px')) throw new Error(`not a share of the plot: ${height}`)
  const factor = height
    .replace(/^calc\(/, '')
    .replace(/\)$/, '')
    .replace(/\(?100% - 18px\)?/, '')
    .replace(/[*\s]/g, '')
  return factor === '' ? 1 : Number(factor)
}

const noPlays = status({ available: false, reason: 'noFile' })

const ok = status({ available: true, reason: 'ok', playCount: 42 })

const populated = stats({
  totalPlays: 42,
  chartsPlayed: 17,
  fcCount: 5,
  pfcCount: 1,
  // 1000 of 1100. Chosen so the two readings differ: as a ratio of sums this is 90.9%, while
  // the average of the two plays it could be made of (100/100 and 900/1000) is 95.0%. The
  // page must show the first, which is the only one this data supports.
  notesHit: 1000,
  totalNotes: 1100,
  bestScore: 1_234_567,
  longestStreak: 888,
  firstPlayedAt: '2026-03-03T18:04:11.1234567Z',
  lastPlayedAt: '2026-09-01T20:00:00.0000000Z',
  byInstrument: [
    { key: 'Guitar', plays: 30 },
    { key: 'Drums', plays: 12 }
  ],
  byDifficulty: [{ key: 'Expert', plays: 42 }],
  byGame: [{ key: 'cloneHero', plays: 42 }],
  topCharts: [
    {
      checksum: 'a'.repeat(32),
      songName: 'YYZ',
      artistName: 'Rush',
      charterName: 'someone',
      timesPlayed: 12,
      bestScore: 500_000
    },
    {
      checksum: 'b'.repeat(32),
      songName: 'Limelight',
      artistName: 'Rush',
      charterName: null,
      timesPlayed: 1,
      bestScore: null
    }
  ]
})

/** Two days of history ending today, so the chart has a window whatever day the suite runs. */
const today = localDay(new Date())
const yesterday = localDay(new Date(Date.now() - 86_400_000))

const populatedInsights = insights({
  days: [
    { day: yesterday, plays: 3 },
    { day: today, plays: 5 }
  ],
  coverage: { inLibrary: 4210, identified: 4000, withPlay: 177, playsOffLibrary: 6 },
  topCharters: [{ charter: 'Mech', owned: 40, played: 9, plays: 31 }],
  recent: [
    {
      checksum: 'a'.repeat(32),
      playedAt: '2026-09-01T20:00:00.0000000Z',
      songName: 'YYZ',
      artistName: 'Rush',
      charterName: 'someone',
      instrument: 'Guitar',
      difficulty: 'Expert',
      score: 500_000,
      accuracy: 0.9812,
      isFc: true,
      isPfc: false
    }
  ]
})

/**
 * Clone Hero's own record, beside Encore's.
 *
 * The page's whole problem is that its figures no longer share a span: lifetime plays, charts
 * ever played and best scores reach back before Encore, and the activity chart, accuracy and the
 * recent list never will. These pin the mechanism that keeps them apart, which is a source tag
 * on every heading with a play figure under it, plus the line that defines the two.
 *
 * Not pinnable here: whether the tag is legible beside the heading at a real width, or wraps
 * intact when the card is narrow. That is scripts/measure-stats-page.mjs.
 */
const owner = lifetime({
  // The owner's real lifetime numbers, read off their own score files: 101 charts, 144 lifetime
  // plays, 21 charts carrying a row nobody has decoded, best 665,629. Paired here with the
  // `populated` log above rather than with the owner's own 15, so that the two records on the
  // page disagree loudly enough for a test to catch one being drawn in the other's place.
  status: {
    available: true,
    reason: 'ok',
    scoreDataPath: '/home/player/.config/unity3d/srylain Inc_/Clone Hero/scoredata.bin',
    scoresExtPath: '/home/player/.config/unity3d/srylain Inc_/Clone Hero/scoresext.bin',
    lastImportAt: '2026-09-12T10:00:00.000Z',
    usedBackup: false,
    pairRefused: false,
    folderSource: 'probe' as const
  },
  totals: {
    charts: 101,
    lifetimePlays: 144,
    chartsInLibrary: 84,
    chartsNotInLibrary: 17,
    chartsWithUnconfirmedRows: 21,
    bestScore: 665_629,
    observedPlays: 15,
    observedCharts: 9
  }
})

/**
 * The library half, which is true of a library nobody has played a note of.
 *
 * That is the state every user is in on the day they install Encore, and the page used to have
 * nothing for them but two paragraphs about where it had looked for a score file.
 */
describe('Insights: a library and no play of any kind', () => {
  it('opens on four figures about the library, none of them a dash', async () => {
    renderStats(noPlays, stats(), insights(), lifetime())
    await pageText()

    expect(headline()).toEqual([
      { label: 'Charts', value: '4,210', note: 'from 311 charters', tag: null },
      // 4,198 of the 4,210 have a length, so the sum is a floor and the note says so.
      { label: 'Music', value: '262 h', note: 'at least: 12 charts have no length', tag: null },
      { label: 'On disk', value: '61 GB', note: 'across 4,210 charts', tag: null },
      { label: 'Video', value: '21 GB', note: '35% of the library on disk', tag: null }
    ])
  })

  it('draws no play figure, because a zero here would be a claim about their playing', async () => {
    renderStats(status({ available: false, reason: 'ok', playCount: 0 }))
    const text = await pageText()

    expect(text).toContain('has recorded no play yet')
    // The flat tiles and the activity chart are the play history's, and there is none.
    expect(document.querySelector('.tiles')).toBeNull()
    expect(document.querySelector('.chart')).toBeNull()
    expect(document.querySelector('.plays-grid')).toBeNull()
    expect(document.querySelector('.caveat')).toBeNull()
    expect(text).not.toMatch(/\bACCURACY\b/)
    expect(headline().map((f) => f.label)).not.toContain('Played')
    expect(headline().map((f) => f.label)).not.toContain('This month')
  })

  it('says there are no plays under the library, not in the row with the rankings', async () => {
    renderStats(noPlays, stats(), insights(), lifetime())
    await pageText()

    // The row holds the two rankings and nothing else: a card with two lines in it does not
    // take a third of the row from them, or stand between the reader and the charts.
    const row = document.querySelector('.trio')
    expect(
      [...(row?.children ?? [])].map((el) => squash(el.querySelector('h2')?.textContent))
    ).toEqual(['Genres', 'Charters'])
    expect(row?.classList.contains('duo')).toBe(true)
    const charts = document.querySelector('.charts') as Element
    expect(
      charts.compareDocumentPosition(card('Your plays')) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  it('never asks for either aggregate when the gate says there is nothing', async () => {
    // Both answer an empty table with zeroes and empty lists, which is correct and
    // indistinguishable from "played nothing". The gate is what keeps the two apart.
    const { playStats, playInsights } = renderStats(status({ available: false, reason: 'ok' }))
    await pageText()
    expect(playStats).not.toHaveBeenCalled()
    expect(playInsights).not.toHaveBeenCalled()
  })

  it('asks the catalog once, naming how many of each ranking it wants', async () => {
    // The `top` is passed rather than left to the store, which repeats whatever was asked for
    // last by whichever screen asked.
    const { catalogComposition, catalogStorage } = renderStats(noPlays)
    await pageText()

    expect(catalogComposition).toHaveBeenCalledTimes(1)
    expect(catalogComposition).toHaveBeenCalledWith({ top: 5 })
    expect(catalogStorage).toHaveBeenCalledTimes(1)
  })

  it('says a library with no charter named has none, not that it has zero', async () => {
    renderStats(noPlays, stats(), insights(), null, { composition: library({ charterCount: 0 }) })
    await pageText()
    expect(headline()[0].note).toBe('none of them names a charter')
  })

  it('promises the whole library only when every chart has a length', async () => {
    renderStats(noPlays, stats(), insights(), null, {
      composition: library({ chartsWithLength: 4210 })
    })
    await pageText()
    expect(headline()[1].note).toBe('if you played every chart once')
  })

  it('says the lengths were never read rather than adding nothing up to zero', async () => {
    renderStats(noPlays, stats(), insights(), null, {
      composition: library({ totalLengthMs: 0, chartsWithLength: 0 })
    })
    await pageText()

    const music = headline()[1]
    expect(music.value).toBe('Not read')
    expect(music.value).not.toMatch(/^0/)
    expect(squash(card('Length').textContent)).toContain('has a length yet')
    expect(card('Length').querySelector('.cols')).toBeNull()
  })
})

describe('Insights: the size on disk', () => {
  it('says it is measuring while the first read is in flight, and draws no zero', async () => {
    // The first read after an upgrade measures every chart before it answers, which is seconds
    // on a large library. A zero in a headline for those seconds is a figure nobody measured.
    const read = held<LibraryStorage>()
    renderStats(noPlays, stats(), insights(), null, { storage: read.promise })
    await waitFor(() => expect(headline()[2]?.value).toBe('Measuring'))

    const [, , onDisk, video] = headline()
    expect(onDisk).toMatchObject({ label: 'On disk', value: 'Measuring' })
    expect(video).toMatchObject({ label: 'Video', value: 'Measuring' })
    expect(squash(document.querySelector('.headline')?.textContent)).not.toMatch(/\b0 B\b/)
    // Announced as a state, and drawn as one rather than at a figure's size.
    const value = document.querySelectorAll('.headline .figure')[2].querySelector('.f-value')
    expect(value?.getAttribute('role')).toBe('status')
    expect(document.querySelectorAll('.headline .figure.pending')).toHaveLength(2)

    // And the figure takes the state's place when main answers.
    read.settle(disk())
    await waitFor(() => expect(headline()[2]?.value).toBe('61 GB'))
    expect(document.querySelectorAll('.headline .figure.pending')).toHaveLength(0)
  })

  it('says it was not measured when the read fails, and keeps the reason on the hover', async () => {
    renderStats(noPlays, stats(), insights(), null, { storage: new Error('disk went away') })
    await waitFor(() => expect(headline()[2]?.value).toBe('Not measured'))

    expect(headline()[2].note).toBe('Encore could not measure your library')
    expect(document.querySelectorAll('.headline .figure')[2].getAttribute('title')).toContain(
      'disk went away'
    )
  })

  it('counts the charts it could not reach instead of counting them as empty', async () => {
    renderStats(noPlays, stats(), insights(), null, { storage: disk({ measuredCharts: 4200 }) })
    await pageText()
    expect(headline()[2].note).toBe('10 charts could not be measured')
  })

  it('does not print a size when no chart could be read at all', async () => {
    // A library drive that is not mounted: every chart is in the catalog and none was measured,
    // so the totals are zero and are not the size of anything.
    renderStats(noPlays, stats(), insights(), null, {
      storage: disk({ measuredCharts: 0, totalBytes: 0, videoBytes: 0 })
    })
    await pageText()

    expect(headline()[2].value).toBe('Not measured')
    expect(headline()[2].note).toBe('no chart could be read from disk')
  })

  it('says no chart carries a video rather than stating a share of nothing', async () => {
    renderStats(noPlays, stats(), insights(), null, { storage: disk({ videoBytes: 0 }) })
    await pageText()
    expect(headline()[3]).toMatchObject({ value: '0 B', note: 'no chart carries a video' })
  })
})

/**
 * The two rankings. What they must not do is what the approved drawing did: put the remainder
 * in the list as its longest bar, in a chart whose point is who the top five are.
 */
describe('Insights: genres and charters', () => {
  it('ranks the named values against the first of them', async () => {
    renderStats(noPlays)
    await pageText()

    const rows = [...card('Genres').querySelectorAll('.ranking .rk-row')]
    expect(rows.map((r) => squash(r.querySelector('.rk-name')?.textContent))).toEqual([
      'Metalcore',
      'Rock',
      'Deathcore',
      'Pop punk',
      'Alternative'
    ])
    expect(rows.map((r) => squash(r.querySelector('.rk-count')?.textContent))).toEqual([
      '1,104',
      '842',
      '574',
      '427',
      '339'
    ])
    const fills = rows.map((r) => (r.querySelector('.rk-fill') as HTMLElement).style.width)
    expect(fills[0]).toBe('100%')
    expect(fills[1]).toBe(`${(842 / 1104) * 100}%`)

    // The same in the list whose remainder is five times its first entry. The 2,704 charts by
    // other charters are not what a charter's bar is measured against.
    const charters = [...card('Charters').querySelectorAll('.ranking .rk-fill')] as HTMLElement[]
    expect(charters[0].style.width).toBe('100%')
    expect(charters[4].style.width).toBe(`${(182 / 497) * 100}%`)
  })

  it('prints what the ranking left out as counts under it, and never as a bar', async () => {
    renderStats(noPlays)
    await pageText()

    for (const [heading, lines] of [
      ['Genres', ['37 other genres 880', 'No genre named 44']],
      ['Charters', ['306 other charters 2,704', 'No charter named 12']]
    ] as const) {
      const rest = card(heading).querySelector('.rest')
      expect([...(rest?.querySelectorAll('li') ?? [])].map((li) => squash(li.textContent))).toEqual(
        lines
      )
      // The remainder outweighs the whole top five in both lists, which is exactly why it is not
      // one of the bars: 2,704 against a top entry of 497 would be the only bar anyone saw.
      expect(rest?.querySelector('.rk-track, .rk-fill')).toBeNull()
      expect(card(heading).querySelectorAll('.ranking .rk-row')).toHaveLength(5)
    }
  })

  it('adds up: the named, the rest and the unnamed are the whole library', async () => {
    renderStats(noPlays)
    await pageText()

    for (const heading of ['Genres', 'Charters']) {
      const drawn = [...card(heading).querySelectorAll('.rk-count')]
        .map((el) => Number(squash(el.textContent).replace(/,/g, '')))
        .reduce((sum, n) => sum + n, 0)
      expect(drawn, heading).toBe(4210)
    }
  })

  it('draws neither line when nothing was left out', async () => {
    renderStats(noPlays, stats(), insights(), null, {
      composition: library({
        genres: {
          top: [{ value: 'Rock', count: 4210 }],
          otherValues: 0,
          otherCharts: 0,
          unknownCharts: 0
        }
      })
    })
    await pageText()

    expect(card('Genres').querySelector('.rest')).toBeNull()
    expect(card('Genres').querySelectorAll('.rk-row')).toHaveLength(1)
  })

  it('counts one other value in the singular', async () => {
    renderStats(noPlays, stats(), insights(), null, {
      composition: library({
        genres: { ...library().genres, otherValues: 1, otherCharts: 880 }
      })
    })
    await pageText()
    expect(squash(card('Genres').querySelector('.rest')?.textContent)).toContain(
      '1 other genre 880'
    )
  })

  it('says so when no chart names a genre, and still counts the charts that do not', async () => {
    renderStats(noPlays, stats(), insights(), null, {
      composition: library({
        genres: { top: [], otherValues: 0, otherCharts: 0, unknownCharts: 4210 }
      })
    })
    await pageText()

    const genres = squash(card('Genres').textContent)
    expect(genres).toContain('No chart in your library names a genre')
    expect(genres).toContain('No genre named 4,210')
    expect(card('Genres').querySelector('.ranking')).toBeNull()
  })

  it('takes a genre to the Library, narrowed to it and to nothing else', async () => {
    const onNavigate = vi.fn()
    // A search left in the box and a sort the user chose. The sort is theirs to keep; the
    // search would make "Metalcore, 1,104" land on fewer rows than the bar promised.
    libraryFilter.set({
      ...EMPTY_LIBRARY_FILTER,
      search: 'live',
      charter: 'someone',
      favouritesOnly: true,
      sort: 'year',
      direction: 'desc'
    })
    renderStats(noPlays, stats(), insights(), null, { onNavigate })
    await pageText()

    const row = card('Genres').querySelector('button.rk-row') as HTMLButtonElement
    expect(row.getAttribute('aria-label')).toBe('Metalcore, 1,104 charts. Show in Library')
    await fireEvent.click(row)

    expect(onNavigate).toHaveBeenCalledWith('library')
    expect(get(libraryFilter)).toEqual({
      ...EMPTY_LIBRARY_FILTER,
      genre: 'Metalcore',
      sort: 'year',
      direction: 'desc'
    })
  })

  it('takes a charter to the Library the same way', async () => {
    const onNavigate = vi.fn()
    renderStats(noPlays, stats(), insights(), null, { onNavigate })
    await pageText()

    await fireEvent.click(card('Charters').querySelectorAll('button.rk-row')[1])
    expect(onNavigate).toHaveBeenCalledWith('library')
    expect(get(libraryFilter)).toEqual({ ...EMPTY_LIBRARY_FILTER, charter: 'Miscellany' })
  })

  it('draws plain rows, not dead buttons, when it has nowhere to send a count', async () => {
    renderStats(noPlays)
    await pageText()

    expect(document.querySelectorAll('.ranking button')).toHaveLength(0)
    expect(document.querySelectorAll('.cols button')).toHaveLength(0)
    expect(document.querySelectorAll('.ranking .rk-row')).toHaveLength(10)
  })
})

describe('Insights: released by decade', () => {
  it('draws a column per decade with its count above it and no hover needed', async () => {
    renderStats(noPlays)
    await pageText()

    const drawn = columns('Released')
    expect(drawn.map((c) => c.label)).toEqual(['60s', '70s', '80s', '90s', '00s', '10s', '20s'])
    expect(drawn.map((c) => c.count)).toEqual(['12', '77', '213', '518', '1,197', '1,508', '601'])
    expect(squash(card('Released').textContent)).toContain('84 charts with no year')
  })

  it('names the chart and every column in words, beside figures marked as decoration', async () => {
    renderStats(noPlays)
    await pageText()

    const chart = card('Released').querySelector('.cols')
    expect(chart?.getAttribute('aria-label')).toBe('Charts by the decade they were released')
    expect(columns('Released').map((c) => c.spoken)).toContain('1990s: 518 charts')
    // The visible count and label are the same fact again, so a screen reader is given the
    // sentence once rather than "518" and "90s" as two loose words.
    for (const hidden of chart?.querySelectorAll('.c-plot, .c-label') ?? []) {
      expect(hidden.getAttribute('aria-hidden')).toBe('true')
    }
    // Every chart on the page, not only this one.
    for (const each of document.querySelectorAll('.cols')) {
      expect(each.getAttribute('aria-label')).toBeTruthy()
    }
  })

  it('scales each bar to the tallest, and draws no bar for a column with nothing in it', async () => {
    renderStats(noPlays, stats(), insights(), null, {
      composition: library({
        lengths: { buckets: buckets([0, 742, 1700, 1053, 458, 112]), unknownCharts: 145 }
      })
    })
    await pageText()

    const drawn = columns('Length')
    // The empty bucket keeps its column, its label and its zero. What it loses is the bar.
    expect(drawn[0]).toMatchObject({ label: '<2', count: '0' })
    expect(drawn[0].bar.classList.contains('none')).toBe(true)
    expect(barShare(drawn[0].bar)).toBe(0)
    expect(drawn[2].bar.classList.contains('none')).toBe(false)
    expect(barShare(drawn[2].bar)).toBe(1)
    expect(barShare(drawn[1].bar)).toBeCloseTo(742 / 1700, 10)
    expect(barShare(drawn[5].bar)).toBeCloseTo(112 / 1700, 10)
  })

  it('takes a decade to the Library as the ten years it covers', async () => {
    const onNavigate = vi.fn()
    renderStats(noPlays, stats(), insights(), null, { onNavigate })
    await pageText()

    const nineties = columns('Released')[3]
    expect(nineties.button?.getAttribute('title')).toBe('1990s: 518 charts. Show in Library')
    await fireEvent.click(nineties.button as HTMLButtonElement)

    expect(onNavigate).toHaveBeenCalledWith('library')
    expect(get(libraryFilter)).toEqual({
      ...EMPTY_LIBRARY_FILTER,
      yearMin: '1990',
      yearMax: '1999'
    })
  })

  it('says so when nothing has a year, instead of drawing an empty chart', async () => {
    renderStats(noPlays, stats(), insights(), null, {
      composition: library({ decades: { known: [], unknownCharts: 4210 } })
    })
    await pageText()

    expect(squash(card('Released').textContent)).toBe(
      'Released No chart in your library has a year.'
    )
    expect(card('Released').querySelector('.cols')).toBeNull()
  })

  it('spells out a decade whose two digits would name a different one', async () => {
    renderStats(noPlays, stats(), insights(), null, {
      composition: library({
        decades: {
          known: [
            { decade: 90, count: 1 },
            { decade: 1920, count: 3 },
            { decade: 1990, count: 518 },
            { decade: 2020, count: 601 }
          ],
          unknownCharts: 3087
        }
      })
    })
    await pageText()
    // A chart dated 95 and a recording from the 1920s, in a library that also has the 1990s
    // and the 2020s. Four columns, four different labels.
    expect(columns('Released').map((c) => c.label)).toEqual(['0090s', '1920s', '90s', '20s'])
  })

  it('folds the oldest decades into one column once there are too many to label', async () => {
    const onNavigate = vi.fn()
    renderStats(noPlays, stats(), insights(), null, {
      onNavigate,
      composition: library({
        decades: {
          known: [
            { decade: 1790, count: 3 },
            { decade: 1930, count: 4 },
            { decade: 1950, count: 41 },
            { decade: 1960, count: 12 },
            { decade: 1970, count: 77 },
            { decade: 1980, count: 213 },
            { decade: 1990, count: 518 },
            { decade: 2000, count: 1197 },
            { decade: 2010, count: 1508 },
            { decade: 2020, count: 601 }
          ],
          unknownCharts: 36
        }
      })
    })
    await pageText()

    const drawn = columns('Released')
    expect(drawn).toHaveLength(8)
    // Ten decades. The newest seven keep a column each and the three before them share one,
    // which holds all three of their counts and says how far back it goes.
    expect(drawn[0]).toMatchObject({
      label: '<1960',
      count: '48',
      spoken: 'Before 1960, back to the 1790s: 48 charts'
    })
    expect(drawn.slice(1).map((c) => c.label)).toEqual([
      '60s',
      '70s',
      '80s',
      '90s',
      '00s',
      '10s',
      '20s'
    ])

    await fireEvent.click(drawn[0].button as HTMLButtonElement)
    expect(get(libraryFilter)).toMatchObject({ yearMin: '1790', yearMax: '1959' })
  })

  it('does not offer a decade the Library cannot be asked for', async () => {
    const onNavigate = vi.fn()
    renderStats(noPlays, stats(), insights(), null, {
      onNavigate,
      composition: library({
        decades: {
          known: [
            { decade: 90, count: 1 },
            { decade: 1990, count: 518 }
          ],
          unknownCharts: 3691
        }
      })
    })
    await pageText()

    // The Library's year pickers hold four digits. A chart dated 95 is drawn and counted, and
    // its column is not a control.
    const [junk, nineties] = columns('Released')
    expect(junk.button).toBeNull()
    expect(nineties.button).not.toBeNull()
  })
})

/**
 * The chart the brief was most specific about, because the approved drawing got all three
 * things wrong: its axis started at 1, stopped at "7+", and had nowhere for a part that is
 * charted and unrated to go.
 */
describe('Insights: intensity', () => {
  it('starts at 0, keeps every rating to 6, and ends on an open column', async () => {
    renderStats(noPlays)
    await pageText()

    const drawn = columns('Intensity')
    expect(drawn.map((c) => c.label)).toEqual(['0', '1', '2', '3', '4', '5', '6', '7+'])
    expect(drawn.map((c) => c.count)).toEqual([
      '96',
      '224',
      '493',
      '1,008',
      '1,197',
      '560',
      '104',
      '18'
    ])
  })

  it('says how far the open column really goes', async () => {
    renderStats(noPlays)
    await pageText()

    expect(columns('Intensity').at(-1)?.spoken).toBe('Rating 7 and above, up to 20: 18 charts')
    expect(squash(card('Intensity').querySelector('.notes')?.textContent)).toContain(
      '7+ runs up to 20'
    )
  })

  it('says the open column is all sevens when nothing is rated higher', async () => {
    renderStats(noPlays, stats(), insights(), null, {
      composition: library({
        intensity: intensity({
          drums: part('drums', [40, 160, 380, 560, 480, 220, 58], { count: 2, max: 7 })
        })
      })
    })
    await pageText()

    expect(columns('Intensity').at(-1)?.spoken).toBe('Rating 7 and above: 2 charts')
    expect(squash(card('Intensity').querySelector('.notes')?.textContent)).toContain(
      '7+ is all rated 7'
    )
  })

  it('keeps unrated charts out of every bar, and says where they went', async () => {
    renderStats(noPlays)
    await pageText()

    const drawn = columns('Intensity')
    // 96 charts are rated 0. The 310 that carry guitar with no rating are not among them.
    expect(drawn[0].count).toBe('96')
    const inBars = drawn.reduce((sum, c) => sum + Number(c.count.replace(/,/g, '')), 0)
    expect(inBars).toBe(3700)
    const notes = [...card('Intensity').querySelectorAll('.notes li')].map((li) =>
      squash(li.textContent)
    )
    expect(notes).toContain('4,010 charts with a Guitar part')
    expect(notes).toContain('310 unrated, which is not a 0 and is in no bar')
    // The bars and the unrated together are the charts that carry the part.
    expect(inBars + 310).toBe(4010)
  })

  it('says nothing about unrated charts when every chart is rated', async () => {
    renderStats(noPlays, stats(), insights(), null, {
      composition: library({
        intensity: intensity({ guitar: part('guitar', [96, 224, 493, 1008, 1197, 560, 104]) })
      })
    })
    await pageText()

    const notes = squash(card('Intensity').querySelector('.notes')?.textContent)
    expect(notes).not.toContain('unrated')
    // And nothing about a column that is empty: there is no "up to" to state.
    expect(notes).not.toContain('7+')
    expect(columns('Intensity').at(-1)).toMatchObject({ label: '7+', count: '0' })
  })

  it('opens on the part most of the library has, not the first in the list', async () => {
    renderStats(noPlays, stats(), insights(), null, {
      composition: library({
        intensity: intensity({
          guitar: part('guitar', [1, 2, 3, 4, 3, 2, 1]),
          drums: part('drums', [40, 160, 380, 560, 480, 220, 58], { count: 2, max: 9 }, 80)
        })
      })
    })
    await pageText()

    const select = card('Intensity').querySelector('select') as HTMLSelectElement
    expect(select.value).toBe('drums')
    expect(columns('Intensity').map((c) => c.count)).toEqual([
      '40',
      '160',
      '380',
      '560',
      '480',
      '220',
      '58',
      '2'
    ])
    expect(card('Intensity').querySelector('.cols')?.getAttribute('aria-label')).toBe(
      'Drums charts at each intensity rating'
    )
  })

  it('offers every part some chart carries, with how many, and no part nobody charted', async () => {
    renderStats(noPlays)
    await pageText()

    const options = [...card('Intensity').querySelectorAll('option')].map((o) =>
      squash(o.textContent)
    )
    expect(options).toEqual([
      'Guitar (4,010)',
      'Bass (3,120)',
      'Drums (1,980)',
      'Guitar (GHL) (44)'
    ])
  })

  it('redraws for the part the reader picks, in that part own colour', async () => {
    renderStats(noPlays)
    await pageText()

    const chart = (): Element | null => card('Intensity').querySelector('.cols')
    expect(chart()?.getAttribute('style')).toBe('--pip: var(--inst-guitar);')

    const select = card('Intensity').querySelector('select') as HTMLSelectElement
    await fireEvent.change(select, { target: { value: 'bass' } })

    expect(chart()?.getAttribute('style')).toBe('--pip: var(--inst-bass);')
    expect(columns('Intensity').map((c) => c.count)).toEqual([
      '150',
      '400',
      '700',
      '800',
      '400',
      '200',
      '50',
      '0'
    ])
    expect(squash(card('Intensity').querySelector('.notes')?.textContent)).toContain(
      '420 unrated, which is not a 0'
    )

    // A six-fret part is the part it plays, which is the rule the difficulty chips follow.
    await fireEvent.change(select, { target: { value: 'guitarghl' } })
    expect(chart()?.getAttribute('style')).toBe('--pip: var(--inst-guitar);')
    expect(chart()?.getAttribute('aria-label')).toBe('Guitar (GHL) charts at each intensity rating')
  })

  it('leaves the release and length charts out of the instrument colours', async () => {
    renderStats(noPlays)
    await pageText()
    // A hue names a part and nothing else. Neither of these charts is about a part.
    expect(card('Released').querySelector('.cols')?.getAttribute('style')).toBeNull()
    expect(card('Length').querySelector('.cols')?.getAttribute('style')).toBeNull()
  })

  it('says no part has been read when no chart carries one, and offers nothing to pick', async () => {
    renderStats(noPlays, stats(), insights(), null, {
      composition: library({ intensity: intensity({}) })
    })
    await pageText()

    expect(squash(card('Intensity').textContent)).toContain(
      'No part has been read from your charts yet'
    )
    expect(card('Intensity').querySelector('select')).toBeNull()
    expect(card('Intensity').querySelector('.cols')).toBeNull()
  })
})

describe('Insights: length', () => {
  it('labels each bucket from the edges it was counted between', async () => {
    renderStats(noPlays)
    await pageText()

    const drawn = columns('Length')
    expect(drawn.map((c) => c.label)).toEqual(['<2', '2-3', '3-4', '4-5', '5-7', '7+'])
    expect(drawn.map((c) => c.spoken)).toEqual([
      'Under 2 minutes: 133 charts',
      '2 to 3 minutes: 742 charts',
      '3 to 4 minutes: 1,700 charts',
      '4 to 5 minutes: 1,053 charts',
      '5 to 7 minutes: 458 charts',
      '7 minutes and longer: 112 charts'
    ])
    expect(squash(card('Length').textContent)).toContain('12 charts with no length')
    expect(squash(card('Length').textContent)).toContain('minutes')
  })

  it('is never a control, because the Library cannot be asked for half-open minutes', async () => {
    renderStats(noPlays, stats(), insights(), null, { onNavigate: vi.fn() })
    await pageText()
    expect(card('Length').querySelectorAll('button')).toHaveLength(0)
    expect(card('Intensity').querySelectorAll('button')).toHaveLength(0)
  })
})

describe('Insights: libraries at the edges', () => {
  it('draws one card saying so for a library with no charts, and no chart of nothing', async () => {
    const onNavigate = vi.fn()
    renderStats(noPlays, stats(), insights(), lifetime(), {
      composition: emptyLibrary(),
      storage: disk({ chartCount: 0, measuredCharts: 0, totalBytes: 0, videoBytes: 0 }),
      onNavigate
    })
    const text = await pageText()

    expect(text).toContain('Your library is empty')
    expect(document.querySelector('.headline')).toBeNull()
    expect(document.querySelector('.ranking')).toBeNull()
    expect(document.querySelector('.cols')).toBeNull()
    expect(document.querySelector('.charts')).toBeNull()
    // No size either: nothing was measured, and "0 B" is not the size of a library.
    expect(text).not.toMatch(/\b0 B\b/)

    const buttons = [...card('Your library is empty').querySelectorAll('button')]
    expect(buttons.map((b) => squash(b.textContent))).toEqual([
      'Add a folder in Settings',
      'Find charts in Explore'
    ])
    await fireEvent.click(buttons[0])
    await fireEvent.click(buttons[1])
    expect(onNavigate.mock.calls).toEqual([['settings'], ['browse']])
  })

  it('still draws the play history over an empty library', async () => {
    // Clone Hero's table outlives the folder it was played from: a user who has moved their
    // library and not yet scanned the new one has years of plays and no charts.
    renderStats(status({ available: false, reason: 'ok' }), stats(), insights(), owner, {
      composition: emptyLibrary()
    })
    const text = await pageText()

    expect(text).toContain('Your library is empty')
    expect(text).toContain('LIFETIME PLAYS')
    expect(text).toContain('144')
  })

  it('draws a library of one chart as one row, one bar and a singular', async () => {
    renderStats(noPlays, stats(), insights(), null, {
      storage: disk({ chartCount: 1, measuredCharts: 1, totalBytes: 9_437_184, videoBytes: 0 }),
      composition: {
        chartCount: 1,
        charterCount: 1,
        totalLengthMs: 196_000,
        chartsWithLength: 1,
        genres: {
          top: [{ value: 'Metalcore', count: 1 }],
          otherValues: 0,
          otherCharts: 0,
          unknownCharts: 0
        },
        charters: {
          top: [{ value: 'SanicStudios', count: 1 }],
          otherValues: 0,
          otherCharts: 0,
          unknownCharts: 0
        },
        decades: { known: [{ decade: 2010, count: 1 }], unknownCharts: 0 },
        lengths: { buckets: buckets([0, 0, 1, 0, 0, 0]), unknownCharts: 0 },
        intensity: intensity({
          guitar: part('guitar', [0, 0, 0, 1, 0, 0, 0]),
          bass: part('bass', NO_RATINGS, { count: 0, max: null }, 1)
        })
      }
    })
    await pageText()

    expect(headline()).toEqual([
      { label: 'Charts', value: '1', note: 'from 1 charter', tag: null },
      { label: 'Music', value: '3 min', note: 'if you played it once', tag: null },
      { label: 'On disk', value: '9.0 MB', note: 'across 1 chart', tag: null },
      { label: 'Video', value: '0 B', note: 'no chart carries a video', tag: null }
    ])
    expect(card('Genres').querySelectorAll('.rk-row')).toHaveLength(1)
    expect((card('Genres').querySelector('.rk-fill') as HTMLElement).style.width).toBe('100%')
    expect(columns('Released')).toHaveLength(1)
    expect(columns('Released')[0]).toMatchObject({ label: '10s', spoken: '2010s: 1 chart' })
    expect(barShare(columns('Released')[0].bar)).toBe(1)
    // Guitar by the tie rule: both parts are on one chart, and guitar comes first.
    expect(squash(card('Intensity').querySelector('.notes')?.textContent)).toContain(
      '1 chart with a Guitar part'
    )
  })

  it('prints a twenty thousand chart library in full, with no figure rounded away', async () => {
    renderStats(noPlays, stats(), insights(), null, {
      storage: disk({
        chartCount: 20_000,
        measuredCharts: 20_000,
        totalBytes: 1_319_413_953_331,
        videoBytes: 902_000_000_000
      }),
      composition: library({
        chartCount: 20_000,
        charterCount: 2417,
        totalLengthMs: 4_689_000_000,
        chartsWithLength: 20_000,
        decades: {
          known: [
            { decade: 1990, count: 3371 },
            { decade: 2000, count: 10_480 },
            { decade: 2010, count: 5911 }
          ],
          unknownCharts: 238
        },
        intensity: intensity({
          drums: part(
            'drums',
            [520, 1444, 3120, 10_512, 1204, 950, 801],
            { count: 340, max: 11 },
            911
          )
        })
      })
    })
    await pageText()

    expect(headline().map((f) => f.value)).toEqual(['20,000', '1,303 h', '1.2 TB', '840 GB'])
    expect(headline()[0].note).toBe('from 2,417 charters')
    // Five digits stay five digits: a count above a bar is the count, not "10k".
    expect(columns('Released').map((c) => c.count)).toEqual(['3,371', '10,480', '5,911'])
    expect(columns('Intensity')[3].count).toBe('10,512')
  })
})

describe('Insights: a catalog that cannot answer', () => {
  it('says the library could not be counted and still draws the play history', async () => {
    renderStats(ok, populated, populatedInsights, owner, { composition: new Error('no handler') })
    const text = await pageText()

    expect(text).toContain('Encore could not count your library: no handler')
    expect(document.querySelector('.ranking')).toBeNull()
    expect(document.querySelector('.cols')).toBeNull()
    // The play half does not depend on the catalog's count.
    expect(text).toContain('LIFETIME PLAYS')
    expect(headline().map((f) => f.label)).toEqual(['Played', 'This month'])
  })

  it('refuses an answer that is not a composition rather than drawing from it', async () => {
    renderStats(noPlays, stats(), insights(), null, {
      composition: { chartCount: 12 } as unknown as LibraryComposition
    })
    expect(await pageText()).toContain('Encore could not count your library')
  })

  it('says it is counting while the first read is in flight', async () => {
    const read = held<LibraryComposition>()
    renderStats(noPlays, stats(), insights(), null, { composition: read.promise })
    await waitFor(() =>
      expect(squash(document.querySelector('.stats')?.textContent)).toContain(
        'COUNTING YOUR LIBRARY'
      )
    )
    expect(document.querySelector('.ranking')).toBeNull()
    expect(document.querySelector('.headline')).toBeNull()

    read.settle(library())
    await pageText()
    expect(headline()[0]).toMatchObject({ label: 'Charts', value: '4,210' })
  })
})

/**
 * Why there is no play history, in a line, and what the reader can do about it.
 *
 * These used to be paragraphs with a file path in the middle of each. The path is on the hover
 * now and the control that changes it is one press away.
 */
describe('Insights: no score file to read', () => {
  it('reports a missing file as ordinary, in a line with no path in it', async () => {
    renderStats(status({ reason: 'noFile', available: false }))

    const text = await pageText()
    expect(text).toContain('Nothing to show yet')
    // Not an error the user has to act on, so it is not worded as one.
    expect(text).not.toMatch(/failed|error|could not/i)
    // Where Encore looked is still there for whoever needs it, on the line that says so.
    expect(text).not.toContain('/home/player')
    const line = [...card('Your plays').querySelectorAll('.line')].find((el) =>
      el.textContent?.includes('Nothing to show yet')
    )
    expect(line?.getAttribute('title')).toBe('/home/player/.clonehero/scorestats.json')
  })

  it('offers the score folder setting when nothing was found where Encore looked', async () => {
    const onNavigate = vi.fn()
    renderStats(status({ reason: 'noFile', available: false }), stats(), insights(), null, {
      onNavigate
    })
    await pageText()

    const button = card('Your plays').querySelector('button') as HTMLButtonElement
    expect(squash(button.textContent)).toBe('Choose the score folder in Settings')
    await fireEvent.click(button)
    expect(onNavigate).toHaveBeenCalledWith('settings')
  })

  it('names the setting in words when it has no way to take the reader there', async () => {
    renderStats(status({ reason: 'noFile', available: false }))
    const text = await pageText()

    expect(card('Your plays').querySelector('button')).toBeNull()
    expect(text).toContain('The score folder is chosen in Settings')
  })

  it('does not send anyone to Settings over a log that is merely empty', async () => {
    // The file is there and is being watched. A different folder would not help.
    renderStats(status({ available: false, reason: 'ok' }), stats(), insights(), null, {
      onNavigate: vi.fn()
    })
    const text = await pageText()

    expect(text).toContain('has recorded no play yet')
    expect(card('Your plays').querySelector('button')).toBeNull()
  })

  it('says Encore has no location on a platform it refuses to guess for', async () => {
    renderStats(status({ reason: 'unknownPlatform', path: null, available: false }))
    expect(await pageText()).toContain('no established location')
  })

  it('says an unreadable file fixes itself, because a mid-save one does', async () => {
    renderStats(status({ reason: 'unreadable', available: false }), stats(), insights(), null, {
      onNavigate: vi.fn()
    })

    const text = await pageText()
    expect(text).toContain('could not read it')
    expect(text).toContain('fixes itself')
    // A file that was found is not a wrong folder.
    expect(card('Your plays').querySelector('button')).toBeNull()
  })

  it('says a refused pair is not a damaged install, because it need not be', async () => {
    // Both score files read and decoded and Encore could not match them to each other. Encore
    // matches their rows on a field nobody decoded, so this can be a healthy pair shaped unlike
    // the one install the format was read from, and it takes the whole library with it. The
    // line for a file that could not be read would send that user after damage they do not
    // have.
    renderStats(
      status({ reason: 'noFile', available: false }),
      stats(),
      insights(),
      lifetime({
        status: {
          ...lifetime().status,
          reason: 'unreadable',
          pairRefused: true
        }
      })
    )

    const text = await pageText()
    expect(text).toContain('could not match them to each other')
    expect(text).toContain('not a damaged install')
    // The other line, which is about a file rather than about the pair.
    expect(text).not.toContain('could not be read')
  })
})

/** What Encore watched this calendar month, off the same fixture whatever day the suite runs. */
const playsThisMonth = populatedInsights.days
  .filter((row) => row.day.startsWith(today.slice(0, 7)))
  .reduce((sum, row) => sum + row.plays, 0)
const daysThisMonth = populatedInsights.days.filter((row) =>
  row.day.startsWith(today.slice(0, 7))
).length

describe('Insights: a populated page', () => {
  it('names the record every play figure came from, above all of them', async () => {
    renderStats(ok, populated, populatedInsights)
    await pageText()

    const caveat = document.querySelector('.caveat')
    expect(caveat).not.toBeNull()
    const text = squash(caveat?.textContent)
    expect(text).toContain('not your lifetime totals')
    expect(text).toContain(new Date('2026-03-03T18:04:11.1234567Z').toLocaleDateString())

    // Above, not merely present. compareDocumentPosition's FOLLOWING bit is set when the figures
    // come after the line in document order, which is what "cannot be missed" means here. The
    // headline is on the list because two of its figures are play figures.
    for (const selector of ['.headline', '.tiles', '.chart', '.top', '.charters', '.reach']) {
      const figures = document.querySelector(selector)
      if (!caveat || !figures) throw new Error(`caveat and ${selector} must both render`)
      expect(
        caveat.compareDocumentPosition(figures) & Node.DOCUMENT_POSITION_FOLLOWING,
        `${selector} is not below the caveat`
      ).toBeTruthy()
    }
  })

  it('states the window once rather than on every block', async () => {
    renderStats(ok, populated, populatedInsights)
    await pageText()
    expect(document.querySelectorAll('.caveat')).toHaveLength(1)
  })

  it('says it in a line, not in a paragraph', async () => {
    // The legend used to be four sentences. One line that wraps at most once on the narrowest
    // window is a length, and a length is something this can hold it to.
    for (const record of [null, owner]) {
      renderStats(ok, populated, populatedInsights, record)
      await pageText()
      expect(squash(document.querySelector('.caveat')?.textContent).length).toBeLessThan(100)
      document.body.innerHTML = ''
      vi.unstubAllGlobals()
    }
  })

  it('shows accuracy as the ratio of the two totals, and says which totals', async () => {
    renderStats(ok, populated, populatedInsights)
    const text = await pageText()

    expect(text).toContain('90.9%')
    // Not 95.0%, which is what averaging the per-play accuracies would give.
    expect(text).not.toContain('95.0%')
    expect(text).toContain('1,000 of 1,100 notes')
  })

  it('renders a dash rather than dividing by zero when no notes were recorded', async () => {
    renderStats(
      ok,
      stats({ totalPlays: 3, notesHit: 0, totalNotes: 0, firstPlayedAt: '2026-03-03T00:00:00Z' })
    )
    const text = await pageText()

    expect(text).toContain('no notes recorded')
    expect(text).not.toContain('NaN')
    expect(text).not.toContain('Infinity')
  })

  it('draws the totals, the combos and the bests', async () => {
    renderStats(ok, populated, populatedInsights)
    await pageText()
    const watched = squash(card('What Encore has watched').textContent)

    expect(watched).toContain('PLAYS RECORDED 42')
    expect(watched).toContain('across 17 charts')
    expect(watched).toContain('1 of them perfect')
    expect(watched).toContain('1,234,567')
    expect(watched).toContain('888')
  })

  it('keeps a null best as the empty-cell dash, never as a zero', async () => {
    renderStats(
      ok,
      stats({
        totalPlays: 1,
        bestScore: null,
        longestStreak: null,
        firstPlayedAt: '2026-03-03T00:00:00Z'
      })
    )
    const tiles = await waitFor(() => {
      const found = [...document.querySelectorAll('.tile')]
      if (found.length === 0) throw new Error('no tiles yet')
      return found
    })
    const best = tiles.find((tile) => tile.textContent?.includes('BEST SCORE'))
    expect(best?.querySelector('.t-value')?.textContent?.trim()).toBe('—')
  })

  /**
   * The names in this list are the ones Clone Hero wrote with the play, not the catalog's, so a
   * chart deleted since is still here. That is deliberate (see main/play/store.ts) and the page
   * says so rather than quietly joining the rows away.
   */
  it('lists the most played with what Clone Hero recorded, and says so', async () => {
    renderStats(ok, populated, populatedInsights)
    await pageText()
    const most = squash(card('Most played').textContent)
    // In the row with the two rankings, which is where the list goes when there is one.
    expect(card('Most played').parentElement?.classList.contains('trio')).toBe(true)
    expect(document.querySelector('.plays-none')).toBeNull()

    expect(most).toContain('YYZ')
    expect(most).toContain('12 plays')
    expect(most).toContain('500,000')
    expect(most).toContain('Limelight')
    // Singular for one, because "1 plays" is the kind of thing people stop trusting a page over.
    expect(most).toContain('1 play ')
    expect(most).toContain('since deleted')
  })

  it('opens the most played on its first five and shows the rest when asked', async () => {
    const ten = Array.from({ length: 10 }, (_, i) => ({
      checksum: String(i).repeat(32),
      songName: `Chart ${i}`,
      artistName: 'Rush',
      charterName: null,
      timesPlayed: 40 - i,
      bestScore: 900_000 - i
    }))
    renderStats(ok, stats({ ...populated, topCharts: ten }), populatedInsights)
    await pageText()

    const most = card('Most played')
    expect(most.querySelectorAll('.top-row')).toHaveLength(5)
    const toggle = most.querySelector('button') as HTMLButtonElement
    expect(squash(toggle.textContent)).toBe('Show all 10')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    await fireEvent.click(toggle)
    // All ten, each with the count and the score it had before any of this was a card.
    expect(most.querySelectorAll('.top-row')).toHaveLength(10)
    expect(squash(most.textContent)).toContain('Chart 9')
    expect(squash(most.textContent)).toContain('31 plays')
    expect(squash(most.textContent)).toContain('899,991')
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(squash(toggle.textContent)).toBe('Show the top 5')
  })

  it('offers no control when the whole list already fits', async () => {
    renderStats(ok, populated, populatedInsights)
    await pageText()
    expect(card('Most played').querySelectorAll('.top-row')).toHaveLength(2)
    expect(card('Most played').querySelector('button')).toBeNull()
  })

  it('refetches both aggregates when a play is recorded while the page is open', async () => {
    const statusFn = vi.fn(() => Promise.resolve(ok))
    const statsFn = vi.fn(() => Promise.resolve(populated))
    const insightsFn = vi.fn(() => Promise.resolve(populatedInsights))
    let fire: (() => void) | null = null
    vi.stubGlobal('encore', {
      playStatus: statusFn,
      playStats: statsFn,
      playInsights: insightsFn,
      ...libraryChannels(),
      onPlayRecorded: (handler: () => void) => {
        fire = handler
        return () => {}
      }
    })
    render(Stats)
    await waitFor(() => expect(statsFn).toHaveBeenCalledTimes(1))

    fire?.()
    await waitFor(() => expect(statsFn).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(insightsFn).toHaveBeenCalledTimes(2))
  })
})

describe('Insights: the history over time', () => {
  it('draws one bar per day of the window, starting at the first recorded play', async () => {
    renderStats(ok, populated, populatedInsights)
    await pageText()

    // Two days of history, two bars, and the left-hand label is the first recorded day rather
    // than a week or a month that would reach back before Encore was watching.
    expect(document.querySelectorAll('.chart .col')).toHaveLength(2)
    const axis = document.querySelector('.axis')?.textContent?.replace(/\s+/g, ' ').trim()
    expect(axis).toContain(new Date(`${yesterday}T12:00:00`).toLocaleDateString())
    expect(axis).toContain(new Date(`${today}T12:00:00`).toLocaleDateString())
  })

  it('names the busiest day and how much of the window has a play', async () => {
    renderStats(ok, populated, populatedInsights)
    const text = await pageText()

    expect(text).toContain('One bar per day')
    expect(text).toContain('Busiest day on record: 5 plays')
    expect(text).toContain('You played on 2 of the 2 days since the record started')
  })

  it('gives the activity chart a sentence in place of its bars', async () => {
    renderStats(ok, populated, populatedInsights)
    await pageText()

    const chart = document.querySelector('.chart')
    expect(chart?.getAttribute('role')).toBe('img')
    expect(chart?.getAttribute('aria-label')).toContain('One bar per day, busiest bar 5 plays')
  })

  it('draws no chart at all when no day has a play', async () => {
    renderStats(ok, stats({ totalPlays: 1, firstPlayedAt: '2026-03-03T00:00:00Z' }), insights())
    await pageText()
    expect(document.querySelector('.chart')).toBeNull()
  })
})

describe('Insights: what the library has been played of', () => {
  it('keeps "no play on record" apart from "never played"', async () => {
    renderStats(ok, populated, populatedInsights)
    await pageText()
    const reach = squash(card('Library played').textContent)

    expect(reach).toContain('177 of 4,000 charts Encore can match a play to')
    expect(reach).toContain('3,823 have no play on record')
    expect(reach).toContain('not the same as never played')
  })

  it('says which charts can never be matched, and that a rescan fixes it', async () => {
    renderStats(ok, populated, populatedInsights)
    const text = await pageText()

    expect(text).toContain('210 of your 4,210 charts carry no Clone Hero checksum')
    expect(text).toContain('A rescan gives them one')
  })

  it('counts plays of charts the library no longer holds rather than hiding them', async () => {
    renderStats(ok, populated, populatedInsights)
    expect(await pageText()).toContain('6 plays on record are of charts your library does not hold')
  })

  it('states no ratio at all when nothing in the library can be matched yet', async () => {
    // A library that has not been scanned since Encore started recording Clone Hero's identity
    // for a chart. "0 of 0" would read as a claim about the user's playing.
    renderStats(
      ok,
      populated,
      insights({
        ...populatedInsights,
        coverage: { inLibrary: 0, identified: 0, withPlay: 0, playsOffLibrary: 2 }
      })
    )
    const text = await pageText()
    expect(text).toContain('Nothing in your library can be matched to a play yet')
    expect(document.querySelectorAll('.reach .r-row')).toHaveLength(0)
    // No share in the headline either, and no dash where it would have been: the slot goes to
    // the next figure that has an answer.
    expect(headline().map((f) => f.label)).toEqual(['Charts', 'Music', 'This month', 'On disk'])
    expect(text).not.toMatch(/\b0%/)
  })

  it('says nothing about unmatched charts when every chart is matched', async () => {
    renderStats(
      ok,
      populated,
      insights({
        ...populatedInsights,
        coverage: { inLibrary: 100, identified: 100, withPlay: 100, playsOffLibrary: 0 }
      })
    )
    const text = await pageText()
    expect(text).not.toContain('no Clone Hero checksum')
    expect(text).not.toContain('does not hold')
    // Nothing left unplayed either, so the "not the same as never played" clause is not drawn.
    expect(text).not.toContain('have no play on record')
  })

  it('counts a charter off the library, and says that is what it did', async () => {
    renderStats(ok, populated, populatedInsights)
    await pageText()
    const charters = squash(card('Charters you play').textContent)

    expect(charters).toContain('Mech')
    expect(charters).toContain('31 plays')
    expect(charters).toContain('9 of 40 played')
    expect(charters).toContain('no longer own is not listed')
  })
})

/**
 * Charters style their own names in the game, and song.ini carries the markup verbatim. One
 * charter in a real history is eight colour tags, one per letter; drawn raw, a top-ten row
 * reads as `<color=#7B0000>W</color><color=#8B0000>i</color>…`.
 */
describe('Insights: names written in Clone Hero markup', () => {
  it('reads a styled name as text everywhere it is drawn', async () => {
    renderStats(
      ok,
      stats({
        ...populated,
        topCharts: [
          {
            checksum: 'a'.repeat(32),
            songName: '<color=#ff0000>YYZ</color>',
            artistName: '<b>Rush</b>',
            charterName: '<color=#7B0000>W</color><color=#8B0000>i</color>',
            timesPlayed: 12,
            bestScore: 500_000
          }
        ]
      }),
      insights({
        ...populatedInsights,
        topCharters: [{ charter: '<i>Mech</i>', owned: 4, played: 2, plays: 9 }],
        recent: [
          {
            ...populatedInsights.recent[0],
            songName: '<size=20>Limelight</size>',
            artistName: '<color=#00ff00>Rush</color>',
            charterName: null
          }
        ]
      })
    )
    const text = await pageText()

    expect(text).not.toContain('<color=')
    expect(text).not.toContain('</color>')
    expect(text).not.toContain('<size=')
    expect(text).toContain('YYZ')
    expect(text).toContain('Wi')
    expect(text).toContain('Mech')
    expect(text).toContain('Limelight')
  })

  it('names a chart whose title is nothing but markup rather than drawing a blank row', async () => {
    renderStats(
      ok,
      stats({ ...populated, topCharts: [{ ...populated.topCharts[0], songName: '<b></b>' }] }),
      populatedInsights
    )
    expect(await pageText()).toContain('Unnamed chart')
  })

  it('names a charter whose name is nothing but markup', async () => {
    renderStats(
      ok,
      populated,
      insights({
        ...populatedInsights,
        topCharters: [{ charter: '', owned: 2, played: 1, plays: 4 }]
      })
    )
    expect(await pageText()).toContain('Unnamed charter')
  })
})

describe('Insights: the last few plays', () => {
  it('draws one row per play with what it scored and how accurate it was', async () => {
    renderStats(ok, populated, populatedInsights)
    const text = await pageText()

    expect(document.querySelectorAll('.recent-row')).toHaveLength(1)
    expect(text).toContain('98.1%')
    expect(text).toContain('Guitar · Expert')
    expect(text).toContain(new Date('2026-09-01T20:00:00.0000000Z').toLocaleDateString())
  })

  it('marks a full combo, and a perfect one differently', async () => {
    renderStats(ok, populated, populatedInsights)
    await pageText()
    expect(document.querySelector('.tag')?.textContent?.trim()).toBe('FC')

    vi.unstubAllGlobals()
    document.body.innerHTML = ''
    renderStats(
      ok,
      populated,
      insights({
        ...populatedInsights,
        recent: [{ ...populatedInsights.recent[0], isFc: true, isPfc: true }]
      })
    )
    await waitFor(() => expect(document.querySelector('.tag')?.textContent?.trim()).toBe('PFC'))
  })

  it('leaves the accuracy as a dash when the play recorded no notes', async () => {
    renderStats(
      ok,
      populated,
      insights({
        ...populatedInsights,
        recent: [{ ...populatedInsights.recent[0], accuracy: null }]
      })
    )
    await pageText()
    expect(document.querySelector('.recent-row .acc')?.textContent?.trim()).toContain('—')
  })
})

describe('Insights: a bridge that cannot answer', () => {
  it('reports the failure instead of drawing an empty state that blames the user', async () => {
    vi.stubGlobal('encore', {
      playStatus: () => Promise.reject(new Error('no handler')),
      playStats: () => Promise.resolve(stats()),
      playInsights: () => Promise.resolve(insights()),
      ...libraryChannels()
    })
    render(Stats)

    const text = await pageText()
    expect(text).toContain('could not read your play history: no handler')
    // The library does not depend on the play history, and is still drawn in full.
    expect(headline().map((f) => f.label)).toEqual(['Charts', 'Music', 'On disk', 'Video'])
    expect(document.querySelectorAll('.cols')).toHaveLength(3)
  })

  it('still draws the page when the bridge has no play-recorded event', async () => {
    // An older preload, or a test stub: the numbers are worth having without live updates, so
    // the missing subscription must not take the page down with it.
    vi.stubGlobal('encore', {
      playStatus: () => Promise.resolve(status({ available: false, reason: 'noFile' })),
      ...libraryChannels()
    })
    render(Stats)

    expect(await pageText()).toContain('Nothing to show yet')
  })

  it('still draws the play history when the bridge has neither catalog channel', async () => {
    // A renderer running against a main process from before the catalog could count itself.
    vi.stubGlobal('encore', {
      playStatus: () => Promise.resolve(ok),
      playStats: () => Promise.resolve(populated),
      playInsights: () => Promise.resolve(populatedInsights),
      onPlayRecorded: () => () => {}
    })
    render(Stats)

    const text = await pageText()
    expect(text).toContain('Encore could not count your library')
    expect(text).toContain('PLAYS RECORDED')
    expect(text).toContain('90.9%')
  })
})

describe('Insights: lifetime beside observed', () => {
  it('draws both records, each under a heading tagged with the span it covers', async () => {
    renderStats(ok, populated, populatedInsights, owner)
    await pageText()
    const kept = squash(card('What Clone Hero kept').textContent)

    expect(kept).toContain('LIFETIME PLAYS 144')
    expect(kept).toContain('across 101 charts')
    expect(kept).toContain('665,629')

    const tags = [...document.querySelectorAll('.src')].map((t) => t.textContent?.trim())
    expect(tags).toContain('ALL TIME')
    // The date the observed record actually starts, in the tag itself, so the span is readable
    // without hovering anything.
    expect(tags).toContain(`SINCE ${new Date('2026-03-03T18:04:11.1234567Z').toLocaleDateString()}`)
  })

  it('tags every card of play figures, so none of them is left unattributed', async () => {
    renderStats(ok, populated, populatedInsights, owner)
    await pageText()

    // Every card that carries a play figure carries a tag. A single untagged one is the hole
    // this scheme has to not have: the reader would have no way to place its numbers.
    const sections = [...document.querySelectorAll('.stats section.play')]
    expect(sections.length).toBeGreaterThan(5)
    for (const section of sections) {
      expect(
        section.querySelector('h2 .src'),
        `${section.querySelector('h2')?.textContent ?? '?'} carries no source tag`
      ).not.toBeNull()
    }
    // And the cards about the library carry none: they are not drawn from either record.
    for (const heading of ['Genres', 'Charters', 'Released', 'Intensity', 'Length']) {
      expect(card(heading).querySelector('.src'), heading).toBeNull()
      expect(card(heading).classList.contains('play'), heading).toBe(false)
    }
  })

  it('tags Most played as observed, because it is the heading that reads as lifetime', async () => {
    renderStats(ok, populated, populatedInsights, owner)
    await pageText()
    expect(card('Most played').querySelector('h2 .src')?.textContent?.trim()).toMatch(/^SINCE /)
  })

  it('replaces the blanket line with the legend for the two tags', async () => {
    renderStats(ok, populated, populatedInsights, owner)
    await pageText()

    const caveat = document.querySelector('.caveat')
    const tags = [...(caveat?.querySelectorAll('.src') ?? [])].map((t) => t.textContent?.trim())
    expect(tags).toEqual([
      'ALL TIME',
      `SINCE ${new Date('2026-03-03T18:04:11.1234567Z').toLocaleDateString()}`
    ])
    const text = squash(caveat?.textContent)
    expect(text).toContain("Clone Hero's own table, with no dates")
    expect(text).toContain("Encore's own log")
    // The old sentence was true of every number and is now true of only some of them. Leaving
    // it over a page where the lifetime block is genuinely lifetime is the defect the tags
    // exist to avoid.
    expect(text).not.toContain('not your lifetime totals')
  })

  it('says the observed plays are inside the lifetime count, not beside it', async () => {
    renderStats(ok, populated, populatedInsights, owner)
    const text = await pageText()

    expect(squash(card('What Encore has watched').textContent)).toContain(
      'Already inside the lifetime count, so adding the two would count them twice'
    )
    // 144 + 42 is not a number that means anything, and nothing on the page may print it.
    expect(text).not.toContain('186')
  })

  it('gives the two best scores different labels, since they come from different records', async () => {
    renderStats(ok, populated, populatedInsights, owner)
    await pageText()

    expect(squash(card('What Encore has watched').textContent)).toContain(
      'BEST SCORE SEEN 1,234,567'
    )
    expect(squash(card('What Clone Hero kept').textContent)).toContain('BEST SCORE 665,629')
  })

  it('draws no tags at all when Clone Hero has nothing, and keeps the blanket line', async () => {
    renderStats(ok, populated, populatedInsights, lifetime())
    const text = await pageText()

    expect(document.querySelectorAll('.src')).toHaveLength(0)
    expect(text).toContain('not your lifetime totals')
  })

  it('falls back to the Encore log alone when the bridge has no lifetime channel', async () => {
    // A renderer running against an older main process. The page must draw, not error.
    renderStats(ok, populated, populatedInsights)
    const text = await pageText()

    expect(text).toContain('not your lifetime totals')
    expect(text).not.toMatch(/could not read your play history/)
  })
})

describe('Insights: a score Encore cannot read', () => {
  it('keeps the play count and withholds only the score, without calling it a fault', async () => {
    renderStats(ok, populated, populatedInsights, owner)
    const text = await pageText()

    expect(text).toContain('21 of those charts also carry a score of a kind Encore cannot read')
    expect(text).toContain('Their play counts stand, and only that score is left out')
    // The best score tile says which rows it is the best of, rather than claiming the table.
    expect(text).toContain('of the scores Encore can read')
    // Not an error, and not worded as one.
    expect(text).not.toMatch(/\b(corrupt|invalid|failed|broken)\b/i)
    // The reason it cannot be read is a paragraph, and is the hover on the label rather than
    // prose under it.
    const label = [...card('What Clone Hero kept').querySelectorAll('.sub-note')].find((el) =>
      el.textContent?.includes('cannot read')
    )
    expect(label?.getAttribute('title')).toContain('nothing is wrong with your files')
    expect(label?.getAttribute('title')).toContain('before the scoring was settled')
  })

  it('says nothing about unreadable scores when every row is one Encore knows', async () => {
    renderStats(
      ok,
      populated,
      populatedInsights,
      lifetime({
        status: { ...owner.status },
        totals: { ...owner.totals, chartsWithUnconfirmedRows: 0 }
      })
    )
    const text = await pageText()

    expect(text).not.toContain('cannot read')
    // No hedge on the best score either: with nothing to qualify, qualifying it invents a doubt.
    expect(text).not.toContain('of the scores Encore can read')
    expect(text).toContain('highest in the table')
  })
})

describe('Insights: charts Clone Hero knows and the library does not', () => {
  it('counts them, and says how many of the record is still installed', async () => {
    renderStats(ok, populated, populatedInsights, owner)
    const text = await pageText()

    expect(text).toContain('CHARTS PLAYED 101')
    expect(text).toContain('84 still in your library')
  })

  it('says all of them when nothing has been deleted', async () => {
    renderStats(
      ok,
      populated,
      populatedInsights,
      lifetime({
        status: { ...owner.status },
        totals: { ...owner.totals, chartsInLibrary: 101, chartsNotInLibrary: 0 }
      })
    )
    expect(await pageText()).toContain('all of them still in your library')
  })

  it('leads the coverage block with Clone Hero and keeps the Encore count beside it', async () => {
    renderStats(ok, populated, populatedInsights, owner)
    await pageText()

    // Both counted out of the same denominator, neither stated as a share of the other.
    const rows = [...card('Library played').querySelectorAll('.r-row')].map((row) =>
      squash(row.textContent)
    )
    expect(rows).toEqual(['Clone Hero 84', 'Encore 177'])
    const reach = squash(card('Library played').textContent)
    expect(reach).toContain('of 4,000 charts Encore can match a play to')
    expect(reach).toContain("3,916 have nothing in Clone Hero's table")
    expect(reach).toContain('still not the same as never played')
    // The shortfall is Clone Hero's once its table is on the page, and only that one is stated.
    expect(reach).not.toContain('3,823')
  })
})

describe('Insights: Clone Hero has a record and Encore has watched nothing', () => {
  it('draws the lifetime block and says why the other half is empty', async () => {
    // The state of every user who installs Encore today having played for years: a full score
    // table, an empty log. A page of zeroes here, or no page at all, would be the worse answer.
    renderStats(
      status({ available: false, reason: 'ok', playCount: 0 }),
      stats(),
      insights(),
      owner
    )
    const text = await pageText()

    expect(text).toContain('LIFETIME PLAYS 144')
    expect(text).toContain('665,629')
    // Under the other record's own name, so the line is not read as "you have no plays".
    expect(squash(card('What Encore has watched').textContent)).toContain(
      'has recorded no play yet'
    )
    // No tags: with one record on the page there is nothing to tell apart.
    expect(document.querySelectorAll('.src')).toHaveLength(0)
    expect(squash(document.querySelector('.caveat')?.textContent)).toContain(
      "Play figures are Clone Hero's own counts, with no dates"
    )
    // Nothing dated, because nothing in that record has a date.
    expect(document.querySelector('.chart')).toBeNull()
    expect(headline().map((f) => f.label)).not.toContain('This month')
  })

  it('still asks for neither aggregate, since the log gate has not opened', async () => {
    const { playStats, playInsights } = renderStats(
      status({ available: false, reason: 'ok' }),
      stats(),
      insights(),
      owner
    )
    await pageText()
    expect(playStats).not.toHaveBeenCalled()
    expect(playInsights).not.toHaveBeenCalled()
  })
})

describe('Insights: neither record has anything', () => {
  it('says so for each in a line, and draws no figure from either', async () => {
    renderStats(
      status({ available: false, reason: 'noFile' }),
      stats(),
      insights(),
      lifetime({ status: { ...lifetime().status, reason: 'noFile' } })
    )
    const text = await pageText()

    expect(text).toContain('Nothing to show yet')
    expect(text).toContain(
      "Clone Hero's own score table, which holds what you played before Encore, was not found either"
    )
    expect(document.querySelector('.tile')).toBeNull()
    expect(text).not.toMatch(/failed|error/i)
    // Neither path is in the text. Each is the hover on the line about the file it names.
    expect(text).not.toContain('scorestats.json')
    expect(text).not.toContain('scoredata.bin')
    const titles = [...card('Your plays').querySelectorAll('.line')].map((el) =>
      el.getAttribute('title')
    )
    expect(titles).toEqual([
      '/home/player/.clonehero/scorestats.json',
      '/home/player/.config/unity3d/srylain Inc_/Clone Hero/scoredata.bin'
    ])
  })

  it('names the reason the score files gave, not a generic one', async () => {
    renderStats(
      status({ available: false, reason: 'ok' }),
      stats(),
      insights(),
      lifetime({ status: { ...lifetime().status, reason: 'unknownPlatform' } })
    )
    expect(await pageText()).toContain('no location for it has been established on this system')
  })

  it('offers the score folder when only the score table is missing', async () => {
    // The log is being watched and is merely empty, which on its own is not a folder problem.
    // The table not being found is.
    const onNavigate = vi.fn()
    renderStats(
      status({ available: false, reason: 'ok' }),
      stats(),
      insights(),
      lifetime({ status: { ...lifetime().status, reason: 'noFile' } }),
      { onNavigate }
    )
    await pageText()
    expect(squash(card('Your plays').querySelector('button')?.textContent)).toBe(
      'Choose the score folder in Settings'
    )
  })

  it('says nothing about score files when the bridge never asked about them', async () => {
    // `lifetime` stays null with no channel on the bridge, and reporting on a search that never
    // happened would be inventing a result.
    renderStats(status({ available: false, reason: 'noFile' }))
    const text = await pageText()

    expect(text).toContain('Nothing to show yet')
    expect(text).not.toContain('score table')
    expect(card('Your plays').querySelectorAll('.line')).toHaveLength(1)
  })
})

/** The lifetime read is the page's own, and one that fails must not take the page with it. */
describe('Insights: the lifetime read', () => {
  it('asks for totals only, never for a row per chart', async () => {
    const { playLifetime } = renderStats(ok, populated, populatedInsights, owner)
    await pageText()
    expect(playLifetime).toHaveBeenCalledWith([])
  })

  it('draws the Encore-only page when the lifetime call rejects', async () => {
    vi.stubGlobal('encore', {
      playStatus: () => Promise.resolve(ok),
      playStats: () => Promise.resolve(populated),
      playInsights: () => Promise.resolve(populatedInsights),
      playLifetime: () => Promise.reject(new Error('no handler')),
      ...libraryChannels(),
      onPlayRecorded: () => () => {}
    })
    render(Stats)
    const text = await pageText()

    expect(text).toContain('not your lifetime totals')
    expect(document.querySelectorAll('.src')).toHaveLength(0)
  })
})

/**
 * The four figures the page opens with.
 *
 * Two are always the library's. The other two are whichever two of four candidates have an
 * answer, in a fixed order: the share played, the plays this month, the size on disk, the size
 * of the video. The rule these pin is that a slot is never a dash and never an invented number:
 * a figure the app cannot produce gives its place to the next one it can.
 *
 * Not pinnable here, because jsdom applies no CSS and computes no layout: whether the four sit
 * on one row at the narrowest window, or whether a source tag stays inside its card. That is
 * scripts/measure-stats-page.mjs.
 */
describe('Insights: what the page opens with', () => {
  const sinceTag = `SINCE ${new Date('2026-03-03T18:04:11.1234567Z').toLocaleDateString()}`

  it("opens on Clone Hero's share and Encore's month when both records answer", async () => {
    renderStats(ok, populated, populatedInsights, owner)
    await pageText()

    expect(headline()).toEqual([
      { label: 'Charts', value: '4,210', note: 'from 311 charters', tag: null },
      { label: 'Music', value: '262 h', note: 'at least: 12 charts have no length', tag: null },
      // The older and larger of the two records is what "how much have I played" means: 84
      // charts, not the 177 Encore watched, and each figure names the record beside itself.
      {
        label: 'Played',
        value: '2.1%',
        note: '84 of 4,000 charts Encore can match',
        tag: 'ALL TIME'
      },
      {
        label: 'This month',
        value: String(playsThisMonth),
        note: `plays on ${daysThisMonth} ${daysThisMonth === 1 ? 'day' : 'days'}`,
        tag: sinceTag
      }
    ])
  })

  it('takes the share from what Encore watched when Clone Hero has no table', async () => {
    renderStats(ok, populated, populatedInsights)
    await pageText()

    const [, , played, month] = headline()
    expect(played).toEqual({
      label: 'Played',
      value: '4.4%',
      note: '177 of 4,000 charts Encore can match',
      // One record on the page, so nothing is tagged and nothing needs to be.
      tag: null
    })
    expect(month.label).toBe('This month')
    expect(document.querySelectorAll('.src')).toHaveLength(0)
  })

  it('gives the month slot to the size on disk when there is no log to date a play', async () => {
    // A full score table and an empty log. Clone Hero's table has no dates, so "this month"
    // cannot be answered at all; and with no log there is no count of matchable charts either,
    // so the share is of the whole library and says so.
    renderStats(status({ available: false, reason: 'ok' }), stats(), insights(), owner)
    await pageText()

    expect(headline().slice(2)).toEqual([
      { label: 'Played', value: '2.0%', note: '84 of 4,210 charts in your library', tag: null },
      { label: 'On disk', value: '61 GB', note: 'across 4,210 charts', tag: null }
    ])
  })

  it('never opens on a dash in any state it can be in', async () => {
    const states: Array<[PlayDataStatus, PlayStats, PlayInsights, LifetimeScores | null]> = [
      [ok, populated, populatedInsights, owner],
      [ok, populated, populatedInsights, null],
      [status({ available: false, reason: 'ok' }), stats(), insights(), owner],
      [noPlays, stats(), insights(), lifetime()],
      // A log with plays and no notes: the accuracy below is a dash, and stays below.
      [ok, stats({ totalPlays: 3, firstPlayedAt: '2026-03-03T00:00:00Z' }), insights(), null]
    ]
    for (const [playStatus, playStats, playInsights, playLifetime] of states) {
      renderStats(playStatus, playStats, playInsights, playLifetime)
      await pageText()
      const drawn = headline()
      expect(drawn).toHaveLength(4)
      for (const figure of drawn) {
        expect(figure.value, figure.label).not.toBe('—')
        expect(figure.value, figure.label).not.toBe('')
      }
      document.body.innerHTML = ''
      vi.unstubAllGlobals()
    }
  })

  it('counts this month off the days in it, and prints a zero as a zero', async () => {
    // A play dated two months ago is in the log and not in this month.
    const old = localDay(new Date(Date.now() - 70 * 86_400_000))
    renderStats(ok, populated, insights({ ...populatedInsights, days: [{ day: old, plays: 9 }] }))
    await pageText()

    expect(headline()[3]).toEqual({
      label: 'This month',
      value: '0',
      note: 'no play watched yet this month',
      tag: null
    })
  })

  it('prints a count that runs past its own denominator as a count, not as a share', async () => {
    // Clone Hero can hold a record for more charts than Encore can currently match.
    renderStats(
      ok,
      populated,
      populatedInsights,
      lifetime({ status: { ...owner.status }, totals: { ...owner.totals, chartsInLibrary: 5200 } })
    )
    await pageText()

    const played = headline()[2]
    expect(played.value).toBe('5,200')
    expect(played.value).not.toContain('%')
    expect(played.note).toBe('charts, more than the 4,000 charts Encore can match')
  })

  it('never rounds a share into nothing or into everything', async () => {
    const share = async (chartsInLibrary: number): Promise<string> => {
      renderStats(
        ok,
        populated,
        populatedInsights,
        lifetime({ status: { ...owner.status }, totals: { ...owner.totals, chartsInLibrary } })
      )
      await pageText()
      const value = headline()[2].value
      document.body.innerHTML = ''
      vi.unstubAllGlobals()
      return value
    }
    // One chart of 4,000 is 0.025%, which is not 0%. 3,999 of 4,000 is not 100%.
    expect(await share(1)).toBe('<0.1%')
    expect(await share(3999)).toBe('99.9%')
    expect(await share(4000)).toBe('100%')
    expect(await share(2640)).toBe('66%')
    expect(await share(0)).toBe('0%')
  })

  it('draws every play figure under one label, so none is on the page twice', async () => {
    renderStats(ok, populated, populatedInsights, owner)
    await pageText()

    const labels = [
      ...[...document.querySelectorAll('.tile .t-label')].map((el) => squash(el.textContent)),
      ...headline().map((figure) => figure.label.toUpperCase())
    ]
    expect(new Set(labels).size, `${labels.join(', ')} repeats a figure`).toBe(labels.length)
    // Each record's own figures stay in that record's card. The headline restates one of them
    // as a share and takes none of them away.
    expect(squash(card('What Clone Hero kept').textContent)).toContain('LIFETIME PLAYS')
    expect(squash(card('What Encore has watched').textContent)).toContain('ACCURACY')
  })
})

/**
 * The reach block: how much of the library has been played at all, one bar per record.
 */
describe('Insights: how much of the library has been played', () => {
  it('draws a bar per record against one denominator, and names which is which', async () => {
    renderStats(ok, populated, populatedInsights, owner)
    await pageText()

    const reach = document.querySelector('.reach')
    const text = squash(reach?.textContent)
    expect(text).toContain('Library played')
    expect(text).toContain('Clone Hero')
    expect(text).toContain('84')
    expect(text).toContain('Encore')
    expect(text).toContain('177')
    expect(text).toContain('of 4,000 charts Encore can match a play to')
    // Two bars side by side and never one inside the other: the counts come from tables nothing
    // joins, and a nested bar would assert a subset claim the page declines to make.
    expect(reach?.querySelectorAll('.r-row')).toHaveLength(2)
    expect(squash(reach?.querySelector('h2 .src')?.textContent)).toBe('BOTH RECORDS')
  })

  it('drops the row labels when only one record is on the page', async () => {
    renderStats(ok, populated, populatedInsights)
    await pageText()

    const reach = document.querySelector('.reach')
    expect(reach?.querySelectorAll('.r-row')).toHaveLength(1)
    expect(reach?.querySelectorAll('.r-key')).toHaveLength(0)
    expect(reach?.textContent).toContain('177')
  })

  it('draws no bar at all when nothing in the library can be matched to a play', async () => {
    // There is no ratio to draw against a zero, and a full-width empty track would read as "you
    // have played none of your library", which is a claim about the user rather than the scan.
    renderStats(
      ok,
      populated,
      insights({ coverage: { inLibrary: 900, identified: 0, withPlay: 0, playsOffLibrary: 0 } })
    )
    await pageText()

    expect(document.querySelector('.reach .r-row')).toBeNull()
    expect(document.querySelector('.reach .r-track')).toBeNull()
    expect(await pageText()).toContain('Nothing in your library can be matched to a play yet')
  })

  it('gives a bar its true share, with no minimum stub', async () => {
    renderStats(ok, populated, populatedInsights, owner)
    await pageText()

    // 84 of 4,000 is 2.1%, and the page's ranking bars floor themselves at 2%. Against a
    // denominator in the thousands that floor would be most of the bar, so this one has none.
    const fills = [...document.querySelectorAll('.reach .r-fill')] as HTMLElement[]
    expect(fills[0].style.width).toBe(`${(84 / 4000) * 100}%`)
    expect(fills[1].style.width).toBe(`${(177 / 4000) * 100}%`)
  })

  it('keeps the count whole when it runs past its own denominator', async () => {
    // The two counts come from tables nothing joins, so nothing guarantees the smaller one is
    // smaller. The bar is what gives: its track hides the overflow, measured in
    // scripts/measure-stats-page.mjs. The number never gives, which is the whole rule.
    renderStats(
      ok,
      populated,
      populatedInsights,
      lifetime({ status: { ...owner.status }, totals: { ...owner.totals, chartsInLibrary: 5200 } })
    )
    await pageText()

    const reach = document.querySelector('.reach')
    expect(reach?.textContent).toContain('5,200')
    const fill = document.querySelector('.reach .r-fill') as HTMLElement
    expect(Number.parseFloat(fill.style.width)).toBeGreaterThan(100)
  })
})

/**
 * Colour on this page names an instrument and nothing else, which is the rule tokens.css states
 * and DiffPips.svelte already follows. Two surfaces disagreeing about what a guitar looks like
 * is worse than neither being coloured.
 */
describe('Insights: the instruments you play', () => {
  it("draws a bar in its instrument's own colour, the one the difficulty pips use", async () => {
    renderStats(ok, populated, populatedInsights)
    await pageText()

    const rows = [...document.querySelectorAll('.breakdown')]
      .find((b) => b.querySelector('h3')?.textContent === 'Instrument')
      ?.querySelectorAll('.bd-row')
    expect([...(rows ?? [])].map((r) => r.getAttribute('style'))).toEqual([
      '--pip: var(--inst-guitar);',
      '--pip: var(--inst-drums);'
    ])
  })

  it('leaves difficulty uncoloured, because a difficulty is not a part', async () => {
    renderStats(ok, populated, populatedInsights)
    await pageText()

    const rows = [...document.querySelectorAll('.breakdown')]
      .find((b) => b.querySelector('h3')?.textContent === 'Difficulty')
      ?.querySelectorAll('.bd-row')
    expect([...(rows ?? [])].map((r) => r.getAttribute('style'))).toEqual([null])
  })

  it('draws an instrument it has never heard of uncoloured, not as another one', async () => {
    renderStats(
      ok,
      stats({
        totalPlays: 5,
        firstPlayedAt: '2026-03-03T00:00:00Z',
        byInstrument: [
          { key: 'Guitar', plays: 4 },
          { key: 'Pro Drums (Real)', plays: 1 }
        ]
      }),
      populatedInsights
    )
    await pageText()

    const rows = [...document.querySelectorAll('.breakdown')]
      .find((b) => b.querySelector('h3')?.textContent === 'Instrument')
      ?.querySelectorAll('.bd-row')
    expect([...(rows ?? [])].map((r) => r.getAttribute('style'))).toEqual([
      '--pip: var(--inst-guitar);',
      null
    ])
    // The name is 90px of track wide at most, so the whole of it is on the hover.
    const keys = [...document.querySelectorAll('.bd-key')].map((el) => el.getAttribute('title'))
    expect(keys).toContain('Pro Drums (Real)')
  })
})
