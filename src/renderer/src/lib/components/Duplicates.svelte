<script lang="ts">
  import { toCsv } from '../../../../shared/csv'
  import {
    PLAY_HISTORY_PROMISE,
    TRASH_PROMISE,
    removalMessage,
    type ChartRemoval
  } from '../../../../shared/chart-removal'
  import {
    assetsHeld,
    assetsOnlyHere,
    DUPLICATE_TIERS,
    sparePlan,
    type DuplicateCopy,
    type DuplicateTierId
  } from '../../../../shared/duplicates'
  import { fallbackChartName, formatBytes, stripRichText } from '../../../../shared/format'
  import { encore } from '../stores/bridge'
  import { dropDuplicateCopy, duplicates, duplicatesError } from '../stores/duplicates'
  import Icon from './Icon.svelte'

  /**
   * What the library holds more than one copy of.
   *
   * A destination of its own rather than a card inside the issue report, and deliberately not one
   * of its rows: an issue is something wrong with a chart, and two of these three tiers are not
   * wrong with anything. It also comes from a different place. The issue scan walks the filesystem
   * on a button press and takes seconds; this is two grouped queries over the catalog, read once
   * per launch by the store below, so there is no button to press and no progress to report.
   *
   * **Every copy can be removed, and the confirmation says what that costs.** It is different in
   * each tier. In the first the notes are byte for byte the same, so at most some art or a video
   * goes. In the second a different version of the chart goes, and in the third a different chart
   * by somebody else. Removing used to be offered in the first tier alone, which on a library
   * with no byte-identical copies left a list of duplicates and nothing to do about them.
   *
   * **Nothing is chosen for the user, with one exception that loses nothing.** The button that
   * clears every spare copy at once covers only sets of the same chart file, and in each only
   * when one copy already holds everything the others do (`sparePlan`). It lists what it keeps
   * and what goes before it runs. Any set where each copy has something of its own is left out.
   */

  /**
   * `embedded` is Health mounting this as the body of its Duplicates section. The section's own
   * heading names it and counts it, so the page title and the one-line summary are left out and
   * the padding is the section's. Everything else is the same report with the same rules, which
   * is the point of mounting it and not writing a second one.
   */
  let { embedded = false }: { embedded?: boolean } = $props()

  /**
   * Groups drawn per tier before the rest are folded behind a button.
   *
   * A library that has been collected for years can report alternate charts in the hundreds, and
   * a page of six hundred expanded groups is a scroll nobody finishes. The export carries every
   * one of them; this bounds the DOM, not the data.
   */
  const GROUPS_SHOWN = 25

  // Both read from the launch-wide store, so the sidebar's count and this page are the same
  // report and cannot disagree about what is installed twice.
  const report = $derived($duplicates)
  const loadError = $derived($duplicatesError)
  /** Which tiers have been expanded past GROUPS_SHOWN. */
  let expanded = $state<DuplicateTierId[]>([])
  /** Why a reveal failed, against the path that failed. Empty is the normal state. */
  let revealErrors = $state.raw<Record<string, string>>({})
  /**
   * The one copy whose removal is being confirmed, by path. Never more than one.
   *
   * The confirmation is an inline panel rather than a second press on a re-labelled button,
   * because it has to name the chart, say where the copy is, and list what that copy holds that
   * the others do not. None of that fits on a button, and all of it is the part the user is
   * meant to read before pressing anything.
   */
  let confirming = $state<string | null>(null)
  /** Whether the "remove every spare copy" confirmation is open. */
  let confirmingAll = $state(false)
  /** How far that run has got, or null when none is going. */
  let clearing = $state<{ done: number; of: number } | null>(null)
  /** Set by Stop: the copy being moved finishes, and none after it starts. */
  let stopClearing = false
  /** The path currently being removed, so its buttons can say so and cannot be pressed twice. */
  let removing = $state<string | null>(null)
  /** Why a removal failed, against the path that failed. The chart and its row are untouched. */
  let removeErrors = $state.raw<Record<string, string>>({})
  /** What the last removal did, kept on screen until the next one. */
  let removed = $state<string | null>(null)

  type CsvState =
    | { status: 'saved'; path: string }
    | { status: 'canceled' }
    | { status: 'error'; message: string }
    | null
  let csvState = $state<CsvState>(null)

  const asMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

  /**
   * Copies that could be removed without losing a chart: every copy past the first in each
   * identical group.
   *
   * Counted for tier 1 alone. The other two tiers have no such number, because there is nothing
   * about them that is spare, and inventing one for the summary would be the whole mistake this
   * report is arranged to avoid.
   */
  const redundantCopies = $derived(
    (report?.identical ?? []).reduce((total, group) => total + group.copies.length - 1, 0)
  )

  const identicalCharts = $derived(
    (report?.identical ?? []).reduce((total, group) => total + group.copies.length, 0)
  )

  /** Every copy that can go without losing a file any other copy lacks. */
  const spares = $derived(sparePlan(report?.identical ?? []))
  const spareCount = $derived(spares.reduce((total, set) => total + set.remove.length, 0))

  const anything = $derived(
    report !== null &&
      (report.identical.length > 0 || report.versions.length > 0 || report.alternates.length > 0)
  )

  /** The one-line answer, which is the only thing on screen until the panel is opened. */
  const summary = $derived.by(() => {
    if (report === null) return null
    if (!anything) return 'Nothing in your library is installed twice.'
    const parts: string[] = []
    if (report.identical.length > 0) {
      parts.push(
        `${identicalCharts} charts are the same chart file (${redundantCopies} ` +
          `${redundantCopies === 1 ? 'copy is' : 'copies are'} spare)`
      )
    }
    if (report.versions.length > 0) {
      parts.push(
        `${report.versions.length} ${report.versions.length === 1 ? 'chart is' : 'charts are'} installed at more than one version`
      )
    }
    if (report.alternates.length > 0) {
      parts.push(
        `${report.alternates.length} ${report.alternates.length === 1 ? 'song has' : 'songs have'} charts by more than one charter`
      )
    }
    return `${parts.join('. ')}.`
  })

  /** The copy's own folder or file, which is what tells two copies apart. */
  const leafOf = (path: string): string => path.split(/[\\/]/).pop() ?? path

  /** Size, notes and date, as far as each is known. */
  function factsOf(copy: DuplicateCopy): string {
    return [
      copy.noteTotal === null ? null : `${copy.noteTotal.toLocaleString()} notes`,
      copy.sizeBytes === null ? null : formatBytes(copy.sizeBytes),
      `modified ${new Date(copy.modifiedTime).toLocaleDateString()}`
    ]
      .filter(Boolean)
      .join(' · ')
  }

  /** What one removal costs, by which list the copy is in. */
  function costOf(tier: DuplicateTierId, only: string[]): string {
    const lost =
      only.length > 0
        ? ` It is the only copy here with ${sentenceList(only)}, and that goes with it.`
        : ''
    if (tier === 'identical') {
      return lost || ' Everything this copy holds is in another copy as well.'
    }
    if (tier === 'versions') {
      return ` This version goes and the other stays. A score is recorded against the version it was set on.${lost}`
    }
    return ` This is this charter's own chart, and the other one is a different chart.${lost}`
  }

  function toggleExpanded(tier: DuplicateTierId): void {
    expanded = expanded.includes(tier) ? expanded.filter((t) => t !== tier) : [...expanded, tier]
  }

  function shown<T>(tier: DuplicateTierId, groups: T[]): T[] {
    return expanded.includes(tier) ? groups : groups.slice(0, GROUPS_SHOWN)
  }

  function tierMeta(id: DuplicateTierId): { title: string; blurb: string } {
    // Non-null by construction: DUPLICATE_TIERS carries an entry for every DuplicateTierId, and
    // the type is what keeps the two in step. The fallback keeps this total without an assertion.
    return DUPLICATE_TIERS.find((t) => t.id === id) ?? { title: id, blurb: '' }
  }

  /** `a`, `a and b`, `a, b and c`. The asset lists are at most four items long. */
  function sentenceList(items: string[]): string {
    if (items.length < 2) return items.join('')
    return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
  }

  function copyLabel(copy: DuplicateCopy): string {
    const title = stripRichText(copy.name)
    const artist = stripRichText(copy.artist)
    if (title && artist) return `${artist} - ${title}`
    if (title) return title
    // Falls back to reading a name out of the path, the same way the rest of the app does for a
    // chart whose song.ini gave it none.
    return fallbackChartName(copy.path)
  }

  /**
   * Open one copy in the system file manager.
   *
   * The whole of what this view does about a duplicate, on purpose: it puts the user in front of
   * both copies in the place where deleting one is their decision, made with their own file
   * manager's confirmation and their own undo.
   */
  async function reveal(path: string): Promise<void> {
    revealErrors = Object.fromEntries(Object.entries(revealErrors).filter(([p]) => p !== path))
    try {
      await encore().chartReveal(path)
    } catch (err) {
      revealErrors = { ...revealErrors, [path]: asMessage(err) }
    }
  }

  /**
   * Move one copy to the Trash, after the user has confirmed that copy by name.
   *
   * The failure path is the point: if the trash refuses, nothing about the library has changed,
   * so the copy stays exactly where it is on screen with the reason beside it. There is no
   * second attempt that deletes instead.
   */
  async function remove(copy: DuplicateCopy): Promise<void> {
    confirming = null
    removing = copy.path
    removeErrors = Object.fromEntries(Object.entries(removeErrors).filter(([p]) => p !== copy.path))
    try {
      const result: ChartRemoval = await encore().chartRemove(copy.path)
      removed = removalMessage(result.outcome, copyLabel(copy))
      dropDuplicateCopy(copy.path)
    } catch (err) {
      removeErrors = { ...removeErrors, [copy.path]: asMessage(err) }
    } finally {
      removing = null
    }
  }

  /**
   * Move every spare copy to the Trash, one at a time, from the plan that was on screen.
   *
   * A copy that will not go is reported against its own row and does not stop the rest: the sets
   * are independent, and each keeps its keeper whatever happens to another.
   */
  async function removeSpares(): Promise<void> {
    const paths = spares.flatMap((set) => set.remove)
    confirmingAll = false
    stopClearing = false
    clearing = { done: 0, of: paths.length }
    let gone = 0
    for (const copy of paths) {
      if (stopClearing) break
      try {
        await encore().chartRemove(copy.path)
        dropDuplicateCopy(copy.path)
        gone += 1
      } catch (err) {
        removeErrors = { ...removeErrors, [copy.path]: asMessage(err) }
      }
      clearing = { done: clearing.done + 1, of: paths.length }
    }
    clearing = null
    const failed = paths.length - gone
    removed =
      `Moved ${gone} spare ${gone === 1 ? 'copy' : 'copies'} to the Trash.` +
      (failed > 0 ? ` ${failed} still in your library.` : '')
  }

  /**
   * Every group in the report, flattened one row per copy.
   *
   * Exports the whole report rather than what is on screen, unlike the issue export: the caps
   * here are a rendering budget rather than a filter the user chose, so a file that stopped at
   * the twenty-fifth group would be missing rows for a reason nobody asked for. The tier is the
   * first column, so the file can be read back without having to infer which list a row was in.
   *
   * The names go out raw, unlike everywhere they are drawn. This file is a record of what the
   * charts say, sat next to their paths and Clone Hero checksums so it can be joined against a
   * library; a name Encore had quietly rewritten would match neither the song.ini it came from
   * nor the catalog, and stripRichText cannot be undone to recover the original.
   */
  async function exportCsv(): Promise<void> {
    if (report === null) return
    csvState = null
    const rows: string[][] = [
      ['tier', 'group', 'artist', 'title', 'charter', 'chartType', 'path', 'cloneHeroChecksum']
    ]
    const push = (tier: string, group: string, copy: DuplicateCopy): void => {
      rows.push([
        tier,
        group,
        copy.artist ?? '',
        copy.name ?? '',
        copy.charter ?? '',
        copy.chartType,
        copy.path,
        copy.cloneHeroChecksum ?? ''
      ])
    }
    for (const group of report.identical) {
      for (const copy of group.copies) push('identical', group.checksum, copy)
    }
    for (const group of report.versions) {
      for (const copy of group.copies) {
        push('versions', `${group.artist} - ${group.name} [${group.charter}]`, copy)
      }
    }
    for (const group of report.alternates) {
      for (const charter of group.charters) {
        for (const copy of charter.copies) {
          push('alternates', `${group.artist} - ${group.name}`, copy)
        }
      }
    }
    try {
      const path = await encore().saveTextFile({
        defaultName: 'encore-duplicates.csv',
        content: toCsv(rows)
      })
      csvState = path === null ? { status: 'canceled' } : { status: 'saved', path }
    } catch (err) {
      csvState = { status: 'error', message: asMessage(err) }
    }
  }
</script>

<div class="dupes" class:embedded>
  {#if !embedded}
    <h1 class="d-title">Duplicate charts</h1>
  {/if}
  {#if report === null && loadError === null}
    <p class="d-sum">Reading the catalog…</p>
  {:else if loadError !== null}
    <p class="d-sum" role="alert">Could not be read: {loadError}</p>
  {:else if !embedded}
    <p class="d-sum">{summary}</p>
  {/if}

  <!-- Said whenever it is not zero, and above the lists rather than under them: without it "no
       identical copies" reads as a finding, when on a catalogue scanned by an older build it
       means the comparison had nothing to work with. -->
  {#if report !== null && report.unidentifiedCharts > 0}
    <p class="d-note">
      {report.unidentifiedCharts} of your {report.totalCharts} charts carry no chart ID yet and are not
      compared here. Scanning your library again fills those in.
    </p>
  {/if}

  <!-- Outside the block below on purpose. Removing the last spare copy empties the lists, and a
       line reporting that removal that vanished with them would leave the only trace of what just
       happened being a list that is no longer there. -->
  {#if removed}
    <p class="d-sum" role="status">{removed}</p>
  {/if}

  {#if report !== null && anything}
    {#if clearing !== null}
      <div class="sweep" role="status">
        <p class="sw-say">
          Removing {Math.min(clearing.done + 1, clearing.of)} of {clearing.of} spare copies…
        </p>
        <button class="btn" onclick={() => (stopClearing = true)}>Stop</button>
      </div>
    {:else if spareCount > 0}
      <div class="sweep">
        <p class="sw-say">
          {spareCount}
          {spareCount === 1 ? 'copy adds' : 'copies add'} nothing: another copy has the same notes and
          every file this one has.
        </p>
        <button
          class="btn act"
          disabled={removing !== null}
          aria-expanded={confirmingAll}
          onclick={() => (confirmingAll = !confirmingAll)}
        >
          Remove {spareCount} spare {spareCount === 1 ? 'copy' : 'copies'}
        </button>
      </div>
      {#if confirmingAll}
        <div class="confirm">
          <p class="cf-text">
            {TRASH_PROMISE}
            {PLAY_HISTORY_PROMISE}
          </p>
          <ul class="cf-list">
            {#each spares as set (set.keep.path)}
              <li>
                <span class="cf-name">{copyLabel(set.keep)}</span>
                <span class="cf-path">Keeps {set.keep.path}</span>
                {#each set.remove as copy (copy.path)}
                  <span class="cf-path">Removes {copy.path}</span>
                {/each}
              </li>
            {/each}
          </ul>
          <div class="cf-buttons">
            <button class="btn" onclick={() => void removeSpares()}>
              Move {spareCount} to Trash
            </button>
            <button class="btn ghost" onclick={() => (confirmingAll = false)}>Keep them</button>
          </div>
        </div>
      {/if}
    {/if}

    {#if report.identical.length > 0}
      <div class="tier" data-tier="identical">
        {@render tierHead('identical', report.identical.length)}
        {#each shown('identical', report.identical) as group (group.checksum)}
          <div class="group">
            <p class="g-head"><span class="g-name">{copyLabel(group.copies[0])}</span></p>
            {#each group.copies as copy (copy.path)}
              {@render copyRow(copy, group.copies, 'identical')}
            {/each}
          </div>
        {/each}
        {@render moreButton('identical', report.identical.length)}
      </div>
    {/if}

    {#if report.versions.length > 0}
      <div class="tier" data-tier="versions">
        {@render tierHead('versions', report.versions.length)}
        {#each shown('versions', report.versions) as group (`${group.artist}/${group.name}/${group.charter}`)}
          <div class="group">
            <p class="g-head">
              <span class="g-name">{stripRichText(group.artist)} - {stripRichText(group.name)}</span
              >
              <span class="g-by">charted by {stripRichText(group.charter)}</span>
              {#if group.unknownCount > 0}
                <span class="g-by">{group.unknownCount} not compared</span>
              {/if}
            </p>
            {#each group.copies as copy (copy.path)}
              {@render copyRow(copy, group.copies, 'versions')}
            {/each}
          </div>
        {/each}
        {@render moreButton('versions', report.versions.length)}
      </div>
    {/if}

    <!-- Tier 3, and closed until asked for. Several charters charting one song is a normal thing
         to have, so it is here to explain the song showing up twice and not to be worked through. -->
    {#if report.alternates.length > 0}
      <details class="tier" data-tier="alternates">
        <summary>{@render tierHead('alternates', report.alternates.length)}</summary>
        {#each shown('alternates', report.alternates) as group (`${group.artist}/${group.name}`)}
          {@const copies = group.charters.flatMap((charter) => charter.copies)}
          <div class="group">
            <p class="g-head">
              <span class="g-name">{stripRichText(group.artist)} - {stripRichText(group.name)}</span
              >
            </p>
            {#each copies as copy (copy.path)}
              {@render copyRow(copy, copies, 'alternates')}
            {/each}
          </div>
        {/each}
        {@render moreButton('alternates', report.alternates.length)}
      </details>
    {/if}

    <div class="foot">
      <button class="btn ghost" onclick={() => void exportCsv()}>Export this list as CSV</button>
      {#if csvState}
        <span class="foot-say" role="status">
          {#if csvState.status === 'saved'}
            Saved {csvState.path}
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

{#snippet tierHead(id: DuplicateTierId, n: number)}
  {@const meta = tierMeta(id)}
  <span class="t-head">
    <span class="t-title" role="heading" aria-level="3">{meta.title}</span>
    <span class="t-count">{n.toLocaleString()}</span>
    <span class="t-blurb">{meta.blurb}</span>
  </span>
{/snippet}

<!-- One copy: what it is called on disk, what tells it from the others, and the two things that
     can be done with it. `group` is what lets the row say which of its files no other copy has,
     which is the fact that makes a removal safe to decide from a screen. -->
{#snippet copyRow(copy: DuplicateCopy, group: DuplicateCopy[], tier: DuplicateTierId)}
  {@const held = assetsHeld(copy)}
  {@const only = assetsOnlyHere(copy, group)}
  <div class="copy">
    <div class="c-main">
      <span class="c-name" title={copy.path}>
        {tier === 'alternates' ? `By ${stripRichText(copy.charter)}` : leafOf(copy.path)}
      </span>
      <span class="c-facts">{factsOf(copy)}</span>
    </div>
    <p class="c-holds">
      {held.length > 0 ? `Has ${sentenceList(held)}` : 'No art, video, background or lyrics'}
      {#if only.length > 0}
        <span class="c-only">Only copy with {sentenceList(only)}</span>
      {/if}
    </p>
    <div class="c-acts">
      <button
        class="btn"
        aria-label={`Remove this copy: ${copy.path}`}
        aria-expanded={confirming === copy.path}
        disabled={removing !== null || clearing !== null}
        onclick={() => (confirming = confirming === copy.path ? null : copy.path)}
      >
        {removing === copy.path ? 'Removing…' : 'Remove'}
      </button>
      <button
        class="btn ghost icon"
        aria-label={`Show in folder: ${copy.path}`}
        title="Show in folder"
        onclick={() => void reveal(copy.path)}
      >
        <Icon name="folder" size={14} />
      </button>
    </div>
    {#if confirming === copy.path}
      <div class="confirm">
        <p class="cf-text">
          Remove this copy of {copyLabel(copy)}?{costOf(tier, only)}
          {TRASH_PROMISE}
          {PLAY_HISTORY_PROMISE}
        </p>
        <span class="cf-path">{copy.path}</span>
        <div class="cf-buttons">
          <button class="btn" onclick={() => void remove(copy)}>Move to Trash</button>
          <button class="btn ghost" onclick={() => (confirming = null)}>Keep it</button>
        </div>
      </div>
    {/if}
    {#if removeErrors[copy.path]}
      <!-- The chart and its catalog row are both still there. The sentence says so, because the
           user is looking at a row that did not disappear and needs to know that is the truth
           rather than a list that failed to refresh. -->
      <p class="c-error" role="alert">
        Could not move this copy to the Trash: {removeErrors[copy.path]}. It is still on disk and
        still in your library.
      </p>
    {/if}
    {#if revealErrors[copy.path]}
      <p class="c-error">{revealErrors[copy.path]}</p>
    {/if}
  </div>
{/snippet}

{#snippet moreButton(tier: DuplicateTierId, total: number)}
  {#if total > GROUPS_SHOWN}
    <button class="btn ghost t-more" onclick={() => toggleExpanded(tier)}>
      {expanded.includes(tier) ? `Show first ${GROUPS_SHOWN}` : `Show all ${total}`}
    </button>
  {/if}
{/snippet}

<style>
  .dupes {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 22px 24px 28px;
    max-width: 1320px;
    margin: 0 auto;
    /* The rows answer to this column's width and not the window's: the chart panel can take
       374px out of the view at the same window width. */
    container-type: inline-size;
  }
  /* Inside Health the section pads and the column is already capped. */
  .dupes.embedded {
    padding: 0;
    max-width: none;
    margin: 0;
  }
  .d-title {
    margin: 0;
    font-size: var(--fs-heading);
    line-height: var(--lh-display);
    letter-spacing: var(--ls-tight);
    font-weight: 700;
    color: var(--text-1);
  }
  .d-sum,
  .d-note {
    margin: 0;
    max-width: 78ch;
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-2);
    overflow-wrap: anywhere;
  }
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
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
  .sweep {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 14px;
    padding: 10px 12px;
    border: 1px solid var(--border-1);
    border-radius: var(--radius-sm);
    background: var(--ground-4);
  }
  .sw-say {
    flex: 1 1 260px;
    margin: 0;
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-2);
  }
  .tier {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  details.tier {
    display: block;
  }
  details.tier > .group,
  details.tier > .t-more {
    margin-top: 8px;
  }
  details.tier > summary {
    cursor: pointer;
    color: var(--text-3);
  }
  details.tier .t-head {
    display: inline-flex;
    width: calc(100% - 20px);
    vertical-align: top;
  }
  .t-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 8px;
  }
  .t-title {
    font-size: var(--fs-body);
    font-weight: 600;
    line-height: var(--lh-tight);
    color: var(--text-1);
  }
  .t-count {
    font-size: var(--fs-secondary);
    font-variant-numeric: tabular-nums;
    color: var(--text-3);
  }
  .t-blurb {
    flex: 1 1 260px;
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-3);
  }
  .group {
    padding: 9px 12px 4px;
    border: 1px solid var(--border-1);
    border-radius: var(--radius-sm);
    background: var(--ground-2);
  }
  .g-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 8px;
    margin: 0 0 3px;
  }
  .g-name {
    font-size: var(--fs-body);
    font-weight: 600;
    line-height: var(--lh-tight);
    color: var(--text-1);
  }
  .g-by {
    font-size: var(--fs-caption);
    color: var(--text-3);
  }
  .copy {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 14px;
    padding: 6px 0;
    border-top: 1px solid var(--row-rule);
  }
  .c-main {
    flex: 1 1 240px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .c-name {
    font-size: var(--fs-secondary);
    line-height: var(--lh-tight);
    color: var(--text-1);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .c-facts {
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    font-variant-numeric: tabular-nums;
    color: var(--text-3);
  }
  .c-holds {
    flex: 1 1 220px;
    display: flex;
    flex-direction: column;
    gap: 1px;
    margin: 0;
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-2);
  }
  /* A sentence first and a colour second: this is the fact a removal turns on. */
  .c-only {
    font-size: var(--fs-caption);
    color: var(--warning);
  }
  .c-acts {
    flex: none;
    display: flex;
    gap: 6px;
    margin-left: auto;
  }
  .c-error {
    flex-basis: 100%;
    margin: 0;
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--danger);
    overflow-wrap: anywhere;
  }
  .confirm {
    flex-basis: 100%;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 11px 13px;
    border: 1px solid var(--border-2);
    border-radius: var(--radius-sm);
    background: var(--ground-4);
  }
  .cf-text {
    margin: 0;
    max-width: 78ch;
    font-size: var(--fs-secondary);
    line-height: var(--lh-prose);
    color: var(--text-2);
  }
  .cf-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-height: 280px;
    margin: 0;
    padding: 0;
    overflow-y: auto;
    list-style: none;
  }
  .cf-list li {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .cf-name {
    font-size: var(--fs-secondary);
    font-weight: 600;
    color: var(--text-1);
  }
  .cf-path {
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-3);
    overflow-wrap: anywhere;
  }
  .cf-buttons {
    display: flex;
    gap: 8px;
  }
  .t-more {
    align-self: flex-start;
  }
  .foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
  }
  .foot-say {
    min-width: 0;
    font-size: var(--fs-caption);
    color: var(--text-3);
    overflow-wrap: anywhere;
  }
</style>
