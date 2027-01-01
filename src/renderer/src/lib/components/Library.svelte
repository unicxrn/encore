<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import { get } from 'svelte/store'
  import { SvelteMap, SvelteSet } from 'svelte/reactivity'
  import type {
    CatalogFacets,
    CatalogSortField,
    ChartRecord,
    SortDirection
  } from '../../../../shared/schemas'
  import type {
    ChartLifetime,
    ChartPlaySummary,
    LifetimeScoreStatus,
    PlayDataStatus
  } from '../../../../shared/play'
  import { artUrl } from '../../../../shared/art'
  import type { CatalogGroups, GroupKind } from '../../../../shared/catalog-groups'
  import { LEVELS, type Level, type Part } from '../../../../shared/levels'
  import {
    PLAY_HISTORY_PROMISE,
    TRASH_PROMISE,
    removalMessage
  } from '../../../../shared/chart-removal'
  import {
    SETLIST_NAME_MAX,
    canJoinASetlist,
    isValidSetlistName,
    setlistEntryKey,
    setlistName,
    type Setlist
  } from '../../../../shared/setlists'
  import {
    formatBytes,
    msToTime,
    fallbackChartName,
    playedOn,
    stripRichText
  } from '../../../../shared/format'
  import { cancelScan, scanProgress, startScan } from '../stores/scan'
  import { encore } from '../stores/bridge'
  import { patchSettings, settings } from '../stores/settings'
  import { favourites } from '../stores/favourites'
  import { loadStorage, storage } from '../stores/library-storage'
  import {
    createSetlist,
    loadSetlists,
    setSetlistEntry,
    setlists,
    setlistsWith
  } from '../stores/setlists'
  import { refreshVerdicts, verdicts } from '../stores/updates'
  import {
    RECENT_DAYS,
    activeFilterCount,
    clearedFilters,
    effectiveSort,
    filterChips,
    groupPatch,
    libraryFilter,
    nextSort,
    tabCountFilter,
    toCatalogFilter,
    type LibraryFilterState,
    type LibraryTab
  } from '../stores/library-filter'
  import {
    NO_SELECTION,
    WALK_PAGE,
    fetchEveryMatch,
    isSelected,
    resolveSelection,
    rowsBetween,
    selectEverything,
    selectedCount,
    setSelected,
    type Selection
  } from '../library-selection'
  import { addedLabel, addedTitle } from '../added-label'
  import { libraryGap } from '../empty-state'
  import { issueTitle, summaryOfMark } from '../issue-summary'
  import {
    HEALTH_MARKS_MAX,
    HEALTH_ROWS_LIMIT_MAX,
    type HealthMark
  } from '../../../../shared/health'
  import {
    fetchHealthRows,
    healthMarks,
    healthRevision,
    healthSummary,
    initHealth,
    loadHealthSummary,
    refreshHealthMarks
  } from '../stores/health'
  import Icon from './Icon.svelte'
  import LibraryGroups from './LibraryGroups.svelte'
  import TidyDialog from './TidyDialog.svelte'
  import DiffPips from './DiffPips.svelte'
  import type { ChartTarget } from './Home.svelte'

  /** Whether the Tidy up dialog is open. */
  let tidying = $state(false)

  /**
   * What a row and the action bar hand back to the shell.
   *
   * `onSelectChart` is what a row does: it points the chart panel at a chart and leaves the list
   * exactly where it is. Above the shell's breakpoint that opens the panel; below it there is no
   * panel to open and the shell's own handler lands on the chart page instead, so this view
   * never needs to know the width. `onOpenChart` goes to the page outright and is what a
   * double-click does, for the reader who already knows that is where they are going.
   *
   * The four below those are optional, and an absent one is a control that is not drawn. Each
   * belongs to a screen this view does not own: the play queue, Asset Studio, the metadata
   * editor and the importer. A button whose handler is missing would be a button that does
   * nothing, which is the one thing a row of actions under a selection must not contain, so the
   * bar shows what is wired and no more. Once the shell passes all four they can become
   * required, and the type checker will then name the call site that forgot one.
   */
  let {
    onOpenChart,
    onSelectChart,
    onPlayAll,
    onOpenAssets,
    onEditMetadata,
    onImport
  }: {
    onOpenChart: (target: ChartTarget) => void
    onSelectChart: (target: ChartTarget) => void
    /** Queue these charts and start the first. The selection, in the order the list is in. */
    onPlayAll?: (charts: ChartRecord[]) => void
    /** Open Asset Studio on these charts, to fill in what they are missing. */
    onOpenAssets?: (charts: ChartRecord[]) => void
    /** Open the metadata editor on this one chart. Only ever offered for a selection of one. */
    onEditMetadata?: (chart: ChartRecord) => void
    /** Open the importer. Dropping a file on the window is the importer's own to handle. */
    onImport?: () => void
  } = $props()

  let charts = $state<ChartRecord[]>([])
  let total = $state(0)
  /**
   * Charts in the catalog with the filter box ignored. `total` alone cannot tell "you own
   * nothing" from "you own 207 and typed a word none of them contain", and the empty state used
   * to answer both by telling the user to go add a library folder.
   *
   * Fetched separately from `load()` rather than as a third promise inside it: this number only
   * moves when the catalog does, so it costs one query on mount and one per finished scan
   * instead of one per keystroke.
   */
  let libraryTotal = $state(0)
  let timer: ReturnType<typeof setTimeout> | null = null

  const PAGE = 100

  /**
   * The values the pickers offer, read from the catalog on mount and after every scan.
   *
   * Empty until the first answer arrives, and empty for good if the call fails: the pickers then
   * offer only their "any" option, which leaves the view exactly as capable as it was before
   * the pickers existed. Best effort, like the version badges, because a panel that cannot be
   * populated must not take the list down with it.
   */
  let facets = $state<CatalogFacets>({ artists: [], genres: [], charters: [], years: [] })

  /**
   * The sorts on offer, each with the words for its two directions.
   *
   * The direction pair is named per field rather than as one "ascending / descending" toggle:
   * "ascending" on a length column is a claim the user has to decode, and "shortest first" is
   * not. Explore's layout toggle makes the same argument for two labelled buttons over one
   * button whose label names either the state you are in or the one you are going to.
   */
  const SORTS: {
    value: CatalogSortField
    label: string
    asc: string
    desc: string
  }[] = [
    { value: 'title', label: 'Title', asc: 'A to Z', desc: 'Z to A' },
    { value: 'artist', label: 'Artist', asc: 'A to Z', desc: 'Z to A' },
    { value: 'album', label: 'Album', asc: 'A to Z', desc: 'Z to A' },
    { value: 'charter', label: 'Charter', asc: 'A to Z', desc: 'Z to A' },
    { value: 'year', label: 'Year', asc: 'Oldest first', desc: 'Newest first' },
    { value: 'length', label: 'Length', asc: 'Shortest first', desc: 'Longest first' },
    { value: 'added', label: 'Added', asc: 'Oldest first', desc: 'Newest first' }
  ]

  /** The sorts a column header carries. The other three are reached from the Filter panel. */
  const HEADER_SORTS: ReadonlySet<CatalogSortField> = new Set([
    'title',
    'charter',
    'length',
    'added'
  ])

  /**
   * A picker's options, with whatever it is currently set to guaranteed to be among them.
   *
   * Two moments need this. On a remount the restored value is set before the facets have been
   * fetched, and a select whose value matches no option falls back to showing its first one, so
   * the bar would read "any artist" while filtering by Rush. And a rescan can retire a value the
   * filter is still set to, which would do the same thing permanently. Keeping the value visible
   * means the control always says what the list is actually narrowed by.
   */
  function withCurrent(values: string[], current: string): string[] {
    return current && !values.includes(current) ? [current, ...values] : values
  }

  function withCurrentYear(values: number[], current: string): string[] {
    return withCurrent(
      values.map((year) => String(year)),
      current
    )
  }

  const currentSort = $derived(SORTS.find((s) => s.value === $libraryFilter.sort) ?? null)
  const activeFilters = $derived(activeFilterCount($libraryFilter))
  /** The order the list is in, which is what a column header draws its arrow from. */
  const sortInEffect = $derived(effectiveSort($libraryFilter))

  /**
   * The saved views, in the order they are drawn.
   *
   * "Never played" is the tab's name because it is the question, and it is the one place this
   * view says those two words: the filter behind it is "no plays recorded", and the line under
   * the tabs says exactly which records were asked whenever the tab is open. A tab reading "No
   * plays recorded" would be more careful and would not be found by anyone looking for the
   * charts they have not got round to.
   */
  const TABS: { id: LibraryTab; label: string; hint: string }[] = [
    { id: 'all', label: 'All', hint: 'Every chart in your library' },
    { id: 'favourites', label: 'Favourites', hint: 'The charts you hearted' },
    {
      id: 'recent',
      label: 'Recently added',
      hint: `Charts added in the last ${RECENT_DAYS} days`
    },
    { id: 'unplayed', label: 'Never played', hint: 'Charts with no play on record' },
    {
      id: 'attention',
      label: 'Needs attention',
      hint: 'Charts the last check found broken'
    }
  ]

  /**
   * How many charts each saved view holds over the whole library, or null for "not known".
   *
   * One `catalog:count` per tab, asked on mount and again whenever something that could move a
   * count has happened: a scan stopping, a removal, a heart, a recorded play. Never per
   * keystroke, because these are counts of the library and the filters do not touch them; see
   * `tabCountFilter`.
   *
   * Null is drawn as no figure at all, never as a zero. A count that failed to load and a view
   * that is empty are different facts, and "0" would state the second.
   *
   * `all` and `attention` are not in here. The first is `libraryTotal`, which this view already
   * keeps. The second is counted by the health summary: see `attentionCount`.
   */
  const tabCounts = $state<Record<'favourites' | 'recent' | 'unplayed', number | null>>({
    favourites: null,
    recent: null,
    unplayed: null
  })

  async function loadTabCount(tab: 'favourites' | 'recent' | 'unplayed'): Promise<void> {
    try {
      tabCounts[tab] = await encore().catalogCount(tabCountFilter(tab))
    } catch {
      // Best effort, like the facets: the tab still works without its figure.
    }
  }

  function loadTabCounts(): void {
    void loadTabCount('favourites')
    void loadTabCount('recent')
    void loadTabCount('unplayed')
  }

  /**
   * The charts the stored report finds breakage in, by path. Filled when "Needs attention" is
   * loaded and not before: no other tab reads it.
   *
   * Breakage is what the tab lists, and it is deliberately the narrower of the two things the
   * report holds. A report is roughly a hundred charting notes for every fault, and a tab
   * holding every chart with a note would be most of the library. Breakage is also what the
   * sidebar's figure beside Health counts, so the two say the same number about the same check.
   */
  const brokenPaths = new SvelteSet<string>()

  /**
   * Whether a check has ever finished: null until main has answered, then true or false.
   *
   * Main keeps the report in the catalog and checks by itself after every library scan, so
   * false is the state of a library that has only just been added. It is still drawn apart from
   * a clean one: "nobody has looked" must not read as "nothing is wrong".
   */
  const reportExists = $derived($healthSummary === null ? null : $healthSummary.checkedAt !== null)

  /**
   * The whole of "Needs attention" under the current filters, in the catalog's order.
   *
   * Held because this one view cannot be paged by the database. `catalog:query` has no
   * constraint on a chart's health and cannot be asked for a set of paths, so the view walks
   * every chart the other filters match, in the order SQL sorted them, and keeps the ones the
   * report finds broken. That is still a filter over the library and not over a page, which is
   * the property that matters, and it costs one round trip per five hundred charts each time
   * this tab is loaded. "Load more" then pages this list without asking anything.
   *
   * It goes when the catalog filter gains that constraint: this list and the walk are deleted
   * and the tab is a page like the others.
   */
  let attentionAll: ChartRecord[] = []

  /**
   * Null until a check has finished, so the tab draws no figure rather than a zero.
   *
   * Main's count of broken charts, which is the sidebar's number too. It needs no correcting
   * from the walk: a chart that leaves the catalog takes its stored findings with it.
   */
  const attentionCount = $derived(
    reportExists === true && $healthSummary !== null ? $healthSummary.brokenCharts : null
  )

  function countFor(tab: LibraryTab): number | null {
    if (tab === 'all') return libraryCounted ? libraryTotal : null
    if (tab === 'attention') return attentionCount
    return tabCounts[tab]
  }

  // The art protocol answers 404 when a row's md5 has no cached file (cache cleared, or a
  // sweep raced the catalog row) and 400 when the md5 is malformed; both arrive here as a
  // failed load. Remembering the md5s that failed lets the row fall back to the placeholder
  // instead of the browser's broken-image glyph. Since an error response carries no
  // Cache-Control, it also keeps a rebuilt list (a reload, a new filter) from re-requesting a
  // URL already known to be dead. The set is per-visit: App destroys this view on navigation,
  // so coming back retries everything.
  const artFailed = new SvelteSet<string>()

  /**
   * Play summaries for the rows on screen, keyed by Clone Hero checksum.
   *
   * Fetched one request per PAGE, never one per row: `playSummaries` takes a batch precisely so
   * a hundred badges cost a hundred rows' worth of one round trip, and the cap it enforces
   * (PLAY_SUMMARY_MAX, 500) is above this view's page size for the same reason.
   *
   * A checksum with no play is OMITTED from the answer rather than returned as zeroes, so an
   * absent entry here means Encore has watched no play of that chart. It also means "not fetched
   * yet" for the moment between a page landing and its summaries arriving, which is the same
   * thing on screen: nothing. It does NOT mean the row grows no badge, since Clone Hero's own
   * table is consulted as well; see badgeFor.
   *
   * A SvelteMap rather than a reassigned plain one, so "Load more" adds this page's entries
   * without rebuilding the map the rows already on screen are reading from.
   */
  const plays = new SvelteMap<string, ChartPlaySummary>()

  /**
   * What Clone Hero's OWN table says about the rows on screen, keyed the same way.
   *
   * The second of the two records behind a row's badge, fetched the same way and for the same
   * reason: one request per page, capped at the same 500. This one reaches back before Encore
   * was installed, which is why a row can now carry a count for a chart Encore never watched
   * being played.
   */
  const lifetimes = new SvelteMap<string, ChartLifetime>()

  /**
   * Whether the score files were readable, held once for the visit.
   *
   * Its own status rather than `playStatus`, because it is its own source: a machine can have a
   * full score table and an empty Encore log, or the other way round. Null until the first page
   * answers, or for good if the channel is not there.
   */
  let lifetimeStatus = $state<LifetimeScoreStatus | null>(null)

  /**
   * What `playStatus` said, asked once per mount and shared by every page.
   *
   * The gate the preload comment asks for. Null means the question has not been answered yet or
   * could not be; either way nothing is drawn, which is also what a machine with no Clone Hero
   * gets. Held as a promise so the pages that load concurrently on mount queue behind one
   * request instead of firing one each.
   */
  let playStatus = $state<PlayDataStatus | null>(null)
  let playStatusRequest: Promise<PlayDataStatus | null> | null = null

  function requestPlayStatus(): Promise<PlayDataStatus | null> {
    playStatusRequest ??= (async () => {
      try {
        const status = await encore().playStatus()
        playStatus = status
        return status
      } catch {
        // Best effort, like the facets and the version badges: this column is an addition to a
        // list that is complete without it, and nothing here may take the list down.
        return null
      }
    })()
    return playStatusRequest
  }

  /**
   * Summaries for one page of rows.
   *
   * `append` decides whether this extends the map or replaces it, matching what `load()` just
   * did to `charts`: a fresh page one is a new list, and keeping the previous filter's entries
   * would grow the map for the life of the visit with rows nothing can show.
   *
   * Charts with no `cloneHeroChecksum` are dropped before the request. Nothing can ever join a
   * play to them, and sending them would only spend the request's cap.
   */
  async function loadPlays(rows: ChartRecord[], append: boolean): Promise<void> {
    const status = await requestPlayStatus()
    if (!status?.available) return
    const checksums = [
      ...new Set(rows.map((row) => row.cloneHeroChecksum).filter((sum) => sum !== null))
    ]
    if (checksums.length === 0) {
      if (!append) plays.clear()
      return
    }
    try {
      const summaries = await encore().playSummaries(checksums)
      // Cleared after the answer arrives, not before it is asked for: clearing up front would
      // blank the badges already on screen for as long as the round trip takes.
      if (!append) plays.clear()
      for (const summary of summaries) plays.set(summary.checksum, summary)
    } catch {
      // See requestPlayStatus.
    }
  }

  /**
   * Clone Hero's own rows for one page, fetched beside the summaries above.
   *
   * Not behind `playStatus`: the score files are a separate record with a separate status, and
   * gating them on Encore's log would hide a year of play counts from exactly the user who has
   * just installed Encore and has no log at all. Skipped on later pages once the first answer
   * has said there is nothing to read.
   */
  async function loadLifetime(rows: ChartRecord[], append: boolean): Promise<void> {
    if (lifetimeStatus && !lifetimeStatus.available) return
    const checksums = [
      ...new Set(rows.map((row) => row.cloneHeroChecksum).filter((sum) => sum !== null))
    ]
    try {
      // Asked even for a page where no row carries a checksum: the answer's `status` is what the
      // "No plays recorded" caveat under the tabs adapts to, and that sentence has to be
      // right whether or not this particular page had anything to look up.
      const answer = await encore().playLifetime(checksums)
      lifetimeStatus = answer.status
      if (!append) lifetimes.clear()
      for (const row of answer.charts) lifetimes.set(row.checksum, row)
    } catch {
      // Best effort, exactly like the summaries: an addition to a list that is complete without
      // it. A bridge with no lifetime channel lands here and the rows fall back to the log.
    }
  }

  function playFor(chart: ChartRecord): ChartPlaySummary | null {
    return chart.cloneHeroChecksum ? (plays.get(chart.cloneHeroChecksum) ?? null) : null
  }

  function lifetimeFor(chart: ChartRecord): ChartLifetime | null {
    return chart.cloneHeroChecksum ? (lifetimes.get(chart.cloneHeroChecksum) ?? null) : null
  }

  /** What a row's Plays cell says, and which of the two records it came from. */
  interface PlayBadge {
    /** The count to draw, or null for a record that exists without a number behind it. */
    count: number | null
    lifetime: boolean
    title: string
  }

  /**
   * One count per row, never two.
   *
   * There are two records and one column. A second figure beside the first would be two numbers
   * a reader has to tell apart at a glance in a list they are scanning, and the obvious reading
   * of two numbers side by side is the one thing this feature must not invite: they are not
   * addends. The lifetime count already contains the observed one.
   *
   * So the cell shows the LIFETIME count whenever Clone Hero has one, because it is the superset
   * and the number the user recognises as theirs, and falls back to Encore's log when it does
   * not. The hover says which record answered and, when both did, how much of the count Encore
   * saw for itself, worded as a share of the total rather than as a figure beside it.
   */
  function badgeFor(chart: ChartRecord): PlayBadge | null {
    const life = lifetimeFor(chart)
    const seen = playFor(chart)
    if (life && life.lifetimePlays > 0) {
      return { count: life.lifetimePlays, lifetime: true, title: lifetimeTitle(life, seen) }
    }
    // A score row with a zero play count: Clone Hero knows the chart and has no number for it.
    // A zero would be a claim, and an empty cell would throw away the one thing the record does
    // say, so the cell draws a mark that says "played" and no more.
    if (life?.everPlayed) return { count: null, lifetime: true, title: lifetimeTitle(life, seen) }
    if (seen) return { count: seen.timesPlayed, lifetime: false, title: playTitle(seen) }
    return null
  }

  /** The hover for a badge drawn from Clone Hero's own table. */
  function lifetimeTitle(life: ChartLifetime, seen: ChartPlaySummary | null): string {
    const parts: string[] = [
      life.lifetimePlays > 0
        ? "Clone Hero's own count, over every play you have made of this chart."
        : 'Clone Hero has a record of this chart but no play count for it.'
    ]
    if (life.best !== null) {
      parts.push(`Best score ${life.best.score.toLocaleString()} at ${life.best.percent}%.`)
    }
    // Said whenever there is one, whether or not a confirmed best was found: a chart with both
    // kinds of row is showing the best of the ones Encore can read, and a hover that stayed
    // quiet about that would be presenting a partial best as the whole one.
    if (life.unconfirmedRows > 0) {
      parts.push(
        'Clone Hero also keeps a score for it on a scale Encore cannot read, so no best score is shown for that one. The play count is unaffected.'
      )
    }
    // A share of the count above it, never a second figure beside it.
    if (life.observedPlays > 0) {
      parts.push(`Encore watched ${life.observedPlays.toLocaleString()} of them happen.`)
      if (seen?.lastPlayedAt) parts.push(`The last was ${playedOn(seen.lastPlayedAt)}.`)
    }
    return parts.join(' ')
  }

  /**
   * The badge's hover text: what the count is worth, in one line.
   *
   * `bestAccuracy` belongs to the best-SCORING play rather than the most accurate one (see
   * main/play/store.ts), so the two sit together in one sentence instead of reading as two
   * independent bests.
   */
  function playTitle(play: ChartPlaySummary): string {
    const parts: string[] = []
    if (play.bestScore !== null) {
      const accuracy =
        play.bestAccuracy !== null ? ` at ${(play.bestAccuracy * 100).toFixed(1)}%` : ''
      parts.push(`Best score ${play.bestScore.toLocaleString()}${accuracy}.`)
    }
    if (play.everFc) parts.push('Full combo at least once.')
    if (play.lastPlayedAt) parts.push(`Last played ${playedOn(play.lastPlayedAt)}.`)
    parts.push('Counted only from when Encore started watching Clone Hero.')
    return parts.join(' ')
  }

  /** True once either record has answered with something to draw. */
  const anyPlayRecord = $derived(
    playStatus?.available === true || lifetimeStatus?.available === true
  )

  /**
   * The three instruments a row draws pips for, which are Explore's first three.
   *
   * The catalog stores eleven difficulty ratings and the chart page draws all of them. A list
   * row draws the three anybody scans a library for, in the order a band is written down.
   *
   * Explore draws five. That is not this list disagreeing with it: Explore's row folds the
   * difficulty onto a line of its own where its column is narrow, so its five groups cost the
   * title nothing there, and this table keeps the difficulty in a column of its own at every
   * width. Five groups want 210px against the 120px three take, and in a fixed table those 90px
   * come straight off the chart column, which at the narrowest view is 276px.
   */
  const ROW_PARTS: readonly {
    key: string
    label: string
    tier: (c: ChartRecord) => number | null
  }[] = [
    { key: 'guitar', label: 'Guitar', tier: (c) => c.diffGuitar },
    { key: 'bass', label: 'Bass', tier: (c) => c.diffBass },
    { key: 'drums', label: 'Drums', tier: (c) => c.diffDrums }
  ]

  /**
   * The row's second line: artist, album, year and genre, separated by a middle dot.
   *
   * Explore's row says artist, album and year, and this says the same three in the same order
   * so a chart reads the same in both lists. Genre follows them rather than leading, because
   * every field here is filterable and a filter on something the row does not show is a filter
   * on something the user cannot see, and genre is the one of the four the eye gives up first
   * when the line runs out of room. The year moved here from a column of its own: it is part of
   * naming a song, not a measurement to line up down the list.
   *
   * One line for all four rather than a line each: this is the only text in the row that grows
   * with what a chart happens to carry, and every line it took would be a line on every row,
   * which is what the density of a two hundred chart list is made of. Empty fields drop out with
   * their separator rather than leaving a gap.
   */
  function metaLine(chart: ChartRecord): string {
    return [
      stripRichText(chart.artist),
      stripRichText(chart.album),
      chart.year === null ? '' : String(chart.year),
      stripRichText(chart.genre)
    ]
      .filter(Boolean)
      .join(' \u00b7 ')
  }

  function coverFor(chart: ChartRecord): string | null {
    return chart.albumArtMd5 && !artFailed.has(chart.albumArtMd5) ? artUrl(chart.albumArtMd5) : null
  }

  // `explainIssue` needs to know which machine this is, because badVideo is a fault on Linux and
  // a portability note everywhere else. Read once: it cannot change while the app runs.
  const platform = encore().platform

  /**
   * What the stored report holds against each chart on screen, by path.
   *
   * Main answers this from the catalog for exactly the paths asked about, so the marks cost one
   * request per 250 rows drawn and nothing for the rest of the library. A chart with no entry
   * has not been checked, and draws nothing: a row with nothing to say looks the same as a
   * clean one here, and Health is the place that says which it is.
   *
   * Kept here and not read straight off `healthMarks` because that store describes the last
   * request only, and a list grown by "Load more" past 250 rows takes more than one.
   */
  const marksByPath = new SvelteMap<string, HealthMark>()
  let marksSeq = 0

  /**
   * Ask about every row on screen again. Only the newest call's answer is kept, since a page
   * landing and the report changing can each start one while another is out.
   */
  async function loadMarks(): Promise<void> {
    const seq = ++marksSeq
    const paths = charts.map((chart) => chart.path)
    const found: HealthMark[] = []
    for (let at = 0; at < paths.length; at += HEALTH_MARKS_MAX) {
      const part = paths.slice(at, at + HEALTH_MARKS_MAX)
      // Never rejects: a failed read leaves the store as it was, and the lookup below then
      // finds none of these paths in it.
      await refreshHealthMarks(part)
      if (seq !== marksSeq) return
      const answered = get(healthMarks)
      for (const path of part) {
        const mark = answered.get(path)
        if (mark) found.push(mark)
      }
    }
    marksByPath.clear()
    for (const mark of found) marksByPath.set(mark.path, mark)
  }

  // A repair, an undo or a finished check moves the report. The rows on screen are asked about
  // again, and so is the tab that is built from it.
  let seenRevision = get(healthRevision)
  $effect(() => {
    const revision = $healthRevision
    if (revision === seenRevision) return
    seenRevision = revision
    untrack(() => {
      if (get(libraryFilter).tab === 'attention') void load()
      else void loadMarks()
    })
  })

  /** The row's health mark, or null for a chart with nothing recorded against it. */
  function healthOf(chart: ChartRecord): { title: string } | null {
    const mark = marksByPath.get(chart.path)
    if (!mark) return null
    // Named for what actually looked. These findings came off this disk, not off api.enchor.us,
    // and they are as fresh as the last check and not as fresh as the chart.
    const title = issueTitle(summaryOfMark(mark, platform), "Encore's last check")
    return title === null ? null : { title }
  }

  /**
   * Every chart with a blocking finding, read a page of findings at a time.
   *
   * Only the blocking ones are asked for, which on a real library is a few hundred rows of a
   * report of tens of thousands, and only when this tab is loaded.
   */
  async function readBrokenPaths(): Promise<string[]> {
    const paths: string[] = []
    for (let offset = 0; ;) {
      const page = await fetchHealthRows({
        severity: 'blocking',
        offset,
        limit: HEALTH_ROWS_LIMIT_MAX
      })
      for (const row of page.rows) paths.push(row.chartPath)
      offset += page.rows.length
      if (page.rows.length === 0 || offset >= page.total) return paths
    }
  }

  /**
   * A catalog query that failed, in the words it failed with.
   *
   * Kept apart from the scan's error: a scan that fails leaves the catalog as it was, while a
   * query that fails leaves THIS LIST empty, and an empty list under a 0 count is exactly what
   * the empty state below reads as "you own nothing". Cleared on the next successful load.
   */
  let loadError = $state<string | null>(null)

  /**
   * Removing charts, which is the only thing this list does that takes something away.
   *
   * It used to be a button on every row. A destructive control repeated down the whole screen
   * is a hundred chances to press it by accident and a column of red for a thing done rarely,
   * so it is one button now, in the bar that appears under a selection, and it acts on what is
   * ticked. One chart is removed by ticking one chart.
   *
   * `pendingRemoval` is the list being confirmed, and it is the charts themselves rather than
   * the selection. The selection may say "everything this view matches", which is a query; the
   * question the user answers has to be about a number, so the query is run first, the answer
   * is what the confirmation counts, and that same answer is what gets removed. Nothing is
   * re-read between the question and the act.
   */
  let pendingRemoval = $state<ChartRecord[] | null>(null)
  /** Why a removal failed. The charts it names and their catalog rows are all still there. */
  let removeError = $state<string | null>(null)

  /** The confirmation's safe button, which is where focus goes when the question appears. */
  let keepButton = $state<HTMLButtonElement | null>(null)

  /**
   * The sentence a removal of several charts makes about where they go.
   *
   * `TRASH_PROMISE` in shared/chart-removal.ts is the same promise about one chart, and its
   * grammar is singular ("It goes to"), so it cannot be reused under a count. The two say the
   * same two things in the same order: the Trash, and that nothing is ever deleted for good.
   */
  const TRASH_PROMISE_MANY =
    'They go to your system Trash, so you can put them back from there. Encore never deletes a ' +
    'chart permanently.'

  /** How many of the charts being confirmed are past the pages the list has loaded. */
  const pendingUnseen = $derived.by(() => {
    if (pendingRemoval === null) return 0
    const loaded = new Set(charts.map((row) => row.path))
    return pendingRemoval.filter((chart) => !loaded.has(chart.path)).length
  })

  function confirmRemoval(): Promise<void> {
    return pendingRemoval === null ? Promise.resolve() : removeCharts(pendingRemoval)
  }

  /**
   * The first few charts being confirmed, by name, so the number has faces.
   *
   * Three and a count of the rest. A confirmation that listed twelve hundred titles would be
   * a page nobody reads on the way to the button.
   */
  const pendingNames = $derived.by(() => {
    if (pendingRemoval === null) return ''
    const named = pendingRemoval.slice(0, 3).map((chart) => chartTitle(chart))
    const rest = pendingRemoval.length - named.length
    return rest > 0
      ? `${named.join(', ')} and ${rest.toLocaleString()} more.`
      : `${named.join(', ')}.`
  })

  async function askToRemove(): Promise<void> {
    const list = await chosen()
    if (list === null || list.length === 0) return
    removeError = null
    pendingRemoval = list
    await tick()
    keepButton?.focus()
  }

  /**
   * Move the confirmed charts to the Trash, one at a time, and take their rows out of the list.
   *
   * One at a time because `chart:remove` takes one path, and in order so that a stop leaves a
   * clean line between what went and what did not. A chart that fails is left exactly where it
   * was and the rest carry on: twelve hundred removals should not all be abandoned because one
   * folder was open in another program.
   *
   * The rows are dropped here rather than by re-running `load()` after a single removal. The
   * watcher will notice the folder disappear and run a scan of its own a couple of seconds
   * later, and re-querying now would race it for no gain and reshuffle a paged list under the
   * user's cursor. After several, the page is refilled instead: the rows that left were most of
   * what was on screen, and a list of three rows above a Load more button is not a list.
   */
  async function removeCharts(list: ChartRecord[]): Promise<void> {
    pendingRemoval = null
    removeError = null
    notice = null
    busy = true
    stopRequested = false
    working = { verb: 'Moving', done: 0, of: list.length }
    const gone: ChartRecord[] = []
    const failed: { chart: ChartRecord; message: string }[] = []
    let trashed = 0
    for (const chart of list) {
      if (stopRequested) break
      try {
        const result = await encore().chartRemove(chart.path)
        gone.push(chart)
        if (result.outcome === 'trashed') trashed++
        if (list.length === 1) notice = removalMessage(result.outcome, chartTitle(chart))
      } catch (err) {
        // Nothing moved. The row stays exactly where it was, which is what the message says.
        failed.push({ chart, message: err instanceof Error ? err.message : String(err) })
      }
      working = { verb: 'Moving', done: gone.length + failed.length, of: list.length }
    }
    busy = false
    working = null

    const left = new Set(gone.map((chart) => chart.path))
    charts = charts.filter((row) => !left.has(row.path))
    attentionAll = attentionAll.filter((row) => !left.has(row.path))
    total = Math.max(0, total - gone.length)
    libraryTotal = Math.max(0, libraryTotal - gone.length)
    // The tab's figure is main's count, and main has just lost these charts' findings with
    // the charts.
    if ([...left].some((path) => brokenPaths.delete(path))) void loadHealthSummary()
    // Whatever could not be moved stays ticked, so the next press is a retry of exactly those.
    anchor = null
    selection = setSelected(
      NO_SELECTION,
      failed.map((entry) => entry.chart),
      true
    )

    if (list.length > 1) {
      const stopped = list.length - gone.length - failed.length
      const parts: string[] = []
      if (trashed > 0) parts.push(`Moved ${countOf(trashed)} to the Trash.`)
      if (gone.length > trashed) {
        parts.push(
          `${countOf(gone.length - trashed)} no longer on disk, so only the catalog entry was removed.`
        )
      }
      if (stopped > 0) parts.push(`Stopped with ${countOf(stopped)} left where they were.`)
      notice = parts.length > 0 ? parts.join(' ') : null
    }
    if (failed.length === 1 && list.length === 1) {
      removeError = `Could not move that chart to the Trash: ${failed[0].message}. It is still on disk and still in your library.`
    } else if (failed.length > 0) {
      removeError =
        `Could not move ${countOf(failed.length)} to the Trash. Each is still on disk, still in ` +
        `your library and still ticked. The first was ${chartTitle(failed[0].chart)}: ${failed[0].message}.`
    }
    if (gone.length > 0) loadTabCounts()
    if (gone.length > 1) void load()
  }

  /** The name a row shows, which is also the name the confirmation has to use. */
  function chartTitle(chart: ChartRecord): string {
    return stripRichText(chart.name) || fallbackChartName(chart.path)
  }

  /** What the row announces itself as, in Explore's words for the same sentence. */
  function chartLabel(chart: ChartRecord): string {
    const artist = stripRichText(chart.artist)
    const charter = stripRichText(chart.charter)
    const attribution = [artist ? `by ${artist}` : '', charter ? `charted by ${charter}` : '']
      .filter(Boolean)
      .join(', ')
    return attribution ? `${chartTitle(chart)} ${attribution}` : chartTitle(chart)
  }

  /**
   * Which charts are ticked. `library-selection.ts` says what the two shapes are and why.
   *
   * Cleared by anything that changes WHICH charts the view matches: a tab, a filter, the search
   * box. A tick is a tick on a chart in the set on screen, and carrying it into a different set
   * is how "Remove 3" comes to name three charts the user can no longer see. A sort does not
   * clear it, because the same charts are still there in another order.
   */
  let selection = $state.raw<Selection>(NO_SELECTION)
  /** The row a shift-click measures from: the last one ticked by hand. A path, not an index. */
  let anchor: string | null = null

  const picked = $derived(selectedCount(selection, total))

  /**
   * What the bar says is selected, in the terms of the set it is selected from.
   *
   * The `all` shape names the view and its whole count, so nobody reads "1,204 selected" as the
   * hundred rows they can see. It is also the sentence that makes the header checkbox honest:
   * ticking it selects what the view matches, and this is where that is said before any action
   * is pressed.
   */
  const pickedLabel = $derived.by(() => {
    if (!selection.all) return `${picked.toLocaleString()} selected`
    return selection.excluded.size === 0
      ? `All ${picked.toLocaleString()} in this view selected`
      : `${picked.toLocaleString()} of ${total.toLocaleString()} in this view selected`
  })

  function changeSelection(next: Selection): void {
    selection = next
    // A question about one selection must not be answered about another.
    pendingRemoval = null
    setlistMenu = false
  }

  function clearSelection(): void {
    anchor = null
    changeSelection(NO_SELECTION)
  }

  /**
   * A press on a row's checkbox, or on the cell around it.
   *
   * Shift measures from the last row ticked by hand and ticks everything between, which can
   * only ever be rows that are loaded: that is all a click can reach. The box's own `checked`
   * is written back at the end because the browser has already flipped it by the time this
   * runs, and a shift-click on a row that was already ticked would otherwise leave it showing
   * empty while the selection still holds it.
   */
  function pickRow(event: MouseEvent, chart: ChartRecord, index: number): void {
    const from = anchor === null ? -1 : charts.findIndex((row) => row.path === anchor)
    if (event.shiftKey && from !== -1) {
      changeSelection(setSelected(selection, rowsBetween(charts, from, index), true))
    } else {
      changeSelection(setSelected(selection, [chart], !isSelected(selection, chart.path)))
      anchor = chart.path
    }
    const box = (event.currentTarget as HTMLElement).querySelector('input')
    if (box) box.checked = isSelected(selection, chart.path)
  }

  /**
   * The header checkbox: everything the view matches, or nothing.
   *
   * Not "every row on screen". With a hundred rows loaded out of 1,204 this selects 1,204, and
   * the bar says so the moment it appears. A partly ticked list goes to everything first and
   * to nothing on the next press, which is the order every mail client taught.
   */
  function pickAll(event: MouseEvent): void {
    anchor = null
    const everything = selection.all && selection.excluded.size === 0
    changeSelection(everything ? NO_SELECTION : selectEverything())
    const box = event.currentTarget as HTMLInputElement
    box.checked = selection.all
    box.indeterminate = false
  }

  /** Every chart the current view matches, asked of the catalog now. */
  function everyMatch(): Promise<ChartRecord[]> {
    const state = get(libraryFilter)
    if (state.tab === 'attention') return Promise.resolve(attentionAll)
    return fetchEveryMatch(
      (filter) => encore().catalogQuery(filter),
      toCatalogFilter(state, { offset: 0, limit: WALK_PAGE })
    )
  }

  /** True while the selection is being read back from the catalog, or an action is running. */
  let busy = $state(false)
  /** Why an action on the selection could not start. Nothing was changed. */
  let actionError = $state<string | null>(null)

  /**
   * The charts the bar's buttons act on, or null when they could not be read.
   *
   * Every action goes through here, so "all of them" is turned into charts in one place and
   * each action is handed a list rather than a promise about one.
   */
  async function chosen(): Promise<ChartRecord[] | null> {
    busy = true
    actionError = null
    try {
      const list = await resolveSelection(selection, everyMatch)
      // In the order the list is in, not the order the boxes were ticked: "Play all" on three
      // rows plays them top to bottom, and the removal names the first three as the eye meets
      // them. A ticked chart that is no longer among the loaded rows keeps its place at the end.
      const place = new Map(charts.map((row, i) => [row.path, i]))
      const at = (chart: ChartRecord): number => place.get(chart.path) ?? Number.MAX_SAFE_INTEGER
      return selection.all ? list : [...list].sort((a, b) => at(a) - at(b))
    } catch (err) {
      actionError = err instanceof Error ? err.message : String(err)
      return null
    } finally {
      busy = false
    }
  }

  async function playAll(): Promise<void> {
    const list = await chosen()
    if (list !== null && list.length > 0) onPlayAll?.(list)
  }

  async function openAssets(): Promise<void> {
    const list = await chosen()
    if (list !== null && list.length > 0) onOpenAssets?.(list)
  }

  async function editMetadata(): Promise<void> {
    const list = await chosen()
    // Checked again on the resolved list: the bar enabled this on a count, and the catalog is
    // what says how many charts that count turned out to be.
    if (list !== null && list.length === 1) onEditMetadata?.(list[0])
  }

  /**
   * What an action that runs chart by chart has got through, for the bar to say.
   *
   * Two of the bar's actions are loops over a channel that takes one chart: there is no batch
   * removal and no batch setlist write. Twelve hundred of either is long enough to need a count
   * and a way to stop.
   */
  let working = $state<{ verb: string; done: number; of: number } | null>(null)
  let stopRequested = false

  /** What the last action did, kept above the list until the next one. */
  let notice = $state<string | null>(null)

  /** Whether the setlist picker is open over the bar. */
  let setlistMenu = $state(false)
  let newSetlist = $state('')
  /** Why the picker could not do what was asked, said inside it. */
  let setlistError = $state<string | null>(null)

  async function openSetlistMenu(): Promise<void> {
    setlistMenu = !setlistMenu
    setlistError = null
    if (!setlistMenu) return
    try {
      // Once per launch and a no-op after that; the shell has usually asked already.
      await loadSetlists()
    } catch (err) {
      setlistError = err instanceof Error ? err.message : String(err)
    }
  }

  /**
   * Put the selection in a setlist, through the same write the chart panel uses.
   *
   * One call per chart, because that is the channel there is. A chart with no name in its
   * song.ini is skipped and counted rather than attempted: a setlist entry is keyed on the
   * name, the artist and the charter, and `canJoinASetlist` is the one rule about that.
   */
  async function addToSetlist(target: Setlist): Promise<void> {
    setlistMenu = false
    const selected = await chosen()
    if (selected === null) return
    const joinable = selected.filter((chart) => canJoinASetlist(setlistEntryKey(chart)))
    const unnamed = selected.length - joinable.length
    const fresh = joinable.filter((chart) => !setlistsWith(get(setlists), chart).has(target.id))
    const already = joinable.length - fresh.length
    busy = true
    stopRequested = false
    working = { verb: 'Adding', done: 0, of: fresh.length }
    let added = 0
    try {
      for (const chart of fresh) {
        if (stopRequested) break
        await setSetlistEntry(target.id, chart, true)
        added++
        working = { verb: 'Adding', done: added, of: fresh.length }
      }
    } catch (err) {
      actionError = err instanceof Error ? err.message : String(err)
    } finally {
      busy = false
      working = null
    }
    const parts = [`Added ${countOf(added)} to ${target.name}.`]
    if (already > 0) parts.push(`${countOf(already)} already in it.`)
    if (unnamed > 0) {
      parts.push(
        `${countOf(unnamed)} skipped: a chart with no name in its song.ini cannot be kept on a list.`
      )
    }
    if (added < fresh.length) parts.push(`Stopped with ${countOf(fresh.length - added)} to go.`)
    notice = parts.join(' ')
  }

  async function createAndAdd(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    const name = setlistName(newSetlist)
    if (!isValidSetlistName(name)) return
    setlistError = null
    try {
      await createSetlist(name)
    } catch (err) {
      setlistError = err instanceof Error ? err.message : String(err)
      return
    }
    // The newest one of that name. Main answers with the whole list, oldest first.
    const made = [...get(setlists)].reverse().find((list) => list.name === name)
    newSetlist = ''
    if (made) await addToSetlist(made)
  }

  /** "1 chart", "3 charts": a count with its noun, since every sentence above needs one. */
  function countOf(n: number): string {
    return `${n.toLocaleString()} ${n === 1 ? 'chart' : 'charts'}`
  }

  /**
   * Which load is the current one.
   *
   * A tab, a filter and a finished scan can each start a load while an earlier one is still out,
   * and "Needs attention" takes several round trips where the others take one. Without this the
   * slower answer could land last and draw one view's rows under another view's tab.
   */
  let loadSeq = 0
  let scroller = $state<HTMLElement | null>(null)

  /** The groups on screen, or null while songs are, or while the first answer is on its way. */
  let groups = $state<CatalogGroups | null>(null)

  async function load(append = false): Promise<void> {
    const seq = ++loadSeq
    const state = get(libraryFilter)
    try {
      if (state.view !== 'songs') {
        const filter = toCatalogFilter(state, { offset: 0, limit: PAGE })
        const [found, count] = await Promise.all([
          encore().catalogGroups({ by: state.view, part: state.levelPart, filter }),
          encore().catalogCount(filter)
        ])
        if (seq !== loadSeq) return
        groups = found
        charts = []
        total = count
        loadError = null
        return
      }
      if (state.tab === 'attention') {
        await loadAttention(state, append, seq)
        return
      }
      const offset = append ? charts.length : 0
      // Read straight from the store rather than from a copy: the sort has to reach the query,
      // because the list is paged and the page the database picks depends on the order it is in.
      const filter = toCatalogFilter(state, { offset, limit: PAGE })
      const [rows, count] = await Promise.all([
        encore().catalogQuery(filter),
        encore().catalogCount(filter)
      ])
      if (seq !== loadSeq) return
      groups = null
      charts = append ? [...charts, ...rows] : rows
      total = count
      loadError = null
      // One batch for the page that just landed, not one per row, and not awaited: the list is
      // complete without badges and must not wait on them to paint.
      void loadPlays(rows, append)
      void loadLifetime(rows, append)
      void loadMarks()
    } catch (err) {
      if (seq === loadSeq) loadError = err instanceof Error ? err.message : String(err)
    }
  }

  /**
   * One page of "Needs attention". See `attentionAll` for why this is not a catalog page.
   *
   * The broken charts are read first. With none there is nothing to walk and the catalog is
   * not asked at all, which is also what happens before any check has finished.
   */
  async function loadAttention(
    state: LibraryFilterState,
    append: boolean,
    seq: number
  ): Promise<void> {
    if (!append) {
      const broken = await readBrokenPaths()
      const every =
        broken.length === 0
          ? []
          : await fetchEveryMatch(
              (filter) => encore().catalogQuery(filter),
              toCatalogFilter(state, { offset: 0, limit: WALK_PAGE })
            )
      if (seq !== loadSeq) return
      brokenPaths.clear()
      for (const path of broken) brokenPaths.add(path)
      attentionAll = every.filter((chart) => brokenPaths.has(chart.path))
    }
    groups = null
    const rows = attentionAll.slice(append ? charts.length : 0, (append ? charts.length : 0) + PAGE)
    charts = append ? [...charts, ...rows] : rows
    total = attentionAll.length
    loadError = null
    void loadPlays(rows, append)
    void loadLifetime(rows, append)
    void loadMarks()
  }

  /** True once the catalog has said how many charts it holds, so "All" can draw a figure. */
  let libraryCounted = $state(false)

  async function loadLibraryTotal(): Promise<void> {
    try {
      libraryTotal = await encore().catalogCount({ search: '', offset: 0, limit: PAGE })
      libraryCounted = true
    } catch {
      // The list's own query reports a catalog that cannot be read; this one only feeds a figure.
    }
  }

  async function loadFacets(): Promise<void> {
    try {
      facets = await encore().catalogFacets()
    } catch {
      // Best effort: the pickers keep whatever they had, which on a cold start is nothing but
      // their "any" option. Nothing here is allowed to empty the list.
    }
  }

  /**
   * Apply a change to the filters or the sort and re-query.
   *
   * `debounce` is for the typed controls only. A picker or a toggle is one decision the user has
   * already made, so waiting 200ms to act on it is just lag; a text box is mid-sentence on every
   * keystroke. Any change resets the list to page one, which `load()` does by ignoring the rows
   * already on screen when it is not appending.
   *
   * A change to anything but the order also empties the selection: see `selection`.
   */
  function setFilter(patch: Partial<LibraryFilterState>, debounce = false): void {
    libraryFilter.update((prev) => ({ ...prev, ...patch }))
    if (Object.keys(patch).some((key) => key !== 'sort' && key !== 'direction')) clearSelection()
    if (timer) clearTimeout(timer)
    if (debounce) timer = setTimeout(() => void load(), 200)
    else void load()
  }

  /**
   * Open a saved view.
   *
   * The two toggles a tab stands for are switched off on the way in. "Favourites" with the
   * Favourites filter also on is the same constraint twice, and it would draw a chip for a
   * filter that taking off changes nothing.
   */
  function setTab(tab: LibraryTab): void {
    if (get(libraryFilter).tab === tab) return
    setFilter({
      tab,
      // The report is not in the catalog, so what needs attention cannot be gathered into groups.
      ...(tab === 'attention' ? { view: 'songs' as const, from: null } : {}),
      ...(tab === 'favourites' ? { favouritesOnly: false } : {}),
      ...(tab === 'unplayed' ? { neverPlayed: false } : {})
    })
  }

  const VIEWS: { id: 'songs' | GroupKind; label: string }[] = [
    { id: 'songs', label: 'Songs' },
    { id: 'artist', label: 'Artists' },
    { id: 'genre', label: 'Genres' },
    { id: 'level', label: 'Difficulty' }
  ]

  const BACK: Record<GroupKind, string> = {
    artist: 'All artists',
    genre: 'All genres',
    level: 'All levels'
  }

  /**
   * Show songs, or the groups they fall into.
   *
   * Going to the artists takes off the artist that was open: the list would otherwise be that
   * one artist again. Every other filter stays, so the artists of the favourites can be seen.
   */
  function setView(view: 'songs' | GroupKind): void {
    const state = get(libraryFilter)
    if (state.view === view && state.from === null) return
    groups = null
    setFilter({
      view,
      from: null,
      ...(view === 'songs' ? {} : groupPatch(view, '')),
      ...(view === 'level' ? { levelPart: get(settings).playedPart } : {}),
      ...(view !== 'songs' && state.tab === 'attention' ? { tab: 'all' as const } : {})
    })
  }

  function openGroup(value: string): void {
    const kind = get(libraryFilter).view
    if (kind === 'songs') return
    setFilter({ view: 'songs', from: kind, ...groupPatch(kind, value) })
    if (scroller) scroller.scrollTop = 0
  }

  /** The part Discover asks about too, so the choice made here is the one made there. */
  function setPart(part: Part): void {
    void patchSettings({ playedPart: part }).catch(() => {
      // The groups still show the part that was picked. Only remembering it failed.
    })
    setFilter({ levelPart: part })
  }

  function clearFilters(): void {
    libraryFilter.update(clearedFilters)
    clearSelection()
    if (timer) clearTimeout(timer)
    void load()
  }

  function setDirection(direction: SortDirection): void {
    setFilter({ direction })
  }

  /**
   * The columns that sort, and what each direction is called.
   *
   * Four of the seven orders the catalog offers have a column to be pressed on. Artist, album
   * and year do not, because none of them is a column: they are on the row's second line. They
   * stay reachable from the picker behind Filter, which lists all seven.
   *
   * Difficulty and plays are columns that do NOT sort, and the header says so by not being a
   * button. Neither is an order `catalog:query` can produce: a play count is joined from two
   * other records after the page arrives, and a chart has eleven difficulty ratings, not one.
   * Sorting the hundred rows on screen by either would be sorting the wrong hundred.
   */
  function sortBy(field: CatalogSortField): void {
    setFilter(nextSort(get(libraryFilter), field))
  }

  function ariaSort(field: CatalogSortField): 'ascending' | 'descending' | 'none' {
    if (sortInEffect?.field !== field) return 'none'
    return sortInEffect.direction === 'asc' ? 'ascending' : 'descending'
  }

  /** What pressing a header will do, which is the part an arrow cannot say. */
  function sortHint(field: CatalogSortField): string {
    const option = SORTS.find((s) => s.value === field)
    if (!option) return ''
    const next = nextSort($libraryFilter, field)
    if (next.sort === '')
      return `Sorted by ${option.label.toLowerCase()}. Press for the default order.`
    const words = next.direction === 'asc' ? option.asc : option.desc
    return `Sort by ${option.label.toLowerCase()}, ${words.toLowerCase()}`
  }

  /** The active filters as chips. Stored values are shown the way the pickers show them. */
  const chips = $derived(filterChips($libraryFilter, (value) => stripRichText(value) || value))

  /**
   * A sort with no column to show it, said as a chip.
   *
   * Artist, album and year are orders the list can be in with no header arrow to say so, and a
   * list in an order nothing on screen names is a list nobody can check. Not counted among the
   * filters and not cleared with them, since it hides nothing.
   */
  const sortChip = $derived.by(() => {
    const sort = sortInEffect
    if (sort === null || HEADER_SORTS.has(sort.field)) return null
    const option = SORTS.find((s) => s.value === sort.field)
    if (!option) return null
    const words = sort.direction === 'asc' ? option.asc : option.desc
    return `Sorted by ${option.label.toLowerCase()}, ${words.toLowerCase()}`
  })

  /** Whether the filter panel is open under its button. */
  let filtersOpen = $state(false)
  let filterButton = $state<HTMLButtonElement | null>(null)
  let filterPanel = $state<HTMLDivElement | null>(null)

  function closeFilters(refocus = false): void {
    filtersOpen = false
    if (refocus) filterButton?.focus()
  }

  /**
   * A press anywhere outside the panel closes it, as it does for any popover.
   *
   * The button is excluded because its own handler toggles: closing here as well would have the
   * press close the panel and then open it again.
   */
  function pressOutside(event: PointerEvent): void {
    if (!filtersOpen) return
    const target = event.target
    if (!(target instanceof Node)) return
    if (filterPanel?.contains(target) || filterButton?.contains(target)) return
    filtersOpen = false
  }

  /**
   * A press on a row, anywhere but its checkbox.
   *
   * One handler on the row and none on the button inside it. The button is the keyboard's way
   * in and its activation arrives here as a click like any other, so a second handler there
   * would run this twice.
   *
   * Shift and Ctrl do what they do in every list that can be ticked: extend from the last tick,
   * and tick this one without opening it. A plain press points the chart panel at the chart.
   */
  function pressRow(event: MouseEvent, chart: ChartRecord, index: number): void {
    const target = event.target
    if (target instanceof Element && target.closest('.pick')) return
    if (event.shiftKey || event.ctrlKey || event.metaKey) {
      const from = anchor === null ? -1 : charts.findIndex((row) => row.path === anchor)
      if (event.shiftKey && from !== -1) {
        changeSelection(setSelected(selection, rowsBetween(charts, from, index), true))
      } else {
        changeSelection(setSelected(selection, [chart], !isSelected(selection, chart.path)))
        anchor = chart.path
      }
      return
    }
    onSelectChart({ kind: 'local', record: chart })
  }

  function openRow(event: MouseEvent, chart: ChartRecord): void {
    const target = event.target
    if (target instanceof Element && target.closest('.pick')) return
    onOpenChart({ kind: 'local', record: chart })
  }

  /** The moment the Added column measures from. Fixed for the visit: see `addedLabel`. */
  const mountedAt = Date.now()

  /**
   * What a blank in the Plays column means, for the column's own header.
   *
   * This was a sentence under the filters, on screen all the time. It moved here because the
   * thing it explains is now a column with a name, and a permanent line above the list for a
   * caveat about one column is most of what made the header tall. The cell itself carries the
   * rest: a chart with no record draws nothing, never a zero.
   */
  const playsHint = $derived(
    lifetimeStatus?.available
      ? "Play counts are Clone Hero's own, over every play you have made. A chart it has no record of carries no count, which is still not the same as never played."
      : anyPlayRecord
        ? 'Play counts start from when Encore began watching Clone Hero. A chart you played before that carries no count here.'
        : 'Encore has no play record to read on this machine, so this column is empty.'
  )

  /** The library's size on disk, once main has measured it; nothing until then. */
  const sizeLabel = $derived($storage === null ? null : formatBytes($storage.totalBytes))

  /** True while a tab or a filter is narrowing the list to less than the library. */
  const narrowed = $derived(activeFilters > 0 || $libraryFilter.tab !== 'all')

  /**
   * What the header says the list holds.
   *
   * Matched against the whole catalog while something is narrowing the list: "12 charts" reads
   * as a small library until you notice the tab, and the number the user is checking against is
   * the one they started with. The size rides along only on the unnarrowed count, because it is
   * the size of the library and not of whatever is listed.
   */
  const countLabel = $derived.by(() => {
    if (narrowed) return `${total.toLocaleString()} of ${countOf(libraryTotal)}`
    return countOf(total)
  })

  // A scan that has stopped is the only thing that changes the catalog under this view.
  //
  // 'canceled' counts as much as 'done' does: a cancelled scan keeps every row it wrote, so the
  // catalog really has moved and a list that refreshed only on 'done' would sit there stale with
  // nothing on screen explaining why.
  $effect(() => {
    const status = $scanProgress?.status
    if (status === 'done' || status === 'canceled') {
      void load()
      void loadLibraryTotal()
      loadTabCounts()
      // A scan is the only thing that can add an artist or a genre the pickers have never
      // offered, so this is the one place they need refreshing.
      void loadFacets()
      // The same read every screen showing the figure shares; one in flight is reused.
      void loadStorage()
    }
  })

  // A heart moves the Favourites figure and nothing else here does it. The store is written
  // from the chart panel, which is beside this list while it happens. It also runs once on
  // mount, which is the first read of that figure.
  $effect(() => {
    void $favourites
    void loadTabCount('favourites')
  })

  const gap = $derived(
    libraryGap({
      folderCount: $settings.libraryFolders.length,
      libraryTotal,
      // Session-scoped: nothing records that an earlier launch scanned, which is why the
      // 'empty-catalog' wording below does not claim the user never ran one.
      //
      // 'done' only, unlike the reload above. This flag is what lets the empty state say "that
      // scan found no charts in your library folder", and a cancelled scan stopped looking
      // before it could establish that.
      scanFinished: $scanProgress?.status === 'done'
    })
  )

  onMount(() => {
    // Counted, so this shares the sidebar's subscription where there is one and is the
    // subscription where there is not.
    const stopHealth = initHealth()
    void load()
    void loadLibraryTotal()
    void loadTabCount('recent')
    void loadTabCount('unplayed')
    void loadFacets()
    if (get(storage) === null) void loadStorage()
    // Replayed from main's memory, never checked from here: see stores/updates.ts. On mount is
    // enough, since App recreates this view on every navigation and a check runs from Detail,
    // which is a navigation away.
    void refreshVerdicts()
    // A finished song is one fewer chart with no play on record.
    let offPlay: (() => void) | null = null
    try {
      offPlay = encore().onPlayRecorded(() => void loadTabCount('unplayed'))
    } catch {
      // A bridge with no such event. The figure is then as fresh as the last mount.
    }
    return () => {
      if (timer) clearTimeout(timer)
      offPlay?.()
      stopHealth()
    }
  })
</script>

<svelte:window onpointerdown={pressOutside} />

{#if tidying}
  <TidyDialog onclose={() => (tidying = false)} />
{/if}

<div class="library">
  <div class="page">
    <header class="head">
      <div class="titles">
        <h1>Library</h1>
        <span class="count">
          {countLabel}{#if !narrowed && sizeLabel !== null}<span class="size"
              >{` \u00b7 ${sizeLabel}`}</span
            >{/if}
        </span>
      </div>
      <!-- Toggle buttons like the saved views under them, and for the same reason. -->
      <div class="show" role="group" aria-label="Show">
        {#each VIEWS as view (view.id)}
          <button
            class="show-one"
            aria-pressed={$libraryFilter.view === view.id}
            onclick={() => setView(view.id)}>{view.label}</button
          >
        {/each}
      </div>
      <div class="head-tools">
        <button
          class="btn scan"
          disabled={$scanProgress?.status === 'running'}
          onclick={() => void startScan()}
        >
          {#if $scanProgress?.status === 'running'}
            Scanning… <span class="mono-num">{$scanProgress.percent ?? 0}</span>%
          {:else}
            Scan library
          {/if}
        </button>
        <!-- Only while a scan is in flight, matching Health: a permanently present Cancel would be
           a control that does nothing most of the time, and the button beside it already says
           "Scanning…". -->
        {#if $scanProgress?.status === 'running'}
          <button class="btn cancel" onclick={() => void cancelScan()}>Cancel</button>
        {/if}
        <button
          class="btn"
          title="Sort song folders into Artist / Song"
          onclick={() => (tidying = true)}>Tidy up</button
        >
        <!-- Drawn only once the shell hands this view an importer. The concept also draws a dashed
           strip under the tabs saying files can be dropped on the window. It is left out: a
           permanent 40px line advertising a feature is clutter after the first time it is read,
           it would cost every visit a row of charts, and dropping is the importer's to announce
           at the moment something is dragged over the window, which is when it is news. -->
        {#if onImport}
          <button class="btn primary" onclick={() => onImport()}>
            <Icon name="folder" size={13} />
            Import
          </button>
        {/if}
      </div>
    </header>

    <div class="views">
      <!-- Toggle buttons in a group, not a tablist. A tablist promises arrow keys and a panel per
         tab; these are five presets over one list, and "pressed" is the whole of their state. -->
      <div class="tabs" role="group" aria-label="Saved views">
        {#each TABS as tab (tab.id)}
          {@const count = countFor(tab.id)}
          <button
            class="tab"
            aria-pressed={$libraryFilter.tab === tab.id}
            aria-label={count === null ? tab.label : `${tab.label}, ${countOf(count)}`}
            title={tab.hint}
            onclick={() => setTab(tab.id)}
          >
            {tab.label}
            <!-- No figure at all while the count is unknown, which for Needs attention is a
               library no check has finished on. A zero there would say the library is clean,
               and nothing has looked. -->
            {#if count !== null}
              <span class="tab-count">{count.toLocaleString()}</span>
            {/if}
          </button>
        {/each}
      </div>
      <div class="view-tools">
        <input
          class="search"
          placeholder="Filter library…"
          aria-label="Filter library by title, artist, album or charter"
          value={$libraryFilter.search}
          oninput={(e) => setFilter({ search: e.currentTarget.value }, true)}
        />
        <button
          class="btn"
          bind:this={filterButton}
          aria-expanded={filtersOpen}
          aria-controls="library-filters"
          onclick={() => (filtersOpen = !filtersOpen)}
        >
          <Icon name="plus" size={13} />
          Filter
          {#if chips.length > 0}
            <span class="btn-count">{chips.length}</span>
          {/if}
        </button>
      </div>
      {#if filtersOpen}
        <!-- Every picker is a native <select> holding only values the catalog actually has, so no
           choice can ever return nothing and Chromium's own type-to-jump handles a long list.
           Only the option's LABEL is stripped: the value is what the query filters on, and the
           catalog stores what the chart says, so a stripped value would match no row at all. A
           name that is nothing but tags keeps its raw label, because a blank option in a list of
           charters is a choice the user cannot tell from the next one.
           Album is the exception and is typed: at 154 distinct albums across 222 charts it is
           close to unique per chart, so a dropdown of them is a dropdown of the library.

           A panel over the list rather than rows above it. Three rows of pickers were on screen
           for every visit and used on few of them; what is set is drawn as chips below, so
           closing this hides the controls and never the fact that the list is narrowed. -->
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
        <div
          class="panel"
          id="library-filters"
          role="group"
          aria-label="Filters and sort"
          bind:this={filterPanel}
          onkeydown={(e) => {
            if (e.key === 'Escape') closeFilters(true)
          }}
        >
          <label class="field">
            <span class="field-name">Artist</span>
            <select
              class="pick-one"
              aria-label="Filter by artist"
              value={$libraryFilter.artist}
              onchange={(e) => setFilter({ artist: e.currentTarget.value })}
            >
              <option value="">Any artist</option>
              {#each withCurrent(facets.artists, $libraryFilter.artist) as artist (artist)}
                <option value={artist}>{stripRichText(artist) || artist}</option>
              {/each}
            </select>
          </label>
          <label class="field">
            <span class="field-name">Album</span>
            <input
              class="typed"
              placeholder="Any album"
              aria-label="Filter by album"
              value={$libraryFilter.album}
              oninput={(e) => setFilter({ album: e.currentTarget.value }, true)}
            />
          </label>
          <label class="field">
            <span class="field-name">Genre</span>
            <select
              class="pick-one"
              aria-label="Filter by genre"
              value={$libraryFilter.genre}
              onchange={(e) => setFilter({ genre: e.currentTarget.value })}
            >
              <option value="">Any genre</option>
              {#each withCurrent(facets.genres, $libraryFilter.genre) as genre (genre)}
                <option value={genre}>{stripRichText(genre) || genre}</option>
              {/each}
            </select>
          </label>
          <label class="field">
            <span class="field-name">Charter</span>
            <select
              class="pick-one"
              aria-label="Filter by charter"
              value={$libraryFilter.charter}
              onchange={(e) => setFilter({ charter: e.currentTarget.value })}
            >
              <option value="">Any charter</option>
              {#each withCurrent(facets.charters, $libraryFilter.charter) as charter (charter)}
                <option value={charter}>{stripRichText(charter) || charter}</option>
              {/each}
            </select>
          </label>
          <label class="field">
            <span class="field-name">Difficulty</span>
            <select
              class="pick-one"
              aria-label="Filter by difficulty"
              value={$libraryFilter.level}
              onchange={(e) =>
                setFilter({
                  level: e.currentTarget.value as Level | '',
                  levelPart: $settings.playedPart
                })}
            >
              <option value="">Any difficulty</option>
              {#each LEVELS as level (level.id)}
                <option value={level.id}>{level.label}</option>
              {/each}
            </select>
          </label>
          <!-- Year is a range of pickers rather than one exact year: picking 1994 answers a
             question almost nobody has, and "the eighties" is the one people ask. -->
          <div class="field">
            <span class="field-name">Year</span>
            <span class="range">
              <select
                class="pick-one"
                aria-label="Earliest year"
                value={$libraryFilter.yearMin}
                onchange={(e) => setFilter({ yearMin: e.currentTarget.value })}
              >
                <option value="">Any</option>
                {#each withCurrentYear(facets.years, $libraryFilter.yearMin) as year (year)}
                  <option value={year}>{year}</option>
                {/each}
              </select>
              <span class="range-to">to</span>
              <select
                class="pick-one"
                aria-label="Latest year"
                value={$libraryFilter.yearMax}
                onchange={(e) => setFilter({ yearMax: e.currentTarget.value })}
              >
                <option value="">Any</option>
                {#each withCurrentYear(facets.years, $libraryFilter.yearMax) as year (year)}
                  <option value={year}>{year}</option>
                {/each}
              </select>
            </span>
          </div>
          <!-- Length is typed, never picked: 217 distinct lengths across 220 charts means every
             entry in a picker would select one chart. Minutes, because that is how anyone says
             it. -->
          <div class="field">
            <span class="field-name">Length, in minutes</span>
            <span class="range">
              <input
                class="typed num"
                type="number"
                min="0"
                inputmode="numeric"
                placeholder="0"
                aria-label="Shortest length, in minutes"
                value={$libraryFilter.lengthMinMin}
                oninput={(e) => setFilter({ lengthMinMin: e.currentTarget.value }, true)}
              />
              <span class="range-to">to</span>
              <input
                class="typed num"
                type="number"
                min="0"
                inputmode="numeric"
                placeholder="any"
                aria-label="Longest length, in minutes"
                value={$libraryFilter.lengthMaxMin}
                oninput={(e) => setFilter({ lengthMaxMin: e.currentTarget.value }, true)}
              />
            </span>
          </div>
          <!-- The two toggles the tabs also offer, here so they compose: Favourites narrowed to
             what has no play on record is one tab and one toggle. Each is hidden while its own
             tab is open, where pressing it would change nothing.

             "No plays recorded", never "never played". Two records are consulted, Encore's own
             log and Clone Hero's score files, and neither covers a play made on another machine.
             The line under the tabs says so whenever the filter is on; see shared/schemas.ts. -->
          <div class="field wide">
            <span class="field-name">Only</span>
            <span class="range">
              {#if $libraryFilter.tab !== 'unplayed'}
                <button
                  class="toggle"
                  aria-pressed={$libraryFilter.neverPlayed}
                  onclick={() => setFilter({ neverPlayed: !$libraryFilter.neverPlayed })}
                >
                  No plays recorded
                </button>
              {/if}
              {#if $libraryFilter.tab !== 'favourites'}
                <button
                  class="toggle"
                  aria-pressed={$libraryFilter.favouritesOnly}
                  onclick={() => setFilter({ favouritesOnly: !$libraryFilter.favouritesOnly })}
                >
                  Favourites
                </button>
              {/if}
            </span>
          </div>
          <!-- Every order the catalog offers, including the three with no column header. A sort
             is a control about the list, not another thing narrowing it, so it sits apart from
             the filters and Clear leaves it alone. -->
          <div class="field wide">
            <span class="field-name">Sort by</span>
            <span class="range">
              <select
                class="pick-one"
                aria-label="Sort by"
                value={$libraryFilter.sort}
                onchange={(e) =>
                  setFilter({ sort: e.currentTarget.value as CatalogSortField | '' })}
              >
                <option value="">Default order</option>
                {#each SORTS as option (option.value)}
                  <option value={option.value}>{option.label}</option>
                {/each}
              </select>
              {#if currentSort}
                <span class="dirs" role="group" aria-label="Sort direction">
                  <button
                    class="toggle"
                    aria-pressed={$libraryFilter.direction === 'asc'}
                    onclick={() => setDirection('asc')}>{currentSort.asc}</button
                  >
                  <button
                    class="toggle"
                    aria-pressed={$libraryFilter.direction === 'desc'}
                    onclick={() => setDirection('desc')}>{currentSort.desc}</button
                  >
                </span>
              {/if}
            </span>
          </div>
          <div class="panel-foot">
            <button class="btn" onclick={() => closeFilters(true)}>Done</button>
          </div>
        </div>
      {/if}
    </div>

    {#if $libraryFilter.from !== null && $libraryFilter.view === 'songs'}
      {@const from = $libraryFilter.from}
      <button class="back" onclick={() => setView(from)}>
        <Icon name="chevron-left" size={13} />
        {BACK[from]}
      </button>
    {/if}
    {#if activeFilters > 0 || sortChip}
      <!-- What is narrowing the list, each one also the control that stops it. This row is the
         reason the pickers can live behind a button: it only exists while something is set, so
         its presence is itself the signal that the list is not the whole library. -->
      <div class="chips">
        {#each chips as chip (chip.id)}
          <span class="chip">
            {chip.label}
            <button
              class="chip-x"
              aria-label={`Remove filter: ${chip.label}`}
              onclick={() => setFilter(chip.clear)}
            >
              <Icon name="x" size={11} />
            </button>
          </span>
        {/each}
        {#if sortChip}
          <span class="chip quiet">
            {sortChip}
            <button
              class="chip-x"
              aria-label="Back to the default order"
              onclick={() => setFilter({ sort: '', direction: 'asc' })}
            >
              <Icon name="x" size={11} />
            </button>
          </span>
        {/if}
        <!-- The one control here that undoes the others. The count includes the search box, which
           has no chip because it is on screen itself. -->
        {#if activeFilters > 0}
          <button class="clear" onclick={() => clearFilters()}>
            Clear filters ({activeFilters})
          </button>
        {/if}
      </div>
    {/if}

    {#if $libraryFilter.favouritesOnly || $libraryFilter.tab === 'favourites'}
      <!-- The caveat this view owes the user. A favourite is attached to the chart rather than to
         a copy of it, so it can outlive the copy: hearted on Chorus and not downloaded yet, or
         hearted and later moved to the Trash. Neither is a row in a list of installed charts,
         and a list named Favourites that quietly held back part of what the user hearted would
         be the misleading half of the feature. -->
      <p class="caveat">
        Favourites are kept for the chart, not for the folder it is in, so this shows the ones your
        library holds. A chart you hearted on Chorus and have not downloaded, or one you have since
        removed, is still a favourite and still shows a filled heart when you open it.
      </p>
    {/if}
    {#if $libraryFilter.neverPlayed || $libraryFilter.tab === 'unplayed'}
      <!-- The caveat the schema's own comment asks any UI offering this filter to state. It is
         shown beside the list rather than hidden in a tooltip because a user reading a short
         list has already drawn a conclusion by the time they would hover anything. The tab is
         called Never played, and this line is where that name is held to what Encore can know.

         Two wordings, because the filter consults two records and the weaker answer is not the
         one to give when the stronger is available. With the score files read, the list really
         is "no play on either record". Without them it is only Encore's log, which on a machine
         where Clone Hero has been played for years is a list of almost everything, and a
         sentence that did not say so would be the misleading half of the feature. -->
      <p class="caveat">
        {#if lifetimeStatus?.available}
          Encore checked its own play log and Clone Hero's own score files, which reach back before
          Encore was installed. A chart played on another machine, or one Encore cannot identify, is
          in this list too.
        {:else}
          Encore could not read Clone Hero's own score files, so this list is only what Encore's log
          has seen. A chart you played before you installed Encore, or on another machine, or that
          Encore cannot identify, is in this list too.
        {/if}
      </p>
    {/if}
    {#if $libraryFilter.tab === 'recent'}
      <!-- How long "recently" is, said where the list is. The window is a decision this view
         made, and a tab that kept it to itself would leave the user to work it out from which
         charts were missing. -->
      <p class="caveat">
        Charts added in the last {RECENT_DAYS} days, newest first unless you sort them another way.
      </p>
    {/if}
    {#if $libraryFilter.tab === 'attention' && reportExists === true}
      <!-- Whose word this list is. The check runs by itself after every library scan and
         after a repair, so there is no age to warn about any more. -->
      <p class="caveat">
        Charts Encore's last check found broken. Health can replace or remove each one.
      </p>
    {/if}

    {#if loadError}
      <!-- Home's sentence for the same failure, reused verbatim. Without this branch a catalog
         that cannot be read drew the empty state below ("that scan found no charts") over a
         library that is intact, because a rejected query and an empty answer both leave
         `total` at 0. role="alert" because the list it replaces went blank without a sound. -->
      <div class="error" role="alert">Encore could not read the catalog: {loadError}</div>
    {:else if $scanProgress?.status === 'error'}
      <div class="error" role="alert">Scan failed: {$scanProgress.message}</div>
    {:else if $scanProgress?.status === 'canceled'}
      <!-- The second sentence is the part that matters. The list below is a real, partial catalog:
         the charts the scan reached are indexed and the rest were never opened, and without
         saying so the user reads a short library as their whole library. -->
      <div class="warn">
        Scan stopped at {$scanProgress.percent ?? 0}%. The charts it had read are listed below. Run
        it again to finish the rest.
      </div>
    {:else if $scanProgress?.status === 'done' && $scanProgress.message}
      <div class="warn">{$scanProgress.message}</div>
    {/if}
    {#if actionError}
      <div class="error" role="alert">
        Encore could not do that: {actionError}. Nothing was changed.
      </div>
    {/if}
    {#if removeError}
      <!-- The chart is still on disk and still in the list. Said outright, because the row is
         still sitting there and the obvious reading of that is a list that failed to refresh.
         There is no second attempt that deletes instead. -->
      <div class="error" role="alert">{removeError}</div>
    {/if}
    {#if notice}
      <p class="notice" role="status">{notice}</p>
    {/if}

    <div class="table selectable" bind:this={scroller}>
      {#if $libraryFilter.view !== 'songs' && groups !== null && total > 0}
        <LibraryGroups
          by={$libraryFilter.view}
          part={$libraryFilter.levelPart}
          data={groups}
          onOpen={openGroup}
          onPart={setPart}
        />
      {/if}
      {#if charts.length > 0}
        <!-- A real table, so a screen reader announces each cell under its column and each row by
           the chart in it. `aria-rowcount` says how many the view matches, since the rows in the
           document are only the pages loaded so far. -->
        <table aria-label="Charts in your library" aria-rowcount={total + 1}>
          <thead>
            <tr>
              <th class="pick" scope="col">
                <input
                  type="checkbox"
                  aria-label={selection.all && selection.excluded.size === 0
                    ? 'Clear the selection'
                    : `Select all ${countOf(total)} in this view`}
                  title={`Select all ${countOf(total)} in this view, including the ones not loaded yet`}
                  checked={selection.all && picked > 0}
                  indeterminate={picked > 0 && !(selection.all && selection.excluded.size === 0)}
                  onclick={pickAll}
                />
              </th>
              <th class="c-chart" scope="col" aria-sort={ariaSort('title')}>
                {@render sortHeader('title', 'Chart')}
              </th>
              <th
                class="c-charter"
                class:sorted={sortInEffect?.field === 'charter'}
                scope="col"
                aria-sort={ariaSort('charter')}
              >
                {@render sortHeader('charter', 'Charter')}
              </th>
              <th
                class="c-length"
                class:sorted={sortInEffect?.field === 'length'}
                scope="col"
                aria-sort={ariaSort('length')}
              >
                {@render sortHeader('length', 'Length')}
              </th>
              <th class="c-diff" scope="col">Difficulty</th>
              <th class="c-plays" scope="col" title={playsHint}>Plays</th>
              <th
                class="c-added"
                class:sorted={sortInEffect?.field === 'added'}
                scope="col"
                aria-sort={ariaSort('added')}
              >
                {@render sortHeader('added', 'Added')}
              </th>
              <th class="c-health" scope="col"><span class="sr-only">Health</span></th>
            </tr>
          </thead>
          <tbody>
            {#each charts as chart, index (chart.path)}
              {@const art = coverFor(chart)}
              {@const play = badgeFor(chart)}
              {@const health = healthOf(chart)}
              {@const ticked = isSelected(selection, chart.path)}
              <!-- The row takes the pointer and the button inside it takes the keyboard. A click
                 anywhere on a row is the largest target there is and the one people aim at; the
                 button in the chart cell is what Tab lands on and what a screen reader
                 activates, and its press arrives here as a click like any other. That is why
                 the row itself needs no key handler of its own. -->
              <!-- svelte-ignore a11y_click_events_have_key_events -->
              <tr
                class="row"
                class:selected={ticked}
                onclick={(e) => pressRow(e, chart, index)}
                ondblclick={(e) => openRow(e, chart)}
                onmousedown={(e) => {
                  // Shift is for extending the ticks here. Left alone, the browser also extends
                  // its own text selection from wherever the last click was, across every row
                  // between.
                  if (e.shiftKey) e.preventDefault()
                }}
              >
                <!-- svelte-ignore a11y_click_events_have_key_events -->
                <td class="pick" onclick={(e) => pickRow(e, chart, index)}>
                  <input
                    type="checkbox"
                    aria-label={`Select ${chartTitle(chart)}`}
                    checked={ticked}
                  />
                </td>
                <th class="c-chart" scope="row">
                  <span class="chart">
                    {#if art}
                      <!-- Decorative: the title and artist beside it already name the chart, so
                         alt text here would only repeat them to a screen reader. -->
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
                    <span class="song">
                      <span class="title-line">
                        <!-- Named rather than left to its own text. This is the row's one
                           control and what a screen reader reads as the row header, so it says
                           what the chart is, in the sentence Explore puts on its own rows: the
                           title, who it is by and who charted it. The difficulty marks beside
                           it each carry a sentence of their own and are cells, not part of
                           this name.

                           The title's fallback is the file or folder name, not the full path:
                           paths are unreadable in a list, and a chart can legitimately have no
                           parsed title. The path is on the hover. -->
                        <button class="title" aria-label={chartLabel(chart)} title={chart.path}>
                          {chartTitle(chart)}
                        </button>
                        <!-- Only for an `alternate` verdict already in main's memory. `current`
                           earns no ink in a list, and a chart nobody has checked must not look
                           checked. The words are Detail's: "different version", never "newer",
                           because nothing in the Chorus API orders two uploads of a chart. -->
                        {#if $verdicts.get(chart.path)?.kind === 'alternate'}
                          <span
                            class="badge mono version"
                            title="Chorus Encore has a different version of this chart. Open it to compare."
                          >
                            DIFFERENT VERSION
                          </span>
                        {/if}
                      </span>
                      <span class="meta">{metaLine(chart)}</span>
                    </span>
                  </span>
                </th>
                <td class="c-charter" class:sorted={sortInEffect?.field === 'charter'}>
                  <span class="charter">{stripRichText(chart.charter)}</span>
                </td>
                <td class="c-length mono" class:sorted={sortInEffect?.field === 'length'}>
                  {msToTime(chart.songLength)}
                </td>
                <td class="c-diff">
                  <span class="diffs">
                    {#each ROW_PARTS as part (part.key)}
                      <DiffPips
                        instrument={part.key}
                        label={part.label}
                        instruments={chart.instruments}
                        tier={part.tier(chart)}
                        icon
                      />
                    {/each}
                  </span>
                </td>
                <!-- Empty for a chart with no record, never a zero: a blank is "no play on
                   record" and "0" would be "you have never played this", which Encore cannot
                   know. The word is hidden from the eye because the column's header already
                   says it, and kept for a screen reader, which reads the cell on its own. -->
                <td class="c-plays">
                  {#if play}
                    <span class="badge mono plays" title={play.title}>
                      {#if play.count === null}
                        <Icon name="check" size={13} /><span class="sr-only">PLAYED</span>
                      {:else}
                        {play.count.toLocaleString()}<span class="sr-only"
                          >{play.count === 1 ? ' PLAY' : ' PLAYS'}</span
                        >
                      {/if}
                    </span>
                  {/if}
                </td>
                <td
                  class="c-added"
                  class:sorted={sortInEffect?.field === 'added'}
                  title={addedTitle(chart.addedAt)}
                >
                  {addedLabel(chart.addedAt, mountedAt)}
                </td>
                <!-- Nothing at all unless the last check found something in this chart,
                   which is Explore's rule: a mark on every row is a mark that means nothing.
                   It is also the only honest one. A green mark would say the chart is
                   healthy, and for a chart nobody has scanned Encore does not know that. -->
                <td class="c-health">
                  <span class="health">
                    {#if health}
                      <span class="dot" role="img" aria-label={health.title} title={health.title}
                      ></span>
                    {/if}
                  </span>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      {/if}
      {#if $libraryFilter.view === 'songs' && charts.length < total}
        <button class="more" onclick={() => void load(true)}>Load more</button>
      {/if}
      {#if total === 0 && loadError === null}
        <p class="empty">
          {#if gap === 'no-folder'}
            No library folder yet. Add your Clone Hero Songs folder in Settings, then use Scan
            library above.
          {:else if gap === 'empty-catalog'}
            Nothing scanned yet. Scan library above reads every chart in your library folder.
          {:else if gap === 'scan-found-nothing'}
            That scan found no charts in your library folder. A chart is a folder holding
            notes.chart, notes.mid or song.ini, or a .sng file.
          {:else if $libraryFilter.tab === 'attention' && reportExists !== true}
            <!-- The one empty state that is not an answer. Nothing has looked, so the list is
               empty because it has not been filled, and saying "nothing needs attention" here
               would be the zero this tab refuses to draw as a count. -->
            No check of your library has finished yet, so there is nothing to list. One runs by itself
            after a library scan, and the charts it finds broken are listed here.
          {:else if activeFilters > 0 && $libraryFilter.tab === 'all'}
            <!-- gap is null, so the catalog holds charts and the filters are what emptied the
               list. Deliberately does not quote them back: they are on screen above as chips,
               and Clear filters is the control this sentence is pointing at. -->
            No charts match these filters. Clear them to see all {libraryTotal.toLocaleString()} charts.
          {:else if activeFilters > 0}
            No charts in this view match these filters.
          {:else if $libraryFilter.tab === 'favourites'}
            No favourites in your library yet. The heart on a chart's panel adds one.
          {:else if $libraryFilter.tab === 'recent'}
            Nothing has been added in the last {RECENT_DAYS} days.
          {:else if $libraryFilter.tab === 'unplayed'}
            Every chart in your library has a play on record.
          {:else if $libraryFilter.tab === 'attention'}
            The last check found nothing broken in your library.
          {/if}
        </p>
      {/if}
    </div>

    {#if working}
      <!-- A loop over a channel that takes one chart, so it says how far it has got and can be
         stopped. Stopping leaves a clean line: everything before it is done, nothing after it
         was touched. -->
      <div class="actions" role="status">
        <span class="picked">
          {working.verb}
          {working.done.toLocaleString()} of {countOf(working.of)}…
        </span>
        <span class="actions-end">
          <button class="btn" onclick={() => (stopRequested = true)}>Stop</button>
        </span>
      </div>
    {:else if pendingRemoval}
      {@const many = pendingRemoval.length > 1}
      <!-- Where the bar was, rather than a dialog over the list: the charts the question is about
         stay on screen above it. One question for the whole selection, and it leads with the
         number, which for "all in this view" is the catalog's answer and not a count of rows. -->
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <div
        class="confirm"
        role="alertdialog"
        aria-labelledby="library-remove-question"
        aria-describedby="library-remove-detail"
        tabindex="-1"
        onkeydown={(e) => {
          if (e.key === 'Escape') pendingRemoval = null
        }}
      >
        <p class="cf-text" id="library-remove-question">
          {#if many}
            Remove {countOf(pendingRemoval.length)} from your library?
            {TRASH_PROMISE_MANY}
          {:else}
            Remove {chartTitle(pendingRemoval[0])} from your library?
            {TRASH_PROMISE}
          {/if}
          {PLAY_HISTORY_PROMISE}
        </p>
        <p class="cf-path" id="library-remove-detail">
          {#if many}
            <!-- After the names, the part a paged list cannot show: how many of them are not on
               screen to be looked at. -->
            {pendingNames}
            {#if pendingUnseen > 0}
              {pendingUnseen.toLocaleString()} of these {pendingUnseen === 1 ? 'is' : 'are'} further down
              this view than the list has loaded.
            {/if}
          {:else}
            <span class="mono">{pendingRemoval[0].path}</span>
          {/if}
        </p>
        <div class="cf-buttons">
          <button class="btn danger" onclick={() => void confirmRemoval()}>
            {many ? `Move ${countOf(pendingRemoval.length)} to Trash` : 'Move to Trash'}
          </button>
          <button class="btn" bind:this={keepButton} onclick={() => (pendingRemoval = null)}>
            {many ? 'Keep them' : 'Keep it'}
          </button>
        </div>
      </div>
    {:else if picked > 0}
      <!-- One bar for everything that can be done to what is ticked. It is not in the document
         until something is, so an unselected list carries no row of disabled buttons. -->
      <div class="actions" role="toolbar" aria-label="Actions on the selected charts">
        <span class="picked" role="status">{pickedLabel}</span>
        {#if onPlayAll}
          <button class="btn primary" disabled={busy} onclick={() => void playAll()}>
            <Icon name="play" size={12} />
            Play all
          </button>
        {/if}
        <span class="menu-anchor">
          <button
            class="btn"
            disabled={busy}
            aria-expanded={setlistMenu}
            aria-controls="library-setlists"
            onclick={() => void openSetlistMenu()}
          >
            Add to setlist
          </button>
          {#if setlistMenu}
            <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
            <div
              class="menu"
              id="library-setlists"
              role="group"
              aria-label="Add to setlist"
              onkeydown={(e) => {
                if (e.key === 'Escape') setlistMenu = false
              }}
            >
              {#each $setlists as list (list.id)}
                <button class="menu-item" onclick={() => void addToSetlist(list)}
                  >{list.name}</button
                >
              {:else}
                <p class="menu-note">No setlists yet. Name one to start it with these charts.</p>
              {/each}
              <form class="menu-new" onsubmit={(e) => void createAndAdd(e)}>
                <input
                  class="typed"
                  placeholder="New setlist"
                  aria-label="Name for a new setlist"
                  maxlength={SETLIST_NAME_MAX}
                  bind:value={newSetlist}
                />
                <button
                  class="btn"
                  type="submit"
                  disabled={!isValidSetlistName(setlistName(newSetlist))}
                >
                  Create
                </button>
              </form>
              {#if setlistError}
                <p class="menu-note" role="alert">{setlistError}</p>
              {/if}
            </div>
          {/if}
        </span>
        {#if onOpenAssets}
          <button class="btn" disabled={busy} onclick={() => void openAssets()}>
            Fetch missing assets
          </button>
        {/if}
        {#if onEditMetadata}
          <!-- One chart at a time, because the editor is a form about one chart's song.ini. Shown
             and disabled for a larger selection rather than hidden, so the bar does not rearrange
             itself as rows are ticked, and the hover says what would enable it. -->
          <button
            class="btn"
            disabled={busy || picked !== 1}
            title={picked === 1 ? undefined : 'Select one chart to edit its metadata'}
            onclick={() => void editMetadata()}
          >
            Edit metadata
          </button>
        {/if}
        <span class="actions-end">
          <button class="btn danger" disabled={busy} onclick={() => void askToRemove()}
            >Remove</button
          >
          <button class="btn ghost" onclick={() => clearSelection()}>Clear</button>
        </span>
      </div>
    {/if}
  </div>
</div>

{#snippet sortHeader(field: CatalogSortField, label: string)}
  <!-- The arrow is drawn only on the column the list is ordered by, and `aria-sort` on the
       header cell says the same thing to a screen reader. The hover says what a press will do,
       which is the one thing neither of them can. -->
  <button class="sort" title={sortHint(field)} onclick={() => sortBy(field)}>
    {label}
    {#if sortInEffect?.field === field}
      <svg
        class="arrow"
        class:down={sortInEffect.direction === 'desc'}
        viewBox="0 0 10 10"
        width="9"
        height="9"
        aria-hidden="true"
      >
        <path
          d="M2 6.5 5 3.5 8 6.5"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    {/if}
  </button>
{/snippet}

<style>
  /* The width the table lays itself out against, named as Explore names it because it is the
     same question asked about the other list: how much room has the view column got. A
     container query rather than a media query because window width does not answer that. The
     chart panel is 374px and opens on demand above 1120px, so this column is 908px at a 1120px
     window and 535px at a 1121px one with the panel open, and a media query would have to
     encode that backwards step and whether the panel is open as well.

     Declared here rather than on `.table`, which is the element that scrolls, for the reason
     Browse.svelte gives on `.main`: `container-type` brings layout containment with it. The
     padding is on `.page` inside it, because a container query cannot restyle the container it
     is asking about. */
  .library {
    height: 100%;
    container-type: inline-size;
    container-name: results;
  }
  .page {
    display: flex;
    flex-direction: column;
    height: 100%;
    padding: 18px 24px 16px;
  }

  /* The title and what the library holds on the left, the two controls that bring charts in
     on the right. Wraps rather than squeezes: "Scanning… 42%" beside Cancel is wider than
     "Scan library" and the narrowest column has no room to spare for it. */
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    margin-bottom: 12px;
  }
  .titles {
    display: flex;
    align-items: baseline;
    gap: 12px;
    min-width: 0;
  }
  h1 {
    margin: 0;
    font-size: var(--fs-heading);
    font-weight: 700;
    letter-spacing: var(--ls-tight);
    line-height: var(--lh-display);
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

  /* One button shape for the whole view: 28px, the concept's. Quiet by default, on the same
     ground a popover uses so it reads as a control on the page and on the action bar alike. */
  .btn {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 28px;
    padding: 0 10px;
    border-radius: 8px;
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
      border-color var(--t-fast) var(--ease),
      background var(--t-fast) var(--ease),
      filter var(--t-fast) var(--ease);
  }
  .btn:hover:not(:disabled) {
    background: var(--ground-5);
  }
  .btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
  /* The one filled button on a row of quiet ones. --accent-grad and not --accent: white text
     measures 5.4:1 or better along the whole gradient and 4.2:1 on the flat accent. */
  .btn.primary {
    background: var(--accent-grad);
    border-color: transparent;
    color: var(--on-accent);
  }
  .btn.primary:hover:not(:disabled) {
    background: var(--accent-grad);
    filter: brightness(1.12);
  }
  /* Removal is red text on the quiet box, not a red box: it should be findable and should not
     be the loudest thing in the bar it shares with Play all. */
  .btn.danger {
    background: transparent;
    color: var(--danger);
  }
  .btn.ghost {
    background: transparent;
    border-color: transparent;
    color: var(--text-2);
  }
  .btn-count {
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    font-weight: 500;
    color: var(--accent-text);
  }
  .mono-num {
    font-family: var(--font-mono);
  }

  /* The saved views and, at the far end, the two controls that narrow whichever one is open.
     One wrapping line: the five tabs want about 615px, so at the narrower columns the search
     box and Filter go to a second line together rather than the tabs losing their counts.
     `position: relative` is for the filter panel, which hangs from this row's bottom edge. */
  .show {
    display: flex;
    gap: 2px;
    margin: 0 auto 0 8px;
    padding: 2px;
    border: 1px solid var(--border-1);
    border-radius: 9px;
    background: var(--ground-2);
  }
  .show-one {
    height: 22px;
    padding: 0 10px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--text-2);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
  }
  .show-one:hover {
    color: var(--text-1);
  }
  .show-one[aria-pressed='true'] {
    background: var(--ground-5);
    color: var(--text-1);
  }
  .back {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    margin-bottom: 8px;
    padding: 4px 6px 4px 0;
    border: 0;
    background: none;
    color: var(--accent-text);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    cursor: pointer;
  }
  .back:hover {
    text-decoration: underline;
  }
  .views {
    position: relative;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 4px;
    margin-bottom: 12px;
  }
  /* The group is a box for a screen reader and not for layout, so the tabs and the tools wrap
     as one run and the tools can share a line with a wrapped tab. */
  .tabs {
    display: contents;
  }
  .tab {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 32px;
    padding: 0 10px;
    border-radius: 8px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-2);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    font-weight: 600;
    line-height: var(--lh-flat);
    white-space: nowrap;
    cursor: pointer;
    transition:
      color var(--t-fast) var(--ease),
      background var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .tab:hover {
    color: var(--text-1);
  }
  .tab[aria-pressed='true'] {
    border-color: var(--border-2);
    background: var(--ground-4);
    color: var(--text-1);
  }
  .tab-count {
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    font-weight: 400;
    color: var(--text-3);
  }
  /* Asks for 230px and takes whatever the line has left. A wrapping flex line breaks on what
     an item asks for, not on how far it could shrink, so asking for the least it can work in is
     what keeps it beside the tabs at a 1120px window, where the tabs leave about 240px. The
     search box then grows back to its 200px wherever there is more. */
  .view-tools {
    display: flex;
    flex: 1 1 230px;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    min-width: 0;
  }
  .search,
  .typed,
  .pick-one {
    height: 28px;
    border-radius: 8px;
    border: 1px solid var(--border-1);
    background: var(--ground-0);
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    padding: 0 10px;
    transition: border-color var(--t-fast) var(--ease);
  }
  .search:hover,
  .typed:hover,
  .pick-one:hover,
  .search:focus,
  .typed:focus,
  .pick-one:focus {
    border-color: var(--border-2);
  }
  .search {
    flex: 0 1 200px;
    min-width: 0;
  }

  /* The filter panel: a popover hanging from the right end of the tabs row, over the list and
     not above it, so opening it moves nothing. Two columns of labelled fields, which is what
     the three rows of unlabelled pickers were trying to be. */
  .panel {
    position: absolute;
    top: calc(100% + 6px);
    right: 0;
    z-index: var(--z-popover);
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px 14px;
    width: min(520px, 100%);
    padding: 14px;
    border-radius: var(--radius);
    border: 1px solid var(--border-2);
    background: var(--ground-4);
    box-shadow: var(--elev-3);
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
  }
  .field.wide,
  .panel-foot {
    grid-column: 1 / -1;
  }
  .field-name {
    font-size: var(--fs-caption);
    color: var(--text-3);
  }
  /* `appearance: none` takes the platform's caret away, and a select with no caret does not
     read as one, so it is drawn. */
  .pick-one {
    appearance: none;
    min-width: 0;
    padding-right: 26px;
    cursor: pointer;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 10 10' fill='none'%3E%3Cpath d='M2 3.5L5 6.5L8 3.5' stroke='%23948dab' stroke-width='1.7' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
    background-repeat: no-repeat;
    background-position: right 9px center;
  }
  .typed {
    min-width: 0;
  }
  .typed.num {
    width: 72px;
  }
  /* A range is one control made of parts, so its parts sit on one line under one label. */
  .range {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .range .pick-one {
    flex: 1 1 0;
  }
  .range-to {
    font-size: var(--fs-caption);
    color: var(--text-3);
  }
  .dirs {
    display: flex;
    gap: 6px;
  }
  /* A pressed toggle is the only lit thing in the panel, which is what makes "on" readable at
     a glance rather than by comparison. */
  .toggle {
    height: 28px;
    padding: 0 11px;
    border-radius: 8px;
    border: 1px solid var(--border-2);
    background: transparent;
    color: var(--text-2);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    white-space: nowrap;
    cursor: pointer;
    transition:
      color var(--t-fast) var(--ease),
      background var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .toggle:hover {
    color: var(--text-1);
  }
  .toggle[aria-pressed='true'] {
    background: var(--accent-dim);
    border-color: var(--accent);
    color: var(--text-1);
  }
  .panel-foot {
    display: flex;
    justify-content: flex-end;
  }

  /* The active filters. Wraps: there can be eight of them and a charter's name has no bound. */
  .chips {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-bottom: 12px;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 100%;
    height: 26px;
    padding: 0 4px 0 10px;
    border-radius: 999px;
    border: 1px solid var(--accent);
    background: var(--accent-dim);
    color: var(--text-1);
    font-size: var(--fs-caption);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* The sort's chip narrows nothing, so it is drawn without the selection wash. */
  .chip.quiet {
    border-color: var(--border-2);
    background: transparent;
    color: var(--text-2);
  }
  .chip-x {
    display: grid;
    place-items: center;
    flex: none;
    width: 18px;
    height: 18px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--text-2);
    cursor: pointer;
  }
  .chip-x:hover {
    background: var(--ground-5);
    color: var(--text-1);
  }
  .clear {
    height: 26px;
    padding: 0 10px;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: var(--accent-text);
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    cursor: pointer;
  }
  .clear:hover {
    color: var(--accent-tint);
  }

  /* Qualifies the view that is open rather than reporting on a job, so it is plain text one
     step down and not a card. */
  .caveat {
    margin: 0 0 12px;
    max-width: 78ch;
    font-size: var(--fs-caption);
    line-height: var(--lh-prose);
    color: var(--text-3);
  }
  /* Scan and action outcome lines: quiet mono cards, no accent-coloured status copy. */
  .error,
  .warn {
    margin: 0 0 12px;
    padding: 9px 12px;
    background: var(--surface-1);
    border: 1px solid var(--hairline);
    border-radius: var(--radius);
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    line-height: var(--lh-prose);
    color: var(--text-2);
  }
  .warn {
    color: var(--text-3);
  }
  .notice {
    margin: 0 0 12px;
    font-size: var(--fs-secondary);
    color: var(--text-3);
  }

  /* The list's own card, and the only thing on the page that scrolls. `min-height: 0` is what
     lets a flex child be shorter than its content, which is what makes it the scroller rather
     than the page. */
  .table {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
    background: var(--ground-2);
  }
  /* `table-layout: fixed`, with every width declared on the header cells and the chart column
     left to take the rest. Under the automatic algorithm a column is as wide as its longest
     cell, which is how one long title scrolls a list sideways; under this one a cell's content
     has no say and the text in it ellipsises.

     The tracks, at the widest: 36px of checkbox, the chart, 16% of charter, 76px of length,
     144px of difficulty (three 34px groups, two 9px gaps and the cell's padding), 68px of
     plays, 100px of added and 30px of health mark. */
  table {
    width: 100%;
    table-layout: fixed;
    border-collapse: separate;
    border-spacing: 0;
  }
  thead th {
    position: sticky;
    top: 0;
    z-index: var(--z-raised);
    padding: 8px 10px;
    border-bottom: 1px solid var(--border-1);
    background: var(--ground-2);
    text-align: left;
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    font-weight: 500;
    letter-spacing: var(--ls-caps);
    line-height: var(--lh-tight);
    text-transform: uppercase;
    color: var(--text-3);
    white-space: nowrap;
  }
  th.pick,
  td.pick {
    width: 36px;
    padding: 8px 0 8px 12px;
  }
  td.pick {
    cursor: pointer;
  }
  .pick input {
    display: block;
    width: 15px;
    height: 15px;
    margin: 0;
    accent-color: var(--accent);
    cursor: pointer;
  }
  .c-charter {
    width: 16%;
  }
  .c-length {
    width: 76px;
  }
  .c-diff {
    width: 144px;
  }
  .c-plays {
    width: 68px;
  }
  .c-added {
    width: 100px;
  }
  .c-health {
    width: 30px;
  }
  /* A header that sorts is a button wearing the header's own type, so a column that sorts and
     one that does not look the same until the pointer is over them. The arrow is what marks the
     one in use. */
  .sort {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    letter-spacing: inherit;
    text-transform: inherit;
    cursor: pointer;
  }
  .sort:hover,
  th[aria-sort='ascending'] .sort,
  th[aria-sort='descending'] .sort {
    color: var(--text-1);
  }
  .arrow {
    flex: none;
    transition: transform var(--t-fast) var(--ease);
  }
  .arrow.down {
    transform: rotate(180deg);
  }

  /* A row is 55px: 8px of padding either side of a 38px cover, and the rule under it. The
     cover is the tallest thing in it, so a row carrying a version flag or a long charter is the
     same height as one carrying neither. */
  tbody td,
  tbody th {
    padding: 8px 10px;
    border-bottom: 1px solid var(--border-1);
    vertical-align: middle;
    text-align: left;
    font-weight: 400;
    overflow: hidden;
    transition: background var(--t-fast) var(--ease);
  }
  .row {
    cursor: pointer;
  }
  .row:hover > * {
    background: var(--ground-3);
  }
  /* --accent-dim is opaque, so a ticked row is the same colour whether or not it is hovered. */
  .row.selected > *,
  .row.selected:hover > * {
    background: var(--accent-dim);
  }
  /* The ring goes round the row, not round the title. The title sits in a cell that clips its
     overflow, which would cut the app's outward ring on three sides, and the row is the thing
     Enter acts on. Drawn just inside it, where the scroller's own clipping cannot reach. */
  .row:has(.title:focus-visible) {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
  .title:focus-visible {
    outline: none;
  }
  .chart {
    display: flex;
    align-items: center;
    gap: 11px;
    min-width: 0;
  }
  /* Cover and placeholder share the box so a row's height does not depend on whether art was
     cached. */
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
    flex: 1;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .title-line {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
  }
  /* The row's two levels, separated on all three axes at once (size, weight and colour)
     because size alone at these steps is not enough to tell a song from its artist at a
     glance. The title is a button and is drawn as text: it is the row's name, and the row is
     the thing that looks pressable. */
  .title {
    min-width: 0;
    padding: 0;
    border: 0;
    background: none;
    font-family: var(--font-ui);
    font-size: var(--fs-body);
    font-weight: 600;
    line-height: var(--lh-tight);
    color: var(--text-1);
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    cursor: pointer;
    user-select: text;
  }
  /* Artist, album, year and genre on one line. One line and one size: the row is two lines
     tall and that is what holds it at 55px. */
  .meta {
    font-size: var(--fs-caption);
    line-height: var(--lh-tight);
    color: var(--text-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .mono {
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
  }
  /* The different-version flag, the one chip left in the row. It sits on the title's line and
     never shrinks, so on the few rows that carry it the title gives way and the flag stays
     whole. --accent-text rather than --text-3: it is the one thing in this list that asks for a
     look, and that token is the readable accent. Three classes in the selector, because a
     two-class rule lost this colour to a later `.mono` once and the flag rendered grey. */
  .badge.mono.version {
    flex: none;
    padding: 0 4px;
    border: 1px solid var(--hairline);
    border-radius: 3px;
    letter-spacing: var(--ls-caps);
    line-height: var(--lh-tight);
    color: var(--accent-text);
    white-space: nowrap;
  }
  .charter {
    display: block;
    font-size: var(--fs-secondary);
    color: var(--text-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  td.c-length {
    color: var(--text-2);
  }
  /* 9px between the groups, Explore's number, against the 2px between the pips inside one. The
     gap inside a group has to read as smaller than the gap between groups or the eighteen pips
     read as one run. */
  .diffs {
    display: flex;
    gap: 9px;
  }
  .badge.mono.plays {
    display: inline-flex;
    align-items: center;
    color: var(--text-1);
  }
  td.c-added {
    font-size: var(--fs-caption);
    color: var(--text-3);
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  th.c-health,
  td.c-health {
    padding-left: 0;
    padding-right: 12px;
  }
  .health {
    display: flex;
    justify-content: center;
  }
  /* Only ever breakage. The words are the tooltip and the accessible name. */
  .dot {
    display: block;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--danger);
    cursor: help;
  }
  /* The app's own visually hidden text, for the words a column header already says to the eye
     and a screen reader still needs said in the cell. */
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  /* What the table gives up as the column narrows, and in what order.

     The chart column is the one with no width of its own, so every other column is paid for out
     of the title. Each step below is the width at which the chart column would otherwise fall
     under about 300px, and each takes away the column that is least use for picking a chart
     out of a list: when it arrived, then how often it was played, then who charted it, then how
     long it is. The checkbox, the difficulty and the health mark never go: the first is how
     anything is done to a row, the second is what a chart is chosen by, and the third is 30px
     and the only warning the row carries.

     The column the list is ordered by is exempt. A list sorted by something that is not on
     screen is a list in an order nobody can check, so that column stays and the title pays.

     Measured by `scripts/measure-library.mjs`, which is the only thing that can see any of this.
     The view column, what is left at each window the shell is worth measuring at, and the chart
     column that leaves:

       1920            1708px  everything                     926px
       1600            1388px  everything                     657px
       1280            1068px  everything                     389px
       1600, panel     1014px  everything                     343px
       1120 and 1121    908px  no added                       355px
       960              748px  no added, no plays             301px
       1280, panel      694px  no added, plays or charter     359px
       1121, panel      535px  chart, difficulty and health   276px

     535px is this column at a 1121px window with the chart panel open, the narrowest it is ever
     asked to be, and the panel beside it is showing the charter, the length and the plays of
     whichever chart is selected. */
  @container results (max-width: 949px) {
    .c-added:not(.sorted) {
      display: none;
    }
  }
  @container results (max-width: 829px) {
    .c-plays {
      display: none;
    }
  }
  @container results (max-width: 769px) {
    /* Room for the buttons beside it. Insights has the size too. */
    .size {
      display: none;
    }
    .page {
      padding-left: 16px;
      padding-right: 16px;
    }
  }
  @container results (max-width: 739px) {
    .c-charter:not(.sorted) {
      display: none;
    }
    .panel {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  @container results (max-width: 619px) {
    .c-length:not(.sorted) {
      display: none;
    }
  }

  .more {
    display: block;
    margin: 12px auto;
    height: 28px;
    padding: 0 16px;
    border-radius: 8px;
    border: 1px solid var(--border-2);
    background: var(--ground-4);
    color: var(--text-2);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    cursor: pointer;
    transition:
      color var(--t-fast) var(--ease),
      background var(--t-fast) var(--ease);
  }
  .more:hover {
    color: var(--text-1);
    background: var(--ground-5);
  }
  .empty {
    margin: 0;
    padding: 24px 16px;
    color: var(--text-3);
    font-size: var(--fs-secondary);
    /* Two sentences at most; a measure keeps them from running the full width of a maximised
       window. */
    line-height: var(--lh-prose);
    max-width: 60ch;
  }

  /* The bar under a selection. Outside the scroller, so it is on screen however far down the
     list the ticked rows are, and outlined in the accent so it reads as belonging to the washed
     rows above it. Wraps: at the narrowest column six buttons are two lines. */
  .actions,
  .confirm {
    margin-top: 10px;
    padding: 10px 12px;
    border-radius: var(--radius);
    border: 1px solid var(--accent);
    background: var(--ground-4);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .picked {
    margin-right: 6px;
    font-family: var(--font-mono);
    font-size: var(--fs-secondary);
    color: var(--accent-tint);
  }
  .actions-end {
    display: flex;
    gap: 8px;
    margin-left: auto;
  }
  .menu-anchor {
    position: relative;
    display: inline-flex;
  }
  /* Opens upward: the bar is at the bottom of the view and there is a list above it to open
     over, and nothing below it but the player. */
  .menu {
    position: absolute;
    bottom: calc(100% + 6px);
    left: 0;
    z-index: var(--z-popover);
    display: flex;
    flex-direction: column;
    gap: 2px;
    width: 260px;
    max-height: 280px;
    overflow-y: auto;
    padding: 6px;
    border-radius: var(--radius);
    border: 1px solid var(--border-2);
    background: var(--ground-4);
    box-shadow: var(--elev-3);
  }
  .menu-item {
    padding: 7px 9px;
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    cursor: pointer;
  }
  .menu-item:hover {
    background: var(--ground-5);
  }
  .menu-note {
    margin: 0;
    padding: 6px 9px;
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-3);
  }
  .menu-new {
    display: flex;
    gap: 6px;
    margin-top: 4px;
    padding-top: 6px;
    border-top: 1px solid var(--border-1);
  }
  .menu-new .typed {
    flex: 1;
  }
  /* The one box in this view outlined in red, and only while it is asking. */
  .confirm {
    display: flex;
    flex-direction: column;
    gap: 6px;
    border-color: var(--danger);
  }
  .cf-text {
    margin: 0;
    max-width: 78ch;
    font-size: var(--fs-secondary);
    line-height: var(--lh-prose);
    color: var(--text-1);
  }
  .cf-path {
    margin: 0;
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-3);
    overflow-wrap: anywhere;
  }
  .cf-buttons {
    display: flex;
    gap: 8px;
    margin-top: 2px;
  }
</style>
