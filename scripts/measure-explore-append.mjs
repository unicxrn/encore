/**
 * Measure Explore's load-as-you-scroll in a real browser engine, without a window.
 *
 *     npm run build
 *     node_modules/electron/dist/electron scripts/measure-explore-append.mjs
 *     SIZE=1920x1080 node_modules/electron/dist/electron scripts/measure-explore-append.mjs
 *
 * The jsdom tests cannot answer this: they apply no CSS and compute no layout, so the list has no
 * height, nothing overflows and nothing can scroll. This runs the built renderer in an offscreen
 * window, which is never shown on any desktop but keeps producing frames, and reads the numbers
 * back out. Frames are the point: a window that is merely hidden produces none, and without them
 * Chromium dispatches no scroll events and runs no intersection observers, so everything measured
 * here would read as broken whatever the code did.
 *
 * It found this, at 1920x1080: the first 25 charts were 889px of grid in a box 889px tall, so the
 * list could not be scrolled, no scroll event was ever fired, and auto-append (which waited for
 * one) never ran. At 1280x800 the same page was 1219px in a 609px box and it worked, which is how
 * that shipped. Window size is the variable, so pass a few.
 *
 * What it touches: the live Chorus Encore API, a handful of requests against a budget of 50 a
 * minute, and a throwaway user-data directory. Not the catalogue, not the library, not settings:
 * the preload it writes below answers every call from memory.
 */
import { app, BrowserWindow } from 'electron'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { evalIn, exitOnFailure, openExplore, sleep } from './harness-lib.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

const [width, height] = (process.env.SIZE || '1280x800').split('x').map(Number)
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'encore-measure-'))
const preloadPath = path.join(scratch, 'preload.cjs')
fs.writeFileSync(
  preloadPath,
  `const settings = {
  libraryFolders: ['/nonexistent'],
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
  existsByMeta: (keys) => (Array.isArray(keys) ? keys.map(() => false) : []),
  downloadList: () => [],
  favouritesList: () => [],
  setlistsList: () => [],
  // The real PlayDataStatus shape. Home's play panel asks this before it draws anything, and
  // an unavailable answer is the branch that costs nothing: no aggregate is fetched behind it.
  playStatus: () => ({ available: false, reason: 'noFile', path: null, playCount: 0 }),
  appUpdateStatus: () => ({ state: 'idle' })
}
window.encore = new Proxy(
  {},
  {
    get(_target, key) {
      if (typeof key !== 'string') return undefined
      // A value rather than a call: Explore's rows read this one synchronously, to decide
      // whether scan-chart's badVideo is a fault here or a note about somewhere else.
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

exitOnFailure('measure-explore-append')

/** What the list is, as layout has it. The sentinel is the button at the end. */
const SHAPE = `(() => {
  const table = document.querySelector('.table')
  const sentinel = document.querySelector('button.more')
  const box = table.getBoundingClientRect()
  return {
    items: document.querySelectorAll('.card, .row').length,
    boxHeight: table.clientHeight,
    contentHeight: table.scrollHeight,
    offset: table.scrollTop,
    canScroll: table.scrollHeight > table.clientHeight,
    // Positive means the end of the list sits inside the 400px the observer looks ahead by,
    // which is where another page is meant to be on its way.
    endInsideLookaheadBy: sentinel
      ? Math.round(box.bottom + 400 - sentinel.getBoundingClientRect().top)
      : null
  }
})()`

app.whenReady().then(async () => {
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

  // The grid, by name. It is the layout this file exists for: a page of cards is shorter than a
  // page of rows, so it is the one whose first page can fail to overflow its box, which is the
  // failure described at the head of this file. Explore opened in the grid by default when this
  // was written and opens in the list now, so the default no longer chooses it.
  await openExplore(win, { mode: 'Grid' })
  // Long enough for the pages that fill the first screen to land.
  await sleep(4000)

  console.log(`window ${width}x${height}`)
  const first = await evalIn(win, SHAPE)
  console.log('first screen  ', JSON.stringify(first))

  // A user's scroll rather than a jump to the end: 120px a frame, which is about a wheel notch.
  await evalIn(
    win,
    `window.__step = () => new Promise((done) => requestAnimationFrame(() => {
      const t = document.querySelector('.table')
      t.scrollTop = Math.min(t.scrollTop + 120, t.scrollHeight - t.clientHeight)
      done(t.scrollTop)
    }))
    1`
  )
  for (let i = 0; i < 60; i++) await evalIn(win, `window.__step()`)
  await sleep(4000)
  const after = await evalIn(win, SHAPE)
  console.log('after scrolling', JSON.stringify(after))
  console.log(
    !first.canScroll
      ? '  verdict       the first page filled the box exactly, so nothing could scroll and no' +
          ' append could be asked for. That is the finding this harness exists for.'
      : after.items > first.items
        ? `  verdict       appended, ${first.items} items became ${after.items}`
        : '  verdict       the list scrolled and no item was added. An appended page lands in the' +
          ' `results` store, which does not re-render a mounted component in this build (see' +
          ' `remount` in harness-lib.mjs), so this cannot tell a missed observer from that.'
  )

  app.exit(0)
})
