/**
 * Measure the sidebar, and the chart panel's effect on the view beside it, in a real engine.
 *
 *     npm run build
 *     env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE TMPDIR="$PWD/.build-tmp" \
 *       xvfb-run -a --server-args="-screen 0 1920x1080x24" \
 *       node_modules/electron/dist/electron scripts/measure-sidebar.mjs \
 *       --ozone-platform=x11 --disable-gpu --disable-software-rasterizer
 *
 *     SHOTS=/some/dir ...   also writes a PNG of each state, for a look rather than a number
 *
 * A sibling of `measure-top-bar.mjs` and built the same way, for the same reason: the jsdom tests
 * apply no CSS and compute no layout, so a nav row there is zero pixels wide, no label can run
 * out of room, every row is "visible" and no column has a width to give back. This runs the
 * built renderer in an offscreen window and reads the geometry back.
 *
 * The sidebar is a fixed 212px column with 10px of padding either side, which leaves 192px for a
 * row, and a row is a glyph, a gap, a label and sometimes a figure. The questions:
 *
 *   visible    How many of the nine nav rows are WHOLLY on screen before anyone scrolls, and
 *              whether the footer under them is. This is the number the column was rebuilt for:
 *              the one it replaced spent its first 400px on tiles and a source list, and showed
 *              five of eleven rows in a 600px window. It is asked in the resting state and again
 *              in the worst one, with a download running and an update lit, because both of
 *              those make the footer taller and the footer takes its height from the list.
 *   clipped    A label whose box is narrower than its text. Every label declares `nowrap` and
 *              `text-overflow: ellipsis`, so the symptom is an ellipsis rather than a wrap, and
 *              `scrollWidth - clientWidth` is what says it happened. Asked of every line of text
 *              in the column, not only the nav rows.
 *   sideways   A row pushed wider than the column, which is what would happen if the figure
 *              could not shrink and the label refused to.
 *   headroom   Per label, the widest figure it can take before the first pixel is lost. The
 *              sweep answers this for every row, including the ones that carry no figure at all.
 *   panel      The view's width with no chart selected, with one selected, after the panel is
 *              closed, and on Settings with a chart still selected. The panel is drawn on
 *              demand, and the claim is that the view has the whole width whenever it is not.
 *              Below the shell's 1120px breakpoint the panel is never drawn and a row click
 *              opens the chart page instead, which this checks as well.
 *
 * The live half drives the figures through the fake preload: a library count, a list of
 * setlists and an issue report at load, then a download queue and an update state pushed down
 * the same two subscriptions main uses. The Health pill is the one figure that cannot be set
 * from the preload alone, because the Health view is what publishes it, so the script navigates
 * there and back the way a user would.
 *
 * What it touches: a throwaway user-data directory, and nothing else. No network, no catalogue,
 * no library, no settings: the preload it writes below answers every call from memory, and
 * `fetch` is stubbed so Home's row of new charts asks nobody.
 */

import { app, BrowserWindow } from 'electron'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { clickNav, evalIn, exitOnFailure, navRow, sleep, waitFor } from './harness-lib.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

// The sidebar is a fixed track, so width changes nothing about the column itself; the widths are
// here for the panel, which is drawn above 1120px and not below it. HEIGHT is the axis the column
// answers to: 600 is the window minimum (src/main/index.ts), and it is the case where the list
// has least room left after the brand, the library label and the footer have taken theirs.
const SIZES = (process.env.SIZES || '960x600,960x800,1280x800,1920x1080')
  .split(',')
  .map((s) => s.trim().split('x').map(Number))

// Deliberately large. A library of 99,999 charts is past anything real (Chorus itself lists about
// 95,000), a queue of 9,999 is a selection nobody would make, and the report figure is bounded by
// the library. If the row survives these it survives what users have.
const LIBRARY = Number(process.env.LIBRARY || 99999)
const QUEUED = Number(process.env.QUEUED || 9999)
const BROKEN = Number(process.env.BROKEN || 99999)
// Setlists are made one at a time by hand, so there is no population figure to size this against
// the way LIBRARY is sized against Chorus. 9,999 is four digits, which is past any list a person
// would build and keep apart in their head, and the sweep prices the label against six digits
// regardless.
const SETLISTS = Number(process.env.SETLISTS || 9999)
// A version longer than any Encore has shipped: two digits in two of its three parts. The lit
// strip sets it in the mono face, and this is the string most likely to run out of room there.
const NEXT_VERSION = process.env.NEXT_VERSION || '10.12.13'
const SHOTS = process.env.SHOTS || ''
// The version this checkout is, so the settings below can say it has been seen. Any other value
// is a launch after an update, and the what's new panel opens over the window being measured.
const THIS_VERSION = JSON.parse(
  fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8')
).version

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'encore-sidebar-'))
const preloadPath = path.join(scratch, 'preload.cjs')
fs.writeFileSync(
  preloadPath,
  `const LIBRARY = ${LIBRARY}
const THIS_VERSION = ${JSON.stringify(THIS_VERSION)}
const BROKEN = ${BROKEN}
const SETLISTS = ${SETLISTS}

const settings = {
  libraryFolders: [{ path: '/home/someone/.clonehero/Songs', isDefault: true }],
  waitingArtists: [],
  downloadFormat: 'sng',
  downloadConcurrency: 3,
  downloadVideos: false,
  chartFolderName: '{artist} - {name} ({charter})',
  previewVolume: 50,
  tourSeen: true,
  lastSeenVersion: THIS_VERSION,
  scoreFolder: '',
  gamePath: ''
}

// One chart for Home to list, so there is a row to select and a panel to open on it.
const records = [
  {
    path: '/home/someone/.clonehero/Songs/Rush - YYZ',
    chartType: 'folder',
    name: 'YYZ',
    artist: 'Rush',
    album: 'Moving Pictures',
    genre: 'Rock',
    year: 1981,
    charter: 'Ann',
    diffGuitar: 5,
    diffBass: 4,
    diffDrums: 6,
    songLength: 265000,
    albumArtMd5: null,
    modifiedTime: 1750000000000,
    cloneHeroChecksum: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
    chartHash: 'bXlDaGFydEhhc2hWYWx1ZUFzQmFzZTY0PT0=',
    tempoMapHash: 'deadbeefdeadbeefdeadbeefdeadbeef',
    folderHash: 'h',
    instruments: ['guitar', 'bass', 'drums'],
    noteCounts: [],
    maxNps: [],
    hasVideo: false,
    hasBackground: false,
    hasAlbumArt: false,
    hasLyrics: false
  }
]

// BROKEN charts each carrying one blocking finding, which is what the pill counts.
const issueRows = Array.from({ length: BROKEN }, (_, i) => ({
  chartPath: '/home/someone/.clonehero/Songs/chart-' + i,
  kind: 'folder',
  code: 'noAudio',
  description: 'No audio files were found.'
}))

const answers = {
  settingsGet: () => settings,
  catalogQuery: () => records,
  catalogCount: () => LIBRARY,
  catalogFacets: () => ({ artists: [], genres: [], charters: [], years: [] }),
  catalogDuplicates: () => ({
    identical: [],
    versions: [],
    alternates: [],
    totalCharts: LIBRARY,
    unidentifiedCharts: 0
  }),
  playSummaries: () => [],
  // No score files, in the shape Insights reads: it is one of the three views walked through
  // with a chart selected, and a view that throws on the way would measure a crash screen.
  playLifetime: () => ({
    status: {
      available: false,
      reason: 'noFile',
      scoreDataPath: null,
      scoresExtPath: null,
      lastImportAt: null,
      usedBackup: false,
      pairRefused: false,
      folderSource: 'probe'
    },
    totals: null,
    charts: []
  }),
  // Settings is another of the three, and asks these two as it mounts.
  scoreFolderReport: () => ({
    folder: null,
    exists: false,
    lookedFor: ['scoredata.bin', 'scoresext.bin'],
    found: [],
    quarantined: [],
    usable: false
  }),
  sidecarStatus: () => ({ installed: true, version: '2024.08.06', path: '/s/bin' }),
  existsByMeta: (keys) => (Array.isArray(keys) ? keys.map(() => false) : []),
  // The chart page asks these two on mount, and it is where a row click lands below the
  // breakpoint. Without an answer it throws and the view draws its crash screen instead.
  chartLyricLines: () => ({ none: 'No vocals track in this chart' }),
  updatesCheck: () => ({ verdicts: [] }),
  favouritesList: () => [],
  setlistsList: () =>
    Array.from({ length: SETLISTS }, (_, i) => ({
      id: 'setlist-' + i,
      name: 'Setlist ' + i,
      createdAt: '2026-09-16T00:00:00.000Z',
      entries: []
    })),
  // Idle at load. The queue is pushed later, down the subscription main uses, so the resting
  // column and the busy one are both measured in one window.
  downloadList: () => [],
  issuesLast: () => issueRows,
  // What the Health row's pill is drawn from: main's own count of broken charts.
  healthSummary: () => ({
    checkedAt: Date.now() - 2 * 60 * 1000,
    checkedKind: 'full',
    chartsChecked: 1204,
    chartsWithFindings: issueRows.length,
    brokenCharts: issueRows.length,
    attentionCharts: issueRows.length,
    bySeverity: {
      blocking: { charts: issueRows.length, findings: issueRows.length },
      portability: { charts: 0, findings: 0 },
      quality: { charts: 0, findings: 0 }
    },
    fixable: { charts: 0, findings: 0 },
    running: null
  }),
  issuesFixable: () => [],
  backupsList: () => ({ backups: [], totalBytes: 0 }),
  playStatus: () => ({ available: false, reason: 'noFile', path: null, playCount: 0 }),
  appUpdateStatus: () => ({
    currentVersion: '0.3.1',
    target: 'unpackaged',
    canApply: false,
    note: 'note',
    state: { kind: 'current' }
  }),
  gameExecutable: () => ({
    path: '',
    platform: 'linux',
    supported: true,
    kind: 'missing',
    executable: false,
    usable: false
  })
}
// The two things main pushes that the footer draws. Each subscription's callback is kept so the
// harness can call it the way main would, and the stores under test cannot tell the difference.
window.__push = { downloads: null, update: null }
window.encore = new Proxy(
  {},
  {
    get(_target, key) {
      if (typeof key !== 'string') return undefined
      if (key === 'platform') return process.platform
      if (key === 'onDownloadUpdate') return (cb) => ((window.__push.downloads = cb), () => {})
      if (key === 'onAppUpdate') return (cb) => ((window.__push.update = cb), () => {})
      if (key.startsWith('on')) return () => () => {}
      return (...args) => Promise.resolve(answers[key] ? answers[key](...args) : undefined)
    }
  }
)
// Home asks Chorus Encore for its newest charts on mount. Answered from here with none, so this
// run makes no request and Home draws the one row the catalog gave it.
window.fetch = () =>
  Promise.resolve(
    new Response(JSON.stringify({ found: 0, out_of: 0, page: 1, data: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  )
`
)
app.setPath('userData', path.join(scratch, 'userdata'))
app.commandLine.appendSwitch('disable-gpu')

exitOnFailure('measure-sidebar')

/**
 * Every row of the column as layout has it, plus the room its label has left.
 *
 * `clippedBy` is the number this script exists for: the label declares `nowrap` and an ellipsis,
 * so a positive value is text the user cannot read. `spare` is the same question asked the other
 * way round, in pixels the label still has, which is what makes the sweep below readable.
 *
 * The rows are every `.item` in the column, which is the nine in the list plus Downloads and
 * Settings in the footer: all ten are the same control drawn by the same rule.
 */
const SHAPE = `(() => {
  const nav = document.querySelector('nav.sidebar')
  const rows = [...nav.querySelectorAll('.item')]

  // Width to two decimals as well as rounded: a label box 52.46px wide against text that needs
  // 52.46px is not short by half a pixel, and rounding one of the pair and not the other says it
  // is. \`clippedBy\` is the one that decides; \`spare\` only has to stop contradicting it.
  const box = (el) => {
    const b = el.getBoundingClientRect()
    return {
      left: Math.round(b.left),
      right: Math.round(b.right),
      width: Math.round(b.width),
      widthExact: Math.round(b.width * 100) / 100,
      height: Math.round(b.height)
    }
  }

  const canvas = document.createElement('canvas')
  const pen = canvas.getContext('2d')
  const textWidth = (el, text) => {
    const s = getComputedStyle(el)
    pen.font = s.fontStyle + ' ' + s.fontWeight + ' ' + s.fontSize + ' ' + s.fontFamily
    return Math.round(pen.measureText(text).width * 100) / 100
  }

  return {
    sidebar: box(nav),
    rows: rows.map((row) => {
      const label = row.querySelector('.label')
      const count = row.querySelector('.count')
      return {
        says: label.textContent.trim(),
        where: row.closest('.foot') === null ? 'list' : 'footer',
        figure: count === null ? null : count.textContent.trim(),
        pill: count !== null && count.classList.contains('pill'),
        row: box(row),
        label: box(label),
        // What the label needs against what its box gives it.
        needs: textWidth(label, label.textContent.trim()),
        clippedBy: Math.max(0, label.scrollWidth - label.clientWidth),
        rowSideways: Math.round(row.scrollWidth - row.clientWidth)
      }
    }),
    // One list row's fixed furniture, which is what the sweep prices the label against: the
    // row's own padding, the glyph, and the flex gap either side of the label.
    frame: (() => {
      const row = nav.querySelector('.section .item')
      const s = getComputedStyle(row)
      return {
        track: Math.round(row.getBoundingClientRect().width),
        padding: Math.round(parseFloat(s.paddingLeft) + parseFloat(s.paddingRight)),
        gap: Math.round(parseFloat(s.columnGap || s.gap)),
        glyph: Math.round(row.querySelector('svg').getBoundingClientRect().width)
      }
    })(),
    // The mono face the figures are set in, priced per digit count, so the sweep can ask what a
    // label has left beside a figure that is not on screen right now. The pill is priced
    // separately because it carries padding the quiet figures do not.
    figureWidths: (() => {
      const quiet = nav.querySelector('.section .item .count:not(.pill)')
      const pill = nav.querySelector('.section .item .count.pill')
      const price = (count) => {
        if (count === null) return null
        const s = getComputedStyle(count)
        const pad = parseFloat(s.paddingLeft) + parseFloat(s.paddingRight)
        const samples = {}
        for (const [digits, text] of [[1,'9'],[2,'99'],[3,'999'],[4,'9,999'],[5,'99,999'],[6,'999,999']]) {
          samples[digits] = Math.round((textWidth(count, text) + pad) * 100) / 100
        }
        return samples
      }
      return { quiet: price(quiet), pill: price(pill) }
    })(),
    labelWidths: (() => {
      const out = {}
      for (const row of nav.querySelectorAll('.section .item')) {
        const label = row.querySelector('.label')
        out[label.textContent.trim()] = textWidth(label, label.textContent.trim())
      }
      return out
    })()
  }
})()`

/**
 * Every block of the column, and whether any line of text in it is cut off.
 *
 * The same three questions per line as the nav rows get: the box layout gave it, the width the
 * string actually needs in the face it is set in, and whether the element is scrolling its own
 * content, which is what an ellipsis is.
 *
 * `cut` is the one that decides. A line with `white-space: nowrap` reports `scrollWidth` past
 * `clientWidth` when it is ellipsised; a line that is allowed to wrap reports neither, so it is
 * reported by how many lines it took instead.
 */
const BLOCKS = `(() => {
  const nav = document.querySelector('nav.sidebar')
  const box = (el) => {
    const b = el.getBoundingClientRect()
    return {
      left: Math.round(b.left),
      top: Math.round(b.top * 100) / 100,
      width: Math.round(b.width * 100) / 100,
      height: Math.round(b.height * 100) / 100
    }
  }
  const canvas = document.createElement('canvas')
  const pen = canvas.getContext('2d')
  const textWidth = (el) => {
    const s = getComputedStyle(el)
    pen.font = s.fontStyle + ' ' + s.fontWeight + ' ' + s.fontSize + ' ' + s.fontFamily
    const text = el.textContent.trim()
    const tracking = parseFloat(s.letterSpacing)
    const extra = Number.isFinite(tracking) ? tracking * text.length : 0
    return Math.round((pen.measureText(text).width + extra) * 100) / 100
  }
  const line = (what, el) => {
    if (el === null) return null
    const s = getComputedStyle(el)
    // How many lines it actually occupies, which is the question a width comparison cannot
    // answer: a shrink-to-fit inline box reports its own content width, so \`needs\` and \`width\`
    // agree to within a rounding error whether the string fits on one line or on three.
    const leading = parseFloat(s.lineHeight) || parseFloat(s.fontSize) * 1.2
    const frame =
      parseFloat(s.paddingTop) +
      parseFloat(s.paddingBottom) +
      parseFloat(s.borderTopWidth) +
      parseFloat(s.borderBottomWidth)
    return {
      what,
      says: el.textContent.trim(),
      ...box(el),
      needs: textWidth(el),
      cut: Math.max(0, el.scrollWidth - el.clientWidth),
      lines: Math.max(1, Math.round((el.getBoundingClientRect().height - frame) / leading))
    }
  }
  const one = (sel) => nav.querySelector(sel)
  const all = (sel) => [...nav.querySelectorAll(sel)]

  const lines = []
  lines.push(line('wordmark', one('.brand .wordmark')))
  lines.push(line('library', one('.library-name')))
  all('.section-header').forEach((h, i) => lines.push(line('group ' + i, h)))
  all('.item').forEach((row) => {
    const name = row.querySelector('.label')
    const count = row.querySelector('.count')
    lines.push(line('row', name))
    if (count !== null) lines.push(line('  its figure', count))
  })
  lines.push(line('update label', one('.update .update-label')))
  lines.push(line('update figure', one('.update .update-figure')))

  const blocks = [
    ['brand', '.brand'],
    ['library', '.library'],
    ['list', '.navwrap'],
    ['footer', '.foot'],
    ['downloads', '.item.downloads'],
    ['update strip', '.update'],
    ['settings row', '.settings-row']
  ]
    .map(([what, sel]) => [what, one(sel)])
    .filter(([, el]) => el !== null)
    .map(([what, el]) => ({ what, ...box(el) }))

  // Where the list begins, which is the other half of the finding: the old column's first nav
  // row was 400px down.
  const firstRow = nav.querySelector('.section .item')
  return {
    lines: lines.filter(Boolean),
    blocks,
    column: box(nav),
    firstRowTop: Math.round(firstRow.getBoundingClientRect().top)
  }
})()`

/**
 * What is on screen before anyone scrolls.
 *
 * The list is the scroller and the blocks either side of it are not, so the brand, the library
 * label and the footer are always on screen and the list is what gives way. `visible` is how
 * many nav rows are WHOLLY inside the scroller's box, counted against the box rather than
 * estimated from row heights, and `footer` is the same question asked of each footer control
 * against the window.
 */
const ROOM = `(() => {
  const nav = document.querySelector('nav.sidebar')
  const wrap = nav.querySelector('.navwrap')
  wrap.scrollTop = 0
  const port = wrap.getBoundingClientRect()
  const rows = [...wrap.querySelectorAll('.item')]
  const inside = rows.filter((r) => {
    const b = r.getBoundingClientRect()
    return b.top >= port.top - 0.5 && b.bottom <= port.bottom + 0.5
  })
  // The list's own height, from the top of its first group to the bottom of its last.
  // \`scrollHeight\` cannot say this: it is never less than the box, so a list with room to spare
  // reports the box and the spare room reads as none.
  const groups = [...wrap.children]
  const content =
    groups[groups.length - 1].getBoundingClientRect().bottom - groups[0].getBoundingClientRect().top
  // The focus ring is drawn 4px outside a row: 2px of offset and 2px of line. The list is a
  // scroller and clips what it holds, so the room between a row and the scroller's padding box
  // is what decides whether the ring is whole. Every side of every row, worst case reported.
  const RING = 4
  const clip = {
    left: port.left,
    right: port.left + wrap.clientWidth,
    top: port.top,
    bottom: port.bottom
  }
  const ringRoom = Math.min(
    ...rows.map((r) => {
      const b = r.getBoundingClientRect()
      return Math.min(b.left - clip.left, clip.right - b.right)
    })
  )
  const last = rows[rows.length - 1].getBoundingClientRect()
  const ringRoomBelow = wrap.scrollHeight - (last.bottom - port.top + wrap.scrollTop)
  const footer = [...nav.querySelectorAll('.foot .item, .foot .update, .foot .keys')].map((el) => {
    const b = el.getBoundingClientRect()
    return {
      what: el.classList.contains('update')
        ? 'update strip'
        : el.classList.contains('keys')
          ? 'shortcuts cap'
          : el.classList.contains('downloads')
            ? 'Downloads'
            : 'Settings',
      whole: b.top >= -0.5 && b.bottom <= window.innerHeight + 0.5 && b.height > 0
    }
  })
  return {
    column: Math.round(nav.getBoundingClientRect().height),
    port: Math.round(port.height * 10) / 10,
    content: Math.round(content * 10) / 10,
    slack: Math.round((port.height - content) * 10) / 10,
    scrolls: wrap.scrollHeight > wrap.clientHeight + 0.5,
    columnScrolls: nav.scrollHeight > nav.clientHeight + 0.5,
    rows: rows.length,
    visible: inside.length,
    lastVisible:
      inside.length === 0 ? null : inside[inside.length - 1].querySelector('.label').textContent.trim(),
    ring: RING,
    ringRoom: Math.round(ringRoom * 10) / 10,
    ringRoomBelow: Math.round(ringRoomBelow * 10) / 10,
    footer
  }
})()`

/**
 * The view's width, and whether the chart panel is drawn beside it.
 *
 * `panel` is null when the panel is not in the document, 'hidden' when it is there and the
 * breakpoint query has turned it off, and its width when it is drawn. `page` says whether the
 * chart page is what the view is showing, which is where a row click lands below the breakpoint.
 */
const PANEL = `(() => {
  const view = document.querySelector('.view')
  const rail = document.querySelector('.app > .rail')
  const bar = document.querySelector('.topbar')
  const foot = document.querySelector('.app > .foot')
  const width = (el) => Math.round(el.getBoundingClientRect().width)
  return {
    view: width(view),
    panel: rail === null ? null : getComputedStyle(rail).display === 'none' ? 'hidden' : width(rail),
    sidebar: width(document.querySelector('nav.sidebar')),
    bar: width(bar),
    foot: width(foot),
    window: window.innerWidth,
    page: document.querySelector('.view .detail') !== null,
    crashed: document.querySelector('.view .fallback') !== null,
    sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth
  }
})()`

// Eleven rows: the nine in the list, which `Mod+1` to `Mod+9` reach, Settings, and
// Downloads, which opens a panel rather than a view. A count rather than a wait-for-any, because
// the sweep measures every label and a reading taken mid-render would report boxes nobody sees.
const NAV_READY = `document.querySelectorAll('nav.sidebar .item').length === 11`

function report(label, shape) {
  console.log(`  ${label}`)
  console.log(`    column        ${shape.sidebar.width}px wide`)
  for (const r of shape.rows) {
    const fig =
      r.figure === null ? '   -   ' : `${r.figure.padStart(7)}${r.pill ? ' pill' : '     '}`
    // No "spare" figure here: the label's box shrinks to its text, so the two are equal on every
    // row that is not ellipsised and the difference says nothing. The sweep below is where the
    // headroom is priced.
    console.log(
      `    ${r.says.padEnd(22)} ${r.where.padEnd(6)} label ${String(r.label.width).padStart(3)}px, needs ${String(r.needs).padStart(6)}px  ` +
        `${r.clippedBy > 0 ? `ELLIPSISED BY ${r.clippedBy}px` : 'whole'}  figure ${fig}  ${
          r.rowSideways === 0 ? '' : 'ROW SCROLLS'
        }`
    )
  }
}

/** Every block of the column, its box, and every line of text it holds. */
function blocks(shape) {
  console.log(`  blocks        first nav row starts ${shape.firstRowTop}px down the column`)
  for (const b of shape.blocks) {
    console.log(
      `    ${b.what.padEnd(13)} ${String(b.width).padStart(6)} x ${String(b.height).padStart(6)} at y ${b.top}`
    )
  }
  console.log('  text')
  let cut = 0
  for (const l of shape.lines) {
    if (l.cut > 0) cut++
    const verdict =
      l.cut > 0 ? `CUT OFF BY ${l.cut}px` : l.lines > 1 ? `${l.lines} lines` : 'one line, whole'
    console.log(
      `    ${l.what.padEnd(14)} box ${String(l.width).padStart(6)}px, needs ${String(l.needs).padStart(6)}px  ${verdict.padEnd(16)} "${l.says}"`
    )
  }
  console.log(`    ${cut === 0 ? 'no line is cut' : `${cut} LINE${cut === 1 ? '' : 'S'} CUT`}`)
}

/** What is on screen without scrolling: the list's rows, and the footer under them. */
function room(label, r) {
  const footer = r.footer.map((f) => `${f.what} ${f.whole ? 'whole' : 'CUT'}`).join(', ')
  console.log(
    `  room, ${label.padEnd(18)} column ${r.column}px, list port ${r.port}px holding ${r.content}px ` +
      `(${r.slack >= 0 ? `${r.slack}px to spare` : `${-r.slack}px over`}), ` +
      `${r.visible} of ${r.rows} nav rows whole without scrolling` +
      (r.visible === r.rows || r.lastVisible === null ? '' : `, last is ${r.lastVisible}`) +
      `  ${r.scrolls ? 'list scrolls' : 'list fits'}${r.columnScrolls ? '  COLUMN SCROLLS' : ''}`
  )
  console.log(`                           footer: ${footer}`)
  console.log(
    `                           focus ring: ${r.ring}px drawn outside a row, the scroller leaves ` +
      `${r.ringRoom}px at the sides and ${r.ringRoomBelow}px under the last row  ` +
      `${r.ringRoom >= r.ring && r.ringRoomBelow >= r.ring ? 'whole' : 'CLIPPED'}`
  )
}

/** What every label has left beside a figure of each width, whether it carries one or not. */
function sweep(shape) {
  const { frame, figureWidths, labelWidths } = shape
  const room = frame.track - frame.padding - frame.glyph - frame.gap
  console.log(`  label sweep (row track ${frame.track}px, ${room}px for label plus figure)`)
  const digits = [0, 1, 2, 3, 4, 5, 6]
  for (const [kind, widths] of Object.entries(figureWidths)) {
    if (widths === null) continue
    console.log(
      `    ${`beside a ${kind} figure`.padEnd(22)}${digits.map((d) => (d === 0 ? 'none' : `${d}d`).padStart(9)).join('')}`
    )
    for (const [name, width] of Object.entries(labelWidths)) {
      const cells = digits.map((d) => {
        const figure = d === 0 ? 0 : widths[d] + frame.gap
        const spare = Math.round((room - figure - width) * 10) / 10
        return (spare < 0 ? `-${-spare}` : `${spare}`).padStart(9)
      })
      console.log(`    ${name.padEnd(22)}${cells.join('')}`)
    }
  }
  console.log('    negative is the pixels of label the ellipsis eats at that figure width')
}

function panel(label, p) {
  const drawn =
    p.panel === null
      ? 'not in the document'
      : p.panel === 'hidden'
        ? 'hidden by the breakpoint'
        : `${p.panel}px`
  const adds = p.sidebar + p.view + (typeof p.panel === 'number' ? p.panel : 0)
  console.log(
    `    ${label.padEnd(34)} view ${String(p.view).padStart(4)}px, panel ${drawn.padEnd(24)} ` +
      `sidebar ${p.sidebar} + view + panel = ${adds} of ${p.window}  ${adds === p.window ? 'ok' : 'DOES NOT ADD UP'}` +
      `  bar ${p.bar}px, player ${p.foot}px${p.page ? '  chart page open' : ''}${p.crashed ? '  THE VIEW CRASHED' : ''}${p.sideways === 0 ? '' : '  DOCUMENT SCROLLS SIDEWAYS'}`
  )
}

let shot = 0
async function capture(win, width, height, name) {
  if (SHOTS === '') return
  fs.mkdirSync(SHOTS, { recursive: true })
  const image = await win.webContents.capturePage()
  shot += 1
  fs.writeFileSync(
    path.join(SHOTS, `${String(shot).padStart(2, '0')}-${width}x${height}-${name}.png`),
    image.toPNG()
  )
}

const push = (win, which, value) =>
  evalIn(win, `window.__push.${which}(${JSON.stringify(value)}), 1`)

const queue = Array.from({ length: QUEUED }, (_, i) => ({
  md5: String(i).padStart(32, '0'),
  url: 'https://example.invalid/' + i,
  folderName: 'chart-' + i,
  // A third finished, three running part-way, the rest waiting: every branch of the sentence
  // the row draws, at the widest numbers it will ever have to hold.
  status: i < QUEUED / 3 ? 'done' : i < QUEUED / 3 + 3 ? 'running' : 'queued',
  percent: i >= QUEUED / 3 && i < QUEUED / 3 + 3 ? 50 : null,
  message: null,
  finalPath: null
}))

const update = (state) => ({
  currentVersion: '0.5.0',
  target: 'appimage',
  canApply: true,
  note: 'note',
  state
})

app.on('window-all-closed', () => {})

app.whenReady().then(async () => {
  for (const [width, height] of SIZES) {
    const win = new BrowserWindow({
      width,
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
    await waitFor(win, NAV_READY, {
      what: 'ten sidebar rows',
      context: `document.querySelectorAll('nav.sidebar .item').length + ' drawn'`
    })
    await waitFor(win, `document.querySelector('.home .row')`, { what: "Home's chart row" })
    await sleep(900)

    console.log(`\nwindow ${width}x${height}`)
    report('resting', await evalIn(win, SHAPE))
    blocks(await evalIn(win, BLOCKS))
    room('resting', await evalIn(win, ROOM))
    await capture(win, width, height, 'resting')

    // The pill is drawn from main's summary and needs no visit. Health is visited all the same
    // and left again, so the column is measured after a navigation and not only at launch.
    await clickNav(win, 'Health')
    await waitFor(win, `document.querySelector('nav.sidebar .count.pill')`, {
      what: "the Health row's pill"
    })
    await clickNav(win, 'Home')
    await waitFor(win, `document.querySelector('.home .row')`, { what: "Home's chart row" })
    await sleep(400)
    const withPill = await evalIn(win, SHAPE)
    report('after a scan has been seen', withPill)
    sweep(withPill)

    // A queue, pushed the way main pushes one. The row becomes a card with a bar in it, which
    // is taller than the row it was, and that height comes out of the list.
    await push(win, 'downloads', queue)
    await waitFor(win, `document.querySelector('nav.sidebar .item.downloads.busy')`, {
      what: 'the Downloads row drawing progress'
    })
    await sleep(300)
    report('while a queue is running', await evalIn(win, SHAPE))
    room('queue running', await evalIn(win, ROOM))

    // The three states that light the strip above Settings, each at its longest.
    for (const [name, state] of [
      ['update offered', { kind: 'available', version: NEXT_VERSION }],
      ['update coming down', { kind: 'downloading', version: NEXT_VERSION, percent: 100 }],
      ['update ready', { kind: 'ready', version: NEXT_VERSION }]
    ]) {
      await push(win, 'update', update(state))
      await waitFor(win, `document.querySelector('nav.sidebar .update')`, {
        what: 'the lit update strip'
      })
      await sleep(200)
      console.log(`  ${name}`)
      blocks(await evalIn(win, BLOCKS))
      // The worst case for height: the queue is still running under it.
      room(`queue + ${name.replace('update ', '')}`, await evalIn(win, ROOM))
    }
    await capture(win, width, height, 'queue-and-update')

    // The downloads panel open, which is the row's third state.
    await evalIn(win, `document.querySelector('nav.sidebar .item.downloads').click(), 1`)
    await waitFor(win, `document.querySelector('nav.sidebar .item.downloads.open')`, {
      what: 'the Downloads row marked open'
    })
    await sleep(200)
    const open = await evalIn(win, SHAPE)
    const downloadsRow = open.rows.find((r) => r.where === 'footer' && r.says.endsWith(' done'))
    console.log(
      `  downloads panel open       row ${downloadsRow.row.width}x${downloadsRow.row.height}px, ` +
        `${downloadsRow.clippedBy > 0 ? `LABEL ELLIPSISED BY ${downloadsRow.clippedBy}px` : 'label whole'}`
    )
    await evalIn(win, `document.querySelector('nav.sidebar .item.downloads').click(), 1`)

    // Back to the quiet footer for the panel leg, so the two measurements do not share a state.
    await push(win, 'downloads', [])
    await push(win, 'update', update({ kind: 'current' }))
    await waitFor(win, `document.querySelector('nav.sidebar .update') === null`, {
      what: 'the update strip going quiet'
    })
    await sleep(200)

    // The chart panel, and what the view is given back when it is not drawn.
    console.log('  chart panel')
    const before = await evalIn(win, PANEL)
    panel('nothing selected', before)
    await evalIn(win, `document.querySelector('.home .row').click(), 1`)
    await sleep(500)
    const selected = await evalIn(win, PANEL)
    panel('a chart selected on Home', selected)
    await capture(win, width, height, 'chart-selected')

    if (typeof selected.panel === 'number') {
      const close = `document.querySelector('.rail button.close')`
      await waitFor(win, close, { what: "the chart panel's close control" })
      await evalIn(win, `${close}.click(), 1`)
      await waitFor(win, `document.querySelector('.app > .rail') === null`, {
        what: 'the chart panel leaving the document'
      })
      await sleep(200)
      const closed = await evalIn(win, PANEL)
      panel('after its close control', closed)

      await evalIn(win, `document.querySelector('.home .row').click(), 1`)
      await waitFor(win, `document.querySelector('.app > .rail')`, {
        what: 'the chart panel opening again'
      })
      for (const label of ['Settings', 'Insights', 'Metadata']) {
        await clickNav(win, label)
        await waitFor(win, `${navRow(label)}.getAttribute('aria-current') === 'page'`, {
          what: `the ${label} row marked as the page`
        })
        await sleep(300)
        const there = await evalIn(win, PANEL)
        panel(`on ${label}, chart still selected`, there)
        if (there.crashed) throw new Error(`${label} drew its crash screen under this fake bridge`)
      }
      await capture(win, width, height, 'metadata-no-panel')
      await clickNav(win, 'Home')
      await waitFor(win, `document.querySelector('.app > .rail')`, {
        what: 'the chart panel coming back on Home'
      })
      await sleep(300)
      const back = await evalIn(win, PANEL)
      panel('back on Home', back)
      console.log(
        `    verdict                            the view is ${before.view}px without the panel and ${selected.view}px with it; ` +
          `${closed.view === before.view && back.view === selected.view ? 'it gets the width back' : 'THE WIDTH DID NOT COME BACK'}`
      )
    } else {
      console.log(
        `    verdict                            under the breakpoint: ${
          selected.page && selected.view === before.view
            ? 'the row opened the chart page and the view kept its width'
            : 'THE ROW DID NOT OPEN THE CHART PAGE'
        }`
      )
    }

    win.destroy()
  }
  app.exit(0)
})
