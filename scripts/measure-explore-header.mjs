/**
 * Measure the Explore header in a real browser engine, without a window.
 *
 *     npm run build
 *     node_modules/electron/dist/electron scripts/measure-explore-header.mjs
 *     SIZES=1121x800 node_modules/electron/dist/electron scripts/measure-explore-header.mjs
 *
 * The jsdom tests cannot answer any of this: they apply no CSS and compute no layout, so every
 * control is zero pixels wide, nothing wraps and nothing can overflow. This runs the built
 * renderer in an offscreen window, which is never shown on any desktop, and reads the geometry
 * back out.
 *
 * One run sweeps every width the shell is worth measuring at, with the chart panel shut and
 * then open, and spends one search doing it: the window is resized between measurements, and
 * the rows the first search drew are the rows every width is measured over. It used to take a
 * width per run, which was a request per width against a budget of 50 a minute.
 *
 * The questions, at each width and in each panel state:
 *
 *   header     How much of the view is spent before the first result, as a height and as the
 *              number of lines of controls in it. Everything from the top of the view to the top
 *              of the list counts, the results bar included, because that is what the list is
 *              paid for out of.
 *   rows       How many whole result rows are on screen in what the header left.
 *   title      The box the chart's name gets, narrowest and widest, and the charter beside it.
 *   controls   Every control in the header with its box and the width its own text needs. A
 *              select does not report truncation through `scrollWidth`, so its text is measured
 *              on a canvas in the element's font and compared to the box inside its padding.
 *   clipped    Anything that declares an ellipsis and ran out of room.
 *   cut        A control whose box reaches past the edge of the view.
 *   sideways   The header or the list pushing the view or the document wider than its box.
 *
 * The widths are the ones the shell changes shape at. The sidebar is 212px and the chart panel
 * is 374px, drawn only while a chart is selected and only above 1120px, so the view is 748px at
 * the 960px minimum window, 908px at 1120px, and at 1121px either 909px or, with the panel
 * open, 535px. That last one is the narrowest this header is ever asked to be, and it is not the
 * smallest window. Below 1121px there is no panel to open: a row opens the chart page instead.
 *
 *     SIZES=960x800,1280x800   the windows to sweep, comma separated
 *     PANEL=closed|open|both   which panel states to measure. Both by default.
 *     VIEW=grid                measure over cards instead of rows
 *     FILTERS=on               choose an instrument and a difficulty and add three filters
 *                              first, which is the header at its widest: every chip is a control
 *                              the row has to find room for
 *     OPEN=menu|genre|year|intensity|advanced
 *                              leave the Filter menu, one field's editor or the advanced panel
 *                              open while measuring, to see what it overhangs
 *     SHOTS=<dir>              write a PNG of every state measured into that directory
 *     RENDERER=<index.html>    measure another build, which is how a before and an after are
 *                              read off the same instrument
 *
 * What it touches: the live Chorus Encore API, one request for the first search and one for each
 * filter FILTERS=on applies, against a budget of 50 a minute, and a throwaway user-data
 * directory. Not the catalogue, not the library, not settings: the preload it writes below
 * answers every call from memory.
 */

import { app, BrowserWindow } from 'electron'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { evalIn, exitOnFailure, openExplore, reached, sleep, waitFor } from './harness-lib.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

const SIZES = (process.env.SIZES || '960x800,1120x800,1121x800,1280x800,1600x800,1920x800')
  .split(',')
  .map((size) => size.trim().split('x').map(Number))
const PANEL = process.env.PANEL || 'both'
const VIEW = process.env.VIEW === 'grid' ? 'Grid' : 'List'
const FILTERS = process.env.FILTERS === 'on'
const OPEN = process.env.OPEN || ''
const SHOTS = process.env.SHOTS || ''
const RENDERER = process.env.RENDERER || path.join(here, '..', 'out', 'renderer', 'index.html')

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'encore-measure-'))
const preloadPath = path.join(scratch, 'preload.cjs')
fs.writeFileSync(
  preloadPath,
  `const settings = {
  libraryFolders: [{ path: '/library', isDefault: true }],
  waitingArtists: [],
  downloadFormat: 'sng',
  downloadConcurrency: 3,
  downloadVideos: false,
  chartFolderName: '{artist} - {name} ({charter})',
  previewVolume: 50,
  tourSeen: true,
  lastSeenVersion: '9.9.9'
}
const answers = {
  settingsGet: () => settings,
  catalogQuery: () => [],
  catalogCount: () => 0,
  catalogFacets: () => ({ artists: [], genres: [], charters: [], years: [] }),
  playSummaries: () => [],
  playLifetime: () => ({ available: false, reason: 'noFile', entries: [] }),
  // Every fourth chart is owned, so the row's two actions are both on screen to be measured.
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

exitOnFailure('measure-explore-header')

/**
 * What the header is, as layout has it.
 *
 * Written against what the view is made of rather than against one build of it: the header is
 * everything in `.main` above `.table`, and a control is any select, button or input in it. That
 * is what lets RENDERER point this at an older build and read the same numbers off it.
 */
const SHAPE = `(() => {
  const main = document.querySelector('.main')
  const table = document.querySelector('.table')
  const mainBox = main.getBoundingClientRect()
  const tableBox = table.getBoundingClientRect()

  const canvas = document.createElement('canvas')
  const pen = canvas.getContext('2d')
  const textWidth = (el, text) => {
    const style = getComputedStyle(el)
    pen.font = style.fontStyle + ' ' + style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily
    return pen.measureText(text).width
  }
  const inner = (el) => {
    const style = getComputedStyle(el)
    return el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
  }
  const drawn = (el) => {
    const box = el.getBoundingClientRect()
    return box.width > 0 && box.height > 0 && getComputedStyle(el).visibility !== 'hidden'
  }
  const named = (el) =>
    el.getAttribute('aria-label') ||
    (el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 30) ||
    (el.className.toString().split(' ')[0] || el.tagName.toLowerCase())

  // Everything above the list: the direct children of the view that end at or before the top of
  // the list. The advanced panel is one of them while it is open, which is the point.
  const above = [...main.children].filter(
    (el) => el !== table && drawn(el) && el.getBoundingClientRect().bottom <= tableBox.top + 1
  )

  // How many lines a set of boxes took, by walking them in visual order and starting a new line
  // at the first one that clears the bottom of the line so far. Not by distinct tops: a row is
  // centred, so a 20px label and a 28px button side by side have different tops and are one line.
  const lines = (boxes) => {
    const sorted = [...boxes].sort((a, b) => a.top - b.top || a.left - b.left)
    let count = 0
    let bottom = -Infinity
    for (const box of sorted) {
      if (box.top >= bottom - 1) {
        count += 1
        bottom = box.bottom
      } else {
        bottom = Math.max(bottom, box.bottom)
      }
    }
    return count
  }

  // A popover hangs over the list rather than taking a line of the header, so nothing inside
  // one is a control of the row and none of it is counted as a line.
  const floating = (el) => !!el.closest('.pop, .menu, [role="menu"], [role="dialog"]')
  // The panel is a form of its own, measured by scripts/measure-advanced-panel.mjs.
  const inPanel = (el) => !!el.closest('#advanced-panel')

  const controlEls = above
    .flatMap((el) => [...el.querySelectorAll('select, button, input')])
    .filter((el) => drawn(el) && !floating(el) && !inPanel(el))
  const bar = main.querySelector('.rbar')
  const controlLines = lines(
    controlEls.filter((el) => !bar || !bar.contains(el)).map((el) => el.getBoundingClientRect())
  )
  const barLines = bar ? lines([...bar.children].filter(drawn).map((el) => el.getBoundingClientRect())) : 0

  // innerText and not textContent for a button: a control can hold a long word and a short
  // one and draw only one of them, and the one it is not drawing needs no room. No backticks
  // in this comment: it is inside a template literal.
  const controls = controlEls.map((el) => {
    const text =
      el.tagName === 'SELECT'
        ? (el.selectedOptions[0]?.textContent || '').trim()
        : (el.innerText || el.placeholder || '').trim().replace(/\\s+/g, ' ')
    const needs = Math.round(textWidth(el, text))
    const box = Math.round(inner(el))
    const rect = el.getBoundingClientRect()
    return {
      what: named(el),
      says: text.slice(0, 24),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      needs,
      // Only a control that holds text of its own. A segment that draws a glyph, or a tick
      // box, needs no room for words.
      room: text ? box - needs : null,
      pastEdge: Math.round(Math.max(0, rect.right - mainBox.right, mainBox.left - rect.left))
    }
  })

  const clipped = []
  for (const host of above) {
    for (const el of [host, ...host.querySelectorAll('*')]) {
      if (inPanel(el) || !drawn(el)) continue
      if (getComputedStyle(el).textOverflow !== 'ellipsis') continue
      if (el.scrollWidth - el.clientWidth > 1) {
        clipped.push({
          cls: el.className.toString().split(' ')[0],
          box: el.clientWidth,
          says: (el.textContent || '').trim().slice(0, 30)
        })
      }
    }
  }

  // Whole rows: the ones whose bottom edge is inside the list's box. Counted off the rows
  // themselves and not as the box over one row's height, so a gap between rows, a row that
  // folded onto two lines and a group left expanded are all counted as what they are.
  const rows = [...table.querySelectorAll('.row, .card')]
  const whole = rows.filter((row) => {
    const box = row.getBoundingClientRect()
    return box.top >= tableBox.top - 1 && box.bottom <= tableBox.bottom + 1
  })
  const heights = [...new Set(rows.map((row) => Math.round(row.getBoundingClientRect().height)))].sort((a, b) => a - b)

  const span = (sel) => {
    const found = rows
      .map((row) => row.querySelector(sel))
      .filter((el) => el && drawn(el))
      .map((el) => Math.round(el.getBoundingClientRect().width))
    return found.length ? { min: Math.min(...found), max: Math.max(...found), of: found.length } : null
  }
  const cut = (sel) =>
    rows
      .map((row) => row.querySelector(sel))
      .filter((el) => el && drawn(el) && el.scrollWidth - el.clientWidth > 1).length

  const over = document.querySelector('.filters .pop, .filters .menu, .fdrops .pop')
  const panel = document.querySelector('#advanced-panel')
  const rail = document.querySelector('.rail')

  return {
    inner: window.innerWidth + 'x' + window.innerHeight,
    viewWidth: Math.round(mainBox.width),
    rail: rail && getComputedStyle(rail).display !== 'none' ? Math.round(rail.getBoundingClientRect().width) : 0,
    headerHeight: Math.round(tableBox.top - mainBox.top),
    controlLines,
    barLines,
    listHeight: Math.round(tableBox.height),
    rows: rows.length,
    wholeRows: new Set(whole.map((row) => Math.round(row.getBoundingClientRect().top))).size,
    wholeCharts: whole.length,
    rowHeights: heights,
    name: span('.name'),
    nameCut: cut('.name'),
    title: span('.title, .c-title'),
    charter: span('.charter, .c-charter'),
    charterCut: cut('.charter, .c-charter'),
    controls,
    clipped,
    overhang: over
      ? Math.round(over.getBoundingClientRect().bottom - tableBox.top)
      : null,
    overPastEdge: over
      ? Math.round(Math.max(0, over.getBoundingClientRect().right - mainBox.right))
      : null,
    panelHeight: panel ? Math.round(panel.getBoundingClientRect().height) : null,
    sidewaysBy: Math.round(main.scrollWidth - main.clientWidth),
    listSidewaysBy: Math.round(table.scrollWidth - table.clientWidth),
    docSidewaysBy: document.documentElement.scrollWidth - document.documentElement.clientWidth
  }
})()`

/** Types into a text or number box the way a user would, so the component hears it. */
const typeInto = (selector, text) => `(() => {
  const box = ${selector}
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
  setter.call(box, ${JSON.stringify(text)})
  box.dispatchEvent(new Event('input', { bubbles: true }))
  return 1
})()`

const pressed = (label) =>
  `[...document.querySelectorAll('.filters button')].find(b => (b.getAttribute('aria-label') || b.textContent.trim()) === ${JSON.stringify(label)})`

const menuItem = (label) =>
  `[...document.querySelectorAll('.filters .menu button')].find(b => b.textContent.trim().startsWith(${JSON.stringify(label)}))`

/** Filter, then the field, which leaves that field's editor open. */
async function openField(win, label) {
  await evalIn(win, `${pressed('Filter')}.click(), 1`)
  await waitFor(win, menuItem(label), { what: `${label} in the Filter menu` })
  await evalIn(win, `${menuItem(label)}.click(), 1`)
  await waitFor(win, `document.querySelector('.filters .pop')`, {
    what: `the ${label} filter's editor`
  })
}

const applyEditor = `[...document.querySelectorAll('.filters .pop button')].find(b => b.textContent.trim() === 'Apply').click(), 1`

function report(label, shape) {
  const span = (b) => (b === null ? 'not drawn' : `${b.min}px to ${b.max}px over ${b.of}`)
  console.log(
    `\n${label}  inner ${shape.inner}  view ${shape.viewWidth}px  panel ${shape.rail ? `${shape.rail}px` : 'shut'}`
  )
  console.log(
    `  header        ${shape.headerHeight}px before the first result: ${shape.controlLines} line${shape.controlLines === 1 ? '' : 's'} of controls and ${shape.barLines} of results bar`
  )
  console.log(
    `  rows          ${shape.wholeRows} whole row${shape.wholeRows === 1 ? '' : 's'} (${shape.wholeCharts} charts) in a ${shape.listHeight}px list, row heights ${JSON.stringify(shape.rowHeights)}px`
  )
  console.log(
    `  name          ${span(shape.name)}${shape.nameCut ? `, ${shape.nameCut} ellipsised` : ''}; its line ${span(shape.title)}`
  )
  console.log(
    `  charter       ${span(shape.charter)}${shape.charterCut ? `, ${shape.charterCut} ellipsised` : ''}`
  )
  if (shape.panelHeight !== null) console.log(`  advanced      panel ${shape.panelHeight}px tall`)
  if (shape.overhang !== null) {
    console.log(
      `  open editor   ${shape.overhang}px over the list${shape.overPastEdge ? `, ${shape.overPastEdge}px PAST THE EDGE OF THE VIEW` : ''}`
    )
  }
  const sideways = shape.sidewaysBy > 0 || shape.listSidewaysBy > 0 || shape.docSidewaysBy > 0
  console.log(
    `  sideways      view ${shape.sidewaysBy}px, list ${shape.listSidewaysBy}px, document ${shape.docSidewaysBy}px${sideways ? '   SCROLLS SIDEWAYS' : ''}`
  )
  const short = shape.controls.filter((c) => c.room !== null && c.room < 0)
  const past = shape.controls.filter((c) => c.pastEdge > 0)
  console.log(
    `  controls      ${shape.controls.length}, ` +
      (short.length === 0
        ? 'every one with room for its own text'
        : short.map((c) => `"${c.what}" SHORT BY ${-c.room}px`).join('; ')) +
      (past.length === 0
        ? ''
        : '; ' + past.map((c) => `"${c.what}" ${c.pastEdge}px PAST THE EDGE`).join('; '))
  )
  if (process.env.CONTROLS === 'on') {
    for (const c of shape.controls) {
      console.log(
        `    ${c.what.slice(0, 34).padEnd(34)} ${String(c.width).padStart(4)}x${c.height}px, text ${String(c.needs).padStart(3)}px, ${c.room === null ? 'no text' : `${c.room}px spare`}  "${c.says}"`
      )
    }
  }
  console.log(
    shape.clipped.length === 0
      ? '  clipped       nothing'
      : '  clipped       ' +
          shape.clipped.map((c) => `.${c.cls} at ${c.box}px: "${c.says}"`).join('; ')
  )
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

  await openExplore(win, { mode: VIEW })
  // The stub settings above name a version the build has never been, so the what's new panel
  // opens itself over the view. It is out of flow and changes no measurement, and it is in
  // every picture, so it is shut before anything is captured.
  await evalIn(
    win,
    `[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === 'Done')?.click(), 1`
  )

  if (FILTERS) {
    // The header at its fullest: an instrument and a difficulty lit, and three filters on, one
    // of them the intensity band that only an instrument makes askable. Each press is a request,
    // so they are spaced out rather than fired together.
    await evalIn(win, `${pressed('Guitar')}.click(), 1`)
    await sleep(2500)
    await evalIn(win, `${pressed('Expert')}.click(), 1`)
    await sleep(2500)
    await openField(win, 'Genre')
    await evalIn(win, typeInto(`document.querySelector('.filters .pop input')`, 'Metalcore'))
    await evalIn(win, applyEditor)
    await sleep(2500)
    await openField(win, 'Intensity')
    await evalIn(
      win,
      `(() => {
        const [low, high] = document.querySelectorAll('.filters .pop select')
        low.value = '4'
        low.dispatchEvent(new Event('change', { bubbles: true }))
        high.value = '6'
        high.dispatchEvent(new Event('change', { bubbles: true }))
        return 1
      })()`
    )
    await evalIn(win, applyEditor)
    await sleep(2500)
    await openField(win, 'Length')
    await evalIn(win, typeInto(`document.querySelectorAll('.filters .pop input')[0]`, '3'))
    await evalIn(win, typeInto(`document.querySelectorAll('.filters .pop input')[1]`, '6'))
    await evalIn(win, applyEditor)
    await sleep(3500)
  }
  await waitFor(win, `document.querySelectorAll('.table .row, .table .card').length > 0`, {
    what: "a row or a card in Explore's results"
  })

  if (OPEN === 'menu') {
    await evalIn(win, `${pressed('Filter')}.click(), 1`)
    await waitFor(win, `document.querySelector('.filters .menu')`, { what: 'the Filter menu' })
  } else if (OPEN === 'advanced') {
    await evalIn(win, `${pressed('Filter')}.click(), 1`)
    await waitFor(win, menuItem('Advanced search'), { what: 'Advanced search in the Filter menu' })
    await evalIn(win, `${menuItem('Advanced search')}.click(), 1`)
    await waitFor(win, `document.querySelector('#advanced-panel')`, { what: 'the advanced panel' })
  } else if (OPEN) {
    await openField(win, OPEN.charAt(0).toUpperCase() + OPEN.slice(1))
  }

  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true })
  const stem = `${VIEW.toLowerCase()}${FILTERS ? '-filters' : ''}${OPEN ? `-${OPEN}` : ''}`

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
        fs.writeFileSync(path.join(SHOTS, `${stem}-${width}-${state}.png`), image.toPNG())
      }
    }
  }

  if (PANEL !== 'open') {
    console.log(`\n== chart panel shut, ${VIEW.toLowerCase()} ==`)
    await measure('shut')
  }
  if (PANEL !== 'closed') {
    // Selected at the widest window, where the panel is certain to be drawn: below 1121px the
    // same press opens the chart page and takes the list off the screen.
    const [wide, tall] = SIZES.reduce((a, b) => (b[0] > a[0] ? b : a))
    win.setContentSize(wide, tall)
    await sleep(1200)
    await evalIn(win, `document.querySelector('.table .name').click(), 1`)
    if (await reached(win, `document.querySelector('.rail .head')`, 6000)) {
      console.log(`\n== chart panel open, ${VIEW.toLowerCase()} ==`)
      await measure('open')
    } else {
      console.log(
        `\n== chart panel open: NOT REACHED. No panel was drawn at ${wide}x${tall}, so nothing was measured with it open. ==`
      )
    }
  }

  app.exit(0)
})
