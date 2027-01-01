import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { get } from 'svelte/store'
import {
  ChartRecordSchema,
  defaultSettings,
  type CatalogFilter,
  type ChartRecord,
  type JobProgress
} from '../../../../shared/schemas'
import type {
  ChartLifetime,
  ChartPlaySummary,
  LifetimeScores,
  PlayDataStatus
} from '../../../../shared/play'
import type { ChartVerdict } from '../../../../shared/updates'
import type { ChartIssueRow } from '../../../../main/catalog/issues'
import type {
  HealthEvent,
  HealthMark,
  HealthRow,
  HealthRowsPage,
  HealthRowsRequest,
  HealthSummary
} from '../../../../shared/health'
import { explainIssue } from '../../../../shared/issue-labels'
import { resetHealth } from '../stores/health'
import { scanProgress } from '../stores/scan'
import { EMPTY_LIBRARY_FILTER, libraryFilter } from '../stores/library-filter'
import { setlists } from '../stores/setlists'
import { settings } from '../stores/settings'
import { verdicts } from '../stores/updates'
import {
  EIGHT_TAG_CHARTER,
  EIGHT_TAG_CHARTER_TEXT,
  TAGGED_CHARTER,
  TAGGED_CHARTER_TEXT
} from '../../../../../test/helpers/marked-up-names'
import Library from './Library.svelte'
// Vite's ?raw hands back the component's own bytes, untransformed, which is the only way this
// test can see a stylesheet jsdom never applies. The tests that read it say so where they do.
import librarySource from './Library.svelte?raw'
// The difficulty marks' own numbers, for the one test that checks the cell they are drawn in.
import pipsSource from './DiffPips.svelte?raw'

/**
 * Fixtures go through the real schema so every field the component reads is the field the
 * catalog would actually hand it. A renamed or re-typed column breaks these tests instead of
 * letting a hand-written literal drift away from the row shape in the database.
 */
function chart(overrides: Partial<ChartRecord> & { path: string }): ChartRecord {
  return ChartRecordSchema.parse({
    chartType: 'folder',
    folderHash: overrides.path,
    modifiedTime: 0,
    songLength: 273_000,
    ...overrides
  })
}

/**
 * Main's stored issue report, as far as this view can tell, built from the findings a test
 * names. `null` is a library no check has finished on.
 *
 * It counts, marks and pages the way the catalog does: the summary's `brokenCharts` is the
 * distinct charts with a blocking finding, a mark exists for every chart that was checked (a
 * clean one included, with `worst` null) and for no chart otherwise, and the rows come a page
 * at a time. `report.issues` can be replaced and `report.changed()` called to play a repair or
 * a finished check.
 */
interface StoredReport {
  issues: ChartIssueRow[] | null
  /** What main sends when the stored report has moved. */
  changed: () => void
  marksAsked: string[][]
  rowsAsked: Partial<HealthRowsRequest>[]
  bridge: Record<string, unknown>
}

function storedReport(issues: ChartIssueRow[] | null, platform = 'linux'): StoredReport {
  let listener: ((event: unknown) => void) | null = null
  const grade = (row: ChartIssueRow): HealthRow => {
    const { severity, group } = explainIssue(row.code, row.description, platform)
    return { ...row, severity, group, fixable: null, chart: null } as HealthRow
  }
  const graded = (): HealthRow[] => (report.issues ?? []).map(grade)
  const count = (rows: HealthRow[]): { charts: number; findings: number } => ({
    charts: new Set(rows.map((row) => row.chartPath)).size,
    findings: rows.length
  })
  const of = (severity: string): HealthRow[] => graded().filter((row) => row.severity === severity)
  const report: StoredReport = {
    issues,
    changed: () => {
      const event: HealthEvent = { check: null, changed: true }
      listener?.(event)
    },
    marksAsked: [],
    rowsAsked: [],
    bridge: {
      healthSummary: (): Promise<HealthSummary> =>
        Promise.resolve({
          checkedAt: report.issues === null ? null : 1,
          checkedKind: report.issues === null ? null : 'full',
          chartsChecked: report.issues === null ? 0 : 1000,
          chartsWithFindings: count(graded()).charts,
          brokenCharts: count(of('blocking')).charts,
          attentionCharts: count(of('blocking')).charts,
          bySeverity: {
            blocking: count(of('blocking')),
            portability: count(of('portability')),
            quality: count(of('quality'))
          },
          fixable: { charts: 0, findings: 0 },
          running: null
        }),
      healthMarks: (paths: string[]): Promise<HealthMark[]> => {
        report.marksAsked.push(paths)
        if (report.issues === null) return Promise.resolve([])
        return Promise.resolve(
          paths.map((path) => {
            const rows = graded().filter((row) => row.chartPath === path)
            const n = (severity: string): number =>
              rows.filter((row) => row.severity === severity).length
            return {
              path,
              blocking: n('blocking'),
              quality: n('quality'),
              portability: n('portability'),
              fixable: 0,
              worst: n('blocking') > 0 ? 'blocking' : n('quality') > 0 ? 'quality' : null,
              top: rows.map((row) => ({ code: row.code, severity: row.severity, findings: 1 }))
            }
          })
        )
      },
      healthRows: (request: Partial<HealthRowsRequest>): Promise<HealthRowsPage> => {
        report.rowsAsked.push(request)
        const rows = graded().filter(
          (row) => request.severity === undefined || row.severity === request.severity
        )
        const offset = request.offset ?? 0
        return Promise.resolve({
          rows: rows.slice(offset, offset + (request.limit ?? 100)),
          total: rows.length,
          charts: count(rows).charts
        })
      },
      onHealth: (heard: (event: unknown) => void) => {
        listener = heard
        return () => (listener = null)
      }
    }
  }
  return report
}

/**
 * `encore()` reads `window.encore`, and under jsdom `globalThis` *is* `window`, so
 * `vi.stubGlobal('encore', …)` puts the fake exactly where the bridge looks for it.
 * Only the two methods `load()` calls are stubbed.
 */
function renderLibrary(
  rows: ChartRecord[],
  verdicts: ChartVerdict[] = []
): { updatesCheck: ReturnType<typeof vi.fn>; updatesLast: ReturnType<typeof vi.fn> } {
  // `updatesLast` replays what main already holds for the session; `updatesCheck` is the one
  // that costs a Chorus request, and this view must never be the caller.
  const updatesCheck = vi.fn()
  const updatesLast = vi.fn(() => Promise.resolve(verdicts))
  vi.stubGlobal('encore', {
    catalogQuery: (): Promise<ChartRecord[]> => Promise.resolve(rows),
    catalogCount: (): Promise<number> => Promise.resolve(rows.length),
    updatesCheck,
    updatesLast
  })
  render(Library, { onOpenChart: () => {}, onSelectChart: () => {} })
  return { updatesCheck, updatesLast }
}

const identity = (path: string): ChartVerdict['local'] => ({
  path,
  name: null,
  artist: null,
  charter: null,
  chartHash: null,
  tempoMapHash: null
})

const alternate = (path: string): ChartVerdict => ({
  kind: 'alternate',
  local: identity(path),
  alternates: []
})

const current = (path: string): ChartVerdict => ({ kind: 'current', local: identity(path) })

afterEach(() => {
  // Unmount before the health store is reset. The library's own cleanup runs after this hook,
  // and a view that lets go of its listener after the count has been zeroed leaves it at minus
  // one, so the next test's view would never be the first listener and never read a summary.
  cleanup()
  resetHealth()
  vi.unstubAllGlobals()
  // `settings` is a module-level writable shared by every test in this file; the setup file
  // knows nothing about it.
  settings.set(defaultSettings())
  // Same story: the verdict map is module-level so a failed replay can keep the last good one,
  // which is exactly what would let one test's badge show up in the next.
  verdicts.set(new Map())
  // And the tab, the filters and the sort, module-scoped for the reason Explore's search store is.
  // Without this, a test that types in the filter box narrows every test after it.
  libraryFilter.set({ ...EMPTY_LIBRARY_FILTER })
})

/** `onMount` fetches the list on a microtask, so the first paint has no rows in it. */
async function rowTitled(title: string): Promise<HTMLElement> {
  const row = (await screen.findByText(title)).closest('tr')
  if (!row) throw new Error(`no table row around the title "${title}"`)
  return row
}

/**
 * Open the filter panel, which is where every picker lives now.
 *
 * The pickers are not in the document until this is pressed, so a test that asks for one
 * without opening the panel is asking for a control the user could not reach either.
 */
async function openFilters(): Promise<void> {
  if (document.getElementById('library-filters')) return
  await fireEvent.click(screen.getByRole('button', { name: /^Filter/ }))
}

/**
 * A button inside the open filter panel.
 *
 * Scoped to the panel because one of its toggles shares a word with a tab: "Favourites" is both
 * a saved view and a filter, and only this one is the filter.
 */
function panelButton(name: string): HTMLElement {
  const panel = document.getElementById('library-filters')
  if (!panel) throw new Error('the filter panel is not open')
  return within(panel).getByRole('button', { name })
}

/** The checkbox on a chart's row, by the name a screen reader gives it. */
async function tick(title: string, init: MouseEventInit = {}): Promise<void> {
  await fireEvent.click(await screen.findByRole('checkbox', { name: `Select ${title}` }), init)
}

/** The bar under a selection, or null while nothing is ticked. */
const actionBar = (): HTMLElement | null => document.querySelector<HTMLElement>('[role="toolbar"]')

/** A button in the bar under a selection, by its words. */
function barButton(name: string): HTMLButtonElement {
  const bar = actionBar()
  if (!bar) throw new Error('no action bar: nothing is selected')
  const found = [...bar.querySelectorAll('button')].find(
    (button) => (button.textContent ?? '').trim() === name
  )
  if (!found) throw new Error(`no "${name}" in the action bar`)
  return found
}

/**
 * What a row's three difficulty groups claim, in order.
 *
 * `DiffPips` draws bars, and jsdom applies no CSS, so the drawing is unreadable here and the
 * accessible name is the whole assertable fact. That name is also the only thing a screen reader
 * gets, so pinning it pins what the column says rather than how it looks. Always three, one per
 * instrument the row draws: the component says "not charted" rather than rendering nothing, and
 * the pips are a column the eye runs down, which a row with a missing group would break.
 */
function diffParts(row: HTMLElement): string[] {
  return [...row.querySelectorAll('.diffs .part')].map((part) =>
    (part.getAttribute('aria-label') ?? '').trim()
  )
}

describe('Library: the difficulty column', () => {
  // Charters copy song.ini between projects, so a bass rating on a chart with no bass track is
  // ordinary rather than exotic. The note data has to win: three lit pips here would tell the
  // user to expect a bass part that does not exist.
  it('says an instrument the note data does not have is not charted', async () => {
    renderLibrary([
      chart({
        path: '/library/Rush - YYZ',
        name: 'YYZ',
        instruments: ['guitar'],
        diffGuitar: 4,
        diffBass: 3,
        diffDrums: 2
      })
    ])

    expect(diffParts(await rowTitled('YYZ'))).toEqual([
      'Guitar: difficulty 4 of 6',
      'Bass: not charted',
      'Drums: not charted'
    ])
  })

  // An empty `instruments` means "this row predates the note-count columns", not "this chart is
  // empty". Treating it as the latter blanks every difficulty column on every un-rescanned row,
  // which reads as catastrophic data loss to a user who has no idea a rescan is owed.
  it('falls back to the song.ini ratings when a row has no stored instruments', async () => {
    renderLibrary([
      chart({
        path: '/library/Rush - Limelight',
        name: 'Limelight',
        instruments: [],
        diffGuitar: 4,
        diffBass: 3,
        diffDrums: null
      })
    ])

    expect(diffParts(await rowTitled('Limelight'))).toEqual([
      'Guitar: difficulty 4 of 6',
      'Bass: difficulty 3 of 6',
      'Drums: charted, no difficulty rating'
    ])
  })

  // The third state, and the reason "unrated" and "not charted" must not look alike: this chart
  // does have a guitar track, the charter just never rated it.
  it('tells a charted instrument with no rating from one that is not charted', async () => {
    renderLibrary([
      chart({
        path: '/library/Rush - Subdivisions',
        name: 'Subdivisions',
        instruments: ['guitar', 'drums'],
        diffGuitar: null,
        diffBass: 3,
        diffDrums: 5
      })
    ])

    expect(diffParts(await rowTitled('Subdivisions'))).toEqual([
      'Guitar: charted, no difficulty rating',
      'Bass: not charted',
      'Drums: difficulty 5 of 6'
    ])
  })

  // Real song.ini data: ratings run past the six Clone Hero's own scale stops at. The pips fill
  // and the label keeps the number, which is the component's rule and has to survive the trip
  // through a catalog row.
  it('keeps a rating past the top of the scale in the label', async () => {
    renderLibrary([
      chart({
        path: '/library/Rush - La Villa',
        name: 'La Villa',
        instruments: ['guitar'],
        diffGuitar: 20
      })
    ])

    expect(diffParts(await rowTitled('La Villa'))[0]).toBe(
      'Guitar: difficulty 20, past the top of the scale'
    )
  })

  /**
   * Which of the component's two drawings the row asks for.
   *
   * jsdom applies no CSS, so nothing here can see a ring. What it can see is which form was
   * rendered, and that is the whole of what changed: `.ring` exists only in the icon form and
   * `.letter` only in the other, so either one being present names the form. What the column
   * SAYS is pinned by the four tests above, which are untouched by this and stayed green
   * through it.
   */
  it('draws each part as a glyph in a ring rather than as a letter', async () => {
    renderLibrary([
      chart({
        path: '/library/Rush - Tom Sawyer',
        name: 'Tom Sawyer',
        instruments: ['guitar', 'bass', 'drums'],
        diffGuitar: 4,
        diffBass: 3,
        diffDrums: 5
      })
    ])
    const row = await rowTitled('Tom Sawyer')

    expect(row.querySelectorAll('.diffs .part')).toHaveLength(3)
    expect(row.querySelectorAll('.diffs .ring')).toHaveLength(3)
    expect(row.querySelectorAll('.diffs .letter')).toHaveLength(0)
    // A ring with no path is a ring with no instrument in it.
    for (const ring of row.querySelectorAll('.diffs .ring')) {
      expect(ring.querySelector('svg path')?.getAttribute('d')).toBeTruthy()
    }
  })
})

describe('Library: the chart title', () => {
  // A chart with no parsed title used to show its full path, which is unreadable forty rows deep
  // and tells the user nothing the folder name does not. The path stays on the title attribute.
  it('shows the folder or file name when a chart has no parsed title', async () => {
    renderLibrary([
      chart({ path: '/home/u/.clonehero/Songs/Rush - YYZ (Charter)', name: null }),
      chart({ path: '/home/u/.clonehero/Songs/Rush - Red Barchetta.sng', name: null })
    ])

    expect(await screen.findByText('Rush - YYZ (Charter)')).toBeTruthy()
    expect(screen.getByText('Rush - Red Barchetta')).toBeTruthy()
    expect(screen.queryByText('/home/u/.clonehero/Songs/Rush - YYZ (Charter)')).toBeNull()
  })

  it('shows the parsed title when there is one', async () => {
    renderLibrary([chart({ path: '/home/u/.clonehero/Songs/rush_yyz_v3', name: 'YYZ' })])

    expect(await screen.findByText('YYZ')).toBeTruthy()
    expect(screen.queryByText('rush_yyz_v3')).toBeNull()
  })
})

/**
 * How many columns the table's header declares.
 *
 * jsdom applies no CSS, so it cannot see that a column is hidden at a narrow width; what it can
 * see is that every row has a cell under every header, which is the thing that breaks when a
 * cell is added to the row markup and not to the header, or the other way round.
 */
async function columnNames(): Promise<string[]> {
  const head = await waitFor(() => {
    const found = document.querySelector('thead tr')
    if (!found) throw new Error('no table header yet')
    return found
  })
  return [...head.children].map((cell) => (cell.textContent ?? '').replace(/\s+/g, ' ').trim())
}

/**
 * A catalog holding `rows`, in which any filter text matches nothing. That is the shape the
 * empty state has to read: two counts from the same table, one narrowed by the filter box and
 * one not.
 */
function renderCatalog(rows: ChartRecord[]): void {
  vi.stubGlobal('encore', {
    catalogQuery: (f: CatalogFilter): Promise<ChartRecord[]> =>
      Promise.resolve(f.search ? [] : rows),
    catalogCount: (f: CatalogFilter): Promise<number> => Promise.resolve(f.search ? 0 : rows.length)
  })
  render(Library, { onOpenChart: () => {}, onSelectChart: () => {} })
}

/**
 * The empty state's text, whitespace-collapsed.
 *
 * Located by class because it is a bare `<p>` with no role or accessible name, the same
 * escape hatch `diffCells` uses above. Nothing here asserts on the class itself.
 */
async function emptyText(): Promise<string> {
  const paragraph = await waitFor(() => {
    const found = document.querySelector('.empty')
    if (!found) throw new Error('no empty state rendered')
    return found
  })
  return (paragraph.textContent ?? '').replace(/\s+/g, ' ').trim()
}

const LIBRARY = [
  chart({ path: '/library/Rush - YYZ', name: 'YYZ' }),
  chart({ path: '/library/Rush - Limelight', name: 'Limelight' })
]

/**
 * Which of the three the user is in decides which control they should reach for, and the view
 * used to answer all three with "add a library folder in Settings", telling a user with a
 * library and a filter typed in to go configure something they configured months ago.
 */
describe('Library: why the list is empty', () => {
  it('blames the filter, not the configuration, when the catalog holds charts', async () => {
    settings.set({ ...get(settings), libraryFolders: [{ path: '/songs', isDefault: true }] })
    renderCatalog(LIBRARY)
    await screen.findByText('YYZ')

    await fireEvent.input(screen.getByPlaceholderText('Filter library…'), {
      target: { value: 'zzz' }
    })

    const text = await emptyText()
    // The unfiltered count has to reach the message: it is the whole difference between this
    // branch and the two below, and the only proof the second query was made at all.
    expect(text).toContain(String(LIBRARY.length))
    expect(text).not.toMatch(/Settings/)
  })

  it('sends a user with no library folder to Settings, not to the scan button', async () => {
    renderCatalog([])

    const text = await emptyText()
    expect(text).toMatch(/Settings/)
  })

  it('offers the scan instead once a folder is configured but the catalog is empty', async () => {
    settings.set({ ...get(settings), libraryFolders: [{ path: '/songs', isDefault: true }] })
    renderCatalog([])

    const text = await emptyText()
    expect(text).toMatch(/Scan library/)
    expect(text).not.toMatch(/Settings/)
  })
})

/**
 * The library scan is the one long job the user could not previously stop. What matters in this
 * view is that a cancel is reachable while it runs, that it says so afterwards, and (because
 * cancelled scans keep the rows they wrote) that the list catches up with the partial catalog
 * instead of showing whatever it had before the scan.
 */
describe('Library: cancelling a scan', () => {
  const running = (percent: number): JobProgress => ({
    jobId: 'scan',
    kind: 'scan',
    phase: 'scanning',
    percent,
    message: null,
    status: 'running'
  })

  const canceled = (percent: number): JobProgress => ({
    jobId: 'scan',
    kind: 'scan',
    phase: 'canceled',
    percent,
    message: null,
    status: 'canceled'
  })

  afterEach(() => scanProgress.set(null))

  it('offers no cancel until a scan is actually running', async () => {
    renderLibrary([])
    await screen.findByText('Scan library')
    expect(screen.queryByRole('button', { name: /cancel/i })).toBeNull()
  })

  it('asks main to stop the scan when the cancel is pressed', async () => {
    const cancel = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('encore', {
      catalogQuery: (): Promise<ChartRecord[]> => Promise.resolve([]),
      catalogCount: (): Promise<number> => Promise.resolve(0),
      catalogScanCancel: cancel
    })
    render(Library, { onOpenChart: () => {}, onSelectChart: () => {} })
    scanProgress.set(running(40))

    await fireEvent.click(await screen.findByRole('button', { name: /cancel/i }))
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('says the scan was stopped, rather than leaving the last percent on screen', async () => {
    renderLibrary([])
    await screen.findByText('Scan library')
    scanProgress.set(canceled(42))

    // 'done' and 'canceled' both end a scan, and the view used to have only one word for that.
    expect(await screen.findByText(/stopped|canceled|cancelled/i)).toBeTruthy()
    // Not the error banner: the user asked for this.
    expect(screen.queryByText(/Scan failed/)).toBeNull()
  })

  it('reloads the list after a cancel, because the rows it wrote were kept', async () => {
    // The catalog is genuinely bigger than it was when this view last queried it, since a cancelled
    // scan keeps every row it managed to write. Refreshing only on 'done' would leave the user
    // looking at a list that is stale in a way nothing on screen explains.
    let rows: ChartRecord[] = []
    const query = vi.fn(() => Promise.resolve(rows))
    vi.stubGlobal('encore', {
      catalogQuery: query,
      catalogCount: () => Promise.resolve(rows.length)
    })
    render(Library, { onOpenChart: () => {}, onSelectChart: () => {} })
    await waitFor(() => expect(query).toHaveBeenCalled())

    rows = [chart({ path: '/library/Rush - YYZ', name: 'YYZ' })]
    scanProgress.set(canceled(42))

    expect(await screen.findByText('YYZ')).toBeTruthy()
  })

  it('does not let a cancelled scan speak for the whole library in the empty state', async () => {
    // 'scan-found-nothing' means a completed walk found no charts. A cancelled scan never
    // finished looking, so it cannot make that claim.
    settings.set({ ...get(settings), libraryFolders: [{ path: '/songs', isDefault: true }] })
    renderCatalog([])
    await emptyText()
    scanProgress.set(canceled(42))

    const text = await emptyText()
    expect(text).not.toMatch(/found no charts/i)
    expect(text).toMatch(/Scan library/)
  })
})

describe('Library: the table', () => {
  /**
   * The row is a real table row, which is what lets a screen reader read each cell under its
   * column. This pins the count relationship and the names. It does not, and under jsdom
   * cannot, check which columns are hidden at which width: that is `scripts/measure-library.mjs`.
   */
  it('gives every row one cell under every column the header names', async () => {
    // The thumbnail renders as an <img> or as a placeholder <span>, and the version flag is
    // inside the chart cell, so neither branch may add a cell.
    renderLibrary(
      [
        chart({ path: '/library/Rush - YYZ', name: 'YYZ', albumArtMd5: 'a'.repeat(32) }),
        chart({ path: '/library/Rush - Limelight', name: 'Limelight', albumArtMd5: null }),
        chart({ path: '/library/Rush - Xanadu', name: 'Xanadu', albumArtMd5: null })
      ],
      [alternate('/library/Rush - Xanadu')]
    )

    await rowTitled('YYZ')
    const columns = await columnNames()
    // The first is the select-all checkbox and has no words; the last is the health mark, named
    // for a screen reader only.
    expect(columns).toEqual([
      '',
      'Chart',
      'Charter',
      'Length',
      'Difficulty',
      'Plays',
      'Added',
      'Health'
    ])
    expect((await rowTitled('YYZ')).children).toHaveLength(columns.length)
    expect((await rowTitled('Limelight')).children).toHaveLength(columns.length)
    const flagged = await rowTitled('Xanadu')
    await waitFor(() => expect(flagged.querySelector('.badge.version')).not.toBeNull())
    expect(flagged.children).toHaveLength(columns.length)
  })

  it('is a table a screen reader can read: column headers, and a row header per chart', async () => {
    renderLibrary([chart({ path: '/library/Rush - YYZ', name: 'YYZ', artist: 'Rush' })])
    const row = await rowTitled('YYZ')

    expect(screen.getByRole('table')).toBeTruthy()
    expect(screen.getAllByRole('columnheader')).toHaveLength(8)
    // One header cell per row, and it is the chart: that is the cell a screen reader repeats
    // while it walks the others.
    expect(row.querySelectorAll('th[scope="row"]')).toHaveLength(1)
    expect(row.querySelector('th[scope="row"]')?.textContent).toContain('YYZ')
  })

  /**
   * The row's name, which is the chart and not what is drawn in it.
   *
   * The row holds eighteen pips and a health mark, each with a sentence of its own for a screen
   * reader. The control that opens the chart is named for the chart, in the words the row had
   * when it was a button and the ones Explore uses for the same sentence.
   */
  it('names the row for the chart, its artist and its charter', async () => {
    renderLibrary([
      chart({
        path: '/library/Rush - YYZ',
        name: 'YYZ',
        artist: 'Rush',
        charter: 'Skyline',
        instruments: ['guitar', 'bass', 'drums'],
        diffGuitar: 4
      })
    ])
    await rowTitled('YYZ')

    const open = screen.getByRole('button', { name: 'YYZ by Rush, charted by Skyline' })
    expect(open.closest('th')?.getAttribute('scope')).toBe('row')
    expect(open.getAttribute('aria-label')).not.toMatch(/difficulty|Guitar/)
  })

  /**
   * Where the row's text lives now. The length and the charter were chips in a band under the
   * subtitle and are columns again; the version flag is the one chip left, on the title's line.
   */
  it('puts the charter and the length in columns and the flag beside the title', async () => {
    renderLibrary(
      [chart({ path: '/library/Rush - YYZ', name: 'YYZ', charter: 'Skyline' })],
      [alternate('/library/Rush - YYZ')]
    )
    const row = await rowTitled('YYZ')

    expect(row.querySelector('td.c-charter')?.textContent?.trim()).toBe('Skyline')
    expect(row.querySelector('td.c-length')?.textContent?.trim()).toBe('4:33')
    await waitFor(() => expect(row.querySelector('.title-line > .badge.version')).not.toBeNull())
    expect(row.querySelector('.badges')).toBeNull()
  })

  /**
   * The columns a narrow view drops, which only the stylesheet says.
   *
   * jsdom applies none of it, so this reads the rules themselves. What is pinned is the order
   * and the exemption: the column the list is sorted by is never one of the ones that go,
   * because a list in an order nothing on screen shows is a list nobody can check. The widths
   * the steps fall at were measured, not asserted; `scripts/measure-library.mjs` is where.
   */
  it('drops added, then plays, then charter, then length, and never the sorted column', () => {
    const steps = [
      ...librarySource.matchAll(/@container results \(max-width: (\d+)px\) \{([\s\S]*?)\n {2}\}/g)
    ].map((m) => ({ width: Number(m[1]), rule: m[2] }))
    const dropAt = (cell: string): number => {
      const step = steps.find((s) => new RegExp(`\\.${cell}[^{]*\\{\\s*display: none`).test(s.rule))
      if (!step) throw new Error(`no step hides .${cell}`)
      return step.width
    }
    expect(dropAt('c-added')).toBeGreaterThan(dropAt('c-plays'))
    expect(dropAt('c-plays')).toBeGreaterThan(dropAt('c-charter'))
    expect(dropAt('c-charter')).toBeGreaterThan(dropAt('c-length'))
    // The three that can be the sort are hidden only while they are not it. Plays cannot be.
    for (const cell of ['c-added', 'c-charter', 'c-length']) {
      expect(librarySource).toMatch(
        new RegExp(`\\.${cell}:not\\(\\.sorted\\) \\{\\s*display: none`)
      )
    }
    // Nothing ever hides the checkbox, the chart, the difficulty or the health mark.
    for (const cell of ['pick', 'c-chart', 'c-diff', 'c-health']) {
      expect(steps.some((s) => new RegExp(`\\.${cell}\\b`).test(s.rule))).toBe(false)
    }
  })

  /**
   * The difficulty cell against what is drawn in it.
   *
   * `DiffPips` does not shrink: its width is the information it carries. So a cell one pixel
   * short is a group painted over the Plays column rather than a group squeezed, and jsdom can
   * see neither. What can be checked without layout is the arithmetic the cell was sized by,
   * read out of the two sources: six pips and their gaps to a group, three groups and their
   * gaps to a row, and a cell that holds them inside its padding. The realistic regression is a
   * fourth instrument added to the row without the cell being widened.
   */
  it('gives the difficulty cell room for the three groups it draws', () => {
    const number = (text: string, block: string, prop: string): number => {
      const body = new RegExp(`\\n {2}${block} \\{([^}]*)\\}`).exec(text)
      if (!body) throw new Error(`no ${block} rule`)
      const found = new RegExp(`${prop}:\\s*(?:\\d+px )?([\\d.]+)px`).exec(body[1])
      if (!found) throw new Error(`no ${prop} in ${block}`)
      return Number(found[1])
    }
    const slots = Number(/const PIPS = (\d+)/.exec(pipsSource)?.[1])
    const group =
      slots * number(pipsSource, '\\.iconic \\.pip', 'width') +
      (slots - 1) * number(pipsSource, '\\.pips', 'gap')
    const parts = (
      /const ROW_PARTS[^[]*\[([\s\S]*?)\n {2}\]/.exec(librarySource)?.[1].match(/\bkey:/g) ?? []
    ).length
    expect(parts).toBe(3)

    const drawn = parts * group + (parts - 1) * number(librarySource, '\\.diffs', 'gap')
    // `padding: 8px 10px` on every body cell: the second figure is the one on each side.
    const room =
      number(librarySource, '\\.c-diff', 'width') -
      2 * number(librarySource, 'tbody td,\\n {2}tbody th', 'padding')
    expect(drawn).toBe(120)
    expect(room).toBeGreaterThanOrEqual(drawn)
  })

  it('lays the table out with fixed columns, so a long title cannot widen it', () => {
    const rule = /^\s*table\s*\{([^}]*)\}/m.exec(librarySource)
    if (!rule) throw new Error('no `table {…}` rule in Library.svelte')
    expect(rule[1]).toMatch(/table-layout:\s*fixed/)
  })
})

/**
 * The health mark, which is Explore's dot drawn from Encore's own check of the library.
 *
 * What is pinned here is the claim, not the drawing: a mark appears for breakage and for nothing
 * else, and says in words what was found.
 */
describe('Library: the health mark', () => {
  function renderScanned(
    rows: ChartRecord[],
    issues: ChartIssueRow[] | null,
    extra: Record<string, unknown> = {}
  ): StoredReport {
    const report = storedReport(issues)
    vi.stubGlobal('encore', {
      platform: 'linux',
      catalogQuery: (): Promise<ChartRecord[]> => Promise.resolve(rows),
      catalogCount: (): Promise<number> => Promise.resolve(rows.length),
      updatesLast: (): Promise<ChartVerdict[]> => Promise.resolve([]),
      ...report.bridge,
      ...extra
    })
    render(Library, { onOpenChart: () => {}, onSelectChart: () => {} })
    return report
  }

  const dot = (row: HTMLElement): Element | null => row.querySelector('.health .dot')
  const noChart = (chartPath: string): ChartIssueRow => ({
    chartPath,
    kind: 'folder',
    code: 'noChart',
    description: 'no chart file'
  })

  it('marks a chart the check found breakage in, and leaves a clean one bare', async () => {
    renderScanned(LIBRARY, [noChart('/library/Rush - YYZ')])

    await waitFor(async () => expect(dot(await rowTitled('YYZ'))).not.toBeNull())
    expect(dot(await rowTitled('Limelight'))).toBeNull()
  })

  // This chart plays. A mark on it would say something is wrong and offer nothing to do about it.
  it('draws nothing for a chart that only has notes against it', async () => {
    renderScanned(LIBRARY, [
      noChart('/library/Rush - Limelight'),
      {
        chartPath: '/library/Rush - YYZ',
        kind: 'folder',
        code: 'albumArtSize',
        description: 'cover is 2000px'
      }
    ])

    await waitFor(async () => expect(dot(await rowTitled('Limelight'))).not.toBeNull())
    expect(dot(await rowTitled('YYZ'))).toBeNull()
  })

  // The hover has to name who looked. These findings came off this disk, and Explore's wording
  // would tell the user a remote service had read their files.
  it('says Encore found it, never Chorus, and names what it found', async () => {
    renderScanned(LIBRARY, [noChart('/library/Rush - YYZ')])

    await waitFor(async () => expect(dot(await rowTitled('YYZ'))).not.toBeNull())
    const title = dot(await rowTitled('YYZ'))?.getAttribute('title') ?? ''
    expect(title).toContain("Encore's last check found 1 problem in this chart.")
    expect(title).toContain(explainIssue('noChart', undefined, 'linux').label)
    expect(title).not.toContain('Chorus')
  })

  // A library no check has finished on. Every row is bare, which is the same thing a clean
  // library looks like, and Health is where the difference is stated.
  it('draws nothing at all when no check has ever finished', async () => {
    renderScanned(LIBRARY, null)

    expect(await rowTitled('YYZ')).toBeTruthy()
    expect(document.querySelector('.health .dot')).toBeNull()
  })

  // Best effort, like the facets and the play counts. A bridge with no health channel at all
  // is the realistic case: this view must not be the thing that breaks on it.
  it('keeps the list when the marks cannot be read', async () => {
    renderScanned(LIBRARY, [noChart('/library/Rush - YYZ')], {
      healthMarks: (): Promise<never> => Promise.reject(new Error('no channel'))
    })

    expect(await screen.findByText('YYZ')).toBeTruthy()
    expect(screen.getByText('Limelight')).toBeTruthy()
    expect(document.querySelector('.health .dot')).toBeNull()
  })

  it('keeps the list, and draws no mark, on an answer that is not a list of marks', async () => {
    renderScanned(LIBRARY, [noChart('/library/Rush - YYZ')], {
      healthMarks: (): Promise<unknown> => Promise.resolve([{ path: 7, worst: 'awful' }])
    })

    expect(await screen.findByText('YYZ')).toBeTruthy()
    expect(document.querySelector('.health .dot')).toBeNull()
  })

  // One request for the page on screen, naming its rows, and never the whole report: that was
  // one call of up to 24,151 rows on every visit to this view.
  it('asks main about the rows on screen, once, and never for the whole report', async () => {
    const issuesLast = vi.fn(() => Promise.resolve([]))
    const report = renderScanned(LIBRARY, [noChart('/library/Rush - YYZ')], { issuesLast })

    await waitFor(async () => expect(dot(await rowTitled('YYZ'))).not.toBeNull())
    expect(report.marksAsked).toEqual([LIBRARY.map((row) => row.path)])
    expect(report.rowsAsked).toEqual([])
    expect(issuesLast).not.toHaveBeenCalled()
  })

  // A repair made on Health, or a check that finished while this view was open.
  it('asks again when main says the report changed, and redraws the marks', async () => {
    const report = renderScanned(LIBRARY, [noChart('/library/Rush - YYZ')])
    await waitFor(async () => expect(dot(await rowTitled('YYZ'))).not.toBeNull())

    report.issues = [noChart('/library/Rush - Limelight')]
    report.changed()

    await waitFor(async () => expect(dot(await rowTitled('Limelight'))).not.toBeNull())
    expect(dot(await rowTitled('YYZ'))).toBeNull()
    expect(report.marksAsked).toHaveLength(2)
  })
})

/**
 * The verdict a check produced used to live only on the Detail page of the one chart it was run
 * for. This surfaces it where the user actually looks, at the cost of one IPC replay: main keeps
 * every verdict of the session, and `updatesLast` hands them back without a Chorus request.
 */
describe('Library: the version badge', () => {
  /**
   * The flag is a bare `<span>` on the title's line; the class is the only handle.
   *
   * `.badge.version` and not `.badge`: the play count in the Plays column carries `.badge` too,
   * so the first `.badge` in a row can be a number on a chart with no verdict at all.
   */
  function badgeOf(row: HTMLElement): string | null {
    return row.querySelector('.badge.version')?.textContent?.replace(/\s+/g, ' ').trim() ?? null
  }

  it('marks a chart with a cached alternate, and nothing else', async () => {
    renderLibrary(
      [
        chart({ path: '/library/Rush - YYZ', name: 'YYZ' }),
        chart({ path: '/library/Rush - Limelight', name: 'Limelight' }),
        chart({ path: '/library/Rush - Xanadu', name: 'Xanadu' })
      ],
      [alternate('/library/Rush - YYZ'), current('/library/Rush - Limelight')]
    )

    await waitFor(async () => expect(badgeOf(await rowTitled('YYZ'))).not.toBeNull())
    // A `current` verdict is a fact worth no ink in a list, and a chart nobody has checked must
    // not be made to look checked.
    expect(badgeOf(await rowTitled('Limelight'))).toBeNull()
    expect(badgeOf(await rowTitled('Xanadu'))).toBeNull()
  })

  it('costs no Chorus request: the list replays main, it never runs the check', async () => {
    const { updatesCheck, updatesLast } = renderLibrary(
      [chart({ path: '/library/Rush - YYZ', name: 'YYZ' })],
      [alternate('/library/Rush - YYZ')]
    )

    await waitFor(async () => expect(badgeOf(await rowTitled('YYZ'))).not.toBeNull())
    expect(updatesLast).toHaveBeenCalled()
    expect(updatesCheck).not.toHaveBeenCalled()
  })

  it('says "different version", the same claim Detail makes, and never "newer"', async () => {
    renderLibrary(
      [chart({ path: '/library/Rush - YYZ', name: 'YYZ' })],
      [alternate('/library/Rush - YYZ')]
    )

    const text = await waitFor(async () => {
      const found = badgeOf(await rowTitled('YYZ'))
      if (found === null) throw new Error('no badge yet')
      return found
    })
    // Chorus exposes nothing that orders two uploads of a chart, so "newer" would be a claim the
    // data cannot back. Same guard Detail's card has; the badge must not drift on its own.
    expect(text).toMatch(/different version/i)
    expect(text).not.toMatch(/newer|out of date|outdated|update/i)
  })

  it('keeps its accent colour against the rule it shares the element with', () => {
    // Found on screen, not in jsdom: `.badge`, `.mono` and this flag's own class sit on one
    // span, and a `.mono` rule declared later once set --text-3 over the flag's --accent-text
    // at equal specificity. The flag rendered grey while its own comment promised the accent.
    // Pinned on the raw stylesheet, the only place a test can see a rule jsdom never applies:
    // the colour has to come from a selector that outranks a lone `.mono`, and no lone `.badge`
    // or `.mono` rule may set a colour that could take it back.
    const rule = /^\s*\.badge\.mono\.version\s*\{([^}]*)\}/m.exec(librarySource)
    if (!rule) throw new Error('no `.badge.mono.version {…}` rule in Library.svelte')
    expect(rule[1]).toMatch(/color:\s*var\(--accent-text\)/)
    expect(/^\s*\.badge\s*\{/m.test(librarySource)).toBe(false)
    const mono = /^\s*\.mono\s*\{([^}]*)\}/m.exec(librarySource)
    if (!mono) throw new Error('no `.mono {…}` rule in Library.svelte')
    expect(mono[1]).not.toMatch(/color:/)
  })

  it('shows no badge when the replay itself fails, rather than failing the list', async () => {
    vi.stubGlobal('encore', {
      catalogQuery: (): Promise<ChartRecord[]> =>
        Promise.resolve([chart({ path: '/library/Rush - YYZ', name: 'YYZ' })]),
      catalogCount: (): Promise<number> => Promise.resolve(1),
      updatesLast: () => Promise.reject(new Error('ipc gone'))
    })
    render(Library, { onOpenChart: () => {}, onSelectChart: () => {} })

    const row = await rowTitled('YYZ')
    expect(badgeOf(row)).toBeNull()
  })
})

/**
 * The filters behind the Filter button, the sort among them, and what reaches the catalog.
 *
 * Every assertion here is about the filter that reaches the catalog, never about what the list
 * came back with: the query is paged, so what these controls are worth depends entirely on the
 * database being asked the right question. The ordering itself is proved in
 * main/catalog/queries.test.ts, against a real SQLite catalog and across page boundaries.
 *
 * NOT COVERED, AND NOT COVERABLE HERE: jsdom computes no layout. Nothing below can tell you that
 * the panel opens over the list without moving it, that the tabs fit on one line, or how tall
 * the header is. `scripts/measure-library.mjs` measures those in a real engine.
 */
describe('Library: the filters', () => {
  const FACETS = {
    artists: ['Iron Maiden', 'Rush'],
    genres: ['Metal', 'Rock'],
    charters: ['Metalhead', 'Skyline'],
    years: [1990, 1981]
  }

  /**
   * Renders the view and hands back every filter the catalog was queried with, in order.
   *
   * Both `catalogQuery` and `catalogCount` are asked the same question, so only the query's is
   * recorded; `lastFilter` is what the controls under test actually produced.
   */
  function renderWithFilters(
    rows: ChartRecord[] = [],
    facets: typeof FACETS | null = FACETS
  ): { filters: CatalogFilter[]; lastFilter: () => CatalogFilter } {
    const filters: CatalogFilter[] = []
    vi.stubGlobal('encore', {
      catalogQuery: (f: CatalogFilter): Promise<ChartRecord[]> => {
        filters.push(f)
        return Promise.resolve(rows)
      },
      catalogCount: (): Promise<number> => Promise.resolve(rows.length),
      catalogFacets: (): Promise<typeof FACETS> =>
        facets ? Promise.resolve(facets) : Promise.reject(new Error('ipc gone')),
      updatesLast: () => Promise.resolve([])
    })
    render(Library, { onOpenChart: () => {}, onSelectChart: () => {} })
    return { filters, lastFilter: () => filters[filters.length - 1] }
  }

  /** Waits until a filter matching `match` has been sent, and returns it. */
  async function sentFilter(
    filters: CatalogFilter[],
    match: (f: CatalogFilter) => boolean
  ): Promise<CatalogFilter> {
    return waitFor(() => {
      const hit = [...filters].reverse().find(match)
      if (!hit) throw new Error(`no filter sent matching that predicate`)
      return hit
    })
  }

  const picker = (label: string): HTMLSelectElement =>
    screen.getByLabelText(label) as HTMLSelectElement

  it('keeps every picker behind one button, and out of the document until it is pressed', async () => {
    renderWithFilters()
    // The three rows of pickers that used to sit above the list on every visit.
    expect(screen.queryByLabelText('Filter by artist')).toBeNull()
    expect(screen.queryByLabelText('Filter by album')).toBeNull()
    expect(screen.queryByLabelText('Sort by')).toBeNull()
    const button = screen.getByRole('button', { name: /^Filter/ })
    expect(button.getAttribute('aria-expanded')).toBe('false')

    await fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    // Every filter the three rows held is still reachable from here.
    for (const label of [
      'Filter by artist',
      'Filter by album',
      'Filter by genre',
      'Filter by charter',
      'Earliest year',
      'Latest year',
      'Shortest length, in minutes',
      'Longest length, in minutes',
      'Sort by'
    ]) {
      expect(screen.getByLabelText(label)).toBeTruthy()
    }
    expect(panelButton('No plays recorded')).toBeTruthy()
    expect(panelButton('Favourites')).toBeTruthy()

    await fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByLabelText('Filter by artist')).toBeNull()
  })

  // The sentence that used to sit between the filters and the first chart on every visit.
  it('draws no explanatory sentence above the list', async () => {
    renderWithFilters([chart({ path: '/library/YYZ', name: 'YYZ' })])
    await rowTitled('YYZ')
    expect(screen.queryByText(/as Clone Hero sees it/)).toBeNull()
    expect(document.querySelector('.intro')).toBeNull()
    expect(document.querySelector('.caveat')).toBeNull()
  })

  it('offers only values the catalog holds, plus an "any" option', async () => {
    renderWithFilters()
    await openFilters()
    await waitFor(() =>
      expect([...picker('Filter by artist').options].map((o) => o.textContent?.trim())).toEqual([
        'Any artist',
        'Iron Maiden',
        'Rush'
      ])
    )
    expect([...picker('Filter by genre').options].map((o) => o.value)).toEqual([
      '',
      'Metal',
      'Rock'
    ])
    expect([...picker('Filter by charter').options].map((o) => o.value)).toEqual([
      '',
      'Metalhead',
      'Skyline'
    ])
    // Newest first: someone scanning for a decade is reading down from the present.
    expect([...picker('Earliest year').options].map((o) => o.value)).toEqual(['', '1990', '1981'])
  })

  // Album has no picker on purpose. At 154 distinct albums across 222 charts, a dropdown of them
  // is a dropdown of the library.
  it('gives album a text box rather than a picker', async () => {
    renderWithFilters()
    await openFilters()
    expect(screen.getByLabelText('Filter by album').tagName).toBe('INPUT')
    expect(screen.queryByLabelText('Any album')).toBeNull()
  })

  it('asks the catalog for the picked artist, genre and charter', async () => {
    const { filters } = renderWithFilters()
    await openFilters()
    await waitFor(() => expect(picker('Filter by artist').options).toHaveLength(3))

    await fireEvent.change(picker('Filter by artist'), { target: { value: 'Rush' } })
    expect((await sentFilter(filters, (f) => f.artist === 'Rush')).artist).toBe('Rush')

    await fireEvent.change(picker('Filter by genre'), { target: { value: 'Rock' } })
    const both = await sentFilter(filters, (f) => f.genre === 'Rock')
    // The picks accumulate rather than replacing each other.
    expect(both.artist).toBe('Rush')
  })

  it('sends the album as typed, and the length range in milliseconds', async () => {
    const { filters } = renderWithFilters()
    await openFilters()
    await fireEvent.input(screen.getByLabelText('Filter by album'), {
      target: { value: 'Moving' }
    })
    expect((await sentFilter(filters, (f) => f.album === 'Moving')).album).toBe('Moving')

    await fireEvent.input(screen.getByLabelText('Shortest length, in minutes'), {
      target: { value: '3' }
    })
    await fireEvent.input(screen.getByLabelText('Longest length, in minutes'), {
      target: { value: '6' }
    })
    const ranged = await sentFilter(filters, (f) => f.lengthMaxMs === 360_000)
    expect(ranged.lengthMinMs).toBe(180_000)
  })

  it('sends a year range from the two pickers', async () => {
    const { filters } = renderWithFilters()
    await openFilters()
    await waitFor(() => expect(picker('Earliest year').options).toHaveLength(3))
    await fireEvent.change(picker('Earliest year'), { target: { value: '1981' } })
    await fireEvent.change(picker('Latest year'), { target: { value: '1990' } })
    const ranged = await sentFilter(filters, (f) => f.yearMax === 1990)
    expect(ranged.yearMin).toBe(1981)
  })

  it('sends a sort and a direction, which is what makes it a sort of the library', async () => {
    const { filters } = renderWithFilters()
    await openFilters()
    await fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'length' } })
    const sorted = await sentFilter(filters, (f) => f.sort === 'length')
    // Ascending until the user says otherwise, and the direction only travels with a sort.
    expect(sorted.direction).toBe('asc')

    await fireEvent.click(screen.getByRole('button', { name: 'Longest first' }))
    expect((await sentFilter(filters, (f) => f.direction === 'desc')).sort).toBe('length')
  })

  it('names both directions in the words of the column being sorted', async () => {
    renderWithFilters()
    await openFilters()
    // No sort chosen means no direction to state, so the pair is not there to be pressed.
    expect(screen.queryByRole('group', { name: 'Sort direction' })).toBeNull()

    await fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'year' } })
    expect(screen.getByRole('button', { name: 'Oldest first' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Newest first' })).toBeTruthy()

    await fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'title' } })
    expect(screen.getByRole('button', { name: 'A to Z' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Oldest first' })).toBeNull()
  })

  it('offers every sort the catalog has, including the three with no column', async () => {
    renderWithFilters()
    await openFilters()
    const options = [...(screen.getByLabelText('Sort by') as HTMLSelectElement).options].map(
      (o) => o.value
    )
    expect(options).toEqual(['', 'title', 'artist', 'album', 'charter', 'year', 'length', 'added'])
  })

  it('offers nothing to clear until something is set, then clears all of it', async () => {
    const { filters } = renderWithFilters()
    await openFilters()
    expect(screen.queryByRole('button', { name: /clear filters/i })).toBeNull()

    await fireEvent.input(screen.getByLabelText('Filter by album'), { target: { value: 'Live' } })
    await fireEvent.click(screen.getByRole('button', { name: 'No plays recorded' }))
    const clear = await screen.findByRole('button', { name: /clear filters/i })
    // The count says how much is about to be undone, so pressing it is not a guess.
    expect(clear.textContent).toContain('2')

    await fireEvent.click(clear)
    const cleared = await sentFilter(filters, (f) => f.album === undefined && !f.neverPlayed)
    expect(cleared.search).toBe('')
    expect(screen.queryByRole('button', { name: /clear filters/i })).toBeNull()
  })

  // A sort hides nothing, so clearing the filters must not throw it away as well.
  it('leaves the sort alone when the filters are cleared', async () => {
    const { filters } = renderWithFilters()
    await openFilters()
    await fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'year' } })
    await fireEvent.input(screen.getByLabelText('Filter by album'), { target: { value: 'Live' } })
    await fireEvent.click(await screen.findByRole('button', { name: /clear filters/i }))

    const cleared = await sentFilter(filters, (f) => f.album === undefined && f.sort === 'year')
    expect(cleared.sort).toBe('year')
  })

  it('counts the matches against the whole catalog once something is filtering', async () => {
    vi.stubGlobal('encore', {
      catalogQuery: (f: CatalogFilter): Promise<ChartRecord[]> =>
        Promise.resolve(f.album ? [] : []),
      catalogCount: (f: CatalogFilter): Promise<number> => Promise.resolve(f.album ? 3 : 222),
      catalogFacets: () => Promise.resolve(FACETS),
      updatesLast: () => Promise.resolve([])
    })
    render(Library, { onOpenChart: () => {}, onSelectChart: () => {} })
    // Unfiltered, a ratio of the library to itself says nothing.
    expect(await screen.findByText(/^222 charts$/)).toBeTruthy()

    await openFilters()
    await fireEvent.input(screen.getByLabelText('Filter by album'), { target: { value: 'Live' } })
    expect(await screen.findByText(/^3 of 222 charts$/)).toBeTruthy()
  })

  /**
   * The play history only covers the time Encore has been watching Clone Hero, which the schema's
   * own comment asks any UI offering this filter to say out loud.
   */
  it('does not claim a chart was never played, only that no play was recorded', async () => {
    renderWithFilters()
    await openFilters()
    const toggle = screen.getByRole('button', { name: 'No plays recorded' })
    expect(toggle.textContent).not.toMatch(/never/i)

    // The caveat is not hidden in a tooltip: a user reading a short list has drawn a conclusion
    // before they would hover anything.
    expect(document.querySelector('.caveat')).toBeNull()
    await fireEvent.click(toggle)
    const caveat = await waitFor(() => {
      const found = document.querySelector('.caveat')
      if (!found) throw new Error('no caveat shown')
      return found
    })
    expect(caveat.textContent).toMatch(/score files/i)
  })

  /**
   * The favourites toggle, which has to be the catalog's answer rather than the view's.
   *
   * The list is paged, so picking the hearted rows out of the hundred on screen is not picking
   * them out of the library. What jsdom can pin is that the filter leaves for main; that it is
   * one filter over the whole library is pinned in SQL, in catalog/favourites.test.ts.
   */
  it('asks the catalog for favourites only while the toggle is pressed', async () => {
    const { filters } = renderWithFilters()
    await openFilters()
    const toggle = panelButton('Favourites')
    await fireEvent.click(toggle)
    await sentFilter(filters, (f) => f.favouritesOnly === true)
    await fireEvent.click(toggle)
    await sentFilter(filters, (f) => f.favouritesOnly === undefined)
  })

  // A favourite is kept for the chart, not for the copy of it on disk, so this list is the
  // favourites the library HOLDS. Said out loud, for the reason the play caveat beside it is:
  // a list named after something that quietly omits part of it is the misleading half.
  it('says that a favourite it cannot list is still a favourite', async () => {
    renderWithFilters()
    await openFilters()
    expect(document.querySelector('.caveat')).toBeNull()
    await fireEvent.click(panelButton('Favourites'))
    const caveat = await waitFor(() => {
      const found = document.querySelector('.caveat')
      if (!found) throw new Error('no caveat shown')
      return found
    })
    expect(caveat.textContent).toMatch(/hearted on Chorus/i)
  })

  it('asks for neverPlayed only while the toggle is pressed', async () => {
    const { filters } = renderWithFilters()
    await openFilters()
    const toggle = screen.getByRole('button', { name: 'No plays recorded' })
    await fireEvent.click(toggle)
    await sentFilter(filters, (f) => f.neverPlayed === true)
    await fireEvent.click(toggle)
    await sentFilter(filters, (f) => f.neverPlayed === undefined)
  })

  // Best effort, like the version badges: a bar that cannot be populated must not take the list
  // down with it, and the typed filters still work without any facets at all.
  it('still renders the list and the typed filters when the facets call fails', async () => {
    const { filters } = renderWithFilters([chart({ path: '/library/YYZ', name: 'YYZ' })], null)
    expect(await screen.findByText('YYZ')).toBeTruthy()
    await openFilters()
    await waitFor(() => expect(picker('Filter by artist').options).toHaveLength(1))

    await fireEvent.input(screen.getByLabelText('Filter by album'), { target: { value: 'Moving' } })
    expect((await sentFilter(filters, (f) => f.album === 'Moving')).album).toBe('Moving')
  })

  /**
   * Opening a chart destroys this view, the way every navigation does. Explore's search store
   * solves exactly this and for the same reason; the filters are worth more than a query, since
   * losing it costs the user the set of charts they had narrowed to with nothing saying why.
   */
  it('keeps the filters and the sort across a Detail round trip', async () => {
    const first = renderWithFilters()
    await openFilters()
    await waitFor(() => expect(picker('Filter by artist').options).toHaveLength(3))
    await fireEvent.change(picker('Filter by artist'), { target: { value: 'Rush' } })
    await fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'year' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Newest first' }))
    await sentFilter(first.filters, (f) => f.direction === 'desc')

    cleanup()
    const second = renderWithFilters()
    // The chips say so before the panel is opened, which is the point of them: the list is
    // narrowed and the controls that narrowed it are behind a button.
    expect(screen.getByText('Artist: Rush')).toBeTruthy()
    expect(screen.getByText('Sorted by year, newest first')).toBeTruthy()
    await openFilters()

    // The controls come back set, and immediately: the restored value is kept among the options
    // even before the facets have been fetched, so the panel never reads "any artist" while the
    // list is narrowed to one.
    expect(picker('Filter by artist').value).toBe('Rush')
    expect((screen.getByLabelText('Sort by') as HTMLSelectElement).value).toBe('year')
    expect(screen.getByRole('button', { name: 'Newest first' }).getAttribute('aria-pressed')).toBe(
      'true'
    )
    // ...and the first query after the remount asks for them, rather than for the whole library.
    const reload = await waitFor(() => {
      if (!second.filters.length) throw new Error('no query yet')
      return second.filters[0]
    })
    expect(reload).toMatchObject({ artist: 'Rush', sort: 'year', direction: 'desc', offset: 0 })
  })
})

/**
 * A filter on something the row does not show is a filter on something the user cannot see, and
 * a sort by a column that is not on screen is a list in an order nobody can check.
 */
describe('Library: the filterable fields on a row', () => {
  it('shows the artist, album and genre it filters on, and the year it sorts by', async () => {
    renderLibrary([
      chart({
        path: '/library/Rush - YYZ',
        name: 'YYZ',
        artist: 'Rush',
        album: 'Moving Pictures',
        genre: 'Rock',
        year: 1981,
        charter: 'Skyline',
        songLength: 265_000
      })
    ])

    const row = await rowTitled('YYZ')
    const text = (row.textContent ?? '').replace(/\s+/g, ' ')
    // The year sits in this line rather than in a column, which is where Explore's row puts it
    // and what took a fixed track off the end of this one. It is still on screen, which is all
    // the sort needs: ordering a list by something invisible is the failure being avoided.
    expect(text).toContain('Rush · Moving Pictures · 1981 · Rock')
    expect(text).toContain('Skyline')
    // 265 seconds. Length was already on the row before the sort existed; this pins it there.
    expect(text).toContain('4:25')
  })

  it('drops an absent field and its separator instead of leaving a gap', async () => {
    renderLibrary([
      chart({ path: '/library/x', name: 'Unknown', artist: 'Rush', album: null, genre: null })
    ])

    const meta = (await rowTitled('Unknown')).querySelector('.meta')
    expect(meta?.textContent?.trim()).toBe('Rush')
  })

  // The year is one of the four fields on that line and goes the same way the other three do.
  // A chart with no year must not leave a stray separator behind it.
  it('drops the year and its separator for a chart with no year', async () => {
    renderLibrary([
      chart({ path: '/library/y', name: 'Undated', artist: 'Rush', genre: 'Rock', year: null })
    ])

    const meta = (await rowTitled('Undated')).querySelector('.meta')
    expect(meta?.textContent?.trim()).toBe('Rush · Rock')
  })
})

/**
 * Play counts on the rows.
 *
 * Two things are worth pinning and one is not. The two: that the whole page's badges cost ONE
 * `playSummaries` call rather than one per row, and that a row with no record grows no badge,
 * because a zero here would read as "you have never played this" when the truth is "Encore was
 * not watching". The one that is not: how the badge looks beside the version badge, which jsdom
 * cannot see.
 */
describe('Library: play counts', () => {
  const CHECKSUM_A = 'a'.repeat(32)
  const CHECKSUM_B = 'b'.repeat(32)

  const summary = (over: Partial<ChartPlaySummary> & { checksum: string }): ChartPlaySummary => ({
    timesPlayed: 1,
    bestScore: null,
    bestStars: null,
    bestAccuracy: null,
    everFc: false,
    lastPlayedAt: null,
    ...over
  })

  const watching = (over: Partial<PlayDataStatus> = {}): PlayDataStatus => ({
    available: true,
    reason: 'ok',
    path: '/home/player/.clonehero/scorestats.json',
    playCount: 9,
    ...over
  })

  /**
   * A catalog that pages, so "once per page" is a question this file can ask.
   *
   * `pages` is served in order: the first `load()` gets the first entry, each "Load more" the
   * next. `total` is the sum, which is what keeps the Load more button on screen.
   */
  function renderPaged(
    pages: ChartRecord[][],
    summaries: ChartPlaySummary[],
    status: PlayDataStatus = watching(),
    // Null leaves `playLifetime` off the bridge entirely, which is the shape every test written
    // before the score files were read gives it. Those tests are the regression guard for the
    // fallback: with no lifetime channel a row's badge is still Encore's own count.
    lifetimeCharts: ChartLifetime[] | null = null
  ): {
    playSummaries: ReturnType<typeof vi.fn>
    playStatus: ReturnType<typeof vi.fn>
    playLifetime: ReturnType<typeof vi.fn>
  } {
    const total = pages.reduce((n, page) => n + page.length, 0)
    const playSummaries = vi.fn((checksums: string[]) =>
      Promise.resolve(summaries.filter((s) => checksums.includes(s.checksum)))
    )
    const playStatus = vi.fn(() => Promise.resolve(status))
    const playLifetime = vi.fn((checksums: string[]): Promise<LifetimeScores> =>
      Promise.resolve(scores(lifetimeCharts ?? [], checksums))
    )
    vi.stubGlobal('encore', {
      catalogQuery: (f: CatalogFilter): Promise<ChartRecord[]> => {
        // The view asks by offset; the page index is the offset over the page size it used.
        const index = pages.findIndex(
          (_page, i) => f.offset === pages.slice(0, i).reduce((n, p) => n + p.length, 0)
        )
        return Promise.resolve(index === -1 ? [] : pages[index])
      },
      catalogCount: (): Promise<number> => Promise.resolve(total),
      updatesLast: () => Promise.resolve([]),
      playStatus,
      playSummaries,
      ...(lifetimeCharts === null ? {} : { playLifetime })
    })
    render(Library, { onOpenChart: () => {}, onSelectChart: () => {} })
    return { playSummaries, playStatus, playLifetime }
  }

  /** One chart as Clone Hero's own table holds it. */
  const lifetimeChart = (over: Partial<ChartLifetime> & { checksum: string }): ChartLifetime => ({
    lifetimePlays: 1,
    observedPlays: 0,
    everPlayed: true,
    best: null,
    unconfirmedRows: 0,
    ...over
  })

  const lifetimeBest = (score: number, percent: number): ChartLifetime['best'] => ({
    variant: 2,
    difficulty: 3,
    difficultyName: 'Expert',
    percent,
    stars: 5,
    isFullCombo: false,
    playbackSpeed: 100,
    score,
    scoreWithoutCleanPlayBonus: score - 1000
  })

  /** The channel's answer: rows narrowed to the request, totals always over everything. */
  const scores = (rows: ChartLifetime[], checksums: string[]): LifetimeScores => ({
    status: {
      available: rows.length > 0,
      reason: rows.length > 0 ? 'ok' : 'noFile',
      scoreDataPath: '/home/player/.config/unity3d/srylain Inc_/Clone Hero/scoredata.bin',
      scoresExtPath: '/home/player/.config/unity3d/srylain Inc_/Clone Hero/scoresext.bin',
      lastImportAt: rows.length > 0 ? '2026-09-12T10:00:00.000Z' : null,
      usedBackup: false,
      pairRefused: false,
      folderSource: 'probe' as const
    },
    totals: {
      charts: rows.length,
      lifetimePlays: rows.reduce((n, r) => n + r.lifetimePlays, 0),
      chartsInLibrary: rows.length,
      chartsNotInLibrary: 0,
      chartsWithUnconfirmedRows: rows.filter((r) => r.unconfirmedRows > 0).length,
      bestScore: null,
      observedPlays: rows.reduce((n, r) => n + r.observedPlays, 0),
      observedCharts: rows.filter((r) => r.observedPlays > 0).length
    },
    charts: rows.filter((r) => checksums.includes(r.checksum))
  })

  /**
   * What a row's Plays cell says, and only that.
   *
   * The text is what a screen reader gets, and it is the whole claim: "12 PLAYS". The word is
   * hidden from the eye, because the column's header already says it, so what is drawn is the
   * figure alone. `.badge.plays` and not `.badge`: the version flag carries `.badge` too.
   */
  function badgesOf(row: HTMLElement): string[] {
    return [...row.querySelectorAll('.badge.plays')].map((b) =>
      (b.textContent ?? '').replace(/\s+/g, ' ').trim()
    )
  }

  it('asks once for the whole page, not once per row', async () => {
    const rows = Array.from({ length: 8 }, (_, i) =>
      chart({
        path: `/library/chart-${i}`,
        name: `Chart ${i}`,
        cloneHeroChecksum: String(i).repeat(32).slice(0, 32)
      })
    )
    const { playSummaries } = renderPaged([rows], [])

    await rowTitled('Chart 7')
    await waitFor(() => expect(playSummaries).toHaveBeenCalledTimes(1))
    // Eight rows, one call, eight checksums in it.
    expect(playSummaries.mock.calls[0][0]).toHaveLength(8)
  })

  it('asks once more per page appended, with only that page in the batch', async () => {
    const first = [chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A })]
    const second = [chart({ path: '/library/two', name: 'Two', cloneHeroChecksum: CHECKSUM_B })]
    const { playSummaries } = renderPaged(
      [first, second],
      [summary({ checksum: CHECKSUM_A, timesPlayed: 3 }), summary({ checksum: CHECKSUM_B })]
    )

    await rowTitled('One')
    await waitFor(() => expect(playSummaries).toHaveBeenCalledTimes(1))
    await fireEvent.click(await screen.findByRole('button', { name: /load more/i }))
    await rowTitled('Two')
    await waitFor(() => expect(playSummaries).toHaveBeenCalledTimes(2))

    expect(playSummaries.mock.calls[1][0]).toEqual([CHECKSUM_B])
    // The first page keeps its badge: appending must extend the map, not replace it.
    await waitFor(() =>
      expect(badgesOf(document.querySelector('.row') as HTMLElement)).toContain('3 PLAYS')
    )
  })

  it('asks the gate once for the whole visit, not once per page', async () => {
    const first = [chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A })]
    const second = [chart({ path: '/library/two', name: 'Two', cloneHeroChecksum: CHECKSUM_B })]
    const { playStatus } = renderPaged([first, second], [])

    await rowTitled('One')
    await fireEvent.click(await screen.findByRole('button', { name: /load more/i }))
    await rowTitled('Two')
    await waitFor(() => expect(playStatus).toHaveBeenCalledTimes(1))
  })

  it('never asks for summaries when the gate says nothing is recorded', async () => {
    const { playSummaries } = renderPaged(
      [[chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A })]],
      [],
      watching({ available: false, playCount: 0 })
    )

    await rowTitled('One')
    // Given a moment to have made the call it must not make.
    await waitFor(() => expect(document.querySelector('.row')).not.toBeNull())
    expect(playSummaries).not.toHaveBeenCalled()
  })

  it('badges a played chart with its count and leaves an unplayed one bare', async () => {
    renderPaged(
      [
        [
          chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A }),
          chart({ path: '/library/two', name: 'Two', cloneHeroChecksum: CHECKSUM_B })
        ]
      ],
      [summary({ checksum: CHECKSUM_A, timesPlayed: 12 })]
    )

    const played = await rowTitled('One')
    await waitFor(() => expect(badgesOf(played)).toEqual(['12 PLAYS']))
    // Nothing at all on the row with no record. A "0 PLAYS" here would be the claim this whole
    // feature has to avoid making.
    expect(badgesOf(await rowTitled('Two'))).toEqual([])
  })

  it('says PLAY, not PLAYS, for a single play', async () => {
    renderPaged(
      [[chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A })]],
      [summary({ checksum: CHECKSUM_A, timesPlayed: 1 })]
    )
    await waitFor(async () => expect(badgesOf(await rowTitled('One'))).toEqual(['1 PLAY']))
  })

  it('draws the figure in the Plays column and hides the word the header already says', async () => {
    renderPaged(
      [[chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A })]],
      [summary({ checksum: CHECKSUM_A, timesPlayed: 4 })]
    )
    const row = await rowTitled('One')
    await waitFor(() => expect(badgesOf(row)).toEqual(['4 PLAYS']))
    const badge = row.querySelector('td.c-plays .badge.plays')
    if (!badge) throw new Error('the count is not in the Plays column')
    expect(badge.querySelector('.sr-only')?.textContent?.trim()).toBe('PLAYS')
    expect(row.children).toHaveLength((await columnNames()).length)
  })

  it('carries the best score, the combo and the window in the badge hover text', async () => {
    renderPaged(
      [[chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A })]],
      [
        summary({
          checksum: CHECKSUM_A,
          timesPlayed: 4,
          bestScore: 654_321,
          bestAccuracy: 0.9812,
          everFc: true,
          lastPlayedAt: '2026-09-01T20:00:00.0000000Z'
        })
      ]
    )
    const badge = await waitFor(() => {
      const found = document.querySelector('.badge.plays')
      if (!found) throw new Error('no play badge yet')
      return found
    })
    const title = badge.getAttribute('title') ?? ''
    expect(title).toContain('Best score 654,321 at 98.1%')
    expect(title).toContain('Full combo at least once.')
    expect(title).toContain('Counted only from when Encore started watching Clone Hero.')
  })

  /** The Plays column's own header, which is where a blank in that column is explained. */
  const playsHeader = (): string =>
    document.querySelector('thead th.c-plays')?.getAttribute('title') ?? ''

  // This was a sentence above the list, on screen for the whole visit. It is on the column it
  // explains now, and the cell does the rest by drawing nothing where there is no record.
  it('says on the Plays header what window the counts cover, not in a line above the list', async () => {
    renderPaged([[chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A })]], [])

    await waitFor(() =>
      expect(playsHeader()).toContain(
        'Play counts start from when Encore began watching Clone Hero'
      )
    )
    expect(document.querySelector('.caveat')).toBeNull()
  })

  it('leaves the never-played filter to say it, rather than saying it twice', async () => {
    renderPaged([[chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A })]], [])
    await rowTitled('One')

    await openFilters()
    await fireEvent.click(screen.getByRole('button', { name: 'No plays recorded' }))
    await waitFor(() => {
      const caveats = [...document.querySelectorAll('.caveat')]
      expect(caveats).toHaveLength(1)
      expect(caveats[0].textContent).toContain('is in this list too')
    })
  })

  it('keeps the list when the play calls fail, because the badges are an addition to it', async () => {
    vi.stubGlobal('encore', {
      catalogQuery: (): Promise<ChartRecord[]> =>
        Promise.resolve([
          chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A })
        ]),
      catalogCount: (): Promise<number> => Promise.resolve(1),
      updatesLast: () => Promise.resolve([]),
      playStatus: () => Promise.reject(new Error('no handler'))
    })
    render(Library, { onOpenChart: () => {}, onSelectChart: () => {} })

    const row = await rowTitled('One')
    expect(badgesOf(row)).toEqual([])
    expect(document.querySelector('.caveat')).toBeNull()
  })

  /**
   * The second record on a row.
   *
   * A row is dense enough that a second badge beside the first would be two numbers to tell
   * apart while scanning, and the obvious reading of two numbers side by side is the one this
   * feature must not invite: they are not addends. So there is one badge, it prefers Clone
   * Hero's own count because that is the superset, and the hover says which record answered.
   */
  const CHECKSUM_C = 'c'.repeat(32)

  it('badges a chart Encore never watched but Clone Hero has a record of', async () => {
    // The case that drew nothing at all before: no row in Encore's log, a full record in the
    // game's own table. This is most of a long-time player's library.
    renderPaged(
      [[chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A })]],
      [],
      watching(),
      [lifetimeChart({ checksum: CHECKSUM_A, lifetimePlays: 40 })]
    )
    await waitFor(async () => expect(badgesOf(await rowTitled('One'))).toEqual(['40 PLAYS']))
  })

  it('shows the lifetime count, not the observed one, and never both', async () => {
    renderPaged(
      [[chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A })]],
      [summary({ checksum: CHECKSUM_A, timesPlayed: 3 })],
      watching(),
      [lifetimeChart({ checksum: CHECKSUM_A, lifetimePlays: 40, observedPlays: 3 })]
    )
    const row = await rowTitled('One')

    await waitFor(() => expect(badgesOf(row)).toEqual(['40 PLAYS']))
    // 40 + 3 is not a number that means anything: Clone Hero counted those three too.
    expect(badgesOf(row)).not.toContain('43 PLAYS')
    expect(row.querySelectorAll('.badge.plays')).toHaveLength(1)
  })

  it('says how many of the count Encore saw, as a share of it rather than beside it', async () => {
    renderPaged(
      [[chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A })]],
      [summary({ checksum: CHECKSUM_A, timesPlayed: 3, lastPlayedAt: '2026-09-01T20:00:00Z' })],
      watching(),
      [
        lifetimeChart({
          checksum: CHECKSUM_A,
          lifetimePlays: 40,
          observedPlays: 3,
          best: lifetimeBest(665_629, 98)
        })
      ]
    )
    const badge = await waitFor(() => {
      const found = document.querySelector('.badge.plays')
      if (!found?.getAttribute('title')?.includes('Clone Hero')) throw new Error('not yet')
      return found
    })
    const title = badge.getAttribute('title') ?? ''

    expect(title).toContain("Clone Hero's own count, over every play you have made")
    expect(title).toContain('Best score 665,629 at 98%')
    expect(title).toContain('Encore watched 3 of them happen')
    expect(title).not.toContain('Encore watched 3 plays.')
  })

  it('keeps the count and withholds the score for a chart with only an unreadable row', async () => {
    // The 21 charts in the owner's library that carry a variant nobody has decoded. The play
    // count is a record of real plays and stands; the score is on a scale nothing has checked.
    renderPaged(
      [[chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A })]],
      [],
      watching(),
      [
        lifetimeChart({
          checksum: CHECKSUM_A,
          lifetimePlays: 7,
          best: null,
          unconfirmedRows: 1
        })
      ]
    )
    const badge = await waitFor(() => {
      const found = document.querySelector('.badge.plays')
      if (!found) throw new Error('no badge yet')
      return found
    })

    expect(badge.textContent?.replace(/\s+/g, ' ').trim()).toBe('7 PLAYS')
    const title = badge.getAttribute('title') ?? ''
    expect(title).toContain('on a scale Encore cannot read')
    expect(title).toContain('The play count is unaffected')
    expect(title).not.toContain('Best score')
    // Not a fault in the user's data, and not worded as one.
    expect(title).not.toMatch(/\b(corrupt|invalid|error|failed)\b/i)
  })

  it('says PLAYED, never 0 PLAYS, for a record with no count behind it', async () => {
    renderPaged(
      [[chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A })]],
      [],
      watching(),
      [lifetimeChart({ checksum: CHECKSUM_A, lifetimePlays: 0, everPlayed: true })]
    )
    await waitFor(async () => expect(badgesOf(await rowTitled('One'))).toEqual(['PLAYED']))
  })

  it('falls back to the Encore count for a chart Clone Hero has no record of', async () => {
    renderPaged(
      [
        [
          chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A }),
          chart({ path: '/library/two', name: 'Two', cloneHeroChecksum: CHECKSUM_B }),
          chart({ path: '/library/three', name: 'Three', cloneHeroChecksum: CHECKSUM_C })
        ]
      ],
      [summary({ checksum: CHECKSUM_B, timesPlayed: 2 })],
      watching(),
      [lifetimeChart({ checksum: CHECKSUM_A, lifetimePlays: 40 })]
    )

    await waitFor(async () => expect(badgesOf(await rowTitled('One'))).toEqual(['40 PLAYS']))
    expect(badgesOf(await rowTitled('Two'))).toEqual(['2 PLAYS'])
    // Neither record has it, so nothing at all: a zero would be the claim this must not make.
    expect(badgesOf(await rowTitled('Three'))).toEqual([])
  })

  it('asks the lifetime channel once per page, with that page in the batch', async () => {
    const first = [chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A })]
    const second = [chart({ path: '/library/two', name: 'Two', cloneHeroChecksum: CHECKSUM_B })]
    const { playLifetime } = renderPaged([first, second], [], watching(), [
      lifetimeChart({ checksum: CHECKSUM_A, lifetimePlays: 40 }),
      lifetimeChart({ checksum: CHECKSUM_B, lifetimePlays: 2 })
    ])

    await rowTitled('One')
    await waitFor(() => expect(playLifetime).toHaveBeenCalledTimes(1))
    await fireEvent.click(await screen.findByRole('button', { name: /load more/i }))
    await rowTitled('Two')
    await waitFor(() => expect(playLifetime).toHaveBeenCalledTimes(2))

    expect(playLifetime.mock.calls[1][0]).toEqual([CHECKSUM_B])
    // The first page keeps its badge: appending extends the map rather than replacing it.
    await waitFor(() =>
      expect(badgesOf(document.querySelector('.row') as HTMLElement)).toContain('40 PLAYS')
    )
  })

  it('asks Clone Hero even when Encore has watched nothing at all', async () => {
    // The two are separate records with separate statuses. Gating the score files on Encore's
    // own log would hide a year of counts from exactly the user who just installed Encore.
    const { playLifetime } = renderPaged(
      [[chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A })]],
      [],
      watching({ available: false, playCount: 0 }),
      [lifetimeChart({ checksum: CHECKSUM_A, lifetimePlays: 40 })]
    )

    await waitFor(() => expect(playLifetime).toHaveBeenCalledTimes(1))
    await waitFor(async () => expect(badgesOf(await rowTitled('One'))).toEqual(['40 PLAYS']))
  })

  it('stops asking Clone Hero once it has answered that there is nothing', async () => {
    const first = [chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A })]
    const second = [chart({ path: '/library/two', name: 'Two', cloneHeroChecksum: CHECKSUM_B })]
    const { playLifetime } = renderPaged([first, second], [], watching(), [])

    await rowTitled('One')
    await waitFor(() => expect(playLifetime).toHaveBeenCalledTimes(1))
    await fireEvent.click(await screen.findByRole('button', { name: /load more/i }))
    await rowTitled('Two')
    expect(playLifetime).toHaveBeenCalledTimes(1)
  })

  it('states the right window on the Plays header for whichever record is answering', async () => {
    renderPaged(
      [[chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A })]],
      [],
      watching(),
      [lifetimeChart({ checksum: CHECKSUM_A, lifetimePlays: 40 })]
    )
    const text = await waitFor(() => {
      const found = playsHeader()
      if (!found.includes("Clone Hero's own")) throw new Error('not the lifetime one yet')
      return found
    })

    expect(text).toContain("Play counts are Clone Hero's own, over every play you have made")
    // The old sentence was true when Encore's log was the only record and is now false.
    expect(text).not.toContain('start from when Encore began watching')
    expect(text).toContain('still not the same as never played')
  })

  it('tells the never-played filter which records actually answered', async () => {
    renderPaged(
      [[chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A })]],
      [],
      watching(),
      [lifetimeChart({ checksum: CHECKSUM_A, lifetimePlays: 40 })]
    )
    await rowTitled('One')
    await openFilters()
    await fireEvent.click(screen.getByRole('button', { name: 'No plays recorded' }))

    const text = await waitFor(() => {
      const found = document.querySelector('.caveat')?.textContent?.replace(/\s+/g, ' ') ?? ''
      if (!found.includes('score files')) throw new Error('no filter caveat yet')
      return found
    })
    expect(text).toContain('which reach back before Encore was installed')
    expect(text).not.toContain('could not read')
  })

  it('warns that the filter is only the Encore log when the score files were not read', async () => {
    // The unavailable case, which is the normal one: only Linux has a verified location. A
    // sentence claiming both records here would be the misleading half of the feature.
    renderPaged(
      [[chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A })]],
      [],
      watching(),
      []
    )
    await rowTitled('One')
    await openFilters()
    await fireEvent.click(screen.getByRole('button', { name: 'No plays recorded' }))

    const text = await waitFor(() => {
      const found = document.querySelector('.caveat')?.textContent?.replace(/\s+/g, ' ') ?? ''
      if (!found.includes('score files')) throw new Error('no filter caveat yet')
      return found
    })
    expect(text).toContain("Encore could not read Clone Hero's own score files")
    expect(text).toContain('before you installed Encore')
    expect(text).toContain('is in this list too')
  })

  it('keeps the row shape, because a lifetime count is the same one cell', async () => {
    renderPaged(
      [[chart({ path: '/library/one', name: 'One', cloneHeroChecksum: CHECKSUM_A })]],
      [],
      watching(),
      [lifetimeChart({ checksum: CHECKSUM_A, lifetimePlays: 40 })]
    )
    const row = await rowTitled('One')
    await waitFor(() => expect(badgesOf(row)).toEqual(['40 PLAYS']))
    expect(row.children).toHaveLength((await columnNames()).length)
  })
})

/**
 * Clone Hero's markup reaches this list from song.ini, so every name the row draws has to be
 * read as text. The row itself is text assertions and they hold under jsdom; nothing here rests
 * on layout.
 */
describe('Library names written in Clone Hero markup', () => {
  const marked = (): ChartRecord =>
    chart({
      path: '/library/marked',
      name: `<b><color=#7B0000>Y</color><color=#8E0000>Y</color><color=#A31616>Z</color></b>`,
      artist: TAGGED_CHARTER,
      album: '<i>Moving Pictures</i>',
      genre: 'Prog',
      charter: EIGHT_TAG_CHARTER
    })

  it('draws the title, the meta line and the charter as text', async () => {
    renderLibrary([marked()])
    const row = await rowTitled('YYZ')
    expect(row.querySelector('.meta')?.textContent?.trim()).toBe(
      `${TAGGED_CHARTER_TEXT} · Moving Pictures · Prog`
    )
    expect(row.querySelector('.charter')?.textContent?.trim()).toBe(EIGHT_TAG_CHARTER_TEXT)
  })

  it('labels a facet option with the name and filters on what the catalog stores', async () => {
    // The two halves of the one rule worth pinning here: the user reads a charter, and the
    // query still carries the raw string the catalog was written with. Strip the value too and
    // the picker selects a charter that matches no row.
    const { filters } = renderWithFiltersFor({
      artists: [],
      genres: [],
      charters: [EIGHT_TAG_CHARTER],
      years: []
    })
    await openFilters()
    const select = await waitFor(() => {
      const found = screen.getByLabelText('Filter by charter') as HTMLSelectElement
      if (found.options.length < 2) throw new Error('facets not in yet')
      return found
    })
    const option = select.options[1]
    expect(option.textContent?.trim()).toBe(EIGHT_TAG_CHARTER_TEXT)
    expect(option.value).toBe(EIGHT_TAG_CHARTER)

    await fireEvent.change(select, { target: { value: EIGHT_TAG_CHARTER } })
    const sent = await waitFor(() => {
      const hit = [...filters].reverse().find((f) => f.charter !== undefined)
      if (!hit) throw new Error('no charter filter sent')
      return hit
    })
    expect(sent.charter).toBe(EIGHT_TAG_CHARTER)
  })

  it('keeps a name that is nothing but markup readable in the picker', async () => {
    // Stripping leaves nothing here, and a blank option is one the user cannot tell from the
    // next blank one. The raw string is ugly and it is at least a name.
    renderWithFiltersFor({ artists: [], genres: [], charters: ['<b></b>'], years: [] })
    await openFilters()
    const select = await waitFor(() => {
      const found = screen.getByLabelText('Filter by charter') as HTMLSelectElement
      if (found.options.length < 2) throw new Error('facets not in yet')
      return found
    })
    expect(select.options[1].textContent?.trim()).toBe('<b></b>')
  })

  function renderWithFiltersFor(facets: {
    artists: string[]
    genres: string[]
    charters: string[]
    years: number[]
  }): { filters: CatalogFilter[] } {
    const filters: CatalogFilter[] = []
    vi.stubGlobal('encore', {
      catalogQuery: (f: CatalogFilter): Promise<ChartRecord[]> => {
        filters.push(f)
        return Promise.resolve([])
      },
      catalogCount: (): Promise<number> => Promise.resolve(0),
      catalogFacets: (): Promise<typeof facets> => Promise.resolve(facets),
      updatesLast: () => Promise.resolve([])
    })
    render(Library, { onOpenChart: () => {}, onSelectChart: () => {} })
    return { filters }
  }
})

/**
 * A catalog that pages and filters the way the real one does, near enough for the view.
 *
 * Every test below that says "the whole view" needs a view bigger than a page, and a stub that
 * ignored `offset` would hand back the same rows for every page and make "all of them" look
 * like a hundred. `PAGE` is the view's own page size; `WALK` is the size a walk of the whole
 * view asks for, which is the schema's cap.
 */
const PAGE = 100

function manyCharts(
  count: number,
  over: (i: number) => Partial<ChartRecord> = () => ({})
): ChartRecord[] {
  return Array.from({ length: count }, (_, i) =>
    chart({
      path: `/library/chart-${String(i).padStart(4, '0')}`,
      name: `Chart ${String(i).padStart(4, '0')}`,
      artist: i % 2 === 0 ? 'Rush' : 'Iron Maiden',
      ...over(i)
    })
  )
}

interface Catalog {
  queries: CatalogFilter[]
  counts: CatalogFilter[]
  chartRemove: ReturnType<typeof vi.fn>
  props: {
    onOpenChart: ReturnType<typeof vi.fn>
    onSelectChart: ReturnType<typeof vi.fn>
  }
  report: StoredReport
}

function renderCatalogOf(
  rows: ChartRecord[],
  options: {
    issues?: ChartIssueRow[] | null
    favourite?: (row: ChartRecord) => boolean
    unplayed?: (row: ChartRecord) => boolean
    recent?: (row: ChartRecord) => boolean
    chartRemove?: ReturnType<typeof vi.fn>
    bridge?: Record<string, unknown>
    props?: Record<string, unknown>
  } = {}
): Catalog {
  const queries: CatalogFilter[] = []
  const counts: CatalogFilter[] = []
  const report = storedReport(options.issues ?? null)
  let held = rows
  const matching = (f: CatalogFilter): ChartRecord[] =>
    held.filter(
      (row) =>
        (!f.artist || row.artist === f.artist) &&
        (!f.search || (row.name ?? '').includes(f.search)) &&
        (!f.favouritesOnly || (options.favourite ?? (() => false))(row)) &&
        (!f.neverPlayed || (options.unplayed ?? (() => false))(row)) &&
        (f.addedWithinDays === undefined || (options.recent ?? (() => false))(row))
    )
  const chartRemove =
    options.chartRemove ??
    vi.fn((path: string) => {
      // What main does: the catalog row goes with the chart, and its findings with the row.
      held = held.filter((row) => row.path !== path)
      if (report.issues) report.issues = report.issues.filter((row) => row.chartPath !== path)
      return Promise.resolve({ path, outcome: 'trashed' as const })
    })
  vi.stubGlobal('encore', {
    platform: 'linux',
    catalogQuery: (f: CatalogFilter): Promise<ChartRecord[]> => {
      queries.push(f)
      const offset = f.offset ?? 0
      return Promise.resolve(matching(f).slice(offset, offset + (f.limit ?? PAGE)))
    },
    catalogCount: (f: CatalogFilter): Promise<number> => {
      counts.push(f)
      return Promise.resolve(matching(f).length)
    },
    // The pickers offer what the catalog holds, so a test can only pick an artist it has.
    catalogFacets: () =>
      Promise.resolve({
        artists: [...new Set(rows.map((row) => row.artist ?? ''))].filter(Boolean).sort(),
        genres: [],
        charters: [],
        years: []
      }),
    updatesLast: (): Promise<ChartVerdict[]> => Promise.resolve([]),
    ...report.bridge,
    chartRemove,
    ...options.bridge
  })
  // A library folder is configured, as it is for anyone who has charts: without one the empty
  // state is about Settings whatever the view is, which is its own test further up.
  settings.set({ ...get(settings), libraryFolders: [{ path: '/library', isDefault: true }] })
  const props = { onOpenChart: vi.fn(), onSelectChart: vi.fn() }
  render(Library, { ...props, ...options.props })
  return { queries, counts, chartRemove, props, report }
}

/**
 * Pick an artist in the filter panel, waiting for the catalog's list of them to arrive first.
 *
 * A select holds only the options it has been given, and setting it to a value it does not
 * offer leaves it on "any", so a change fired before the facets land is a change to nothing.
 */
async function pickArtist(name: string): Promise<void> {
  await openFilters()
  const select = screen.getByLabelText('Filter by artist') as HTMLSelectElement
  await waitFor(() => expect([...select.options].map((o) => o.value)).toContain(name))
  await fireEvent.change(select, { target: { value: name } })
}

/** The tab of that name. Its accessible name carries its count, so it is matched by its start. */
function tab(label: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('.tabs .tab')].find((el) =>
    (el.textContent ?? '').trim().startsWith(label)
  )
  if (!found) throw new Error(`no "${label}" tab`)
  return found
}

/** A tab's figure, or null when it draws none. */
function tabCount(label: string): string | null {
  return tab(label).querySelector('.tab-count')?.textContent?.trim() ?? null
}

const broken = (path: string): ChartIssueRow => ({
  chartPath: path,
  kind: 'folder',
  code: 'noChart',
  description: 'no chart file'
})

const noted = (path: string): ChartIssueRow => ({
  chartPath: path,
  kind: 'folder',
  code: 'albumArtSize',
  description: 'cover is 2000px'
})

/**
 * The saved views.
 *
 * What is pinned is the question each tab puts to the catalog, because the view is paged: a tab
 * that narrowed the rows on screen would be a tab over the wrong hundred. That the SQL behind
 * each constraint covers the whole library is proved where the SQL is, in main/catalog.
 */
describe('Library: the saved views', () => {
  it('draws five tabs and opens on All', async () => {
    renderCatalogOf(manyCharts(3))
    await rowTitled('Chart 0000')

    expect(
      [...document.querySelectorAll('.tabs .tab')].map((el) =>
        (el.textContent ?? '').replace(/[\d,\s]+$/, '').trim()
      )
    ).toEqual(['All', 'Favourites', 'Recently added', 'Never played', 'Needs attention'])
    expect(tab('All').getAttribute('aria-pressed')).toBe('true')
    expect(tab('Favourites').getAttribute('aria-pressed')).toBe('false')
  })

  it('asks the catalog for each view, as a constraint and not as a pass over the page', async () => {
    const { queries } = renderCatalogOf(manyCharts(3))
    await rowTitled('Chart 0000')
    const last = (): CatalogFilter => queries[queries.length - 1]

    await fireEvent.click(tab('Favourites'))
    await waitFor(() => expect(last().favouritesOnly).toBe(true))
    expect(last().offset).toBe(0)

    await fireEvent.click(tab('Recently added'))
    await waitFor(() => expect(last().addedWithinDays).toBe(7))
    // One view at a time: the last tab's constraint does not ride along.
    expect(last().favouritesOnly).toBeUndefined()

    await fireEvent.click(tab('Never played'))
    await waitFor(() => expect(last().neverPlayed).toBe(true))
    expect(last().addedWithinDays).toBeUndefined()

    await fireEvent.click(tab('All'))
    await waitFor(() => expect(last().neverPlayed).toBeUndefined())
    expect(last()).toMatchObject({ search: '', offset: 0, limit: PAGE })
  })

  it('counts each view over the whole library, with one count query each', async () => {
    const rows = manyCharts(250)
    const { counts } = renderCatalogOf(rows, {
      favourite: (row) => rows.indexOf(row) % 10 === 0,
      recent: (row) => rows.indexOf(row) < 7,
      unplayed: (row) => rows.indexOf(row) % 2 === 1
    })
    await rowTitled('Chart 0000')

    // 250 charts and 100 of them loaded: the figures are the library's, not the page's.
    await waitFor(() => expect(tabCount('All')).toBe('250'))
    await waitFor(() => expect(tabCount('Favourites')).toBe('25'))
    await waitFor(() => expect(tabCount('Recently added')).toBe('7'))
    await waitFor(() => expect(tabCount('Never played')).toBe('125'))
    expect(document.querySelectorAll('tbody tr')).toHaveLength(PAGE)
    // A screen reader gets the figure with its noun, not a bare number after the name.
    expect(tab('Favourites').getAttribute('aria-label')).toBe('Favourites, 25 charts')
    expect(counts.filter((f) => f.favouritesOnly)).toHaveLength(1)
    expect(counts.filter((f) => f.addedWithinDays === 7)).toHaveLength(1)
  })

  it('leaves the counts alone when the list is filtered: they are counts of the library', async () => {
    const rows = manyCharts(40)
    renderCatalogOf(rows, { favourite: (row) => rows.indexOf(row) % 4 === 0 })
    await rowTitled('Chart 0000')
    await waitFor(() => expect(tabCount('Favourites')).toBe('10'))

    await fireEvent.input(screen.getByPlaceholderText('Filter library…'), {
      target: { value: 'Chart 0001' }
    })
    expect(await screen.findByText(/^1 of 40 charts$/)).toBeTruthy()
    expect(tabCount('Favourites')).toBe('10')
    expect(tabCount('All')).toBe('40')
  })

  // The same rule from the other side: the view remounts with a filter already set, which is
  // when the counts are actually asked for, and they still have to be the library's.
  it('counts the library even when the view opens with a filter already on', async () => {
    const rows = manyCharts(40)
    libraryFilter.set({ ...EMPTY_LIBRARY_FILTER, search: 'Chart 0001' })
    const { counts } = renderCatalogOf(rows, { favourite: (row) => rows.indexOf(row) % 4 === 0 })

    expect(await screen.findByText(/^1 of 40 charts$/)).toBeTruthy()
    await waitFor(() => expect(tabCount('Favourites')).toBe('10'))
    expect(counts.filter((f) => f.favouritesOnly).every((f) => f.search === '')).toBe(true)
  })

  it('says how many the open view holds against the library', async () => {
    const rows = manyCharts(40)
    renderCatalogOf(rows, { favourite: (row) => rows.indexOf(row) % 4 === 0 })
    await rowTitled('Chart 0000')

    await fireEvent.click(tab('Favourites'))
    expect(await screen.findByText(/^10 of 40 charts$/)).toBeTruthy()
  })

  it('composes a view with the filters: Favourites narrowed to one artist is one query', async () => {
    const rows = manyCharts(40)
    const { queries } = renderCatalogOf(rows, { favourite: (row) => rows.indexOf(row) % 4 === 0 })
    await rowTitled('Chart 0000')
    await fireEvent.click(tab('Favourites'))
    await fireEvent.input(screen.getByPlaceholderText('Filter library…'), {
      target: { value: 'Chart 00' }
    })

    await waitFor(() =>
      expect(queries[queries.length - 1]).toMatchObject({
        favouritesOnly: true,
        search: 'Chart 00'
      })
    )
  })

  it('says how far back Recently added reaches, and lists newest first until told otherwise', async () => {
    const { queries } = renderCatalogOf(manyCharts(3), { recent: () => true })
    await rowTitled('Chart 0000')
    expect(document.querySelector('.caveat')).toBeNull()

    await fireEvent.click(tab('Recently added'))
    await waitFor(() =>
      expect(queries[queries.length - 1]).toMatchObject({
        addedWithinDays: 7,
        sort: 'added',
        direction: 'desc'
      })
    )
    expect(document.querySelector('.caveat')?.textContent).toMatch(/added in the last 7 days/)
    // The order is on screen too: the Added header carries the arrow.
    expect(screen.getByRole('columnheader', { name: /Added/ }).getAttribute('aria-sort')).toBe(
      'descending'
    )
  })

  it('keeps the caveat on Never played: it can only know the plays the records hold', async () => {
    renderCatalogOf(manyCharts(3), { unplayed: () => true })
    await rowTitled('Chart 0000')

    await fireEvent.click(tab('Never played'))
    const caveat = await waitFor(() => {
      const found = document.querySelector('.caveat')
      if (!found) throw new Error('no caveat on the tab')
      return found.textContent ?? ''
    })
    expect(caveat).toMatch(/score files/)
    expect(caveat).toMatch(/is in this list too/)
  })

  it('does not offer a view its own toggle, and switches the toggle off on the way in', async () => {
    const { queries } = renderCatalogOf(manyCharts(3), { favourite: () => true })
    await rowTitled('Chart 0000')
    await openFilters()
    await fireEvent.click(panelButton('Favourites'))
    expect(screen.getByText('Favourites', { selector: '.chip' })).toBeTruthy()

    await fireEvent.click(tab('Favourites'))
    // The same constraint, said once: the tab, and no chip for a filter that changes nothing.
    await waitFor(() => expect(document.querySelector('.chip')).toBeNull())
    expect(queries[queries.length - 1].favouritesOnly).toBe(true)
    expect(
      within(document.getElementById('library-filters')!).queryByRole('button', {
        name: 'Favourites'
      })
    ).toBeNull()
    expect(panelButton('No plays recorded')).toBeTruthy()
  })

  it('keeps the open view across a remount, like the filters', async () => {
    renderCatalogOf(manyCharts(3), { favourite: () => true })
    await rowTitled('Chart 0000')
    await fireEvent.click(tab('Favourites'))
    await waitFor(() => expect(tab('Favourites').getAttribute('aria-pressed')).toBe('true'))

    cleanup()
    const second = renderCatalogOf(manyCharts(3), { favourite: () => true })
    await rowTitled('Chart 0000')
    expect(tab('Favourites').getAttribute('aria-pressed')).toBe('true')
    expect(second.queries[0].favouritesOnly).toBe(true)
  })
})

/**
 * Needs attention, which is built on the report main keeps in the catalog.
 *
 * The count is main's. The list has no catalog constraint to ask for, so the view reads which
 * charts are broken and walks what the other filters match, keeping those. These pin what could
 * go wrong with that: a zero where nothing has looked, a list built from one page, a charting
 * note counted as breakage, and a list that stays as it was after the report has moved.
 */
describe('Library: needs attention', () => {
  it('draws no figure at all while no check has finished, rather than a zero', async () => {
    renderCatalogOf(manyCharts(3), { issues: null })
    await rowTitled('Chart 0000')
    await waitFor(() => expect(tabCount('All')).toBe('3'))

    expect(tabCount('Needs attention')).toBeNull()
    expect(tab('Needs attention').getAttribute('aria-label')).toBe('Needs attention')
  })

  it('draws no figure when the summary is not one', async () => {
    renderCatalogOf(manyCharts(3), {
      issues: [],
      bridge: { healthSummary: () => Promise.resolve({ brokenCharts: 'several' }) }
    })
    await rowTitled('Chart 0000')
    await waitFor(() => expect(tabCount('All')).toBe('3'))

    expect(tabCount('Needs attention')).toBeNull()
  })

  it('says nothing has looked, not that nothing is wrong, when the tab is opened unchecked', async () => {
    const { queries } = renderCatalogOf(manyCharts(3), { issues: null })
    await rowTitled('Chart 0000')
    const asked = queries.length

    await fireEvent.click(tab('Needs attention'))
    const text = await emptyText()
    expect(text).toMatch(/No check of your library has finished yet/)
    expect(text).not.toMatch(/nothing broken/i)
    // Nothing is broken as far as anyone knows, so there is nothing to walk the catalog for.
    expect(queries.length).toBe(asked)
  })

  it('counts a clean report as zero, because that one is an answer', async () => {
    renderCatalogOf(manyCharts(3), { issues: [] })
    await rowTitled('Chart 0000')

    await waitFor(() => expect(tabCount('Needs attention')).toBe('0'))
    await fireEvent.click(tab('Needs attention'))
    expect(await emptyText()).toMatch(/found nothing broken/)
  })

  it('counts and lists the charts with breakage, not the ones with a charting note', async () => {
    const rows = manyCharts(6)
    const { report } = renderCatalogOf(rows, {
      issues: [broken(rows[1].path), broken(rows[4].path), noted(rows[2].path), noted(rows[4].path)]
    })
    await rowTitled('Chart 0000')
    // The same number the sidebar draws beside Health: charts, and only the broken ones.
    await waitFor(() => expect(tabCount('Needs attention')).toBe('2'))
    // Counted by main. Which charts they are is not asked until the tab is.
    expect(report.rowsAsked).toEqual([])

    await fireEvent.click(tab('Needs attention'))
    await rowTitled('Chart 0001')
    expect(
      [...document.querySelectorAll('tbody .title')].map((el) => el.textContent?.trim())
    ).toEqual(['Chart 0001', 'Chart 0004'])
    expect(await screen.findByText(/^2 of 6 charts$/)).toBeTruthy()
    // Only the blocking findings, in the largest pages the channel allows.
    expect(report.rowsAsked).toEqual([{ severity: 'blocking', offset: 0, limit: 500 }])
  })

  it('reads every broken chart when they take more than one page of findings', async () => {
    const rows = manyCharts(520)
    const { report } = renderCatalogOf(rows, { issues: rows.map((row) => broken(row.path)) })
    await rowTitled('Chart 0000')

    await fireEvent.click(tab('Needs attention'))
    await waitFor(() => expect(document.querySelectorAll('tbody tr')).toHaveLength(100))
    expect(report.rowsAsked.map((request) => request.offset)).toEqual([0, 500])
    // All 520 are in the list, though only the first page of them is drawn.
    expect(await screen.findByRole('button', { name: /Load more/ })).toBeTruthy()
    expect(tabCount('Needs attention')).toBe('520')
  })

  it('finds a broken chart past the first page, because it filters the library and not a page', async () => {
    // 230 charts, a hundred to a page, and the only broken ones are on the third.
    const rows = manyCharts(230)
    const { queries } = renderCatalogOf(rows, {
      issues: [broken(rows[205].path), broken(rows[229].path)]
    })
    await rowTitled('Chart 0000')

    await fireEvent.click(tab('Needs attention'))
    await rowTitled('Chart 0205')
    expect(screen.getByText('Chart 0229')).toBeTruthy()
    expect(document.querySelectorAll('tbody tr')).toHaveLength(2)
    // The walk asked for the whole view in the largest pages the channel allows.
    expect(queries.some((f) => f.limit === 500 && f.offset === 0)).toBe(true)
  })

  it('walks in the order the catalog sorted, and with the other filters applied', async () => {
    const rows = manyCharts(6)
    const { queries } = renderCatalogOf(rows, {
      issues: [broken(rows[1].path), broken(rows[2].path), broken(rows[5].path)]
    })
    await rowTitled('Chart 0000')
    await fireEvent.click(tab('Needs attention'))
    await rowTitled('Chart 0001')

    await pickArtist('Iron Maiden')
    // Odd-numbered charts are Iron Maiden in this fixture: 1 and 5 are broken, 2 is Rush.
    await waitFor(() =>
      expect(
        [...document.querySelectorAll('tbody .title')].map((el) => el.textContent?.trim())
      ).toEqual(['Chart 0001', 'Chart 0005'])
    )
    expect(queries[queries.length - 1]).toMatchObject({ artist: 'Iron Maiden', limit: 500 })
  })

  it('follows the report when a repair or a check moves it, figure and list both', async () => {
    const rows = manyCharts(4)
    const { report } = renderCatalogOf(rows, {
      issues: [broken(rows[1].path), broken(rows[2].path)]
    })
    await rowTitled('Chart 0000')
    await waitFor(() => expect(tabCount('Needs attention')).toBe('2'))
    await fireEvent.click(tab('Needs attention'))
    await rowTitled('Chart 0002')

    // Chart 2 was repaired from Health while this tab was open.
    report.issues = [broken(rows[1].path)]
    report.changed()

    await waitFor(() => expect(tabCount('Needs attention')).toBe('1'))
    await waitFor(() =>
      expect(
        [...document.querySelectorAll('tbody .title')].map((el) => el.textContent?.trim())
      ).toEqual(['Chart 0001'])
    )
  })

  it('says whose word the list is', async () => {
    const rows = manyCharts(2)
    renderCatalogOf(rows, { issues: [broken(rows[0].path)] })
    await rowTitled('Chart 0000')
    await fireEvent.click(tab('Needs attention'))

    await waitFor(() =>
      expect(document.querySelector('.caveat')?.textContent).toMatch(/last check found broken/)
    )
  })
})

/**
 * The column headers, which are how the list is ordered now.
 *
 * As with the picker these replace, every assertion is about the sort that reaches the catalog:
 * the list is paged, so a header that reordered the rows on screen would be sorting a hundred
 * charts and calling it the library.
 */
describe('Library: sorting by a column', () => {
  const header = (name: string): HTMLElement => screen.getByRole('columnheader', { name })

  it('sorts in the catalog, first one way, then the other, then back to the default', async () => {
    const { queries } = renderCatalogOf(manyCharts(3))
    await rowTitled('Chart 0000')
    const last = (): CatalogFilter => queries[queries.length - 1]
    const press = (): Promise<boolean> =>
      fireEvent.click(within(header('Length')).getByRole('button'))

    expect(header('Length').getAttribute('aria-sort')).toBe('none')
    await press()
    await waitFor(() =>
      expect(last()).toMatchObject({ sort: 'length', direction: 'asc', offset: 0 })
    )
    expect(header('Length').getAttribute('aria-sort')).toBe('ascending')

    await press()
    await waitFor(() => expect(last()).toMatchObject({ sort: 'length', direction: 'desc' }))
    expect(header('Length').getAttribute('aria-sort')).toBe('descending')

    // The third press is the only way back to the default from the table, and the default is
    // not a column: with a search typed it is relevance.
    await press()
    await waitFor(() => expect(last().sort).toBeUndefined())
    expect(header('Length').getAttribute('aria-sort')).toBe('none')
  })

  it('sorts by title, charter, length and added, each from its header', async () => {
    const { queries } = renderCatalogOf(manyCharts(3))
    await rowTitled('Chart 0000')

    for (const [name, field, direction] of [
      ['Chart', 'title', 'asc'],
      ['Charter', 'charter', 'asc'],
      ['Length', 'length', 'asc'],
      // Newest first: nobody sorts by when a chart arrived to find the oldest.
      ['Added', 'added', 'desc']
    ] as const) {
      await fireEvent.click(within(header(name)).getByRole('button'))
      await waitFor(() =>
        expect(queries[queries.length - 1]).toMatchObject({ sort: field, direction })
      )
    }
  })

  it('marks only the column in use, so two headers never both claim the order', async () => {
    renderCatalogOf(manyCharts(3))
    await rowTitled('Chart 0000')

    await fireEvent.click(within(header('Charter')).getByRole('button'))
    await waitFor(() => expect(header('Charter').getAttribute('aria-sort')).toBe('ascending'))
    await fireEvent.click(within(header('Length')).getByRole('button'))
    await waitFor(() => expect(header('Length').getAttribute('aria-sort')).toBe('ascending'))
    expect(header('Charter').getAttribute('aria-sort')).toBe('none')
    expect(document.querySelectorAll('thead .arrow')).toHaveLength(1)
  })

  // Neither is an order the catalog can produce, and sorting the page would be a lie about the
  // library, so the header is words and not a control.
  it('does not offer to sort by difficulty or by plays', async () => {
    renderCatalogOf(manyCharts(3))
    await rowTitled('Chart 0000')

    expect(within(header('Difficulty')).queryByRole('button')).toBeNull()
    expect(within(header('Plays')).queryByRole('button')).toBeNull()
    expect(header('Difficulty').hasAttribute('aria-sort')).toBe(false)
  })

  it('says an order no column can show as a chip, and takes it off from there', async () => {
    const { queries } = renderCatalogOf(manyCharts(3))
    await rowTitled('Chart 0000')
    await openFilters()
    await fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'artist' } })

    expect(await screen.findByText('Sorted by artist, a to z')).toBeTruthy()
    expect(document.querySelectorAll('thead .arrow')).toHaveLength(0)
    await fireEvent.click(screen.getByRole('button', { name: 'Back to the default order' }))
    await waitFor(() => expect(queries[queries.length - 1].sort).toBeUndefined())
    expect(screen.queryByText('Sorted by artist, a to z')).toBeNull()
  })

  it('marks the sorted column in every row, which is what keeps it from being dropped', async () => {
    renderCatalogOf(manyCharts(2))
    const row = await rowTitled('Chart 0000')
    expect(row.querySelector('td.c-added')?.classList.contains('sorted')).toBe(false)

    await fireEvent.click(within(header('Added')).getByRole('button'))
    await waitFor(async () =>
      expect((await rowTitled('Chart 0000')).querySelector('td.c-added.sorted')).not.toBeNull()
    )
    expect(document.querySelector('thead th.c-added.sorted')).not.toBeNull()
    expect(document.querySelector('td.c-length.sorted')).toBeNull()
  })
})

/** The chips that say what is narrowing the list, each of which also stops it. */
describe('Library: the active filters', () => {
  it('draws one chip per filter and none while nothing is set', async () => {
    renderCatalogOf(manyCharts(4))
    await rowTitled('Chart 0000')
    expect(document.querySelector('.chips')).toBeNull()

    await pickArtist('Rush')
    await fireEvent.input(screen.getByLabelText('Shortest length, in minutes'), {
      target: { value: '3' }
    })
    await fireEvent.click(panelButton('No plays recorded'))

    expect(
      [...document.querySelectorAll('.chip')].map((el) => (el.textContent ?? '').trim())
    ).toEqual(['Artist: Rush', 'Length: from 3 min', 'No plays recorded'])
    // The Filter button says how many are behind it, for when the chips have scrolled away.
    expect(screen.getByRole('button', { name: /^Filter/ }).textContent).toContain('3')
  })

  it('takes one filter off from its chip and leaves the others on', async () => {
    const { queries } = renderCatalogOf(manyCharts(4))
    await rowTitled('Chart 0000')
    await pickArtist('Rush')
    await fireEvent.click(panelButton('No plays recorded'))
    await fireEvent.click(screen.getByRole('button', { name: 'Done' }))

    await fireEvent.click(screen.getByRole('button', { name: 'Remove filter: Artist: Rush' }))
    await waitFor(() => expect(queries[queries.length - 1].artist).toBeUndefined())
    expect(queries[queries.length - 1].neverPlayed).toBe(true)
    expect(
      [...document.querySelectorAll('.chip')].map((el) => (el.textContent ?? '').trim())
    ).toEqual(['No plays recorded'])
  })

  it('gives the search box no chip, since it is on screen itself, and still counts it', async () => {
    renderCatalogOf(manyCharts(4))
    await rowTitled('Chart 0000')

    await fireEvent.input(screen.getByPlaceholderText('Filter library…'), {
      target: { value: 'Chart' }
    })
    const clear = await screen.findByRole('button', { name: /clear filters/i })
    expect(clear.textContent).toContain('1')
    expect(document.querySelector('.chip')).toBeNull()
  })

  it('shows a markup-written charter as a name on its chip', async () => {
    renderCatalogOf(manyCharts(2), {
      bridge: {
        catalogFacets: () =>
          Promise.resolve({ artists: [], genres: [], charters: [EIGHT_TAG_CHARTER], years: [] })
      }
    })
    await rowTitled('Chart 0000')
    await openFilters()
    await waitFor(() =>
      expect(
        (screen.getByLabelText('Filter by charter') as HTMLSelectElement).options
      ).toHaveLength(2)
    )
    await fireEvent.change(screen.getByLabelText('Filter by charter'), {
      target: { value: EIGHT_TAG_CHARTER }
    })

    expect(await screen.findByText(`Charter: ${EIGHT_TAG_CHARTER_TEXT}`)).toBeTruthy()
  })
})

/**
 * What a row does when it is pressed.
 *
 * One thing, and the row itself does it: it hands the chart to the shell's selection, which
 * opens the chart panel above the shell's breakpoint and the chart page below it. Which of the
 * two happens is the shell's decision and is measured there; what is pinned here is that the row
 * asks for the selection and that the button it used to need for that is gone.
 */
describe('Library: pressing a row', () => {
  it('hands the chart to the panel without opening its page', async () => {
    const { props } = renderCatalogOf(LIBRARY)

    await fireEvent.click(await rowTitled('YYZ'))

    expect(props.onSelectChart).toHaveBeenCalledTimes(1)
    expect(props.onSelectChart).toHaveBeenCalledWith({ kind: 'local', record: LIBRARY[0] })
    expect(props.onOpenChart).not.toHaveBeenCalled()
  })

  it('does the same from the keyboard, through the button that names the chart', async () => {
    const { props } = renderCatalogOf(LIBRARY)
    await rowTitled('YYZ')

    // Enter and Space on a button arrive as a click on it, which is what this is.
    await fireEvent.click(screen.getByRole('button', { name: 'YYZ' }))

    // Once: the row and the button inside it must not both answer the same press.
    expect(props.onSelectChart).toHaveBeenCalledTimes(1)
    expect(props.onSelectChart).toHaveBeenCalledWith({ kind: 'local', record: LIBRARY[0] })
  })

  it('opens the chart page on a double-click', async () => {
    const { props } = renderCatalogOf(LIBRARY)

    await fireEvent.dblClick(await rowTitled('Limelight'))

    expect(props.onOpenChart).toHaveBeenCalledWith({ kind: 'local', record: LIBRARY[1] })
  })

  // The glyph button on every row whose purpose nobody could guess. The row does its job.
  it('has no per-row button to put a chart in the panel', async () => {
    renderCatalogOf(LIBRARY)
    await rowTitled('YYZ')

    expect(screen.queryByRole('button', { name: /^Preview / })).toBeNull()
    expect(document.querySelector('.to-rail')).toBeNull()
  })

  it('does not open the chart when the press was on its checkbox', async () => {
    const { props } = renderCatalogOf(LIBRARY)
    await tick('YYZ')

    expect(props.onSelectChart).not.toHaveBeenCalled()
    expect(props.onOpenChart).not.toHaveBeenCalled()
  })
})

/**
 * Ticking rows, and the bar that appears under a selection.
 *
 * The rule worth every test here is the one about the header checkbox. The list is paged, so
 * "select all" has two possible meanings, the rows that happen to be loaded and the charts the
 * view matches, and the first is the wrong hundred. Everything the bar does is done to what
 * the selection resolves to at that moment, so that is what these read.
 */
describe('Library: selecting charts', () => {
  const ticked = (): string[] =>
    [...document.querySelectorAll('tbody tr.selected .title')].map(
      (el) => el.textContent?.trim() ?? ''
    )

  it('shows no bar until a row is ticked, and says how many are', async () => {
    renderCatalogOf(manyCharts(5))
    await rowTitled('Chart 0000')
    expect(actionBar()).toBeNull()

    await tick('Chart 0001')
    await tick('Chart 0003')

    expect(actionBar()?.querySelector('.picked')?.textContent).toBe('2 selected')
    expect(ticked()).toEqual(['Chart 0001', 'Chart 0003'])
    expect(
      (screen.getByRole('checkbox', { name: 'Select Chart 0001' }) as HTMLInputElement).checked
    ).toBe(true)

    await tick('Chart 0001')
    expect(actionBar()?.querySelector('.picked')?.textContent).toBe('1 selected')
    await tick('Chart 0003')
    expect(actionBar()).toBeNull()
  })

  it('selects the range between the last tick and a shift-click, both ends included', async () => {
    renderCatalogOf(manyCharts(8))
    await rowTitled('Chart 0000')

    await tick('Chart 0002')
    await tick('Chart 0005', { shiftKey: true })

    expect(ticked()).toEqual(['Chart 0002', 'Chart 0003', 'Chart 0004', 'Chart 0005'])
    expect(actionBar()?.querySelector('.picked')?.textContent).toBe('4 selected')
  })

  it('selects a range upward as well as downward, and keeps what was already ticked', async () => {
    renderCatalogOf(manyCharts(8))
    await rowTitled('Chart 0000')

    await tick('Chart 0007')
    await tick('Chart 0004')
    await tick('Chart 0002', { shiftKey: true })

    expect(ticked()).toEqual(['Chart 0002', 'Chart 0003', 'Chart 0004', 'Chart 0007'])
  })

  // A shift-click lands on a box the browser has already flipped. On a row that was ticked
  // and stays ticked, the box has to be put back to what the selection says.
  it('leaves a box showing what the selection holds after a shift-click on a ticked row', async () => {
    renderCatalogOf(manyCharts(6))
    await rowTitled('Chart 0000')

    await tick('Chart 0003')
    await tick('Chart 0001')
    await tick('Chart 0003', { shiftKey: true })

    expect(ticked()).toEqual(['Chart 0001', 'Chart 0002', 'Chart 0003'])
    expect(
      (screen.getByRole('checkbox', { name: 'Select Chart 0003' }) as HTMLInputElement).checked
    ).toBe(true)
  })

  it('extends and toggles from the row itself with Shift and Ctrl, without opening the chart', async () => {
    const { props } = renderCatalogOf(manyCharts(6))
    await rowTitled('Chart 0000')

    await fireEvent.click(await rowTitled('Chart 0001'), { ctrlKey: true })
    await fireEvent.click(await rowTitled('Chart 0003'), { shiftKey: true })

    expect(ticked()).toEqual(['Chart 0001', 'Chart 0002', 'Chart 0003'])
    expect(props.onSelectChart).not.toHaveBeenCalled()
  })

  /**
   * THE rule. 250 charts match, a hundred are loaded, and the header checkbox is pressed.
   */
  it('makes select-all mean every chart the view matches, not the page that is loaded', async () => {
    renderCatalogOf(manyCharts(250))
    await rowTitled('Chart 0000')
    expect(document.querySelectorAll('tbody tr')).toHaveLength(PAGE)

    const all = screen.getByRole('checkbox', { name: 'Select all 250 charts in this view' })
    await fireEvent.click(all)

    // The bar says the view and its whole count before anything is pressed.
    expect(actionBar()?.querySelector('.picked')?.textContent).toBe('All 250 in this view selected')
    expect(document.querySelectorAll('tbody tr.selected')).toHaveLength(PAGE)
    expect((all as HTMLInputElement).checked).toBe(true)
  })

  it('hands every matching chart to an action, including the ones never loaded', async () => {
    const onPlayAll = vi.fn()
    const rows = manyCharts(250)
    renderCatalogOf(rows, { props: { onPlayAll } })
    await rowTitled('Chart 0000')

    await fireEvent.click(screen.getByRole('checkbox', { name: /^Select all/ }))
    await fireEvent.click(barButton('Play all'))

    await waitFor(() => expect(onPlayAll).toHaveBeenCalledTimes(1))
    const handed = onPlayAll.mock.calls[0][0] as ChartRecord[]
    expect(handed).toHaveLength(250)
    // The last one is 150 rows past anything the list ever drew.
    expect(handed[249].path).toBe(rows[249].path)
    expect(document.querySelectorAll('tbody tr')).toHaveLength(PAGE)
  })

  it('means the FILTERED set: select-all under a filter is what the filter matches', async () => {
    const onPlayAll = vi.fn()
    const rows = manyCharts(250)
    renderCatalogOf(rows, { props: { onPlayAll } })
    await rowTitled('Chart 0000')
    await pickArtist('Rush')
    await screen.findByText(/^125 of 250 charts$/)

    await fireEvent.click(
      screen.getByRole('checkbox', { name: 'Select all 125 charts in this view' })
    )
    expect(actionBar()?.querySelector('.picked')?.textContent).toBe('All 125 in this view selected')
    await fireEvent.click(barButton('Play all'))

    await waitFor(() => expect(onPlayAll).toHaveBeenCalledTimes(1))
    const handed = onPlayAll.mock.calls[0][0] as ChartRecord[]
    expect(handed).toHaveLength(125)
    expect(handed.every((row) => row.artist === 'Rush')).toBe(true)
  })

  it('lets rows be unticked out of everything, and leaves them out of the action', async () => {
    const onPlayAll = vi.fn()
    const rows = manyCharts(250)
    renderCatalogOf(rows, { props: { onPlayAll } })
    await rowTitled('Chart 0000')

    await fireEvent.click(screen.getByRole('checkbox', { name: /^Select all/ }))
    await tick('Chart 0001')
    await tick('Chart 0004')

    expect(actionBar()?.querySelector('.picked')?.textContent).toBe(
      '248 of 250 in this view selected'
    )
    await fireEvent.click(barButton('Play all'))
    await waitFor(() => expect(onPlayAll).toHaveBeenCalledTimes(1))
    const handed = (onPlayAll.mock.calls[0][0] as ChartRecord[]).map((row) => row.path)
    expect(handed).toHaveLength(248)
    expect(handed).not.toContain(rows[1].path)
    expect(handed).not.toContain(rows[4].path)
  })

  it('ticks the rows a later page brings in while everything is selected', async () => {
    renderCatalogOf(manyCharts(150))
    await rowTitled('Chart 0000')
    await fireEvent.click(screen.getByRole('checkbox', { name: /^Select all/ }))

    await fireEvent.click(screen.getByRole('button', { name: /load more/i }))
    await rowTitled('Chart 0149')

    expect(document.querySelectorAll('tbody tr.selected')).toHaveLength(150)
    expect(actionBar()?.querySelector('.picked')?.textContent).toBe('All 150 in this view selected')
  })

  it('clears from the header checkbox, from Clear, and when the view changes', async () => {
    renderCatalogOf(manyCharts(6))
    await rowTitled('Chart 0000')

    await fireEvent.click(screen.getByRole('checkbox', { name: /^Select all/ }))
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Clear the selection' }))
    expect(actionBar()).toBeNull()

    await tick('Chart 0001')
    await fireEvent.click(barButton('Clear'))
    expect(actionBar()).toBeNull()
    expect(ticked()).toEqual([])

    // A tick is a tick on a chart in the set on screen. A different set starts with none.
    await tick('Chart 0002')
    await fireEvent.input(screen.getByPlaceholderText('Filter library…'), {
      target: { value: 'Chart' }
    })
    expect(actionBar()).toBeNull()

    await tick('Chart 0002')
    await fireEvent.click(tab('Favourites'))
    expect(actionBar()).toBeNull()
  })

  it('keeps the selection through a sort, which changes the order and not the set', async () => {
    renderCatalogOf(manyCharts(6))
    await rowTitled('Chart 0000')
    await tick('Chart 0001')
    await tick('Chart 0002')

    await fireEvent.click(
      within(screen.getByRole('columnheader', { name: 'Length' })).getByRole('button')
    )
    await waitFor(() =>
      expect(screen.getByRole('columnheader', { name: 'Length' }).getAttribute('aria-sort')).toBe(
        'ascending'
      )
    )
    expect(actionBar()?.querySelector('.picked')?.textContent).toBe('2 selected')
  })

  it('hands a hand-ticked selection over in the order of the list, not of the ticking', async () => {
    const onPlayAll = vi.fn()
    const rows = manyCharts(6)
    renderCatalogOf(rows, { props: { onPlayAll } })
    await rowTitled('Chart 0000')

    await tick('Chart 0004')
    await tick('Chart 0001')
    await tick('Chart 0003')
    await fireEvent.click(barButton('Play all'))

    await waitFor(() => expect(onPlayAll).toHaveBeenCalledTimes(1))
    expect((onPlayAll.mock.calls[0][0] as ChartRecord[]).map((row) => row.name)).toEqual([
      'Chart 0001',
      'Chart 0003',
      'Chart 0004'
    ])
  })
})

/**
 * The bar's actions, and which of them are there at all.
 *
 * Four of the six belong to screens this view does not own, and each is drawn only when the
 * shell has handed over a way to reach that screen. A button with nothing behind it is the
 * failure being avoided, so "absent" is asserted as carefully as "calls the handler".
 */
describe('Library: the action bar', () => {
  const names = (): string[] =>
    [
      ...(actionBar()?.querySelectorAll(
        ':scope > button, .menu-anchor > button, .actions-end > button'
      ) ?? [])
    ].map((button) => (button.textContent ?? '').trim())

  it('offers only what is wired: the setlist, the removal and Clear on their own', async () => {
    renderCatalogOf(manyCharts(3))
    await rowTitled('Chart 0000')
    await tick('Chart 0000')

    expect(names()).toEqual(['Add to setlist', 'Remove', 'Clear'])
  })

  it("offers all six, in the concept's order, once the shell passes the other four", async () => {
    renderCatalogOf(manyCharts(3), {
      props: {
        onPlayAll: vi.fn(),
        onOpenAssets: vi.fn(),
        onEditMetadata: vi.fn(),
        onImport: vi.fn()
      }
    })
    await rowTitled('Chart 0000')
    await tick('Chart 0000')

    expect(names()).toEqual([
      'Play all',
      'Add to setlist',
      'Fetch missing assets',
      'Edit metadata',
      'Remove',
      'Clear'
    ])
  })

  it('hands the selected charts to Asset Studio', async () => {
    const onOpenAssets = vi.fn()
    const rows = manyCharts(4)
    renderCatalogOf(rows, { props: { onOpenAssets } })
    await rowTitled('Chart 0000')
    await tick('Chart 0001')
    await tick('Chart 0002')

    await fireEvent.click(barButton('Fetch missing assets'))
    await waitFor(() => expect(onOpenAssets).toHaveBeenCalledWith([rows[1], rows[2]]))
  })

  it('offers Edit metadata for one chart and holds it back for more', async () => {
    const onEditMetadata = vi.fn()
    const rows = manyCharts(4)
    renderCatalogOf(rows, { props: { onEditMetadata } })
    await rowTitled('Chart 0000')

    await tick('Chart 0002')
    expect(barButton('Edit metadata').disabled).toBe(false)
    await tick('Chart 0003')
    expect(barButton('Edit metadata').disabled).toBe(true)
    // Disabled, not gone, and it says what would enable it.
    expect(barButton('Edit metadata').getAttribute('title')).toMatch(/one chart/)
    await fireEvent.click(barButton('Edit metadata'))
    expect(onEditMetadata).not.toHaveBeenCalled()

    await tick('Chart 0003')
    await fireEvent.click(barButton('Edit metadata'))
    await waitFor(() => expect(onEditMetadata).toHaveBeenCalledWith(rows[2]))
    expect(onEditMetadata).toHaveBeenCalledTimes(1)
  })

  it('draws Import only when the shell has an importer, and never the drop strip', async () => {
    renderCatalogOf(manyCharts(2))
    await rowTitled('Chart 0000')
    expect(screen.queryByRole('button', { name: 'Import' })).toBeNull()
    cleanup()

    const onImport = vi.fn()
    renderCatalogOf(manyCharts(2), { props: { onImport } })
    await rowTitled('Chart 0000')
    await fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    expect(onImport).toHaveBeenCalledTimes(1)
    // The concept's dashed line about dropping files. Not drawn: see the note on the button.
    expect(screen.queryByText(/Drop a \.zip/)).toBeNull()
  })

  describe('Add to setlist', () => {
    const SETLISTS = [
      { id: 'one', name: 'Friday night', createdAt: '2026-09-01T00:00:00.000Z', entries: [] },
      { id: 'two', name: 'Warm up', createdAt: '2026-09-02T00:00:00.000Z', entries: [] }
    ]

    function withSetlists(rows: ChartRecord[]): {
      setlistsSetEntry: ReturnType<typeof vi.fn>
      setlistsCreate: ReturnType<typeof vi.fn>
    } {
      let held = SETLISTS.map((list) => ({ ...list, entries: [...list.entries] }))
      const setlistsSetEntry = vi.fn(
        (req: {
          id: string
          name: string | null
          artist: string | null
          charter: string | null
        }) => {
          held = held.map((list) =>
            list.id === req.id
              ? {
                  ...list,
                  entries: [
                    ...list.entries,
                    {
                      name: req.name ?? '',
                      artist: req.artist ?? '',
                      charter: req.charter ?? '',
                      addedAt: '2026-09-03T00:00:00.000Z'
                    }
                  ]
                }
              : list
          ) as typeof held
          return Promise.resolve(held)
        }
      )
      const setlistsCreate = vi.fn((req: { name: string }) => {
        held = [
          ...held,
          { id: 'new', name: req.name, createdAt: '2026-09-04T00:00:00.000Z', entries: [] }
        ]
        return Promise.resolve(held)
      })
      setlists.set(held)
      renderCatalogOf(rows, {
        bridge: { setlistsList: () => Promise.resolve(held), setlistsSetEntry, setlistsCreate }
      })
      return { setlistsSetEntry, setlistsCreate }
    }

    afterEach(() => setlists.set([]))

    it('lists the setlists and adds every selected chart to the one picked', async () => {
      const rows = manyCharts(4, (i) => ({ charter: `Charter ${i}` }))
      const { setlistsSetEntry } = withSetlists(rows)
      await rowTitled('Chart 0000')
      await tick('Chart 0001')
      await tick('Chart 0003')

      await fireEvent.click(barButton('Add to setlist'))
      await fireEvent.click(await screen.findByRole('button', { name: 'Warm up' }))

      await waitFor(() => expect(setlistsSetEntry).toHaveBeenCalledTimes(2))
      expect(setlistsSetEntry).toHaveBeenCalledWith({
        id: 'two',
        name: 'Chart 0001',
        artist: 'Iron Maiden',
        charter: 'Charter 1',
        member: true
      })
      expect(await screen.findByText('Added 2 charts to Warm up.')).toBeTruthy()
    })

    it('skips a chart with no name rather than adding its folder name to a list', async () => {
      const rows = [
        chart({ path: '/library/named', name: 'Named' }),
        chart({ path: '/library/unnamed-folder', name: null })
      ]
      const { setlistsSetEntry } = withSetlists(rows)
      await rowTitled('Named')
      await fireEvent.click(screen.getByRole('checkbox', { name: /^Select all/ }))

      await fireEvent.click(barButton('Add to setlist'))
      await fireEvent.click(await screen.findByRole('button', { name: 'Friday night' }))

      const notice = await screen.findByText(/Added 1 chart to Friday night\./)
      expect(notice.textContent).toMatch(/1 chart skipped/)
      expect(setlistsSetEntry).toHaveBeenCalledTimes(1)
    })

    it('makes a new setlist from the picker and adds the selection to it', async () => {
      const rows = manyCharts(2)
      const { setlistsCreate, setlistsSetEntry } = withSetlists(rows)
      await rowTitled('Chart 0000')
      await tick('Chart 0000')

      await fireEvent.click(barButton('Add to setlist'))
      const name = await screen.findByLabelText('Name for a new setlist')
      expect((screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement).disabled).toBe(
        true
      )
      await fireEvent.input(name, { target: { value: '  Sunday  ' } })
      await fireEvent.click(screen.getByRole('button', { name: 'Create' }))

      await waitFor(() => expect(setlistsCreate).toHaveBeenCalledWith({ name: 'Sunday' }))
      await waitFor(() =>
        expect(setlistsSetEntry).toHaveBeenCalledWith(expect.objectContaining({ id: 'new' }))
      )
      expect(await screen.findByText('Added 1 chart to Sunday.')).toBeTruthy()
    })
  })
})

/**
 * Removing charts from the Library.
 *
 * `chartRemove` is stubbed in every one of these: the real channel hands a path to
 * `shell.trashItem`, and a component test must not put anything in the machine's Trash. What is
 * pinned here is the confirmation's wording and count, that nothing is asked of main before it,
 * and what the list does with each answer the channel can give. The trashing itself, the
 * ordering against the catalog row, and the containment refusal are covered over real files in
 * `src/main/catalog/remove-chart.test.ts`.
 */
describe('Library: removing charts', () => {
  function renderRemovable(
    rows: ChartRecord[],
    chartRemove?: ReturnType<typeof vi.fn>
  ): { chartRemove: ReturnType<typeof vi.fn>; queries: CatalogFilter[] } {
    const { chartRemove: used, queries } = renderCatalogOf(rows, { chartRemove })
    return { chartRemove: used, queries }
  }

  /** Tick one chart and press Remove, which is how a single chart is removed now. */
  async function askToRemove(title: string): Promise<void> {
    await tick(title)
    await fireEvent.click(barButton('Remove'))
    await screen.findByRole('alertdialog')
  }

  // A destructive control repeated down the whole screen, which is what this replaced.
  it('has no Remove button on a row: the one in the bar is the only one', async () => {
    renderRemovable(LIBRARY)
    await rowTitled('YYZ')

    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull()
    await tick('YYZ')
    expect(screen.getAllByRole('button', { name: /^Remove/ })).toHaveLength(1)
    expect(barButton('Remove')).toBeTruthy()
  })

  it('asks before it removes, naming the chart, its path and the Trash', async () => {
    const { chartRemove } = renderRemovable(LIBRARY)

    await askToRemove('YYZ')

    expect(chartRemove).not.toHaveBeenCalled()
    const question = screen.getByText(/Remove YYZ from your library\?/)
    expect(question.textContent).toContain('goes to your system Trash')
    // "Remove this chart" reads like it takes the scores with it, and it does not: plays are
    // recorded against the chart, not its folder.
    expect(question.textContent).toContain('Your play history is kept')
    expect(screen.getByText('/library/Rush - YYZ')).toBeTruthy()
  })

  it('removes only the chart that was confirmed, and takes its row out of the list', async () => {
    const { chartRemove } = renderRemovable(LIBRARY)

    await askToRemove('YYZ')
    await fireEvent.click(screen.getByRole('button', { name: 'Move to Trash' }))

    expect(chartRemove).toHaveBeenCalledTimes(1)
    expect(chartRemove).toHaveBeenCalledWith('/library/Rush - YYZ')
    expect(await screen.findByText('Moved YYZ to the Trash.')).toBeTruthy()
    await waitFor(() => expect(screen.queryByText('YYZ')).toBeNull())
    expect(screen.getByText('Limelight')).toBeTruthy()
    expect(actionBar()).toBeNull()
  })

  it('counts one fewer chart afterwards without re-querying the list', async () => {
    // The row is dropped here rather than by reloading, because the watcher is about to run a
    // scan of its own over the same change and a re-query would race it for no gain.
    const { chartRemove, queries } = renderRemovable(LIBRARY)
    await rowTitled('YYZ')
    const asked = queries.length

    await askToRemove('YYZ')
    await fireEvent.click(screen.getByRole('button', { name: 'Move to Trash' }))

    await waitFor(() => expect(screen.getByText('1 chart')).toBeTruthy())
    expect(chartRemove).toHaveBeenCalledTimes(1)
    expect(queries).toHaveLength(asked)
  })

  it('changes nothing on the way out of the confirmation', async () => {
    const { chartRemove } = renderRemovable(LIBRARY)

    await askToRemove('YYZ')
    await fireEvent.click(screen.getByRole('button', { name: 'Keep it' }))

    expect(chartRemove).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Move to Trash' })).toBeNull()
    expect(screen.getByText('YYZ')).toBeTruthy()
    // Still ticked, with the bar back: declining the question is not clearing the selection.
    expect(actionBar()?.querySelector('.picked')?.textContent).toBe('1 selected')
  })

  it('backs out on Escape, and puts focus on the safe answer when it asks', async () => {
    const { chartRemove } = renderRemovable(LIBRARY)

    await askToRemove('YYZ')
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep it' }))
    )
    await fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' })

    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(chartRemove).not.toHaveBeenCalled()
  })

  it('keeps the row and says the chart is still there when trashing fails', async () => {
    // The failure that matters. Nothing moved, so the row must not disappear, and the user must
    // not read a row that is still there as a list that failed to refresh.
    renderRemovable(
      LIBRARY,
      vi.fn(() => Promise.reject(new Error('Failed to move item to trash')))
    )

    await askToRemove('YYZ')
    await fireEvent.click(screen.getByRole('button', { name: 'Move to Trash' }))

    expect(await screen.findByText(/Failed to move item to trash/)).toBeTruthy()
    expect(screen.getByText(/still on disk and still in your library/)).toBeTruthy()
    expect(screen.getByText('YYZ')).toBeTruthy()
    // Still ticked, so the next press is a retry of exactly that chart.
    expect(actionBar()?.querySelector('.picked')?.textContent).toBe('1 selected')
  })

  it('reports a chart that had already left the disk as the non-event it is', async () => {
    renderRemovable(
      LIBRARY,
      vi.fn((path: string) => Promise.resolve({ path, outcome: 'already-gone' as const }))
    )

    await askToRemove('YYZ')
    await fireEvent.click(screen.getByRole('button', { name: 'Move to Trash' }))

    expect(
      await screen.findByText('YYZ was no longer on disk, so only its catalog entry was removed.')
    ).toBeTruthy()
    expect(screen.queryByText(/Could not move/)).toBeNull()
    await waitFor(() => expect(screen.queryByText('YYZ')).toBeNull())
  })

  it('drops the question when the selection changes under it', async () => {
    const { chartRemove } = renderRemovable(LIBRARY)

    await askToRemove('YYZ')
    await tick('Limelight')

    // The question was about one chart and two are ticked now. It has to be asked again.
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(chartRemove).not.toHaveBeenCalled()
    expect(actionBar()?.querySelector('.picked')?.textContent).toBe('2 selected')
  })

  /**
   * One confirmation for the whole selection, and what it has to say: how many, and that it is
   * the Trash. For "everything in this view" the number is the catalog's, not the page's.
   */
  it('asks once for several, naming the count and the Trash', async () => {
    const { chartRemove } = renderRemovable(manyCharts(6))
    await rowTitled('Chart 0000')
    await tick('Chart 0001')
    await tick('Chart 0002')
    await tick('Chart 0004')

    await fireEvent.click(barButton('Remove'))
    const dialog = await screen.findByRole('alertdialog')

    expect(chartRemove).not.toHaveBeenCalled()
    const said = (dialog.textContent ?? '').replace(/\s+/g, ' ')
    expect(said).toContain('Remove 3 charts from your library?')
    expect(said).toContain('They go to your system Trash')
    expect(said).toContain('Encore never deletes a chart permanently')
    expect(said).toContain('Your play history is kept')
    expect(said).toContain('Chart 0001, Chart 0002, Chart 0004.')
    // One question, and its button repeats the number.
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Move 3 charts to Trash' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Keep them' })).toBeTruthy()
  })

  it('says how many the whole view holds before removing them, and how many are off screen', async () => {
    const { chartRemove } = renderRemovable(manyCharts(250))
    await rowTitled('Chart 0000')

    await fireEvent.click(screen.getByRole('checkbox', { name: /^Select all/ }))
    await fireEvent.click(barButton('Remove'))
    const dialog = await screen.findByRole('alertdialog')

    const said = (dialog.textContent ?? '').replace(/\s+/g, ' ')
    // 250, not the hundred rows on screen.
    expect(said).toContain('Remove 250 charts from your library?')
    expect(said).toContain('They go to your system Trash')
    expect(said).toContain('and 247 more.')
    expect(said).toContain('150 of these are further down this view than the list has loaded.')
    expect(screen.getByRole('button', { name: 'Move 250 charts to Trash' })).toBeTruthy()
    expect(chartRemove).not.toHaveBeenCalled()
  })

  it('removes exactly the charts the question counted, one call each', async () => {
    const rows = manyCharts(130)
    const { chartRemove } = renderRemovable(rows)
    await rowTitled('Chart 0000')
    await fireEvent.click(screen.getByRole('checkbox', { name: /^Select all/ }))
    await tick('Chart 0003')

    await fireEvent.click(barButton('Remove'))
    await screen.findByRole('alertdialog')
    await fireEvent.click(screen.getByRole('button', { name: 'Move 129 charts to Trash' }))

    await waitFor(() => expect(chartRemove).toHaveBeenCalledTimes(129))
    const removed = chartRemove.mock.calls.map((call) => call[0] as string)
    expect(removed).not.toContain(rows[3].path)
    // Including the thirty that were never on screen.
    expect(removed).toContain(rows[129].path)
    expect(await screen.findByText('Moved 129 charts to the Trash.')).toBeTruthy()
    // The one that was unticked is all that is left, and the list says so.
    await waitFor(() => expect(screen.getByText('1 chart')).toBeTruthy())
    expect(screen.getByText('Chart 0003')).toBeTruthy()
    expect(actionBar()).toBeNull()
  })

  it('carries on past a chart that will not move, and leaves that one ticked', async () => {
    const rows = manyCharts(4)
    const chartRemove = vi.fn((path: string) =>
      path === rows[1].path
        ? Promise.reject(new Error('folder is open in another program'))
        : Promise.resolve({ path, outcome: 'trashed' as const })
    )
    renderRemovable(rows, chartRemove)
    await rowTitled('Chart 0000')
    await fireEvent.click(screen.getByRole('checkbox', { name: /^Select all/ }))

    await fireEvent.click(barButton('Remove'))
    await screen.findByRole('alertdialog')
    await fireEvent.click(screen.getByRole('button', { name: 'Move 4 charts to Trash' }))

    await waitFor(() => expect(chartRemove).toHaveBeenCalledTimes(4))
    expect(await screen.findByText('Moved 3 charts to the Trash.')).toBeTruthy()
    const failure = await screen.findByText(/Could not move 1 chart to the Trash/)
    expect(failure.textContent).toContain('still on disk')
    expect(failure.textContent).toContain('Chart 0001: folder is open in another program')
    await waitFor(() =>
      expect(actionBar()?.querySelector('.picked')?.textContent).toBe('1 selected')
    )
  })

  it('can be stopped part way, leaving the rest where they were', async () => {
    const rows = manyCharts(5)
    let release: (() => void) | null = null
    const chartRemove = vi.fn(
      (path: string) =>
        new Promise<{ path: string; outcome: 'trashed' }>((resolve) => {
          release = () => resolve({ path, outcome: 'trashed' })
        })
    )
    renderRemovable(rows, chartRemove)
    await rowTitled('Chart 0000')
    await fireEvent.click(screen.getByRole('checkbox', { name: /^Select all/ }))
    await fireEvent.click(barButton('Remove'))
    await screen.findByRole('alertdialog')
    await fireEvent.click(screen.getByRole('button', { name: 'Move 5 charts to Trash' }))

    // The first removal is out. Stop is pressed while it is, and it is allowed to finish.
    await waitFor(() => expect(chartRemove).toHaveBeenCalledTimes(1))
    expect(await screen.findByText(/Moving\s+0 of 5 charts/)).toBeTruthy()
    await fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    release?.()

    expect(
      await screen.findByText(/Moved 1 chart to the Trash\. Stopped with 4 charts left/)
    ).toBeTruthy()
    expect(chartRemove).toHaveBeenCalledTimes(1)
  })
})

describe('the library in groups', () => {
  const GROUPS = {
    groups: [
      { value: 'Yes', count: 3, art: 'a'.repeat(32) },
      { value: 'Rush', count: 1200, art: null }
    ],
    ungrouped: 2
  }
  const LEVEL_GROUPS = {
    groups: ['relaxed', 'medium', 'hard', 'intense'].map((value, i) => ({
      value,
      count: i,
      art: null
    })),
    ungrouped: 0
  }

  function renderGroups(): Record<string, ReturnType<typeof vi.fn>> {
    const api = {
      catalogQuery: vi.fn(() => Promise.resolve([])),
      catalogCount: vi.fn(() => Promise.resolve(1205)),
      catalogGroups: vi.fn(({ by }: { by: string }) =>
        Promise.resolve(by === 'level' ? LEVEL_GROUPS : GROUPS)
      ),
      settingsSet: vi.fn((next: unknown) => Promise.resolve(next)),
      updatesLast: vi.fn(() => Promise.resolve([]))
    }
    vi.stubGlobal('encore', api)
    render(Library, { onOpenChart: () => {}, onSelectChart: () => {} })
    return api
  }
  const show = (name: string): Promise<boolean> =>
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name })
    )
  const names = (): (string | null)[] =>
    [...document.querySelectorAll('.group .name')].map((el) => el.textContent)

  afterEach(() => libraryFilter.set({ ...EMPTY_LIBRARY_FILTER }))

  it('shows the artists with how many songs each has, and can put them in A to Z', async () => {
    const api = renderGroups()
    await show('Artists')
    await waitFor(() => expect(names()).toEqual(['Yes', 'Rush']))
    expect(api.catalogGroups).toHaveBeenLastCalledWith({
      by: 'artist',
      part: 'guitar',
      filter: { search: '', offset: 0, limit: 100 }
    })
    expect(screen.getByText('1,200 songs')).toBeTruthy()
    expect(screen.getByText(/2 songs have\s+no artist written/)).toBeTruthy()
    expect(document.querySelector('table')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
    await fireEvent.click(screen.getByRole('button', { name: 'A to Z' }))
    expect(names()).toEqual(['Rush', 'Yes'])
  })

  it('opens an artist as songs, and leads back to all of them', async () => {
    const api = renderGroups()
    await show('Artists')
    await fireEvent.click(await screen.findByRole('button', { name: /^Rush/ }))
    expect(get(libraryFilter)).toMatchObject({ view: 'songs', from: 'artist', artist: 'Rush' })
    expect(api.catalogQuery).toHaveBeenLastCalledWith(expect.objectContaining({ artist: 'Rush' }))

    await fireEvent.click(await screen.findByRole('button', { name: 'All artists' }))
    expect(get(libraryFilter)).toMatchObject({ view: 'artist', from: null, artist: '' })
    await waitFor(() => expect(names()).toEqual(['Yes', 'Rush']))
  })

  it('keeps the saved view, so the artists can be those of the favourites', async () => {
    const api = renderGroups()
    await fireEvent.click(await screen.findByRole('button', { name: /^Favourites/ }))
    await show('Artists')
    await waitFor(() =>
      expect(api.catalogGroups).toHaveBeenLastCalledWith(
        expect.objectContaining({ filter: expect.objectContaining({ favouritesOnly: true }) })
      )
    )
  })

  it('leaves Needs attention for all songs, which is the one view that cannot be grouped', async () => {
    renderGroups()
    await fireEvent.click(await screen.findByRole('button', { name: /^Needs attention/ }))
    await show('Genres')
    expect(get(libraryFilter)).toMatchObject({ tab: 'all', view: 'genre' })
    await fireEvent.click(screen.getByRole('button', { name: /^Needs attention/ }))
    expect(get(libraryFilter)).toMatchObject({ tab: 'attention', view: 'songs' })
  })

  it('sorts songs by how hard they are on the part played, and remembers the part', async () => {
    const api = renderGroups()
    await show('Difficulty')
    await waitFor(() => expect(names()).toEqual(['Relaxed', 'Medium', 'Hard', 'Intense']))
    // Nothing is that easy here, so there is nothing to open.
    expect((screen.getByRole('button', { name: /^Relaxed/ }) as HTMLButtonElement).disabled).toBe(
      true
    )
    await fireEvent.click(screen.getByRole('button', { name: 'Drums' }))
    expect(api.catalogGroups).toHaveBeenLastCalledWith(
      expect.objectContaining({ by: 'level', part: 'drums' })
    )
    await waitFor(() =>
      expect(api.settingsSet).toHaveBeenCalledWith(expect.objectContaining({ playedPart: 'drums' }))
    )
    await fireEvent.click(await screen.findByRole('button', { name: /^Hard/ }))
    await waitFor(() =>
      expect(api.catalogQuery).toHaveBeenLastCalledWith(
        expect.objectContaining({ level: { part: 'drums', level: 'hard' } })
      )
    )
  })
})
