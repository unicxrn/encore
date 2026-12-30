/**
 * Measure the Setlists view in a real engine, without a window.
 *
 *     npm run build
 *     env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE TMPDIR="$PWD/.build-tmp" \
 *       xvfb-run -a --server-args="-screen 0 1920x1080x24" \
 *       node_modules/electron/dist/electron scripts/measure-setlists.mjs \
 *       --ozone-platform=x11 --disable-gpu --disable-software-rasterizer
 *
 * The jsdom tests cannot answer any of this. They apply no CSS and compute no layout, so every
 * row is zero pixels wide, no name can run out of room, and focus never moves because nothing
 * is ever under a pointer. This runs the built renderer in an offscreen window, reads the
 * geometry back and presses things the way a hand does.
 *
 * The view column is what the page lays out against, and it is not the window: the sidebar is
 * 212px and the chart panel is 374px and exists only above 1120px. So the column is 748px at a
 * 960px window, 908px at 1120px, 1068px at 1280px, and 694px at 1280px once a row has been
 * pressed and the panel is open. Each width is measured closed and, where the panel exists, open.
 * 1121px is in the list for that reason alone: it is the narrowest window with a panel, and the
 * 535px it leaves is the narrowest this view is ever drawn.
 *
 * The legs, each a different library of setlists:
 *
 *   zero      no setlists at all: the card that says what one is.
 *   empty     one setlist with nothing in it: the card that says how charts get in.
 *   four      one setlist of four charts, the third of which the library does not hold.
 *   hundreds  one setlist of 300 charts, with long titles, charts with no length and one in
 *             nine missing, which is what finds a row that is not the height of the others.
 *   twelve    twelve setlists, one named at the 60 character cap and one empty, the open one
 *             holding the longest title measured on api.enchor.us (47 characters).
 *
 * What is checked at every one, and fails the run when it is wrong:
 *
 *   sideways  the document, the view, the card column and the table: none may scroll sideways.
 *   clipped   the things that are not allowed to be cut: a count, a length, a button, the
 *             words saying a chart is not in the library and the link beside them. Titles,
 *             artists and setlist names are allowed to ellipsise and are counted, not failed.
 *   inside    every button in the view lies inside the view column.
 *   rows      every row is the same height, the Library's 55px.
 *   inset     the title sits where the Library's does, at the same size, so the two do not
 *             jump as the sidebar moves between them.
 *
 * Then the three controls that open in place (New setlist, Rename and the delete question), each
 * measured the same way at the narrowest column there is, 535px, and three things that are about
 * hands rather than boxes, at 1280px:
 *
 *   keyboard  Move down pressed three times with Enter keeps focus on the same chart each time.
 *   remove    Taking a chart out leaves focus on the row that took its place.
 *   delete    A double click on Delete does not delete: the second press lands on Keep.
 *
 *     LEG=twelve SIZES=1280x800 THEMES=light SHOTS=.build-tmp/shots ...   one picture
 *     THEMES=all SHOTS=.build-tmp/shots ...                               every leg, three themes
 *
 * What it touches: a throwaway user-data directory and, with SHOTS set, that folder. The preload
 * it writes answers every call from memory; no network, no catalog, no library.
 */

import { app, BrowserWindow, protocol } from 'electron'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { clickNav, evalIn, exitOnFailure, sleep, waitFor } from './harness-lib.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

const SIZES = (process.env.SIZES || '960x800,1120x800,1121x800,1280x800,1600x900,1920x1080')
  .split(',')
  .map((s) => s.trim().split('x').map(Number))
const ALL_LEGS = ['zero', 'empty', 'four', 'hundreds', 'twelve']
const LEGS = process.env.LEG ? process.env.LEG.split(',') : ALL_LEGS
const ALL_THEMES = ['violet', 'midnight', 'light']
const THEMES =
  process.env.THEMES === 'all' ? ALL_THEMES : (process.env.THEMES || 'violet').split(',')
const shots = process.env.SHOTS || null

// The what's new panel opens over the app whenever the last version seen is not the one running,
// which would put a dialog across every picture this takes.
const { version } = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'))

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'encore-setlists-'))
const preloadPath = path.join(scratch, 'preload.cjs')

fs.writeFileSync(
  preloadPath,
  `const ask = new URLSearchParams(location.search)
const LEG = ask.get('leg') || 'four'

const settings = {
  libraryFolders: [{ path: '/library', isDefault: true }],
  downloadFormat: 'sng',
  downloadConcurrency: 3,
  downloadVideos: false,
  chartFolderName: '{artist} - {name} ({charter})',
  previewVolume: 50,
  tourSeen: true,
  lastSeenVersion: ${JSON.stringify(version)},
  theme: ask.get('theme') || 'violet',
  scoreFolder: '',
  gamePath: ''
}

// The longest title measured on api.enchor.us on 2026-09-16, and a setlist name at the cap
// SETLIST_NAME_MAX holds one to. Each is the widest thing its box can be asked to draw.
const LONG_TITLE = 'Untouched (live for Like A Version) (Harmonies)'
const LONG_NAME = 'Friday night at the Rose and Crown, the whole running order'

const SONGS = [
  ['Everlong', 'Foo Fighters', 'Neversoft'],
  ['YYZ', 'Rush', 'Harmonix'],
  ['Painkiller', 'Judas Priest', 'SanicStudios'],
  ['Chop Suey!', 'System of a Down', 'Miscellany'],
  ['505', 'Arctic Monkeys', 'pauldiscc'],
  ['Feel Good Inc.', 'Gorillaz', 'OCBG0LD'],
  ['Through the Fire and Flames', 'DragonForce', 'Neversoft'],
  [LONG_TITLE, 'The Veronicas With A Genuinely Very Long Credit Line', 'SomebodyWithALongCharterName'],
  ['Hostage', 'Chelsea Grin', 'Shama']
]
const song = (i) => {
  const [name, artist, charter] = SONGS[i % SONGS.length]
  return { name: i < SONGS.length ? name : name + ' ' + i, artist, charter }
}
const entriesOf = (count, from = 0) =>
  Array.from({ length: count }, (_, i) => ({
    ...song(from + i),
    addedAt: '2026-09-16T00:00:00.000Z'
  }))
const setlist = (i, name, entries) => ({
  id: 'setlist-' + i,
  name,
  createdAt: '2026-09-16T00:00:' + String(i).padStart(2, '0') + '.000Z',
  entries
})

const NAMES = ['Friday night', 'Encores', 'Warm up', 'Drummer only', LONG_NAME, 'Road trip',
  'Metal hour', 'Party', 'Practice', 'New this month', 'Empty for now', 'Closers']
const COUNTS = [14, 4, 9, 31, 6, 1, 52, 12, 3, 8, 0, 5]

let setlists =
  LEG === 'zero' ? []
  : LEG === 'empty' ? [setlist(0, 'Friday night', [])]
  : LEG === 'four' ? [setlist(0, 'Friday night', entriesOf(4))]
  : LEG === 'hundreds' ? [setlist(0, 'Everything I can play', entriesOf(300))]
  : NAMES.map((name, i) => setlist(i, name, entriesOf(COUNTS[i], i * 3)))

// Which entries the library holds. The third of four is absent so the smallest leg still draws
// the row only a setlist has, and one in nine of the rest so a long list has them throughout.
const heldBy = (entry, i) => (LEG === 'four' ? i !== 2 : i % 9 !== 4)
const hash = (text) => {
  let h = 7
  for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return h
}
// Enough of a ChartRecord for the row, the queue and the chart panel to draw from.
const record = (entry, i) => ({
  path: '/library/' + entry.artist + ' - ' + entry.name,
  chartType: 'folder',
  name: entry.name,
  artist: entry.artist,
  charter: entry.charter,
  album: 'An Album',
  genre: 'Rock',
  year: 2001,
  diffGuitar: 4,
  diffBass: 3,
  diffDrums: 5,
  // One in seven has no length on record, which is the row that prints a dash and the reason
  // the running time says how many it covers.
  songLength: i % 7 === 5 ? null : 150000 + (hash(entry.name) % 200) * 1000,
  // One in five has no cover, so the placeholder is drawn beside real ones.
  albumArtMd5: i % 5 === 3 ? null : hash(entry.name + entry.artist).toString(16).padStart(8, '0').repeat(4),
  instruments: ['guitar', 'bass', 'drums'],
  noteCounts: [],
  maxNps: [],
  hasVideo: false,
  hasBackground: false,
  hasAlbumArt: true,
  hasLyrics: false,
  cloneHeroChecksum: String(i).padStart(32, '0'),
  folderHash: String(i).padStart(40, 'f'),
  chartHash: null,
  modifiedTime: 1,
  addedAt: 1
})

const same = (a, b) =>
  a.name.toLowerCase() === b.name.toLowerCase() &&
  a.artist.toLowerCase() === b.artist.toLowerCase() &&
  a.charter.toLowerCase() === b.charter.toLowerCase()
const copy = () => JSON.parse(JSON.stringify(setlists))
const find = (id) => {
  const list = setlists.find((l) => l.id === id)
  if (!list) throw new Error('That setlist no longer exists.')
  return list
}

// The five writes, held in memory the way main holds them in the catalog: each answers with
// the whole list, which is all the store ever reads.
const answers = {
  settingsGet: () => settings,
  catalogQuery: () => [],
  catalogCount: () => 0,
  catalogFacets: () => ({ artists: [], genres: [], charters: [], years: [] }),
  favouritesList: () => [],
  existsByMeta: (keys) => (Array.isArray(keys) ? keys.map(() => false) : []),
  setlistsList: () => copy(),
  setlistsCharts: ({ id }) => {
    const list = setlists.find((l) => l.id === id)
    return list ? list.entries.map((e, i) => (heldBy(e, i) ? record(e, i) : null)) : []
  },
  setlistsCreate: ({ name }) => {
    setlists.push(setlist(setlists.length + 100, name.replace(/\\s+/g, ' ').trim(), []))
    return copy()
  },
  setlistsRename: ({ id, name }) => {
    find(id).name = name.replace(/\\s+/g, ' ').trim()
    return copy()
  },
  setlistsDelete: ({ id }) => {
    find(id)
    setlists = setlists.filter((l) => l.id !== id)
    return copy()
  },
  setlistsSetEntry: ({ id, name, artist, charter, member }) => {
    const list = find(id)
    const key = { name: name || '', artist: artist || '', charter: charter || '' }
    list.entries = list.entries.filter((e) => !same(e, key))
    if (member) list.entries.push({ ...key, addedAt: '2026-09-16T00:00:00.000Z' })
    return copy()
  },
  setlistsMoveEntry: ({ id, name, artist, charter, delta }) => {
    const list = find(id)
    const at = list.entries.findIndex((e) => same(e, { name, artist, charter }))
    const to = at + delta
    if (at >= 0 && to >= 0 && to < list.entries.length) {
      const [moved] = list.entries.splice(at, 1)
      list.entries.splice(to, 0, moved)
    }
    return copy()
  },
  downloadList: () => [],
  issuesLast: () => [],
  updatesLast: () => [],
  playStatus: () => ({ available: false, reason: 'noFile', path: null, playCount: 0 }),
  playSummaries: () => [],
  sidecarStatus: () => ({ installed: false, version: null }),
  appUpdateStatus: () => ({ state: 'idle' })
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

app.setPath('userData', path.join(scratch, 'userdata'))
app.commandLine.appendSwitch('disable-gpu')

// The covers. The app serves them from disk through this scheme; here each is a flat swatch
// picked by the hash, which is enough to show a mosaic as four different things and a row's
// cover as a cover. Registered before ready, as the app does it, or the md5 never reaches the
// host component.
protocol.registerSchemesAsPrivileged([
  { scheme: 'encore-art', privileges: { standard: true, secure: true, supportFetchAPI: true } }
])
const SWATCHES = ['#c9a227', '#e11d48', '#7c3aed', '#f97316', '#10b981', '#0ea5e9', '#db2777']

exitOnFailure('measure-setlists')

const SHAPE = `(() => {
  const view = document.querySelector('.setlists')
  const pane = view.getBoundingClientRect()
  const box = (el) => {
    if (!el) return null
    const b = el.getBoundingClientRect()
    return {
      left: Math.round(b.left), top: Math.round(b.top),
      width: Math.round(b.width), height: Math.round(b.height)
    }
  }
  // Positive is text the user cannot read.
  const cut = (el) => Math.max(0, el.scrollWidth - el.clientWidth)
  const sideways = (el) => (el ? Math.max(0, el.scrollWidth - el.clientWidth) : 0)
  const all = (sel) => [...view.querySelectorAll(sel)]

  const lists = view.querySelector('.lists')
  const cards = all('.lists .card')
  const openCard = view.querySelector('.open')
  const table = view.querySelector('.table')
  const rows = all('tbody .s-row')
  const h1 = view.querySelector('h1')
  const scroller = document.querySelector('main.view')

  // The things that may not be cut. A title, an artist and a setlist's name ellipsise by
  // design and are counted below instead.
  const whole = ['.count', '.card-meta', '.s-summary', '.s-gone', '.find', 'td.c-length',
    'td.c-pos', '.btn', 'thead th', '.blank-title', '.hollow-title']
  const clipped = []
  for (const sel of whole) {
    for (const el of all(sel)) {
      if (cut(el) > 0) clipped.push(sel + ' "' + el.textContent.trim().slice(0, 30) + '" by ' + cut(el) + 'px')
    }
  }
  // A button whose box leaves the view column, or leaves the cell that clips it, is a button a
  // pointer cannot reach whatever its own scrollWidth says.
  const outside = []
  for (const el of all('button, input')) {
    const b = el.getBoundingClientRect()
    if (b.width === 0) continue
    if (b.left < pane.left - 0.5 || b.right > pane.right + 0.5) {
      outside.push((el.getAttribute('aria-label') || el.textContent.trim()).slice(0, 40))
      continue
    }
    const cell = el.closest('td, th')
    if (cell) {
      const c = cell.getBoundingClientRect()
      if (b.left < c.left - 0.5 || b.right > c.right + 0.5) {
        outside.push('past its cell: ' + (el.getAttribute('aria-label') || el.textContent.trim()).slice(0, 40))
      }
    }
  }
  // The words on a missing row sit in a line that is allowed to shrink, so they are checked
  // against the cell as well: a flex item pushed past the edge has no overflow of its own.
  for (const el of all('.s-gone, .find')) {
    const b = el.getBoundingClientRect()
    const c = el.closest('th').getBoundingClientRect()
    if (b.right > c.right - 9.5) outside.push('past the chart cell: ' + el.textContent.trim())
  }

  const heights = rows.map((r) => Math.round(r.getBoundingClientRect().height))
  const titles = all('tbody .title')
  const style = getComputedStyle(view.querySelector('.page'))
  return {
    pane: Math.round(pane.width),
    layout: !lists ? 'none' : getComputedStyle(view.querySelector('.body')).display === 'grid' ? 'beside' : 'above',
    h1: { ...box(h1), size: getComputedStyle(h1).fontSize, inset: Math.round(h1.getBoundingClientRect().left - pane.left) },
    padding: style.paddingTop + ' ' + style.paddingRight + ' ' + style.paddingBottom + ' ' + style.paddingLeft,
    head: box(view.querySelector('.head')),
    where: (() => {
      const el = view.querySelector('.where')
      return { width: Math.round(el.getBoundingClientRect().width), cutBy: cut(el) }
    })(),
    blank: box(view.querySelector('.blank')),
    hollow: box(view.querySelector('.hollow')),
    lists: lists && {
      ...box(lists),
      cards: cards.length,
      lines: new Set(cards.map((c) => Math.round(c.getBoundingClientRect().top))).size,
      cardWidth: cards.length ? Math.round(cards[0].getBoundingClientRect().width) : 0,
      cardHeight: cards.length ? Math.round(cards[0].getBoundingClientRect().height) : 0,
      namesCut: cards.filter((c) => cut(c.querySelector('.card-name')) > 0).length,
      covers: all('.lists .mosaic img').filter((i) => i.complete && i.naturalWidth > 0).length,
      scrollsBy: Math.max(0, lists.scrollHeight - lists.clientHeight)
    },
    open: openCard && {
      ...box(openCard),
      head: box(openCard.querySelector('.open-head')).height,
      nameCutBy: openCard.querySelector('.open-name') ? cut(openCard.querySelector('.open-name')) : 0,
      summary: (openCard.querySelector('.s-summary') || { textContent: '' }).textContent.trim(),
      buttons: [...openCard.querySelectorAll('.open-acts .btn')].map((b) => b.textContent.trim())
    },
    table: table && {
      ...box(table),
      rows: rows.length,
      rowMin: Math.min(...heights),
      rowMax: Math.max(...heights),
      charter: !!view.querySelector('thead .c-charter') &&
        getComputedStyle(view.querySelector('thead .c-charter')).display !== 'none',
      chartColumn: Math.round(view.querySelector('thead .c-chart').getBoundingClientRect().width),
      titleMin: Math.min(...titles.map((t) => Math.round(t.parentElement.getBoundingClientRect().width))),
      titlesCut: titles.filter((t) => cut(t) > 0).length,
      artistsCut: all('tbody .artist').filter((a) => cut(a) > 0).length,
      missing: all('tbody .s-row.missing').length,
      finds: all('tbody .find').length,
      covers: all('tbody img.thumb').filter((i) => i.complete && i.naturalWidth > 0).length,
      scrollsBy: Math.max(0, table.scrollHeight - table.clientHeight)
    },
    sideways: {
      document: sideways(document.documentElement),
      view: sideways(scroller),
      lists: sideways(lists),
      table: sideways(table),
      open: sideways(openCard)
    },
    // The page is meant to fit its pane and scroll only inside the table and the cards.
    pageScrollsBy: scroller ? Math.max(0, scroller.scrollHeight - scroller.clientHeight) : 0,
    clipped,
    outside
  }
})()`

let faults = 0
let linksSeen = 0
let missingSeen = 0
const fault = (said) => {
  faults++
  console.log(`    FAULT       ${said}`)
}

/** What a leg must show before it is measured, so a run cannot measure a half-drawn page. */
const READY = {
  zero: `!!document.querySelector('.setlists .blank')`,
  empty: `!!document.querySelector('.setlists .hollow')`,
  four: `document.querySelectorAll('.setlists tbody .s-row').length === 4 && document.querySelectorAll('.setlists tbody .s-row.missing').length === 1`,
  hundreds: `document.querySelectorAll('.setlists tbody .s-row').length === 300 && document.querySelectorAll('.setlists tbody .s-row.missing').length > 0`,
  twelve: `document.querySelectorAll('.setlists .card').length === 12 && document.querySelectorAll('.setlists tbody .s-row.missing').length > 0`
}
const WHAT = {
  zero: 'the card for no setlists',
  empty: 'the card for an empty setlist',
  four: 'four rows, one of them missing',
  hundreds: 'three hundred rows',
  twelve: 'twelve setlist cards and the open one'
}

function report(label, s, libraryH1) {
  console.log(`  ${label}: view column ${s.pane}px, cards ${s.layout}`)
  console.log(
    `    title       ${s.h1.size} at ${s.h1.inset}px in and ${s.h1.top}px down, page padding ${s.padding}; ` +
      `head ${s.head.height}px; the Encore line ${s.where.width}px` +
      (s.where.cutBy > 0 ? `, ellipsised by ${s.where.cutBy}px` : ', whole')
  )
  if (
    libraryH1 &&
    (libraryH1.left !== s.h1.left || libraryH1.top !== s.h1.top || libraryH1.size !== s.h1.size)
  ) {
    fault(
      `the title is at ${s.h1.left},${s.h1.top} in ${s.h1.size}; the Library's is at ${libraryH1.left},${libraryH1.top} in ${libraryH1.size}`
    )
  }
  if (s.blank)
    console.log(
      `    no setlists ${s.blank.width}x${s.blank.height}px card at ${s.blank.left},${s.blank.top}`
    )
  if (s.lists) {
    console.log(
      `    cards       ${s.lists.cards} on ${s.lists.lines} line(s), each ${s.lists.cardWidth}x${s.lists.cardHeight}px, ` +
        `${s.lists.namesCut} name(s) ellipsised, ${s.lists.covers} cover(s) drawn` +
        (s.lists.scrollsBy > 0 ? `, the strip scrolls ${s.lists.scrollsBy}px` : '')
    )
  }
  if (s.open) {
    console.log(
      `    open        ${s.open.width}x${s.open.height}px, head ${s.open.head}px [${s.open.buttons.join(' | ')}]` +
        (s.open.nameCutBy > 0 ? `, name ellipsised by ${s.open.nameCutBy}px` : '')
    )
    console.log(`    summary     ${s.open.summary}`)
  }
  if (s.hollow) console.log(`    empty       ${s.hollow.width}x${s.hollow.height}px`)
  if (s.table) {
    console.log(
      `    table       ${s.table.rows} row(s) of ${s.table.rowMin}` +
        (s.table.rowMax !== s.table.rowMin ? `-${s.table.rowMax}` : '') +
        `px in ${s.table.width}x${s.table.height}px, chart column ${s.table.chartColumn}px ` +
        `(narrowest title box ${s.table.titleMin}px), charter ${s.table.charter ? 'shown' : 'dropped'}`
    )
    console.log(
      `                ${s.table.titlesCut} title(s) and ${s.table.artistsCut} artist(s) ellipsised, ` +
        `${s.table.missing} missing with ${s.table.finds} link(s), ${s.table.covers} cover(s) drawn` +
        (s.table.scrollsBy > 0 ? `, scrolls ${s.table.scrollsBy}px` : '')
    )
    if (s.table.rowMin !== 55 || s.table.rowMax !== 55) {
      fault(`rows are ${s.table.rowMin}-${s.table.rowMax}px, and the Library's are 55px`)
    }
    // The link is drawn only when the shell hands this view a way to search, so a build that
    // draws none anywhere is one where that is not wired, and is said once at the end. A build
    // that draws it on some missing rows and not others is a fault here.
    linksSeen += s.table.finds
    missingSeen += s.table.missing
    if (s.table.finds > 0 && s.table.missing !== s.table.finds) {
      fault('a missing row has no Find on Chorus link')
    }
  }
  for (const [what, by] of Object.entries(s.sideways)) {
    if (by > 0) fault(`${what} scrolls sideways by ${by}px`)
  }
  if (s.pageScrollsBy > 0) fault(`the page itself scrolls by ${s.pageScrollsBy}px`)
  for (const said of s.clipped) fault(`clipped: ${said}`)
  for (const said of s.outside) fault(`out of reach: ${said}`)
}

app.on('window-all-closed', () => {})

app.whenReady().then(async () => {
  protocol.handle('encore-art', (request) => {
    const host = new URL(request.url).hostname
    const a = SWATCHES[(parseInt(host.slice(0, 2), 16) || 0) % SWATCHES.length]
    const b = SWATCHES[(parseInt(host.slice(2, 4), 16) || 0) % SWATCHES.length]
    return new Response(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${a}"/><circle cx="44" cy="22" r="26" fill="${b}" opacity=".7"/><path d="M64 0v64H0z" fill="#000" opacity=".35"/></svg>`,
      { headers: { 'content-type': 'image/svg+xml' } }
    )
  })

  const win = new BrowserWindow({
    width: SIZES[0][0],
    height: SIZES[0][1],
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

  /** A fresh app at this size on Setlists, with this leg's setlists and this theme. */
  const open = async (leg, theme, width, height) => {
    win.setContentSize(width, height)
    await win.loadFile(index, { query: { leg, theme } })
    await clickNav(win, 'Setlists')
    await waitFor(win, READY[leg], { what: WHAT[leg] })
    // Long enough for every setlist's covers to arrive and the fonts to settle.
    await sleep(700)
  }

  const shoot = async (name) => {
    if (shots === null) return
    fs.mkdirSync(shots, { recursive: true })
    await sleep(250)
    const image = await win.webContents.capturePage()
    fs.writeFileSync(path.join(shots, `${name}.png`), image.toPNG())
  }

  // Where the Library puts its title, read once per width from the Library itself, so the
  // comparison is with what the app draws and not with a number copied into this file.
  const libraryTitle = async (width, height) => {
    win.setContentSize(width, height)
    await win.loadFile(index, { query: { leg: 'zero', theme: 'violet' } })
    await clickNav(win, 'Library')
    await waitFor(win, `!!document.querySelector('.library h1')`, { what: "the Library's title" })
    await sleep(400)
    return evalIn(
      win,
      `(() => {
        const h1 = document.querySelector('.library h1')
        const b = h1.getBoundingClientRect()
        return { left: Math.round(b.left), top: Math.round(b.top), size: getComputedStyle(h1).fontSize }
      })()`
    )
  }

  for (const [width, height] of SIZES) {
    const library = await libraryTitle(width, height)
    console.log(
      `\nwindow ${width}x${height}   the Library's title: ${library.size} at ${library.left},${library.top}`
    )
    for (const leg of LEGS) {
      for (const theme of THEMES) {
        await open(leg, theme, width, height)
        const said = await evalIn(win, `document.documentElement.dataset.theme`)
        if (said !== theme) fault(`asked for the ${theme} theme and the root says ${said}`)
        // The geometry is the same in every theme, so it is printed for the first and only
        // pictured for the rest.
        if (theme === THEMES[0]) report(leg, await evalIn(win, SHAPE), library)
        await shoot(`${leg}-${width}-${theme}`)

        // A row the library holds is the chart panel's way in. Above 1120px it opens beside
        // the view and takes 374px off it, which is the narrowest this page is ever asked to be.
        if (theme !== THEMES[0] && shots === null) continue
        const held = `document.querySelector('.setlists tbody .s-row.opens')`
        if (!(await evalIn(win, `!!${held}`))) continue
        await evalIn(win, `${held}.click(), 1`)
        await sleep(1100)
        const panel = await evalIn(
          win,
          `(() => {
            const rail = document.querySelector('.rail')
            return !!rail && getComputedStyle(rail).display !== 'none' && !!document.querySelector('.setlists')
          })()`
        )
        if (!panel) {
          if (width > 1120)
            fault('a row press above 1120px did not open the chart panel beside the view')
          continue
        }
        if (theme === THEMES[0]) report(`${leg}, panel open`, await evalIn(win, SHAPE), null)
        await shoot(`${leg}-${width}-${theme}-panel`)
      }
    }
  }

  // The three controls that change the page's shape when pressed, at the narrowest the view
  // column is ever asked to be: 535px, a 1121px window with the chart panel open. Each is a row
  // of boxes that did not exist a moment ago, in the row with the least room for them.
  if (!process.env.LEG && !process.env.SIZES) {
    const pressButton = async (text) => {
      await evalIn(
        win,
        `[...document.querySelectorAll('.setlists button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)}).click(), 1`
      )
      await sleep(300)
    }
    console.log('\nwindow 1121x800   the controls that open in place')
    await open('twelve', 'violet', 1121, 800)
    await evalIn(win, `document.querySelector('.setlists tbody .s-row.opens').click(), 1`)
    await waitFor(win, `!!document.querySelector('.rail')`, { what: 'the chart panel' })
    await sleep(900)
    await pressButton('New setlist')
    report('New setlist open', await evalIn(win, SHAPE), null)
    await shoot('state-new-1121-violet-panel')
    await pressButton('Cancel')
    await pressButton('Rename')
    report('Rename open', await evalIn(win, SHAPE), null)
    await shoot('state-rename-1121-violet-panel')
    await pressButton('Cancel')
    await pressButton('Delete')
    report('Delete asked', await evalIn(win, SHAPE), null)
    await shoot('state-delete-1121-violet-panel')
    await pressButton('Keep')
  }

  // The three checks that are about hands. One width is enough: none of them depends on it.
  if (!process.env.LEG && !process.env.SIZES) {
    const press = async (key) => {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: key })
      if (key === 'Enter') win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' })
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: key })
      await sleep(250)
    }
    const click = async (x, y) => {
      win.webContents.sendInputEvent({ type: 'mouseMove', x, y })
      win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
      win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
      await sleep(250)
    }
    const focused = `(() => {
      const el = document.activeElement
      const row = el && el.closest('tr')
      return {
        tag: el ? el.tagName : null,
        says: el ? (el.getAttribute('aria-label') || el.textContent.trim()) : null,
        row: row ? [...row.parentElement.rows].indexOf(row) : -1,
        title: row ? row.querySelector('.title').textContent.trim() : null
      }
    })()`

    console.log('\nwindow 1280x800   hands')
    await open('twelve', 'violet', 1280, 800)
    win.focus()
    win.webContents.focus()

    const first = await evalIn(
      win,
      `(() => {
        const b = document.querySelector('.setlists tbody .s-row button.down')
        b.focus()
        return b.closest('tr').querySelector('.title').textContent.trim()
      })()`
    )
    const trail = []
    for (let i = 0; i < 3; i++) {
      await press('Enter')
      trail.push(await evalIn(win, focused))
    }
    console.log(
      `  keyboard      "${first}" moved down three times: focus on row ` +
        trail.map((t) => `${t.row + 1} (${t.says})`).join(', then ')
    )
    trail.forEach((t, i) => {
      if (t.row !== i + 1 || t.title !== first) {
        fault(
          `after press ${i + 1} focus is on row ${t.row + 1} "${t.title}", not on "${first}" at row ${i + 2}`
        )
      }
    })

    const before = await evalIn(
      win,
      `(() => {
        const rows = [...document.querySelectorAll('.setlists tbody .s-row')]
        rows[2].querySelector('button.remove').focus()
        return { count: rows.length, gone: rows[2].querySelector('.title').textContent.trim(), next: rows[3].querySelector('.title').textContent.trim() }
      })()`
    )
    await press('Enter')
    const after = await evalIn(win, focused)
    const left = await evalIn(win, `document.querySelectorAll('.setlists tbody .s-row').length`)
    console.log(
      `  remove        took "${before.gone}" out of row 3: ${left} of ${before.count} rows left, focus on row ${after.row + 1} "${after.title}" (${after.says})`
    )
    if (left !== before.count - 1) fault('the row was not removed')
    if (after.row !== 2 || after.title !== before.next)
      fault('focus did not land on the row that took its place')

    const del = await evalIn(
      win,
      `(() => {
        const b = [...document.querySelectorAll('.setlists .open-acts .btn')].find((x) => x.textContent.trim() === 'Delete')
        const r = b.getBoundingClientRect()
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), cards: document.querySelectorAll('.setlists .card').length }
      })()`
    )
    await click(del.x, del.y)
    const under = await evalIn(
      win,
      `(() => {
        const el = document.elementFromPoint(${del.x}, ${del.y})
        return { under: el ? el.textContent.trim() : null, focus: document.activeElement ? document.activeElement.textContent.trim() : null }
      })()`
    )
    await click(del.x, del.y)
    const survived = await evalIn(win, `document.querySelectorAll('.setlists .card').length`)
    console.log(
      `  delete        after one press the pointer is over "${under.under}" and focus is on "${under.focus}"; ` +
        `after a second press in the same place ${survived} of ${del.cards} setlists remain`
    )
    if (under.under !== 'Keep') fault('the second press of a double click would not land on Keep')
    if (under.focus !== 'Keep') fault('focus is not on Keep after the first press')
    if (survived !== del.cards) fault('a double click on Delete deleted the setlist')

    // And the two presses that are meant to delete do.
    await click(del.x, del.y)
    const confirm = await evalIn(
      win,
      `(() => {
        const b = [...document.querySelectorAll('.setlists .open-acts .btn')].find((x) => x.textContent.trim() === 'Delete, charts stay')
        if (!b) return null
        const r = b.getBoundingClientRect()
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
      })()`
    )
    if (confirm === null) {
      fault('the confirmation was not drawn')
    } else {
      await click(confirm.x, confirm.y)
      const gone = await evalIn(win, `document.querySelectorAll('.setlists .card').length`)
      console.log(`  delete        confirmed: ${gone} of ${del.cards} setlists remain`)
      if (gone !== del.cards - 1) fault('the confirmed delete did not delete')
    }
  }

  win.destroy()
  if (missingSeen > 0 && linksSeen === 0) {
    console.log(
      '\nFind on Chorus was drawn on no row: App.svelte hands this view no onFindChart, so the link was not measured.'
    )
  }
  console.log(faults === 0 ? '\nno faults' : `\n${faults} FAULT(S)`)
  app.exit(faults === 0 ? 0 : 1)
})
