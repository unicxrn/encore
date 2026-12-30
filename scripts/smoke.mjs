/**
 * Open the real built app, walk every view, and fail if anything says it is broken.
 *
 *     npm run build && npm run smoke
 *     node scripts/smoke.mjs --verbose      everything the app printed, not just the verdict
 *     node scripts/smoke.mjs --keep         leave the scratch directory behind to look at
 *     node scripts/smoke.mjs --stale-ok     run against an out/ older than the source
 *     node scripts/smoke.mjs --deadline=40  give up after 40 seconds instead of 120
 *     node scripts/smoke.mjs -- --no-sandbox    anything after -- is handed to Electron
 *
 * The 3,000 tests exercise modules. This is the one thing that exercises the app: the built main
 * process, the built preload, the built renderer, a real SQLite catalog and a real scan, started
 * together the way a user starts them. It takes about ten seconds.
 *
 * It builds nothing. It runs against `out/` and refuses, saying which file is newer, when `out/`
 * is missing or older than the source it was built from, because a smoke test that passes
 * against yesterday's bundle is worse than none.
 *
 * What it touches: one scratch directory, removed afterwards. The home directory, Electron's
 * user data, the XDG directories and the library are all inside it, so the run cannot see the
 * catalog or the charts of whoever is sitting at the machine. `smoke-app.mjs` checks that again
 * from the inside and will not load the app if any of them points anywhere else. A second
 * directory straight under /tmp holds the sockets when the first one's path is too long for
 * them, and goes the same way.
 *
 * The library is generated, never copied from a real one: `.sng` archives from the builders in
 * test/helpers/make-sng.ts, which is production's own writer, and chart folders written here with
 * a cover from test/helpers/make-png.ts, beside the repository's one checked-in fixture chart.
 *
 * The window is never on a display. This file starts Electron under xvfb-run itself, with the
 * session's own display variables removed, so there is no way to run the walk on a real desktop
 * by forgetting a wrapper. It is muted three ways for the same reason: `--mute-audio` on the
 * command line, the same switch appended by harness-lib, and a runtime directory inside the
 * scratch directory, so the sound server's socket is not there to be found.
 *
 * The network is refused, not stubbed. Explore and Home's newest-charts list talk to a live API,
 * and a test that depends on one is a test of somebody else's uptime. A canned answer would let
 * Explore draw rows, but it would also be a second copy of the API's shape that goes stale in
 * silence, and the rows it drew would be a fixture's. So every request is refused at once, the
 * way a machine with no connection refuses it, and what is checked there is that both views
 * still draw. That is a state every user without a connection is in, and nothing else tests it.
 *
 * What it does not do, on purpose: press Play, open a chart's page or the rail, download or
 * repair anything, see a search result, or look at how anything is laid out. The measurement
 * harnesses beside this file are for that last one.
 *
 * To watch it fail, which is worth doing whenever the shell has been redrawn: put
 * `throw new Error('x')` on the first line of a view's script, run `npm run build`, and run this.
 * It should name the view and quote the error. If it passes instead, the crash screen has been
 * renamed out from under `BROKEN` in smoke-app.mjs, and that is the thing to fix.
 *
 * Exit status: 0 clean, 1 the app is broken (one line per problem), 2 it could not be run.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.dirname(here)
const require = createRequire(import.meta.url)

const split = process.argv.indexOf('--')
const own = new Set(process.argv.slice(2, split === -1 ? undefined : split))
const electronArgs = split === -1 ? [] : process.argv.slice(split + 1)
const verbose = own.has('--verbose')

/**
 * Longer than the run by an order of magnitude, because it is a backstop and not a budget: it is
 * what ends a main process too stuck to run its own deadline. `smoke-app.mjs` is given a shorter
 * one so that it gets to say what it was doing first.
 */
const DEADLINE_MS =
  Number([...own].find((a) => a.startsWith('--deadline='))?.slice('--deadline='.length) ?? 120) *
  1000

const started = Date.now()
const out = (line) => console.log(`smoke: ${line}`)
const rel = (p) => path.relative(root, p)

function cannotRun(why) {
  out(`cannot run: ${why}`)
  process.exit(2)
}

// ---------------------------------------------------------------------------------------------
// out/ has to exist and has to be the source's.
// ---------------------------------------------------------------------------------------------

const BUILT = ['out/main/index.js', 'out/preload/index.js', 'out/renderer/index.html']
/** What the three bundles are made from. CHANGELOG.md is in it: the renderer imports it raw. */
const SOURCES = ['src', 'resources', 'package.json', 'electron.vite.config.ts', 'CHANGELOG.md']

function newest(entry) {
  let best = { at: 0, file: entry }
  const visit = (p) => {
    const stat = fs.statSync(p, { throwIfNoEntry: false })
    if (stat === undefined) return
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(p)) visit(path.join(p, name))
    } else if (stat.mtimeMs > best.at) {
      best = { at: stat.mtimeMs, file: p }
    }
  }
  visit(path.join(root, entry))
  return best
}

const missing = BUILT.filter((f) => !fs.existsSync(path.join(root, f)))
if (missing.length > 0) {
  cannotRun(
    `${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing. Run \`npm run build\` first; this test builds nothing.`
  )
}
const builtAt = Math.min(...BUILT.map((f) => fs.statSync(path.join(root, f)).mtimeMs))
const source = SOURCES.map(newest).sort((a, b) => b.at - a.at)[0]
if (source.at > builtAt && !own.has('--stale-ok')) {
  const minutes = Math.max(1, Math.round((source.at - builtAt) / 60000))
  // Judged by modification time, which is what there is: a file touched without being changed
  // reads as stale too, and --stale-ok is the answer to that.
  cannotRun(
    `out/ is stale: ${rel(source.file)} changed ${minutes} minute${minutes === 1 ? '' : 's'} after it was built. ` +
      'Run `npm run build` first, or pass --stale-ok to test the old bundle anyway.'
  )
}

let electron
try {
  electron = require('electron')
} catch (err) {
  cannotRun(`Electron is not installed: ${err.message}`)
}

// ---------------------------------------------------------------------------------------------
// The scratch directory: a home, a user-data directory and a generated library.
// ---------------------------------------------------------------------------------------------

const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'encore-smoke-'))
/**
 * Where the child's sockets go, which has to be a short path.
 *
 * Chromium's single-instance lock is a socket at `$TMPDIR/scoped_dirXXXXXX/SingletonSocket`, and
 * a socket's path is capped at 107 bytes. A TMPDIR inside a checkout, which is what the README
 * sets for the packagers, goes over that from a moderately deep clone, and Chromium's answer is
 * a breakpoint trap with no message at all. So the scratch directory is used when it is short
 * enough and a second one straight under /tmp when it is not.
 */
const SOCKET_ROOM = 107 - '/tmp/scoped_dirXXXXXX/SingletonSocket'.length
const shortRoot =
  scratch.length <= SOCKET_ROOM ? scratch : fs.mkdtempSync(path.join('/tmp', 'encore-smoke-'))
const dirs = {
  home: path.join(scratch, 'home'),
  userData: path.join(scratch, 'user-data'),
  library: path.join(scratch, 'library'),
  runtime: path.join(shortRoot, 'run'),
  tmp: path.join(shortRoot, 'tmp')
}
for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true })
// What a runtime directory has to be before anything will put a socket in it.
fs.chmodSync(dirs.runtime, 0o700)

let child = null
/**
 * Signals the whole group: xvfb-run is a shell script, and signalling it alone leaves Xvfb and
 * Electron's helper processes behind.
 *
 * Sent whether or not xvfb-run itself is still there. It exits on the first signal, and an
 * Electron stuck in a loop does not, so "the child has exited" is exactly the moment the rest
 * of the group still needs killing.
 */
function signalGroup(signal) {
  if (child === null || child.pid === undefined) return
  try {
    process.kill(-child.pid, signal)
  } catch {
    // Nobody left in the group.
  }
}

let cleaned = false
function cleanUp() {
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

/**
 * The test helpers are TypeScript with extensionless imports, which Node will not load on its
 * own. Vite will, it is already a dependency, and it takes about fifty milliseconds.
 */
async function helper(file) {
  const { runnerImport } = await import('vite')
  const loaded = await runnerImport(path.join(root, 'test/helpers', file), {
    root,
    configFile: false,
    logLevel: 'error'
  })
  return loaded.module
}

const NOTES =
  '[Song]\n{\n  Resolution = 192\n}\n[SyncTrack]\n{\n  0 = TS 4\n  0 = B 120000\n}\n' +
  '[ExpertSingle]\n{\n  192 = N 0 0\n  384 = N 1 0\n  576 = N 2 96\n}\n'

/**
 * Seven charts, four folders and three archives.
 *
 * Most of them share one notes file on purpose. Byte-identical charts are what the Duplicates
 * view reports, so this is what gives that view something to draw.
 *
 * Returns what `smoke-app.mjs` looks for, and the one folder held back: it is moved into the
 * library after the first walk, which is how the scan gets started.
 */
async function generateLibrary() {
  const { makeSng, makeFixtureSng, makeHeaderMetadataSng } = await helper('make-sng.ts')
  const { makePng } = await helper('make-png.ts')
  const text = (s) => new TextEncoder().encode(s)
  const charts = []

  const folder = (parent, dir, name, { art = false } = {}) => {
    const at = path.join(parent, dir)
    fs.mkdirSync(at, { recursive: true })
    fs.writeFileSync(
      path.join(at, 'song.ini'),
      `[song]\nname = ${name}\nartist = Smoke Test Band\ncharter = Smoke Tester\ndiff_guitar = 3\n`
    )
    fs.writeFileSync(path.join(at, 'notes.chart'), NOTES)
    if (art) fs.writeFileSync(path.join(at, 'album.png'), makePng(512, 512))
    charts.push({ name, shape: 'folder' })
    return at
  }
  const sng = (file, name, bytes) => {
    fs.mkdirSync(path.dirname(path.join(dirs.library, file)), { recursive: true })
    fs.writeFileSync(path.join(dirs.library, file), bytes)
    charts.push({ name, shape: 'sng' })
  }

  // No file or folder is named after its chart. A name on screen therefore came out of a
  // song.ini or an archive header, by way of the scanner, and not out of a path.
  folder(dirs.library, 'folder-one', 'Zephyr Smoke Alpha', { art: true })
  // One level down, because a real library is sorted into folders and the scanner has to descend.
  folder(path.join(dirs.library, 'a-pack'), 'folder-two', 'Quartz Smoke Beta')
  // The repository's own checked-in chart, the one scanner.test.ts scans.
  fs.cpSync(
    path.join(root, 'test/fixtures/library/Test Artist - Test Song'),
    path.join(dirs.library, 'folder-three'),
    { recursive: true }
  )
  charts.push({ name: 'Test Song', shape: 'folder' })

  sng('archive-one.sng', 'Sng Song', makeFixtureSng())
  // No song.ini inside: everything this one is called comes out of the archive's header.
  sng('a-pack/archive-two.sng', 'Header Song', makeHeaderMetadataSng())
  sng(
    'archive-three.sng',
    'Onyx Smoke Gamma',
    makeSng(
      [
        { fileName: 'notes.chart', data: text(NOTES) },
        { fileName: 'album.png', data: makePng(512, 512) }
      ],
      {
        name: 'Onyx Smoke Gamma',
        artist: 'Smoke Test Band',
        charter: 'Smoke Tester',
        diff_guitar: '4'
      }
    )
  )

  const staging = path.join(scratch, 'arriving')
  const from = folder(staging, 'folder-four', 'Vesper Smoke Delta')
  return { charts, late: { from, to: path.join(dirs.library, path.basename(from)) } }
}

// ---------------------------------------------------------------------------------------------
// Run it.
// ---------------------------------------------------------------------------------------------

const { charts, late } = await generateLibrary()
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version

// Seeded so the library is already known and nothing is owed on launch. `tourSeen` keeps the
// first-run tour down and `lastSeenVersion` keeps the changelog panel down; both are modal, and
// a walk conducted underneath a dialog is not the app anybody uses. Every other setting is left
// to the schema's defaults, so a setting added later needs nothing here.
fs.writeFileSync(
  path.join(dirs.userData, 'settings.json'),
  JSON.stringify({
    libraryFolders: [{ path: dirs.library, isDefault: true }],
    tourSeen: true,
    lastSeenVersion: version
  })
)
fs.writeFileSync(
  path.join(scratch, 'spec.json'),
  JSON.stringify({ ...dirs, charts, late, deadlineMs: DEADLINE_MS * 0.75 })
)

const env = {
  ...process.env,
  ENCORE_SMOKE_ROOT: scratch,
  HOME: dirs.home,
  XDG_CONFIG_HOME: path.join(dirs.home, '.config'),
  XDG_CACHE_HOME: path.join(dirs.home, '.cache'),
  XDG_DATA_HOME: path.join(dirs.home, '.local/share'),
  XDG_STATE_HOME: path.join(dirs.home, '.local/state'),
  XDG_RUNTIME_DIR: dirs.runtime,
  // xvfb-run and Chromium both leave directories in TMPDIR when they are killed, which is what
  // happens to a run that hangs. In here they go when the scratch directory goes.
  TMPDIR: dirs.tmp
}
// Removed and not overridden, so Chromium cannot find the machine's own session and reach past
// xvfb to it, nor the session bus, nor a sound server named by address. The last three are what
// would otherwise make this run a different program from the one under test.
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

const built = new Date(builtAt).toTimeString().slice(0, 8)
out(`out/ built at ${built}; ${charts.length} generated charts; no network, no sound, no display`)

child = spawn(
  'xvfb-run',
  [
    '-a',
    '--server-args=-screen 0 1920x1080x24',
    electron,
    path.join(here, 'smoke-app.mjs'),
    '--ozone-platform=x11',
    // No view in the walk draws a note highway, so no WebGL is wanted and the GPU stays off.
    '--disable-gpu',
    '--disable-software-rasterizer',
    '--mute-audio',
    `--user-data-dir=${dirs.userData}`,
    ...electronArgs
  ],
  { cwd: root, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] }
)

const problems = []
/** Everything that was not a verdict: the app's own logging and Chromium's, kept for a bad end. */
const noise = []
/** What the app last said it was doing, for a run that ends without saying anything else. */
let lastSaid = 'starting'
let reported = false

function read(stream) {
  let pending = ''
  stream.setEncoding('utf8')
  stream.on('data', (chunk) => {
    pending += chunk
    const lines = pending.split('\n')
    pending = lines.pop()
    for (const line of lines) {
      const said = /^@smoke (\w+) (.*)$/.exec(line)
      if (said === null) {
        noise.push(line)
        if (verbose) console.log(`       ${line}`)
        continue
      }
      const [, kind, text] = said
      if (kind === 'done') reported = true
      else if (kind === 'step') lastSaid = text
      else if (kind === 'view') {
        if (verbose) out(`     ${text}`)
      } else if (kind === 'fail') {
        problems.push(text)
        out(`FAIL ${text}`)
      } else {
        out(kind === 'note' ? `     ${text}` : `ok   ${text}`)
      }
    }
  })
}
read(child.stdout)
read(child.stderr)

// Asked to stop first and killed three seconds later. A main process stuck in a loop ignores the
// request, but Xvfb does not, and an Xvfb that is killed outright leaves its lock file and its
// socket in /tmp for the next run to step around.
let hung = false
const watchdog = setTimeout(() => {
  hung = true
  signalGroup('SIGTERM')
  setTimeout(() => signalGroup('SIGKILL'), 3000)
}, DEADLINE_MS)

child.on('error', (err) => {
  clearTimeout(watchdog)
  cannotRun(
    err.code === 'ENOENT'
      ? 'xvfb-run is not installed. The walk only ever runs under a virtual framebuffer, so the window cannot appear on a real display.'
      : `could not start xvfb-run: ${err.message}`
  )
})

child.on('close', (code, signal) => {
  clearTimeout(watchdog)
  if (hung) {
    problems.push('hung')
    out(`FAIL hung: still running after ${DEADLINE_MS / 1000}s and killed. It was ${lastSaid}`)
  } else if (!reported) {
    // Gone without a verdict: Electron never started, or the process died under the test.
    problems.push('died')
    out(
      `FAIL the app exited without a verdict (${signal ?? `exit code ${code}`}). It was ${lastSaid}`
    )
    for (const line of noise.filter((l) => l.trim() !== '').slice(-15))
      console.log(`       ${line}`)
  } else if (code !== 0 && problems.length === 0) {
    problems.push('exit')
    out(`FAIL the app exited with code ${code} after reporting no problem`)
  }
  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  out(
    problems.length === 0
      ? `passed in ${seconds}s`
      : `${problems.length} problem${problems.length === 1 ? '' : 's'} in ${seconds}s`
  )
  process.exitCode = problems.length === 0 ? 0 : 1
})
