import { get, writable, type Writable } from 'svelte/store'
import type { ChartRecord } from '../../../../shared/schemas'
import { searchCharts, type ChartData, type SearchResult } from '../api/enchor'
import {
  DRAW_COUNT,
  askFor,
  looseName,
  mixTitle,
  pickSongs,
  planList,
  songKey,
  suggestLevel,
  type Ask,
  type Level,
  type Mix,
  type Part,
  type PlannedAsk,
  type ReadyList,
  type ScoredChart
} from '../discover'
import { randomPage, sampleCharts, usableChart } from '../surprise-pick'
import { encore } from './bridge'
import { isCatalogRowList } from './catalog-rows'
import { addSetlistEntries, createSetlist, setlists } from './setlists'
import { patchSettings, settings } from './settings'

/** Rows one request asks for: enough bands to choose between, and half of what Chorus allows. */
const PAGE = 50
/** The rest between two requests, in ms. */
const GAP_MS = 250

let line: Promise<unknown> = Promise.resolve()

/**
 * Ask Chorus one thing, after whatever Discover asked before it has answered.
 *
 * In a line because it has to be. Four searches at once answered 503 for more than half of them
 * on 2026-12-31, and the same searches one after another nearly all came back in under half a
 * second. `wanted` is asked when the turn comes, so a draw nobody is waiting for any more sends
 * nothing.
 */
function askChorus(ask: Ask, page: number, wanted: () => boolean): Promise<SearchResult | null> {
  const turn = line.then(async () => {
    if (!wanted()) return null
    const answer = await searchCharts({ ...ask, page, perPage: PAGE })
    if (!Array.isArray(answer?.data)) throw new Error('Search failed: invalid response')
    return answer
  })
  line = turn.then(
    () => new Promise((rest) => setTimeout(rest, GAP_MS)),
    () => undefined
  )
  return turn
}

/** Chorus sends rows it has not finished processing, with nulls where the names go. */
const isNamed = (chart: ChartData): boolean =>
  typeof chart?.chartId === 'number' &&
  [chart.md5, chart.name, chart.artist, chart.charter].every((field) => typeof field === 'string')

/** How many charts each question has, by its body, so only the first draw has to find out. */
const totals = new Map<string, number>()

export const say = (err: unknown): string => (err instanceof Error ? err.message : String(err))

interface Found {
  charts: ChartData[]
  /** Charts the question matches on Chorus, whoever has them. */
  total: number
  /** False when the library could not be read, so some of these may be in it. */
  checked: boolean
}

/**
 * Charts answering `planned` that are not in the library, chosen at random.
 *
 * The first draw reads page one, because only an answer says how many pages there are, and one
 * more from anywhere if there is more than a page. Later draws know, and send one request.
 */
async function drawOne(
  planned: PlannedAsk,
  shown: ReadonlySet<string>,
  wanted: () => boolean
): Promise<Found | null> {
  const { ask, take, perArtist } = planned
  const key = JSON.stringify(ask)
  const known = totals.get(key)
  const rows: ChartData[] = []
  let total = known ?? 0
  if (known === undefined) {
    const first = await askChorus(ask, 1, wanted)
    if (first === null) return null
    total = Number(first.found) || 0
    totals.set(key, total)
    rows.push(...first.data)
  }
  // A band's first page is enough to take two songs from, so a list of six bands stays at six
  // requests. One question that has to fill the whole draw needs more to choose from.
  if (known !== undefined || (total > PAGE && take === DRAW_COUNT)) {
    const page = randomPage(total, PAGE, Math.random, known === undefined ? 1 : null)
    const more = await askChorus(ask, page, wanted)
    if (more === null) return null
    rows.push(...more.data)
  }
  const usable = rows.filter((c) => isNamed(c) && usableChart(c, encore().platform))
  const { free, checked } = await notInLibrary(usable)
  const mixed = sampleCharts(free, free.length, Math.random)
  return { charts: pickSongs(mixed, take, perArtist, shown), total, checked }
}

async function notInLibrary(charts: ChartData[]): Promise<{ free: ChartData[]; checked: boolean }> {
  if (charts.length === 0) return { free: [], checked: true }
  try {
    const owned = await encore().existsByMeta(
      charts.map(({ name, artist, charter }) => ({ name, artist, charter }))
    )
    return { free: charts.filter((_, i) => owned[i] !== true), checked: true }
  } catch {
    return { free: charts, checked: false }
  }
}

/** What the results on the page came from, which is what "give me others" draws from again. */
export type Source =
  | { kind: 'mix'; part: Part; mix: Mix }
  | { kind: 'list'; part: Part; list: ReadyList; level: Level | null }
  | { kind: 'artist'; part: Part; name: string }

export interface Results {
  source: Source
  title: string
  charts: ChartData[]
  status: 'loading' | 'ready'
  error: string | null
  checked: boolean
  /** Null until Chorus has answered. Zero is "nobody has charted this". */
  total: number | null
}

/** Module-scoped, so what was found is still there after a look at another view. */
export const results: Writable<Results | null> = writable(null)

/** Songs shown for the source on screen, so others really are others. */
let shown = new Set<string>()
let run = 0

export function titleOf(source: Source): string {
  if (source.kind === 'mix') return mixTitle(source.mix)
  return source.kind === 'list' ? source.list.title : source.name
}

function planOf(source: Source): PlannedAsk[] {
  if (source.kind === 'mix') {
    return [{ ask: askFor(source.part, source.mix), take: DRAW_COUNT, perArtist: 1 }]
  }
  if (source.kind === 'artist') {
    const ask = askFor(source.part, { artistContains: source.name })
    // Any instrument: somebody after a band wants to know whether it is there at all.
    const anyPart = { ...ask, instrument: null, difficulty: null }
    return [{ ask: anyPart, take: DRAW_COUNT, perArtist: DRAW_COUNT }]
  }
  return planList(source.list, source.part, source.level, shuffled, Date.now())
}

function shuffled(names: readonly string[]): string[] {
  return names
    .map((name) => ({ name, at: Math.random() }))
    .sort((a, b) => a.at - b.at)
    .map(({ name }) => name)
}

/**
 * Fill the page's results from `source`.
 *
 * `keep` adds to what is there. The rest arrive as each answer does, because a list of bands is
 * several requests and a page that waits for the last one looks stuck. One band that fails does
 * not lose the others: its error is shown only if nothing at all was found.
 */
export async function draw(
  source: Source,
  keep: 'none' | 'songs' | 'shown' = 'none'
): Promise<void> {
  const mine = ++run
  const wanted = (): boolean => mine === run
  if (keep === 'none') shown = new Set()
  const held = keep === 'songs' ? (get(results)?.charts ?? []) : []
  const state: Results = {
    source,
    title: titleOf(source),
    charts: held,
    status: 'loading',
    error: null,
    checked: true,
    total: null
  }
  results.set(state)
  let failure: string | null = null
  for (const planned of planOf(source)) {
    try {
      const found = await drawOne(planned, shown, wanted)
      if (found === null || !wanted()) return
      for (const chart of found.charts) shown.add(songKey(chart))
      state.charts = [...state.charts, ...found.charts]
      state.total = (state.total ?? 0) + found.total
      if (!found.checked) state.checked = false
      results.set({ ...state })
    } catch (err) {
      if (!wanted()) return
      failure = say(err)
    }
  }
  results.set({
    ...state,
    status: 'ready',
    error: state.charts.length === held.length ? failure : null
  })
}

// ── for you ────────────────────────────────────────────────────────────────────────────────

/** One row of recommendations, and the reason it is there. */
export type Shelf =
  | { kind: 'remote'; id: string; title: string; charts: ChartData[]; source: Source }
  | { kind: 'local'; id: string; title: string; records: ChartRecord[] }

export interface ForYou {
  shelves: Shelf[]
  status: 'idle' | 'loading' | 'ready'
  error: string | null
}

export const forYou: Writable<ForYou> = writable({ shelves: [], status: 'idle', error: null })

/** The level the player's own scores point at, and null when they say nothing. */
export const suggested: Writable<Level | null> = writable(null)

const SHELF_COUNT = 4
/** Artists to choose two from, so the shelves are not the same two every time. */
const ARTIST_POOL = 8

const names = (rows: unknown, field: string): string[] =>
  (Array.isArray(rows) ? rows : [])
    .map((row) => (row as Record<string, unknown> | null)?.[field])
    .filter((name): name is string => typeof name === 'string' && looseName(name) !== '')

const distinct = (list: string[]): string[] => {
  const seen = new Set<string>()
  return list.filter((name) => {
    const key = looseName(name)
    return !seen.has(key) && Boolean(seen.add(key))
  })
}

async function libraryPage(
  filter: { neverPlayed?: boolean },
  limit: number
): Promise<ChartRecord[]> {
  const count = Number(await encore().catalogCount(filter)) || 0
  // One stretch of the library from anywhere in it. The list is in title order, which has
  // nothing to do with who made a song or how it plays.
  const offset = Math.floor(Math.random() * Math.max(1, count - limit + 1))
  const rows: unknown = await encore().catalogQuery({ ...filter, offset, limit })
  return isCatalogRowList(rows) ? rows : []
}

/**
 * Work out the level from the scores Clone Hero keeps.
 *
 * Only for somebody whose recorded plays are mostly guitar. The game's score table numbers its
 * instruments in a way nobody has confirmed (see shared/play.ts), so a drummer's scores would be
 * measured against guitar notes.
 */
async function readLevel(topInstrument: unknown): Promise<Level | null> {
  if (typeof topInstrument !== 'string' || !/guitar/i.test(topInstrument)) return null
  const scores = await encore().playLifetime()
  const percents = new Map<string, number>()
  for (const { checksum, best } of scores.charts) {
    if (best?.difficultyName?.toLowerCase() === 'expert') percents.set(checksum, best.percent)
  }
  if (percents.size === 0) return null
  const rows: unknown = await encore().catalogQuery({ offset: 0, limit: 500 })
  const scored: ScoredChart[] = []
  for (const row of isCatalogRowList(rows) ? rows : []) {
    const percent = percents.get(row.cloneHeroChecksum ?? '')
    const notes = row.noteCounts?.find(
      (n) => n.instrument === 'guitar' && n.difficulty === 'expert'
    )
    if (percent === undefined || !notes || !row.songLength) continue
    scored.push({ percent, notesPerSecond: notes.count / (row.songLength / 1000) })
  }
  return suggestLevel(scored)
}

let forYouRun = 0

/**
 * Build the recommendations: two artists the player keeps coming back to, the genre their
 * library has most of, and songs they already have and never played.
 *
 * Somebody with no recorded plays gets artists out of their library, and somebody with neither
 * gets no shelves, because there is nothing true to say about what they like yet. Every shelf
 * stands alone: one that cannot be read or answered is left out.
 */
export async function loadForYou(part: Part): Promise<void> {
  const mine = ++forYouRun
  const wanted = (): boolean => mine === forYouRun
  forYou.set({ shelves: [], status: 'loading', error: null })
  let error: string | null = null
  const quietly = async <T>(work: () => Promise<T>, otherwise: T): Promise<T> => {
    try {
      return await work()
    } catch (err) {
      error = say(err)
      return otherwise
    }
  }
  const add = (shelf: Shelf): void => {
    if (wanted()) forYou.update((state) => ({ ...state, shelves: [...state.shelves, shelf] }))
  }

  const stats = await quietly(() => encore().playStats(), null)
  const played = distinct(names(stats?.topCharts, 'artistName'))
  const level = await quietly(() => readLevel(stats?.byInstrument?.[0]?.key), null)
  if (!wanted()) return
  suggested.set(level)

  if (played.length > 0) {
    const records = await quietly(() => libraryPage({ neverPlayed: true }, SHELF_COUNT), [])
    if (records.length > 0) {
      add({ kind: 'local', id: 'unplayed', title: 'You have these and never played them', records })
    }
  }

  const owned =
    played.length > 0 ? [] : distinct(names(await quietly(() => libraryPage({}, 50), []), 'artist'))
  const why = played.length > 0 ? 'Because you play' : 'Because you have'
  for (const artist of shuffled((played.length > 0 ? played : owned).slice(0, ARTIST_POOL)).slice(
    0,
    2
  )) {
    const found = await quietly(
      () =>
        drawOne(
          { ask: askFor(part, { artist }), take: SHELF_COUNT, perArtist: SHELF_COUNT },
          new Set(),
          wanted
        ),
      null
    )
    if (found && found.charts.length > 0) {
      const source: Source = { kind: 'artist', part, name: artist }
      const { charts } = found
      add({ kind: 'remote', id: `artist:${artist}`, title: `${why} ${artist}`, charts, source })
    }
  }

  const composition = await quietly(() => encore().catalogComposition({}), null)
  // Clone Hero's word for a chart nobody gave a genre. It is often the biggest group in a library
  // and says nothing about what is in it.
  const genre = names(composition?.genres?.top, 'value').find(
    (name) => looseName(name) !== 'unknowngenre'
  )
  if (genre !== undefined) {
    const mix: Mix = { genre, level, length: null, era: null }
    const found = await quietly(
      () => drawOne({ ask: askFor(part, mix), take: SHELF_COUNT, perArtist: 1 }, new Set(), wanted),
      null
    )
    if (found && found.charts.length > 0) {
      const source: Source = { kind: 'mix', part, mix }
      const title = `More ${genre}, which you have most of`
      add({ kind: 'remote', id: 'genre', title, charts: found.charts, source })
    }
  }
  if (wanted()) forYou.update((state) => ({ ...state, status: 'ready', error }))
}

// ── artists nobody has charted yet ─────────────────────────────────────────────────────────

/** The most artists one launch asks about. Each is a request out of the 50 a minute. */
export const WAITING_MAX = 20

/** Artists the user is waiting for that now have charts, and how many, by the name they typed. */
export const arrived: Writable<ReadonlyMap<string, number>> = writable(new Map())

/** Whether `held` has this artist already, however either was typed. */
export const isWaitingFor = (held: readonly string[], name: string): boolean =>
  held.some((other) => looseName(other) === looseName(name))

export async function waitFor(name: string): Promise<void> {
  const held = get(settings).waitingArtists
  const clean = name.trim()
  if (clean === '' || isWaitingFor(held, clean)) return
  if (held.length >= WAITING_MAX) {
    throw new Error(`Encore can wait for ${WAITING_MAX} artists at a time. Remove one first.`)
  }
  await patchSettings({ waitingArtists: [...held, clean] })
}

export async function stopWaiting(name: string): Promise<void> {
  await patchSettings({
    waitingArtists: get(settings).waitingArtists.filter((other) => other !== name)
  })
  arrived.update((map) => new Map([...map].filter(([other]) => other !== name)))
}

/**
 * Ask Chorus about every artist on the waiting list, once a launch.
 *
 * A failure says nothing about the artist, so it is dropped: the next launch asks again.
 */
export async function checkWaiting(): Promise<void> {
  for (const name of get(settings).waitingArtists.slice(0, WAITING_MAX)) {
    try {
      const ask = askFor('guitar', { artistContains: name })
      const answer = await askChorus({ ...ask, instrument: null, difficulty: null }, 1, () =>
        get(settings).waitingArtists.includes(name)
      )
      const found = Number(answer?.found) || 0
      if (found > 0) arrived.update((map) => new Map(map).set(name, found))
    } catch {
      /* see above */
    }
  }
}

// ── taking them ────────────────────────────────────────────────────────────────────────────

export async function download(chart: ChartData): Promise<void> {
  await encore().downloadAdd({
    md5: chart.md5,
    hasVideoBackground: chart.hasVideoBackground,
    meta: { name: chart.name, artist: chart.artist, charter: chart.charter }
  })
}

/**
 * Download every chart and put them on a new setlist called `title`, in the order shown.
 *
 * The setlist is made first. A setlist names its songs and not their files, so it can hold ones
 * that are still downloading, and making it last would leave a refused name with twelve charts
 * and no list. Answers with the name it got: a second list of the same mix is numbered, because
 * two setlists reading the same cannot be told apart in the sidebar.
 */
export async function downloadAsSetlist(title: string, charts: ChartData[]): Promise<string> {
  const before = get(setlists)
  const taken = new Set(before.map((list) => list.name.toLowerCase()))
  let name = title
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${title} ${n}`
  await createSetlist(name)
  const known = new Set(before.map((list) => list.id))
  const made = get(setlists).find((list) => !known.has(list.id))
  if (made === undefined) throw new Error('The setlist could not be made.')
  for (const chart of charts) await download(chart)
  const { error } = await addSetlistEntries(made.id, charts)
  if (error !== null) throw new Error(error)
  return made.name
}

/** Put the module back as a launch finds it. For tests. */
export function resetDiscover(): void {
  run++
  forYouRun++
  line = Promise.resolve()
  totals.clear()
  shown = new Set()
  results.set(null)
  forYou.set({ shelves: [], status: 'idle', error: null })
  suggested.set(null)
  arrived.set(new Map())
}
