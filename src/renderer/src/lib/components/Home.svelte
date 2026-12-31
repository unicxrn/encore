<script lang="ts" module>
  import type { ChartData } from '../api/enchor'
  import { IMPORT_FORMATS } from '../../../../shared/import'
  import type { ChartRecord } from '../../../../shared/schemas'

  /**
   * What a Home row click hands back to App. Task 5's Detail page accepts both
   * variants: remote charts come from the Enchor API, local ones from the
   * catalog (no ChartData exists for a scanned folder).
   */
  export type ChartTarget =
    { kind: 'remote'; chart: ChartData } | { kind: 'local'; record: ChartRecord }
</script>

<script lang="ts">
  import { onMount } from 'svelte'
  import { SvelteSet } from 'svelte/reactivity'
  import { get } from 'svelte/store'
  import { albumArtUrl } from '../api/enchor'
  import { artUrl } from '../../../../shared/art'
  import { fallbackChartName, stripRichText } from '../../../../shared/format'
  import { COMPOSITION_TOP_DEFAULT } from '../../../../shared/library-stats'
  import { GOAL_TITLES, goalLine } from '../../../../shared/goals'
  import type { RecentPlay } from '../../../../shared/play'
  import { addedLabel, addedTitle } from '../added-label'
  import { dayPart } from '../day-part'
  import { libraryGap } from '../empty-state'
  import { playCharts } from '../preview/queue-entry'
  import { encore } from '../stores/bridge'
  import { charterUploads, loadCharterUploads } from '../stores/charter-uploads'
  import { healthSummary, initHealth } from '../stores/health'
  import { forYou, loadForYou } from '../stores/discover'
  import { goals, initGoals } from '../stores/goals'
  import { openImport } from '../stores/import'
  import { initJumpBack, jumpBack, jumpBackError } from '../stores/jump-back'
  import {
    composition,
    compositionError,
    initComposition,
    loadComposition
  } from '../stores/library-composition'
  import { clearedFilters, libraryFilter } from '../stores/library-filter'
  import { initLibraryUpdates, updateStatus } from '../stores/library-updates'
  import {
    initRecentlyAdded,
    RECENTLY_ADDED_COUNT,
    recentlyAdded,
    recentlyAddedError
  } from '../stores/recently-added'
  import { cancelScan, scanProgress, startScan } from '../stores/scan'
  import { settings } from '../stores/settings'
  import DiscoverSong from './DiscoverSong.svelte'
  import Icon from './Icon.svelte'
  import type { ViewId } from './Sidebar.svelte'

  /**
   * A row hands its chart to the panel, exactly as an Explore row does.
   *
   * Home is a place charts are glanced at, so it answers a click the way Explore does: the panel
   * takes the chart, the page stays where it is, and the route to the chart page is the panel's
   * own control. App is what decides between the two, because App owns the panel, and below the
   * shell's breakpoint there is no panel to fill.
   */
  let {
    onNavigate,
    onSelectChart
  }: {
    onNavigate: (id: ViewId) => void
    onSelectChart: (target: ChartTarget) => void
  } = $props()

  /**
   * The clock, read once per visit.
   *
   * Every "2 h ago" on the page is measured against this one instant, so two rows added a minute
   * apart cannot land on either side of an hour boundary because they rendered a tick apart.
   * App recreates Home on every navigation, which is as often as the labels need to move.
   */
  const now = Date.now()
  const count = (n: number): string => n.toLocaleString('en-US')

  // Covers that would not load, by md5, so a failed image falls back to the placeholder and not
  // to a broken-image icon. Two sets because the same md5 can name a cover on the Chorus CDN and
  // one in the local art cache, and one being gone says nothing about the other.
  const remoteArtFailed = new SvelteSet<string>()
  const localArtFailed = new SvelteSet<string>()

  const scanning = $derived($scanProgress?.status === 'running')

  /**
   * How many charts the catalog holds, and null while nobody knows.
   *
   * Off the store that also holds the newest charts, which is module-scoped: on every visit but
   * the first the count is here before the first frame. The composition's own count is the
   * fallback for the visit where that read fails and Insights has already counted the library.
   */
  const total = $derived($recentlyAdded?.total ?? $composition?.chartCount ?? null)

  /**
   * Why the library is empty, `null` when it is not, and `undefined` while nobody knows yet.
   *
   * The third state has to exist. A gap worked out from a count of zero before the count has
   * answered would draw the first-run screen over a full library for a frame on a cold start.
   */
  const gap = $derived(
    total === null
      ? undefined
      : libraryGap({
          folderCount: $settings.libraryFolders.length,
          libraryTotal: total,
          scanFinished: $scanProgress?.status === 'done'
        })
  )

  // ─── what needs a look ────────────────────────────────────────────────────
  /** Charts the game cannot load, and charts Chorus has another version of. Zero says nothing. */
  const broken = $derived($healthSummary?.brokenCharts ?? 0)
  const outdated = $derived($updateStatus?.outdated ?? 0)

  // ─── jump back in ─────────────────────────────────────────────────────────
  /**
   * Where the plays come from, for the hover on the section's tag.
   *
   * Encore's log of Clone Hero starts the first time it saw the game finish a song. A reader who played a
   * chart last month, before installing Encore, deserves to know why it is not here, and that
   * is one line on a hover and not a paragraph on the page.
   */
  const PLAY_SOURCE =
    'What Encore has seen you finish in Clone Hero since it was installed, and what YARG has kept of its own.'

  /** Why there is no play to show. None of these is a fault the user has to fix. */
  const NO_PLAYS: Record<string, string> = {
    ok: 'No plays recorded yet. Finish a song in Clone Hero or YARG and it lands here.',
    noFile: 'No plays recorded yet. Finish a song in Clone Hero or YARG and it lands here.',
    unknownPlatform: 'Encore does not know where Clone Hero keeps its scores on this system.',
    unreadable: "Clone Hero's score file could not be read just now."
  }

  const capitalised = (word: string | null): string =>
    word === null || word === '' ? '' : word[0].toUpperCase() + word.slice(1).toLowerCase()

  /**
   * What a play was played on, for the card's hover: "Expert Guitar, " and the date and time.
   *
   * The card itself says the difficulty and how long ago. The instrument and the exact moment
   * are the two things a 150px line has no room for, so they are one hover away.
   */
  function playedTitle(play: RecentPlay): string {
    const as = [capitalised(play.difficulty), capitalised(play.instrument)]
      .filter(Boolean)
      .join(' ')
    const at = Date.parse(play.playedAt)
    const on = Number.isNaN(at) ? '' : new Date(at).toLocaleString()
    return [as, on].filter(Boolean).join(', ')
  }

  /**
   * Play the Jump back in row as a queue, starting at the card that was pressed.
   *
   * The whole row and not the one chart, so Next in the player bar walks the cards in the order
   * they are drawn. Each chart is asked for on the instrument and difficulty of the card that
   * was pressed, which is what was last played there; a chart without that track falls back by
   * the queue's own rule. It plays in the bar's lane, so the page and the panel stay as they are.
   */
  function playFrom(index: number): void {
    if ($jumpBack?.kind !== 'plays') return
    const play = $jumpBack.entries[index].play
    void playCharts(
      $jumpBack.entries.map(({ record }) => ({ kind: 'local', record })),
      index,
      {
        instrument: play.instrument?.toLowerCase() || undefined,
        difficulty: play.difficulty?.toLowerCase() || undefined
      }
    )
  }

  /** When a play happened, on the scale the rest of the page uses. Empty for an unparsable date. */
  function playedLabel(play: RecentPlay): string {
    const at = Date.parse(play.playedAt)
    return Number.isNaN(at) ? '' : addedLabel(at, now)
  }

  // ─── goals ────────────────────────────────────────────────────────────────
  const goalCards = $derived(($goals ?? []).slice(0, 4))

  // ─── new songs ────────────────────────────────────────────────────────────
  /**
   * Songs out of Discover's recommendations, one from each shelf in turn. Six is the widest
   * window's row; the stylesheet shows as many as fit on one.
   *
   * They are the store's own, so opening Discover afterwards shows the same shelves and asks
   * Chorus nothing again.
   */
  const PICKS = 6
  const picks = $derived.by((): ChartData[] => {
    const shelves = $forYou.shelves.flatMap((shelf) =>
      shelf.kind === 'remote' ? [shelf.charts] : []
    )
    const found: ChartData[] = []
    for (let i = 0; i < PICKS; i += 1) {
      for (const charts of shelves) {
        const chart = charts[i]
        if (chart && !found.some((held) => held.chartId === chart.chartId)) found.push(chart)
      }
    }
    return found.slice(0, PICKS)
  })

  // ─── new from charters ────────────────────────────────────────────────────
  const UPLOAD_COUNT = RECENTLY_ADDED_COUNT

  /** The charters the library holds most charts from, and null until the composition answers. */
  const topCharters = $derived($composition?.charters.top.map((entry) => entry.value) ?? null)

  /**
   * Whether the section is drawn at all.
   *
   * Not for a library that names no charter, and not when the composition could not be read:
   * there is nobody to ask Chorus about, and a card saying so would be a card about nothing.
   * While the composition is still on its way the card is drawn, waiting, so the list beside it
   * does not start at full width and jump to half.
   */
  const showUploads = $derived(
    topCharters === null ? $compositionError === null : topCharters.length > 0
  )

  const uploads = $derived($charterUploads.charts.slice(0, UPLOAD_COUNT))

  /**
   * What Home asks Chorus Encore: the uploads once per visit, the songs once per launch, and
   * nothing without a library.
   *
   * The flag is a plain variable on purpose: it is not something
   * to redraw for, and a rune would make the effect that sets it depend on it.
   *
   * It waits for two answers. `gap` has to say the library holds charts, since an empty library
   * asks nothing. And the composition has to name the charters, which on any visit after the
   * first it already does.
   */
  let askedChorus = false
  /** Whether there is an answer about new songs, so the cards holding their place can go. */
  let askedSongs = $state(false)
  $effect(() => {
    if (askedChorus || gap !== null || topCharters === null) return
    askedChorus = true
    void (async () => {
      // One after the other. Chorus turns requests away when several arrive at once.
      if (topCharters.length > 0) await loadCharterUploads(topCharters)
      // An upload list that failed has already waited out Chorus being down. Asking four more
      // questions would hold four empty cards open for as long again.
      if (get(charterUploads).error !== null) askedSongs = true
      else if (get(forYou).status === 'idle') await loadForYou(get(settings).playedPart)
      askedSongs = true
    })()
  })

  /** When Chorus says an upload last changed, on the page's scale. Empty when it does not say. */
  function uploadedLabel(chart: ChartData): string {
    const at = typeof chart.modifiedTime === 'string' ? Date.parse(chart.modifiedTime) : NaN
    return Number.isNaN(at) ? '' : addedLabel(at, now)
  }

  /**
   * The charts queued from this page, by chart id, so a row that was pressed says so.
   *
   * Not persistence: the downloads panel is where a queue lives, and a chart that finishes
   * downloading drops out of this list on the next visit because the library then holds it.
   */
  const queued = new SvelteSet<number>()
  let downloadError = $state<string | null>(null)

  async function download(chart: ChartData): Promise<void> {
    downloadError = null
    queued.add(chart.chartId)
    try {
      await encore().downloadAdd({
        md5: chart.md5,
        hasVideoBackground: chart.hasVideoBackground,
        meta: { name: chart.name, artist: chart.artist, charter: chart.charter }
      })
    } catch {
      // Taken back out, so the button offers the action again and does not claim it is done.
      queued.delete(chart.chartId)
      downloadError = `Encore could not queue "${stripRichText(chart.name)}". Try again.`
    }
  }

  // ─── wiring ───────────────────────────────────────────────────────────────
  onMount(() => {
    // Every one of these is a read of something main already holds. None of them starts a
    // check, a scan or a request to Chorus.
    const stops = [
      initRecentlyAdded(),
      initJumpBack(),
      initHealth(),
      initLibraryUpdates(),
      initComposition(),
      initGoals()
    ]
    // The default `top`, which is the one Insights asks with: the store remembers the last
    // number it was asked for, and two screens asking for different ones would take turns.
    void loadComposition(COMPOSITION_TOP_DEFAULT)
    return () => stops.forEach((stop) => stop())
  })

  /** See all, for the newest charts: the Library, on the tab that lists them, with nothing else
   *  narrowing it. A filter left over from an earlier visit would make "all" a lie. */
  function seeRecent(): void {
    libraryFilter.update((state) => ({ ...clearedFilters(state), tab: 'recent' }))
    onNavigate('library')
  }

  const localName = (record: ChartRecord): string =>
    stripRichText(record.name) || fallbackChartName(record.path)

  const joined = (parts: (string | null | undefined)[]): string =>
    parts
      .map((part) => stripRichText(part))
      .filter(Boolean)
      .join(' · ')

  function localArt(md5: string | null): string | null {
    return md5 === null || localArtFailed.has(md5) ? null : artUrl(md5)
  }

  function remoteArt(md5: string | null | undefined): string | null {
    return typeof md5 !== 'string' || md5 === '' || remoteArtFailed.has(md5)
      ? null
      : albumArtUrl(md5)
  }

  /**
   * A list row is a plain container and the title inside it is the real button, for the reason
   * Explore's row is built that way: Enter and Space have one target, and a screen reader is
   * handed one control per chart and not a control wrapping a control. This widens the mouse
   * target back out to the whole row, and stands aside for a control inside it that has
   * already answered the click.
   */
  function onRowClick(target: ChartTarget, e: MouseEvent): void {
    if (e.target instanceof Element && e.target.closest('button, input, a, select')) return
    onSelectChart(target)
  }

  /** Every version of a song repeats its title, so the charter is what tells them apart. */
  function rowLabel(name: string, artist: string, charter: string): string {
    const attribution = [artist, charter ? `charted by ${charter}` : ''].filter(Boolean).join(', ')
    return attribution ? `${name} ${attribution}` : name
  }
</script>

<!-- A square of the chart's cover, or the placeholder when it has none or it would not load.
     One snippet for all three lists, so a cover is the same drawing wherever a chart is met. -->
{#snippet cover(src: string | null, onerror: () => void)}
  {#if src}
    <img class="cover" {src} alt="" loading="lazy" {onerror} />
  {:else}
    <span class="cover placeholder" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor">
        <path
          d="M9 18V5l12-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM21 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"
        />
      </svg>
    </span>
  {/if}
{/snippet}

<!-- The few glyphs this page needs that the app's icon set does not carry, drawn to the same
     24-unit grid and stroke so they sit beside its icons without one looking heavier. -->
{#snippet glyph(d: string, size: number)}
  <svg
    class="glyph"
    viewBox="0 0 24 24"
    width={size}
    height={size}
    fill="none"
    stroke="currentColor"
    aria-hidden="true"
  >
    <path {d} />
  </svg>
{/snippet}

<div class="home selectable">
  <header class="head">
    <h1>Home</h1>
    <p class="lede">
      {#if scanning}
        <span role="status"
          >Scanning your library, <span class="mono">{$scanProgress?.percent ?? 0}</span>%</span
        >
      {:else if gap === null && total !== null}
        {dayPart(new Date(now))}, {count(total)}
        {total === 1 ? 'chart' : 'charts'} ready
      {:else}
        {dayPart(new Date(now))}
      {/if}
    </p>
    {#if gap === null && !scanning && (broken > 0 || outdated > 0)}
      <p class="todo">
        {#if broken > 0}
          <button class="link" onclick={() => onNavigate('tools')}
            >{count(broken)} {broken === 1 ? 'chart needs' : 'charts need'} fixing</button
          >
        {/if}
        {#if outdated > 0}
          <button class="link" onclick={() => onNavigate('tools')}
            >{count(outdated)} {outdated === 1 ? 'update' : 'updates'}</button
          >
        {/if}
      </p>
    {/if}
    <!-- Only while a scan is running. This is the view a first-run user is on for the whole of
         their first scan, because Welcome closes as soon as the scan has started, so the way to
         stop one has to be here and not a view away. -->
    {#if scanning}
      <button class="btn quiet" onclick={() => void cancelScan()}>Cancel scan</button>
    {/if}
  </header>

  {#if gap === undefined}
    <!-- The catalog has not answered. Nothing is claimed about the library until it has: not
         a page of guesses and not the first-run screen. A read that failed says so. -->
    {#if $recentlyAddedError}
      <p class="note" role="status" title={$recentlyAddedError}>
        Encore could not read the catalog.
      </p>
    {/if}
  {:else if gap !== null}
    <!-- One composed screen for a library with nothing in it, in place of sections that would
         each have to say so separately. The heading names which kind of empty this is, and the
         three cards are the three ways out of it. -->
    <section class="first-run" aria-labelledby="first-run-title">
      <div class="stack" aria-hidden="true">
        <span></span><span></span><span></span>
      </div>
      <h2 id="first-run-title" class="fr-title">
        {#if scanning}
          Reading your library
        {:else if gap === 'no-folder'}
          No library folder yet
        {:else if gap === 'scan-found-nothing'}
          No charts found
        {:else}
          Nothing scanned yet
        {/if}
      </h2>
      <p class="fr-line">
        {#if scanning}
          Your charts appear here as soon as the scan finishes.
        {:else if gap === 'no-folder'}
          Point Encore at the folder Clone Hero reads its songs from, or start a new one.
        {:else if gap === 'scan-found-nothing'}
          <span
            title="A chart is a folder holding notes.chart, notes.mid or song.ini, or a .sng file."
            >That scan found no charts in your library folder.</span
          >
        {:else}
          Your library folder is set. A scan reads every chart in it.
        {/if}
      </p>
      {#if scanning}
        <div
          class="fr-progress"
          role="progressbar"
          aria-label="Library scan"
          aria-valuemin="0"
          aria-valuemax="100"
          aria-valuenow={$scanProgress?.percent ?? 0}
        >
          <span style:width="{$scanProgress?.percent ?? 0}%"></span>
        </div>
      {/if}
      <div class="ways">
        {#if gap === 'empty-catalog'}
          <button class="way lead" disabled={scanning} onclick={() => void startScan()}>
            <span class="way-icon">{@render glyph('M20 11a8 8 0 1 0-2.3 6M20 5v6h-6', 18)}</span>
            <span class="way-text">
              <span class="way-title">{scanning ? 'Scanning' : 'Scan library'}</span>
              <span class="way-sub">Read the folder you chose</span>
            </span>
          </button>
        {:else}
          <button class="way lead" onclick={() => onNavigate('settings')}>
            <span class="way-icon"><Icon name="folder" size={18} /></span>
            <span class="way-text">
              <span class="way-title"
                >{gap === 'no-folder' ? 'Add a folder' : 'Check the folder'}</span
              >
              <span class="way-sub">Library folders, in Settings</span>
            </span>
          </button>
        {/if}
        <button class="way" onclick={() => onNavigate('browse')}>
          <span class="way-icon"
            >{@render glyph('m21 21-4.3-4.3M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z', 18)}</span
          >
          <span class="way-text">
            <span class="way-title">Find charts</span>
            <span class="way-sub">Search Chorus Encore, in Explore</span>
          </span>
        </button>
        <button class="way" onclick={openImport}>
          <span class="way-icon"
            >{@render glyph(
              'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7ZM14 2v4a2 2 0 0 0 2 2h4M12 18v-6M9 15l3 3 3-3',
              18
            )}</span
          >
          <span class="way-text">
            <span class="way-title">Import a file</span>
            <span class="way-sub">{IMPORT_FORMATS}</span>
          </span>
        </button>
      </div>
    </section>
  {:else}
    <!-- Each block is a labelled region. A <section> with no accessible name is not a landmark
         at all, so without this the page is one run of cards and the headings are decoration. -->
    <section class="block" aria-labelledby="home-jump">
      <header class="block-head">
        <h2 id="home-jump">Jump back in</h2>
        <span class="source" title={PLAY_SOURCE}>from Encore's play log</span>
        <button class="link" onclick={() => onNavigate('stats')}>Play history</button>
      </header>
      {#if $jumpBack === null}
        <p class="strip" role="status" title={$jumpBackError ?? undefined}>
          {$jumpBackError ? 'Encore could not read the play log.' : 'Reading the play log'}
        </p>
      {:else if $jumpBack.kind === 'none'}
        <p class="strip" role="status">{NO_PLAYS[$jumpBack.reason]}</p>
      {:else if $jumpBack.entries.length === 0}
        <p class="strip" role="status">
          Your latest plays were of charts this library no longer holds.
        </p>
      {:else}
        <div class="jumps">
          {#each $jumpBack.entries as { record, play }, index (record.path)}
            {@const name = localName(record)}
            {@const artist = stripRichText(record.artist)}
            {@const as = capitalised(play.difficulty)}
            {@const when = playedLabel(play)}
            {@const target = { kind: 'local', record } satisfies ChartTarget}
            <!-- A container for the reason a list row is one: the card holds a second control,
                 and a button cannot hold a button. The name is the one that opens the chart. -->
            <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
            <div class="jump" onclick={(e) => onRowClick(target, e)}>
              {@render cover(localArt(record.albumArtMd5), () => {
                if (record.albumArtMd5) localArtFailed.add(record.albumArtMd5)
              })}
              <span class="j-text">
                <button
                  class="j-name"
                  aria-label={rowLabel(name, artist, stripRichText(record.charter))}
                  onclick={() => onSelectChart(target)}>{name}</button
                >
                <span class="j-artist">{artist || 'Unknown artist'}</span>
                <span class="j-play">
                  {#if play.isPfc}
                    <span class="chip good" title="Perfect full combo">PFC</span>
                  {:else if play.isFc}
                    <span class="chip good" title="Full combo">FC</span>
                  {:else if play.accuracy !== null}
                    <span class="chip" title="Notes hit on the last play"
                      >{Math.floor(play.accuracy * 100)}%</span
                    >
                  {/if}
                  <span class="j-note" title={playedTitle(play) || undefined}
                    >{[as, when].filter(Boolean).join(' · ') || 'Played'}</span
                  >
                </span>
              </span>
              <button class="j-go" aria-label="Play {name}" onclick={() => playFrom(index)}>
                {@render glyph('M8 5.5v13L19 12z', 14)}
              </button>
            </div>
          {/each}
        </div>
      {/if}
    </section>

    {#if goalCards.length > 0}
      <section class="block" aria-labelledby="home-goals">
        <header class="block-head">
          <h2 id="home-goals">Goals</h2>
          <span class="source" title="From your scores in Clone Hero and YARG"
            >from your scores</span
          >
        </header>
        <div class="jumps">
          {#each goalCards as goal (goal.chart.path)}
            {@const name = localName(goal.chart)}
            {@const artist = stripRichText(goal.chart.artist)}
            {@const target = { kind: 'local', record: goal.chart } satisfies ChartTarget}
            <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
            <div class="jump goal" onclick={(e) => onRowClick(target, e)}>
              {@render cover(localArt(goal.chart.albumArtMd5), () => {
                if (goal.chart.albumArtMd5) localArtFailed.add(goal.chart.albumArtMd5)
              })}
              <span class="j-text">
                <span class="g-kind">{GOAL_TITLES[goal.kind]}</span>
                <button
                  class="j-name"
                  aria-label={rowLabel(name, artist, stripRichText(goal.chart.charter))}
                  onclick={() => onSelectChart(target)}>{name}</button
                >
                <span class="j-artist">{artist || 'Unknown artist'}</span>
                <span class="g-line">{goalLine(goal, now)}</span>
              </span>
            </div>
          {/each}
        </div>
      </section>
    {/if}

    {#if picks.length > 0 || (!askedSongs && $forYou.status !== 'ready')}
      <section class="block" aria-labelledby="home-picks">
        <header class="block-head">
          <h2 id="home-picks">New songs for you</h2>
          <span class="source">to download</span>
          <button class="link" onclick={() => onNavigate('discover')}>Discover more</button>
        </header>
        <div class="picks">
          {#each picks as chart (chart.chartId)}
            <DiscoverSong
              target={{ kind: 'remote', chart }}
              layout="tile"
              onSelect={onSelectChart}
              onDownload={() => void download(chart)}
            />
          {:else}
            <!-- The place the songs will take, so the lists under them do not jump. -->
            {#each [0, 1, 2, 3, 4, 5] as slot (slot)}<span class="pick-wait" aria-hidden="true"
              ></span>{/each}
          {/each}
        </div>
      </section>
    {/if}

    <div class="lists" class:single={!showUploads}>
      <section class="card" aria-labelledby="home-recent">
        <header class="block-head">
          <h2 id="home-recent">Recently added</h2>
          <button class="link" onclick={seeRecent}>See all</button>
        </header>
        {#if $recentlyAdded === null}
          <p class="note" role="status" title={$recentlyAddedError ?? undefined}>
            {$recentlyAddedError ? 'Encore could not read the catalog.' : 'Reading the catalog'}
          </p>
        {:else}
          <div class="rows">
            {#each $recentlyAdded.charts as record (record.path)}
              {@const name = localName(record)}
              {@const artist = stripRichText(record.artist)}
              {@const charter = stripRichText(record.charter)}
              {@const target = { kind: 'local', record } satisfies ChartTarget}
              <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
              <div class="row" onclick={(e) => onRowClick(target, e)}>
                {@render cover(localArt(record.albumArtMd5), () => {
                  if (record.albumArtMd5) localArtFailed.add(record.albumArtMd5)
                })}
                <span class="r-text">
                  <button
                    class="r-name"
                    aria-label={rowLabel(name, artist, charter)}
                    onclick={() => onSelectChart(target)}>{name}</button
                  >
                  <span class="r-meta">{joined([record.artist, record.charter])}</span>
                </span>
                <span class="r-when" title={addedTitle(record.addedAt)}
                  >{addedLabel(record.addedAt, now)}</span
                >
              </div>
            {/each}
          </div>
        {/if}
      </section>

      {#if showUploads}
        <section class="card" aria-labelledby="home-uploads">
          <header class="block-head">
            <h2
              id="home-uploads"
              title={$charterUploads.ownershipChecked
                ? undefined
                : 'Encore could not check which of these you already have.'}
            >
              New from charters in your library
            </h2>
            <button class="link" onclick={() => onNavigate('browse')}>Explore</button>
          </header>
          {#if uploads.length > 0}
            <div class="rows">
              {#each uploads as chart (chart.chartId)}
                {@const name = stripRichText(chart.name) || 'Unnamed chart'}
                {@const artist = stripRichText(chart.artist)}
                {@const charter = stripRichText(chart.charter)}
                {@const target = { kind: 'remote', chart } satisfies ChartTarget}
                {@const when = uploadedLabel(chart)}
                <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
                <div class="row" onclick={(e) => onRowClick(target, e)}>
                  {@render cover(remoteArt(chart.albumArtMd5), () => {
                    if (chart.albumArtMd5) remoteArtFailed.add(chart.albumArtMd5)
                  })}
                  <span class="r-text">
                    <button
                      class="r-name"
                      aria-label={rowLabel(name, artist, charter)}
                      onclick={() => onSelectChart(target)}>{name}</button
                    >
                    <span class="r-meta">{joined([chart.artist, chart.charter])}</span>
                  </span>
                  {#if when}
                    <span class="r-when uploaded" title="Last changed on Chorus Encore">{when}</span
                    >
                  {/if}
                  {#if queued.has(chart.chartId)}
                    <span class="btn small done"><Icon name="check" size={14} />Queued</span>
                  {:else}
                    <button
                      class="btn small"
                      aria-label="Download {name}"
                      onclick={() => void download(chart)}
                    >
                      {@render glyph(
                        'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
                        14
                      )}Download
                    </button>
                  {/if}
                </div>
              {/each}
            </div>
            {#if downloadError}
              <p class="note" role="alert">{downloadError}</p>
            {/if}
          {:else if $charterUploads.status === 'failed'}
            <!-- One line, and the reason on its hover. A wall of error text here would be about a
                 list nobody was waiting for. -->
            <p class="note" role="status" title={$charterUploads.error ?? undefined}>
              Chorus Encore did not answer. Home asks again the next time you open it.
            </p>
          {:else if $charterUploads.status === 'ready'}
            <p class="note" role="status">
              Nothing from {$charterUploads.charters.join(', ')} that your library does not already hold.
            </p>
          {:else}
            <p class="note" role="status">Asking Chorus Encore</p>
          {/if}
        </section>
      {/if}
    </div>
  {/if}
</div>

<style>
  /* A container and not a media query, because the window's width does not say how wide this
     column is. The chart panel is 374px and is drawn only while a chart is selected and the
     window is wider than 1120px, so the page is 908px wide at a 1120px window and 535px at a
     1121px one with a chart open. Every multi-column rule below asks the page. */
  .home {
    padding: 22px 24px 26px;
    display: flex;
    flex-direction: column;
    gap: 22px;
    container: home / inline-size;
  }
  .mono {
    font-family: var(--font-mono);
  }
  .glyph,
  .placeholder svg {
    display: block;
    flex-shrink: 0;
    stroke-width: 1.75;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  /* ── the title ─────────────────────────────────────────────────────────── */
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 12px;
    /* The section gap is 22px and the title belongs to what is under it more than the sections belong to
       each other, so it sits 8px closer. */
    margin-bottom: -8px;
    min-height: 28px;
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
  .todo {
    display: flex;
    gap: 14px;
    margin-left: auto;
  }
  .head .btn {
    margin-left: auto;
    align-self: center;
  }

  /* ── buttons ───────────────────────────────────────────────────────────── */
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 30px;
    padding: 0 12px;
    border: 1px solid var(--border-2);
    border-radius: var(--radius-sm);
    background: var(--ground-4);
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition:
      background var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease),
      color var(--t-fast) var(--ease);
  }
  .btn:hover {
    background: var(--ground-5);
    border-color: var(--border-hover);
  }
  .btn.small {
    height: 28px;
    padding: 0 10px;
    font-size: var(--fs-caption);
  }
  /* What a pressed Download becomes: the same box, so the row does not shift, saying it is done
     in the colour that means done and no longer answering the pointer. */
  .btn.done {
    background: transparent;
    border-color: var(--border-1);
    color: var(--success);
    cursor: default;
  }
  .link {
    margin-left: auto;
    padding: 0;
    border: 0;
    background: none;
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    color: var(--accent-text);
    white-space: nowrap;
    cursor: pointer;
  }
  .link:hover {
    text-decoration: underline;
  }

  /* ── cards in a row ────────────────────────────────────────────────────── */
  .jumps,
  .picks {
    display: grid;
    gap: 12px;
  }
  .jumps {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .picks {
    grid-template-columns: repeat(6, minmax(0, 1fr));
  }
  .jump:hover {
    background: var(--ground-4);
    border-color: var(--border-2);
  }
  .fr-progress span {
    display: block;
    height: 100%;
    background: var(--accent);
    transition: width var(--t-med) var(--ease);
  }

  /* ── section heads ─────────────────────────────────────────────────────── */
  .block-head {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 20px;
    margin-bottom: 10px;
  }
  h2 {
    font-size: var(--fs-secondary);
    font-weight: 600;
    color: var(--text-2);
  }
  /* Where the plays beside it come from. A few quiet words and the rest on the hover: the
     caveat has to be findable, and it must not be louder than the heading it qualifies. */
  .source {
    font-size: var(--fs-caption);
    color: var(--text-3);
    cursor: help;
  }

  /* One line where a list would be. The strip is as tall as a card so the lists below do not
     move when the plays arrive; the note is a line inside a card that already has its height. */
  .strip,
  .note {
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-3);
  }
  .strip {
    display: flex;
    align-items: center;
    min-height: 82px;
    padding: 12px 16px;
    border: 1px dashed var(--border-2);
    border-radius: var(--radius);
  }
  .note {
    padding: 8px 8px 12px;
  }

  /* ── covers ────────────────────────────────────────────────────────────── */
  /* Fixed and never aspect-ratio: a square that takes its height from its width changes the
     row's height when the column does. The background fills the box for a placeholder and for
     an image that has not decoded yet alike, so nothing flashes a transparent square. */
  .cover {
    flex: none;
    width: 44px;
    height: 44px;
    border-radius: var(--radius-sm);
    object-fit: cover;
    display: block;
    background: var(--ground-4);
  }
  .cover.placeholder {
    display: grid;
    place-items: center;
    color: var(--text-3);
    border: 1px solid var(--border-1);
  }
  .jump .cover {
    width: 56px;
    height: 56px;
  }
  .jump .cover.placeholder,
  .row:hover .cover.placeholder {
    background: var(--ground-5);
  }

  /* ── jump back in ──────────────────────────────────────────────────────── */
  .jump {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
    padding: 12px;
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
    background: var(--ground-3);
    cursor: pointer;
    transition:
      background var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .j-text {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 1px;
    min-width: 0;
    flex: 1;
  }
  /* The one filled control on the page, because playing is what this row is for. A circle so
     it cannot be read as one more chip, and the accent so it is found without being looked for. */
  .j-go {
    display: grid;
    place-items: center;
    flex: none;
    width: 34px;
    height: 34px;
    padding: 0 0 0 1px;
    border: 0;
    border-radius: 50%;
    background: var(--accent);
    color: var(--on-accent);
    cursor: pointer;
    transition:
      background var(--t-fast) var(--ease),
      transform var(--t-fast) var(--ease);
  }
  .j-go:hover {
    background: var(--accent-hi);
    transform: scale(1.06);
  }
  .j-go .glyph {
    fill: currentColor;
  }
  .j-name,
  .j-artist,
  .j-note,
  .r-name,
  .r-meta {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .j-name {
    max-width: 100%;
    padding: 0;
    border: 0;
    background: none;
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-body);
    font-weight: 600;
    text-align: left;
    cursor: pointer;
  }
  .j-artist {
    max-width: 100%;
    font-size: var(--fs-secondary);
    color: var(--text-3);
  }
  .j-play {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    max-width: 100%;
    margin-top: 6px;
  }
  .chip {
    flex: none;
    padding: 2px 6px;
    border: 1px solid var(--border-1);
    border-radius: var(--radius-sm);
    background: var(--ground-4);
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    line-height: var(--lh-tight);
    color: var(--text-1);
  }
  .jump:hover .chip {
    background: var(--ground-5);
    border-color: var(--border-2);
  }
  .chip.good {
    color: var(--success);
  }
  .j-note {
    font-size: var(--fs-caption);
    color: var(--text-3);
  }

  .goal {
    align-items: flex-start;
  }
  .g-kind {
    font-size: var(--fs-caption);
    font-weight: 600;
    color: var(--accent-text);
  }
  .g-line {
    margin-top: 6px;
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-2);
  }
  .pick-wait {
    aspect-ratio: 0.72;
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
    background: var(--ground-3);
  }

  /* ── the two lists ─────────────────────────────────────────────────────── */
  .lists {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 14px;
    align-items: start;
  }
  .lists.single {
    grid-template-columns: minmax(0, 1fr);
  }
  .card {
    min-width: 0;
    padding: 14px 8px 8px;
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
    background: var(--ground-3);
    /* The rows fold on the card's own width and not the page's: the card is half the page at
       one width and all of it at the next one down. */
    container: card / inline-size;
  }
  .card .block-head {
    padding: 0 8px;
  }
  .rows {
    display: flex;
    flex-direction: column;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
    padding: 8px;
    border-radius: var(--radius-sm);
    cursor: pointer;
    /* On the row and not on `:hover`: declared only under the hover rule, the fade plays on the
       way in and snaps on the way out. */
    transition: background var(--t-fast) var(--ease);
  }
  .row:hover {
    background: var(--ground-4);
  }
  .r-text {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 1px;
    min-width: 0;
    flex: 1;
  }
  .r-name {
    max-width: 100%;
    padding: 0;
    border: 0;
    background: none;
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-body);
    font-weight: 600;
    text-align: left;
    cursor: pointer;
  }
  .r-meta {
    max-width: 100%;
    font-size: var(--fs-secondary);
    color: var(--text-3);
  }
  .r-when {
    flex: none;
    font-size: var(--fs-caption);
    color: var(--text-3);
    white-space: nowrap;
  }
  .row:hover .btn.small:not(.done) {
    background: var(--ground-5);
  }
  /* The upload's age gives way before the title does. Under 440px of card the row is a cover,
     a name and a button, and a fourth thing in it is the one that costs the name its room. */
  @container card (max-width: 440px) {
    .r-when.uploaded {
      display: none;
    }
  }

  /* ── an empty library ──────────────────────────────────────────────────── */
  .first-run {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 100%;
    max-width: 860px;
    margin: 0 auto;
    padding: 44px 0 8px;
    text-align: center;
  }
  /* Three blank covers, fanned: the shelf with nothing on it yet. Decoration, and drawn from the
     ground steps and the accent so it is the same picture in every theme. */
  .stack {
    position: relative;
    width: 132px;
    height: 76px;
    margin-bottom: 22px;
  }
  .stack span {
    position: absolute;
    top: 6px;
    left: 34px;
    width: 64px;
    height: 64px;
    border: 1px solid var(--border-2);
    border-radius: var(--radius);
    background: var(--ground-4);
  }
  .stack span:nth-child(1) {
    transform: translateX(-34px) rotate(-9deg);
    background: var(--ground-3);
  }
  .stack span:nth-child(2) {
    transform: translateX(34px) rotate(9deg);
    background: var(--ground-3);
  }
  .stack span:nth-child(3) {
    top: 0;
    border-color: transparent;
    background: var(--accent-grad);
    box-shadow: var(--elev-2);
  }
  .fr-title {
    font-size: var(--fs-display);
    font-weight: 700;
    letter-spacing: var(--ls-tight);
    line-height: var(--lh-display);
    color: var(--text-1);
  }
  .fr-line {
    margin-top: 8px;
    font-size: var(--fs-body);
    line-height: var(--lh-snug);
    color: var(--text-2);
  }
  .fr-progress {
    width: min(360px, 100%);
    height: 4px;
    margin-top: 18px;
    border-radius: var(--radius-sm);
    background: var(--ground-4);
    overflow: hidden;
  }
  .ways {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 12px;
    width: 100%;
    margin-top: 30px;
  }
  .way {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
    padding: 14px;
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
    background: var(--ground-3);
    color: var(--text-1);
    font-family: var(--font-ui);
    text-align: left;
    cursor: pointer;
    transition:
      background var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .way:hover:not(:disabled) {
    background: var(--ground-4);
    border-color: var(--border-2);
  }
  .way:disabled {
    cursor: default;
    opacity: 0.6;
  }
  .way-icon {
    display: grid;
    place-items: center;
    flex: none;
    width: 36px;
    height: 36px;
    border-radius: var(--radius-sm);
    background: var(--ground-4);
    color: var(--text-2);
  }
  /* The first way is the one this kind of empty calls for, so it is the one in the accent. */
  .way.lead {
    border-color: var(--accent);
  }
  .way.lead .way-icon {
    background: var(--accent);
    color: var(--on-accent);
  }
  .way-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .way-title {
    font-size: var(--fs-body);
    font-weight: 600;
  }
  .way-sub {
    font-size: var(--fs-secondary);
    color: var(--text-3);
  }

  /* ── narrower pages ────────────────────────────────────────────────────── */
  /* The widths asked about below are the page inside its padding, which is what a container
     query measures: 48px less than the column, and 15px less again once the page scrolls.

     Four cards of a cover, three lines and a play button want about 285px each: less, and
     the line under the artist cannot say "Expert · 3 days ago" whole. Under 1160px they do not
     get it, so the row becomes two by two. That is the 1280px window, and the four across
     begin at about 1420px. */
  @container home (max-width: 1159px) {
    .jumps {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    /* Always one row of songs: more than one pushes the lists off the page. The ones past the
       last column are left out, and Discover has them. */
    .picks {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
    .picks > :global(:nth-child(n + 5)) {
      display: none;
    }
  }
  /* The two lists side by side leave each row under 200px of title below this. */
  @container home (max-width: 819px) {
    .lists {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  @container home (max-width: 719px) {
    .picks {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
    .picks > :global(:nth-child(n + 4)) {
      display: none;
    }
    .ways {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
