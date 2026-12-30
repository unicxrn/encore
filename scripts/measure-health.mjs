/**
 * Measure the Health page in a real browser engine, without a window.
 *
 *     npm run build
 *     env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE TMPDIR="$PWD/.build-tmp" \
 *       xvfb-run -a --server-args="-screen 0 1920x1080x24" \
 *       node_modules/electron/dist/electron scripts/measure-health.mjs \
 *       --ozone-platform=x11 --disable-gpu --disable-software-rasterizer
 *
 *     SHOTS=.build-tmp/shots ...     also write a screenshot of every state at 1280 and 1920,
 *                                    in all three themes
 *     ONLY=huge ...                  one library instead of all of them
 *     EVERY=1 SHOTS=dir ...          the pictures with every section open
 *     TALL=2200 ...                  make the 1280 window that tall, so one screenshot holds
 *                                    the whole page
 *
 * The jsdom tests cannot answer any of this: they apply no CSS and compute no layout, so every
 * tile is zero pixels wide, nothing wraps and nothing can overflow. This runs the built renderer
 * offscreen and reads the geometry back out.
 *
 * What is asked, and what fails the run:
 *
 *   sideways   The page or the document scrolling horizontally.
 *   outside    Anything drawn past the edge of the page's column.
 *   clipped    Text cut off by its own box, on anything but a chart's name, its artist line or
 *              a path. Those three are allowed to end in an ellipsis; a count, a tile's name or
 *              a button is not.
 *   tiles      All six tiles, in two rows of three wherever three fit, and every tile a box with
 *              its count inside it.
 *   buttons    Every row of every open list holding a control beside Show in folder. A row with
 *              nothing to press is what this page exists not to have.
 *   opening    How long a press on a section takes to put its content on screen, timed on the
 *              24,000 finding library. The page holds no report, so this should not grow with
 *              the report.
 *   rows       That a list never holds more rows than it asked for, which is what "paged" means.
 *
 * The libraries:
 *
 *   clean      1,204 charts and no findings: the all-clear.
 *   forty      Forty findings on twelve charts, with every kind of section on the page: broken,
 *              repairable, an undo, duplicates in all three tiers, three outdated charts (one
 *              with room, one whose own copy is in the way, one with two offers), missing details
 *              and missing assets.
 *   huge       24,000 findings on 219 charts, the reference library's shape.
 *   never      No check has ever finished and one is running.
 *
 * The widths are the ones the shell supports, plus one column no window width gives by itself:
 * "509" is a 1280px window with the page held to 509px, which is what the chart panel leaves it
 * at a 1121px window. It stands in for that state without having to select a chart first.
 *
 * What it touches: nothing. No network, no catalog, no library, no settings. The preload written
 * below answers every call from memory.
 */
import { app, BrowserWindow } from 'electron'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { clickNav, evalIn, exitOnFailure, sleep, waitFor } from './harness-lib.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
// The version this build calls itself, so the changelog dialog has nothing new to announce.
const VERSION = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8')).version

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'encore-measure-'))
const preloadPath = path.join(scratch, 'preload.cjs')
fs.writeFileSync(
  preloadPath,
  `const ask = new URLSearchParams(location.search)
const state = ask.get('state') || 'forty'
const platform = ask.get('platform') || 'linux'
const NOW = Date.now()
const MIN = 60 * 1000

const settings = {
  libraryFolders: [{ path: '/library', isDefault: true }],
  downloadFormat: 'sng',
  downloadConcurrency: 3,
  downloadVideos: false,
  chartFolderName: '{artist} - {name} ({charter})',
  previewVolume: 50,
  tourSeen: true,
  lastSeenVersion: ${JSON.stringify(VERSION)},
  theme: ask.get('theme') || 'violet',
  interfaceSize: 'default',
  exploreLayout: 'list'
}

// How each code used below is graded on this platform: severity, group, the kind of row it is
// and the repair that covers it. The same answers main gives, written out because a preload
// cannot import the app's own rules.
const badVideo = platform === 'linux' ? ['quality', 'other'] : ['portability', 'portability']
const GRADE = {
  noAudio: ['blocking', 'missing', 'folder', null],
  noNotes: ['blocking', 'chart', 'chart', null],
  badAlbumArt: ['blocking', 'damaged', 'folder', null],
  badChart: ['blocking', 'chart', 'folder', null],
  multipleChart: ['quality', 'chart', 'folder', null],
  missingProperty: ['quality', 'metadata', 'metadata', null],
  invalidIni: ['quality', 'metadata', 'folder', 'invalidIni'],
  badVideo: [badVideo[0], badVideo[1], 'folder', 'badVideo'],
  albumArtSize: ['quality', 'damaged', 'folder', 'albumArtSize'],
  extraValue: ['quality', 'metadata', 'metadata', 'extraValue'],
  missingRating: ['quality', 'metadata', 'metadata', null],
  noSections: ['quality', 'chart', 'chart', null],
  isDefaultBPM: ['quality', 'chart', 'chart', null],
  badSustainGap: ['quality', 'chart', 'chart', null],
  babySustain: ['quality', 'chart', 'chart', null],
  brokenNote: ['quality', 'chart', 'chart', null],
  invalidChord: ['quality', 'chart', 'chart', null],
  difficultyForbiddenNote: ['quality', 'chart', 'chart', null]
}
const SAYS = {
  noAudio: () => 'No audio files were found.',
  noNotes: () => 'This chart has no notes.',
  badAlbumArt: () => 'This chart has a cover that could not be read.',
  badChart: () => 'This chart could not be parsed: unexpected end of file in notes.mid.',
  multipleChart: () => 'This chart has both notes.mid and notes.chart.',
  missingProperty: () => 'Metadata is missing the "charter" property.',
  invalidIni: () => '"desktop.ini" is not named "song.ini".',
  badVideo: () => '"video.mp4" will not work on Linux and should be converted to .webm.',
  albumArtSize: () => 'The album art is 2048x2048 instead of 512x512.',
  extraValue: () => 'Metadata contains "diff_bass", but bass is not charted.',
  missingRating: () => 'Metadata is missing a "diff_drums" value.',
  noSections: () => 'This chart has no sections.',
  isDefaultBPM: () => 'This chart has only the default 120 BPM tempo.',
  badSustainGap: (n) =>
    '[instrument: guitar, difficulty: expert] The note at 1:' + String(10 + (n % 50)) + '.' + String(100 + ((n * 37) % 900)) + ' is too close to the end of the previous sustain.',
  babySustain: (n) =>
    '[instrument: guitar, difficulty: hard] The sustain at 2:' + String(10 + (n % 50)) + '.' + String(100 + ((n * 53) % 900)) + ' is too short.',
  brokenNote: (n) =>
    '[instrument: bass, difficulty: expert] The note at 0:' + String(10 + (n % 50)) + '.' + String(100 + ((n * 71) % 900)) + ' is only 2ms after the previous note.',
  invalidChord: (n) =>
    '[instrument: guitar, difficulty: medium] The chord at 3:' + String(10 + (n % 50)) + '.000 uses a shape that is discouraged on this difficulty.',
  difficultyForbiddenNote: (n) =>
    '[instrument: guitar, difficulty: easy] The note at 1:' + String(10 + (n % 50)) + '.500 is not allowed on this difficulty.'
}
// What scan-chart calls each code. Two of the names above are one code told apart by wording.
const CODE = { missingProperty: 'missingValue', missingRating: 'missingValue' }

// Long names are the point of the fixture: a library of "chart 1" would never truncate anything.
const ARTISTS = ['Rush', 'An Artist With A Reasonably Long Name', 'Bring Me The Horizon', 'Electric Callboy', 'Sex Pistols', 'Beartooth']
const TITLES = ['YYZ', 'A Very Long Chart Title Indeed, With A Subtitle (Live At Budokan)', 'Antivist', 'Hypa Hypa', 'God Save the Queen', 'Sunshine!']
const CHARTERS = ['Wagsii', 'SomeCharterName', 'SanicStudios', 'Sygenysis', 'OCBG0LD']
const chartAt = (i) => {
  const artist = ARTISTS[i % ARTISTS.length]
  const name = TITLES[(i * 5 + 1) % TITLES.length] + (i >= TITLES.length ? ' ' + (i + 1) : '')
  const charter = CHARTERS[i % CHARTERS.length]
  return {
    path: '/library/' + artist + ' - ' + name + ' (' + charter + ')' + (i % 3 === 0 ? '.sng' : ''),
    chart: { chartType: i % 3 === 0 ? 'sng' : 'folder', name, artist, charter, albumArtMd5: null }
  }
}

const RANK = { blocking: 0, portability: 1, quality: 2 }
const findings = []
let made = 0
const add = (what, chart) => {
  const [severity, group, kind, fixable] = GRADE[what]
  const at = chartAt(chart)
  findings.push({
    chartPath: at.path,
    kind,
    code: CODE[what] || what,
    description: SAYS[what](made++),
    severity,
    group,
    fixable,
    chart: at.chart,
    at: chart
  })
}
const spread = (what, count, charts, start = 0) => {
  for (let i = 0; i < count; i++) add(what, start + (i % charts))
}

let chartsChecked = 0
if (state === 'forty' || state === 'checking') {
  chartsChecked = 12
  spread('noAudio', 2, 2)
  spread('noNotes', 1, 1)
  spread('badAlbumArt', 1, 1, 9)
  spread('multipleChart', 1, 1, 2)
  spread('badVideo', 1, 1, 3)
  spread('missingProperty', 1, 1, 4)
  spread('invalidIni', 1, 1, 5)
  spread('albumArtSize', 7, 7)
  spread('extraValue', 5, 4)
  spread('missingRating', 6, 6, 3)
  for (let i = 0; i < 10; i++) add('badSustainGap', i < 7 ? 6 : 7)
  spread('noSections', 4, 4, 8)
} else if (state === 'huge') {
  chartsChecked = 219
  spread('noAudio', 3, 3)
  spread('noNotes', 4, 4, 3)
  spread('badChart', 2, 2, 7)
  spread('multipleChart', 2, 2, 9)
  spread('missingProperty', 5, 5, 11)
  spread('invalidIni', 6, 6, 16)
  spread('badVideo', 6, 6, 22)
  spread('albumArtSize', 39, 39, 28)
  spread('extraValue', 31, 23, 40)
  spread('missingRating', 78, 60, 20)
  spread('noSections', 150, 150)
  spread('isDefaultBPM', 100, 100, 60)
  spread('difficultyForbiddenNote', 1000, 90)
  spread('invalidChord', 2000, 140)
  spread('brokenNote', 3000, 160)
  spread('badSustainGap', 9000, 182)
  spread('babySustain', 24000 - findings.length, 182)
} else if (state === 'clean') {
  chartsChecked = 1204
}
// The order main reads them back in: worst first, then code by code, then chart by chart.
findings.sort(
  (a, b) => RANK[a.severity] - RANK[b.severity] || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0) || a.at - b.at
)

const tally = (rows) => ({ charts: new Set(rows.map((r) => r.chartPath)).size, findings: rows.length })
const of = (severity) => findings.filter((f) => f.severity === severity)
const fixableRows = findings.filter((f) => f.fixable !== null)
const summary = {
  checkedAt: state === 'never' ? null : NOW - 2 * MIN,
  checkedKind: state === 'never' ? null : 'incremental',
  chartsChecked: state === 'never' ? 0 : chartsChecked,
  chartsWithFindings: tally(findings).charts,
  brokenCharts: tally(of('blocking')).charts,
  attentionCharts: tally(findings.filter((f) => f.severity === 'blocking' || f.fixable !== null)).charts,
  bySeverity: { blocking: tally(of('blocking')), quality: tally(of('quality')), portability: tally(of('portability')) },
  fixable: tally(fixableRows),
  running:
    state === 'never'
      ? { kind: 'full', done: 312, total: 1204 }
      : state === 'checking'
        ? { kind: 'incremental', done: 3, total: 12 }
        : null
}

const grouped = (keyOf) => {
  const seen = new Map()
  for (const f of findings) {
    const key = keyOf(f)
    const entry = seen.get(key) || { rows: [], first: f }
    entry.rows.push(f)
    seen.set(key, entry)
  }
  return [...seen.values()]
}
const breakdown = {
  byGroup: grouped((f) => f.group + '/' + f.severity).map(({ rows, first }) => ({
    group: first.group,
    severity: first.severity,
    ...tally(rows)
  })),
  byCode: grouped((f) => f.code + '/' + f.severity)
    .map(({ rows, first }) => ({
      code: first.code,
      group: first.group,
      severity: first.severity,
      fixable: rows.filter((r) => r.fixable !== null).length,
      ...tally(rows)
    }))
    .sort((a, b) => b.findings - a.findings)
}

// How many rows the page asked for at once, at most. The harness reads this back: a list that
// asks for the whole report in one request is not paged, whatever it draws.
window.__healthAsked = { requests: 0, largest: 0 }
const rowsFor = (request = {}) => {
  let rows = findings
  if (request.severity !== undefined) rows = rows.filter((f) => f.severity === request.severity)
  if (request.group !== undefined) rows = rows.filter((f) => f.group === request.group)
  if (request.codes !== undefined) rows = rows.filter((f) => request.codes.includes(f.code))
  if (request.fixable !== undefined) rows = rows.filter((f) => (f.fixable !== null) === request.fixable)
  if (request.path !== undefined) rows = rows.filter((f) => f.chartPath === request.path)
  const offset = request.offset || 0
  const limit = request.limit === undefined ? 100 : request.limit
  window.__healthAsked.requests += 1
  window.__healthAsked.largest = Math.max(window.__healthAsked.largest, limit)
  return {
    rows: rows.slice(offset, offset + limit).map(({ at, ...row }) => row),
    total: rows.length,
    charts: new Set(rows.map((r) => r.chartPath)).size
  }
}

const some = state === 'forty' || state === 'checking' || state === 'huge'
const remote = (chartId, noteCount, extra) =>
  Object.assign(
    {
      chartId,
      name: 'Antivist',
      artist: 'Bring Me The Horizon',
      charter: 'SanicStudios',
      chartHash: 'c'.repeat(40),
      md5: String(chartId).padStart(32, 'e'),
      modifiedTime: '2026-12-12T09:30:00.000Z',
      tempoMapHash: null,
      noteCount,
      hasVideoBackground: false
    },
    extra || {}
  )
const offer = (r, destination, taken, self) => ({
  remote: r,
  download: {
    md5: r.md5,
    hasVideoBackground: r.hasVideoBackground,
    meta: { name: r.name, artist: r.artist, charter: r.charter }
  },
  destination,
  destinationTaken: taken,
  destinationIsThisChart: self
})
const outdatedChart = (i, offers) => {
  const at = chartAt(i)
  return Object.assign({ path: at.path, checkedAt: NOW - 180 * MIN, offers }, at.chart)
}
const outdated = !some
  ? []
  : [
      outdatedChart(2, [offer(remote(71, 2140), '/library/Bring Me The Horizon - Antivist (SanicStudios) [2].sng', false, false)]),
      outdatedChart(3, [offer(remote(72, 1876, { hasVideoBackground: true }), chartAt(3).path, true, true)]),
      outdatedChart(1, [
        offer(remote(73, 3311), '/library/An Artist With A Reasonably Long Name - A Very Long Chart Title Indeed, With A Subtitle (Live At Budokan) 2 (SomeCharterName).sng', false, false),
        offer(remote(74, 3290, { modifiedTime: null }), '/library/Some Other Chart Entirely (SomeCharterName).sng', true, false)
      ])
    ]
const updates = some
  ? {
      lastRunAt: NOW - 180 * MIN,
      lastOutcome: 'budget',
      lastCompleteAt: null,
      checkable: chartsChecked - 4,
      checked: Math.round((chartsChecked - 4) * 0.6),
      outdated: outdated.length,
      due: chartsChecked - 4 - Math.round((chartsChecked - 4) * 0.6),
      running: null,
      nextAutoAt: NOW + 21 * 60 * MIN
    }
  : {
      lastRunAt: state === 'never' ? null : NOW - 180 * MIN,
      lastOutcome: state === 'never' ? null : 'complete',
      lastCompleteAt: state === 'never' ? null : NOW - 180 * MIN,
      checkable: state === 'never' ? 0 : 1180,
      checked: state === 'never' ? 0 : 1180,
      outdated: 0,
      due: 0,
      running: null,
      nextAutoAt: null
    }

const dupeCopy = (p, extra) =>
  Object.assign(
    {
      path: p,
      chartType: p.endsWith('.sng') ? 'sng' : 'folder',
      name: 'A Very Long Chart Title Indeed',
      artist: 'An Artist With A Reasonably Long Name',
      charter: 'SomeCharterName',
      album: null,
      songLength: 250000,
      modifiedTime: NOW - 400 * 24 * 60 * MIN,
      noteTotal: 2140,
      cloneHeroChecksum: 'a'.repeat(32),
      hasAlbumArt: true,
      hasVideo: false,
      hasBackground: false,
      hasLyrics: false,
      sizeBytes: 42000000
    },
    extra || {}
  )
const LONG = '/library/An Artist With A Reasonably Long Name - A Very Long Chart Title Indeed'
const duplicates = some
  ? {
      identical: Array.from({ length: 3 }, (_, i) => ({
        checksum: String(i).padStart(32, '0'),
        copies: [dupeCopy(LONG + ' (dup ' + i + ')'), dupeCopy(LONG + ' (dup ' + i + ') copy.sng', { hasVideo: true })]
      })),
      versions: [
        {
          artist: 'An Artist With A Reasonably Long Name',
          name: 'A Very Long Chart Title Indeed',
          charter: 'SomeCharterName',
          copies: [dupeCopy(LONG + ' v1'), dupeCopy(LONG + ' v2', { cloneHeroChecksum: 'b'.repeat(32), noteTotal: 2204 })],
          versionCount: 2,
          unknownCount: 0
        }
      ],
      alternates: [
        {
          artist: 'An Artist With A Reasonably Long Name',
          name: 'A Very Long Chart Title Indeed',
          charters: [
            { charter: 'SomeCharterName', copies: [dupeCopy(LONG + ' v1', { sizeBytes: null })] },
            { charter: 'Wagsii', copies: [dupeCopy(LONG + ' (Wagsii)', { charter: 'Wagsii', sizeBytes: null, noteTotal: 1874 })] }
          ]
        }
      ],
      totalCharts: chartsChecked,
      unidentifiedCharts: 0
    }
  : { identical: [], versions: [], alternates: [], totalCharts: chartsChecked, unidentifiedCharts: 0 }

const MISSING = { video: 251, background: 240, albumArt: 4, lyrics: 120 }
const answers = {
  settingsGet: () => settings,
  catalogQuery: (filter) =>
    some && filter && filter.missingDetails
      ? Array.from({ length: Math.min(filter.limit, 73 - (filter.offset || 0)) }, (_, i) => {
          const at = chartAt((filter.offset || 0) + i)
          return Object.assign({ path: at.path }, at.chart, {
            album: i % 2 ? 'Unknown Album' : 'An Album', genre: 'Unknown Genre', year: null
          })
        })
      : [],
  catalogCount: (filter) => {
    if (filter && filter.missingDetails) return some ? 73 : 0
    if (!some) return filter && filter.missing ? 0 : chartsChecked
    if (!filter || !filter.missing) return 1204
    if (filter.missingMode === 'any') return 273
    return MISSING[filter.missing[0]]
  },
  catalogFacets: () => ({ artists: [], genres: [], charters: [], years: [] }),
  catalogDuplicates: () => duplicates,
  healthSummary: () => summary,
  healthBreakdown: () => breakdown,
  healthRows: rowsFor,
  healthMarks: () => [],
  healthCheck: () => new Promise(() => {}),
  updatesLibraryStatus: () => updates,
  updatesOutdated: () => outdated,
  updatesMarks: () => [],
  issuesLast: () => null,
  issuesFixable: () => [
    { code: 'badVideo', available: true, reason: null },
    { code: 'extraValue', available: true, reason: null },
    { code: 'albumArtSize', available: true, reason: null },
    { code: 'invalidIni', available: true, reason: null }
  ],
  backupsList: () => ({
    backups:
      state === 'forty'
        ? [
            {
              id: 'b1',
              createdAt: NOW - 30 * MIN,
              chartPath: chartAt(1).path,
              chartType: 'folder',
              code: 'albumArtSize',
              actionCode: 'albumArtSize',
              describe: 'Re-encode the album art to 512x512',
              sizeBytes: 1200000
            }
          ]
        : [],
    totalBytes: 1200000
  }),
  saveTextFile: () => null,
  playSummaries: () => [],
  playLifetime: () => ({ available: false, reason: 'noFile', entries: [] }),
  existsByMeta: (keys) => (Array.isArray(keys) ? keys.map(() => false) : []),
  downloadList: () => [],
  favouritesList: () => [],
  setlistsList: () => [],
  playStatus: () => ({ available: false, reason: 'noFile', path: null, playCount: 0 }),
  appUpdateStatus: () => ({ state: 'idle' })
}
window.encore = new Proxy(
  {},
  {
    get(_target, key) {
      if (typeof key !== 'string') return undefined
      if (key === 'platform') return platform
      if (key.startsWith('on')) return () => () => {}
      return (...args) => Promise.resolve(answers[key] ? answers[key](...args) : undefined)
    }
  }
)
`
)
app.setPath('userData', path.join(scratch, 'userdata'))
app.commandLine.appendSwitch('disable-gpu')

exitOnFailure('measure-health')

/**
 * What the page is, as layout has it.
 *
 * `clipped` counts only elements that declare an ellipsis, because an element that wraps is not
 * clipped by being taller than one line. The 1px tolerance is for subpixel text metrics.
 */
const SHAPE = `(() => {
  const round = (n) => Math.round(n)
  const page = document.querySelector('.health')
  const inner = document.querySelector('.health .inner')
  const column = inner.getBoundingClientRect()
  const cls = (el) => el.className.toString().split(' ')[0] || el.tagName.toLowerCase()

  // A chart's name, its artist line and a path may end in an ellipsis. Nothing else may.
  const MAY_CLIP = new Set(['name', 'by', 'live-path', 'c-name'])
  const clipped = []
  const outside = []
  for (const el of inner.querySelectorAll('*')) {
    const box = el.getBoundingClientRect()
    if (box.width === 0 && box.height === 0) continue
    if (box.right > column.right + 1 || box.left < column.left - 1) {
      outside.push(cls(el) + ' by ' + round(Math.max(box.right - column.right, column.left - box.left)) + 'px')
    }
    const style = getComputedStyle(el)
    if (style.textOverflow === 'ellipsis' && el.scrollWidth - el.clientWidth > 1 && !MAY_CLIP.has(cls(el))) {
      clipped.push(cls(el) + ' "' + (el.textContent || '').trim().slice(0, 32) + '" in ' + el.clientWidth + 'px')
    }
    // A button whose label is wider than the button, which no ellipsis would even report.
    if (el.tagName === 'BUTTON' && style.overflowX === 'visible' && el.scrollWidth - el.clientWidth > 1 && cls(el) === 'btn') {
      clipped.push('btn "' + (el.textContent || '').trim().slice(0, 32) + '" in ' + el.clientWidth + 'px')
    }
  }

  const rowsOf = (selector) => {
    const tiles = [...document.querySelectorAll(selector)]
    const tops = [...new Set(tiles.map((t) => round(t.getBoundingClientRect().top)))]
    return {
      count: tiles.length,
      rows: tops.length,
      widths: [...new Set(tiles.map((t) => round(t.getBoundingClientRect().width)))],
      heights: [...new Set(tiles.map((t) => round(t.getBoundingClientRect().height)))],
      // A count that is in the document and has no box is a count nobody can read.
      blank: tiles.filter((t) => {
        const n = t.querySelector('.tile-n')
        return n.textContent.trim() !== '' && n.getBoundingClientRect().width < 4
      }).length
    }
  }

  // The rows a reader can only look at: no button but the one that opens the folder.
  const idle = [...document.querySelectorAll('.health .rows > li, .health .copy')].filter((row) =>
    [...row.querySelectorAll('button')].every((b) => (b.getAttribute('aria-label') || '').startsWith('Show in folder'))
  ).length

  const lists = [...document.querySelectorAll('.health .rows')].map((l) => l.children.length)
  return {
    theme: document.documentElement.dataset.theme,
    viewWidth: round(page.getBoundingClientRect().width),
    columnWidth: round(column.width),
    pageHeight: round(inner.getBoundingClientRect().height),
    tiles: rowsOf('.tiles .tile'),
    idle,
    sections: [...document.querySelectorAll('.health .sec-head')].map(
      (h) => h.querySelector('.sec-title').textContent.trim() + (h.getAttribute('aria-expanded') === 'true' ? ' (open)' : '')
    ),
    panel: document.querySelector('.health .panel')?.dataset.face ?? null,
    sidewaysBy: page.scrollWidth - page.clientWidth,
    docSidewaysBy: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    outside: [...new Set(outside)],
    clipped: [...new Set(clipped)],
    longestList: lists.length === 0 ? 0 : Math.max(...lists),
    rowsDrawn: lists.reduce((a, b) => a + b, 0),
    asked: window.__healthAsked
  }
})()`

/**
 * Press something and time how long its content takes to be in the document.
 *
 * Timed inside the page with `performance.now()`, from the press to the mutation that makes
 * `arrived` hold. So it is the page's own work, the request and the answer included, and
 * neither a harness round trip nor the wait for the next frame, which at this window's 30
 * frames a second would be 33ms of every figure.
 */
const pressAndTime = (press, arrived) => `new Promise((resolve) => {
  const started = performance.now()
  const watch = new MutationObserver(() => {
    if (!(${arrived})) return
    watch.disconnect()
    resolve(Math.round((performance.now() - started) * 10) / 10)
  })
  watch.observe(document.querySelector('.health'), { childList: true, subtree: true, characterData: true })
  setTimeout(() => resolve(-1), 20000)
  ${press}.click()
})`

const sectionHead = (id) => `document.querySelector('.health [data-section="${id}"]')`

const index = path.join(here, '..', 'out', 'renderer', 'index.html')
const HEIGHT = { 960: 720, 1120: 800, 1280: 800, 1600: 1000, 1920: 1080 }
if (process.env.TALL) HEIGHT[1280] = Number(process.env.TALL)

async function open(win, spec) {
  const width = spec.width === 509 ? 1280 : spec.width
  win.setSize(width, HEIGHT[width])
  await win.loadFile(index, {
    query: { state: spec.state, theme: spec.theme ?? 'violet', platform: spec.platform ?? 'linux' }
  })
  await clickNav(win, 'Health')
  await waitFor(win, `document.querySelector('.health .tiles .tile')`, {
    what: "the Health page's tiles"
  })
  // The summary, the update status, the duplicate report and the asset counts land separately.
  await waitFor(
    win,
    `document.querySelector('.health .sub').textContent.trim() !== 'Reading…' && !document.querySelector('.health [data-face="reading"]')`,
    { what: 'the Health header to have its answer' }
  )
  if (spec.width === 509) {
    await evalIn(win, `document.querySelector('.health').style.width = '509px', 1`)
  }
  for (const id of spec.open ?? []) {
    if (!(await evalIn(win, `!!${sectionHead(id)}`))) continue
    if ((await evalIn(win, `${sectionHead(id)}.getAttribute('aria-expanded')`)) !== 'true') {
      await evalIn(win, `${sectionHead(id)}.click(), 1`)
    }
  }
  await sleep(spec.settleMs ?? 350)
}

function faultsOf(spec, shape) {
  const faults = []
  if (shape.theme !== (spec.theme ?? 'violet')) faults.push(`theme is ${shape.theme}`)
  if (shape.sidewaysBy > 0) faults.push(`the page scrolls sideways by ${shape.sidewaysBy}px`)
  if (shape.docSidewaysBy > 0)
    faults.push(`the document scrolls sideways by ${shape.docSidewaysBy}px`)
  for (const o of shape.outside) faults.push(`outside the column: ${o}`)
  for (const c of shape.clipped) faults.push(`clipped: ${c}`)
  if (shape.tiles.count !== 6) faults.push(`${shape.tiles.count} tiles drawn, not 6`)
  // Two rows at every width a window can have; the 509px column is the one place there are more.
  if (spec.width !== 509 && shape.tiles.rows !== 2) {
    faults.push(`the tiles take ${shape.tiles.rows} rows in a ${shape.columnWidth}px column`)
  }
  if (shape.tiles.blank > 0) faults.push('a tile has a count with no box')
  if (shape.idle > 0) faults.push(`${shape.idle} rows have nothing to press`)
  if (shape.asked.largest > 500) faults.push(`one request asked for ${shape.asked.largest} rows`)
  if (shape.longestList > 500) faults.push(`a list holds ${shape.longestList} rows`)
  return faults
}

const line = (spec, shape, faults) =>
  `${`${spec.state} ${spec.width} ${spec.theme ?? 'violet'}`.padEnd(26)} view ${String(shape.viewWidth).padStart(4)}  column ${String(shape.columnWidth).padStart(4)}  tiles ${shape.tiles.count} in ${shape.tiles.rows} rows ${shape.tiles.widths.join('/')}px  page ${String(shape.pageHeight).padStart(5)}px  rows ${String(shape.rowsDrawn).padStart(3)}  asked ${shape.asked.requests}x up to ${shape.asked.largest}  ${faults.length === 0 ? 'ok' : 'FAULT'}`

/** What each library has open when it is measured and photographed. */
const OPEN = {
  clean: [],
  never: [],
  checking: ['broken'],
  forty: ['broken', 'repairs', 'duplicates', 'details', 'assets'],
  huge: ['broken', 'repairs', 'duplicates']
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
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
  let failed = 0
  const only = process.env.ONLY ?? null
  const states = ['clean', 'forty', 'huge', 'never', 'checking'].filter((s) => !only || s === only)

  // ── every library at every width ──────────────────────────────────────────
  for (const state of states) {
    for (const width of [509, 960, 1120, 1280, 1600, 1920]) {
      const spec = { state, width, open: OPEN[state] }
      await open(win, spec)
      const shape = await evalIn(win, SHAPE)
      const faults = faultsOf(spec, shape)
      console.log(line(spec, shape, faults))
      for (const f of faults) console.log(`    FAULT  ${f}`)
      failed += faults.length
    }
  }

  // ── off Linux, where converting a video is an offer and not a repair ──────
  if (!only || only === 'forty') {
    for (const width of [509, 960, 1280]) {
      const spec = { state: 'forty', width, platform: 'win32', open: ['repairs'] }
      await open(win, spec)
      const shape = await evalIn(win, SHAPE)
      const faults = faultsOf(spec, shape)
      console.log(`win32 ${line(spec, shape, faults)}`)
      for (const f of faults) console.log(`    FAULT  ${f}`)
      failed += faults.length
    }
  }

  // ── opening a section on the 24,000 finding library ───────────────────────
  if (!only || only === 'huge') {
    await open(win, { state: 'huge', width: 1280, open: [] })
    const closeAll = `[...document.querySelectorAll('.health .sec-head[aria-expanded="true"]')].forEach((h) => h.click())`
    await evalIn(win, `${closeAll}, 1`)
    await sleep(200)
    const broken = await evalIn(
      win,
      pressAndTime(sectionHead('broken'), `document.querySelector('#health-broken .rows li')`)
    )
    const repairs = await evalIn(
      win,
      pressAndTime(sectionHead('repairs'), `document.querySelector('#health-repairs .list-head')`)
    )
    const rows = await evalIn(
      win,
      pressAndTime(
        `document.querySelector('#health-repairs .list-head')`,
        `document.querySelector('#health-repairs .rows li')`
      )
    )
    const details = await evalIn(
      win,
      pressAndTime(sectionHead('details'), `document.querySelector('#health-details .rows li')`)
    )
    const shape = await evalIn(win, SHAPE)
    console.log('\nopening, on 24,000 findings at 1280')
    console.log(`  Broken charts           ${broken}ms`)
    console.log(`  Repairable              ${repairs}ms, and one repair's charts ${rows}ms`)
    console.log(`  Missing details         ${details}ms`)
    console.log(
      `  requests                ${shape.asked.requests}, the largest for ${shape.asked.largest} rows`
    )
    const slow = [broken, repairs, rows, details].filter((ms) => ms < 0 || ms > 100)
    if (slow.length > 0) {
      console.log(`    FAULT  a press took ${slow.join(', ')}ms to draw`)
      failed += slow.length
    }
  }

  // ── screenshots ───────────────────────────────────────────────────────────
  if (process.env.SHOTS) {
    // EVERY=1 opens every section for the pictures, which is how to look at the ones the
    // sweep leaves closed.
    const every = ['broken', 'repairs', 'undo', 'duplicates', 'outdated', 'details', 'assets']
    fs.mkdirSync(process.env.SHOTS, { recursive: true })
    for (const state of states) {
      for (const width of [1280, 1920]) {
        for (const theme of ['violet', 'midnight', 'light']) {
          await open(win, {
            state,
            width,
            theme,
            open: process.env.EVERY ? every : OPEN[state],
            settleMs: 600
          })
          const image = await win.webContents.capturePage()
          fs.writeFileSync(
            path.join(process.env.SHOTS, `health-${state}-${width}-${theme}.png`),
            image.toPNG()
          )
        }
      }
    }
    console.log(`\nscreenshots in ${process.env.SHOTS}`)
  }

  console.log(`\n${failed === 0 ? 'no faults' : `${failed} fault${failed === 1 ? '' : 's'}`}`)
  app.exit(failed === 0 ? 0 : 1)
})
