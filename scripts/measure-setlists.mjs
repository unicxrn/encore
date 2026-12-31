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
 * And pasting a list, at every size, on the setlist of four:
 *
 *   typing    the box, its two buttons and the count under it, all inside the view column.
 *   review    twelve lines chosen to draw every state a row has: a plain match, a line that
 *             could be several charts, a song by somebody else, a close match, a chart the
 *             setlist already holds, a line listed twice, and two the library has nothing for.
 *             What each row says is compared with what it should say, so this is the matching
 *             run end to end in a real engine against a search that answers the way the
 *             catalog's does. Then the same with the chart panel open.
 *   long      five hundred lines: how long the lookup takes, the longest gap between two
 *             frames while it runs (which is whether the window froze), how long a tick takes
 *             to show, and how long the add takes. Then the setlist is read back and its order
 *             compared with the order pasted.
 *   enter     Enter pressed as the review opens adds nothing.
 *   return    The review is left for the Library and come back to, which tears the view down
 *             and makes it again: what was unticked and what was chosen is as it was left,
 *             and a line the library had nothing for is matched once the chart is there.
 *
 *     LEG=twelve SIZES=1280x800 THEMES=light SHOTS=.build-tmp/shots ...   one picture
 *     THEMES=all SHOTS=.build-tmp/shots ...                               every leg, three themes
 *     PASTE=only ...                                                      the paste and nothing else
 *     PASTE=skip ...                                                      everything but the paste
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
// The paste is its own pass over the sizes. Asking for one leg leaves it out unless it is asked for.
const PASTE = process.env.PASTE || (process.env.LEG ? 'skip' : 'run')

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
  waitingArtists: [],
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

// The library a pasted list is matched against: the nine songs above, 520 invented ones so a
// five hundred line paste has a chart for most of its lines, and a handful put there to draw
// the rows a review exists for.
const ADJ = ['Crimson', 'Silent', 'Golden', 'Broken', 'Electric', 'Hollow', 'Midnight', 'Burning',
  'Frozen', 'Velvet', 'Iron', 'Paper', 'Neon', 'Wicked', 'Lonely', 'Savage', 'Gentle', 'Rusted',
  'Scarlet', 'Wandering', 'Fading', 'Restless', 'Hidden', 'Shattered', 'Distant']
const NOUN = ['Harbor', 'Engine', 'Garden', 'Mirror', 'Highway', 'Lantern', 'Empire', 'Anthem',
  'Machine', 'Horizon', 'Cathedral', 'Signal', 'Tempest', 'Orchard', 'Frontier', 'Carousel',
  'Voltage', 'Monument', 'Parade', 'Requiem', 'Skyline', 'Furnace', 'Compass', 'Avalanche',
  'Telegraph']
const BANDS = ['The Night Owls', 'Copper Saints', 'Marrow', 'Glass Animals Of Old', 'Vesper',
  'The Low Tides', 'Kingfisher', 'Static Bloom', 'Northern Wire', 'Halcyon Days', 'Ember & Ash',
  'Quiet Riotous', 'Saltwater', 'The Paper Kites Club', 'Oblivion Road', 'Juniper', 'Cold Harbour',
  'Motorhome', 'The Understudies', 'Bright Machines']
const bulk = (i) => ({
  name: ADJ[i % 25] + ' ' + NOUN[Math.floor(i / 25) % 25],
  artist: BANDS[i % BANDS.length],
  charter: SONGS[i % SONGS.length][2]
})
const LIBRARY = [
  ...SONGS.map((_, i) => record(song(i), i)),
  // The same song by two more charters, the first of which the setlist of four already holds.
  record({ name: 'YYZ', artist: 'Rush', charter: 'Neversoft' }, 600),
  record({ name: 'YYZ', artist: 'Rush', charter: 'GHLiveCharts' }, 601),
  // A second chart of a song the setlist does not hold: a tie the user is left to settle.
  record({ name: 'Hostage', artist: 'Chelsea Grin', charter: 'Miscellany' }, 602),
  // The song by somebody else, and a take the line did not ask for.
  record({ name: 'Hurt', artist: 'Johnny Cash', charter: 'Miscellany' }, 604),
  record({ name: 'Bohemian Rhapsody (Live Aid 1985)', artist: 'Queen', charter: 'Harmonix' }, 606),
  ...Array.from({ length: 520 }, (_, i) => record(bulk(i), 1000 + i))
]
// The catalog's search as main runs it: every word typed has to start some word of the name,
// the artist, the album or the charter, case and accents aside.
const tokens = (text) =>
  String(text || '').normalize('NFD').replace(/\\p{M}+/gu, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
const INDEX = LIBRARY.map((r) => ({ r, words: tokens(r.name + ' ' + r.artist + ' ' + r.album + ' ' + r.charter) }))
let searches = 0
const searchLibrary = (search, limit) => {
  searches++
  const typed = tokens(search)
  if (typed.length === 0) return []
  const found = []
  for (const { r, words } of INDEX) {
    if (typed.every((t) => words.some((w) => w.startsWith(t)))) found.push(r)
    if (found.length >= (limit || 100)) break
  }
  return found
}

// What the harness pastes. Twelve lines for the rows a review can draw, and what each should
// say, so the run compares the screen with the intention and not with itself.
const MIXED = [
  ['1. Arctic Monkeys - 505  4:13', 'add'],
  ['2. Feel Good Inc. by Gorillaz', 'add'],
  ['3. Rush - YYZ', 'held'],
  ['4. DragonForce - Through the Fire and Flames (7:21)', 'add'],
  ['5. Nine Inch Nails - Hurt', 'off'],
  ['6. Queen - Bohemian Rhapsody', 'add'],
  ['7. Foo Fighters - Everlong', 'held'],
  ['8. Metallica - Master of Puppets', 'none'],
  ['9. The Veronicas - ' + LONG_TITLE, 'add'],
  ['10. 505 - Arctic Monkeys', 'repeat'],
  ['11. Chelsea Grin \\u2013 Hostage', 'add'],
  ['12. A song nobody has charted yet, with a name that goes on for a good while - Some Artist Or Other', 'none']
]
const longLine = (i) => {
  const b = bulk(i)
  const n = i + 1 + '. '
  if (i % 10 === 7) return n + b.artist + ' - Not Charted ' + i
  if (i % 4 === 1) return n + b.name + ' by ' + b.artist
  return n + b.artist + ' - ' + b.name + '  3:' + String(i % 60).padStart(2, '0')
}
window.__paste = {
  mixed: MIXED.map(([line]) => line).join('\\n'),
  mixedSays: MIXED.map(([, says]) => says),
  long: Array.from({ length: 500 }, (_, i) => longLine(i)).join('\\n'),
  // The titles a long paste should add, in the order pasted.
  longAdds: Array.from({ length: 500 }, (_, i) => i).filter((i) => i % 10 !== 7).map((i) => bulk(i).name),
  searches: () => searches,
  titles: () => setlists[0].entries.map((e) => e.name),
  // A chart arriving in the library while the user is away from the review, as a download does.
  download: (name, artist) => {
    const r = record({ name, artist, charter: 'Miscellany' }, 700 + INDEX.length)
    LIBRARY.push(r)
    INDEX.push({ r, words: tokens(r.name + ' ' + r.artist + ' ' + r.album + ' ' + r.charter) })
  }
}

const same = (a, b) =>
  a.name.toLowerCase() === b.name.toLowerCase() &&
  a.artist.toLowerCase() === b.artist.toLowerCase() &&
  a.charter.toLowerCase() === b.charter.toLowerCase()
const addedHere = []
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
  catalogQuery: (filter) => (filter && filter.search ? searchLibrary(filter.search, filter.limit) : []),
  catalogCount: () => 0,
  catalogFacets: () => ({ artists: [], genres: [], charters: [], years: [] }),
  favouritesList: () => [],
  existsByMeta: (keys) => (Array.isArray(keys) ? keys.map(() => false) : []),
  setlistsList: () => copy(),
  setlistsGames: () => ({ cloneHero: true, yarg: true }),
  setlistsCharts: ({ id }) => {
    const list = setlists.find((l) => l.id === id)
    if (!list) return []
    // A chart that was pasted in is one the library holds, by the way it got there.
    return list.entries.map((e, i) =>
      addedHere.some((a) => same(a, e))
        ? LIBRARY.find((r) => same(r, e)) || null
        : heldBy(e, i) ? record(e, i) : null
    )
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
    // As main does it: a chart the setlist already holds keeps its place, and a new one goes
    // at the end.
    if (!member) list.entries = list.entries.filter((e) => !same(e, key))
    else if (!list.entries.some((e) => same(e, key))) {
      list.entries.push({ ...key, addedAt: '2026-09-16T00:00:00.000Z' })
      addedHere.push(key)
    }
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
    // The row that sends the open setlist to a game. None of its buttons may be cut.
    send: (() => {
      const el = view.querySelector('.send')
      return el && { width: Math.round(el.getBoundingClientRect().width), cutBy: cut(el) }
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

// The paste panel, measured the way the view is: nothing scrolls sideways, nothing that has to
// be read is cut, every control is inside the column and inside its cell.
const PASTE_SHAPE = `(() => {
  const view = document.querySelector('.setlists')
  const pane = view.getBoundingClientRect()
  const cut = (el) => Math.max(0, el.scrollWidth - el.clientWidth)
  const sideways = (el) => (el ? Math.max(0, el.scrollWidth - el.clientWidth) : 0)
  const all = (sel) => [...view.querySelectorAll(sel)]
  const size = (el) => {
    if (!el) return null
    const b = el.getBoundingClientRect()
    return { width: Math.round(b.width), height: Math.round(b.height) }
  }
  const openCard = view.querySelector('.open')
  const table = view.querySelector('.review .table')
  const rows = all('tbody .p-row')
  const scroller = document.querySelector('main.view')

  const clipped = []
  for (const sel of ['.mark', '.find', 'td.p-num', '.btn', 'thead th', '.paste-count', '.done span']) {
    for (const el of all(sel)) {
      if (cut(el) > 0) clipped.push(sel + ' "' + el.textContent.trim().slice(0, 30) + '" by ' + cut(el) + 'px')
    }
  }
  const outside = []
  const name = (el) => (el.getAttribute('aria-label') || el.textContent.trim()).slice(0, 44)
  for (const el of all('button, input, select, textarea')) {
    const b = el.getBoundingClientRect()
    if (b.width === 0) continue
    if (b.left < pane.left - 0.5 || b.right > pane.right + 0.5) {
      outside.push(name(el))
      continue
    }
    const cell = el.closest('td, th')
    if (cell) {
      const c = cell.getBoundingClientRect()
      if (b.left < c.left - 0.5 || b.right > c.right + 0.5 || b.top < c.top - 0.5 || b.bottom > c.bottom + 0.5) {
        outside.push('past its cell: ' + name(el))
      }
    }
  }
  // What a row says about its match sits in a line that may shrink. A mark pushed past the
  // cell's edge has no overflow of its own, so it is checked against the cell.
  for (const el of all('tbody .p-row .mark, tbody .p-row .find')) {
    const b = el.getBoundingClientRect()
    const c = el.closest('td').getBoundingClientRect()
    if (b.right > c.right - 9.5) outside.push('past the match cell: ' + el.textContent.trim())
  }
  const heights = rows.map((r) => Math.round(r.getBoundingClientRect().height))
  const box = view.querySelector('.paste-box')
  const from = view.querySelector('thead .p-from')
  const picks = all('select.pick')
  return {
    pane: Math.round(pane.width),
    open: size(openCard),
    box: size(box),
    foot: all('.paste-foot .btn, .review-acts .btn').map((b) => b.textContent.trim()),
    count: (view.querySelector('.paste-foot .paste-count') || { textContent: '' }).textContent.trim(),
    line: (view.querySelector('.review-line') || { textContent: '' }).textContent.trim(),
    head: size(view.querySelector('.review-head')),
    table: size(table),
    rows: rows.length,
    rowMin: heights.length ? Math.min(...heights) : 0,
    rowMax: heights.length ? Math.max(...heights) : 0,
    says: rows.map((r) => r.dataset.status),
    ticked: rows.filter((r) => r.querySelector('input[type=checkbox]').checked).length,
    pastedColumn: !!from && getComputedStyle(from).display !== 'none',
    pastedCut: all('tbody .from, tbody .from-narrow').filter((f) => f.offsetWidth > 0 && cut(f) > 0).length,
    titlesCut: all('tbody .p-row .title').filter((t) => cut(t) > 0).length,
    choosers: picks.length,
    chooserMin: picks.length ? Math.min(...picks.map((p) => Math.round(p.getBoundingClientRect().width))) : 0,
    marks: all('tbody .mark').map((m) => m.textContent.trim()),
    finds: all('tbody .find').length,
    covers: all('tbody .p-row img.thumb').filter((i) => i.complete && i.naturalWidth > 0).length,
    scrollsBy: table ? Math.max(0, table.scrollHeight - table.clientHeight) : 0,
    done: (view.querySelector('.done span') || { textContent: '' }).textContent.trim(),
    sideways: {
      document: sideways(document.documentElement),
      view: sideways(scroller),
      open: sideways(openCard),
      table: sideways(table)
    },
    pageScrollsBy: scroller ? Math.max(0, scroller.scrollHeight - scroller.clientHeight) : 0,
    clipped,
    outside
  }
})()`

/** Press something and wait for something else, timing it and the longest gap between frames. */
const TIMED = (press, until) => `(async () => {
  let longest = 0
  let last = performance.now()
  let running = true
  const frame = (now) => {
    longest = Math.max(longest, now - last)
    last = now
    if (running) requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
  // The semicolons are load-bearing: a press that starts with a bracket would otherwise be read
  // as an index into the line above it.
  const from = performance.now();
  ${press};
  while (!(${until})) {
    if (performance.now() - from > 120000) break
    await new Promise((resolve) => setTimeout(resolve, 4))
  }
  const took = performance.now() - from
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  running = false
  return { ms: Math.round(took), frame: Math.round(Math.max(longest, performance.now() - last)), finished: !!(${until}) }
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
      `head ${s.head.height}px; ` +
      (s.send ? `the send row ${s.send.width}px` : 'no setlist to send')
  )
  if (s.send && s.send.cutBy > 0) fault(`the send row is cut by ${s.send.cutBy}px`)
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
  // An error in the page is otherwise reported here as "Script failed to execute" and no more.
  win.webContents.on('console-message', (said) => {
    if (said.level === 'error') console.log(`  [page] ${String(said.message).slice(0, 300)}`)
  })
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

  for (const [width, height] of PASTE === 'only' ? [] : SIZES) {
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
  if (!process.env.LEG && !process.env.SIZES && PASTE !== 'only') {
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
  if (!process.env.LEG && !process.env.SIZES && PASTE !== 'only') {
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

  // Pasting a list, at every size, on the setlist of four.
  if (PASTE !== 'skip') {
    const button = (text) =>
      `[...document.querySelectorAll('.setlists button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`
    const pressButton = async (text) => {
      await evalIn(win, `${button(text)}.click(), 1`)
      await sleep(250)
    }
    const typeIn = async (which) => {
      await waitFor(win, `!!document.querySelector('.setlists .paste-box')`, {
        what: 'the box a list is pasted into'
      })
      await evalIn(
        win,
        `(() => {
          const box = document.querySelector('.setlists .paste-box')
          box.value = window.__paste.${which}
          box.dispatchEvent(new Event('input', { bubbles: true }))
          return 1
        })()`
      )
      await sleep(150)
    }
    const reviewOpen = `!!document.querySelector('.setlists .review tbody .p-row')`
    const check = (label, s) => {
      for (const [what, by] of Object.entries(s.sideways)) {
        if (by > 0) fault(`${label}: ${what} scrolls sideways by ${by}px`)
      }
      if (s.pageScrollsBy > 0) fault(`${label}: the page itself scrolls by ${s.pageScrollsBy}px`)
      for (const said of s.clipped) fault(`${label}: clipped: ${said}`)
      for (const said of s.outside) fault(`${label}: out of reach: ${said}`)
    }
    const reportReview = (label, s, wanted) => {
      console.log(
        `  ${label}: view column ${s.pane}px, setlist card ${s.open.width}x${s.open.height}px, head ${s.head.height}px [${s.foot.join(' | ')}]`
      )
      console.log(`    says        ${s.line}`)
      console.log(
        `    rows        ${s.rows} row(s) of ${s.rowMin}` +
          (s.rowMax !== s.rowMin ? `-${s.rowMax}` : '') +
          `px in ${s.table.width}x${s.table.height}px, ${s.ticked} ticked, pasted line ${s.pastedColumn ? 'in its own column' : 'over the match'}` +
          (s.scrollsBy > 0 ? `, scrolls ${s.scrollsBy}px` : '')
      )
      console.log(
        `                ${s.choosers} chooser(s)` +
          (s.choosers > 0 ? ` (narrowest ${s.chooserMin}px)` : '') +
          `, ${s.finds} Find on Chorus link(s), ${s.covers} cover(s) drawn, ` +
          `${s.pastedCut} pasted line(s) and ${s.titlesCut} title(s) ellipsised`
      )
      if (s.rowMin !== s.rowMax)
        fault(`${label}: rows are ${s.rowMin}-${s.rowMax}px, not one height`)
      if (wanted && JSON.stringify(s.says) !== JSON.stringify(wanted)) {
        fault(`${label}: the rows say ${s.says.join(',')} and should say ${wanted.join(',')}`)
      }
      check(label, s)
    }

    for (const [width, height] of SIZES) {
      console.log(`\nwindow ${width}x${height}   pasting a list`)
      for (const theme of THEMES) {
        const first = theme === THEMES[0]
        await open('four', theme, width, height)
        await pressButton('Paste a list')
        await typeIn('mixed')
        const typing = await evalIn(win, PASTE_SHAPE)
        if (first) {
          console.log(
            `  typing: view column ${typing.pane}px, box ${typing.box.width}x${typing.box.height}px, [${typing.foot.join(' | ')}] "${typing.count}"`
          )
          if (typing.count !== '12 lines')
            fault(`typing: twelve lines were pasted and it says "${typing.count}"`)
          check('typing', typing)
        }
        await shoot(`paste-typing-${width}-${theme}`)

        const wanted = await evalIn(win, `window.__paste.mixedSays`)
        await pressButton('Look up in library')
        await waitFor(win, reviewOpen, { what: 'the review of twelve pasted lines' })
        await sleep(500)
        const review = await evalIn(win, PASTE_SHAPE)
        if (first) {
          reportReview('review', review, wanted)
          console.log(`    marks       ${review.marks.join(' / ')}`)
          // Every missing line carries the link when the shell hands this view a search, and
          // none does when it hands none. Half of them would be a fault.
          const none = review.says.filter((say) => say === 'none').length
          if (review.finds !== 0 && review.finds !== none) {
            fault('review: a line the library has nothing for has no Find on Chorus link')
          }
        }
        await shoot(`paste-review-${width}-${theme}`)

        // The same with the chart panel open, which is the narrowest the review is drawn.
        if (width > 1120 && (first || shots !== null)) {
          await open('four', theme, width, height)
          await evalIn(win, `document.querySelector('.setlists tbody .s-row.opens').click(), 1`)
          await waitFor(win, `!!document.querySelector('.rail')`, { what: 'the chart panel' })
          await sleep(900)
          await pressButton('Paste a list')
          await typeIn('mixed')
          const narrowTyping = await evalIn(win, PASTE_SHAPE)
          if (first) check('typing, panel open', narrowTyping)
          await pressButton('Look up in library')
          await waitFor(win, reviewOpen, { what: 'the review beside the chart panel' })
          await sleep(500)
          if (first) reportReview('review, panel open', await evalIn(win, PASTE_SHAPE), wanted)
          await shoot(`paste-review-${width}-${theme}-panel`)
        }

        // Five hundred lines. Timed once per size: the numbers do not depend on the theme.
        if (!first) continue
        await open('four', theme, width, height)
        await pressButton('Paste a list')
        await typeIn('long')
        const before = await evalIn(win, `window.__paste.searches()`)
        const look = await evalIn(
          win,
          TIMED(
            `${button('Look up in library')}.click()`,
            `document.querySelectorAll('.setlists tbody .p-row').length === 500`
          )
        )
        const asked = (await evalIn(win, `window.__paste.searches()`)) - before
        if (!look.finished) fault('long: the review of five hundred lines never opened')
        await sleep(400)
        const long = await evalIn(win, PASTE_SHAPE)
        reportReview('long', long, null)
        console.log(
          `    lookup      ${look.ms}ms for 500 lines in ${asked} searches, longest gap between frames ${look.frame}ms`
        )
        if (long.rows !== 500) fault(`long: ${long.rows} rows for 500 lines`)
        await shoot(`paste-long-${width}-${theme}`)

        const tick = await evalIn(
          win,
          TIMED(
            `document.querySelector('.setlists tbody .p-row input[type=checkbox]').click()`,
            `document.querySelector('.setlists .review-line').textContent.includes('1 unticked')`
          )
        )
        console.log(
          `    tick        ${tick.ms}ms from the press to the count saying so, frame gap ${tick.frame}ms`
        )
        if (!tick.finished) fault('long: unticking a row did not change the count')
        // Put it back, so what is added is what the paste should add.
        await evalIn(
          win,
          `document.querySelector('.setlists tbody .p-row input[type=checkbox]').click(), 1`
        )
        await sleep(200)
        const toAdd = (await evalIn(win, `window.__paste.longAdds`)).length
        const addSays = await evalIn(
          win,
          `document.querySelector('.setlists .review-acts .btn.primary').textContent.trim()`
        )
        if (addSays !== `Add ${toAdd} charts`) {
          fault(`long: the button says "${addSays}" and ${toAdd} charts should be going in`)
        }
        const add = await evalIn(
          win,
          TIMED(
            `document.querySelector('.setlists .review-acts .btn.primary').click()`,
            `!!document.querySelector('.setlists .done')`
          )
        )
        if (!add.finished) fault('long: the add never finished')
        await waitFor(
          win,
          `document.querySelectorAll('.setlists tbody .s-row').length === ${4 + toAdd}`,
          {
            what: 'the setlist with what was pasted in it'
          }
        )
        await sleep(500)
        const order = await evalIn(
          win,
          `JSON.stringify(window.__paste.titles().slice(4)) === JSON.stringify(window.__paste.longAdds)`
        )
        const onScreen = await evalIn(
          win,
          `JSON.stringify([...document.querySelectorAll('.setlists tbody .s-row .title')].slice(4).map((t) => t.textContent.trim())) === JSON.stringify(window.__paste.longAdds)`
        )
        const done = await evalIn(win, PASTE_SHAPE)
        console.log(
          `    add         ${add.ms}ms for ${toAdd} charts, longest gap between frames ${add.frame}ms; order as pasted: ${order && onScreen ? 'yes' : 'NO'}`
        )
        console.log(`    result      ${done.done}`)
        if (!order) fault('long: the setlist does not hold the charts in the order pasted')
        if (!onScreen) fault('long: the rows on screen are not in the order pasted')
        check('after the add', done)
        await shoot(`paste-done-${width}-${theme}`)
      }
    }

    // Enter as the review opens. The keyboard is on the heading and not on Add, so a second
    // Enter from a user who pressed it to look the list up adds nothing.
    {
      await open('four', THEMES[0], 1280, 800)
      win.focus()
      win.webContents.focus()
      await pressButton('Paste a list')
      await typeIn('mixed')
      await evalIn(win, `${button('Look up in library')}.focus(), 1`)
      const enter = async () => {
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' })
        win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' })
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' })
        await sleep(300)
      }
      await enter()
      await waitFor(win, reviewOpen, { what: 'the review opened from the keyboard' })
      await sleep(300)
      const on = await evalIn(
        win,
        `document.activeElement ? document.activeElement.textContent.trim() : null`
      )
      await enter()
      await enter()
      await sleep(400)
      const still = await evalIn(win, reviewOpen)
      const held = await evalIn(win, `window.__paste.titles().length`)
      console.log(
        `\nwindow 1280x800   enter\n  the review opened from the keyboard with focus on "${on}"; after two more presses of Enter the review is ${still ? 'still open' : 'GONE'} and the setlist holds ${held} charts`
      )
      if (!still || held !== 4) fault('Enter on arrival at the review added charts')
    }

    // Away and back. App tears a view down when another is shown, and Find on Chorus on a
    // line of the review shows another, so a review has to survive its own link.
    {
      await open('four', THEMES[0], 1280, 800)
      await pressButton('Paste a list')
      await typeIn('mixed')
      await pressButton('Look up in library')
      await waitFor(win, reviewOpen, { what: 'the review to leave and come back to' })
      const state = `(() => {
        const rows = [...document.querySelectorAll('.setlists tbody .p-row')]
        return {
          says: rows.map((r) => r.dataset.status),
          picked: rows[2] && rows[2].querySelector('select.pick') ? rows[2].querySelector('select.pick').selectedIndex : -1,
          eighth: rows[7] ? rows[7].querySelector('.title').textContent.trim() : null
        }
      })()`
      await sleep(300)
      await evalIn(
        win,
        `(() => {
          const rows = [...document.querySelectorAll('.setlists tbody .p-row')]
          rows[0].querySelector('input[type=checkbox]').click()
          const pick = rows[2].querySelector('select.pick')
          pick.value = '1'
          pick.dispatchEvent(new Event('change', { bubbles: true }))
          return 1
        })()`
      )
      await sleep(300)
      const before = await evalIn(win, state)
      await evalIn(win, `window.__paste.download('Master of Puppets', 'Metallica'), 1`)
      await clickNav(win, 'Library')
      await waitFor(
        win,
        `!!document.querySelector('.library h1') && !document.querySelector('.setlists')`,
        {
          what: 'the Library in place of the Setlists view'
        }
      )
      await sleep(400)
      await clickNav(win, 'Setlists')
      await waitFor(win, reviewOpen, { what: 'the review, back as it was left' })
      await waitFor(
        win,
        `document.querySelectorAll('.setlists tbody .p-row')[7].dataset.status !== 'none'`,
        { what: 'the line whose chart arrived while away' }
      )
      await sleep(300)
      const after = await evalIn(win, state)
      const wanted = before.says.map((say, i) => (i === 7 ? 'add' : say))
      console.log(
        `\nwindow 1280x800   return\n  left with rows ${before.says.join(',')} and chart ${before.picked + 1} picked on line 3;\n  back with rows ${after.says.join(',')} and chart ${after.picked + 1} picked; line 8 was "${before.eighth}" and is "${after.eighth}"`
      )
      if (before.says[0] !== 'off') fault('return: unticking line 1 did not take before leaving')
      if (JSON.stringify(after.says) !== JSON.stringify(wanted)) {
        fault(
          `return: the rows came back as ${after.says.join(',')} and should be ${wanted.join(',')}`
        )
      }
      if (after.picked !== 1) fault('return: the chart chosen on line 3 did not come back chosen')
      if (after.eighth !== 'Master of Puppets') {
        fault('return: the line whose chart arrived while away still has no match')
      }
      check('return', await evalIn(win, PASTE_SHAPE))
      await shoot('paste-return-1280-' + THEMES[0])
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
