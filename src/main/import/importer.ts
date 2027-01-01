import { mkdtempSync, statSync } from 'node:fs'
import { lstat, mkdir, realpath, rm, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { ENCORE_TMP_DIR } from '../../shared/constants'
import { fallbackChartName } from '../../shared/format'
import {
  importShapeOf,
  type ImportChartCode,
  type ImportChartResult,
  type ImportOutcome,
  type ImportPhase,
  type ImportShape,
  type ImportSnapshot,
  type ImportSource,
  type ImportSourceStatus
} from '../../shared/import'
import type { Settings } from '../../shared/schemas'
import { volumeFreeBytes } from '../assets/free-space'
import { canonicalize, isUnderLibrary } from '../assets/library-guard'
import type { CatalogDb } from '../catalog/db'
import { scanChart, type ArtCacheOptions, type FoundChart } from '../catalog/scanner'
import { chargeBudget, copyChartFolder, copySngFile, type CopyBudget } from './copy'
import { findChartsNoFollow } from './discover'
import { inspectChart, sameIdentity, type ChartInspection } from './inspect'
import { chooseDestination, importFolderName, moveIntoPlace } from './place'
import { chartLabel, findInLibrary } from './presence'
import { ImportRefused, isCancel, throwIfCanceled } from './refusal'
import { unpackSng } from './unpack-sng'
import { PackedArchive } from './archive'
import { extractZip, readZipListing } from './zip'

/**
 * Chart import: something dropped on the window, landed in the library.
 *
 * ## The order things happen in, which is the safety argument
 *
 * Every drop is one batch, and a batch has two halves.
 *
 * **Staging.** Each dropped item is read, and every chart in it ends up as a checked copy
 * inside `<library>/.encore-tmp/import-XXXXXX/`: a folder is copied there, a `.sng` is copied
 * there, a `.zip` is unpacked there. Nothing in this half touches the library proper. The
 * scanner skips `.encore-tmp` and the watcher ignores it, so neither sees a chart half
 * arrived. Each staged chart is then parsed where it sits, with the parser the scanner uses,
 * and that inspection of the STAGED bytes is what decides whether it may land. Validating the
 * source and then copying would leave a gap in which the two could differ.
 *
 * **Placing.** Each staged chart is moved to its place with one rename inside one volume and
 * indexed with `scanChart`, the function a library scan runs per chart. One rename is why a
 * chart is never half in the library; `scanChart` is why the catalog knows about it without a
 * walk of everything else.
 *
 * The halves are per batch and not per chart for the watcher's sake. It debounces for two
 * seconds and then rescans the library, so charts landing one at a time across a ten minute
 * unpack would cost a rescan each. Landing them together at the end is one burst and one
 * rescan, and that rescan is the same one a finished download causes, which every view already
 * redraws on. importer.test.ts counts it with a real watcher.
 *
 * Staging is removed in a `finally`, so it goes on success, on a refusal, on a cancel and on a
 * fault. A crash or a kill is the one exit that skips it, and what that leaves is a directory
 * under `.encore-tmp` whose name is not a download's part file, which `sweepTmpDir` deletes at
 * the next start.
 *
 * ## What an import never does
 *
 * It never writes into a chart. Charts are copied byte for byte, and the one transformation
 * offered (unpacking a `.sng` into a folder when downloads are set to land as folders) is the
 * download path's own, checked afterwards against both multiplayer identities and thrown away
 * if either moved. It never overwrites: files are created exclusively and a chart is only ever
 * renamed onto a path nothing holds. And it never follows a link out of what was dropped.
 */

export interface ImportLimits {
  /** Files one dropped item may bring in, and entries one archive may declare. */
  maxEntries: number
  /** Bytes one dropped item may bring in. */
  maxTotalBytes: number
  /** Folders searched for charts under one dropped folder. */
  maxDirectories: number
  /** Free space an import leaves on the library's volume. */
  reserveBytes: number
  /** The largest `.sng` that is unpacked into a folder. Larger ones land as they came. */
  maxUnpackSngBytes: number
}

/**
 * The ceilings, and where each number comes from.
 *
 * - 64 GiB per item. The largest song packs in circulation are a few tens of gigabytes; the
 *   real limit on most machines is free space, which is checked separately and usually bites
 *   first. This one is what stops an archive that declares a petabyte before the free-space
 *   arithmetic is even attempted.
 * - 100,000 files. A chart is about ten files, so this is a pack of ten thousand charts.
 * - 50,000 folders searched. Reached by dropping a home directory, not by any song pack.
 * - 512 MiB left free. An import that fills the disk to the last byte breaks the catalog's own
 *   writes next.
 * - 1 GiB for unpacking a `.sng`, because that reader holds the whole archive in memory.
 */
export const DEFAULT_IMPORT_LIMITS: ImportLimits = {
  maxEntries: 100_000,
  maxTotalBytes: 64 * 1024 ** 3,
  maxDirectories: 50_000,
  reserveBytes: 512 * 1024 ** 2,
  maxUnpackSngBytes: 1024 ** 3
}

export interface ImporterDeps {
  db: CatalogDb
  /** The built `archive-worker.ts`, which is a file of its own beside main's. */
  archiveWorker: string
  /** Read at the start of every batch, so a setting changed a moment ago applies. */
  settings: () => Pick<Settings, 'libraryFolders' | 'downloadFormat' | 'chartFolderName'>
  art: ArtCacheOptions
  /** Every change to the snapshot, throttled. Wired to `ev:import-update`. */
  onUpdate: (snapshot: ImportSnapshot) => void
  /**
   * Names in the default library folder that downloads in flight are going to take, each as
   * the final path segment. See `chooseDestination` for why an import stays off them.
   */
  reservedNames?: () => string[]
  limits?: Partial<ImportLimits>
  /** Seam for the free-space question. Defaults to the real filesystem. */
  freeBytes?: (dir: string) => number | undefined
  /** Seam for indexing, so a test can make it fail. Defaults to the scanner's `scanChart`. */
  index?: (db: CatalogDb, chart: FoundChart, art: ArtCacheOptions) => Promise<void>
  /** The longest the renderer waits to hear about a change that is not a status change. */
  notifyIntervalMs?: number
  /**
   * Called with a chart's path after it has been inspected where it was dropped and before it
   * is copied. A seam and nothing else: the test that proves the COPY is what gets checked uses
   * it to change the chart in between, which no filesystem will do on request.
   */
  beforeCopy?: (chartPath: string) => void
}

interface SourceState extends ImportSource {
  /** Where the dropped item is. Kept in main; the snapshot carries only `name`. */
  path: string
  /** True when charts that are a different version of one in the library should land anyway. */
  keepBoth: boolean
}

interface Batch {
  sources: SourceState[]
}

/** A chart that has been copied into staging and passed inspection there. */
interface StagedChart {
  source: SourceState
  path: string
  type: 'folder' | 'sng'
  inspection: ChartInspection
  label: string
  /** The name it was dropped under, for a chart that does not name itself. */
  arrivedAs: string
  /** True when the library holds another version and the user asked for both. */
  secondCopy: boolean
  /** Something to say about how it was staged, appended to its result. */
  note: string | null
}

interface BatchContext {
  libraryDir: string
  staging: string
  settings: Pick<Settings, 'libraryFolders' | 'downloadFormat' | 'chartFolderName'>
  signal: AbortSignal
  staged: StagedChart[]
  /** Identity of every chart staged so far in this batch, mapped to its label. */
  seen: Map<string, string>
  nextStageId: number
}

const identityId = (chart: ChartInspection): string =>
  `${chart.cloneHeroChecksum ?? ''}:${chart.chartHash ?? ''}`

const OUTCOME_OF: Record<ImportChartCode, ImportOutcome> = {
  imported: 'imported',
  'imported-renamed': 'imported',
  'imported-second-copy': 'imported',
  'already-present': 'skipped',
  'different-version': 'skipped',
  'repeated-in-import': 'skipped',
  'no-notes': 'refused',
  unreadable: 'refused',
  'has-link': 'refused',
  'too-large': 'refused',
  'no-space': 'refused',
  'changed-while-copying': 'refused',
  'no-free-name': 'refused',
  failed: 'refused'
}

/** The per-chart code for a refusal raised while one chart was being handled. */
function chartCodeFor(err: ImportRefused): ImportChartCode {
  switch (err.code) {
    case 'no-notes':
    case 'unreadable':
    case 'has-link':
    case 'too-large':
    case 'no-space':
    case 'changed-while-copying':
    case 'no-free-name':
      return err.code
    default:
      return 'failed'
  }
}

/** First letter up, full stop on the end: a refusal's reason as a sentence of its own. */
function sentence(reason: string): string {
  const text = reason.charAt(0).toUpperCase() + reason.slice(1)
  return /[.!?]$/.test(text) ? text : `${text}.`
}

export class ChartImporter {
  private readonly limits: ImportLimits
  private readonly sources: SourceState[] = []
  private readonly batches: Batch[] = []
  private controller: AbortController | null = null
  private running = false
  private nextId = 1
  private idleResolvers: (() => void)[] = []
  private notifyTimer: NodeJS.Timeout | null = null

  constructor(private readonly deps: ImporterDeps) {
    this.limits = { ...DEFAULT_IMPORT_LIMITS, ...deps.limits }
  }

  /** What the dialog draws: every source this session, oldest first, without its path. */
  list(): ImportSnapshot {
    return {
      busy: this.busy,
      sources: this.sources.map((source) => ({
        id: source.id,
        name: source.name,
        shape: source.shape,
        status: source.status,
        phase: source.phase,
        percent: source.percent,
        message: source.message,
        charts: [...source.charts]
      }))
    }
  }

  get busy(): boolean {
    return this.running || this.batches.length > 0
  }

  /**
   * Queue everything in `paths` as one batch.
   *
   * Returns how many were queued. A path given twice is queued once: dropping a selection that
   * includes a folder and that same folder again would otherwise import it and then skip every
   * chart in it as already present, which is a true report and a pointless one.
   */
  add(paths: readonly string[], options: { keepBoth?: boolean } = {}): number {
    const unique = [...new Set(paths)]
    if (unique.length === 0) return 0
    const sources = unique.map((path): SourceState => ({
      id: this.nextId++,
      // Both separators, for the reason fallbackChartName gives: the name is for a person,
      // and a path from another platform still has a last segment.
      name: path.split(/[/\\]/).filter(Boolean).pop() ?? path,
      shape: null,
      status: 'queued',
      phase: null,
      percent: null,
      message: null,
      charts: [],
      path,
      keepBoth: options.keepBoth === true
    }))
    this.sources.push(...sources)
    this.batches.push({ sources })
    this.notify(true)
    this.pump()
    return sources.length
  }

  /**
   * Import a finished source again, this time landing the charts that were skipped as a
   * different version of one the library holds.
   *
   * By id and not by path: the path never left main, and a channel that took one from the
   * renderer would be a channel for importing any path at all. The old entry is replaced so
   * the dialog shows one answer per dropped item. Charts that landed the first time are simply
   * found already present on the second.
   */
  keepBoth(id: number): boolean {
    const index = this.sources.findIndex((source) => source.id === id)
    const source = this.sources[index]
    if (source === undefined || source.status !== 'done') return false
    if (!source.charts.some((chart) => chart.code === 'different-version')) return false
    this.sources.splice(index, 1)
    this.add([source.path], { keepBoth: true })
    return true
  }

  /**
   * Stop the running batch and drop everything queued behind it.
   *
   * Charts that have already been moved into the library stay there: each one is a whole,
   * checked, indexed chart, and taking it back out would be deleting from the user's library on
   * the strength of a button that says Cancel. Everything still in staging is discarded.
   */
  cancel(): void {
    // Nothing to stop is nothing to announce: a listener that cancels on an update must not be
    // answered with another update.
    const running = this.controller !== null && !this.controller.signal.aborted
    if (!running && this.batches.length === 0) return
    for (const batch of this.batches.splice(0)) {
      for (const source of batch.sources) {
        source.status = 'canceled'
        source.message = 'Canceled before it was started.'
      }
    }
    this.controller?.abort()
    this.notify(true)
  }

  /** Forget every source that has finished, one way or another. */
  clearFinished(): void {
    for (let i = this.sources.length - 1; i >= 0; i--) {
      const { status } = this.sources[i]
      if (status === 'done' || status === 'refused' || status === 'canceled') {
        this.sources.splice(i, 1)
      }
    }
    this.notify(true)
  }

  /** Resolves when nothing is queued or running. For tests and for shutdown. */
  idle(): Promise<void> {
    if (!this.busy) return Promise.resolve()
    return new Promise((done) => this.idleResolvers.push(done))
  }

  /**
   * Tell the renderer, at most once per interval unless `now` says the change cannot wait.
   *
   * A pack of five thousand charts changes the snapshot five thousand times, and each change
   * sent whole would be the entire list serialised again. Progress is throttled; anything that
   * changes what a source IS (queued, running, done) goes at once, so the dialog never shows a
   * finished import as still running.
   */
  private notify(now = false): void {
    if (now) {
      if (this.notifyTimer !== null) clearTimeout(this.notifyTimer)
      this.notifyTimer = null
      this.deps.onUpdate(this.list())
      return
    }
    if (this.notifyTimer !== null) return
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null
      this.deps.onUpdate(this.list())
    }, this.deps.notifyIntervalMs ?? 120)
  }

  private pump(): void {
    if (this.running) return
    const batch = this.batches.shift()
    if (batch === undefined) {
      for (const done of this.idleResolvers.splice(0)) done()
      return
    }
    this.running = true
    this.controller = new AbortController()
    void this.runBatch(batch, this.controller.signal)
      .catch((err: unknown) => {
        // runBatch settles every source itself. Reaching here is a fault in the batch's own
        // bookkeeping, and the sources it left unsettled must not sit as "running" forever.
        const message = err instanceof Error ? err.message : String(err)
        for (const source of batch.sources) {
          if (source.status === 'queued' || source.status === 'running') {
            this.settle(source, 'refused', `The import failed: ${message}`)
          } else if (source.status === 'placing') {
            this.settle(source, 'done', null)
          }
        }
      })
      .finally(() => {
        this.running = false
        this.controller = null
        this.notify(true)
        this.pump()
      })
  }

  private settle(source: SourceState, status: ImportSourceStatus, message: string | null): void {
    source.status = status
    source.phase = null
    source.percent = null
    source.message = message
    this.notify(true)
  }

  private progress(source: SourceState, phase: ImportPhase, percent: number | null): void {
    if (source.phase === phase && source.percent === percent) return
    source.phase = phase
    source.percent = percent
    this.notify()
  }

  private record(
    source: SourceState,
    code: ImportChartCode,
    label: string,
    message: string,
    extra: { path?: string | null; problems?: string[] } = {}
  ): void {
    const result: ImportChartResult = {
      label,
      outcome: OUTCOME_OF[code],
      code,
      message,
      path: extra.path ?? null,
      problems: extra.problems ?? []
    }
    source.charts.push(result)
    this.notify()
  }

  private async runBatch(batch: Batch, signal: AbortSignal): Promise<void> {
    const settings = this.deps.settings()
    const folder = settings.libraryFolders.find((f) => f.isDefault) ?? settings.libraryFolders[0]
    if (folder === undefined) {
      for (const source of batch.sources) {
        this.settle(
          source,
          'refused',
          'There is no library folder to import into. Add one in Settings first.'
        )
      }
      return
    }
    // The folder has to be there already. Creating it would be wrong in the one case it is
    // missing for a reason: a library on a drive that is not plugged in, where `mkdir -p` makes
    // a folder on the system disk under the mount point and fills it with charts.
    let libraryDir: string
    try {
      libraryDir = await realpath(folder.path)
      if (!(await stat(libraryDir)).isDirectory()) throw new Error('not a folder')
    } catch {
      for (const source of batch.sources) {
        this.settle(
          source,
          'refused',
          `The library folder is not there (${folder.path}). If it is on another drive, connect it and try again.`
        )
      }
      return
    }

    let staging: string
    try {
      const tmp = join(libraryDir, ENCORE_TMP_DIR)
      await mkdir(tmp, { recursive: true })
      // Same volume as the library, so the move at the end is a rename and cannot be partial.
      staging = mkdtempSync(join(tmp, 'import-'))
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      for (const source of batch.sources) {
        this.settle(source, 'refused', `Encore cannot write to the library folder (${detail}).`)
      }
      return
    }
    const context: BatchContext = {
      libraryDir,
      staging,
      settings,
      signal,
      staged: [],
      seen: new Map(),
      nextStageId: 1
    }
    try {
      for (const source of batch.sources) {
        if (signal.aborted) {
          this.settle(source, 'canceled', 'Canceled before it was started.')
          continue
        }
        source.status = 'running'
        this.notify(true)
        try {
          await this.stageSource(source, context)
          // Nothing of it is waiting to be placed: every chart in it was skipped or refused.
          if (!context.staged.some((chart) => chart.source === source)) {
            this.settle(source, 'done', null)
          } else {
            source.status = 'placing'
            source.phase = null
            source.percent = null
            this.notify(true)
          }
        } catch (err) {
          this.discardStaged(source, context)
          if (isCancel(err)) {
            this.settle(source, 'canceled', 'Canceled. Nothing from it was imported.')
          } else if (err instanceof ImportRefused) {
            this.settle(source, 'refused', sentence(err.message))
          } else {
            const detail = err instanceof Error ? err.message : String(err)
            this.settle(source, 'refused', `It could not be read (${detail}).`)
          }
        }
      }
      await this.placeStaged(context)
    } finally {
      // Whatever is left in staging was not wanted, or the batch did not get to it.
      await rm(context.staging, { recursive: true, force: true }).catch(() => {})
    }
  }

  /**
   * Forget everything a source had staged or reported, because the source as a whole is not
   * going ahead. The files go with the staging directory.
   *
   * The identities it claimed are released too, so a later copy of the same chart in this batch
   * is not skipped as a repeat of one that will never land. Its per-chart results are dropped
   * with them: a list of what half a pack would have done reads as a report on the whole pack.
   */
  private discardStaged(source: SourceState, context: BatchContext): void {
    for (const chart of context.staged) {
      if (chart.source === source) context.seen.delete(identityId(chart.inspection))
    }
    context.staged = context.staged.filter((chart) => chart.source !== source)
    source.charts = []
  }

  /**
   * Check that a path main was handed is something an import may read, and say what it is.
   *
   * The renderer is not trusted, and neither is anything it relays: this runs on every path
   * however it arrived. A path is refused unless it is absolute, exists, is a folder or an
   * ordinary file, and is not already inside a library folder.
   */
  private async describeSource(
    source: SourceState,
    context: BatchContext
  ): Promise<{ path: string; shape: ImportShape }> {
    if (!isAbsolute(source.path) || source.path.includes('\0')) {
      throw new ImportRefused('not-a-path', 'it is not something on this computer')
    }
    let path: string
    let isDirectory: boolean
    try {
      // The dropped item itself may be a link: it is the thing the user pointed at, so where it
      // leads is what they meant. Links INSIDE it are another matter, and are never followed.
      path = await realpath(resolve(source.path))
      const info = await lstat(path)
      if (!info.isDirectory() && !info.isFile()) {
        throw new ImportRefused('unsupported', 'it is neither a folder nor a file')
      }
      isDirectory = info.isDirectory()
    } catch (err) {
      if (err instanceof ImportRefused) throw err
      throw new ImportRefused('not-found', 'it is not there any more')
    }
    if (isUnderLibrary(path, context.settings.libraryFolders)) {
      throw new ImportRefused(
        'in-library',
        'it is already inside your library folder. A library scan picks up charts that are there'
      )
    }
    if (isDirectory) return { path, shape: 'folder' }
    const shape = importShapeOf(basename(path))
    if (shape !== null) return { path, shape }
    throw new ImportRefused(
      'unsupported',
      'Encore imports a chart folder, or a .sng, .zip, .7z or .rar file, and this is none of those'
    )
  }

  private budgetFor(context: BatchContext): CopyBudget {
    return {
      bytesLeft: this.limits.maxTotalBytes,
      filesLeft: this.limits.maxEntries,
      volume: context.libraryDir,
      reserveBytes: this.limits.reserveBytes,
      freeBytes: this.deps.freeBytes
    }
  }

  private async stageSource(source: SourceState, context: BatchContext): Promise<void> {
    const { path, shape } = await this.describeSource(source, context)
    source.shape = shape
    this.progress(source, 'reading', null)
    const budget = this.budgetFor(context)
    if (shape === 'sng') {
      await this.stageFromDisk(source, { path, type: 'sng' }, context, budget)
      return
    }
    if (shape === 'folder') {
      const libraryRoots = context.settings.libraryFolders.map((f) => canonicalize(f.path))
      const charts = await findChartsNoFollow(path, {
        signal: context.signal,
        maxDirectories: this.limits.maxDirectories,
        // A dropped folder that CONTAINS the library is searched around it, not through it.
        skip: (dir) => libraryRoots.includes(dir)
      })
      if (charts.length === 0) throw noChart()
      for (const [index, chart] of charts.entries()) {
        throwIfCanceled(context.signal)
        this.progress(source, 'copying', Math.round((index / charts.length) * 100))
        await this.stageFromDisk(source, chart, context, budget)
      }
      return
    }
    await this.stageArchive(source, path, shape, context)
  }

  /**
   * Whether this chart should go any further, recording the reason when it should not.
   *
   * Asked BEFORE anything is copied when the chart is on disk already, which is what stops a
   * pack of five hundred charts the user mostly has from being copied in full to be thrown
   * away, and asked again when the chart is placed, because the library can change in between.
   */
  private admit(
    source: SourceState,
    chart: ChartInspection,
    label: string,
    context: BatchContext
  ): { admitted: boolean; secondCopy: boolean } {
    const repeated = context.seen.get(identityId(chart))
    if (repeated !== undefined) {
      this.record(
        source,
        'repeated-in-import',
        label,
        'The same chart appears earlier in this import, so this copy was left out.'
      )
      return { admitted: false, secondCopy: false }
    }
    const presence = findInLibrary(this.deps.db, chart)
    if (presence.kind === 'identical') {
      this.record(
        source,
        'already-present',
        label,
        presence.label === label
          ? 'Already in your library. The copy you have is the same chart, note for note.'
          : `Already in your library as "${presence.label}". The notes are the same, so Clone Hero would treat the two as one chart.`,
        { path: presence.path }
      )
      return { admitted: false, secondCopy: false }
    }
    if (presence.kind === 'other-version' && !source.keepBoth) {
      this.record(
        source,
        'different-version',
        label,
        'A different version of this chart is already in your library, and Encore cannot tell which of the two is newer. Yours was kept and this one was not imported.',
        { path: presence.path }
      )
      return { admitted: false, secondCopy: false }
    }
    return { admitted: true, secondCopy: presence.kind === 'other-version' }
  }

  /** Record a chart that could not be staged, or rethrow what is not about this one chart. */
  private refuseChart(source: SourceState, label: string, err: unknown): void {
    if (isCancel(err)) throw err
    if (err instanceof ImportRefused) {
      this.record(source, chartCodeFor(err), label, `Refused: ${sentence(err.message)}`)
      return
    }
    const detail = err instanceof Error ? err.message : String(err)
    this.record(source, 'failed', label, `It could not be copied (${detail}).`)
  }

  /**
   * Stage one chart that is on disk where it was dropped: inspect it there, copy it, inspect
   * the copy, and keep the copy only if it is the chart that was inspected first.
   *
   * A refusal here is this chart's alone. The rest of a pack carries on.
   */
  private async stageFromDisk(
    source: SourceState,
    chart: FoundChart,
    context: BatchContext,
    budget: CopyBudget
  ): Promise<void> {
    const arrivedAs = fallbackChartName(chart.path)
    let label = arrivedAs
    const stagedPath = join(
      context.staging,
      `c${context.nextStageId++}${chart.type === 'sng' ? '.sng' : ''}`
    )
    try {
      const before = await inspectChart(chart)
      label = chartLabel(before, arrivedAs)
      const { admitted, secondCopy } = this.admit(source, before, label, context)
      if (!admitted) return
      throwIfCanceled(context.signal)
      this.deps.beforeCopy?.(chart.path)

      let type = chart.type
      let note: string | null = null
      if (chart.type === 'folder') {
        await copyChartFolder(chart.path, stagedPath, budget, context.signal)
      } else {
        const unpacked = await this.unpackIfWanted(chart.path, before, context, budget)
        if (unpacked.path !== null) {
          context.staged.push({
            source,
            path: unpacked.path,
            type: 'folder',
            inspection: before,
            label,
            arrivedAs,
            secondCopy,
            note: null
          })
          context.seen.set(identityId(before), label)
          return
        }
        note = unpacked.note
        type = 'sng'
        await copySngFile(chart.path, stagedPath, budget)
      }
      const after = await inspectChart({ path: stagedPath, type })
      if (!sameIdentity(before, after)) {
        throw new ImportRefused(
          'changed-while-copying',
          'it changed while it was being copied, so the copy is not the chart that was checked'
        )
      }
      // The copy's inspection, not the original's: it is the one that describes what will land.
      context.staged.push({
        source,
        path: stagedPath,
        type,
        inspection: after,
        label,
        arrivedAs,
        secondCopy,
        note
      })
      context.seen.set(identityId(after), label)
    } catch (err) {
      await rm(stagedPath, { recursive: true, force: true }).catch(() => {})
      this.refuseChart(source, label, err)
    }
  }

  /**
   * Unpack a `.sng` into a staged folder when downloads are set to land as folders.
   *
   * The one conversion an import makes, in the one direction that is cheap and checkable: it
   * is the download path's own unpacking, and the result is held to both of the archive's
   * identities. If either moved the folder is thrown away and the archive lands as it came,
   * with a note saying so. The other direction, packing a folder into a `.sng`, is not
   * attempted at all: that needs `song.ini` turned into a header and decisions about which
   * files a `.sng` may hold, which is Clone Hero's packer's job and not a copy.
   *
   * Returns the staged folder, or null and possibly a note when the archive should be copied
   * as it is.
   */
  private async unpackIfWanted(
    sngPath: string,
    archive: ChartInspection,
    context: BatchContext,
    budget: CopyBudget
  ): Promise<{ path: string | null; note: string | null }> {
    if (context.settings.downloadFormat !== 'folder') return { path: null, note: null }
    const { size } = statSync(sngPath)
    if (size > this.limits.maxUnpackSngBytes) {
      return {
        path: null,
        note: 'It was left as a .sng because it is too large to unpack in one go.'
      }
    }
    // A folder weighs what its archive does, give or take a header: a `.sng` is not compressed.
    chargeBudget(budget, size, 'this chart')
    const dest = join(context.staging, `u${context.nextStageId++}`)
    try {
      await unpackSng(sngPath, dest)
      const unpacked = await inspectChart({ path: dest, type: 'folder' })
      if (!sameIdentity(archive, unpacked)) throw new Error('identity moved')
      return { path: dest, note: null }
    } catch (err) {
      if (isCancel(err)) throw err
      await rm(dest, { recursive: true, force: true }).catch(() => {})
      return {
        path: null,
        note: 'It was left as a .sng because unpacking it would not have given back the same chart.'
      }
    }
  }

  /** Check an archive's listing, and unpack it whole into `root` if nothing is wrong with it. */
  private async unpackArchive(
    source: SourceState,
    path: string,
    shape: 'zip' | '7z' | 'rar',
    root: string,
    budget: CopyBudget,
    context: BatchContext
  ): Promise<void> {
    const { signal } = context
    const limits = {
      maxEntries: this.limits.maxEntries,
      maxTotalBytes: this.limits.maxTotalBytes
    }
    const onProgress = (done: number, total: number): void =>
      this.progress(source, 'unpacking', total === 0 ? null : Math.round((done / total) * 100))
    const makeRoom = async (totalBytes: number): Promise<void> => {
      const free = (this.deps.freeBytes ?? volumeFreeBytes)(context.libraryDir)
      if (free !== undefined && totalBytes > free - this.limits.reserveBytes) {
        throw new ImportRefused(
          'no-space',
          'there is not enough free space in the library folder to unpack it'
        )
      }
      // What unpacking a `.sng` found inside the archive may still use: the same ceiling, less
      // what the archive itself is about to take.
      budget.bytesLeft -= totalBytes
      await mkdir(root)
    }
    if (shape === 'zip') {
      const listing = await readZipListing(path, limits)
      await makeRoom(listing.totalBytes)
      await extractZip(path, root, { limits, listing, signal, onProgress })
      return
    }
    const archive = await PackedArchive.open(path, {
      limits,
      signal,
      workerFile: this.deps.archiveWorker
    })
    try {
      await makeRoom(archive.listing.totalBytes)
      await archive.extract(root, onProgress)
    } finally {
      await archive.close()
    }
  }

  /**
   * Stage an archive: check its listing, unpack it whole into staging, then treat what came
   * out as a folder that was dropped, except that nothing needs copying.
   */
  private async stageArchive(
    source: SourceState,
    archivePath: string,
    shape: 'zip' | '7z' | 'rar',
    context: BatchContext
  ): Promise<void> {
    const budget = this.budgetFor(context)
    const root = join(context.staging, `x${context.nextStageId++}`)
    await this.unpackArchive(source, archivePath, shape, root, budget, context)
    const charts = await findChartsNoFollow(root, {
      signal: context.signal,
      maxDirectories: this.limits.maxDirectories
    })
    if (charts.length === 0) throw noChart()

    const archiveName = fallbackChartName(source.name.replace(/\.(?:zip|7z|rar)$/i, ''))
    for (const [index, chart] of charts.entries()) {
      throwIfCanceled(context.signal)
      this.progress(source, 'checking', Math.round((index / charts.length) * 100))
      // A chart at the archive's top level has no folder name of its own; the archive's is the
      // name it was handed over under.
      const arrivedAs = chart.path === root ? archiveName : fallbackChartName(chart.path)
      let label = arrivedAs
      try {
        const inspection = await inspectChart(chart)
        label = chartLabel(inspection, arrivedAs)
        const { admitted, secondCopy } = this.admit(source, inspection, label, context)
        if (!admitted) continue
        let staged: Pick<StagedChart, 'path' | 'type' | 'note'> = {
          path: chart.path,
          type: chart.type,
          note: null
        }
        if (chart.type === 'sng') {
          const unpacked = await this.unpackIfWanted(chart.path, inspection, context, budget)
          if (unpacked.path !== null) {
            // The archive it came out of has done its job, and is the larger half of the pair.
            await rm(chart.path, { force: true })
            staged = { path: unpacked.path, type: 'folder', note: null }
          } else staged.note = unpacked.note
        }
        context.staged.push({ source, inspection, label, arrivedAs, secondCopy, ...staged })
        context.seen.set(identityId(inspection), label)
      } catch (err) {
        this.refuseChart(source, label, err)
      }
    }
  }

  /**
   * The second half: move every staged chart into the library and index it.
   *
   * One tight loop with nothing slow in it but the parse `scanChart` does, so the library
   * watcher sees one burst of changes and debounces it into one rescan.
   */
  private async placeStaged(context: BatchContext): Promise<void> {
    const reserved = new Set((this.deps.reservedNames?.() ?? []).map((n) => n.toLowerCase()))
    const index = this.deps.index ?? scanChart
    for (const chart of context.staged) {
      const { source } = chart
      // Nothing is recorded for a chart the cancel got to first: the source's own line says
      // how many had landed, and a row per chart that did not would bury it.
      if (context.signal.aborted) break
      try {
        // Asked again: a download may have landed this very chart while the batch was staging.
        const presence = findInLibrary(this.deps.db, chart.inspection)
        if (
          presence.kind === 'identical' ||
          (presence.kind === 'other-version' && !chart.secondCopy)
        ) {
          this.record(
            source,
            'already-present',
            chart.label,
            'A copy of it arrived in your library while this import was running, so this one was left out.',
            { path: presence.path }
          )
          continue
        }
        const base = importFolderName(
          context.settings.chartFolderName,
          chart.inspection,
          chart.arrivedAs
        )
        const destination = chooseDestination(context.libraryDir, base, chart.type, reserved)
        moveIntoPlace(chart.path, destination.path)

        let indexed = true
        try {
          await index(this.deps.db, { path: destination.path, type: chart.type }, this.deps.art)
        } catch (err) {
          // The chart is in the library and was checked before it got there; only the catalog
          // row is missing. Saying the import failed would be the one untrue thing left to say.
          indexed = false
          console.error(`Indexing ${destination.path} after an import failed:`, err)
        }

        const parts: string[] = []
        let code: ImportChartCode = 'imported'
        if (chart.secondCopy) {
          code = 'imported-second-copy'
          parts.push(`Imported as "${destination.name}", beside the version you already had.`)
        } else if (destination.renamed) {
          code = 'imported-renamed'
          parts.push(
            `Imported as "${destination.name}", because a different chart already uses the name "${base}".`
          )
        } else {
          parts.push('Imported.')
        }
        if (chart.note !== null) parts.push(chart.note)
        if (!indexed) {
          parts.push('Encore could not read it back into the catalog; a library scan will.')
        }
        this.record(source, code, chart.label, parts.join(' '), {
          path: destination.path,
          problems: chart.inspection.problems
        })
      } catch (err) {
        if (err instanceof ImportRefused) {
          this.record(source, chartCodeFor(err), chart.label, `Refused: ${sentence(err.message)}`)
        } else {
          const detail = err instanceof Error ? err.message : String(err)
          this.record(
            source,
            'failed',
            chart.label,
            `It could not be moved into the library (${detail}).`
          )
        }
      }
    }
    const canceled = context.signal.aborted
    for (const source of new Set(context.staged.map((chart) => chart.source))) {
      const landed = source.charts.filter((chart) => chart.outcome === 'imported').length
      if (canceled) {
        this.settle(
          source,
          'canceled',
          landed === 0
            ? 'Canceled. Nothing from it was imported.'
            : `Canceled. ${landed === 1 ? '1 chart' : `${landed} charts`} had already been imported and ${landed === 1 ? 'is' : 'are'} in your library.`
        )
      } else {
        this.settle(source, 'done', null)
      }
    }
  }
}

const noChart = (): ImportRefused =>
  new ImportRefused(
    'no-chart',
    'no chart was found in it. A chart is a folder holding a notes.chart or notes.mid, or a .sng file'
  )
