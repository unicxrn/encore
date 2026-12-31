import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { get } from 'svelte/store'
import { browseSearch } from '../stores/search'
import { globalQuery } from '../stores/global-search'
import { settings } from '../stores/settings'
import { defaultSettings } from '../../../../shared/settings-defaults'
import { DIFFICULTIES, INSTRUMENTS, type ChartData, type SearchResult } from '../api/enchor'
import {
  ADVANCED_FLAGS,
  ADVANCED_RANGES,
  ADVANCED_SINGLES,
  ADVANCED_TEXT_FIELDS,
  emptyAdvanced,
  type AdvancedQuery
} from '../api/advanced'
import {
  EIGHT_TAG_CHARTER,
  EIGHT_TAG_CHARTER_TEXT
} from '../../../../../test/helpers/marked-up-names'

// Browse drives the module-scoped `browseSearch`, which was constructed with the
// real `fetch` at import time, so stubbing the global afterwards would be too late.
// Mocking the API module is the seam that still works, and it is the one
// `latest-charts.test.ts` already uses. Partial, because Browse also reads
// INSTRUMENTS and DIFFICULTIES from here.
const searchCharts = vi.fn()
vi.mock('../api/enchor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/enchor')>()),
  searchCharts: (...args: unknown[]) => searchCharts(...args) as Promise<SearchResult>
}))

import Browse, { hideOwned } from './Browse.svelte'

/**
 * The two segmented controls at the start of the filter row.
 *
 * Reached by the group's accessible name, so every query for a segment is scoped to it: "Expert"
 * and "Hard" are ordinary enough words that an unscoped query would eventually pick up a badge,
 * and both groups have a segment that draws the word Any.
 */
const difficultySegments = (): HTMLElement =>
  screen.getByRole('group', { name: 'Filter by difficulty' })
const instrumentSegments = (): HTMLElement =>
  screen.getByRole('group', { name: 'Filter by instrument' })

/** Which segment of a group is lit, by its accessible name. One at a time, so one name or none. */
const lit = (group: HTMLElement): (string | null)[] =>
  within(group)
    .getAllByRole('button')
    .filter((segment) => segment.getAttribute('aria-pressed') === 'true')
    .map((segment) => segment.getAttribute('aria-label') ?? segment.textContent)

/**
 * The line under a row's title, which is what says the list is the layout on screen.
 *
 * A row draws the artist and the year on one line; a card draws the artist alone. That makes
 * this string the list's and only the list's, and it is content rather than styling, which is
 * the only kind of difference jsdom can see. It used to be the row's number, `01`, which the
 * row no longer draws.
 */
const LIST_LINE = 'Foo Fighters · 1997'
const listLines = (): HTMLElement[] => screen.queryAllByText(LIST_LINE)
const listDrawn = async (): Promise<void> => {
  await waitFor(() => expect(listLines().length).toBeGreaterThan(0), { timeout: 2000 })
}

/** Filter, then one entry of the menu it opens. Entries carry a note after the name. */
const menuEntry = (name: string): HTMLElement =>
  within(screen.getByRole('group', { name: 'Add a filter' })).getByRole('button', {
    name: new RegExp(`^${name}`)
  })
const openFilterMenu = async (): Promise<void> => {
  await fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
}
const addFilter = async (name: string): Promise<void> => {
  await openFilterMenu()
  await fireEvent.click(menuEntry(name))
}
/** A filter that is on, as its chip reads out loud: "Genre: Rock". */
const filterChip = (reads: string | RegExp): HTMLElement =>
  screen.getByRole('button', { name: reads })
const removeFilter = (name: string): HTMLElement =>
  screen.getByRole('button', { name: `Remove the ${name} filter` })

function chart(
  chartId: number,
  songId: number | null,
  charter: string,
  albumArtMd5: string | null = null
): ChartData {
  return {
    chartId,
    songId,
    // One md5 per chart, not one shared constant: the download queue keys on
    // md5, so a fixture where two versions hash alike would hide a bulk
    // download that enqueued the same chart twice.
    md5: String(chartId).padStart(32, 'a'),
    albumArtMd5,
    hasVideoBackground: false,
    name: 'Everlong',
    artist: 'Foo Fighters',
    album: '',
    genre: '',
    year: '1997',
    charter,
    song_length: 250_000,
    diff_guitar: 4,
    diff_bass: null,
    diff_drums: null,
    diff_keys: null,
    diff_vocals: null
  }
}

// Cover art for the primary. The alternate's md5 differs so a failure recorded
// for one cannot be mistaken for the other's.
const ART_MD5 = 'b'.repeat(32)

// Two charts sharing a songId, so the primary row carries a "+1" version chip.
//
// Every test in this file sees these same rows: `browseSearch` is module-scoped
// and ignores a query it has already answered, so only the first test to run
// actually fetches, and each later mount re-reads what that one loaded. Charts
// specific to one test would therefore never reach the screen.
const TWO_VERSIONS: ChartData[] = [
  chart(1, 42, 'CharterA', ART_MD5),
  chart(2, 42, 'CharterB', 'c'.repeat(32))
]

/** The one key field that tells TWO_VERSIONS apart, as `existsByMeta` sees it. */
type MetaKey = { charter: string }

const downloadAdd = vi.fn<(r: unknown) => Promise<void>>()

/**
 * The observers Browse has opened, newest last.
 *
 * jsdom ships no IntersectionObserver and computes no layout, so there is nothing to observe and
 * nothing that could ever intersect. The stub below records what Browse asked to watch and hands
 * back a way to say it came into view, which is the only part of this a test can drive.
 *
 * `observe` answers with the sentinel's current state, as a real observer does: observing a
 * target delivers its state without waiting for it to cross anything, and that is what Browse
 * re-observes for after each appended page.
 */
const observers: { deliver: (visible: boolean) => void }[] = []
let sentinelVisible = false

class StubIntersectionObserver {
  constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {
    observers.push({ deliver: (visible) => callback([{ isIntersecting: visible }]) })
  }
  observe(): void {
    this.callback([{ isIntersecting: sentinelVisible }])
  }
  unobserve(): void {
    // Nothing to forget: this stub watches one target and answers for it on demand.
  }
  disconnect(): void {
    // As above; `observers` is emptied by renderBrowse before each mount.
  }
  takeRecords(): never[] {
    return []
  }
}

/** Say the button at the end of the list has come into view (or gone out of it). */
function sentinelInView(visible = true): void {
  sentinelVisible = visible
  for (const observer of observers) observer.deliver(visible)
}

function renderBrowse(
  onSelectChart: (target: unknown) => void = () => {},
  {
    inLibrary = false,
    // Explore is reachable with nothing configured (the welcome's "Explore
    // charts instead" leads straight here), so the library folder is a real
    // variable of these tests, not a constant. A folder by default, because
    // that is the state most of them are about.
    libraryFolders = [{ path: '/music', isDefault: true }]
  }: {
    inLibrary?: boolean | ((key: MetaKey) => boolean)
    libraryFolders?: { path: string; isDefault: boolean }[]
  } = {}
): ReturnType<typeof render> {
  settings.set({ ...defaultSettings(), libraryFolders })
  observers.length = 0
  sentinelVisible = false
  vi.stubGlobal('IntersectionObserver', StubIntersectionObserver)
  vi.stubGlobal('encore', {
    existsByMeta: (keys: MetaKey[]): Promise<boolean[]> =>
      Promise.resolve(
        keys.map((k) => (typeof inLibrary === 'function' ? inLibrary(k) : inLibrary))
      ),
    // The row's health dot reads `explainIssue`, whose answer for `badVideo` depends on the
    // machine. Pinned rather than left undefined so these tests are not about this one.
    platform: 'linux',
    downloadAdd
  })
  return render(Browse, { onSelectChart })
}

afterEach(async () => {
  downloadAdd.mockReset()
  // Module-scoped, like `browseSearch` below and for the same reason: it has to outlive the
  // remount every navigation causes, which means it also outlives every test here.
  hideOwned.set(false)
  // `settings` is another module-level writable this file writes to; left set,
  // a library folder from one test is what the next one's first paint reads.
  settings.set(defaultSettings())
  // Same singleton problem as `expanded` below: the mode one test sets is still set on the
  // next test's first paint. Pinned to list by name rather than left to the store's default,
  // which is list today and was grid: most of this file asserts on list rows, and `Browse grid
  // view` switches for itself.
  browseSearch.setMode('list')
  browseSearch.clearSelected()
  // Same singleton again. An advanced query one test applies routes the next test's request to a
  // different endpoint, and an open panel puts thirty more controls on screen for every getByRole
  // after it.
  browseSearch.clearAdvanced()
  browseSearch.setAdvancedOpen(false)
  browseSearch.saveScroll(0)
  // `browseSearch` is module-scoped and outlives every render in this file, so a
  // group one test expands is still expanded on the next test's first paint,
  // which would put two rows for the same song on screen and make `getByRole`
  // ambiguous. Collapse whatever is open, the way a fresh store would be.
  for (const songId of get(browseSearch.expanded)) browseSearch.toggleExpanded(songId)
  // Instrument, difficulty and the order are the same module-scoped singleton the rest of this
  // hook resets. An instrument one test chose is still chosen on the next test's first paint,
  // and it is what decides whether the intensity band is live. Guarded rather than set
  // unconditionally, so a file where nothing touches them spends no request per test.
  const chosen = get(browseSearch.filters)
  if (chosen.instrument !== null || chosen.difficulty !== null) browseSearch.setFilters(null, null)
  if (get(browseSearch.sort) !== '') browseSearch.setSort('')
  // Unstubbed last, and only once the run `clearAdvanced` may have started has settled. Browse is
  // still mounted while this hook runs (the library's cleanup is registered before it, so it runs
  // after), and its in-library effect reaches for the bridge every time the rows change. Pulling
  // the bridge out from under it first surfaces as an unhandled TypeError attributed to whichever
  // test happened to be last.
  await new Promise((r) => setTimeout(r, 0))
  vi.unstubAllGlobals()
})

describe('Browse expanded version groups', () => {
  it('keeps a group expanded across the unmount leaving the view causes', async () => {
    // App renders every other view *instead of* Browse, so navigating away, or taking the
    // rail's route to a chart page, destroys this component. Before the expansion state moved
    // into the shared store, every expanded group collapsed on the way back.
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })

    const first = renderBrowse()
    // The store debounces 300ms before its first request, so the first paint is empty.
    const chip = await screen.findByLabelText('2 versions')
    // CharterB is the alternate version; it only has rows while the group is open.
    expect(screen.queryAllByText('CharterB')).toHaveLength(0)

    await fireEvent.click(chip)
    expect(screen.queryAllByText('CharterB').length).toBeGreaterThan(0)

    first.unmount()
    renderBrowse()

    // Same store, same rows, so the alternate row is back without another fetch.
    expect((await screen.findAllByText('CharterB')).length).toBeGreaterThan(0)
    expect(screen.getByLabelText('2 versions').getAttribute('aria-expanded')).toBe('true')
  })
})

// The charter is what tells the two rows of TWO_VERSIONS apart (same song, same
// artist, same length), so these match the control that hands a chart to the rail
// by charter rather than by title.
//
// Anchored on the title the same way the two below are anchored on their verb. Three controls
// in a row now carry the chart's full description: the title, the checkbox that selects it and
// the button that downloads it. Only the first is named by the chart alone, so `^Everlong` is
// what separates it from "Select Everlong…" and "Download Everlong…".
const TITLE_PRIMARY = /^Everlong .*CharterA/
const TITLE_ALTERNATE = /^Everlong .*CharterB/
// The checkboxes carry the same charter, prefixed, and are matched separately so
// a query for one control can never pick up the other.
const SELECTS_PRIMARY = /^Select .*CharterA/
const SELECTS_ALTERNATE = /^Select .*CharterB/

describe('Browse rows', () => {
  async function showAlternates(): Promise<void> {
    await fireEvent.click(await screen.findByLabelText('2 versions'))
  }

  it('fills the rail when a row is clicked, without leaving the list', async () => {
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    const onSelectChart = vi.fn()
    renderBrowse(onSelectChart)

    await fireEvent.click(await screen.findByRole('button', { name: TITLE_PRIMARY }))

    // Once, not twice: a row that both handles its own click and lets an inner
    // control's click bubble up to it would hand the same chart over twice per click.
    expect(onSelectChart).toHaveBeenCalledTimes(1)
    expect(onSelectChart.mock.calls[0][0]).toMatchObject({ kind: 'remote', chart: { chartId: 1 } })
  })

  it('fills the rail with an alternate version when its row is clicked', async () => {
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    const onSelectChart = vi.fn()
    renderBrowse(onSelectChart)
    await showAlternates()

    await fireEvent.click(screen.getByRole('button', { name: TITLE_ALTERNATE }))

    expect(onSelectChart).toHaveBeenCalledTimes(1)
    expect(onSelectChart.mock.calls[0][0]).toMatchObject({ kind: 'remote', chart: { chartId: 2 } })
  })

  it('does not touch the rail when the version toggle is used', async () => {
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    const onSelectChart = vi.fn()
    renderBrowse(onSelectChart)

    await showAlternates()

    // The toggle sits inside the row's clickable area, so expanding a group must not also
    // replace what the rail beside the list is showing.
    expect(onSelectChart).not.toHaveBeenCalled()
    expect(screen.getByLabelText('2 versions').getAttribute('aria-expanded')).toBe('true')
  })

  it('picks charts from a real button, which is what carries Enter and Space', async () => {
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    renderBrowse()
    await showAlternates()

    // Keyboard activation cannot be exercised here: measured under this config,
    // a keydown of Enter or Space on a focused <button> fires no click in jsdom,
    // and @testing-library/user-event is not installed. What is checkable is the
    // thing the platform derives it from: an actual <button>. A <span
    // role="button"> passes getByRole and loses Space unless someone remembers
    // to handle it, which is the trap this pins shut.
    for (const name of [TITLE_PRIMARY, TITLE_ALTERNATE]) {
      const title = screen.getByRole('button', { name })
      expect(title.tagName).toBe('BUTTON')
      expect((title as HTMLButtonElement).disabled).toBe(false)
    }
  })

  it('names the control that picks a chart after the chart it picks', async () => {
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    renderBrowse()
    await showAlternates()

    // Two rows here are the same song by the same artist. A name that stopped at
    // the title would announce both identically, so a screen-reader user picking
    // a version would be choosing blind.
    await screen.findByRole('button', { name: 'Everlong by Foo Fighters, charted by CharterA' })
    screen.getByRole('button', { name: 'Everlong by Foo Fighters, charted by CharterB' })
  })

  it('draws the artist and the year on one line under the title, in the list alone', async () => {
    // The grid tests below read the absence of this line as "not the list", so pin that it is
    // the list's and only the list's. The row used to carry a number, 01, that did this job;
    // the row the approved design draws has no number.
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    renderBrowse()

    await listDrawn()
    expect(screen.queryByText('01')).toBeNull()
    await fireEvent.click(screen.getByRole('button', { name: 'Grid' }))
    expect(listLines()).toHaveLength(0)
  })

  it('marks the row whose chart the panel is showing, and no other', async () => {
    // The panel is the caller's, so which chart is in it is the caller's to say. A row that
    // went on claiming to be open after the panel was shut is what holding a copy here would do.
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    const view = renderBrowse()
    await showAlternates()
    const current = (): (string | null)[] =>
      [...document.querySelectorAll('.row.current .name')].map((el) =>
        el.getAttribute('aria-label')
      )
    expect(current()).toEqual([])

    await view.rerender({ onSelectChart: () => {}, openChartId: 2 })
    expect(current()).toEqual(['Everlong by Foo Fighters, charted by CharterB'])
    expect(screen.getByRole('button', { name: TITLE_ALTERNATE }).getAttribute('aria-current')).toBe(
      'true'
    )
    expect(
      screen.getByRole('button', { name: TITLE_PRIMARY }).getAttribute('aria-current')
    ).toBeNull()

    await view.rerender({ onSelectChart: () => {}, openChartId: null })
    expect(current()).toEqual([])
  })

  it('keeps the version toggle outside the control that picks the chart', async () => {
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    renderBrowse()

    // The spec forbids interactive content inside a button, which leaves what a
    // browser does with the inner control undefined. The version toggle is the
    // one such control the row has today; the checkbox and per-row download
    // button that follow depend on the same rule holding.
    const title = await screen.findByRole('button', { name: TITLE_PRIMARY })
    expect(title.contains(screen.getByLabelText('2 versions'))).toBe(false)
  })
})

describe('Browse grid view', () => {
  it('opens in the grid, without anyone asking for it', async () => {
    // The one test in this file that does NOT take the beforeEach's list pin: it undoes it, so
    // it sees what a user sees on a cold start. The default lives in `createSearch`; this is
    // what makes a change to it visible here rather than only in the store's own test.
    browseSearch.setMode('grid')
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    renderBrowse()
    // A card draws the artist alone; the artist and year on one line is the list's.
    expect((await screen.findByRole('button', { name: 'Grid' })).getAttribute('aria-pressed')).toBe(
      'true'
    )
    await screen.findByRole('button', { name: TITLE_PRIMARY })
    expect(listLines()).toHaveLength(0)
  })

  async function showGrid(): Promise<void> {
    await fireEvent.click(screen.getByRole('button', { name: 'Grid' }))
    // A card and a row show much of the same text, so most of what these tests
    // assert would also hold if the click did nothing and the list stayed up.
    // The line under a row's title is the list's alone: gone means the mode really changed.
    expect(listLines()).toHaveLength(0)
  }

  it('switches between the list and the grid, and says which is on', async () => {
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    renderBrowse()
    // The artist and year on one line is the list's; a card draws the artist alone. It is the
    // cheapest observable difference between the two modes that is content, not styling.
    await listDrawn()

    await showGrid()
    expect(listLines()).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Grid' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'List' }).getAttribute('aria-pressed')).toBe('false')

    await fireEvent.click(screen.getByRole('button', { name: 'List' }))
    expect(listLines().length).toBeGreaterThan(0)
  })

  it('keeps the chosen mode across the unmount leaving the view causes', async () => {
    // App renders every other view *instead of* Browse, so leaving destroys this component.
    // A per-instance mode would drop the user back into the list.
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    const first = renderBrowse()
    await listDrawn()
    await showGrid()

    first.unmount()
    renderBrowse()

    expect((await screen.findByRole('button', { name: 'Grid' })).getAttribute('aria-pressed')).toBe(
      'true'
    )
    expect(listLines()).toHaveLength(0)
  })

  it('names the chart, its artist and its charter on a card', async () => {
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    renderBrowse()
    await listDrawn()
    await showGrid()

    // Same accessible name as the list's row button: the charter is what tells
    // two versions of one song apart.
    expect(
      screen.getByRole('button', { name: 'Everlong by Foo Fighters, charted by CharterA' })
    ).toBeTruthy()
    expect(screen.getByText('Foo Fighters')).toBeTruthy()
    expect(screen.getByText('CharterA')).toBeTruthy()
  })

  it('marks a chart already in the library, as the list does', async () => {
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    renderBrowse(() => {}, { inLibrary: true })
    await listDrawn()
    await showGrid()

    expect((await screen.findAllByText('In library')).length).toBeGreaterThan(0)
  })

  it('draws the tick box only when it is wanted, in both layouts', async () => {
    // It was a white box on the corner of every cover in the grid and a column of its own in the
    // list, for an action most visits never take. jsdom applies no CSS, so this cannot see the
    // box appear; what it pins is that the stylesheet hides it at rest and names the three
    // things that bring it back. scripts/measure-explore-row.mjs reads the opacity a real
    // engine computes, at rest and ticked.
    const source = readFileSync(join(__dirname, 'Browse.svelte'), 'utf8')
    const rule = /\n {2}\.pick \{([^}]*)\}/.exec(source)
    expect(rule?.[1]).toMatch(/opacity:\s*0;/)
    const shown = /\n {2}([^{}]*)\{\s*opacity:\s*1;\s*\}/.exec(source)
    expect(shown?.[1].split(',').map((sel) => sel.trim())).toEqual([
      '.row:hover .pick',
      '.card:hover .pick',
      '.pick:focus-visible',
      '.pick:checked'
    ])
    // Hidden by opacity and not taken out of the document, so the keyboard still reaches it.
    expect(rule?.[1]).not.toMatch(/display:\s*none|visibility/)
  })

  it('says a song has other versions, and shows them without leaving the grid', async () => {
    // A card cannot expand in place the way a row does, but dropping the
    // alternates would leave someone downloading one of three charts believing
    // it was the only one.
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    const onSelectChart = vi.fn()
    renderBrowse(onSelectChart)
    await listDrawn()
    await showGrid()

    const chip = screen.getByLabelText('2 versions')
    expect(screen.queryAllByText('CharterB')).toHaveLength(0)

    await fireEvent.click(chip)

    expect(screen.queryAllByText('CharterB').length).toBeGreaterThan(0)
    // The chip sits inside the card's clickable area, and the card picks a
    // chart: revealing versions must not replace what the rail is showing.
    expect(onSelectChart).not.toHaveBeenCalled()
    expect(screen.getByLabelText('2 versions').getAttribute('aria-expanded')).toBe('true')
  })

  it('picks the alternate a revealed card stands for', async () => {
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    const onSelectChart = vi.fn()
    renderBrowse(onSelectChart)
    await listDrawn()
    await showGrid()
    await fireEvent.click(screen.getByLabelText('2 versions'))

    await fireEvent.click(screen.getByRole('button', { name: TITLE_ALTERNATE }))

    expect(onSelectChart).toHaveBeenCalledTimes(1)
    expect(onSelectChart.mock.calls[0][0]).toMatchObject({ kind: 'remote', chart: { chartId: 2 } })
  })

  it('selects a chart from a card, as a row does', async () => {
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    renderBrowse()
    await listDrawn()
    await showGrid()

    await fireEvent.click(screen.getByRole('checkbox', { name: SELECTS_PRIMARY }))

    expect(screen.getByText('1 selected')).toBeTruthy()
  })

  it('drops album art that fails to load and does not ask for it again', async () => {
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    const { container } = renderBrowse()
    await listDrawn()
    await showGrid()

    // Art is decorative (alt=""), so it has no accessible name to query by; its
    // presence is still content rather than styling, which is why this reaches
    // for the element directly.
    const img = container.querySelector(`img[src*="${ART_MD5}"]`)
    expect(img).toBeTruthy()

    await fireEvent.error(img as HTMLImageElement)

    // Gone, not merely hidden: a URL that 404'd is re-requested by every
    // remount otherwise, and the card shows a broken image while it waits.
    expect(container.querySelector(`img[src*="${ART_MD5}"]`)).toBeNull()
  })
})

describe('Browse multi-select', () => {
  it('shows the selection bar only once something is selected', async () => {
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    renderBrowse()
    const box = await screen.findByRole('checkbox', { name: SELECTS_PRIMARY })

    // A toolbar for a state that is empty almost all the time is a permanent
    // tax on the list for an occasional action.
    expect(screen.queryByRole('button', { name: 'Clear selection' })).toBeNull()

    await fireEvent.click(box)
    expect(screen.getByText('1 selected')).toBeTruthy()

    await fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }))
    expect(screen.queryByText('1 selected')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Clear selection' })).toBeNull()
  })

  it('unticks a chart that is ticked again', async () => {
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    renderBrowse()
    const box = await screen.findByRole('checkbox', { name: SELECTS_PRIMARY })

    await fireEvent.click(box)
    await fireEvent.click(screen.getByRole('checkbox', { name: SELECTS_PRIMARY }))

    expect(screen.queryByText('1 selected')).toBeNull()
  })

  it('does not pick a chart when its checkbox is ticked', async () => {
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    const onSelectChart = vi.fn()
    renderBrowse(onSelectChart)

    // The checkbox sits inside the row's clickable area. The row stands aside
    // for clicks from `button, input, a, select`, and this is what proves an
    // `<input type="checkbox">` is covered by that rule rather than assuming it.
    await fireEvent.click(await screen.findByRole('checkbox', { name: SELECTS_PRIMARY }))

    expect(onSelectChart).not.toHaveBeenCalled()
    expect(screen.getByText('1 selected')).toBeTruthy()
  })

  it('selects only the primary of a group, never its hidden alternates', async () => {
    // Three charts queued when the user picked one is how a bulk download
    // becomes untrustworthy. A tick means one chart, always.
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    renderBrowse()

    await fireEvent.click(await screen.findByRole('checkbox', { name: SELECTS_PRIMARY }))
    expect(screen.getByText('1 selected')).toBeTruthy()

    // Reveal the alternate: it must have arrived unticked.
    await fireEvent.click(screen.getByLabelText('2 versions'))
    const alt = screen.getByRole('checkbox', { name: SELECTS_ALTERNATE })
    expect((alt as HTMLInputElement).checked).toBe(false)
    expect(screen.getByText('1 selected')).toBeTruthy()
  })

  it('forgets an alternate when the group that showed it is collapsed', async () => {
    // Collapsing takes the alternate's checkbox off the screen; leaving it
    // selected would leave a count nobody can account for.
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    renderBrowse()

    await fireEvent.click(await screen.findByLabelText('2 versions'))
    await fireEvent.click(screen.getByRole('checkbox', { name: SELECTS_PRIMARY }))
    await fireEvent.click(screen.getByRole('checkbox', { name: SELECTS_ALTERNATE }))
    expect(screen.getByText('2 selected')).toBeTruthy()

    await fireEvent.click(screen.getByLabelText('2 versions'))

    // The primary is still on screen, so it keeps its tick.
    expect(screen.getByText('1 selected')).toBeTruthy()
  })
})

describe('Browse bulk download', () => {
  /** Ticks both versions of the group, which needs the group open first. */
  async function selectBoth(): Promise<void> {
    await fireEvent.click(await screen.findByLabelText('2 versions'))
    await fireEvent.click(screen.getByRole('checkbox', { name: SELECTS_PRIMARY }))
    await fireEvent.click(screen.getByRole('checkbox', { name: SELECTS_ALTERNATE }))
  }

  it('queues one download per selected chart', async () => {
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    renderBrowse()
    await selectBoth()

    await fireEvent.click(screen.getByRole('button', { name: 'Download 2' }))

    // Distinct md5s, so this cannot pass by enqueuing one chart twice.
    expect(downloadAdd.mock.calls.map((c) => (c[0] as { md5: string }).md5)).toEqual([
      TWO_VERSIONS[0].md5,
      TWO_VERSIONS[1].md5
    ])
  })

  it('clears the selection once the charts are queued', async () => {
    // The batch has been handed over, and the queue panel is where it lives
    // now. Leaving the ticks up invites a second click that the queue's own
    // md5 dedupe would silently swallow, which reads as a broken button.
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    renderBrowse()
    await selectBoth()

    await fireEvent.click(screen.getByRole('button', { name: 'Download 2' }))

    await waitFor(() => expect(screen.queryByText('2 selected')).toBeNull())
  })

  it('says once, not once per chart, that there is nowhere to put them', async () => {
    // downloadAdd resolves happily with no library folder configured (the
    // rejection is in the download runner), so enqueuing anyway would put two
    // separate failures in the queue saying the same thing.
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    renderBrowse(() => {}, { libraryFolders: [] })
    await selectBoth()

    await fireEvent.click(screen.getByRole('button', { name: 'Download 2' }))

    expect(await screen.findByText(/no library folder/i)).toBeTruthy()
    expect(downloadAdd).not.toHaveBeenCalled()
    // The selection survives, so fixing the setting does not mean picking again.
    expect(screen.getByText('2 selected')).toBeTruthy()
  })

  it('leaves out charts already in the library, and says how many', async () => {
    // Silently re-fetching a chart the user owns wastes their bandwidth;
    // silently dropping it from a batch they picked is worse. Say the number.
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    renderBrowse(() => {}, { inLibrary: (k) => k.charter === 'CharterA' })
    await selectBoth()

    const button = await screen.findByRole('button', { name: 'Download 1' })
    expect(screen.getByText(/1 already in your library/)).toBeTruthy()

    await fireEvent.click(button)

    expect(downloadAdd.mock.calls.map((c) => (c[0] as { md5: string }).md5)).toEqual([
      TWO_VERSIONS[1].md5
    ])
  })

  it('offers nothing to download when every selected chart is already owned', async () => {
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    renderBrowse(() => {}, { inLibrary: true })
    await selectBoth()

    const button = await screen.findByRole('button', { name: 'Nothing to download' })
    expect((button as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(/2 already in your library/)).toBeTruthy()
  })

  it('reports one failure for a batch that could not be queued, and keeps the selection', async () => {
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    downloadAdd.mockRejectedValue(new Error('bridge is down'))
    renderBrowse()
    await selectBoth()

    await fireEvent.click(screen.getByRole('button', { name: 'Download 2' }))

    // Named down to the sentence: "2 of 2" alone also matches the list's own "2 of 2 charts
    // loaded" status line, and a matcher that finds either one is not checking this.
    expect(await screen.findByText(/could not queue 2 of 2/)).toBeTruthy()
    expect(screen.getByText('2 selected')).toBeTruthy()
  })
})

/**
 * Loading as the user reaches the end of the list.
 *
 * Nothing here sees a scroll: jsdom applies no CSS and computes no layout, so the list has no
 * height, no overflow and no scrolling box, and `scrollTop` on it is 0 whatever is assigned to it.
 * What these pin is the wiring either side of the measurement: which of the guards let a page
 * through, and what happens to the one after it.
 *
 * Where the sentinel lands and what a real observer makes of it is measured instead, by
 * `scripts/measure-explore-append.mjs`, which runs the built renderer in an offscreen window at a
 * window size of your choosing. It is how the defect two of these tests are about was found.
 */
describe('Browse loading as the list is scrolled', () => {
  /**
   * Answer every request with the next page: one song in two versions, a different song each
   * time.
   *
   * A different song each time is what makes it the NEXT page. `found` counts songs and so does
   * the end of the data, so a mock that answered with the same songId forever would be a service
   * that never got through its own answer, and the list would page until something stopped it for
   * an unrelated reason. `found` is therefore in songs too: `found: 2` is one more page after the
   * one in hand, `found: 3` is two.
   */
  function servePages(found: number): void {
    let served = 0
    searchCharts.mockImplementation(() => {
      served += 1
      const songId = 42 + served
      return Promise.resolve({
        found,
        out_of: found,
        page: served,
        data: [
          chart(served * 2 - 1, songId, 'CharterA', ART_MD5),
          chart(served * 2, songId, 'CharterB', 'c'.repeat(32))
        ]
      })
    })
  }

  /**
   * The store left with rows on screen and more pages behind them, and Browse rendered over it.
   *
   * Tests that would otherwise append until the end say how far they want it to go, in the songs
   * `found` counts; see `servePages`. retry() is the one path that re-runs a query the
   * module-scoped store has already answered.
   */
  async function renderWithMorePages(found = 2): Promise<HTMLElement> {
    servePages(found)
    browseSearch.retry()
    await new Promise((r) => setTimeout(r, 350))
    const { container } = renderBrowse()
    await screen.findByRole('button', { name: 'Load more' })
    return container.querySelector('.table') as HTMLElement
  }

  /**
   * jsdom's `scrollTop` setter does nothing without a scrolling box, so the offset a scroll event
   * reports has to be defined onto the element directly.
   */
  function scrollTo(table: HTMLElement, top: number): Promise<boolean> {
    Object.defineProperty(table, 'scrollTop', { value: top, writable: true, configurable: true })
    return fireEvent.scroll(table)
  }

  it('fetches the next page when the end of the list comes into view', async () => {
    const table = await renderWithMorePages()
    expect(searchCharts).toHaveBeenCalledTimes(1)

    await scrollTo(table, 120)
    sentinelInView()
    await waitFor(() => expect(searchCharts).toHaveBeenCalledTimes(2))

    // The page after the one in hand, asked for once. The mock holds no page 3, so what this pins
    // is which page a scroll to the end asks for, not where appending stops; that is the next
    // test but one.
    const params = searchCharts.mock.calls[1][0] as { page: number }
    expect(params.page).toBe(2)
    await new Promise((r) => setTimeout(r, 50))
    expect(searchCharts).toHaveBeenCalledTimes(2)
  })

  it('fetches with no scroll gesture at all when the first page does not fill the list', async () => {
    // The defect this replaces: auto-append waited for a scroll event before it would fetch, and
    // a first page that leaves the end of the list on screen gives the user nothing to scroll.
    // Measured in the desktop app at 1920x1080: the first 25 charts are 889px of grid in a box
    // 889px tall, so the list could not be scrolled, no scroll event was ever fired, and Explore
    // stopped at one page with the button as the only way on. At 1280x800 the same page overflows
    // and it worked, which is how it shipped.
    await renderWithMorePages()
    expect(searchCharts).toHaveBeenCalledTimes(1)

    sentinelInView()

    await waitFor(() => expect(searchCharts).toHaveBeenCalledTimes(2))
  })

  it('keeps filling while the end of the list is still on screen', async () => {
    // An observer speaks when its target crosses the edge of the root, and a page that lands with
    // the sentinel still in view crosses nothing. Without asking it again, one page would land and
    // the list would sit there with its end on screen and, on a window too tall for one page,
    // still nothing to scroll.
    await renderWithMorePages(3)
    expect(searchCharts).toHaveBeenCalledTimes(1)

    sentinelInView()

    // Two pages, unasked and one after the other, and then it stops: all three songs `found`
    // counted are on screen, so `hasMore` goes false. Every guard still applies to each of them.
    await waitFor(() => expect(searchCharts).toHaveBeenCalledTimes(3))
    expect(searchCharts.mock.calls.map((c) => (c[0] as { page: number }).page)).toEqual([1, 2, 3])
    await new Promise((r) => setTimeout(r, 50))
    expect(searchCharts).toHaveBeenCalledTimes(3)
  })

  it('does not treat the restored scroll offset as the user reaching the bottom', async () => {
    // The restore writes scrollTop, and the browser answers with a scroll event of its own. That
    // one is not a gesture and must not arm anything.
    servePages(2)
    browseSearch.retry()
    await new Promise((r) => setTimeout(r, 350))
    browseSearch.saveScroll(420)

    const { container } = renderBrowse()
    await screen.findByRole('button', { name: 'Load more' })
    const table = container.querySelector('.table') as HTMLElement
    expect(searchCharts).toHaveBeenCalledTimes(1)

    await scrollTo(table, 420)
    sentinelInView()
    await new Promise((r) => setTimeout(r, 50))
    expect(searchCharts).toHaveBeenCalledTimes(1)

    // A scroll to anywhere else is the user's, and the page they have reached is then fetched.
    await scrollTo(table, 560)
    await waitFor(() => expect(searchCharts).toHaveBeenCalledTimes(2))
  })

  it('leaves a button at the end of the list, so reaching more needs no scroll gesture', async () => {
    // The whole point of keeping a real button rather than an empty sentinel div: a keyboard or
    // screen-reader user never fires an intersection, and tabbing to this and pressing it is how
    // they reach the same rows.
    // Two pages behind the rows in hand, so the button is still there after the one this presses.
    const table = await renderWithMorePages(3)
    const button = screen.getByRole('button', { name: 'Load more' })
    expect(button.tagName).toBe('BUTTON')

    await fireEvent.click(button)

    await waitFor(() => expect(searchCharts).toHaveBeenCalledTimes(2))
    // Never disabled: disabling the control that has focus throws focus back to the document and
    // loses a keyboard user their place in the list every time a page lands.
    expect(
      (screen.getByRole('button', { name: /Load more|Loading more/ }) as HTMLButtonElement).disabled
    ).toBe(false)
    expect(table).toBeTruthy()
  })

  it('says how much of the answer is loaded, where a screen reader will hear it', async () => {
    await renderWithMorePages(50)
    const status = screen.getByRole('status')
    expect(status.textContent).toMatch(/2 of 50 charts loaded/)
  })

  it('asks for nothing more once a failed page has left the error card up', async () => {
    // Re-asking on every re-evaluation is how a rate-limited client stays rate-limited. Retry is
    // the deliberate way back, and it is already on the error card.
    const table = await renderWithMorePages()
    searchCharts.mockRejectedValueOnce(new Error('Search failed: 429'))

    await scrollTo(table, 120)
    sentinelInView()
    await screen.findByRole('alert')
    const spent = searchCharts.mock.calls.length

    sentinelInView(false)
    sentinelInView(true)
    await new Promise((r) => setTimeout(r, 50))
    expect(searchCharts).toHaveBeenCalledTimes(spent)
  })
})

describe('Browse advanced search', () => {
  let mounted: ReturnType<typeof render> | null = null

  /** Opens the panel the way a user does: Filter, then the last entry of its menu. */
  async function openPanel(): Promise<void> {
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    mounted = renderBrowse()
    await screen.findByRole('button', { name: 'Filter' })
    await addFilter('Advanced search')
  }

  /** The panel is the only thing on this view with a box labelled Name, so that is its tell. */
  const panelOpen = (): boolean => screen.queryByLabelText('Name') !== null

  /** What leaving this view does to it: destroys it, then builds it again on the way back. */
  function remount(): void {
    mounted?.unmount()
    mounted = renderBrowse()
  }

  it('keeps the panel shut until it is asked for', async () => {
    // Thirty controls is not what most people came for. The filter row is.
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    renderBrowse()

    await screen.findByRole('button', { name: 'Filter' })
    expect(panelOpen()).toBe(false)
    await openFilterMenu()
    expect(menuEntry('Advanced search').getAttribute('aria-expanded')).toBe('false')
  })

  it('draws no search box of its own, because the one in the title bar is the search', async () => {
    // It used to draw one, named the same as the title bar's and bound to the same store, a
    // centimetre under it. The path a term takes is now one: the title bar writes `globalQuery`
    // and this view hands it to the store, which is what the tests below drive.
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    renderBrowse()
    await screen.findByRole('button', { name: 'Filter' })

    expect(screen.queryByRole('textbox', { name: 'Search charts' })).toBeNull()
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
  })

  it('opens from the Filter menu and offers a field per thing the endpoint takes', async () => {
    await openPanel()

    expect(panelOpen()).toBe(true)
    // The menu shut behind the press, and its entry now offers the way back.
    expect(screen.queryByRole('group', { name: 'Add a filter' })).toBeNull()
    await openFilterMenu()
    expect(menuEntry('Hide advanced search').getAttribute('aria-expanded')).toBe('true')
    await openFilterMenu()
    for (const label of ['Name', 'Artist', 'Album', 'Genre', 'Year', 'Charter']) {
      expect(screen.getByLabelText(label)).toBeTruthy()
    }
    expect(screen.getByLabelText('Match Name exactly')).toBeTruthy()
    expect(screen.getByLabelText('Exclude charts matching Name')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Modchart' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Search' })).toBeTruthy()
  })

  it('still holds every field the endpoint takes, now that the row above asks for six', async () => {
    // The Filter menu names six fields. Everything else the advanced search can ask is only
    // here: exact and exclude on all six text fields, both notes per second ranges, the eleven
    // chart features, the two hashes and the date. Counted off the lists the request is built
    // from, so a field added to the API module without a control here fails this.
    await openPanel()
    for (const field of ADVANCED_TEXT_FIELDS) {
      expect(screen.getByLabelText(`Match ${field.label} exactly`)).toBeTruthy()
      expect(screen.getByLabelText(`Exclude charts matching ${field.label}`)).toBeTruthy()
    }
    for (const range of ADVANCED_RANGES) {
      // Intensity is off until an instrument is chosen, and its name says so.
      const name = `${range.label.toLowerCase()}${range.unit ? `, in ${range.unit}` : ''}`
      expect(screen.getByLabelText(new RegExp(`^Lowest ${name}`))).toBeTruthy()
      expect(screen.getByLabelText(new RegExp(`^Highest ${name}`))).toBeTruthy()
    }
    for (const flag of ADVANCED_FLAGS) {
      expect(screen.getByRole('button', { name: flag.label })).toBeTruthy()
    }
    for (const single of ADVANCED_SINGLES) {
      expect(screen.getByLabelText(single.label)).toBeTruthy()
    }
  })

  it('has a way out of its own, which changes no results and keeps what was typed', async () => {
    // Three things open it: the Filter menu, a chip for a field only this form can edit, and a
    // tag on a chart page. A form with three ways in needs a way out that is not one of them.
    await openPanel()
    await fireEvent.input(screen.getByLabelText('Charter'), { target: { value: 'half typed' } })
    const spent = searchCharts.mock.calls.length

    await fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    expect(panelOpen()).toBe(false)
    expect(searchCharts).toHaveBeenCalledTimes(spent)
    expect(get(browseSearch.advancedDraft).text.charter.value).toBe('half typed')
  })

  it('names the unit on the length range, which is the minutes the API counts', async () => {
    await openPanel()
    expect(screen.getByLabelText('Lowest length, in min')).toBeTruthy()
    expect(screen.getByLabelText('Highest length, in min')).toBeTruthy()
  })

  it('changes nothing until Search is pressed', async () => {
    // Thirty controls searching on change is thirty requests against 50 a minute, and a
    // half-filled form is rarely a question anyone means.
    await openPanel()
    const spent = searchCharts.mock.calls.length

    await fireEvent.input(screen.getByLabelText('Name'), { target: { value: 'bloom' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Modchart' }))

    expect(searchCharts).toHaveBeenCalledTimes(spent)
    // And nothing is drawn as a filter in force: the row above shows what was asked, and this
    // has only been typed.
    expect(screen.queryByRole('button', { name: /^Remove the / })).toBeNull()

    await fireEvent.click(screen.getByRole('button', { name: 'Search' }))

    await waitFor(() => expect(searchCharts).toHaveBeenCalledTimes(spent + 1))
    const params = searchCharts.mock.calls.at(-1)?.[0] as { advanced: AdvancedQuery }
    expect(params.advanced.flags.modchart).toBe(true)
    expect(params.advanced.text.name.value).toBe('bloom')
  })

  it('says with the panel shut which filters are on, and puts the way out on each', async () => {
    // The panel is shut most of the time, and a list narrowed by filters nobody can see is a list
    // that looks wrong. It used to be a count on the Advanced button, which said one filter was
    // on without saying one of what.
    await openPanel()
    await fireEvent.click(screen.getByRole('button', { name: 'Modchart' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    await screen.findByRole('button', { name: 'Has modchart' })

    await fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(panelOpen()).toBe(false)
    // Still there with the panel shut, and its own x is in reach of it.
    expect(filterChip('Has modchart')).toBeTruthy()

    await fireEvent.click(removeFilter('Modchart'))

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Has modchart' })).toBeNull())
    expect(get(browseSearch.advancedCount)).toBe(0)
    const params = searchCharts.mock.calls.at(-1)?.[0] as { advanced: AdvancedQuery }
    expect(params.advanced.flags.modchart).toBe(false)
  })

  it('opens the panel from a chip for a field only the panel can edit', async () => {
    // A feature flag has nothing to edit and the hashes and the date are the panel's, so their
    // chips have no editor to hang off them. Pressing one goes to the form that holds the field.
    await openPanel()
    await fireEvent.click(screen.getByRole('button', { name: 'Modchart' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    await screen.findByRole('button', { name: 'Has modchart' })
    await fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(panelOpen()).toBe(false)

    await fireEvent.click(filterChip('Has modchart'))

    expect(panelOpen()).toBe(true)
  })

  /**
   * A term and the advanced filters cannot both narrow one query, because `/search/advanced`
   * ignores the term outright. Typing drops the filters, so the search field does what it looks
   * like it does, and what that owes the user is the note these tests are about.
   *
   * The field is the title bar's, which this component does not draw, so a term arrives here
   * the way it arrives in the app: through `globalQuery`. `App.svelte.test.ts` types into the
   * field itself and checks it against the same store.
   *
   * jsdom applies no CSS, so nothing here says where the note sits. It pins what it says, what
   * it offers, and that the form behind it survives.
   */
  describe('a plain term against applied filters', () => {
    // Typing leaves `globalQuery` set, and it is module-scoped the way the store is: a term left
    // behind is what the next test's first paint reads, and the empty-state test below branches
    // on whether there is a term at all. `setQuery` goes with it so `lastRan` cannot leave the
    // next mount asking a question this one already answered, and the wait is the store's 300ms
    // debounce, so the run that reset arms lands here rather than in another test's call count.
    afterEach(async () => {
      if (get(globalQuery) === '') return
      globalQuery.set('')
      browseSearch.setQuery('')
      await new Promise((r) => setTimeout(r, 400))
    })

    /** Applies one filter from the open panel and waits for the row above to say so. */
    async function applyModchart(): Promise<void> {
      await fireEvent.click(screen.getByRole('button', { name: 'Modchart' }))
      await fireEvent.click(screen.getByRole('button', { name: 'Search' }))
      await screen.findByRole('button', { name: 'Has modchart' })
    }

    /** What typing in the title bar's field does, as far as this view can tell. */
    const typeTerm = (term: string): void => globalQuery.set(term)
    const noChips = async (): Promise<void> => {
      await waitFor(
        () => expect(screen.queryByRole('button', { name: /^Remove the / })).toBeNull(),
        {
          timeout: 2000
        }
      )
    }

    const lastParams = (): { search: string; advanced: AdvancedQuery } =>
      searchCharts.mock.calls.at(-1)?.[0] as { search: string; advanced: AdvancedQuery }

    it('says nothing while filters are applied and no term has been typed', async () => {
      await openPanel()
      await applyModchart()

      // Nothing has been dropped yet, so there is nothing to explain.
      expect(screen.queryByText(/Searching cleared/)).toBeNull()
    })

    it('drops the applied filters and runs the term that was typed', async () => {
      await openPanel()
      await applyModchart()

      typeTerm('everlong')

      await waitFor(() => expect(lastParams().search).toBe('everlong'), { timeout: 2000 })
      expect(lastParams().advanced.flags.modchart).toBe(false)
      expect(get(browseSearch.advancedCount)).toBe(0)
      // The chip goes with the filter it stood for.
      await noChips()
    })

    it('says how many it dropped, rather than letting the count fall silently to zero', async () => {
      await openPanel()
      await applyModchart()

      typeTerm('ramble on')

      expect(await screen.findByText(/Searching cleared 1 advanced filter\./)).toBeTruthy()
    })

    it('keeps the panel holding every field, across the unmount leaving the view causes', async () => {
      // The whole rule rests on this. Clearing what was APPLIED while leaving the DRAFT alone is
      // what makes an accidental keystroke in the title bar recoverable instead of expensive.
      await openPanel()
      await fireEvent.input(screen.getByLabelText('Charter'), { target: { value: 'Harmonix' } })
      await fireEvent.click(screen.getByRole('button', { name: 'Search' }))
      await screen.findByRole('button', { name: 'Charter: Harmonix' })

      typeTerm('yyz')
      await noChips()

      remount()

      // Not the panel's own component state: this one was destroyed and built again, so the value
      // came back from the store's draft.
      expect(((await screen.findByLabelText('Charter')) as HTMLInputElement).value).toBe('Harmonix')

      await fireEvent.click(screen.getByRole('button', { name: 'Search' }))

      await screen.findByRole('button', { name: 'Charter: Harmonix' })
      expect(lastParams().advanced.text.charter.value).toBe('Harmonix')
      // The other half of the rule: the endpoint about to answer ignores the term, so the title
      // bar's field is emptied rather than left showing a word that had no part in the results.
      expect(get(globalQuery)).toBe('')
    })

    it('offers the filters back from the note itself', async () => {
      await openPanel()
      await applyModchart()

      typeTerm('black dog')
      await screen.findByText(/Searching cleared 1 advanced filter\./)

      await fireEvent.click(screen.getByRole('button', { name: 'Restore filters' }))

      await screen.findByRole('button', { name: 'Has modchart' })
      expect(lastParams().advanced.flags.modchart).toBe(true)
      // Put back, so there is no longer anything to report.
      expect(screen.queryByText(/Searching cleared/)).toBeNull()
    })

    it('can be dismissed without putting the filters back', async () => {
      await openPanel()
      await applyModchart()

      typeTerm('kashmir')
      await screen.findByText(/Searching cleared 1 advanced filter\./)

      await fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))

      await waitFor(() => expect(screen.queryByText(/Searching cleared/)).toBeNull())
      expect(get(browseSearch.advancedCount)).toBe(0)
      expect(screen.queryByRole('button', { name: /^Remove the / })).toBeNull()
    })
  })

  it('empties the open panel when the filters are cleared from outside it', async () => {
    // Clear all sits in the filter row, which is on screen while the panel is open, and it goes
    // straight to the store. The panel binds its boxes to a copy of the draft that the store
    // cannot reach, so the boxes went on showing an artist and an album that nothing was
    // filtering by, and the next keystroke in any box wrote all of them back and re-armed the
    // offer to restore them.
    await openPanel()
    await fireEvent.input(screen.getByLabelText('Artist'), { target: { value: 'Metallica' } })
    await fireEvent.input(screen.getByLabelText('Album'), {
      target: { value: 'Ride the Lightning' }
    })
    await fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    await screen.findByRole('button', { name: 'Artist: Metallica' })
    expect(filterChip('Album: Ride the Lightning')).toBeTruthy()

    // The one in the filter row, not the button inside the panel, which is called Clear filters:
    // the one this is about is the one the panel cannot see coming.
    await fireEvent.click(screen.getByRole('button', { name: 'Clear all' }))

    await waitFor(() =>
      expect((screen.getByLabelText('Artist') as HTMLInputElement).value).toBe('')
    )
    expect((screen.getByLabelText('Album') as HTMLInputElement).value).toBe('')

    // And a keystroke anywhere in the panel does not put the other two back.
    await fireEvent.input(screen.getByLabelText('Genre'), { target: { value: 'Thrash' } })

    expect(get(browseSearch.advancedDraftCount)).toBe(1)
    expect(get(browseSearch.advancedDraft).text.artist.value).toBe('')
    expect(get(browseSearch.advancedDraft).text.album.value).toBe('')
  })

  it('keeps a form that was filled in but never searched across an unmount', async () => {
    // App renders Detail instead of Browse, so visiting a chart destroys this component and the
    // panel with it. Ten fields typed and lost is worse than a search nobody ran.
    await openPanel()
    await fireEvent.input(screen.getByLabelText('Charter'), { target: { value: 'half typed' } })

    remount()

    // The panel is still open, because that is state too, and the boxes still hold what was typed.
    expect(((await screen.findByLabelText('Charter')) as HTMLInputElement).value).toBe('half typed')
    expect(panelOpen()).toBe(true)
  })

  it('keeps the applied filters across the same unmount', async () => {
    await openPanel()
    await fireEvent.click(screen.getByRole('button', { name: 'Modchart' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    await screen.findByRole('button', { name: 'Has modchart' })
    const spent = searchCharts.mock.calls.length

    remount()

    // The rows on screen were fetched with these, so the row has to still say so, and the
    // remount must not spend a request re-asking a question the store has already answered.
    expect(await screen.findByRole('button', { name: 'Has modchart' })).toBeTruthy()
    await new Promise((r) => setTimeout(r, 50))
    expect(searchCharts).toHaveBeenCalledTimes(spent)
  })

  it('blames the filters for an empty answer, not the service', async () => {
    // The term is cleared when a chart Detail's tag chip applies a filter, and with no term and
    // no instrument or difficulty set, the branch below this one used to answer "Chorus Encore
    // returned no charts at all. It may be having trouble." A charter or an album read off an
    // installed chart need not exist on Chorus at all, so that is a working service saying no.
    await openPanel()
    await fireEvent.input(screen.getByLabelText('Charter'), { target: { value: 'NobodyAtAll' } })
    searchCharts.mockResolvedValue({ found: 0, out_of: 0, page: 1, data: [] })

    await fireEvent.click(screen.getByRole('button', { name: 'Search' }))

    expect(await screen.findByText(/match those advanced filters/)).toBeTruthy()
    expect(screen.queryByText(/It may be having trouble/)).toBeNull()
    // Retry belongs to the branch that blames the service, and re-asking a question the service
    // already answered is not the way out of this one.
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })
})

/**
 * Chorus carries a charter's styling verbatim, so Explore's rows get the same markup the
 * catalog does. Text assertions throughout; jsdom applies no CSS, and nothing here is about how
 * a row looks.
 */
describe('Explore names written in Clone Hero markup', () => {
  const MARKED: ChartData[] = [
    {
      ...chart(9, null, EIGHT_TAG_CHARTER),
      name: '<color=#8200f3>Everlong</color>',
      artist: '<b>Foo Fighters</b>',
      album: '<i>The Colour and the Shape</i>'
    }
  ]

  // `browseSearch` is module-scoped and answers a question it has already answered from memory,
  // so these rows only reach the screen behind a term nothing else in this file uses. Cleared
  // after, with the store's 300ms debounce waited out, so the run this arms lands here.
  async function renderMarked(mode: 'list' | 'grid' = 'list'): Promise<void> {
    searchCharts.mockResolvedValue({ found: 1, out_of: 1, page: 1, data: MARKED })
    // Set here rather than left to the afterEach that pins it or to the store's own default,
    // so this block asks for the layout it is about to look for whatever either of those is.
    browseSearch.setMode(mode)
    browseSearch.setQuery('marked-up-charter')
    renderBrowse()
    await screen.findByText('Everlong')
  }

  afterEach(async () => {
    browseSearch.setMode('list')
    browseSearch.setQuery('')
    await new Promise((r) => setTimeout(r, 400))
  })

  it('draws title, artist, album and charter as text in the list', async () => {
    await renderMarked('list')
    const row = document.querySelector('.row')
    // The year joined this line with the redesigned row. It is the same rule as the two before
    // it: what the chart says, stripped of Clone Hero's colour markup, with the separator of an
    // empty field dropped rather than left behind.
    expect(row?.querySelector('.artist')?.textContent?.trim()).toBe(
      'Foo Fighters · The Colour and the Shape · 1997'
    )
    expect(row?.querySelector('.charter')?.textContent?.trim()).toBe(EIGHT_TAG_CHARTER_TEXT)
  })

  it('draws them as text in the grid too, which is a separate block of markup', async () => {
    await renderMarked('grid')
    const card = document.querySelector('.card')
    expect(card?.querySelector('.c-artist')?.textContent?.trim()).toBe('Foo Fighters')
    expect(card?.querySelector('.c-charter')?.textContent?.trim()).toBe(EIGHT_TAG_CHARTER_TEXT)
  })

  it('gives the title button an accessible name that matches what is drawn', async () => {
    // The point of stripping this one: a screen reader announcing a colour tag while the eye
    // reads a charter is the two disagreeing about the same chart.
    await renderMarked()
    expect(
      screen.getByRole('button', {
        name: `Everlong by Foo Fighters, charted by ${EIGHT_TAG_CHARTER_TEXT}`
      })
    ).toBeTruthy()
  })

  it('asks the catalog about the raw name, because that is what the catalog stores', async () => {
    // The IN LIBRARY badge is a metadata match against rows written from song.ini. Strip this
    // side of the comparison and a chart the user owns stops being recognised.
    const keys: MetaKey[] = []
    searchCharts.mockResolvedValue({ found: 1, out_of: 1, page: 1, data: MARKED })
    browseSearch.setQuery('marked-up-charter')
    browseSearch.setMode('list')
    settings.set({ ...defaultSettings(), libraryFolders: [{ path: '/music', isDefault: true }] })
    vi.stubGlobal('IntersectionObserver', StubIntersectionObserver)
    vi.stubGlobal('encore', {
      existsByMeta: (batch: MetaKey[]): Promise<boolean[]> => {
        keys.push(...batch)
        return Promise.resolve(batch.map(() => false))
      },
      downloadAdd
    })
    render(Browse, { onSelectChart: () => {} })
    await screen.findByText('Everlong')

    await waitFor(() => {
      if (keys.length === 0) throw new Error('no metadata lookup yet')
    })
    expect(keys[0]).toEqual({
      name: '<color=#8200f3>Everlong</color>',
      artist: '<b>Foo Fighters</b>',
      charter: EIGHT_TAG_CHARTER
    })
  })
})

/**
 * What the redesigned row says about a chart, and what it refuses to say.
 *
 * All of it comes out of the search response: Chorus runs scan-chart over every chart it
 * ingests and hands back the issue arrays, the note data and thirteen difficulty ratings with
 * each result, so none of this costs a request. jsdom applies no CSS, so these assert what is
 * in the row and what it is called, never how it looks; `scripts/measure-explore-row.mjs`
 * carries the look.
 */
describe('Explore result rows', () => {
  const RICH: ChartData[] = [
    {
      ...chart(31, null, 'CharterRich'),
      name: 'Rich Row',
      hasVideoBackground: true,
      modchart: true,
      diff_guitar: 4,
      diff_bass: 0,
      diff_drums: -1,
      folderIssues: [{ folderIssue: 'noAudio', description: 'This chart has no audio file.' }],
      notesData: {
        instruments: ['guitar', 'bass'],
        has2xKick: true,
        hasLyrics: true,
        hasOpenNotes: true,
        hasTapNotes: true,
        hasSoloSections: true
      }
    }
  ]

  const PLAIN: ChartData[] = [
    {
      ...chart(32, null, 'CharterPlain'),
      name: 'Plain Row',
      diff_guitar: 2,
      notesData: { instruments: ['guitar'], hasLyrics: true, hasOpenNotes: true }
    }
  ]

  // Same trick the markup block above uses: `browseSearch` is module-scoped and answers from
  // memory, so a block's rows only reach the screen behind a term nothing else here asks for.
  async function renderRows(data: ChartData[], term: string, inLibrary = false): Promise<void> {
    searchCharts.mockResolvedValue({ found: data.length, out_of: data.length, page: 1, data })
    browseSearch.setMode('list')
    browseSearch.setQuery(term)
    renderBrowse(() => {}, { inLibrary })
    await screen.findByText(data[0].name)
  }

  afterEach(async () => {
    browseSearch.setQuery('')
    await new Promise((r) => setTimeout(r, 400))
  })

  it('draws the three badges it kept and none of the ones it dropped', async () => {
    await renderRows(RICH, 'rich-row')
    expect(screen.getByText('VIDEO')).toBeTruthy()
    expect(screen.getByText('2X KICK')).toBeTruthy()
    expect(screen.getByText('MODCHART')).toBeTruthy()
    // hasLyrics, hasOpenNotes, hasTapNotes and hasSoloSections are all true on this fixture and
    // all deliberately undrawn: each is set on roughly half of Chorus, so a badge for it marks
    // half the list and separates nothing. They are the reason the set is three and not seven.
    for (const dropped of ['LYRICS', 'OPEN', 'TAP', 'SOLO']) {
      expect(screen.queryByText(dropped)).toBeNull()
    }
  })

  it('draws a chip for each part the chart has, and nothing for one it lacks', async () => {
    await renderRows(RICH, 'rich-row')
    // diff_guitar 4 with guitar in the note data.
    expect(screen.getByLabelText('Guitar: difficulty 4 of 6').textContent?.trim()).toBe('G 4')
    // diff_bass 0 with bass in the note data: charted, and rated at the bottom of the scale.
    // The row must not turn this into "no bass", which is the whole reason for the component.
    expect(screen.getByLabelText('Bass: difficulty 0 of 6').textContent?.trim()).toBe('B 0')
    // diff_drums -1 and no drums in the note data. It used to draw a letter and a dash here,
    // and so did keys and vocals: three placeholders beside two readings.
    expect(screen.queryByLabelText(/^Drums:/)).toBeNull()
    expect(document.querySelectorAll('.row .parts .part')).toHaveLength(2)
  })

  it('marks a chart Chorus found a real problem in, before anything is downloaded', async () => {
    await renderRows(RICH, 'rich-row')
    const mark = document.querySelector('.row .health')
    expect(mark?.getAttribute('title')).toContain('No audio')
    // The mark says what it is in words. It was a bare 8px disc, which said that something was
    // being claimed about the row and left the reader to hover to find out what.
    expect(mark?.textContent?.trim()).toBe('1 problem')
    expect(mark?.getAttribute('role')).toBe('img')
    expect(mark?.getAttribute('aria-label')).toBe(mark?.getAttribute('title'))
  })

  it('draws no mark for charting notes, on a chart that plays', async () => {
    const NOTED: ChartData[] = [
      {
        ...chart(33, null, 'CharterNoted'),
        name: 'Noted Row',
        notesData: {
          instruments: ['guitar'],
          chartIssues: [
            {
              noteIssue: 'babySustain',
              description: 'a',
              instrument: 'guitar',
              difficulty: 'expert'
            },
            {
              noteIssue: 'babySustain',
              description: 'b',
              instrument: 'guitar',
              difficulty: 'expert'
            }
          ]
        }
      }
    ]
    await renderRows(NOTED, 'noted-row')
    expect(document.querySelector('.row .health')).toBeNull()
  })

  it('draws no health mark at all on a chart with nothing wrong', async () => {
    // A mark on a clean chart would be a mark that means nothing, and the rows that do carry one
    // would stop standing out. How many charts are clean depends on the page; Browse.svelte has
    // the two readings.
    await renderRows(PLAIN, 'plain-row')
    expect(document.querySelector('.row .health')).toBeNull()
  })

  it('queues one chart from its own row, through the same call the selection uses', async () => {
    await renderRows(PLAIN, 'plain-row')
    await fireEvent.click(screen.getByRole('button', { name: /^Download .*CharterPlain/ }))
    expect(downloadAdd.mock.calls.map((c) => (c[0] as { md5: string }).md5)).toEqual([PLAIN[0].md5])
    // The button is spent: the queue is where this chart lives now, and a second press would
    // be answered by the manager's md5 dedupe with nothing to show for it.
    expect(await screen.findByText('Queued')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Download / })).toBeNull()
  })

  it('offers no download for a chart already in the library, and says so instead', async () => {
    await renderRows(PLAIN, 'plain-row', true)
    expect(await screen.findByText('In library')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Download / })).toBeNull()
  })

  it('draws exactly one action on a row, and it is the true one', async () => {
    // Download for a chart that is not installed, a statement for one that is, and never both.
    // An Update state for a newer version is not drawn: nothing in the answer says there is one.
    await renderRows(PLAIN, 'plain-row')
    const act = (): HTMLElement => document.querySelector('.row .act') as HTMLElement
    expect(act().children).toHaveLength(1)
    expect(act().textContent?.trim()).toBe('Download')
    expect(screen.queryByText('Update')).toBeNull()
  })

  it('answers the missing library folder once, rather than queueing a doomed download', async () => {
    searchCharts.mockResolvedValue({ found: 1, out_of: 1, page: 1, data: PLAIN })
    browseSearch.setMode('list')
    browseSearch.setQuery('plain-row')
    renderBrowse(() => {}, { libraryFolders: [] })
    await screen.findByText('Plain Row')

    await fireEvent.click(screen.getByRole('button', { name: /^Download .*CharterPlain/ }))

    expect(downloadAdd).not.toHaveBeenCalled()
    expect(screen.getByText(/No library folder yet/)).toBeTruthy()
  })
})

/**
 * The filter header: three controls that narrow, and one that orders.
 *
 * jsdom applies no CSS and computes no layout, so nothing here says where any of this sits, how
 * wide it is, or whether the row wraps before it clips. That is what `scripts/measure-explore-
 * header.mjs` is for. These pin what each control offers, what it sends, and the one rule that
 * ties two of them together.
 */
describe('Explore filter header', () => {
  const show = async (): Promise<void> => {
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    renderBrowse()
    await screen.findByRole('group', { name: 'Filter by instrument' })
  }

  const pick = async (label: string, value: string): Promise<void> => {
    await fireEvent.change(screen.getByLabelText(label), { target: { value } })
  }

  /** One segment of the instrument control, by the word it draws. */
  const instrument = async (name: string): Promise<void> => {
    await fireEvent.click(within(instrumentSegments()).getByRole('button', { name }))
  }

  /** Filter, Intensity, both ends, Apply: the band as one act, which is one request. */
  const band = async (low: string, high: string, of = 'Guitar'): Promise<void> => {
    await addFilter('Intensity')
    await pick(`Lowest intensity for ${of}`, low)
    await pick(`Highest intensity for ${of}`, high)
    await fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
  }

  const lastParams = (): {
    instrument: string | null
    difficulty: string | null
    sort: { type: string; direction: string } | null
    advanced: AdvancedQuery
  } =>
    searchCharts.mock.calls.at(-1)?.[0] as {
      instrument: string | null
      difficulty: string | null
      sort: { type: string; direction: string } | null
      advanced: AdvancedQuery
    }

  it('offers the ten instruments the endpoint takes, and not vocals', async () => {
    // Vocals is the one the approved drawing has and the endpoint refuses: sending it answers 400
    // and names the ten back (measured 2026-09-15). A chart's vocals still show on its row; it
    // is not something a chart can be filtered to.
    await show()
    const group = instrumentSegments()
    const segments = within(group)
      .getAllByRole('button')
      .map((el) => el.textContent?.trim())
    // Four as segments, and Any ahead of them.
    expect(segments).toEqual(['Any', 'Guitar', 'Bass', 'Drums', 'Keys'])
    // The other six in a list that is the last segment of the same group.
    const more = within(group).getByLabelText('More instruments')
    const listed = [...more.querySelectorAll('option')].filter((o) => !o.hidden).map((o) => o.value)
    expect(listed).toEqual([
      'rhythm',
      'guitarcoop',
      'guitarghl',
      'bassghl',
      'rhythmghl',
      'guitarcoopghl'
    ])
    // Ten in all, which is every instrument the API module lists, and vocals is not one of them.
    expect(segments.length - 1 + listed.length).toBe(
      INSTRUMENTS.filter((opt) => opt.value !== null).length
    )
    expect(within(group).queryByText('Vocals')).toBeNull()
    expect(listed).not.toContain('vocals')
  })

  it('asks for the instrument a segment names, and lights that segment alone', async () => {
    await show()
    expect(lit(instrumentSegments())).toEqual(['Any instrument'])

    await instrument('Bass')
    await waitFor(() => expect(lastParams().instrument).toBe('bass'))
    expect(lit(instrumentSegments())).toEqual(['Bass'])

    await instrument('Any instrument')
    await waitFor(() => expect(lastParams().instrument).toBeNull())
    expect(lit(instrumentSegments())).toEqual(['Any instrument'])
  })

  it('lights the chosen segment in the colour of its instrument', async () => {
    // jsdom applies no stylesheet, so the colour itself is not visible here. What is: the handle
    // the stylesheet reads, pointing at the token `instrumentColorVar` names for that part.
    await show()
    const guitar = within(instrumentSegments()).getByRole('button', { name: 'Guitar' })
    expect(guitar.getAttribute('style')).toBe('--pip: var(--inst-guitar);')
    expect(
      within(instrumentSegments()).getByRole('button', { name: 'Drums' }).getAttribute('style')
    ).toBe('--pip: var(--inst-drums);')
    const source = readFileSync(join(__dirname, 'Browse.svelte'), 'utf8')
    expect(source).toMatch(
      /\.seg-btn\.inst\[aria-pressed='true'\],\s*\.seg-btn\.inst\.lit \{\s*color: var\(--pip, var\(--text-1\)\);/
    )
  })

  it('asks for one of the six under More, and lights that control instead', async () => {
    await show()
    const more = (): HTMLSelectElement =>
      within(instrumentSegments()).getByLabelText('More instruments') as HTMLSelectElement
    expect(more().value).toBe('')
    expect(more().classList.contains('lit')).toBe(false)

    await pick('More instruments', 'bassghl')

    await waitFor(() => expect(lastParams().instrument).toBe('bassghl'))
    expect(more().value).toBe('bassghl')
    expect(more().classList.contains('lit')).toBe(true)
    // A six-fret bass is a bass, in the colour as on a row.
    expect(more().getAttribute('style')).toBe('--pip: var(--inst-bass);')
    expect(lit(instrumentSegments())).toEqual([])

    // A segment takes the choice back, and More goes back to reading More.
    await instrument('Keys')
    await waitFor(() => expect(lastParams().instrument).toBe('keys'))
    expect(more().value).toBe('')
    expect(more().classList.contains('lit')).toBe(false)
  })

  it('spends no request on a press of the segment that is already lit', async () => {
    // A select only fires when its value changes, which is what this control was. A button fires
    // on every press, and each one that reached the store was a request for the rows on screen.
    await show()
    await instrument('Guitar')
    await waitFor(() => expect(lastParams().instrument).toBe('guitar'))
    await fireEvent.click(within(difficultySegments()).getByRole('button', { name: 'Hard' }))
    await waitFor(() => expect(lastParams().difficulty).toBe('hard'))
    const spent = searchCharts.mock.calls.length

    await instrument('Guitar')
    await fireEvent.click(within(difficultySegments()).getByRole('button', { name: 'Hard' }))
    await new Promise((r) => setTimeout(r, 0))

    expect(searchCharts.mock.calls.length).toBe(spent)
  })

  it('asks difficulty and intensity as two different questions', async () => {
    // Which charted difficulties exist, and how hard the chart is. Collapsing them into one
    // control loses "expert, but not brutal", which is what someone learning wants.
    await show()
    const segments = within(difficultySegments()).getAllByRole('button')
    expect(segments.map((segment) => segment.getAttribute('aria-label'))).toEqual([
      'Any difficulty',
      'Easy',
      'Medium',
      'Hard',
      'Expert'
    ])
    // Intensity is not a segment and not a second control in the row: it is a filter, under the
    // one button that adds one.
    await openFilterMenu()
    expect(menuEntry('Intensity')).toBeTruthy()
  })

  it('draws one segment per difficulty the endpoint has, and Any', async () => {
    // The endpoint names its whole enum back in the 400 it answers a bad value with:
    // `'expert' | 'hard' | 'medium' | 'easy'` (measured against the live service on 2026-09-16).
    // DIFFICULTIES is where the four live, and this pins the segments to that list rather than
    // to a number.
    await show()
    const segments = within(difficultySegments()).getAllByRole('button')
    expect(segments).toHaveLength(DIFFICULTIES.length)
    expect(segments).toHaveLength(5)
  })

  it('keeps the word on a segment that is drawn as a letter when the view is narrow', async () => {
    // At the narrowest view a difficulty is drawn as E, M, H or X. Which of the two is on screen
    // is the stylesheet's to decide and jsdom applies none; what is pinned is that the name is
    // on the control either way and the letter is hidden from a screen reader.
    await show()
    const hard = within(difficultySegments()).getByRole('button', { name: 'Hard' })
    expect(hard.querySelector('.long')?.textContent).toBe('Hard')
    expect(hard.querySelector('.short')?.textContent).toBe('H')
    expect(hard.querySelector('.short')?.getAttribute('aria-hidden')).toBe('true')
  })

  it('asks for one difficulty at a time, because that is what the endpoint takes', async () => {
    // `difficulty` is one string on the wire, not a list: an array of two answers 400 with
    // `received: array` from the same check that names the enum (measured 2026-09-16). A second
    // press therefore moves the choice rather than adding to it.
    await show()
    const segments = difficultySegments()
    await fireEvent.click(within(segments).getByRole('button', { name: 'Hard' }))
    await waitFor(() => expect(lastParams().difficulty).toBe('hard'))

    await fireEvent.click(within(segments).getByRole('button', { name: 'Expert' }))
    await waitFor(() => expect(lastParams().difficulty).toBe('expert'))
    expect(lit(segments)).toEqual(['Expert'])
  })

  it('goes back to any difficulty from the segment that says so', async () => {
    // Any is a segment of its own now. It used to be a second press on the lit dot, because
    // nothing in the row said "any difficulty".
    await show()
    const segments = difficultySegments()
    expect(lit(segments)).toEqual(['Any difficulty'])
    await fireEvent.click(within(segments).getByRole('button', { name: 'Medium' }))
    await waitFor(() => expect(lastParams().difficulty).toBe('medium'))
    expect(lit(segments)).toEqual(['Medium'])

    await fireEvent.click(within(segments).getByRole('button', { name: 'Any difficulty' }))
    await waitFor(() => expect(lastParams().difficulty).toBeNull())
    expect(lit(segments)).toEqual(['Any difficulty'])
  })

  it('leaves the band off until an instrument is chosen, and says why', async () => {
    // A chart is rated one instrument at a time, and with none named the endpoint reads the band
    // against all of them at once; an uncharted instrument carries -1, so every chart clears any
    // maximum: a ceiling of 1 matches 95,093 of 95,299 charts. See ADVANCED_RANGES.
    await show()
    await openFilterMenu()
    const off = menuEntry('Intensity')
    expect(off.getAttribute('aria-disabled')).toBe('true')
    expect(off.textContent).toContain('Pick an instrument first')
    expect(off.getAttribute('title')).toContain('rated one instrument at a time')
    const spent = searchCharts.mock.calls.length

    // Pressing it does nothing: no editor, and no request.
    await fireEvent.click(off)
    expect(screen.queryByLabelText(/^Lowest intensity/)).toBeNull()
    expect(searchCharts.mock.calls.length).toBe(spent)
    await openFilterMenu()

    await instrument('Guitar')
    await waitFor(() => expect(lastParams().instrument).toBe('guitar'))

    await openFilterMenu()
    expect(menuEntry('Intensity').getAttribute('aria-disabled')).toBeNull()
    await fireEvent.click(menuEntry('Intensity'))
    expect(
      (screen.getByLabelText('Lowest intensity for Guitar') as HTMLSelectElement).disabled
    ).toBe(false)
    expect(screen.getByLabelText('Highest intensity for Guitar')).toBeTruthy()
  })

  it('offers a floor past the top of the drawn scale, and no ceiling above it', async () => {
    // Ratings are not capped at 6: with guitar chosen, `minIntensity: 7` answers with 2,419
    // charts reading 7, 8, 9 and 20. The open floor is how the list says the scale carries on.
    // The ceiling list stops at 6 because Any is already the open top.
    await show()
    await instrument('Guitar')
    await waitFor(() => expect(lastParams().instrument).toBe('guitar'))
    await addFilter('Intensity')
    const low = screen.getByLabelText('Lowest intensity for Guitar')
    const high = screen.getByLabelText('Highest intensity for Guitar')

    expect([...low.querySelectorAll('option')].map((o) => o.textContent)).toEqual([
      'Any',
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7+'
    ])
    expect([...high.querySelectorAll('option')].map((o) => o.textContent)).toEqual([
      'Any',
      '1',
      '2',
      '3',
      '4',
      '5',
      '6'
    ])
  })

  it('sends the band as the two advanced fields, with the floor uncapped', async () => {
    await show()
    await instrument('Guitar')
    await waitFor(() => expect(lastParams().instrument).toBe('guitar'))
    await band('7', '')

    await waitFor(() => expect(lastParams().advanced.numbers.minIntensity).toBe('7'))
    expect(lastParams().instrument).toBe('guitar')
    expect(lastParams().advanced.numbers.maxIntensity).toBe('')
    // An open floor reads as one: nothing on the chip assumes where the scale ends.
    expect(filterChip('Intensity: 7 and up')).toBeTruthy()
  })

  it('sends both ends of the band in one request, not one each', async () => {
    // The two selects used to search on change, so a band of 4 to 6 was two requests against 50
    // a minute and a moment between them showing a band nobody asked for.
    await show()
    await instrument('Drums')
    await waitFor(() => expect(lastParams().instrument).toBe('drums'))
    const spent = searchCharts.mock.calls.length

    await band('4', '6', 'Drums')

    await waitFor(() => expect(lastParams().advanced.numbers.minIntensity).toBe('4'))
    expect(lastParams().advanced.numbers.maxIntensity).toBe('6')
    expect(searchCharts.mock.calls.length).toBe(spent + 1)
    expect(filterChip('Intensity: 4 to 6')).toBeTruthy()
  })

  it('keeps both ends when only one of them is changed', async () => {
    await show()
    await instrument('Drums')
    await waitFor(() => expect(lastParams().instrument).toBe('drums'))
    await band('4', '', 'Drums')
    await waitFor(() => expect(lastParams().advanced.numbers.minIntensity).toBe('4'))

    // Opened from its chip this time, which seeds both ends from what was applied.
    await fireEvent.click(filterChip('Intensity: 4 and up'))
    expect((screen.getByLabelText('Lowest intensity for Drums') as HTMLSelectElement).value).toBe(
      '4'
    )
    await pick('Highest intensity for Drums', '5')
    await fireEvent.click(screen.getByRole('button', { name: 'Apply' }))

    await waitFor(() => expect(lastParams().advanced.numbers.maxIntensity).toBe('5'))
    expect(lastParams().advanced.numbers.minIntensity).toBe('4')
  })

  it('shows a bound the panel set that neither list offers, rather than a blank', async () => {
    // The panel's two boxes take any integer, so the applied band can hold a 9. A select with no
    // option for its own value draws nothing, and Apply would then send whatever that fell back
    // to: opening the editor and pressing Apply would silently change the filter.
    await show()
    await instrument('Guitar')
    await waitFor(() => expect(lastParams().instrument).toBe('guitar'))
    browseSearch.setIntensity('9', '12')
    await waitFor(() => expect(lastParams().advanced.numbers.minIntensity).toBe('9'))
    const spent = searchCharts.mock.calls.length

    await fireEvent.click(await screen.findByRole('button', { name: 'Intensity: 9 to 12' }))
    expect((screen.getByLabelText('Lowest intensity for Guitar') as HTMLSelectElement).value).toBe(
      '9'
    )
    expect((screen.getByLabelText('Highest intensity for Guitar') as HTMLSelectElement).value).toBe(
      '12'
    )
    await fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    await new Promise((r) => setTimeout(r, 0))

    expect(searchCharts.mock.calls.length).toBe(spent)
    expect(get(browseSearch.advanced).numbers.minIntensity).toBe('9')
    expect(get(browseSearch.advanced).numbers.maxIntensity).toBe('12')
  })

  it('takes the band away with the instrument it was a band of', async () => {
    await show()
    await instrument('Guitar')
    await waitFor(() => expect(lastParams().instrument).toBe('guitar'))
    await band('5', '')
    await waitFor(() => expect(lastParams().advanced.numbers.minIntensity).toBe('5'))
    expect(filterChip('Intensity: 5 and up')).toBeTruthy()

    await instrument('Any instrument')

    await waitFor(() => expect(lastParams().advanced.numbers.minIntensity).toBe(''))
    expect(lastParams().instrument).toBeNull()
    // The chip goes in the same press, and the entry that would add it back is off again.
    expect(screen.queryByRole('button', { name: /^Intensity:/ })).toBeNull()
    await openFilterMenu()
    expect(menuEntry('Intensity').getAttribute('aria-disabled')).toBe('true')
  })

  it('is the same filter the panel holds, not a second copy of it', async () => {
    // The rule this header has always had: the row and the panel must not end up as independent
    // sources of one filter. The editor writes the panel's own minIntensity and maxIntensity
    // through the store, so the open panel reads back what the row set.
    await show()
    await instrument('Keys')
    await waitFor(() => expect(lastParams().instrument).toBe('keys'))
    await band('3', '', 'Keys')
    await waitFor(() => expect(lastParams().advanced.numbers.minIntensity).toBe('3'))

    await addFilter('Advanced search')
    expect((screen.getByLabelText('Lowest intensity') as HTMLInputElement).value).toBe('3')

    // And the other way: the x on the chip empties the panel's box, not a copy beside it.
    await fireEvent.click(removeFilter('Intensity'))
    await waitFor(() => expect(lastParams().advanced.numbers.minIntensity).toBe(''))
    await waitFor(() =>
      expect((screen.getByLabelText('Lowest intensity') as HTMLInputElement).value).toBe('')
    )
  })

  it('moves Surprise me into this row, where it is a quiet button with its name on it', async () => {
    // It was a glyph in the title bar. The word beside the glyph is dropped when the row is
    // short of room, which is the stylesheet's to decide, so the name has to be on the control.
    await show()
    const button = screen.getByRole('button', { name: 'Surprise me' })
    expect(button.closest('.filters')).not.toBeNull()
    expect(button.classList.contains('ghost')).toBe(true)
    expect(button.getAttribute('title')).toContain('Five charts you do not have')
  })

  it('offers no order the endpoint would refuse', async () => {
    // The enum is exactly eight fields (measured: `downloads` answers 400 and names them back).
    // There is no downloads, popularity or rating sort, and the prototype drew one.
    await show()
    const labels = [...screen.getByLabelText('Order results').querySelectorAll('option')].map(
      (o) => o.textContent
    )
    expect(labels).toContain('Recently updated')
    expect(labels).not.toContain('Downloads')
    expect(labels[0]).toBe('Best match')
  })

  it('sends the field and direction the chosen order stands for', async () => {
    await show()
    await pick('Order results', 'modifiedTime:desc')
    await waitFor(() =>
      expect(lastParams().sort).toEqual({ type: 'modifiedTime', direction: 'desc' })
    )
  })

  it('sends no order at all until one is chosen, which is the service deciding', async () => {
    await show()
    // Through a filter rather than off the first paint: the store is module-scoped and ignores a
    // question it has already answered, so a bare mount may spend no request at all.
    await fireEvent.click(within(difficultySegments()).getByRole('button', { name: 'Expert' }))
    await waitFor(() => expect(lastParams().difficulty).toBe('expert'))
    expect(lastParams().sort ?? null).toBeNull()
  })
})

/**
 * The filters in the row: a chip for each one that is on, and one button that adds one.
 *
 * Every chip is a view of a field the advanced panel holds, never a second field. What these pin
 * is that one property in both directions, that an unset filter draws nothing, the unit the
 * length filter sends, and that taking one off is one press.
 *
 * jsdom applies no CSS and computes no layout, so nothing here says how wide the row is or how
 * many lines it wraps to. `scripts/measure-explore-header.mjs` answers that in a real engine.
 */
describe('Explore filter chips', () => {
  const show = async (): Promise<void> => {
    searchCharts.mockResolvedValue({ found: 2, out_of: 2, page: 1, data: TWO_VERSIONS })
    renderBrowse()
    await screen.findByRole('button', { name: 'Filter' })
  }

  const lastAdvanced = (): AdvancedQuery =>
    (searchCharts.mock.calls.at(-1)?.[0] as { advanced: AdvancedQuery }).advanced

  const chips = (): (string | null)[] =>
    [...document.querySelectorAll('.filters .fchip-body')].map((el) =>
      el.getAttribute('aria-label')
    )

  const type = async (label: string, value: string): Promise<void> => {
    await fireEvent.input(screen.getByLabelText(label), { target: { value } })
  }

  const apply = async (): Promise<void> => {
    await fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
  }

  it('draws nothing for a filter that is not set', async () => {
    // The row used to carry five chips reading "Genre Any", "Year Any" and so on, on every
    // visit, whether or not anything was narrowing the list.
    await show()
    expect(chips()).toEqual([])
    expect(screen.queryByText('Any', { selector: '.fchip *' })).toBeNull()
    // And no Clear all with nothing to clear.
    expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull()
  })

  it('offers by name the fields this API has, and the whole form after them', async () => {
    // Decade is not a field: the endpoint takes minYear and maxYear and nothing else, so it is a
    // preset inside Year. Sort is not a filter and has its own control at the end of the row.
    await show()
    await openFilterMenu()
    const entries = within(screen.getByRole('group', { name: 'Add a filter' }))
      .getAllByRole('button')
      .map((el) => el.firstChild?.textContent?.trim())
    expect(entries).toEqual([
      'Genre',
      'Year',
      'Length',
      'Intensity',
      'Charter',
      'Album',
      'Advanced search'
    ])
  })

  it('shuts the menu on Escape, on a second press, and on a press anywhere else', async () => {
    await show()
    const open = (): boolean => screen.queryByRole('group', { name: 'Add a filter' }) !== null
    const button = screen.getByRole('button', { name: 'Filter' })

    await openFilterMenu()
    expect(open()).toBe(true)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    await fireEvent.keyDown(menuEntry('Genre'), { key: 'Escape' })
    expect(open()).toBe(false)

    await openFilterMenu()
    await openFilterMenu()
    expect(open()).toBe(false)
    expect(button.getAttribute('aria-expanded')).toBe('false')

    await openFilterMenu()
    await fireEvent.pointerDown(document.body)
    expect(open()).toBe(false)
  })

  it('puts the keyboard in what it opens, and hands it back to what opened it', async () => {
    // Opening an editor moves focus into it, so shutting one destroys the focused element and
    // focus falls to the document: Escape or Apply would leave a keyboard user at the top of the
    // window with the filter row to find again.
    await show()
    const button = screen.getByRole('button', { name: 'Filter' })
    await openFilterMenu()
    expect(document.activeElement).toBe(menuEntry('Genre'))
    await fireEvent.keyDown(menuEntry('Genre'), { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(button))

    await addFilter('Genre')
    expect(document.activeElement).toBe(screen.getByLabelText('Genre contains'))
    await type('Genre contains', 'Rock')
    await apply()
    // The editor hung off the Filter button, so that is where the keyboard goes back to.
    await waitFor(() => expect(document.activeElement).toBe(button))

    // Opened from its chip, it goes back to the chip, which is still there after an edit.
    await fireEvent.click(await screen.findByRole('button', { name: 'Genre: Rock' }))
    await type('Genre contains', 'Metal')
    await apply()
    await waitFor(() => expect(document.activeElement).toBe(filterChip('Genre: Metal')))

    // And to the Filter button when the edit took the chip away.
    await fireEvent.click(filterChip('Genre: Metal'))
    await fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    await waitFor(() => expect(chips()).toEqual([]))
    await waitFor(() => expect(document.activeElement).toBe(button))
  })

  it('sends the advanced field a filter names, and reads the value back on its chip', async () => {
    await show()
    await addFilter('Genre')
    await type('Genre contains', 'Rock')
    await apply()

    await waitFor(() => expect(lastAdvanced().text.genre.value).toBe('Rock'))
    expect(chips()).toEqual(['Genre: Rock'])
    // The editor shut behind Apply, and the menu now says what Genre is set to.
    expect(screen.queryByLabelText('Genre contains')).toBeNull()
    await openFilterMenu()
    expect(menuEntry('Genre').textContent).toContain('Rock')
  })

  it('applies an editor on Enter, which is what a box with one field is for', async () => {
    await show()
    await addFilter('Charter')
    await type('Charter contains', 'Harmonix')
    await fireEvent.keyDown(screen.getByLabelText('Charter contains'), { key: 'Enter' })

    await waitFor(() => expect(lastAdvanced().text.charter.value).toBe('Harmonix'))
    expect(chips()).toEqual(['Charter: Harmonix'])
  })

  it('sends the length filter in minutes, which is what this API counts', async () => {
    // The trap this view was burned by: a brief said seconds, a 60x conversion was built and
    // pinned, and a 3 to 6 minute search answered with charts 3 to 6 hours long. The editor
    // converts nothing, and the unit it names is read off ADVANCED_RANGES rather than restated.
    await show()
    await addFilter('Length')
    await type('Length from, in min', '3')
    await type('Length to, in min', '6')
    await apply()

    await waitFor(() => expect(lastAdvanced().numbers.minLength).toBe('3'))
    expect(lastAdvanced().numbers.maxLength).toBe('6')
    expect(chips()).toEqual(['Length: 3 to 6 min'])
    // The words on the chip are the same claim as its name: the field, then what it is held to.
    expect(filterChip('Length: 3 to 6 min').textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Length3 to 6 min'
    )
  })

  it('reads a range bounded at one end as that end, and assumes nothing about the other', async () => {
    await show()
    await addFilter('Length')
    await type('Length from, in min', '8')
    await apply()
    await waitFor(() => expect(lastAdvanced().numbers.minLength).toBe('8'))
    expect(chips()).toEqual(['Length: 8 min and up'])

    await fireEvent.click(filterChip('Length: 8 min and up'))
    await type('Length from, in min', '')
    await type('Length to, in min', '2')
    await apply()
    await waitFor(() => expect(lastAdvanced().numbers.maxLength).toBe('2'))
    expect(chips()).toEqual(['Length: up to 2 min'])
  })

  it('fills the year range from a decade, which is the only decade this API can answer', async () => {
    await show()
    await addFilter('Year')
    await fireEvent.click(screen.getByRole('button', { name: '2000s' }))

    await waitFor(() => expect(lastAdvanced().numbers.minYear).toBe('2000'))
    expect(lastAdvanced().numbers.maxYear).toBe('2009')
    // Read back as the decade it is, because a range that is exactly a decade is one.
    expect(chips()).toEqual(['Year: 2000s'])
  })

  it('is the same filter the panel holds, not a second copy of it', async () => {
    // The same property the intensity band has to have, for the same reason. The editor writes
    // the panel's own field through the store, so an open panel reads back what the row set.
    await show()
    await addFilter('Charter')
    await type('Charter contains', 'Neversoft')
    await apply()
    await waitFor(() => expect(lastAdvanced().text.charter.value).toBe('Neversoft'))

    await addFilter('Advanced search')
    expect((screen.getByLabelText('Charter') as HTMLInputElement).value).toBe('Neversoft')

    // The panel edits it and searches, and the chip follows without being told.
    await fireEvent.input(screen.getByLabelText('Charter'), { target: { value: 'Harmonix' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    await waitFor(() => expect(chips()).toEqual(['Charter: Harmonix']))

    // And the x on the chip empties the panel's own box.
    await fireEvent.click(removeFilter('Charter'))
    await waitFor(() =>
      expect((screen.getByLabelText('Charter') as HTMLInputElement).value).toBe('')
    )
    expect(get(browseSearch.advancedDraft).text.charter.value).toBe('')
    expect(get(browseSearch.advanced).text.charter.value).toBe('')
  })

  it('reads back what the panel applied, without being told', async () => {
    // The other direction, and the one that says a chip holds no value of its own: this query
    // never went through the row at all. It is also how a tag on a chart page arrives.
    await show()
    const query = emptyAdvanced()
    query.text.album = { value: 'Toxicity', exact: true, exclude: false }
    browseSearch.setAdvancedDraft(query)
    browseSearch.applyAdvanced()

    const set = await screen.findByRole('button', { name: 'Album: Toxicity' })
    // Exact does not change what the word is, so it is not on the chip. It is in the sentence
    // behind it.
    expect(set.closest('.fchip')?.getAttribute('title')).toBe('Album is exactly "Toxicity"')
    expect(chips()).toEqual(['Album: Toxicity'])
  })

  it('draws a chip for every kind of field the panel can apply', async () => {
    // Text, a range, a feature flag and one of the three singles. A filter the row did not draw
    // would be a list narrowed by something nobody can see, which is what the count on the old
    // Advanced button half admitted to.
    await show()
    const query = emptyAdvanced()
    query.text.name.value = 'bloom'
    query.numbers.minAverageNPS = '4.5'
    query.flags.hasSoloSections = true
    query.flags.hasIssues = true
    query.singles.modifiedAfter = '2026-01-31'
    browseSearch.setAdvancedDraft(query)
    browseSearch.applyAdvanced()

    await screen.findByRole('button', { name: 'Name: bloom' })
    expect(chips()).toEqual([
      'Name: bloom',
      'Average NPS: 4.5 and up',
      'Has solo sections',
      'Has issues',
      'Updated after: 2026-01-31'
    ])
    // One chip per filter, so the count the store keeps and the row agree.
    expect(chips()).toHaveLength(get(browseSearch.advancedCount))
  })

  it('draws nothing for what is typed in the panel and would not be sent', async () => {
    // A half-typed number is in the form and not in the request, so it is not a filter.
    await show()
    const query = emptyAdvanced()
    query.text.genre.value = 'Rock'
    query.numbers.minLength = '1e'
    query.text.album = { value: '   ', exact: true, exclude: false }
    browseSearch.setAdvancedDraft(query)
    browseSearch.applyAdvanced()

    await screen.findByRole('button', { name: 'Genre: Rock' })
    expect(chips()).toEqual(['Genre: Rock'])
  })

  it('names an excluded field as an exclusion, because Exclude inverts what it means', async () => {
    // A chip reading "Rock" over a search that is refusing Rock is the one lie this row could
    // tell. Exclude stays in the panel; what it does shows here.
    await show()
    const query = emptyAdvanced()
    query.text.genre = { value: 'Rock', exact: false, exclude: true }
    browseSearch.setAdvancedDraft(query)
    browseSearch.applyAdvanced()

    const chip = await screen.findByRole('button', { name: 'Genre: not Rock' })
    // What is drawn, and not only what is read out: the name on the control and the words in it
    // have to be the same claim.
    expect(chip.querySelector('.fchip-value')?.textContent).toBe('not Rock')
    expect(chip.closest('.fchip')?.getAttribute('title')).toBe('Genre does not contain "Rock"')
  })

  it('takes off the filter its x names, and nothing else', async () => {
    await show()
    await addFilter('Genre')
    await type('Genre contains', 'Metal')
    await apply()
    await waitFor(() => expect(lastAdvanced().text.genre.value).toBe('Metal'))

    await addFilter('Album')
    await type('Album contains', 'Toxicity')
    await apply()
    await waitFor(() => expect(lastAdvanced().text.album.value).toBe('Toxicity'))
    expect(chips()).toEqual(['Album: Toxicity', 'Genre: Metal'])

    await fireEvent.click(removeFilter('Genre'))

    await waitFor(() => expect(lastAdvanced().text.genre.value).toBe(''))
    expect(lastAdvanced().text.album.value).toBe('Toxicity')
    expect(chips()).toEqual(['Album: Toxicity'])
  })

  it('takes the modifiers off with the word, so the next word is not quietly inverted', async () => {
    // Exclude with no word beside it sends nothing and shows nowhere on this row. Left in the
    // draft, it would turn the next genre typed into this editor into an exclusion.
    await show()
    const query = emptyAdvanced()
    query.text.genre = { value: 'Rock', exact: true, exclude: true }
    browseSearch.setAdvancedDraft(query)
    browseSearch.applyAdvanced()

    await fireEvent.click(await screen.findByRole('button', { name: 'Remove the Genre filter' }))

    await waitFor(() => expect(chips()).toEqual([]))
    expect(get(browseSearch.advancedDraft).text.genre).toEqual({
      value: '',
      exact: false,
      exclude: false
    })
  })

  it('empties a filter from its own editor too, which is the same act as its x', async () => {
    await show()
    await addFilter('Genre')
    await type('Genre contains', 'Metal')
    await apply()
    await waitFor(() => expect(lastAdvanced().text.genre.value).toBe('Metal'))

    await fireEvent.click(filterChip('Genre: Metal'))
    // Opened on what is applied, not on whatever the last editor left behind.
    expect((screen.getByLabelText('Genre contains') as HTMLInputElement).value).toBe('Metal')
    await fireEvent.click(screen.getByRole('button', { name: 'Clear' }))

    await waitFor(() => expect(lastAdvanced().text.genre.value).toBe(''))
    expect(chips()).toEqual([])
  })

  it('offers Clear all once two are on, and it empties every one of them', async () => {
    await show()
    const query = emptyAdvanced()
    query.text.genre.value = 'Rock'
    browseSearch.setAdvancedDraft(query)
    browseSearch.applyAdvanced()
    await screen.findByRole('button', { name: 'Genre: Rock' })
    // With one on, its own x is the same press.
    expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull()

    query.flags.modchart = true
    browseSearch.setAdvancedDraft(query)
    browseSearch.applyAdvanced()
    await fireEvent.click(await screen.findByRole('button', { name: 'Clear all' }))

    await waitFor(() => expect(chips()).toEqual([]))
    expect(get(browseSearch.advancedCount)).toBe(0)
    expect(lastAdvanced().text.genre.value).toBe('')
    expect(lastAdvanced().flags.modchart).toBe(false)
  })

  it('leaves typing that was never searched standing in the panel', async () => {
    // An editor applies its own field. The draft takes the same edit on top of what it is
    // holding rather than being replaced by the applied query, so a form filled in and not yet
    // searched is still there afterwards.
    await show()
    const draft = emptyAdvanced()
    draft.text.name.value = 'Everlong'
    browseSearch.setAdvancedDraft(draft)

    await addFilter('Genre')
    await type('Genre contains', 'Rock')
    await apply()
    await waitFor(() => expect(lastAdvanced().text.genre.value).toBe('Rock'))

    expect(get(browseSearch.advancedDraft).text.name.value).toBe('Everlong')
    // And not applied: the row asked about genre, not about the name nobody searched for, so
    // there is no chip for it either.
    expect(lastAdvanced().text.name.value).toBe('')
    expect(chips()).toEqual(['Genre: Rock'])
  })

  it('spends no request on an editor that was opened and applied unchanged', async () => {
    // 50 requests a minute, and an Apply that changes no field would be one of them spent on the
    // rows already on screen.
    await show()
    await addFilter('Genre')
    await type('Genre contains', 'Rock')
    await apply()
    await waitFor(() => expect(lastAdvanced().text.genre.value).toBe('Rock'))
    const spent = searchCharts.mock.calls.length

    await fireEvent.click(filterChip('Genre: Rock'))
    await apply()
    await new Promise((r) => setTimeout(r, 0))
    expect(searchCharts.mock.calls.length).toBe(spent)
  })
})

/**
 * The row as the approved design has it: the cover, the song, who charted it, a chip for each
 * instrument the chart actually has, how long it is, and one action.
 *
 * jsdom applies no CSS and computes no layout, so nothing here says how wide any of it is or
 * whether the row is on one line or two. `scripts/measure-explore-row.mjs` answers that in a
 * real engine. These pin what is drawn and what it claims.
 */
describe('Explore rows as the design draws them', () => {
  const FULL_BAND: ChartData[] = [
    {
      ...chart(51, null, 'BandCharter'),
      name: 'Full Band',
      song_length: 196_000,
      diff_guitar: 4,
      diff_bass: 2,
      diff_drums: 5,
      diff_keys: 3,
      diff_vocals: 1,
      notesData: {
        instruments: ['guitar', 'bass', 'drums', 'keys'],
        hasVocals: true,
        noteCounts: [
          { instrument: 'guitar', difficulty: 'easy', count: 120 },
          { instrument: 'guitar', difficulty: 'hard', count: 700 },
          { instrument: 'drums', difficulty: 'expert', count: 900 },
          // A declared difficulty with no notes on it is not a difficulty the chart was
          // written at, which is why the count and not the row is what counts.
          { instrument: 'bass', difficulty: 'medium', count: 0 }
        ]
      }
    }
  ]

  const EXPERT_ONLY: ChartData[] = [
    {
      ...chart(52, null, 'ExpertCharter'),
      name: 'Expert Only',
      song_length: null,
      notesData: {
        instruments: ['guitar'],
        noteCounts: [{ instrument: 'guitar', difficulty: 'expert', count: 1274 }]
      }
    }
  ]

  const UNSCANNED: ChartData[] = [
    { ...chart(53, null, 'UnscannedCharter'), name: 'Never Scanned', notesData: null }
  ]

  async function renderRows(data: ChartData[], term: string): Promise<void> {
    searchCharts.mockResolvedValue({ found: data.length, out_of: data.length, page: 1, data })
    browseSearch.setMode('list')
    browseSearch.setQuery(term)
    renderBrowse()
    await screen.findByText(data[0].name)
  }

  afterEach(async () => {
    browseSearch.setQuery('')
    await new Promise((r) => setTimeout(r, 400))
  })

  /** The chips a row draws, as text: the letter and, where there is one, the rating. */
  const partChips = (scope: string): (string | null)[] =>
    [...document.querySelectorAll(`${scope} .part`)].map((el) => el.textContent?.trim() ?? null)

  it('draws a chip for each of the five when the chart has all five', async () => {
    await renderRows(FULL_BAND, 'full-band')
    expect(screen.getByLabelText('Guitar: difficulty 4 of 6')).toBeTruthy()
    expect(screen.getByLabelText('Bass: difficulty 2 of 6')).toBeTruthy()
    expect(screen.getByLabelText('Drums: difficulty 5 of 6')).toBeTruthy()
    expect(screen.getByLabelText('Keys: difficulty 3 of 6')).toBeTruthy()
    expect(screen.getByLabelText('Vocals: difficulty 1 of 6')).toBeTruthy()
    expect(partChips('.row .parts')).toEqual(['G 4', 'B 2', 'D 5', 'K 3', 'V 1'])
  })

  it('draws the same chips on a card, in place of the letters and bars it had', async () => {
    await renderRows(FULL_BAND, 'full-band')
    await fireEvent.click(screen.getByRole('button', { name: 'Grid' }))
    await screen.findByText('Full Band')
    // The card drew a letter and six bars for each of the five instruments, with a dash in place
    // of the bars for each one the chart did not have. Same chips as the row now, so switching
    // layout changes the shape and not the subject.
    expect(partChips('.card .c-parts')).toEqual(['G 4', 'B 2', 'D 5', 'K 3', 'V 1'])
    expect(document.querySelectorAll('.card .pip, .card .dash, .card .ring')).toHaveLength(0)
    browseSearch.setMode('list')
  })

  it('reads vocals off the lyric flag, because the scan never lists it as a track', async () => {
    // `notesData.instruments` counts playable note tracks and vocals is not one, so a row that
    // trusted the list alone would tell every singer in the catalog that nothing is charted for
    // them. The fixture above leaves vocals out of `instruments` and sets `hasVocals`.
    await renderRows(FULL_BAND, 'full-band')
    expect(screen.getByLabelText('Vocals: difficulty 1 of 6')).toBeTruthy()
  })

  it('draws no vocals chip when the scan found no lyrics, and none for any part it lacks', async () => {
    // The other half of the rule above: the flag is read, not assumed. This chart has a guitar
    // part and nothing else, and the row used to draw four dashes after it to say so.
    await renderRows(EXPERT_ONLY, 'expert-only')
    expect(partChips('.row .parts')).toEqual(['G 4'])
    expect(screen.queryByLabelText(/^Vocals:/)).toBeNull()
    expect(screen.queryByLabelText(/not charted/)).toBeNull()
  })

  it('still draws a part that is charted and was never rated, as present and unrated', async () => {
    // The state a row must not lose. Drums are in the scan and song.ini gave them no rating, so
    // dropping the chip would tell a drummer this chart has no drums.
    const UNRATED: ChartData[] = [
      {
        ...chart(54, null, 'UnratedCharter'),
        name: 'Unrated Drums',
        diff_guitar: 3,
        diff_drums: -1,
        diff_bass: null,
        notesData: { instruments: ['guitar', 'drums', 'bass'] }
      }
    ]
    await renderRows(UNRATED, 'unrated-drums')
    // The letter with no number beside it, and a name that says which of the two it is.
    expect(partChips('.row .parts')).toEqual(['G 3', 'B', 'D'])
    const drums = screen.getByLabelText('Drums: charted, no difficulty rating')
    expect(drums.classList.contains('unrated')).toBe(true)
    expect(drums.querySelector('.tier')).toBeNull()
    expect(screen.getByLabelText('Bass: charted, no difficulty rating')).toBeTruthy()
  })

  it('draws a rating past the top of the scale as the number it is', async () => {
    // Charters rate past 6, and live data carries a 20. Six bars could only fill up; a chip has
    // no ceiling to hit, and the name says the number is past the scale Clone Hero draws.
    const BRUTAL: ChartData[] = [
      {
        ...chart(55, null, 'BrutalCharter'),
        name: 'Past The Scale',
        diff_guitar: 20,
        notesData: { instruments: ['guitar'] }
      }
    ]
    await renderRows(BRUTAL, 'past-the-scale')
    expect(partChips('.row .parts')).toEqual(['G 20'])
    expect(screen.getByLabelText('Guitar: difficulty 20, past the top of the scale')).toBeTruthy()
  })

  it('puts the charter, the instruments and the length beside the song, in that order', async () => {
    await renderRows(FULL_BAND, 'full-band')
    const facts = document.querySelector('.row .facts') as HTMLElement
    expect(facts).toBeTruthy()
    expect([...facts.children].map((el) => el.className.split(' ')[0])).toEqual([
      'charter',
      'parts',
      'length'
    ])
    expect(facts.querySelector('.charter')?.textContent?.trim()).toBe('BandCharter')
    expect(facts.querySelector('.length')?.textContent?.trim()).toBe('3:16')
    // The band of badges under the subtitle is gone, and with it the spread of difficulties it
    // carried: which difficulties a chart was written at is the header's difficulty filter and
    // the chart panel's own control.
    expect(document.querySelector('.row .badges')).toBeNull()
    expect(screen.queryByText('E/H/X')).toBeNull()
  })

  it('draws no length for a chart that does not say, and holds the place', async () => {
    // `song_length` is null on this fixture. msToTime's placeholder for that is a dash, which
    // in this row would be a figure saying nothing; the cell stays so the column does not move.
    await renderRows(EXPERT_ONLY, 'expert-only')
    const length = document.querySelector('.row .facts .length')
    expect(length).toBeTruthy()
    expect(length?.textContent?.trim()).toBe('')
    expect(screen.queryByText('—')).toBeNull()
  })

  it('claims no instrument at all for a part nobody scanned and nobody rated', async () => {
    // With no note data the scan has said nothing, so the only evidence a part exists is its
    // rating. Guitar is rated on this fixture and the other four are not: a chip for each of
    // those would claim an instrument on no evidence, four times over.
    await renderRows(UNSCANNED, 'never-scanned')
    expect(partChips('.row .parts')).toEqual(['G 4'])
    expect(document.querySelector('.row .facts .charter')?.textContent?.trim()).toBe(
      'UnscannedCharter'
    )
  })
})

/**
 * The bar over the list: the count, the one toggle that survived contact with the API, and the
 * selection bar that only appears when something is ticked.
 *
 * Each block below asks its own question of the store, for the reason the markup block above
 * gives: `browseSearch` is module-scoped and ignores a term it has already answered, so rows
 * reach the screen only behind a term nothing else in this file asks for.
 */
describe('Explore results bar', () => {
  // Three versions of one song, so the hidden count has both a dropped chart and a shown
  // alternate to get right: counting groups rather than charts would report two, not one.
  const OWNED_TRIO: ChartData[] = [
    chart(61, 60, 'BarCharterA'),
    chart(62, 60, 'BarCharterB'),
    chart(63, 60, 'BarCharterC')
  ]
  const PRIMARY = /^Everlong .*BarCharterA/
  const ALTERNATE = /^Everlong .*BarCharterB/
  const PICK_PRIMARY = /^Select .*BarCharterA/
  const PICK_ALTERNATE = /^Select .*BarCharterB/

  async function show(
    inLibrary: boolean | ((key: MetaKey) => boolean) = false,
    term = 'results-bar'
  ): Promise<HTMLElement> {
    searchCharts.mockResolvedValue({ found: 3, out_of: 3, page: 1, data: OWNED_TRIO })
    browseSearch.setMode('list')
    browseSearch.setQuery(term)
    const { container } = renderBrowse(() => {}, { inLibrary })
    await screen.findByRole('button', { name: PRIMARY })
    return container.querySelector('.rbar') as HTMLElement
  }

  afterEach(async () => {
    browseSearch.setQuery('')
    await new Promise((r) => setTimeout(r, 400))
  })

  const reads = (bar: HTMLElement, sel: string): string =>
    (bar.querySelector(sel) as HTMLElement | null)?.textContent?.replace(/\s+/g, ' ').trim() ?? ''

  it('says how many charts the answer holds, over the list rather than beside the box', async () => {
    const bar = await show()
    expect(reads(bar, '.found')).toBe('3 results')
  })

  it('says how to select while nothing is ticked, and gives that place to the selection bar', async () => {
    // The tick box is drawn only under the pointer, on focus or once ticked, so the bar is what
    // says it is there.
    const bar = await show()
    expect(reads(bar, '.sel-hint')).toBe('Select charts to download several at once')

    await fireEvent.click(screen.getByRole('checkbox', { name: PICK_PRIMARY }))

    expect(bar.querySelector('.sel-hint')).toBeNull()
    expect(screen.getByText('1 selected')).toBeTruthy()
  })

  it('offers no direct-downloads toggle, because no field in the answer could set one', async () => {
    // All 66 fields of a search result were dumped on 2026-09-16. Not one of them separates a
    // direct download from an indirect one: Encore fetches every chart from files.enchor.us by
    // md5, so the control would be on or off over the same list. The design has it because
    // Chart Manager also queries RhythmVerse, where an entry can point at somebody else's host.
    const bar = await show()
    expect(bar.querySelector('.cbx')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /direct download/i })).toBeNull()
  })

  it('leaves out the charts already installed, and says how many it left out', async () => {
    const bar = await show((k) => k.charter === 'BarCharterA', 'results-bar-owned')

    await fireEvent.click(screen.getByRole('button', { name: 'Hide what I own' }))

    await waitFor(() => expect(screen.queryByRole('button', { name: PRIMARY })).toBeNull())
    // The alternate is still there: the case this exists for is owning one version of a song and
    // wanting to see the others, so hiding works a chart at a time and not a group at a time.
    expect(screen.getByRole('button', { name: ALTERNATE })).toBeTruthy()
    // Counted over the loaded rows, not over the answer: Chorus was never asked about the
    // library, and its total is what it is whichever way this toggle is set.
    expect(reads(bar, '.hidden-note')).toBe('1 of the loaded charts hidden')
    expect(reads(bar, '.found')).toBe('3 results')
  })

  it('says so rather than showing a blank list when hiding leaves nothing', async () => {
    // A count over an empty list reads as a bug, and the way out is the toggle rather than the
    // search field, so the sentence has to name the toggle by the words on it.
    await show(true, 'results-bar-all-owned')

    await fireEvent.click(screen.getByRole('button', { name: 'Hide what I own' }))

    expect(
      await screen.findByText(
        /Every chart loaded here is already in your library\. Turn off Hide what I own/
      )
    ).toBeTruthy()
  })

  it('drops a hidden chart from the selection, so the bar counts what can be pointed at', async () => {
    // The same rule collapsing a group follows, reached from the other side: a tick with no
    // checkbox left to show it is a count nobody can account for. Every chart this drops is one
    // the bulk download had already refused to fetch, so nothing queueable is lost.
    await show((k) => k.charter === 'BarCharterA', 'results-bar-selection')
    await fireEvent.click(await screen.findByLabelText('3 versions'))
    await fireEvent.click(screen.getByRole('checkbox', { name: PICK_PRIMARY }))
    await fireEvent.click(screen.getByRole('checkbox', { name: PICK_ALTERNATE }))
    expect(screen.getByText('2 selected')).toBeTruthy()

    await fireEvent.click(screen.getByRole('button', { name: 'Hide what I own' }))

    await waitFor(() => expect(screen.getByText('1 selected')).toBeTruthy())
  })
})

/**
 * What becomes of a selection when the list moves under it. Three things move it: a page appended
 * by scrolling, a filter change and an order change. The rule is that a selection survives rows
 * arriving and goes when rows are replaced, because a chartId only means something against the
 * rows it was ticked on.
 */
describe('Explore selection against a list that moves', () => {
  const PICK = /^Select .*MoveCharterA/

  async function show(term: string): Promise<void> {
    browseSearch.setMode('list')
    browseSearch.setQuery(term)
    renderBrowse()
    await screen.findByRole('checkbox', { name: PICK })
    await fireEvent.click(screen.getByRole('checkbox', { name: PICK }))
    expect(screen.getByText('1 selected')).toBeTruthy()
  }

  afterEach(async () => {
    browseSearch.setQuery('')
    await new Promise((r) => setTimeout(r, 400))
  })

  it('keeps a selection when scrolling appends a page', async () => {
    // The ticked rows are all still on screen, so dropping the selection would punish the user
    // for asking for a second page. The button at the end of the list makes the same call the
    // scroll sentinel does.
    let served = 0
    searchCharts.mockImplementation(() => {
      served += 1
      return Promise.resolve({
        found: 4,
        out_of: 4,
        page: served,
        data: [
          chart(served * 2 + 69, 70 + served, 'MoveCharterA'),
          chart(served * 2 + 70, 80 + served, 'MoveCharterB')
        ]
      })
    })
    await show('selection-append')
    expect(searchCharts).toHaveBeenCalledTimes(1)

    await fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await waitFor(() => expect(searchCharts).toHaveBeenCalledTimes(2))

    expect(screen.getByText('1 selected')).toBeTruthy()
  })

  it('drops a selection when an order change replaces the rows', async () => {
    // A different order is a different page one: the chartIds a tick names may not be among the
    // rows that come back, and a bulk download would then fetch charts nobody can see. The same
    // rule a filter change and a new search term already follow.
    searchCharts.mockResolvedValue({
      found: 2,
      out_of: 2,
      page: 1,
      data: [chart(91, null, 'MoveCharterA'), chart(92, null, 'MoveCharterB')]
    })
    await show('selection-sort')

    await fireEvent.change(screen.getByLabelText('Order results'), {
      target: { value: 'name:asc' }
    })

    await waitFor(() => expect(screen.queryByText('1 selected')).toBeNull())
  })

  it('drops a selection when a filter change replaces the rows', async () => {
    searchCharts.mockResolvedValue({
      found: 2,
      out_of: 2,
      page: 1,
      data: [chart(93, null, 'MoveCharterA'), chart(94, null, 'MoveCharterB')]
    })
    await show('selection-filter')

    await fireEvent.click(within(difficultySegments()).getByRole('button', { name: 'Expert' }))

    await waitFor(() => expect(screen.queryByText('1 selected')).toBeNull())
  })
})

describe('Explore when nobody has charted what was typed', () => {
  afterEach(async () => {
    settings.set(defaultSettings())
    globalQuery.set('')
    await new Promise((r) => setTimeout(r, 350))
  })

  it('offers to wait for the artist, once, however the name is spelled', async () => {
    searchCharts.mockResolvedValue({ found: 0, out_of: 0, page: 1, data: [] })
    vi.stubGlobal('encore', {
      existsByMeta: async (batch: unknown[]) => batch.map(() => false),
      settingsSet: async () => undefined
    })
    settings.set(defaultSettings())
    globalQuery.set('no-such band')
    render(Browse, { props: { onSelectChart: vi.fn() } })

    await fireEvent.click(
      await screen.findByRole('button', { name: 'Tell me when this artist is charted' })
    )
    await waitFor(() => expect(get(settings).waitingArtists).toEqual(['no-such band']))
    expect(await screen.findByText(/will look for this artist each time it starts/)).toBeTruthy()

    settings.set({ ...defaultSettings(), waitingArtists: ['No Such Band'] })
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Tell me when/ })).toBeNull())
  })
})
