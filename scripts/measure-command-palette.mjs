/**
 * Measure the command palette in a real browser engine, without a window.
 *
 *     env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE TMPDIR="$PWD/.build-tmp" \
 *       xvfb-run -a --server-args="-screen 0 1920x1080x24" \
 *       node_modules/electron/dist/electron scripts/measure-command-palette.mjs \
 *       --ozone-platform=x11 --disable-gpu --disable-software-rasterizer
 *
 *     SIZE=960x600 ...            one window instead of the three below
 *     SHOTS=/some/dir ...         also writes a PNG of each state in each theme, for a look
 *
 * The jsdom tests cannot answer any of this. They apply no CSS and compute no layout, so every
 * box is zero pixels, nothing scrolls, nothing ellipsises and a press moves no focus.
 *
 * ## What it builds, and why it is not the app
 *
 * Every other measure script but one loads `out/renderer/index.html`. Nothing mounts the palette
 * yet: it lands before App is wired to it, so the production bundle does not contain it. So this
 * builds a page of its own that mounts the component alone, with the app's tokens and typefaces,
 * inside a REPRODUCTION of the shell: a 212px sidebar, a 50px title bar that is a drag region
 * with the bar's other controls after the field, and a 70px foot.
 *
 * The reproduction is the thing to distrust. The palette places its list by arithmetic on its
 * own box and the window, so it does not depend on the bar around it, but how wide the FIELD is
 * does: that is the bar's flex layout, and the bar here is a copy. The field's box is printed for
 * that reason.
 *
 * It was checked once against the real shell, with the wiring applied to a working tree and not
 * committed. At a 960px window the real field was 279px wide where this copy makes it 319px,
 * because the real bar's two buttons are wider than the copy's; at 1280 and 1920 both were the
 * 560px cap. The list was the same box in both at every width, which is the point of placing it
 * by arithmetic. Run this again against the real shell once App mounts the palette.
 *
 * The keys and the presses are real ones, sent to the page the way the window system sends
 * them, so focus moves and lists scroll because the engine did it and not because a script set
 * a property.
 *
 * ## What it asks
 *
 *   field      The field's box in the bar, and whether its placeholder fits or ellipsises.
 *   fits       The open list's box against the window: inside it on all four sides, under the
 *              field, no wider than it was asked to be.
 *   scrolls    The list is shorter than its content and scrolls inside itself, while the
 *              document does not scroll at all.
 *   in view    After every Down, End and Home, the highlighted row's box is inside the list's.
 *   pointer    A pointer parked over the list does not take the highlight back when the keys
 *              scroll rows under it.
 *   long       Charts with very long titles: every title that does not fit declares an ellipsis
 *              and is clipped, and the list is exactly as wide as it was without them.
 *   focus      Where focus is after typing, after a press on the list, after Escape, after a
 *              press on nothing, after a press on another control and after Tab.
 *
 * What it touches: nothing. The library is a list in the page and the covers are drawn here.
 */

import { app, BrowserWindow, protocol } from 'electron'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { evalIn, exitOnFailure, sleep, waitFor } from './harness-lib.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.join(here, '..')

const SIZES = process.env.SIZE
  ? [process.env.SIZE.split('x').map(Number)]
  : [
      [960, 600],
      [1280, 600],
      [1920, 600]
    ]
const SHOTS = process.env.SHOTS || ''
const THEMES = ['violet', 'midnight', 'light']
const scratch = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'encore-measure-'))

// ── the fixture ────────────────────────────────────────────────────────────────
// A library small enough to read in a screenshot. Five ordinary charts under one artist, so one
// word fills the section, and five whose every field is at the long end of what a real song.ini
// holds, which is where a title stops fitting beside its cover.
// Never all digits: the scheme is a standard one, so the md5 is a host name, and a host made
// only of digits is read as an IPv4 address and rewritten before the handler sees it.
const md5 = (n) => `a${n.toString(16)}`.repeat(16)
const LIBRARY = [
  ['YYZ', 'Rush', 'Harmonix'],
  ['Limelight', 'Rush', 'Neversoft'],
  ['Tom Sawyer', 'Rush', 'Harmonix'],
  ['The Spirit of Radio', 'Rush', 'CSC'],
  ['Red Barchetta', 'Rush', 'SirMonkfish'],
  [
    'Long Division: Six Degrees of Inner Turbulence, Part II. About to Crash (Reprise) [Live at Budokan, Remastered]',
    'Dream Theater featuring an unusually long guest credit that goes on',
    'Custom Songs Central Monthly Pack August 2021'
  ],
  [
    'Long Supercalifragilisticexpialidocious_without_a_single_space_to_break_on_anywhere_in_it',
    'An artist',
    'A charter'
  ],
  [
    'Long title, short credit, to see the two lines ellipsise independently of one another in the row',
    'Yes',
    'x'
  ],
  ['Long', 'A credit line that is far longer than the title above it and has to ellipsise', 'y'],
  [
    'Long The Number of the Beast (Live at Hammersmith Odeon, 1982, 2015 Remaster) [Bonus Track]',
    'Iron Maiden',
    'Somebody'
  ]
].map(([name, artist, charter], i) => ({
  path: `/library/${artist} - ${name}`,
  chartType: i % 2 ? 'sng' : 'folder',
  name,
  artist,
  album: null,
  charter,
  // The fourth has no cover, so the placeholder is in a screenshot beside the real thing.
  albumArtMd5: i === 3 ? null : md5(i + 1)
}))

// ── the page ───────────────────────────────────────────────────────────────────
const entry = path.join(scratch, 'entry.svelte.ts')
fs.writeFileSync(
  entry,
  `import { mount } from 'svelte'
import '@fontsource/archivo/400.css'
import '@fontsource/archivo/500.css'
import '@fontsource/archivo/600.css'
import '@fontsource/archivo/700.css'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/500.css'
import ${JSON.stringify(path.join(repo, 'src/renderer/src/lib/tokens.css'))}
import CommandPalette from ${JSON.stringify(path.join(repo, 'src/renderer/src/lib/components/CommandPalette.svelte'))}

const library = ${JSON.stringify(LIBRARY)}
const words = (s) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)

// What the palette did, for the harness to read back.
const log = { navigate: [], chart: [], chorus: [], theme: [], action: [], windowKeys: [], other: 0, asked: [] }
const conditions = $state({
  canLaunchGame: true,
  gameChosen: true,
  hasLibraryFolder: true,
  scanning: false,
  theme: 'violet'
})

const bar = document.querySelector('.topbar')
const palette = mount(CommandPalette, {
  target: bar,
  anchor: bar.firstChild,
  props: {
    // The catalog's rule, near enough: every typed word starts some word of the row. Answered
    // a few milliseconds late, as a read over IPC is.
    searchLibrary: (text, limit) => {
      log.asked.push(text)
      const typed = words(text)
      const found = library.filter((c) => {
        const hay = words([c.name, c.artist, c.charter].join(' '))
        return typed.every((t) => hay.some((w) => w.startsWith(t)))
      })
      return new Promise((resolve) => setTimeout(() => resolve(found.slice(0, limit)), 8))
    },
    get conditions() {
      return conditions
    },
    actions: {
      launchGame: () => log.action.push('launchGame'),
      surpriseMe: () => log.action.push('surpriseMe'),
      scanLibrary: () => log.action.push('scanLibrary'),
      importCharts: () => log.action.push('importCharts'),
      openLibraryFolder: () => log.action.push('openLibraryFolder'),
      showShortcuts: () => log.action.push('showShortcuts'),
      whatsNew: () => log.action.push('whatsNew'),
      checkUpdates: () => log.action.push('checkUpdates')
    },
    onNavigate: (view) => log.navigate.push(view),
    onSelectChart: (target) => log.chart.push(target.record.path),
    onSearchChorus: (text) => log.chorus.push(text),
    onSetTheme: (theme) => {
      log.theme.push(theme)
      conditions.theme = theme
      document.documentElement.dataset.theme = theme
    }
  }
})

// The two things App does that the palette depends on: Mod+K opens it, and App's own key
// handler is on the window, where a key the palette kept must not arrive.
window.addEventListener('keydown', (event) => {
  log.windowKeys.push(event.key)
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    palette.open()
  }
})
document.querySelector('#other').addEventListener('click', () => log.other++)
window.__log = log
window.__conditions = conditions
`
)

fs.writeFileSync(
  path.join(scratch, 'index.html'),
  `<!doctype html><html><head><meta charset="utf-8"><title>command palette</title>
<style>
  .shell { display: grid; height: 100vh; grid-template-columns: 212px 1fr; grid-template-rows: 50px 1fr 70px; }
  .side { grid-column: 1; grid-row: 1 / 4; border-right: 1px solid var(--hairline); background: var(--ground-2); }
  .topbar { grid-column: 2; grid-row: 1; display: flex; align-items: center; gap: 10px; padding: 0 0 0 14px;
    border-bottom: 1px solid var(--hairline); -webkit-app-region: drag; position: relative; }
  .topbar .glyph-btn { width: 29px; height: 29px; flex-shrink: 0; }
  .topbar .actions { margin-left: auto; display: flex; gap: 8px; padding-right: 8px; -webkit-app-region: no-drag; }
  .topbar .actions span { display: flex; align-items: center; height: 29px; padding: 0 11px; white-space: nowrap;
    border: 1px solid var(--hairline); border-radius: var(--radius-sm); background: var(--surface-1);
    color: var(--text-2); font-size: var(--fs-secondary); }
  .topbar .controls { width: 126px; height: 40px; flex-shrink: 0; }
  .view { grid-column: 2; grid-row: 2; min-width: 0; min-height: 0; padding: 22px; display: flex; flex-direction: column; gap: 12px; align-items: flex-start; }
  .view h1 { font-size: var(--fs-heading); font-weight: 700; }
  .view p { color: var(--text-2); max-width: 60ch; line-height: var(--lh-prose); }
  .foot { grid-column: 2; grid-row: 3; border-top: 1px solid var(--hairline); background: var(--ground-2);
    display: flex; align-items: center; gap: 12px; padding: 0 22px; }
  .foot button { height: 30px; padding: 0 12px; border: 1px solid var(--border-2); border-radius: var(--radius-sm);
    background: var(--surface-1); color: var(--text-1); font: inherit; }
  .foot p { color: var(--text-2); }
</style></head>
<body><div class="shell">
  <div class="side"></div>
  <header class="topbar"><span class="glyph-btn"></span><div class="actions"><span>Launch Clone Hero</span><span>My library</span></div><div class="controls"></div></header>
  <main class="view">
    <h1>A view</h1>
    <p>The list opens over this. The controls the harness presses are in the foot, which the list never reaches, so a press meant for one of them cannot land on a row instead.</p>
  </main>
  <div class="foot">
    <button id="opener">Where focus was</button>
    <button id="other">Another control</button>
    <p id="plain">Text that is not a control</p>
  </div>
</div>
<script type="module" src="/entry.svelte.ts"></script></body></html>`
)

fs.writeFileSync(
  path.join(scratch, 'vite.config.mjs'),
  `import { svelte } from ${JSON.stringify(path.join(repo, 'node_modules/@sveltejs/vite-plugin-svelte/src/index.js'))}
export default {
  root: ${JSON.stringify(scratch)},
  // Relative asset URLs: the page is loaded over file://, where Vite's default absolute
  // /assets/... resolves to the filesystem root and the bundle silently never loads.
  base: './',
  plugins: [svelte()],
  define: { __APP_VERSION__: '"0.0.0-measure"' },
  build: { outDir: ${JSON.stringify(path.join(scratch, 'dist'))}, emptyOutDir: true }
}`
)

// Built in a child process, for the reason measure-metadata-editor.mjs gives: Vite does not
// belong in Electron's main process, and ELECTRON_RUN_AS_NODE runs this binary as plain Node.
const build = spawnSync(
  process.execPath,
  [
    path.join(repo, 'node_modules/vite/bin/vite.js'),
    'build',
    '--config',
    path.join(scratch, 'vite.config.mjs')
  ],
  { cwd: repo, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8' }
)
if (build.status !== 0) {
  console.error(build.stdout)
  console.error(build.stderr)
  process.exit(1)
}

app.setPath('userData', path.join(scratch, 'userdata'))
app.commandLine.appendSwitch('disable-gpu')

// The app's own cover scheme, answered here with a flat swatch per chart so a row has a cover
// to lay out beside. Registered before ready, as the app does it, or the md5 never reaches the
// host component.
protocol.registerSchemesAsPrivileged([
  { scheme: 'encore-art', privileges: { standard: true, secure: true, supportFetchAPI: true } }
])
const SWATCHES = ['#c9a227', '#e11d48', '#7c3aed', '#f97316', '#10b981', '#0ea5e9', '#db2777']

// One window is destroyed before the next is made, and an app with no window quits unless
// something is listening for that.
app.on('window-all-closed', () => {})

exitOnFailure('measure-command-palette')

const SHAPE = `(() => {
  const box = (el) => {
    if (!el) return null
    const b = el.getBoundingClientRect()
    return { left: Math.round(b.left), top: Math.round(b.top), right: Math.round(b.right), bottom: Math.round(b.bottom), width: Math.round(b.width), height: Math.round(b.height) }
  }
  const root = document.querySelector('.palette')
  const input = root.querySelector('input')
  const popup = root.querySelector('.popup')
  const list = root.querySelector('.list')
  const options = [...root.querySelectorAll('[role=option]')]
  const active = root.querySelector('[role=option][aria-selected=true]')

  const pen = document.createElement('canvas').getContext('2d')
  const style = getComputedStyle(input)
  pen.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily
  const placeholderNeeds = Math.round(pen.measureText(input.placeholder).width)

  const titles = options.map((option) => {
    const el = option.querySelector('.title')
    const sub = option.querySelector('.sub')
    const clip = (node) => node ? { declared: getComputedStyle(node).textOverflow, over: node.scrollWidth - node.clientWidth } : null
    return { says: el.textContent.trim().slice(0, 28), row: box(option), title: clip(el), sub: clip(sub) }
  })
  const focused = document.activeElement
  return {
    win: { width: innerWidth, height: innerHeight },
    field: box(root.querySelector('.field')),
    inputWidth: input.clientWidth,
    placeholderNeeds,
    value: input.value,
    expanded: input.getAttribute('aria-expanded'),
    popup: box(popup),
    popupMax: popup ? Math.round(parseFloat(popup.style.maxHeight)) : null,
    list: box(list),
    listScroll: list ? { top: Math.round(list.scrollTop), height: list.scrollHeight, client: list.clientHeight, sideways: list.scrollWidth - list.clientWidth } : null,
    rows: options.length,
    groups: [...root.querySelectorAll('.group-label')].map((g) => g.textContent.trim()),
    activeIndex: options.indexOf(active),
    active: box(active),
    activeSays: active ? active.querySelector('.title').textContent.trim() : null,
    pointsAt: input.getAttribute('aria-activedescendant') === (active ? active.id : null),
    titles,
    covers: root.querySelectorAll('img.cover').length,
    brokenCovers: [...root.querySelectorAll('img.cover')].filter((i) => i.complete && i.naturalWidth === 0).length,
    focus: focused === input ? 'field' : focused === document.body ? 'nothing' : (focused && focused.id) || (focused && focused.tagName),
    docScroll: { x: document.documentElement.scrollWidth - innerWidth, y: document.documentElement.scrollHeight - innerHeight }
  }
})()`

let failures = 0
/** One line per claim, with the number it rests on, and a count of the ones that did not hold. */
function check(ok, said) {
  if (!ok) failures++
  console.log(`    ${ok ? 'ok  ' : 'FAIL'}  ${said}`)
}

async function measure([width, height], shotsFor) {
  const win = new BrowserWindow({
    width,
    height,
    show: false,
    useContentSize: true,
    webPreferences: {
      contextIsolation: false,
      sandbox: false,
      backgroundThrottling: false,
      offscreen: true
    }
  })
  win.webContents.setFrameRate(30)
  win.webContents.on('console-message', (_e, _level, message) =>
    console.error(`  page: ${message}`)
  )
  win.webContents.on('did-fail-load', (_e, code, description) =>
    console.error(`  page failed to load: ${code} ${description}`)
  )
  await win.loadFile(path.join(scratch, 'dist', 'index.html'))
  await waitFor(
    win,
    `document.querySelector('.palette input') && document.fonts.status === 'loaded'`,
    {
      what: 'the palette field, with its typefaces loaded'
    }
  )
  // An offscreen page is not the focused page of anything, and a page that is not focused moves
  // `activeElement` without firing one focus or blur event: measured here, `document.hasFocus()`
  // is false and a listener for `focus` on the document hears nothing through the whole run. The
  // palette learns where focus came from, and that Tab took it away, from those events, so
  // without this the run measures a palette no user has. The debugger's focus emulation is the
  // engine's own switch for it.
  win.webContents.debugger.attach('1.3')
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', {
    enabled: true
  })
  win.webContents.focus()
  if (!(await evalIn(win, `document.hasFocus()`))) {
    throw new Error('the page does not count as focused, so no focus event will fire in it')
  }

  const send = (event) => win.webContents.sendInputEvent(event)
  const key = async (keyCode, modifiers = []) => {
    send({ type: 'keyDown', keyCode, modifiers })
    send({ type: 'keyUp', keyCode, modifiers })
    await sleep(60)
  }
  const type = async (text) => {
    for (const ch of text) {
      send({ type: 'keyDown', keyCode: ch })
      send({ type: 'char', keyCode: ch })
      send({ type: 'keyUp', keyCode: ch })
    }
    // The debounce, the read, and a frame to draw it in.
    await sleep(420)
  }
  const pressAt = async (x, y, expecting) => {
    // What is really under the point, asked of the engine. A press that lands on the list when
    // it was meant for something behind it measures the wrong thing and passes anyway.
    const under = await evalIn(
      win,
      `(() => { const el = document.elementFromPoint(${x}, ${y}); return el ? (el.closest(${JSON.stringify(expecting)}) ? 'yes' : el.tagName + '.' + el.className) : 'nothing' })()`
    )
    if (under !== 'yes')
      throw new Error(`a press at ${x},${y} was meant for ${expecting} and would land on ${under}`)
    send({ type: 'mouseMove', x, y })
    send({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
    send({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
    await sleep(120)
  }
  const shape = () => evalIn(win, SHAPE)
  const centre = async (selector) =>
    evalIn(
      win,
      `(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) } })()`
    )
  const open = async () => {
    await key('K', ['control'])
    await waitFor(win, `document.querySelector('.palette .popup')`, {
      what: 'the list, after Ctrl+K',
      timeoutMs: 5000,
      context: `'keys the window saw: ' + window.__log.windowKeys.join(' ')`
    })
  }
  const closed = () =>
    waitFor(win, `!document.querySelector('.palette .popup')`, {
      what: 'the list to close',
      timeoutMs: 5000
    })
  const focusOpener = () => evalIn(win, `document.querySelector('#opener').focus(), 1`)
  const inside = (inner, outer) =>
    inner.left >= outer.left &&
    inner.right <= outer.right &&
    inner.top >= outer.top &&
    inner.bottom <= outer.bottom

  console.log(`\nwindow ${width}x${height}`)

  // ── closed ──
  await focusOpener()
  const shut = await shape()
  console.log(
    `  field       ${shut.field.width}x${shut.field.height} at x ${shut.field.left} to ${shut.field.right}, y ${shut.field.top} to ${shut.field.bottom}`
  )
  console.log(
    `  placeholder needs ${shut.placeholderNeeds}px, the input has ${shut.inputWidth}px: ${
      shut.placeholderNeeds <= shut.inputWidth ? 'fits' : 'ELLIPSISES'
    }`
  )
  check(
    shut.field.height === 34 && shut.field.top >= 0 && shut.field.bottom <= 50,
    `the field is 34px tall inside the 50px bar (y ${shut.field.top} to ${shut.field.bottom})`
  )
  check(shut.expanded === 'false' && shut.popup === null, 'closed: no list in the document')

  // ── empty, opened by the key ──
  await open()
  const empty = await shape()
  console.log(
    `  list        ${empty.popup.width}x${empty.popup.height} at x ${empty.popup.left} to ${empty.popup.right}, y ${empty.popup.top} to ${empty.popup.bottom}, asked to be at most ${empty.popupMax} tall`
  )
  console.log(`  rows        ${empty.rows} under ${empty.groups.join(', ')}`)
  check(
    inside(empty.popup, { left: 0, top: 0, right: empty.win.width, bottom: empty.win.height }),
    `the list is inside the window on all four sides (right edge ${empty.popup.right} of ${empty.win.width}, bottom ${empty.popup.bottom} of ${empty.win.height})`
  )
  check(
    empty.popup.top >= empty.field.bottom,
    `the list starts under the field (${empty.popup.top} after ${empty.field.bottom})`
  )
  check(
    empty.popup.height <= empty.popupMax,
    `the list is no taller than it was allowed (${empty.popup.height} of ${empty.popupMax})`
  )
  check(
    empty.listScroll.height > empty.listScroll.client,
    `the rows scroll inside the list (${empty.listScroll.height}px of rows in ${empty.listScroll.client}px)`
  )
  check(
    empty.listScroll.sideways === 0,
    `the list does not scroll sideways (${empty.listScroll.sideways}px)`
  )
  check(
    empty.docScroll.x <= 0 && empty.docScroll.y <= 0,
    `the document does not scroll (${empty.docScroll.x}px across, ${empty.docScroll.y}px down)`
  )
  check(
    empty.activeIndex === 0 && empty.pointsAt,
    `the first row is highlighted unasked and is what the field points at ("${empty.activeSays}")`
  )
  check(empty.focus === 'field', `focus is in the field (${empty.focus})`)
  if (shotsFor) await shotsFor(win, 'empty')

  // ── the keys ──
  let worst = null
  let moved = 0
  for (let i = 1; i <= empty.rows - 1; i++) {
    await key('Down')
    const now = await shape()
    if (now.activeIndex === i) moved++
    if (!inside(now.active, now.list)) worst = { i, active: now.active, list: now.list }
  }
  check(moved === empty.rows - 1, `Down moved one row a press, ${moved} of ${empty.rows - 1} times`)
  check(
    worst === null,
    worst === null
      ? 'the highlighted row was inside the list after every Down'
      : `row ${worst.i} was outside the list: y ${worst.active.top} to ${worst.active.bottom} in ${worst.list.top} to ${worst.list.bottom}`
  )
  const bottom = await shape()
  check(
    bottom.listScroll.top > 0,
    `the list scrolled to keep up (scrollTop ${bottom.listScroll.top})`
  )
  await key('Down')
  const wrapped = await shape()
  check(
    wrapped.activeIndex === 0 && wrapped.listScroll.top === 0,
    `Down from the last row wraps to the first and scrolls back to the top (row ${wrapped.activeIndex}, scrollTop ${wrapped.listScroll.top})`
  )
  await key('End')
  const end = await shape()
  check(
    end.activeIndex === end.rows - 1 && inside(end.active, end.list),
    `End highlights the last row, in view (row ${end.activeIndex}, y ${end.active.top} to ${end.active.bottom} in ${end.list.top} to ${end.list.bottom})`
  )
  await key('Home')
  const home = await shape()
  check(
    home.activeIndex === 0 && home.listScroll.top === 0,
    `Home highlights the first row and shows its heading (scrollTop ${home.listScroll.top})`
  )
  check(home.focus === 'field', `focus never left the field while arrowing (${home.focus})`)

  // ── a parked pointer ──
  // Onto the fourth row, which takes the highlight. Then the keys scroll the rows under it.
  const fourth = home.titles[3].row
  const parked = { x: fourth.left + 60, y: Math.round((fourth.top + fourth.bottom) / 2) }
  send({ type: 'mouseMove', x: parked.x - 3, y: parked.y })
  send({ type: 'mouseMove', x: parked.x, y: parked.y })
  await sleep(120)
  const hovered = await shape()
  check(
    hovered.activeIndex === 3,
    `a pointer moved onto the fourth row highlights it (row ${hovered.activeIndex})`
  )
  for (let i = 0; i < 9; i++) await key('Down')
  const after = await shape()
  check(
    after.listScroll.top > 0,
    `nine Downs from there scrolled the rows under the pointer (scrollTop ${after.listScroll.top})`
  )
  check(
    after.activeIndex === 12,
    `and the highlight is nine rows on, not back under the pointer (row ${after.activeIndex})`
  )
  send({ type: 'mouseMove', x: 5, y: height - 5 })
  await key('Home')

  // ── typing ──
  await type('rush')
  const rush = await shape()
  console.log(
    `  "rush"      ${rush.rows} rows under ${rush.groups.join(', ')}; ${rush.covers} covers, ${rush.brokenCovers} that did not load`
  )
  check(
    rush.value === 'rush' && rush.focus === 'field',
    `typing went into the field and focus stayed there ("${rush.value}", ${rush.focus})`
  )
  check(
    rush.groups.join(', ') === 'In your library, Chorus Encore',
    `the library is listed first and the Chorus row after it (${rush.groups.join(', ')})`
  )
  check(
    rush.rows === 6 && rush.activeIndex === 0,
    `five charts and the Chorus row, the first chart highlighted (${rush.rows} rows, row ${rush.activeIndex})`
  )
  check(
    rush.covers === 4 && rush.brokenCovers === 0,
    `four covers drawn and one placeholder (${rush.covers} drawn, ${rush.brokenCovers} broken)`
  )
  const asked = await evalIn(win, `window.__log.asked.slice()`)
  check(
    asked.length === 1 && asked[0] === 'rush',
    `four keystrokes were one library read, for the whole word (${JSON.stringify(asked)})`
  )
  if (shotsFor) await shotsFor(win, 'typed')

  // A press on the list that is not on a row: its padding, in the corner.
  await pressAt(rush.list.left + 2, rush.list.top + 2, '.palette .list')
  const pressed = await shape()
  check(
    pressed.focus === 'field' && pressed.popup !== null,
    `a press on the list's own padding leaves focus in the field and the list open (${pressed.focus})`
  )

  // ── long titles ──
  await key('A', ['control'])
  await type('long')
  const long = await shape()
  const charts = long.titles.slice(0, 5)
  console.log(`  "long"      ${long.rows} rows; list ${long.popup.width}px wide`)
  for (const t of charts) {
    console.log(
      `                "${t.says}" title ${t.title.over > 0 ? `clipped by ${t.title.over}px` : 'fits'}, credit ${t.sub ? (t.sub.over > 0 ? `clipped by ${t.sub.over}px` : 'fits') : 'none'}`
    )
  }
  check(
    charts.length === 5 && charts.filter((t) => t.title.over > 0).length === 4,
    `four of the five titles are too long for the row and one fits (${charts.filter((t) => t.title.over > 0).length} clipped)`
  )
  check(
    charts.every(
      (t) => t.title.declared === 'ellipsis' && (!t.sub || t.sub.declared === 'ellipsis')
    ),
    'every title and credit declares an ellipsis'
  )
  check(
    long.popup.width === empty.popup.width,
    `the list is as wide as it was with short rows (${long.popup.width} against ${empty.popup.width})`
  )
  check(
    long.listScroll.sideways === 0,
    `and does not scroll sideways (${long.listScroll.sideways}px)`
  )
  check(
    charts.every((t) => t.row.left >= long.list.left && t.row.right <= long.list.right),
    `every row ends inside the list (rows to x ${Math.max(...charts.map((t) => t.row.right))}, list to ${long.list.right})`
  )
  check(
    inside(long.popup, { left: 0, top: 0, right: long.win.width, bottom: long.win.height }),
    'still inside the window'
  )
  if (shotsFor) await shotsFor(win, 'long')

  // ── Escape ──
  const keysBefore = await evalIn(win, `window.__log.windowKeys.length`)
  await key('Escape')
  await closed()
  const escaped = await shape()
  const sawEscape = await evalIn(
    win,
    `window.__log.windowKeys.slice(${keysBefore}).includes('Escape')`
  )
  check(
    escaped.focus === 'opener',
    `Escape closed the list and focus is back where it was (${escaped.focus})`
  )
  check(escaped.value === '', `the field is empty again ("${escaped.value}")`)
  check(
    !sawEscape,
    'that Escape did not reach the window, where App would have closed something else'
  )

  // ── a press on nothing ──
  await open()
  await type('ru')
  const plain = await centre('#plain')
  await pressAt(plain.x, plain.y, '#plain')
  await closed()
  await sleep(120)
  const outside = await shape()
  check(
    outside.focus === 'opener',
    `a press on text that is not a control closed the list and focus is back where it was (${outside.focus})`
  )

  // ── a press on another control ──
  await open()
  const other = await centre('#other')
  await pressAt(other.x, other.y, '#other')
  await closed()
  await sleep(120)
  const elsewhere = await shape()
  const clicks = await evalIn(win, `window.__log.other`)
  check(
    elsewhere.focus === 'other',
    `a press on another control closed the list and left focus on that control (${elsewhere.focus})`
  )
  check(clicks === 1, `and the control got its click: nothing was swallowed (${clicks})`)

  // ── Tab ──
  // Opened from the second control, so going back and moving on are different places: the
  // control after the field in the document is the first one.
  await evalIn(win, `document.querySelector('#other').focus(), 1`)
  await open()
  await key('Tab')
  await closed()
  const tabbed = await shape()
  check(
    tabbed.focus === 'opener',
    `Tab closed the list and moved on to the next control, not back to where focus was (${tabbed.focus})`
  )

  // ── opened by a press, and a row chosen ──
  await focusOpener()
  const fieldAt = await centre('.palette .field')
  await pressAt(fieldAt.x, fieldAt.y, '.palette .field')
  const byPress = await shape()
  check(
    byPress.popup !== null && byPress.focus === 'field',
    `a press on the field opens the list with focus in the field (${byPress.focus})`
  )
  await type('rush')
  await key('Down')
  await key('Enter')
  await closed()
  const chosen = await evalIn(win, `window.__log.chart.slice()`)
  const done = await shape()
  check(
    chosen.length === 1 && chosen[0] === '/library/Rush - Limelight',
    `Down then Enter chose the second chart (${JSON.stringify(chosen)})`
  )
  check(
    done.focus === 'opener' && done.value === '',
    `and focus went back with the field emptied (${done.focus}, "${done.value}")`
  )

  // ── a command that cannot run ──
  await evalIn(win, `window.__conditions.gameChosen = false, 1`)
  await open()
  await type('launch')
  const blocked = await shape()
  const reason = await evalIn(
    win,
    `document.querySelector('.palette .row.blocked .sub')?.textContent.trim() ?? ''`
  )
  check(
    blocked.activeSays === 'Launch Clone Hero' && reason !== '',
    `Launch with no game chosen is the first row and says why ("${reason}")`
  )
  if (shotsFor) await shotsFor(win, 'blocked')
  await key('Enter')
  await closed()
  const went = await evalIn(
    win,
    `({ navigate: window.__log.navigate.slice(), action: window.__log.action.slice() })`
  )
  check(
    went.navigate.join() === 'settings' && went.action.length === 0,
    `Enter on it went to Settings and launched nothing (${JSON.stringify(went)})`
  )
  await evalIn(win, `window.__conditions.gameChosen = true, 1`)

  win.destroy()
}

/** Writes a PNG of the window as it stands, once per theme, with the theme on the root. */
const shooter = (width, height) => async (win, state) => {
  fs.mkdirSync(SHOTS, { recursive: true })
  const before = await evalIn(win, `document.documentElement.dataset.theme || 'violet'`)
  for (const theme of THEMES) {
    await evalIn(win, `document.documentElement.dataset.theme = ${JSON.stringify(theme)}, 1`)
    await sleep(350)
    const image = await win.webContents.capturePage()
    fs.writeFileSync(path.join(SHOTS, `${width}x${height}-${state}-${theme}.png`), image.toPNG())
  }
  await evalIn(win, `document.documentElement.dataset.theme = ${JSON.stringify(before)}, 1`)
  await sleep(120)
}

app
  .whenReady()
  .then(async () => {
    protocol.handle('encore-art', (request) => {
      const n = parseInt(new URL(request.url).hostname.slice(1, 2), 16) || 0
      const fill = SWATCHES[n % SWATCHES.length]
      return new Response(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${fill}"/><path d="M64 0v64H0z" fill="#000" opacity=".45"/></svg>`,
        { headers: { 'content-type': 'image/svg+xml' } }
      )
    })
    for (const size of SIZES) {
      await measure(size, SHOTS === '' ? null : shooter(size[0], size[1]))
    }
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
