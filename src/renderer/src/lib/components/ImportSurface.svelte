<script lang="ts">
  /**
   * Chart import: the surface a file is dropped on, and the dialog that says what became of it.
   *
   * Self-contained on purpose. Mounted once, anywhere in the app shell, it listens on the
   * window, so a drop lands whatever view is showing and whatever the pointer is over, a text
   * field included. It draws nothing until a file is dragged over the window or the dialog is
   * opened.
   *
   * ## What counts as a file drag
   *
   * A drag whose `dataTransfer.types` includes `Files` and that did not start inside this
   * window. Text and links carry other types and are left entirely alone: no overlay, no
   * `preventDefault`, so text dragged into a search field still lands in it. The second half
   * matters because a browser also lists `Files` for an image dragged out of a page, including
   * this page: a cover dragged an inch across the Library would otherwise raise the overlay.
   * `dragstart` only ever fires in the document a drag began in, so seeing one is how that is
   * told apart from a drag that came from outside.
   *
   * ## Why every file drag is cancelled, not only the ones over the overlay
   *
   * A page is only sent `drop` for a drag whose `dragover` it cancelled, so cancelling is what
   * makes the window somewhere a file can be dropped at all. It is done in the capture phase,
   * before any element under the pointer gets a say, which is why a drop onto an input imports
   * the file like a drop anywhere else.
   *
   * It is not there to stop the window navigating to the file. Electron only does that with
   * `navigateOnDragDrop` turned on, and this app leaves it off: measured on Electron 39 with
   * nothing listening, a file dropped on a page, or on a text field in it, does nothing.
   *
   * ## Where the path comes from
   *
   * Not from here. The File objects go to the preload untouched, and the preload asks Electron
   * where each one is (`webUtils.getPathForFile`; the `path` property a File used to have is
   * gone). This component never sees a path, and main checks each one again.
   *
   * ## The dialog
   *
   * A modal on the same terms as the Health repair confirmation: `role="dialog"` with
   * `aria-modal`, which is what App's Escape handling looks for before it acts on the view
   * underneath, and its own Escape. Closing it does not stop an import. It comes back by itself
   * when the import finishes, because the per-item result is the thing the user was promised.
   *
   * What rests on measurement and not on the tests beside this file: everything about how it
   * looks, and the drag gesture itself. jsdom applies no CSS and cannot produce an operating
   * system drag; scripts/check-import.mjs drives a real one through the built app.
   */
  import { onMount } from 'svelte'
  import {
    IMPORT_ACCEPTS,
    IMPORT_CHECKED,
    IMPORT_NOT_YET,
    describeTally,
    tallyImport,
    type ImportChartResult,
    type ImportSource
  } from '../../../../shared/import'
  import { takeFocus, wrapTab } from '../focus-trap'
  import {
    cancelImport,
    clearImports,
    closeImport,
    importDropped,
    importNotice,
    importOpen,
    imports,
    initImport,
    keepBothVersions,
    pickAndImport
  } from '../stores/import'
  import Icon from './Icon.svelte'

  /** True while a file from outside is being dragged over the window. */
  let dragging = $state(false)

  /**
   * How many elements the drag is currently inside, by enters less leaves.
   *
   * `dragenter` fires on the element being entered BEFORE `dragleave` fires on the one being
   * left, so the count only reaches zero when the drag has left the window, which is the one
   * moment the overlay should go.
   */
  let depth = 0

  /** Set by `dragstart`, which only a drag that began in this document fires. */
  let internal = false

  const carriesFiles = (event: DragEvent): boolean =>
    !internal && [...(event.dataTransfer?.types ?? [])].includes('Files')

  function endDrag(): void {
    depth = 0
    dragging = false
  }

  function onDragEnter(event: DragEvent): void {
    if (!carriesFiles(event)) return
    event.preventDefault()
    depth++
    dragging = true
  }

  function onDragOver(event: DragEvent): void {
    if (!carriesFiles(event)) return
    // Cancelling dragover is what makes this window a place a file may be dropped at all.
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    dragging = true
  }

  function onDragLeave(event: DragEvent): void {
    if (!carriesFiles(event)) return
    depth = Math.max(0, depth - 1)
    // No related target is the drag crossing the edge of the window, whatever the count says.
    if (depth === 0 || event.relatedTarget === null) endDrag()
  }

  function onDrop(event: DragEvent): void {
    const fromOutside = carriesFiles(event)
    internal = false
    if (!fromOutside) return
    event.preventDefault()
    endDrag()
    void importDropped([...(event.dataTransfer?.files ?? [])])
  }

  /**
   * The pointer moved, which it cannot do while something is being dragged over the window: a
   * drag suspends pointer events until it ends. So an overlay still up when one arrives belongs
   * to a drag that ended without telling this window, and it goes.
   *
   * The ordinary way out is `dragleave`. This is for the drag that never sends one, which the
   * DevTools protocol's cancelled drag is a measured example of. An overlay that outlived its
   * drag would dim the whole app until the next file was dragged in, and a timer that hid it
   * after a quiet second would instead blink it off under a file held still.
   */
  function onPointerMove(): void {
    if (dragging) endDrag()
  }

  onMount(() => {
    const stopListening = initImport()
    const onDragStart = (): void => {
      internal = true
    }
    const onDragEnd = (): void => {
      internal = false
      endDrag()
    }
    // Capture, so a file drag is claimed before any element under the pointer can handle it.
    const capture = { capture: true }
    window.addEventListener('dragstart', onDragStart, capture)
    window.addEventListener('dragend', onDragEnd, capture)
    window.addEventListener('dragenter', onDragEnter, capture)
    window.addEventListener('dragover', onDragOver, capture)
    window.addEventListener('dragleave', onDragLeave, capture)
    window.addEventListener('drop', onDrop, capture)
    window.addEventListener('pointermove', onPointerMove, capture)
    return () => {
      stopListening()
      window.removeEventListener('dragstart', onDragStart, capture)
      window.removeEventListener('dragend', onDragEnd, capture)
      window.removeEventListener('dragenter', onDragEnter, capture)
      window.removeEventListener('dragover', onDragOver, capture)
      window.removeEventListener('dragleave', onDragLeave, capture)
      window.removeEventListener('drop', onDrop, capture)
      window.removeEventListener('pointermove', onPointerMove, capture)
    }
  })

  const sources = $derived($imports.sources)
  const busy = $derived($imports.busy)
  const anyFinished = $derived(
    sources.some((s) => s.status === 'done' || s.status === 'refused' || s.status === 'canceled')
  )

  /** Every chart of every source, for the one line that sums the whole import up. */
  const overall = $derived(tallyImport(sources.flatMap((s) => s.charts)))
  const refusedSources = $derived(sources.filter((s) => s.status === 'refused').length)

  const PHASE_LABEL: Record<NonNullable<ImportSource['phase']>, string> = {
    reading: 'Reading',
    unpacking: 'Unpacking',
    copying: 'Copying',
    checking: 'Checking'
  }

  /** One line saying where a source has got to, in words and never as the status enum. */
  function statusLine(source: ImportSource): string {
    switch (source.status) {
      case 'queued':
        return 'Waiting'
      case 'running': {
        const phase = source.phase === null ? 'Reading' : PHASE_LABEL[source.phase]
        return source.percent === null ? phase : `${phase} ${source.percent}%`
      }
      case 'placing':
        return 'Checked. Moving into your library'
      case 'refused':
        return 'Not imported'
      case 'canceled':
        return 'Canceled'
      case 'done':
        return describeTally(tallyImport(source.charts))
    }
  }

  /**
   * A source's charts in the order they need reading: refused, then skipped, then imported.
   *
   * The ones that need a decision come first. A pack of five hundred that all imported is five
   * hundred rows saying the same word, so past `IMPORTED_SHOWN` those are counted and not
   * listed; nothing that was refused or skipped is ever left off.
   */
  const ORDER: Record<ImportChartResult['outcome'], number> = {
    refused: 0,
    skipped: 1,
    imported: 2
  }
  const IMPORTED_SHOWN = 30

  function shown(source: ImportSource): { rows: ImportChartResult[]; more: number } {
    const sorted = [...source.charts].sort((a, b) => ORDER[a.outcome] - ORDER[b.outcome])
    const attention = sorted.filter((chart) => chart.outcome !== 'imported')
    const landed = sorted.filter((chart) => chart.outcome === 'imported')
    return {
      rows: [...attention, ...landed.slice(0, IMPORTED_SHOWN)],
      more: Math.max(0, landed.length - IMPORTED_SHOWN)
    }
  }

  const OUTCOME_LABEL: Record<ImportChartResult['outcome'], string> = {
    imported: 'Imported',
    skipped: 'Skipped',
    refused: 'Refused'
  }

  const canKeepBoth = (source: ImportSource): boolean =>
    source.status === 'done' && source.charts.some((chart) => chart.code === 'different-version')

  let card = $state<HTMLElement | null>(null)

  /** Focus in on open, back to whatever opened it on close. Same as the other dialogs. */
  $effect(() => {
    const el = card
    if (!el) return undefined
    return takeFocus(el)
  })

  function onKeydown(event: KeyboardEvent): void {
    if (!card) return
    if (event.key === 'Escape') {
      // This dialog's own, because App leaves Escape alone while any modal dialog is up.
      event.preventDefault()
      event.stopPropagation()
      closeImport()
      return
    }
    wrapTab(event, card)
  }
</script>

<!-- Always in the document, so the app can be asked whether the surface is mounted at all. -->
<div class="import-surface" data-import-surface>
  {#if dragging}
    <!-- Inert to the pointer: the drag has to keep reaching the window underneath, or entering
         the overlay would itself read as leaving the window. -->
    <div class="drop" data-testid="import-drop">
      <div class="drop-card">
        <svg
          class="drop-icon"
          viewBox="0 0 24 24"
          width="28"
          height="28"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" />
        </svg>
        <p class="drop-title">Drop to import</p>
        <p class="drop-accepts">A .zip, a .sng or a chart folder. {IMPORT_CHECKED}.</p>
        <p class="drop-not">{IMPORT_NOT_YET}</p>
      </div>
    </div>
  {/if}

  {#if $importOpen}
    <div class="import-dialog">
      <button class="backdrop" tabindex="-1" aria-hidden="true" onclick={closeImport}></button>
      <div
        class="card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-title"
        tabindex="-1"
        bind:this={card}
        onkeydown={onKeydown}
      >
        <div class="head">
          <h2 class="title" id="import-title">Import charts</h2>
          <button class="icon-btn" aria-label="Close import" onclick={closeImport}>
            <Icon name="x" size={14} />
          </button>
        </div>

        <div class="scroll selectable">
          <p class="accepts">{IMPORT_ACCEPTS}.</p>
          <p class="fine">{IMPORT_CHECKED}. {IMPORT_NOT_YET}</p>
          <div class="pick">
            <button class="ghost" onclick={() => void pickAndImport('files')}>
              Choose .zip or .sng files
            </button>
            <button class="ghost" onclick={() => void pickAndImport('folder')}>
              <Icon name="folder" size={14} />
              Choose a folder
            </button>
          </div>

          {#if $importNotice}
            <p class="notice" role="alert">{$importNotice}</p>
          {/if}

          {#if sources.length > 0}
            <!-- Announced politely, so a screen reader hears the import end without being
                 interrupted by every percent on the way. -->
            <p class="summary mono" aria-live="polite">
              {#if busy}
                IMPORTING
              {:else}
                {describeTally(overall).toUpperCase()}{refusedSources > 0
                  ? ` · ${refusedSources} NOT IMPORTED`
                  : ''}
              {/if}
            </p>
            <ul class="sources">
              {#each sources as source (source.id)}
                {@const list = shown(source)}
                <li class="source" data-status={source.status}>
                  <div class="source-head">
                    <span class="source-name mono">{source.name}</span>
                    <span class="source-status" class:bad={source.status === 'refused'}>
                      {statusLine(source)}
                    </span>
                  </div>
                  {#if source.status === 'running' && source.percent !== null}
                    <div class="bar" aria-hidden="true">
                      <div class="bar-fill" style:width="{source.percent}%"></div>
                    </div>
                  {/if}
                  {#if source.message}
                    <p class="source-message" class:bad={source.status === 'refused'}>
                      {source.message}
                    </p>
                  {/if}
                  {#if list.rows.length > 0}
                    <ul class="charts">
                      {#each list.rows as chart, i (i)}
                        <li class="chart" data-outcome={chart.outcome}>
                          <span class="outcome mono {chart.outcome}">
                            {OUTCOME_LABEL[chart.outcome]}
                          </span>
                          <div class="chart-body">
                            <span class="chart-label">{chart.label}</span>
                            <!-- The word beside the row already says a plain import happened;
                                 the sentence is for everything that needs more than the word. -->
                            {#if chart.message !== 'Imported.'}
                              <span class="chart-message">{chart.message}</span>
                            {/if}
                            {#if chart.path}
                              <span class="chart-path mono">{chart.path}</span>
                            {/if}
                            {#if chart.problems.length > 0}
                              <!-- scan-chart's own sentences, the ones Health lists. -->
                              <span class="chart-problems">
                                Found on the way in: {chart.problems.join(' ')}
                              </span>
                            {/if}
                          </div>
                        </li>
                      {/each}
                    </ul>
                    {#if list.more > 0}
                      <p class="more">and {list.more.toLocaleString('en-US')} more imported.</p>
                    {/if}
                  {/if}
                  {#if canKeepBoth(source)}
                    <div class="source-actions">
                      <button class="ghost" onclick={() => void keepBothVersions(source.id)}>
                        Import the different versions as second copies
                      </button>
                    </div>
                  {/if}
                </li>
              {/each}
            </ul>
          {/if}
        </div>

        <div class="foot">
          {#if busy}
            <button class="ghost" onclick={() => void cancelImport()}>Cancel import</button>
          {:else if anyFinished}
            <button class="ghost" onclick={() => void clearImports()}>Clear list</button>
          {/if}
          <button class="btn-primary" onclick={closeImport}>{busy ? 'Hide' : 'Done'}</button>
        </div>
      </div>
    </div>
  {/if}
</div>

<style>
  /* The wrapper is a marker and takes no room: both things it can hold are fixed to the window. */
  .import-surface {
    display: contents;
  }

  /* Over everything but the grain, a dialog included: a file can be dragged in while the
     import dialog itself is open, and the answer to "can I drop here" has to be on top. It
     never takes the pointer, so nothing under it stops working. */
  .drop {
    position: fixed;
    inset: 0;
    z-index: var(--z-sheet);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
    background: rgba(7, 6, 16, 0.78);
    pointer-events: none;
  }
  .drop-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    width: min(520px, 100%);
    padding: 36px 32px;
    border: 2px dashed var(--accent);
    border-radius: var(--radius-lg);
    background: var(--accent-dim);
    text-align: center;
  }
  .drop-icon {
    color: var(--accent-hi);
    margin-bottom: 6px;
  }
  .drop-title {
    margin: 0;
    font-size: var(--fs-heading);
    font-weight: 700;
    letter-spacing: var(--ls-tight);
    line-height: var(--lh-display);
    color: var(--text-1);
  }
  .drop-accepts {
    margin: 0;
    font-size: var(--fs-body);
    color: var(--text-1);
  }
  .drop-not {
    margin: 0;
    font-size: var(--fs-secondary);
    color: var(--text-2);
  }

  /* Same overlay geometry as the other dialogs, on the blocking-dialog layer. */
  .import-dialog {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
  }
  .backdrop {
    position: absolute;
    inset: 0;
    background: rgba(0, 0, 0, 0.55);
    border: 0;
    padding: 0;
    cursor: default;
  }
  .card {
    position: relative;
    display: flex;
    flex-direction: column;
    width: min(640px, 100%);
    max-height: 100%;
    background: var(--surface-1);
    border: 1px solid var(--hairline);
    border-radius: var(--radius);
    box-shadow: var(--elev-4);
  }
  .card:focus-visible {
    outline: none;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 14px 16px 12px 20px;
    border-bottom: 1px solid var(--hairline);
  }
  .title {
    margin: 0;
    font-size: var(--fs-heading);
    font-weight: 700;
    letter-spacing: var(--ls-tight);
    line-height: var(--lh-display);
    color: var(--text-1);
  }
  .head .icon-btn {
    margin-left: auto;
  }
  /* The scroll is on the middle section, so the heading and the buttons stay put however many
     charts a pack reports on. */
  .scroll {
    overflow-y: auto;
    padding: 16px 20px 18px;
  }
  .accepts {
    margin: 0;
    font-size: var(--fs-body);
    color: var(--text-1);
  }
  .fine {
    margin: 4px 0 0;
    font-size: var(--fs-secondary);
    line-height: var(--lh-prose);
    color: var(--text-2);
  }
  .pick {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 12px;
  }
  .ghost {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: var(--surface-2);
    border: 1px solid var(--hairline);
    border-radius: var(--radius-sm);
    color: var(--text-2);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    padding: 6px 12px;
    cursor: pointer;
    transition:
      color var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .ghost:hover {
    color: var(--text-1);
    border-color: var(--border-2);
  }
  .notice {
    margin: 12px 0 0;
    font-size: var(--fs-secondary);
    line-height: var(--lh-prose);
    color: var(--warning);
  }
  .summary {
    margin: 18px 0 6px;
    font-size: var(--fs-caption);
    letter-spacing: var(--ls-caps);
    color: var(--text-3);
  }
  .mono {
    font-family: var(--font-mono);
  }
  .sources,
  .charts {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .source {
    padding: 10px 0;
    border-top: 1px solid var(--hairline);
  }
  .source-head {
    display: flex;
    align-items: baseline;
    gap: 12px;
  }
  /* What was dropped is a file or a folder name, so mono, like every other path in the app. */
  .source-name {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-secondary);
    color: var(--text-1);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .source-status {
    flex-shrink: 0;
    font-size: var(--fs-secondary);
    color: var(--text-2);
  }
  .bad {
    color: var(--danger);
  }
  .source-message {
    margin: 4px 0 0;
    font-size: var(--fs-secondary);
    line-height: var(--lh-prose);
    color: var(--text-2);
  }
  .source-message.bad {
    color: var(--danger);
  }
  .bar {
    height: 3px;
    margin-top: 6px;
    border-radius: 2px;
    background: var(--surface-2);
    overflow: hidden;
  }
  .bar-fill {
    height: 100%;
    background: var(--accent);
    transition: width var(--t-fast) var(--ease);
  }
  .charts {
    margin-top: 6px;
  }
  .chart {
    display: flex;
    align-items: baseline;
    gap: 10px;
    padding: 5px 0;
  }
  /* The outcome is said in a word, and the colour only repeats it. */
  .outcome {
    flex-shrink: 0;
    width: 68px;
    font-size: var(--fs-caption);
    letter-spacing: var(--ls-caps);
    text-transform: uppercase;
  }
  .outcome.imported {
    color: var(--success);
  }
  .outcome.skipped {
    color: var(--warning);
  }
  .outcome.refused {
    color: var(--danger);
  }
  .chart-body {
    display: flex;
    flex-direction: column;
    min-width: 0;
    gap: 1px;
  }
  .chart-label {
    font-size: var(--fs-secondary);
    color: var(--text-1);
  }
  .chart-message,
  .chart-problems {
    font-size: var(--fs-secondary);
    line-height: var(--lh-prose);
    color: var(--text-2);
  }
  .chart-path {
    font-size: var(--fs-caption);
    color: var(--text-3);
    overflow-wrap: anywhere;
  }
  .more {
    margin: 4px 0 0 78px;
    font-size: var(--fs-secondary);
    color: var(--text-3);
  }
  .source-actions {
    margin: 6px 0 0 78px;
  }
  .foot {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    padding: 12px 20px 14px;
    border-top: 1px solid var(--hairline);
  }
  .btn-primary {
    border: 0;
    border-radius: var(--radius-sm);
    background: var(--accent-grad);
    color: #fff;
    font-weight: 600;
    font-size: var(--fs-secondary);
    font-family: var(--font-ui);
    padding: 6px 14px;
    cursor: pointer;
    transition: filter var(--t-fast) var(--ease);
  }
  .btn-primary:hover {
    filter: brightness(1.12);
  }
</style>
