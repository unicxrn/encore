<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import { SvelteSet } from 'svelte/reactivity'
  import { get } from 'svelte/store'
  import type { ChartIssueRow } from '../../../../main/catalog/issues'
  import type { FixBackup } from '../../../../main/issues/backup-store'
  import type { FixableCode } from '../../../../main/issues/fix'
  import { artUrl } from '../../../../shared/art'
  import { toCsv } from '../../../../shared/csv'
  import { fallbackChartName, formatBytes, stripRichText } from '../../../../shared/format'
  import {
    HEALTH_ROWS_LIMIT_MAX,
    type HealthRow,
    type HealthRowsRequest
  } from '../../../../shared/health'
  import {
    fixForRow,
    VIDEO_CONVERSION_SECONDS,
    type FixActionCode
  } from '../../../../shared/issue-fixes'
  import { explainIssue, videoConversionPurpose } from '../../../../shared/issue-labels'
  import { blankDetails } from '../../../../shared/metadata-fields'
  import {
    PLAY_HISTORY_PROMISE,
    removalMessage,
    TRASH_PROMISE
  } from '../../../../shared/chart-removal'
  import type { ChartRecord } from '../../../../shared/schemas'
  import type { OutdatedChart, UpdateOffer } from '../../../../shared/updates'
  import { takeFocus, wrapTab } from '../focus-trap'
  import {
    agoLabel,
    chartEntries,
    CODES_OF_ACTION,
    countOf,
    healthFace,
    offerLine,
    offerRoom,
    playableShare,
    repairGroups,
    sameFinding,
    updateOutcomeLine,
    updateRunLine,
    type ChartEntry,
    type RepairGroup
  } from '../health-page'
  import { ASSET_KINDS, countMissingAssets, type MissingAssets } from '../missing-assets'
  import { assetJobs } from '../stores/assets'
  import { encore } from '../stores/bridge'
  import { downloads } from '../stores/downloads'
  import { duplicates, duplicatesError, repeatedCharts } from '../stores/duplicates'
  import {
    cancelHealthCheck,
    fetchHealthRows,
    healthBreakdown,
    healthBreakdownError,
    healthCheck,
    healthError,
    healthRevision,
    healthSummary,
    initHealth,
    loadHealthBreakdown,
    loadHealthSummary,
    runHealthCheck
  } from '../stores/health'
  import {
    cancelLibraryUpdates,
    checkLibraryUpdates,
    initLibraryUpdates,
    loadOutdated,
    outdated,
    outdatedError,
    updateStatus,
    updateStatusError
  } from '../stores/library-updates'
  import Duplicates from './Duplicates.svelte'
  import Icon from './Icon.svelte'
  import type { ViewId } from './Sidebar.svelte'

  /**
   * Health: whether the library is all right, and what to do about it, without pressing anything.
   *
   * Main keeps the issue report in the catalog and checks it by itself after every library scan
   * and at launch, so this page is a reader. It holds no report. The header and the tiles draw
   * the summary, the sections draw the breakdown, and a list of findings is asked for a page at
   * a time, only while it is open. A real library reports 24,151 findings on 219 charts; the
   * page that listed them all took the whole report across the boundary to draw its first row.
   *
   * The one thing that still reads every row is the CSV export, on the press that asks for it.
   *
   * **Everything listed here has a control that deals with it.** scan-chart notes something about
   * most charts, and nearly all of it is about how the notes were charted: nothing in Encore can
   * answer that, and changing the notes would cost the chart its multiplayer. This page used to
   * list those as well, thousands to a library, and a list of faults with nothing to press is a
   * list of worries. They are still in the export, for the charter who wants them.
   */
  let {
    onNavigate,
    onFindChart,
    onEditMetadata,
    onOpenAssets
  }: {
    onNavigate: (id: ViewId) => void
    /** Search Chorus for these words. How a chart that cannot be read is replaced. */
    onFindChart: (query: string) => void
    /** Open the metadata editor on this chart. */
    onEditMetadata: (chart: ChartRecord) => void
    /** Open Asset Studio on these charts. */
    onOpenAssets: (charts: ChartRecord[]) => void
  } = $props()

  /** Findings asked for at a time. A page is one request and at most this many rows drawn. */
  const PAGE = 50

  /** Charts named individually in a confirmation before it summarises the rest. */
  const CONFIRM_CHARTS = 8

  /**
   * Which machine this is, from the preload's `process.platform`. Read once: it cannot change
   * while the process runs. Main grades every finding for this platform already; the page needs
   * it for the words, because `badVideo` is a fault on Linux and an offer everywhere else.
   */
  const platform = encore().platform

  const asMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

  /** The clock the "checked 2 min ago" lines read, moved twice a minute while the page is up. */
  let now = $state(Date.now())

  // ── the check ─────────────────────────────────────────────────────────────
  const summary = $derived($healthSummary)
  const face = $derived(healthFace(summary, $healthError))
  const share = $derived(summary === null ? null : playableShare(summary))
  const breakdown = $derived($healthBreakdown)

  /**
   * True from the press until the check's promise settles.
   *
   * `healthCheck` alone would be false for the gap between the press and main's first event,
   * which on a cold check is the walk that finds the charts, and is when a user who has changed
   * their mind reaches for Stop.
   */
  let checkAsked = $state(false)
  let checkStopping = $state(false)
  /** Left behind by a stopped check, so it says so and does not just go quiet. */
  let checkStopped = $state(false)
  let checkError = $state<string | null>(null)
  const checking = $derived(checkAsked || $healthCheck !== null)

  async function checkNow(): Promise<void> {
    if (checking || fixRunning) return
    checkAsked = true
    checkStopping = false
    checkStopped = false
    checkError = null
    try {
      await runHealthCheck()
    } catch (err) {
      // A stop arrives as a rejection too. Which of the two this is comes from the button that
      // was pressed, not from the message: the wording is main's and the intent is ours.
      if (checkStopping) checkStopped = true
      else checkError = asMessage(err)
    } finally {
      checkAsked = false
      checkStopping = false
    }
  }

  /**
   * Stop the running check, whichever kind it is and whoever started it.
   *
   * Nothing further is opened; charts already being read finish first. A stopped check stores
   * nothing, so the page goes on showing the last one that ran to the end.
   */
  async function stopCheck(): Promise<void> {
    if (!checking || checkStopping) return
    checkStopping = true
    try {
      await cancelHealthCheck()
    } catch (err) {
      // The stop itself failed, so the check is still running and the button must come back.
      checkStopping = false
      checkError = asMessage(err)
    }
  }

  // A check nobody on this page started has no promise to settle, so its stop is finished by
  // main's own event saying nothing is running.
  $effect(() => {
    if ($healthCheck !== null || checkAsked || !checkStopping) return
    checkStopping = false
    checkStopped = true
  })

  // ── sections ──────────────────────────────────────────────────────────────
  type SectionId = 'broken' | 'repairs' | 'undo' | 'duplicates' | 'outdated' | 'details' | 'assets'

  /** Every section starts closed, so a section costs nothing until somebody opens it. */
  let open = $state<Record<SectionId, boolean>>({
    broken: false,
    repairs: false,
    undo: false,
    duplicates: false,
    outdated: false,
    details: false,
    assets: false
  })

  let root = $state<HTMLElement | null>(null)

  /**
   * Open a section and bring it to the top of the page: what a tile does.
   *
   * Focus goes to the section's own heading button, so a keyboard user who pressed a tile is
   * standing on the thing it opened and not back at the top of the document.
   */
  async function jump(id: SectionId): Promise<void> {
    open[id] = true
    await tick()
    const head = root?.querySelector<HTMLElement>(`[data-section="${id}"]`)
    if (!head) return
    head.focus({ preventScroll: true })
    // jsdom has no layout and no `scrollIntoView`.
    head.closest('section')?.scrollIntoView?.({ block: 'start' })
  }

  // The first report to arrive opens the section a reader came for: what is broken, or failing
  // that what can be repaired. Once only, so a later report never reopens what was closed.
  let defaulted = false
  $effect(() => {
    if (defaulted || summary === null || summary.checkedAt === null) return
    defaulted = true
    const broken = summary.brokenCharts
    const fixableCharts = summary.fixable.charts
    untrack(() => {
      if (broken > 0) open.broken = true
      else if (fixableCharts > 0) open.repairs = true
      else if (($repeatedCharts ?? 0) > 0) open.duplicates = true
    })
  })

  // ── findings, a page at a time ────────────────────────────────────────────
  const repairs = $derived(breakdown === null ? [] : repairGroups(breakdown))

  /**
   * One list of findings: what was asked for, and what has come back so far.
   *
   * `withRows` is false for a list asked only for its two counts (`limit: 0`), which is how a
   * closed repair knows how many charts it reaches without a row crossing the boundary.
   */
  interface PageState {
    rows: HealthRow[]
    total: number | null
    charts: number | null
    withRows: boolean
    loading: boolean
    error: string | null
  }

  /**
   * `$state.raw`, replaced whole on every change. Nothing mutates a row, and a proxy around
   * five hundred of them is work with no reader.
   */
  let pages = $state.raw<Record<string, PageState>>({})
  /** Which repairs the user has opened to see their charts. They start closed: a repair is read
   * by its count and its button. */
  let listOpen = $state<Record<string, boolean>>({})
  /** The newest request per list. An older answer arriving late is dropped. */
  const pageAsked: Record<string, number> = {}

  /** The one list of broken charts, whatever is wrong with each. */
  const BROKEN = 'broken'
  const BROKEN_REQUEST: Partial<HealthRowsRequest> = { severity: 'blocking' }

  const listKey = (section: SectionId, id: string): string => `${section}:${id}`
  const isListOpen = (key: string): boolean => listOpen[key] ?? false

  function toggleList(key: string): void {
    listOpen[key] = !isListOpen(key)
  }

  interface Wanted {
    key: string
    request: Partial<HealthRowsRequest>
    rows: boolean
  }

  /** Every list the page is showing right now, with the request that fills it. */
  const wanted = $derived.by(() => {
    const list: Wanted[] = []
    if (open.broken) list.push({ key: BROKEN, request: BROKEN_REQUEST, rows: true })
    if (open.repairs) {
      for (const group of repairs) {
        const key = listKey('repairs', group.action)
        // Asked for even while closed: the heading counts charts, and that count is main's.
        list.push({ key, request: repairRequest(group), rows: isListOpen(key) })
      }
    }
    return list
  })

  /** Every finding one repair covers, and only the ones it can repair. */
  function repairRequest(group: RepairGroup): Partial<HealthRowsRequest> {
    return { codes: [...CODES_OF_ACTION[group.action]], fixable: true }
  }

  function setPage(key: string, page: PageState): void {
    pages = { ...pages, [key]: page }
  }

  /**
   * Ask for one stretch of a list. `offset` 0 replaces what is there; anything else appends.
   *
   * The rows on screen stay until the answer lands, so a list that is re-read after a repair
   * does not blink empty in between.
   */
  async function loadPage(
    key: string,
    request: Partial<HealthRowsRequest>,
    limit: number,
    offset = 0
  ): Promise<void> {
    const asked = (pageAsked[key] = (pageAsked[key] ?? 0) + 1)
    const before = pages[key]
    setPage(key, {
      rows: before?.rows ?? [],
      total: before?.total ?? null,
      charts: before?.charts ?? null,
      withRows: limit > 0,
      loading: true,
      error: null
    })
    try {
      const answer = await fetchHealthRows({ ...request, offset, limit })
      if (pageAsked[key] !== asked) return
      setPage(key, {
        rows: offset === 0 ? answer.rows : [...(pages[key]?.rows ?? []), ...answer.rows],
        total: answer.total,
        charts: answer.charts,
        withRows: limit > 0,
        loading: false,
        error: null
      })
    } catch (err) {
      if (pageAsked[key] !== asked) return
      const have = pages[key]
      setPage(key, {
        rows: have?.rows ?? [],
        total: have?.total ?? null,
        charts: have?.charts ?? null,
        withRows: limit > 0,
        loading: false,
        error: asMessage(err)
      })
    }
  }

  // A list that has just come on screen is asked for once. `pages` is read untracked: this
  // runs when what is wanted changes, and never because an answer landed.
  $effect(() => {
    const list = wanted
    untrack(() => {
      for (const want of list) {
        const have = pages[want.key]
        if (have === undefined || (want.rows && !have.withRows)) {
          void loadPage(want.key, want.request, want.rows ? PAGE : 0)
        }
      }
    })
  })

  /**
   * Read every list on screen again, to the length it had.
   *
   * What a repair, an undo or a finished check costs the page: one request per open list, and
   * nothing for the closed ones, which are forgotten and asked for fresh when they next open.
   * The library is not read again; main stored what the repair found when it re-read its chart.
   */
  function reloadPages(): void {
    const live = new Map(wanted.map((want) => [want.key, want]))
    pages = Object.fromEntries(Object.entries(pages).filter(([key]) => live.has(key)))
    for (const [key, want] of live) {
      const shown = pages[key]?.rows.length ?? 0
      const extent = Math.min(Math.max(PAGE, shown), HEALTH_ROWS_LIMIT_MAX)
      void loadPage(key, want.request, want.rows ? extent : 0)
    }
  }

  let seenRevision = get(healthRevision)
  $effect(() => {
    const revision = $healthRevision
    if (revision === seenRevision) return
    seenRevision = revision
    untrack(() => {
      reloadPages()
      // A check follows every library scan, so this is also when the catalog has moved.
      void loadDetailsCount()
      if (open.details) void loadDetails(Math.max(PAGE, detailRows.length), 0)
    })
  })

  function showMore(key: string, request: Partial<HealthRowsRequest>): void {
    const have = pages[key]
    if (have === undefined || have.loading) return
    void loadPage(key, request, PAGE, have.rows.length)
  }

  /** Covers that failed to load, so a row falls back to its placeholder once and stays there. */
  const artFailed = new SvelteSet<string>()

  function entryName(entry: { chartPath: string; chart: HealthRow['chart'] }): string {
    return stripRichText(entry.chart?.name) || fallbackChartName(entry.chartPath)
  }

  function entryBy(chart: { artist: string | null; charter: string | null } | null): string {
    if (chart === null) return ''
    return [stripRichText(chart.artist), stripRichText(chart.charter)].filter(Boolean).join(' · ')
  }

  /**
   * scan-chart's own sentence for a finding, when it says more than the heading it sits under.
   *
   * Most of them do: they name the file, the instrument or the timestamp. The few that only
   * restate what the code means are dropped, because the list is already headed by that.
   */
  function detailOf(row: HealthRow): string | null {
    const { meaning } = explainIssue(row.code, row.description, platform)
    const said = row.description.trim()
    return said === '' || said === meaning.trim() ? null : said
  }

  /** Why the last press on a row's own control failed, or gathering a repair's rows did. */
  let actionError = $state<string | null>(null)

  async function reveal(path: string): Promise<void> {
    actionError = null
    try {
      await encore().chartReveal(path)
    } catch (err) {
      actionError = asMessage(err)
    }
  }

  // ── broken charts: replace or remove ──────────────────────────────────────
  /** What is wrong with one chart, each kind once, in the words a person reads. */
  function faultsOf(entry: ChartEntry): { code: string; label: string; meaning: string }[] {
    const faults: { code: string; label: string; meaning: string }[] = []
    for (const row of entry.rows) {
      if (faults.some((fault) => fault.code === row.code)) continue
      const { label, meaning } = explainIssue(row.code, row.description, platform)
      faults.push({ code: row.code, label, meaning })
    }
    return faults
  }

  /** The words to search Chorus with: the title and artist, or whatever the path gives. */
  function searchFor(entry: ChartEntry): string {
    return [entryName(entry), stripRichText(entry.chart?.artist ?? null)].filter(Boolean).join(' ')
  }

  /** The chart whose removal is being confirmed, by path, and the one being removed. */
  let askingRemove = $state<string | null>(null)
  let removing = $state<string | null>(null)
  let removed = $state<string | null>(null)

  /**
   * Move one broken chart to the Trash, after it has been confirmed by name.
   *
   * The list is not touched here. Main forgets the chart's findings and says the report changed,
   * and `healthRevision` moving is what re-reads the page, as it is after a repair.
   */
  async function removeBroken(entry: ChartEntry): Promise<void> {
    if (removing !== null) return
    askingRemove = null
    removing = entry.chartPath
    actionError = null
    try {
      const { outcome } = await encore().chartRemove(entry.chartPath)
      removed = removalMessage(outcome, entryName(entry))
    } catch (err) {
      actionError = `${entryName(entry)} was not removed and is still on disk. ${asMessage(err)}`
    } finally {
      removing = null
    }
  }

  /**
   * Open Asset Studio on a chart whose cover cannot be read.
   *
   * Asset Studio takes catalog rows and a finding carries only a path, so the row is looked up by
   * the chart's own title and then matched on the path.
   */
  async function replaceArt(entry: ChartEntry): Promise<void> {
    actionError = null
    try {
      const found = await encore().catalogQuery({ search: entry.chart?.name ?? '', limit: 500 })
      const chart = found.find((row) => row.path === entry.chartPath)
      if (chart === undefined) throw new Error('This chart is not in the catalog. Scan and retry.')
      onOpenAssets([chart])
    } catch (err) {
      actionError = asMessage(err)
    }
  }

  // ── repairs ───────────────────────────────────────────────────────────────
  /**
   * Which codes have an action and whether their tools are present, from main.
   *
   * Null until `issues:fixable` has answered, and null again if it fails. While it is null no
   * fix control is drawn anywhere: Encore offers a repair only once it has confirmed it can
   * perform one.
   */
  let fixable = $state<FixableCode[] | null>(null)
  const availability = $derived(new Map((fixable ?? []).map((entry) => [entry.code, entry])))

  /** Whether a fix can run right now. False while `issues:fixable` has not answered. */
  function fixReady(action: FixActionCode): boolean {
    return availability.get(action)?.available === true
  }

  /** Why a fix cannot run, in main's own words, or null. */
  function fixBlockedReason(action: FixActionCode): string | null {
    const entry = availability.get(action)
    if (entry === undefined || entry.available) return null
    return entry.reason ?? 'Encore cannot run this fix right now.'
  }

  async function loadFixable(): Promise<void> {
    try {
      fixable = await encore().issuesFixable()
    } catch {
      // Left null, which draws no fix controls at all. Better than offering repairs whose
      // availability is unknown.
      fixable = null
    }
  }

  /** The rows of an entry Encore can repair right now. */
  function repairable(entry: ChartEntry): HealthRow[] {
    return entry.rows.filter(
      (row) => row.fixable !== null && fixReady(row.fixable) && fixForRow(row) !== null
    )
  }

  /**
   * The run in flight: the row being fixed now, how far through the batch it is, what failed.
   *
   * One row at a time, deliberately. Main takes a per-chart write lock and a video conversion
   * saturates the CPU for a minute; two at once would be slower overall and would make the
   * progress line meaningless.
   */
  let fixActive = $state.raw<HealthRow | null>(null)
  let fixDone = $state(0)
  let fixTotal = $state(0)
  let fixCanceling = $state(false)
  let fixFailures = $state<{ chartPath: string; message: string }[]>([])
  /** The line left behind after a run finishes, so a batch that is over still says what it did. */
  let fixSummary = $state<string | null>(null)
  let ffmpegError = $state<string | null>(null)
  /**
   * True for the whole run, not just while a chart is in flight. Derived from `fixActive` it
   * would flicker false between two charts of a batch and let a second run start in the gap.
   */
  let fixRunning = $state(false)

  /**
   * The active chart's progress, and only while it is running. `assetJobs` keeps terminal
   * entries, so a second fix on a chart fixed once would otherwise open on the last run's 100%.
   */
  const fixJob = $derived(
    fixActive === null ? undefined : $assetJobs.get(`fix:${fixActive.chartPath}`)
  )
  const fixPhase = $derived(fixJob?.status === 'running' ? fixJob.phase : 'starting')
  const fixPercent = $derived(fixJob?.status === 'running' ? fixJob.percent : null)

  const ffmpegJob = $derived($assetJobs.get('sidecar:ffmpeg'))
  const ffmpegInstalling = $derived(ffmpegJob?.status === 'running')

  /** The plan awaiting confirmation. Null when no dialog is open. */
  interface FixPlan {
    rows: HealthRow[]
    title: string
  }
  let confirming = $state.raw<FixPlan | null>(null)
  let confirmButton = $state<HTMLButtonElement | null>(null)
  let confirmCard = $state<HTMLElement | null>(null)
  /** The repair whose rows are being gathered for a confirmation, so its button can say so. */
  let gathering = $state<FixActionCode | null>(null)

  // Focus lands on the confirm button when the dialog opens and goes back to the button that
  // opened it when it closes: `confirmButton` is bound inside the `{#if}`, so it is null again
  // the moment the dialog goes, and the effect's cleanup is the restore.
  $effect(() => {
    const el = confirmButton
    if (!el) return undefined
    return takeFocus(el)
  })

  /**
   * Run a plan, one row at a time, and report honestly about all of it.
   *
   * A failure does not abandon the rest: with 39 covers queued, one chart whose art has been
   * deleted since the check should cost that chart, not the other 38. A cancel does stop
   * everything, because that is what the user asked for.
   *
   * Nothing here touches the lists on screen. Main stores what each repair found and says the
   * report changed; `healthRevision` moving is what re-reads the open lists.
   */
  async function runFixes(plan: FixPlan): Promise<void> {
    if (fixRunning) return
    fixRunning = true
    fixFailures = []
    fixSummary = null
    fixCanceling = false
    fixTotal = plan.rows.length
    fixDone = 0
    const fixedCharts: string[] = []
    // What each chart repaired in this run reported afterwards. A queued row missing from its
    // chart's fresh findings was cleared by an earlier repair: fixing one `invalidIni` row also
    // clears the `multipleIniFiles` row beside it, and trying the second would fail on a chart
    // that had just been repaired.
    const after: Record<string, ChartIssueRow[]> = {}

    for (const queued of plan.rows) {
      if (fixCanceling) break
      const fresh = after[queued.chartPath]
      if (fresh !== undefined && !fresh.some((row) => sameFinding(row, queued))) {
        fixDone += 1
        continue
      }
      fixActive = queued
      try {
        // The four fields a finding is, built fresh: the rest of a row is this page's business.
        after[queued.chartPath] = await encore().issuesFix({
          chartPath: queued.chartPath,
          kind: queued.kind,
          code: queued.code,
          description: queued.description
        })
        if (!fixedCharts.includes(queued.chartPath)) fixedCharts.push(queued.chartPath)
      } catch (err) {
        // A cancel arrives as a rejection too. It is not a failure; the user pressed the button.
        if (!fixCanceling) {
          fixFailures = [...fixFailures, { chartPath: queued.chartPath, message: asMessage(err) }]
        }
      } finally {
        fixActive = null
        fixDone += 1
      }
    }

    const fixedLabel = `Fixed ${countOf(fixedCharts.length, 'chart')}`
    const failedLabel = fixFailures.length > 0 ? `, ${fixFailures.length} failed` : ''
    fixSummary = fixCanceling ? `Stopped. ${fixedLabel}${failedLabel}` : fixedLabel + failedLabel
    fixCanceling = false
    fixRunning = false
    fixTotal = 0
    fixDone = 0
    // After the run, not during it: the undo list is what the user reaches for when they look
    // at the result, and redrawing it after every chart would move buttons under a cursor.
    await loadBackups()
  }

  /**
   * Stop the run: abort the chart being converted, and abandon what is queued behind it. Only
   * the video conversion can be interrupted mid-flight; for the others this is "stop after this
   * one", which is what the button says.
   */
  async function cancelFixes(): Promise<void> {
    if (!fixRunning) return
    fixCanceling = true
    const active = fixActive
    if (active !== null) {
      try {
        await encore().issuesFixCancel(active.chartPath)
      } catch (err) {
        fixFailures = [...fixFailures, { chartPath: active.chartPath, message: asMessage(err) }]
      }
    }
  }

  /**
   * What to call a plan. One chart can carry two different repairs, and naming the plan after
   * whichever came first would head the dialog with half of what it is about to do.
   */
  function planTitle(rows: HealthRow[]): string {
    const titles = [...new Set(rows.map((row) => fixForRow(row)?.title).filter(Boolean))]
    return titles.length === 1 ? (titles[0] ?? '') : `${rows.length} fixes`
  }

  /** Confirm the repairable rows of one chart: one row, or every row of the entry. */
  function confirmEntry(entry: ChartEntry): void {
    const rows = repairable(entry)
    if (rows.length === 0) return
    confirming = { rows, title: planTitle(rows) }
  }

  /**
   * Confirm every finding one repair covers, across the whole report.
   *
   * The rows are gathered here, on the press, five hundred at a time: a repair's own findings
   * are a few hundred on a real library, and they are the queue the run works through, so they
   * have to be in hand before the confirmation can say how many charts it is about.
   */
  async function confirmGroup(group: RepairGroup): Promise<void> {
    if (gathering !== null || fixRunning) return
    gathering = group.action
    actionError = null
    try {
      const rows: HealthRow[] = []
      for (;;) {
        const part = await fetchHealthRows({
          ...repairRequest(group),
          offset: rows.length,
          limit: HEALTH_ROWS_LIMIT_MAX
        })
        rows.push(...part.rows)
        if (part.rows.length === 0 || rows.length >= part.total) break
      }
      const covered = rows.filter((row) => row.fixable === group.action && fixForRow(row) !== null)
      if (covered.length > 0) confirming = { rows: covered, title: group.title }
    } catch (err) {
      actionError = asMessage(err)
    } finally {
      gathering = null
    }
  }

  function startConfirmed(): void {
    const plan = confirming
    confirming = null
    if (plan !== null) void runFixes(plan)
  }

  /**
   * Whether the plan on screen only converts things that are not broken here. `every`, not
   * `some`: a plan that also repairs a bad cover is a repair, and should say so.
   */
  const confirmIsConversion = $derived(
    confirming !== null &&
      confirming.rows.length > 0 &&
      confirming.rows.every((row) => row.severity === 'portability')
  )

  /** The distinct charts a plan touches, in order, for the confirmation's list. */
  const confirmCharts = $derived.by(() => {
    if (confirming === null) return []
    const charts: { chartPath: string; sentences: string[] }[] = []
    for (const row of confirming.rows) {
      const sentence = fixForRow(row)?.describe
      if (sentence === undefined) continue
      let chart = charts.find((c) => c.chartPath === row.chartPath)
      if (chart === undefined) {
        chart = { chartPath: row.chartPath, sentences: [] }
        charts.push(chart)
      }
      // Two rows of one chart often carry the same sentence; the list says what will happen
      // and does not repeat itself.
      if (!chart.sentences.includes(sentence)) chart.sentences.push(sentence)
    }
    return charts
  })

  /**
   * How long the user is committing to, when that is worth saying. Only conversion is slow
   * enough, and it is counted per video and not per chart in the plan.
   */
  const confirmDuration = $derived.by(() => {
    const videos = (confirming?.rows ?? []).filter((row) => row.fixable === 'badVideo').length
    if (videos === 0) return null
    const { min, max } = VIDEO_CONVERSION_SECONDS
    if (videos === 1) return `Converting takes about ${min} to ${max} seconds.`
    const low = Math.round((min * videos) / 60)
    const high = Math.round((max * videos) / 60)
    return (
      `Converting takes about ${min} to ${max} seconds per chart, so this run will take roughly ` +
      `${low === high ? `${low}` : `${low} to ${high}`} minute${high === 1 ? '' : 's'}. ` +
      `You can stop it at any time.`
    )
  })

  /** What converting is for, when it is not a repair. Null on Linux, where it is one. */
  const conversionPurpose = $derived(videoConversionPurpose(platform))

  /**
   * Install ffmpeg from the row that needs it. Main invalidates its cached lookup as part of
   * the install, so asking `issues:fixable` again is enough to make the buttons appear.
   */
  async function installFfmpeg(): Promise<void> {
    ffmpegError = null
    try {
      await encore().sidecarInstall('ffmpeg')
    } catch (err) {
      ffmpegError = asMessage(err)
    }
    await loadFixable()
  }

  // ── undo ──────────────────────────────────────────────────────────────────
  /**
   * The repairs that can still be taken back, newest first. Here because this is where the
   * repair happened. Empty is the normal state and draws no section at all.
   */
  let backups = $state.raw<FixBackup[]>([])
  let undoingId = $state<string | null>(null)
  /** Why an undo was refused, against the entry that refused. */
  let undoErrors = $state.raw<Record<string, string>>({})
  /** How many are listed before the rest are summarised. Six conversions is one plan's worth. */
  const UNDO_VISIBLE = 6
  let showAllBackups = $state(false)
  const visibleBackups = $derived(showAllBackups ? backups : backups.slice(0, UNDO_VISIBLE))

  /** Which of the restore's phases the running undo is in, from main's own events, or null. */
  const undoJob = $derived(undoingId === null ? undefined : $assetJobs.get(`undo:${undoingId}`))
  const undoPhase = $derived(undoJob?.status === 'running' ? undoJob.phase : null)

  async function loadBackups(): Promise<void> {
    try {
      backups = (await encore().backupsList()).backups
    } catch {
      // Left as it was. The repairs themselves are unaffected and the entries are still on disk.
    }
  }

  /**
   * Put one repair back.
   *
   * Main refuses when the chart has changed since the repair, and that refusal is a sentence
   * the user needs to read, not a failure to retry. It is shown against the entry and the entry
   * stays. The lists are re-read the way they are after a repair: main stores what the restore
   * found and `healthRevision` moves.
   */
  async function undoBackup(backup: FixBackup): Promise<void> {
    if (undoingId !== null || fixRunning) return
    undoingId = backup.id
    undoErrors = Object.fromEntries(Object.entries(undoErrors).filter(([id]) => id !== backup.id))
    try {
      await encore().backupsRestore(backup.id)
    } catch (err) {
      undoErrors = { ...undoErrors, [backup.id]: asMessage(err) }
    } finally {
      undoingId = null
      await loadBackups()
    }
  }

  // ── outdated charts ───────────────────────────────────────────────────────
  const status = $derived($updateStatus)
  /** True from the press until the check's promise settles, for the reason `checkAsked` is. */
  let updateAsked = $state(false)
  let updateStopping = $state(false)
  const updateRunning = $derived(updateAsked || (status !== null && status.running !== null))

  async function checkUpdates(): Promise<void> {
    if (updateRunning) return
    updateAsked = true
    updateStopping = false
    try {
      await checkLibraryUpdates()
    } finally {
      updateAsked = false
      updateStopping = false
    }
  }

  async function stopUpdates(): Promise<void> {
    if (!updateRunning || updateStopping) return
    updateStopping = true
    try {
      await cancelLibraryUpdates()
    } catch {
      updateStopping = false
    }
  }

  $effect(() => {
    if (status !== null && status.running === null && !updateAsked) updateStopping = false
  })

  // The list is read when its section first opens and kept in step by the store from then on.
  $effect(() => {
    if (!open.outdated) return
    untrack(() => {
      if ($outdated === null) void loadOutdated()
    })
  })

  /** Offers queued from this page, by md5, until the downloads store reports them itself. */
  let queued = $state.raw<string[]>([])
  /** Why queueing an offer failed, against the offer. */
  let queueErrors = $state.raw<Record<string, string>>({})

  /**
   * Queue one offer through the download path every other download takes.
   *
   * Only an offer with room for it. The download path refuses a destination that exists, so
   * queueing one that is taken would be a download that fails a moment later with "already in
   * your library"; the offer's own line says what is in the way. Nothing is removed or written
   * over by this, here or in main: the copy the user has stays where it is.
   */
  async function queueUpdate(offer: UpdateOffer): Promise<void> {
    if (offerRoom(offer) !== 'free') return
    const md5 = offer.download.md5
    queueErrors = Object.fromEntries(Object.entries(queueErrors).filter(([key]) => key !== md5))
    try {
      await encore().downloadAdd(offer.download)
      if (!queued.includes(md5)) queued = [...queued, md5]
    } catch (err) {
      queueErrors = { ...queueErrors, [md5]: asMessage(err) }
    }
  }

  /** Where a queued offer has got to, or null when it is not in the queue. */
  function downloadLine(offer: UpdateOffer): string | null {
    const job = $downloads.find((item) => item.md5 === offer.download.md5)
    if (job !== undefined) {
      if (job.status === 'queued') return 'Queued'
      if (job.status === 'running') {
        return job.percent === null ? 'Downloading' : `Downloading ${job.percent}%`
      }
      if (job.status === 'done') return 'Downloaded'
      if (job.status === 'error') return `Failed: ${job.message ?? 'the download did not finish'}`
      return null
    }
    return queued.includes(offer.download.md5) ? 'Queued' : null
  }

  function offerFacts(offer: UpdateOffer): string {
    const facts = [`${offer.remote.noteCount.toLocaleString()} notes`]
    if (offer.remote.modifiedTime) facts.push(`modified ${offer.remote.modifiedTime.slice(0, 10)}`)
    if (offer.remote.hasVideoBackground) facts.push('video')
    return facts.join(' · ')
  }

  const outdatedName = (chart: OutdatedChart): string =>
    stripRichText(chart.name) || fallbackChartName(chart.path)

  // ── missing assets ────────────────────────────────────────────────────────
  let missing = $state.raw<MissingAssets | null>(null)
  let missingError = $state<string | null>(null)

  async function loadMissing(): Promise<void> {
    try {
      missing = await countMissingAssets()
      missingError = null
    } catch (err) {
      missingError = asMessage(err)
    }
  }

  // ── missing details ───────────────────────────────────────────────────────
  /**
   * Charts with a blank title, artist, album, genre, year or charter.
   *
   * Read off the catalog and not off the report, because the editor needs the catalog's row and
   * writes the catalog when it saves: the count is right the moment an edit is.
   */
  let detailsCount = $state<number | null>(null)
  let detailsError = $state<string | null>(null)
  let detailRows = $state.raw<ChartRecord[]>([])
  let detailsLoading = $state(false)

  async function loadDetailsCount(): Promise<void> {
    try {
      const count: unknown = await encore().catalogCount({ missingDetails: true })
      if (typeof count !== 'number') throw new Error('Missing details: invalid answer')
      detailsCount = count
      detailsError = null
    } catch (err) {
      detailsError = asMessage(err)
    }
  }

  async function loadDetails(limit: number, offset: number): Promise<void> {
    if (detailsLoading) return
    detailsLoading = true
    try {
      const page = await encore().catalogQuery({ missingDetails: true, limit, offset })
      detailRows = offset === 0 ? page : [...detailRows, ...page]
      detailsError = null
    } catch (err) {
      detailsError = asMessage(err)
    } finally {
      detailsLoading = false
    }
  }

  $effect(() => {
    if (!open.details) return
    untrack(() => {
      if (detailRows.length === 0) void loadDetails(PAGE, 0)
    })
  })

  // ── CSV export ────────────────────────────────────────────────────────────
  type CsvState =
    | { status: 'saved'; path: string; rowCount: number }
    | { status: 'canceled' }
    | { status: 'error'; message: string }
    | null
  let csvState = $state<CsvState>(null)
  let exporting = $state(false)

  /**
   * Export the whole report, and read it across the boundary on this press and no other.
   *
   * Both the raw code and its label go out, so the file stays greppable while still being
   * readable by someone who has never seen scan-chart.
   */
  async function exportCsv(): Promise<void> {
    if (exporting) return
    exporting = true
    csvState = null
    try {
      const report = await encore().issuesLast()
      if (report === null) throw new Error('No check has finished yet.')
      const csvRows: string[][] = [
        ['chartPath', 'category', 'kind', 'code', 'label', 'meaning', 'description', 'severity']
      ]
      for (const row of report) {
        const { label, meaning, group, severity } = explainIssue(
          row.code,
          row.description,
          platform
        )
        csvRows.push([
          row.chartPath,
          group,
          row.kind,
          row.code,
          label,
          meaning,
          row.description,
          severity
        ])
      }
      const path = await encore().saveTextFile({
        defaultName: 'encore-issues.csv',
        content: toCsv(csvRows)
      })
      csvState =
        path === null ? { status: 'canceled' } : { status: 'saved', path, rowCount: report.length }
    } catch (err) {
      csvState = { status: 'error', message: asMessage(err) }
    } finally {
      exporting = false
    }
  }

  // ── tiles ─────────────────────────────────────────────────────────────────
  /** A check has finished, so a count read off the summary is a count and not a blank. */
  const checked = $derived(summary !== null && summary.checkedAt !== null)
  const brokenCount = $derived(checked && summary ? summary.brokenCharts : null)
  const repairCount = $derived(checked && summary ? summary.fixable.charts : null)
  const outdatedCount = $derived(status === null ? null : status.outdated)
  /** Asked about at least once. Until then "0 outdated" would be a claim nobody has checked. */
  const updatesAsked = $derived(
    status !== null && (status.checked > 0 || status.lastRunAt !== null)
  )
  const duplicateReport = $derived($duplicates)
  const hasDuplicates = $derived(
    duplicateReport !== null &&
      (duplicateReport.identical.length > 0 ||
        duplicateReport.versions.length > 0 ||
        duplicateReport.alternates.length > 0)
  )

  onMount(() => {
    const stopHealth = initHealth()
    const stopUpdateStatus = initLibraryUpdates()
    void loadHealthBreakdown()
    // Asked once, before any row is drawn: availability is a property of the machine.
    void loadFixable()
    // Backups outlive the session, so a repair made yesterday is still undoable today.
    void loadBackups()
    void loadMissing()
    void loadDetailsCount()
    const clock = setInterval(() => (now = Date.now()), 30_000)
    return () => {
      stopHealth()
      stopUpdateStatus()
      clearInterval(clock)
    }
  })
</script>

<div class="health" bind:this={root}>
  <div class="inner">
    <!-- ── header ──────────────────────────────────────────────────────────── -->
    <header class="head">
      {@render ring()}
      <div class="titles">
        <h1>Library health</h1>
        <p class="sub" role="status">
          {#if face === 'reading'}
            Reading…
          {:else if face === 'failed'}
            Could not be read: {$healthError}
          {:else if summary !== null && summary.checkedAt === null}
            {checking ? 'First check running' : 'Not checked yet. A check starts by itself.'}
          {:else if summary !== null && summary.checkedAt !== null}
            <span>{countOf(summary.chartsChecked, 'chart')}</span>
            <span class="sep" aria-hidden="true">·</span>
            <span
              title={`${new Date(summary.checkedAt).toLocaleString()}. Checked again after every library scan.`}
            >
              checked {agoLabel(summary.checkedAt, now)}
            </span>
          {/if}
        </p>
      </div>
      <div class="head-tools">
        {#if face === 'failed'}
          <button class="btn" onclick={() => void loadHealthSummary()}>Try again</button>
        {:else if checking}
          <button class="btn" disabled={checkStopping} onclick={() => void stopCheck()}>
            {checkStopping ? 'Stopping…' : 'Stop'}
          </button>
        {:else}
          <!-- Blocked during a run of repairs: a full check replaces the report the queue is
               working through. -->
          <button class="btn" disabled={fixRunning} onclick={() => void checkNow()}>
            Check now
          </button>
        {/if}
      </div>
    </header>

    <!-- ── what is happening right now ───────────────────────────────────────
         Every line here is transient, so it costs no height at rest. -->
    {#if checking}
      {@const run = $healthCheck}
      <div class="live" data-live="check">
        <div class="live-line">
          <span class="live-what">
            {run === null || run.kind === 'full'
              ? 'Checking every chart'
              : 'Checking changed charts'}
          </span>
          {#if run !== null && run.total > 0}
            <span class="live-n mono">
              {run.done.toLocaleString()} of {run.total.toLocaleString()}
            </span>
          {/if}
        </div>
        <div class="track" aria-hidden="true">
          <div
            class="fill"
            class:idle={run === null || run.total === 0}
            style:width={run !== null && run.total > 0
              ? `${Math.round((run.done / run.total) * 100)}%`
              : '100%'}
          ></div>
        </div>
      </div>
    {/if}
    {#if checkStopped}
      <p class="note" role="status">
        Check stopped.{checked ? ' Showing the last one that finished.' : ''}
      </p>
    {/if}
    {#if checkError}
      <p class="note bad" role="alert">Check failed: {checkError}</p>
    {/if}

    {#if fixRunning}
      <div class="live" data-live="fix">
        <div class="live-line">
          <span class="live-what">
            Fixing {Math.min(fixDone + 1, fixTotal)} of {fixTotal}
          </span>
          <span class="live-n mono">
            {fixPhase}{fixPercent != null ? ` · ${fixPercent}%` : ''}
          </span>
          <button class="btn" disabled={fixCanceling} onclick={() => void cancelFixes()}>
            {fixCanceling ? 'Stopping…' : 'Stop'}
          </button>
        </div>
        <p class="live-path mono">{fixActive?.chartPath}</p>
        <!-- A real bar only when ffmpeg reports real progress. The other fixes are milliseconds
             of file writing, and a bar crawling through an imagined percentage would be
             inventing information. -->
        {#if fixPercent != null}
          <div class="track" aria-hidden="true">
            <div class="fill" style:width={`${fixPercent}%`}></div>
          </div>
        {/if}
      </div>
    {/if}
    {#if fixSummary}
      <p class="note" role="status">{fixSummary}</p>
    {/if}
    {#each fixFailures.slice(0, 5) as failure (failure.chartPath + failure.message)}
      <p class="note bad">Failed {failure.chartPath}: {failure.message}</p>
    {/each}
    {#if fixFailures.length > 5}
      <p class="note bad">and {fixFailures.length - 5} more failed</p>
    {/if}
    {#if ffmpegError}
      <p class="note bad" role="alert">ffmpeg: {ffmpegError}</p>
    {/if}
    {#if actionError}
      <p class="note bad" role="alert">{actionError}</p>
    {/if}
    {#if removed}
      <p class="note" role="status">{removed}</p>
    {/if}

    <!-- ── tiles ─────────────────────────────────────────────────────────────
         One for each section below, and the way into it. -->
    <div class="tiles">
      {@render tile(
        'broken',
        'Broken',
        brokenCount,
        'danger',
        brokenCount === null
          ? 'Not checked yet'
          : brokenCount === 0
            ? 'Every chart can be read'
            : 'Replace or remove these'
      )}
      {@render tile(
        'repairs',
        'Repairable',
        repairCount,
        'warning',
        repairCount === null
          ? 'Not checked yet'
          : repairCount === 0
            ? 'Nothing to repair'
            : 'One press, and undoable'
      )}
      {@render tile(
        'duplicates',
        'Duplicates',
        $repeatedCharts,
        'warning',
        $repeatedCharts === null
          ? $duplicatesError === null
            ? 'Reading'
            : 'Could not be read'
          : $repeatedCharts > 0
            ? 'Installed more than once'
            : hasDuplicates
              ? "Only other charters' versions"
              : 'Nothing installed twice',
        hasDuplicates
      )}
      {@render tile(
        'outdated',
        'Outdated',
        updatesAsked ? outdatedCount : null,
        'accent',
        status === null
          ? $updateStatusError === null
            ? 'Reading'
            : 'Could not be read'
          : !updatesAsked
            ? 'Chorus not asked yet'
            : status.outdated === 0
              ? 'No other version on Chorus'
              : 'Chorus has other notes',
        true
      )}
      {@render tile(
        'details',
        'Missing details',
        detailsCount,
        'accent',
        detailsCount === null
          ? detailsError === null
            ? 'Reading'
            : 'Could not be read'
          : detailsCount === 0
            ? 'Every chart is filled in'
            : 'Blank album, year or charter'
      )}
      {@render tile(
        'assets',
        'Missing assets',
        missing === null ? null : missing.any,
        'accent',
        missing === null
          ? missingError === null
            ? 'Reading'
            : 'Could not be read'
          : missing.any === 0
            ? 'Every chart is complete'
            : 'Art, video, background, lyrics'
      )}
    </div>

    <!-- ── the page under the tiles ──────────────────────────────────────────── -->
    {#if face === 'never' || face === 'reading'}
      <div class="panel" data-face={face}>
        <h2 class="panel-title">
          {#if face === 'reading'}
            Reading the last check
          {:else if checking}
            Checking your library for the first time
          {:else}
            The first check has not run yet
          {/if}
        </h2>
        {#if face === 'never'}
          <p class="panel-say">
            {checking
              ? 'The counts fill in when it finishes.'
              : 'One starts by itself once the library has been scanned.'}
          </p>
        {/if}
      </div>
    {:else if face === 'empty'}
      <div class="panel" data-face="empty">
        <h2 class="panel-title">No charts to check</h2>
        <p class="panel-say">The library folders hold no charts yet.</p>
        <button class="btn" onclick={() => onNavigate('library')}>Open Library</button>
      </div>
    {:else if face === 'clean' && summary !== null}
      <div class="panel clear" data-face={face}>
        <span class="clear-mark" aria-hidden="true"><Icon name="check" size={22} /></span>
        <div class="clear-text">
          <h2 class="panel-title">Nothing is broken</h2>
          <p class="panel-say">
            All {countOf(summary.chartsChecked, 'chart')} can be read, and none needs a repair.
          </p>
        </div>
      </div>
    {/if}

    {#if $healthBreakdownError !== null && checked}
      <p class="note bad" role="alert">
        The findings could not be read: {$healthBreakdownError}
        <button class="btn" onclick={() => void loadHealthBreakdown()}>Try again</button>
      </p>
    {/if}

    <div class="sections">
      <!-- ── broken ─────────────────────────────────────────────────────────── -->
      {#if checked && summary !== null && summary.brokenCharts > 0}
        <section class="sec" class:open={open.broken}>
          {@render sectionHead(
            'broken',
            'Broken charts',
            'danger',
            countOf(summary.brokenCharts, 'chart')
          )}
          {#if open.broken}
            <div class="sec-body" id="health-broken">
              {@render pageRows(BROKEN, pages[BROKEN], BROKEN_REQUEST, true)}
            </div>
          {/if}
        </section>
      {/if}

      <!-- ── repairable ──────────────────────────────────────────────────────
           Counted across every severity. Two of the four repairs sit on codes that are charting
           notes, so a list of repairs drawn from the broken charts alone would be silent about
           most of what Encore can do. -->
      {#if checked && summary !== null && summary.fixable.findings > 0}
        <section class="sec" class:open={open.repairs}>
          {@render sectionHead(
            'repairs',
            'Repairable charts',
            'warning',
            countOf(summary.fixable.charts, 'chart')
          )}
          {#if open.repairs}
            <div class="sec-body" id="health-repairs">
              {#each repairs as group (group.action)}
                {@render repairBlock(group)}
              {/each}
              {#if breakdown === null}
                <p class="quiet-line">Reading…</p>
              {/if}
            </div>
          {/if}
        </section>
      {/if}

      <!-- ── undo ──────────────────────────────────────────────────────────── -->
      {#if backups.length > 0}
        <section class="sec" class:open={open.undo}>
          {@render sectionHead(
            'undo',
            'Fixes you can undo',
            'quiet',
            countOf(backups.length, 'fix', 'fixes')
          )}
          {#if open.undo}
            <div class="sec-body" id="health-undo">
              <ul class="rows">
                {#each visibleBackups as backup (backup.id)}
                  <li class="row">
                    <div class="who" title={backup.chartPath}>
                      <span class="name">{fallbackChartName(backup.chartPath)}</span>
                      <span class="by">{backup.describe}</span>
                    </div>
                    <span class="figure mono">{formatBytes(backup.sizeBytes)}</span>
                    <div class="acts">
                      <button
                        class="btn"
                        disabled={undoingId !== null || fixRunning}
                        aria-label={`Undo: ${backup.describe} in ${backup.chartPath}`}
                        onclick={() => void undoBackup(backup)}
                      >
                        {#if undoingId !== backup.id}
                          Undo
                        {:else}
                          {undoPhase ?? 'Undoing'}…
                        {/if}
                      </button>
                    </div>
                    {#if undoErrors[backup.id]}
                      <!-- The refusal is the feature: "this chart has changed since the repair"
                           is Encore declining to overwrite something the user did after it. -->
                      <p class="row-note bad">{undoErrors[backup.id]}</p>
                    {/if}
                  </li>
                {/each}
              </ul>
              {#if backups.length > UNDO_VISIBLE}
                <button class="btn ghost more" onclick={() => (showAllBackups = !showAllBackups)}>
                  {showAllBackups ? 'Show fewer' : `Show all ${backups.length}`}
                </button>
              {/if}
            </div>
          {/if}
        </section>
      {/if}

      <!-- ── duplicates ──────────────────────────────────────────────────────
           The Duplicates view itself, mounted here while the section is open. It reads the
           launch-wide report, so opening this asks main nothing. -->
      {#if hasDuplicates && duplicateReport !== null}
        <section class="sec" class:open={open.duplicates}>
          {@render sectionHead(
            'duplicates',
            'Duplicates',
            'warning',
            [
              duplicateReport.identical.length > 0
                ? `${duplicateReport.identical.length} installed twice`
                : null,
              duplicateReport.versions.length > 0
                ? `${duplicateReport.versions.length} at two versions`
                : null,
              duplicateReport.alternates.length > 0
                ? `${duplicateReport.alternates.length} by two charters`
                : null
            ]
              .filter(Boolean)
              .join(' · ')
          )}
          {#if open.duplicates}
            <div class="sec-body" id="health-duplicates">
              <Duplicates embedded />
            </div>
          {/if}
        </section>
      {/if}

      <!-- ── outdated ───────────────────────────────────────────────────────── -->
      <section class="sec" class:open={open.outdated}>
        {@render sectionHead(
          'outdated',
          'Outdated charts',
          'accent',
          status === null ? '' : !updatesAsked ? 'not asked yet' : countOf(status.outdated, 'chart')
        )}
        {#if open.outdated}
          <div class="sec-body" id="health-outdated">
            <div class="bar">
              <p class="bar-say" role="status">
                {#if status === null}
                  {$updateStatusError === null
                    ? 'Reading…'
                    : `Could not be read: ${$updateStatusError}`}
                {:else if updateRunning}
                  {updateRunLine(status) ?? 'Starting'}
                {:else}
                  {#if status.lastRunAt !== null}
                    <span>Asked {agoLabel(status.lastRunAt, now)}</span>
                    <span class="sep" aria-hidden="true">·</span>
                  {/if}
                  <span
                    title="Charts with hashed notes, a charter and a title. The others cannot be matched on Chorus."
                  >
                    {status.checked.toLocaleString()} of {countOf(status.checkable, 'chart')} answered
                  </span>
                {/if}
              </p>
              {#if status !== null}
                {#if updateRunning}
                  <button class="btn" disabled={updateStopping} onclick={() => void stopUpdates()}>
                    {updateStopping ? 'Stopping…' : 'Stop'}
                  </button>
                {:else}
                  <button class="btn" onclick={() => void checkUpdates()}>Check now</button>
                {/if}
              {/if}
            </div>
            {#if status !== null && updateOutcomeLine(status) !== null}
              <p class="quiet-line" data-outcome={status.lastOutcome ?? 'never'}>
                {updateOutcomeLine(status)}
              </p>
            {/if}
            {#if status !== null && $updateStatusError !== null}
              <p class="quiet-line bad">{$updateStatusError}</p>
            {/if}

            {#if $outdatedError !== null}
              <p class="quiet-line bad">The list could not be read: {$outdatedError}</p>
            {:else if $outdated === null}
              <p class="quiet-line">Reading…</p>
            {:else if $outdated.length === 0}
              {#if updatesAsked}
                <p class="quiet-line">No chart here has a different version on Chorus.</p>
              {/if}
            {:else}
              <!-- The whole promise, once, above the offers it covers. -->
              <p
                class="quiet-line"
                title="Chorus no longer serves these notes and serves others by the same charter under the same title. It cannot say which is newer."
              >
                An update is a second copy, saved beside the one you have. Nothing is replaced or
                removed.
              </p>
              <ul class="rows">
                {#each $outdated as chart (chart.path)}
                  <li class="row tall">
                    {@render thumb(chart.albumArtMd5)}
                    <div class="who" title={chart.path}>
                      <span class="name">{outdatedName(chart)}</span>
                      <span class="by">{entryBy(chart)}</span>
                    </div>
                    <div class="offers">
                      {#if chart.offers.length > 1}
                        <p class="offer-note">
                          Chorus holds {chart.offers.length} versions and does not say which the charter
                          means.
                        </p>
                      {/if}
                      {#each chart.offers as offer (offer.download.md5)}
                        {@const room = offerRoom(offer)}
                        {@const progress = downloadLine(offer)}
                        <div class="offer" data-room={room}>
                          <div class="offer-text">
                            <span class="offer-facts mono">{offerFacts(offer)}</span>
                            <span class="offer-line">{offerLine(offer)}</span>
                            {#if queueErrors[offer.download.md5]}
                              <span class="offer-line bad">{queueErrors[offer.download.md5]}</span>
                            {/if}
                          </div>
                          <div class="acts">
                            {#if progress !== null}
                              <span class="figure" role="status">{progress}</span>
                            {:else if room === 'free'}
                              <button
                                class="btn"
                                aria-label={`Update ${outdatedName(chart)}: download the version with ${offerFacts(offer)}`}
                                onclick={() => void queueUpdate(offer)}
                              >
                                Update
                              </button>
                            {:else if room !== 'nowhere'}
                              <button
                                class="btn ghost"
                                aria-label={`Show in folder: ${chart.path}`}
                                onclick={() => void reveal(chart.path)}
                              >
                                Show in folder
                              </button>
                              <button class="btn ghost" onclick={() => void loadOutdated()}>
                                Look again
                              </button>
                            {/if}
                          </div>
                        </div>
                      {/each}
                    </div>
                  </li>
                {/each}
              </ul>
            {/if}
          </div>
        {/if}
      </section>

      <!-- ── missing details ─────────────────────────────────────────────────── -->
      {#if detailsCount !== null && detailsCount > 0}
        <section class="sec" class:open={open.details}>
          {@render sectionHead(
            'details',
            'Missing details',
            'accent',
            countOf(detailsCount, 'chart')
          )}
          {#if open.details}
            <div class="sec-body" id="health-details">
              {#if detailsError !== null}
                <p class="quiet-line bad">
                  Could not be read: {detailsError}
                  <button class="btn" onclick={() => void loadDetails(PAGE, 0)}>Try again</button>
                </p>
              {:else if detailRows.length === 0}
                <p class="quiet-line">Reading…</p>
              {/if}
              <ul class="rows">
                {#each detailRows as chart (chart.path)}
                  <li class="row">
                    {@render thumb(chart.albumArtMd5)}
                    <div class="who" title={chart.path}>
                      <span class="name">{entryName({ chartPath: chart.path, chart })}</span>
                      <span class="by">{entryBy(chart)}</span>
                    </div>
                    <div class="what">
                      <span class="detail">No {blankDetails(chart).join(', ').toLowerCase()}</span>
                    </div>
                    <div class="acts">
                      <button
                        class="btn"
                        aria-label={`Edit details: ${chart.path}`}
                        onclick={() => onEditMetadata(chart)}
                      >
                        Edit details
                      </button>
                    </div>
                  </li>
                {/each}
              </ul>
              {#if detailRows.length > 0 && detailRows.length < detailsCount}
                <div class="more">
                  <button
                    class="btn ghost"
                    disabled={detailsLoading}
                    onclick={() => void loadDetails(PAGE, detailRows.length)}
                  >
                    {detailsLoading
                      ? 'Reading…'
                      : `Show ${Math.min(PAGE, detailsCount - detailRows.length)} more`}
                  </button>
                </div>
              {/if}
            </div>
          {/if}
        </section>
      {/if}

      <!-- ── missing assets ──────────────────────────────────────────────────── -->
      {#if missing !== null && missing.any > 0}
        <section class="sec" class:open={open.assets}>
          {@render sectionHead('assets', 'Missing assets', 'accent', countOf(missing.any, 'chart'))}
          {#if open.assets}
            <div class="sec-body" id="health-assets">
              <div class="bar">
                <ul class="kinds">
                  {#each ASSET_KINDS as asset (asset.kind)}
                    <li>
                      <span class="kind-n mono">{missing.byKind[asset.kind].toLocaleString()}</span>
                      <span class="kind-name">without {asset.label.toLowerCase()}</span>
                    </li>
                  {/each}
                </ul>
                <button class="btn" onclick={() => onNavigate('assets')}>Open Asset Studio</button>
              </div>
            </div>
          {/if}
        </section>
      {/if}
    </div>

    {#if checked}
      <div class="foot">
        <button class="btn ghost" disabled={exporting} onclick={() => void exportCsv()}>
          {exporting ? 'Exporting…' : 'Export the full scan report as CSV'}
        </button>
        {#if csvState}
          <span class="foot-say mono" role="status">
            {#if csvState.status === 'saved'}
              Saved {csvState.rowCount.toLocaleString()} rows to {csvState.path}
            {:else if csvState.status === 'canceled'}
              Canceled
            {:else}
              Error: {csvState.message}
            {/if}
          </span>
        {/if}
      </div>
    {/if}
  </div>

  <!-- ── confirmation ────────────────────────────────────────────────────────
       Every one of these writes to or deletes from a file in the user's library, so each names
       the chart and the exact file before it happens. -->
  {#if confirming !== null}
    <div class="modal">
      <!-- A button, not a div: it dismisses on a click anywhere outside the card, and a button
           needs no a11y-ignore for having a click handler. Tab never lands on it, because the
           card keeps Tab inside itself. -->
      <button class="backdrop" aria-label="Cancel this fix" onclick={() => (confirming = null)}
      ></button>
      <!-- tabindex="-1": a click on the card's own text would otherwise send focus to body,
           from where the next Tab walks into the view behind. -->
      <div
        class="c-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="fix-confirm-title"
        tabindex="-1"
        bind:this={confirmCard}
        onkeydown={(event) => {
          if (confirmCard) wrapTab(event, confirmCard)
        }}
      >
        <h2 class="c-title" id="fix-confirm-title">
          {confirmIsConversion ? 'Convert' : 'Fix'}
          {countOf(confirmCharts.length, 'chart')}?
        </h2>
        <p class="c-what">{confirming.title}</p>
        <ul class="c-list">
          {#each confirmCharts.slice(0, CONFIRM_CHARTS) as entry (entry.chartPath)}
            <li>
              <span class="c-path mono">{entry.chartPath}</span>
              {#each entry.sentences as sentence, i (i)}
                <span class="c-sentence">{sentence}</span>
              {/each}
            </li>
          {/each}
        </ul>
        {#if confirmCharts.length > CONFIRM_CHARTS}
          <p class="c-more">
            and {countOf(confirmCharts.length - CONFIRM_CHARTS, 'more chart')}, the same fix on each
          </p>
        {/if}
        {#if confirmDuration !== null}
          <p class="c-duration">{confirmDuration}</p>
        {/if}
        <p class="c-safety">
          The chart file is not touched. Afterwards Encore re-reads each chart and checks that the
          ID Clone Hero matches charts by has not changed, so a fix cannot quietly cost you
          multiplayer. Every fix can be undone from this page.
        </p>
        <div class="c-actions">
          <button class="btn" onclick={() => (confirming = null)}>Cancel</button>
          <button class="btn primary" bind:this={confirmButton} onclick={startConfirmed}>
            {confirmIsConversion ? 'Convert' : 'Fix'}
            {countOf(confirmCharts.length, 'chart')}
          </button>
        </div>
      </div>
    </div>
  {/if}
</div>

<!-- The share of the library with nothing broken in it. Empty until a check has finished: an
     arc drawn before that would be a score for a library nobody has looked at. -->
{#snippet ring()}
  {@const r = 30}
  {@const around = 2 * Math.PI * r}
  <svg
    class="ring"
    class:sound={share === 100}
    class:unknown={share === null}
    viewBox="0 0 72 72"
    width="72"
    height="72"
    role="img"
    aria-label={share === null
      ? 'Library health not known yet'
      : `${share} percent of charts have nothing broken`}
  >
    <circle class="ring-track" cx="36" cy="36" {r} />
    {#if share !== null}
      <circle
        class="ring-arc"
        cx="36"
        cy="36"
        {r}
        stroke-dasharray={around}
        stroke-dashoffset={around * (1 - share / 100)}
        transform="rotate(-90 36 36)"
      />
      <text class="ring-n" x="36" y="36" text-anchor="middle" dominant-baseline="central"
        >{share}</text
      >
    {/if}
  </svg>
{/snippet}

{#snippet chevron(isOpen: boolean)}
  <svg
    class="chev"
    class:turned={isOpen}
    viewBox="0 0 24 24"
    width="14"
    height="14"
    fill="none"
    stroke="currentColor"
    stroke-width="1.75"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="m9 6 6 6-6 6" />
  </svg>
{/snippet}

<!-- One tile: a count, what it counts, and the way to the section that lists it. `null` is "not
     known", and is drawn as no figure at all: a zero there would be a claim. `always` keeps a
     tile pressable at zero, for the section that has something to say even then. -->
{#snippet tile(
  id: SectionId,
  name: string,
  count: number | null,
  tone: 'danger' | 'warning' | 'accent' | 'quiet',
  caption: string,
  always = false
)}
  {@const live = always || (count !== null && count > 0)}
  <button
    class="tile"
    data-tile={id}
    data-tone={count === null ? 'unknown' : count === 0 ? 'none' : tone}
    disabled={!live}
    aria-label={`${name}: ${count === null ? caption : count.toLocaleString()}${live ? '. Show' : ''}`}
    onclick={() => void jump(id)}
  >
    <span class="tile-top">
      <span class="dot" aria-hidden="true"></span>
      <span class="tile-name">{name}</span>
      <span class="tile-n mono">{count === null ? '' : count.toLocaleString()}</span>
    </span>
    <span class="tile-say">{caption}</span>
  </button>
{/snippet}

{#snippet sectionHead(id: SectionId, title: string, tone: string, figure: string)}
  <h2 class="sec-h">
    <button
      class="sec-head"
      data-section={id}
      data-tone={tone}
      aria-expanded={open[id]}
      aria-controls={`health-${id}`}
      onclick={() => (open[id] = !open[id])}
    >
      {@render chevron(open[id])}
      <span class="dot" aria-hidden="true"></span>
      <span class="sec-title">{title}</span>
      <span class="figure">{figure}</span>
    </button>
  </h2>
{/snippet}

{#snippet thumb(md5: string | null)}
  {@const src = md5 !== null && !artFailed.has(md5) ? artUrl(md5) : null}
  <span class="thumb" aria-hidden="true">
    {#if src !== null}
      <img {src} alt="" loading="lazy" onerror={() => md5 !== null && artFailed.add(md5)} />
    {/if}
  </span>
{/snippet}

<!-- One repair: what it does, how much it reaches, and the button that does all of it. -->
{#snippet repairBlock(group: RepairGroup)}
  {@const key = listKey('repairs', group.action)}
  {@const shown = isListOpen(key)}
  {@const page = pages[key]}
  {@const blocked = fixBlockedReason(group.action)}
  {@const verb = group.conversion ? 'Convert' : 'Fix'}
  <div class="list" class:open={shown}>
    <div class="list-line">
      <button class="list-head" aria-expanded={shown} onclick={() => toggleList(key)}>
        {@render chevron(shown)}
        <span class="list-name">{group.title}</span>
        {#if group.conversion}
          <!-- Not a fault on this machine. The whole reason is one hover away, and the word
               that matters is on screen. -->
          <span class="tag" title={conversionPurpose ?? undefined}>Not broken here</span>
        {/if}
        <span class="figure">
          {page !== undefined && page.charts !== null
            ? `${countOf(page.charts, 'chart')} · `
            : ''}{countOf(group.findings, 'fix', 'fixes')}
        </span>
      </button>
      <!-- Only once main has said the repair can run. Quiet, with the accent in its ink: four
           filled buttons in a column would be the loudest thing on a page that is mostly fine. -->
      {#if fixable !== null && blocked === null && fixReady(group.action)}
        <button
          class="btn act"
          disabled={fixRunning || gathering !== null}
          aria-label={`${verb} all: ${group.title}`}
          onclick={() => void confirmGroup(group)}
        >
          {gathering === group.action
            ? 'Gathering…'
            : `${verb} all${page !== undefined && page.charts !== null ? ` ${page.charts.toLocaleString()}` : ''}`}
        </button>
      {/if}
    </div>
    {#if blocked !== null}
      {@render blockedLine(blocked, group.action)}
    {/if}
    {#if shown}
      {@render pageRows(key, page, repairRequest(group))}
    {/if}
  </div>
{/snippet}

<!-- The reason a repair cannot run, then the answer to it, on the spot. -->
{#snippet blockedLine(reason: string, action: FixActionCode | null)}
  <p class="row-note">
    {reason}
    {#if action === 'badVideo'}
      <button class="btn" disabled={ffmpegInstalling} onclick={() => void installFfmpeg()}>
        {#if !ffmpegInstalling}
          Install ffmpeg
        {:else if ffmpegJob?.percent != null}
          Installing… {ffmpegJob.percent}%
        {:else}
          Installing…
        {/if}
      </button>
    {/if}
  </p>
{/snippet}

{#snippet pageRows(
  key: string,
  page: PageState | undefined,
  request: Partial<HealthRowsRequest>,
  broken = false
)}
  {#if page === undefined || (page.loading && page.rows.length === 0)}
    <p class="quiet-line">Reading…</p>
  {:else}
    {#if page.error !== null}
      <p class="quiet-line bad">
        Could not be read: {page.error}
        <button class="btn" onclick={() => void loadPage(key, request, PAGE)}>Try again</button>
      </p>
    {/if}
    <ul class="rows" aria-busy={page.loading}>
      <!-- Keyed by position: a chart can hold the same finding twice, byte for byte, and a
           duplicate key is a runtime error that blanks the list. -->
      {#each chartEntries(page.rows) as entry, i (i)}
        {#if broken}
          {@render brokenRow(entry)}
        {:else}
          {@render repairRow(entry)}
        {/if}
      {/each}
    </ul>
    {#if page.total !== null && page.rows.length < page.total}
      <div class="more">
        <button class="btn ghost" disabled={page.loading} onclick={() => showMore(key, request)}>
          {page.loading ? 'Reading…' : `Show ${Math.min(PAGE, page.total - page.rows.length)} more`}
        </button>
        <span class="figure">
          {page.rows.length.toLocaleString()} of {countOf(page.total, 'finding')}
        </span>
      </div>
    {/if}
  {/if}
{/snippet}

{#snippet folderButton(path: string)}
  <button
    class="btn ghost icon"
    aria-label={`Show in folder: ${path}`}
    title="Show in folder"
    onclick={() => void reveal(path)}
  >
    <Icon name="folder" size={14} />
  </button>
{/snippet}

<!-- One broken chart: what is wrong with it once, and the ways out of it. -->
{#snippet brokenRow(entry: ChartEntry)}
  {@const faults = faultsOf(entry)}
  <li class="row">
    {@render thumb(entry.chart?.albumArtMd5 ?? null)}
    <div class="who" title={entry.chartPath}>
      <span class="name">{entryName(entry)}</span>
      <span class="by">{entryBy(entry.chart) || entry.chartPath}</span>
    </div>
    <div class="what">
      {#each faults as fault (fault.code)}
        <span class="detail" title={fault.meaning}>{fault.label}</span>
      {/each}
    </div>
    <div class="acts pair">
      <!-- An unreadable cover is the one fault here that leaves the chart itself fine, so it is
           answered with a new cover and not with a new chart. -->
      {#if faults.every((fault) => fault.code === 'badAlbumArt')}
        <button
          class="btn"
          aria-label={`Replace art: ${entry.chartPath}`}
          onclick={() => void replaceArt(entry)}
        >
          Replace art
        </button>
      {:else}
        <button
          class="btn"
          aria-label={`Find on Chorus: ${entry.chartPath}`}
          onclick={() => onFindChart(searchFor(entry))}
        >
          Find on Chorus
        </button>
        <button
          class="btn"
          aria-label={`Remove: ${entry.chartPath}`}
          disabled={removing !== null}
          onclick={() => (askingRemove = askingRemove === entry.chartPath ? null : entry.chartPath)}
        >
          {removing === entry.chartPath ? 'Removing…' : 'Remove'}
        </button>
      {/if}
      {@render folderButton(entry.chartPath)}
    </div>
    {#if askingRemove === entry.chartPath}
      <div class="ask">
        <p>Remove {entryName(entry)}? {TRASH_PROMISE} {PLAY_HISTORY_PROMISE}</p>
        <button class="btn" onclick={() => void removeBroken(entry)}>Move to Trash</button>
        <button class="btn ghost" onclick={() => (askingRemove = null)}>Keep it</button>
      </div>
    {/if}
  </li>
{/snippet}

<!-- One chart under one repair: what the repair will do to it, and the button that does it. -->
{#snippet repairRow(entry: ChartEntry)}
  {@const first = entry.rows[0]}
  {@const fixes = repairable(entry)}
  {@const details = entry.rows.map(detailOf).filter((said) => said !== null)}
  {@const verb = first.severity === 'portability' ? 'Convert' : 'Fix'}
  <li class="row">
    {@render thumb(entry.chart?.albumArtMd5 ?? null)}
    <div class="who" title={entry.chartPath}>
      <span class="name">{entryName(entry)}</span>
      <span class="by">{entryBy(entry.chart) || entry.chartPath}</span>
    </div>
    <div class="what">
      {#if details.length > 0}
        <span class="detail" title={details.join('\n')}>
          {details[0]}{details.length > 1 ? ` And ${details.length - 1} more.` : ''}
        </span>
      {/if}
    </div>
    <div class="acts">
      {#if fixes.length > 0}
        <button
          class="btn"
          disabled={fixRunning}
          title={fixForRow(fixes[0])?.describe}
          aria-label={`${verb} ${explainIssue(first.code, first.description, platform).label} in ${entry.chartPath}`}
          onclick={() => confirmEntry(entry)}
        >
          {verb}{fixes.length > 1 ? ` ${fixes.length}` : ''}
        </button>
      {/if}
      {@render folderButton(entry.chartPath)}
    </div>
  </li>
{/snippet}

<svelte:window
  onkeydown={(event) => {
    if (event.key === 'Escape' && confirming !== null) confirming = null
  }}
/>

<style>
  /* ── the frame ────────────────────────────────────────────────────────────
     One scroller for the whole page. The column is capped and centred: at a 1920px window the
     view is 1660px across, and three tiles stretched over that are three rules with a number
     at each end. */
  .health {
    height: 100%;
    min-height: 0;
    overflow-y: auto;
  }
  .inner {
    display: flex;
    flex-direction: column;
    gap: 12px;
    max-width: 1320px;
    margin: 0 auto;
    padding: 22px 24px 28px;
    /* The tiles ask how wide this column is, not how wide the window is: the chart panel takes
       374px out of the view at the same window width. */
    container-type: inline-size;
  }
  .mono {
    font-family: var(--font-mono);
  }

  /* ── header ─────────────────────────────────────────────────────────────── */
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px 16px;
    margin-bottom: 6px;
  }
  .titles {
    flex: 1 1 240px;
    min-width: 0;
  }
  h1 {
    margin: 0 0 3px;
    font-size: var(--fs-heading);
    font-weight: 700;
    letter-spacing: var(--ls-tight);
    line-height: var(--lh-display);
    color: var(--text-1);
  }
  .sub {
    display: flex;
    flex-wrap: wrap;
    gap: 0 7px;
    margin: 0;
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-2);
  }
  .sep {
    color: var(--text-3);
  }
  .head-tools {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-left: auto;
  }

  .ring {
    flex: none;
    display: block;
  }
  .ring-track,
  .ring-arc {
    fill: none;
    stroke-width: 6;
  }
  .ring-track {
    stroke: var(--ground-5);
  }
  .ring-arc {
    stroke: var(--warning);
    stroke-linecap: round;
    transition: stroke-dashoffset var(--t-med) var(--ease);
  }
  .ring.sound .ring-arc {
    stroke: var(--success);
  }
  .ring-n {
    fill: var(--text-1);
    font-family: var(--font-mono);
    font-size: var(--fs-heading);
    font-weight: 500;
  }

  /* One button shape for the page: 28px, quiet by default, on the ground a control takes. */
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    flex: none;
    height: 28px;
    padding: 0 11px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-2);
    background: var(--ground-4);
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    font-weight: 600;
    line-height: var(--lh-flat);
    white-space: nowrap;
    cursor: pointer;
    transition:
      background var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease),
      color var(--t-fast) var(--ease);
  }
  .btn:hover:not(:disabled) {
    background: var(--ground-5);
    border-color: var(--border-hover);
  }
  .btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
  /* --accent-grad and not --accent: white text clears AA along the whole gradient. */
  .btn.primary {
    background: var(--accent-grad);
    border-color: transparent;
    color: var(--on-accent);
  }
  .btn.primary:hover:not(:disabled) {
    background: var(--accent-grad);
    border-color: transparent;
    filter: brightness(1.12);
  }
  .btn.act {
    color: var(--accent-text);
  }
  .btn.ghost {
    background: transparent;
    border-color: transparent;
    color: var(--text-2);
  }
  .btn.ghost:hover:not(:disabled) {
    color: var(--text-1);
  }
  .btn.icon {
    width: 28px;
    padding: 0;
  }

  /* ── what is happening right now ────────────────────────────────────────── */
  .live {
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: 10px 14px 11px;
    background: var(--ground-3);
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
  }
  .live-line {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .live-what {
    font-size: var(--fs-secondary);
    font-weight: 600;
    color: var(--text-1);
    white-space: nowrap;
  }
  .live-n {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-caption);
    color: var(--text-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .live-path {
    margin: 0;
    font-size: var(--fs-caption);
    color: var(--text-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .track {
    height: 4px;
    border-radius: 2px;
    background: var(--ground-5);
    overflow: hidden;
  }
  .fill {
    height: 100%;
    border-radius: 2px;
    background: var(--accent);
    transition: width var(--t-fast) var(--ease);
  }
  /* No fraction to show yet: the bar is there and says nothing about how far along it is. */
  .fill.idle {
    opacity: 0.35;
  }
  .note {
    margin: 0;
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-2);
    overflow-wrap: anywhere;
  }
  .bad {
    color: var(--danger);
  }
  .note .btn {
    margin-left: 8px;
  }

  /* ── tiles ────────────────────────────────────────────────────────────────
     Two rows of three. `minmax(0, 1fr)` is the half that stops a long word widening a track past
     its share. Under 560px, which is the column the chart panel leaves at a 1121px window, three
     across is 145px a tile and they go two across, then one under 380px. */
  .tiles {
    display: grid;
    gap: 12px;
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  @container (max-width: 560px) {
    .tiles {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
  }
  @container (max-width: 380px) {
    .tiles {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .tile {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
    padding: 14px 16px 13px;
    text-align: left;
    font-family: var(--font-ui);
    color: var(--text-1);
    background: var(--ground-3);
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
    cursor: pointer;
    transition:
      background var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .tile:hover:not(:disabled) {
    background: var(--ground-4);
    border-color: var(--border-2);
  }
  /* Only the three that lead are lifted, which is half of what makes them lead. */
  /* Nothing to open, which is not the same as switched off: it keeps its full ink. */
  .tile:disabled {
    cursor: default;
  }
  .tile-top {
    display: flex;
    align-items: center;
    gap: 9px;
    min-width: 0;
  }
  .tile-name {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-body);
    font-weight: 600;
    line-height: var(--lh-tight);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tile-n {
    flex: none;
    font-size: var(--fs-heading);
    line-height: var(--lh-display);
    font-weight: 500;
  }
  .tile-say {
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-2);
  }

  /* The dot says what kind of thing a count is, and at zero it says there is none of it. */
  .dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--text-3);
  }
  [data-tone='danger'] .dot {
    background: var(--danger);
  }
  [data-tone='warning'] .dot {
    background: var(--warning);
  }
  [data-tone='accent'] .dot {
    background: var(--accent-hi);
  }
  [data-tone='none'] .dot {
    background: var(--success);
  }
  [data-tone='unknown'] .dot {
    background: transparent;
    border: 1px solid var(--text-3);
  }

  /* ── the one panel a page without findings draws ────────────────────────── */
  .panel {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    padding: 20px 22px;
    background: var(--ground-2);
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
  }
  .panel-title {
    margin: 0;
    font-size: var(--fs-emphasis);
    font-weight: 600;
    line-height: var(--lh-tight);
    color: var(--text-1);
  }
  .panel-say {
    margin: 0;
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-2);
  }
  .panel .btn {
    margin-top: 6px;
  }
  .panel.clear {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    gap: 14px 18px;
  }
  .clear-mark {
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    color: var(--success);
    background: color-mix(in srgb, var(--success) 14%, transparent);
  }
  .clear-text {
    flex: 1 1 260px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  /* ── sections ───────────────────────────────────────────────────────────── */
  .sections {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .sec {
    background: var(--ground-2);
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
    /* A jump lands the heading under the page's own padding and not against the window edge. */
    scroll-margin-top: 12px;
  }
  .sec.open {
    background: var(--ground-3);
  }
  .sec-h {
    margin: 0;
  }
  .sec-head,
  .list-head {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    min-width: 0;
    text-align: left;
    font-family: var(--font-ui);
    color: var(--text-1);
    background: transparent;
    border: 0;
    cursor: pointer;
  }
  .sec-head {
    padding: 12px 16px;
    border-radius: var(--radius);
  }
  .sec-head:hover .sec-title,
  .list-head:hover .list-name {
    color: var(--accent-text);
  }
  .sec-title {
    font-size: var(--fs-body);
    font-weight: 600;
    line-height: var(--lh-tight);
    white-space: nowrap;
  }
  /* A count is never the thing that gives way: the name beside it wraps instead. */
  .figure {
    flex: none;
    margin-left: auto;
    font-size: var(--fs-secondary);
    line-height: var(--lh-tight);
    color: var(--text-3);
    text-align: right;
    white-space: nowrap;
  }
  .chev {
    flex: none;
    color: var(--text-3);
    transition: transform var(--t-fast) var(--ease);
  }
  .chev.turned {
    transform: rotate(90deg);
  }
  .sec-body {
    padding: 0 16px 14px;
  }

  .list {
    border-bottom: 1px solid var(--row-rule);
  }
  .list:last-child {
    border-bottom: 0;
  }
  .list-line {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .list-line .list-head {
    flex: 1;
  }
  .list-head {
    padding: 9px 0;
  }
  /* Wraps and is never cut: it is the one phrase saying what the list is. */
  .list-name {
    font-size: var(--fs-body);
    font-weight: 500;
    line-height: var(--lh-tight);
    min-width: 0;
  }
  .tag {
    flex: none;
    padding: 2px 7px;
    border-radius: 999px;
    border: 1px solid var(--border-2);
    font-size: var(--fs-caption);
    line-height: var(--lh-tight);
    color: var(--text-2);
  }

  /* ── rows ───────────────────────────────────────────────────────────────── */
  .rows {
    display: flex;
    flex-direction: column;
    margin: 0 0 6px;
    padding: 0;
    list-style: none;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
    padding: 7px 8px;
    border-radius: var(--radius-sm);
  }
  .row:hover {
    background: var(--ground-4);
  }
  .row.tall {
    align-items: flex-start;
  }
  /* Cover and placeholder share the box, so a row's height does not depend on whether there
     was art to show. */
  .thumb {
    flex: none;
    width: 36px;
    height: 36px;
    border-radius: var(--radius-sm);
    background: var(--ground-5);
    overflow: hidden;
  }
  .thumb img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .who {
    flex: 1 1 200px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .name {
    font-size: var(--fs-body);
    font-weight: 600;
    line-height: var(--lh-tight);
    color: var(--text-1);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .by {
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .what {
    flex: 2 1 260px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .detail {
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-2);
    overflow-wrap: anywhere;
  }
  /* A floor on the width, so a row with a Fix button and a row without one start their text
     at the same place. Measured at 641px and 658px before it. */
  .acts {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    min-width: 92px;
    margin-left: auto;
  }
  /* The width of the two buttons and the folder, so a row with one button starts its columns
     where the rows with two do. */
  .acts.pair {
    min-width: 230px;
  }
  .offer .acts {
    min-width: 0;
  }
  .row-note {
    flex-basis: 100%;
    margin: 0 0 6px;
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-2);
    overflow-wrap: anywhere;
  }
  .row-note.bad {
    color: var(--danger);
  }
  .row-note .btn {
    margin-left: 8px;
  }
  .ask {
    flex-basis: 100%;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 11px 13px;
    border: 1px solid var(--border-2);
    border-radius: var(--radius-sm);
    background: var(--ground-4);
  }
  .ask p {
    flex-basis: 100%;
    margin: 0;
    max-width: 78ch;
    font-size: var(--fs-secondary);
    line-height: var(--lh-prose);
    color: var(--text-2);
  }
  .quiet-line {
    margin: 0;
    padding: 6px 0;
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-3);
    overflow-wrap: anywhere;
  }
  .quiet-line.bad {
    color: var(--danger);
  }
  .quiet-line .btn {
    margin-left: 8px;
  }
  .more {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 0 8px;
  }
  .btn.more {
    margin: 2px 0 0;
  }

  /* A status and the control for it on one line, wrapping when the column is narrow. */
  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 14px;
    padding: 2px 0 6px;
  }
  .bar-say {
    flex: 1 1 240px;
    display: flex;
    flex-wrap: wrap;
    gap: 0 7px;
    margin: 0;
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-2);
  }

  .offers {
    flex: 3 1 360px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .offer-note {
    margin: 0;
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-3);
  }
  .offer {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 6px 12px;
  }
  .offer-text {
    flex: 1 1 260px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .offer-facts {
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-2);
  }
  .offer-line {
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-2);
    overflow-wrap: anywhere;
  }
  .offer-line.bad {
    color: var(--danger);
  }
  .offer .figure {
    margin-left: 0;
    color: var(--text-2);
  }

  .kinds {
    flex: 1 1 320px;
    display: flex;
    flex-wrap: wrap;
    gap: 6px 22px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .kinds li {
    display: flex;
    align-items: baseline;
    gap: 7px;
  }
  .kind-n {
    font-size: var(--fs-emphasis);
    color: var(--text-1);
  }
  .kind-name {
    font-size: var(--fs-secondary);
    color: var(--text-2);
  }

  .foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
    margin-top: 2px;
  }
  .foot-say {
    min-width: 0;
    font-size: var(--fs-caption);
    color: var(--text-3);
    overflow-wrap: anywhere;
  }

  /* ── the confirmation ───────────────────────────────────────────────────── */
  .modal {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal);
    display: grid;
    place-items: center;
    padding: 24px;
  }
  .backdrop {
    position: absolute;
    inset: 0;
    border: 0;
    background: var(--scrim);
    cursor: default;
  }
  .c-card {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 10px;
    width: min(560px, 100%);
    max-height: 100%;
    overflow-y: auto;
    padding: 20px 22px 18px;
    background: var(--ground-4);
    border: 1px solid var(--border-2);
    border-radius: var(--radius-lg);
    box-shadow: var(--elev-4);
  }
  .c-card:focus {
    outline: none;
  }
  .c-title {
    margin: 0;
    font-size: var(--fs-emphasis);
    font-weight: 600;
    line-height: var(--lh-tight);
    color: var(--text-1);
  }
  .c-what {
    margin: 0;
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-2);
  }
  .c-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .c-list li {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .c-path {
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-1);
    overflow-wrap: anywhere;
  }
  .c-sentence,
  .c-more,
  .c-duration,
  .c-safety {
    margin: 0;
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-2);
  }
  .c-safety {
    color: var(--text-3);
  }
  .c-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 4px;
  }
</style>
