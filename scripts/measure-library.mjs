/**
 * Measure the Library table in a real browser engine, without a window.
 *
 *     npm run build
 *     node_modules/electron/dist/electron scripts/measure-library.mjs
 *     SIZE=1121x800 node_modules/electron/dist/electron scripts/measure-library.mjs
 *     SHOTS=/some/dir node_modules/electron/dist/electron scripts/measure-library.mjs
 *
 * Run it under xvfb, muted, like every harness here.
 *
 * The jsdom tests cannot answer any of this: they apply no CSS and compute no layout, so every
 * row is zero pixels tall, no column is ever hidden and nothing can overflow. This runs the
 * built renderer in an offscreen window and reads the geometry back out.
 *
 * With no SIZE it sweeps the six widths the shell is worth measuring at, each with the chart
 * panel closed and, above the breakpoint, open. The window minimum is 960px, the sidebar is
 * 212px and the panel is 374px and exists only above 1120px, so the view column is 748px at a
 * 960px window, 908px at 1120px, and 535px at 1121px with the panel open. That last one is the
 * narrowest this table is ever asked to be, and it is not the smallest window.
 *
 * What each line is for:
 *
 *   header      From the top of the view to the top of the first chart, which is what the
 *               tabs, the search box and the column headers cost between them. `views` is how
 *               many lines the tab row took: one where it fits, two where the search box and
 *               Filter wrap under the tabs.
 *   rows        How many whole rows a window this tall shows under the sticky header. A
 *               shorter row and a shorter header are both paid in this unit and no other.
 *   columns     Which columns are drawn and how wide each is. The table drops columns as the
 *               view narrows and this is the only place that order can be read off a screen.
 *   chart       The chart column, and `title` the line the chart's name gets inside it. Every
 *               other column is paid for out of this one.
 *   clipped     Text cut off by its own box, by class, with the narrowest box that did it.
 *   sideways    The list or the document scrolling horizontally, which must be zero.
 *   overflow    Anything in the header rows or the action bar reaching past the page's edge.
 *   bar         The action bar under a selection: its height and how many lines it wrapped to.
 *
 * Then one more at 1121px with the panel open and Recently added pressed, which is the narrowest
 * view with a sorted column that the steps would otherwise have dropped.
 *
 * After the sweep it ticks three rows, ticks the header checkbox and sets a filter, and prints
 * what the view says in each state. With SHOTS it also writes a picture of each to that folder.
 *
 * The harness wires nothing the shell does not: Play all, Fetch missing assets, Edit metadata
 * and Import are drawn only when App.svelte hands Library a handler for them, so a bar showing
 * three buttons here is the shell not having passed the other three yet, not a fault.
 *
 * It reads a stubbed catalog of 1,204 charts, never the user's, and the stub pages: it honours
 * `offset` and `limit`, which is what makes "all 1,204 in this view" a claim this can check.
 */
import { app, BrowserWindow } from 'electron'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { clickNav, evalIn, exitOnFailure, sleep, waitFor } from './harness-lib.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

const HEIGHT = 800
const sizes = process.env.SIZE
  ? [process.env.SIZE.split('x').map(Number)]
  : [960, 1120, 1121, 1280, 1600, 1920].map((w) => [w, HEIGHT])
const shots = process.env.SHOTS || null

// The what's new panel opens over the app whenever the last version seen is not the one running,
// which would put a dialog across every picture this takes. The stub says this version has been
// seen, read from the same package.json the build stamps it from.
const { version } = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'))

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'encore-measure-'))
const preloadPath = path.join(scratch, 'preload.cjs')
fs.writeFileSync(
  preloadPath,
  `const settings = {
  libraryFolders: [{ path: '/library', isDefault: true }],
  waitingArtists: [], playedPart: 'guitar',
  downloadFormat: 'sng',
  downloadConcurrency: 3,
  downloadVideos: false,
  chartFolderName: '{artist} - {name} ({charter})',
  previewVolume: 50,
  tourSeen: true,
  lastSeenVersion: ${JSON.stringify(version)}
}
const HOUR = 3600000
const now = Date.now()
const TITLES = ['Antivist', 'Clickbait', 'God Save the Queen', 'Hostage', 'HUSK', 'Leave With Us',
  'My Own Worst Enemy (Lit Cover)', 'A Very Long Chart Title To See Where It Truncates', 'Rainy Day']
const ARTISTS = ['Bring Me The Horizon', 'Chelsea Grin', 'Sex Pistols', 'Daniel Jackson', 'Ice Nine Kills']
const CHARTERS = ['SanicStudios', 'Sygenysis', 'Shama', 'SirMonkfish', 'SomeCharterWithAVeryLongName']
// Enough of a ChartRecord for Library to draw a row. Everything absent is filled in by the
// schema's defaults on the main side, which is not running here, so the fields the view reads
// are the ones spelled out. The ages run from an hour to two years so the Added column draws
// every form it has.
const records = Array.from({ length: 1204 }, (_, i) => ({
  path: '/library/Chart ' + String(i).padStart(4, '0'),
  chartType: 'folder',
  name: TITLES[i % TITLES.length] + (i < TITLES.length ? '' : ' ' + i),
  artist: ARTISTS[i % ARTISTS.length],
  album: 'An Album Title That Is Also Long',
  genre: i % 2 ? 'Metalcore' : 'Punk Rock',
  year: 1977 + (i % 49),
  charter: CHARTERS[i % CHARTERS.length],
  diffGuitar: (i % 7) - 1,
  diffBass: i % 2 === 0 ? 3 : -1,
  diffDrums: 5,
  songLength: 160000 + (i % 90) * 1000,
  albumArtMd5: null,
  instruments: i % 2 === 0 ? ['guitar', 'bass', 'drums'] : ['guitar', 'drums'],
  noteCounts: [],
  maxNps: [],
  hasVideo: false,
  hasBackground: false,
  hasAlbumArt: false,
  hasLyrics: false,
  cloneHeroChecksum: String(i).padStart(32, '0'),
  // The chart page prints these two and reads into them without checking, so a record without
  // them lands the narrow widths' row press on the error screen and not on the page.
  folderHash: String(i).padStart(40, 'f'),
  chartHash: null,
  addedAt: i < 18 ? now - (i + 1) * 5 * HOUR : now - (10 + i) * 24 * HOUR
}))
const favourite = (r) => records.indexOf(r) % 32 === 0
const unplayed = (r) => records.indexOf(r) % 3 === 0
// What a row's health mark and the Needs attention tab are drawn from: the report main keeps in
// the catalog, answered below the way main answers it (a summary, marks for the paths asked
// about, and the blocking findings a page at a time). Twelve charts are broken and one in three
// of the rest carries a charting note, which is the proportion a real report has.
const issues = records.flatMap((row, i) =>
  i % 100 === 6
    ? [{ chartPath: row.path, kind: 'folder', code: 'noChart', description: 'no chart file' }]
    : i % 3 === 2
      ? [{ chartPath: row.path, kind: 'folder', code: 'albumArtSize', description: 'cover 2000px' }]
      : []
)
const brokenIssues = issues.filter((row) => row.code === 'noChart')
const by = {
  title: (r) => r.name.toLowerCase(),
  artist: (r) => r.artist.toLowerCase(),
  album: (r) => r.album.toLowerCase(),
  charter: (r) => r.charter.toLowerCase(),
  year: (r) => r.year,
  length: (r) => r.songLength,
  added: (r) => r.addedAt
}
// The catalog's own answer, near enough: every constraint the view sends, then the order, then
// the page. A stub that ignored offset would hand the same hundred rows to every "Load more".
const matching = (f = {}) => {
  let rows = records.filter((r) =>
    (!f.search || (r.name + ' ' + r.artist + ' ' + r.charter).toLowerCase().includes(f.search.toLowerCase())) &&
    (!f.artist || r.artist === f.artist) &&
    (!f.genre || r.genre === f.genre) &&
    (!f.charter || r.charter === f.charter) &&
    (!f.favouritesOnly || favourite(r)) &&
    (!f.neverPlayed || unplayed(r)) &&
    (!f.addedWithinDays || now - r.addedAt < f.addedWithinDays * 24 * HOUR) &&
    (f.yearMin === undefined || r.year >= f.yearMin) &&
    (f.yearMax === undefined || r.year <= f.yearMax)
  )
  // With no sort asked for the rows come back as they are held, which stands in for the
  // catalog's default: the nine titles in turn, so a screenful shows every kind of row.
  if (!f.sort) return rows
  const key = by[f.sort]
  rows = [...rows].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
  return f.direction === 'desc' ? rows.reverse() : rows
}
const answers = {
  settingsGet: () => settings,
  catalogQuery: (f = {}) => matching(f).slice(f.offset || 0, (f.offset || 0) + (f.limit || 100)),
  catalogCount: (f) => matching(f).length,
  // Every song in the library would move, one of them by a name as long as a disk allows.
  tidyPlan: () => ({
    id: 1,
    moves: records.map((r, i) => ({
      from: i === 1 ? 'a pack/' + 'long '.repeat(44) : r.path.slice(1),
      to: r.artist + '/' + r.name + ' (' + r.charter + ')'
    })),
    settled: 12,
    skipped: [{ path: 'a pack/untitled', why: 'noTitle' }],
    last: { songs: 298, at: Date.now() - 24 * HOUR }
  }),
  tidyRun: () => new Promise(() => {}),
  // The library's groups, off the same rows: 'level' is four fixed steps, dealt out in turn.
  catalogGroups: ({ by: kind, filter }) => {
    const rows = matching(filter)
    if (kind === 'level') {
      return {
        groups: ['relaxed', 'medium', 'hard', 'intense'].map((value, i) => ({
          value,
          count: rows.filter((_, n) => n % 4 === i).length,
          art: null
        })),
        ungrouped: 3
      }
    }
    const counts = new Map()
    for (const r of rows) counts.set(r[kind], (counts.get(r[kind]) ?? 0) + 1)
    return {
      groups: [...counts].map(([value, count]) => ({ value, count, art: null })),
      ungrouped: 0
    }
  },
  catalogFacets: () => ({
    artists: ARTISTS,
    genres: ['Metalcore', 'Punk Rock'],
    charters: CHARTERS,
    years: [2025, 2014, 1977]
  }),
  catalogStorage: () => ({
    chartCount: records.length,
    measuredCharts: records.length,
    totalBytes: 41.2 * 1024 * 1024 * 1024,
    videoBytes: 9 * 1024 * 1024 * 1024
  }),
  healthSummary: () => ({
    checkedAt: Date.now() - 2 * 60 * 1000,
    checkedKind: 'full',
    chartsChecked: records.length,
    chartsWithFindings: issues.length,
    brokenCharts: brokenIssues.length,
    attentionCharts: brokenIssues.length,
    bySeverity: {
      blocking: { charts: brokenIssues.length, findings: brokenIssues.length },
      portability: { charts: 0, findings: 0 },
      quality: {
        charts: issues.length - brokenIssues.length,
        findings: issues.length - brokenIssues.length
      }
    },
    fixable: { charts: 0, findings: 0 },
    running: null
  }),
  healthMarks: (paths = []) =>
    paths.map((path) => {
      const found = issues.find((row) => row.chartPath === path)
      const severity = !found ? null : found.code === 'noChart' ? 'blocking' : 'quality'
      return {
        path,
        blocking: severity === 'blocking' ? 1 : 0,
        quality: severity === 'quality' ? 1 : 0,
        portability: 0,
        fixable: 0,
        worst: severity,
        top: found ? [{ code: found.code, severity, findings: 1 }] : []
      }
    }),
  healthRows: (request = {}) => {
    const offset = request.offset ?? 0
    return {
      rows: brokenIssues.slice(offset, offset + (request.limit ?? 100)).map((row) => ({
        ...row,
        severity: 'blocking',
        group: 'missing',
        fixable: null,
        chart: null
      })),
      total: brokenIssues.length,
      charts: brokenIssues.length
    }
  },
  playStatus: () => ({ available: false, reason: 'noFile', path: null, playCount: 0 }),
  playSummaries: () => [],
  // Clone Hero's own table, answering for two charts in three, so the Plays column is drawn
  // with figures, with the mark for a record that has no count, and with blanks.
  playLifetime: (checksums = []) => ({
    status: { available: true, reason: 'ok' },
    totals: {},
    charts: checksums
      .map((sum) => Number(sum))
      .filter((i) => i % 3 !== 0)
      .map((i) => ({
        checksum: String(i).padStart(32, '0'),
        lifetimePlays: i % 11 === 0 ? 0 : (i * 7) % 43,
        observedPlays: 0,
        everPlayed: true,
        best: null,
        unconfirmedRows: 0
      }))
  }),
  existsByMeta: (keys) => (Array.isArray(keys) ? keys.map(() => false) : []),
  downloadList: () => [],
  favouritesList: () => [],
  setlistsList: () => [
    { id: 'a', name: 'Friday night', createdAt: '2026-09-01T00:00:00.000Z', entries: [] },
    { id: 'b', name: 'Warm up', createdAt: '2026-09-02T00:00:00.000Z', entries: [] }
  ],
  updatesLast: () => [],
  appUpdateStatus: () => ({ state: 'idle' })
}
window.encore = new Proxy(
  {},
  {
    get(_target, key) {
      if (typeof key !== 'string') return undefined
      // The row's health mark reads this synchronously rather than over IPC, so it has to be a
      // value and not a promise-returning function like everything else here.
      if (key === 'platform') return process.platform
      if (key.startsWith('on')) return () => () => {}
      return (...args) => Promise.resolve(answers[key] ? answers[key](...args) : undefined)
    }
  }
)
`
)
app.setPath('userData', path.join(scratch, 'userdata'))
app.commandLine.appendSwitch('disable-gpu')

exitOnFailure('measure-library')

/**
 * What the view is, as layout has it.
 *
 * `clipped` counts only elements that declare an ellipsis, because one that wraps is not clipped
 * by being taller than a line. The 1px tolerance is for subpixel text metrics: a box 140.4px
 * wide holding 140.9px of text is not a truncation anybody can see.
 */
const SHAPE = `(() => {
  const round = (n) => Math.round(n)
  // How many lines a wrapping flex row took. A new line starts where an item begins at or below
  // the bottom of the last one; items of different heights on one line have different tops, so
  // counting distinct tops would report every row of buttons as two.
  const lineCount = (items) => {
    const boxes = items
      .map((el) => el.getBoundingClientRect())
      .filter((b) => b.width > 0 && b.height > 0)
      .sort((a, b) => a.top - b.top)
    let lines = 0
    let floor = -Infinity
    for (const box of boxes) {
      if (box.top >= floor - 1) { lines++; floor = box.bottom }
      else floor = Math.max(floor, box.bottom)
    }
    return lines
  }
  // By way of the page inside it: the sidebar's library picker is a .library too, and it comes
  // first in the document.
  const page = document.querySelector('.library .page')
  const view = page.parentElement
  const scroller = document.querySelector('.library .table')
  const head = document.querySelector('.library thead')
  const rows = [...document.querySelectorAll('.library tbody .row')]
  const heights = [...new Set(rows.map((r) => round(r.getBoundingClientRect().height)))]
  const rowHeight = rows.length ? rows[0].getBoundingClientRect().height : 0
  const headHeight = head ? head.getBoundingClientRect().height : 0

  // A hidden column has no box, so what is listed here is what is drawn.
  const columns = [...document.querySelectorAll('.library thead th')]
    .filter((th) => getComputedStyle(th).display !== 'none')
    .map((th) => ({
      name: (th.className.toString().split(' ').find((c) => c.startsWith('c-') || c === 'pick') || '?').replace('c-', ''),
      width: round(th.getBoundingClientRect().width)
    }))

  const span = (sel) => {
    const found = rows
      .map((row) => { const el = row.querySelector(sel); return el ? round(el.getBoundingClientRect().width) : 0 })
      .filter((n) => n > 0)
    return found.length ? { min: Math.min(...found), max: Math.max(...found) } : null
  }

  const boxes = {}
  for (const row of rows) {
    for (const el of row.querySelectorAll('*')) {
      if (getComputedStyle(el).textOverflow !== 'ellipsis') continue
      if (el.getBoundingClientRect().width === 0) continue
      const cls = el.className.toString().split(' ').filter((c) => !c.startsWith('svelte-'))[0] || el.tagName.toLowerCase()
      const seen = boxes[cls] || (boxes[cls] = { cls, narrowest: Infinity, of: 0, clipped: 0, says: '' })
      seen.of++
      if (el.scrollWidth - el.clientWidth > 1) {
        seen.clipped++
        if (el.clientWidth < seen.narrowest) {
          seen.narrowest = el.clientWidth
          seen.says = (el.textContent || '').trim().slice(0, 38)
        }
      }
    }
  }

  // The difficulty marks against their own cell. Three groups and their gaps are a fixed
  // width, and a cell is not, so this compares the two.
  const pips = rows.map((row) => {
    const cell = row.querySelector('.c-diff')
    const parts = [...row.querySelectorAll('.diffs .part')]
    if (!cell || !parts.length) return null
    const box = cell.getBoundingClientRect()
    const style = getComputedStyle(cell)
    return {
      room: round(box.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)),
      drawn: round(parts[parts.length - 1].getBoundingClientRect().right - parts[0].getBoundingClientRect().left)
    }
  }).filter(Boolean)

  // Anything in the header rows or the bar that reaches past the page's own content box, and
  // any button whose label did not fit inside it.
  const edge = page.getBoundingClientRect()
  const padRight = parseFloat(getComputedStyle(page).paddingRight)
  const padLeft = parseFloat(getComputedStyle(page).paddingLeft)
  const overflow = []
  for (const el of document.querySelectorAll('.library .head *, .library .views > *, .library .view-tools *, .library .chips > *, .library .actions *, .library .confirm *')) {
    if (el.closest('.panel, .menu')) continue
    const box = el.getBoundingClientRect()
    if (box.width === 0) continue
    const cls = el.className.toString().split(' ').filter((c) => !c.startsWith('svelte-')).join('.') || el.tagName.toLowerCase()
    if (box.right > edge.right - padRight + 1 || box.left < edge.left + padLeft - 1) overflow.push(cls + ' past the edge')
    else if (el.tagName === 'BUTTON' && el.scrollWidth > el.clientWidth + 1) overflow.push(cls + ' label cut')
  }

  const bar = document.querySelector('.library .actions, .library .confirm')
  const views = document.querySelector('.library .views')
  const firstTop = rows.length ? rows[0].getBoundingClientRect().top : null
  const marks = rows.map((row) => !!row.querySelector('.c-health .dot'))
  return {
    viewWidth: round(view.getBoundingClientRect().width),
    header: firstTop === null ? null : round(firstTop - view.getBoundingClientRect().top),
    toColumns: head ? round(head.getBoundingClientRect().top - view.getBoundingClientRect().top) : null,
    viewsLines: lineCount([...views.querySelectorAll('.tab, .view-tools')]),
    rows: rows.length,
    rowHeights: heights,
    listHeight: round(scroller.clientHeight),
    rowsVisible: rowHeight ? Math.floor((scroller.clientHeight - headHeight) / rowHeight) : 0,
    columns,
    chart: span('.c-chart'),
    title: span('.title-line'),
    pipRoom: pips.length ? Math.min(...pips.map((p) => p.room)) : null,
    pipDrawn: pips.length ? Math.max(...pips.map((p) => p.drawn)) : null,
    marked: marks.filter(Boolean).length,
    boxes: Object.values(boxes).sort((a, b) => a.narrowest - b.narrowest),
    sidewaysBy: scroller.scrollWidth - scroller.clientWidth,
    docSidewaysBy: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    overflow: [...new Set(overflow)],
    bar: bar
      ? {
          height: round(bar.getBoundingClientRect().height),
          lines: lineCount([...bar.children]),
          says: [...bar.querySelectorAll('.picked, button')].map((b) => (b.textContent || '').trim().replace(/\\s+/g, ' ')).filter(Boolean)
        }
      : null
  }
})()`

/** What the header and the tabs say, which is the part of each state that is words. */
const SAYS = `(() => {
  const flat = (el) => (el ? (el.textContent || '').trim().replace(/\\s+/g, ' ') : null)
  return {
    count: flat(document.querySelector('.library .count')),
    tabs: [...document.querySelectorAll('.library .tab')].map(flat),
    chips: [...document.querySelectorAll('.library .chip')].map(flat),
    picked: flat(document.querySelector('.library .picked')),
    ticked: document.querySelectorAll('.library tbody .row.selected').length,
    loaded: document.querySelectorAll('.library tbody .row').length,
    question: flat(document.querySelector('.library .cf-text')),
    detail: flat(document.querySelector('.library .cf-path')),
    caveat: flat(document.querySelector('.library .caveat'))
  }
})()`

const report = (label, shape) => {
  console.log(`  ${label}, view ${shape.viewWidth}px`)
  console.log(
    `    header      ${shape.header}px to the first chart (${shape.toColumns}px to the column headers), views on ${shape.viewsLines} line(s)`
  )
  console.log(
    `    rows        ${shape.rowsVisible} whole rows in a ${shape.listHeight}px list, each ${JSON.stringify(shape.rowHeights)}px, ${shape.rows} loaded`
  )
  console.log(`    columns     ${shape.columns.map((c) => `${c.name} ${c.width}`).join(', ')}`)
  const box = (b) => (b === null ? 'none' : `${b.min}px to ${b.max}px`)
  console.log(`    chart       column ${box(shape.chart)}, title line ${box(shape.title)}`)
  console.log(
    `    difficulty  ${shape.pipDrawn}px drawn in ${shape.pipRoom}px of cell, ${shape.marked} health marks`
  )
  console.log(
    `    clipped     ${
      shape.boxes
        .map((b) =>
          b.clipped === 0
            ? `.${b.cls} 0/${b.of}`
            : `.${b.cls} ${b.clipped}/${b.of} (tightest ${b.narrowest}px: "${b.says}")`
        )
        .join(', ') || 'nothing that ellipsises is drawn'
    }`
  )
  console.log(`    sideways    list ${shape.sidewaysBy}px, document ${shape.docSidewaysBy}px`)
  console.log(`    overflow    ${shape.overflow.length ? shape.overflow.join(', ') : 'none'}`)
  if (shape.bar) {
    console.log(
      `    bar         ${shape.bar.height}px on ${shape.bar.lines} line(s): ${shape.bar.says.join(' | ')}`
    )
  }
}

/** The cards the library is gathered into, and whether the header beside them still fits. */
const GROUPS = `(() => {
  const table = document.querySelector('.library .table')
  const right = table.getBoundingClientRect().right
  const cards = [...document.querySelectorAll('.library .group')].map((c) => c.getBoundingClientRect())
  return {
    cards: cards.length,
    perRow: cards.filter((c) => c.top === cards[0].top).length,
    heights: [...new Set(cards.map((c) => Math.round(c.height)))],
    outside: cards.filter((c) => c.right > right + 1).length,
    sidewaysBy: table.scrollWidth - table.clientWidth,
    headHeight: Math.round(document.querySelector('.library .head').getBoundingClientRect().height),
    headCut: [...document.querySelectorAll('.library .show-one')].some((b) => b.scrollWidth > b.clientWidth + 1)
  }
})()`

/** The Tidy up dialog against the window it is in. */
const TIDY = `(() => {
  const card = document.querySelector('.tidy .card').getBoundingClientRect()
  const list = document.querySelector('.tidy .scroll')
  return {
    height: Math.round(card.height),
    inside: card.top >= 0 && card.left >= 0 && card.bottom <= innerHeight && card.right <= innerWidth,
    sidewaysBy: list.scrollWidth - list.clientWidth,
    scrolls: list.scrollHeight > list.clientHeight,
    buttonsCut: [...document.querySelectorAll('.tidy .foot button')].some(
      (b) => b.scrollWidth > b.clientWidth + 1 || b.getBoundingClientRect().bottom > card.bottom
    ),
    headHeight: Math.round(document.querySelector('.library .head').getBoundingClientRect().height)
  }
})()`

const ROWS = `document.querySelectorAll('.library tbody .row').length > 0`

let failed = false

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: sizes[0][0],
    height: sizes[0][1],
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
  const index = path.join(here, '..', 'out', 'renderer', 'index.html')

  /** A fresh app at this size, on Library, with nothing selected and nothing filtered. */
  const open = async (width, height) => {
    win.setContentSize(width, height)
    await win.loadFile(index)
    await clickNav(win, 'Library')
    await waitFor(win, ROWS, { what: 'a row in Library' })
    // Long enough for the play counts and the tab counts to land and the fonts to settle.
    await sleep(1500)
  }

  const shoot = async (name) => {
    if (shots === null) return
    fs.mkdirSync(shots, { recursive: true })
    await sleep(300)
    const image = await win.webContents.capturePage()
    fs.writeFileSync(path.join(shots, `${name}.png`), image.toPNG())
  }

  // The library in groups: every card inside the page, one height, and its name on one line.
  for (const [width, height] of sizes) {
    await open(width, height)
    for (const name of ['Artists', 'Difficulty']) {
      await evalIn(
        win,
        `[...document.querySelectorAll('.library .show-one')].find(b => b.textContent.trim() === '${name}').click(), 1`
      )
      await waitFor(win, `document.querySelector('.library .group')`, { what: `the ${name} cards` })
      await sleep(400)
      const seen = await evalIn(win, GROUPS)
      console.log(`window ${width}x${height}, ${name}: ${JSON.stringify(seen)}`)
      if (seen.outside > 0 || seen.heights.length !== 1 || seen.sidewaysBy > 0 || seen.headCut) {
        console.log('  FAIL  the cards do not fit the page')
        failed = true
      }
      await shoot(`groups-${name}-${width}`)
    }
  }

  // Tidy up: the whole dialog inside the window however long the list, with its buttons in view.
  for (const [width, height] of sizes) {
    await open(width, height)
    await evalIn(
      win,
      `[...document.querySelectorAll('.library .head-tools .btn')].find(b => b.textContent.trim() === 'Tidy up').click(), 1`
    )
    await waitFor(win, `document.querySelector('.tidy .moves li')`, { what: 'the moves' })
    await sleep(400)
    const seen = await evalIn(win, TIDY)
    console.log(`window ${width}x${height}, tidy up: ${JSON.stringify(seen)}`)
    if (!seen.inside || seen.sidewaysBy > 0 || !seen.scrolls || seen.buttonsCut) {
      console.log('  FAIL  the dialog does not fit the window')
      failed = true
    }
    await shoot(`tidy-${width}`)
    await evalIn(win, `document.querySelector('.tidy .primary').click(), 1`)
    await sleep(300)
    await shoot(`tidy-moving-${width}`)
  }
  if (process.env.ONLY === 'groups') return app.exit(failed ? 1 : 0)

  for (const [width, height] of sizes) {
    await open(width, height)
    console.log(`window ${width}x${height}`)
    report('panel closed', await evalIn(win, SHAPE))
    await shoot(`${width}-closed`)

    // A row is the chart panel's way in. Above the breakpoint it opens beside the list; at
    // 1120px and below there is no panel and the same press lands on the chart page, which is
    // read back here because it is the other half of the same rule.
    await evalIn(win, `document.querySelector('.library tbody .row').click(), 1`)
    await sleep(1200)
    const landed = await evalIn(
      win,
      `(() => {
        const rail = document.querySelector('.rail')
        return {
          panel: !!rail && getComputedStyle(rail).display !== 'none',
          page: !!document.querySelector('.detail'),
          failed: (document.querySelector('.fallback')?.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 420),
          list: !!document.querySelector('.library tbody .row')
        }
      })()`
    )
    console.log(
      `  row press     panel ${landed.panel ? 'open' : 'not shown'}, chart page ${landed.page ? 'open' : 'not open'}, list ${landed.list ? 'still up' : 'gone'}`
    )
    if (landed.failed) console.log(`  row press     AN ERROR SCREEN: ${landed.failed}`)
    if (landed.panel && landed.list) {
      report('panel open', await evalIn(win, SHAPE))
      await shoot(`${width}-open`)
    }
  }

  // The one case the column steps do not cover on their own: the narrowest view with a sort on
  // a column that would otherwise have gone. The sorted column is kept and the title pays for
  // it, and Recently added is that case with nothing pressed, since it opens newest first.
  if (!process.env.SIZE) {
    await open(1121, HEIGHT)
    await evalIn(win, `document.querySelector('.library tbody .row').click(), 1`)
    await sleep(1200)
    await evalIn(
      win,
      `[...document.querySelectorAll('.library .tab')].find(b => b.textContent.trim().startsWith('Recently added')).click(), 1`
    )
    await sleep(900)
    console.log('window 1121x800')
    report('panel open, Recently added', await evalIn(win, SHAPE))
    await shoot('1121-open-recently-added')
  }

  // The three states that are about what the view says rather than how wide it is, at the
  // default window. Each starts from a fresh app so one does not colour the next.
  const [stateWidth, stateHeight] = process.env.SIZE ? sizes[0] : [1280, HEIGHT]
  console.log(`states at ${stateWidth}x${stateHeight}`)

  await open(stateWidth, stateHeight)
  console.log(`  nothing selected  ${JSON.stringify(await evalIn(win, SAYS))}`)
  await shoot('state-nothing-selected')

  // Three rows, the first, second and fourth, ticked the way a hand would: on the box.
  await evalIn(
    win,
    `(() => {
      const boxes = [...document.querySelectorAll('.library tbody .pick input')]
      for (const i of [0, 1, 3]) boxes[i].click()
      return 1
    })()`
  )
  await sleep(400)
  console.log(`  three ticked      ${JSON.stringify(await evalIn(win, SAYS))}`)
  report('three ticked', await evalIn(win, SHAPE))
  await shoot('state-three-selected')

  // Shift from the fourth to the eighth: the range, both ends included.
  await evalIn(
    win,
    `(() => {
      const boxes = [...document.querySelectorAll('.library tbody .pick input')]
      boxes[7].dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))
      return 1
    })()`
  )
  await sleep(300)
  console.log(`  shift to eighth   ${JSON.stringify(await evalIn(win, SAYS))}`)

  // The header checkbox, which has to mean the view and not the hundred rows loaded.
  await evalIn(win, `document.querySelector('.library thead .pick input').click(), 1`)
  await sleep(300)
  console.log(`  all ticked        ${JSON.stringify(await evalIn(win, SAYS))}`)
  await shoot('state-all-selected')
  // The question a removal asks. Nothing is removed: the harness reads it and keeps them.
  await evalIn(
    win,
    `[...document.querySelectorAll('.library .actions button')].find(b => b.textContent.trim() === 'Remove').click(), 1`
  )
  await waitFor(win, `document.querySelector('.library .confirm')`, {
    what: 'the removal confirmation'
  })
  await sleep(300)
  console.log(`  removal asked     ${JSON.stringify(await evalIn(win, SAYS))}`)
  report('removal asked', await evalIn(win, SHAPE))
  await shoot('state-removal-asked')
  await evalIn(
    win,
    `[...document.querySelectorAll('.library .confirm button')].find(b => b.textContent.trim().startsWith('Keep')).click(), 1`
  )

  // A filter, set through the panel the way a user sets one, and the chip it leaves behind.
  await open(stateWidth, stateHeight)
  await evalIn(win, `document.querySelector('.library .view-tools .btn').click(), 1`)
  await waitFor(win, `document.querySelector('.library .panel')`, { what: 'the filter panel' })
  await sleep(300)
  await shoot('state-filter-panel')
  await evalIn(
    win,
    `(() => {
      const pick = document.querySelector('.library .panel select[aria-label="Filter by artist"]')
      pick.value = 'Chelsea Grin'
      pick.dispatchEvent(new Event('change', { bubbles: true }))
      const from = document.querySelector('.library .panel select[aria-label="Earliest year"]')
      from.value = '1977'
      from.dispatchEvent(new Event('change', { bubbles: true }))
      return 1
    })()`
  )
  await sleep(600)
  await evalIn(
    win,
    `[...document.querySelectorAll('.library .panel button')].find(b => b.textContent.trim() === 'Done').click(), 1`
  )
  await sleep(400)
  console.log(`  filter active     ${JSON.stringify(await evalIn(win, SAYS))}`)
  report('filter active', await evalIn(win, SHAPE))
  await shoot('state-filter-active')

  // Each of the other tabs, for its count against what it then lists.
  for (const tab of ['Favourites', 'Recently added', 'Never played', 'Needs attention']) {
    await open(stateWidth, stateHeight)
    await evalIn(
      win,
      `[...document.querySelectorAll('.library .tab')].find(b => b.textContent.trim().startsWith(${JSON.stringify(tab)})).click(), 1`
    )
    await sleep(900)
    const says = await evalIn(win, SAYS)
    console.log(`  ${tab.padEnd(17)} ${says.count}, ${says.loaded} loaded, caveat: ${says.caveat}`)
    if (tab === 'Recently added') await shoot('state-recently-added')
    if (tab === 'Needs attention') await shoot('state-needs-attention')
  }

  app.exit(failed ? 1 : 0)
})
