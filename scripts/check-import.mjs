/**
 * Drag real files onto the real built app and check what lands, in a real engine, off screen.
 *
 *     npm run build && node scripts/check-import.mjs
 *     node scripts/check-import.mjs --verbose     everything the app printed
 *     node scripts/check-import.mjs --keep        leave the scratch directory, screenshots included
 *     node scripts/check-import.mjs --stale-ok    run against an out/ older than the source
 *
 * The unit tests build drag events by hand, because jsdom cannot produce one. This is where the
 * gesture itself is checked: Chromium is told, through the DevTools protocol, that the
 * operating system is dragging these files over the window (`Input.dispatchDragEvent`). The
 * events the page then gets are trusted, the DataTransfer holds real File objects backed by the
 * real paths, and the default actions are the engine's own: text dropped on a field is typed
 * into it by Chromium, not by this script.
 *
 * One thing the protocol does not reproduce is a drag leaving the window. Its cancelled drag
 * sends the page no event at all, where a real one sends `dragleave`; the overlay leg says what
 * it checks instead.
 *
 * Everything behind the drop is real too: the built preload asks Electron where each File is,
 * the built main process stages, checks and places the charts, and the catalog is a SQLite file.
 *
 * What it touches: one scratch directory, removed afterwards. Home, user data, the library and
 * the things that get dropped are all inside it, and the in-app half refuses to load the app if
 * any of them is not. The network is refused. The window is never on a display: this file
 * starts Electron under xvfb-run itself, muted, with the session's display variables removed.
 *
 * The legs, and what each one is evidence for:
 *
 *   overlay    A file dragged over the window raises the drop surface. It covers the viewport,
 *              takes no pointer events, and does not outlive a drag that ended without a
 *              `dragleave`. That a real drag leaving the window sends one is not something the
 *              protocol reproduces, so that path rests on the component's own tests.
 *   drop       Seven things dropped at once ONTO THE SEARCH FIELD: a chart folder, a zip of two
 *              charts, a .sng, a .7z, a .rar, an archive with a traversal entry and a zip of
 *              photographs. Five sources import, two are turned away with a sentence each, the field
 *              keeps its text, the window does not navigate, and nothing exists outside the
 *              library that did not before.
 *   catalog    The imported charts are rows the app's own catalog query returns, with no scan
 *              having been asked for.
 *   again      The same folder dropped a second time is skipped as already present.
 *   text       Text dragged onto the search field still lands in it, and raises no overlay.
 *   link       A link dropped on the page does nothing: no overlay, no import, no navigation.
 *
 * It needs the drop surface mounted in the app shell. If the build it is run against has no
 * `<ImportSurface />` in App.svelte it says so and runs the one leg that does not need it: the
 * same drop, forwarded to the preload by a listener this file installs, which still proves the
 * path from a dropped File to a chart in the library.
 *
 * Exit status: 0 clean, 1 something is wrong (one line per problem), 2 it could not be run.
 */
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.dirname(here)
const require = createRequire(import.meta.url)

// The Electron half is deliberately not awaited. Electron holds back the app's `ready` event
// until its entry module has finished evaluating, so a top-level await on anything that waits
// for `ready` waits for itself: the run sits at "loading the built main process" until the
// deadline. Everything that has to happen before the app's first line is synchronous in
// `inside`, and the rest runs once this module has returned.
if (process.versions.electron === undefined) await launch()
else inside()

// ---------------------------------------------------------------------------------------------
// The launcher: plain Node. Makes the scratch directory and starts Electron off screen.
// ---------------------------------------------------------------------------------------------

async function launch() {
  const { spawn } = await import('node:child_process')
  const own = new Set(process.argv.slice(2))
  const verbose = own.has('--verbose')
  const out = (line) => console.log(`import: ${line}`)
  const cannotRun = (why) => {
    out(`cannot run: ${why}`)
    process.exit(2)
  }

  const BUILT = ['out/main/index.js', 'out/preload/index.js', 'out/renderer/index.html']
  const missing = BUILT.filter((f) => !fs.existsSync(path.join(root, f)))
  if (missing.length > 0) cannotRun(`${missing.join(', ')} missing. Run \`npm run build\` first.`)
  const newest = (entry) => {
    let best = 0
    const visit = (p) => {
      const stat = fs.statSync(p, { throwIfNoEntry: false })
      if (stat === undefined) return
      if (stat.isDirectory()) for (const name of fs.readdirSync(p)) visit(path.join(p, name))
      else best = Math.max(best, stat.mtimeMs)
    }
    visit(path.join(root, entry))
    return best
  }
  const builtAt = Math.min(...BUILT.map((f) => fs.statSync(path.join(root, f)).mtimeMs))
  if (newest('src') > builtAt && !own.has('--stale-ok')) {
    cannotRun('out/ is older than src/. Run `npm run build` first, or pass --stale-ok.')
  }

  let electron
  try {
    electron = require('electron')
  } catch (err) {
    cannotRun(`Electron is not installed: ${err.message}`)
  }

  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'encore-import-'))
  // Chromium's single-instance socket has to fit in 107 bytes of path; see smoke.mjs.
  const SOCKET_ROOM = 107 - '/tmp/scoped_dirXXXXXX/SingletonSocket'.length
  const shortRoot =
    scratch.length <= SOCKET_ROOM ? scratch : fs.mkdtempSync(path.join('/tmp', 'encore-import-'))
  const dirs = {
    home: path.join(scratch, 'home'),
    userData: path.join(scratch, 'user-data'),
    library: path.join(scratch, 'world', 'library'),
    drop: path.join(scratch, 'drop'),
    shots: path.join(scratch, 'shots'),
    runtime: path.join(shortRoot, 'run'),
    tmp: path.join(shortRoot, 'tmp')
  }
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true })
  fs.chmodSync(dirs.runtime, 0o700)

  let child = null
  const signalGroup = (signal) => {
    if (child === null || child.pid === undefined) return
    try {
      process.kill(-child.pid, signal)
    } catch {
      // Nobody left in the group.
    }
  }
  let cleaned = false
  const cleanUp = () => {
    if (cleaned) return
    cleaned = true
    signalGroup('SIGKILL')
    if (shortRoot !== scratch) fs.rmSync(shortRoot, { recursive: true, force: true })
    if (own.has('--keep')) out(`kept ${scratch}`)
    else fs.rmSync(scratch, { recursive: true, force: true })
  }
  process.on('exit', cleanUp)
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
      cleanUp()
      process.exit(130)
    })
  }

  // The test helpers are TypeScript; Vite loads them, as smoke.mjs does.
  const helper = async (file) => {
    const { runnerImport } = await import('vite')
    const loaded = await runnerImport(path.join(root, 'test/helpers', file), {
      root,
      configFile: false,
      logLevel: 'error'
    })
    return loaded.module
  }
  const charts = await helper('import-charts.ts')
  const { makeZip, text } = await helper('make-zip.ts')
  const { make7z, makeRar } = await helper('make-packed.ts')

  const spec = (name, version) => ({
    name,
    artist: 'Import Check Band',
    charter: 'Checker',
    version
  })
  // In the library already, so the app starts with a catalog that is not empty.
  charts.writeChartFolder(path.join(dirs.library, 'here-already'), spec('Resident', 1))
  const dropped = {
    folder: charts.writeChartFolder(
      path.join(dirs.drop, 'A Dropped Folder'),
      spec('Folder One', 2)
    ),
    pack: path.join(dirs.drop, 'pack.zip'),
    sng: path.join(dirs.drop, 'loose.sng'),
    hostile: path.join(dirs.drop, 'hostile.zip'),
    photos: path.join(dirs.drop, 'photos.zip'),
    sevenZip: path.join(dirs.drop, 'pack.7z'),
    rar: path.join(dirs.drop, 'pack.rar')
  }
  fs.writeFileSync(
    dropped.pack,
    charts.packZip({ 'Pack/One': spec('Zip One', 3), 'Pack/Two': spec('Zip Two', 4) })
  )
  fs.writeFileSync(dropped.sng, charts.chartSng(spec('Sng One', 5)))
  fs.writeFileSync(
    dropped.hostile,
    makeZip([
      ...charts.chartZipEntries('Good', spec('Never Lands', 6)),
      { name: '../../escaped.txt', data: text('outside') }
    ])
  )
  fs.writeFileSync(dropped.photos, makeZip([{ name: 'beach.jpg', data: new Uint8Array(900) }]))
  fs.writeFileSync(dropped.sevenZip, make7z(charts.chartZipEntries('One', spec('Seven One', 7))))
  fs.writeFileSync(dropped.rar, makeRar(charts.chartZipEntries('One', spec('Rar One', 8))))

  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
  fs.writeFileSync(
    path.join(dirs.userData, 'settings.json'),
    JSON.stringify({
      libraryFolders: [{ path: dirs.library, isDefault: true }],
      tourSeen: true,
      lastSeenVersion: version
    })
  )
  fs.writeFileSync(path.join(scratch, 'spec.json'), JSON.stringify({ scratch, ...dirs, dropped }))

  const env = {
    ...process.env,
    ENCORE_IMPORT_CHECK_ROOT: scratch,
    HOME: dirs.home,
    XDG_CONFIG_HOME: path.join(dirs.home, '.config'),
    XDG_CACHE_HOME: path.join(dirs.home, '.cache'),
    XDG_DATA_HOME: path.join(dirs.home, '.local/share'),
    XDG_STATE_HOME: path.join(dirs.home, '.local/state'),
    XDG_RUNTIME_DIR: dirs.runtime,
    TMPDIR: dirs.tmp
  }
  for (const name of [
    'WAYLAND_DISPLAY',
    'XDG_SESSION_TYPE',
    'DISPLAY',
    'XAUTHORITY',
    'DBUS_SESSION_BUS_ADDRESS',
    'PULSE_SERVER',
    'PIPEWIRE_REMOTE',
    'ELECTRON_RENDERER_URL',
    'ELECTRON_RUN_AS_NODE',
    'NODE_OPTIONS'
  ]) {
    delete env[name]
  }

  out('real drags onto the built app; no network, no sound, no display')
  child = spawn(
    'xvfb-run',
    [
      '-a',
      '--server-args=-screen 0 1920x1080x24',
      electron,
      fileURLToPath(import.meta.url),
      '--ozone-platform=x11',
      '--disable-gpu',
      '--disable-software-rasterizer',
      '--mute-audio',
      `--user-data-dir=${dirs.userData}`
    ],
    { cwd: root, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] }
  )

  const problems = []
  let reported = false
  /** What the app last said it was doing, for a run that ends without saying anything else. */
  let lastSaid = 'starting'
  const read = (stream) => {
    let pending = ''
    stream.setEncoding('utf8')
    stream.on('data', (chunk) => {
      pending += chunk
      const lines = pending.split('\n')
      pending = lines.pop()
      for (const line of lines) {
        const said = /^@import (\w+) (.*)$/.exec(line)
        if (said === null) {
          if (verbose) console.log(`        ${line}`)
          continue
        }
        const [, kind, what] = said
        if (kind === 'done') reported = true
        else if (kind === 'step') {
          lastSaid = what
          if (verbose) out(`     ... ${what}`)
        } else if (kind === 'fail') {
          problems.push(what)
          out(`FAIL ${what}`)
        } else out(kind === 'note' ? `     ${what}` : `ok   ${what}`)
      }
    })
  }
  read(child.stdout)
  read(child.stderr)

  const watchdog = setTimeout(() => {
    problems.push('hung')
    out(`FAIL still running after 120s and killed. It was ${lastSaid}`)
    signalGroup('SIGTERM')
    setTimeout(() => signalGroup('SIGKILL'), 3000)
  }, 120_000)

  child.on('error', (err) => {
    clearTimeout(watchdog)
    cannotRun(
      err.code === 'ENOENT' ? 'xvfb-run is not installed.' : `could not start: ${err.message}`
    )
  })
  child.on('close', (code) => {
    clearTimeout(watchdog)
    if (!reported && problems.length === 0) {
      problems.push('died')
      out(`FAIL the app exited without a verdict (exit code ${code}). It was ${lastSaid}`)
    }
    if (own.has('--keep') && fs.existsSync(dirs.shots)) {
      for (const shot of fs.readdirSync(dirs.shots)) out(`     shot ${path.join(dirs.shots, shot)}`)
    }
    out(problems.length === 0 ? 'passed' : `${problems.length} problem(s)`)
    process.exitCode = code === 2 && problems.length === 0 ? 2 : problems.length === 0 ? 0 : 1
  })
}

// ---------------------------------------------------------------------------------------------
// The half that runs inside Electron.
// ---------------------------------------------------------------------------------------------

function inside() {
  // `require`, because a static import of Electron's API would fail in the launcher half, where
  // the same specifier is a string naming the binary.
  const { app, BrowserWindow, session } = require('electron')

  const say = (kind, what) =>
    console.log(`@import ${kind} ${String(what).replace(/\s+/g, ' ').trim()}`)
  let failed = 0
  const check = (ok, what, detail = '') => {
    if (ok) say('ok', what)
    else {
      failed++
      say('fail', `${what}${detail === '' ? '' : `: ${detail}`}`)
    }
  }

  const scratch = process.env.ENCORE_IMPORT_CHECK_ROOT ?? ''
  let spec = null
  try {
    spec = JSON.parse(fs.readFileSync(path.join(scratch, 'spec.json'), 'utf8'))
  } catch {
    // Reported below.
  }
  const within = (p) => p === scratch || p.startsWith(scratch + path.sep)
  const refuse = (why) => {
    say('fail', `refused to start: ${why}`)
    say('done', '1')
    app.exit(2)
  }
  if (scratch === '' || spec === null) {
    refuse('run `node scripts/check-import.mjs`, which makes the scratch directory this needs')
    return
  }
  app.setPath('userData', spec.userData)
  app.setPath('sessionData', spec.userData)
  const places = { userData: app.getPath('userData'), home: os.homedir(), library: spec.library }
  const outside = Object.entries(places).filter(([, p]) => !within(p))
  if (outside.length > 0) {
    refuse(`outside the scratch directory: ${outside.map(([k, p]) => `${k} ${p}`).join(', ')}`)
    return
  }
  if (!app.commandLine.hasSwitch('mute-audio')) return refuse('the mute-audio switch is not set')
  if (!process.env.DISPLAY || process.env.WAYLAND_DISPLAY) {
    return refuse('no virtual framebuffer: DISPLAY is unset or a Wayland session is reachable')
  }

  // The network is refused, as in the smoke test: nothing here needs an answer from it.
  globalThis.fetch = async () => {
    throw new TypeError('fetch failed')
  }
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND, EXCLUDE localhost')
  app.whenReady().then(() => {
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (_details, answer) => answer({ cancel: true })
    )
  })

  /** Every path under `dir`, so "nothing new outside the library" is a comparison of lists. */
  const everything = (dir) => {
    const found = []
    const walk = (at) => {
      for (const name of fs.readdirSync(at).sort()) {
        const full = path.join(at, name)
        found.push(path.relative(dir, full))
        if (fs.lstatSync(full).isDirectory()) walk(full)
      }
    }
    walk(dir)
    return found
  }
  const world = path.dirname(spec.library)
  const outsideLibrary = () =>
    everything(world).filter((p) => p !== 'library' && !p.startsWith(`library${path.sep}`))
  const landed = () =>
    fs
      .readdirSync(spec.library)
      .filter((n) => n !== '.encore-tmp')
      .sort()

  const now = (what) => say('step', what)
  now('loading the built main process')
  require(path.join(root, 'out/main/index.js'))

  void run().catch((err) => {
    say('fail', err instanceof Error ? err.stack || err.message : String(err))
    say('done', String(failed + 1))
    app.exit(1)
  })

  async function run() {
    // Importing this is also what mutes the run a second time: harness-lib appends `mute-audio`
    // as it loads, and the launcher has already put the switch on the command line.
    const { evalIn, exitOnFailure, sleep, waitFor } = await import('./harness-lib.mjs')
    exitOnFailure('check-import', { deadlineMs: 100_000 })
    await app.whenReady()
    now('waiting for the first window')
    let win = null
    for (const started = Date.now(); win === null;) {
      win = BrowserWindow.getAllWindows()[0] ?? null
      if (Date.now() - started > 20_000) throw new Error('the app opened no window in 20s')
      await sleep(50)
    }
    win.setSize(1280, 800)
    now('waiting for the app shell')
    await waitFor(win, `document.querySelector('nav') !== null`, { what: 'the app shell to draw' })
    await sleep(500)

    now('attaching the debugger')
    const cdp = win.webContents.debugger
    cdp.attach('1.3')
    /** One step of an operating system drag. `data` is what the drag carries. */
    const dragStep = (type, at, data) => {
      now(`${type} at ${at.x},${at.y}`)
      return cdp.sendCommand('Input.dispatchDragEvent', { type, x: at.x, y: at.y, data })
    }
    const filesData = (paths) => ({ items: [], files: paths, dragOperationsMask: 1 })
    const textData = (items) => ({ items, dragOperationsMask: 1 })
    const centre = { x: 640, y: 400 }
    const shot = async (name) => {
      const image = await win.webContents.capturePage()
      fs.writeFileSync(path.join(spec.shots, `${name}.png`), image.toPNG())
    }
    const snapshot = () => evalIn(win, `window.encore.importList()`)
    const settled = async () => {
      for (const started = Date.now(); ;) {
        const list = await snapshot()
        if (list.sources.length > 0 && !list.busy) return list
        if (Date.now() - started > 30_000) throw new Error('the import did not finish in 30s')
        await sleep(100)
      }
    }
    const href = () => evalIn(win, `location.href`)
    const startedAt = await href()

    now('looking for the drop surface')
    const mounted = await evalIn(win, `document.querySelector('[data-import-surface]') !== null`)
    const everyDrop = Object.values(spec.dropped)
    const before = outsideLibrary()

    // The search field in the title bar: the one text field every view has.
    const FIELD = `document.querySelector('.topbar input')`
    await waitFor(win, FIELD, { what: "the title bar's search field" })
    await evalIn(
      win,
      `(() => { const f = ${FIELD}; f.value = 'typed before'; f.dispatchEvent(new Event('input', { bubbles: true })); })()`
    )
    const fieldAt = await evalIn(
      win,
      `(() => { const r = ${FIELD}.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`
    )

    if (!mounted) {
      say(
        'note',
        'the drop surface is not mounted in this build (no <ImportSurface /> in App.svelte), so only the path from a dropped File to the library is checked'
      )
      // What the surface would do with the drop, and nothing else of it.
      await evalIn(
        win,
        `(() => {
        window.addEventListener('dragover', (e) => e.preventDefault(), true)
        window.addEventListener('drop', (e) => {
          e.preventDefault()
          window.__dropped = window.encore.importDropped([...e.dataTransfer.files])
        }, true)
      })()`
      )
    } else {
      // ---- overlay --------------------------------------------------------------------------
      await dragStep('dragEnter', centre, filesData(everyDrop))
      await dragStep('dragOver', centre, filesData(everyDrop))
      const OVERLAY = `document.querySelector('[data-testid="import-drop"]')`
      await waitFor(win, OVERLAY, { what: 'the drop overlay', timeoutMs: 5000 })
      const overlay = await evalIn(
        win,
        `(() => {
        const el = ${OVERLAY}
        const r = el.getBoundingClientRect()
        const style = getComputedStyle(el)
        const top = document.elementFromPoint(640, 400)
        return {
          covers: r.x === 0 && r.y === 0 && r.width === innerWidth && r.height === innerHeight,
          pointer: style.pointerEvents,
          underPointer: top === el || el.contains(top),
          text: el.innerText.replace(/\\s+/g, ' ').trim(),
          clipped: [...el.querySelectorAll('p')].some((p) => p.scrollWidth > p.clientWidth + 1)
        }
      })()`
      )
      check(overlay.covers, 'overlay: covers the whole window')
      check(
        overlay.pointer === 'none' && !overlay.underPointer,
        'overlay: takes no pointer events, so the drag keeps reaching the window',
        `pointer-events ${overlay.pointer}`
      )
      check(
        /Drop to import/.test(overlay.text) &&
          /\.zip, \.7z, \.rar or \.sng file, or a chart folder/.test(overlay.text),
        'overlay: says what it takes',
        overlay.text
      )
      check(!overlay.clipped, 'overlay: no line of it is clipped at 1280x800')
      await shot('1-overlay')
      // A drag that ends with no `dragleave`, which is what the protocol's cancel is: measured,
      // the page gets no event at all for it. A real drag leaving the window does send one, and
      // that path is the component test's; this is the fallback behind it. The pointer cannot
      // move while a drag is in progress, so the first move after one is the proof it ended.
      await dragStep('dragCancel', centre, filesData(everyDrop))
      win.webContents.sendInputEvent({ type: 'mouseMove', x: centre.x + 5, y: centre.y + 5 })
      await sleep(300)
      check(
        !(await evalIn(win, `${OVERLAY} !== null`)),
        'overlay: goes once the pointer moves again, after a drag that ended without leaving'
      )
    }

    // ---- drop, onto the text field --------------------------------------------------------
    await dragStep('dragEnter', fieldAt, filesData(everyDrop))
    await dragStep('dragOver', fieldAt, filesData(everyDrop))
    await dragStep('drop', fieldAt, filesData(everyDrop))
    await sleep(300)
    now('waiting for the import to finish')
    const first = await settled()
    await sleep(300)
    const byName = Object.fromEntries(first.sources.map((s) => [s.name, s]))
    const codesOf = (name) => (byName[name]?.charts ?? []).map((c) => c.code).join(',')
    check(
      first.sources.length === 7,
      'drop: all seven dropped things reached main',
      `${first.sources.length}`
    )
    check(
      codesOf('A Dropped Folder') === 'imported',
      'drop: the chart folder imported',
      codesOf('A Dropped Folder')
    )
    check(
      codesOf('pack.zip') === 'imported,imported',
      'drop: both charts in the zip imported',
      codesOf('pack.zip')
    )
    check(codesOf('loose.sng') === 'imported', 'drop: the .sng imported', codesOf('loose.sng'))
    check(
      byName['hostile.zip']?.status === 'refused' &&
        /points outside the archive/.test(byName['hostile.zip'].message),
      'drop: the archive with a traversal entry was refused, and says why',
      byName['hostile.zip']?.message
    )
    check(
      byName['photos.zip']?.status === 'refused' &&
        /^No chart was found/.test(byName['photos.zip'].message),
      'drop: the zip with no chart in it was refused, and says why',
      byName['photos.zip']?.message
    )
    for (const name of ['pack.7z', 'pack.rar']) {
      check(
        codesOf(name) === 'imported',
        `drop: the chart in ${name} imported`,
        codesOf(name) || byName[name]?.message
      )
    }
    const expected = [
      'Import Check Band - Folder One (Checker)',
      'Import Check Band - Rar One (Checker)',
      'Import Check Band - Seven One (Checker)',
      'Import Check Band - Sng One (Checker).sng',
      'Import Check Band - Zip One (Checker)',
      'Import Check Band - Zip Two (Checker)',
      'here-already'
    ]
    check(
      JSON.stringify(landed()) === JSON.stringify(expected),
      'drop: the library holds exactly the six new charts and the one it had',
      landed().join(' | ')
    )
    const staging = path.join(spec.library, '.encore-tmp')
    check(
      !fs.existsSync(staging) || fs.readdirSync(staging).length === 0,
      'drop: staging is empty afterwards'
    )
    check(
      JSON.stringify(outsideLibrary()) === JSON.stringify(before) &&
        !fs.existsSync(path.join(scratch, 'escaped.txt')) &&
        !fs.existsSync(path.join(world, 'escaped.txt')),
      'drop: nothing was written outside the library',
      outsideLibrary().join(' | ')
    )
    check(
      (await href()) === startedAt,
      'drop: the window did not navigate to a dropped file',
      await href()
    )
    const fieldValue = await evalIn(win, `${FIELD}.value`)
    check(
      fieldValue === 'typed before',
      'drop: the text field the files landed on kept its text',
      fieldValue
    )

    // ---- catalog ---------------------------------------------------------------------------
    const names = (
      await evalIn(win, `window.encore.catalogQuery({ search: '', offset: 0, limit: 50 })`)
    )
      .map((row) => row.name)
      .sort()
    check(
      ['Folder One', 'Rar One', 'Seven One', 'Sng One', 'Zip One', 'Zip Two'].every((n) =>
        names.includes(n)
      ),
      'catalog: every imported chart is a row the app can query, with no scan asked for',
      names.join(', ')
    )

    if (mounted) {
      const DIALOG = `document.querySelector('[role="dialog"][aria-labelledby="import-title"]')`
      await waitFor(win, DIALOG, { what: 'the import dialog', timeoutMs: 5000 })
      const dialog = await evalIn(
        win,
        `(() => {
        const el = ${DIALOG}
        const r = el.getBoundingClientRect()
        return {
          inside: r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
          statuses: [...el.querySelectorAll('.source-status')].map((s) => s.textContent.trim()),
          text: el.innerText,
          sideways: el.scrollWidth > el.clientWidth + 1
        }
      })()`
      )
      check(dialog.inside, 'dialog: sits inside the window at 1280x800')
      check(!dialog.sideways, 'dialog: nothing in it pushes it wider than its card')
      check(
        dialog.statuses.filter((s) => s === '1 imported').length === 4 &&
          dialog.statuses.includes('2 imported') &&
          dialog.statuses.filter((s) => s === 'Not imported').length === 2,
        'dialog: says what became of each dropped thing',
        dialog.statuses.join(' | ')
      )
      await shot('2-results')
    }

    // ---- again -----------------------------------------------------------------------------
    await evalIn(win, `window.encore.importClearFinished()`)
    await dragStep('dragEnter', centre, filesData([spec.dropped.folder]))
    await dragStep('dragOver', centre, filesData([spec.dropped.folder]))
    await dragStep('drop', centre, filesData([spec.dropped.folder]))
    const second = await settled()
    check(
      second.sources.length === 1 && second.sources[0].charts[0]?.code === 'already-present',
      'again: the same folder dropped twice is skipped as already in the library',
      JSON.stringify(second.sources.map((s) => s.charts.map((c) => c.code)))
    )
    check(landed().length === expected.length, 'again: and nothing more landed')
    if (mounted) await shot('3-already-present')

    if (mounted) {
      // Close the dialog so the last two legs act on the page and not on a modal.
      await evalIn(win, `document.querySelector('[aria-label="Close import"]')?.click(), 1`)
      await sleep(300)

      // ---- text ------------------------------------------------------------------------------
      const plain = textData([{ mimeType: 'text/plain', data: ' and dragged' }])
      await dragStep('dragEnter', fieldAt, plain)
      await dragStep('dragOver', fieldAt, plain)
      const overlayForText = await evalIn(
        win,
        `document.querySelector('[data-testid="import-drop"]') !== null`
      )
      await dragStep('drop', fieldAt, plain)
      await sleep(300)
      check(!overlayForText, 'text: a drag of text raises no overlay')
      const afterText = await evalIn(win, `${FIELD}.value`)
      check(
        afterText.includes('and dragged'),
        'text: text dragged onto the search field still lands in it',
        afterText
      )

      // ---- link ------------------------------------------------------------------------------
      const link = textData([
        { mimeType: 'text/uri-list', data: 'https://example.invalid/somewhere' },
        { mimeType: 'text/plain', data: 'https://example.invalid/somewhere' }
      ])
      const sourcesBefore = (await snapshot()).sources.length
      await dragStep('dragEnter', centre, link)
      await dragStep('dragOver', centre, link)
      const overlayForLink = await evalIn(
        win,
        `document.querySelector('[data-testid="import-drop"]') !== null`
      )
      await dragStep('drop', centre, link)
      await sleep(800)
      check(!overlayForLink, 'link: a dragged link raises no overlay')
      check(
        (await href()) === startedAt,
        'link: a link dropped on the page does not navigate the window',
        await href()
      )
      check((await snapshot()).sources.length === sourcesBefore, 'link: and nothing was imported')
    }

    say('done', String(failed))
    cdp.detach()
    app.exit(failed === 0 ? 0 : 1)
  }
}
