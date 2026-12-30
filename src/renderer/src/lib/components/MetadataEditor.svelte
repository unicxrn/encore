<script lang="ts">
  import { SvelteSet } from 'svelte/reactivity'
  import { encore } from '../stores/bridge'
  import { artUrl } from '../../../../shared/art'
  import { fallbackChartName } from '../../../../shared/format'
  import {
    chartListsPhrase,
    describeChartListMove,
    sameChart,
    chartKey
  } from '../../../../shared/chart-key'
  import { favouriteIds, isFavourited, reloadFavourites } from '../stores/favourites'
  import { setlists, setlistsWith, reloadSetlists } from '../stores/setlists'
  import {
    GAMEPLAY_KEYS_NOTE,
    METADATA_FIELDS,
    yearRefusal,
    type ChartMetadataFields,
    type EditableIniKey
  } from '../../../../shared/metadata-fields'
  import type { ChartMetadataRead } from '../../../../main/metadata/edit'
  import type { ChartRecord } from '../../../../shared/schemas'

  /**
   * The metadata editor: the one place in Encore where what the user typed is written into a
   * chart they own.
   *
   * ## What it is the answer to
   *
   * The Issues view finds `missingValue` and deliberately refuses to repair it. Its own words
   * are that a Chorus entry matched by exact hash is this same upload carrying the same blank,
   * and for a difficulty rating it goes further: "Only the person who charted it can say how hard
   * it is, so Encore cannot fill it in." That is true of the ratings and it is NOT true of the
   * album, the year or the artist's spelling, which the person who owns the chart knows. This
   * view is that gap and nothing wider, which is why it offers six fields and not thirty. See
   * shared/metadata-fields.ts for how the six were chosen.
   *
   * ## The seven it will not offer
   *
   * `getChartHash` mixes seven gameplay keys into what Clone Hero matches charts between players
   * by, and this form REFUSES them rather than warning about them. Three reasons, in order:
   * `assertKeyIsNotHashed` in main already throws on them, so a form that offered a text box
   * would be offering a control whose save cannot succeed; the cost of getting one wrong is paid
   * socially, weeks later, in a lobby, with nothing to trace it back to; and a confirmation
   * dialog is a thing people click through, which is not a suitable last line of defence for a
   * chart there is no copy of.
   *
   * They are SHOWN, read-only, with the sentence saying why, because the alternative is a form
   * that silently lacks them and a user who goes looking for the setting that turns them on. That
   * is the same decision `unrepairableNote` made for the two Issues rows that look repairable and
   * are not, and it is worded to agree with them.
   *
   * ## One chart at a time
   *
   * There is no batch here, and that is a decision rather than an omission. Five of the six
   * fields (title, album, year, genre, charter) are per-chart values a batch could only overwrite
   * with one shared string, which is a way of making a library wrong faster. The sixth, the
   * artist's spelling, is the one genuinely batch-shaped case, and nothing in this repo measures
   * how many charts a rename would touch: the catalog records spelling variants as separate
   * `catalog:facets` entries rather than as a finding, so there is no count to size the feature
   * against. Re-open it on that measurement.
   *
   * ## Props
   *
   * `chart` opens the editor on a chart something else already chose, which is what Library's
   * Edit metadata does. Null, which is what the nav entry passes, opens the finder instead.
   * `onSaved` hands back the chart's re-indexed catalog row, so a caller holding a list can
   * refresh the row the user just corrected without a scan.
   */
  let {
    chart = null,
    onSaved
  }: {
    chart?: ChartRecord | null
    onSaved?: (record: ChartRecord) => void
  } = $props()

  /**
   * The chart being edited: the prop, until the finder picks something else.
   *
   * A writable `$derived` rather than state seeded once, so a caller that later hands in a
   * DIFFERENT chart re-opens the editor on it, and so the finder's own choice survives every
   * re-render in between. The plain `$state(chart)` form would ignore the second chart; a
   * `$state` kept in step by an `$effect` would draw the finder for one frame on a mount that
   * already knows which chart it is about.
   */
  let chosen = $derived(chart)

  let read = $state<ChartMetadataRead | null>(null)
  let loadError = $state<string | null>(null)
  let loading = $state(false)

  /** What is in the boxes. Seeded from the file, and compared against it to find what changed. */
  let draft = $state<ChartMetadataFields | null>(null)

  let saving = $state(false)
  let saveError = $state<string | null>(null)
  /** What the last successful save changed, for the line that confirms it. Null before any. */
  let savedFields = $state<EditableIniKey[] | null>(null)
  /**
   * What the last successful save did to the user's favourites and setlists, or null.
   *
   * Kept beside `savedFields` rather than folded into it, because it is the answer to a different
   * question: that one says what the chart now holds, this one says what moved somewhere else.
   */
  let movedLists = $state<string | null>(null)

  $effect(() => {
    const target = chosen
    read = null
    draft = null
    loadError = null
    saveError = null
    savedFields = null
    movedLists = null
    let stale = false
    const abandon = (): void => {
      stale = true
    }
    if (target === null) return abandon
    loading = true
    encore()
      .chartReadMetadata({ path: target.path, chartType: target.chartType })
      .then((answer) => {
        // The chart changed while the read was in flight: discard it, or the form would fill
        // with one chart's values under another chart's name.
        if (stale) return
        read = answer
        draft = { ...answer.fields }
      })
      .catch((err: unknown) => {
        if (!stale) loadError = err instanceof Error ? err.message : String(err)
      })
      .finally(() => {
        if (!stale) loading = false
      })
    return abandon
  })

  /** Only what the user changed. A key absent here is a line the ini editor never looks at. */
  const dirty = $derived.by<EditableIniKey[]>(() => {
    const onDisk = read
    const typed = draft
    if (onDisk === null || typed === null) return []
    return METADATA_FIELDS.map((field) => field.key).filter(
      (key) => typed[key].trim() !== onDisk.fields[key].trim()
    )
  })

  /** The one field with a shape the catalog cannot hold anything else in. See `yearRefusal`. */
  const yearProblem = $derived(draft === null ? null : yearRefusal(draft.year))

  /**
   * The lists this chart is on, named, while what is typed would rename it out from under them.
   *
   * Three of the six boxes above are the three fields a favourite and a setlist entry are keyed by
   * (shared/chart-key.ts), so editing any of them renames the thing those rows name. Main moves
   * them with the chart and the line under the button says what it moved, but a warning BEFORE the
   * press is what stops the user having to undo an edit to find out. Null when nothing would move:
   * when the three fields are untouched, when the edit is a change of case only, which every one of
   * these comparisons ignores anyway, and when the chart is on no list.
   *
   * Read off the FILE rather than off the catalog row, because the file is what the boxes hold and
   * a row can lag it by a scan.
   */
  const listsAtStake = $derived.by(() => {
    const onDisk = read
    const typed = draft
    if (onDisk === null || typed === null) return null
    const from = chartKey(onDisk.fields)
    if (sameChart(from, chartKey(typed))) return null
    return chartListsPhrase(
      isFavourited($favouriteIds, from),
      [...setlistsWith($setlists, from)].map(
        (id) => $setlists.find((list) => list.id === id)?.name ?? ''
      )
    )
  })

  const canSave = $derived(
    read !== null && read.refusal === null && dirty.length > 0 && yearProblem === null && !saving
  )

  async function save(): Promise<void> {
    if (draft === null || chosen === null || !canSave) return
    const fields: Partial<ChartMetadataFields> = {}
    for (const key of dirty) fields[key] = draft[key].trim()
    saving = true
    saveError = null
    savedFields = null
    movedLists = null
    try {
      const result = await encore().chartWriteMetadata({
        path: chosen.path,
        chartType: chosen.chartType,
        fields
      })
      savedFields = result.changed
      movedLists = describeChartListMove(result.listMove)
      // The two stores hold what main had BEFORE this save, and a save that renamed the chart has
      // just moved rows in both. Re-read them, or the heart on the rail would keep drawing the old
      // title as the favourited one until the next launch. Only when something actually moved:
      // most saves touch no list at all, and two IPC calls per album correction is noise.
      if (result.listMove !== null && result.listMove !== undefined) {
        await Promise.all([reloadFavourites(), reloadSetlists()])
      }
      // Re-read rather than assuming: the file is the authority, and the values it now holds are
      // what the next save has to diff against. An assumed state would let a second save send a
      // field the first one had already written.
      const fresh = await encore().chartReadMetadata({
        path: chosen.path,
        chartType: chosen.chartType
      })
      read = fresh
      draft = { ...fresh.fields }
      // `chosen` is deliberately NOT replaced with the fresh row. It is what the load effect
      // keys on, so assigning a new object would re-run the read, and with it wipe the line that
      // just said what was saved. The heading reads its title off `read` instead, which is the
      // file rather than a row that may lag it.
      if (result.record !== null) onSaved?.(result.record)
    } catch (err) {
      // The message from main, verbatim. Every refusal it can produce is already a sentence
      // written for this screen: a chart that has moved, an archive that packs its own song.ini,
      // a write that failed, a hash that moved.
      saveError = err instanceof Error ? err.message : String(err)
    } finally {
      saving = false
    }
  }

  function revert(): void {
    if (read === null) return
    draft = { ...read.fields }
    saveError = null
    savedFields = null
    movedLists = null
  }

  // ── the finder ─────────────────────────────────────────────────────────────
  /**
   * Choosing a chart from inside the view, because the nav entry arrives with none.
   *
   * A search over the catalog rather than a list of the whole library: the reference library runs
   * to 219 charts and a real one to thousands, and somebody who came here is thinking of one
   * chart in particular. `catalog:query` is a read the app already makes on every Installed page.
   */
  const FINDER_LIMIT = 25
  let query = $state('')
  let results = $state<ChartRecord[]>([])
  let searching = $state(false)
  let searchError = $state<string | null>(null)
  let searched = $state(false)

  $effect(() => {
    const term = query.trim()
    let stale = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const abandon = (): void => {
      stale = true
      clearTimeout(timer)
    }
    if (chosen !== null) return abandon
    searchError = null
    if (term === '') {
      results = []
      searched = false
      return abandon
    }
    searching = true
    // A short wait, so a five-letter artist is one query rather than five. The catalog is local
    // and fast, but the list redrawing under a typist's fingers is the cost worth avoiding.
    timer = setTimeout(() => {
      encore()
        .catalogQuery({ search: term, limit: FINDER_LIMIT })
        .then((rows) => {
          if (stale) return
          results = rows
          searched = true
        })
        .catch((err: unknown) => {
          if (!stale) searchError = err instanceof Error ? err.message : String(err)
        })
        .finally(() => {
          if (!stale) searching = false
        })
    }, 200)
    return abandon
  })

  function choose(record: ChartRecord): void {
    chosen = record
    query = ''
    results = []
    searched = false
  }

  function clearChart(): void {
    chosen = null
  }

  /**
   * The heading, read off the FILE once it has been read and off the catalog row until then.
   *
   * The row is what the finder listed and can lag the chart by a scan; the file is what the form
   * below is editing. Taking the heading from the row would leave a saved title corrected in the
   * box and stale two lines above it.
   */
  const title = $derived.by(() => {
    if (chosen === null) return ''
    return read?.fields.name || chosen.name || fallbackChartName(chosen.path)
  })
  const subtitle = $derived.by(() => {
    if (chosen === null) return ''
    const parts =
      read === null ? [chosen.artist, chosen.album] : [read.fields.artist, read.fields.album]
    return parts.filter(Boolean).join(' · ')
  })

  /** "Artist", "Artist and Year", "Artist, Album and Year". */
  const listed = (names: string[]): string =>
    names.length <= 1
      ? (names[0] ?? '')
      : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`

  const savedLine = $derived.by(() => {
    if (savedFields === null) return null
    if (savedFields.length === 0) return 'Nothing to change: the chart already said this.'
    const names = listed(
      savedFields.map((key) => METADATA_FIELDS.find((field) => field.key === key)?.label ?? key)
    )
    return `Saved. ${names} ${savedFields.length === 1 ? 'is' : 'are'} now what this chart says.`
  })

  /**
   * Covers that failed to load, by hash, so a row or the sheet draws its placeholder instead of
   * the engine's broken-image mark. Keyed on the hash and not the chart: two charts from one
   * album share a cover, and one failure answers for both.
   */
  const artFailed = new SvelteSet<string>()
  const coverOf = (record: ChartRecord): string | null =>
    record.albumArtMd5 && !artFailed.has(record.albumArtMd5) ? artUrl(record.albumArtMd5) : null

  /** What one finder row says under its title: the song's own details, charter apart. */
  const rowDetails = (record: ChartRecord): string =>
    [record.artist, record.album, record.year, record.genre].filter(Boolean).join(' · ')

  /**
   * How many charts the finder is showing, and whether that is all of them.
   *
   * The query asks for 25, so a full page is "the first 25" and not "25": a count that reads as
   * a total would tell somebody whose chart is the 26th that it is not in the library.
   */
  const tally = $derived.by(() => {
    if (results.length === 0) return ''
    if (results.length >= FINDER_LIMIT) return `First ${FINDER_LIMIT} matches`
    return results.length === 1 ? '1 match' : `${results.length} matches`
  })

  /**
   * What pressing Save will do, said beside the button before it is pressed.
   *
   * The fields by name, because a save carries only what changed and the user should be able to
   * check that list against what they meant to type. The destination, because the two chart
   * shapes are written differently: a folder has a file edited in place, and a `.sng` has no
   * file to edit, so the whole archive is rebuilt around a new header.
   */
  const pending = $derived.by(() => {
    if (read === null) return ''
    const target = read.synthetic ? 'the header' : (read.iniName ?? 'song.ini')
    const rebuild = read.synthetic ? ', and rebuilds the archive around it' : ''
    if (dirty.length === 0) {
      return read.synthetic
        ? 'No changes. A save rebuilds the archive around a new header.'
        : `No changes. A save writes ${target}.`
    }
    const names = dirty.map(
      (key) => METADATA_FIELDS.find((field) => field.key === key)?.label ?? key
    )
    return `Changes ${listed(names)} in ${target}${rebuild}.`
  })
</script>

<!--
  Two states of one page. With no chart it is a finder: a search box, then the matches as rows.
  With a chart it is a sheet: the chart's cover and identity down the left, its six fields in two
  columns on the right, and the two buttons on a bar pinned to the foot of the pane, so Save is
  on screen however far the page has scrolled.

  What is not on the page is the reasoning. Why there is no batch, why these six fields and why a
  hashed key is refused are in the comment at the top of this file and in
  shared/metadata-fields.ts; the page keeps the one sentence that explains a refusal the user
  can see, beside the values it refuses to edit.
-->
<div class="editor selectable" class:with-bar={chosen !== null}>
  <div class="page">
    <header class="head">
      <div class="titles">
        <h1>Metadata</h1>
        <span class="lede">Song details, saved into the chart's own file</span>
      </div>
      {#if chosen !== null}
        <div class="head-tools">
          <button class="btn" onclick={clearChart}>Choose another chart</button>
        </div>
      {/if}
    </header>

    {#if chosen === null}
      <div class="finder">
        <!-- Named by `aria-label` and not by a visible label: the placeholder already says what
             to type, and the box is the first and only control on the page in this state. -->
        <input
          id="metaedit-search"
          class="search"
          type="search"
          aria-label="Find a chart"
          placeholder="Find a chart by title, artist, album or charter"
          spellcheck="false"
          bind:value={query}
        />
        {#if tally}
          <span class="tally mono">{tally}</span>
        {/if}
      </div>

      {#if searchError}
        <p class="problem" role="alert">{searchError}</p>
      {:else if results.length > 0}
        <ul class="results" aria-label="Matching charts">
          {#each results as row (row.path)}
            {@const art = coverOf(row)}
            <li>
              <button class="result" onclick={() => choose(row)}>
                {#if art}
                  <!-- Decorative: the title beside it already names the chart. -->
                  <img
                    class="thumb"
                    src={art}
                    alt=""
                    loading="lazy"
                    onerror={() => row.albumArtMd5 && artFailed.add(row.albumArtMd5)}
                  />
                {:else}
                  <span class="thumb placeholder" aria-hidden="true"></span>
                {/if}
                <span class="song">
                  <span class="r-title">{row.name ?? fallbackChartName(row.path)}</span>
                  <span class="r-sub">{rowDetails(row)}</span>
                </span>
                <span class="r-charter">{row.charter ?? ''}</span>
                <span class="r-kind mono">{row.chartType === 'sng' ? '.sng' : 'Folder'}</span>
              </button>
            </li>
          {/each}
        </ul>
      {:else}
        <!-- The frame the rows arrive in, drawn before there are any, so the page has the same
             shape in all three of its quiet states. -->
        <div class="results quiet">
          {#if searching}
            <p class="empty" role="status">Searching…</p>
          {:else if searched}
            <!-- Only scanned charts can match, because the editor writes to the file a scan
                 found. The line says the half of that a user can act on. -->
            <p class="empty">
              No chart in your library matches. A chart added since the last scan is not listed.
            </p>
          {:else}
            <p class="empty">One chart at a time. Search for the one to correct.</p>
          {/if}
        </div>
      {/if}
    {:else}
      {@const cover = coverOf(chosen)}
      <div class="sheet">
        <aside class="identity" aria-label="Chart">
          {#if cover}
            <img
              class="cover"
              src={cover}
              alt=""
              onerror={() => chosen?.albumArtMd5 && artFailed.add(chosen.albumArtMd5)}
            />
          {/if}
          <div class="id-text">
            <p class="id-title">{title}</p>
            {#if subtitle}
              <p class="id-sub">{subtitle}</p>
            {/if}
            <p class="id-kind mono">
              {chosen.chartType === 'sng' ? '.sng archive' : 'Folder'}
            </p>
            <!-- Wraps rather than ellipsises: the path is the one thing here that says which
                 copy of a song this is, and there is only ever one of them on the page. -->
            <p class="id-path mono">{chosen.path}</p>
          </div>
        </aside>

        <div class="main">
          {#if loading}
            <p class="empty" role="status">Reading the chart…</p>
          {:else if loadError}
            <p class="problem" role="alert">{loadError}</p>
          {:else if read !== null && read.refusal !== null}
            <!-- Not a failed save: this chart cannot be edited at all, and saying so before
                 anything is typed is the whole reason the read carries a sentence rather than a
                 boolean. -->
            <p class="problem" role="alert">{read.refusal}</p>
          {:else if read !== null && draft !== null}
            <section class="card" aria-labelledby="metaedit-fields">
              <h2 id="metaedit-fields">Song details</h2>
              <div class="fields">
                {#each METADATA_FIELDS as field (field.key)}
                  <div class="field" class:changed={dirty.includes(field.key)}>
                    <label for="metaedit-{field.key}">{field.label}</label>
                    <!-- The hint is the placeholder: it is advice about what to type, so it is
                         shown in the empty box it is advice for and nowhere else. -->
                    <input
                      id="metaedit-{field.key}"
                      type="text"
                      maxlength="400"
                      placeholder={field.hint}
                      spellcheck="false"
                      bind:value={draft[field.key]}
                    />
                    <!-- One line under every box, always there, so a field turning dirty does
                         not move the five below it. -->
                    <div class="under">
                      {#if field.key === 'year' && yearProblem}
                        <p class="year-problem" role="alert">{yearProblem}</p>
                      {:else if dirty.includes(field.key)}
                        <!-- The old value, on screen, for as long as the new one is unsaved.
                             This is the editor's undo: there is no backup store behind a
                             metadata edit, because the value being replaced is one the user is
                             looking at rather than one Encore chose on their behalf. -->
                        <p class="was">
                          {#if read.fields[field.key]}
                            Was <span class="mono">{read.fields[field.key]}</span>
                          {:else}
                            Was empty
                          {/if}
                        </p>
                      {/if}
                    </div>
                  </div>
                {/each}
              </div>

              {#if listsAtStake}
                <!-- Before the press, not after it. Main carries the rows across either way; this
                     is so the user is not told about it for the first time by a heart that has
                     moved. -->
                <p class="warning" role="status">
                  This chart is in {listsAtStake}. Saving carries this one over to its new details.
                </p>
              {/if}
            </section>
          {/if}

          <!-- Only once the chart has been read. Before that there is nothing to list, and the
               line for a chart that sets none of the seven would be a claim about a file nobody
               has opened. -->
          {#if read !== null}
            <section class="card" aria-labelledby="metaedit-gameplay">
              <div class="card-head">
                <h2 id="metaedit-gameplay">Gameplay values</h2>
                <span class="unit mono">Read only</span>
              </div>
              {#if read.gameplay.length > 0}
                <dl class="gameplay">
                  {#each read.gameplay as entry (entry.key)}
                    <div class="g-row">
                      <dt class="mono">{entry.key}</dt>
                      <dd class="mono">{entry.value}</dd>
                    </div>
                  {/each}
                </dl>
              {:else}
                <p class="g-none">This chart leaves all seven at their defaults.</p>
              {/if}
              <p class="note">{GAMEPLAY_KEYS_NOTE}</p>
            </section>
          {/if}
        </div>
      </div>
    {/if}
  </div>

  {#if chosen !== null && read !== null && read.refusal === null && draft !== null}
    <!-- Outside the page's padding and stuck to the foot of the pane. The line on its left is
         the answer to "what will this press do", and it is plain text and not a live region:
         it changes on every keystroke, and a screen reader told about each one would never
         finish a sentence. -->
    <footer class="bar">
      <div class="bar-in">
        <div class="bar-text">
          {#if saveError}
            <p class="problem" role="alert">{saveError}</p>
          {:else if savedLine && dirty.length === 0}
            <!-- One live region holding both lines rather than two: what was saved and what
                 moved with it are one announcement, and two would be read as two events. -->
            <div role="status">
              <p class="saved">{savedLine}</p>
              {#if movedLists}
                <p class="saved moved">{movedLists}</p>
              {/if}
            </div>
          {:else}
            <p class="pending">{pending}</p>
          {/if}
        </div>
        <div class="bar-actions">
          <button class="btn" disabled={dirty.length === 0 || saving} onclick={revert}>
            Revert
          </button>
          <button class="btn primary" disabled={!canSave} onclick={() => void save()}>
            {saving ? 'Saving…' : 'Save to the chart'}
          </button>
        </div>
      </div>
    </footer>
  {/if}
</div>

<style>
  /* The inset, the title row and the button are Library's, so this reads as a page of the same
     app: scripts/measure-metadata-editor.mjs compares the two titles' boxes. The page is its own container: the sheet below asks
     how wide the view is, which is the window less the sidebar, and not how wide the window is. */
  .editor {
    display: flex;
    flex-direction: column;
    min-height: 100%;
    container: metaedit / inline-size;
  }
  .page {
    flex: 1 0 auto;
    padding: 18px 24px 26px;
  }
  /* A measure, not the pane's width: on a maximised window an uncapped sheet puts a label and
     the end of its box 800px apart. Left-aligned under the title, as Settings' column is. */
  .head,
  .finder,
  .results,
  .sheet,
  .bar-in {
    max-width: 1080px;
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    /* The height of the button the row holds once a chart is open, kept while it is not, so
       the title does not move when the finder gives way to the sheet. */
    min-height: 28px;
    margin-bottom: 12px;
  }
  .titles {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 12px;
    min-width: 0;
  }
  h1 {
    font-size: var(--fs-heading);
    font-weight: 700;
    letter-spacing: var(--ls-tight);
    line-height: var(--lh-display);
  }
  .lede {
    font-size: var(--fs-secondary);
    color: var(--text-3);
  }
  .head-tools {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-left: auto;
  }

  .btn {
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
    height: 28px;
    padding: 0 10px;
    background: var(--ground-4);
    border: 1px solid var(--border-2);
    border-radius: var(--radius-sm);
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    font-weight: 600;
    line-height: var(--lh-flat);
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
  /* --accent-grad and not --accent, for the reason Library's primary button gives: white text
     clears AA along the whole gradient and does not on the flat accent. */
  .btn.primary {
    background: var(--accent-grad);
    border-color: transparent;
    color: var(--on-accent);
  }
  .btn.primary:hover:not(:disabled) {
    background: var(--accent-grad);
    filter: brightness(1.12);
  }

  /* ── the finder ─────────────────────────────────────────────────────────── */
  .finder {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 12px;
  }
  /* Taller than a filter box and as wide as its line: in this state it is the page's one
     control, and it is what the eye should land on. */
  .search {
    flex: 1 1 auto;
    min-width: 0;
    height: 34px;
    padding: 0 12px;
    background: var(--ground-0);
    border: 1px solid var(--border-2);
    border-radius: var(--radius-sm);
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-body);
    transition: border-color var(--t-fast) var(--ease);
  }
  .search:focus {
    border-color: var(--accent);
  }
  /* The engine's own clear button is a blue cross from no theme. Escape still clears the box,
     which is what `type="search"` is kept for. */
  .search::-webkit-search-cancel-button {
    display: none;
  }
  .search::placeholder,
  .field input::placeholder {
    color: var(--text-3);
  }
  .tally {
    flex: none;
    font-size: var(--fs-caption);
    color: var(--text-3);
    white-space: nowrap;
  }
  /* Library's list: the same ground, the same rule between rows, the same 38px cover and the
     same two levels of type, so a chart looks like the same thing here as there. */
  .results {
    list-style: none;
    background: var(--ground-2);
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
    overflow: hidden;
  }
  .results li + li {
    border-top: 1px solid var(--border-1);
  }
  .result {
    display: flex;
    align-items: center;
    gap: 11px;
    width: 100%;
    padding: 8px 12px;
    background: none;
    border: 0;
    text-align: left;
    font-family: var(--font-ui);
    cursor: pointer;
    transition: background var(--t-fast) var(--ease);
  }
  .result:hover {
    background: var(--ground-3);
  }
  /* Inside the row: the list clips its corners, which would cut the app's outward ring. */
  .result:focus-visible {
    outline-offset: -2px;
  }
  .thumb {
    flex: none;
    width: 38px;
    height: 38px;
    border-radius: var(--radius-sm);
    object-fit: cover;
    background: var(--surface-2);
  }
  .thumb.placeholder {
    display: block;
    border: 1px solid var(--hairline);
  }
  .song {
    display: flex;
    flex: 1 1 0;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .r-title {
    font-size: var(--fs-body);
    font-weight: 600;
    line-height: var(--lh-tight);
    color: var(--text-1);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .r-sub {
    font-size: var(--fs-caption);
    line-height: var(--lh-tight);
    color: var(--text-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .r-charter {
    flex: 0 0 22%;
    min-width: 0;
    font-size: var(--fs-secondary);
    color: var(--text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .r-kind {
    flex: 0 0 52px;
    font-size: var(--fs-caption);
    color: var(--text-3);
    text-align: right;
  }
  .results.quiet {
    padding: 18px 16px;
  }
  .empty {
    font-size: var(--fs-secondary);
    line-height: var(--lh-prose);
    color: var(--text-3);
  }
  /* The sheet's own waiting line has no frame round it, so it takes the card's inset itself. */
  .main > .empty {
    padding: 2px 0;
  }

  /* ── the sheet ──────────────────────────────────────────────────────────── */
  .sheet {
    display: grid;
    grid-template-columns: 232px minmax(0, 1fr);
    align-items: start;
    gap: 24px;
  }
  .identity {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
  }
  .cover {
    display: block;
    width: 100%;
    aspect-ratio: 1;
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
    object-fit: cover;
    background: var(--ground-3);
  }
  .id-text {
    min-width: 0;
  }
  .id-title {
    font-size: var(--fs-emphasis);
    font-weight: 700;
    line-height: var(--lh-tight);
    color: var(--text-1);
    overflow-wrap: anywhere;
  }
  .id-sub {
    margin-top: 3px;
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-2);
    overflow-wrap: anywhere;
  }
  .id-kind {
    margin-top: 10px;
    font-size: var(--fs-caption);
    letter-spacing: var(--ls-caps);
    text-transform: uppercase;
    color: var(--text-3);
  }
  .id-path {
    margin-top: 4px;
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-3);
    overflow-wrap: anywhere;
  }
  .main {
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-width: 0;
  }
  /* Insights' card. */
  .card {
    background: var(--ground-3);
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
    padding: 16px;
    min-width: 0;
  }
  h2 {
    font-size: var(--fs-secondary);
    font-weight: 600;
    line-height: var(--lh-tight);
    color: var(--text-2);
  }
  .card > h2,
  .card-head {
    margin-bottom: 12px;
  }
  .card-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
  }
  .unit {
    font-size: var(--fs-caption);
    color: var(--text-3);
  }
  /* Two columns of label over box. Title and artist share the first line because they are what
     a chart is found by; the order is METADATA_FIELDS' own, read left to right. */
  .fields {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 4px 16px;
    /* The last row's line under its boxes is empty far more often than not, and with the card's
       own padding under it the form sat visibly high in its card. */
    margin-bottom: -8px;
  }
  .field {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .field label {
    margin-bottom: 5px;
    font-size: var(--fs-secondary);
    font-weight: 600;
    line-height: var(--lh-tight);
    color: var(--text-1);
  }
  /* Settings' field: one surface up from the card it is on, with the stronger border, so a box
     to type in is not mistaken for a value being reported. */
  .field input {
    width: 100%;
    height: 32px;
    padding: 0 10px;
    background: var(--ground-4);
    border: 1px solid var(--border-2);
    border-radius: var(--radius-sm);
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-body);
    transition: border-color var(--t-fast) var(--ease);
  }
  .field input:focus {
    border-color: var(--accent);
  }
  /* A box holding an unsaved value is outlined in the accent, so the fields a save will write
     can be counted without reading the bar. Not by colour alone: the line under it says "Was". */
  .field.changed input {
    border-color: var(--accent-hi);
  }
  .under {
    min-height: 22px;
    padding-top: 4px;
  }
  .was,
  .year-problem {
    font-size: var(--fs-caption);
    line-height: var(--lh-tight);
    color: var(--text-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .was .mono {
    font-size: var(--fs-caption);
    color: var(--text-2);
  }
  /* A refusal about one box, so it is under that box and wraps: its sentence is longer than a
     column is wide at the narrowest. */
  .year-problem {
    color: var(--text-1);
    padding-left: 8px;
    border-left: 2px solid var(--danger);
    white-space: normal;
    line-height: var(--lh-snug);
  }
  .mono {
    font-family: var(--font-mono);
  }
  /* Settings' two marks: a rule down the edge and not coloured text, which would have to clear
     contrast on every ground in every theme. */
  .problem,
  .warning {
    padding-left: 10px;
    border-left: 2px solid var(--danger);
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-1);
    overflow-wrap: anywhere;
  }
  /* --warning, not --danger: nothing here is wrong and nothing is being refused. It is the
     colour the app already uses for a consequence the user should see before they choose it. */
  .warning {
    margin-top: 8px;
    border-left-color: var(--warning);
  }
  /* The seven keys are a well: the one place in the sheet holding values nobody can type in,
     which is what --ground-0 is the scale's recessed step for. */
  .gameplay {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0 16px;
    padding: 4px 12px;
    background: var(--ground-0);
    border: 1px solid var(--border-1);
    border-radius: var(--radius-sm);
  }
  .g-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    padding: 5px 0;
    font-size: var(--fs-caption);
  }
  .g-row dt {
    min-width: 0;
    color: var(--text-2);
    overflow-wrap: anywhere;
  }
  .g-row dd {
    flex: none;
    color: var(--text-1);
  }
  .g-none {
    font-size: var(--fs-secondary);
    color: var(--text-2);
  }
  .note {
    margin-top: 10px;
    max-width: 78ch;
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-3);
  }

  /* ── the bar ────────────────────────────────────────────────────────────── */
  /* Stuck to the foot of the scrolling pane and pushed there by the page above it growing, so
     it is at the bottom of the window whether the sheet is shorter than the pane or longer.
     Painted in the window's own ground with a rule over it: it is part of the page and not a
     card floating on it. */
  .bar {
    position: sticky;
    bottom: 0;
    z-index: var(--z-raised);
    padding: 10px 24px;
    background: var(--bg);
    border-top: 1px solid var(--border-1);
  }
  .bar-in {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 16px;
    min-height: 28px;
  }
  .bar-text {
    flex: 1 1 240px;
    min-width: 0;
  }
  .bar-actions {
    display: flex;
    gap: 8px;
    margin-left: auto;
  }
  .pending {
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-2);
  }
  /* Green, where a refusal is a red rule. A save that worked is the one moment in this view
     worth colouring, and --success is outside the accent family so it cannot read as a
     selection. */
  .saved {
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--success);
  }
  /* What moved with the save is a consequence of it, not a second success. */
  .saved.moved {
    margin-top: 2px;
    color: var(--text-2);
  }

  /* Below this the identity column would take a third of the view from the fields, so it lies
     across the top instead: a small cover, the names beside it. 800px is the view at a 1012px
     window, so the sheet is two columns from there up and stacked at the 960px minimum. */
  @container metaedit (max-width: 799px) {
    .sheet {
      grid-template-columns: minmax(0, 1fr);
      gap: 16px;
    }
    .identity {
      flex-direction: row;
      align-items: center;
    }
    .cover {
      flex: none;
      width: 88px;
    }
    .id-text {
      flex: 1 1 0;
    }
    .r-charter {
      flex-basis: 30%;
    }
  }
  /* Library's own step, at Library's own width: the inset gives up 8px a side at the narrowest
     the shell makes a view, and the two pages give it up together. */
  @container metaedit (max-width: 769px) {
    .page,
    .bar {
      padding-left: 16px;
      padding-right: 16px;
    }
  }
  /* One column of fields once two would leave a box too narrow to read a song title in. The
     shell never makes the view this narrow today; this is for an interface size that does. */
  @container metaedit (max-width: 519px) {
    .fields,
    .gameplay {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
