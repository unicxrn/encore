import { describe, expect, it } from 'vitest'
import { get } from 'svelte/store'
import {
  EMPTY_LIBRARY_FILTER,
  LIBRARY_TABS,
  RECENT_DAYS,
  activeFilterCount,
  clearedFilters,
  effectiveSort,
  filterChips,
  firstDirection,
  groupPatch,
  libraryFilter,
  nextSort,
  tabCountFilter,
  toCatalogFilter,
  type LibraryFilterState
} from './library-filter'

const state = (overrides: Partial<LibraryFilterState> = {}): LibraryFilterState => ({
  ...EMPTY_LIBRARY_FILTER,
  ...overrides
})

const PAGE = { offset: 0, limit: 100 }

describe('groups and levels', () => {
  it('sends a level with the part it is of, and nothing when it is any', () => {
    expect(toCatalogFilter(state({ level: 'hard', levelPart: 'drums' }), PAGE).level).toEqual({
      part: 'drums',
      level: 'hard'
    })
    expect(toCatalogFilter(state({ levelPart: 'drums' }), PAGE)).not.toHaveProperty('level')
  })

  it('names the level on a chip that takes it off, and counts it as a filter', () => {
    const open = state({ level: 'hard', levelPart: 'drums' })
    expect(filterChips(open)).toEqual([
      { id: 'level', label: 'Difficulty: Hard on drums', clear: { level: '' } }
    ])
    expect(activeFilterCount(open)).toBe(1)
    expect(clearedFilters({ ...open, view: 'genre' })).toMatchObject({ level: '', view: 'genre' })
  })

  it('sets the filter a group stands for', () => {
    expect(groupPatch('artist', 'Rush')).toEqual({ artist: 'Rush' })
    expect(groupPatch('level', 'hard')).toEqual({ level: 'hard' })
  })
})

describe('toCatalogFilter', () => {
  it('sends only the search and the page when nothing is set', () => {
    expect(toCatalogFilter(state(), PAGE)).toEqual({ search: '', offset: 0, limit: 100 })
  })

  it('leaves a picker reset to "any" out of the query rather than sending an empty string', () => {
    expect(toCatalogFilter(state({ artist: '', genre: '', charter: '' }), PAGE)).not.toHaveProperty(
      'artist'
    )
  })

  it('passes the picked values through', () => {
    const filter = toCatalogFilter(
      state({ artist: 'Rush', genre: 'Rock', charter: 'Skyline', album: 'Moving' }),
      PAGE
    )
    expect(filter).toMatchObject({
      artist: 'Rush',
      genre: 'Rock',
      charter: 'Skyline',
      album: 'Moving'
    })
  })

  it('trims an album before sending it, and drops one that was only spaces', () => {
    expect(toCatalogFilter(state({ album: '  Powerslave ' }), PAGE).album).toBe('Powerslave')
    expect(toCatalogFilter(state({ album: '   ' }), PAGE)).not.toHaveProperty('album')
  })

  it('converts length bounds from minutes to milliseconds, inclusive at both ends', () => {
    // "up to 4" means up to 4:00 exactly, so a 3:59 chart is in and a 4:01 chart is out.
    const filter = toCatalogFilter(state({ lengthMinMin: '2', lengthMaxMin: '4' }), PAGE)
    expect(filter.lengthMinMs).toBe(120_000)
    expect(filter.lengthMaxMs).toBe(240_000)
  })

  it('accepts one end of a range without the other', () => {
    expect(toCatalogFilter(state({ lengthMinMin: '5' }), PAGE)).not.toHaveProperty('lengthMaxMs')
    expect(toCatalogFilter(state({ yearMax: '1989' }), PAGE)).toMatchObject({ yearMax: 1989 })
  })

  it('ignores a half-typed or negative bound instead of reading it as zero', () => {
    // Mid-edit an input can hold '-' or 'nineteen'. Treating either as 0 applies a bound the
    // user never asked for.
    for (const value of ['-', 'nineteen', '-3']) {
      expect(toCatalogFilter(state({ lengthMinMin: value }), PAGE)).not.toHaveProperty(
        'lengthMinMs'
      )
    }
  })

  it('sends a direction only alongside a sort', () => {
    expect(toCatalogFilter(state({ direction: 'desc' }), PAGE)).not.toHaveProperty('direction')
    expect(toCatalogFilter(state({ sort: 'length', direction: 'desc' }), PAGE)).toMatchObject({
      sort: 'length',
      direction: 'desc'
    })
  })

  it('sends neverPlayed only when it is on', () => {
    expect(toCatalogFilter(state(), PAGE)).not.toHaveProperty('neverPlayed')
    expect(toCatalogFilter(state({ neverPlayed: true }), PAGE).neverPlayed).toBe(true)
  })

  it('carries the page through, which is what makes the sort a whole-library sort', () => {
    expect(toCatalogFilter(state({ sort: 'year' }), { offset: 200, limit: 100 })).toMatchObject({
      offset: 200,
      limit: 100,
      sort: 'year'
    })
  })
})

/**
 * The saved views as queries.
 *
 * Each tab has to leave for the catalog as a constraint, because the list is paged and a tab
 * applied to the rows that came back would be a tab over one page. The SQL each constraint
 * runs is proved in main/catalog; this is the half that decides which constraint is sent.
 */
describe('the saved views', () => {
  it('sends nothing extra for All', () => {
    expect(toCatalogFilter(state({ tab: 'all' }), PAGE)).toEqual({
      search: '',
      offset: 0,
      limit: 100
    })
  })

  it('sends favouritesOnly for Favourites and neverPlayed for Never played', () => {
    expect(toCatalogFilter(state({ tab: 'favourites' }), PAGE)).toMatchObject({
      favouritesOnly: true
    })
    expect(toCatalogFilter(state({ tab: 'favourites' }), PAGE)).not.toHaveProperty('neverPlayed')
    expect(toCatalogFilter(state({ tab: 'unplayed' }), PAGE)).toMatchObject({ neverPlayed: true })
    expect(toCatalogFilter(state({ tab: 'unplayed' }), PAGE)).not.toHaveProperty('favouritesOnly')
  })

  it('sends the window for Recently added, and only for it', () => {
    expect(RECENT_DAYS).toBe(7)
    expect(toCatalogFilter(state({ tab: 'recent' }), PAGE).addedWithinDays).toBe(RECENT_DAYS)
    for (const tab of LIBRARY_TABS.filter((t) => t !== 'recent')) {
      expect(toCatalogFilter(state({ tab }), PAGE)).not.toHaveProperty('addedWithinDays')
    }
  })

  // The report this tab filters by is not in the catalog, so there is no constraint to send:
  // the view walks what the rest of the filter matches. A constraint invented here would be a
  // key the schema strips and a tab that silently lists the whole library.
  it('sends no constraint of its own for Needs attention', () => {
    expect(toCatalogFilter(state({ tab: 'attention' }), PAGE)).toEqual({
      search: '',
      offset: 0,
      limit: 100
    })
  })

  it('joins a tab to the filters set on top of it', () => {
    expect(
      toCatalogFilter(state({ tab: 'favourites', artist: 'Rush', neverPlayed: true }), PAGE)
    ).toMatchObject({ favouritesOnly: true, artist: 'Rush', neverPlayed: true })
  })

  it('counts a tab over the whole library, whatever the filters are', () => {
    expect(tabCountFilter('favourites')).toEqual({
      search: '',
      offset: 0,
      limit: 1,
      favouritesOnly: true
    })
    expect(tabCountFilter('recent')).toMatchObject({ addedWithinDays: RECENT_DAYS })
    expect(tabCountFilter('unplayed')).toMatchObject({ neverPlayed: true })
    expect(tabCountFilter('all')).toEqual({ search: '', offset: 0, limit: 1 })
  })

  it('is not a filter: it is not counted, and clearing the filters leaves it open', () => {
    expect(activeFilterCount(state({ tab: 'favourites' }))).toBe(0)
    expect(clearedFilters(state({ tab: 'recent', artist: 'Rush' }))).toMatchObject({
      tab: 'recent',
      artist: ''
    })
    expect(filterChips(state({ tab: 'unplayed' }))).toEqual([])
  })
})

describe('the order in effect', () => {
  it('is the catalog default until something is picked', () => {
    expect(effectiveSort(state())).toBeNull()
    expect(toCatalogFilter(state(), PAGE)).not.toHaveProperty('sort')
  })

  it('is newest first in Recently added, and reaches the query that way', () => {
    expect(effectiveSort(state({ tab: 'recent' }))).toEqual({ field: 'added', direction: 'desc' })
    expect(toCatalogFilter(state({ tab: 'recent' }), PAGE)).toMatchObject({
      sort: 'added',
      direction: 'desc'
    })
  })

  it('lets a picked sort override the tab default', () => {
    const picked = state({ tab: 'recent', sort: 'title', direction: 'asc' })
    expect(effectiveSort(picked)).toEqual({ field: 'title', direction: 'asc' })
    expect(toCatalogFilter(picked, PAGE)).toMatchObject({ sort: 'title', direction: 'asc' })
  })
})

describe('pressing a column header', () => {
  it('starts each column the way round somebody pressing it wants', () => {
    expect(firstDirection('title')).toBe('asc')
    expect(firstDirection('charter')).toBe('asc')
    expect(firstDirection('length')).toBe('asc')
    expect(firstDirection('added')).toBe('desc')
    expect(firstDirection('year')).toBe('desc')
  })

  it('goes first direction, other direction, then back to the default', () => {
    const first = nextSort(state(), 'length')
    expect(first).toEqual({ sort: 'length', direction: 'asc' })
    const second = nextSort(state(first), 'length')
    expect(second).toEqual({ sort: 'length', direction: 'desc' })
    expect(nextSort(state(second), 'length')).toEqual({ sort: '', direction: 'asc' })
  })

  it('starts over on a different column instead of carrying the direction across', () => {
    expect(nextSort(state({ sort: 'length', direction: 'desc' }), 'charter')).toEqual({
      sort: 'charter',
      direction: 'asc'
    })
  })

  // Recently added is already newest first with nothing picked. A first press on Added that
  // asked for newest first again would be a press that appears to do nothing.
  it('turns the tab default round on the first press, rather than restating it', () => {
    expect(nextSort(state({ tab: 'recent' }), 'added')).toEqual({
      sort: 'added',
      direction: 'asc'
    })
  })
})

describe('filterChips', () => {
  it('is empty for an untouched view', () => {
    expect(filterChips(state())).toEqual([])
  })

  it('names each filter and carries the change that takes exactly it off', () => {
    const chips = filterChips(state({ artist: 'Rush', album: ' Moving ', genre: 'Rock' }))
    expect(chips.map((chip) => chip.label)).toEqual([
      'Artist: Rush',
      'Album has: Moving',
      'Genre: Rock'
    ])
    expect(chips[0].clear).toEqual({ artist: '' })
    expect(chips[1].clear).toEqual({ album: '' })
  })

  it('draws a range as one chip, whichever ends are set', () => {
    const label = (over: Partial<LibraryFilterState>): string => filterChips(state(over))[0].label
    expect(label({ yearMin: '1980', yearMax: '1989' })).toBe('Year: 1980 to 1989')
    expect(label({ yearMin: '1980' })).toBe('Year: from 1980')
    expect(label({ yearMax: '1989' })).toBe('Year: up to 1989')
    expect(label({ lengthMinMin: '3', lengthMaxMin: '6' })).toBe('Length: 3 to 6 min')
    expect(label({ lengthMaxMin: '4' })).toBe('Length: up to 4 min')
    // One decision, so one removal: both ends go together.
    expect(filterChips(state({ yearMin: '1980', yearMax: '1989' }))[0].clear).toEqual({
      yearMin: '',
      yearMax: ''
    })
  })

  it('gives the two toggles a chip each and the search box none', () => {
    expect(
      filterChips(state({ search: 'rush', neverPlayed: true, favouritesOnly: true })).map(
        (chip) => chip.label
      )
    ).toEqual(['No plays recorded', 'Favourites'])
  })

  it('shows a stored value the way the caller names it, and still clears the stored one', () => {
    const chips = filterChips(state({ charter: '<b>Skyline</b>' }), () => 'Skyline')
    expect(chips[0].label).toBe('Charter: Skyline')
    expect(chips[0].clear).toEqual({ charter: '' })
  })

  // Every filter the count says is on has a chip, except the search box, which is on screen.
  it('has one chip per counted filter, a range counting as its two ends', () => {
    const full = state({
      artist: 'Rush',
      genre: 'Rock',
      charter: 'Skyline',
      album: 'Moving',
      yearMin: '1980',
      yearMax: '1989',
      lengthMinMin: '2',
      lengthMaxMin: '6',
      neverPlayed: true,
      favouritesOnly: true
    })
    expect(filterChips(full)).toHaveLength(8)
    expect(activeFilterCount(full)).toBe(10)
  })
})

describe('activeFilterCount', () => {
  it('is zero for an untouched bar', () => {
    expect(activeFilterCount(state())).toBe(0)
  })

  // The catalog applies this in SQL over the whole library, so it has to reach the query rather
  // than being something the view sorts out of the page it was handed.
  it('sends favouritesOnly only when it is on', () => {
    expect(toCatalogFilter(state(), PAGE)).not.toHaveProperty('favouritesOnly')
    expect(toCatalogFilter(state({ favouritesOnly: true }), PAGE).favouritesOnly).toBe(true)
  })

  it('counts the search box as a filter', () => {
    expect(activeFilterCount(state({ search: 'rush' }))).toBe(1)
    expect(activeFilterCount(state({ search: '   ' }))).toBe(0)
  })

  it('counts each set control once, including the two toggles', () => {
    expect(
      activeFilterCount(
        state({ artist: 'Rush', yearMin: '1980', neverPlayed: true, favouritesOnly: true })
      )
    ).toBe(4)
  })

  // A sort takes no charts away, so counting it would offer to clear something that is not
  // hiding anything.
  it('does not count the sort', () => {
    expect(activeFilterCount(state({ sort: 'length', direction: 'desc' }))).toBe(0)
  })
})

describe('clearedFilters', () => {
  it('clears every narrowing control', () => {
    const messy = state({
      search: 'rush',
      artist: 'Rush',
      genre: 'Rock',
      charter: 'Skyline',
      album: 'Moving',
      yearMin: '1980',
      yearMax: '1989',
      lengthMinMin: '2',
      lengthMaxMin: '6',
      neverPlayed: true,
      favouritesOnly: true
    })
    expect(activeFilterCount(clearedFilters(messy))).toBe(0)
  })

  it('keeps the sort, which was not hiding anything', () => {
    const sorted = state({ search: 'rush', sort: 'year', direction: 'desc' })
    expect(clearedFilters(sorted)).toMatchObject({ sort: 'year', direction: 'desc', search: '' })
  })
})

describe('the shared store', () => {
  // Module-scoped for the same reason Explore's search store is: App destroys the Library
  // view on every navigation and whenever a chart Detail opens.
  it('starts empty and holds what is written to it', () => {
    const before = get(libraryFilter)
    try {
      expect(activeFilterCount(before)).toBe(0)
      libraryFilter.set(state({ artist: 'Rush' }))
      expect(get(libraryFilter).artist).toBe('Rush')
    } finally {
      libraryFilter.set({ ...EMPTY_LIBRARY_FILTER })
    }
  })
})
