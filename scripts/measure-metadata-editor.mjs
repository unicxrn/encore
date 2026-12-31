/**
 * Measure the metadata editor in a real browser engine, without a window.
 *
 *     npm run build
 *     env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE TMPDIR="$PWD/.build-tmp" \
 *       xvfb-run -a --server-args="-screen 0 1920x1080x24" \
 *       node_modules/electron/dist/electron scripts/measure-metadata-editor.mjs \
 *       --ozone-platform=x11 --disable-gpu --disable-software-rasterizer
 *
 *     SIZE=960x600 ...     one window instead of the three below
 *     SHOTS=/some/dir ...  also writes a PNG of each state in each theme, for a look
 *
 * The jsdom tests cannot answer any of this: they apply no CSS and compute no layout, so every
 * box is zero pixels wide, nothing wraps, nothing sticks and nothing can overflow.
 *
 * ## What it loads
 *
 * The built renderer, in the real shell, reached by the sidebar's own Metadata row. An earlier
 * version of this file mounted the component alone inside a copy of the shell's grid, because
 * the view had no nav entry yet; the copy was a 238px sidebar beside a permanent 374px rail,
 * and the shell has since become 212px with no rail on this view at all. A copy of the shell is
 * a second shell the first time somebody edits one of them, so this no longer keeps one.
 *
 * ## What it asks, at each window
 *
 *   inset      The page title's left and top edge against Library's own, measured in the same
 *              window. The two title rows are the same furniture, and a pixel apart reads as
 *              two applications.
 *   finder     The search box takes its line, a row is as tall as a Library row (55px), and 25
 *              matches with long titles ellipsise instead of pushing the list sideways.
 *   sheet      The identity column beside the fields from an 800px view up and across the top
 *              below it, both fields columns wide enough to type a title in, every label and
 *              button wide enough for its own text.
 *   bar        Save and Revert are inside the window and flush with the foot of the pane, with
 *              the page at rest and with it scrolled, because a pinned bar that is only pinned
 *              on a short page is not pinned.
 *   steady     Dirtying a field moves no other field: the line under each box is always there.
 *   sideways   Neither the pane nor the document is wider than its own box, in any state.
 *
 * What it touches: nothing. The preload answers every call from memory, a save included, the
 * covers are drawn here, and the one request the renderer makes on its own, Home's to Chorus
 * Encore, is answered in the preload too.
 */
import { app, BrowserWindow, protocol } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { clickNav, evalIn, exitOnFailure, sleep, waitFor } from './harness-lib.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

const SIZES = process.env.SIZE
  ? [process.env.SIZE.split('x').map(Number)]
  : [
      [960, 600],
      [1280, 800],
      [1920, 1080]
    ]
const SHOTS = process.env.SHOTS || ''
const THEMES = ['violet', 'midnight', 'light']

// ── the fixture ────────────────────────────────────────────────────────────────
// Three charts the finder can open, each a different sheet: the one somebody arrives with (an
// album and a year missing), every field at the long end of what a real song.ini holds, and an
// archive the editor refuses outright.
const PLAIN = {
  path: '/library/Rush - YYZ (Harmonix)',
  chartType: 'folder',
  name: 'YYZ',
  artist: 'Rush',
  album: null,
  genre: 'Rock',
  year: null,
  charter: 'Harmonix',
  albumArtMd5: 'a1'.repeat(16)
}
const LONG = {
  path: '/mnt/storage/games/clone-hero/Clone Hero Songs/Downloaded from Chorus Encore/Dream Theater - Six Degrees of Inner Turbulence II. About to Crash (CSC August 2021).sng',
  chartType: 'sng',
  name: 'Six Degrees of Inner Turbulence: II. About to Crash (Reprise)',
  artist: 'Dream Theater feat. an unusually long guest credit',
  album: 'Six Degrees of Inner Turbulence (Deluxe Remastered Edition)',
  genre: 'Progressive Metal',
  year: 2002,
  charter: 'CSC August 2021 and a second charter with a long name',
  albumArtMd5: 'b2'.repeat(16)
}
const REFUSED = {
  path: '/library/packed.sng',
  chartType: 'sng',
  name: 'A Packed Chart',
  artist: 'An Artist',
  album: 'An Album',
  genre: 'Rock',
  year: 1999,
  charter: 'Charter',
  albumArtMd5: null
}
const FILLER = Array.from({ length: 22 }, (_, i) => ({
  ...PLAIN,
  path: `/library/filler ${i}`,
  name: `Another Song ${i}`,
  albumArtMd5: i % 3 === 0 ? null : `${(i % 7).toString(16)}c`.repeat(16)
}))
const RESULTS = [PLAIN, LONG, REFUSED, ...FILLER]

const fieldsOf = (chart) => ({
  name: chart.name,
  artist: chart.artist,
  album: chart.album ?? '',
  genre: chart.genre ?? '',
  year: chart.year === null ? '' : String(chart.year),
  charter: chart.charter
})
const READS = {
  [PLAIN.path]: {
    chartPath: PLAIN.path,
    chartType: 'folder',
    iniName: 'song.ini',
    synthetic: false,
    fields: fieldsOf(PLAIN),
    gameplay: [
      { key: 'hopo_frequency', value: '3' },
      { key: 'pro_drums', value: 'True' }
    ],
    refusal: null
  },
  // All seven, which is the widest the read-only table ever gets. Real charts set one or two.
  [LONG.path]: {
    chartPath: LONG.path,
    chartType: 'sng',
    iniName: null,
    synthetic: true,
    fields: fieldsOf(LONG),
    gameplay: [
      { key: 'hopo_frequency', value: '170' },
      { key: 'eighthnote_hopo', value: 'True' },
      { key: 'multiplier_note', value: '103' },
      { key: 'sustain_cutoff_threshold', value: '64' },
      { key: 'chord_snap_threshold', value: '10' },
      { key: 'five_lane_drums', value: 'False' },
      { key: 'pro_drums', value: 'True' }
    ],
    refusal: null
  },
  [REFUSED.path]: {
    chartPath: REFUSED.path,
    chartType: 'sng',
    iniName: 'song.ini',
    synthetic: false,
    fields: fieldsOf(REFUSED),
    gameplay: [],
    refusal:
      '/library/packed.sng packs its own song.ini as well as header metadata, and Encore will not guess which of the two Clone Hero reads. Nothing has been changed.'
  }
}

// The running version, so the release notes stay shut. Any other value is a version the app has
// not shown its notes for, and it opens them over the page: every box below would still be read
// correctly through the dialog, and every screenshot would be of the dialog.
const { version } = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'))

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
  lastSeenVersion: ${JSON.stringify(version)}
}
const RESULTS = ${JSON.stringify(RESULTS)}
const READS = ${JSON.stringify(READS)}
// What the file holds now. A save writes into this and the next read answers from it, which is
// the round trip the component makes against the real main process.
const disk = JSON.parse(JSON.stringify(READS))
const answers = {
  settingsGet: () => settings,
  catalogQuery: (req) => (req && req.search ? RESULTS : []),
  catalogCount: () => RESULTS.length,
  catalogFacets: () => ({ artists: [], genres: [], charters: [], years: [] }),
  playSummaries: () => [],
  playLifetime: () => ({ available: false, reason: 'noFile', entries: [] }),
  existsByMeta: (keys) => (Array.isArray(keys) ? keys.map(() => false) : []),
  downloadList: () => [],
  favouritesList: () => [],
  setlistsList: () => [],
  playStatus: () => ({ available: false, reason: 'noFile', path: null, playCount: 0 }),
  appUpdateStatus: () => ({ state: 'idle' }),
  updatesCheck: () => ({ verdicts: [] }),
  chartReadMetadata: (req) => JSON.parse(JSON.stringify(disk[req.path])),
  chartWriteMetadata: (req) => {
    Object.assign(disk[req.path].fields, req.fields)
    return {
      chartPath: req.path,
      chartType: req.chartType,
      changed: Object.keys(req.fields),
      chartHash: 'hash',
      cloneHeroChecksum: 'checksum',
      record: null,
      listMove: null
    }
  }
}
// Home asks Chorus Encore for its latest charts on mount, and that endpoint allows 50 requests
// a minute. Answered here with an empty page, so a run costs none of them and reaches no host.
const realFetch = window.fetch.bind(window)
window.fetch = (input, init) => {
  const url = typeof input === 'string' ? input : input && input.url
  if (typeof url === 'string' && url.includes('api.enchor.us')) {
    const body = JSON.stringify({ found: 0, out_of: 0, page: 1, data: [] })
    return Promise.resolve(new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } }))
  }
  return realFetch(input, init)
}
window.encore = new Proxy(
  {},
  {
    get(_target, key) {
      if (typeof key !== 'string') return undefined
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

// The scheme album art is served over, answered here with a flat swatch so a cover has a box to
// lay out in. Registered before ready, as the app does it, or the hash never reaches the host
// component of the URL.
protocol.registerSchemesAsPrivileged([
  { scheme: 'encore-art', privileges: { standard: true, secure: true, supportFetchAPI: true } }
])
const SWATCHES = ['#c9a227', '#e11d48', '#7c3aed', '#f97316', '#10b981', '#0ea5e9', '#db2777']

// One window is destroyed before the next is made, and an app with no window quits unless
// something is listening for that.
app.on('window-all-closed', () => {})

exitOnFailure('measure-metadata-editor')

let failures = 0
const check = (ok, said) => {
  if (!ok) failures++
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${said}`)
}

/** The page as layout has it. Every box is in window coordinates. */
const SHAPE = `(() => {
  const round = (n) => Math.round(n)
  const box = (el) => {
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { left: round(r.left), top: round(r.top), right: round(r.right), bottom: round(r.bottom), width: round(r.width), height: round(r.height) }
  }
  const view = document.querySelector('main.view')
  const page = document.querySelector('.editor')
  if (!page) return { missing: true }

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

  // Every button and label, with the width its own text needs in its own font. A negative
  // \`room\` is text the control cannot draw.
  const tight = []
  for (const el of page.querySelectorAll('button.btn, .field label')) {
    const text = (el.textContent || '').trim()
    const room = round(inner(el) - textWidth(el, text))
    if (room < 0) tight.push(text + ' short by ' + -room + 'px')
  }

  const clipped = []
  for (const el of page.querySelectorAll('*')) {
    if (getComputedStyle(el).textOverflow !== 'ellipsis') continue
    if (el.scrollWidth - el.clientWidth > 1) clipped.push(el.className.toString().split(' ')[0])
  }
  // Text that neither wraps nor declares an ellipsis and is wider than its box: the kind of
  // overflow nothing announces.
  const spilled = []
  for (const el of page.querySelectorAll('p, span, dt, dd, h1, h2, label')) {
    if (getComputedStyle(el).textOverflow === 'ellipsis') continue
    if (el.scrollWidth - el.clientWidth > 1 && el.clientWidth > 0) {
      spilled.push(el.className.toString().split(' ')[0] || el.tagName.toLowerCase())
    }
  }

  const cover = page.querySelector('.cover')
  return {
    view: box(view),
    title: box(page.querySelector('h1')),
    search: box(page.querySelector('.search')),
    list: box(page.querySelector('.results')),
    rows: [...page.querySelectorAll('.result')].map((el) => round(el.getBoundingClientRect().height)),
    covers: [...page.querySelectorAll('.result img.thumb')].filter((img) => img.naturalWidth > 0).length,
    identity: box(page.querySelector('.identity')),
    main: box(page.querySelector('.main')),
    cover: cover ? { ...box(cover), drawn: cover.naturalWidth > 0 } : null,
    inputs: [...page.querySelectorAll('.field input')].map((el) => ({ id: el.id, ...box(el) })),
    bar: box(page.querySelector('.bar')),
    save: box([...page.querySelectorAll('.bar button')].find((b) => b.textContent.trim() === 'Save to the chart')),
    revert: box([...page.querySelectorAll('.bar button')].find((b) => b.textContent.trim() === 'Revert')),
    barSays: (page.querySelector('.bar-text')?.textContent || '').trim().replace(/\\s+/g, ' '),
    alert: (page.querySelector('[role=alert]')?.textContent || '').trim(),
    tight,
    clipped,
    spilled,
    scrollable: view.scrollHeight - view.clientHeight,
    sidewaysBy: view.scrollWidth - view.clientWidth,
    docSidewaysBy: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    window: { width: innerWidth, height: innerHeight }
  }
})()`

const typeInto = (win, selector, value) =>
  evalIn(
    win,
    `(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); return 1 })()`
  )

const pressButton = (win, text) =>
  evalIn(
    win,
    `[...document.querySelectorAll('.editor button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)}).click(), 1`
  )

/** Opens the sheet on the finder row whose title is `name`, from wherever the editor is. */
async function openChart(win, name) {
  const back = `[...document.querySelectorAll('.editor button')].find((b) => b.textContent.trim() === 'Choose another chart')`
  if (await evalIn(win, `!!(${back})`)) await evalIn(win, `${back}.click(), 1`)
  await waitFor(win, `document.querySelector('#metaedit-search')`, { what: "the editor's finder" })
  await typeInto(win, '#metaedit-search', 'a')
  await waitFor(win, `document.querySelectorAll('.editor .result').length === ${RESULTS.length}`, {
    what: `${RESULTS.length} finder rows`,
    context: `document.querySelectorAll('.editor .result').length + ' drawn'`
  })
  await evalIn(
    win,
    `[...document.querySelectorAll('.editor .result')].find((b) => b.querySelector('.r-title').textContent.trim() === ${JSON.stringify(name)}).click(), 1`
  )
  await waitFor(win, `document.querySelector('.editor .identity')`, {
    what: "the sheet's identity"
  })
  await waitFor(win, `!document.querySelector('.editor .main > .empty')`, {
    what: 'the chart to finish reading'
  })
  // Long enough for the cover to decode and the container query to settle.
  await sleep(500)
}

/** Writes a PNG of the window as it stands, once per theme, with the theme on the root. */
async function shoot(win, width, state) {
  if (SHOTS === '') return
  fs.mkdirSync(SHOTS, { recursive: true })
  for (const theme of THEMES) {
    await evalIn(win, `document.documentElement.dataset.theme = ${JSON.stringify(theme)}, 1`)
    await sleep(300)
    const image = await win.webContents.capturePage()
    fs.writeFileSync(path.join(SHOTS, `metadata-${state}-${width}-${theme}.png`), image.toPNG())
  }
  await evalIn(win, `document.documentElement.dataset.theme = 'violet', 1`)
  await sleep(100)
}

const sideways = (shape, state) =>
  check(
    shape.sidewaysBy <= 0 && shape.docSidewaysBy <= 0,
    `${state}: no sideways scroll (pane ${shape.sidewaysBy}px, document ${shape.docSidewaysBy}px)`
  )

async function measure([width, height]) {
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

  // Library first, for the title row this page is meant to share with it: both carry a title,
  // a line beside it and a 28px button at the far end.
  await clickNav(win, 'Library')
  await waitFor(win, `document.querySelector('.library h1')`, { what: "Library's title" })
  check(
    (await evalIn(win, `document.querySelector('[role=dialog]')`)) === null,
    'no dialog is open over the page'
  )
  await sleep(400)
  const reference = await evalIn(
    win,
    `(() => { const r = document.querySelector('.library h1').getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), height: Math.round(r.height) } })()`
  )

  await clickNav(win, 'Metadata')
  await waitFor(win, `document.querySelector('.editor #metaedit-search')`, {
    what: "the editor's finder"
  })
  await sleep(400)

  // ── the finder, idle ──
  const idle = await evalIn(win, SHAPE)
  console.log(`\nwindow ${width}x${height}  view ${idle.view.width}px`)
  check(
    idle.title.left === reference.left && idle.title.top === reference.top,
    `the title sits where Library's does (${idle.title.left},${idle.title.top} against ${reference.left},${reference.top})`
  )
  check(
    idle.search.left === idle.title.left && idle.search.height === 34,
    `the search box starts under the title and is 34px tall (${idle.search.width}x${idle.search.height})`
  )
  check(idle.bar === null, 'no Save bar while there is no chart')
  sideways(idle, 'finder')
  await shoot(win, width, '1-finder')

  // ── the finder, with a full page of matches ──
  await typeInto(win, '#metaedit-search', 'a')
  await waitFor(win, `document.querySelectorAll('.editor .result').length === ${RESULTS.length}`, {
    what: `${RESULTS.length} finder rows`,
    context: `document.querySelectorAll('.editor .result').length + ' drawn'`
  })
  await sleep(600)
  const found = await evalIn(win, SHAPE)
  const heights = [...new Set(found.rows)]
  check(
    heights.length === 1 && heights[0] === 54,
    `every row is one height, a Library row less the rule under it (${heights.join(', ')}px)`
  )
  check(
    found.list.left === found.title.left &&
      found.view.right - found.list.right >= found.title.left - found.view.left,
    `the list keeps the page inset on both sides (${found.list.left} to ${found.list.right} in a pane ending at ${found.view.right})`
  )
  const withArt = RESULTS.filter((r) => r.albumArtMd5 !== null).length
  check(found.covers === withArt, `every row with a cover drew it (${found.covers} of ${withArt})`)
  // Whether the long title needs its ellipsis depends on the window, so the count is printed
  // and the failure is only the other thing: text wider than its box that declared nothing.
  check(
    found.spilled.length === 0,
    `no row spills (${found.spilled.join(', ') || 'nothing'}), ${found.clipped.length} line${found.clipped.length === 1 ? '' : 's'} ellipsised`
  )
  sideways(found, 'matches')
  await shoot(win, width, '2-matches')

  // ── the sheet ──
  await openChart(win, 'YYZ')
  const sheet = await evalIn(win, SHAPE)
  const beside = sheet.identity.right <= sheet.main.left
  check(
    sheet.view.width >= 800 ? beside : !beside,
    `the identity is ${beside ? 'beside' : 'above'} the fields at a ${sheet.view.width}px view (${sheet.identity.width}px and ${sheet.main.width}px)`
  )
  check(
    sheet.cover !== null && sheet.cover.drawn,
    `the cover drew (${sheet.cover?.width}px square)`
  )
  const narrowest = Math.min(...sheet.inputs.map((i) => i.width))
  const columns = new Set(sheet.inputs.map((i) => i.left)).size
  check(
    columns === 2 && narrowest >= 220,
    `six boxes in ${columns} columns, the narrowest ${narrowest}px`
  )
  check(
    sheet.tight.length === 0,
    `every label and button fits its text (${sheet.tight.join('; ') || 'all fit'})`
  )
  check(
    sheet.clipped.length === 0 && sheet.spilled.length === 0,
    `nothing is clipped or spills (${[...sheet.clipped, ...sheet.spilled].join(', ') || 'nothing'})`
  )
  check(
    sheet.bar.bottom === sheet.view.bottom && sheet.save.bottom <= sheet.window.height,
    `the bar is flush with the foot of the pane (${sheet.bar.bottom} against ${sheet.view.bottom}) and Save is inside the window`
  )
  check(
    sheet.barSays === 'No changes. A save writes song.ini.',
    `the bar says nothing has changed ("${sheet.barSays}")`
  )
  sideways(sheet, 'sheet')
  await shoot(win, width, '3-sheet')

  // ── dirty: one field changed, one refused ──
  await typeInto(win, '#metaedit-album', 'Moving Pictures')
  await typeInto(win, '#metaedit-year', 'late nineties')
  await sleep(300)
  const dirty = await evalIn(win, SHAPE)
  const moved = dirty.inputs.filter(
    (box, i) => box.top !== sheet.inputs[i].top || box.left !== sheet.inputs[i].left
  )
  check(
    moved.length === 0,
    `dirtying two fields moved no box (${moved.map((b) => b.id).join(', ') || 'none moved'})`
  )
  check(
    dirty.barSays === 'Changes Album and Year in song.ini.',
    `the bar names what a save would write ("${dirty.barSays}")`
  )
  check(
    /four digits/.test(dirty.alert),
    `the year is refused under its box ("${dirty.alert.slice(0, 40)}...")`
  )
  check(dirty.spilled.length === 0, `nothing spills (${dirty.spilled.join(', ') || 'nothing'})`)
  sideways(dirty, 'dirty')
  await shoot(win, width, '4-dirty')

  // ── saved ──
  await typeInto(win, '#metaedit-year', '1981')
  await sleep(200)
  await pressButton(win, 'Save to the chart')
  await waitFor(win, `document.querySelector('.editor .saved')`, {
    what: 'the line that confirms a save'
  })
  await sleep(300)
  const saved = await evalIn(win, SHAPE)
  check(
    /^Saved\. Album and Year are now/.test(saved.barSays),
    `the bar confirms the save in place ("${saved.barSays}")`
  )
  check(saved.bar.height === sheet.bar.height, `and is the height it was (${saved.bar.height}px)`)
  await shoot(win, width, '5-saved')

  // ── the long chart: every field at its longest, all seven gameplay keys ──
  await openChart(win, LONG.name)
  await typeInto(win, '#metaedit-artist', 'Dream Theater')
  await sleep(300)
  const long = await evalIn(win, SHAPE)
  check(
    long.spilled.length === 0,
    `a long chart spills nowhere (${long.spilled.join(', ') || 'nothing'})`
  )
  check(
    long.tight.length === 0,
    `and every button still fits (${long.tight.join('; ') || 'all fit'})`
  )
  check(
    long.bar.bottom === long.view.bottom,
    `the bar is still flush with the foot of the pane (${long.bar.bottom} against ${long.view.bottom}), the page ${long.scrollable > 0 ? `scrolling ${long.scrollable}px under it` : 'not scrolling'}`
  )
  sideways(long, 'long')
  await shoot(win, width, '6-long')
  if (long.scrollable > 0) {
    await evalIn(win, `document.querySelector('main.view').scrollTo(0, 99999), 1`)
    await sleep(300)
    const foot = await evalIn(win, SHAPE)
    check(
      foot.bar.bottom === foot.view.bottom && foot.save.bottom <= foot.window.height,
      `and scrolled to the end it has not moved (${foot.bar.bottom} against ${foot.view.bottom})`
    )
    await shoot(win, width, '7-long-foot')
  }

  // ── a chart the editor refuses ──
  await openChart(win, REFUSED.name)
  const refused = await evalIn(win, SHAPE)
  check(
    /packs its own song\.ini/.test(refused.alert) &&
      refused.inputs.length === 0 &&
      refused.bar === null,
    'a refused chart shows the reason, no boxes and no Save bar'
  )
  check(
    refused.spilled.length === 0,
    `and its sentence wraps (${refused.spilled.join(', ') || 'nothing spills'})`
  )
  sideways(refused, 'refused')
  await shoot(win, width, '8-refused')

  win.destroy()
}

app
  .whenReady()
  .then(async () => {
    protocol.handle('encore-art', (request) => {
      const n = parseInt(new URL(request.url).hostname.slice(0, 1), 16) || 0
      const fill = SWATCHES[n % SWATCHES.length]
      return new Response(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${fill}"/><path d="M64 0v64H0z" fill="#000" opacity=".45"/></svg>`,
        { headers: { 'content-type': 'image/svg+xml' } }
      )
    })
    for (const size of SIZES) await measure(size)
    console.log(
      failures === 0
        ? `\n${SIZES.length} window${SIZES.length === 1 ? '' : 's'} measured, every check held`
        : `\n${failures} check${failures === 1 ? '' : 's'} FAILED`
    )
    if (SHOTS !== '') console.log(`screenshots in ${SHOTS}`)
    app.exit(failures === 0 ? 0 : 1)
  })
  .catch((err) => {
    console.error(err)
    app.exit(1)
  })
