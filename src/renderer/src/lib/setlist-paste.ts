import { stripRichText } from '../../../shared/format'
import type { ChartRecord } from '../../../shared/schemas'
import {
  canJoinASetlist,
  setlistEntryId,
  setlistEntryKey,
  type SetlistEntryKey
} from '../../../shared/setlists'
import { isCatalogRow } from './stores/catalog-rows'

/**
 * Turning a pasted list of songs into charts the library holds.
 *
 * Three steps, each of which can be tested without a window. `parsePaste` reads the text: which
 * lines name a song, and the ways each could be read. `matchLines` asks the catalog about each
 * one and ranks what comes back. `planAdd` decides, from what the user left ticked, exactly
 * which charts go in and in what order.
 *
 * ## Why the library and nothing else
 *
 * Every lookup here is `catalog:query`, the text search the Library's own filter box runs.
 * Nothing asks Chorus Encore: it allows fifty requests a minute and a pasted list can be five
 * hundred lines, so a paste that searched it would spend ten minutes being refused. A line the
 * library has nothing for is listed as such, with a link that searches Chorus for that one line
 * when the user asks.
 *
 * ## Why a match is never a guess made quietly
 *
 * The catalog answers "every word you typed starts some word of the title, artist, album or
 * charter", which is the right question for a search box and a loose one for a setlist: a line
 * reading "Greatest Hits" would otherwise put twenty charts' worth of one album in the running.
 * So each row the catalog returns is compared with the line again, by title and by artist. A
 * chart whose title is not the line's is not offered at all, and one whose title fits but whose
 * artist is not the one the line names is offered unticked.
 */

/** How many lines one paste is read to. Past this the rest are counted and left unread. */
export const PASTE_LINE_MAX = 1000
/**
 * How many rows each catalog search is asked for.
 *
 * A line with an artist and a title is answered in a handful of rows, because every word has
 * to be found. This is for the line that is one common word: the catalog ranks what it finds
 * and the chart of that exact title is not promised a place in the first few, so the net is
 * wider than the chooser is long. It is still a limit, and a title shared with more than this
 * many rows can miss; the pencil on the row is the way to say more about it.
 */
export const SEARCH_LIMIT = 50
/** How many charts one line can offer in its chooser. */
export const CHOICE_LIMIT = 8

/** One way to read a line: what the song is called and, if the line says, who it is by. */
export interface Reading {
  title: string
  artist: string | null
}

export interface PastedLine {
  /** The line's number in the paste as pasted, blank lines counted, so it can be pointed at. */
  number: number
  /** The line as pasted, trimmed. What the review prints back. */
  raw: string
  /** Numbering, bullets and lengths gone. What Find on Chorus is handed. */
  text: string
  /** Every way the line could be read, the likeliest first. Never empty. */
  readings: Reading[]
  /** What to ask the catalog, in the order to ask it. Never empty. */
  queries: string[]
}

export interface Paste {
  lines: PastedLine[]
  /** Lines past `PASTE_LINE_MAX` that name something and were not read. */
  over: number
}

// Written as escapes: the repository keeps dashes and curly quotes out of its source, and these
// are the characters a list copied from a web page or a word processor is full of.
const DASHES = '\\-\\u2010-\\u2015\\u2212'
const QUOTES = '"\\u201c\\u201d\\u201e\\u00ab\\u00bb'
const BULLET = new RegExp(`^(?:[*+>\\u2022\\u25e6\\u2023\\u00b7${DASHES}]+)\\s+`)
/** "1." "12)" "(3)" "#4." and the same with no space before a letter, but never "1.21". */
const NUMBERED = /^\(?#?\d{1,4}[.)](?:\s+|(?=\p{L}))/u
/** A bare number and a gap, which is numbering only when the whole paste counts upward. */
const COUNTED = new RegExp(`^#?\\d{1,4}\\s*(?:[:${DASHES}]\\s+|\\s+)`)
const LEADING_NUMBER = /^\(?#?(\d{1,4})(?=[.):\s\-\u2010-\u2015])/
const LENGTH = '[\\[(]?\\d{1,2}:\\d{2}(?::\\d{2})?[\\])]?'
const TRAILING_LENGTH = new RegExp(`(?:\\s+[${DASHES}|]?\\s*|\\s*[${DASHES}|]\\s*)${LENGTH}$`)
const ONLY_LENGTH = new RegExp(`^${LENGTH}$`)
const SPLIT = new RegExp(`\\s+[${DASHES}]+\\s+|\\s+[|~]\\s+|\\s*[\\u2013\\u2014]\\s*`)
const BY = /\s+by\s+/gi
const BRACKETED = /\([^)]*\)|\[[^\]]*\]/g
const FEATURING = /\s*[([]?\b(?:feat|ft|featuring)\b\.?\s.*$/i
const HAS_WORD = /[\p{L}\p{N}]/u

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** Quotes around the whole of a title or a name, which say nothing about the song. */
function unquote(text: string): string {
  const wrapped = new RegExp(`^[${QUOTES}'\\u2018\\u2019]+(.*?)[${QUOTES}'\\u2018\\u2019]+$`)
  const inner = wrapped.exec(text)
  return collapse(inner ? inner[1] : text)
}

/**
 * A title or a name without what a release adds to it: "(Remastered 2011)", "[Live]", and a
 * guest credit. The library's chart of the song is as likely to carry these as not, so a line
 * is searched for both ways and compared both ways.
 */
export function coreOf(text: string): string {
  const core = collapse(text.replace(BRACKETED, ' ').replace(FEATURING, ''))
  // A title that is nothing but a bracket, such as "(Don't Fear) The Reaper" cut short, keeps
  // what it had: an empty search finds the whole library.
  return HAS_WORD.test(core) ? core : collapse(text)
}

/**
 * Text as it is compared: case, accents and punctuation gone.
 *
 * The catalog's index folds case and strips accents on its own, so "Motorhead" already finds
 * "Motörhead" there. This is the same fold for the comparison made afterwards, so the two agree
 * about what counts as the same word.
 */
export function fold(text: string | null | undefined): string {
  return stripRichText(text)
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[\u2018\u2019']/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/**
 * What the catalog is asked: the words of the text, and only the words.
 *
 * Main quotes each whitespace-separated term as a phrase, so punctuation inside a word is safe
 * and is kept ("AC/DC" finds "AC/DC"). A term with no letter or digit in it is dropped, because
 * a phrase of no tokens is not a search.
 */
function searchText(text: string): string {
  return text
    .split(/\s+/)
    .map((term) => term.replace(/["\0]/g, ''))
    .filter((term) => HAS_WORD.test(term))
    .join(' ')
}

const wordSet = (text: string): string => fold(text).split(' ').sort().join(' ')

/**
 * Whether the paste is a numbered list: "1 Song", "2 Song", counting upward line after line.
 *
 * A number followed by a full stop or a bracket is numbering wherever it is found. A number
 * followed by a space or a dash is not, on its own: "1979 - The Smashing Pumpkins" and "505"
 * are songs. What settles it is the run. If most lines start with the number after the one
 * before, they are counting, and nobody's setlist is fifty songs whose titles happen to.
 */
function countsUpward(lines: string[]): boolean {
  if (lines.length < 2) return false
  let steps = 0
  let last: number | null = null
  for (const line of lines) {
    const found = LEADING_NUMBER.exec(line)
    const n = found ? Number(found[1]) : null
    if (n !== null && last !== null && n === last + 1) steps++
    last = n
  }
  return steps >= Math.max(1, Math.ceil((lines.length - 1) * 0.6))
}

/** Numbering, bullets and a trailing length off one line that is not a spreadsheet row. */
function tidy(line: string, counted: boolean): string {
  let text = line.replace(BULLET, '')
  // One or the other, never both: "3. 99 Luftballons" has had its number taken already, and
  // what is left starts with part of the title.
  const numbered = text.replace(NUMBERED, '')
  text = numbered !== text ? numbered : counted ? text.replace(COUNTED, '') : text
  text = text.replace(BULLET, '')
  text = text.replace(TRAILING_LENGTH, '')
  return collapse(text)
}

function readingsOf(text: string, cells: string[] | null): Reading[] {
  // A row out of a spreadsheet or a streaming service's export: the columns are already apart.
  // Artist first is the commoner order and both are tried.
  if (cells !== null && cells.length >= 2) {
    const [a, b] = [unquote(cells[0]), unquote(cells[1])]
    return [
      { artist: a, title: b },
      { artist: b, title: a }
    ]
  }
  const parts = text.split(SPLIT).map(collapse).filter(Boolean)
  if (parts.length >= 2) {
    const a = unquote(parts[0])
    const b = unquote(parts.slice(1).join(' - '))
    const read: Reading[] = [
      { artist: a, title: b },
      { artist: b, title: a }
    ]
    // "Artist - Title - Live at Wembley": the middle part alone is the likeliest title, and
    // the tail is a note about the recording the chart may not carry.
    if (parts.length >= 3) read.push({ artist: a, title: unquote(parts[1]) })
    return read
  }
  const whole: Reading = { title: unquote(text), artist: null }
  // "Song by Artist", split at the LAST "by" so "Stand by Me by Ben E. King" keeps its title.
  // The whole line stays a reading too, because "Stand by Me" on its own is a title.
  const cuts = [...text.matchAll(BY)]
  const cut = cuts[cuts.length - 1]
  if (cut === undefined) return [whole]
  const title = unquote(text.slice(0, cut.index))
  const artist = unquote(text.slice(cut.index + cut[0].length))
  if (!HAS_WORD.test(title) || !HAS_WORD.test(artist)) return [whole]
  return [{ title, artist }, whole]
}

/**
 * The searches for one line, strongest first, with repeats removed.
 *
 * First every word of the line, which is the search that cannot mistake one song for another.
 * Then the same without release notes and guest credits. Then the title alone, for a line whose
 * artist is spelled differently from the chart's, which is the search most likely to find the
 * wrong song and is why what it finds is compared with the line again before it is trusted.
 */
function queriesOf(readings: Reading[]): string[] {
  const asked: string[] = []
  const ask = (text: string): void => {
    const query = searchText(text)
    // The catalog ANDs the words, so the same words in another order are the same search.
    if (query !== '' && !asked.some((q) => wordSet(q) === wordSet(query))) asked.push(query)
  }
  for (const { title, artist } of readings) ask(artist === null ? title : `${artist} ${title}`)
  for (const { title, artist } of readings) {
    ask(artist === null ? coreOf(title) : `${coreOf(artist)} ${coreOf(title)}`)
  }
  for (const { title, artist } of readings) if (artist !== null) ask(coreOf(title))
  return asked
}

/**
 * Read a paste: the lines that name a song, each with the ways it could be read.
 *
 * Tolerant on purpose. The text comes out of a chat, a spreadsheet, a streaming service or
 * somebody's notes, and every one of those decorates a line differently: numbers, bullets,
 * lengths, tabs, quotes. A line with no letter or digit left once those are gone is not a song
 * and is dropped without comment.
 */
export function parsePaste(text: string): Paste {
  const raws = text.split(/\r\n|\r|\n/).map((line) => line.replace(/\u00a0/g, ' '))
  const counted = countsUpward(raws.map((line) => line.trim()).filter(Boolean))
  const lines: PastedLine[] = []
  let over = 0
  raws.forEach((line, index) => {
    const raw = collapse(line.replace(/\t/g, '  '))
    if (!HAS_WORD.test(raw)) return
    let cells: string[] | null = null
    let cleaned: string
    if (line.includes('\t')) {
      // A leading cell that is only a number is the row's number, and a cell that is only a
      // length is its length. Neither is part of what the song is called.
      const kept = line
        .split('\t')
        .map(collapse)
        .filter(Boolean)
        .filter((cell, i) => !ONLY_LENGTH.test(cell) && !(i === 0 && /^#?\d{1,4}[.)]?$/.test(cell)))
      if (kept.length >= 2) {
        cells = kept.map((cell) => tidy(cell, false))
        cleaned = `${cells[0]} - ${cells[1]}`
      } else {
        cleaned = tidy(kept[0] ?? '', counted)
      }
    } else {
      cleaned = tidy(line.trim(), counted)
    }
    if (!HAS_WORD.test(cleaned)) return
    if (lines.length >= PASTE_LINE_MAX) {
      over++
      return
    }
    const readings = readingsOf(cleaned, cells)
    const queries = queriesOf(readings)
    if (queries.length === 0) return
    lines.push({ number: index + 1, raw, text: cleaned, readings, queries })
  })
  return { lines, over }
}

/**
 * How sure a match is.
 *
 * - `exact`: the title is the line's title, and the artist is the line's artist if it named one.
 * - `close`: one title is the start of the other or holds it, or the chart's title carries a
 *   note the line does not ("Everlong" and "Everlong (Acoustic)"), with the artist agreeing.
 *   Ticked, and marked so it is looked at.
 * - `weak`: the title fits but the line names an artist and this chart is by somebody else,
 *   which is what a cover looks like. Offered, never ticked.
 */
export type Confidence = 'exact' | 'close' | 'weak'

export interface Candidate {
  /** The chart's identity as a setlist entry keys it, so one song charted once is one choice. */
  key: string
  record: ChartRecord
  score: number
  confidence: Confidence
}

export interface LineMatch {
  line: PastedLine
  /** Best first. Empty when the library has nothing for the line. */
  candidates: Candidate[]
  /** True when the second choice scored the same as the first, so the pick was a coin toss. */
  tied: boolean
}

const TITLE_SAME = 100
const TITLE_STARTS = 60
const TITLE_HOLDS = 40
const ARTIST_SAME = 50
const ARTIST_HOLDS = 30

/** Whether `inner` appears in `outer` as whole words. Both already folded. */
const holds = (outer: string, inner: string): boolean =>
  inner !== '' && ` ${outer} `.includes(` ${inner} `)

/** A title without a guest credit, which says who else played and nothing about which take. */
const withoutCredit = (text: string): string => {
  const bare = collapse(text.replace(FEATURING, ''))
  return HAS_WORD.test(bare) ? bare : collapse(text)
}

/**
 * How well a chart's title is the line's title.
 *
 * A note in brackets counts differently on each side. On the LINE it is noise: a list exported
 * from a streaming service says "(Remastered 2011)" about a song whose chart says nothing of
 * the kind. On the CHART it is a fact about that chart: "Everlong (Acoustic)" is not the
 * recording a line reading "Everlong" most likely means, so it is a close match to be looked
 * at and not the same title. A guest credit is noise on both.
 */
function titleFit(line: string, chart: string): number {
  const [a, b] = [fold(line), fold(chart)]
  const [ac, bc] = [fold(coreOf(line)), fold(coreOf(chart))]
  if (a === '' || b === '') return 0
  if (a === b) return TITLE_SAME
  const chartPlain = fold(withoutCredit(chart))
  if (fold(withoutCredit(line)) === chartPlain) return TITLE_SAME - 2
  if (ac === bc) return chartPlain === bc ? TITLE_SAME - 5 : TITLE_STARTS
  if (b.startsWith(`${a} `) || a.startsWith(`${b} `)) return TITLE_STARTS
  if (holds(b, a) || holds(a, b) || holds(bc, ac) || holds(ac, bc)) return TITLE_HOLDS
  return 0
}

function artistFit(line: string, chart: string): number {
  const [a, b] = [fold(line), fold(chart)]
  const [ac, bc] = [fold(coreOf(line)), fold(coreOf(chart))]
  if (a === '' || b === '') return 0
  if (a === b) return ARTIST_SAME
  if (ac === bc) return ARTIST_SAME - 5
  if (holds(b, a) || holds(a, b) || holds(bc, ac) || holds(ac, bc)) return ARTIST_HOLDS
  return 0
}

const TIER: Record<Confidence, number> = { exact: 2, close: 1, weak: 0 }

/**
 * Whether one fit beats another: by how sure it is first, and by score within that.
 *
 * Sureness first, because the score alone can put a chart nobody would tick above one they
 * would. "Everlong" by a covers band scores a full title and no artist, which is more than
 * "Everlong (Acoustic)" by the band the line names scores for half a title and a looser artist.
 */
const better = (
  a: { score: number; confidence: Confidence },
  b: { score: number; confidence: Confidence }
): boolean =>
  TIER[a.confidence] !== TIER[b.confidence]
    ? TIER[a.confidence] > TIER[b.confidence]
    : a.score > b.score

const byFit = (a: Candidate, b: Candidate): number =>
  TIER[b.confidence] - TIER[a.confidence] || b.score - a.score

/**
 * One chart against one line: the best of the line's readings and how sure that is, or null
 * when the chart's title is not the line's title under any reading.
 *
 * Null is the important answer. The catalog finds a line's words anywhere in a chart, the album
 * and the charter included, so a line for a song the library does not hold still comes back with
 * every other chart by that artist. Those are not matches, and offering them as weak ones would
 * bury "not in your library" under eight songs nobody asked for.
 */
export function fitOf(
  line: PastedLine,
  record: ChartRecord
): { score: number; confidence: Confidence } | null {
  let best: { score: number; confidence: Confidence } | null = null
  for (const reading of line.readings) {
    const title = titleFit(reading.title, record.name ?? '')
    if (title === 0) continue
    const artist = reading.artist === null ? 0 : artistFit(reading.artist, record.artist ?? '')
    const agrees = reading.artist === null || artist > 0
    const confidence: Confidence = !agrees ? 'weak' : title >= TITLE_SAME - 5 ? 'exact' : 'close'
    const fit = { score: title + artist, confidence }
    if (best === null || better(fit, best)) best = fit
  }
  return best
}

/**
 * The charts in one catalog answer that could be this line, best first.
 *
 * Each row is checked before it is read, by the rule stores/catalog-rows.ts gives, and a row
 * that is not a chart is left out rather than allowed to take the answer with it. A chart with
 * no name of its own cannot be a setlist entry (shared/setlists.ts) and is left out too. Two
 * copies of one chart are one choice: a setlist entry is three names, and both copies have them.
 *
 * The sort is stable, so charts that fit equally well stay in the order the catalog ranked them.
 */
export function rank(line: PastedLine, answer: unknown): Candidate[] {
  if (!Array.isArray(answer)) return []
  const seen = new Set<string>()
  const found: Candidate[] = []
  for (const row of answer) {
    if (!isCatalogRow(row)) continue
    const key = setlistEntryKey(row)
    if (!canJoinASetlist(key)) continue
    const id = setlistEntryId(key)
    if (seen.has(id)) continue
    const fit = fitOf(line, row)
    if (fit === null) continue
    seen.add(id)
    found.push({ key: id, record: row, ...fit })
  }
  return found.sort(byFit).slice(0, CHOICE_LIMIT)
}

/** The catalog's text search: `catalog:query` with a search and a limit. */
export type SearchLibrary = (text: string, limit: number) => Promise<unknown>

export interface MatchOptions {
  /** Told after each line, so a long paste can say how far it has got. */
  onProgress?: (done: number, total: number) => void
  /** Asked before each line. True stops the run, and what was matched so far is returned. */
  stopped?: () => boolean
  /** How many lines are matched between pauses. */
  every?: number
  /** The pause itself. A turn of the event loop by default, which is what lets the window paint. */
  pause?: () => Promise<void>
}

const nextTurn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * Ask the catalog about every line, one search at a time.
 *
 * One at a time, and a pause every few lines, so that five hundred lines are five hundred small
 * requests with the window free between them and not one burst the main process has to drain
 * while the app stands still. A search already asked in this run is not asked again, which is
 * what a list with the same song on it twice costs.
 *
 * A line stops at the first of its searches that finds a chart worth ticking, and otherwise
 * keeps the best of what its searches found. A search that fails stops the whole run with the
 * error: a paste half matched against a catalog that has stopped answering would list the rest
 * as "not in your library", which nothing has checked.
 */
export async function matchLines(
  lines: PastedLine[],
  search: SearchLibrary,
  options: MatchOptions = {}
): Promise<LineMatch[]> {
  const { onProgress, stopped, every = 8, pause = nextTurn } = options
  const answers = new Map<string, unknown>()
  const matches: LineMatch[] = []
  for (const [index, line] of lines.entries()) {
    if (stopped?.()) break
    let candidates: Candidate[] = []
    for (const query of line.queries) {
      const key = wordSet(query)
      if (!answers.has(key)) answers.set(key, await search(query, SEARCH_LIMIT))
      const found = rank(line, answers.get(key))
      // Kept by chart, so a later and looser search adds choices without repeating one.
      const known = new Set(candidates.map((c) => c.key))
      candidates = [...candidates, ...found.filter((c) => !known.has(c.key))]
        .sort(byFit)
        .slice(0, CHOICE_LIMIT)
      if (candidates.length > 0 && candidates[0].confidence !== 'weak') break
    }
    matches.push({
      line,
      candidates,
      tied: candidates.length > 1 && byFit(candidates[0], candidates[1]) === 0
    })
    onProgress?.(index + 1, lines.length)
    if ((index + 1) % every === 0 && index + 1 < lines.length) await pause()
  }
  return matches
}

/** One line of the review: what it matched, which of those is chosen, and whether it is ticked. */
export interface ReviewRow {
  match: LineMatch
  /** Index into `match.candidates`. Ignored when there are none. */
  chosen: number
  ticked: boolean
}

/**
 * The charts a setlist already holds, by the identity a candidate carries.
 *
 * `setlistEntryId` on both sides, which is the rule main keys an entry by, so "already in this
 * setlist" here and `INSERT OR IGNORE` there cannot disagree about what the same chart is.
 */
export function heldKeys(entries: readonly SetlistEntryKey[]): ReadonlySet<string> {
  return new Set(entries.map(setlistEntryId))
}

/**
 * The review as it opens: the best match chosen, and ticked only if it is worth ticking.
 *
 * A line whose best match is already in the setlist opens unticked. Its box is drawn disabled
 * while that chart is the one chosen, because main ignores the add, and it stays unticked if
 * the user picks another charter's chart of the same song from the chooser: a second copy of a
 * song already on the list is something to ask for and not something to be given.
 */
export function reviewRows(matches: LineMatch[], held: ReadonlySet<string>): ReviewRow[] {
  return matches.map((match) => ({
    match,
    chosen: 0,
    ticked:
      match.candidates.length > 0 &&
      match.candidates[0].confidence !== 'weak' &&
      !held.has(match.candidates[0].key)
  }))
}

/**
 * What will happen to a row when Add is pressed.
 *
 * - `add`: goes into the setlist.
 * - `off`: matched, and the user left it unticked.
 * - `held`: the chosen chart is already in the setlist. Main would ignore the add, so the row
 *   says so instead of pretending to do something.
 * - `repeat`: an earlier line is already adding this chart.
 * - `none`: the library has nothing for the line.
 */
export type RowStatus = 'add' | 'off' | 'held' | 'repeat' | 'none'

export interface Plan {
  statuses: RowStatus[]
  /** For a `repeat` row, the paste line number of the row that adds the chart. */
  repeatOf: (number | null)[]
  /** The charts to add, in the order they were pasted. */
  add: ChartRecord[]
  counts: Record<RowStatus, number>
}

/**
 * Decide what Add will do, from the rows as the user left them.
 *
 * The one place that decides, so the figure on the button, the mark on each row and the charts
 * handed to main cannot disagree. A row with no match never reaches `add` whatever its tick
 * says, and the order of `add` is the order of the rows, which is the order of the paste.
 */
export function planAdd(rows: ReviewRow[], held: ReadonlySet<string>): Plan {
  const statuses: RowStatus[] = []
  const repeatOf: (number | null)[] = []
  const add: ChartRecord[] = []
  const adding = new Map<string, number>()
  const counts: Record<RowStatus, number> = { add: 0, off: 0, held: 0, repeat: 0, none: 0 }
  for (const row of rows) {
    const choice = row.match.candidates[row.chosen] ?? row.match.candidates[0]
    let status: RowStatus
    let earlier: number | null = null
    if (choice === undefined) status = 'none'
    else if (held.has(choice.key)) status = 'held'
    else if (!row.ticked) status = 'off'
    else if (adding.has(choice.key)) {
      status = 'repeat'
      earlier = adding.get(choice.key) ?? null
    } else {
      status = 'add'
      adding.set(choice.key, row.match.line.number)
      add.push(choice.record)
    }
    statuses.push(status)
    repeatOf.push(earlier)
    counts[status]++
  }
  return { statuses, repeatOf, add, counts }
}

const lines = (n: number): string => `${n.toLocaleString()} ${n === 1 ? 'line' : 'lines'}`
const charts = (n: number): string => `${n.toLocaleString()} ${n === 1 ? 'chart' : 'charts'}`

/**
 * What a paste did, in one sentence and then what it left out.
 *
 * `added` is what main reports the setlist gained, not what was asked for, so a paste that was
 * stopped part of the way says the smaller number.
 *
 * The lines that matched nothing are said to stay in Paste a list because the view leaves them
 * there: they are the ones to look up again once the charts are downloaded.
 */
export function outcome(name: string, added: number, counts: Record<RowStatus, number>): string {
  const said = [`Added ${charts(added)} to ${name}.`]
  const short = counts.add - added
  if (short > 0) said.push(`${charts(short)} did not go in.`)
  const left: string[] = []
  if (counts.none > 0) {
    left.push(
      `${lines(counts.none)} matched nothing in your library and ${counts.none === 1 ? 'stays' : 'stay'} in Paste a list`
    )
  }
  if (counts.held > 0) left.push(`${counts.held.toLocaleString()} already in the setlist`)
  if (counts.repeat > 0) left.push(`${counts.repeat.toLocaleString()} listed twice`)
  if (counts.off > 0) left.push(`${counts.off.toLocaleString()} you left unticked`)
  if (left.length > 0) said.push(`Left out: ${left.join(', ')}.`)
  return said.join(' ')
}
