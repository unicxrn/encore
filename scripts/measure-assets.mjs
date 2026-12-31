/**
 * Measure Asset Studio in a real engine, without a window.
 *
 *     npm run build
 *     env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE TMPDIR="$PWD/.build-tmp" \
 *       xvfb-run -a --server-args="-screen 0 1920x1080x24" \
 *       node_modules/electron/dist/electron scripts/measure-assets.mjs \
 *       --ozone-platform=x11 --disable-gpu --disable-software-rasterizer
 *
 * The jsdom tests cannot answer any of this. They apply no CSS and compute no layout, so every
 * row is zero pixels wide and nothing can run out of room. This runs the built renderer in an
 * offscreen window and reads the geometry back.
 *
 * The view is two panes, and it is drawn two ways: on the whole library, which is what the
 * sidebar opens, and on a Library selection, which is what Library's "Fetch missing assets"
 * opens. Both are measured at every width, with a chart open in the inspector, because the
 * inspector's fixed width is what the list is left with.
 *
 * The questions, and why each one is here rather than in a test:
 *
 *   sideways    Anything wider than the box that holds it: the document, the view, either pane,
 *               the list, a row. The header wraps by design, so what matters is that it wraps
 *               instead of pushing the pane wider.
 *   outside     Any element of the header, the banner, the filters or the inspector drawn past
 *               the edge of its pane. A button that does not fit is not clipped by anything,
 *               it just hangs out over the next pane.
 *   pills       The four asset pills on a row, which state what the chart is missing and are the
 *               one thing a row may never cut short. `scrollWidth` against `clientWidth`, on
 *               every row drawn.
 *   song        The width the title is left with. It is the `1fr` track, so it is what gives
 *               way, and at zero the row says nothing about which chart it is.
 *   cut         Text ending in an ellipsis that is not one of the three places designed to: a
 *               row's title, its artist, and the batch line.
 *   banner      On a selection: how many lines the banner takes and what it says. It is the
 *               only thing on screen that says the list is not the library.
 *   batch       On a selection: the paths "Complete missing" hands to main, read back out of
 *               the stub. Every one has to be a chart that was ticked. Nothing is written
 *               anywhere: the stub records the call and does nothing.
 *
 * The legs:
 *
 *   whole       the sidebar's Asset Studio row, over a library of 240 charts.
 *   selection   twelve rows ticked in Library, then "Fetch missing assets". Three of the twelve
 *               are missing nothing, so the banner has a count to state.
 *
 *   panel       asked for by name and not part of a plain run: a chart open in the chart
 *               panel, then the sidebar's row. The panel used to stay beside this view and
 *               take 374px off it from a 1121px window up. It is no longer drawn here
 *               (PANELLESS_VIEWS in lib/rail-visible.ts), and this leg is what shows the view
 *               at its full width after arriving that way.
 *
 *     LEG=whole            one leg only
 *     SIZES=960x600        other windows, comma separated
 *     SHOTS=.build-tmp/shots   draw every state in all three themes, at 1280x800
 *     SHOT_AT=960x600      draw them at this window instead
 *
 * The selection leg needs App to hand Library `onOpenAssets`. Without it Library draws no
 * button, the leg says so and the run fails: a selection that cannot be reached is not one that
 * measured clean.
 *
 * What it touches: a throwaway user-data directory and nothing else. The preload it writes
 * answers every call from memory; no network, no catalog, no library.
 */

import { app, BrowserWindow } from 'electron'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { clickButton, clickNav, evalIn, exitOnFailure, sleep, waitFor } from './harness-lib.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

// 960 is the window minimum and the two-line row, 1280 is the default window and still under
// the 960px pane the row needs for one line, and 1920 is a full screen and the one-line row.
const SIZES = (process.env.SIZES || '960x800,1280x800,1920x1080')
  .split(',')
  .map((s) => s.trim().split('x').map(Number))
const LEGS = process.env.LEG ? [process.env.LEG] : ['whole', 'selection']
const THEMES = ['violet', 'midnight', 'light']
const shots = process.env.SHOTS || null
const [shotWidth, shotHeight] = (process.env.SHOT_AT || '1280x800').split('x').map(Number)

// The what's new panel opens over the app whenever the last version seen is not the one running.
const { version } = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'))

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'encore-assets-'))
const preloadPath = path.join(scratch, 'preload.cjs')

fs.writeFileSync(
  preloadPath,
  `const ask = new URLSearchParams(location.search)
const settings = {
  libraryFolders: [{ path: '/library', isDefault: true }],
  waitingArtists: [],
  downloadFormat: 'sng',
  downloadConcurrency: 3,
  downloadVideos: false,
  chartFolderName: '{artist} - {name} ({charter})',
  previewVolume: 50,
  tourSeen: true,
  lastSeenVersion: ${JSON.stringify(version)},
  scoreFolder: '',
  gamePath: '',
  theme: ask.get('theme') ?? 'violet',
  interfaceSize: 'default',
  exploreLayout: 'list'
}
// The second is the longest title measured on api.enchor.us on 2026-09-16, and the fourth is a
// name written in Clone Hero's markup, which the row has to draw as text.
const TITLES = ['Everlong', 'Untouched (live for Like A Version) (Harmonies)', 'YYZ',
  '<color=#8200f3>Painkiller</color>', 'Chop Suey!', 'Feel Good Inc.', '505']
const ARTISTS = ['Foo Fighters', 'A Band With A Genuinely Very Long Name Indeed', 'Rush',
  'Judas Priest', 'System Of A Down']
const now = Date.now()
// Every combination of the four flags, in turn, so a screenful holds a row with everything
// missing, a row with nothing missing and each kind between. One in four is complete.
const records = Array.from({ length: 240 }, (_, i) => ({
  path: '/library/Chart ' + String(i).padStart(4, '0'),
  chartType: i % 5 === 0 ? 'sng' : 'folder',
  name: TITLES[i % TITLES.length] + (i < TITLES.length ? '' : ' ' + i),
  artist: ARTISTS[i % ARTISTS.length],
  album: 'An Album',
  genre: 'Rock',
  year: 1990 + (i % 30),
  charter: 'Somebody',
  diffGuitar: 3,
  diffBass: -1,
  diffDrums: 5,
  songLength: 160000 + (i % 90) * 1000,
  albumArtMd5: null,
  instruments: ['guitar', 'drums'],
  noteCounts: [],
  maxNps: [],
  hasVideo: i % 4 === 3 || i % 3 === 1,
  hasAlbumArt: i % 4 === 3 || i % 2 === 0,
  hasBackground: i % 4 === 3,
  hasLyrics: i % 4 === 3 || i % 5 === 2,
  cloneHeroChecksum: String(i).padStart(32, '0'),
  folderHash: String(i).padStart(40, 'f'),
  chartHash: null,
  modifiedTime: 1,
  addedAt: now - (10 + i) * 86400000
}))
const HAS = { video: 'hasVideo', background: 'hasBackground', albumArt: 'hasAlbumArt', lyrics: 'hasLyrics' }
// The catalog's own answer, near enough: the search, the missing-asset constraint in both of
// its modes, then the page. A stub that ignored offset would hand "Load more" the same rows.
const matching = (f = {}) =>
  records.filter((r) => {
    if (f.search && !(r.name + ' ' + r.artist).toLowerCase().includes(f.search.toLowerCase())) return false
    if (!f.missing || f.missing.length === 0) return true
    const absent = f.missing.map((kind) => !r[HAS[kind]])
    return f.missingMode === 'any' ? absent.some(Boolean) : absent.every(Boolean)
  })
// What the view handed "Complete missing", for the harness to read back. Nothing else happens.
window.__batches = []
const answers = {
  settingsGet: () => settings,
  catalogQuery: (f = {}) => matching(f).slice(f.offset || 0, (f.offset || 0) + (f.limit || 100)),
  catalogCount: (f) => matching(f).length,
  catalogFacets: () => ({ artists: ARTISTS, genres: ['Rock'], charters: ['Somebody'], years: [2019, 1990] }),
  catalogStorage: () => ({ chartCount: records.length, measuredCharts: records.length, totalBytes: 1e9, videoBytes: 1e8 }),
  rescanCharts: (paths = []) => records.filter((r) => paths.includes(r.path)),
  assetCompleteCharts: (paths) => {
    window.__batches.push(paths)
  },
  assetBatchCancel: () => undefined,
  issuesLast: () => [],
  playStatus: () => ({ available: false, reason: 'noFile', path: null, playCount: 0 }),
  playSummaries: () => [],
  playLifetime: () => ({ status: { available: false, reason: 'noFile' }, totals: {}, charts: [] }),
  existsByMeta: (keys) => (Array.isArray(keys) ? keys.map(() => false) : []),
  downloadList: () => [],
  favouritesList: () => [],
  setlistsList: () => [],
  updatesLast: () => [],
  sidecarStatus: () => ({ installed: false, version: null }),
  appUpdateStatus: () => ({
    currentVersion: ${JSON.stringify(version)},
    target: 'unpackaged',
    canApply: false,
    note: 'note',
    state: { kind: 'current' }
  })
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

exitOnFailure('measure-assets')

/**
 * What the view is, as layout has it.
 *
 * The 1px tolerance is for subpixel text metrics: a box 140.4px wide holding 140.9px of text is
 * not a truncation anybody can see.
 */
const SHAPE = `(() => {
  const view = document.querySelector('.assets')
  const left = view.querySelector('.left')
  const detail = view.querySelector('.detail')
  const list = view.querySelector('.list')
  const box = (el) => el.getBoundingClientRect()
  const round = (n) => Math.round(n * 10) / 10
  const said = (el) => (el.textContent || '').trim().replace(/\\s+/g, ' ')
  const name = (el) => el.className.toString().split(' ')[0] || el.tagName.toLowerCase()
  const over = (el) => Math.max(0, el.scrollWidth - el.clientWidth)

  // Drawn past the edge of the pane that holds it. The list's rows are asked separately: they
  // scroll, and a row below the fold is outside nothing.
  const outside = []
  const within = (el, holder) => {
    const a = box(el)
    const b = box(holder)
    if (a.width === 0 && a.height === 0) return
    const by = Math.max(a.right - b.right, b.left - a.left)
    if (by > 0.5) outside.push(name(el) + ' "' + said(el).slice(0, 24) + '" by ' + round(by) + 'px')
  }
  for (const el of left.querySelectorAll(':scope > :not(.list), :scope > :not(.list) *')) within(el, left)
  for (const el of detail.querySelectorAll('*')) within(el, detail)

  // Cut short by its own box, anywhere but the three places that are meant to be.
  const MAY_CUT = new Set(['title', 'artist', 'b-line'])
  const cut = []
  for (const el of view.querySelectorAll('*')) {
    const style = getComputedStyle(el)
    if (style.textOverflow !== 'ellipsis' && style.overflowX !== 'hidden') continue
    if (MAY_CUT.has(name(el))) continue
    if (over(el) > 1) cut.push(name(el) + ' "' + said(el).slice(0, 24) + '" by ' + over(el) + 'px')
  }

  const rows = [...list.querySelectorAll('.row')]
  const pillsCut = rows.filter((r) => over(r.querySelector('.pills')) > 1).length
  const pillsOut = rows.filter((r) => box(r.querySelector('.pills')).right > box(r).right + 0.5).length
  const needOut = rows.filter((r) => box(r.querySelector('.need')).right > box(r).right + 0.5).length
  const songs = rows.map((r) => box(r.querySelector('.song')).width)
  const note = view.querySelector('.scope-note')
  const head = view.querySelector('.page-head')
  const bar = view.querySelector('.bar')
  const lineCount = (el) => new Set([...el.children].map((c) => Math.round(box(c).top + box(c).height / 2))).size

  return {
    pane: round(box(view).width),
    left: round(box(left).width),
    detail: round(box(detail).width),
    theme: document.documentElement.dataset.theme,
    count: said(view.querySelector('.count')),
    batchButton: said(view.querySelector('.head-tools .btn')),
    headHeight: round(box(head).height),
    barHeight: round(box(bar).height),
    barLines: lineCount(bar),
    listTop: round(box(list).top - box(view).top),
    rows: rows.length,
    rowHeight: rows.length ? round(box(rows[0]).height) : 0,
    rowsSideways: rows.filter((r) => over(r) > 0).length,
    pillsLine: rows.length ? round(box(rows[0].querySelector('.pills')).width) : 0,
    pillsCut,
    pillsOut,
    needOut,
    songMin: rows.length ? round(Math.min(...songs)) : 0,
    titlesCut: rows.filter((r) => over(r.querySelector('.title')) > 1).length,
    banner: note
      ? {
          says: [...note.querySelectorAll('span')].map(said).join(' / '),
          height: round(box(note).height),
          lines: lineCount(note),
          button: said(note.querySelector('.btn'))
        }
      : null,
    open: detail.querySelector('.d-title') ? said(detail.querySelector('.d-title')).slice(0, 28) : null,
    checklist: [...detail.querySelectorAll('.c-row')].map((r) => said(r)),
    outside,
    cut,
    sideways: {
      document: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      view: over(view),
      left: over(left),
      list: over(list),
      detail: over(detail)
    }
  }
})()`

/** Every reason a state is not clean, as sentences. */
function faultsIn(s) {
  const faults = []
  for (const [what, by] of Object.entries(s.sideways)) {
    if (by > 0) faults.push(`the ${what} scrolls sideways by ${by}px`)
  }
  for (const o of s.outside) faults.push(`outside its pane: ${o}`)
  for (const c of s.cut) faults.push(`cut short: ${c}`)
  if (s.rows === 0) faults.push('no row drawn, so nothing about a row was measured')
  if (s.pillsCut > 0) faults.push(`${s.pillsCut} row(s) cut their pills short`)
  if (s.pillsOut > 0) faults.push(`${s.pillsOut} row(s) draw their pills past the row`)
  if (s.needOut > 0) faults.push(`${s.needOut} row(s) draw the missing count past the row`)
  if (s.rowsSideways > 0) faults.push(`${s.rowsSideways} row(s) are wider than the list`)
  if (s.rows > 0 && s.songMin < 40) faults.push(`a title is left ${s.songMin}px`)
  return faults
}

function report(label, s) {
  console.log(`  ${label}`)
  console.log(
    `    panes       view ${s.pane}px: list ${s.left}px, inspector ${s.detail}px, list starts ${s.listTop}px down`
  )
  console.log(
    `    header      ${s.headHeight}px, "${s.count}", button "${s.batchButton}"; filters ${s.barHeight}px on ${s.barLines} line(s)`
  )
  if (s.banner) {
    console.log(
      `    banner      ${s.banner.height}px on ${s.banner.lines} line(s): ${s.banner.says} [${s.banner.button}]`
    )
  }
  console.log(
    `    rows        ${s.rows} drawn, ${s.rowHeight}px each, pills line ${s.pillsLine}px, narrowest title ${s.songMin}px, ${s.titlesCut} title(s) ellipsised`
  )
  if (s.open !== null) {
    console.log(`    inspector   "${s.open}": ${s.checklist.join(' | ')}`)
  }
  const faults = faultsIn(s)
  for (const f of faults) console.log(`    FAULT       ${f}`)
  console.log(faults.length === 0 ? '    faults      none' : `    faults      ${faults.length}`)
  return faults.length
}

const ROW = `document.querySelector('.assets .list .row')`
const TICKED = 12

app.on('window-all-closed', () => {})

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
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
  const index = path.join(here, '..', 'out', 'renderer', 'index.html')
  let failed = 0

  const fresh = async (width, height, theme) => {
    win.setContentSize(width, height)
    await win.loadFile(index, { query: { theme } })
    await waitFor(win, `document.documentElement.dataset.theme === ${JSON.stringify(theme)}`, {
      what: `the ${theme} theme on the root`
    })
  }

  /** The sidebar's row: the whole library. */
  const openWhole = async () => {
    await clickNav(win, 'Asset Studio')
    await waitFor(win, ROW, { what: 'a chart row in Asset Studio' })
    await sleep(700)
  }

  /**
   * Library, twelve rows ticked, then the bar's button. Answers the paths ticked, or null when
   * Library drew no button to press.
   */
  const openSelection = async () => {
    await clickNav(win, 'Library')
    await waitFor(win, `document.querySelector('.library tbody .pick input')`, {
      what: "a row's checkbox in Library"
    })
    await sleep(900)
    await evalIn(
      win,
      `(() => {
        const boxes = [...document.querySelectorAll('.library tbody .pick input')]
        for (const b of boxes.slice(0, ${TICKED})) b.click()
        return 1
      })()`
    )
    await sleep(400)
    const offered = await evalIn(
      win,
      `[...document.querySelectorAll('.library button')].some(b => b.textContent.trim() === 'Fetch missing assets')`
    )
    if (!offered) return null
    await clickButton(win, 'Fetch missing assets')
    await waitFor(win, `document.querySelector('.assets .scope-note')`, {
      what: "Asset Studio's selection banner"
    })
    await waitFor(win, ROW, { what: 'a chart row in the selection' })
    await sleep(700)
    // The stub's order is Library's order with nothing sorted, so the first twelve are these.
    return Array.from({ length: TICKED }, (_, i) => '/library/Chart ' + String(i).padStart(4, '0'))
  }

  /** A chart in the chart panel first, which is still open when the view changes. */
  const openBesidePanel = async () => {
    await clickNav(win, 'Library')
    await waitFor(win, `document.querySelector('.library tbody .row')`, {
      what: 'a row in Library'
    })
    await sleep(900)
    await evalIn(win, `document.querySelector('.library tbody .row').click(), 1`)
    await sleep(1200)
    const beside = await evalIn(
      win,
      `(() => {
        const rail = document.querySelector('.rail')
        return !!rail && getComputedStyle(rail).display !== 'none'
      })()`
    )
    // Below the breakpoint the press opens the chart page over Library and there is no panel
    // to stand beside, so there is nothing for this leg to measure at this width.
    if (!beside) return false
    await openWhole()
    return true
  }

  const openRow = async () => {
    await evalIn(win, `${ROW}.click(), 1`)
    await waitFor(win, `document.querySelector('.assets .detail .c-row')`, {
      what: "the inspector's checklist"
    })
    await sleep(400)
  }

  const shoot = async (name) => {
    if (shots === null) return
    fs.mkdirSync(shots, { recursive: true })
    await sleep(300)
    const image = await win.webContents.capturePage()
    fs.writeFileSync(path.join(shots, `${name}.png`), image.toPNG())
  }

  let reachedSelection = true

  for (const [width, height] of SIZES) {
    console.log(`window ${width}x${height}`)
    for (const leg of LEGS) {
      await fresh(width, height, 'violet')
      if (leg === 'whole') {
        await openWhole()
        failed += report('whole library, nothing open', await evalIn(win, SHAPE))
        await openRow()
        failed += report('whole library, a chart open', await evalIn(win, SHAPE))
        continue
      }

      if (leg === 'panel') {
        if (await openBesidePanel()) {
          failed += report('whole library beside the chart panel', await evalIn(win, SHAPE))
        } else {
          console.log('  panel       no chart panel at this width, so nothing to stand beside')
        }
        continue
      }

      const ticked = await openSelection()
      if (ticked === null) {
        reachedSelection = false
        console.log('  selection   NOT REACHED: Library drew no "Fetch missing assets" button.')
        console.log('              App.svelte has not handed Library onOpenAssets.')
        continue
      }
      failed += report('selection, nothing open', await evalIn(win, SHAPE))
      await openRow()
      const open = await evalIn(win, SHAPE)
      failed += report('selection, a chart open', open)

      // The one that matters: what "Complete missing" asks main to work on.
      await evalIn(win, `document.querySelector('.assets .head-tools .btn').click(), 1`)
      await sleep(300)
      const batches = await evalIn(win, `JSON.parse(JSON.stringify(window.__batches))`)
      const sent = batches.flat()
      const strays = sent.filter((p) => !ticked.includes(p))
      console.log(
        `    batch       ${batches.length} call(s), ${sent.length} path(s), ${strays.length} outside the ${ticked.length} ticked`
      )
      if (batches.length !== 1 || sent.length === 0) {
        failed++
        console.log('    FAULT       Complete missing did not hand main one list of charts')
      }
      if (strays.length > 0) {
        failed++
        console.log(
          `    FAULT       a chart nobody ticked was sent: ${strays.slice(0, 3).join(', ')}`
        )
      }

      // And the way back, which has to land on the library and say so.
      await clickButton(win, 'Show whole library')
      await waitFor(win, `!document.querySelector('.assets .scope-note')`, {
        what: 'the selection banner to go'
      })
      await sleep(500)
      const back = await evalIn(win, SHAPE)
      console.log(
        `    back        "${back.count}", ${back.rows} rows, banner ${back.banner ? 'STILL UP' : 'gone'}`
      )
      if (back.banner !== null || back.count === open.count) {
        failed++
        console.log('    FAULT       Show whole library left the view on the selection')
      }
    }
  }

  // Every state in each theme, at one window. Pictures only: a theme changes no box.
  if (shots !== null) {
    for (const theme of THEMES) {
      await fresh(shotWidth, shotHeight, theme)
      await openWhole()
      await shoot(`assets-${shotWidth}-${theme}-whole`)
      await openRow()
      await shoot(`assets-${shotWidth}-${theme}-whole-open`)
      if (!reachedSelection || !LEGS.includes('selection')) continue
      await fresh(shotWidth, shotHeight, theme)
      if ((await openSelection()) === null) continue
      await shoot(`assets-${shotWidth}-${theme}-selection`)
      await openRow()
      await shoot(`assets-${shotWidth}-${theme}-selection-open`)
    }
    console.log(`drawn to ${shots}`)
  }

  if (!reachedSelection && LEGS.includes('selection')) failed++
  console.log(failed === 0 ? '\nclean' : `\n${failed} fault(s)`)
  app.exit(failed === 0 ? 0 : 1)
})
