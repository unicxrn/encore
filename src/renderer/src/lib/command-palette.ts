/**
 * The command palette's list, its matching and its timing, with no DOM in any of it.
 *
 * `CommandPalette.svelte` draws what this file decides. Everything that can be got wrong without
 * a screen is here so that it can be tested under the node project: which commands exist, what a
 * typed string matches, what order the rows come in, which library answer is allowed to land, and
 * where the highlight goes when a key moves it.
 *
 * ## One entry per command
 *
 * `COMMANDS` is the whole list. A command is one object: what the row says, what else it answers
 * to, the key that already does it, what running it means and when it cannot run. Adding one is
 * adding an entry, and the palette, its matching and its tests pick it up from there.
 *
 * `shortcut` is in the notation `SHORTCUTS` uses and is read out of that table rather than typed
 * here, so the palette cannot print a key the app does not bind. A sheet generated from this list
 * would need nothing this list does not already hold.
 *
 * ## What the order of the rows is for
 *
 * With something typed the sections are, top to bottom: charts in the library, commands the text
 * names, the one row that hands the text to Chorus Encore, and commands the text only names if a
 * typo is forgiven. The first row is the one Enter takes, so the order is a statement about what
 * a person most likely meant and how much a wrong guess costs them:
 *
 * - The library is first because the field is a search box before it is anything else, and
 *   a wrong guess there is the cheapest one: a chart panel that opened on the wrong chart, with
 *   its own close control on it and nothing else changed.
 * - A command the text spells out comes before the Chorus row, because otherwise typing
 *   "settings" and pressing Enter would search Chorus for it, and a palette that does that is not
 *   one.
 * - The Chorus row is always present and never first unless nothing local matched. It is the
 *   catch-all, so it sits under everything the text actually found.
 * - A typo-forgiven command is offered and never taken for the user. "lunch" is one edit from
 *   "launch", and a field that starts the game because somebody searched for a song is worse than
 *   one that makes them press Down once.
 *
 * The order never depends on anything but the text and the library's answer to it, which is what
 * lets the highlight hold still: see `createLookup` for the answer and the component for the rule
 * that keys only ever act on a list that has stopped moving.
 */
import { fallbackChartName, stripRichText } from '../../../shared/format'
import type { ChartRecord } from '../../../shared/schemas'
import type { Theme } from '../../../shared/settings-defaults'
import { SHORTCUTS, SHORTCUT_VIEWS, SHORTCUT_VIEW_LABELS } from './shortcuts'
import type { ShortcutId, ShortcutView } from './shortcuts'

// ── the commands ───────────────────────────────────────────────────────────────

/**
 * The commands that are neither a destination nor a theme. Each is a key of the `actions` prop,
 * so a command added here without a handler in App fails to compile there.
 */
export type PaletteAction =
  | 'launchGame'
  | 'launchYarg'
  | 'surpriseMe'
  | 'scanLibrary'
  | 'importCharts'
  | 'openLibraryFolder'
  | 'showShortcuts'
  | 'whatsNew'
  | 'checkUpdates'

/**
 * One handler per action. Import is optional because the channel behind it is not on every
 * build: a palette with no way to import does not list the command, see `canImport`.
 */
export type PaletteActions = {
  [K in Exclude<PaletteAction, 'importCharts' | 'launchYarg'>]: () => unknown
} & { importCharts?: () => unknown; launchYarg?: () => unknown }

export type CommandRun =
  | { kind: 'navigate'; view: ShortcutView }
  | { kind: 'theme'; theme: Theme }
  | { kind: 'action'; action: PaletteAction }

/** The groups the empty palette lists commands under, in the order it lists them. */
export const COMMAND_GROUPS = ['Actions', 'Go to', 'Appearance', 'Encore'] as const
export type CommandGroup = (typeof COMMAND_GROUPS)[number]

/**
 * What the palette has to be told to know whether a command can run.
 *
 * Plain values rather than stores, deliberately. The component reads these as props, so nothing
 * in the palette subscribes to anything and nothing here can run inside a store notification.
 * See stores/duplicates.ts for what an exception inside one of those costs the whole renderer.
 */
export interface PaletteContext {
  /** False where Encore does not start the game at all, which today is macOS. */
  canLaunchGame: boolean
  /** Whether Settings holds a path to Clone Hero. */
  gameChosen: boolean
  /** Whether Settings holds a path to YARG. */
  yargChosen?: boolean
  /** Whether at least one library folder is configured. */
  hasLibraryFolder: boolean
  /** Whether a library scan is running now. */
  scanning: boolean
  /** The theme in use, which is marked rather than hidden. */
  theme: Theme
  /** Whether this build can import charts from a file. */
  canImport: boolean
  /**
   * Whether the view behind the field is Explore. There the text is a Chorus search before it
   * is anything else, so the Chorus row leads and Enter on a fresh term searches for it.
   */
  onExplore?: boolean
}

/**
 * Why a command cannot run now, and the view where that is put right.
 *
 * A blocked command is still a row and still answers Enter: it goes to `fix`. Hiding it would
 * leave somebody typing "launch" in front of an empty list with no idea why, and running it
 * would fail somewhere less legible than this.
 */
export interface Blocked {
  reason: string
  fix: ShortcutView
}

/** `'hidden'` is for a command that can never run on this machine, which is not the same thing. */
export type Availability = Blocked | 'hidden' | null

export interface PaletteCommand {
  id: string
  /** What the row says. */
  title: string
  /**
   * The words in `title` that name the thing, as opposed to the verb in front of it. Matching
   * ranks these first, so "set" lists Settings above "Switch to Light theme".
   */
  name: string
  /** What else a person might call it. Matched whole word or by prefix, never by typo. */
  keywords: readonly string[]
  group: CommandGroup
  /** The key that already does this, in the notation of `SHORTCUTS`, or null. */
  shortcut: string | null
  run: CommandRun
  /** Null when it can run. Omitted when nothing can stop it. */
  blocked?: (context: PaletteContext) => Availability
}

/** The key bound to `id`, read out of the table the matcher and the sheet both use. */
const keysFor = (id: ShortcutId): string | null => SHORTCUTS.find((s) => s.id === id)?.keys ?? null

const NO_FOLDER: Blocked = {
  reason: 'No library folder yet. Opens Settings to add one.',
  fix: 'settings'
}
const needsFolder = (context: PaletteContext): Availability =>
  context.hasLibraryFolder ? null : NO_FOLDER

/**
 * What else each destination answers to.
 *
 * Three of these are the names the views had before 0.4 (Installed, Statistics, Issues), which
 * is what somebody who learned the app then will type. Every list ends in "open" and "show",
 * because "open settings" is as natural as "go to settings" and the title only holds one verb.
 */
const VIEW_KEYWORDS: Record<ShortcutView, readonly string[]> = {
  home: ['dashboard', 'overview'],
  discover: ['recommendations', 'mood', 'genre', 'what to play', 'lists'],
  browse: ['browse', 'chorus', 'download', 'search'],
  library: ['installed', 'songs', 'charts'],
  setlists: ['playlists', 'lists'],
  stats: ['statistics', 'stats', 'history'],
  tools: ['issues', 'problems', 'repair', 'fix'],
  assets: ['album art', 'video', 'backgrounds', 'lyrics'],
  metadata: ['tags', 'edit', 'rename'],
  settings: ['preferences', 'options', 'config']
}

const THEME_LABELS: Record<Theme, string> = {
  violet: 'Violet',
  midnight: 'Midnight',
  light: 'Light'
}
const THEME_KEYWORDS: Record<Theme, readonly string[]> = {
  violet: ['purple', 'dark', 'default'],
  midnight: ['black', 'dark', 'neutral'],
  light: ['bright', 'white', 'day']
}
/** In the order Settings draws them. Written out so the palette's order is not an import's. */
const THEME_ORDER: readonly Theme[] = ['violet', 'midnight', 'light']

export const COMMANDS: readonly PaletteCommand[] = [
  // Actions first, in the order the empty palette lists them: what a person opens Encore to do,
  // then what they do to the library. Launch leads because it is the one thing every session
  // ends in.
  {
    id: 'launch-game',
    title: 'Launch Clone Hero',
    name: 'Launch Clone Hero',
    keywords: ['play', 'start', 'game'],
    group: 'Actions',
    shortcut: null,
    run: { kind: 'action', action: 'launchGame' },
    blocked: (context) =>
      !context.canLaunchGame
        ? 'hidden'
        : context.gameChosen
          ? null
          : { reason: 'No game chosen yet. Opens Settings to pick it.', fix: 'settings' }
  },
  {
    id: 'launch-yarg',
    title: 'Launch YARG',
    name: 'Launch YARG',
    keywords: ['play', 'start', 'game', 'yet another rhythm game'],
    group: 'Actions',
    shortcut: null,
    run: { kind: 'action', action: 'launchYarg' },
    // Listed whether or not YARG is set up, like Clone Hero above it: somebody typing "yarg"
    // in front of an empty list would have no idea Encore can start it at all.
    blocked: (context) =>
      !context.canLaunchGame
        ? 'hidden'
        : context.yargChosen
          ? null
          : { reason: 'YARG is not chosen yet. Opens Settings to pick it.', fix: 'settings' }
  },
  {
    id: 'surprise-me',
    title: 'Surprise me',
    name: 'Surprise me',
    keywords: ['random', 'shuffle', 'lucky', 'discover'],
    group: 'Actions',
    shortcut: null,
    run: { kind: 'action', action: 'surpriseMe' }
  },
  {
    id: 'scan-library',
    title: 'Scan library',
    name: 'Scan library',
    keywords: ['rescan', 'refresh', 'index'],
    group: 'Actions',
    shortcut: null,
    run: { kind: 'action', action: 'scanLibrary' },
    blocked: (context) =>
      !context.hasLibraryFolder
        ? NO_FOLDER
        : context.scanning
          ? { reason: 'A scan is already running. Opens Home to watch it.', fix: 'home' }
          : null
  },
  {
    id: 'import-charts',
    title: 'Import charts',
    name: 'Import charts',
    keywords: ['add', 'zip', 'archive', 'install'],
    group: 'Actions',
    shortcut: null,
    run: { kind: 'action', action: 'importCharts' },
    blocked: (context) => (context.canImport ? needsFolder(context) : 'hidden')
  },
  {
    id: 'open-library-folder',
    title: 'Open library folder',
    name: 'Open library folder',
    keywords: ['my library', 'reveal', 'file manager', 'explorer', 'finder'],
    group: 'Actions',
    shortcut: null,
    run: { kind: 'action', action: 'openLibraryFolder' },
    blocked: needsFolder
  },
  // The ten destinations, in sidebar order, which is the order their digits follow.
  ...SHORTCUT_VIEWS.map((view): PaletteCommand => ({
    id: `go:${view}`,
    title: `Go to ${SHORTCUT_VIEW_LABELS[view]}`,
    name: SHORTCUT_VIEW_LABELS[view],
    keywords: [...VIEW_KEYWORDS[view], 'open', 'show'],
    group: 'Go to',
    shortcut: keysFor(`go:${view}`),
    run: { kind: 'navigate', view }
  })),
  ...THEME_ORDER.map((theme): PaletteCommand => ({
    id: `theme:${theme}`,
    title: `Switch to ${THEME_LABELS[theme]} theme`,
    name: THEME_LABELS[theme],
    keywords: [...THEME_KEYWORDS[theme], 'appearance', 'colour', 'color'],
    group: 'Appearance',
    shortcut: null,
    run: { kind: 'theme', theme }
  })),
  {
    id: 'show-shortcuts',
    title: 'Show keyboard shortcuts',
    name: 'keyboard shortcuts',
    keywords: ['keys', 'hotkeys', 'help'],
    group: 'Encore',
    shortcut: keysFor('show-shortcuts'),
    run: { kind: 'action', action: 'showShortcuts' }
  },
  {
    id: 'whats-new',
    title: "What's new",
    name: "What's new",
    keywords: ['changelog', 'release notes', 'changes'],
    group: 'Encore',
    shortcut: null,
    run: { kind: 'action', action: 'whatsNew' }
  },
  {
    id: 'check-updates',
    title: 'Check for updates',
    name: 'updates',
    keywords: ['upgrade', 'latest version'],
    group: 'Encore',
    shortcut: null,
    run: { kind: 'action', action: 'checkUpdates' }
  }
]

// ── matching ───────────────────────────────────────────────────────────────────

/**
 * The words of `value`: lowercase, accents and apostrophes dropped, split on anything that is
 * not a letter or a digit in any script.
 *
 * Apostrophes go rather than split so "whats new" and "what's new" are the same two words. The
 * curly one is spelled as an escape because the source carries no curly quotes.
 */
export function words(value: string): string[] {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['\u2019]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
}

/** What was typed, as the library is asked for it: trimmed, with runs of space made one. */
export function normalizeQuery(text: string): string {
  return text.trim().replace(/\s+/g, ' ')
}

/**
 * Edits between two short strings, counting a swap of two neighbours as one.
 *
 * The swap is the reason this is not plain Levenshtein: "ligth" for "light" is the commonest
 * typo there is, and it is two substitutions to an algorithm that cannot see a transposition.
 */
export function editDistance(a: string, b: string): number {
  const rows = a.length + 1
  const cols = b.length + 1
  const d: number[][] = Array.from({ length: rows }, (_, i) => {
    const row = new Array<number>(cols).fill(0)
    row[0] = i
    return row
  })
  for (let j = 0; j < cols; j++) d[0][j] = j
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
      }
    }
  }
  return d[a.length][b.length]
}

/** Below this a typed word is too short for one edit to mean anything: "sea" is not "set". */
const TYPO_MIN_LENGTH = 4
/** From this length a second edit is forgiven. */
const TYPO_TWO_EDITS_FROM = 8

/**
 * Whether `typed` is a slip of the finger away from `word`, or from the start of it.
 *
 * The start, because the palette matches as the word is being typed: "setin" has to find
 * Settings before the last three letters arrive, so it is compared with the first four, five and
 * six letters of the word and not with the whole of it.
 *
 * The first letter has to be right. People rarely miss it, and requiring it removes nearly every
 * accidental match between an ordinary word and a command.
 */
function nearlyStarts(typed: string, word: string): boolean {
  if (typed.length < TYPO_MIN_LENGTH || typed[0] !== word[0]) return false
  const allowed = typed.length >= TYPO_TWO_EDITS_FROM ? 2 : 1
  for (let length = typed.length - 1; length <= typed.length + 1; length++) {
    if (length < TYPO_MIN_LENGTH || length > word.length) continue
    if (editDistance(typed, word.slice(0, length)) <= allowed) return true
  }
  return false
}

interface IndexedCommand {
  command: PaletteCommand
  order: number
  name: string[]
  /** Words of the title that are not in the name: the verb, and the word "theme". */
  rest: string[]
  keywords: string[]
}

const index = (commands: readonly PaletteCommand[]): IndexedCommand[] =>
  commands.map((command, order) => {
    const name = words(command.name)
    return {
      command,
      order,
      name,
      rest: words(command.title).filter((w) => !name.includes(w)),
      keywords: command.keywords.flatMap(words)
    }
  })

const INDEXED = index(COMMANDS)

/** A score a typo can never beat, so one forgiven word puts the whole command in the lower tier. */
const TYPO = 100

/**
 * How well one typed word fits one command: lower is better, null is not at all.
 *
 * The steps are the order a person would rank them in. The thing's own name beats the verb in
 * front of it, a whole word beats the start of one, and what the command is called beats what it
 * also answers to.
 */
function wordScore(typed: string, entry: IndexedCommand): number | null {
  if (entry.name.includes(typed)) return 0
  if (entry.name.some((w) => w.startsWith(typed))) return 1
  if (entry.rest.some((w) => w.startsWith(typed))) return 2
  if (entry.keywords.includes(typed)) return 3
  if (entry.keywords.some((w) => w.startsWith(typed))) return 4
  if ([...entry.name, ...entry.rest].some((w) => nearlyStarts(typed, w))) return TYPO
  return null
}

export interface CommandMatches {
  /** Commands every typed word names, best first. */
  exact: PaletteCommand[]
  /** Commands that only match once a typo is forgiven, best first. */
  close: PaletteCommand[]
}

/**
 * The commands `text` matches, in an order that depends on the text and nothing else.
 *
 * Every typed word has to fit, so "go to settings" and "settings" both find Settings and
 * "light theme" does not also find Midnight. Ties fall back to the order of the list, which is
 * what makes the result a function of the text: the same letters give the same rows in the same
 * order however often it is asked and whatever was on screen before.
 */
export function matchCommands(
  text: string,
  commands: readonly PaletteCommand[] = COMMANDS
): CommandMatches {
  const typed = words(text)
  if (typed.length === 0) return { exact: [], close: [] }
  const entries = commands === COMMANDS ? INDEXED : index(commands)
  const scored: { entry: IndexedCommand; score: number }[] = []
  for (const entry of entries) {
    const each = typed.map((word) => wordScore(word, entry))
    if (each.some((one) => one === null)) continue
    // The name typed out in full is the one case that outranks everything.
    const named = typed.join(' ') === entry.name.join(' ')
    scored.push({
      entry,
      score: named ? -1 : each.reduce<number>((sum, one) => sum + (one ?? 0), 0)
    })
  }
  scored.sort((a, b) => a.score - b.score || a.entry.order - b.entry.order)
  return {
    exact: scored.filter((s) => s.score < TYPO).map((s) => s.entry.command),
    close: scored.filter((s) => s.score >= TYPO).map((s) => s.entry.command)
  }
}

// ── charts ─────────────────────────────────────────────────────────────────────

/** How many library charts the palette lists. A handful: the list is a shortlist, not a view. */
export const CHART_LIMIT = 5
/** The most commands a typed string lists, and the most it lists as near misses. */
export const COMMAND_LIMIT = 8
export const CLOSE_LIMIT = 3

/** A library chart as a row draws it, with the record the chart panel is handed. */
export interface PaletteChart {
  path: string
  name: string
  artist: string
  charter: string
  artMd5: string | null
  /** Words of everything the library search looks in, for `stillMatches`. */
  haystack: string[]
  record: ChartRecord
}

/** A string, null for an absent one, and undefined for anything that is neither. */
function optionalText(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null
  return typeof value === 'string' ? value : undefined
}

function readChart(value: unknown): PaletteChart | null {
  if (typeof value !== 'object' || value === null) return null
  const row = value as Record<string, unknown>
  if (typeof row.path !== 'string' || row.path === '') return null
  if (row.chartType !== 'folder' && row.chartType !== 'sng') return null
  const name = optionalText(row.name)
  const artist = optionalText(row.artist)
  const charter = optionalText(row.charter)
  const album = optionalText(row.album)
  const artMd5 = optionalText(row.albumArtMd5)
  if (
    name === undefined ||
    artist === undefined ||
    charter === undefined ||
    album === undefined ||
    artMd5 === undefined
  ) {
    return null
  }
  return {
    path: row.path,
    name: stripRichText(name) || fallbackChartName(row.path),
    artist: stripRichText(artist),
    charter: stripRichText(charter),
    artMd5: artMd5 === '' ? null : artMd5,
    haystack: [name, artist, album, charter].flatMap((field) => words(stripRichText(field))),
    record: value as ChartRecord
  }
}

/**
 * The charts in a catalog answer, and an empty list for an answer that is not one.
 *
 * Nothing here trusts the shape. The answer crosses IPC from a process that parses it, and it
 * has still arrived as `undefined` before: a measurement harness whose stub was missing one
 * channel froze every store in the renderer that way. The palette holds no store, but a throw
 * while reading a row would still take the whole list with it, so each row is read on its own
 * and one that is not a chart is left out.
 *
 * Only the fields a row draws or matches on are checked. The record is handed to the chart panel
 * whole, and the panel reads the rest inside an error boundary of its own.
 *
 * A path listed twice is listed once. The rows are keyed by path, and a keyed list with a
 * repeated key is an error in the renderer rather than a repeated row.
 */
export function readCharts(answer: unknown, limit: number = CHART_LIMIT): PaletteChart[] {
  if (!Array.isArray(answer)) return []
  const seen = new Set<string>()
  const charts: PaletteChart[] = []
  for (const value of answer) {
    if (charts.length >= limit) break
    let chart: PaletteChart | null
    try {
      chart = readChart(value)
    } catch {
      chart = null
    }
    if (chart === null || seen.has(chart.path)) continue
    seen.add(chart.path)
    charts.push(chart)
  }
  return charts
}

/**
 * Whether a chart already on screen still fits what has been typed since it was fetched.
 *
 * Between a keystroke and the library's answer to it, the charts on screen answer the previous
 * text. Clearing them would blink the section on every key, and leaving them would list rows
 * that no longer match what the field says. So they are filtered here until the real answer
 * replaces them, by the rule the catalog itself applies: every typed word starts some word of the
 * title, artist, album or charter.
 *
 * Narrower than the catalog on purpose. Its tokenizer is not this one, so where they could
 * disagree this says no and the row is gone for the tenth of a second the answer takes.
 */
export function stillMatches(chart: PaletteChart, text: string): boolean {
  const typed = words(text)
  if (typed.length === 0) return false
  return typed.every((word) => chart.haystack.some((w) => w.startsWith(word)))
}

// ── rows ───────────────────────────────────────────────────────────────────────

export type PaletteRow =
  | { kind: 'chart'; id: string; chart: PaletteChart }
  | { kind: 'chorus'; id: string; text: string }
  | {
      kind: 'command'
      id: string
      command: PaletteCommand
      blocked: Blocked | null
      /** True on the theme that is already in use. */
      current: boolean
    }

export interface PaletteSection {
  id: string
  label: string
  rows: PaletteRow[]
}

export interface SectionsInput {
  text: string
  /** The last answer the library gave. */
  charts: readonly PaletteChart[]
  /** The text that answer was for, as `normalizeQuery` spells it. */
  chartsFor: string
  context: PaletteContext
}

function commandRow(command: PaletteCommand, context: PaletteContext): PaletteRow | null {
  const state = command.blocked?.(context) ?? null
  if (state === 'hidden') return null
  return {
    kind: 'command',
    id: `command:${command.id}`,
    command,
    blocked: state,
    current: command.run.kind === 'theme' && command.run.theme === context.theme
  }
}

const commandRows = (
  commands: readonly PaletteCommand[],
  context: PaletteContext,
  limit: number
): PaletteRow[] =>
  commands
    .map((command) => commandRow(command, context))
    .filter((row): row is PaletteRow => row !== null)
    .slice(0, limit)

/**
 * Everything the palette lists for `text`, as sections of rows.
 *
 * ## With nothing typed: every command, and no charts
 *
 * The empty palette is the only place in the app that says what the field accepts. The
 * placeholder promises commands and nothing else lists them, so this does, grouped, with the
 * things a person opens Encore to do at the top and the key each one already has beside it.
 *
 * Recent charts were the alternative and are not here. Home's first two rows are already the
 * charts last played and last added, one key away, and repeating them would cost a catalog read
 * on every open to show a second copy. It would also be the one part of the empty list that
 * arrives late, and a list that grows a section after it has drawn moves the row the highlight
 * is on.
 *
 * ## With something typed
 *
 * The four sections the module comment argues for. A section with no rows is left out, so the
 * first row of the first section is always the first row there is. Near misses are listed only
 * when the text names no command exactly: they answer "nothing matched, did you mean", and beside
 * a real match they are noise.
 */
export function buildSections(input: SectionsInput): PaletteSection[] {
  const query = normalizeQuery(input.text)
  const sections: PaletteSection[] = []
  const add = (id: string, label: string, rows: PaletteRow[]): void => {
    if (rows.length > 0) sections.push({ id, label, rows })
  }

  if (query === '') {
    for (const group of COMMAND_GROUPS) {
      add(
        `group-${COMMAND_GROUPS.indexOf(group)}`,
        group,
        commandRows(
          COMMANDS.filter((c) => c.group === group),
          input.context,
          COMMANDS.length
        )
      )
    }
    return sections
  }

  const fresh = input.chartsFor === query
  const charts = fresh ? input.charts : input.charts.filter((c) => stillMatches(c, query))
  const matches = matchCommands(query)
  const chorus = (): void =>
    add('chorus', 'Chorus Encore', [{ kind: 'chorus', id: 'chorus', text: query }])
  // On Explore the field is the view's own search, which is the one place a word that happens
  // to name a command or a chart already owned is still most likely a search for more.
  if (input.context.onExplore) chorus()
  add(
    'library',
    'In your library',
    charts
      .slice(0, CHART_LIMIT)
      .map((chart) => ({ kind: 'chart', id: `chart:${chart.path}`, chart }))
  )
  add('commands', 'Commands', commandRows(matches.exact, input.context, COMMAND_LIMIT))
  if (!input.context.onExplore) chorus()
  // Only when the text names no command outright. "sett" is Settings; that it is also one
  // letter from the start of Setlists is true of every short word and is not worth a row.
  if (matches.exact.length === 0) {
    add('close', 'Did you mean', commandRows(matches.close, input.context, CLOSE_LIMIT))
  }
  return sections
}

/** Where a key takes the highlight. */
export type Move = 'next' | 'prev' | 'first' | 'last'

/**
 * The row a key moves the highlight to.
 *
 * `active` not being in the list means the highlight is where it starts, on the first row, so
 * Down from there is the second and Up is the last. Both ends wrap: the Chorus row is at or near
 * the bottom of every typed list, and one Up from the top is how it is reached without counting.
 */
export function moveActive(
  ids: readonly string[],
  active: string | null,
  move: Move
): string | null {
  if (ids.length === 0) return null
  const at = Math.max(0, active === null ? 0 : ids.indexOf(active))
  if (move === 'first') return ids[0]
  if (move === 'last') return ids[ids.length - 1]
  const step = move === 'next' ? 1 : -1
  return ids[(at + step + ids.length) % ids.length]
}

// ── the library lookup ─────────────────────────────────────────────────────────

/** How long the field has to be still before the library is asked. */
export const LOOKUP_DEBOUNCE_MS = 120

export interface LookupAnswer {
  /** The text this answers, exactly as it was requested. */
  text: string
  charts: PaletteChart[]
  /** True when the read rejected, threw, or answered with something that is not a list. */
  failed: boolean
}

export interface Lookup {
  /** Ask for `text` once the field has been still for the debounce. Supersedes everything. */
  request(text: string): void
  /** Ask now for whatever is waiting out its debounce. Nothing happens if nothing is. */
  flush(): void
  /** Drop what is waiting and disown what is in flight. */
  cancel(): void
}

export interface LookupConfig {
  search: (text: string, limit: number) => unknown
  onAnswer: (answer: LookupAnswer) => void
  debounceMs?: number
  limit?: number
}

/**
 * Asks the library for what was typed, and lets exactly one answer land: the newest request's.
 *
 * Two things a search-as-you-type field gets wrong without this, and one number guards both.
 *
 * A keystroke is not a search, so a request waits `debounceMs` and is replaced if another comes
 * first. And answers do not come back in the order they were asked for: the read for "me" can be
 * slower than the read for "metallica" that followed it, and an answer applied whenever it
 * arrives would put the results for "me" under a field that says "metallica".
 *
 * `turn` is the guard. Every `request` and every `cancel` takes a new turn, and an answer is
 * delivered only if the turn it was asked on is still the current one. So an answer is disowned
 * the moment the text changes, which is before its replacement has even been asked for: a slow
 * answer cannot land in the gap while the newer request waits out its debounce either.
 *
 * `onAnswer` is called at most once per request, with the charts already read by `readCharts`.
 * A read that rejects or throws answers as failed with no charts, so the caller hears either way
 * and is never left waiting on a promise that went wrong.
 */
export function createLookup(config: LookupConfig): Lookup {
  const { search, onAnswer, debounceMs = LOOKUP_DEBOUNCE_MS, limit = CHART_LIMIT } = config
  let turn = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let waiting: string | null = null

  const stopTimer = (): void => {
    if (timer !== null) clearTimeout(timer)
    timer = null
    waiting = null
  }

  const ask = (text: string, mine: number): void => {
    stopTimer()
    let read: Promise<unknown>
    try {
      read = Promise.resolve(search(text, limit))
    } catch (err) {
      read = Promise.reject(err)
    }
    read.then(
      (value) => {
        if (mine !== turn) return
        onAnswer({ text, charts: readCharts(value, limit), failed: !Array.isArray(value) })
      },
      () => {
        if (mine !== turn) return
        onAnswer({ text, charts: [], failed: true })
      }
    )
  }

  return {
    request(text) {
      stopTimer()
      turn++
      const mine = turn
      waiting = text
      timer = setTimeout(() => ask(text, mine), debounceMs)
    },
    flush() {
      if (timer !== null && waiting !== null) ask(waiting, turn)
    },
    cancel() {
      stopTimer()
      turn++
    }
  }
}

/**
 * How long a key waits for the library before it acts on the list as it stands.
 *
 * Keys only ever act on a list that has stopped moving (see the component), so a key pressed
 * while the library is still being asked is held until the answer lands. The read is local and
 * answers in a few milliseconds, so this is never reached in a working app; it is the bound that
 * keeps a catalog that has stopped answering from taking Enter with it.
 */
export const SETTLE_WAIT_MS = 250

// ── where the list goes ────────────────────────────────────────────────────────

/** The list's geometry, in CSS pixels. */
export const POPUP = {
  /** As wide as the list wants to be when the field is narrower than this. */
  width: 560,
  /** Kept clear between the list and every edge of the window. */
  margin: 12,
  /** Between the field's bottom edge and the list's top. */
  gap: 6,
  /** As tall as the list gets before it scrolls. */
  maxHeight: 440,
  /** Never shorter than this, so a field near the bottom of a small window still lists rows. */
  minHeight: 120
} as const

export interface Placement {
  /** The list's left edge, relative to the field's. Negative when it had to move left to fit. */
  left: number
  width: number
  maxHeight: number
}

/** What `placePopup` reads of a `DOMRect`. A real one satisfies it. */
export interface FieldBox {
  left: number
  bottom: number
  width: number
}

/**
 * Where the list hangs from the field, so that it fits the window whatever the field does.
 *
 * The field is a flex item in the title bar and is as narrow as 180px in a small window, which
 * is too narrow for a chart's title beside its cover. So the list is at least `POPUP.width`
 * wide, never wider than the window less its margins, and moves left when the field is too close
 * to the right edge for it to hang straight down. Its height is whatever is left under the field.
 *
 * Arithmetic rather than a stylesheet because a stylesheet cannot ask where its own box is, and
 * a function because jsdom computes no layout: this is tested as numbers, and what it produces
 * in a real window is measured by scripts/measure-command-palette.mjs.
 */
export function placePopup(
  field: FieldBox,
  viewport: { width: number; height: number }
): Placement {
  const room = Math.max(0, viewport.width - 2 * POPUP.margin)
  const width = Math.min(Math.max(field.width, POPUP.width), room)
  const leftmost = POPUP.margin
  const rightmost = viewport.width - POPUP.margin - width
  const left = Math.max(leftmost, Math.min(field.left, rightmost))
  const under = viewport.height - (field.bottom + POPUP.gap) - POPUP.margin
  return {
    left: left - field.left,
    width,
    maxHeight: Math.max(POPUP.minHeight, Math.min(POPUP.maxHeight, under))
  }
}
