import type { GroupKind } from '../../../../shared/catalog-groups'
import { LEVELS, PARTS, type Level, type Part } from '../../../../shared/levels'
import { writable, type Writable } from 'svelte/store'
import type { CatalogFilter, CatalogSortField, SortDirection } from '../../../../shared/schemas'

/**
 * The saved views across the top of the Library, which are the questions people open it to ask.
 *
 * Each one is a filter over the whole library and is applied where every other filter is, in
 * SQL, because the list is paged and a tab that narrowed the hundred rows on screen would be
 * answering about the wrong hundred. `attention` is the exception and says so where it is
 * applied: what it filters by is the issue report, which the catalog does not hold.
 *
 * A tab is a view and not a filter. It is not counted among the active filters, it has no chip
 * and Clear leaves it alone, for the reason the sort is treated that way: the tabs are always on
 * screen saying which one is lit, so there is nothing hidden for a chip to reveal.
 */
export const LIBRARY_TABS = ['all', 'favourites', 'recent', 'unplayed', 'attention'] as const
export type LibraryTab = (typeof LIBRARY_TABS)[number]

/**
 * How far back "Recently added" reaches, in the 24-hour days `addedWithinDays` counts in.
 *
 * A week, because that is the span somebody means by "what did I just get": long enough to
 * cover a weekend's downloads on the following Friday, short enough that the list is not the
 * library again for anyone who imported everything last month. The view says the number on
 * screen whenever the tab is open, so nobody has to guess what "recently" was decided to mean.
 */
export const RECENT_DAYS = 7

/**
 * What the Library view's filters are set to.
 *
 * The controls' own values, as strings, rather than a half-built `CatalogFilter`. Two reasons:
 * a `<select>` reset to its "any" option posts `''` and a number input mid-edit holds `'19'`, and
 * neither is a number the catalog should be asked about yet; and keeping the record in control
 * terms means restoring the bar after a remount is an assignment rather than a reconstruction.
 *
 * `toCatalogFilter` below is the single place these become a query.
 */
export interface LibraryFilterState {
  /** Which saved view is open. See LIBRARY_TABS. */
  tab: LibraryTab
  /**
   * What the list is made of: songs, or the artists, genres or levels they fall into.
   * Opening one of those sets the matching filter and goes back to songs.
   */
  view: 'songs' | GroupKind
  /** The view the open group was picked from, which is where the way back leads. */
  from: GroupKind | null
  /** The free-text box, which is the FTS search over name, artist, album and charter. */
  search: string
  /** Exact values, picked from what the catalog holds. Empty string means "any". */
  artist: string
  genre: string
  charter: string
  /** How hard, and on which part. Empty is any. See shared/levels.ts. */
  level: Level | ''
  levelPart: Part
  /** A substring, typed. See CatalogFilterSchema on why album is the one text field here. */
  album: string
  /** Years, as the picker posts them: '' or a four-digit string. */
  yearMin: string
  yearMax: string
  /** Song length bounds in whole MINUTES, as typed. Milliseconds are a query detail. */
  lengthMinMin: string
  lengthMaxMin: string
  /** Charts with no play recorded while Encore has been watching. See shared/play.ts. */
  neverPlayed: boolean
  /** Only charts the user hearted. Filtered in SQL, over the library rather than over the page. */
  favouritesOnly: boolean
  /** Empty means the view's existing default order, which is not one order: see CatalogFilter. */
  sort: CatalogSortField | ''
  direction: SortDirection
}

export const EMPTY_LIBRARY_FILTER: LibraryFilterState = {
  tab: 'all',
  view: 'songs',
  from: null,
  search: '',
  artist: '',
  genre: '',
  charter: '',
  level: '',
  levelPart: 'guitar',
  album: '',
  yearMin: '',
  yearMax: '',
  lengthMinMin: '',
  lengthMaxMin: '',
  neverPlayed: false,
  favouritesOnly: false,
  sort: '',
  direction: 'asc'
}

/** One minute, in the milliseconds the catalog stores song lengths in. */
const MS_PER_MINUTE = 60_000

/**
 * A typed number, or undefined when the box is empty or holds something that is not one.
 *
 * Undefined rather than 0 for the unparseable case: a half-typed '-' or a stray letter means the
 * user has not said anything yet, and reading it as zero would apply a bound they did not ask
 * for. Negatives are dropped for the same reason lengths and years cannot be negative.
 */
function toNumber(value: string): number | undefined {
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
}

/**
 * The order the list is actually in, which is not always the one the user picked.
 *
 * Null is the catalog's own default: relevance while a search is typed, the title otherwise.
 * "Recently added" is the one view with a default of its own, newest first, because a list
 * named for when things arrived and ordered by the alphabet buries the chart that arrived an
 * hour ago under one from six days back. Picking any sort still overrides it.
 *
 * One function for the query and for the column headers, so the arrow a header draws cannot
 * disagree with the order the database was asked for.
 */
export function effectiveSort(
  state: LibraryFilterState
): { field: CatalogSortField; direction: SortDirection } | null {
  if (state.sort) return { field: state.sort, direction: state.direction }
  if (state.tab === 'recent') return { field: 'added', direction: 'desc' }
  return null
}

/**
 * Which way a column goes on the first press of its header.
 *
 * The direction somebody pressing it most likely wants: A to Z for a name, shortest first for
 * a length, and newest first for the two that are dates, since nobody sorts by when a chart
 * was added to find the one they have had longest.
 */
export function firstDirection(field: CatalogSortField): SortDirection {
  return field === 'added' || field === 'year' ? 'desc' : 'asc'
}

/**
 * What pressing a column header does to the sort: its first direction, then the other, then off.
 *
 * Three states and not two, because the third is the only way back to the default order from
 * the table itself, and the default is not a sort anybody can name a column for: with a search
 * typed it is relevance. The comparison is against the order in effect, so the first press on
 * Added in "Recently added", which is already newest first, turns it round and does not appear
 * to do nothing.
 */
export function nextSort(
  state: LibraryFilterState,
  field: CatalogSortField
): Pick<LibraryFilterState, 'sort' | 'direction'> {
  const first = firstDirection(field)
  const current = effectiveSort(state)
  if (current?.field !== field) return { sort: field, direction: first }
  if (current.direction === first)
    return { sort: field, direction: first === 'asc' ? 'desc' : 'asc' }
  return { sort: '', direction: 'asc' }
}

/**
 * The catalog query one page of this view asks for.
 *
 * The open tab becomes the constraint it stands for, joined to whatever the filters add, so
 * "Favourites" narrowed to one artist is still one statement over the library. `attention`
 * adds nothing here: see LIBRARY_TABS.
 *
 * Minutes become milliseconds here, inclusive at both ends: "up to 4" means up to 4:00 exactly,
 * so a 3:59 chart is in and a 4:01 chart is out, which is how anyone reads "under four minutes".
 *
 * Fields the user has not set are left off entirely rather than sent as empty strings, so the
 * filter that crosses IPC says only what was actually asked for.
 */
export function toCatalogFilter(
  state: LibraryFilterState,
  page: { offset: number; limit: number }
): Partial<CatalogFilter> {
  const lengthMin = toNumber(state.lengthMinMin)
  const lengthMax = toNumber(state.lengthMaxMin)
  const sort = effectiveSort(state)
  return {
    search: state.search,
    offset: page.offset,
    limit: page.limit,
    ...(state.artist ? { artist: state.artist } : {}),
    ...(state.genre ? { genre: state.genre } : {}),
    ...(state.charter ? { charter: state.charter } : {}),
    ...(state.level ? { level: { part: state.levelPart, level: state.level } } : {}),
    ...(state.album.trim() ? { album: state.album.trim() } : {}),
    ...(toNumber(state.yearMin) !== undefined ? { yearMin: toNumber(state.yearMin) } : {}),
    ...(toNumber(state.yearMax) !== undefined ? { yearMax: toNumber(state.yearMax) } : {}),
    ...(lengthMin !== undefined ? { lengthMinMs: Math.round(lengthMin * MS_PER_MINUTE) } : {}),
    ...(lengthMax !== undefined ? { lengthMaxMs: Math.round(lengthMax * MS_PER_MINUTE) } : {}),
    ...(state.neverPlayed || state.tab === 'unplayed' ? { neverPlayed: true } : {}),
    ...(state.favouritesOnly || state.tab === 'favourites' ? { favouritesOnly: true } : {}),
    ...(state.tab === 'recent' ? { addedWithinDays: RECENT_DAYS } : {}),
    ...(sort ? { sort: sort.field, direction: sort.direction } : {})
  }
}

/**
 * The query behind a tab's count: that view over the whole library, with no filter on top.
 *
 * Deliberately not the current filters. The counts are what make the tabs worth reading before
 * one is pressed, "38 favourites, 12 new this week", and a count that moved with the search box
 * would be a second copy of the number the header already prints for the list on screen.
 */
export function tabCountFilter(tab: LibraryTab): Partial<CatalogFilter> {
  return toCatalogFilter({ ...EMPTY_LIBRARY_FILTER, tab }, { offset: 0, limit: 1 })
}

/**
 * How many narrowing controls are set, so the view can say whether there is anything to clear.
 *
 * The sort is not counted and Clear does not reset it: a sort takes no charts away, so offering
 * to clear it alongside the filters would promise the user more rows than it delivers. The
 * search box is counted, because it is a filter like the rest of them.
 */
export function activeFilterCount(state: LibraryFilterState): number {
  const set = [
    state.search.trim(),
    state.artist,
    state.genre,
    state.charter,
    state.level,
    state.album.trim(),
    state.yearMin,
    state.yearMax,
    state.lengthMinMin.trim(),
    state.lengthMaxMin.trim()
  ].filter((value) => value !== '').length
  return set + (state.neverPlayed ? 1 : 0) + (state.favouritesOnly ? 1 : 0)
}

/** Clear every narrowing control, keeping the sort and the open tab. See activeFilterCount. */
export function clearedFilters(state: LibraryFilterState): LibraryFilterState {
  return {
    ...EMPTY_LIBRARY_FILTER,
    tab: state.tab,
    view: state.view,
    sort: state.sort,
    direction: state.direction
  }
}

/** One active filter, as the chip under the tabs draws it. */
export interface FilterChip {
  /** Stable across renders, so the chip row can be keyed. */
  id: string
  /** What the chip says, for example "Artist: Rush". */
  label: string
  /** The change that takes exactly this filter off and leaves the others. */
  clear: Partial<LibraryFilterState>
}

/**
 * The active filters, one chip each, in the order the panel lists the controls.
 *
 * This is what keeps a filter behind a button from being a filter nobody can see: whatever is
 * narrowing the list is named above it, and each name is also the control that takes it off.
 *
 * A range is one chip and not two, because it is one decision: "1980 to 1989" reads as the
 * eighties, and two chips reading "from 1980" and "to 1989" would be removed one at a time into
 * a state nobody asked for. The search box has no chip. It is on screen itself, holding the
 * words, and a chip repeating them would be the same filter drawn twice.
 *
 * `name` turns a stored value into the text a reader sees, which is how a charter written in
 * Clone Hero markup reads as a name here and still filters on what the catalog stores.
 */
export function filterChips(
  state: LibraryFilterState,
  name: (value: string) => string = (value) => value
): FilterChip[] {
  const chips: FilterChip[] = []
  if (state.artist) {
    chips.push({ id: 'artist', label: `Artist: ${name(state.artist)}`, clear: { artist: '' } })
  }
  if (state.album.trim()) {
    chips.push({ id: 'album', label: `Album has: ${state.album.trim()}`, clear: { album: '' } })
  }
  if (state.genre) {
    chips.push({ id: 'genre', label: `Genre: ${name(state.genre)}`, clear: { genre: '' } })
  }
  if (state.charter) {
    chips.push({ id: 'charter', label: `Charter: ${name(state.charter)}`, clear: { charter: '' } })
  }
  if (state.level) {
    const level = LEVELS.find((entry) => entry.id === state.level)?.label ?? state.level
    const part = PARTS.find((entry) => entry.id === state.levelPart)?.label ?? state.levelPart
    chips.push({
      id: 'level',
      label: `Difficulty: ${level} on ${part.toLowerCase()}`,
      clear: { level: '' }
    })
  }
  if (state.yearMin || state.yearMax) {
    chips.push({
      id: 'year',
      label: `Year: ${rangeLabel(state.yearMin, state.yearMax)}`,
      clear: { yearMin: '', yearMax: '' }
    })
  }
  const lengthMin = state.lengthMinMin.trim()
  const lengthMax = state.lengthMaxMin.trim()
  if (lengthMin || lengthMax) {
    chips.push({
      id: 'length',
      label: `Length: ${rangeLabel(lengthMin, lengthMax)} min`,
      clear: { lengthMinMin: '', lengthMaxMin: '' }
    })
  }
  if (state.neverPlayed) {
    chips.push({ id: 'neverPlayed', label: 'No plays recorded', clear: { neverPlayed: false } })
  }
  if (state.favouritesOnly) {
    chips.push({ id: 'favouritesOnly', label: 'Favourites', clear: { favouritesOnly: false } })
  }
  return chips
}

/** The filter that opening a group sets, or that going back to the groups takes off. */
export function groupPatch(kind: GroupKind, value: string): Partial<LibraryFilterState> {
  return kind === 'level' ? { level: value as Level | '' } : { [kind]: value }
}

/** A range with either end open, in words: "1980 to 1989", "from 1980", "up to 1989". */
function rangeLabel(min: string, max: string): string {
  if (min && max) return `${min} to ${max}`
  return min ? `from ${min}` : `up to ${max}`
}

/**
 * The Library view's tab, filters and sort, module-scoped.
 *
 * Same reason Explore's search store is (see stores/search.ts): App destroys this view on every
 * sidebar navigation and whenever a chart Detail opens, so state owned by the component resets
 * on the way back. Losing a typed query on Explore costs an API request; losing a filter here
 * costs the user the set of charts they had narrowed to, with nothing on screen saying why.
 *
 * Like Explore's `mode`, it does NOT survive a restart. Persisting it would mean a `Settings`
 * field, its zod default and the IPC round trip that writes it.
 *
 * The list's scroll position is deliberately not kept here. Explore can restore its offset
 * because its rows live in its store and are already in the DOM on remount; this view refetches
 * from the catalog on mount, so there is nothing to scroll to at the moment the offset would be
 * applied. Restoring it would mean caching the rows too, and then deciding when a scan has made
 * them stale.
 */
export const libraryFilter: Writable<LibraryFilterState> = writable({ ...EMPTY_LIBRARY_FILTER })
