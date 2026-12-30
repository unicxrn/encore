/**
 * Measure the Explore result row in a real browser engine, without a window.
 *
 *     npm run build
 *     node_modules/electron/dist/electron scripts/measure-explore-row.mjs
 *     SIZES=1121x800 node_modules/electron/dist/electron scripts/measure-explore-row.mjs
 *
 * The jsdom tests cannot answer any of this: they apply no CSS and compute no layout, so every
 * row is zero pixels tall, nothing ellipsises and nothing can overflow. This runs the built
 * renderer in an offscreen window, which is never shown on any desktop but keeps producing
 * frames, and reads the geometry back out.
 *
 * One run sweeps every width, with the chart panel shut and then open, over the rows one search
 * drew: the window is resized between measurements. It used to take a width per run, which was
 * a request per width against a budget of 50 a minute.
 *
 * The questions, and why each one is here rather than in a test:
 *
 *   heights     Rows of one height. A list whose rows disagree by a few pixels is a list the
 *               eye stumbles down. Which fold is in force is read off the same number: a row
 *               is one line while the view has room and two below that.
 *   visible     How many whole rows are on screen, which is the unit a taller row is paid in.
 *   song        The column the title lives in, narrowest first: that is the row that decides
 *               whether a title fits. `name` is the title's own box inside it.
 *   charter     The one fact with no bound on its length, so the one that gives way.
 *   parts       The instrument chips. A row draws one for each part the chart has and none for
 *               one it lacks, so the count runs from none to five, and the chips must never be
 *               squeezed: a chip narrower than its text is a rating nobody can read.
 *   action      The one control on the row, against the fixed track it sits in. Download and
 *               In library are both on screen, because the preload owns every fourth chart.
 *   health      The marks Chorus's findings draw, which are words now and take room on the
 *               title's line. Counted, and checked for being cut.
 *   tick box    The selection box over the cover, which is drawn only under the pointer, on
 *               focus or once ticked. Its computed opacity is read at rest and again after one
 *               is ticked, because that rule is CSS and no test can see it.
 *   clipped     Text cut off by its own box. `scrollWidth > clientWidth` on an element with
 *               `text-overflow: ellipsis` is what an ellipsis actually is.
 *   overlaps    Two cells of one row drawn over each other, and a cell past the row's own
 *               edge. Neither is an ellipsis and neither shows up as one.
 *   sideways    `.table` scrolling horizontally, which is what a grid track with an automatic
 *               minimum does to a row holding a long title.
 *   bar         The results bar over the list, which is one line until a sentence appears in it.
 *
 * The widths are the ones the shell changes shape at. The sidebar is 212px and the chart panel
 * is 374px, drawn only while a chart is selected and only above 1120px, so the view is 748px at
 * the 960px minimum window, 908px at 1120px, and at 1121px either 909px or, with the panel
 * open, 535px. 1280, 1600 and 1920 are the three above it.
 *
 *     SIZES=960x800,1280x800   the windows to sweep, comma separated
 *     PANEL=closed|open|both   which panel states to measure. Both by default.
 *     VIEW=grid                the same list as cards
 *     VIEW=installed           the Library list, which draws the other form of the same
 *                              difficulty component and has to be left drawing it correctly
 *     SHOTS=<dir>              write a PNG of every state measured into that directory
 *     RENDERER=<index.html>    measure another build
 *
 * After the rows, one more question, and it is the reason the widths above are the widths: where
 * does a click on a row actually land. Explore's destination is the chart panel, and there is no
 * panel at or below 1120px, so the same click has to reach the chart page there instead.
 * `LANDING` reads which of the two happened, at the narrowest width in the sweep and at the
 * widest, and reports the panel's action row with it.
 *
 * What it touches: the live Chorus Encore API, one request against a budget of 50 a minute, and
 * a throwaway user-data directory. Not the catalogue, not the library, not settings: the
 * preload it writes below answers every call from memory.
 */
import { app, BrowserWindow } from 'electron'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  clickNav,
  evalIn,
  exitOnFailure,
  openExplore,
  reached,
  sleep,
  waitFor
} from './harness-lib.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

const SIZES = (process.env.SIZES || '960x800,1120x800,1121x800,1280x800,1600x800,1920x800')
  .split(',')
  .map((size) => size.trim().split('x').map(Number))
const PANEL = process.env.PANEL || 'both'
const VIEW = process.env.VIEW || 'list'
const SHOTS = process.env.SHOTS || ''
const RENDERER = process.env.RENDERER || path.join(here, '..', 'out', 'renderer', 'index.html')

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'encore-measure-'))
const preloadPath = path.join(scratch, 'preload.cjs')
fs.writeFileSync(
  preloadPath,
  `const settings = {
  libraryFolders: [{ path: '/library', isDefault: true }],
  downloadFormat: 'sng',
  downloadConcurrency: 3,
  downloadVideos: false,
  chartFolderName: '{artist} - {name} ({charter})',
  previewVolume: 50,
  tourSeen: true,
  lastSeenVersion: '9.9.9'
}
// Enough of a ChartRecord for Installed to draw a row, in the three states DiffPips tells
// apart: rated, charted but unrated, and not charted at all. Everything absent from these
// objects is filled in by the schema's defaults on the main side, which is not running here,
// so the fields Library actually reads are the ones spelled out.
const records = Array.from({ length: 30 }, (_, i) => ({
  path: '/library/Chart ' + i,
  chartType: 'folder',
  name: i % 3 === 0 ? 'A Very Long Chart Title To See Where It Truncates ' + i : 'Chart ' + i,
  artist: 'An Artist With A Reasonably Long Name',
  album: 'An Album Title That Is Also Long',
  genre: 'Metal',
  year: 2011,
  charter: 'SomeCharterWithALongName',
  diffGuitar: (i % 7) - 1,
  diffBass: i % 2 === 0 ? 3 : -1,
  diffDrums: 5,
  songLength: 250000,
  albumArtMd5: null,
  instruments: i % 2 === 0 ? ['guitar', 'bass', 'drums'] : ['guitar', 'drums'],
  noteCounts: [],
  maxNps: [],
  hasVideo: false,
  hasBackground: false,
  hasAlbumArt: false,
  hasLyrics: false
}))
// What Installed's health mark reads: the rows Encore's own issue scan left in main's memory,
// keyed by chart path. Two charts in three are clean, which is roughly the proportion measured
// against api.enchor.us, so the column is measured as it is actually drawn rather than as a
// column of thirty dots.
const issues = records.flatMap((row, i) =>
  i % 3 === 1
    ? [{ chartPath: row.path, kind: 'folder', code: 'noChart', description: 'no chart file' }]
    : i % 3 === 2
      ? [{ chartPath: row.path, kind: 'folder', code: 'albumArtSize', description: 'cover 2000px' }]
      : []
)
const answers = {
  settingsGet: () => settings,
  catalogQuery: () => records,
  catalogCount: () => records.length,
  issuesLast: () => issues,
  // Installed asks for these on its way to a first paint and reads into the answer without
  // checking, so an undefined here is the whole view crashing rather than a missing filter.
  catalogFacets: () => ({ artists: [], genres: [], charters: [], years: [] }),
  playSummaries: () => [],
  playLifetime: () => ({ available: false, reason: 'noFile', entries: [] }),
  // Every fourth chart is owned, so both states of the row's action are on screen to measure.
  existsByMeta: (keys) => (Array.isArray(keys) ? keys.map((_, i) => i % 4 === 3) : []),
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

exitOnFailure('measure-explore-row')

/**
 * What the rows are, as layout has it.
 *
 * `clipped` counts only elements that declare an ellipsis, because an element that wraps is not
 * clipped by being taller than one line, and one with `overflow: hidden` and no ellipsis has
 * made its own decision. The 1px tolerance is for subpixel text metrics: a box 140.4px wide
 * holding 140.9px of text is not a truncation anybody can see.
 */
const SHAPE = `(() => {
  // How many lines a wrapping flex row actually took. Not the number of distinct tops: items of
  // different heights on one line have different tops, and counting those reports every row of
  // chips as two. A new line starts where an item begins at or below the bottom of the last one.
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
  const drawn = (el) => {
    if (!el) return false
    const b = el.getBoundingClientRect()
    return b.width > 0 && b.height > 0
  }
  const round = (n) => Math.round(n)
  const main = document.querySelector('.main') || document.querySelector('.library')
  const table = document.querySelector('.table')
  const tableBox = table.getBoundingClientRect()
  const rows = [...document.querySelectorAll('.table .row, .table .card')]
  const heights = [...new Set(rows.map(r => round(r.getBoundingClientRect().height)))].sort((a, b) => a - b)
  // How many rows at each height, not just which heights exist: one tall row among twenty-four is
  // a different fact from half the list being tall, and only the counts tell the two apart.
  const heightCounts = heights.map((h) => h + 'px x' + rows.filter((r) => round(r.getBoundingClientRect().height) === h).length)

  // Whole rows: the ones whose bottom edge is inside the list's box, counted by distinct tops so
  // a line of cards is one row.
  const whole = rows.filter((row) => {
    const box = row.getBoundingClientRect()
    return box.top >= tableBox.top - 1 && box.bottom <= tableBox.bottom + 1
  })

  // Every element that CAN ellipsise, grouped by class, with the narrowest box any of them got
  // and how many actually ran out of room. An ellipsis on a 60-character title in a 280px box is
  // the feature working; the same ellipsis in a 71px box is a defect, and only the box width
  // separates the two.
  const boxes = {}
  for (const row of rows) {
    for (const el of row.querySelectorAll('*')) {
      if (getComputedStyle(el).textOverflow !== 'ellipsis') continue
      const cls = el.className.toString().split(' ')[0]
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

  // Why the rows are the heights they are: for each distinct height, one row's tallest child.
  const byHeight = {}
  for (const row of rows) {
    const h = round(row.getBoundingClientRect().height)
    if (byHeight[h]) continue
    let tallest = null
    for (const el of row.children) {
      if (getComputedStyle(el).display === 'none') continue
      const box = round(el.getBoundingClientRect().height)
      if (!tallest || box > tallest.box) {
        tallest = { box, cls: el.className.toString().split(' ')[0] }
      }
    }
    byHeight[h] = tallest
  }

  // The widths one cell took across the rows, whether or not it ran out of room. A box folded
  // away has no width and is left out rather than reported as zero.
  const cell = (sel) => {
    const found = rows
      .map((row) => row.querySelector(sel))
      .filter(drawn)
      .map((el) => round(el.getBoundingClientRect().width))
    return found.length ? { min: Math.min(...found), max: Math.max(...found), of: found.length } : null
  }

  // The instrument marks: how many each row draws, and whether any of them was squeezed. A chip
  // is as wide as its text plus its padding, so one narrower than its own content was shrunk.
  // The icon form Library draws is a fixed 34px group in a fixed track, and is reported against
  // that track instead.
  const partRows = rows.map((row) => {
    const host = row.querySelector('.parts, .c-parts, .diffs')
    if (!host) return null
    const parts = [...host.querySelectorAll('.part')]
    const span = parts.length
      ? round(Math.max(...parts.map((p) => p.getBoundingClientRect().right)) - Math.min(...parts.map((p) => p.getBoundingClientRect().left)))
      : 0
    return {
      count: parts.length,
      track: round(host.getBoundingClientRect().width),
      span,
      squeezed: parts.filter((p) => p.scrollWidth - p.clientWidth > 1).length,
      lines: lineCount(parts),
      says: parts.map((p) => (p.textContent || '').trim().replace(/\\s+/g, ' ')).join(' ')
    }
  }).filter(Boolean)
  const counts = partRows.map((p) => p.count)
  const fullest = partRows.slice().sort((a, b) => b.count - a.count)[0] || null

  // The one action, against the track it sits in.
  const acts = rows.map((row) => {
    const host = row.querySelector('.act, .c-foot')
    if (!host || !host.firstElementChild) return null
    return {
      track: round(host.getBoundingClientRect().width),
      width: round(host.firstElementChild.getBoundingClientRect().width),
      says: (host.textContent || '').trim().replace(/\\s+/g, ' ')
    }
  }).filter(Boolean)
  const actKinds = [...new Set(acts.map((a) => a.says))].map((says) => {
    const of = acts.filter((a) => a.says === says)
    return { says, of: of.length, width: Math.max(...of.map((a) => a.width)), track: Math.min(...of.map((a) => a.track)) }
  })

  // The health marks actually drawn. Nothing on a clean chart is the rule, so what is checked is
  // that the ones with something to say are whole: a mark cut in half reads as a different word.
  const marks = rows.flatMap((row) => [...row.querySelectorAll('.health')]).filter(drawn)
  const marksCut = marks.filter((mark) => {
    const host = mark.closest('.marks, .c-by')
    if (!host) return false
    return mark.getBoundingClientRect().right > host.getBoundingClientRect().right + 1
  }).length

  // The tick box over the cover: what a real engine computes for it, at rest.
  const picks = rows.map((row) => row.querySelector('.pick')).filter(Boolean)
  const pickOpacity = [...new Set(picks.map((p) => getComputedStyle(p).opacity + (p.checked ? ' ticked' : '')))]
  const pickBox = picks.length ? round(picks[0].getBoundingClientRect().width) + 'x' + round(picks[0].getBoundingClientRect().height) : null
  // Where it sits: inside the cover, which is the thing it is drawn over.
  const pickInCover = picks.length
    ? picks.every((p) => {
        const art = p.parentElement.querySelector('.cover, .art')
        if (!art) return false
        const a = art.getBoundingClientRect()
        const b = p.getBoundingClientRect()
        return b.left >= a.left && b.top >= a.top && b.right <= a.right && b.bottom <= a.bottom
      })
    : null

  // Two cells of one row drawn over each other, or a cell reaching past the row's own box.
  let overlaps = 0
  let pastEdge = 0
  for (const row of rows) {
    const rowBox = row.getBoundingClientRect()
    const kids = [...row.children].filter(drawn).map((el) => el.getBoundingClientRect())
    for (const k of kids) {
      if (k.right > rowBox.right + 1 || k.left < rowBox.left - 1) pastEdge++
    }
    for (let i = 0; i < kids.length; i++) {
      for (let j = i + 1; j < kids.length; j++) {
        const a = kids[i]
        const b = kids[j]
        const x = Math.min(a.right, b.right) - Math.max(a.left, b.left)
        const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
        if (x > 1 && y > 1) overlaps++
      }
    }
  }

  const covers = [...new Set(rows.map((row) => {
    const art = row.querySelector('.cover, .art, .thumb')
    if (!art) return null
    const box = art.getBoundingClientRect()
    return round(box.width) + 'x' + round(box.height)
  }).filter(Boolean))]

  // The bar over the list. One line is the design; two means something in it wrapped, which is
  // what the sentences that only appear sometimes are for.
  const barEl = document.querySelector('.rbar')
  const bar = barEl
    ? {
        height: round(barEl.getBoundingClientRect().height),
        lines: lineCount([...barEl.children]),
        says: [...barEl.children].filter(drawn).map((k) => (k.textContent || '').trim().replace(/\\s+/g, ' ')).filter(Boolean)
      }
    : null

  // Installed's row is a button and its two actions cannot sit inside it, so they are siblings
  // under .row-wrap and every pixel they take comes off the row's own grid. No backticks in this
  // comment: it is inside a template literal.
  const wrap = document.querySelector('.row-wrap')
  const beside = wrap
    ? [...wrap.children].filter((el) => el !== wrap.querySelector('.row')).map((el) => ({
        cls: el.className.toString().split(' ')[0],
        width: round(el.getBoundingClientRect().width)
      }))
    : []

  const rail = document.querySelector('.rail')
  return {
    inner: window.innerWidth + 'x' + window.innerHeight,
    viewWidth: round(main.getBoundingClientRect().width),
    rail: rail && getComputedStyle(rail).display !== 'none' ? round(rail.getBoundingClientRect().width) : 0,
    rowWidth: rows.length ? round(rows[0].getBoundingClientRect().width) : null,
    beside,
    rows: rows.length,
    rowHeights: heightCounts,
    listHeight: round(table.clientHeight),
    wholeRows: new Set(whole.map((row) => round(row.getBoundingClientRect().top))).size,
    wholeCharts: whole.length,
    covers,
    song: cell('.song'),
    name: cell('.name'),
    charter: cell('.charter, .c-charter'),
    length: cell('.length'),
    partCounts: counts.length ? { min: Math.min(...counts), max: Math.max(...counts) } : null,
    partsSqueezed: partRows.reduce((n, p) => n + p.squeezed, 0),
    partLines: [...new Set(partRows.filter((p) => p.count > 0).map((p) => p.lines))].sort(),
    fullest,
    actKinds,
    marks: marks.length,
    marksCut,
    markSays: [...new Set(marks.map((m) => (m.textContent || '').trim()))].slice(0, 4),
    currentRows: document.querySelectorAll('.table .row.current, .table .card.current').length,
    pickOpacity,
    pickBox,
    pickInCover,
    overlaps,
    pastEdge,
    bar,
    boxes: Object.values(boxes).sort((a, b) => a.narrowest - b.narrowest),
    byHeight,
    // Positive means the list is wider than the box it is in, which is Explore scrolling
    // sideways. It is the failure a grid track's automatic minimum causes and the reason every
    // text track in the row is minmax(0, ...).
    sidewaysBy: table.scrollWidth - table.clientWidth,
    docSidewaysBy: document.documentElement.scrollWidth - document.documentElement.clientWidth
  }
})()`

const LANDING = `(() => {
  const round = (n) => Math.round(n)
  const rail = document.querySelector('.rail')
  const page = document.querySelector('.detail')
  const table = document.querySelector('.table')
  return {
    railDisplay: rail ? getComputedStyle(rail).display : 'absent',
    railWidth: rail ? round(rail.getBoundingClientRect().width) : null,
    // What the rail is showing. The cover only exists once a chart is in it.
    railFilled: !!document.querySelector('.rail .art'),
    // The list, still there behind a filled rail. Gone means the page took the view.
    listStillUp: !!table,
    pageOpen: !!page,
    actions: rail
      ? [...rail.querySelectorAll('.actions button')].map((b) => ({
          label: (b.textContent || '').trim(),
          width: round(b.getBoundingClientRect().width),
          height: round(b.getBoundingClientRect().height),
          clipped: b.scrollWidth > b.clientWidth + 1
        }))
      : [],
    // One line, not two: a row that wrapped would take height the column budgeted for the
    // blocks that only appear sometimes.
    actionsHeight: rail && rail.querySelector('.actions')
      ? round(rail.querySelector('.actions').getBoundingClientRect().height)
      : null,
    railScrollsDown: rail ? rail.scrollHeight > rail.clientHeight + 1 : null
  }
})()`

function report(label, shape) {
  const span = (b) => (b === null ? 'not drawn' : `${b.min}px to ${b.max}px over ${b.of}`)
  console.log(
    `\n${label}  inner ${shape.inner}  view ${shape.viewWidth}px  panel ${shape.rail ? `${shape.rail}px` : 'shut'}`
  )
  console.log(
    `  rows          ${shape.rows}${shape.rowWidth === null ? '' : `, each ${shape.rowWidth}px wide`}, heights ${JSON.stringify(shape.rowHeights)}`
  )
  if (shape.beside.length) {
    console.log(`  beside a row  ${shape.beside.map((a) => `.${a.cls} ${a.width}px`).join(', ')}`)
  }
  console.log(
    `  visible       ${shape.wholeRows} whole row${shape.wholeRows === 1 ? '' : 's'} (${shape.wholeCharts} charts) in a ${shape.listHeight}px list`
  )
  console.log(`  cover         ${shape.covers.join(', ')}`)
  console.log(`  song column   ${span(shape.song)}; the name in it ${span(shape.name)}`)
  console.log(`  charter       ${span(shape.charter)}; length ${span(shape.length)}`)
  if (shape.partCounts !== null) {
    console.log(
      `  parts         ${shape.partCounts.min} to ${shape.partCounts.max} to a row, on ${JSON.stringify(shape.partLines)} line(s), ${shape.partsSqueezed === 0 ? 'none squeezed' : `${shape.partsSqueezed} SQUEEZED`}` +
        (shape.fullest ? `; the fullest "${shape.fullest.says}" is ${shape.fullest.span}px` : '')
    )
  }
  for (const act of shape.actKinds) {
    console.log(
      `  action        "${act.says}" on ${act.of}, ${act.width}px in a ${act.track}px track${act.width > act.track + 1 ? '   TOO WIDE FOR ITS TRACK' : ''}`
    )
  }
  console.log(
    `  health        ${shape.marks} drawn${shape.marks ? `, saying ${JSON.stringify(shape.markSays)}` : ''}${shape.marksCut ? `, ${shape.marksCut} CUT` : ''}`
  )
  if (shape.pickBox !== null) {
    console.log(
      `  tick box      ${shape.pickBox}px, opacity ${JSON.stringify(shape.pickOpacity)}, inside its cover ${shape.pickInCover}`
    )
  }
  if (shape.currentRows)
    console.log(`  open chart    ${shape.currentRows} row marked as the one the panel shows`)
  if (shape.bar) {
    console.log(
      `  results bar   ${shape.bar.height}px tall on ${shape.bar.lines} line(s): ${shape.bar.says.join(' | ')}`
    )
  }
  const bad =
    shape.overlaps > 0 || shape.pastEdge > 0 || shape.sidewaysBy > 0 || shape.docSidewaysBy > 0
  console.log(
    `  overlaps      ${shape.overlaps} cells over each other, ${shape.pastEdge} past the row's edge; sideways list ${shape.sidewaysBy}px, document ${shape.docSidewaysBy}px${bad ? '   BROKEN' : ''}`
  )
  for (const [h, tallest] of Object.entries(shape.byHeight)) {
    console.log(`    ${h}px tall, set by .${tallest.cls} at ${tallest.box}px`)
  }
  console.log('  text boxes')
  for (const box of shape.boxes) {
    console.log(
      box.clipped === 0
        ? `    .${box.cls} 0/${box.of} ellipsised`
        : `    .${box.cls} ${box.clipped}/${box.of} ellipsised, tightest ${box.narrowest}px: "${box.says}"`
    )
  }
}

app.whenReady().then(async () => {
  const [firstWidth, firstHeight] = SIZES.at(-1)
  const win = new BrowserWindow({
    width: firstWidth,
    height: firstHeight,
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
  await win.loadFile(RENDERER)

  if (VIEW === 'installed') {
    await clickNav(win, 'Library')
  } else {
    // The mode is chosen rather than assumed, whichever one the store opens in.
    await openExplore(win, { mode: VIEW === 'grid' ? 'Grid' : 'List' })
  }
  await waitFor(win, `document.querySelectorAll('.table .row, .table .card').length > 0`, {
    what: VIEW === 'installed' ? 'a row in Library' : 'a row or a card in Explore'
  })
  // The stub settings name a version the build has never been, so the what's new panel opens
  // itself over the view. It changes no measurement and it is in every picture.
  await evalIn(
    win,
    `[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === 'Done')?.click(), 1`
  )
  // Long enough for the covers to decode and for the pages that fill the first screen to land.
  await sleep(4000)

  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true })

  async function measure(state) {
    for (const [width, height] of SIZES) {
      win.setContentSize(width, height)
      // A resize moves the container queries and the observer at the end of the list, and a
      // list whose end came into view fetches a page. Long enough for both to settle.
      await sleep(1200)
      const shape = await evalIn(win, SHAPE)
      if (state === 'open' && shape.rail === 0) {
        console.log(
          `\nwindow ${width}x${height}  no chart panel at this width: a row opens the chart page instead`
        )
        continue
      }
      report(`window ${width}x${height}`, shape)
      if (SHOTS) {
        const image = await win.webContents.capturePage()
        fs.writeFileSync(path.join(SHOTS, `row-${VIEW}-${width}-${state}.png`), image.toPNG())
      }
    }
  }

  if (PANEL !== 'open') {
    console.log(`\n== chart panel shut, ${VIEW} ==`)
    await measure('shut')
  }

  if (VIEW !== 'installed') {
    // The tick box at rest was read in the sweep above. Tick one and read it again: the rule
    // that brings it back is CSS, and the fade is 150ms.
    await evalIn(win, `document.querySelector('.table .pick').click(), 1`)
    await sleep(600)
    const ticked = await evalIn(
      win,
      `(() => {
        const picks = [...document.querySelectorAll('.table .pick')]
        return {
          ticked: picks.filter((p) => p.checked).map((p) => getComputedStyle(p).opacity),
          rest: [...new Set(picks.filter((p) => !p.checked).map((p) => getComputedStyle(p).opacity))],
          bar: [...document.querySelector('.rbar').children].map((k) => (k.textContent || '').trim().replace(/\\s+/g, ' ')).filter(Boolean)
        }
      })()`
    )
    console.log(
      `\ntick box      ticked ${JSON.stringify(ticked.ticked)}, the rest ${JSON.stringify(ticked.rest)}; the bar reads ${ticked.bar.join(' | ')}`
    )
    if (SHOTS) {
      const image = await win.webContents.capturePage()
      fs.writeFileSync(path.join(SHOTS, `row-${VIEW}-ticked.png`), image.toPNG())
    }
    await evalIn(win, `document.querySelector('.table .pick').click(), 1`)
    await sleep(300)
  }

  // Installed's row click opens the chart page and its panel button is a separate control, both
  // measured elsewhere; these legs are about Explore's row being the panel's way in.
  if (VIEW !== 'installed' && PANEL !== 'closed') {
    const narrow = SIZES.filter(([width]) => width <= 1120).sort((a, b) => a[0] - b[0])[0]
    if (narrow) {
      win.setContentSize(narrow[0], narrow[1])
      await sleep(1200)
      await evalIn(win, `document.querySelector('.table .name').click(), 1`)
      await sleep(1200)
      const landed = await evalIn(win, LANDING)
      console.log(
        `\nrow click at ${narrow[0]}px  panel ${landed.railDisplay}, list up ${landed.listStillUp}, chart page ${landed.pageOpen}`
      )
      // Back to the list, and the panel's close control so the next leg starts from nothing
      // selected. Either may be missing if the click did not land where it should have, and the
      // line above has already said where it landed.
      await evalIn(
        win,
        `[...document.querySelectorAll('.detail button')].find(b => b.textContent.trim() === 'Back')?.click(), 1`
      )
      await sleep(800)
      const [wide, tall] = SIZES.reduce((a, b) => (b[0] > a[0] ? b : a))
      win.setContentSize(wide, tall)
      await sleep(1200)
      await evalIn(win, `document.querySelector('.rail button[aria-label^="Close"]')?.click(), 1`)
      await sleep(600)
    }

    // Selected at the widest window, where the panel is certain to be drawn.
    const [wide, tall] = SIZES.reduce((a, b) => (b[0] > a[0] ? b : a))
    win.setContentSize(wide, tall)
    await sleep(1200)
    await evalIn(win, `document.querySelector('.table .name').click(), 1`)
    if (await reached(win, `document.querySelector('.rail .head')`, 6000)) {
      await sleep(1200)
      const landed = await evalIn(win, LANDING)
      console.log(
        `\nrow click at ${wide}px  panel ${landed.railDisplay}${landed.railWidth === null ? '' : ` ${landed.railWidth}px`}, filled ${landed.railFilled}, list up ${landed.listStillUp}, chart page ${landed.pageOpen}`
      )
      if (landed.railDisplay !== 'none' && landed.actions.length) {
        console.log(
          `  panel actions ${landed.actions.map((a) => `${a.label} ${a.width}x${a.height}${a.clipped ? ' CLIPPED' : ''}`).join(', ')} in a ${landed.actionsHeight}px row, column scrolls ${landed.railScrollsDown}`
        )
      }
      console.log(`\n== chart panel open, ${VIEW} ==`)
      await measure('open')
    } else {
      console.log(
        `\n== chart panel open: NOT REACHED. No panel was drawn at ${wide}x${tall}, so nothing was measured with it open. ==`
      )
    }
  }

  app.exit(0)
})
