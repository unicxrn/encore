/**
 * Measure the Settings view in a real browser engine, without a window.
 *
 *     npm run build
 *     env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE TMPDIR="$PWD/.build-tmp" \
 *       xvfb-run -a --server-args="-screen 0 1920x1080x24" \
 *       node_modules/electron/dist/electron scripts/measure-settings.mjs \
 *       --ozone-platform=x11 --disable-gpu --disable-software-rasterizer
 *
 * Put SIZE=960x800, THEME=light or SWEEP=on in front of it. Under xvfb and with the session's
 * display variables unset, so the run is never on a real desktop and gives the same numbers on
 * any machine.
 *
 * The jsdom tests cannot answer any of this: they apply no CSS and compute no layout, so every
 * control is zero pixels wide, nothing wraps and nothing can overflow. This runs the built
 * renderer in an offscreen window, which is never shown on any desktop, and reads the geometry
 * back out.
 *
 * What it asks, and what it refuses. Every line marked FAULT below also makes the run exit 1:
 *
 *   layout     Whether the section list is down the side or across the top, how wide the rows
 *              are, and how tall the page is. The list goes across the top when the view is
 *              under 860px, which is what keeps it from taking the rows' room.
 *   sideways   The page, the view or the document being pushed wider than its own box, and any
 *              element drawn past the edge of the column it sits in. A long library path is the
 *              thing most likely to do it.
 *   cut        A control whose own text needs more room than its box has, measured on a canvas
 *              in the element's own font, and anything that declares an ellipsis and ran out.
 *   paths      Every path field: what it says, how many lines it took, and whether any one
 *              folder of it was broken inside. A path wraps between folders and is never cut.
 *              `copies` is what selecting the field puts on the clipboard, which has to be the
 *              path and not the path with line breaks in it.
 *   sections   Pressing each row of the section list: where the page came to rest and which
 *              row is lit afterwards, then a scroll back to the top to see the list follow.
 *   theme      That the palette asked for is the one on the root.
 *   words      How many words are on the page. The view was rebuilt to say less, so this is a
 *              number worth being able to ask for again.
 *
 * What to pass. Each one is also a field of the address the page is loaded from, which is how a
 * sweep changes them between loads without starting a second process:
 *
 *     SIZE=WxH       the window. 960x600 is the minimum; the sidebar is 212px of it throughout
 *     ZOOM=1.1       the window's zoom factor, which is what Interface size sets: 0.9, 1 or 1.1.
 *                    Main scales the minimum window with it, so the smallest is 1056x660 at 1.1
 *     THEME=         violet, midnight or light
 *     PATHS=         ordinary (two folders), long (three, one of them 100 characters and
 *                    outside the home directory, so it is drawn at its full length) or none
 *     UPDATE=        idle, checking, current, available, downloading, ready, error, snap or deb
 *     GAME=          set, unset, long or broken (a stored path with nothing at it any more)
 *     YARG=          the same four for the YARG row. Unset unless said, which is where every
 *                    user starts and what every picture before 0.5 was of
 *     SCORES=        found, missing, empty or unknown
 *     ARMED=         clear or remove: press that control once first, so the row is measured
 *                    carrying its warning and its second label
 *     SHOT=file.png  save what was drawn, for looking at
 *     SWEEP=on       every width, theme and update state with the long paths, then the other
 *                    states at the widths that matter, one line each
 *
 * What it touches: nothing. The preload below answers every call from memory, so there is no
 * catalogue, no library, no settings file and no network.
 */

import { app, BrowserWindow } from 'electron'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  buttonNamed,
  clickButton,
  clickNav,
  evalIn,
  exitOnFailure,
  sleep,
  waitFor
} from './harness-lib.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

// The build's own version, for the settings record below. A last-seen version that is not the
// running one is an update the user has not been told about, and the app opens the what's new
// panel over the view for it: the run still measures, and every picture is of the panel.
const VERSION = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8')).version

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'encore-measure-'))
const preloadPath = path.join(scratch, 'preload.cjs')

const pick = (value, allowed) => (allowed.includes(value) ? value : allowed[0])
const THEMES = ['violet', 'midnight', 'light']
const UPDATES = [
  'available',
  'idle',
  'checking',
  'current',
  'downloading',
  'ready',
  'error',
  'snap',
  'deb'
]
const WIDTHS = [
  [960, 800],
  [1120, 800],
  [1280, 800],
  [1920, 1080]
]

const [width, height] = (process.env.SIZE || '1280x800').split('x').map(Number)
const single = {
  width,
  height,
  zoom: Number(process.env.ZOOM) || 1,
  theme: pick(process.env.THEME, THEMES),
  paths: pick(process.env.PATHS, ['ordinary', 'long', 'none']),
  update: pick(process.env.UPDATE, UPDATES),
  game: pick(process.env.GAME, ['set', 'unset', 'long', 'broken']),
  yarg: pick(process.env.YARG, ['unset', 'set', 'long', 'broken']),
  scores: pick(process.env.SCORES, ['found', 'missing', 'empty', 'unknown']),
  armed: pick(process.env.ARMED, ['', 'clear', 'remove'])
}

// The preload reads what to answer with from the page's own address, so one process can load
// the view in every state. Everything a path could be shortened against is under one home
// directory, and the sidecar path is how the view learns which.
fs.writeFileSync(
  preloadPath,
  `const ask = new URLSearchParams(location.search)
const HOME = '/home/a-rather-long-user-name'
// The ordinary case and the worst one. The long set is not invented: it is a second drive, a
// Steam library and a Wine prefix, which is where these folders actually end up. The first is
// outside the home directory, so nothing shortens it and it is drawn at all 100 characters.
const FOLDERS = {
  none: [],
  ordinary: [
    { path: HOME + '/.clonehero/Songs', isDefault: true },
    { path: '/mnt/music/charts', isDefault: false }
  ],
  long: [
    {
      path: '/mnt/storage/games/clone-hero/Clone Hero Songs/Downloaded from Chorus Encore/Setlists and full packs',
      isDefault: true
    },
    { path: HOME + '/.steam/steam/steamapps/common/Clone Hero/Songs', isDefault: false },
    {
      path: HOME + '/.wine/drive_c/users/a-rather-long-user-name/Documents/Clone Hero/Songs',
      isDefault: false
    }
  ]
}
const GAMES = {
  unset: { path: '', kind: 'missing', executable: false, usable: false },
  set: { path: HOME + '/Games/CloneHero/clonehero', kind: 'file', executable: true, usable: true },
  long: {
    path: '/mnt/storage/games/clone-hero/Clone Hero v1.0.0.4080 (final) linux/Clone Hero/clonehero',
    kind: 'file',
    executable: true,
    usable: true
  },
  broken: { path: HOME + '/Games/CloneHero/clonehero', kind: 'missing', executable: false, usable: false }
}
// The YARG row in the same four states. The long one is where the YARC Launcher really puts
// the program: under the folder the user chose for it, in a folder named by an identifier.
const YARGS = {
  unset: { path: '', kind: 'missing', executable: false, usable: false },
  set: { path: HOME + '/Games/YARG/YARG', kind: 'file', executable: true, usable: true },
  long: {
    path: '/mnt/storage/games/YARC/YARG Installs/7f3c2a90-5b1e-4d6f-9a08-c4e1d2b3a596/installation/YARG',
    kind: 'file',
    executable: true,
    usable: true
  },
  broken: { path: HOME + '/Games/YARG/YARG', kind: 'missing', executable: false, usable: false }
}
const SCORE_DIR = HOME + '/.config/unity3d/srylain Inc_/Clone Hero'
const LOOKED_FOR = ['scoredata.bin', 'scoresext.bin', 'scoredata_backup.bin', 'scoresext_backup.bin']
const SCORES = {
  found: { folder: SCORE_DIR, exists: true, found: ['scoredata.bin', 'scoresext.bin'], usable: true },
  missing: { folder: SCORE_DIR, exists: false, found: [], usable: false },
  empty: { folder: SCORE_DIR, exists: true, found: [], usable: false },
  unknown: { folder: null, exists: false, found: [], usable: false }
}
const APPIMAGE = {
  target: 'appimage',
  canApply: true,
  note: 'Encore downloads the new AppImage and replaces this one when you restart.'
}
// The deb note is the longest of the seven main can send, and the only one of two sentences.
const UPDATES = {
  idle: { ...APPIMAGE, state: { kind: 'idle' } },
  checking: { ...APPIMAGE, state: { kind: 'checking' } },
  current: { ...APPIMAGE, state: { kind: 'current' } },
  available: { ...APPIMAGE, state: { kind: 'available', version: '0.5.0' } },
  downloading: { ...APPIMAGE, state: { kind: 'downloading', version: '0.5.0', percent: 42 } },
  ready: { ...APPIMAGE, state: { kind: 'ready', version: '0.5.0' } },
  error: {
    ...APPIMAGE,
    state: {
      kind: 'error',
      message: 'Encore could not reach GitHub to look for a release. Check the connection and try again.'
    }
  },
  snap: {
    target: 'snap',
    canApply: false,
    note: 'This copy came from the Snap Store, which updates it for you. To update it now, run snap refresh encore.',
    state: { kind: 'idle' }
  },
  deb: {
    target: 'deb',
    canApply: true,
    note: 'Installing the update needs administrator rights, so your system asks for your password. If the package manager refuses it, install the deb from the releases page yourself.',
    state: { kind: 'available', version: '0.5.0' }
  }
}
const one = (table, key, fallback) => table[ask.get(key)] ?? table[fallback]
const scores = one(SCORES, 'scores', 'found')
const settings = {
  libraryFolders: one(FOLDERS, 'paths', 'ordinary'),
  waitingArtists: [],
  downloadFormat: 'sng',
  downloadConcurrency: 3,
  downloadVideos: false,
  chartFolderName: '{artist} - {name} ({charter})',
  previewVolume: 50,
  tourSeen: true,
  lastSeenVersion: ${JSON.stringify(VERSION)},
  scoreFolder: '',
  gamePath: one(GAMES, 'game', 'set').path,
  yargPath: one(YARGS, 'yarg', 'unset').path,
  theme: ask.get('theme') ?? 'violet',
  interfaceSize: 'default',
  exploreLayout: 'list'
}
const answers = {
  settingsGet: () => settings,
  settingsSet: () => undefined,
  scoreFolderReport: () => ({ lookedFor: LOOKED_FOR, quarantined: [], ...scores }),
  // Each row asks about its own game, and the second argument is which.
  gameExecutable: (_path, game = 'cloneHero') => ({
    game,
    platform: 'linux',
    supported: true,
    ...(game === 'yarg' ? one(YARGS, 'yarg', 'unset') : one(GAMES, 'game', 'set'))
  }),
  // Installed, with the longest version string either tool prints.
  sidecarStatus: (name) => ({
    installed: true,
    version: name === 'ffmpeg' ? 'ffmpeg version 6.1.1-3ubuntu5' : '2024.08.06',
    path: HOME + '/.config/encore/sidecars/' + name
  }),
  backupsList: () => ({ backups: [], totalBytes: 512 * 1024 * 1024 }),
  backupsClear: () => undefined,
  appUpdateStatus: () => ({ currentVersion: ${JSON.stringify(VERSION)}, ...one(UPDATES, 'update', 'available') }),
  catalogQuery: () => [],
  catalogCount: () => 0,
  catalogFacets: () => ({ artists: [], genres: [], charters: [], years: [] }),
  playSummaries: () => [],
  // Only the totals are read here, and only the one figure the Scores row prints.
  playLifetime: () => ({
    status: { available: scores.usable, reason: 'ok' },
    totals: { lifetimePlays: scores.usable ? 1444 : 0 },
    charts: []
  }),
  downloadList: () => [],
  favouritesList: () => [],
  setlistsList: () => [],
  playStatus: () => ({ available: false, reason: 'noFile', path: null, playCount: 0 })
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

exitOnFailure('measure-settings')

const SHAPE = `(() => {
  const view = document.querySelector('.view')
  const page = document.querySelector('.settings')
  const frame = page.querySelector('.frame')
  const side = page.querySelector('.side')
  const content = page.querySelector('.content')
  const column = page.querySelector('.column')
  const box = (el) => el.getBoundingClientRect()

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
  const lineHeight = (el) => parseFloat(getComputedStyle(el).lineHeight)
  const said = (el) => (el.textContent || el.value || '').trim().replace(/\\s+/g, ' ')

  const stacked = getComputedStyle(frame).flexDirection === 'column'

  // Anything drawn past the edge of the box that holds it. The rows are held by the column,
  // the section list by the view.
  const outside = []
  const within = (el, holder, name) => {
    const a = box(el)
    const b = box(holder)
    if (a.width === 0 && a.height === 0) return
    if (a.right > b.right + 0.5 || a.left < b.left - 0.5) {
      outside.push(name + ' "' + said(el).slice(0, 28) + '" by ' + Math.round(Math.max(a.right - b.right, b.left - a.left)) + 'px')
    }
  }
  for (const el of column.querySelectorAll('*')) within(el, column, el.className.toString().split(' ')[0] || el.tagName.toLowerCase())
  for (const el of side.querySelectorAll('*')) within(el, view, 'side ' + el.tagName.toLowerCase())

  // Every control that holds its text on one line: what it says, and whether it has the room.
  const short = []
  const controls = []
  for (const el of page.querySelectorAll('button, input:not([type=radio]), .seg-opt span, .mark span, .state')) {
    const text = said(el)
    const needs = textWidth(el, text)
    const icon = el.querySelector('svg') ? box(el.querySelector('svg')).width + 7 : 0
    const room = inner(el) - icon - needs
    const row = {
      what: el.getAttribute('aria-label') || el.id || text || el.tagName.toLowerCase(),
      says: text.slice(0, 28),
      width: Math.round(box(el).width),
      room: Math.round(room)
    }
    controls.push(row)
    // An input scrolls what it cannot show, so it is reported and not refused. Two pixels and
    // not a fraction of one: at a zoom other than 1 the canvas and the layout round the same
    // face differently, and a control sized to its own text comes out a pixel short on paper.
    // A label that is really cut is short by a letter or more.
    if (room < -2 && el.tagName !== 'INPUT') short.push(row.what + ' short by ' + Math.round(-room) + 'px')
  }

  const clipped = []
  for (const el of page.querySelectorAll('*')) {
    const style = getComputedStyle(el)
    if (style.textOverflow !== 'ellipsis' && style.overflowX !== 'hidden' && style.overflowX !== 'clip') continue
    if (el.scrollWidth - el.clientWidth > 1) {
      clipped.push('.' + el.className.toString().split(' ')[0] + ' at ' + el.clientWidth + 'px: "' + said(el).slice(0, 30) + '"')
    }
  }

  // A path field: its lines, any folder of it broken inside, and what selecting it copies.
  const paths = [...page.querySelectorAll('.path')].map((el) => {
    const pieces = [...el.querySelectorAll('.piece')]
    const tops = new Set(pieces.map((p) => Math.round(box(p).top)))
    const broken = pieces.filter((p) => box(p).height > lineHeight(el) * 1.5).length
    const range = document.createRange()
    range.selectNodeContents(el)
    const selection = getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    const copies = selection.toString()
    selection.removeAllRanges()
    return {
      says: el.textContent,
      full: el.getAttribute('title'),
      chars: el.textContent.length,
      width: Math.round(box(el).width),
      lines: tops.size,
      broken,
      copies: copies === el.textContent
    }
  })

  const rows = [...page.querySelectorAll('.row')].map((row) => {
    const text = box(row.querySelector('.row-text'))
    const end = row.querySelector('.row-end')
    return {
      label: said(row.querySelector('.row-label')),
      height: Math.round(box(row).height),
      under: end ? box(end).top >= text.bottom - 1 : false,
      hintLines: row.querySelector('.hint')
        ? Math.round(box(row.querySelector('.hint')).height / lineHeight(row.querySelector('.hint')))
        : 0
    }
  })

  const groups = [...page.querySelectorAll('.group')].map((el) => ({
    name: said(el.querySelector('h2')),
    width: Math.round(box(el).width),
    height: Math.round(box(el).height)
  }))

  return {
    theme: document.documentElement.dataset.theme,
    ground: getComputedStyle(document.body).backgroundColor,
    ink: getComputedStyle(page.querySelector('h1')).color,
    well: getComputedStyle(page.querySelector('.value')).backgroundColor,
    innerWidth,
    viewWidth: Math.round(box(view).width),
    stacked,
    sideWidth: Math.round(box(side).width),
    sideHeight: Math.round(box(side).height),
    columnWidth: Math.round(box(column).width),
    // What a reader has to scroll through: the rows, plus the list when it lies above them.
    pageHeight: Math.round(content.scrollHeight + (stacked ? box(side).height : 0) + parseFloat(getComputedStyle(frame).paddingTop)),
    paneHeight: Math.round(box(view).height),
    sideways: {
      page: content.scrollWidth - content.clientWidth,
      settings: page.scrollWidth - page.clientWidth,
      view: view.scrollWidth - view.clientWidth,
      viewDown: view.scrollHeight - view.clientHeight,
      document: document.documentElement.scrollWidth - document.documentElement.clientWidth
    },
    words: page.innerText.trim().split(/\\s+/).length,
    groups,
    rows,
    controls,
    paths,
    outside,
    short,
    clipped
  }
})()`

/** Presses every row of the section list in turn, then scrolls back to the top by hand. */
const SECTIONS = `(async () => {
  const content = document.querySelector('.settings .content')
  const links = [...document.querySelectorAll('.settings .section-link')]
  const lit = () => links.filter((l) => l.getAttribute('aria-current')).map((l) => l.textContent.trim()).join('+')
  const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  const out = []
  for (const link of links) {
    link.click()
    await frame()
    const name = link.textContent.trim()
    const heading = [...document.querySelectorAll('.settings h2')].find((h) => h.textContent.trim() === name)
    out.push({
      name,
      lit: lit(),
      scrollTop: Math.round(content.scrollTop),
      headingAt: Math.round(heading.getBoundingClientRect().top - content.getBoundingClientRect().top),
      focused: document.activeElement === heading
    })
  }
  content.scrollTop = 0
  await frame()
  const top = lit()
  content.scrollTop = content.scrollHeight
  await frame()
  return { out, top, bottom: lit(), canScroll: content.scrollHeight > content.clientHeight }
})()`

const index = path.join(here, '..', 'out', 'renderer', 'index.html')

/** Loads the view in one state and reads it. Returns the shape and what was wrong with it. */
async function measure(win, spec) {
  win.setSize(spec.width, spec.height)
  win.webContents.setZoomFactor(spec.zoom)
  await win.loadFile(index, {
    query: {
      theme: spec.theme,
      paths: spec.paths,
      update: spec.update,
      game: spec.game,
      yarg: spec.yarg,
      scores: spec.scores
    }
  })
  // The zoom factor belongs to the page, and a load can put it back.
  win.webContents.setZoomFactor(spec.zoom)
  await clickNav(win, 'Settings')
  // Six, and an exact count on purpose: a section added without this file being looked at
  // makes this time out saying so.
  await waitFor(win, `document.querySelectorAll('.settings .group').length === 6`, {
    what: "Settings' six sections",
    context: `document.querySelectorAll('.settings .group').length + ' drawn'`
  })
  if (spec.paths !== 'none') {
    await waitFor(win, `document.querySelector('.settings .folder .path')`, {
      what: 'a library folder row'
    })
  }
  // The last answers to land: the tools, and with them the home directory paths shorten to.
  await waitFor(win, `document.querySelector('.settings [aria-label="Update ffmpeg"]')`, {
    what: 'the ffmpeg row to have its answer'
  })
  if (spec.armed === 'clear') {
    await clickButton(win, 'Clear')
    await waitFor(win, buttonNamed('Delete them permanently'), { what: 'the armed undo row' })
  }
  if (spec.armed === 'remove') {
    await waitFor(win, `document.querySelector('.settings .folder .destructive')`, {
      what: 'a Remove button to press'
    })
    await evalIn(win, `document.querySelector('.settings .folder .destructive').click(), 1`)
    await waitFor(win, buttonNamed('Remove folder'), { what: 'the armed folder row' })
  }
  // A found release puts the launch prompt over the window. It is App's and not this view's,
  // and it would be in every picture, so it is answered the way a user would answer it.
  await evalIn(
    win,
    `document.querySelector('[aria-label="Skip this update until the next launch"]')?.click(), 1`
  )
  await evalIn(win, `document.fonts.ready.then(() => 1)`)
  await sleep(spec.settleMs ?? 500)

  const shape = await evalIn(win, SHAPE)
  const faults = []
  if (shape.theme !== spec.theme) faults.push(`theme is ${shape.theme}, asked for ${spec.theme}`)
  for (const [where, by] of Object.entries(shape.sideways)) {
    if (by > 0)
      faults.push(`${where} scrolls ${where === 'viewDown' ? 'down' : 'sideways'} by ${by}px`)
  }
  // The rule the view's container query states: across the top under 860px of view, down the
  // side from there up. Asserted so that losing the query is a fault and not a different picture.
  if (shape.stacked !== shape.viewWidth < 860) {
    faults.push(
      `the section list is ${shape.stacked ? 'across the top' : 'down the side'} in a ${shape.viewWidth}px view`
    )
  }
  for (const o of shape.outside) faults.push(`outside its column: ${o}`)
  for (const s of shape.short) faults.push(`cut: ${s}`)
  for (const c of shape.clipped) faults.push(`clipped: ${c}`)
  if (spec.paths === 'long' && !shape.paths.some((p) => p.chars === 100)) {
    faults.push('the long set has no path drawn at 100 characters')
  }
  for (const p of shape.paths) {
    if (p.broken > 0) faults.push(`path broken inside a folder name: ${p.says.slice(0, 40)}`)
    if (!p.copies) faults.push(`path does not copy as itself: ${p.says.slice(0, 40)}`)
  }
  for (const g of shape.groups) {
    if (g.height === 0 || g.width === 0) faults.push(`${g.name} has no size`)
  }
  for (const r of shape.rows) {
    if (r.hintLines > 1 && r.label !== 'Encore')
      faults.push(`${r.label} has ${r.hintLines} lines under its name`)
  }
  return { shape, faults }
}

function specName(spec) {
  return [
    `${spec.width}x${spec.height}`,
    spec.zoom === 1 ? '' : `zoom ${spec.zoom}`,
    spec.theme,
    `paths ${spec.paths}`,
    `update ${spec.update}`,
    spec.game === 'set' ? '' : `game ${spec.game}`,
    spec.yarg === 'unset' ? '' : `yarg ${spec.yarg}`,
    spec.scores === 'found' ? '' : `scores ${spec.scores}`,
    spec.armed ? `armed ${spec.armed}` : ''
  ]
    .filter(Boolean)
    .join('  ')
}

function printFull(spec, shape) {
  console.log(specName(spec))
  console.log(
    `  layout        window ${shape.innerWidth}px, view ${shape.viewWidth}px, list ${shape.stacked ? `across the top (${shape.sideHeight}px tall)` : `down the side (${shape.sideWidth}px wide)`}, rows ${shape.columnWidth}px`
  )
  console.log(
    `  page          ${shape.pageHeight}px tall in a ${shape.paneHeight}px pane, ${shape.words} words`
  )
  console.log(
    `  theme         ${shape.theme}: ground ${shape.ground}, ink ${shape.ink}, value field ${shape.well}`
  )
  console.log(
    `  sideways      page ${shape.sideways.page}px, view ${shape.sideways.view}px, document ${shape.sideways.document}px`
  )
  console.log('  sections')
  for (const g of shape.groups) {
    console.log(`    ${g.name.padEnd(12)} ${String(g.width).padStart(4)}px x ${g.height}px`)
  }
  console.log('  rows')
  for (const r of shape.rows) {
    console.log(
      `    ${r.label.padEnd(22)} ${String(r.height).padStart(3)}px, control ${r.under ? 'UNDER the name' : 'beside the name'}${r.hintLines > 1 ? `, ${r.hintLines} lines under the name` : ''}`
    )
  }
  console.log('  controls')
  for (const c of shape.controls) {
    console.log(
      `    ${c.what.slice(0, 40).padEnd(40)} ${String(c.width).padStart(4)}px wide, ${c.room < 0 ? `SHORT BY ${-c.room}px` : `${c.room}px spare`}  "${c.says}"`
    )
  }
  console.log(shape.paths.length === 0 ? '  paths         none on the page' : '  paths')
  for (const p of shape.paths) {
    console.log(
      `    ${String(p.chars).padStart(3)} chars in ${String(p.width).padStart(4)}px, ${p.lines} line${p.lines === 1 ? '' : 's'}${p.broken ? `, ${p.broken} BROKEN INSIDE A FOLDER NAME` : ''}${p.copies ? '' : ', DOES NOT COPY AS ITSELF'}  ${p.says}${p.says === p.full ? '' : `  (whole: ${p.full})`}`
    )
  }
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: single.width,
    height: single.height,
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

  if (process.env.SWEEP !== 'on') {
    const { shape, faults } = await measure(win, { ...single, settleMs: 1500 })
    printFull(single, shape)

    const walk = await evalIn(win, SECTIONS)
    console.log('  section list')
    for (const s of walk.out) {
      const wrong = s.lit !== s.name
      if (wrong) faults.push(`pressing ${s.name} lit ${s.lit || 'nothing'}`)
      if (!s.focused) faults.push(`pressing ${s.name} did not move focus to its heading`)
      console.log(
        `    ${s.name.padEnd(12)} page at ${String(s.scrollTop).padStart(4)}px, heading ${String(s.headingAt).padStart(4)}px down the pane, lit ${s.lit}${wrong ? '  WRONG ROW' : ''}`
      )
    }
    console.log(`    scrolled to the top by hand: lit ${walk.top}; to the end: lit ${walk.bottom}`)
    if (walk.canScroll) {
      if (walk.top !== walk.out[0].name)
        faults.push(`at the top of the page the list lit ${walk.top}`)
      if (walk.bottom !== walk.out[walk.out.length - 1].name) {
        faults.push(`at the end of the page the list lit ${walk.bottom}`)
      }
    }

    if (process.env.SHOT) {
      await evalIn(
        win,
        `document.querySelector('.settings .content').scrollTop = ${Number(process.env.SHOT_AT) || 0}, 1`
      )
      await sleep(300)
      const image = await win.webContents.capturePage()
      fs.writeFileSync(process.env.SHOT, image.toPNG())
      console.log(`  drawn to      ${process.env.SHOT}`)
    }
    for (const f of faults) console.log(`  FAULT         ${f}`)
    console.log(faults.length === 0 ? '  faults        none' : `  faults        ${faults.length}`)
    failed = faults.length
  } else {
    const base = {
      zoom: 1,
      theme: 'violet',
      paths: 'long',
      update: 'available',
      game: 'set',
      yarg: 'unset',
      scores: 'found',
      armed: ''
    }
    const specs = []
    // Every width in every theme in every update state, with the long paths.
    for (const [w, h] of WIDTHS) {
      for (const theme of THEMES) {
        for (const update of UPDATES) specs.push({ ...base, width: w, height: h, theme, update })
      }
    }
    // The states that change what a row holds, at every width.
    for (const [w, h] of WIDTHS) {
      const at = { ...base, width: w, height: h }
      specs.push({ ...at, paths: 'ordinary' }, { ...at, paths: 'none' })
      specs.push({ ...at, armed: 'remove' }, { ...at, armed: 'clear' })
      specs.push({ ...at, game: 'unset' }, { ...at, game: 'long' }, { ...at, game: 'broken' })
      // The YARG row in its own three, then both rows at their worst together: two long paths,
      // and two stored paths that have both stopped working, each with its line under it.
      specs.push({ ...at, yarg: 'set' }, { ...at, yarg: 'long' }, { ...at, yarg: 'broken' })
      specs.push({ ...at, game: 'long', yarg: 'long' }, { ...at, game: 'broken', yarg: 'broken' })
      specs.push(
        { ...at, scores: 'missing' },
        { ...at, scores: 'empty' },
        { ...at, scores: 'unknown' }
      )
    }
    // The smallest window there is. Main holds the window to 960 by 600 of the renderer's own
    // pixels at every interface size (main/window-appearance.ts), so this is the narrowest and
    // the shortest the view is ever asked to be, and the pane under the title bar is 480 tall.
    specs.push({ ...base, width: 960, height: 600 })
    specs.push({ ...base, width: 960, height: 600, armed: 'remove' })
    // Interface size is the window's zoom. The same smallest window at Large and at Compact,
    // which is 1056 and 864 real pixels across, and the default window at both.
    specs.push({ ...base, width: 1056, height: 660, zoom: 1.1 })
    specs.push({ ...base, width: 1056, height: 660, zoom: 1.1, game: 'long', yarg: 'long' })
    specs.push({ ...base, width: 864, height: 540, zoom: 0.9, game: 'long', yarg: 'long' })
    specs.push({ ...base, width: 1056, height: 660, zoom: 1.1, armed: 'remove' })
    specs.push({ ...base, width: 864, height: 540, zoom: 0.9 })
    specs.push({ ...base, width: 1280, height: 800, zoom: 1.1 })
    specs.push({ ...base, width: 1280, height: 800, zoom: 0.9 })

    for (const spec of specs) {
      const { shape, faults } = await measure(win, { ...spec, settleMs: 250 })
      const longest = shape.paths.reduce((a, p) => (p.chars > a.chars ? p : a), {
        chars: 0,
        lines: 0
      })
      console.log(
        `${specName(spec).padEnd(64)} view ${String(shape.viewWidth).padStart(4)}  list ${shape.stacked ? 'top ' : 'side'}  rows ${String(shape.columnWidth).padStart(3)}  page ${String(shape.pageHeight).padStart(4)}px  words ${String(shape.words).padStart(3)}  longest path ${longest.chars} chars on ${longest.lines}  ${faults.length === 0 ? 'ok' : 'FAULT'}`
      )
      for (const f of faults) console.log(`    FAULT  ${f}`)
      failed += faults.length
    }
    console.log(
      `\n${specs.length} states, ${failed === 0 ? 'no faults' : `${failed} fault${failed === 1 ? '' : 's'}`}`
    )
  }

  app.exit(failed === 0 ? 0 : 1)
})
