import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte'
import { get } from 'svelte/store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HealthSummary } from '../../../../shared/health'
import type { LibraryComposition, LibraryStorage } from '../../../../shared/library-stats'
import type { RecentPlay } from '../../../../shared/play'
import type { ChartRecord, JobProgress } from '../../../../shared/schemas'
import { ChartRecordSchema } from '../../../../shared/schemas'
import { defaultSettings } from '../../../../shared/settings-defaults'
import type { UpdateLibraryStatus } from '../../../../shared/updates'
import type { ChartData } from '../api/enchor'
import { resetCharterUploads } from '../stores/charter-uploads'
import { resetHealth } from '../stores/health'
import { importOpen } from '../stores/import'
import { resetJumpBack } from '../stores/jump-back'
import { resetComposition } from '../stores/library-composition'
import { EMPTY_LIBRARY_FILTER, libraryFilter } from '../stores/library-filter'
import { storage, storageError } from '../stores/library-storage'
import { resetLibraryUpdates } from '../stores/library-updates'
import { resetRecentlyAdded } from '../stores/recently-added'
import { scanProgress } from '../stores/scan'
import { settings } from '../stores/settings'

// The queue is the player bar's business and is tested there. A spy in its place is what lets
// these tests say what Home hands it without a preview controller behind the call.
vi.mock('../preview/queue-entry', () => ({ playCharts: vi.fn(() => Promise.resolve(true)) }))
const { playCharts } = await import('../preview/queue-entry')
const { default: Home } = await import('./Home.svelte')

const HOUR = 3_600_000

/** The two dashes a placeholder is usually drawn with, built here so this file holds neither. */
const DASHES = [String.fromCharCode(0x2014), String.fromCharCode(0x2013)]
const GIB = 1024 ** 3

const chart = (name: string, fields: Record<string, unknown> = {}): ChartRecord =>
  ChartRecordSchema.parse({
    path: `/library/${name}`,
    name,
    artist: 'Glass Harbor',
    charter: 'Ashgrove',
    chartType: 'folder',
    folderHash: name,
    modifiedTime: 0,
    cloneHeroChecksum: `sum-${name}`,
    addedAt: Date.now() - 2 * HOUR,
    ...fields
  })

/** Enough of a search result for a row to draw. The API sends every one of these on every hit. */
const upload = (chartId: number, fields: Partial<ChartData> = {}): ChartData =>
  ({
    chartId,
    songId: chartId,
    md5: String(chartId).padStart(32, 'a'),
    albumArtMd5: null,
    hasVideoBackground: false,
    name: `Upload ${chartId}`,
    artist: 'Ember Atlas',
    charter: 'Ashgrove',
    // An hour past the whole days, so the label does not turn on when in the test this ran.
    modifiedTime: new Date(Date.now() - chartId * 24 * HOUR - HOUR).toISOString(),
    ...fields
  }) as ChartData

const play = (name: string, fields: Partial<RecentPlay> = {}): RecentPlay => ({
  checksum: `sum-${name}`,
  playedAt: new Date(Date.now() - 7 * HOUR).toISOString(),
  songName: name,
  artistName: 'Glass Harbor',
  charterName: 'Ashgrove',
  instrument: 'Guitar',
  difficulty: 'expert',
  score: 100_000,
  accuracy: 0.961,
  isFc: false,
  isPfc: false,
  ...fields
})

const composition = (fields: Partial<LibraryComposition> = {}): LibraryComposition => ({
  chartCount: 4000,
  charterCount: 143,
  totalLengthMs: 262 * HOUR,
  chartsWithLength: 4000,
  genres: { top: [], otherValues: 0, otherCharts: 0, unknownCharts: 0 },
  charters: {
    top: [
      { value: 'Ashgrove', count: 900 },
      { value: 'Quillfeather', count: 400 }
    ],
    otherValues: 141,
    otherCharts: 2700,
    unknownCharts: 0
  },
  decades: { known: [], unknownCharts: 0 },
  lengths: { buckets: [], unknownCharts: 0 },
  intensity: [],
  ...fields
})

const health = (fields: Partial<HealthSummary> = {}): HealthSummary => ({
  checkedAt: Date.now() - HOUR,
  checkedKind: 'full',
  chartsChecked: 4000,
  chartsWithFindings: 900,
  brokenCharts: 12,
  attentionCharts: 30,
  bySeverity: {
    blocking: { charts: 12, findings: 14 },
    quality: { charts: 890, findings: 24_000 },
    portability: { charts: 6, findings: 6 }
  },
  fixable: { charts: 9, findings: 11 },
  running: null,
  ...fields
})

const updates = (fields: Partial<UpdateLibraryStatus> = {}): UpdateLibraryStatus => ({
  lastRunAt: Date.now() - 5 * HOUR - 60_000,
  lastOutcome: 'complete',
  lastCompleteAt: Date.now() - 5 * HOUR - 60_000,
  checkable: 4000,
  checked: 4000,
  outdated: 7,
  ignored: 0,
  due: 0,
  running: null,
  nextAutoAt: null,
  ...fields
})

const disk = (fields: Partial<LibraryStorage> = {}): LibraryStorage => ({
  chartCount: 4000,
  measuredCharts: 4000,
  totalBytes: 137 * GIB,
  videoBytes: 93 * GIB,
  ...fields
})

const progress = (status: JobProgress['status'], percent: number): JobProgress => ({
  jobId: 'scan',
  kind: 'scan',
  phase: status === 'running' ? 'scanning' : status,
  percent,
  message: null,
  status
})

const chorusAnswer = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify({ found: 1, out_of: 1, page: 1, search_time_ms: 1, data }), {
    status
  })

const RECENT = [chart('Paper Lanterns'), chart('Undertow'), chart('Halogen')]

interface World {
  /** What `fetch` is, which is the only road to Chorus Encore. */
  fetch: ReturnType<typeof vi.fn>
  onNavigate: ReturnType<typeof vi.fn>
  onSelectChart: ReturnType<typeof vi.fn>
  api: Record<string, ReturnType<typeof vi.fn>>
  unmount: () => void
}

/**
 * Home over a library that has everything: charts, a health report, an update check, a
 * measured size, plays and uploads. A test takes the one thing it is about out of `over`.
 */
function renderHome(over: Record<string, unknown> = {}, folders = true): World {
  if (folders) {
    settings.set({ ...defaultSettings(), libraryFolders: [{ path: '/songs', isDefault: true }] })
  }
  const answers: Record<string, unknown> = {
    rows: RECENT,
    total: 4000,
    plays: [play('Paper Lanterns'), play('Undertow', { isFc: true })],
    chorus: () => chorusAnswer([upload(1), upload(2)]),
    ...over
  }
  const reply = (key: string, otherwise: unknown) => (): Promise<unknown> => {
    const value = key in over ? over[key] : otherwise
    return value instanceof Error ? Promise.reject(value) : Promise.resolve(value)
  }
  const api: World['api'] = {
    catalogQuery: vi.fn((query: { sort?: string; search?: string }) => {
      const rows = answers.rows
      if (rows instanceof Error) return Promise.reject(rows)
      if (query.sort === 'added' || !Array.isArray(rows)) return Promise.resolve(rows)
      // The lookup Jump back in makes: the title the game recorded, matched on the checksum.
      const words = (query.search ?? '').toLowerCase().split(/\s+/)
      return Promise.resolve(
        (rows as ChartRecord[]).filter((row) =>
          words.every((word) => `${row.name} ${row.artist}`.toLowerCase().includes(word))
        )
      )
    }),
    catalogCount: vi.fn(reply('total', 4000)),
    catalogComposition: vi.fn(reply('composition', composition())),
    catalogStorage: vi.fn(reply('storage', disk())),
    healthSummary: vi.fn(reply('health', health())),
    onHealth: vi.fn(() => () => {}),
    updatesLibraryStatus: vi.fn(reply('updates', updates())),
    onUpdatesLibrary: vi.fn(() => () => {}),
    playStatus: vi.fn(
      reply('playStatus', { available: true, reason: 'ok', path: '/scores', plays: 2 })
    ),
    playInsights: vi.fn(() => Promise.resolve({ recent: answers.plays })),
    onPlayRecorded: vi.fn(() => () => {}),
    existsByMeta: vi.fn((charts: { name: string }[]) =>
      Promise.resolve(charts.map((c) => c.name === 'Already On The Shelf'))
    ),
    downloadAdd: vi.fn(reply('downloadAdd', undefined)),
    catalogScan: vi.fn(() => Promise.resolve()),
    catalogScanCancel: vi.fn(() => Promise.resolve())
  }
  vi.stubGlobal('encore', { platform: 'linux', ...api })
  const fetchFn = vi.fn(() => Promise.resolve((answers.chorus as () => Response)()))
  vi.stubGlobal('fetch', fetchFn)
  const onNavigate = vi.fn()
  const onSelectChart = vi.fn()
  const { unmount } = render(Home, { onNavigate, onSelectChart })
  return { fetch: fetchFn, onNavigate, onSelectChart, api, unmount }
}

/**
 * A read that has not answered, for the states a page draws while it waits.
 *
 * Released when the test ends and never left hanging: the storage store shares one read between
 * callers, so a promise that never settled would be the read every later test was handed.
 */
const waiting: (() => void)[] = []
function unanswered(): Promise<unknown> {
  return new Promise((resolve) => waiting.push(() => resolve(undefined)))
}

const tile = (id: string): HTMLElement => {
  const found = document.querySelector<HTMLElement>(`[data-tile="${id}"]`)
  if (found === null) throw new Error(`no ${id} tile`)
  return found
}
const tileText = (id: string): string[] =>
  ['.t-label', '.t-value', '.t-line'].map((part) => tile(id).querySelector(part)?.textContent ?? '')

/** A block of the page by its heading. Waited for, since none is drawn until the catalog answers. */
const section = (name: RegExp): Promise<HTMLElement> => screen.findByRole('region', { name })

/** Long enough for every read a mount starts to have answered and been drawn. */
const settled = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

afterEach(async () => {
  // Unmounted before the stores are reset, and not by the library's own hook after it. The
  // health store counts its listeners, and a page leaving after the count was zeroed takes it
  // to minus one, which the next mount reads as somebody else already listening.
  cleanup()
  waiting.splice(0).forEach((release) => release())
  await settled()
  vi.unstubAllGlobals()
  vi.mocked(playCharts).mockClear()
  scanProgress.set(null)
  settings.set(defaultSettings())
  resetRecentlyAdded()
  resetJumpBack()
  resetCharterUploads()
  resetHealth()
  resetLibraryUpdates()
  resetComposition()
  storage.set(null)
  storageError.set(null)
  importOpen.set(false)
  libraryFilter.set({ ...EMPTY_LIBRARY_FILTER })
})

describe('Home before the catalog has answered', () => {
  it('claims nothing about the library: no tiles and no first-run screen', () => {
    renderHome({ total: unanswered() })
    expect(document.querySelector('.tiles')).toBeNull()
    expect(document.querySelector('.first-run')).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: 'Home' })).toBeTruthy()
  })

  it('says the catalog could not be read, in one line, when nothing can say how big it is', async () => {
    renderHome({
      rows: new Error('database is locked'),
      composition: new Error('database is locked')
    })
    const note = await screen.findByText('Encore could not read the catalog.')
    expect(note.getAttribute('title')).toBe('database is locked')
    expect(document.querySelector('.tiles')).toBeNull()
    expect(document.querySelector('.first-run')).toBeNull()
  })

  it('takes the count from the composition when the list failed, and says the list did', async () => {
    renderHome({ rows: new Error('database is locked') })
    await waitFor(() => expect(tileText('library')[1]).toBe('4,000'))
    const region = await section(/Recently added/)
    expect(within(region).getByText('Encore could not read the catalog.')).toBeTruthy()
    expect(region.querySelector('.row')).toBeNull()
  })

  it('treats rows that are not rows as a failed read and keeps drawing', async () => {
    renderHome({ rows: [{ name: 'no path' }], composition: new Error('nope') })
    await screen.findByText('Encore could not read the catalog.')
    // The page is still alive: a store that threw in a notification would stop this redraw.
    scanProgress.set(progress('running', 12))
    expect(await screen.findByRole('button', { name: 'Cancel scan' })).toBeTruthy()
  })
})

describe('Home with no library', () => {
  it('draws one first-run screen for a library with no folder, and no tiles', async () => {
    const world = renderHome({ rows: [], total: 0 }, false)
    expect(await screen.findByRole('heading', { name: 'No library folder yet' })).toBeTruthy()
    expect(document.querySelector('.tiles')).toBeNull()
    expect(document.querySelectorAll('.way')).toHaveLength(3)

    await fireEvent.click(screen.getByRole('button', { name: /Add a folder/ }))
    expect(world.onNavigate).toHaveBeenLastCalledWith('settings')
    await fireEvent.click(screen.getByRole('button', { name: /Find charts/ }))
    expect(world.onNavigate).toHaveBeenLastCalledWith('browse')
  })

  it('opens the import dialog from the third way forward', async () => {
    renderHome({ rows: [], total: 0 }, false)
    expect(get(importOpen)).toBe(false)
    await fireEvent.click(await screen.findByRole('button', { name: /Import a file/ }))
    expect(get(importOpen)).toBe(true)
  })

  it('offers the scan when a folder is set and nothing has been scanned', async () => {
    const world = renderHome({ rows: [], total: 0 })
    expect(await screen.findByRole('heading', { name: 'Nothing scanned yet' })).toBeTruthy()
    await fireEvent.click(screen.getByRole('button', { name: /Scan library/ }))
    expect(world.api.catalogScan).toHaveBeenCalledTimes(1)
    expect(world.onNavigate).not.toHaveBeenCalled()
  })

  it('points back at the folder when a finished scan found nothing', async () => {
    const world = renderHome({ rows: [], total: 0 })
    scanProgress.set(progress('done', 100))
    expect(await screen.findByRole('heading', { name: 'No charts found' })).toBeTruthy()
    await fireEvent.click(screen.getByRole('button', { name: /Check the folder/ }))
    expect(world.onNavigate).toHaveBeenLastCalledWith('settings')
  })

  it('sends nothing to Chorus Encore, and reads no play log, for a library with no charts', async () => {
    const world = renderHome({ rows: [], total: 0 })
    await screen.findByRole('heading', { name: 'Nothing scanned yet' })
    await settled()
    expect(world.fetch).not.toHaveBeenCalled()
    expect(screen.queryByText('Jump back in')).toBeNull()
    expect(screen.queryByText('Recently added')).toBeNull()
  })

  it('never shows the lede a full library gets', async () => {
    renderHome({ rows: [], total: 0 })
    await screen.findByRole('heading', { name: 'Nothing scanned yet' })
    expect(document.querySelector('.lede')?.textContent).not.toMatch(/ready|charts/)
  })
})

/**
 * Home is where the first-run user lands: Welcome saves the folder, starts the scan and closes
 * itself immediately (catalog:scan resolves once the scan has STARTED, not once it is finished),
 * so this view is the one on screen for the whole scan. A cancel that only existed in the
 * Library would be a control the user who most needs it has to go looking for.
 */
describe('Home while a scan runs', () => {
  it('offers no cancel until a scan is actually running', async () => {
    renderHome({ rows: [], total: 0 })
    await screen.findByRole('heading', { name: 'Nothing scanned yet' })
    expect(screen.queryByRole('button', { name: /cancel/i })).toBeNull()
  })

  it('says how far the scan has got and asks main to stop it when the cancel is pressed', async () => {
    const world = renderHome({ rows: [], total: 0 })
    scanProgress.set(progress('running', 40))

    expect(await screen.findByRole('heading', { name: 'Reading your library' })).toBeTruthy()
    expect(document.querySelector('.lede')?.textContent).toMatch(/Scanning your library,\s*40%/)
    expect(
      screen.getByRole('progressbar', { name: 'Library scan' }).getAttribute('aria-valuenow')
    ).toBe('40')
    expect((screen.getByRole('button', { name: /Scanning/ }) as HTMLButtonElement).disabled).toBe(
      true
    )

    await fireEvent.click(screen.getByRole('button', { name: 'Cancel scan' }))
    expect(world.api.catalogScanCancel).toHaveBeenCalledTimes(1)
  })

  it('offers the cancel over a library that already has charts, too', async () => {
    renderHome()
    await screen.findByText('Recently added')
    scanProgress.set(progress('running', 5))
    expect(await screen.findByRole('button', { name: 'Cancel scan' })).toBeTruthy()
  })

  it('reads the library again after a cancel, because the rows it wrote were kept', async () => {
    const world = renderHome({ rows: [], total: 0 })
    await screen.findByRole('heading', { name: 'Nothing scanned yet' })
    const before = world.api.catalogCount.mock.calls.length

    scanProgress.set(progress('running', 40))
    scanProgress.set(progress('canceled', 42))
    await waitFor(() => expect(world.api.catalogCount.mock.calls.length).toBeGreaterThan(before))
  })
})

describe("Home's four tiles", () => {
  it('prints a real number on each, with one line under it', async () => {
    renderHome()
    await waitFor(() => expect(tileText('storage')[1]).toBe('137 GB'))

    expect(tileText('library')).toEqual(['Library', '4,000', '262 h of music · 143 charters'])
    expect(tileText('health')).toEqual(['Health', '12', 'broken of 4,000 checked'])
    expect(tileText('updates')).toEqual(['Updates', '7', 'different on Chorus · checked 5 h ago'])
    expect(tileText('storage')).toEqual(['Storage', '137 GB', '93 GB of it is video'])
    expect(document.querySelectorAll('.tile')).toHaveLength(4)
    expect(document.querySelector('.lede')?.textContent).toMatch(/4,000\s+charts ready/)
  })

  it('opens the view that owns each number', async () => {
    const world = renderHome()
    await screen.findByText('Recently added')
    const went: [string, string][] = [
      ['library', 'library'],
      ['health', 'tools'],
      ['updates', 'tools'],
      ['storage', 'stats']
    ]
    for (const [id, view] of went) {
      await fireEvent.click(tile(id))
      expect(world.onNavigate).toHaveBeenLastCalledWith(view)
    }
    expect(world.onNavigate).toHaveBeenCalledTimes(4)
  })

  it('colours a figure by what it says and never colours a word', async () => {
    renderHome()
    await waitFor(() => expect(tileText('health')[1]).toBe('12'))
    expect(tile('health').classList.contains('warn')).toBe(true)
    expect(tile('updates').classList.contains('accent')).toBe(true)
    expect(tile('health').querySelector('.t-value')?.classList.contains('words')).toBe(false)
  })

  it('says a clean library is clean with a counted zero', async () => {
    renderHome({ health: health({ brokenCharts: 0 }), updates: updates({ outdated: 0 }) })
    await waitFor(() => expect(tileText('health')[1]).toBe('0'))
    expect(tile('health').classList.contains('good')).toBe(true)
    await waitFor(() => expect(tileText('updates')[1]).toBe('0'))
    expect(tile('updates').classList.contains('plain')).toBe(true)
  })

  it('says in words that the library was never checked, and not zero', async () => {
    renderHome({
      health: health({ checkedAt: null, checkedKind: null, brokenCharts: 0, chartsChecked: 0 }),
      updates: updates({
        lastRunAt: null,
        lastOutcome: null,
        lastCompleteAt: null,
        checked: 0,
        outdated: 0
      })
    })
    await waitFor(() => expect(tileText('health')[1]).toBe('Not checked'))
    expect(tileText('health')[2]).toBe('No check has finished yet')
    expect(tile('health').querySelector('.t-value')?.classList.contains('words')).toBe(true)
    await waitFor(() => expect(tileText('updates')[1]).toBe('Not checked'))
    expect(tileText('updates')[2]).toBe('The daily check has not run yet')
  })

  it('shows a health check that is running, with how far it has got', async () => {
    renderHome({ health: health({ running: { kind: 'full', done: 1000, total: 4000 } }) })
    await waitFor(() => expect(tileText('health')[2]).toBe('Checking now, 1,000 of 4,000'))
    expect(tileText('health')[1]).toBe('12')
    const bar = tile('health').querySelector<HTMLElement>('.t-progress span')
    expect(bar?.style.width).toBe('25%')
    expect(tile('library').querySelector('.t-progress')).toBeNull()
  })

  it('shows an update check that is running', async () => {
    renderHome({
      updates: updates({
        running: {
          phase: 'sweep',
          requests: 3,
          chartsDone: 100,
          chartsTotal: 400,
          waitingUntil: null
        }
      })
    })
    await waitFor(() => expect(tileText('updates')[2]).toBe('Checking now, 100 of 400'))
  })

  it('says each figure is loading, in words, while its read is out', async () => {
    renderHome({
      health: unanswered(),
      updates: unanswered(),
      storage: unanswered(),
      composition: unanswered()
    })
    await screen.findByText('Recently added')

    expect(tileText('library')).toEqual(['Library', '4,000', 'Adding up the music'])
    expect(tileText('health').slice(1)).toEqual(['Loading', 'Reading the stored report'])
    expect(tileText('updates').slice(1)).toEqual(['Loading', 'Reading the last check'])
    expect(tileText('storage').slice(1)).toEqual(['Measuring', 'Sizing every chart, once'])
  })

  it('says a figure is unavailable when its read failed, and keeps the other three', async () => {
    renderHome({ health: new Error('no such channel') })
    await waitFor(() => expect(tileText('health')[1]).toBe('Unavailable'))
    expect(tile('health').getAttribute('title')).toBe('no such channel')
    await waitFor(() => expect(tileText('storage')[1]).toBe('137 GB'))
    expect(tileText('updates')[1]).toBe('7')
    expect(tileText('library')[1]).toBe('4,000')
  })

  it('treats an answer that is not the right shape as unavailable, on every tile', async () => {
    renderHome({
      health: { brokenCharts: 'many' },
      updates: { outdated: 7 },
      storage: { totalBytes: -1 },
      composition: { chartCount: 4000 }
    })
    await waitFor(() => expect(tileText('health')[1]).toBe('Unavailable'))
    await waitFor(() => expect(tileText('updates')[1]).toBe('Unavailable'))
    await waitFor(() => expect(tileText('storage')[1]).toBe('Unavailable'))
    await waitFor(() => expect(tileText('library')[2]).toBe('The music could not be added up'))
    expect(tileText('library')[1]).toBe('4,000')
  })

  it('never prints a dash, a blank or a placeholder on any tile in any of those states', async () => {
    const states: Record<string, unknown>[] = [
      {},
      {
        health: unanswered(),
        updates: unanswered(),
        storage: unanswered(),
        composition: unanswered()
      },
      {
        health: new Error('x'),
        updates: new Error('x'),
        storage: new Error('x'),
        composition: new Error('x')
      },
      { health: null, updates: null, storage: null, composition: null }
    ]
    for (const state of states) {
      const world = renderHome(state)
      await screen.findByText('Recently added')
      await settled()
      for (const id of ['library', 'health', 'updates', 'storage']) {
        const [, value, line] = tileText(id)
        expect(value.trim()).not.toBe('')
        expect(line.trim()).not.toBe('')
        expect(DASHES.some((dash) => `${value} ${line}`.includes(dash))).toBe(false)
        expect(`${value} ${line}`).not.toMatch(/^-$|NaN|undefined|null/)
      }
      world.unmount()
      waiting.splice(0).forEach((release) => release())
      await settled()
      resetHealth()
      resetLibraryUpdates()
      resetComposition()
      resetRecentlyAdded()
      storage.set(null)
      storageError.set(null)
    }
  })
})

describe('Jump back in', () => {
  it('draws the charts played last, newest first, with how each went', async () => {
    renderHome()
    const region = await section(/Jump back in/)
    await within(region).findByText('Paper Lanterns')

    const cards = [...region.querySelectorAll('.jump')]
    expect(cards.map((c) => c.querySelector('.j-name')?.textContent)).toEqual([
      'Paper Lanterns',
      'Undertow'
    ])
    expect(cards[0].querySelector('.chip')?.textContent).toBe('96%')
    expect(cards[1].querySelector('.chip')?.textContent).toBe('FC')
    expect(cards[0].querySelector('.j-note')?.textContent).toBe('Expert · 7 h ago')
    expect(cards[0].querySelector('.j-note')?.getAttribute('title')).toMatch(/^Expert Guitar, /)
  })

  it('says where the plays come from, on the label and its hover', async () => {
    renderHome()
    const source = within(await section(/Jump back in/)).getByText("from Encore's play log")
    expect(source.getAttribute('title')).toMatch(/since it was installed/)
  })

  it('marks a perfect full combo, and draws no figure for a play with no notes on record', async () => {
    renderHome({
      plays: [
        play('Paper Lanterns', { isPfc: true, isFc: true }),
        play('Undertow', { accuracy: null })
      ]
    })
    const region = await section(/Jump back in/)
    await within(region).findByText('Paper Lanterns')
    const cards = [...region.querySelectorAll('.jump')]
    expect(cards[0].querySelector('.chip')?.textContent).toBe('PFC')
    expect(cards[1].querySelector('.chip')).toBeNull()
  })

  it('hands the chart to the panel when its name is pressed', async () => {
    const world = renderHome()
    const region = await section(/Jump back in/)
    await fireEvent.click(
      await within(region).findByRole('button', {
        name: /^Undertow Glass Harbor, charted by Ashgrove$/
      })
    )
    expect(world.onSelectChart).toHaveBeenCalledTimes(1)
    expect(world.onSelectChart).toHaveBeenCalledWith({ kind: 'local', record: RECENT[1] })
  })

  it('hands the chart to the panel when the card is pressed anywhere else', async () => {
    const world = renderHome()
    const region = await section(/Jump back in/)
    await within(region).findByText('Undertow')
    await fireEvent.click(region.querySelectorAll('.jump')[1].querySelector('.j-artist') as Element)
    expect(world.onSelectChart).toHaveBeenCalledTimes(1)
    expect(world.onSelectChart).toHaveBeenCalledWith({ kind: 'local', record: RECENT[1] })
  })

  it('plays the row as a queue from the card pressed, on the track that was last played', async () => {
    const world = renderHome()
    const region = await section(/Jump back in/)
    await fireEvent.click(await within(region).findByRole('button', { name: 'Play Undertow' }))

    expect(playCharts).toHaveBeenCalledTimes(1)
    expect(playCharts).toHaveBeenCalledWith(
      [
        { kind: 'local', record: RECENT[0] },
        { kind: 'local', record: RECENT[1] }
      ],
      1,
      { instrument: 'guitar', difficulty: 'expert' }
    )
    // Playing is not selecting: the panel stays on whatever it was showing.
    expect(world.onSelectChart).not.toHaveBeenCalled()
  })

  it('asks for no particular track when the play recorded none', async () => {
    renderHome({ plays: [play('Undertow', { instrument: null, difficulty: null })] })
    const region = await section(/Jump back in/)
    await fireEvent.click(await within(region).findByRole('button', { name: 'Play Undertow' }))
    expect(playCharts).toHaveBeenCalledWith([{ kind: 'local', record: RECENT[1] }], 0, {
      instrument: undefined,
      difficulty: undefined
    })
    expect(region.querySelector('.j-note')?.textContent).toBe('7 h ago')
  })

  it('opens the play history from the head of the section', async () => {
    const world = renderHome()
    await fireEvent.click(
      within(await section(/Jump back in/)).getByRole('button', { name: 'Play history' })
    )
    expect(world.onNavigate).toHaveBeenLastCalledWith('stats')
  })

  const quiet: [string, RegExp][] = [
    ['ok', /No plays recorded yet/],
    ['noFile', /No plays recorded yet/],
    ['unknownPlatform', /does not know where Clone Hero keeps its scores/],
    ['unreadable', /could not be read just now/]
  ]
  for (const [reason, says] of quiet) {
    it(`says one line and draws no card when the log holds nothing (${reason})`, async () => {
      renderHome({ playStatus: { available: false, reason, path: null, plays: 0 } })
      const region = await section(/Jump back in/)
      expect(await within(region).findByText(says)).toBeTruthy()
      expect(region.querySelector('.jump')).toBeNull()
    })
  }

  it('says so when every recent play was of a chart the library no longer holds', async () => {
    renderHome({ plays: [play('Long Gone')] })
    const region = await section(/Jump back in/)
    expect(await within(region).findByText(/charts this library no longer holds/)).toBeTruthy()
  })

  it('says one line when the play log could not be read, and when it answered with nonsense', async () => {
    for (const playStatus of [new Error('no such channel'), { available: 'yes' }]) {
      const world = renderHome({ playStatus })
      const region = await section(/Jump back in/)
      expect(await within(region).findByText('Encore could not read the play log.')).toBeTruthy()
      expect(region.querySelector('.jump')).toBeNull()
      // The rest of the page is unharmed.
      await waitFor(() => expect(tileText('storage')[1]).toBe('137 GB'))
      world.unmount()
      resetJumpBack()
    }
  })

  it('refuses a play that is not a play and keeps drawing', async () => {
    renderHome({ plays: [{ checksum: 5 }] })
    const region = await section(/Jump back in/)
    expect(await within(region).findByText('Encore could not read the play log.')).toBeTruthy()
    scanProgress.set(progress('running', 12))
    expect(await screen.findByRole('button', { name: 'Cancel scan' })).toBeTruthy()
  })
})

describe('Recently added', () => {
  it('lists the newest charts with who made them and when they arrived', async () => {
    renderHome()
    const region = await section(/Recently added/)
    await within(region).findByText('Halogen')

    const rows = [...region.querySelectorAll('.row')]
    expect(rows.map((r) => r.querySelector('.r-name')?.textContent)).toEqual([
      'Paper Lanterns',
      'Undertow',
      'Halogen'
    ])
    expect(rows[0].querySelector('.r-meta')?.textContent).toBe('Glass Harbor · Ashgrove')
    expect(rows[0].querySelector('.r-when')?.textContent).toBe('2 h ago')
    expect(rows[0].querySelector('.r-when')?.getAttribute('title')).toMatch(/^Added /)
  })

  it('asks the catalog for them newest first, sorted in SQL', async () => {
    const world = renderHome()
    await screen.findByText('Halogen')
    expect(world.api.catalogQuery).toHaveBeenCalledWith({
      search: '',
      sort: 'added',
      direction: 'desc',
      offset: 0,
      limit: 5
    })
  })

  it('hands a chart to the panel from its name and from anywhere else on its row', async () => {
    const world = renderHome()
    const region = await section(/Recently added/)
    await fireEvent.click(
      await within(region).findByRole('button', { name: /^Halogen Glass Harbor/ })
    )
    expect(world.onSelectChart).toHaveBeenLastCalledWith({ kind: 'local', record: RECENT[2] })

    await fireEvent.click(region.querySelectorAll('.row')[0].querySelector('.r-when') as Element)
    expect(world.onSelectChart).toHaveBeenLastCalledWith({ kind: 'local', record: RECENT[0] })
    expect(world.onSelectChart).toHaveBeenCalledTimes(2)
  })

  it('opens the Library on its Recently added tab, with nothing else narrowing it', async () => {
    const world = renderHome()
    libraryFilter.set({ ...EMPTY_LIBRARY_FILTER, tab: 'favourites', search: 'left over' })
    await fireEvent.click(
      within(await section(/Recently added/)).getByRole('button', { name: 'See all' })
    )

    expect(world.onNavigate).toHaveBeenLastCalledWith('library')
    expect(get(libraryFilter).tab).toBe('recent')
    expect(get(libraryFilter).search).toBe('')
  })

  it('names a chart with no title of its own by its folder, and strips markup', async () => {
    renderHome({
      rows: [
        chart('unnamed', { name: null, path: '/library/Some Folder' }),
        chart('marked', { name: '<color=#f00>Red</color> Song', charter: '<b>Bold</b>' })
      ]
    })
    const region = await section(/Recently added/)
    expect(await within(region).findByText('Some Folder')).toBeTruthy()
    expect(within(region).getByText('Red Song')).toBeTruthy()
    expect(region.querySelectorAll('.r-meta')[1].textContent).toBe('Glass Harbor · Bold')
    expect(region.innerHTML).not.toMatch(/&lt;color|&lt;b&gt;/)
  })

  it('draws the placeholder for a chart with no cover, and for one whose cover will not load', async () => {
    renderHome({ rows: [chart('Bare'), chart('Covered', { albumArtMd5: 'c'.repeat(32) })] })
    const region = await section(/Recently added/)
    await within(region).findByText('Covered')
    const rows = region.querySelectorAll('.row')
    expect(rows[0].querySelector('.cover.placeholder')).toBeTruthy()
    const img = rows[1].querySelector('img.cover') as HTMLImageElement
    expect(img.getAttribute('src')).toContain('c'.repeat(32))

    await fireEvent.error(img)
    await waitFor(() => expect(rows[1].querySelector('.cover.placeholder')).toBeTruthy())
    expect(rows[1].querySelector('img')).toBeNull()
  })

  it('reads the list again when a scan finishes while the page is open', async () => {
    const world = renderHome()
    await screen.findByText('Halogen')
    const before = world.api.catalogCount.mock.calls.length
    scanProgress.set(progress('running', 10))
    scanProgress.set(progress('done', 100))
    await waitFor(() => expect(world.api.catalogCount.mock.calls.length).toBe(before + 1))
  })
})

describe('New from charters in your library', () => {
  it('lists what Chorus Encore answered, newest first, with a way to download each', async () => {
    renderHome()
    const region = await section(/New from charters/)
    await within(region).findByText('Upload 1')

    const rows = [...region.querySelectorAll('.row')]
    expect(rows.map((r) => r.querySelector('.r-name')?.textContent)).toEqual([
      'Upload 1',
      'Upload 2'
    ])
    expect(rows[0].querySelector('.r-meta')?.textContent).toBe('Ember Atlas · Ashgrove')
    expect(rows[0].querySelector('.r-when')?.textContent).toBe('yesterday')
    expect(
      within(rows[0] as HTMLElement).getByRole('button', { name: 'Download Upload 1' })
    ).toBeTruthy()
  })

  it('sends exactly one request per visit, about the charter with the most charts', async () => {
    const world = renderHome()
    await within(await section(/New from charters/)).findByText('Upload 1')
    await settled()

    expect(world.fetch).toHaveBeenCalledTimes(1)
    const [url, init] = world.fetch.mock.calls[0] as [string, { body: string }]
    expect(url).toMatch(/\/search\/advanced$/)
    expect((JSON.parse(init.body) as { charter: unknown }).charter).toEqual({
      value: 'Ashgrove',
      exact: true,
      exclude: false
    })
  })

  it('sends no second request when the stores move under the page', async () => {
    const world = renderHome()
    await within(await section(/New from charters/)).findByText('Upload 1')
    scanProgress.set(progress('running', 10))
    scanProgress.set(progress('done', 100))
    await settled()
    expect(world.fetch).toHaveBeenCalledTimes(1)
  })

  it('asks about the next charter on the next visit, and about nobody once all have answered', async () => {
    const first = renderHome()
    await within(await section(/New from charters/)).findByText('Upload 1')
    first.unmount()

    const second = renderHome({
      chorus: () => chorusAnswer([upload(3, { charter: 'Quillfeather' })])
    })
    await within(await section(/New from charters/)).findByText('Upload 3')
    expect(second.fetch).toHaveBeenCalledTimes(1)
    const asked = JSON.parse(
      (second.fetch.mock.calls[0] as [string, { body: string }])[1].body
    ) as {
      charter: { value: string }
    }
    expect(asked.charter.value).toBe('Quillfeather')
    second.unmount()

    const third = renderHome()
    await within(await section(/New from charters/)).findByText('Upload 3')
    await settled()
    expect(third.fetch).not.toHaveBeenCalled()
  })

  it('asks once and stops when Chorus Encore is down, and says so in one line', async () => {
    const world = renderHome({ chorus: () => new Response('down', { status: 503 }) })
    const region = await section(/New from charters/)
    const line = await within(region).findByText(/Chorus Encore did not answer/)

    expect(line.getAttribute('title')).toBe('Search failed: 503')
    expect(region.querySelector('.row')).toBeNull()
    expect(region.querySelectorAll('p')).toHaveLength(1)
    await settled()
    expect(world.fetch).toHaveBeenCalledTimes(1)
    // The failure stays in its own card: the list beside it is whole.
    expect(within(await section(/Recently added/)).getByText('Halogen')).toBeTruthy()
  })

  it('leaves out a chart the library already holds', async () => {
    renderHome({
      chorus: () => chorusAnswer([upload(1, { name: 'Already On The Shelf' }), upload(2)])
    })
    const region = await section(/New from charters/)
    await within(region).findByText('Upload 2')
    expect(within(region).queryByText('Already On The Shelf')).toBeNull()
  })

  it('says so in one line when everything Chorus answered is already here', async () => {
    renderHome({ chorus: () => chorusAnswer([upload(1, { name: 'Already On The Shelf' })]) })
    const region = await section(/New from charters/)
    expect(
      await within(region).findByText(/Nothing from Ashgrove that your library does not already/)
    ).toBeTruthy()
    expect(region.querySelector('.row')).toBeNull()
  })

  it('drops a row Chorus sent half-filled and draws the rest', async () => {
    renderHome({ chorus: () => chorusAnswer([{ ...upload(1), name: null }, null, upload(2)]) })
    const region = await section(/New from charters/)
    await within(region).findByText('Upload 2')
    expect(region.querySelectorAll('.row')).toHaveLength(1)
  })

  it('treats an answer with no list in it as Chorus not answering', async () => {
    renderHome({ chorus: () => chorusAnswer('not a list') })
    const line = await within(await section(/New from charters/)).findByText(
      /Chorus Encore did not answer/
    )
    expect(line.getAttribute('title')).toBe('Charter uploads: invalid answer')
  })

  it('hands an upload to the panel as a remote chart', async () => {
    const world = renderHome()
    const region = await section(/New from charters/)
    await fireEvent.click(
      await within(region).findByRole('button', {
        name: /^Upload 2 Ember Atlas, charted by Ashgrove$/
      })
    )
    expect(world.onSelectChart).toHaveBeenCalledTimes(1)
    const target = world.onSelectChart.mock.calls[0][0] as { kind: string; chart: ChartData }
    expect(target.kind).toBe('remote')
    expect(target.chart.chartId).toBe(2)
  })

  it('queues a download, says it is queued, and does not select the chart doing it', async () => {
    const world = renderHome()
    const region = await section(/New from charters/)
    await fireEvent.click(await within(region).findByRole('button', { name: 'Download Upload 1' }))

    expect(world.api.downloadAdd).toHaveBeenCalledWith({
      md5: upload(1).md5,
      hasVideoBackground: false,
      meta: { name: 'Upload 1', artist: 'Ember Atlas', charter: 'Ashgrove' }
    })
    await waitFor(() => expect(within(region).getByText('Queued')).toBeTruthy())
    expect(within(region).queryByRole('button', { name: 'Download Upload 1' })).toBeNull()
    expect(within(region).getByRole('button', { name: 'Download Upload 2' })).toBeTruthy()
    expect(world.onSelectChart).not.toHaveBeenCalled()
  })

  it('offers the download again, with a line saying why, when queueing it failed', async () => {
    renderHome({ downloadAdd: new Error('queue is full') })
    const region = await section(/New from charters/)
    await fireEvent.click(await within(region).findByRole('button', { name: 'Download Upload 1' }))

    expect((await within(region).findByRole('alert')).textContent).toMatch(
      /could not queue "Upload 1"/
    )
    expect(within(region).getByRole('button', { name: 'Download Upload 1' })).toBeTruthy()
    expect(within(region).queryByText('Queued')).toBeNull()
  })

  it('is not drawn, and asks Chorus nothing, for a library that names no charter', async () => {
    const world = renderHome({
      composition: composition({
        charterCount: 0,
        charters: { top: [], otherValues: 0, otherCharts: 0, unknownCharts: 4000 }
      })
    })
    await screen.findByText('Halogen')
    await waitFor(() => expect(screen.queryByText('New from charters in your library')).toBeNull())
    expect(document.querySelector('.lists')?.classList.contains('single')).toBe(true)
    await settled()
    expect(world.fetch).not.toHaveBeenCalled()
  })

  it('is not drawn when the composition could not be read', async () => {
    const world = renderHome({ composition: new Error('nope') })
    await screen.findByText('Halogen')
    await waitFor(() => expect(screen.queryByText('New from charters in your library')).toBeNull())
    await settled()
    expect(world.fetch).not.toHaveBeenCalled()
  })

  it('opens Explore from the head of the section', async () => {
    const world = renderHome()
    await fireEvent.click(
      within(await section(/New from charters/)).getByRole('button', { name: 'Explore' })
    )
    expect(world.onNavigate).toHaveBeenLastCalledWith('browse')
  })
})

/**
 * jsdom applies no CSS and computes no layout, so nothing here can say the page looks right.
 * These pin the rules the measured layout depends on, so a rule that is deleted fails a test
 * and not only a screenshot. The widths themselves are measured by scripts/measure-home.mjs.
 */
describe('the stylesheet the measured layout rests on', () => {
  const source = readFileSync(join(__dirname, 'Home.svelte'), 'utf8')
  const style = source.slice(source.indexOf('<style>'))

  it('asks the page for its width and not the window', () => {
    expect(style).toMatch(/\.home\s*\{[^}]*container:\s*home\s*\/\s*inline-size/)
    expect(style).not.toMatch(/@media[^{]*(min|max)-width/)
  })

  it('puts the four tiles on one row and folds them two by two under 720px', () => {
    expect(style).toMatch(
      /\.tiles,\s*\.jumps\s*\{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/
    )
    expect(style).toMatch(
      /@container home \(max-width: 719px\)\s*\{[^@]*\.tiles\s*\{[^}]*repeat\(2,\s*minmax\(0,\s*1fr\)\)/
    )
  })

  it('folds the jump cards and stacks the two lists at the widths the harness expects', () => {
    expect(style).toMatch(/@container home \(max-width: 1159px\)\s*\{[^@]*\.jumps\s*\{/)
    expect(style).toMatch(/@container home \(max-width: 819px\)\s*\{[^@]*\.lists\s*\{/)
  })

  it('lets a long title give way with an ellipsis and never push the row wider', () => {
    expect(style).toMatch(
      /\.j-name,[^{]*\.r-name,[^{]*\{[^}]*text-overflow:\s*ellipsis;\s*white-space:\s*nowrap/
    )
  })

  it('draws a word at a size that cannot pass for a figure', () => {
    expect(style).toMatch(/\.t-value\.words\s*\{[^}]*font-size:\s*var\(--fs-emphasis\)/)
  })

  it('keeps the classes other harnesses find the page by', () => {
    expect(source).toMatch(/<div class="home selectable">/)
    expect(source).toMatch(/<div class="row" onclick/)
  })
})
