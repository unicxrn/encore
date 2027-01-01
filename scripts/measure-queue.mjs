/**
 * Play a queue for real: the player bar, its own lane, and the controller, in a real engine.
 *
 *     env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE TMPDIR="$PWD/.build-tmp" \
 *       xvfb-run -a --server-args="-screen 0 1920x1080x24" \
 *       node_modules/electron/dist/electron scripts/measure-queue.mjs \
 *       --ozone-platform=x11 --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader
 *
 *     THEME=light ...    the same run on a Light window (or midnight), for the pictures: the
 *                        lane is a dark surface in every theme and the bar around it is not
 *
 * Why this harness and not a test. The queue's rules are tested where they live, against a fake
 * player, and those tests cannot say the three things the queue actually rests on: that a chart
 * plays in an element nobody is looking at, that the real player's "ended" starts the next
 * chart, and that disposing one player and making another inside that event leaves something
 * that still draws. jsdom has no WebGL, no audio clock and no layout. This has all three.
 *
 * Why it does not boot the app. Nothing in the app starts a queue yet: the views that will are a
 * later change, so there is no button for a harness to press. Like `measure-lane-skin.mjs`, this
 * boots the pieces instead. The real `PlayerBar`, compiled by the real Svelte compiler, mounted
 * in a box that stands in for App's `.foot`; the real controller beside it; and `playCharts`,
 * the call a view will make, handed library charts whose files come from a stubbed bridge. On
 * the day a view has a Play all, the same legs belong in `measure-player-bar.mjs`, pressed.
 *
 * The queue is four charts, five seconds each, and two of them are broken on purpose:
 *
 *     A   plays
 *     B   its files cannot be read (the folder is gone)
 *     C   reads, and has no guitar track to play
 *     D   plays
 *
 * What it prints, each line with a verdict, and exits non-zero if any is wrong:
 *
 *   starts        `playCharts` puts A in the bar's own lane, with no surface anywhere.
 *   lane          the Lane toggle shows the highway, and the highway has a lane drawn in it:
 *                 how much of the frame is lane floor and how much the black beside it, read
 *                 off a capture of the page.
 *   hidden        with the lane hidden again the chart goes on playing, which is the whole
 *                 reason the bar holds a viewport of its own.
 *   advances      A ends and D is playing: B and C were stepped over, each with its reason
 *                 kept, and the queue button owns up to it.
 *   ends          D ends and the queue stops there, the last chart still loaded.
 *   repeat        turning repeat on at that moment starts A.
 *   next          Next from A lands on D, over the two that will not load.
 *   previous      Previous from D, inside three seconds, lands on A the same way backwards.
 *   interrupted   a preview opened on a surface takes over: the bar names it, the lane goes,
 *                 and the queue waits where it was.
 *   handed back   the surface goes away and nothing starts playing on its own.
 *   resumed       Play picks the queue back up, part way through the chart it was on.
 *   bar           the bar's geometry with a queue of twelve in it, at the five widths the bar
 *                 has in the five windows `measure-player-bar.mjs` uses, through the same reader.
 *
 * It writes PNGs into `.build-tmp/queue/`, which are for looking at.
 *
 * What it touches: `.build-tmp/queue/` and a throwaway user-data directory. It fetches the
 * package's note sprites from static.enchor.us, which is what the app does when a preview opens.
 * WebGL is ANGLE over SwiftShader, as in `measure-lane-skin.mjs` and for the same reason.
 */
import { app, BrowserWindow } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { compile } from 'svelte/compiler'
import { evalIn, exitOnFailure, sleep, waitFor } from './harness-lib.mjs'
import { CHART, SONG_INI, silentWav } from './harness-chart.mjs'
import { BAR_SHAPE, reportBar } from './harness-bar.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.dirname(here)
/** The bar's width in a 960, 1120, 1121, 1280 and 1920 window: the window less the sidebar. */
const BAR_WIDTHS = [748, 908, 909, 1068, 1708]
const START_WIDTH = 1068
/** The theme the page is drawn in. Violet is the root's own and needs no attribute. */
const THEME = process.env.THEME || ''
const out = path.join(root, '.build-tmp', THEME ? `queue-${THEME}` : 'queue')
fs.mkdirSync(out, { recursive: true })

/** Svelte for esbuild. The components are the app's own; compiling them here keeps them so. */
const sveltePlugin = {
  name: 'svelte',
  setup(b) {
    b.onLoad({ filter: /\.svelte$/ }, async (args) => {
      const source = await fs.promises.readFile(args.path, 'utf8')
      const { js } = compile(source, { filename: args.path, css: 'injected', generate: 'client' })
      return { contents: js.code, loader: 'js' }
    })
  }
}

const lib = (file) => JSON.stringify(path.join(root, 'src/renderer/src/lib', file))
const entry = path.join(out, 'entry.mjs')
fs.writeFileSync(
  entry,
  `import { mount } from 'svelte'
import { get } from 'svelte/store'
import PlayerBar from ${lib('components/PlayerBar.svelte')}
import * as controller from ${lib('stores/preview-controller.ts')}
import { playCharts, chartQueueEntry } from ${lib('preview/queue-entry.ts')}
window.harness = { mount, get, PlayerBar, controller, playCharts, chartQueueEntry }
`
)

await build({
  entryPoints: [entry],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  outfile: path.join(out, 'bundle.js'),
  plugins: [sveltePlugin],
  // The app version is injected by the app's own build; the bar does not read it, but a module
  // it imports does.
  define: { __APP_VERSION__: JSON.stringify('0.0.0') },
  logLevel: 'warning'
})

const tokens = fs.readFileSync(path.join(root, 'src/renderer/src/lib/tokens.css'), 'utf8')
const font = (name) =>
  `<link rel="stylesheet" href="${new URL(`file://${path.join(root, 'node_modules/@fontsource', name)}`).href}">`
/** Long enough to interrupt part way through, short enough that four of them are a short run. */
const SECONDS = 5
const WAV = silentWav(SECONDS).toString('base64')

/** A chart with no guitar in it, for the entry whose record promises a track it does not have. */
const NO_GUITAR = CHART.replace('[ExpertSingle]', '[ExpertKeyboard]').replace(
  '[ExpertGHLGuitar]',
  '[HardKeyboard]'
)

const page = `<!doctype html>
<html${THEME ? ` data-theme="${THEME}"` : ''}>
<meta charset="utf-8">
${['archivo/400.css', 'archivo/500.css', 'archivo/600.css', 'archivo/700.css', 'jetbrains-mono/400.css', 'jetbrains-mono/500.css'].map(font).join('\n')}
<style>${tokens}</style>
<style>
  /* A window's worth of nothing with the bar at the bottom of it, in a box that is positioned
     the way App's own is: the bar's panels and its lane anchor to this and not to the bar. */
  html, body { margin: 0; height: 100%; background: var(--ground-1); }
  .app { display: flex; flex-direction: column; height: 100%; }
  .stage { flex: 1; position: relative; }
  .surface { position: absolute; left: 24px; top: 24px; width: 320px; height: 180px; }
  .surface chart-preview-player { display: block; width: 100%; height: 100%; }
  .foot { position: relative; width: ${START_WIDTH}px; }
</style>
<script>
  // The bridge, answered from memory. Everything the bar's stores ask at start-up resolves to
  // nothing in particular; the one channel that matters here is the chart read.
  const text = (s) => new TextEncoder().encode(s)
  const wav = Uint8Array.from(atob(${JSON.stringify(WAV)}), (c) => c.charCodeAt(0))
  const playable = () => [
    { fileName: 'notes.chart', data: text(${JSON.stringify(CHART)}) },
    { fileName: 'song.ini', data: text(${JSON.stringify(SONG_INI)}) },
    { fileName: 'song.wav', data: wav.slice() }
  ]
  const answers = {
    settingsGet: () => ({ previewVolume: 50, libraryFolders: [], waitingArtists: [] }),
    downloadList: () => [],
    chartReadFiles: ({ path }) => {
      if (path.endsWith('/gone')) throw new Error('The chart folder is gone')
      if (path.endsWith('/no-guitar')) {
        return [
          { fileName: 'notes.chart', data: text(${JSON.stringify(NO_GUITAR)}) },
          { fileName: 'song.ini', data: text(${JSON.stringify(SONG_INI)}) },
          { fileName: 'song.wav', data: wav.slice() }
        ]
      }
      return playable()
    }
  }
  window.encore = new Proxy({}, {
    get(_t, key) {
      if (typeof key !== 'string') return undefined
      if (key === 'platform') return 'linux'
      if (key.startsWith('on')) return () => () => {}
      return (...args) => {
        try { return Promise.resolve(answers[key] ? answers[key](...args) : undefined) }
        catch (err) { return Promise.reject(err) }
      }
    }
  })
</script>
<div class="app"><div class="stage"></div><div class="foot" id="foot"></div></div>
<script src="bundle.js"></script>
`
fs.writeFileSync(path.join(out, 'index.html'), page)

app.commandLine.appendSwitch('enable-unsafe-swiftshader')
exitOnFailure('measure-queue')

/** A library chart as the catalog would hand it over, with a guitar track at Expert. */
const RECORD = (name, folder) =>
  `({ kind: 'local', record: { path: '/q/${folder}', chartType: 'folder', name: ${JSON.stringify(name)}, artist: 'Harness', albumArtMd5: null, noteCounts: [{ instrument: 'guitar', difficulty: 'expert', count: 19 }] } })`

const TITLE = `document.querySelector('.playerbar .now .title')?.textContent.trim()`
const PLAY_SAYS = `document.querySelector('.playerbar .transport button.play').getAttribute('aria-label')`
const QUEUE = `window.harness.get(window.harness.controller.queue)`
const STATE = `window.harness.get(window.harness.controller.playerState)`
const HOST = `window.harness.get(window.harness.controller.previewHost)`
const press = (label) =>
  `document.querySelector('.playerbar button[aria-label="${label}"]').click(), 1`
/** The bar's own answer to "what is playing, and is it": title, and the play button's name. */
const playingAs = (title) =>
  `${TITLE} === ${JSON.stringify(title)} && ${PLAY_SAYS} === 'Pause preview'`

app.whenReady().then(async () => {
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'encore-queue-')))
  const win = new BrowserWindow({
    show: false,
    width: 1760,
    height: 520,
    webPreferences: { offscreen: true, backgroundThrottling: false }
  })
  win.webContents.setFrameRate(30)
  await win.loadFile(path.join(out, 'index.html'))
  await evalIn(
    win,
    `window.harness.mount(window.harness.PlayerBar, { target: document.getElementById('foot') }), 1`
  )
  await waitFor(win, `document.querySelector('.playerbar .lane .viewport')`, {
    what: "the bar and its own lane's viewport"
  })
  await evalIn(win, `document.fonts.ready.then(() => 1)`)

  let clean = true
  const say = (leg, ok, detail) => {
    if (!ok) clean = false
    console.log(`  ${leg.padEnd(13)} ${ok ? 'ok  ' : 'WRONG'} ${detail}`)
  }
  /**
   * A picture of the page as it is now, and not as it was a moment ago.
   *
   * An offscreen window hands back the last frame it composited, and with a WebGL canvas being
   * drawn in software that frame can be several hundred milliseconds old: the first Light run
   * of this harness photographed the page from before the lane was shown and called a blank
   * white rectangle 100% lit. So the capture waits for two animation frames after the page has
   * settled, and anything measured off a picture is retried through `until`.
   */
  const shot = async (name, until = () => true) => {
    let image
    for (let attempt = 0; attempt < 10; attempt++) {
      await sleep(400)
      await evalIn(
        win,
        `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))`
      )
      image = await win.webContents.capturePage()
      if (until(image)) break
    }
    fs.writeFileSync(path.join(out, `${name}.png`), image.toPNG())
    return image
  }

  console.log('a queue of four, two of which will not load')
  await evalIn(
    win,
    `window.harness.playCharts([${RECORD('Queue A', 'a')}, ${RECORD('Queue B', 'gone')}, ${RECORD('Queue C', 'no-guitar')}, ${RECORD('Queue D', 'd')}]).then(() => 1)`
  )
  await waitFor(win, playingAs('Queue A'), {
    what: 'Queue A to be playing in the bar',
    context: `${TITLE} + ' / ' + ${PLAY_SAYS} + ' / ' + ${STATE}`
  })
  say(
    'starts',
    (await evalIn(win, HOST)) === 'bar' &&
      (await evalIn(
        win,
        `document.querySelector('.playerbar .lane .viewport chart-preview-player') !== null`
      )),
    `"${await evalIn(win, TITLE)}" is in the bar's own lane; track "${await evalIn(win, `document.querySelector('.playerbar .now .track-name').textContent.trim()`)}"`
  )

  // The lane: off until asked for, and with a highway in it when it is.
  const hiddenBefore = await evalIn(
    win,
    `getComputedStyle(document.querySelector('.playerbar .lane')).visibility`
  )
  await evalIn(win, press('Lane'))
  await waitFor(win, `document.querySelector('.playerbar .lane.shown')`, {
    what: 'the lane to show when its toggle is pressed'
  })
  const frame = await evalIn(
    win,
    `(() => { const b = document.querySelector('.playerbar .lane .frame').getBoundingClientRect(); return { x: Math.round(b.left) + 1, y: Math.round(b.top) + 1, width: Math.round(b.width) - 2, height: Math.round(b.height) - 2 } })()`
  )
  /**
   * What the frame holds, read off a capture: how much of it is the lane's lit floor, and how
   * much is the black the renderer clears to.
   *
   * Both, because either alone can be had by accident. A page that has not drawn the lane yet
   * is all one colour, which on a Light window is all "lit" and on a dark one all "dark"; a
   * drawn lane is mostly floor with a black wedge either side of its far end, in any theme,
   * because the highway is a dark surface whatever the window is. BGRA, a row at a time; a
   * capture lifts black by a few levels, hence the floors.
   */
  const laneIn = (image) => {
    const bitmap = image.crop(frame).toBitmap()
    let floor = 0
    let black = 0
    for (let i = 0; i < bitmap.length; i += 4) {
      const sum = bitmap[i] + bitmap[i + 1] + bitmap[i + 2]
      if (sum <= 15) black++
      else if (sum >= 60 && sum <= 400) floor++
    }
    const pixels = bitmap.length / 4
    return { floor: floor / pixels, black: black / pixels }
  }
  const drawn = (image) => {
    const { floor, black } = laneIn(image)
    return floor > 0.4 && black > 0.05
  }
  const seen = laneIn(await shot('lane-shown', drawn))
  say(
    'lane',
    hiddenBefore === 'hidden' && seen.floor > 0.4 && seen.black > 0.05,
    `was ${hiddenBefore}; shown, ${Math.round(seen.floor * 100)}% of its ${frame.width}x${frame.height} frame is lane floor and ${Math.round(seen.black * 100)}% the black either side of its far end`
  )

  await evalIn(win, press('Lane'))
  await sleep(300)
  const before = await evalIn(
    win,
    `window.harness.get(window.harness.controller.progress)?.currentMs ?? -1`
  )
  await sleep(600)
  const after = await evalIn(
    win,
    `window.harness.get(window.harness.controller.progress)?.currentMs ?? -1`
  )
  say(
    'hidden',
    (await evalIn(
      win,
      `getComputedStyle(document.querySelector('.playerbar .lane')).visibility`
    )) === 'hidden' && after > before,
    `the lane is hidden and the chart moved on from ${Math.round(before)}ms to ${Math.round(after)}ms`
  )

  // A runs out. B cannot be read and C has no guitar track, so the next thing playing is D.
  await waitFor(win, playingAs('Queue D'), {
    what: 'Queue D to be playing after A ended and B and C would not load',
    timeoutMs: 20000,
    context: `${TITLE} + ' / ' + ${STATE} + ' / index ' + ${QUEUE}.index`
  })
  const failed = await evalIn(win, `[...${QUEUE}.failed].map(([id, why]) => id + ': ' + why)`)
  say(
    'advances',
    failed.length === 2 &&
      (await evalIn(win, `${QUEUE}.index`)) === 3 &&
      (await evalIn(win, `document.querySelector('.playerbar .chip.warn') !== null`)),
    `D is playing; stepped over ${failed.join(' | ')}`
  )
  console.log(
    `                    announced: "${await evalIn(win, `document.querySelector('.playerbar [role=status]').textContent`)}"`
  )
  await evalIn(win, `document.querySelector('.playerbar .chip[aria-expanded]').click(), 1`)
  await waitFor(win, `document.querySelector('.playerbar .panel .row')`, {
    what: 'the queue list to open'
  })
  await sleep(400)
  await shot('queue-list')
  await evalIn(win, `document.querySelector('.playerbar .chip[aria-expanded]').click(), 1`)

  await waitFor(win, `${STATE} === 'ended'`, { what: 'Queue D to end', timeoutMs: 20000 })
  await sleep(500)
  say(
    'ends',
    (await evalIn(win, TITLE)) === 'Queue D' &&
      (await evalIn(win, `${QUEUE}.active`)) === true &&
      (await evalIn(
        win,
        `document.querySelector('.playerbar button[aria-label="Next"]').getAttribute('aria-disabled')`
      )) === 'true',
    `the queue stopped on "${await evalIn(win, TITLE)}", still loaded; Next says "${await evalIn(win, `document.querySelector('.playerbar button[aria-label="Next"]').title`)}"`
  )

  await evalIn(win, press('Repeat'))
  await waitFor(win, playingAs('Queue A'), {
    what: 'Queue A to start when repeat is turned on at the end of the queue',
    timeoutMs: 20000
  })
  say('repeat', true, 'turning repeat on at the end of the queue started A')
  await evalIn(win, press('Repeat'))

  await evalIn(win, press('Next'))
  await waitFor(win, playingAs('Queue D'), {
    what: 'Next from A to land on D, over the two that will not load',
    timeoutMs: 20000
  })
  say('next', (await evalIn(win, `${QUEUE}.index`)) === 3, 'Next from A landed on D')

  await evalIn(win, press('Previous'))
  await waitFor(win, playingAs('Queue A'), {
    what: 'Previous from D to land on A, over the two that will not load',
    timeoutMs: 20000
  })
  say('previous', (await evalIn(win, `${QUEUE}.index`)) === 0, 'Previous from D landed on A')

  // A preview played by hand, on a surface, part way through A.
  await evalIn(win, press('Lane'))
  await sleep(1200)
  await evalIn(
    win,
    `(async () => {
      const h = window.harness
      const surface = document.createElement('div')
      surface.className = 'surface'
      document.querySelector('.stage').appendChild(surface)
      window.handBack = h.controller.registerViewport(surface)
      const request = await h.chartQueueEntry(${RECORD('By hand', 'hand')}).request()
      await h.controller.openPreview(request)
      return 1
    })()`
  )
  await waitFor(win, playingAs('By hand'), { what: 'the preview played by hand to be playing' })
  const waiting = await evalIn(
    win,
    `({ index: ${QUEUE}.index, active: ${QUEUE}.active, at: Math.round(${QUEUE}.resumeAt) })`
  )
  say(
    'interrupted',
    waiting.active === false &&
      waiting.index === 0 &&
      waiting.at > 0 &&
      (await evalIn(win, HOST)) === 'surface' &&
      (await evalIn(win, `document.querySelector('.playerbar .lane.shown') === null`)),
    `the bar names "By hand", the lane is gone, and the queue waits on entry ${waiting.index + 1} at ${waiting.at}%; Lane says "${await evalIn(win, `document.querySelector('.playerbar button[aria-label="Lane"]').title`)}"`
  )
  await shot('interrupted')

  await evalIn(win, `window.handBack(), document.querySelector('.surface').remove(), 1`)
  await sleep(1500)
  say(
    'handed back',
    (await evalIn(win, STATE)) === 'idle' &&
      (await evalIn(win, TITLE)) === 'Queue A' &&
      (await evalIn(win, PLAY_SAYS)) === 'Play preview',
    `a second and a half later nothing is playing, and the bar names "${await evalIn(win, TITLE)}" with Play live`
  )
  await shot('waiting')

  await evalIn(win, `document.querySelector('.playerbar .transport button.play').click(), 1`)
  await waitFor(win, playingAs('Queue A'), { what: 'Play to pick the queue back up on A' })
  const resumedAt = await evalIn(
    win,
    `window.harness.get(window.harness.controller.progress)?.currentMs ?? 0`
  )
  say(
    'resumed',
    resumedAt > 300 &&
      (await evalIn(win, `document.querySelector('.playerbar .lane.shown') !== null`)),
    `A picked up ${Math.round(resumedAt)}ms in, and the lane came back with it`
  )

  // The bar's geometry with a queue in it: twelve charts under the longest real title.
  console.log('the bar, with a queue of twelve')
  const LONG = 'Untouched (live for Like A Version) (Harmonies)'
  await evalIn(
    win,
    `window.harness.playCharts(Array.from({ length: 12 }, (_, i) => ({ kind: 'local', record: { path: '/q/' + i, chartType: 'folder', name: ${JSON.stringify(LONG)}, artist: 'The Veronicas And A Deliberately Overlong Credited Guest Artist', albumArtMd5: null, noteCounts: [{ instrument: 'guitar', difficulty: 'expert', count: 19 }] } })), 4).then(() => 1)`
  )
  await waitFor(win, playingAs(LONG), { what: 'the queue of twelve to be playing' })
  for (const width of BAR_WIDTHS) {
    await evalIn(win, `document.getElementById('foot').style.width = '${width}px', 1`)
    await sleep(250)
    clean = reportBar(`bar ${width}px`, await evalIn(win, BAR_SHAPE)) && clean
    await shot(`bar-${width}`)
  }

  console.log(`images in ${out}`)
  app.exit(clean ? 0 : 1)
})
