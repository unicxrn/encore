/**
 * Measure the surfaces a view does not own, in a real browser engine, without a window: the
 * first-run screen, the welcome tour, the release notes, the shortcut sheet and the downloads
 * panel.
 *
 *     npm run build
 *     env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE TMPDIR="$PWD/.build-tmp" \
 *       xvfb-run -a --server-args="-screen 0 1920x1080x24" \
 *       node_modules/electron/dist/electron scripts/measure-first-run.mjs \
 *       --ozone-platform=x11 --disable-gpu --disable-software-rasterizer
 *
 *     SIZE=960x600 ...     one window instead of the three below
 *     SHOTS=/some/dir ...  also writes a PNG of each state in each theme, for a look
 *
 * jsdom applies no CSS and computes no layout, so its tests can say what these surfaces say and
 * nothing about where they are. Four of the five are drawn over the window rather than in a
 * view, which makes "is it inside the window" the question that matters most and the one a
 * component test is least able to ask.
 *
 * ## What it asks, at each window
 *
 *   welcome    The first-run card is inside its pane and centred in it, its two buttons are the
 *              28px ones the views use, and a folder that would not save says so inside the
 *              card.
 *   tour       All seven screens, with and without the button that opens the view a screen
 *              describes: the card is the same box on every one of them, so Next never moves
 *              under the pointer, no body runs past two lines, and on the last screen the note
 *              about shortcuts ends short of the buttons.
 *   notes      The release notes keep their heading and Done inside the window however long the
 *              changelog is, and only the list between them scrolls.
 *   sheet      Every binding in the table is a row, the row for the command palette says what
 *              the palette calls itself, and the card is inside the window. At the 600px
 *              minimum it is taller than the window allows and scrolls within itself, which is
 *              printed and is not a failure.
 *   downloads  The panel is inside the window and 10px clear of the bar it hangs from, its
 *              close button is at the far edge with and without Clear finished beside it, and
 *              a folder name too long for a row ellipsises.
 *   sideways   Nothing above makes the document or its own box wider than it is.
 *
 * What it touches: nothing. The preload answers every call from memory, and the one request the
 * renderer makes on its own, Home's to Chorus Encore, is answered there too.
 */
import { app, BrowserWindow } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buttonLabelled,
  buttonNamed,
  clickButton,
  evalIn,
  exitOnFailure,
  sleep,
  waitFor
} from './harness-lib.mjs'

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

// The running version, so the release notes open only in the scenario that asks for them. A
// stub with any other version here opens them over every page, and a harness that screenshots
// then photographs a dialog.
const { version } = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'))

const LIBRARY = [{ path: '/library', isDefault: true }]
const FOUND = [{ path: '/home/someone/.clonehero/Songs', chartCount: 207, countCapped: false }]

/** One item in each state the queue can report, one of them with a name no row can hold. */
const QUEUE = [
  ['queued', null, null],
  ['running', 42, null],
  ['done', null, null],
  ['canceled', null, null],
  ['error', null, 'ENOSPC: no space left on device, write']
].map(([status, percent, message], i) => ({
  md5: `${i}`.repeat(32),
  url: `https://example.invalid/${status}`,
  folderName:
    i === 1
      ? 'An Artist With A Reasonably Long Name - A Song Title That Keeps Going (SomeCharter)'
      : `Artist ${i} - Song ${i} (Charter)`,
  status,
  percent,
  message,
  finalPath: null
}))

/**
 * What each scenario's main process would say. `saveFails` makes the one write Welcome performs
 * reject, which is the only way to put its error line on screen.
 */
const SCENARIOS = {
  'welcome-found': { folders: [], detect: FOUND },
  'welcome-none': { folders: [], detect: [], saveFails: true },
  'tour-first': { folders: [], detect: FOUND, tourSeen: false },
  'tour-doors': { folders: LIBRARY, tourSeen: false },
  notes: { folders: LIBRARY, lastSeen: '0.3.0' },
  sheet: { folders: LIBRARY },
  'downloads-empty': { folders: LIBRARY },
  'downloads-queue': { folders: LIBRARY, queue: QUEUE }
}

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'encore-measure-'))

function preloadFor(name) {
  const s = SCENARIOS[name]
  const file = path.join(scratch, `preload-${name}.cjs`)
  fs.writeFileSync(
    file,
    `const settings = {
  libraryFolders: ${JSON.stringify(s.folders)},
  waitingArtists: [],
  downloadFormat: 'sng',
  downloadConcurrency: 3,
  downloadVideos: false,
  chartFolderName: '{artist} - {name} ({charter})',
  previewVolume: 50,
  tourSeen: ${s.tourSeen === false ? 'false' : 'true'},
  lastSeenVersion: ${JSON.stringify(s.lastSeen ?? version)}
}
const answers = {
  settingsGet: () => settings,
  settingsSet: (next) => {
    if (${s.saveFails ? 'true' : 'false'}) throw new Error("EACCES: permission denied, open '/home/someone/.config/encore/settings.json'")
    return next
  },
  pickFolder: () => '/somewhere/Songs',
  libraryDetect: () => ${JSON.stringify(s.detect ?? [])},
  catalogQuery: () => [],
  catalogCount: () => 0,
  catalogFacets: () => ({ artists: [], genres: [], charters: [], years: [] }),
  playSummaries: () => [],
  playLifetime: () => ({ available: false, reason: 'noFile', entries: [] }),
  existsByMeta: (keys) => (Array.isArray(keys) ? keys.map(() => false) : []),
  ownsSongs: (keys) => (Array.isArray(keys) ? keys.map(() => false) : []),
  downloadList: () => ${JSON.stringify(s.queue ?? [])},
  favouritesList: () => [],
  setlistsList: () => [],
  playStatus: () => ({ available: false, reason: 'noFile', path: null, playCount: 0 }),
  appUpdateStatus: () => ({ state: 'idle' }),
  updatesCheck: () => ({ verdicts: [] })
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
      return (...args) => {
        try {
          return Promise.resolve(answers[key] ? answers[key](...args) : undefined)
        } catch (err) {
          return Promise.reject(err)
        }
      }
    }
  }
)
`
  )
  return file
}

app.setPath('userData', path.join(scratch, 'userdata'))
app.commandLine.appendSwitch('disable-gpu')

// One window is destroyed before the next is made, and an app with no window quits unless
// something is listening for that.
app.on('window-all-closed', () => {})

exitOnFailure('measure-first-run')

let failures = 0
const check = (ok, said) => {
  if (!ok) failures++
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${said}`)
}

/** Helpers every probe below is written with, defined once in the page. */
const LIB = `
  const round = (n) => Math.round(n * 10) / 10
  const box = (el) => {
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { left: round(r.left), top: round(r.top), right: round(r.right), bottom: round(r.bottom), width: round(r.width), height: round(r.height) }
  }
  const spills = (root) => [...root.querySelectorAll('*')].filter((el) => {
    const cs = getComputedStyle(el)
    if (cs.overflowX === 'hidden' || cs.overflowX === 'auto' || cs.textOverflow === 'ellipsis') return false
    // A close button is pulled out by its glyph's inset so the glyph ends on the content edge,
    // which overhangs its row by design and stays inside the card's padding.
    if (el.closest('.icon-btn') || el.querySelector(':scope > .icon-btn')) return false
    return el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0
  }).map((el) => el.className || el.tagName)
  const buttons = (root) => [...root.querySelectorAll('button.btn')].map((b) => ({ says: b.textContent.trim(), height: round(b.getBoundingClientRect().height) }))
  const win = { width: window.innerWidth, height: window.innerHeight }
  const doc = document.documentElement.scrollWidth - document.documentElement.clientWidth
`

async function open(name, [width, height]) {
  const win = new BrowserWindow({
    width,
    height,
    show: false,
    webPreferences: {
      preload: preloadFor(name),
      contextIsolation: false,
      sandbox: false,
      backgroundThrottling: false,
      offscreen: true
    }
  })
  win.webContents.setFrameRate(30)
  await win.loadFile(path.join(here, '..', 'out', 'renderer', 'index.html'))
  await waitFor(win, `document.querySelector('nav.sidebar .item')`, { what: 'the sidebar' })
  await sleep(500)
  return win
}

/** Writes a PNG of the window as it stands, once per theme, with the theme on the root. */
async function shoot(win, width, state) {
  if (SHOTS === '') return
  fs.mkdirSync(SHOTS, { recursive: true })
  for (const theme of THEMES) {
    await evalIn(win, `document.documentElement.dataset.theme = ${JSON.stringify(theme)}, 1`)
    await sleep(300)
    const image = await win.webContents.capturePage()
    fs.writeFileSync(path.join(SHOTS, `firstrun-${state}-${width}-${theme}.png`), image.toPNG())
  }
  await evalIn(win, `document.documentElement.dataset.theme = 'violet', 1`)
  await sleep(100)
}

const inside = (b, w, h, pad = 0) =>
  b !== null && b.left >= pad && b.top >= pad && b.right <= w - pad && b.bottom <= h - pad

const allAt28 = (list) => list.length > 0 && list.every((b) => b.height === 28)
const said = (list) => list.map((b) => `${b.says} ${b.height}px`).join(', ')

async function welcome(size) {
  const [width, height] = size
  for (const name of ['welcome-found', 'welcome-none']) {
    const win = await open(name, size)
    await waitFor(win, `document.querySelector('.welcome .offer')`, {
      what: 'the first-run card, once the folder probe has answered'
    })
    if (name === 'welcome-none') {
      await clickButton(win, 'Choose a folder')
      await waitFor(win, `document.querySelector('.welcome .err')`, {
        what: 'the line saying the folder could not be saved'
      })
    }
    await sleep(200)
    const s = await evalIn(
      win,
      `(() => { ${LIB}
        const root = document.querySelector('.welcome')
        const err = root.querySelector('.err')
        return {
          view: box(document.querySelector('main.view')),
          card: box(root.querySelector('.card')),
          offer: box(root.querySelector('.offer')),
          title: root.querySelector('h1').textContent.trim(),
          heading: root.querySelector('h2').textContent.trim(),
          buttons: buttons(root),
          err: err ? { box: box(err), rule: getComputedStyle(err).borderLeftWidth, text: err.textContent.trim() } : null,
          spilled: spills(root),
          dialog: document.querySelector('[role=dialog]') !== null,
          doc
        }
      })()`
    )
    console.log(`\n${name}  ${width}x${height}`)
    check(!s.dialog, 'no dialog is open over the first-run screen')
    const offCentre = Math.abs((s.card.left + s.card.right) / 2 - (s.view.left + s.view.right) / 2)
    check(
      s.card.left >= s.view.left && s.card.right <= s.view.right && offCentre <= 8,
      `the card is ${s.card.width}px wide, inside its ${s.view.width}px pane and ${offCentre}px off its centre`
    )
    check(
      s.card.top >= s.view.top && s.card.bottom <= s.view.bottom,
      `and ${s.card.height}px tall, inside the pane's ${s.view.height}px`
    )
    check(allAt28(s.buttons), `its buttons are the views' 28px ones (${said(s.buttons)})`)
    check(
      s.heading === s.heading[0] + s.heading.slice(1).toLowerCase(),
      `the card is headed in sentence case ("${s.heading}")`
    )
    if (name === 'welcome-none') {
      check(
        s.err !== null &&
          s.err.rule === '2px' &&
          s.err.box.left >= s.offer.left &&
          s.err.box.right <= s.offer.right,
        `a folder that would not save says so inside the card, behind a ${s.err?.rule} rule (${s.err?.box.height}px of text)`
      )
    }
    check(s.spilled.length === 0, `nothing spills (${s.spilled.join(', ') || 'none'})`)
    check(s.doc <= 0, `no sideways scroll (document ${s.doc}px)`)
    await shoot(win, width, name)
    win.destroy()
  }
}

const TOUR = `(() => { ${LIB}
  const card = document.querySelector('.tour .card')
  const body = card.querySelector('.body')
  const note = card.querySelector('.note')
  const actions = card.querySelector('.actions')
  return {
    card: box(card),
    title: card.querySelector('.title').textContent.trim(),
    count: card.querySelector('.count').textContent.trim(),
    lines: Math.round(body.getBoundingClientRect().height / parseFloat(getComputedStyle(body).lineHeight)),
    foot: box(card.querySelector('.foot')),
    buttons: buttons(card),
    noteGap: note ? round(actions.getBoundingClientRect().left - note.getBoundingClientRect().right) : null,
    scrolls: card.scrollHeight - card.clientHeight,
    spilled: spills(card),
    win, doc
  }
})()`

async function tour(size) {
  const [width, height] = size
  for (const name of ['tour-first', 'tour-doors']) {
    const win = await open(name, size)
    await waitFor(win, `document.querySelector('.tour .card')`, { what: 'the welcome tour' })
    await sleep(300)
    const screens = []
    for (;;) {
      const s = await evalIn(win, TOUR)
      screens.push(s)
      if (screens.length === 1) await shoot(win, width, `${name}-1`)
      if (screens.length === 4) await shoot(win, width, `${name}-4`)
      if (!(await evalIn(win, `!!(${buttonNamed('Next')})`))) break
      await evalIn(win, `${buttonNamed('Next')}.click(), 1`)
      await sleep(250)
    }
    await shoot(win, width, `${name}-${screens.length}`)
    const first = screens[0]
    const last = screens[screens.length - 1]
    console.log(`\n${name}  ${width}x${height}`)
    check(screens.length === 7, `seven screens (${screens.map((s) => s.title).join(', ')})`)
    check(
      inside(first.card, width, height, 24),
      `the card is ${first.card.width} by ${first.card.height}px, 24px or more inside the window`
    )
    const moved = screens.filter(
      (s) =>
        s.card.width !== first.card.width ||
        s.card.height !== first.card.height ||
        s.card.top !== first.card.top ||
        s.foot.top !== first.foot.top
    )
    check(
      moved.length === 0,
      `and the same box on every screen, with its footer at y=${first.foot.top} (${
        moved.map((s) => `${s.title} ${s.card.height}px`).join(', ') || 'none differ'
      })`
    )
    check(
      screens.every((s) => s.lines <= 2),
      `no body runs past two lines (${screens.map((s) => s.lines).join(', ')})`
    )
    check(
      screens.every((s) => allAt28(s.buttons)),
      `every button is 28px (${said(last.buttons)} on the last)`
    )
    check(
      last.noteGap !== null && last.noteGap >= 12,
      `the note about shortcuts ends ${last.noteGap}px short of the buttons`
    )
    check(
      screens.every((s) => s.count === s.count.toLowerCase()),
      `the count is written as it is read ("${first.count}")`
    )
    check(
      screens.every((s) => s.scrolls <= 0 && s.spilled.length === 0 && s.doc <= 0),
      'nothing scrolls inside the card, spills or widens the document'
    )
    win.destroy()
  }
}

async function notes(size) {
  const [width, height] = size
  const win = await open('notes', size)
  await waitFor(win, `document.querySelector('.whats-new .card')`, { what: 'the release notes' })
  await sleep(300)
  const s = await evalIn(
    win,
    `(() => { ${LIB}
      const card = document.querySelector('.whats-new .card')
      const scroll = card.querySelector('.scroll')
      return {
        card: box(card),
        head: box(card.querySelector('.head')),
        done: box(card.querySelector('.foot .btn')),
        list: scroll.scrollHeight - scroll.clientHeight,
        cardScroll: card.scrollHeight - card.clientHeight,
        sideways: scroll.scrollWidth - scroll.clientWidth,
        heads: [...card.querySelectorAll('h4.section')].map((h) => h.textContent.trim()),
        transform: card.querySelector('h4.section') ? getComputedStyle(card.querySelector('h4.section')).textTransform : 'none',
        chip: card.querySelector('.chip')?.textContent.trim() ?? null,
        longest: Math.max(...[...card.querySelectorAll('li')].map((li) => li.textContent.trim().length)),
        buttons: buttons(card),
        doc
      }
    })()`
  )
  console.log(`\nnotes  ${width}x${height}`)
  check(
    inside(s.card, width, height, 24),
    `the card is ${s.card.width} by ${s.card.height}px, 24px or more inside the window`
  )
  check(
    s.head.top >= s.card.top && s.done.bottom <= s.card.bottom && s.cardScroll <= 0,
    `its heading and Done stay put: only the list scrolls, by ${s.list}px`
  )
  check(allAt28(s.buttons), `Done is 28px (${said(s.buttons)})`)
  check(
    s.transform === 'none',
    `section heads are drawn as the changelog wrote them (${[...new Set(s.heads)].join(', ')})`
  )
  check(s.sideways <= 0 && s.doc <= 0, 'no sideways scroll in the list or the document')
  console.log(`        the longest entry in the bundled changelog is ${s.longest} characters`)
  await shoot(win, width, 'notes')
  win.destroy()
}

async function sheet(size) {
  const [width, height] = size
  const win = await open('sheet', size)
  await evalIn(win, `${buttonLabelled('Keyboard shortcuts')}.click(), 1`)
  await waitFor(win, `document.querySelector('.sheet .card')`, { what: 'the shortcut sheet' })
  await sleep(300)
  const s = await evalIn(
    win,
    `(() => { ${LIB}
      const card = document.querySelector('.sheet .card')
      const rows = [...card.querySelectorAll('.row')].map((row) => ({
        what: row.querySelector('.what').textContent.trim(),
        keys: [...row.querySelectorAll('kbd')].map((k) => k.textContent.trim()).join(' '),
        height: round(row.getBoundingClientRect().height)
      }))
      return {
        card: box(card),
        rows,
        groups: [...card.querySelectorAll('.group-head')].map((h) => h.textContent.trim()),
        scrolls: card.scrollHeight - card.clientHeight,
        sideways: card.scrollWidth - card.clientWidth,
        spilled: spills(card),
        doc
      }
    })()`
  )
  console.log(`\nsheet  ${width}x${height}`)
  check(
    inside(s.card, width, height, 24),
    `the card is ${s.card.width} by ${s.card.height}px, 24px or more inside the window`
  )
  console.log(
    s.scrolls > 0
      ? `        it is ${s.scrolls}px taller than the window allows and scrolls within itself`
      : '        all of it is on screen at once'
  )
  const palette = s.rows.find((row) => /K$/.test(row.keys))
  check(
    palette !== undefined && palette.what === 'Search or run a command',
    `the ${palette?.keys} row says what the palette calls itself ("${palette?.what}")`
  )
  // The first row of a group has no rule above it, so it is a pixel shorter than the rest.
  const heights = [...new Set(s.rows.map((row) => row.height))].sort()
  check(
    s.rows.length === 14 && heights.every((h) => h >= 28 && h <= 32),
    `${s.rows.length} rows of ${heights.join(' or ')}px, under ${s.groups.join(', ')}`
  )
  check(
    s.groups.every((g) => g !== g.toUpperCase()),
    'the groups are headed in sentence case'
  )
  check(
    s.sideways <= 0 && s.doc <= 0 && s.spilled.length === 0,
    `no sideways scroll and nothing spills (${s.spilled.join(', ') || 'none'})`
  )
  await shoot(win, width, 'sheet')
  win.destroy()
}

async function downloads(size) {
  const [width, height] = size
  for (const name of ['downloads-empty', 'downloads-queue']) {
    const win = await open(name, size)
    // By class and not by label: with a queue the row draws progress where its name was.
    await evalIn(win, `document.querySelector('nav.sidebar .item.downloads').click(), 1`)
    await waitFor(win, `document.querySelector('.playerbar .panel > .head > h2.label')`, {
      what: 'the downloads panel'
    })
    await sleep(300)
    const s = await evalIn(
      win,
      `(() => { ${LIB}
        // The queue popover is a .panel in the same bar; only this one heads itself with an h2.
        const panel = document.querySelector('.playerbar .panel:has(> .head > h2.label)')
        const cs = getComputedStyle(panel)
        const names = [...panel.querySelectorAll('.name')]
        return {
          panel: box(panel),
          anchor: box(panel.offsetParent),
          x: box(panel.querySelector('.x')),
          // From the client box, which stops at a scrollbar when the list is long enough for one.
          content: round(panel.getBoundingClientRect().left + parseFloat(cs.borderLeftWidth) + panel.clientWidth - parseFloat(cs.paddingRight)),
          scrolls: panel.scrollHeight - panel.clientHeight,
          title: panel.querySelector('.label').textContent.trim(),
          empty: panel.querySelector('.empty')?.textContent.trim() ?? null,
          rows: panel.querySelectorAll('.item').length,
          ellipsised: names.filter((n) => n.scrollWidth > n.clientWidth).length,
          statuses: [...panel.querySelectorAll('.status')].map((el) => el.textContent.trim()),
          transform: panel.querySelector('.status') ? getComputedStyle(panel.querySelector('.status')).textTransform : 'none',
          buttons: buttons(panel),
          sideways: panel.scrollWidth - panel.clientWidth,
          win, doc
        }
      })()`
    )
    console.log(`\n${name}  ${width}x${height}`)
    check(
      inside(s.panel, width, height),
      `the panel is ${s.panel.width} by ${s.panel.height}px, inside the window`
    )
    check(
      Math.abs(s.anchor.top - s.panel.bottom - 10) < 0.5,
      `and ${Math.round((s.anchor.top - s.panel.bottom) * 10) / 10}px clear of the bar it hangs from`
    )
    if (s.scrolls > 0) console.log(`        its list scrolls by ${s.scrolls}px`)
    // The glyph sits 6px inside the button's box, which is what the button is pulled out by.
    check(
      Math.abs(s.x.right - 6 - s.content) <= 1,
      `the close button's glyph ends at the content's right edge (${s.x.right - 6}px against ${s.content}px)`
    )
    if (name === 'downloads-empty') {
      check(s.empty !== null && s.rows === 0, `with nothing queued it says: ${s.empty}`)
    } else {
      check(s.rows === 5, `five rows (${s.statuses.join(', ')})`)
      check(s.transform === 'none', 'each status is drawn as it is written')
      check(allAt28(s.buttons), `its buttons are 28px (${said(s.buttons)})`)
      check(s.ellipsised === 1, 'the one name too long for a row ellipsises')
    }
    check(s.sideways <= 0 && s.doc <= 0, 'no sideways scroll in the panel or the document')
    await shoot(win, width, name)
    win.destroy()
  }
}

app
  .whenReady()
  .then(async () => {
    for (const size of SIZES) {
      await welcome(size)
      await tour(size)
      await notes(size)
      await sheet(size)
      await downloads(size)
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
