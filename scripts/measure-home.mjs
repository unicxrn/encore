/**
 * Measure Home and the first-run screens in a real browser engine, without a window.
 *
 *     npm run build
 *     node_modules/electron/dist/electron scripts/measure-home.mjs
 *     SIZES=960x800,1120x800,1280x800,1440x900,1600x900,1920x1080 MODE=small ...
 *
 * Run it under xvfb, like every harness here. The jsdom tests cannot answer any of this: they
 * apply no CSS and compute no layout, so every card is zero pixels wide, nothing wraps and
 * nothing is cut off. This runs the built renderer in an offscreen window, which is never shown
 * on any desktop but keeps producing frames, and reads the geometry back out.
 *
 * What it asks, and what it refuses. Each line below is a check, and a check that fails prints
 * FAIL and makes the run exit 1, so a sweep can be read by its exit code:
 *
 *   sideways  The page pushing itself wider than its column, or the document wider than the
 *             window. Zero is the only pass.
 *   outside   Anything on the page whose box reaches past the page's own edges.
 *   clipped   Content cut off by a box that does not declare an ellipsis. A title that ends in
 *             three dots is a decision; a figure sliced by `overflow: hidden` is a bug.
 *   picks     The new songs on one row, six, four or three by the width of the page, and every
 *             card the same height.
 *   jumps     The Jump back in cards in whole rows, all one height.
 *   goals     The same for the goals, and no goal's line cut short.
 *   lists     The two list cards side by side or stacked, and rows of one height: a list whose
 *             rows disagree by a few pixels is a list the eye stumbles down.
 *   ways      The first-run screen's three ways forward, on one row or stacked, one height.
 *
 * It also reports what it does not judge: how many titles are ellipsised and the tightest box
 * among them, how far the page runs past the window, and where a row click lands. Home's rows
 * fill the chart panel, and the panel is `display: none` at 1120px and under, so the same click
 * has to reach the chart page there. After the click the page is measured a second time, because
 * the panel takes 374px and that is the narrowest Home is ever asked to be: 535px at a 1121px
 * window.
 *
 * The page is 212px narrower than the window, which is the sidebar, so 748px at the 960px
 * minimum and 1708px at 1920.
 *
 *     MODE=full     a library of 4,000 charts with every figure known (the default)
 *     MODE=small    a library of four charts
 *     MODE=fresh    a library nothing has been asked about yet: no health check, no update
 *                   check, sizes still being measured, no plays, and Chorus not answering.
 *                   Every section in its "not known" wording at once.
 *     MODE=empty    a library folder configured and a catalog with nothing in it
 *     MODE=scan     the same, with a scan running, which is what Home shows for the whole of a
 *                   first scan
 *     MODE=nofolder no library folder at all. This one cannot be reached at present and says so
 *                   and stops; the leg itself explains why.
 *     MODE=welcome  the first-run folder picker, with a candidate found. FOUND=1 to 4 says how
 *                   many: Clone Hero's own folder, then up to three from YARG's settings, which
 *                   is the most main ever sends. SHOT=file.png draws it for looking at
 *     MODE=nothing  the same picker with nothing detected, so it asks for a folder by hand
 *     MODE=tour     the welcome tour, over the picker, on every one of its screens
 *
 *     THEME=violet|midnight|light   which theme the window opens in (violet when not said)
 *     SHOTS=dir                     save a PNG of each window there, before and after the click
 *
 * What it touches: a throwaway user-data directory, and nothing else. Not the catalog, not the
 * library, not settings, and not the network. The preload it writes answers every bridge call
 * from memory, `fetch` is answered from memory and counted, so what Home asks
 * Chorus Encore is seen, and every cover is drawn by this file: the art scheme is
 * handled here and a request to the Chorus CDN is redirected to it.
 */
import { app, BrowserWindow, protocol, session } from 'electron'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  clickButton,
  evalIn,
  exitOnFailure,
  reached,
  remount,
  sleep,
  waitFor
} from './harness-lib.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.dirname(here)

const sizes = (process.env.SIZES || process.env.SIZE || '1280x800')
  .split(',')
  .map((size) => size.split('x').map(Number))
const mode = process.env.MODE || 'full'
// How many folders the picker's probe found, for MODE=welcome. One is what it has always been.
const found = Math.min(4, Math.max(1, Number(process.env.FOUND) || 1))
const theme = ['violet', 'midnight', 'light'].includes(process.env.THEME)
  ? process.env.THEME
  : 'violet'
const SHOTS = process.env.SHOTS || ''
// The what's new panel opens over the page whenever the stored version is not this build's, so
// the stub says the user has already seen this one.
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'encore-measure-'))
const preloadPath = path.join(scratch, 'preload.cjs')

/**
 * The bridge, answered from memory. Runs in the renderer, so it is written as a function and
 * serialized whole: nothing in it can reach a variable of this file except through `config`.
 */
function stubBridge(config) {
  const { MODE, THEME, VERSION, FOUND } = config
  // What main sends at most: Clone Hero's default folder, then three from YARG's settings. The
  // YARG paths are the lengths real ones are, a second drive and a launcher's own folder, and
  // the last is capped so the list shows a count that is a floor.
  const CANDIDATES = [
    {
      path: '/home/player/.clonehero/Songs',
      source: 'cloneHero',
      chartCount: 207,
      countCapped: false
    },
    {
      path: '/mnt/storage/music/YARG Songs/Customs and full album packs',
      source: 'yarg',
      chartCount: 1000,
      countCapped: true
    },
    {
      path: '/home/player/.local/share/YARC/Setlists/community',
      source: 'yarg',
      chartCount: 64,
      countCapped: false
    },
    {
      path: '/mnt/storage/music/Rhythm game charts/Not sorted yet',
      source: 'yarg',
      chartCount: 0,
      countCapped: false
    }
  ]
  const noLibrary = ['nofolder', 'welcome', 'nothing', 'tour'].includes(MODE)
  const settings = {
    libraryFolders: noLibrary ? [] : [{ path: '/home/player/.clonehero/Songs', isDefault: true }],
    waitingArtists: [],
    downloadFormat: 'sng',
    downloadConcurrency: 3,
    downloadVideos: false,
    chartFolderName: '{artist} - {name} ({charter})',
    previewVolume: 50,
    // The tour is a layer over whatever is underneath, so it is the one thing this flag decides.
    tourSeen: MODE !== 'tour',
    lastSeenVersion: VERSION,
    theme: THEME
  }

  const now = Date.now()
  const HOUR = 3600000
  const DAY = 24 * HOUR
  // Thirty-two hex characters that differ per chart. The leading letter matters: an md5 is the
  // host of an art address, and a host made only of digits is read as an IPv4 number and
  // refused as an invalid URL. A real md5 is all digits about once in three million.
  const hex = (i) => ('a' + (i * 2654435761).toString(16).padStart(8, '0').repeat(4)).slice(0, 32)

  // Twelve charts, which is more than any list on the page draws. The titles and names run from
  // short to long on purpose: a card that truncates has to be seen truncating, and a library of
  // "Chart 1" would never show it. One has no cover, so the placeholder is on screen too.
  const TITLES = [
    ['Paper Lanterns', 'Glass Harbor', 'Ashgrove'],
    ['The Long Way Down To The Water', 'Northern Static', 'Ashgrove'],
    ['Halogen', 'Marrow & Vine', 'Quillfeather'],
    [
      'A Very Long Chart Title To See Where It Truncates In A Card',
      'The Saltwater Republic',
      'SomeCharterWithALongName'
    ],
    ['Undertow', 'Glass Harbor', 'Quillfeather'],
    ['Seventeen Minutes Of Daylight', 'Ember Atlas', 'Ashgrove'],
    ['Ironwork', 'Northern Static', 'Dunmore'],
    ['Low Tide Anthem', 'Marrow & Vine', 'Dunmore'],
    ['Signal Fire', 'Ember Atlas', 'Quillfeather'],
    ['Kite Season', 'Glass Harbor', 'Ashgrove'],
    ['Overpass', 'The Saltwater Republic', 'Dunmore'],
    ['Last Train Home', 'Northern Static', 'Ashgrove']
  ]
  const AGES = [20 * 60000, 2 * HOUR, 5 * HOUR, 26 * HOUR, 30 * HOUR, 3 * DAY, 5 * DAY, 9 * DAY]
  const LIBRARY = MODE === 'small' ? 4 : MODE === 'full' || MODE === 'fresh' ? 4000 : 0
  const records = TITLES.slice(0, Math.min(LIBRARY, TITLES.length)).map(
    ([name, artist, charter], i) => ({
      path: '/home/player/.clonehero/Songs/' + artist + ' - ' + name,
      chartType: i % 2 === 0 ? 'folder' : 'sng',
      name,
      artist,
      album: 'An Album',
      genre: 'Rock',
      year: 2011 + i,
      charter,
      diffGuitar: 4,
      diffBass: 3,
      diffDrums: 5,
      songLength: 250000,
      albumArtMd5: i === 2 ? null : hex(i + 1),
      instruments: ['guitar', 'bass', 'drums'],
      noteCounts: [],
      maxNps: [],
      hasVideo: false,
      hasBackground: false,
      hasAlbumArt: i !== 2,
      hasLyrics: false,
      // The fields the chart page reads and the list does not. Main fills every one of these
      // from the schema's defaults; nothing does that here, and a row click at a width with no
      // panel opens that page.
      diffKeys: null,
      diffVocals: null,
      diffBand: null,
      diffRhythm: null,
      diffGuitarCoop: null,
      diffDrumsReal: null,
      diffGuitarGhl: null,
      diffBassGhl: null,
      diffRhythmGhl: null,
      diffGuitarCoopGhl: null,
      previewStartTime: null,
      icon: null,
      loadingPhrase: null,
      albumTrack: null,
      playlistTrack: null,
      drumType: null,
      modchart: false,
      proDrums: false,
      fiveLaneDrums: false,
      has2xKick: false,
      hasSoloSections: false,
      hasVocals: false,
      hasOpenNotes: false,
      hasTapNotes: false,
      hasForcedNotes: false,
      hasFlexLanes: false,
      chartHash: hex(500 + i),
      tempoMapHash: hex(600 + i),
      cloneHeroChecksum: hex(100 + i),
      addedAt: now - AGES[Math.min(i, AGES.length - 1)] - i * 60000,
      folderHash: hex(200 + i),
      modifiedTime: 0,
      scanVersion: 1
    })
  )

  const ranked = (top) => ({ top, otherValues: 0, otherCharts: 0, unknownCharts: 0 })
  const composition = {
    chartCount: LIBRARY,
    charterCount: LIBRARY === 4 ? 3 : 143,
    totalLengthMs: LIBRARY === 4 ? 17 * 60000 : 262 * HOUR,
    chartsWithLength: LIBRARY,
    genres: ranked([{ value: 'Rock', count: LIBRARY }]),
    charters: ranked(
      LIBRARY === 4
        ? [
            { value: 'Ashgrove', count: 2 },
            { value: 'Quillfeather', count: 1 }
          ]
        : [
            { value: 'Ashgrove', count: 612 },
            { value: 'Quillfeather', count: 388 },
            { value: 'Dunmore', count: 201 }
          ]
    ),
    decades: { known: [], unknownCharts: LIBRARY },
    lengths: { buckets: [], unknownCharts: 0 },
    intensity: []
  }

  const broken = LIBRARY === 4 ? 0 : 12
  const counted = (charts, findings) => ({ charts, findings })
  const health = {
    checkedAt: MODE === 'fresh' ? null : now - 2 * HOUR,
    checkedKind: MODE === 'fresh' ? null : 'full',
    chartsChecked: MODE === 'fresh' ? 0 : LIBRARY,
    chartsWithFindings: MODE === 'fresh' ? 0 : broken * 3,
    brokenCharts: MODE === 'fresh' ? 0 : broken,
    attentionCharts: MODE === 'fresh' ? 0 : broken + 19,
    bySeverity: {
      blocking: counted(MODE === 'fresh' ? 0 : broken, MODE === 'fresh' ? 0 : broken + 2),
      portability: counted(0, 0),
      quality: counted(0, 0)
    },
    fixable: counted(MODE === 'fresh' ? 0 : broken === 0 ? 0 : 9, MODE === 'fresh' ? 0 : 9),
    running: null
  }
  const updates = {
    lastRunAt: MODE === 'fresh' ? null : now - 5 * HOUR,
    lastOutcome: MODE === 'fresh' ? null : 'complete',
    lastCompleteAt: MODE === 'fresh' ? null : now - 5 * HOUR,
    checkable: Math.max(0, LIBRARY - (LIBRARY === 4 ? 0 : 38)),
    checked: MODE === 'fresh' ? 0 : Math.max(0, LIBRARY - (LIBRARY === 4 ? 0 : 38)),
    outdated: MODE === 'fresh' || LIBRARY === 4 ? 0 : 7,
    ignored: 0,
    due: 0,
    running: null,
    nextAutoAt: null
  }
  // Eight plays over five charts, newest first, which is what main sends: the same chart twice
  // in a row is the ordinary case, and the row draws it once.
  const PLAYED = [0, 0, 3, 1, 3, 4, 6, 1]
  const plays =
    MODE === 'fresh'
      ? []
      : PLAYED.filter((i) => i < records.length).map((i, n) => ({
          checksum: records[i].cloneHeroChecksum,
          playedAt: new Date(now - (n + 1) * 7 * HOUR).toISOString(),
          songName: records[i].name,
          artistName: records[i].artist,
          charterName: records[i].charter,
          instrument: 'guitar',
          difficulty: 'expert',
          score: 180000 - n * 9000,
          accuracy: n === 2 ? 1 : 0.96 - n * 0.02,
          isFc: n === 2,
          isPfc: false
        }))

  const answers = {
    settingsGet: () => settings,
    settingsSet: () => undefined,
    // Three questions arrive here: the newest charts, a title looked up for a play, and a plain
    // page for whoever else asks. The lookup is answered the way FTS would, by the words.
    catalogQuery: (filter = {}) => {
      if (filter.sort === 'added') {
        return [...records].sort((a, b) => b.addedAt - a.addedAt).slice(0, filter.limit ?? 100)
      }
      const search = (filter.search || '').toLowerCase()
      return search === '' ? records : records.filter((r) => search.includes(r.name.toLowerCase()))
    },
    catalogCount: () => LIBRARY,
    catalogComposition: () => composition,
    healthSummary: () => health,
    updatesLibraryStatus: () => updates,
    catalogScan: () => undefined,
    catalogScanCancel: () => undefined,
    catalogFacets: () => ({ artists: [], genres: [], charters: [], years: [] }),
    // The picker's probe. 'nothing' is the branch that found no Clone Hero folder at all.
    libraryDetect: () => (MODE === 'nothing' ? [] : CANDIDATES.slice(0, FOUND)),
    pickFolder: () => null,
    playSummaries: () => [],
    playLifetime: () => ({ available: false, reason: 'noFile', entries: [] }),
    playStatus: () =>
      plays.length === 0
        ? { available: false, reason: 'noFile', path: null, playCount: 0 }
        : { available: true, reason: 'ok', path: '/scores/scorestats.json', playCount: 31 },
    playStats: () => ({ topCharts: plays.map((p) => ({ artistName: p.artistName })) }),
    playGoals: () => ({
      goals: MODE === 'full' ? goals : [],
      levelScores: []
    }),
    playInsights: () => ({
      days: [],
      coverage: { inLibrary: LIBRARY, identified: LIBRARY, withPlay: 5, playsOffLibrary: 0 },
      topCharters: [],
      recent: plays
    }),
    // One chart of every answer is already in the library, so the list is seen leaving it out.
    existsByMeta: (keys) =>
      Array.isArray(keys) ? keys.map((key) => key.name === 'Already On The Shelf') : [],
    ownsSongs: (songs) =>
      Array.isArray(songs) ? songs.map((song) => song.name === 'Already On The Shelf') : [],
    downloadAdd: () => undefined,
    downloadList: () => [],
    favouritesList: () => [],
    setlistsList: () => [],
    appUpdateStatus: () => ({ state: 'idle' })
  }

  // One of each kind, with the longest line each can come to.
  const goal = (kind, i, fields) => ({
    kind,
    chart: records[i],
    percent: null,
    difficulty: null,
    next: null,
    timesPlayed: 0,
    lastPlayedAt: null,
    ...fields
  })
  const goals =
    MODE !== 'full'
      ? []
      : [
          goal('almost', 3, { percent: 98, difficulty: 'Expert' }),
          goal('stepUp', 5, { percent: 94, difficulty: 'Medium', next: 'Expert' }),
          goal('harder', 6, {}),
          goal('again', 7, {
            timesPlayed: 12,
            lastPlayedAt: new Date(now - 200 * DAY).toISOString()
          })
        ]

  // The scan store subscribes to this on startup, and a progress event is the only way Home is
  // told a scan is running. Held so MODE=scan can deliver one.
  let onScan = () => {}
  window.encore = new Proxy(
    {},
    {
      get(_target, key) {
        if (typeof key !== 'string') return undefined
        if (key === 'platform') return process.platform
        if (key === 'onScanProgress') {
          return (cb) => {
            onScan = cb
            return () => {}
          }
        }
        if (key.startsWith('on')) return () => () => {}
        return (...args) => Promise.resolve(answers[key] ? answers[key](...args) : undefined)
      }
    }
  )
  window.measureScan = (percent) =>
    onScan({
      jobId: 'scan',
      kind: 'scan',
      phase: 'scanning',
      percent,
      message: null,
      status: 'running'
    })

  // Chorus Encore, answered from memory and counted. Home asks for the uploads and then for the
  // new songs, and `chorusRequests` is how this file sees what it sent. The answer is the asked charter's
  // newest uploads, so the rows on screen are by the charter the library named.
  const UPLOADS = [
    'Cinder And Salt',
    'Already On The Shelf',
    'The Weight Of Small Hours',
    'Harbor Lights',
    'An Extremely Long Song Title That Has To Give Way Before The Button Does',
    'Field Recording No. 4',
    'Parallax',
    'Winter Count'
  ]
  window.chorusRequests = []
  window.fetch = (_url, init) => {
    const body = JSON.parse((init && init.body) || '{}')
    const charter = (body.charter && body.charter.value) || 'Somebody'
    window.chorusRequests.push(charter)
    if (MODE === 'fresh') {
      return Promise.resolve(new Response('{}', { status: 503 }))
    }
    const data = UPLOADS.map((name, i) => ({
      chartId: 5000 + i,
      songId: 900 + i,
      md5: hex(300 + i),
      albumArtMd5: i === 3 ? null : hex(400 + i),
      hasVideoBackground: i === 2,
      name,
      artist: ['Ember Atlas', 'Glass Harbor', 'The Saltwater Republic', 'Northern Static'][i % 4],
      album: 'An Album',
      genre: 'Rock',
      year: '2026',
      charter,
      song_length: 250000 + i * 1000,
      diff_guitar: 4,
      diff_bass: 3,
      diff_drums: 5,
      diff_keys: null,
      diff_vocals: null,
      modifiedTime: new Date(now - (i * 2 + 1) * 11 * HOUR).toISOString(),
      notesData: {
        instruments: ['guitar', 'bass', 'drums'],
        noteCounts: [{ instrument: 'guitar', difficulty: 'expert', count: 900 }]
      }
    }))
    // A real Response, not a shape that looks like one: searchCharts tells an answer from a
    // thrown error with an instanceof check.
    return Promise.resolve(
      new Response(JSON.stringify({ found: data.length, out_of: 95214, page: 1, data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    )
  }
}

fs.writeFileSync(
  preloadPath,
  `(${stubBridge.toString()})(${JSON.stringify({ MODE: mode, THEME: theme, VERSION: version, FOUND: found })})\n`
)

app.setPath('userData', path.join(scratch, 'userdata'))
app.commandLine.appendSwitch('disable-gpu')
// The art scheme has to be declared before the app is ready, as main declares it, or the
// renderer treats `encore-art://` as an address it cannot load from.
protocol.registerSchemesAsPrivileged([
  { scheme: 'encore-art', privileges: { standard: true, secure: true, supportFetchAPI: true } }
])

// One window per size, each destroyed before the next opens. Electron quits when the last
// window closes unless something is listening, and this is that something.
app.on('window-all-closed', () => {})

exitOnFailure('measure-home')

/**
 * A cover, drawn from the md5 that names it: two tones split on the diagonal.
 *
 * Covers are most of what this page looks like, and a page of grey placeholders measures the
 * same and cannot be judged by eye. These are stand-ins, drawn here so a screenshot never
 * depends on a CDN answering.
 */
const COVERS = [
  ['#c9a227', '#3a2a06'],
  ['#e11d48', '#3b0a17'],
  ['#7c3aed', '#1b1035'],
  ['#f97316', '#3a1a05'],
  ['#10b981', '#06281d'],
  ['#0ea5e9', '#072634'],
  ['#ec4899', '#3a0b24'],
  ['#84cc16', '#1c2a06'],
  ['#64748b', '#151b24']
]
function coverFor(md5) {
  const [light, dark] = COVERS[parseInt(md5.slice(0, 4), 16) % COVERS.length]
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">` +
    `<rect width="64" height="64" fill="${dark}"/>` +
    `<polygon points="0,0 66,0 0,66" fill="${light}"/></svg>`
  )
}

/**
 * Home, as layout has it. Everything is measured against the page's own box.
 *
 * `clipped` and `ellipsised` are the same test, `scrollWidth` past `clientWidth`, read two ways:
 * on an element that declares an ellipsis it is a title giving way as designed, and on one that
 * does not it is content cut off. The 1px tolerance is for subpixel text metrics.
 */
const HOME = `(() => {
  const round = (n) => Math.round(n)
  const view = document.querySelector('.view')
  const home = document.querySelector('.home')
  const viewBox = view.getBoundingClientRect()
  const homeBox = home.getBoundingClientRect()
  const all = (sel) => [...home.querySelectorAll(sel)]
  const tally = (list) => [...new Set(list)].map((v) => v + ' x' + list.filter((x) => x === v).length)
  const grid = (sel) => {
    const els = all(sel).filter((el) => el.offsetParent !== null)
    const boxes = els.map((el) => el.getBoundingClientRect())
    const tops = [...new Set(boxes.map((b) => round(b.top)))]
    return {
      count: els.length,
      perRow: tops.map((top) => boxes.filter((b) => round(b.top) === top).length),
      // Heights by row: a grid stretches a row to its tallest cell, so a mismatch inside one
      // row is a cell that is not stretching.
      heights: tops.map((top) => tally(boxes.filter((b) => round(b.top) === top).map((b) => round(b.height)))),
      widths: boxes.length ? [round(Math.min(...boxes.map((b) => b.width))), round(Math.max(...boxes.map((b) => b.width)))] : null
    }
  }

  const ellipsised = {}
  const clipped = []
  const outside = []
  for (const el of all('*')) {
    const style = getComputedStyle(el)
    const cls = (el.getAttribute('class') || el.tagName.toLowerCase()).split(' ')[0]
    const box = el.getBoundingClientRect()
    if (box.width > 0 && (box.right > homeBox.right + 1 || box.left < homeBox.left - 1)) {
      outside.push(cls)
    }
    const over = el.scrollWidth - el.clientWidth
    if (style.textOverflow === 'ellipsis') {
      const seen = ellipsised[cls] || (ellipsised[cls] = { cls, of: 0, cut: 0, narrowest: Infinity, says: '' })
      seen.of++
      if (over > 1) {
        seen.cut++
        if (el.clientWidth < seen.narrowest) {
          seen.narrowest = el.clientWidth
          seen.says = (el.textContent || '').trim().slice(0, 40)
        }
      }
    } else if (over > 1 && style.overflowX !== 'visible') {
      clipped.push(cls + ' by ' + over + 'px')
    }
  }
  // What a goal asks for is a sentence, and half of one is no goal.
  const goalText = all('.g-line')
    .filter((el) => el.scrollWidth - el.clientWidth > 1 || el.getBoundingClientRect().right > el.closest('.goal').getBoundingClientRect().right)
    .map((el) => (el.textContent || '').trim())

  const firstRun = home.querySelector('.first-run')
  const rows = all('.row')
  const firstRow = rows[0] || null
  return {
    viewWidth: round(viewBox.width),
    viewHeight: round(viewBox.height),
    pageWidth: round(homeBox.width),
    // What the stylesheet's container queries are asked about: the page inside its padding.
    innerWidth: round(home.clientWidth - parseFloat(getComputedStyle(home).paddingLeft) - parseFloat(getComputedStyle(home).paddingRight)),
    lede: (home.querySelector('.lede')?.textContent || '').replace(/\\s+/g, ' ').trim(),
    picks: grid('.picks > *:nth-child(-n + 6)'),
    picksWaiting: all('.pick-wait').length,
    goals: grid('.goal'),
    goalSays: all('.goal').map((el) => [...el.querySelectorAll('.g-kind, .j-name, .g-line')].map((s) => s.textContent.trim()).join(' | ')),
    goalText,
    jumps: grid('.jump:not(.goal)'),
    strip: (home.querySelector('.strip')?.textContent || '').replace(/\\s+/g, ' ').trim() || null,
    cards: grid('.card'),
    notes: all('.card .note').map((el) => (el.textContent || '').replace(/\\s+/g, ' ').trim()),
    listRows: rows.length,
    rowHeights: tally(rows.map((r) => round(r.getBoundingClientRect().height))),
    covers: tally(all('.cover').map((c) => round(c.getBoundingClientRect().width) + 'x' + round(c.getBoundingClientRect().height))),
    firstRun: firstRun ? (firstRun.querySelector('.fr-title')?.textContent || '').trim() : null,
    ways: grid('.way'),
    firstRowBottom: firstRow ? round(firstRow.getBoundingClientRect().bottom - viewBox.top) : null,
    ellipsised: Object.values(ellipsised).filter((b) => b.cut > 0).sort((a, b) => a.narrowest - b.narrowest),
    clipped,
    outside: [...new Set(outside)],
    pageTallerBy: round(homeBox.height - viewBox.height),
    sidewaysBy: view.scrollWidth - view.clientWidth,
    docSidewaysBy: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    theme: document.documentElement.getAttribute('data-theme'),
    dialogOpen: !!document.querySelector('[role="dialog"]'),
    backgroundError: (() => {
      const strip = document.querySelector('button[aria-label="Dismiss background error"]')?.parentElement
      return strip ? (strip.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 120) : null
    })(),
    chorusRequests: window.chorusRequests
  }
})()`

/** Where a click on the first Home row landed, read the way the Explore script reads it. */
const LANDING = `(() => {
  const round = (n) => Math.round(n)
  const rail = document.querySelector('.rail')
  return {
    railDisplay: rail ? getComputedStyle(rail).display : 'absent',
    railWidth: rail ? round(rail.getBoundingClientRect().width) : null,
    railFilled: !!document.querySelector('.rail .art'),
    homeStillUp: !!document.querySelector('.home'),
    pageOpen: !!document.querySelector('.detail')
  }
})()`

/**
 * The first-run card, and the tour over it.
 *
 * `overflowsBy` is how much taller the card is than the box it sits in. The picker scrolls, so
 * a card taller than a short window is allowed, and what is asked instead is whether both ends
 * of it can be reached: `topCut` is how far the card's top is above the top of the scroller with
 * the scroller at rest, which is what a card centred by its container does to its top half, and
 * `reach` is how far the last button is past the bottom after scrolling all the way down.
 * `outside` is anything in the card drawn past its edges, which a long path is the likeliest to
 * do.
 */
const FIRSTRUN = `(() => {
  const round = (n) => Math.round(n)
  const view = document.querySelector('.view')
  const card = document.querySelector('.welcome .card')
  const tour = document.querySelector('.tour .card')
  const box = view.getBoundingClientRect()
  const shape = (el) => el === null ? null : {
    width: round(el.getBoundingClientRect().width),
    height: round(el.getBoundingClientRect().height),
    top: round(el.getBoundingClientRect().top),
    bottom: round(el.getBoundingClientRect().bottom)
  }
  const buttons = [...(card ? card.querySelectorAll('button') : [])].map((b) => ({
    label: (b.textContent || '').trim(),
    width: round(b.getBoundingClientRect().width),
    height: round(b.getBoundingClientRect().height),
    clipped: b.scrollWidth > b.clientWidth + 1
  }))
  const scroller = document.querySelector('.welcome')
  let topCut = null
  let reach = null
  const outside = []
  if (card && scroller) {
    scroller.scrollTop = 0
    const pane = scroller.getBoundingClientRect()
    topCut = round(pane.top - card.getBoundingClientRect().top)
    const edges = card.getBoundingClientRect()
    for (const el of card.querySelectorAll('*')) {
      const r = el.getBoundingClientRect()
      if (r.width === 0 && r.height === 0) continue
      if (r.right > edges.right + 0.5 || r.left < edges.left - 0.5) {
        outside.push((el.className || el.tagName).toString().split(' ')[0] + ' by ' + round(Math.max(r.right - edges.right, edges.left - r.left)) + 'px')
      }
    }
    scroller.scrollTop = scroller.scrollHeight
    const last = [...card.querySelectorAll('button')].pop()
    reach = last ? round(last.getBoundingClientRect().bottom - pane.bottom) : null
    scroller.scrollTop = 0
  }
  return {
    found: card ? card.querySelectorAll('.found').length : 0,
    counts: card ? [...card.querySelectorAll('.count')].map((c) => ({
      says: [...c.children].map((part) => part.textContent.trim()).join(' '),
      lines: round(c.getBoundingClientRect().height / parseFloat(getComputedStyle(c).lineHeight))
    })) : [],
    topCut,
    reach,
    outside,
    theme: document.documentElement.dataset.theme,
    viewWidth: round(box.width),
    viewHeight: round(box.height),
    card: shape(card),
    tour: shape(tour),
    tourFoot: shape(document.querySelector('.tour .foot')),
    tourTitle: tour ? (document.querySelector('.tour .title') || {}).textContent : null,
    buttons,
    overflowsBy: card ? round(card.getBoundingClientRect().height - box.height + 48) : null,
    docSidewaysBy: document.documentElement.scrollWidth - document.documentElement.clientWidth
  }
})()`

let failures = 0

/** One judged line. `problem` is null for a pass and the reason for a failure. */
function judge(name, said, problem) {
  if (problem !== null) failures += 1
  console.log(
    `  ${name.padEnd(13)} ${problem === null ? 'ok  ' : 'FAIL'}  ${said}${problem === null ? '' : `  <- ${problem}`}`
  )
}

/** Every cell of a grid in a row the same height, or which rows are not. */
const uneven = (grid) =>
  grid.heights.some((row) => row.length > 1)
    ? `uneven heights ${JSON.stringify(grid.heights)}`
    : null

/**
 * Print one measurement of Home and judge it. `label` says which: at rest, or with the chart
 * panel open beside it.
 */
function report(shape, label) {
  console.log(
    `\n  ${label}: page ${shape.pageWidth}px (${shape.innerWidth}px inside its padding) in a ${shape.viewWidth}x${shape.viewHeight} view`
  )
  console.log(`  ${'says'.padEnd(13)}       "${shape.lede}"`)
  judge(
    'sideways',
    `view ${shape.sidewaysBy}px, document ${shape.docSidewaysBy}px`,
    shape.sidewaysBy === 0 && shape.docSidewaysBy === 0 ? null : 'the page scrolls sideways'
  )
  judge(
    'outside',
    shape.outside.length === 0 ? 'nothing past the page edge' : shape.outside.join(', '),
    shape.outside.length === 0 ? null : 'boxes reach past the page'
  )
  judge(
    'clipped',
    shape.clipped.length === 0 ? 'nothing cut off' : shape.clipped.join(', '),
    shape.clipped.length === 0 ? null : 'content cut off with no ellipsis'
  )
  if (shape.dialogOpen) judge('dialog', 'a dialog is open over the page', 'the page is covered')
  if (shape.backgroundError !== null) {
    judge('errors', shape.backgroundError, 'the background error strip is showing')
  }

  if (shape.firstRun !== null) {
    const perRow = JSON.stringify(shape.ways.perRow)
    judge(
      'ways',
      `"${shape.firstRun}", ${shape.ways.count} ways as ${perRow}, heights ${JSON.stringify(shape.ways.heights)}`,
      shape.ways.count !== 3
        ? 'expected three ways forward'
        : perRow !== '[3]' && perRow !== '[1,1,1]'
          ? 'the ways wrap unevenly'
          : uneven(shape.ways)
    )
    judge(
      'picks',
      `${shape.picks.count} drawn`,
      shape.picks.count === 0 ? null : 'new songs on an empty library'
    )
  } else {
    if (shape.picks.count > 0) {
      const perRow = JSON.stringify(shape.picks.perRow)
      // The widths are the stylesheet's. Written here as well as there because this is the check
      // that the rule did what it says.
      const expected = shape.innerWidth >= 1160 ? '[6]' : shape.innerWidth >= 720 ? '[4]' : '[3]'
      judge(
        'picks',
        `${shape.picks.count} as ${perRow}, ${shape.picks.widths[0]}px to ${shape.picks.widths[1]}px wide, heights ${JSON.stringify(shape.picks.heights)}`,
        shape.picksWaiting > 0
          ? 'still waiting for songs'
          : perRow !== expected
            ? `expected ${expected} at this width`
            : uneven(shape.picks)
      )
    } else {
      judge('picks', 'none', mode === 'fresh' ? null : 'no new songs over a library with charts')
    }
    if (shape.goals.count > 0) {
      judge(
        'goals',
        `${shape.goals.count} as ${JSON.stringify(shape.goals.perRow)}, heights ${JSON.stringify(shape.goals.heights)}`,
        shape.goalText.length > 0
          ? `a goal cut short: ${shape.goalText.join(' / ')}`
          : uneven(shape.goals)
      )
      for (const says of shape.goalSays) console.log(`    ${says}`)
    } else {
      judge('goals', 'none', mode === 'full' ? 'no goals with scores on record' : null)
    }
    if (shape.jumps.count > 0) {
      const rows = shape.jumps.perRow
      const whole = rows.slice(0, -1).every((n) => n === rows[0])
      judge(
        'jumps',
        `${shape.jumps.count} as ${JSON.stringify(rows)}, ${shape.jumps.widths[0]}px to ${shape.jumps.widths[1]}px wide, heights ${JSON.stringify(shape.jumps.heights)}`,
        !whole ? 'the cards wrap unevenly' : uneven(shape.jumps)
      )
    } else {
      console.log(`  ${'jumps'.padEnd(13)}       none: "${shape.strip}"`)
    }
    judge(
      'lists',
      `${shape.cards.count} cards as ${JSON.stringify(shape.cards.perRow)}, ${shape.listRows} list rows of ${JSON.stringify(shape.rowHeights)}, covers ${JSON.stringify(shape.covers)}`,
      shape.rowHeights.length > 1 ? 'list rows of more than one height' : null
    )
    for (const note of shape.notes) console.log(`    note: "${note}"`)
    console.log(
      `  ${'chorus'.padEnd(13)}       ${shape.chorusRequests.length} request${shape.chorusRequests.length === 1 ? '' : 's'}${shape.chorusRequests.length ? `, about ${shape.chorusRequests.join(', ')}` : ''}`
    )
  }
  console.log(
    `  ${'page'.padEnd(13)}       ${shape.pageTallerBy > 0 ? `${shape.pageTallerBy}px past the box, scrolls` : 'fits the box'}`
  )
  for (const box of shape.ellipsised) {
    console.log(
      `    .${box.cls} ${box.cut}/${box.of} ellipsised, tightest ${box.narrowest}px: "${box.says}"`
    )
  }
}

async function capture(win, width, name) {
  if (SHOTS === '') return
  fs.mkdirSync(SHOTS, { recursive: true })
  const image = await win.webContents.capturePage()
  fs.writeFileSync(path.join(SHOTS, `home-${mode}-${theme}-${width}-${name}.png`), image.toPNG())
}

/** The welcome picker and the tour, which stand where Home would on a first run. */
async function firstRunLeg(win, width, height) {
  await waitFor(
    win,
    `document.querySelector('.welcome .card') || document.querySelector('.tour')`,
    {
      what: 'the welcome card or the tour'
    }
  )
  await sleep(1200)
  if (mode === 'tour') {
    // Every screen, because the card is pinned at one height and the footer at another, and a
    // screen that broke either would be the one nobody looked at. The count comes off the
    // card's own "1 of N", so a screen added to the tour is a screen this measures.
    const total = Number(
      (await evalIn(win, `document.querySelector('.tour .count').textContent`)).split(' of ')[1]
    )
    for (let step = 1; step <= total; step += 1) {
      const shape = await evalIn(win, FIRSTRUN)
      console.log(
        `window ${width}x${height}  view ${shape.viewWidth}x${shape.viewHeight}  tour screen ${step}: "${shape.tourTitle}"`
      )
      console.log(
        `  card          ${shape.tour.width}x${shape.tour.height}, footer ${shape.tourFoot.height}px, top ${shape.tour.top} bottom ${shape.tour.bottom}`
      )
      if (step < total) {
        await evalIn(
          win,
          `[...document.querySelectorAll('.tour button')].find(b => b.textContent.trim() === 'Next').click(), 1`
        )
        await sleep(500)
      }
    }
    return
  }
  const shape = await evalIn(win, FIRSTRUN)
  const faults = []
  console.log(
    `window ${width}x${height}  view ${shape.viewWidth}x${shape.viewHeight}  ${mode}  ${shape.found} found  ${shape.theme}`
  )
  console.log(
    `  card          ${shape.card.width}x${shape.card.height}, top ${shape.card.top}, bottom ${shape.card.bottom}`
  )
  console.log(
    `  fits          ${shape.overflowsBy <= 0 ? 'yes' : `no, ${shape.overflowsBy}px taller than the box, and it scrolls`}`
  )
  console.log(
    `  reachable     top ${shape.topCut > 0 ? `CUT by ${shape.topCut}px` : 'yes'}, last button ${shape.reach > 0 ? `${shape.reach}px PAST THE END` : 'yes'}`
  )
  if (shape.topCut > 0) faults.push(`the top ${shape.topCut}px of the card cannot be scrolled to`)
  if (shape.reach > 0) faults.push(`the last button ends ${shape.reach}px below the scroller`)
  console.log(
    `  buttons       ${shape.buttons.map((b) => `${b.label} ${b.width}x${b.height}${b.clipped ? ' CLIPPED' : ''}`).join(', ')}`
  )
  for (const b of shape.buttons) if (b.clipped) faults.push(`button "${b.label}" is clipped`)
  console.log('  folders')
  for (const c of shape.counts) {
    console.log(`    ${c.lines} line${c.lines === 1 ? ' ' : 's'}  ${c.says}`)
    if (c.lines > 1) faults.push(`"${c.says}" took ${c.lines} lines`)
  }
  for (const o of shape.outside) faults.push(`drawn outside the card: ${o}`)
  console.log(`  sideways      document ${shape.docSidewaysBy}px`)
  if (shape.docSidewaysBy > 0) {
    faults.push(`the document scrolls sideways by ${shape.docSidewaysBy}px`)
  }
  if (process.env.SHOT) {
    // The stub's settings name this build's version, so the what's new panel is not over the
    // picker and the card is the whole of the picture.
    await sleep(600)
    fs.writeFileSync(process.env.SHOT, (await win.webContents.capturePage()).toPNG())
    console.log(`  drawn to      ${process.env.SHOT}`)
  }
  for (const f of faults) console.log(`  FAULT         ${f}`)
  console.log(faults.length === 0 ? '  faults        none' : `  faults        ${faults.length}`)
  failures += faults.length
}

async function measure(width, height) {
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
  // An error nobody caught is printed with where it came from. The page's own strip says only
  // the message, and "Invalid URL" does not say whose.
  win.webContents.on('console-message', (details) => {
    if (details.level === 'error') console.log(`  console error: ${details.message}`)
  })
  await win.loadFile(path.join(root, 'out', 'renderer', 'index.html'))

  if (mode === 'welcome' || mode === 'nothing' || mode === 'tour') {
    await firstRunLeg(win, width, height)
    win.destroy()
    return
  }

  // With no folder configured the first-run picker stands in Home's place, so the one path to
  // Home's own no-folder state is the way a user reaches it: answer the picker with "Explore
  // charts instead", which sets nothing, then come back through the sidebar.
  if (mode === 'nofolder') {
    await clickButton(win, 'Explore charts instead')
    await remount(win, 'Home')
    // This mode is currently unreachable, and it is worth saying so and not timing out on Home
    // and reading as "Home never drew". "Explore charts instead" sets `welcomeDismissed`, and
    // the choice between the picker and Home is made in the app shell, which is mounted once
    // and never again: a store written after that does not move it, and the round trip above
    // cannot remount the thing making the decision. `remount` in harness-lib.mjs has the whole
    // of it. Home's no-folder wording is covered by its component test.
    if (await reached(win, `document.querySelector('.welcome .card')`, 2000)) {
      throw new Error(
        'MODE=nofolder cannot be reached: the picker is still up after being answered, because ' +
          'the app shell decides between it and Home from a store it read once. Nothing this ' +
          'harness can press changes that. See `remount` in harness-lib.mjs.'
      )
    }
  }

  await waitFor(win, `document.querySelector('.home')`, {
    what: 'Home',
    context: `document.querySelector('.view')?.textContent.trim().replace(/\\s+/g, ' ').slice(0, 160) ?? document.body.innerText.replace(/\\s+/g, ' ').slice(300, 500)`
  })
  // A running scan is a progress event, not a call: `catalog:scan` resolves once the scan has
  // STARTED, and everything Home draws about it comes from the event stream after that.
  if (mode === 'scan') await evalIn(win, `window.measureScan(42), 1`)
  // The page is known to have settled when the thing its mode ends on is drawn: the lists
  // for a library, the first-run heading for none.
  await waitFor(
    win,
    mode === 'empty' || mode === 'scan'
      ? `document.querySelector('.home .first-run')`
      : `document.querySelector('.home .lists')`,
    { what: mode === 'empty' || mode === 'scan' ? 'the first-run screen' : "Home's lists" }
  )
  // Long enough for every store to answer, the one Chorus request to land and covers to decode.
  await sleep(2500)

  console.log(`\nwindow ${width}x${height}  ${mode}  ${theme}`)
  const resting = await evalIn(win, HOME)
  if (resting.theme !== theme) {
    judge('theme', `the root says ${resting.theme}`, `asked for ${theme}`)
  }
  report(resting, 'at rest')
  await capture(win, width, 'rest')

  if (resting.listRows > 0) {
    await evalIn(win, `document.querySelector('.home .row').click(), 1`)
    await sleep(1200)
    const landed = await evalIn(win, LANDING)
    console.log(
      `\n  row click           panel ${landed.railDisplay}${landed.railWidth === null ? '' : ` ${landed.railWidth}px`}, filled ${landed.railFilled}, Home up ${landed.homeStillUp}, chart page ${landed.pageOpen}`
    )
    // The panel only takes its column above 1120px. Where it did, Home is 374px narrower than
    // it was a moment ago, and that page is measured on its own terms.
    if (landed.homeStillUp && landed.railDisplay !== 'none' && landed.railDisplay !== 'absent') {
      report(await evalIn(win, HOME), 'with the chart panel open')
      await capture(win, width, 'panel')
    } else {
      await capture(win, width, 'page')
    }
  }
  win.destroy()
}

app.whenReady().then(async () => {
  protocol.handle('encore-art', (request) => {
    const md5 = new URL(request.url).hostname
    return new Response(coverFor(md5), { headers: { 'Content-Type': 'image/svg+xml' } })
  })
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['https://files.enchor.us/*'] },
    (details, respond) => {
      const md5 = /([0-9a-f]{32})/.exec(details.url)?.[1] ?? '0'.repeat(32)
      respond({ redirectURL: `encore-art://${md5}` })
    }
  )

  for (const [width, height] of sizes) await measure(width, height)

  console.log(failures === 0 ? '\nevery check passed' : `\n${failures} check(s) FAILED`)
  app.exit(failures === 0 ? 0 : 1)
})
