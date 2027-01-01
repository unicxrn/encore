/**
 * Measure the player bar in a real browser engine, without a window.
 *
 *     npm run build
 *     env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE TMPDIR="$PWD/.build-tmp" \
 *       xvfb-run -a --server-args="-screen 0 1920x1080x24" \
 *       node_modules/electron/dist/electron scripts/measure-player-bar.mjs \
 *       --ozone-platform=x11 --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader
 *     SIZES=1121x800 ...     one window size instead of the five
 *
 * A sibling of `measure-top-bar.mjs`, built the same way and for the same reason: the jsdom tests
 * apply no CSS and compute no layout, so every control in this bar is zero pixels wide and
 * nothing can crowd anything. This runs the built renderer in an offscreen window, which is never
 * shown on any desktop, and reads the geometry back out.
 *
 * The bar is a 70px row of three groups: the chart's name, a transport of previous, play, next,
 * repeat and a scrubber between two times, and a right-hand group of the queue, the lane, the
 * volume and the downloads toggle. It holds eleven controls where it held three, in a row that
 * is 748px wide at the minimum window, so the questions are:
 *
 *   height    The row is 70px and must stay 70px. Anything in it that grows the row instead of
 *             fitting inside it takes the height from the view above.
 *   cut       Every control, against the row and against its neighbours. A control whose box
 *             runs outside the row is cut off by it, and two boxes that overlap are one control
 *             drawn over another. This is the line that says nothing was squeezed out.
 *   title     The name box, and how much of the longest real title it shows. The box is a share
 *             of the bar and not the width of its text, on purpose: a name box sized to its own
 *             words would slide the play button along the bar every time the chart changed. So
 *             a long name ends in an ellipsis below a wide window, and this prints by how much.
 *   words     Whether Queue and Lane are drawn as words or as glyphs. They are words while the
 *             bar has room and glyphs below that, and the width where that changes is the one
 *             the stylesheet's container query declares.
 *   seek      The scrubber's width, which is what is left when everything else has its share.
 *   knob      The scrubber's handle, and whether it sits on the track rather than off the end
 *             of it. It is a zero-height box translated by a percentage of its own width, which
 *             is a thing no jsdom test can check.
 *   says      What each control would do or why it cannot, read off the control itself: its
 *             `aria-disabled` and its `title`. Every one is drawn in every state, so this is the
 *             table of what the bar does in the state being measured.
 *   sideways  The bar, or the document, pushed wider than the window.
 *
 * Three states, at every width:
 *
 *   idle      nothing loaded. Every control is drawn and all but repeat, the queue and
 *             downloads are refused, each for a reason it gives.
 *   playing   a chart that really plays, opened from the chart page's Preview tab, which is the
 *             one route to a preview at every width: the chart panel is `display: none` below
 *             the shell's breakpoint. The longest title measured on api.enchor.us on 2026-09-16
 *             (47 characters, "Untouched (live for Like A Version) (Harmonies)"), under an
 *             artist long enough to clip on its own.
 *   the panel the same chart from the chart panel, above the breakpoint. Then the panel is
 *             closed, to see the bar go back to rest: a preview the panel started is handed back
 *             when the panel goes.
 *
 * The playing legs used to print nothing. This file once recorded that a store written after the
 * app had mounted redrew no component in the production bundle, and kept the legs as non-fatal
 * for the day that changed. The renderer was never at fault: the stub below answered one channel
 * with undefined and froze every store in the window (`harness-lib.mjs` has the account, under
 * `remount`). With that fixed in the app the legs are reached, and they are fatal again: a bar
 * that does not follow a preview is the failure this harness is for.
 *
 * It also plays for real. The stub used to hand back a chart file with no bytes in it, so the
 * preview failed in the parser after its name had reached the bar, which was enough while the
 * bar had nothing to do but print a name. A transport needs something to drive, so the chart is
 * `harness-chart.mjs`, twenty seconds of silence under it. That is why this needs WebGL, and why
 * the invocation above carries the ANGLE flags and not `--disable-gpu`.
 *
 * It writes a PNG of each state into `.build-tmp/player-bar/`, which is for looking at.
 *
 * The queue is not here. Nothing in the app starts one yet, so no press reaches it:
 * `measure-queue.mjs` drives the bar's queue states through the controller instead.
 *
 * What it touches: `.build-tmp/player-bar/` and a throwaway user-data directory. No network, no
 * catalogue, no library, no settings: the preload it writes answers every call from memory.
 */

import { app, BrowserWindow } from 'electron'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { buttonLabelled, clickNav, evalIn, exitOnFailure, sleep, waitFor } from './harness-lib.mjs'
import { CHART, SONG_INI, silentWav } from './harness-chart.mjs'
import { BAR_SHAPE, reportBar } from './harness-bar.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const shots = path.join(here, '..', '.build-tmp', 'player-bar')
fs.mkdirSync(shots, { recursive: true })

const SIZES = (process.env.SIZES || '960x800,1120x800,1121x800,1280x800,1920x1080')
  .split(',')
  .map((s) => s.trim().split('x').map(Number))

const APP_VERSION = JSON.parse(
  fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8')
).version

/** Long enough to still be playing after every reading taken of it. */
const WAV = silentWav(20)

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'encore-playerbar-'))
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
  // This build's own version, read out of package.json. Any other value is a launch after an
  // update, and the What's new panel then opens over the whole window: nothing measured here
  // minds, since layout does not care what is drawn on top of it, but every picture this
  // harness takes would be a picture of that panel.
  lastSeenVersion: ${JSON.stringify(APP_VERSION)}
}

// One chart, named the longest way a real chart is named. Both lines of the bar's name box are
// over-long on purpose: the title is the 47-character one measured on api.enchor.us, and the
// artist under it is longer still, because the box is sized by the wider of the two.
const record = {
  path: '/library/long',
  chartType: 'folder',
  name: 'Untouched (live for Like A Version) (Harmonies)',
  artist: 'The Veronicas And A Deliberately Overlong Credited Guest Artist',
  album: 'A Studio Album With A Title Nobody Would Choose For A Narrow Column',
  genre: 'Rock',
  year: 2024,
  charter: 'ACharterWhoseHandleIsAlsoUnreasonablyLong',
  diffGuitar: 4,
  diffBass: 3,
  diffDrums: 5,
  songLength: 196000,
  albumArtMd5: null,
  instruments: ['guitar'],
  noteCounts: [{ instrument: 'guitar', difficulty: 'expert', count: 2487 }],
  maxNps: [{ instrument: 'guitar', difficulty: 'expert', nps: 14.1 }],
  hasSoloSections: true,
  has2xKick: false,
  hasVideo: true,
  hasBackground: true,
  hasAlbumArt: true,
  hasLyrics: true,
  // The chart page prints short forms of these, and reads them without a guard.
  folderHash: 'f'.repeat(40),
  chartHash: 'c'.repeat(43),
  tempoMapHash: 't'.repeat(32),
  cloneHeroChecksum: 'd'.repeat(32),
  modifiedTime: 1767225600000,
  scanVersion: 1
}

const answers = {
  settingsGet: () => settings,
  catalogQuery: () => [record],
  catalogCount: () => 1,
  catalogFacets: () => ({ artists: [], genres: [], charters: [], years: [] }),
  issuesLast: () => [],
  playSummaries: () => [],
  playLifetime: () => ({ available: false, reason: 'noFile', entries: [] }),
  existsByMeta: (keys) => (Array.isArray(keys) ? keys.map(() => false) : []),
  downloadList: () => [],
  favouritesList: () => [],
  setlistsList: () => [],
  playStatus: () => ({ available: false, reason: 'noFile', path: null, playCount: 0 }),
  appUpdateStatus: () => ({ state: 'idle' }),
  // A chart that parses and plays, so the transport has something to drive.
  chartReadFiles: () => [
    { fileName: 'notes.chart', data: new TextEncoder().encode(${JSON.stringify(CHART)}) },
    { fileName: 'song.ini', data: new TextEncoder().encode(${JSON.stringify(SONG_INI)}) },
    { fileName: 'song.wav', data: new Uint8Array(Buffer.from(${JSON.stringify(WAV.toString('base64'))}, 'base64')) }
  ],
  // Unanswered this resolves undefined, and PreviewPane's "'lines' in lyrics" guard only
  // excludes null, so the Preview tab took the whole chart page down with it.
  chartLyricLines: () => ({ none: 'No vocals track in this chart' })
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
// Software WebGL, never the machine's driver. A preview has no lane without it, and the harness
// asking for `disable-gpu` here would override the invocation's own ANGLE flags.
app.commandLine.appendSwitch('enable-unsafe-swiftshader')

exitOnFailure('measure-player-bar')

/** The bar's own Play or Pause, which is not the only button in the window with that name. */
const BAR_PLAY = `document.querySelector('.playerbar .transport button.play')`
const BAR_SAYS = `${BAR_PLAY}.getAttribute('aria-label')`
/** What the bar's two times read, which is how a seek is seen to have landed. */
const BAR_TIMES = `[...document.querySelectorAll('.playerbar .transport .time')].map((e) => e.textContent.trim()).join(' / ')`

// Electron quits when the last window closes, and each size's window is destroyed before the next
// one is made. Without this the quit begins between the two and the next load is cancelled.
app.on('window-all-closed', () => {})

app.whenReady().then(async () => {
  let clean = true
  for (const [width, height] of SIZES) {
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
    const shot = async (name) => {
      await sleep(300)
      const image = await win.webContents.capturePage()
      fs.writeFileSync(path.join(shots, `${width}x${height}-${name}.png`), image.toPNG())
    }
    await win.loadFile(path.join(here, '..', 'out', 'renderer', 'index.html'))
    await waitFor(win, `document.querySelector('.playerbar .row')`, { what: 'the player bar' })
    await sleep(600)

    console.log(`window ${width}x${height}`)
    clean = reportBar('idle', await evalIn(win, BAR_SHAPE)) && clean
    await shot('idle')

    // Library, then the chart, then its Preview tab, then Play. The chart panel is not in this
    // path on purpose: below the shell's breakpoint there is no panel to press Play in.
    await clickNav(win, 'Library')
    await waitFor(win, `document.querySelector('.table .row')`, { what: 'a row in Library' })
    // A double-click is the row's way straight to the chart page, at any width.
    await evalIn(
      win,
      `document.querySelector('.table .row').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })), 1`
    )
    await waitFor(win, `document.querySelector('#tab-preview')`, {
      what: "the chart page's Preview tab"
    })
    await evalIn(win, `document.querySelector('#tab-preview').click(), 1`)
    const play = buttonLabelled('Play preview')
    await waitFor(win, play, { what: "the Preview tab's Play" })
    await evalIn(win, `${play}.click(), 1`)
    // The bar's own button turning to Pause is the bar following a preview it did not start,
    // which is the thing that used not to happen at all.
    await waitFor(win, `${BAR_SAYS} === 'Pause preview'`, {
      what: "the bar's play button to read Pause, which is the bar following the chart page's preview",
      context: `${BAR_SAYS} + ', bar says ' + (document.querySelector('.playerbar .now .title')?.textContent ?? 'nothing') + ', page says ' + (document.querySelector('.stage .state')?.textContent ?? 'nothing')`
    })
    await sleep(1200)
    clean = reportBar('playing, from the chart page', await evalIn(win, BAR_SHAPE)) && clean
    await shot('playing-page')

    // The transport, driven from the bar and read back off the bar: pause, play, then a press
    // three quarters of the way along the scrubber.
    await evalIn(win, `${BAR_PLAY}.click(), 1`)
    await waitFor(win, `${BAR_SAYS} === 'Play preview'`, {
      what: "the bar's Pause to pause the preview"
    })
    const pausedAt = await evalIn(win, BAR_TIMES)
    await evalIn(win, `${BAR_PLAY}.click(), 1`)
    await waitFor(win, `${BAR_SAYS} === 'Pause preview'`, {
      what: "the bar's Play to resume the preview"
    })
    await evalIn(
      win,
      `(() => {
        const seek = document.querySelector('.playerbar .seek')
        const b = seek.getBoundingClientRect()
        seek.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: b.left + b.width * 0.75, clientY: b.top + b.height / 2 }))
      })(), 1`
    )
    await sleep(700)
    console.log(
      `    transport     paused at ${pausedAt}; after a press at 75% of the scrubber it reads ${await evalIn(win, BAR_TIMES)} and the button says "${await evalIn(win, BAR_SAYS)}"`
    )
    // Previous, which with no queue is "back to the start".
    await evalIn(
      win,
      `document.querySelector('.playerbar .transport button[aria-label="Previous"]').click(), 1`
    )
    await sleep(700)
    console.log(
      `    previous      then reads ${await evalIn(win, BAR_TIMES)}, "${await evalIn(win, BAR_SAYS)}"`
    )

    // And again through the chart panel, which is the other surface that can start a preview and
    // the one most previews come from. Above the shell's breakpoint only: below it the column is
    // `display: none` and has no Play button.
    //
    // The panel is drawn on demand, so there is none to ask about until a chart is selected. A
    // press on a row is what selects one, and where it lands is the answer: the panel where the
    // shell's media query lets it be drawn, and the chart page where it does not. So the row is
    // pressed and the panel's own display is read afterwards, which keeps the breakpoint written
    // down once, in App.svelte.
    await clickNav(win, 'Library')
    await waitFor(win, `document.querySelector('.table .row')`, { what: 'a row in Library' })
    // Leaving the chart page took its pane with it, and the pane's preview with the pane.
    await waitFor(
      win,
      `${BAR_SAYS} === 'Play preview' && document.querySelector('.playerbar .now .title.resting')`,
      {
        what: 'the bar to go back to rest when the chart page that held the preview is left'
      }
    )
    await evalIn(win, `document.querySelector('.table .row').click(), 1`)
    await sleep(600)
    const rail = `document.querySelector('.rail')`
    if (await evalIn(win, `!!${rail} && getComputedStyle(${rail}).display !== 'none'`)) {
      await waitFor(win, `document.querySelector('.rail .preview button.play')`, {
        what: "the chart panel's Play"
      })
      await shot('panel-still')
      await evalIn(win, `document.querySelector('.rail .preview button.play').click(), 1`)
      await waitFor(win, `${BAR_SAYS} === 'Pause preview'`, {
        what: "the bar's play button to read Pause, which is the bar following the chart panel's preview",
        timeoutMs: 20000
      })
      await sleep(1200)
      clean = reportBar('playing, from the chart panel', await evalIn(win, BAR_SHAPE)) && clean
      await shot('playing-panel')

      // Closing the panel hands the preview back, and the bar has to say so.
      await evalIn(win, `document.querySelector('.rail button.close').click(), 1`)
      await waitFor(win, `document.querySelector('.app > .rail') === null`, {
        what: 'the chart panel to close'
      })
      await waitFor(win, `document.querySelector('.playerbar .now .title.resting')`, {
        what: 'the bar to go back to rest when the panel that held the preview is closed'
      })
      console.log('    hand-back     the panel closed and the bar went back to rest')
    } else {
      console.log('  the chart panel is not drawn at this width, so there is no panel leg')
    }
    win.destroy()
  }
  console.log(`images in ${shots}`)
  app.exit(clean ? 0 : 1)
})
