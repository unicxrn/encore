/**
 * The half of the smoke test that runs inside Electron. Start it with `node scripts/smoke.mjs`,
 * never directly: that file makes the scratch home, the generated library and the virtual
 * framebuffer this one refuses to run without.
 *
 * It loads the built main process exactly as Electron would (real main, real preload, real
 * SQLite catalog, real scanner), walks every destination in the sidebar twice, and reports
 * anything that says the app is broken. It builds nothing and it stubs nothing in the app; what
 * it adds is listeners, and guards on the few doors that lead out of the scratch directory.
 *
 * What fails it:
 *
 *   an uncaught exception or unhandled rejection, in the main process or the renderer
 *   an error on the renderer's console, or one the main process logs
 *   an IPC handler that rejects, which a view may well catch and draw as a sentence
 *   the crash screen, the rail's own failure, or the BACKGROUND ERROR strip on screen
 *   a view whose content pane stays empty
 *   a renderer that dies, stops answering, or fails to load
 *   a wait that runs past its deadline, each of which says what it was waiting for
 *   the app reaching for a native dialog, the desktop shell, or the speakers
 *   a generated chart that no view ever shows by name
 *
 * How a row is found. By the sidebar's accessible structure and never by what a row says: the
 * rows are the buttons inside the labelled groups of the nav landmark and the Settings row under
 * them, a row that carries
 * `aria-expanded` is a panel toggle and not a page, and a row is a page when pressing it gives it
 * `aria-current="page"`. Labels carry counts and get renamed; that structure is what a screen
 * reader navigates by, so it changes when the navigation does and not before. The label is read
 * only to name the row in a message.
 *
 * The network is refused, not stubbed, and nothing here needs an answer from it. See `refuse`
 * below for the three places that is done and `smoke.mjs` for why.
 *
 * It never presses Play. It presses sidebar rows and nothing else, the app is started with
 * `--mute-audio`, and a renderer that becomes audible anyway fails the run.
 */
import { app, BrowserWindow, dialog, ipcMain, session, shell } from 'electron'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
// Importing this is also what mutes the run: harness-lib appends `mute-audio` as it loads.
import { evalIn, sleep, waitFor } from './harness-lib.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.dirname(here)
const require = createRequire(import.meta.url)

/** One line to the launcher. `smoke.mjs` reads these and nothing else from this process. */
const say = (kind, text) =>
  console.log(`@smoke ${kind} ${String(text).replace(/\s+/g, ' ').trim()}`)

/** One line, with this checkout's own path taken out of any stack so the line stays readable. */
const short = (value, max = 300) => {
  const text = (value instanceof Error ? value.message : String(value))
    .replaceAll(`file://${root}/`, '')
    .replaceAll(`${root}/`, '')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > max ? `${text.slice(0, max)}...` : text
}

const problems = []
/** Every time a problem was seen, repeats included: how the walk knows which views had one. */
let sightings = 0
/**
 * What the run is doing now, so a problem that arrives unasked can say when it arrived. The
 * launcher is told too: it is what a run that stops answering is reported as having been doing.
 */
let doing = 'starting'
function now(what) {
  doing = what
  say('step', what)
}
const told = new Set()
function problem(text) {
  sightings++
  // One line per problem. The strip stays up across every view after the one that raised it, a
  // failing interval says the same thing forty times, and a view broken with an empty catalog is
  // broken with a full one too; only the first sighting says anything.
  const what = short(text, 600)
  if (told.has(what)) return
  told.add(what)
  const line = `${what} (while ${doing})`
  problems.push(line)
  say('fail', line)
}

// ---------------------------------------------------------------------------------------------
// What the launcher handed over.
// ---------------------------------------------------------------------------------------------

const scratch = process.env.ENCORE_SMOKE_ROOT ?? ''
const spec = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(scratch, 'spec.json'), 'utf8'))
  } catch {
    return null
  }
})()

const inside = (p) => p === scratch || p.startsWith(scratch + path.sep)

// ---------------------------------------------------------------------------------------------
// Listeners and guards. All of it is in place before the app's first line runs.
// ---------------------------------------------------------------------------------------------

/** Every host the app tried to reach, by which process tried. Reported, never a failure. */
const refused = new Map()
function refuse(who, host) {
  const key = `${host} (${who})`
  refused.set(key, (refused.get(key) ?? 0) + 1)
}
const hostOf = (url) => {
  try {
    return new URL(url).host
  } catch {
    return String(url).slice(0, 60)
  }
}

/** The app's IPC calls: how many are being answered now, and how many have been in all. */
const ipc = { inFlight: 0, answered: 0 }

const isLocal = (host) =>
  host === undefined || host === 'localhost' || host === '::1' || /^127\./.test(host)

function instrument() {
  // A throw in the main process. Electron's default for the first is a modal error box, which
  // under xvfb is a window nobody can see holding the process open.
  process.on('uncaughtException', (err) => {
    problem(`main process: uncaught exception: ${short(err.stack ?? err)}`)
  })
  process.on('unhandledRejection', (err) => {
    problem(`main process: unhandled rejection: ${short(err?.stack ?? err)}`)
  })

  // What the main process logs as an error. Every `console.error` in src/main is the catch on a
  // background job nobody is waiting for, which is to say a failure with no other witness.
  const consoleError = console.error.bind(console)
  console.error = (...args) => {
    consoleError(...args)
    // Electron's own echo of a handler that rejected, which the wrapper below has already
    // reported by channel. Said once.
    if (typeof args[0] === 'string' && args[0].startsWith('Error occurred in handler for')) return
    problem(`main process logged an error: ${args.map((a) => short(a?.stack ?? a)).join(' ')}`)
  }

  // An IPC handler that rejects. The renderer usually catches these and draws a sentence where
  // the data would have been, which is the right thing for it to do and is also why nothing else
  // on this list can see it: no console error, no crash screen, and a view with words in it.
  //
  // The same wrapper counts the calls in flight, which is how the walk knows a view has been
  // given its data and is not being read while it still says it is loading.
  const handle = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, listener) =>
    handle(channel, async (...args) => {
      ipc.inFlight++
      try {
        return await listener(...args)
      } catch (err) {
        problem(`IPC handler ${channel} rejected: ${short(err)}`)
        throw err
      } finally {
        ipc.inFlight--
        ipc.answered++
      }
    })

  // The network, refused in the three places a request can start from.
  //
  // The main process's own `fetch` and anything else built on a socket: answered the way a
  // machine with no connection answers, which is a state the app already has to draw.
  globalThis.fetch = async (input) => {
    refuse('main', hostOf(typeof input === 'string' ? input : (input?.url ?? String(input))))
    throw new TypeError('fetch failed')
  }
  const connect = net.Socket.prototype.connect
  net.Socket.prototype.connect = function (...args) {
    const options =
      typeof args[0] === 'object' && args[0] !== null ? args[0] : { port: args[0], host: args[1] }
    if (typeof options.path === 'string' || isLocal(options.host)) return connect.apply(this, args)
    refuse('main socket', options.host)
    queueMicrotask(() =>
      this.destroy(new Error(`connect ENETUNREACH ${options.host}:${options.port}`))
    )
    return this
  }
  // Chromium's stack, which carries the renderer's requests and Electron's `net` module, and so
  // the update check. The resolver rule is the backstop for a request that some other session
  // made; the cancel below is what a request normally meets, and it is the one with a name the
  // console filter can recognise.
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND, EXCLUDE localhost')
  // Registered before the app is loaded, so it runs before the app's own ready handler opens a
  // window: there is no first request that gets out ahead of it.
  app.whenReady().then(() => {
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (details, answer) => {
        refuse(details.webContentsId === undefined ? 'main' : 'renderer', hostOf(details.url))
        answer({ cancel: true })
      }
    )
  })

  // The doors out of the scratch directory. Nothing in a walk through the sidebar should open
  // one, and each of them would otherwise reach the machine the test is running on: a native
  // dialog is a window on a display nobody is watching that never closes, and the shell opens
  // the developer's browser or file manager.
  const door = (object, name, answer) => {
    object[name] = (...args) => {
      const said = args.find((a) => typeof a === 'string') ?? ''
      problem(`the app called ${name}(${short(said, 120)})`)
      return answer
    }
  }
  door(dialog, 'showOpenDialog', Promise.resolve({ canceled: true, filePaths: [] }))
  door(dialog, 'showSaveDialog', Promise.resolve({ canceled: true, filePath: '' }))
  door(dialog, 'showMessageBox', Promise.resolve({ response: 0, checkboxChecked: false }))
  door(dialog, 'showErrorBox', undefined)
  door(shell, 'openExternal', Promise.resolve())
  door(shell, 'openPath', Promise.resolve(''))
  door(shell, 'showItemInFolder', undefined)

  app.on('web-contents-created', (_event, contents) => {
    contents.on('console-message', (event) => {
      if (event.level !== 'error') return
      const message = String(event.message)
      // The one console error this run causes itself: Chromium prints a line for every request
      // the cancel above refused, and names the reason. Nothing else is let through.
      if (message.includes('net::ERR_BLOCKED_BY_CLIENT')) return
      const where = event.sourceId ? ` (${path.basename(event.sourceId)}:${event.lineNumber})` : ''
      if (message.startsWith('Uncaught (in promise)')) {
        problem(`renderer: unhandled rejection: ${short(message.slice(21))}${where}`)
      } else if (message.startsWith('Uncaught')) {
        problem(`renderer: uncaught exception: ${short(message.slice(9))}${where}`)
      } else {
        problem(`renderer: console error: ${short(message)}${where}`)
      }
    })
    contents.on('render-process-gone', (_e, details) => {
      problem(`renderer process gone: ${details.reason}, exit code ${details.exitCode}`)
    })
    contents.on('unresponsive', () => problem('renderer stopped responding'))
    contents.on('preload-error', (_e, file, err) => {
      problem(`preload ${path.basename(file)} threw: ${short(err)}`)
    })
    contents.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
      if (isMainFrame) problem(`the window failed to load ${url}: ${description} (${code})`)
    })
    // Muted or not, nothing in a walk through the sidebar should be playing. This is the
    // tripwire for a change that starts a preview on its own. `media-started-playing` is the
    // event that fires for it: measured with an oscillator in a muted window under xvfb, where
    // `audio-state-changed` stays silent because nothing is ever audible.
    contents.on('media-started-playing', () => problem('the renderer started playing audio'))
    contents.on('audio-state-changed', (event) => {
      if (event.audible) problem('the renderer started playing audio')
    })
  })
  app.on('child-process-gone', (_event, details) => {
    // A clean exit is a helper process finishing, which is not news.
    if (details.reason === 'clean-exit') return
    problem(`${details.type} process gone: ${details.reason}, exit code ${details.exitCode}`)
  })
}

// ---------------------------------------------------------------------------------------------
// What is on screen, asked of the renderer.
// ---------------------------------------------------------------------------------------------

/**
 * The sidebar's rows, in order, as the accessible structure gives them.
 *
 * Settings is the ninth destination and sits in the footer, outside both groups, so it is asked
 * for by where it is. The button beside it opens the shortcut sheet and carries an `aria-label`,
 * which is how the two are told apart: Settings is named by its text, as the rows above are.
 * Before 0.5 the walk left Settings out, and it is the longest form in the app.
 *
 * `name` is for messages only. It prefers the label span because the button's whole text carries
 * the count ("Installed 1,204"), and falls back to the accessible name up to its comma, then to
 * the text, so a row is still named in a failure if the label span is renamed away.
 */
const NAV_ROWS = `[...document.querySelectorAll('nav [role="group"] :is(button, a[href]), nav .settings-row button:not([aria-label])')]`
const ROW_INFO = `${NAV_ROWS}.map((b, index) => ({
  index,
  name: (b.querySelector('.label')?.textContent ?? b.getAttribute('aria-label')?.split(',')[0] ?? b.textContent ?? '').trim().replace(/\\s+/g, ' '),
  toggle: b.hasAttribute('aria-expanded'),
  disabled: b.disabled,
  current: b.getAttribute('aria-current') === 'page'
}))`

/**
 * The content pane, measured.
 *
 * The pane is the `main` landmark. `text` is what it draws as words and `pictures` is how many
 * images, canvases and drawings in it have any size, so a view made of pictures and no words
 * still counts as drawn while a view that is one empty box with padding does not. `boxes` is
 * every element with a size, and is only used to notice that the pane is still changing.
 */
const PANE = `(() => {
  const main = document.querySelector('main')
  if (main === null) return null
  const box = main.getBoundingClientRect()
  const sized = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
  return {
    width: box.width,
    height: box.height,
    boxes: [...main.querySelectorAll('*')].filter(sized).length,
    pictures: [...main.querySelectorAll('img, canvas, svg, video')].filter(sized).length,
    text: main.innerText.trim()
  }
})()`

/**
 * The app's own ways of saying it broke, found on screen.
 *
 * Each is looked for more than one way, because the shell is being redrawn and a class is the
 * first thing a redraw renames: by the class it has today, by the words it says, and for the
 * crash screen by the one thing it cannot stop having, which is a stack trace on screen. If all
 * of them go at once this goes quiet, and the mutation described at the top of smoke.mjs is how
 * to find that out.
 */
const BROKEN = `(() => {
  const found = []
  const flat = (el) => (el?.innerText ?? el?.textContent ?? '').trim().replace(/\\s+/g, ' ')
  const page = flat(document.body)
  const leaf = (word) => [...document.querySelectorAll('p, span, div, h1, h2, h3')]
    .some((el) => el.children.length === 0 && el.textContent.trim() === word)

  const crash = document.querySelector('.fallback')
  const trace = /\\bat .*\\b(file|app):\\/\\/\\S+\\.js:\\d+:\\d+/.test(page)
  const crashWords = /This screen crashed|Encore crashed|Encore could not read your settings/.exec(page)
  if (crash !== null || leaf('CRASH') || crashWords !== null || trace) {
    const says = flat(document.querySelector('.fallback [role="alert"]') ?? document.querySelector('pre'))
    found.push('the crash screen is showing' + (crashWords ? ' ("' + crashWords[0] + '")' : '') + ': ' + (says || 'with no message').slice(0, 300))
  }
  if (document.querySelector('.rail-failed') !== null || page.includes('The rail stopped working')) {
    found.push('the rail failed: ' + (document.querySelector('.rail-failed p')?.getAttribute('title') ?? 'no reason given'))
  }
  const strip = document.querySelector('button[aria-label="Dismiss background error"]')?.parentElement
  if (strip != null || leaf('BACKGROUND ERROR')) {
    found.push('the BACKGROUND ERROR strip is showing: ' + (flat(strip?.querySelector('.msg')) || flat(strip) || 'unreadable'))
  }
  const modal = document.querySelector('[role="dialog"][aria-modal="true"]')
  if (modal !== null) {
    found.push('a modal dialog is open: ' + (flat(modal.querySelector('h1, h2, h3')) || flat(modal).slice(0, 80)))
  }
  return found
})()`

async function reportBroken(win) {
  for (const found of await evalIn(win, BROKEN)) problem(found)
}

// ---------------------------------------------------------------------------------------------
// The walk.
// ---------------------------------------------------------------------------------------------

/**
 * Press every row that is a page and say what each one drew.
 *
 * Returns the text each view settled on, by row name, which is what the caller looks through for
 * the generated charts' names.
 */
async function walk(win, pass) {
  const texts = new Map()
  const rows = await evalIn(win, ROW_INFO)
  const pages = rows.filter((r) => !r.toggle && !r.disabled)
  if (pages.length === 0) {
    const nav = await evalIn(
      win,
      `(document.querySelector('nav')?.innerText ?? 'no nav landmark').trim().replace(/\\s+/g, ' ').slice(0, 200)`
    )
    throw new Error(
      `found no navigation rows: expected buttons inside labelled groups in the nav landmark. What the nav holds: ${nav}`
    )
  }

  const broken = []
  for (const row of pages) {
    now(`opening ${row.name} ${pass}`)
    const before = sightings
    const button = `${NAV_ROWS}[${row.index}]`
    try {
      await evalIn(win, `${button}.click(), 1`)
      await waitFor(win, `${button}.getAttribute('aria-current') === 'page'`, {
        what: `the ${row.name} row to become the current page after it was pressed`,
        timeoutMs: 5000
      })

      // Drawn means the pane has words or boxes in it and has stopped changing: the same thing
      // twice, a tenth of a second apart, with no IPC call in flight at either reading and none
      // answered in between. The IPC half is what keeps a slow machine from being read while a
      // view still says it is loading, and moved on from before the answer that breaks it lands.
      // A pane with no words and no pictures is never settled, so a view that draws nothing
      // runs out the deadline.
      let last = null
      let pane = null
      const started = Date.now()
      for (;;) {
        const quiet = ipc.inFlight === 0
        const answered = ipc.answered
        pane = await evalIn(win, PANE)
        pane = pane === null ? null : { ...pane, quiet, answered }
        const drawn =
          pane !== null &&
          pane.width > 0 &&
          pane.height > 0 &&
          (pane.text !== '' || pane.pictures > 0)
        const same =
          last !== null &&
          pane !== null &&
          last.text === pane.text &&
          last.boxes === pane.boxes &&
          last.quiet &&
          pane.quiet &&
          last.answered === pane.answered
        if (drawn && same) break
        if (Date.now() - started > 5000) {
          throw new Error(
            pane === null
              ? `the ${row.name} view never had a main region`
              : drawn
                ? `the ${row.name} view was still changing, or still asking the main process for something, after 5s`
                : `the ${row.name} view rendered nothing: no words and no pictures in its main region for 5s (${pane.width}x${pane.height}, elements with a size: ${pane.boxes})`
          )
        }
        last = pane
        await sleep(100)
      }
      texts.set(row.name, pane.text)
      // Shown only under --verbose: what each view amounted to, for whoever is reading a failure.
      say(
        'view',
        `${row.name}: ${pane.boxes} boxes, ${pane.text.length} characters, settled in ${Date.now() - started}ms: ${short(pane.text, 90)}`
      )
    } catch (err) {
      problem(short(err, 500))
    }
    await reportBroken(win)
    if (sightings > before) broken.push(row.name)
  }
  const names = pages.map((r) => r.name).join(', ')
  if (broken.length === 0) say('ok', `${pass}: ${pages.length} views drawn (${names})`)
  else
    say(
      'note',
      `${pass}: ${broken.length} of ${pages.length} views had a problem (${broken.join(', ')})`
    )
  const toggles = rows.filter((r) => r.toggle).map((r) => r.name)
  if (toggles.length > 0 && pass === 'before the scan') {
    say('note', `not opened, because it toggles a panel and is not a page: ${toggles.join(', ')}`)
  }
  return texts
}

/** How many charts the catalog holds, read from the app's own database file. */
function chartsInCatalog() {
  const Database = require('better-sqlite3')
  const db = new Database(path.join(spec.userData, 'catalog.db'), { readonly: true })
  try {
    return db.prepare('SELECT COUNT(*) AS n FROM charts').get().n
  } finally {
    db.close()
  }
}

async function run() {
  // Backstop for the hang no wait can see: a renderer that stops answering takes
  // `executeJavaScript` with it, so the deadline inside `waitFor` never gets to run. The launcher
  // has a longer one of its own for a main process that cannot run this timer either.
  setTimeout(() => {
    problem(`ran past its ${spec.deadlineMs / 1000}s deadline`)
    void finish()
  }, spec.deadlineMs)

  now('loading the built main process')
  require(path.join(root, 'out/main/index.js'))

  now('waiting for the first window')
  await app.whenReady()
  let win = null
  for (const started = Date.now(); ;) {
    win = BrowserWindow.getAllWindows()[0] ?? null
    if (win !== null) break
    if (Date.now() - started > 20000) {
      throw new Error('timed out after 20s waiting for the app to open its first window')
    }
    await sleep(50)
  }

  now('waiting for the sidebar')
  // Either the rows or the app saying it broke, whichever comes first: a shell that crashed while
  // drawing has no sidebar to wait for, and waiting it out would only delay saying so.
  await waitFor(win, `${NAV_ROWS}.length > 0 || (${BROKEN}).length > 0`, {
    what: 'the sidebar to draw its rows',
    timeoutMs: 20000,
    context: `document.body.innerText.trim().slice(0, 200) || 'an empty window'`
  })
  await reportBroken(win)
  // Nothing to walk, and the line above has already said why.
  if ((await evalIn(win, `${NAV_ROWS}.length`)) === 0 && problems.length > 0) return
  // The launcher seeds settings.json so the library is known and the first-run tour is not owed.
  // A seed the app rejected is renamed aside and the defaults used, which would turn this into a
  // test of the welcome screen that still passes.
  if (fs.existsSync(path.join(spec.userData, 'settings.json.bak'))) {
    problem('the app rejected the seeded settings.json and fell back to its defaults')
  }

  await walk(win, 'before the scan')

  // The scan is started the way a finished download starts one: a chart folder arrives in the
  // library and the watcher notices. No button is pressed for it, so no label is depended on.
  now('waiting for the library scan')
  const expected = spec.charts.length
  const scanStarted = Date.now()
  fs.renameSync(spec.late.from, spec.late.to)
  let nudges = 0
  let count = 0
  let countSince = scanStarted
  for (;;) {
    let held = null
    try {
      held = chartsInCatalog()
    } catch (err) {
      throw new Error(`could not count the charts in catalog.db: ${short(err)}`)
    }
    if (held !== count) {
      count = held
      countSince = Date.now()
    }
    if (count === expected) break
    const waited = Date.now() - scanStarted
    // A scan that wrote some charts and then stopped has finished, with the wrong answer. Six
    // seconds without a new row is three times the watcher's own delay, so this is not a scan
    // caught between two charts. The walk goes on, because it is what names the missing ones.
    if (count > 0 && Date.now() - countSince > 6000) {
      problem(`the scan stopped with ${count} of the ${expected} generated charts in the catalog`)
      break
    }
    if (waited > 30000) {
      throw new Error(
        `timed out after 30s waiting for the scan to put ${expected} charts in the catalog; it holds ${count}`
      )
    }
    // The watcher ignores what was there before it was ready. If the folder landed in that
    // window nothing has been noticed, so touch the library again rather than wait it out.
    if (count === 0 && waited > 5000 * (nudges + 1)) {
      nudges++
      fs.writeFileSync(path.join(spec.late.to, 'nudge.txt'), String(nudges))
    }
    await sleep(100)
  }
  if (count === expected) {
    say(
      'ok',
      `scan: ${expected} charts in the catalog ${((Date.now() - scanStarted) / 1000).toFixed(1)}s after one arrived`
    )
  }

  const texts = await walk(win, 'after the scan')

  // Every generated chart has to turn up by name somewhere. The names are this test's own, so
  // finding them says a chart went from disk through the scanner, the catalog, an IPC answer and
  // a rendered row, without depending on which view lists them or what it is called.
  now('looking for the generated charts on screen')
  const seen = (name) => [...texts.values()].some((text) => text.includes(name))
  let missing = spec.charts.filter((c) => !seen(c.name))
  if (missing.length > 0) {
    // A list that was still loading when the walk read it. Go round once more and wait at each
    // view that shows any of them, so a slow machine costs seconds here instead of a red run.
    // Six seconds in all, because this is also the path a scanner that lost charts takes.
    const rows = (await evalIn(win, ROW_INFO)).filter((r) => !r.toggle && !r.disabled)
    const until = Date.now() + 6000
    for (const row of rows) {
      if (missing.length === 0 || Date.now() > until) break
      await evalIn(win, `${NAV_ROWS}[${row.index}].click(), 1`)
      for (const started = Date.now(); Date.now() - started < 1500;) {
        const text = (await evalIn(win, PANE))?.text ?? ''
        missing = missing.filter((c) => !text.includes(c.name))
        if (missing.length === 0 || !spec.charts.some((c) => text.includes(c.name))) break
        await sleep(100)
      }
    }
  }
  if (missing.length > 0) {
    problem(
      `no view showed ${missing.length} of the ${expected} generated charts: ${missing.map((c) => `${c.name} (${c.shape})`).join(', ')}`
    )
  } else {
    const shapes = (shape) => spec.charts.filter((c) => c.shape === shape).length
    say(
      'ok',
      `all ${expected} generated charts shown by name (${shapes('folder')} folders, ${shapes('sng')} .sng)`
    )
  }
  await reportBroken(win)
}

let finishing = false
async function finish() {
  if (finishing) return
  finishing = true
  if (refused.size > 0) {
    const total = [...refused.values()].reduce((a, b) => a + b, 0)
    say('note', `network: refused ${total} requests to ${[...refused.keys()].sort().join(', ')}`)
  }
  // Quit the way a user does, so the handlers that close the catalog run too, and say so if the
  // app will not go. The verdict is written from inside the quit, because nothing after it runs.
  now('quitting')
  const verdict = () => {
    say('done', String(problems.length))
    app.exit(problems.length === 0 ? 0 : 1)
  }
  app.once('quit', verdict)
  app.quit()
  await sleep(5000)
  problem('the app did not quit within 5s of being asked')
  verdict()
}

// ---------------------------------------------------------------------------------------------
// Refuse to start anywhere but the scratch directory the launcher made.
//
// The app reads the home directory for Clone Hero's score files and probes it for song folders,
// and it keeps its catalog and settings in userData. Both have to be scratch before a single line
// of the app runs, and "the launcher set them" is not checked by hoping.
// ---------------------------------------------------------------------------------------------

function refuseToStart(why) {
  say('fail', `refused to start: ${why}`)
  say('done', '1')
  app.exit(2)
}

if (scratch === '' || spec === null) {
  refuseToStart('run `node scripts/smoke.mjs`, which makes the scratch directory this needs')
} else {
  app.setPath('userData', spec.userData)
  app.setPath('sessionData', spec.userData)
  const places = {
    userData: app.getPath('userData'),
    home: os.homedir(),
    documents: app.getPath('documents'),
    library: spec.library
  }
  const outside = Object.entries(places).filter(([, p]) => !inside(p))
  if (outside.length > 0) {
    refuseToStart(
      `these are outside the scratch directory: ${outside.map(([k, p]) => `${k} ${p}`).join(', ')}`
    )
  } else if (!app.commandLine.hasSwitch('mute-audio')) {
    refuseToStart('the mute-audio switch is not set')
  } else if (!process.env.DISPLAY || process.env.WAYLAND_DISPLAY) {
    refuseToStart('no virtual framebuffer: DISPLAY is unset or a Wayland session is reachable')
  } else {
    instrument()
    run().then(finish, (err) => {
      problem(short(err, 900))
      return finish()
    })
  }
}
