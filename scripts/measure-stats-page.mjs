/**
 * Measure the Insights page in a real browser engine, at every width the shell supports.
 *
 *     npm run build
 *     node_modules/electron/dist/electron scripts/measure-stats-page.mjs
 *     LIBRARY=huge PLAYS=none node_modules/electron/dist/electron scripts/measure-stats-page.mjs
 *     SHOT=/some/dir node_modules/electron/dist/electron scripts/measure-stats-page.mjs
 *
 * A sibling of `scripts/measure-play-stats.mjs` rather than more of it. That script measures the
 * app shell, the sidebar, Home, the rail and Library as well, and this one has a single subject
 * and a set of widths to sweep it at; bolting a sweep onto a script that opens four other
 * screens would make every run of it four times as long for the other four's benefit.
 *
 * jsdom answers none of the questions below, because it applies no CSS and computes no layout.
 * The component test beside Stats.svelte pins which figure and which label the page shows in
 * which state. What cannot be pinned there, and is read here:
 *
 * 1. Does anything scroll sideways, stick out of the page, or stick out of its own card?
 * 2. Are the headline figures on one row, whole, with their source tag inside the card?
 * 3. How many columns do the two card rows make at this width, and does each card of a ranking
 *    leave its bars a track worth drawing and its names a readable box?
 * 4. Do the column charts keep their proportions? A column's width, the plot's height, and
 *    whether each bar's painted height is its count's share of the tallest. A column with
 *    charts in it must have a height and a column with none must have none.
 * 5. Can every count above a bar be read? Two neighbouring counts that overlap are two numbers
 *    nobody can read, and that is the failure a column chart has at five-digit counts.
 * 6. Does the intensity chart draw in its instrument's own colour, with the open-ended column
 *    last and the unrated charts stated beside it?
 * 7. Do the reach bars in the play history draw their true share, and does a count larger than
 *    its own denominator stay inside the track while its number stays whole?
 * 8. Does the charter row in the play history leave its name a readable box?
 * 9. How tall is the page?
 * 10. Does pressing a count leave for the Library with that count's filter set? Read last, and
 *     only when App hands the page a way to navigate; the run says which.
 *
 * LIBRARY picks what the catalog answers: `real` (the default, 4,210 charts), `huge` (20,000,
 * with five-digit counts, twelve decades and two junk years), `one` (a single chart), `empty`
 * (no charts), `sparse` (charts with no genre, no year, no length and no part read) and
 * `pending` (a storage read that never answers, which is the first read after an upgrade).
 *
 * PLAYS picks the play history: `both` (the default), `lifetime` (Clone Hero's table and nothing
 * Encore watched), `log` (the reverse) and `none`, which is every user on the day they install.
 * OVERFLOW=1 is the awkward-data run: a lifetime count larger than the charts Encore can match,
 * an instrument name the app has never heard of, and a difficulty outside the usual four.
 *
 * THEME picks the theme, and the run prints what each chart's bars, tracks and counts measure
 * against the card they are drawn on. A bar is a graphic and wants 3:1 against its ground; a
 * count is text and wants 4.5:1. Those are the two numbers a theme can break without moving a
 * single box.
 *
 * SHOT names a directory, and a PNG of the whole page is written there at each width.
 *
 * Touches nothing real: the preload written below answers every call from memory, from a
 * throwaway user-data directory, with no network and no catalogue.
 */
import { app, BrowserWindow } from 'electron'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { clickNav, evalIn, exitOnFailure, reached, sleep, waitFor } from './harness-lib.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

/**
 * The widths the page is read at.
 *
 * 960 is the window's own minimum (main/index.ts). Insights never draws the chart panel, so the
 * page has the window less the 212px sidebar at every one of them, and there is no narrower
 * column hiding behind a breakpoint the way there was when the rail was permanent. 1440 is not
 * in the default sweep and is the width the approved design was drawn at: WIDTHS=1440 reads it.
 */
const WIDTHS = (process.env.WIDTHS || '960,1120,1280,1600,1920').split(',').map(Number)

const library = process.env.LIBRARY || 'real'
const plays = process.env.PLAYS || 'both'
const lifetimeOn = plays === 'both' || plays === 'lifetime'
const logOn = plays === 'both' || plays === 'log'
/** Data that does not fit the frame the page draws it in. */
const awkward = process.env.OVERFLOW === '1'
const shotDir = process.env.SHOT || null
/** `violet` (the default), `midnight` or `light`: the theme the settings answer with. */
const theme = process.env.THEME || 'violet'

const { version } = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'))

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'encore-statspage-'))
const preloadPath = path.join(scratch, 'preload.cjs')

fs.writeFileSync(
  preloadPath,
  `const settings = {
  libraryFolders: ['/nonexistent'],
  waitingArtists: [],
  downloadFormat: 'sng',
  downloadConcurrency: 3,
  downloadVideos: false,
  chartFolderName: '{artist} - {name} ({charter})',
  previewVolume: 50,
  tourSeen: true,
  // The version this build is, so the launch does not open What's new over the page being
  // read. Any other value, including a newer one, counts as a version the user has not seen.
  lastSeenVersion: ${JSON.stringify(version)},
  theme: ${JSON.stringify(theme)}
}
const library = ${JSON.stringify(library)}
const lifetimeOn = ${lifetimeOn}
const logOn = ${logOn}
const awkward = ${awkward}

const PARTS = ['guitar', 'bass', 'drums', 'keys', 'rhythm', 'guitarcoop', 'guitarghl', 'bassghl', 'rhythmghl', 'guitarcoopghl']
const EDGES = [0, 120000, 180000, 240000, 300000, 420000]

/** One part's distribution from its seven ratings, its open bucket and its unrated count. */
const part = (instrument, ratings, open, max, unrated) => ({
  instrument,
  charted: ratings.reduce((a, b) => a + b, 0) + open + unrated,
  unrated,
  ratings: ratings.map((count, rating) => ({ rating, count })),
  open: { from: 7, count: open, max }
})
const noPart = (instrument) => part(instrument, [0, 0, 0, 0, 0, 0, 0], 0, null, 0)
const buckets = (counts) =>
  EDGES.map((minMs, i) => ({ minMs, maxMs: EDGES[i + 1] ?? null, count: counts[i] }))
const intensity = (given) => PARTS.map((name) => given[name] ?? noPart(name))

/**
 * A library of 4,210 charts, which is the owner's. Every list adds up to that number: five
 * named values, the remainder and the charts with no value at all.
 */
const real = {
  chartCount: 4210,
  charterCount: 311,
  totalLengthMs: 944550000,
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
      { value: 'A charter with a deliberately long name that has to ellipsise', count: 248 },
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
    guitar: part('guitar', [96, 224, 493, 1008, 1197, 560, 104], 18, 20, 310),
    bass: part('bass', [150, 400, 700, 800, 400, 200, 50], 0, null, 420),
    drums: part('drums', [40, 160, 380, 560, 480, 220, 58], 2, 7, 80),
    keys: part('keys', [10, 30, 50, 60, 40, 15, 5], 0, null, 30),
    rhythm: part('rhythm', [20, 40, 80, 90, 50, 15, 5], 0, null, 10),
    guitarghl: part('guitarghl', [2, 6, 10, 12, 8, 2, 0], 0, null, 4)
  })
}

/**
 * Twenty thousand charts, shaped to be awkward on purpose: neighbouring five-digit counts in
 * one chart, a drums-first library so the default part is not the first in the list, twelve
 * decades of which two are junk years, and a rating that runs to 20.
 */
const huge = {
  chartCount: 20000,
  charterCount: 2417,
  totalLengthMs: 4689000000,
  chartsWithLength: 19874,
  genres: {
    top: [
      { value: 'Rock', count: 6212 },
      { value: 'Metal', count: 4870 },
      { value: 'Alternative', count: 2211 },
      { value: 'Progressive Metal', count: 1408 },
      { value: 'Pop/Rock', count: 1107 }
    ],
    otherValues: 214,
    otherCharts: 4035,
    unknownCharts: 157
  },
  charters: {
    top: [
      { value: 'Harmonix', count: 2890 },
      { value: 'Neversoft', count: 1422 },
      { value: 'CustomSongsCentral', count: 977 },
      { value: 'xX_a charter whose name was typed with the caps lock on_Xx', count: 804 },
      { value: 'Miscellany', count: 611 }
    ],
    otherValues: 2412,
    otherCharts: 13214,
    unknownCharts: 82
  },
  decades: {
    known: [
      { decade: 1060, count: 1 },
      { decade: 1790, count: 3 },
      { decade: 1920, count: 2 },
      { decade: 1930, count: 4 },
      { decade: 1950, count: 41 },
      { decade: 1960, count: 512 },
      { decade: 1970, count: 1630 },
      { decade: 1980, count: 2204 },
      { decade: 1990, count: 3371 },
      { decade: 2000, count: 10480 },
      { decade: 2010, count: 12 },
      { decade: 2020, count: 1502 }
    ],
    unknownCharts: 238
  },
  lengths: { buckets: buckets([640, 2810, 10112, 4104, 1688, 520]), unknownCharts: 126 },
  intensity: intensity({
    guitar: part('guitar', [410, 1230, 2804, 4120, 3511, 2090, 1204], 131, 20, 2100),
    bass: part('bass', [900, 2200, 3600, 3100, 1800, 700, 210], 12, 9, 3300),
    drums: part('drums', [520, 1444, 3120, 10512, 1204, 950, 801], 340, 11, 911),
    keys: part('keys', [100, 300, 500, 600, 400, 150, 50], 4, 8, 300),
    rhythm: part('rhythm', [200, 400, 800, 900, 500, 150, 50], 0, null, 100),
    guitarcoop: part('guitarcoop', [20, 40, 80, 90, 50, 15, 5], 0, null, 10),
    guitarghl: part('guitarghl', [20, 60, 100, 120, 80, 20, 0], 0, null, 40),
    bassghl: part('bassghl', [10, 30, 50, 60, 40, 10, 0], 0, null, 20)
  })
}

/** One chart. Every list has one entry and every chart has one bar. */
const one = {
  chartCount: 1,
  charterCount: 1,
  totalLengthMs: 196000,
  chartsWithLength: 1,
  genres: { top: [{ value: 'Metalcore', count: 1 }], otherValues: 0, otherCharts: 0, unknownCharts: 0 },
  charters: { top: [{ value: 'SanicStudios', count: 1 }], otherValues: 0, otherCharts: 0, unknownCharts: 0 },
  decades: { known: [{ decade: 2010, count: 1 }], unknownCharts: 0 },
  lengths: { buckets: buckets([0, 0, 1, 0, 0, 0]), unknownCharts: 0 },
  intensity: intensity({
    guitar: part('guitar', [0, 0, 0, 1, 0, 0, 0], 0, null, 0),
    bass: part('bass', [0, 0, 0, 0, 0, 0, 0], 0, null, 1)
  })
}

/** Charts that say almost nothing about themselves: no genre, no year, no length, no part. */
const sparse = {
  chartCount: 37,
  charterCount: 1,
  totalLengthMs: 0,
  chartsWithLength: 0,
  genres: { top: [], otherValues: 0, otherCharts: 0, unknownCharts: 37 },
  charters: { top: [{ value: 'someone', count: 3 }], otherValues: 0, otherCharts: 0, unknownCharts: 34 },
  decades: { known: [], unknownCharts: 37 },
  lengths: { buckets: buckets([0, 0, 0, 0, 0, 0]), unknownCharts: 37 },
  intensity: intensity({})
}

const empty = {
  chartCount: 0,
  charterCount: 0,
  totalLengthMs: 0,
  chartsWithLength: 0,
  genres: { top: [], otherValues: 0, otherCharts: 0, unknownCharts: 0 },
  charters: { top: [], otherValues: 0, otherCharts: 0, unknownCharts: 0 },
  decades: { known: [], unknownCharts: 0 },
  lengths: { buckets: buckets([0, 0, 0, 0, 0, 0]), unknownCharts: 0 },
  intensity: intensity({})
}

const compositions = { real, pending: real, huge, one, sparse, empty }
const storages = {
  real: { chartCount: 4210, measuredCharts: 4210, totalBytes: 65820000000, videoBytes: 22980000000 },
  huge: { chartCount: 20000, measuredCharts: 19988, totalBytes: 1319413953331, videoBytes: 902000000000 },
  one: { chartCount: 1, measuredCharts: 1, totalBytes: 9437184, videoBytes: 0 },
  sparse: { chartCount: 37, measuredCharts: 37, totalBytes: 301989888, videoBytes: 0 },
  empty: { chartCount: 0, measuredCharts: 0, totalBytes: 0, videoBytes: 0 }
}

/**
 * The owner's real figures: 101 charts in Clone Hero's table, 144 lifetime plays, 21 of them
 * carrying a row nobody has decoded, best 665,629, against a library of 4,210 charts.
 */
const totals = {
  charts: 101,
  lifetimePlays: 144,
  // Larger than \`identified\` under OVERFLOW, which is a count that does not fit its own frame.
  chartsInLibrary: awkward ? 5200 : 84,
  chartsNotInLibrary: 17,
  chartsWithUnconfirmedRows: 21,
  bestScore: 665629,
  observedPlays: 15,
  observedCharts: 9
}
const answers = {
  settingsGet: () => settings,
  catalogQuery: () => [],
  catalogCount: () => compositions[library].chartCount,
  catalogFacets: () => ({ artists: [], genres: [], charters: [], years: [] }),
  catalogComposition: () => compositions[library],
  // The first read after an upgrade measures every chart before it answers. Never answering is
  // that state held still, so the page can be read while it says so.
  catalogStorage: () => (library === 'pending' ? new Promise(() => {}) : storages[library]),
  existsByMeta: () => [],
  downloadList: () => [],
  favouritesList: () => [],
  setlistsList: () => [],
  updatesLast: () => [],
  appUpdateStatus: () => ({
    currentVersion: '0.3.1',
    target: 'appimage',
    canApply: true,
    note: 'This AppImage can update itself.',
    state: { kind: 'current' }
  }),
  playStatus: () => ({
    available: logOn,
    reason: logOn || lifetimeOn ? 'ok' : 'noFile',
    path: '/home/player/.clonehero/scorestats.json',
    playCount: logOn ? 412 : 0
  }),
  playSummaries: () => [],
  playInsights: () => ({
    days: Array.from({ length: 60 }, (_, i) => ({
      day: new Date(Date.now() - (119 - i * 2) * 86400000).toISOString().slice(0, 10),
      plays: 1 + ((i * 7) % 9)
    })),
    coverage: { inLibrary: 4210, identified: 4000, withPlay: 177, playsOffLibrary: 6 },
    topCharters: Array.from({ length: 12 }, (_, i) => ({
      charter: i === 0 ? 'A charter with a deliberately long name that has to ellipsise' : 'Charter ' + i,
      owned: 40 - i,
      played: 12 - i,
      plays: 31 - i * 2
    })),
    recent: Array.from({ length: 8 }, (_, i) => ({
      checksum: String(i).repeat(32).slice(0, 32),
      playedAt: new Date(Date.now() - i * 3600000).toISOString(),
      songName: i === 0 ? 'A song with a deliberately long title that has to ellipsise' : 'Chart ' + i,
      artistName: 'Rush',
      charterName: 'someone',
      instrument: 'Guitar',
      difficulty: 'Expert',
      score: 1234567 - i * 1000,
      accuracy: 0.9812,
      isFc: i % 3 === 0,
      isPfc: i === 0
    }))
  }),
  playLifetime: () => ({
    status: {
      available: lifetimeOn,
      reason: lifetimeOn ? 'ok' : 'noFile',
      scoreDataPath: '/home/player/.config/unity3d/srylain Inc_/Clone Hero/scoredata.bin',
      scoresExtPath: '/home/player/.config/unity3d/srylain Inc_/Clone Hero/scoresext.bin',
      lastImportAt: lifetimeOn ? '2026-09-12T10:00:00.000Z' : null,
      usedBackup: false,
      pairRefused: false,
      folderSource: 'probe'
    },
    totals,
    charts: []
  }),
  playStats: () => ({
    totalPlays: 412,
    chartsPlayed: 177,
    fcCount: 58,
    pfcCount: 4,
    notesHit: 1043998,
    totalNotes: 1102771,
    bestScore: 1234567,
    longestStreak: 2048,
    firstPlayedAt: '2026-03-03T18:04:11.1234567Z',
    lastPlayedAt: '2026-09-01T20:00:00.0000000Z',
    // Under OVERFLOW these carry names the app has never met: an instrument key that maps to no
    // colour and a difficulty outside the four the game usually writes.
    byInstrument: awkward
      ? [
          { key: 'Guitar', plays: 300 },
          { key: 'Drums', plays: 80 },
          { key: 'Bass', plays: 20 },
          { key: 'Pro Drums (Real)', plays: 12 }
        ]
      : [
          { key: 'Guitar', plays: 300 },
          { key: 'Drums', plays: 80 },
          { key: 'Bass', plays: 32 }
        ],
    byGame: [{ key: 'cloneHero', plays: 400 }],
    byDifficulty: awkward
      ? [
          { key: 'Expert', plays: 400 },
          { key: 'Expert+', plays: 12 }
        ]
      : [
          { key: 'Expert', plays: 380 },
          { key: 'Hard', plays: 32 }
        ],
    topCharts: Array.from({ length: 10 }, (_, i) => ({
      checksum: String(i).repeat(32).slice(0, 32),
      songName: i === 0 ? 'A song with a deliberately long title that has to ellipsise' : 'Chart ' + i,
      artistName: 'Rush',
      charterName: 'someone',
      timesPlayed: 137 - i * 12,
      bestScore: 1234567 - i * 1000
    }))
  })
}
window.encore = new Proxy(
  {},
  {
    get(_target, key) {
      if (typeof key !== 'string') return undefined
      if (key.startsWith('on')) return () => () => {}
      return (...args) => Promise.resolve(answers[key] ? answers[key](...args) : undefined)
    }
  }
)
`
)

app.setPath('userData', path.join(scratch, 'userdata'))
app.commandLine.appendSwitch('disable-gpu')

exitOnFailure('measure-stats-page')

const PAGE = `(() => {
  const round = (n) => Math.round(n)
  const box = (el) => el.getBoundingClientRect()
  const text = (el) => (el ? el.textContent.replace(/\\s+/g, ' ').trim() : null)
  // A Range over the element's own contents measures the text and nothing else, which is the
  // number that decides whether an ellipsis appears. scrollWidth against clientWidth answers
  // wrongly on a padded inline box: see the sidebar block in measure-play-stats.mjs.
  const textWidth = (el) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    return range.getBoundingClientRect().width
  }
  const clipped = (el) => textWidth(el) > el.clientWidth + 1
  const page = document.querySelector('.stats')
  const view = document.querySelector('main.view')
  const cards = [...document.querySelectorAll('.stats .card')]
  // Not painted where its box says it is: text kept for a screen reader, and a reach fill, which
  // is wider than its track when a count runs past its denominator and is clipped by that track.
  const hidden = (el) => el.closest('.sr-only') !== null || el.matches('.r-fill')
  // How many columns a row of cards makes: the distinct left edges on its first line.
  const columnsOf = (selector) => {
    const row = document.querySelector(selector)
    if (!row) return null
    const kids = [...row.children]
    if (kids.length === 0) return 0
    const top = Math.min(...kids.map((k) => round(box(k).top)))
    return kids.filter((k) => round(box(k).top) === top).length
  }

  const figures = [...document.querySelectorAll('.headline .figure')].map((f) => {
    const value = f.querySelector('.f-value')
    const tag = f.querySelector('.src')
    return {
      label: text(f.querySelector('.f-label')),
      value: text(value),
      note: text(f.querySelector('.f-note')),
      width: round(box(f).width),
      height: round(box(f).height),
      valueFits: value ? textWidth(value) <= value.clientWidth + 1 : null,
      // A value that wrapped is a headline in two pieces. A state in the slot carries padding to
      // match a figure's height, which is not a second line and is taken off first.
      valueLines: value
        ? round(
            (box(value).height -
              parseFloat(getComputedStyle(value).paddingTop) -
              parseFloat(getComputedStyle(value).paddingBottom)) /
              parseFloat(getComputedStyle(value).lineHeight)
          )
        : null,
      tagInsideCard: tag ? round(box(tag).right) <= round(box(f).right) : null
    }
  })

  const rankings = [...document.querySelectorAll('.ranking')].map((list) => {
    const rows = [...list.querySelectorAll('.rk-row')]
    return {
      kind: list.classList.contains('genre') ? 'genre' : 'charter',
      rows: rows.length,
      pressable: rows.filter((r) => r.tagName === 'BUTTON').length,
      nameWidth: rows.length ? round(box(rows[0].querySelector('.rk-name')).width) : null,
      namesClipped: rows.filter((r) => clipped(r.querySelector('.rk-name'))).length,
      trackWidth: rows.length ? round(box(rows[0].querySelector('.rk-track')).width) : null,
      // The first row is the longest by construction, so its fill is the whole track.
      fills: rows.map((r) => round(box(r.querySelector('.rk-fill')).width)),
      counts: rows.map((r) => text(r.querySelector('.rk-count'))),
      rest: [...(list.parentElement.querySelectorAll('.rest li') ?? [])].map((li) => text(li)),
      // The remainder must not be a bar: it is a count under the ranking, not an entry in it.
      restHasBar: list.parentElement.querySelector('.rest .rk-track') !== null
    }
  })

  const charts = [...document.querySelectorAll('.cols')].map((chart) => {
    const cols = [...chart.querySelectorAll('.c-col')]
    const counts = cols.map((c) => c.querySelector('.c-count'))
    const bars = cols.map((c) => c.querySelector('.c-bar'))
    const numbers = counts.map((c) => Number(c.textContent.replace(/[^0-9]/g, '')))
    const peak = Math.max(...numbers)
    const heights = bars.map((b) => box(b).height)
    const tallest = Math.max(...heights)
    // Two counts that share any horizontal pixel, with the gap between them. A gap under 2px
    // reads as one number.
    const gaps = counts.slice(1).map((c, i) => round(box(c).left - box(counts[i]).right))
    const plot = chart.querySelector('.c-plot')
    return {
      name: chart.getAttribute('aria-label'),
      card: round(box(chart.closest('.card')).width),
      columns: cols.length,
      pressable: cols.filter((c) => c.querySelector('button')).length,
      columnWidth: cols.length ? round(box(cols[0]).width) : null,
      plotHeight: plot ? round(box(plot).height) : null,
      chartWidth: round(box(chart).width),
      labels: cols.map((c) => text(c.querySelector('.c-label'))),
      counts: counts.map((c) => text(c)),
      barHeights: heights.map((h) => Number(h.toFixed(1))),
      tightestCountGap: gaps.length ? Math.min(...gaps) : null,
      // A label under a bar that runs into its neighbour.
      tightestLabelGap: (() => {
        const labels = cols.map((c) => c.querySelector('.c-label'))
        const widths = labels.map((l) => {
          const range = document.createRange()
          range.selectNodeContents(l)
          return range.getBoundingClientRect()
        })
        const g = widths.slice(1).map((w, i) => round(w.left - widths[i].right))
        return g.length ? Math.min(...g) : null
      })(),
      // Each bar's painted height against its count's share of the tallest, in pixels. The 2px
      // floor a column with charts is given is the only thing allowed to break this.
      worstHeightError: Number(
        Math.max(
          ...numbers.map((n, i) => {
            const expected = peak > 0 ? (n / peak) * tallest : 0
            return n > 0 && expected < 2 ? 0 : Math.abs(heights[i] - expected)
          })
        ).toFixed(2)
      ),
      emptyColumnsWithABar: numbers.filter((n, i) => n === 0 && heights[i] > 0).length,
      filledColumnsWithNoBar: numbers.filter((n, i) => n > 0 && heights[i] < 1).length,
      barColor: bars.length ? getComputedStyle(bars[0]).backgroundColor : null
    }
  })

  // What the page is painted in. Relative luminance and contrast as WCAG defines them, over the
  // colours the engine resolved, so this reads whatever the theme made of each token.
  const rgb = (css) => (css.match(/[\\d.]+/g) || []).slice(0, 3).map(Number)
  const luminance = (css) => {
    const [r, g, b] = rgb(css).map((v) => {
      const c = v / 255
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const contrast = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return Number(((hi + 0.05) / (lo + 0.05)).toFixed(2))
  }
  const paintOf = (el, property = 'backgroundColor') => (el ? getComputedStyle(el)[property] : null)
  const against = (el, ground, property) => (el && ground ? contrast(paintOf(el, property), ground) : null)
  const firstCard = document.querySelector('.stats .card')
  const cardGround = paintOf(firstCard)
  const paint = {
    theme: document.documentElement.dataset.theme ?? null,
    window: paintOf(document.body),
    card: cardGround,
    cardOnWindow: firstCard ? contrast(cardGround, paintOf(document.body)) : null,
    headlineValue: against(document.querySelector('.f-value'), cardGround, 'color'),
    headlineNote: against(document.querySelector('.f-note'), cardGround, 'color'),
    heading: against(document.querySelector('.stats h2'), cardGround, 'color'),
    rankName: against(document.querySelector('.rk-name'), cardGround, 'color'),
    rankTrackOnCard: against(document.querySelector('.rk-track'), cardGround),
    rankFillOnTrack: (() => {
      const fill = document.querySelector('.rk-fill')
      const track = document.querySelector('.rk-track')
      return fill && track ? contrast(paintOf(fill), paintOf(track)) : null
    })(),
    restText: against(document.querySelector('.rest li'), cardGround, 'color'),
    charts: [...document.querySelectorAll('.cols')].map((chart) => ({
      name: chart.getAttribute('aria-label'),
      bar: paintOf(chart.querySelector('.c-bar')),
      barOnCard: against(chart.querySelector('.c-bar'), cardGround),
      countOnCard: against(chart.querySelector('.c-count'), cardGround, 'color'),
      labelOnCard: against(chart.querySelector('.c-label'), cardGround, 'color')
    })),
    notes: against(document.querySelector('.notes li'), cardGround, 'color'),
    sourceTag: against(document.querySelector('.src.lifetime'), cardGround, 'color'),
    activityBar: against(document.querySelector('.chart .fill'), cardGround),
    reachFillOnTrack: (() => {
      const fill = document.querySelector('.r-fill')
      const track = document.querySelector('.r-track')
      return fill && track ? contrast(paintOf(fill), paintOf(track)) : null
    })(),
    breakdownBars: [...document.querySelectorAll('.breakdown .bd-fill')].map((fill) => ({
      bar: paintOf(fill),
      onTrack: contrast(paintOf(fill), paintOf(fill.parentElement))
    }))
  }

  const select = document.querySelector('.intensity select')
  const reach = document.querySelector('.reach')
  const charters = [...document.querySelectorAll('.ch-row')]
  const tiles = [...document.querySelectorAll('.stats .tile')]

  // Anything a card is holding that sticks out of the card, which is what "cut" looks like
  // from the inside: the card does not clip, so its content is drawn over the gutter.
  const pastItsCard = cards.reduce((n, card) => {
    const edge = round(box(card).right) + 1
    return n + [...card.querySelectorAll('*')].filter((el) => !hidden(el) && round(box(el).right) > edge).length
  }, 0)
  // Text that is ellipsised without being one of the boxes meant to ellipsise a long name.
  const meantToClip = '.rk-name, .name, .meta, .bd-key, .r-key'
  const clippedText = [...page.querySelectorAll('*')].filter(
    (el) =>
      !hidden(el) &&
      !el.matches(meantToClip) &&
      el.children.length === 0 &&
      el.textContent.trim() !== '' &&
      getComputedStyle(el).overflow !== 'visible' &&
      clipped(el)
  ).length

  return {
    viewWidth: view ? round(box(view).width) : null,
    pageWidth: page ? round(box(page).width) : null,
    pageHeight: page ? round(page.scrollHeight) : null,
    viewportsOfScroll: page && view ? Number((page.scrollHeight / box(view).height).toFixed(2)) : null,
    pageScrollsSideways: page ? page.scrollWidth > page.clientWidth + 1 : null,
    viewScrollsSideways: view ? view.scrollWidth > view.clientWidth + 1 : null,
    childrenPastRightEdge: page
      ? [...page.querySelectorAll('*')].filter((el) => !hidden(el) && round(box(el).right) > round(box(page).right) + 1).length
      : null,
    pastItsCard,
    clippedText,
    paint,
    caveat: text(document.querySelector('.caveat')),
    statusLines: [...document.querySelectorAll('.stats > .line, .stats > .status, .stats > .sub-note')].map(text),
    headlineRows: [...new Set(figures.map((_, i) => round(box(document.querySelectorAll('.headline .figure')[i]).top)))].length,
    figures,
    emptyCard: text(document.querySelector('.card.empty')),
    trioColumns: columnsOf('.trio'),
    trioCards: [...document.querySelectorAll('.trio > .card')].map((c) => ({
      heading: text(c.querySelector('h2')),
      width: round(box(c).width),
      height: round(box(c).height)
    })),
    rankings,
    thirdCard: text(document.querySelector('.trio .third'))?.slice(0, 220) ?? null,
    topRows: document.querySelectorAll('.most .top-row').length,
    narrowestTopName: (() => {
      const names = [...document.querySelectorAll('.most .top-row .name')]
      return names.length ? Math.min(...names.map((n) => round(box(n).width))) : null
    })(),
    chartsColumns: columnsOf('.charts'),
    charts,
    intensity: select
      ? {
          chosen: select.value,
          choices: [...select.options].map((o) => o.textContent.replace(/\\s+/g, ' ').trim()),
          notes: [...document.querySelectorAll('.intensity .notes li')].map(text)
        }
      : { missing: text(document.querySelector('.intensity')) },
    chartMessages: [...document.querySelectorAll('.charts .line')].map(text),
    playCards: [...document.querySelectorAll('.plays-grid > .card')].map((c) => ({
      heading: text(c.querySelector('h2')),
      width: round(box(c).width),
      height: round(box(c).height)
    })),
    tiles: tiles.length,
    tilesOverflowing: tiles.filter((t) => t.scrollWidth > t.clientWidth + 1).length,
    narrowestTile: tiles.length ? Math.min(...tiles.map((t) => round(box(t).width))) : null,
    // The reach bars. A fill's painted share of its track against the share the numbers state:
    // the two agree, or the bar is not drawing the data.
    reachRows: reach
      ? [...reach.querySelectorAll('.r-row')].map((row) => {
          const track = row.querySelector('.r-track')
          const fill = row.querySelector('.r-fill')
          return {
            key: text(row.querySelector('.r-key')),
            count: text(row.querySelector('.r-count')),
            countClipped: clipped(row.querySelector('.r-count')),
            trackWidth: round(box(track).width),
            paintedShare: Number((box(fill).width / (box(track).width - 2)).toFixed(5)),
            // A fill wider than its track is data past the frame. The track hides its overflow,
            // so the bar stops at the end and the number beside it is still the real one.
            fillPastTrack: round(box(fill).right) > round(box(track).right)
          }
        })
      : null,
    instrumentBars: [...document.querySelectorAll('.breakdown')]
      .filter((b) => text(b.querySelector('h3')) === 'Instrument')
      .flatMap((b) =>
        [...b.querySelectorAll('.bd-row')].map((row) => ({
          key: text(row.querySelector('.bd-key')),
          keyClipped: clipped(row.querySelector('.bd-key')),
          color: getComputedStyle(row.querySelector('.bd-fill')).backgroundColor
        }))
      ),
    charterRows: charters.length,
    charterMeterShown: charters.length
      ? getComputedStyle(charters[0].querySelector('.bd-track')).display !== 'none'
      : null,
    narrowestCharterName: charters.length
      ? Math.min(...charters.map((r) => round(box(r.querySelector('.name')).width)))
      : null,
    narrowestRecentName: (() => {
      const names = [...document.querySelectorAll('.recent-row .name')]
      return names.length ? Math.min(...names.map((n) => round(box(n).width))) : null
    })(),
    activityBars: document.querySelectorAll('.chart .col').length,
    activityChartWidth: document.querySelector('.chart') ? round(box(document.querySelector('.chart')).width) : null
  }
})()`

/**
 * One window, resized between reads, rather than one window per width.
 *
 * Every rule that changes with width here is a container query on the live box, so a resize
 * re-runs it. A window per width also failed in practice: tearing down an offscreen window
 * while the next one starts loading makes the next `loadFile` reject with ERR_FAILED.
 */
const height = Number(process.env.HEIGHT || 800)

app.whenReady().then(async () => {
  console.log(
    `library ${library}, plays ${plays}, theme ${theme}${awkward ? ', AWKWARD DATA' : ''}`
  )
  if (shotDir) fs.mkdirSync(shotDir, { recursive: true })
  const win = new BrowserWindow({
    width: Math.max(...WIDTHS),
    height,
    show: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: false,
      sandbox: false,
      backgroundThrottling: false,
      offscreen: true
    }
  })
  win.webContents.setFrameRate(30)
  await win.loadFile(path.join(here, '..', 'out', 'renderer', 'index.html'))
  await waitFor(win, `document.querySelector('.home') || document.querySelector('nav.sidebar')`, {
    what: 'the app shell'
  })
  // The row is called Insights. It was Statistics, and Stats before that, and this once waited
  // forty seconds for a name the sidebar had stopped drawing.
  await clickNav(win, 'Insights')
  await waitFor(
    win,
    `document.querySelector('.stats') && !/LOADING|COUNTING/.test(document.querySelector('.stats').textContent)`,
    { what: 'the Insights page with its figures in' }
  )

  for (const width of WIDTHS) {
    win.setContentSize(width, height)
    await waitFor(win, `window.innerWidth === ${width}`, { what: `a ${width}px viewport` })
    await sleep(400)
    console.log(`\n=== ${width}px ===`)
    console.log(JSON.stringify(await evalIn(win, PAGE), null, 1))
    if (shotDir) {
      // The page scrolls inside the shell, so the window is made tall enough to hold all of it
      // for the length of one capture and put back afterwards.
      const full = await evalIn(
        win,
        `document.querySelector('.stats').scrollHeight + window.innerHeight - document.querySelector('main.view').clientHeight`
      )
      win.setContentSize(width, Math.min(Math.max(full, height), 6000))
      await sleep(500)
      const image = await win.webContents.capturePage()
      const file = path.join(
        shotDir,
        `insights-${library}-${plays}${awkward ? '-awkward' : ''}${theme === 'violet' ? '' : `-${theme}`}-${width}.png`
      )
      fs.writeFileSync(file, image.toPNG())
      console.log(`shot ${file}`)
      win.setContentSize(width, height)
      await sleep(200)
    }
  }

  // Last, because it leaves the page: does a count take the reader to the charts behind it?
  // Only when App hands Insights a way to navigate. Without one the rows are plain text by
  // design, and this says so instead of waiting for a button that is not going to be drawn.
  const row = `document.querySelector('.stats .ranking button.rk-row')`
  if (!(await evalIn(win, `!!${row}`))) {
    const rows = await evalIn(win, `document.querySelectorAll('.stats .ranking .rk-row').length`)
    console.log(
      rows > 0
        ? '\nway out: NOT REACHED. The rankings are plain rows, so App passes Insights no onNavigate.'
        : '\nway out: NOT REACHED. This library has no ranking to press.'
    )
  } else {
    const picked = await evalIn(
      win,
      `${row}.querySelector('.rk-name').textContent.trim() + ' | ' + ${row}.querySelector('.rk-count').textContent.trim()`
    )
    await evalIn(win, `${row}.click(), 1`)
    const genre = `document.querySelector('select[aria-label="Filter by genre"]')`
    if (await reached(win, genre)) {
      await sleep(600)
      console.log(
        '\nway out: ' +
          JSON.stringify(
            await evalIn(
              win,
              `({ pressed: ${JSON.stringify(picked)}, libraryGenreFilter: ${genre}.value, insightsGone: document.querySelector('.stats') === null })`
            )
          )
      )
    } else {
      console.log(
        `\nway out: NOT REACHED. Pressed ${picked} and no Library genre filter appeared within 8s.`
      )
    }
  }
  app.exit(0)
})
