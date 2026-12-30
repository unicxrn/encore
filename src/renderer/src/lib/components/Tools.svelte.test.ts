import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChartIssueRow } from '../../../../main/catalog/issues'
import type { FixBackup } from '../../../../main/issues/backup-store'
import type { FixableCode } from '../../../../main/issues/fix'
import type { DuplicateCopy, DuplicateReport } from '../../../../shared/duplicates'
import type {
  HealthBreakdown,
  HealthEvent,
  HealthRow,
  HealthRowsPage,
  HealthRowsRequest,
  HealthSummary
} from '../../../../shared/health'
import { fixForRow, VIDEO_CONVERSION_SECONDS } from '../../../../shared/issue-fixes'
import { explainIssue } from '../../../../shared/issue-labels'
import type { CatalogFilter, ChartRecord, QueuedDownload } from '../../../../shared/schemas'
import type {
  OutdatedChart,
  UpdateLibraryStatus,
  UpdateOffer,
  UpdateRunOutcome
} from '../../../../shared/updates'
import { assetJobs } from '../stores/assets'
import { downloads } from '../stores/downloads'
import { duplicates, duplicatesError } from '../stores/duplicates'
import { resetHealth } from '../stores/health'
import { resetLibraryUpdates } from '../stores/library-updates'
import Tools from './Tools.svelte'

/**
 * What these can and cannot show.
 *
 * jsdom applies no stylesheet and computes no layout, so nothing here says the page fits a
 * window, that a tile is legible or that a section is where the eye expects it: those rest on
 * `scripts/measure-health.mjs`, which draws the page in a real engine. What is pinned here is
 * what the page asks main for, what it draws from each answer, and above all what it sends: a
 * repair, an undo, a download and a removal are what this view can do to a library.
 *
 * Main is played by `World`. It holds a report as rows, and counts, groups and pages them the
 * way the catalog does, so a repair that removes a row changes every number the page draws by
 * the same route the app uses: the fix answers, main says the report changed, and the page asks
 * again. Nothing here reaches into the component to make that happen.
 */

type Platform = 'linux' | 'win32'

/** A finding, graded the way main grades it for `platform`. */
function finding(
  platform: Platform,
  chartPath: string,
  kind: HealthRow['kind'],
  code: string,
  description: string,
  chart: Partial<NonNullable<HealthRow['chart']>> | null = {}
): HealthRow {
  const { severity, group } = explainIssue(code, description, platform)
  return {
    chartPath,
    kind,
    code,
    description,
    severity,
    group,
    fixable: fixForRow({ kind, code, description })?.actionCode ?? null,
    chart:
      chart === null
        ? null
        : {
            chartType: 'folder',
            name: null,
            artist: null,
            charter: null,
            albumArtMd5: null,
            ...chart
          }
  }
}

const NO_AUDIO = 'No audio files were found.'
const BAD_VIDEO = '"video.mp4" will not work on Linux and should be converted to .webm.'
const STRAY_INI = '"desktop.ini" is not named "song.ini".'
const EXTRA_BASS = 'Metadata contains "diff_bass", but bass is not charted.'
const EXTRA_DRUMS = 'Metadata contains "diff_drums", but drums is not charted.'
const TWO_CHARTS = 'This chart has both notes.mid and notes.chart.'
const SUSTAIN =
  'The note at 1:23.450 on expert guitar is too close to the end of the previous sustain.'

const AVAILABLE: FixableCode[] = [
  { code: 'badVideo', available: true, reason: null },
  { code: 'extraValue', available: true, reason: null },
  { code: 'albumArtSize', available: true, reason: null },
  { code: 'invalidIni', available: true, reason: null }
]

const backup = (id: string, chartPath: string, describe: string): FixBackup =>
  ({
    id,
    createdAt: 1,
    chartPath,
    chartType: 'folder',
    code: 'invalidIni',
    actionCode: 'invalidIni',
    describe,
    chartHash: null,
    cloneHeroChecksum: null,
    sizeBytes: 2048
  }) as unknown as FixBackup

const NOW = Date.now()

const status = (fields: Partial<UpdateLibraryStatus> = {}): UpdateLibraryStatus => ({
  lastRunAt: NOW - 3 * 3_600_000,
  lastOutcome: 'complete',
  lastCompleteAt: NOW - 3 * 3_600_000,
  checkable: 8,
  checked: 8,
  outdated: 0,
  due: 0,
  running: null,
  nextAutoAt: null,
  ...fields
})

const offer = (md5Char: string, fields: Partial<UpdateOffer> = {}): UpdateOffer => ({
  remote: {
    chartId: 1,
    name: 'YYZ',
    artist: 'Rush',
    charter: 'Ann',
    chartHash: 'h',
    md5: md5Char.repeat(32),
    modifiedTime: '2026-12-12T00:00:00.000Z',
    tempoMapHash: null,
    noteCount: 2140,
    hasVideoBackground: false
  },
  download: {
    md5: md5Char.repeat(32),
    hasVideoBackground: false,
    meta: { name: 'YYZ', artist: 'Rush', charter: 'Ann' }
  },
  destination: '/library/Rush - YYZ (Ann) [2].sng',
  destinationTaken: false,
  destinationIsThisChart: false,
  ...fields
})

const outdatedChart = (
  offers: UpdateOffer[],
  path = '/library/Rush - YYZ (Ann).sng'
): OutdatedChart => ({
  path,
  chartType: 'sng',
  name: 'YYZ',
  artist: 'Rush',
  charter: 'Ann',
  albumArtMd5: null,
  checkedAt: NOW,
  offers
})

const copyOf = (path: string): DuplicateCopy => ({
  path,
  chartType: 'folder',
  name: 'YYZ',
  artist: 'Rush',
  charter: 'Ann',
  album: null,
  songLength: 300_000,
  modifiedTime: 1,
  noteTotal: null,
  cloneHeroChecksum: 'a'.repeat(32),
  hasAlbumArt: false,
  hasVideo: false,
  hasBackground: false,
  hasLyrics: false,
  sizeBytes: null
})

const SEVERITY_ORDER = ['blocking', 'portability', 'quality']

/** Main, as far as this view can tell. Every field is something a test may set before rendering. */
class World {
  platform: Platform = 'linux'
  /** Null is "no check has ever finished". */
  checkedAt: number | null = NOW - 120_000
  charts = 12
  rows: HealthRow[] = []
  running: HealthSummary['running'] = null
  fixableCodes: FixableCode[] | Error = AVAILABLE
  backups: FixBackup[] = []
  updates: unknown = status()
  outdated: unknown = []
  /** Charts missing any asset, then each kind in ASSET_KINDS order. */
  missing: unknown[] = [0, 0, 0, 0, 0]
  /** Catalog rows with a blank detail, and what a title search finds. */
  details: ChartRecord[] = []
  found: ChartRecord[] = []
  report: ChartIssueRow[] | null = null

  /** What each answer is replaced with, for the malformed and failing cases. */
  summaryAnswer: (() => Promise<unknown>) | null = null
  breakdownAnswer: (() => Promise<unknown>) | null = null
  rowsAnswer: ((request: Partial<HealthRowsRequest>) => Promise<unknown>) | null = null
  fixAnswer: ((row: ChartIssueRow) => Promise<ChartIssueRow[]>) | null = null
  restoreAnswer: ((id: string) => Promise<unknown>) | null = null
  checkAnswer: (() => Promise<unknown>) | null = null
  updatesCheckAnswer: (() => Promise<unknown>) | null = null
  downloadAnswer: (() => Promise<unknown>) | null = null
  removeAnswer: ((path: string) => Promise<unknown>) | null = null

  /** What a restore puts back, by backup id. */
  restores: Record<string, HealthRow[]> = {}

  healthListener: ((event: unknown) => void) | null = null
  updatesListener: ((status: unknown) => void) | null = null

  readonly calls = {
    healthRows: vi.fn<(request: Partial<HealthRowsRequest>) => void>(),
    issuesLast: vi.fn(),
    issuesFix: vi.fn<(row: ChartIssueRow) => void>(),
    issuesFixCancel: vi.fn<(path: string) => void>(),
    issuesFixable: vi.fn(),
    issuesScanCancel: vi.fn(),
    healthCheck: vi.fn(),
    backupsRestore: vi.fn<(id: string) => void>(),
    updatesOutdated: vi.fn(),
    updatesLibraryCheck: vi.fn<(full: boolean) => void>(),
    updatesLibraryCancel: vi.fn(),
    downloadAdd: vi.fn<(request: unknown) => void>(),
    chartReveal: vi.fn<(path: string) => void>(),
    chartRemove: vi.fn<(path: string) => void>(),
    catalogQuery: vi.fn<(filter: CatalogFilter) => void>(),
    sidecarInstall: vi.fn<(name: string) => void>(),
    saveTextFile: vi.fn<(file: { defaultName: string; content: string }) => void>()
  }

  add(
    chartPath: string,
    kind: HealthRow['kind'],
    code: string,
    description: string,
    chart: Partial<NonNullable<HealthRow['chart']>> | null = {}
  ): HealthRow {
    const row = finding(this.platform, chartPath, kind, code, description, chart)
    this.rows.push(row)
    return row
  }

  summary(): HealthSummary {
    const count = (rows: HealthRow[]): { charts: number; findings: number } => ({
      charts: new Set(rows.map((row) => row.chartPath)).size,
      findings: rows.length
    })
    const of = (severity: string): HealthRow[] =>
      this.rows.filter((row) => row.severity === severity)
    const fixable = this.rows.filter((row) => row.fixable !== null)
    return {
      checkedAt: this.checkedAt,
      checkedKind: this.checkedAt === null ? null : 'full',
      chartsChecked: this.checkedAt === null ? 0 : this.charts,
      chartsWithFindings: count(this.rows).charts,
      brokenCharts: count(of('blocking')).charts,
      attentionCharts: count(this.rows.filter((row) => row.severity === 'blocking' || row.fixable))
        .charts,
      bySeverity: {
        blocking: count(of('blocking')),
        portability: count(of('portability')),
        quality: count(of('quality'))
      },
      fixable: count(fixable),
      running: this.running
    }
  }

  breakdown(): HealthBreakdown {
    const byCode = new Map<string, HealthRow[]>()
    const byGroup = new Map<string, HealthRow[]>()
    for (const row of this.rows) {
      byCode.set(row.code, [...(byCode.get(row.code) ?? []), row])
      const key = `${row.group}/${row.severity}`
      byGroup.set(key, [...(byGroup.get(key) ?? []), row])
    }
    const charts = (rows: HealthRow[]): number => new Set(rows.map((row) => row.chartPath)).size
    return {
      byGroup: [...byGroup.values()].map((rows) => ({
        group: rows[0].group,
        severity: rows[0].severity,
        charts: charts(rows),
        findings: rows.length
      })),
      byCode: [...byCode.values()].map((rows) => ({
        code: rows[0].code,
        group: rows[0].group,
        severity: rows[0].severity,
        charts: charts(rows),
        findings: rows.length,
        fixable: rows.filter((row) => row.fixable !== null).length
      }))
    }
  }

  page(request: Partial<HealthRowsRequest>): HealthRowsPage {
    const matching = this.rows
      .filter(
        (row) =>
          (request.severity === undefined || row.severity === request.severity) &&
          (request.codes === undefined || request.codes.includes(row.code)) &&
          (request.fixable === undefined || (row.fixable !== null) === request.fixable)
      )
      .sort(
        (a, b) =>
          SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) ||
          a.code.localeCompare(b.code) ||
          a.chartPath.localeCompare(b.chartPath)
      )
    const offset = request.offset ?? 0
    return {
      rows: matching.slice(offset, offset + (request.limit ?? 100)),
      total: matching.length,
      charts: new Set(matching.map((row) => row.chartPath)).size
    }
  }

  /** What main sends after it has rewritten the stored report. */
  changed(): void {
    const event: HealthEvent = { check: null, changed: true }
    this.healthListener?.(event)
  }

  /** The default repair: the finding goes, a backup appears, and main says the report moved. */
  fix(row: ChartIssueRow): ChartIssueRow[] {
    const gone = this.rows.filter(
      (have) =>
        have.chartPath === row.chartPath &&
        have.code === row.code &&
        have.description === row.description
    )
    this.rows = this.rows.filter((have) => !gone.includes(have))
    const id = `b${this.backups.length + 1}`
    this.restores[id] = gone
    this.backups = [backup(id, row.chartPath, `Took back ${row.code}`), ...this.backups]
    this.changed()
    return this.rows.filter((have) => have.chartPath === row.chartPath)
  }

  bridge(): Record<string, unknown> {
    const answer = <T>(value: T): Promise<T> => Promise.resolve(value)
    return {
      platform: this.platform,
      healthSummary: () => this.summaryAnswer?.() ?? answer(this.summary()),
      healthBreakdown: () => this.breakdownAnswer?.() ?? answer(this.breakdown()),
      healthRows: (request: Partial<HealthRowsRequest>) => {
        this.calls.healthRows(request)
        return this.rowsAnswer?.(request) ?? answer(this.page(request))
      },
      healthCheck: () => {
        this.calls.healthCheck()
        return this.checkAnswer?.() ?? answer(this.summary())
      },
      onHealth: (listener: (event: unknown) => void) => {
        this.healthListener = listener
        return () => (this.healthListener = null)
      },
      issuesScanCancel: () => {
        this.calls.issuesScanCancel()
        return answer(undefined)
      },
      issuesLast: () => {
        this.calls.issuesLast()
        return answer(this.report)
      },
      issuesFixable: () => {
        this.calls.issuesFixable()
        return this.fixableCodes instanceof Error
          ? Promise.reject(this.fixableCodes)
          : answer(this.fixableCodes)
      },
      issuesFix: (row: ChartIssueRow) => {
        this.calls.issuesFix(row)
        return this.fixAnswer?.(row) ?? answer(this.fix(row))
      },
      issuesFixCancel: (path: string) => {
        this.calls.issuesFixCancel(path)
        return answer(undefined)
      },
      backupsList: () => answer({ backups: this.backups }),
      backupsRestore: (id: string) => {
        this.calls.backupsRestore(id)
        if (this.restoreAnswer) return this.restoreAnswer(id)
        this.rows = [...this.rows, ...(this.restores[id] ?? [])]
        this.backups = this.backups.filter((have) => have.id !== id)
        this.changed()
        return answer(undefined)
      },
      updatesLibraryStatus: () => answer(this.updates),
      updatesOutdated: () => {
        this.calls.updatesOutdated()
        return answer(this.outdated)
      },
      updatesLibraryCheck: (full: boolean) => {
        this.calls.updatesLibraryCheck(full)
        return this.updatesCheckAnswer?.() ?? answer(this.updates)
      },
      updatesLibraryCancel: () => {
        this.calls.updatesLibraryCancel()
        return answer(undefined)
      },
      onUpdatesLibrary: (listener: (status: unknown) => void) => {
        this.updatesListener = listener
        return () => (this.updatesListener = null)
      },
      downloadAdd: (request: unknown) => {
        this.calls.downloadAdd(request)
        return this.downloadAnswer?.() ?? answer(undefined)
      },
      catalogQuery: (filter: CatalogFilter) => {
        this.calls.catalogQuery(filter)
        if (!filter.missingDetails) return answer(this.found)
        const from = filter.offset ?? 0
        return answer(this.details.slice(from, from + (filter.limit ?? 100)))
      },
      // Main forgets the chart's findings with the chart, and says the report changed.
      chartRemove: (path: string) => {
        this.calls.chartRemove(path)
        if (this.removeAnswer) return this.removeAnswer(path)
        this.rows = this.rows.filter((row) => row.chartPath !== path)
        this.changed()
        return answer({ path, outcome: 'trashed' })
      },
      catalogCount: (filter: { missing?: string[]; missingDetails?: boolean }) => {
        if (filter.missingDetails) return answer(this.details.length)
        if (filter.missing === undefined) return answer(this.charts)
        if (filter.missing.length > 1) return answer(this.missing[0])
        const kinds = ['albumArt', 'video', 'background', 'lyrics']
        return answer(this.missing[1 + kinds.indexOf(filter.missing[0])])
      },
      chartReveal: (path: string) => {
        this.calls.chartReveal(path)
        return answer(undefined)
      },
      sidecarInstall: (name: string) => {
        this.calls.sidecarInstall(name)
        return answer(undefined)
      },
      saveTextFile: (file: { defaultName: string; content: string }) => {
        this.calls.saveTextFile(file)
        return answer('/home/me/encore-issues.csv')
      }
    }
  }
}

const onNavigate = vi.fn()
const onFindChart = vi.fn()
const onEditMetadata = vi.fn()
const onOpenAssets = vi.fn()

/**
 * `encore()` reads `window.encore`, and under jsdom `globalThis` is `window`, so
 * `vi.stubGlobal('encore', ...)` puts the fake exactly where the bridge looks for it.
 */
function show(world: World): HTMLElement {
  vi.stubGlobal('encore', world.bridge())
  return render(Tools, { onNavigate, onFindChart, onEditMetadata, onOpenAssets }).container
}

/** Renders and waits for the header to have main's answer, which is when the tiles mean anything. */
async function shown(world: World): Promise<HTMLElement> {
  const container = show(world)
  await waitFor(() => expect(screen.queryByText('Reading…', { selector: '.sub' })).toBeNull())
  return container
}

const tile = (container: HTMLElement, id: string): HTMLButtonElement =>
  container.querySelector<HTMLButtonElement>(`[data-tile="${id}"]`)!
const tileCount = (container: HTMLElement, id: string): string =>
  tile(container, id).querySelector('.tile-n')!.textContent!.trim()
const section = (container: HTMLElement, id: string): HTMLButtonElement | null =>
  container.querySelector<HTMLButtonElement>(`[data-section="${id}"]`)

async function openSection(container: HTMLElement, id: string): Promise<void> {
  await waitFor(() => expect(section(container, id)).not.toBeNull())
  const head = section(container, id)!
  if (head.getAttribute('aria-expanded') !== 'true') await fireEvent.click(head)
}

/** Open one repair, by its title, down to the charts it covers. */
async function openRepair(container: HTMLElement, title: string): Promise<void> {
  await openSection(container, 'repairs')
  const line = await waitFor(() => {
    const found = [...container.querySelectorAll<HTMLElement>('.list-head')].find((head) =>
      within(head).queryByText(title)
    )
    expect(found).toBeTruthy()
    return found!
  })
  if (line.getAttribute('aria-expanded') !== 'true') await fireEvent.click(line)
}

/** The largest page of rows the view has asked main for. Counting requests ask for none. */
const largestAsk = (world: World): number =>
  Math.max(0, ...world.calls.healthRows.mock.calls.map(([request]) => request.limit ?? 100))

afterEach(() => {
  // Unmount first. The library's own cleanup runs after this hook, and a view that lets go of
  // its listener after `resetHealth` has zeroed the count leaves the count at minus one, so
  // the next test's view is never the first listener and never reads a summary.
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  for (const spy of [onNavigate, onFindChart, onEditMetadata, onOpenAssets]) spy.mockClear()
  // Module state. Each of these outlives a component on purpose, so each is put back here.
  resetHealth()
  resetLibraryUpdates()
  duplicates.set(null)
  duplicatesError.set(null)
  downloads.set([])
  assetJobs.set(new Map())
})

/** A small library with something in every section. */
function mixed(platform: Platform = 'linux'): World {
  const world = new World()
  world.platform = platform
  world.add('/library/Rush - YYZ', 'folder', 'noAudio', NO_AUDIO, { name: 'YYZ', artist: 'Rush' })
  world.add('/library/Antivist', 'folder', 'invalidIni', STRAY_INI, { name: 'Antivist' })
  world.add('/library/Queen', 'folder', 'badVideo', BAD_VIDEO, { name: 'God Save the Queen' })
  world.add('/library/Sunshine', 'folder', 'multipleChart', TWO_CHARTS, { name: 'Sunshine!' })
  world.add('/library/Hypa', 'metadata', 'extraValue', EXTRA_BASS, { name: 'Hypa Hypa' })
  world.add('/library/Hypa', 'metadata', 'extraValue', EXTRA_DRUMS, { name: 'Hypa Hypa' })
  world.add('/library/Rush - YYZ', 'chart', 'badSustainGap', SUSTAIN, { name: 'YYZ' })
  return world
}

describe('Health: before there is a report', () => {
  it('says it is reading, and claims no count, until main answers', () => {
    const world = new World()
    world.summaryAnswer = () => new Promise(() => {})
    const container = show(world)

    expect(screen.getByText('Reading…', { selector: '.sub' })).toBeTruthy()
    expect(container.querySelector('[data-face="reading"]')).not.toBeNull()
    for (const id of ['broken', 'repairs']) {
      expect(tileCount(container, id)).toBe('')
      expect(tile(container, id).dataset.tone).toBe('unknown')
      expect(tile(container, id).disabled).toBe(true)
    }
    expect(screen.getByRole('img', { name: 'Library health not known yet' })).toBeTruthy()
  })

  it('draws a failed read as one, and asks again on the press', async () => {
    const world = new World()
    world.summaryAnswer = () => Promise.reject(new Error('the catalog is locked'))
    const container = show(world)

    expect(await screen.findByText(/Could not be read: the catalog is locked/)).toBeTruthy()
    expect(tileCount(container, 'broken')).toBe('')

    world.summaryAnswer = null
    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('12 charts')).toBeTruthy()
  })

  it('refuses a summary that is not one, and keeps drawing', async () => {
    const world = new World()
    world.summaryAnswer = () => Promise.resolve({ brokenCharts: 'many' })
    const container = show(world)

    expect(
      await screen.findByText(/Could not be read: Health summary: invalid answer/)
    ).toBeTruthy()
    expect(tileCount(container, 'broken')).toBe('')
  })

  it('says a check starts by itself when none has run, with no button to press first', async () => {
    const world = new World()
    world.checkedAt = null
    const container = await shown(world)

    expect(screen.getByText('Not checked yet. A check starts by itself.')).toBeTruthy()
    expect(screen.getByText('The first check has not run yet')).toBeTruthy()
    // Unknown is not zero: no figure, and nothing to open.
    expect(tileCount(container, 'broken')).toBe('')
    expect(tile(container, 'broken').dataset.tone).toBe('unknown')
    expect(within(tile(container, 'broken')).getByText('Not checked yet')).toBeTruthy()
    expect(section(container, 'broken')).toBeNull()
    expect(screen.queryByText('Nothing is broken')).toBeNull()
    expect(world.calls.healthCheck).not.toHaveBeenCalled()
  })

  it('shows the first check running, with its progress and a way to stop it', async () => {
    const world = new World()
    world.checkedAt = null
    world.running = { kind: 'full', done: 3, total: 12 }
    const container = await shown(world)

    expect(screen.getByText('First check running')).toBeTruthy()
    expect(screen.getByText('Checking your library for the first time')).toBeTruthy()
    const live = container.querySelector<HTMLElement>('[data-live="check"]')!
    expect(within(live).getByText('Checking every chart')).toBeTruthy()
    expect(within(live).getByText('3 of 12')).toBeTruthy()
    expect(live.querySelector<HTMLElement>('.fill')!.style.width).toBe('25%')

    await fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(world.calls.issuesScanCancel).toHaveBeenCalledTimes(1)
  })

  it('says an empty library has nothing to check, and leads to the Library', async () => {
    const world = new World()
    world.charts = 0
    await shown(world)

    expect(screen.getByText('No charts to check')).toBeTruthy()
    await fireEvent.click(screen.getByRole('button', { name: 'Open Library' }))
    expect(onNavigate).toHaveBeenCalledWith('library')
  })
})

describe('Health: a check', () => {
  it('shows a check nobody asked for, from main own events, and stops it', async () => {
    const world = mixed()
    const container = await shown(world)
    expect(container.querySelector('[data-live="check"]')).toBeNull()

    world.healthListener?.({ check: { kind: 'incremental', done: 1, total: 4 }, changed: false })
    const live = await waitFor(() => {
      const found = container.querySelector<HTMLElement>('[data-live="check"]')
      expect(found).not.toBeNull()
      return found!
    })
    expect(within(live).getByText('Checking changed charts')).toBeTruthy()
    expect(within(live).getByText('1 of 4')).toBeTruthy()

    await fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(world.calls.issuesScanCancel).toHaveBeenCalledTimes(1)

    world.healthListener?.({ check: null, changed: false })
    expect(await screen.findByText(/Check stopped\./)).toBeTruthy()
    expect(container.querySelector('[data-live="check"]')).toBeNull()
  })

  it('runs a full check on the press and draws the summary it ends on', async () => {
    const world = new World()
    let finish: (value: unknown) => void = () => {}
    world.checkAnswer = () => new Promise((resolve) => (finish = resolve))
    const container = await shown(world)
    expect(tileCount(container, 'broken')).toBe('0')

    await fireEvent.click(screen.getByRole('button', { name: 'Check now' }))
    expect(world.calls.healthCheck).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Checking every chart')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Check now' })).toBeNull()

    world.add('/library/Rush - YYZ', 'folder', 'noAudio', NO_AUDIO)
    finish(world.summary())
    await waitFor(() => expect(tileCount(container, 'broken')).toBe('1'))
    expect(container.querySelector('[data-live="check"]')).toBeNull()
  })

  it('reports a check that failed as failed, and one that was stopped as stopped', async () => {
    const world = new World()
    world.checkAnswer = () => Promise.reject(new Error('disk gone'))
    await shown(world)

    await fireEvent.click(screen.getByRole('button', { name: 'Check now' }))
    expect(await screen.findByText('Check failed: disk gone')).toBeTruthy()

    let fail: (reason: Error) => void = () => {}
    world.checkAnswer = () => new Promise((_, reject) => (fail = reject))
    await fireEvent.click(screen.getByRole('button', { name: 'Check now' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    fail(new Error('Scan canceled'))
    expect(
      await screen.findByText(/Check stopped\. Showing the last one that finished\./)
    ).toBeTruthy()
    expect(screen.queryByText(/Check failed/)).toBeNull()
  })

  it('refuses a check answer that is not a summary', async () => {
    const world = new World()
    world.checkAnswer = () => Promise.resolve({ rows: [] })
    const container = await shown(world)

    await fireEvent.click(screen.getByRole('button', { name: 'Check now' }))
    expect(await screen.findByText('Check failed: Health check: invalid answer')).toBeTruthy()
    expect(tileCount(container, 'broken')).toBe('0')
  })
})

describe('Health: nothing wrong', () => {
  it('composes the all clear from a report with no findings', async () => {
    const world = new World()
    world.charts = 1204
    const container = await shown(world)

    expect(container.querySelector('[data-face="clean"]')).not.toBeNull()
    expect(screen.getByText('Nothing is broken')).toBeTruthy()
    expect(screen.getByText('All 1,204 charts can be read, and none needs a repair.')).toBeTruthy()
    expect(
      screen.getByRole('img', { name: '100 percent of charts have nothing broken' })
    ).toBeTruthy()
    // Zero is a count here, drawn as one, with nothing behind it to open.
    for (const id of ['broken', 'repairs']) {
      expect(tileCount(container, id)).toBe('0')
      expect(tile(container, id).dataset.tone).toBe('none')
      expect(tile(container, id).disabled).toBe(true)
    }
    expect(within(tile(container, 'broken')).getByText('Every chart can be read')).toBeTruthy()
    for (const id of ['broken', 'repairs', 'duplicates', 'details', 'assets']) {
      expect(section(container, id)).toBeNull()
    }
    expect(world.calls.healthRows).not.toHaveBeenCalled()
  })

  it('says nothing at all about findings nobody can act on', async () => {
    // A chart that plays, with a note about its charting and a second chart file beside it.
    const world = new World()
    world.add('/library/Rush - YYZ', 'chart', 'badSustainGap', SUSTAIN)
    world.add('/library/Rush - YYZ', 'folder', 'multipleChart', TWO_CHARTS)
    const container = await shown(world)

    expect(container.querySelector('[data-face="clean"]')).not.toBeNull()
    expect(tileCount(container, 'broken')).toBe('0')
    expect(tileCount(container, 'repairs')).toBe('0')
    expect(screen.queryByText(/sustain|notes\.chart|charting/i)).toBeNull()
    expect(container.querySelector('[data-tile="notes"], [data-tile="portability"]')).toBeNull()
  })
})

describe('Health: broken charts', () => {
  it('counts broken and repairable apart, and opens what is broken', async () => {
    const world = mixed()
    const container = await shown(world)

    expect(tileCount(container, 'broken')).toBe('1')
    expect(tileCount(container, 'repairs')).toBe('3')
    expect(
      screen.getByRole('img', { name: '91 percent of charts have nothing broken' })
    ).toBeTruthy()
    expect(screen.queryByText('Nothing is broken')).toBeNull()

    expect(section(container, 'broken')!.getAttribute('aria-expanded')).toBe('true')
    expect(section(container, 'repairs')!.getAttribute('aria-expanded')).toBe('false')
    expect(await screen.findByText('YYZ')).toBeTruthy()
    expect(screen.getByText('No audio')).toBeTruthy()
    // Its charting note is not a reason to replace it, and is not on the row.
    expect(screen.queryByText(/sustain/i)).toBeNull()
  })

  it('never copies the whole report: it asks for pages, and only of what is open', async () => {
    const world = mixed()
    await shown(world)
    await screen.findByText('YYZ')

    expect(world.calls.issuesLast).not.toHaveBeenCalled()
    expect(world.calls.healthRows.mock.calls).toEqual([
      [{ severity: 'blocking', offset: 0, limit: 50 }]
    ])
  })

  it('draws a chart once, with everything that is wrong with it on one row', async () => {
    const world = mixed()
    world.add('/library/Rush - YYZ', 'chart', 'noNotes', 'This chart has no notes.', {
      name: 'YYZ'
    })
    // scan-chart can write one finding twice, byte for byte.
    world.add('/library/Rush - YYZ', 'folder', 'noAudio', NO_AUDIO, { name: 'YYZ' })
    const container = await shown(world)

    await waitFor(() => expect(container.querySelectorAll('li.row')).toHaveLength(1))
    const row = container.querySelector<HTMLElement>('li.row')!
    expect([...row.querySelectorAll('.detail')].map((d) => d.textContent)).toEqual([
      'No audio',
      'No notes'
    ])
    expect(within(row).getAllByRole('button', { name: /^Remove/ })).toHaveLength(1)
  })

  it('searches Chorus for the chart by title and artist', async () => {
    const world = mixed()
    await shown(world)
    await fireEvent.click(
      await screen.findByRole('button', { name: 'Find on Chorus: /library/Rush - YYZ' })
    )
    expect(onFindChart).toHaveBeenCalledWith('YYZ Rush')
  })

  it('removes a chart on the second press only, and the row and the count go with it', async () => {
    const world = mixed()
    world.add('/library/Other', 'folder', 'noAudio', NO_AUDIO, { name: 'Other' })
    const container = await shown(world)
    const button = await screen.findByRole('button', { name: 'Remove: /library/Rush - YYZ' })

    await fireEvent.click(button)
    expect(screen.getByText(/^Remove YYZ\?/).textContent).toMatch(/Trash/)
    await fireEvent.click(screen.getByRole('button', { name: 'Keep it' }))
    expect(world.calls.chartRemove).not.toHaveBeenCalled()

    await fireEvent.click(button)
    await fireEvent.click(screen.getByRole('button', { name: 'Move to Trash' }))
    expect(world.calls.chartRemove.mock.calls).toEqual([['/library/Rush - YYZ']])
    expect(await screen.findByText('Moved YYZ to the Trash.')).toBeTruthy()
    await waitFor(() => expect(tileCount(container, 'broken')).toBe('1'))
    await waitFor(() => expect(screen.queryByText('YYZ')).toBeNull())
    expect(screen.getByText('Other')).toBeTruthy()
  })

  it('says a chart that would not go is still on disk, and keeps its row', async () => {
    const world = mixed()
    world.removeAnswer = () => Promise.reject(new Error('no trash here'))
    await shown(world)
    await fireEvent.click(
      await screen.findByRole('button', { name: 'Remove: /library/Rush - YYZ' })
    )
    await fireEvent.click(screen.getByRole('button', { name: 'Move to Trash' }))

    expect(
      await screen.findByText('YYZ was not removed and is still on disk. no trash here')
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Remove: /library/Rush - YYZ' })).toBeTruthy()
  })

  describe('with a cover that cannot be read', () => {
    const covered = (): World => {
      const world = new World()
      world.add('/library/Cover', 'folder', 'badAlbumArt', 'x', { name: 'Cover' })
      return world
    }
    const replace = (): Promise<HTMLElement> =>
      screen.findByRole('button', { name: 'Replace art: /library/Cover' })

    it('offers a new cover and not a new chart, and opens Asset Studio on that chart', async () => {
      const world = covered()
      const wanted = { path: '/library/Cover', name: 'Cover' } as ChartRecord
      world.found = [{ path: '/library/Cover 2', name: 'Cover' } as ChartRecord, wanted]
      await shown(world)

      await fireEvent.click(await replace())
      await waitFor(() => expect(onOpenAssets).toHaveBeenCalledWith([wanted]))
      expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull()
    })

    it('says so when the catalog has no such chart, and opens nothing', async () => {
      const world = covered()
      world.found = [{ path: '/library/Cover 2', name: 'Cover' } as ChartRecord]
      await shown(world)

      await fireEvent.click(await replace())
      expect(await screen.findByText(/This chart is not in the catalog/)).toBeTruthy()
      expect(onOpenAssets).not.toHaveBeenCalled()
    })

    it('is replaced whole when the cover is not the only thing wrong', async () => {
      const world = covered()
      world.add('/library/Cover', 'folder', 'noAudio', NO_AUDIO, { name: 'Cover' })
      await shown(world)
      expect(
        await screen.findByRole('button', { name: 'Find on Chorus: /library/Cover' })
      ).toBeTruthy()
      expect(screen.queryByRole('button', { name: /^Replace art/ })).toBeNull()
    })
  })

  it('pages a long list fifty findings at a time', async () => {
    const world = new World()
    world.charts = 200
    for (let i = 0; i < 120; i += 1) {
      world.add(`/library/chart ${String(i).padStart(3, '0')}`, 'folder', 'noAudio', NO_AUDIO)
    }
    const container = await shown(world)

    await waitFor(() => expect(container.querySelectorAll('li.row')).toHaveLength(50))
    expect(screen.getByText('50 of 120 findings')).toBeTruthy()

    await fireEvent.click(screen.getByRole('button', { name: 'Show 50 more' }))
    await waitFor(() => expect(container.querySelectorAll('li.row')).toHaveLength(100))
    expect(world.calls.healthRows.mock.calls.at(-1)![0]).toMatchObject({ offset: 50, limit: 50 })

    await fireEvent.click(screen.getByRole('button', { name: 'Show 20 more' }))
    await waitFor(() => expect(container.querySelectorAll('li.row')).toHaveLength(120))
    expect(screen.queryByRole('button', { name: /^Show \d+ more$/ })).toBeNull()
    expect(largestAsk(world)).toBe(50)
  })

  it('opens the chart folder from its row', async () => {
    const world = mixed()
    await shown(world)
    await fireEvent.click(
      await screen.findByRole('button', { name: 'Show in folder: /library/Rush - YYZ' })
    )
    expect(world.calls.chartReveal).toHaveBeenCalledWith('/library/Rush - YYZ')
  })

  it('draws a page that is not one as a failed read, with a way to ask again', async () => {
    const world = mixed()
    world.rowsAnswer = () => Promise.resolve({ rows: 'none' })
    await shown(world)

    expect(await screen.findByText(/Could not be read: Health rows: invalid answer/)).toBeTruthy()
    world.rowsAnswer = null
    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('YYZ')).toBeTruthy()
    expect(screen.queryByText(/Could not be read/)).toBeNull()
  })

  it('says so when the breakdown is not one, and leaves the counts standing', async () => {
    const world = mixed()
    world.breakdownAnswer = () => Promise.resolve({ byGroup: [], byCode: [{ code: 7 }] })
    const container = await shown(world)

    expect(
      await screen.findByText(/The findings could not be read: Health breakdown: invalid answer/)
    ).toBeTruthy()
    expect(tileCount(container, 'broken')).toBe('1')
  })
})

describe('Health: a video only Linux cannot play', () => {
  const VIDEO = 'Convert the video to WebM'

  it('is a repair on Linux, on a chart that is not called broken', async () => {
    const world = mixed('linux')
    const container = await shown(world)
    await openRepair(container, VIDEO)

    expect(
      await screen.findByRole('button', { name: /^Fix Video won.t play on Linux in/ })
    ).toBeTruthy()
    expect(screen.queryByText('Not broken here')).toBeNull()
    expect(tileCount(container, 'broken')).toBe('1')
  })

  it('is converted and not fixed elsewhere, and says it is not broken there', async () => {
    const world = mixed('win32')
    const container = await shown(world)
    await openRepair(container, VIDEO)

    expect(tileCount(container, 'broken')).toBe('1')
    expect(await screen.findByText('Not broken here')).toBeTruthy()
    expect(screen.getByRole('button', { name: `Convert all: ${VIDEO}` })).toBeTruthy()

    await fireEvent.click(
      await screen.findByRole('button', { name: /^Convert .* in \/library\/Queen$/ })
    )
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText('Convert 1 chart?')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: 'Convert 1 chart' })).toBeTruthy()
  })
})

describe('Health: repairing one finding', () => {
  const STRAYS = 'Remove the .ini files Clone Hero ignores'

  /** The row for a chart, by the name drawn on it. */
  const rowNamed = (container: HTMLElement, name: string): HTMLElement =>
    [...container.querySelectorAll<HTMLElement>('li.row')].find((row) =>
      within(row).queryByText(name)
    )!

  it('offers no repair until main has said which can run', async () => {
    const world = mixed()
    world.fixableCodes = new Error('not yet')
    const container = await shown(world)
    await openRepair(container, STRAYS)
    await screen.findByText('Antivist')

    expect(world.calls.issuesFixable).toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /^Fix/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Fix all/ })).toBeNull()
  })

  it('names the chart and the file, and does nothing until confirmed', async () => {
    const world = mixed()
    const container = await shown(world)
    await openRepair(container, STRAYS)
    await screen.findByText('Antivist')

    await fireEvent.click(
      within(rowNamed(container, 'Antivist')).getByRole('button', { name: /^Fix/ })
    )
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText('Fix 1 chart?')).toBeTruthy()
    expect(within(dialog).getByText('/library/Antivist')).toBeTruthy()
    expect(within(dialog).getByText(/desktop\.ini/)).toBeTruthy()
    expect(
      within(dialog).getByText(/has not changed, so a fix cannot quietly cost you/)
    ).toBeTruthy()
    expect(world.calls.issuesFix).not.toHaveBeenCalled()

    await fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(world.calls.issuesFix).not.toHaveBeenCalled()
  })

  it('puts focus on the confirming button and closes on Escape without fixing', async () => {
    const world = mixed()
    const container = await shown(world)
    await openRepair(container, STRAYS)
    await screen.findByText('Antivist')
    const opener = within(rowNamed(container, 'Antivist')).getByRole('button', { name: /^Fix/ })
    opener.focus()

    await fireEvent.click(opener)
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Fix 1 chart' }))
    )
    await fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(world.calls.issuesFix).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(opener)
  })

  it('sends exactly the finding, then redraws the page from main, and can undo it', async () => {
    // A second chart under the same code, so the list outlives the repair. With one chart the
    // code leaves the breakdown and takes its list with it, and nothing would show whether the
    // rows on screen were ever asked for again.
    const world = mixed()
    world.add('/library/Second', 'folder', 'invalidIni', STRAY_INI, { name: 'Second Stray' })
    const container = await shown(world)
    await openRepair(container, STRAYS)
    await screen.findByText('Antivist')
    expect(tileCount(container, 'repairs')).toBe('4')
    expect(section(container, 'undo')).toBeNull()

    await fireEvent.click(
      within(rowNamed(container, 'Antivist')).getByRole('button', { name: /^Fix/ })
    )
    await fireEvent.click(screen.getByRole('button', { name: 'Fix 1 chart' }))

    await waitFor(() => expect(world.calls.issuesFix).toHaveBeenCalledTimes(1))
    // The four fields main looks the finding up by, and nothing the page added to the row.
    expect(world.calls.issuesFix.mock.calls[0][0]).toEqual({
      chartPath: '/library/Antivist',
      kind: 'folder',
      code: 'invalidIni',
      description: STRAY_INI
    })

    // The row goes and its neighbour stays, and every count follows, because main said the
    // report changed and the open list was asked for again.
    await waitFor(() => expect(screen.queryByText('Antivist')).toBeNull())
    expect(screen.getByText('Second Stray')).toBeTruthy()
    expect(await screen.findByText('Fixed 1 chart')).toBeTruthy()
    await waitFor(() => expect(tileCount(container, 'repairs')).toBe('3'))
    // The rest of the page is as it was: a repair moves the counts it is about.
    expect(tileCount(container, 'broken')).toBe('1')

    // The undo is on the page as soon as there is one.
    await openSection(container, 'undo')
    await fireEvent.click(
      await screen.findByRole('button', { name: 'Undo: Took back invalidIni in /library/Antivist' })
    )
    expect(world.calls.backupsRestore).toHaveBeenCalledWith('b1')
    expect(await screen.findByText('Antivist', { selector: '.name' })).toBeTruthy()
    expect(screen.getByText('Second Stray')).toBeTruthy()
    await waitFor(() => expect(tileCount(container, 'repairs')).toBe('4'))
    await waitFor(() => expect(section(container, 'undo')).toBeNull())
  })

  it('keeps an undo that main refused, with the reason beside it', async () => {
    const world = mixed()
    world.backups = [backup('b9', '/library/Antivist', 'Remove desktop.ini')]
    world.restoreAnswer = () => Promise.reject(new Error('This chart has changed since the repair'))
    const container = await shown(world)

    await openSection(container, 'undo')
    await fireEvent.click(await screen.findByRole('button', { name: /^Undo: Remove desktop\.ini/ }))
    expect(await screen.findByText('This chart has changed since the repair')).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Undo: Remove desktop\.ini/ })).toBeTruthy()
  })

  it('folds a long undo history behind a button', async () => {
    const world = mixed()
    world.backups = Array.from({ length: 9 }, (_, i) =>
      backup(`b${i}`, `/library/chart ${i}`, 'Remove desktop.ini')
    )
    const container = await shown(world)

    await openSection(container, 'undo')
    await waitFor(() => expect(screen.getAllByRole('button', { name: /^Undo:/ })).toHaveLength(6))
    await fireEvent.click(screen.getByRole('button', { name: 'Show all 9' }))
    expect(screen.getAllByRole('button', { name: /^Undo:/ })).toHaveLength(9)
  })

  it('reports a repair main refused, against the chart, and claims no success', async () => {
    const world = mixed()
    world.fixAnswer = () => Promise.reject(new Error('the chart hash moved'))
    const container = await shown(world)
    await openRepair(container, STRAYS)
    await screen.findByText('Antivist')

    await fireEvent.click(
      within(rowNamed(container, 'Antivist')).getByRole('button', { name: /^Fix/ })
    )
    await fireEvent.click(screen.getByRole('button', { name: 'Fix 1 chart' }))

    expect(await screen.findByText('Fixed 0 charts, 1 failed')).toBeTruthy()
    expect(screen.getByText('Failed /library/Antivist: the chart hash moved')).toBeTruthy()
    expect(screen.getByText('Antivist')).toBeTruthy()
    expect(tileCount(container, 'repairs')).toBe('3')
  })

  it('says why a repair cannot run and offers the install, leaving the others alone', async () => {
    const world = mixed()
    world.fixableCodes = AVAILABLE.map((entry) =>
      entry.code === 'badVideo'
        ? { code: 'badVideo', available: false, reason: 'ffmpeg is not installed.' }
        : entry
    )
    const container = await shown(world)
    await openRepair(container, 'Convert the video to WebM')
    await openRepair(container, STRAYS)
    await screen.findByText('God Save the Queen')
    await screen.findByText('Antivist')

    expect(screen.getByText('ffmpeg is not installed.')).toBeTruthy()
    expect(
      within(rowNamed(container, 'God Save the Queen')).queryByRole('button', { name: /^Fix/ })
    ).toBeNull()
    expect(
      within(rowNamed(container, 'Antivist')).getByRole('button', { name: /^Fix/ })
    ).toBeTruthy()

    world.fixableCodes = AVAILABLE
    const asked = world.calls.issuesFixable.mock.calls.length
    await fireEvent.click(screen.getByRole('button', { name: 'Install ffmpeg' }))
    expect(world.calls.sidecarInstall).toHaveBeenCalledWith('ffmpeg')
    await waitFor(() => expect(world.calls.issuesFixable.mock.calls.length).toBe(asked + 1))
    await waitFor(() =>
      expect(
        within(rowNamed(container, 'God Save the Queen')).getByRole('button', { name: /^Fix/ })
      ).toBeTruthy()
    )
    expect(screen.queryByText('ffmpeg is not installed.')).toBeNull()
  })
})

describe('Health: repairing everything of one kind', () => {
  /** Three charts with a stray .ini, one of them twice over, and one finding no repair covers. */
  function strays(): World {
    const world = new World()
    world.add('/library/a', 'folder', 'invalidIni', STRAY_INI)
    world.add('/library/b', 'folder', 'invalidIni', STRAY_INI)
    world.add('/library/c', 'folder', 'invalidIni', STRAY_INI)
    world.add('/library/c', 'folder', 'multipleIniFiles', 'This chart has multiple .ini files.')
    world.add('/library/d', 'folder', 'noAudio', NO_AUDIO)
    return world
  }

  const fixAll = (): HTMLElement =>
    screen.getByRole('button', { name: 'Fix all: Remove the .ini files Clone Hero ignores' })

  it('counts the repair without reading its rows, and gathers them on the press', async () => {
    const world = strays()
    const container = await shown(world)
    await openSection(container, 'repairs')

    await waitFor(() => expect(fixAll().textContent!.trim()).toBe('Fix all 3'))
    expect(screen.getByText('3 charts · 4 fixes')).toBeTruthy()
    // The count came from a request for no rows at all.
    const counting = world.calls.healthRows.mock.calls
      .map(([request]) => request)
      .filter((r) => r.fixable)
    expect(counting).toEqual([
      { codes: ['invalidIni', 'multipleIniFiles'], fixable: true, offset: 0, limit: 0 }
    ])

    await fireEvent.click(fixAll())
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Fix 3 charts?')).toBeTruthy()
    expect(within(dialog).getByText('Remove the .ini files Clone Hero ignores')).toBeTruthy()
    for (const path of ['/library/a', '/library/b', '/library/c']) {
      expect(within(dialog).getByText(path)).toBeTruthy()
    }
    expect(within(dialog).queryByText('/library/d')).toBeNull()
    expect(world.calls.healthRows.mock.calls.at(-1)![0]).toEqual({
      codes: ['invalidIni', 'multipleIniFiles'],
      fixable: true,
      offset: 0,
      limit: 500
    })
    expect(world.calls.issuesFix).not.toHaveBeenCalled()
  })

  it('sends every finding once, in order, and nothing the repair does not cover', async () => {
    const world = strays()
    const container = await shown(world)
    await openSection(container, 'repairs')
    await waitFor(() => expect(fixAll().textContent!.trim()).toBe('Fix all 3'))

    await fireEvent.click(fixAll())
    await fireEvent.click(await screen.findByRole('button', { name: 'Fix 3 charts' }))

    expect(await screen.findByText('Fixed 3 charts')).toBeTruthy()
    expect(world.calls.issuesFix.mock.calls.map(([row]) => `${row.chartPath} ${row.code}`)).toEqual(
      [
        '/library/a invalidIni',
        '/library/b invalidIni',
        '/library/c invalidIni',
        '/library/c multipleIniFiles'
      ]
    )
    // Nothing left to repair, so the section goes and the count with it.
    await waitFor(() => expect(section(container, 'repairs')).toBeNull())
    expect(tileCount(container, 'repairs')).toBe('0')
    expect(tileCount(container, 'broken')).toBe('1')
  })

  it('does not send a finding an earlier repair in the run already cleared', async () => {
    // Removing every stray .ini clears the chart's other .ini finding with it. Main answers a
    // repair with the chart's findings as they now stand, and a queued row that is not among
    // them has nothing left to repair: sending it would be reported as a failure.
    const world = strays()
    world.fixAnswer = (row) => {
      world.rows = world.rows.filter(
        (have) => have.chartPath !== row.chartPath || have.fixable === null
      )
      world.changed()
      return Promise.resolve([])
    }
    const container = await shown(world)
    await openSection(container, 'repairs')
    await waitFor(() => expect(fixAll().textContent!.trim()).toBe('Fix all 3'))

    await fireEvent.click(fixAll())
    await fireEvent.click(await screen.findByRole('button', { name: 'Fix 3 charts' }))

    expect(await screen.findByText('Fixed 3 charts')).toBeTruthy()
    expect(world.calls.issuesFix).toHaveBeenCalledTimes(3)
    expect(screen.queryByText(/failed/)).toBeNull()
  })

  it('leaves out a row main returned that this repair does not cover', async () => {
    const world = strays()
    const container = await shown(world)
    await openSection(container, 'repairs')
    await waitFor(() => expect(fixAll().textContent!.trim()).toBe('Fix all 3'))

    // A stray answer: a row of another repair, and one with no repair at all.
    const other = finding('linux', '/library/x', 'folder', 'albumArtSize', 'Album art is 300x300.')
    const none = finding('linux', '/library/y', 'folder', 'noAudio', NO_AUDIO)
    world.rowsAnswer = (request) => {
      const page = world.page(request)
      return Promise.resolve(
        request.limit === 500 ? { ...page, rows: [...page.rows, other, none], total: 6 } : page
      )
    }
    await fireEvent.click(fixAll())
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByText('/library/x')).toBeNull()
    expect(within(dialog).queryByText('/library/y')).toBeNull()

    world.rowsAnswer = null
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Fix 3 charts' }))
    await screen.findByText('Fixed 3 charts')
    const sent = world.calls.issuesFix.mock.calls.map(([row]) => row.chartPath)
    expect(sent).not.toContain('/library/x')
    expect(sent).not.toContain('/library/y')
  })

  it('shows the run, blocks a second one and a check, and stops when asked', async () => {
    const world = strays()
    let refuse: (reason: Error) => void = () => {}
    world.fixAnswer = () => new Promise((_, reject) => (refuse = reject))
    const container = await shown(world)
    await openSection(container, 'repairs')
    await waitFor(() => expect(fixAll().textContent!.trim()).toBe('Fix all 3'))

    await fireEvent.click(fixAll())
    await fireEvent.click(await screen.findByRole('button', { name: 'Fix 3 charts' }))

    const live = await waitFor(() => {
      const found = container.querySelector<HTMLElement>('[data-live="fix"]')
      expect(found).not.toBeNull()
      return found!
    })
    expect(within(live).getByText('Fixing 1 of 4')).toBeTruthy()
    expect(within(live).getByText('/library/a')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Check now' }) as HTMLButtonElement).disabled).toBe(
      true
    )
    expect((fixAll() as HTMLButtonElement).disabled).toBe(true)

    await fireEvent.click(within(live).getByRole('button', { name: 'Stop' }))
    expect(world.calls.issuesFixCancel).toHaveBeenCalledWith('/library/a')
    refuse(new Error('canceled'))

    expect(await screen.findByText('Stopped. Fixed 0 charts')).toBeTruthy()
    // The rest of the queue was never sent, and a stop is not a failure.
    expect(world.calls.issuesFix).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/^Failed/)).toBeNull()
  })

  it('draws the phase and percentage main reports for the chart being fixed', async () => {
    const world = mixed()
    world.fixAnswer = () => new Promise(() => {})
    const container = await shown(world)
    await openRepair(container, 'Convert the video to WebM')
    await fireEvent.click(
      await screen.findByRole('button', { name: /^Fix Video won.t play on Linux in/ })
    )
    const { min, max } = VIDEO_CONVERSION_SECONDS
    expect(screen.getByText(`Converting takes about ${min} to ${max} seconds.`)).toBeTruthy()
    await fireEvent.click(screen.getByRole('button', { name: 'Fix 1 chart' }))
    await waitFor(() => expect(container.querySelector('[data-live="fix"]')).not.toBeNull())
    // No bar while there is no figure to draw it from.
    expect(container.querySelector('[data-live="fix"] .track')).toBeNull()

    assetJobs.set(
      new Map([
        [
          'fix:/library/Queen',
          { jobId: 'fix:/library/Queen', status: 'running', phase: 'encoding', percent: 40 }
        ]
      ]) as never
    )
    expect(await screen.findByText('encoding · 40%')).toBeTruthy()
    expect(container.querySelector<HTMLElement>('[data-live="fix"] .fill')!.style.width).toBe('40%')
  })
})

describe('Health: outdated charts', () => {
  async function outdatedOpen(world: World): Promise<HTMLElement> {
    const container = await shown(world)
    await fireEvent.click(tile(container, 'outdated'))
    await waitFor(() => expect(container.querySelector('#health-outdated')).not.toBeNull())
    return container
  }

  it('separates never asked from asked and found none', async () => {
    const never = new World()
    never.updates = status({ lastRunAt: null, lastOutcome: null, lastCompleteAt: null, checked: 0 })
    let container = await shown(never)
    expect(tileCount(container, 'outdated')).toBe('')
    expect(within(tile(container, 'outdated')).getByText('Chorus not asked yet')).toBeTruthy()
    expect(tile(container, 'outdated').dataset.tone).toBe('unknown')
    expect(within(section(container, 'outdated')!).getByText('not asked yet')).toBeTruthy()
    // Pressable all the same: the section is where the check is started from.
    expect(tile(container, 'outdated').disabled).toBe(false)

    cleanup()
    vi.unstubAllGlobals()
    resetHealth()
    resetLibraryUpdates()

    container = await shown(new World())
    await waitFor(() => expect(tileCount(container, 'outdated')).toBe('0'))
    expect(within(tile(container, 'outdated')).getByText('No other version on Chorus')).toBeTruthy()
  })

  it('reads the list only when the section is opened', async () => {
    const world = new World()
    world.updates = status({ outdated: 1 })
    world.outdated = [outdatedChart([offer('a')])]
    const container = await shown(world)
    await waitFor(() => expect(tileCount(container, 'outdated')).toBe('1'))
    expect(world.calls.updatesOutdated).not.toHaveBeenCalled()

    await fireEvent.click(tile(container, 'outdated'))
    expect(await screen.findByText('YYZ', { selector: '.name' })).toBeTruthy()
    expect(world.calls.updatesOutdated).toHaveBeenCalledTimes(1)
  })

  it('says when Chorus was last asked and how much of the library it covers', async () => {
    const world = new World()
    world.updates = status({ checkable: 1100, checked: 800 })
    await outdatedOpen(world)

    expect(screen.getByText('Asked 3 h ago')).toBeTruthy()
    expect(screen.getByText('800 of 1,100 charts answered')).toBeTruthy()
    expect(document.querySelector('[data-outcome]')).toBeNull()
    expect(await screen.findByText('No chart here has a different version on Chorus.')).toBeTruthy()
  })

  const OUTCOMES: [UpdateRunOutcome | 'never', Partial<UpdateLibraryStatus>, RegExp][] = [
    [
      'never',
      { lastRunAt: null, lastOutcome: null, lastCompleteAt: null, checked: 0 },
      /^Not checked yet\. A check runs by itself once a day\.$/
    ],
    [
      'budget',
      { lastOutcome: 'budget', due: 3 },
      /daily request budget\. 3 charts still to ask\. It carries on tomorrow\./
    ],
    ['canceled', { lastOutcome: 'canceled', due: 1 }, /^Stopped\. 1 chart still to ask\.$/],
    [
      'rate-limited',
      { lastOutcome: 'rate-limited', due: 40 },
      /^Chorus is limiting requests\. 40 charts still to ask\.$/
    ],
    [
      'failed',
      { lastOutcome: 'failed', due: 8 },
      /^Could not reach Chorus\. 8 charts still to ask\.$/
    ]
  ]
  it.each(OUTCOMES)('says how the last run ended: %s', async (outcome, fields, line) => {
    const world = new World()
    world.updates = status(fields)
    const container = await outdatedOpen(world)

    const said = container.querySelector<HTMLElement>(`[data-outcome="${outcome}"]`)
    expect(said).not.toBeNull()
    expect(said!.textContent!.trim()).toMatch(line)
  })

  it('shows a run in progress, and one waiting on the rate limit, with a way to stop', async () => {
    const world = new World()
    world.updates = status({
      running: { phase: 'sweep', requests: 4, chartsDone: 3, chartsTotal: 8, waitingUntil: null }
    })
    const container = await outdatedOpen(world)

    expect(screen.getByText('Asking Chorus about 3 of 8')).toBeTruthy()
    expect(
      within(container.querySelector<HTMLElement>('#health-outdated')!).queryByRole('button', {
        name: 'Check now'
      })
    ).toBeNull()

    world.updatesListener?.(
      status({
        running: {
          phase: 'sweep',
          requests: 4,
          chartsDone: 3,
          chartsTotal: 8,
          waitingUntil: NOW + 60_000
        }
      })
    )
    expect(await screen.findByText(/^Waiting for the rate limit until /)).toBeTruthy()
    world.updatesListener?.(
      status({
        running: { phase: 'delta', requests: 0, chartsDone: 0, chartsTotal: 0, waitingUntil: null }
      })
    )
    expect(await screen.findByText('Reading what changed on Chorus')).toBeTruthy()

    await fireEvent.click(
      within(container.querySelector<HTMLElement>('#health-outdated')!).getByRole('button', {
        name: 'Stop'
      })
    )
    expect(world.calls.updatesLibraryCancel).toHaveBeenCalledTimes(1)

    world.updatesListener?.(status({ lastOutcome: 'canceled', due: 5 }))
    expect(await screen.findByText('Stopped. 5 charts still to ask.')).toBeTruthy()
  })

  it('asks about what is due on the press, not about every chart again', async () => {
    const world = new World()
    const container = await outdatedOpen(world)

    await fireEvent.click(
      within(container.querySelector<HTMLElement>('#health-outdated')!).getByRole('button', {
        name: 'Check now'
      })
    )
    expect(world.calls.updatesLibraryCheck).toHaveBeenCalledTimes(1)
    expect(world.calls.updatesLibraryCheck).toHaveBeenCalledWith(false)
  })

  it('queues exactly what main offered, and says the old copy stays', async () => {
    const world = new World()
    const free = offer('a')
    world.updates = status({ outdated: 1 })
    world.outdated = [outdatedChart([free])]
    const container = await outdatedOpen(world)
    await screen.findByText('YYZ', { selector: '.name' })

    expect(
      screen.getByText(
        /An update is a second copy, saved beside the one you have\. Nothing is replaced or\s+removed\./
      )
    ).toBeTruthy()
    expect(screen.getByText('2,140 notes · modified 2026-12-12')).toBeTruthy()
    expect(
      screen.getByText(
        'Saves to /library/Rush - YYZ (Ann) [2].sng. The copy you have stays where it is.'
      )
    ).toBeTruthy()
    expect(container.querySelector('.offer')!.getAttribute('data-room')).toBe('free')

    await fireEvent.click(
      screen.getByRole('button', { name: /^Update YYZ: download the version with/ })
    )
    expect(world.calls.downloadAdd).toHaveBeenCalledTimes(1)
    expect(world.calls.downloadAdd.mock.calls[0][0]).toEqual(free.download)
    // Queued, and the button with it: a second press would be a second download.
    expect(await screen.findByText('Queued')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Update YYZ/ })).toBeNull()
  })

  it('follows the download it queued', async () => {
    const world = new World()
    world.updates = status({ outdated: 1 })
    world.outdated = [outdatedChart([offer('a')])]
    await outdatedOpen(world)
    await screen.findByText('YYZ', { selector: '.name' })

    const job = (fields: Partial<QueuedDownload>): QueuedDownload => ({
      md5: 'a'.repeat(32),
      url: '',
      folderName: 'x',
      status: 'running',
      percent: 40,
      message: null,
      finalPath: null,
      ...fields
    })
    downloads.set([job({})])
    expect(await screen.findByText('Downloading 40%')).toBeTruthy()
    downloads.set([job({ status: 'error', message: 'This chart is already in your library' })])
    expect(await screen.findByText('Failed: This chart is already in your library')).toBeTruthy()
    downloads.set([job({ status: 'done' })])
    expect(await screen.findByText('Downloaded')).toBeTruthy()
  })

  it('says so on the offer when the download could not be queued', async () => {
    const world = new World()
    world.updates = status({ outdated: 1 })
    world.outdated = [outdatedChart([offer('a')])]
    world.downloadAnswer = () => Promise.reject(new Error('No library folder'))
    await outdatedOpen(world)

    await fireEvent.click(await screen.findByRole('button', { name: /^Update YYZ/ }))
    expect(await screen.findByText('No library folder')).toBeTruthy()
    expect(screen.queryByText('Queued')).toBeNull()
  })

  it('offers no download where the old copy is in the way, and says what is', async () => {
    const world = new World()
    const taken = offer('b', {
      destination: '/library/Rush - YYZ (Ann).sng',
      destinationTaken: true,
      destinationIsThisChart: true
    })
    world.updates = status({ outdated: 1 })
    world.outdated = [outdatedChart([taken])]
    const container = await outdatedOpen(world)
    await screen.findByText('YYZ', { selector: '.name' })

    expect(container.querySelector('.offer')!.getAttribute('data-room')).toBe('taken-self')
    expect(
      screen.getByText(
        'The copy you have is at /library/Rush - YYZ (Ann).sng, and a download never writes over a chart. Move or remove it first.'
      )
    ).toBeTruthy()
    // No way to start it from here: nothing on this page writes over a chart.
    expect(screen.queryByRole('button', { name: /^Update/ })).toBeNull()
    expect(world.calls.downloadAdd).not.toHaveBeenCalled()

    await fireEvent.click(
      screen.getByRole('button', { name: 'Show in folder: /library/Rush - YYZ (Ann).sng' })
    )
    expect(world.calls.chartReveal).toHaveBeenCalledWith('/library/Rush - YYZ (Ann).sng')

    // Once the copy has been moved, looking again is what finds the room.
    world.outdated = [outdatedChart([offer('b')])]
    await fireEvent.click(screen.getByRole('button', { name: 'Look again' }))
    expect(await screen.findByRole('button', { name: /^Update YYZ/ })).toBeTruthy()
    expect(world.calls.downloadAdd).not.toHaveBeenCalled()
  })

  it('tells another chart in the way from the old copy, and no library from both', async () => {
    const world = new World()
    world.updates = status({ outdated: 2 })
    world.outdated = [
      outdatedChart([offer('c', { destination: '/library/Other.sng', destinationTaken: true })]),
      outdatedChart([offer('d', { destination: null })], '/library/second.sng')
    ]
    const container = await outdatedOpen(world)
    await waitFor(() => expect(container.querySelectorAll('.offer')).toHaveLength(2))

    expect(
      screen.getByText(
        /^Another chart is at \/library\/Other\.sng, and a download never writes over a chart\./
      )
    ).toBeTruthy()
    expect(
      screen.getByText('No library folder is set, so there is nowhere to save it.')
    ).toBeTruthy()
    const rooms = [...container.querySelectorAll('.offer')].map((el) =>
      el.getAttribute('data-room')
    )
    expect(rooms).toEqual(['taken-other', 'nowhere'])
    expect(screen.queryByRole('button', { name: /^Update/ })).toBeNull()
  })

  it('draws every version Chorus holds and does not pick one', async () => {
    const world = new World()
    world.updates = status({ outdated: 1 })
    world.outdated = [
      outdatedChart([offer('a'), offer('b', { destination: '/library/Rush - YYZ (Ann) [3].sng' })])
    ]
    await outdatedOpen(world)

    expect(
      await screen.findByText(
        /Chorus holds 2 versions and does not say which the charter\s+means\./
      )
    ).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /^Update YYZ/ })).toHaveLength(2)
    expect(world.calls.downloadAdd).not.toHaveBeenCalled()
  })

  it('refuses a status and a list that are not what they claim', async () => {
    const world = new World()
    world.updates = { outdated: 'several' }
    let container = await shown(world)
    await waitFor(() =>
      expect(within(tile(container, 'outdated')).getByText('Could not be read')).toBeTruthy()
    )
    expect(tileCount(container, 'outdated')).toBe('')

    cleanup()
    vi.unstubAllGlobals()
    resetHealth()
    resetLibraryUpdates()

    const second = new World()
    second.updates = status({ outdated: 1 })
    second.outdated = [{ path: 7 }]
    container = await outdatedOpen(second)
    expect(
      await screen.findByText('The list could not be read: Outdated charts: invalid answer')
    ).toBeTruthy()
    expect(container.querySelector('.offer')).toBeNull()
  })
})

describe('Health: the rest of the page', () => {
  it('counts the charts missing an asset and leads to Asset Studio', async () => {
    const world = new World()
    world.missing = [273, 4, 251, 240, 120]
    const container = await shown(world)

    await waitFor(() => expect(tileCount(container, 'assets')).toBe('273'))
    await fireEvent.click(tile(container, 'assets'))
    const body = container.querySelector<HTMLElement>('#health-assets')!
    expect(body.textContent!.replace(/\s+/g, ' ')).toContain('4 without album art')
    expect(body.textContent!.replace(/\s+/g, ' ')).toContain('251 without video')
    expect(body.textContent!.replace(/\s+/g, ' ')).toContain('240 without background')
    expect(body.textContent!.replace(/\s+/g, ' ')).toContain('120 without lyrics')

    await fireEvent.click(within(body).getByRole('button', { name: 'Open Asset Studio' }))
    expect(onNavigate).toHaveBeenCalledWith('assets')
  })

  it('claims no count of missing assets from an answer that is not one', async () => {
    const world = new World()
    world.missing = [null, 4, 251, 240, 120]
    const container = await shown(world)

    await waitFor(() =>
      expect(within(tile(container, 'assets')).getByText('Could not be read')).toBeTruthy()
    )
    expect(tileCount(container, 'assets')).toBe('')
    expect(section(container, 'assets')).toBeNull()
  })

  const report = (fields: Partial<DuplicateReport>): DuplicateReport => ({
    identical: [],
    versions: [],
    alternates: [],
    totalCharts: 12,
    unidentifiedCharts: 0,
    ...fields
  })

  it('says nothing is installed twice, and has nothing to open, when that is so', async () => {
    duplicates.set(report({}))
    const container = await shown(new World())

    expect(tileCount(container, 'duplicates')).toBe('0')
    expect(within(tile(container, 'duplicates')).getByText('Nothing installed twice')).toBeTruthy()
    expect(tile(container, 'duplicates').disabled).toBe(true)
    expect(section(container, 'duplicates')).toBeNull()
  })

  it('claims no count of duplicates before the report has been read', async () => {
    const container = await shown(new World())
    expect(tileCount(container, 'duplicates')).toBe('')
    expect(within(tile(container, 'duplicates')).getByText('Reading')).toBeTruthy()
  })

  it('holds the duplicate report in a section of its own, without a second page title', async () => {
    duplicates.set(
      report({
        identical: [
          { checksum: 'a'.repeat(32), copies: [copyOf('/library/one'), copyOf('/library/two')] }
        ]
      })
    )
    const container = await shown(new World())

    expect(tileCount(container, 'duplicates')).toBe('1')
    expect(within(section(container, 'duplicates')!).getByText('1 installed twice')).toBeTruthy()
    await fireEvent.click(tile(container, 'duplicates'))
    const body = container.querySelector<HTMLElement>('#health-duplicates')!
    expect(
      within(body).getByRole('button', { name: 'Remove this copy: /library/one' })
    ).toBeTruthy()
    expect(
      within(body).getByRole('button', { name: 'Remove this copy: /library/two' })
    ).toBeTruthy()
    // One heading for the page. The section's own heading already names this.
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(screen.queryByText('Duplicate charts')).toBeNull()
  })

  it('counts a chart at two versions, opens on it when nothing is broken, and not a song by two charters', async () => {
    const version = {
      artist: 'Rush',
      name: 'YYZ',
      charter: 'Ann',
      copies: [copyOf('/library/v1'), copyOf('/library/v2')],
      versionCount: 2,
      unknownCount: 0
    }
    const alternate = {
      artist: 'Rush',
      name: 'YYZ',
      charters: [
        { charter: 'Ann', copies: [copyOf('/library/ann')] },
        { charter: 'Bo', copies: [copyOf('/library/bo')] }
      ]
    }
    duplicates.set(report({ versions: [version], alternates: [alternate] }))
    let container = await shown(new World())
    expect(tileCount(container, 'duplicates')).toBe('1')
    expect(section(container, 'duplicates')!.getAttribute('aria-expanded')).toBe('true')
    expect(
      within(section(container, 'duplicates')!).getByText('1 at two versions · 1 by two charters')
    ).toBeTruthy()

    cleanup()
    resetHealth()
    duplicates.set(report({ alternates: [alternate] }))
    container = await shown(new World())
    expect(tileCount(container, 'duplicates')).toBe('0')
    // Nothing to clean up, and still there to look at.
    expect(tile(container, 'duplicates').disabled).toBe(false)
    expect(section(container, 'duplicates')!.getAttribute('aria-expanded')).toBe('false')
  })

  describe('missing details', () => {
    const blank = (i: number): ChartRecord =>
      ({
        path: `/library/${i}`,
        name: `Song ${i}`,
        artist: 'Rush',
        album: 'Unknown Album',
        genre: 'Prog',
        year: null,
        charter: 'Ann',
        albumArtMd5: null
      }) as ChartRecord

    it('says what each chart lacks and opens the editor on it', async () => {
      const world = new World()
      world.details = [blank(1), blank(2)]
      const container = await shown(world)
      await waitFor(() => expect(tileCount(container, 'details')).toBe('2'))
      // Counted at rest, and read only when somebody looks.
      expect(world.calls.catalogQuery).not.toHaveBeenCalled()

      await fireEvent.click(tile(container, 'details'))
      expect(await screen.findAllByText('No album, year')).toHaveLength(2)
      await fireEvent.click(screen.getByRole('button', { name: 'Edit details: /library/2' }))
      expect(onEditMetadata).toHaveBeenCalledWith(world.details[1])
    })

    it('pages a long list', async () => {
      const world = new World()
      world.details = Array.from({ length: 70 }, (_, i) => blank(i))
      const container = await shown(world)
      await waitFor(() => expect(tileCount(container, 'details')).toBe('70'))
      await fireEvent.click(tile(container, 'details'))
      await waitFor(() => expect(container.querySelectorAll('li.row')).toHaveLength(50))
      await fireEvent.click(screen.getByRole('button', { name: 'Show 20 more' }))
      await waitFor(() => expect(container.querySelectorAll('li.row')).toHaveLength(70))
      expect(new Set([...container.querySelectorAll('.name')].map((n) => n.textContent)).size).toBe(
        70
      )
    })
  })

  it('reads the whole report only for the export, and writes every finding to it', async () => {
    const world = mixed()
    world.report = [
      { chartPath: '/library/Rush - YYZ', kind: 'folder', code: 'noAudio', description: NO_AUDIO },
      { chartPath: '/library/Antivist', kind: 'folder', code: 'invalidIni', description: STRAY_INI }
    ] as ChartIssueRow[]
    await shown(world)
    expect(world.calls.issuesLast).not.toHaveBeenCalled()

    await fireEvent.click(
      screen.getByRole('button', { name: 'Export the full scan report as CSV' })
    )
    expect(await screen.findByText('Saved 2 rows to /home/me/encore-issues.csv')).toBeTruthy()
    expect(world.calls.issuesLast).toHaveBeenCalledTimes(1)
    const file = world.calls.saveTextFile.mock.calls[0][0]
    expect(file.defaultName).toBe('encore-issues.csv')
    const lines = file.content.trim().split(/\r?\n/)
    expect(lines[0]).toBe('chartPath,category,kind,code,label,meaning,description,severity')
    expect(lines).toHaveLength(3)
    expect(lines[1]).toContain('/library/Rush - YYZ')
    expect(lines[1]).toContain('blocking')
  })

  it('offers no export before a check has finished', async () => {
    const world = new World()
    world.checkedAt = null
    await shown(world)
    expect(screen.queryByRole('button', { name: 'Export the full scan report as CSV' })).toBeNull()
  })
})
