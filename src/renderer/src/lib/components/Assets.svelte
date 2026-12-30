<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import { SvelteSet } from 'svelte/reactivity'
  import type { ChartRecord } from '../../../../shared/schemas'
  import { artUrl } from '../../../../shared/art'
  import { fallbackChartName, stripRichText } from '../../../../shared/format'
  import { assetJobs } from '../stores/assets'
  import { encore } from '../stores/bridge'
  import { scanProgress } from '../stores/scan'
  import { settings } from '../stores/settings'
  import { libraryGap } from '../empty-state'
  import { generateBackground } from '../background/generate'
  import AssetPicker from './AssetPicker.svelte'
  import Icon from './Icon.svelte'

  type MissingKind = 'video' | 'background' | 'albumArt' | 'lyrics'
  type PickerMode = 'video' | 'art' | 'lyrics'

  /** The four assets this view manages, in row order. Drives both the chips and the row pills. */
  const ASSET_KINDS: { kind: MissingKind; label: string; has: (c: ChartRecord) => boolean }[] = [
    { kind: 'video', label: 'Video', has: (c) => c.hasVideo },
    { kind: 'albumArt', label: 'Art', has: (c) => c.hasAlbumArt },
    { kind: 'background', label: 'Background', has: (c) => c.hasBackground },
    { kind: 'lyrics', label: 'Lyrics', has: (c) => c.hasLyrics }
  ]
  const ALL_KINDS = ASSET_KINDS.map((a) => a.kind)

  const PAGE = 100

  let {
    scopeCharts = null,
    onClearScope
  }: {
    /**
     * The charts to work on, when the view was opened on a Library selection. Null is the whole
     * library, which is what the sidebar opens. An empty list is a selection of nothing and
     * never the whole library: reading it as "no scope" would turn "Complete missing" on an
     * empty selection into a batch over a hundred charts nobody picked.
     *
     * Records and not paths. The catalog has no query by path. The one call that takes paths is
     * `rescanCharts`, which re-reads every chart it is given from disk, a hundred to a call,
     * and Library has just read these rows out of the same catalog this view would have asked.
     * A new selection is a new array: the view starts over when the array it is handed changes.
     */
    scopeCharts?: ChartRecord[] | null
    /** Told when the reader goes back to the whole library, so the owner can drop its list. */
    onClearScope?: () => void
  } = $props()

  /**
   * The selection's rows, or null on the whole library. Patched as assets land, so the banner's
   * count of finished charts moves with the list.
   *
   * Kept apart from `charts`, which is the page on screen: the filters narrow the page and must
   * not narrow what the selection is. In a selection `charts` is only ever filled from here.
   */
  let scopeRows = $state.raw<ChartRecord[] | null>(null)
  /** Charts in the selection that the catalog turned out to have no row for. Counted, not listed. */
  let scopeGone = $state(0)

  let charts = $state<ChartRecord[]>([])
  let total = $state(0)
  /**
   * Charts in the catalog with this view's two-way switch, chips and search box all ignored.
   *
   * Without it the default list ("charts missing at least one asset") answers an empty library
   * with "every chart in your library already has all four assets", a claim about charts that
   * do not exist. One count on mount is what tells the two apart.
   */
  let libraryTotal = $state(0)
  let query = $state('')
  // The list opens on the work queue, not on every chart. A list of "charts that still need
  // something" is what makes this view read differently from Library. Named `show` because
  // "scope" in this file is the Library selection the view may have been opened on.
  let show = $state<'needs' | 'all'>('needs')
  let missing = $state<MissingKind[]>([])
  let selected = $state<ChartRecord | null>(null)
  let openPicker = $state<PickerMode | null>(null)
  let ytdlpInstalled = $state<boolean | null>(null)

  let timer: ReturnType<typeof setTimeout> | null = null

  /**
   * Explicit chips narrow to charts missing every kind picked (AND). With no chips, "Needs
   * assets" asks for charts missing at least one of the four (OR), and "All charts" drops the
   * constraint entirely. `inPage` below is the same three rules for a Library selection.
   */
  function buildFilter(offset: number): {
    search: string
    offset: number
    limit: number
    missing?: MissingKind[]
    missingMode?: 'all' | 'any'
  } {
    // Spread copies: $state arrays are proxies, which structured clone (IPC) rejects
    // with DataCloneError.
    const base = { search: query, offset, limit: PAGE }
    if (missing.length) return { ...base, missing: [...missing] }
    if (show === 'needs') return { ...base, missing: [...ALL_KINDS], missingMode: 'any' as const }
    return base
  }

  /**
   * A catalog query that failed, in the words it failed with. Same reasoning as Installed's:
   * a rejected query leaves `total` at 0, and 0 is what the empty state below reads as "no
   * charts", which, over a library that is merely unreadable right now, is a lie.
   */
  let loadError = $state<string | null>(null)

  /**
   * Which load is the newest. A catalog answer that is no longer the newest is dropped.
   *
   * What this is for is a selection arriving while a query over the whole library is still out:
   * that answer would land afterwards and put charts nobody selected into the list "Complete
   * missing" reads. It also settles two searches answering out of order.
   */
  let loadSeq = 0

  async function load(append = false): Promise<void> {
    const seq = ++loadSeq
    // A selection never asks the catalog for its list. This branch is what keeps every action
    // in the view inside the selection, because they all read `charts`.
    if (scopeRows !== null) {
      loadScope(scopeRows, append)
      return
    }
    const filter = buildFilter(append ? charts.length : 0)
    try {
      const [rows, count] = await Promise.all([
        encore().catalogQuery(filter),
        encore().catalogCount(filter)
      ])
      if (seq !== loadSeq) return
      charts = append ? [...charts, ...rows] : rows
      total = count
      loadError = null
    } catch (err) {
      if (seq !== loadSeq) return
      loadError = err instanceof Error ? err.message : String(err)
    }
  }

  /** Lower case, accents off, split where the catalog's search index splits a name. */
  const words = (text: string | null): string[] =>
    stripRichText(text)
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean)

  /**
   * Whether a chart of the selection belongs in the list, by the rules `buildFilter` sends the
   * catalog: the chips, the two-way switch, then the search box.
   *
   * The search is the catalog's near enough and not exactly. Both ask that every word typed
   * starts a word of the name, artist, album or charter; the catalog's index decides what a
   * word is, and this decides it with one regular expression.
   */
  function inPage(chart: ChartRecord, terms: string[]): boolean {
    if (missing.length) {
      if (ASSET_KINDS.some((a) => missing.includes(a.kind) && a.has(chart))) return false
    } else if (show === 'needs' && missingCount(chart) === 0) {
      return false
    }
    if (terms.length === 0) return true
    const held = [chart.name, chart.artist, chart.album, chart.charter].flatMap(words)
    return terms.every((term) => held.some((word) => word.startsWith(term)))
  }

  /**
   * The list for a selection: the selection's own rows, filtered here, a page at a time.
   *
   * `total` is the rows drawn plus the matches not drawn yet, so "Load more" is offered exactly
   * while there is more. That counts a chart finished since it was drawn, which is what `total`
   * does on the whole library too (see `refreshRows`).
   */
  function loadScope(rows: ChartRecord[], append: boolean): void {
    const terms = words(query)
    const matched = rows.filter((c) => inPage(c, terms))
    if (append) {
      const drawn = new Set(charts.map((c) => c.path))
      const rest = matched.filter((c) => !drawn.has(c.path))
      charts = [...charts, ...rest.slice(0, PAGE)]
      total = charts.length + Math.max(0, rest.length - PAGE)
    } else {
      charts = matched.slice(0, PAGE)
      total = matched.length
    }
    loadError = null
  }

  /**
   * Start over on what was handed in: a selection, or null for the whole library.
   *
   * A chart open in the detail pane is closed if the new selection does not hold it. Its
   * Complete button and its three pickers write to whatever is open, so leaving it open would be
   * a way to change a chart outside the selection from inside it.
   */
  function adoptScope(handed: ChartRecord[] | null): void {
    if (handed === null) {
      scopeRows = null
    } else {
      // By path: a chart handed over twice is still one chart to count.
      scopeRows = [...new Map(handed.map((c) => [c.path, c])).values()]
    }
    scopeGone = 0
    const open = selected
    if (open && scopeRows !== null && !scopeRows.some((c) => c.path === open.path)) {
      selected = null
      openPicker = null
      bgState = null
      bgError = null
    }
    void load()
  }

  // What was last adopted, so the owner dropping its list after `clearScope` already did the
  // work is not a second query. Undefined until the first run, which is the load on mount.
  let adopted: ChartRecord[] | null | undefined

  $effect(() => {
    const handed = scopeCharts ?? null
    untrack(() => {
      if (handed === adopted) return
      adopted = handed
      adoptScope(handed)
    })
  })

  /**
   * Back to the whole library. Done here as well as reported, so the control works for an owner
   * that passes a selection and no callback.
   */
  function clearScope(): void {
    adopted = null
    adoptScope(null)
    onClearScope?.()
  }

  async function loadLibraryTotal(): Promise<void> {
    libraryTotal = await encore().catalogCount({ search: '', offset: 0, limit: PAGE })
  }

  const gap = $derived(
    libraryGap({
      folderCount: $settings.libraryFolders.length,
      libraryTotal,
      // Session-scoped, like Installed's: nothing on disk records that an earlier launch scanned.
      scanFinished: $scanProgress?.status === 'done'
    })
  )

  function onSearch(value: string): void {
    query = value
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => void load(), 200)
  }

  function toggleMissing(kind: MissingKind): void {
    missing = missing.includes(kind) ? missing.filter((k) => k !== kind) : [...missing, kind]
    // A kind chip is by definition a "needs assets" question, so asking one implies that list.
    if (missing.length) show = 'needs'
    void load()
  }

  function setShow(next: 'needs' | 'all'): void {
    if (show === next) return
    show = next
    // "All charts" means no asset constraint at all; leaving chips on would contradict it.
    if (next === 'all') missing = []
    void load()
  }

  const missingCount = (chart: ChartRecord): number =>
    ASSET_KINDS.filter((a) => !a.has(chart)).length

  // The banner's three figures. A chart with nothing missing is not in the default list, so
  // the banner is the only place that says it was selected at all.
  const scopeSize = $derived(scopeRows?.length ?? 0)
  const scopeDone = $derived(scopeRows?.filter((c) => missingCount(c) === 0).length ?? 0)

  // The art protocol answers 404 when a row's md5 has no cached file (cache cleared, or a
  // sweep raced the catalog row) and 400 when the md5 is malformed; both arrive here as a
  // failed load. Remembering the md5s that failed lets the row fall back to the placeholder
  // instead of the browser's broken-image glyph. Since an error response carries no
  // Cache-Control, it also keeps a rebuilt list (a reload, a new filter) from re-requesting a
  // URL already known to be dead. The set is per-visit: App destroys this view on navigation,
  // so coming back retries everything.
  const artFailed = new SvelteSet<string>()

  function coverFor(chart: ChartRecord): string | null {
    return chart.albumArtMd5 && !artFailed.has(chart.albumArtMd5) ? artUrl(chart.albumArtMd5) : null
  }

  function select(chart: ChartRecord): void {
    if (selected?.path === chart.path) return
    selected = chart
    openPicker = null
    bgState = null
    bgError = null
  }

  function togglePicker(mode: PickerMode): void {
    openPicker = openPicker === mode ? null : mode
  }

  // ── background generation ──────────────────────────────────────────────────
  let bgBusy = $state(false)
  let bgState = $state<string | null>(null)
  // Apart from `bgState` because it is drawn differently: a status is a quiet mono line and a
  // failure carries the rule down its edge that every refusal in this view carries.
  let bgError = $state<string | null>(null)

  async function generateBg(): Promise<void> {
    const chart = selected
    if (!chart || bgBusy) return
    bgBusy = true
    bgError = null
    bgState = 'GENERATING…'
    try {
      const files = await encore().chartReadFiles({ path: chart.path, chartType: chart.chartType })
      // Same album-art name rule as the scanner (ALBUM_ART_RE).
      const art = files.find((f) => /^album\.(png|jpe?g)$/i.test(f.fileName))
      // Not "in the chart folder": a .sng has no folder, and chartReadFiles has just listed
      // the archive's own entries.
      if (!art) throw new Error('This chart has no album.png or album.jpg to build from')
      const png = await generateBackground(art.data)
      await encore().writeBackground({
        chartPath: chart.path,
        chartType: chart.chartType,
        data: png
      })
      // Selection may have moved on while generating, so don't attach this
      // chart's result line to another chart's checklist.
      if (selected?.path === chart.path) bgState = 'BACKGROUND SAVED'
      await refreshRows([chart.path])
    } catch (err) {
      if (selected?.path === chart.path) {
        bgState = null
        bgError = err instanceof Error ? err.message : String(err)
      }
    } finally {
      bgBusy = false
    }
  }

  // ── batch "Complete missing" ───────────────────────────────────────────────
  // The batch covers video + art + lyrics; background generation runs in this
  // renderer (OffscreenCanvas), so it stays the per-chart Generate action.
  const BATCH_CAP = 100

  const batchJob = $derived($assetJobs.get('asset-batch'))
  const batchRunning = $derived(batchJob?.status === 'running')
  let batchError = $state<string | null>(null)
  // The paths the running batch was handed, kept so the terminal refresh can re-index exactly
  // those charts. The progress events carry only a phase string, so this is the only record of
  // which charts changed.
  let batchPaths: string[] = []

  async function startBatch(paths: string[]): Promise<void> {
    batchError = null
    batchPaths = paths
    try {
      await encore().assetCompleteCharts(paths)
    } catch (err) {
      batchError = err instanceof Error ? err.message : String(err)
    }
  }

  async function toggleBatch(): Promise<void> {
    if (batchRunning) {
      batchError = null
      await encore().assetBatchCancel()
      return
    }
    const paths = charts.slice(0, BATCH_CAP).map((c) => c.path)
    // The button is disabled on an empty list, and this is the same answer for a press that
    // arrives anyway: main refuses an empty batch, which would be drawn as a failure to start.
    if (paths.length === 0) return
    await startBatch(paths)
  }

  // Refresh once the batch reaches a terminal state. A cancelled batch is refreshed too: it
  // stopped after finishing a chart, so the charts it did reach still have new assets.
  let lastBatchStatus: string | null = null
  $effect(() => {
    const status = batchJob?.status ?? null
    if (lastBatchStatus === 'running' && status !== null && status !== 'running') {
      void refreshAfterBatch(batchPaths)
    }
    lastBatchStatus = status
  })

  // ── refresh after asset writes ─────────────────────────────────────────────
  // Every asset flag the pills and the checklist read (hasVideo, hasAlbumArt, hasBackground,
  // hasLyrics) is written by the scanner, and an asset write does not touch the catalog row.
  // So after a successful write the UI still says the asset is missing, which reads as the
  // write having silently failed. The library watcher does eventually rescan, but only after
  // its ~2s debounce plus a walk of the whole library; a `.sng` repack alone can run for
  // seconds, so no fixed delay is safe to guess at.
  //
  // Instead main re-indexes just the charts we changed and hands their rows back. The scanner
  // stays the single authority on what the flags mean. The alternative, flipping the pill
  // optimistically, is a lie the moment a write lands something the scanner would not count.
  let refreshError = $state<string | null>(null)

  // Replaces rows already held and never adds one, so an answer naming a chart the view did not
  // ask about changes nothing.
  function applyRow(row: ChartRecord): void {
    charts = charts.map((c) => (c.path === row.path ? row : c))
    if (scopeRows !== null) scopeRows = scopeRows.map((c) => (c.path === row.path ? row : c))
    if (selected?.path === row.path) selected = row
  }

  /**
   * In a selection, a chart asked about that came back with no row is one the catalog no longer
   * holds: main answers a re-index with a row for every path it has one for. It leaves the list
   * and is counted in the banner, which is the only way a reader learns a chart they ticked was
   * removed or moved since. Nothing can be written to it, so nothing is offered for it.
   *
   * On the whole library such a row is left alone until the next query, as it always was.
   */
  function dropGone(asked: string[], rows: ChartRecord[]): void {
    if (scopeRows === null) return
    const back = new Set(rows.map((r) => r.path))
    const gone = new Set(asked.filter((p) => !back.has(p)))
    const kept = scopeRows.filter((c) => !gone.has(c.path))
    if (kept.length === scopeRows.length) return
    scopeGone += scopeRows.length - kept.length
    scopeRows = kept
    const listed = charts.filter((c) => !gone.has(c.path))
    total = Math.max(0, total - (charts.length - listed.length))
    charts = listed
    if (selected && gone.has(selected.path)) {
      selected = null
      openPicker = null
      bgState = null
      bgError = null
    }
  }

  /**
   * Re-index `paths` and patch the rows in place.
   *
   * The list is deliberately NOT re-queried here: a chart that has just gained its last missing
   * asset would drop straight out of the "Needs assets" filter, taking the selection and the
   * open picker with it while the user is still working on it. `total` is the cost: it keeps
   * counting a chart that no longer needs anything until the next query.
   */
  async function refreshRows(paths: string[]): Promise<void> {
    refreshError = null
    // Main rejects an empty list at the IPC boundary; nothing to refresh must not surface as
    // a refresh failure.
    if (paths.length === 0) return
    try {
      const rows = await encore().rescanCharts(paths)
      for (const row of rows) applyRow(row)
      dropGone(paths, rows)
    } catch (err) {
      // Not phrased as a write failure: the write already succeeded, and only the catalog
      // refresh behind it did not.
      const message = err instanceof Error ? err.message : String(err)
      refreshError = `Could not refresh this chart. Scan the library again (${message}).`
    }
  }

  const refreshChart = (chartPath: string): void => {
    void refreshRows([chartPath])
  }

  /**
   * After a batch: re-index the charts it ran on, then re-query the list.
   *
   * The list reload IS wanted here, because the point of "Complete missing" is to shrink the
   * queue and the user is not mid-edit on one chart. Reselecting by path keeps the detail pane
   * pointed at the same chart when the reload drops it from the filtered list.
   */
  async function refreshAfterBatch(paths: string[]): Promise<void> {
    const current = selected
    await refreshRows(paths)
    await load()
    if (!current) return
    let updated = (scopeRows ?? charts).find((r) => r.path === current.path) ?? null
    // A selection holds every row it could be, so there is nothing to go to the catalog for.
    if (!updated && scopeRows === null) {
      // The catalog stores what the chart says, so this one searches on the raw name. Handing
      // it the stripped name would find nothing for exactly the charts this task is about.
      const rows = await encore().catalogQuery({
        search: current.name ?? '',
        offset: 0,
        limit: PAGE
      })
      updated = rows.find((r) => r.path === current.path) ?? null
    }
    if (updated && selected?.path === current.path) selected = updated
  }

  onMount(() => {
    // The list itself is loaded by the effect that adopts `scopeCharts`, on its first run.
    void loadLibraryTotal()
    encore()
      .sidecarStatus('ytdlp')
      .then((s) => {
        ytdlpInstalled = s.installed
      })
      .catch(() => {
        ytdlpInstalled = false
      })
    return () => {
      if (timer) clearTimeout(timer)
    }
  })

  const videoDisabled = $derived(ytdlpInstalled !== true)
  const bgDisabled = $derived(bgBusy || selected?.hasAlbumArt !== true)
</script>

<div class="assets">
  <div class="left">
    <!-- The title, what the list holds, and the one action on all of it. The paragraph that
         used to open the view said what the four pills on every row already say. -->
    <header class="page-head">
      <div class="titles">
        <h1>Asset Studio</h1>
        <span class="count">
          {total.toLocaleString()}
          {show === 'needs' ? 'need assets' : total === 1 ? 'chart' : 'charts'}
        </span>
      </div>
      <div class="head-tools">
        {#if !batchRunning && total > BATCH_CAP}
          <span class="b-hint">First {BATCH_CAP}</span>
        {/if}
        <button
          class="btn"
          disabled={!batchRunning && total === 0}
          onclick={() => void toggleBatch()}
        >
          {batchRunning ? 'Cancel batch' : `Complete missing (${Math.min(total, BATCH_CAP)})`}
        </button>
      </div>
    </header>
    {#if scopeRows !== null}
      <!-- Above the filters, because it changes what they filter. A status and not an alert:
           it is where the reader asked to be, and its figures move as assets land. -->
      <div class="scope-note" role="status">
        <span class="scope-lead">
          Showing {scopeSize.toLocaleString()}
          {scopeSize === 1 ? 'chart' : 'charts'} from your Library selection
        </span>
        {#if scopeDone > 0}
          <span class="scope-fact">
            {scopeDone.toLocaleString()} of {scopeSize.toLocaleString()}
            {scopeDone === 1 ? 'has' : 'have'} everything
          </span>
        {/if}
        {#if scopeGone > 0}
          <span class="scope-fact">
            {scopeGone.toLocaleString()} no longer in your library
          </span>
        {/if}
        <button class="btn" onclick={clearScope}>Show whole library</button>
      </div>
    {/if}
    <div class="bar">
      <input
        aria-label="Filter charts"
        placeholder="Filter charts…"
        oninput={(e) => onSearch(e.currentTarget.value)}
      />
      <!-- The work queue first: this view opens on it, and showing everything is opt-in. -->
      <div class="show" role="group" aria-label="Which charts to show">
        <!-- Which of the two is active was carried by the `.on` class alone, so it
             existed only for people who can see the accent. `aria-pressed` matches
             the missing-asset chips below rather than reaching for radio
             semantics: to a screen reader these are two toggle buttons in a named
             group, which is what they are. -->
        <button
          class="seg"
          class:on={show === 'needs'}
          aria-pressed={show === 'needs'}
          onclick={() => setShow('needs')}
        >
          Needs assets
        </button>
        <button
          class="seg"
          class:on={show === 'all'}
          aria-pressed={show === 'all'}
          onclick={() => setShow('all')}
        >
          All charts
        </button>
      </div>
      <div class="chips" role="group" aria-label="Missing">
        <span class="chips-label" aria-hidden="true">Missing</span>
        {#each ASSET_KINDS as chip (chip.kind)}
          <button
            class="chip"
            class:on={missing.includes(chip.kind)}
            aria-pressed={missing.includes(chip.kind)}
            onclick={() => toggleMissing(chip.kind)}
          >
            {chip.label}
          </button>
        {/each}
      </div>
    </div>
    {#if batchJob}
      <p class="b-line mono">
        {batchJob.status === 'running'
          ? `${batchJob.phase}${batchJob.percent != null ? ` · ${batchJob.percent}%` : ''}`
          : (batchJob.message ?? batchJob.phase)}
      </p>
    {/if}
    {#if batchError}
      <p class="problem" role="alert">{batchError}</p>
    {/if}
    <!-- Beside the batch line rather than in the detail pane: a failed re-index means the asset
         state shown for every listed chart may be stale, not just the selected one. Both panes
         are on screen at once, so it is still next to the action that triggered it. -->
    {#if refreshError}
      <p class="problem" role="alert">{refreshError}</p>
    {/if}
    {#if loadError}
      <!-- Home's sentence for the same failure, reused verbatim. -->
      <p class="problem" role="alert">Encore could not read the catalog: {loadError}</p>
    {/if}
    <div class="list selectable">
      {#each charts as chart (chart.path)}
        {@const art = coverFor(chart)}
        <button class="row" class:sel={selected?.path === chart.path} onclick={() => select(chart)}>
          {#if art}
            <!-- Decorative: the title beside it already names the chart, so alt text here
                 would only repeat it to a screen reader. -->
            <img
              class="thumb"
              src={art}
              alt=""
              loading="lazy"
              onerror={() => chart.albumArtMd5 && artFailed.add(chart.albumArtMd5)}
            />
          {:else}
            <span class="thumb placeholder" aria-hidden="true"></span>
          {/if}
          <!-- The four asset states are the point of the row, so they lead; the song is
               a quiet single line rather than the two-line stack Installed uses. -->
          <span class="pills">
            {#each ASSET_KINDS as asset (asset.kind)}
              {@const present = asset.has(chart)}
              <span class="pill" class:present>
                <!-- 10px, not the 12 of the caption text beside it: the mark sits on the
                     x-height, and every pixel here is paid four times over on the pills line
                     (see the narrow-pane arithmetic below). -->
                <Icon name={present ? 'check' : 'plus'} size={10} />
                {asset.label}
              </span>
            {/each}
          </span>
          <span class="song">
            <span class="title" title={chart.path}
              >{stripRichText(chart.name) || fallbackChartName(chart.path)}</span
            >
            {#if chart.artist}<span class="artist">{stripRichText(chart.artist)}</span>{/if}
          </span>
          <span class="need mono">
            {missingCount(chart) === 0 ? 'COMPLETE' : `${missingCount(chart)} MISSING`}
          </span>
        </button>
      {/each}
      {#if charts.length < total}
        <button class="btn more" onclick={() => void load(true)}>Load more</button>
      {/if}
      {#if total === 0 && loadError === null}
        <p class="empty">
          <!-- The library gap is asked first: "every chart already has all four assets" and "no
               charts match" are both statements about charts, and neither is true of a library
               that holds none. -->
          {#if scopeRows !== null}
            <!-- A selection is charts the catalog has just listed, so none of the three library
                 gaps below can be the reason this list is empty. -->
            {#if scopeSize === 0}
              No charts in this selection.
            {:else if show === 'needs' && missing.length === 0 && query === ''}
              Nothing to do. Every chart in this selection has all four assets.
            {:else}
              No charts in this selection match. Change the filters, or switch to All charts.
            {/if}
          {:else if gap === 'no-folder'}
            No library folder yet. Add your Clone Hero Songs folder in Settings, then scan it.
          {:else if gap === 'empty-catalog'}
            Nothing scanned yet. Run Scan library from Library or Home first.
          {:else if gap === 'scan-found-nothing'}
            That scan found no charts in your library folder. A chart is a folder holding
            notes.chart, notes.mid or song.ini, or a .sng file.
          {:else if show === 'needs' && missing.length === 0 && query === ''}
            Nothing to do. Every chart in your library has all four assets.
          {:else}
            No charts match. Change the filters, or switch to All charts.
          {/if}
        </p>
      {/if}
    </div>
  </div>

  <aside class="detail selectable">
    {#if selected}
      <div class="head">
        <div class="head-text">
          <div class="d-title" title={selected.path}>
            {stripRichText(selected.name) || fallbackChartName(selected.path)}
          </div>
          <div class="d-artist">{stripRichText(selected.artist)}</div>
        </div>
        <button
          class="btn primary"
          disabled={batchRunning}
          title="Fill missing video, art and lyrics automatically"
          onclick={() => selected && void startBatch([selected.path])}
        >
          Complete
        </button>
      </div>

      <div class="check">
        <!-- VIDEO -->
        <div class="c-row">
          <span class="c-label">Video</span>
          <span class="c-state" class:present={selected.hasVideo}>
            {#if selected.hasVideo}<Icon name="check" size={12} /> Present{:else}Missing{/if}
          </span>
          <button
            class="btn"
            disabled={videoDisabled}
            onclick={() => togglePicker('video')}
            aria-expanded={openPicker === 'video'}
          >
            Find video
          </button>
        </div>
        {#if ytdlpInstalled === false}
          <p class="c-hint">Install yt-dlp in Settings to search for video.</p>
        {/if}
        {#if openPicker === 'video'}
          <AssetPicker mode="video" chart={selected} onAction={refreshChart} />
        {/if}

        <!-- ALBUM ART -->
        <div class="c-row">
          <span class="c-label">Album art</span>
          <span class="c-state" class:present={selected.hasAlbumArt}>
            {#if selected.hasAlbumArt}<Icon name="check" size={12} /> Present{:else}Missing{/if}
          </span>
          <button
            class="btn"
            onclick={() => togglePicker('art')}
            aria-expanded={openPicker === 'art'}
          >
            Find art
          </button>
        </div>
        {#if openPicker === 'art'}
          <AssetPicker mode="art" chart={selected} onAction={refreshChart} />
        {/if}

        <!-- BACKGROUND -->
        <div class="c-row">
          <span class="c-label">Background</span>
          <span class="c-state" class:present={selected.hasBackground}>
            {#if selected.hasBackground}<Icon name="check" size={12} /> Present{:else}Missing{/if}
          </span>
          <button
            class="btn"
            disabled={bgDisabled}
            title={selected.hasAlbumArt ? undefined : 'Needs album art'}
            onclick={() => void generateBg()}
          >
            {bgBusy ? 'Generating…' : 'Generate'}
          </button>
        </div>
        {#if !selected.hasAlbumArt}
          <p class="c-hint">Made from the album art. Find art first.</p>
        {/if}
        {#if bgState}
          <p class="c-status mono">{bgState}</p>
        {/if}
        {#if bgError}
          <p class="problem" role="alert">{bgError}</p>
        {/if}

        <!-- LYRICS -->
        <div class="c-row">
          <span class="c-label">Lyrics</span>
          <span class="c-state" class:present={selected.hasLyrics}>
            {#if selected.hasLyrics}<Icon name="check" size={12} /> Present{:else}Missing{/if}
          </span>
          <button
            class="btn"
            onclick={() => togglePicker('lyrics')}
            aria-expanded={openPicker === 'lyrics'}
          >
            Find lyrics
          </button>
        </div>
        {#if openPicker === 'lyrics'}
          <AssetPicker mode="lyrics" chart={selected} onAction={refreshChart} />
        {/if}
      </div>
    {:else}
      <p class="empty">Select a chart to add video, album art, a background or lyrics.</p>
    {/if}
  </aside>
</div>

<style>
  .assets {
    display: flex;
    height: 100%;
    /* Container for the narrow-pane rules at the bottom of this file. Queried on `.assets`
       rather than on `.left`, whose width is what the row actually cares about: that query
       would change `.detail`, `.left`'s width is what is left over after `.detail`, and an
       element cannot be sized by a query it feeds. `.assets` is sized by the shell alone
       (the window less the 212px sidebar, and less the 374px chart panel while one is open),
       so it is a stable thing to ask. */
    container-type: inline-size;
  }
  .left {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  /* The title row, drawn as Library and Insights draw theirs: the name, what the list holds
     beside it, and the action on all of it at the far end. It wraps rather than squeezes,
     because beside the inspector this column is 376px at the smallest window.

     The gutter is the 24px those two views have, and the rows take the same one so the title
     starts on the line the thumbs under it start on. What that costs the rows is measured in
     the narrow-pane note at the end of this file. */
  .page-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    padding: 18px 24px 12px;
  }
  .titles {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 12px;
    min-width: 0;
  }
  h1 {
    margin: 0;
    font-size: var(--fs-heading);
    font-weight: 700;
    letter-spacing: var(--ls-tight);
    line-height: var(--lh-display);
    white-space: nowrap;
  }
  .count {
    font-size: var(--fs-secondary);
    color: var(--text-3);
    white-space: nowrap;
  }
  .head-tools {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-left: auto;
  }
  .b-hint {
    font-size: var(--fs-caption);
    color: var(--text-3);
    white-space: nowrap;
  }
  /* The Library selection the view was opened on. The selection wash, because that is what it
     is: the same fill a selected row and a chosen library folder carry, so it reads as "this is
     what you picked" and not as a warning. The words are the ordinary text steps on it, which
     clear contrast on --accent-dim in all three themes; the accent itself as small type would
     not on Light. */
  /* Each figure is a box of its own beside the button, so a narrow column breaks between
     figures and not in the middle of one, and the button shares the last line with whatever
     ends there instead of taking a line to itself. */
  .scope-note {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 12px;
    margin: 0 24px 12px;
    padding: 8px 8px 8px 12px;
    background: var(--accent-dim);
    border-radius: var(--radius);
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-2);
  }
  .scope-lead {
    font-weight: 600;
    color: var(--text-1);
  }
  .scope-note .btn {
    margin-left: auto;
  }
  /* Search, the two-way switch and the chips on one line where there is one, and one under the
     other where there is not. */
  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    padding: 0 24px 12px;
  }
  /* A field to type in is the recessed step, as Library's search box is. */
  input {
    /* 140px is what lets the field and the switch share a line in the 356px this column has
       at the smallest window. */
    flex: 1 1 140px;
    min-width: 0;
    max-width: 320px;
    height: 30px;
    padding: 0 10px;
    background: var(--ground-0);
    border: 1px solid var(--border-1);
    border-radius: var(--radius-sm);
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    transition: border-color var(--t-fast) var(--ease);
  }
  input:hover,
  input:focus {
    border-color: var(--border-2);
  }
  /* Settings' segmented control: one well holding both answers, the chosen one lifted out of
     it. The well is --ground-0 and the lifted segment --ground-5, the two ends of the scale, so
     which list is showing is told by surface in every theme and not by the colour of a label. */
  .show {
    display: flex;
    gap: 2px;
    padding: 3px;
    background: var(--ground-0);
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
  }
  .seg {
    height: 22px;
    padding: 0 10px;
    background: transparent;
    border: 0;
    border-radius: var(--radius-sm);
    color: var(--text-3);
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition:
      color var(--t-fast) var(--ease),
      background var(--t-fast) var(--ease);
  }
  .seg:hover {
    color: var(--text-1);
  }
  .seg.on {
    background: var(--ground-5);
    color: var(--text-1);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .chips-label {
    margin-right: 2px;
    font-size: var(--fs-caption);
    color: var(--text-3);
  }
  .chip {
    height: 26px;
    padding: 0 10px;
    background: transparent;
    border: 1px solid var(--border-1);
    border-radius: 999px;
    color: var(--text-2);
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition:
      color var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease),
      background var(--t-fast) var(--ease);
  }
  .chip:hover {
    color: var(--text-1);
    border-color: var(--border-2);
  }
  /* A chip that is on is a filter that is on, drawn as Settings draws a chosen mark. */
  .chip.on {
    border-color: transparent;
    background: var(--accent-dim);
    color: var(--accent-tint);
  }
  .b-line {
    margin: 0;
    padding: 0 24px 10px;
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    color: var(--text-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* What the view says when something refused. Marked by a rule down its edge and not by
     coloured text, which would have to clear contrast on every ground in every theme. It wraps,
     because the sentence is an error message and the part cut off would be the reason. */
  .problem {
    margin: 0 24px 10px;
    padding-left: 10px;
    border-left: 2px solid var(--danger);
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-1);
    overflow-wrap: anywhere;
  }
  .check .problem {
    margin: 0 0 10px;
  }
  .list {
    flex: 1;
    overflow-y: auto;
    border-top: 1px solid var(--border-1);
  }
  .row {
    display: grid;
    /* Thumb, pills, song, need-count: one track each. The row's ::before selection tick is
       absolutely positioned, so it takes no track. Below a 960px pane this becomes two lines;
       see the @container block at the end of this file. */
    grid-template-columns: 32px auto 1fr auto;
    gap: 12px;
    align-items: center;
    width: 100%;
    text-align: left;
    padding: 8px 24px;
    background: none;
    border: 0;
    border-bottom: 1px solid var(--row-rule);
    cursor: pointer;
    position: relative;
    color: inherit;
    font-family: inherit;
  }
  .row:hover:not(.sel) {
    background: var(--ground-3);
    transition: background var(--t-fast) var(--ease);
  }
  /* Selection reads as an accent wash that fades out across the row, with the
     accent tick on the leading edge. Same vocabulary as the sidebar's active
     item, without filling the row with accent. */
  /* The end stop was `rgba(139, 92, 246, 0)`, a literal of the accent's old hue, written when
     --accent-dim WAS that hue at 14% alpha and the run was one colour fading out. --accent-dim
     is an opaque #1d1440 now, so the two ends no longer share a hue and the literal is a stale
     copy of a value that moved. It has not been repainting the row: CSS interpolates gradients
     with premultiplied alpha, so a stop at alpha 0 contributes no colour at all and the run is
     still --accent-dim fading to nothing. Measured: a 400px strip of each spelling sampled off
     an offscreen Chromium bitmap reads 29,20,63 / 26,18,58 / 24,17,52 / 19,14,41 / 14,11,30 /
     10,9,20 at x 0, 50, 100, 200, 300, 399, identically for both, ending on the page's own
     10,9,20. Monotonically darker, and the same pixels either way. What the literal IS is a
     hardcoded colour that answers to nothing in tokens.css and would start mattering the moment
     anyone wrote `rgba(..., 0.01)` into it. `transparent` says the same thing and cannot drift.

     --elev-1 with it: the selected row is the one row in this app that is picked up off its
     list, which is exactly what the elevation scale's row step is for. Applied to `.sel` only,
     never to `.row`: a shadow under every row of a list this long is a texture, not a depth. */
  .row.sel {
    background: linear-gradient(90deg, var(--accent-dim), transparent);
    box-shadow: var(--elev-1);
  }
  .row.sel::before {
    content: '';
    position: absolute;
    left: 0;
    top: 8px;
    bottom: 8px;
    width: 2px;
    border-radius: 2px;
    background: var(--accent);
  }
  /* Cover and placeholder share the box so row height doesn't depend on whether art was
     cached. */
  .thumb {
    width: 32px;
    height: 32px;
    border-radius: var(--radius-sm);
    object-fit: cover;
    background: var(--ground-4);
  }
  .thumb.placeholder {
    display: block;
    border: 1px solid var(--border-1);
  }
  /* Asset state leads the row and carries the contrast. A missing asset is the actionable
     one, so it reads brightest; a satisfied one recedes to a quiet tick. */
  .pills {
    display: flex;
    gap: 4px;
    flex-shrink: 0;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border: 1px solid var(--border-hover);
    border-radius: var(--radius-sm);
    padding: 3px 7px;
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    line-height: var(--lh-flat);
    color: var(--text-1);
    background: var(--ground-4);
    white-space: nowrap;
  }
  .pill.present {
    border-color: var(--border-1);
    background: transparent;
    color: var(--text-3);
  }
  /* Song identity is context here, not the headline: one muted line, not Installed's stack. */
  /* Two tracks that each take what their text needs and no more, and share the shortfall when
     there is one. The artist used to be capped at 40% of the line whatever the title needed, so
     a short title left "System Of A…" cut off beside 55px of nothing. */
  .song {
    display: grid;
    grid-template-columns: minmax(0, max-content) minmax(0, max-content);
    align-items: baseline;
    column-gap: 7px;
    min-width: 0;
  }
  .title {
    font-size: var(--fs-secondary);
    color: var(--text-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .artist {
    font-size: var(--fs-caption);
    color: var(--text-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .need {
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    letter-spacing: var(--ls-caps);
    color: var(--text-3);
    white-space: nowrap;
  }
  .mono {
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    color: var(--text-3);
  }
  .more {
    display: flex;
    margin: 12px auto;
  }
  .empty {
    padding: 24px;
    color: var(--text-3);
    font-size: var(--fs-secondary);
    line-height: var(--lh-prose);
  }
  .detail {
    width: 400px;
    flex-shrink: 0;
    border-left: 1px solid var(--border-1);
    overflow-y: auto;
    padding: 18px 16px 16px;
  }
  /* Header and checklist are both cards on the card step, matching Insights. */
  .head {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    margin-bottom: 12px;
    background: var(--ground-3);
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
    padding: 14px 16px;
  }
  .head-text {
    flex: 1;
    min-width: 0;
  }
  .d-title {
    font-size: var(--fs-emphasis);
    font-weight: 600;
    line-height: var(--lh-tight);
    color: var(--text-1);
    overflow-wrap: anywhere;
  }
  .d-artist {
    font-size: var(--fs-secondary);
    color: var(--text-2);
    margin-top: 2px;
  }
  .check {
    background: var(--ground-3);
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
    padding: 2px 16px;
  }
  /* The rule is over a row and not under it, so a hint, a status or a picker that follows a row
     sits in that row's band and the next rule closes it. */
  .c-row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 0;
    border-top: 1px solid var(--border-1);
  }
  .c-row:first-child {
    border-top: 0;
  }
  .c-label {
    /* Fits "Background", the longest of the four, with room: measured, it needs 78px at
       --fs-body and this weight. */
    width: 92px;
    flex-shrink: 0;
    font-size: var(--fs-body);
    font-weight: 600;
    line-height: var(--lh-tight);
    color: var(--text-1);
  }
  /* The row's pills, said in a word: what is missing is the thing to act on and reads at full
     strength, what is there recedes behind a tick. */
  .c-state {
    flex: 1;
    /* Flex so the tick sits on the word's centre line rather than its baseline. */
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--fs-secondary);
    color: var(--text-1);
  }
  .c-state.present {
    color: var(--text-3);
  }
  .c-hint {
    margin: 0;
    padding: 0 0 10px;
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-3);
  }
  .c-status {
    margin: 0;
    padding: 0 0 10px;
    letter-spacing: var(--ls-caps);
  }
  /* Settings' button, so an action here is the same object as an action there. One step up
     from a card and three up from the window, so it is told from both. */
  .btn {
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
    min-height: 28px;
    padding: 0 10px;
    background: var(--ground-4);
    border: 1px solid var(--border-2);
    border-radius: var(--radius-sm);
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    font-weight: 600;
    line-height: var(--lh-tight);
    white-space: nowrap;
    cursor: pointer;
    transition:
      background var(--t-fast) var(--ease),
      filter var(--t-fast) var(--ease);
  }
  .btn:hover:not(:disabled) {
    background: var(--ground-5);
  }
  .btn:disabled {
    opacity: 0.45;
    cursor: default;
  }
  /* Primary action for the selected chart. */
  .btn.primary {
    background: var(--accent-grad);
    border-color: transparent;
    color: var(--on-accent);
  }
  .btn.primary:hover:not(:disabled) {
    background: var(--accent-grad);
    filter: brightness(1.12);
  }

  /* ── narrow pane: the row becomes two lines ────────────────────────────────
     The first responsive rule in the renderer, so the reasoning is here rather than assumed.
     "Pane" below means the queried container, `.assets`: the window less the 212px sidebar,
     and less the 374px chart panel while one is open beside this view.

     One line does not fit a small window. The four pills never compress (`flex-shrink: 0`,
     because a clipped pill would misstate which assets a chart is missing, which is the whole
     point of the row); the thumb, the need-count and the three gaps, the row's 48px of padding
     and `.detail`'s fixed width all come off the pane before the `1fr` `.song` track gets what is
     left. So `.song` is `pane − (everything else)`, and it hits zero on a small window.

     The numbers below are from `scripts/measure-assets.mjs`, re-run when the row took the 24px
     gutter. Earlier figures in this note were taken against a 240px sidebar and a 16px gutter
     and are gone, because neither is what the app has now.

     Worst case for the pills line: all four pills on one line measure 274.5px, the same whether
     each is present or missing, because the tick and the plus are icons of one width. The pill
     vocabulary is fixed at four labels, so 274.5px is the worst case for good and not the worst
     seen so far. It is the number this layout has to clear at any width.

     Below a 960px pane the row reflows: the pills keep a full-width line of their own and the
     title and need-count take a second. At a 961px pane (a 1173px window), the narrowest that
     still gets one line, the song track measures 82.1px. At the 960px window minimum the pane
     is 748px, rows are 59px against 49px, the pills line measures 297.0px and the song track
     211.5px.

     `.detail` gives up 56px in the same block, and that is what keeps the pills honest. The
     pills line spans columns 2..-1, so it is what `.detail` leaves over: at the 748px pane it
     clears the worst case by 22.5px with `.detail` at 344px, and would be 33.5px short of it at
     400px. The cost is the video picker's result title, which shares the inspector, and the art
     grid, which re-flows from 3 columns to 2.

     With the chart panel open the pane is narrower than any window makes it: 694px at a 1280px
     window, where the pills line is 243.0px. That is the case the pills wrap for, below. At a
     1121px window with the panel open the pane is 535px and the list 191px, which this layout
     does not fit: the header's button hangs 51px out of the column and one pill alone is wider
     than the line. Nothing in this file fixes that. It wants the panel not drawn beside a view
     that has an inspector of its own, which is `PANELLESS_VIEWS` in `lib/rail-visible.ts`.

     Rejected: letting `.pills` wrap in the one-line layout. Grid hands an `auto` track its
     min-content width, and a wrapping flex row's min-content is one pill, so all four stack.
     Rejected: truncating or hiding pills, which misreports asset status, the one thing the row
     exists to state. Rejected: spanning the pills across all three columns so `.detail` keeps
     its 400px. The thumb then has to leave the first line, and it sets the second line's height
     instead: `.song` is one baseline-aligned line here, shorter than the thumb's 32px. */
  @container (max-width: 960px) {
    .detail {
      width: 344px;
    }
    .row {
      grid-template-columns: 32px minmax(0, 1fr) auto;
      row-gap: 6px;
    }
    /* Spans both lines so the 32px thumb sits inside the text height rather than setting it. */
    .thumb {
      grid-column: 1;
      grid-row: 1 / span 2;
      align-self: center;
    }
    /* Still leading, still uncompressed, now with the whole line to itself. It wraps as a last
       resort and only here, where its track is `minmax(0, 1fr)` and wrapping cannot be what
       sizes it: with the chart panel open beside this view the line is shorter than the four
       pills (243px at a 1280px window), and a pill on a second line still says what it says
       where a pill cut off does not. */
    .pills {
      grid-column: 2 / -1;
      grid-row: 1;
      flex-wrap: wrap;
    }
    .song {
      grid-column: 2;
      grid-row: 2;
    }
    .need {
      grid-column: 3;
      grid-row: 2;
    }
  }
</style>
