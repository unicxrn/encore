<script lang="ts">
  import { onMount } from 'svelte'
  import type {
    CharterPlays,
    LifetimeScores,
    LifetimeTotals,
    PlayBreakdown,
    PlayDataStatus,
    PlayInsights,
    PlayStats,
    RecentPlay,
    TopChart
  } from '../../../../shared/play'
  import {
    COMPOSITION_TOP_DEFAULT,
    INTENSITY_INSTRUMENTS,
    type IntensityDistribution,
    type IntensityInstrument,
    type LibraryComposition,
    type RankedCounts
  } from '../../../../shared/library-stats'
  import { formatBytes, playedOn, stripRichText } from '../../../../shared/format'
  import { activity, localDay } from '../play-activity'
  import { diffMatrix, instrumentColorVar } from '../matrix'
  import { encore } from '../stores/bridge'
  import {
    composition,
    compositionError,
    initComposition,
    loadComposition
  } from '../stores/library-composition'
  import { clearedFilters, libraryFilter, type LibraryFilterState } from '../stores/library-filter'
  import { initStorage, storage, storageError, storageLoading } from '../stores/library-storage'
  import type { ViewId } from './Sidebar.svelte'

  /**
   * What the library is made of, and what you have played of it.
   *
   * Two halves that do not depend on each other. The top of the page is the catalog counting
   * itself: how many charts, how much music, which genres and charters, when it was released,
   * how hard it is and how long. All of that is true of a library nobody has played a note of,
   * which is the state every user is in on the day they install Encore, and the page used to
   * have nothing to say to them but where it had looked for a score file. The bottom half is
   * the play history, and is drawn only when there is one.
   *
   * ## The play history is two records that do not cover the same span
   *
   * Clone Hero's scorestats.json holds exactly one play, the most recent, so Encore's history
   * begins the first time it saw that file change and nothing before it can be recovered. Its
   * scoredata.bin and scoresext.bin are the other record: a play count and a best score per
   * chart, kept since long before Encore was installed, with no date on any of it (see
   * shared/play.ts).
   *
   * The distinction is carried structurally, by a source tag on every heading that has a play
   * figure under it: ALL TIME for what came from Clone Hero's own table, SINCE <date> for what
   * came from Encore's log. One line under the title is the legend, and after that a reader
   * tells which is which by looking at the heading above the number. The tags appear only when
   * both records are on the page: with one source there is nothing to distinguish, and a single
   * line saying which one it is covers every play figure below it.
   *
   * The two counts are never added and the page says so where they sit closest. A chart's
   * lifetime count ALREADY includes every play Encore watched, so their sum means nothing.
   *
   * ## Labels, not paragraphs
   *
   * Every caveat this page carries used to be a paragraph, and several of them had a file path
   * in the middle. They are short labels now, each beside the figure it qualifies. Nothing was
   * dropped to get there: the path Encore looked at is the hover on the line that says nothing
   * was found, and the control that changes it is one press away in Settings.
   *
   * Every name drawn from the play history goes through `stripRichText`. Charters style their
   * own names in the game and song.ini carries the markup verbatim; one charter in a real
   * history is eight colour tags, one per letter. The catalog's own lists arrive with the
   * markup already out (see shared/library-stats.ts).
   */

  /**
   * `onNavigate` is how a count on this page takes the reader to the charts behind it, and how
   * the empty states reach Settings. Optional: without it every count is drawn as plain text
   * instead of as a control that would do nothing when pressed.
   */
  let { onNavigate }: { onNavigate?: (id: ViewId) => void } = $props()

  let status = $state<PlayDataStatus | null>(null)
  let stats = $state<PlayStats | null>(null)
  let insights = $state<PlayInsights | null>(null)
  let lifetime = $state<LifetimeScores | null>(null)
  let loading = $state(true)
  let error = $state<string | null>(null)

  /**
   * The lifetime read, which fails on its own rather than taking the page with it.
   *
   * An empty checksum list rather than no argument at all: this page draws `totals` and nothing
   * per chart, and omitting the list would ship one row for every chart the score files know
   * of, for nothing to read. A bridge without the channel lands in the catch and the page draws
   * what Encore itself watched, which is the page exactly as it was before the files were read.
   */
  async function loadLifetime(): Promise<LifetimeScores | null> {
    try {
      return await encore().playLifetime([])
    } catch {
      return null
    }
  }

  async function load(): Promise<void> {
    try {
      // Two independent records, read at once: neither gates the other, and a page that asked
      // for the second only after the first had answered would take twice as long to draw.
      const [next, nextLifetime] = await Promise.all([encore().playStatus(), loadLifetime()])
      status = next
      lifetime = nextLifetime
      // The gate the preload comment asks every consumer to ask first. The two reads below on a
      // machine with no Clone Hero answer with zeroes and empty lists, which is correct and
      // indistinguishable from "installed, played nothing", and those are two different things
      // to say to a user.
      if (next.available) {
        // Both, in parallel: they are independent reads of one file, and a page that waited for
        // the first before asking for the second would take twice as long to draw for nothing.
        const [nextStats, nextInsights] = await Promise.all([
          encore().playStats(),
          encore().playInsights()
        ])
        stats = nextStats
        insights = nextInsights
      } else {
        stats = null
        insights = null
      }
      error = null
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    } finally {
      loading = false
    }
  }

  onMount(() => {
    void load()
    // Neither store reads at launch (see their own comments), so the screen that draws them
    // asks. The `top` is passed every time, as the store asks of a caller that cares: the
    // refresh after a scan repeats whatever was asked for last, by whichever screen asked.
    void loadComposition(COMPOSITION_TOP_DEFAULT)
    const stopComposition = initComposition()
    const stopStorage = initStorage()
    // A play recorded while this tab is open moves every number on it. The event carries no
    // payload by design, so this re-reads rather than patching.
    let stopPlays: (() => void) | undefined
    try {
      stopPlays = encore().onPlayRecorded(() => void load())
    } catch {
      // A bridge without the event still draws the page, just without live updates.
    }
    return () => {
      stopComposition()
      stopStorage()
      stopPlays?.()
    }
  })

  /** The empty-cell placeholder, the one piece of typography format.ts keeps. */
  const EMPTY = '—'

  const count = (value: number | null): string => (value === null ? EMPTY : value.toLocaleString())

  const pluralPlays = (n: number): string => `${n.toLocaleString()} ${n === 1 ? 'play' : 'plays'}`

  const pluralCharts = (n: number): string =>
    `${n.toLocaleString()} ${n === 1 ? 'chart' : 'charts'}`

  /** A name after the game's markup is removed, or a stand-in when nothing is left of it. */
  const named = (value: string | null, fallback: string): string => {
    const text = stripRichText(value)
    return text === '' ? fallback : text
  }

  // ── the library ────────────────────────────────────────────────────────────

  /**
   * The composition, once there is a library to describe. Null while the first count is in
   * flight, when it failed with nothing older to show, and for a catalog with no rows: an empty
   * library has no genres to rank and no decades to chart, and gets one card saying so instead
   * of six cards of zeroes.
   */
  const lib = $derived.by((): LibraryComposition | null =>
    $composition !== null && $composition.chartCount > 0 ? $composition : null
  )

  /**
   * A share as a percentage, with as many digits as the figure has earned.
   *
   * Whole percents from ten up, one decimal under that, because the interesting end of this
   * page is small: 84 charts of 4,000 is 2.1%, and "2%" throws half of it away. Two guards on
   * the ends, both against rounding into a claim. A share that is not zero is never printed as
   * 0%, and a share that is not everything is never printed as 100%.
   */
  function share(part: number, whole: number): string {
    if (whole <= 0) return EMPTY
    if (part <= 0) return '0%'
    const percent = (part / whole) * 100
    if (percent < 0.1) return '<0.1%'
    if (percent < 10) return `${percent.toFixed(1)}%`
    if (part < whole && percent > 99) return `${(Math.floor(percent * 10) / 10).toFixed(1)}%`
    return `${Math.round(percent)}%`
  }

  /**
   * A total running time, in the unit a person would say it in.
   *
   * Hours for a library, minutes for a handful of charts, seconds for one short one. One decimal
   * under ten hours, where it is a tenth of the figure, and none above.
   */
  function runningTime(ms: number): string {
    const minutes = ms / 60_000
    if (minutes < 1) return `${Math.round(ms / 1000)} s`
    if (minutes < 60) return `${Math.round(minutes)} min`
    const hours = minutes / 60
    return hours < 10 ? `${hours.toFixed(1)} h` : `${Math.round(hours).toLocaleString()} h`
  }

  /**
   * Send the reader to the Library, narrowed to what a count was counting.
   *
   * The other filters are cleared first and the sort is kept, which is `clearedFilters`' own
   * rule. A bar that says 318 has promised 318 rows, and landing on the 12 of them that also
   * match a search left in the box from yesterday would break that with nothing on screen to
   * say why.
   */
  function showInLibrary(patch: Partial<LibraryFilterState>): void {
    if (!onNavigate) return
    libraryFilter.update((state) => ({ ...clearedFilters(state), ...patch }))
    onNavigate('library')
  }

  /** The longest bar in a ranked list, which the rest are drawn against. */
  const topCount = (list: RankedCounts): number =>
    list.top.reduce((max, entry) => (entry.count > max ? entry.count : max), 0)

  interface Column {
    key: string
    /** What the axis prints under the bar. Short, because eight of these share one card. */
    label: string
    /** The same thing in words, for a screen reader and for the hover. */
    name: string
    count: number
    /** Where pressing the column goes, when the count is one the Library can filter to. */
    pick?: () => void
  }

  /**
   * How many decade columns the chart draws before the oldest are folded into one.
   *
   * A real library's years are not tidy: one chart of a piece from 1791 and one mistyped 1066
   * are two columns of their own, and a card that draws fourteen columns has no room to print
   * a number above any of them. Past this many, everything older than the newest seven shares
   * one column that says "before" and the year it stops at.
   */
  const MAX_DECADES = 8
  const DECADES_KEPT = 7

  /** A year the Library's year pickers can hold, which is four digits (see library-filter.ts). */
  const pickableYear = (year: number): boolean => year >= 1000 && year <= 9999

  /**
   * "90s" for the decades anyone means by that, and the whole year for the rest.
   *
   * The short form is kept to the hundred years ending at the 2020s. Outside it the two digits
   * stop being unambiguous: a library holding both a 1920s recording and a 2020s one would
   * otherwise draw two columns both labelled "20s". A year under 1000 is a typing mistake and
   * is padded to four digits for the same reason, so a chart dated 95 is not filed under the
   * column a reader takes for the 1990s.
   */
  const decadeLabel = (decade: number): string =>
    decade >= 1930 && decade <= 2020
      ? `${String(decade % 100).padStart(2, '0')}s`
      : `${String(decade).padStart(4, '0')}s`

  const decadeColumns = $derived.by((): Column[] => {
    if (!lib) return []
    const known = lib.decades.known
    const fold = known.length > MAX_DECADES ? known.length - DECADES_KEPT : 0
    const columns: Column[] = []
    if (fold > 0) {
      const older = known.slice(0, fold)
      const before = known[fold].decade
      const from = older[0].decade
      columns.push({
        key: 'earlier',
        label: `<${before}`,
        name: `Before ${before}, back to the ${from}s`,
        count: older.reduce((sum, row) => sum + row.count, 0),
        pick:
          pickableYear(from) && pickableYear(before - 1)
            ? () => showInLibrary({ yearMin: String(from), yearMax: String(before - 1) })
            : undefined
      })
    }
    for (const row of known.slice(fold)) {
      columns.push({
        key: String(row.decade),
        label: decadeLabel(row.decade),
        name: `${row.decade}s`,
        count: row.count,
        pick:
          pickableYear(row.decade) && pickableYear(row.decade + 9)
            ? () => showInLibrary({ yearMin: String(row.decade), yearMax: String(row.decade + 9) })
            : undefined
      })
    }
    return columns
  })

  /**
   * The length buckets, labelled from the edges main sent rather than from a list kept here.
   *
   * Not pickable. The Library's length filter is whole minutes, inclusive at both ends, and a
   * bucket here stops short of its upper edge: "2 to 3" would land on a list that also holds
   * every chart of exactly 3:00, which is a row count the bar did not promise.
   */
  const lengthColumns = $derived.by((): Column[] => {
    if (!lib) return []
    return lib.lengths.buckets.map((bucket) => {
      const from = Math.round(bucket.minMs / 60_000)
      const to = bucket.maxMs === null ? null : Math.round(bucket.maxMs / 60_000)
      if (to === null) {
        return {
          key: `${from}+`,
          label: `${from}+`,
          name: `${from} minutes and longer`,
          count: bucket.count
        }
      }
      if (bucket.minMs === 0) {
        return { key: `<${to}`, label: `<${to}`, name: `Under ${to} minutes`, count: bucket.count }
      }
      return {
        key: `${from}-${to}`,
        label: `${from}-${to}`,
        name: `${from} to ${to} minutes`,
        count: bucket.count
      }
    })
  })

  /**
   * What each part is called, from the one place the app already spells them.
   *
   * `diffMatrix` labels a chart's rows from a table matrix.ts keeps to itself, so it is asked
   * about a chart that carries every part. A second list of ten names here would be the copy
   * that says "Co-op" the day the first one says "Guitar co-op".
   */
  const PART_LABELS = new Map(
    diffMatrix(
      INTENSITY_INSTRUMENTS.map((instrument) => ({ instrument, difficulty: 'expert', count: 1 }))
    ).map((row) => [row.instrument, row.label])
  )
  const partLabel = (instrument: string): string => PART_LABELS.get(instrument) ?? instrument

  /** The parts some chart in the library carries. A part nobody charted has no chart to draw. */
  const parts = $derived.by((): IntensityDistribution[] =>
    lib ? lib.intensity.filter((part) => part.charted > 0) : []
  )

  /** The part the reader chose, until they choose one: see `part`. */
  let pickedPart = $state<IntensityInstrument | null>(null)

  /**
   * The part the intensity chart is drawing.
   *
   * The reader's choice while the library still carries that part, and otherwise the part most
   * of the library has. Most charts, not the first in the list: a drums-only library opening
   * on an empty guitar chart would be drawing the one part it does not hold. A tie goes to the
   * earlier part in scan-chart's own order, which is the order `parts` arrives in.
   */
  const part = $derived.by((): IntensityDistribution | null => {
    const chosen = parts.find((candidate) => candidate.instrument === pickedPart)
    if (chosen) return chosen
    return parts.reduce<IntensityDistribution | null>(
      (most, candidate) => (most === null || candidate.charted > most.charted ? candidate : most),
      null
    )
  })

  /**
   * One column per rating from 0, and one for everything past the scale.
   *
   * The zero is a column because a rating of 0 is a rating: it is the easiest step of Clone
   * Hero's scale and a chart rated 0 is not a chart rated nothing. The last column has no
   * ceiling and its name says how far it really goes, since nothing stops a song.ini claiming
   * 20. Charts that carry the part with no rating at all are in neither: they are drawn beside
   * the chart, in words, because a bar for them on this axis would be a bar at no rating.
   */
  const intensityColumns = $derived.by((): Column[] => {
    if (!part) return []
    const { open } = part
    const reach =
      open.max === null || open.max <= open.from
        ? `Rating ${open.from} and above`
        : `Rating ${open.from} and above, up to ${open.max}`
    return [
      ...part.ratings.map((row) => ({
        key: String(row.rating),
        label: String(row.rating),
        name: `Rating ${row.rating}`,
        count: row.count
      })),
      { key: 'open', label: `${open.from}+`, name: reach, count: open.count }
    ]
  })

  // ── the two play records ───────────────────────────────────────────────────

  /**
   * Accuracy as one ratio of two sums, never an average of per-play accuracies.
   *
   * Those are different numbers, and the sum-of-sums is the only one this data supports: a play
   * row carries its own notes, so weighting a short chart's 100% the same as a long chart's 96%
   * would be inventing a statistic. Null when no notes were recorded at all, which is both the
   * empty table and the divide-by-zero guard.
   */
  const accuracy = $derived.by(() => {
    if (!stats || stats.totalNotes <= 0) return null
    return stats.notesHit / stats.totalNotes
  })

  const percent = (ratio: number | null): string =>
    ratio === null ? EMPTY : `${(ratio * 100).toFixed(1)}%`

  /**
   * Clone Hero's own totals, or null when there is no lifetime record to draw.
   *
   * `available` is main's own "there is something to show" test, not "a file exists": a Clone
   * Hero that has never finished a song has both files and nothing in them (see main/index.ts).
   */
  const lifetimeTotals = $derived.by((): LifetimeTotals | null =>
    lifetime?.status.available ? lifetime.totals : null
  )

  interface Tile {
    label: string
    value: string
    note: string
    /** Hover text for a figure whose label cannot carry its whole definition. */
    title?: string
  }

  /** Plays read out of YARG's own scores, which Clone Hero's totals know nothing about. */
  const yargPlays = $derived(stats?.byGame.find((row) => row.key === 'yarg')?.plays ?? 0)

  const tiles = $derived.by((): Tile[] => {
    if (!stats) return []
    return [
      {
        label: 'PLAYS RECORDED',
        value: stats.totalPlays.toLocaleString(),
        note: `across ${pluralCharts(stats.chartsPlayed)}`,
        // The one figure on the page a reader is most likely to try to add to another, so the
        // hover says what the label under the tiles says: it is a part of the lifetime count,
        // not a second count beside it.
        title: lifetimeTotals
          ? yargPlays === 0
            ? 'Plays Encore watched happen. Clone Hero counted every one of them too, so these are already inside the lifetime total and are never added to it.'
            : `Plays Encore has on record, ${yargPlays.toLocaleString()} of them from YARG. Clone Hero counted the rest too, so those are already inside its lifetime total and are never added to it.`
          : undefined
      },
      {
        label: 'ACCURACY',
        value: percent(accuracy),
        note:
          accuracy === null
            ? 'no notes recorded'
            : `${stats.notesHit.toLocaleString()} of ${stats.totalNotes.toLocaleString()} notes`,
        title:
          'Every note hit divided by every note played, added up over all recorded plays. This is one ratio of two totals, not the average of what each play scored.'
      },
      {
        label: 'FULL COMBOS',
        value: stats.fcCount.toLocaleString(),
        note: `${stats.pfcCount.toLocaleString()} of them perfect`,
        title:
          'Plays that dropped no note. A perfect full combo hit every note on the front of its window, which Clone Hero records separately.'
      },
      {
        // Not "BEST SCORE": once the lifetime block is on the page there are two best scores,
        // drawn from two records, and two tiles with one label is the confusion the tags are
        // there to prevent. The label carries the distinction even when the tile is read alone.
        label: 'BEST SCORE SEEN',
        value: count(stats.bestScore),
        note: 'highest single play Encore watched'
      },
      {
        label: 'LONGEST STREAK',
        value: count(stats.longestStreak),
        note: 'notes without a miss'
      }
    ]
  })

  /**
   * The lifetime block's figures, from Clone Hero's own table.
   *
   * Three tiles, not five: the table holds a play count, a chart count and a score, and there is
   * no accuracy, no streak and no combo count in it to draw. A tile per missing thing showing a
   * dash would imply Clone Hero half-recorded them.
   */
  const lifetimeTiles = $derived.by((): Tile[] => {
    const totals = lifetimeTotals
    if (!totals) return []
    return [
      {
        label: 'LIFETIME PLAYS',
        value: totals.lifetimePlays.toLocaleString(),
        note: `across ${pluralCharts(totals.charts)}`,
        title:
          "Clone Hero's own running count for every chart it has a record of, added up. It already includes every play Encore watched there, so the two counts on this page are never added together."
      },
      {
        label: 'CHARTS PLAYED',
        value: totals.charts.toLocaleString(),
        note:
          totals.chartsNotInLibrary === 0
            ? 'all of them still in your library'
            : `${totals.chartsInLibrary.toLocaleString()} still in your library`,
        title:
          'Charts Clone Hero has ever recorded a play for. A chart you have since deleted, moved or never scanned still has its record here.'
      },
      {
        label: 'BEST SCORE',
        value: count(totals.bestScore),
        // The qualifier only when there is something to qualify. With no unconfirmed rows this
        // is simply the best score in the table, and hedging it would invent a doubt.
        note:
          totals.chartsWithUnconfirmedRows > 0
            ? 'of the scores Encore can read'
            : 'highest in the table',
        title:
          'The highest score Clone Hero kept, out of the rows whose scoring Encore has checked against a real play.'
      }
    ]
  })

  /** Artist and charter under a chart's name, whichever of them was recorded. */
  function chartMeta(chart: TopChart | RecentPlay): string {
    return [stripRichText(chart.artistName), stripRichText(chart.charterName)]
      .filter((part) => part !== '')
      .join(' · ')
  }

  /** Instrument and difficulty of one play, as the game recorded them. */
  function playedAs(play: RecentPlay): string {
    return [play.instrument, play.difficulty].filter(Boolean).join(' · ')
  }

  /**
   * The chart of the history, rebuilt whenever the history moves.
   *
   * `today` is read here rather than inside `activity` so that function stays pure and testable.
   * A tab left open across midnight keeps yesterday's window until the next play or navigation,
   * which costs an empty day at the right-hand end and nothing else.
   */
  const chart = $derived(insights ? activity(insights.days, localDay(new Date())) : null)

  /** What one bar covers, for the line that has to say it before the bars mean anything. */
  const blockLabel = $derived.by(() => {
    if (!chart) return ''
    if (chart.blockDays === 1) return 'One bar per day'
    if (chart.blockDays === 7) return 'One bar per week'
    return `One bar per ${chart.blockDays} days`
  })

  /** A bar's height, as a percentage of the busiest bar. Zero stays zero: no minimum stub. */
  const barHeight = (plays: number): string =>
    chart && chart.peak > 0 ? `${(plays / chart.peak) * 100}%` : '0%'

  const blockRange = (start: string, end: string): string =>
    start === end ? playedOn(start) : `${playedOn(start)} to ${playedOn(end)}`

  /** The chart as one sentence, which is all a screen reader can be given of a row of bars. */
  const chartSummary = $derived.by(() => {
    if (!chart || !stats) return ''
    const from = stats.firstPlayedAt ? playedOn(stats.firstPlayedAt) : 'the first recorded play'
    return `Recorded plays from ${from} to today. ${blockLabel}, busiest bar ${pluralPlays(chart.peak)}.`
  })

  /** The longest bar in a breakdown, which the rest are drawn against. */
  const widest = (rows: PlayBreakdown[]): number =>
    rows.reduce((max, row) => (row.plays > max ? row.plays : max), 0)

  const charterWidest = $derived.by(() =>
    (insights?.topCharters ?? []).reduce((max, row) => (row.plays > max ? row.plays : max), 0)
  )

  /**
   * A bar drawn against the longest bar of its own list, with a floor.
   *
   * The floor is what keeps a row with one chart beside a row with nine hundred from drawing
   * no bar at all. It is harmless here and only here: the denominator is the list's own first
   * row, and the count is printed beside every bar. `reachWidth` below is the case where the
   * same floor would be a lie.
   */
  const barWidth = (plays: number, max: number): string =>
    max > 0 ? `${Math.max((plays / max) * 100, 2)}%` : '0%'

  /**
   * An instrument's colour, for the one breakdown where colour names something.
   *
   * Clone Hero writes its own display name beside a play ("Guitar", "Drums"), which is not the
   * key the catalog and `instrumentColorVar` use, so the name is folded to bare letters first.
   * A name that does not fold to a key that function knows returns null and the row draws in the
   * accent, which is that function's own rule: an instrument this app has never heard of is
   * drawn uncoloured rather than drawn as some other instrument.
   *
   * Only the instrument list gets this. A hue names the part and nothing else (see the
   * instruments block in tokens.css), so the difficulty list beside it stays one colour: Expert
   * is not a part, and colouring it would say that it was.
   */
  const instrumentColor = (key: string): string | null =>
    instrumentColorVar(key.toLowerCase().replace(/[^a-z]/g, ''))

  function charterName(row: CharterPlays): string {
    return named(row.charter, 'Unnamed charter')
  }

  /**
   * The date the log starts, which is what keeps the figures drawn from it honest.
   *
   * `firstPlayedAt` is null only when nothing is recorded, which the branches reading this never
   * render, but the wording still works without the date rather than printing "since null".
   */
  const since = $derived(stats?.firstPlayedAt ? playedOn(stats.firstPlayedAt) : null)

  /** Where Encore looked, for the hover on the line that says it found nothing. */
  const where = $derived(status?.path)

  /** Encore's own log has something to draw. The gate the preload comment asks for. */
  const observed = $derived(Boolean(stats && status?.available))

  /** Either record has something. Below this the page has no play figure to draw. */
  const anything = $derived(observed || lifetimeTotals !== null)

  /**
   * Whether headings carry a source tag.
   *
   * Only with both records on the page. A tag distinguishing one source from nothing is noise,
   * and the single line the page shows in that state already covers every play figure on it.
   */
  const tagged = $derived(observed && lifetimeTotals !== null)

  /**
   * The observed tag's text, carrying the date the record actually starts.
   *
   * A date rather than the word "recent": the whole point of the tag is that the reader can see
   * how far back the block beside it reaches without hovering anything.
   */
  const observedTag = $derived(since ? `SINCE ${since}` : "ENCORE'S LOG")

  const LIFETIME_HINT =
    "Clone Hero's own score table. Every play you have made, from before Encore existed, with no date attached to any of it."

  const observedHint = $derived(
    since
      ? `Encore's own log, which begins at the first play it saw, on ${since}.`
      : "Encore's own log of the plays it watched happen."
  )

  /**
   * What the hover on the unreadable-score label says, which the label itself has no room for.
   *
   * Not an error, and worded so as not to read as one. The rows are real records of real plays;
   * what Encore cannot do is put a number on them. So the play counts stand and only the score
   * is withheld, which is the opposite of the usual "something is wrong with your data" note.
   */
  const UNCONFIRMED_HINT =
    "These rows score far more per note than Clone Hero's own scoring reaches, which points at a score carried over from a version of the game before the scoring was settled. The play counts are correct. What is left out is a best score Encore cannot vouch for, and nothing is wrong with your files."

  /** Charts that carry no Clone Hero checksum, so no play can ever be joined to them. */
  const unidentified = $derived(
    insights ? insights.coverage.inLibrary - insights.coverage.identified : 0
  )

  /** Identified charts with nothing on record. Not "never played"; the page says which. */
  const unplayed = $derived(
    insights ? insights.coverage.identified - insights.coverage.withPlay : 0
  )

  /**
   * Identified charts Clone Hero's own table has never recorded a play for.
   *
   * The lifetime counterpart of `unplayed`, and the honest shortfall once the score files are
   * readable: it is the count that a user who played for a year before installing Encore would
   * recognise as their own. Still not "never played", for the reason the label beside it gives.
   */
  const unrecorded = $derived(
    insights && lifetimeTotals
      ? Math.max(insights.coverage.identified - lifetimeTotals.chartsInLibrary, 0)
      : 0
  )

  interface ReachRow {
    /** Which record the bar is drawn from, or null when only one record is on the page. */
    label: string | null
    count: number
  }

  /**
   * How much of the library has been played at all, one bar per record.
   *
   * Two bars rather than one inside the other. The counts come from tables nothing joins, and
   * neither is stated as a share of the other for that reason; a bar nested inside another bar
   * would assert exactly the subset claim the page declines to make. They share a denominator
   * and sit one above the other, which claims only what is true.
   *
   * Null when nothing in the library can be matched to a play. There is no ratio to draw against
   * a zero, and a full-width empty track would read as "you have played none of your library",
   * which is a claim about the user rather than about the scan.
   */
  const reach = $derived.by(() => {
    if (!insights || insights.coverage.identified === 0) return null
    const rows: ReachRow[] = []
    if (lifetimeTotals) {
      rows.push({ label: tagged ? 'Clone Hero' : null, count: lifetimeTotals.chartsInLibrary })
    }
    if (observed) rows.push({ label: tagged ? 'Encore' : null, count: insights.coverage.withPlay })
    if (rows.length === 0) return null
    return { of: insights.coverage.identified, rows }
  })

  /** Which record the reach block is drawn from, for the tag above it. */
  const reachKind = $derived<'lifetime' | 'observed' | 'both'>(
    tagged ? 'both' : lifetimeTotals ? 'lifetime' : 'observed'
  )

  /**
   * A reach bar's width, with no minimum and no clamp.
   *
   * `barWidth` above floors a bar at 2%, which is harmless where the denominator is the longest
   * row of a list of ten. Here the denominator is the whole library: 84 charts of 4,000 is 2.1%,
   * so the floor would be most of the bar, and one chart of 4,000 would be drawn thirty times
   * the length it has earned. The count sits beside every bar in text, so a bar too short to see
   * costs nothing and a bar padded up to be seen would be the page's only dishonest figure.
   */
  const reachWidth = (played: number, of: number): string =>
    of > 0 ? `${(played / of) * 100}%` : '0%'

  // ── what the page opens with ───────────────────────────────────────────────

  interface Headline {
    id: string
    label: string
    value: string
    note: string
    /** Which play record the figure came from. Absent on a figure about the library itself. */
    kind?: 'lifetime' | 'observed'
    /** The value is a state ("Measuring"), not a figure, and is drawn as one. */
    pending?: boolean
    title?: string
  }

  /**
   * How much of the library has a play on record, as a share.
   *
   * From Clone Hero's table when there is one, because it is the older and larger record and
   * the one a reader means by the question; from Encore's log otherwise. It restates one row of
   * the reach block further down as a percentage, against the same denominator and under the
   * same tag, so the two cannot disagree.
   *
   * The denominator is the charts a play can be matched to, when Encore's log is there to say
   * how many that is. With Clone Hero's table alone it is the whole library, and the note says
   * which. Null when there is nothing to divide by: nothing scanned, or nothing matchable.
   *
   * A count that runs past its own denominator is printed as the count. Clone Hero can hold a
   * record for more charts than Encore can currently match, and "130%" is not a share of
   * anything.
   */
  const playedTile = $derived.by((): Headline | null => {
    const kind = lifetimeTotals ? 'lifetime' : 'observed'
    const played = lifetimeTotals
      ? lifetimeTotals.chartsInLibrary
      : observed && insights
        ? insights.coverage.withPlay
        : null
    if (played === null) return null
    const matchable = insights ? insights.coverage.identified : null
    const of = matchable ?? lib?.chartCount ?? 0
    if (of <= 0) return null
    const what = matchable === null ? 'charts in your library' : 'charts Encore can match'
    const title =
      kind === 'lifetime'
        ? 'Charts in your library that Clone Hero has a play record for.'
        : 'Charts in your library that Encore has watched you play.'
    if (played > of) {
      return {
        id: 'played',
        label: 'Played',
        value: played.toLocaleString(),
        note: `charts, more than the ${of.toLocaleString()} ${what}`,
        kind,
        title
      }
    }
    return {
      id: 'played',
      label: 'Played',
      value: share(played, of),
      note: `${played.toLocaleString()} of ${of.toLocaleString()} ${what}`,
      kind,
      title
    }
  })

  /**
   * Plays Encore watched in the calendar month it is now.
   *
   * Only Encore's log can answer this: Clone Hero's table has no dates. Counted off the same
   * per-day rows the activity chart is built from, by the local day `localDay` names, so the
   * month here turns over when the user's own calendar does. A zero is a real count in this
   * slot, since the log is running, and is printed as one.
   */
  const monthTile = $derived.by((): Headline | null => {
    if (!observed || !insights) return null
    const month = localDay(new Date()).slice(0, 7)
    const days = insights.days.filter((row) => row.day.startsWith(month) && row.plays > 0)
    const plays = days.reduce((sum, row) => sum + row.plays, 0)
    return {
      id: 'month',
      label: 'This month',
      value: plays.toLocaleString(),
      note:
        plays === 0
          ? 'no play watched yet this month'
          : `${plays === 1 ? 'play' : 'plays'} on ${days.length.toLocaleString()} ${days.length === 1 ? 'day' : 'days'}`,
      kind: 'observed'
    }
  })

  /**
   * What the library takes on disk, and how much of that is video.
   *
   * Null from the store is "not known yet" and is drawn as that. The first read after an
   * upgrade measures every chart before it answers, which is seconds on a large library, and a
   * zero standing in a headline for those seconds would be a figure nobody measured.
   */
  const storageTiles = $derived.by((): Headline[] => {
    if (!lib) return []
    const measured = $storage
    if (measured === null || (measured.measuredCharts === 0 && measured.chartCount > 0)) {
      const value = $storageLoading ? 'Measuring' : 'Not measured'
      const note = $storageLoading
        ? 'every chart, once'
        : measured === null
          ? 'Encore could not measure your library'
          : 'no chart could be read from disk'
      const title = $storageError ?? undefined
      return [
        { id: 'disk', label: 'On disk', value, note, pending: true, title },
        { id: 'video', label: 'Video', value, note, pending: true, title }
      ]
    }
    const unmeasured = measured.chartCount - measured.measuredCharts
    return [
      {
        id: 'disk',
        label: 'On disk',
        value: formatBytes(measured.totalBytes),
        note:
          unmeasured > 0
            ? `${pluralCharts(unmeasured)} could not be measured`
            : `across ${pluralCharts(measured.measuredCharts)}`,
        title:
          'What your charts occupy: the size of each .sng file, or of everything in each chart folder.'
      },
      {
        id: 'video',
        label: 'Video',
        value: formatBytes(measured.videoBytes),
        note:
          measured.videoBytes === 0
            ? 'no chart carries a video'
            : `${share(measured.videoBytes, measured.totalBytes)} of the library on disk`,
        title: 'Background videos, including any switched off by renaming them.'
      }
    ]
  })

  /**
   * The figures the page opens with.
   *
   * Two are always about the library: how many charts, and how much music that is. The other
   * two are the first two of four candidates that have an answer, in this order: the share of
   * the library played, the plays this month, the size on disk, the size of the video in it.
   * So a page with both records opens on Played and This month, a page with Clone Hero's table
   * alone opens on Played and On disk, and a page with no play of any kind opens on On disk and
   * Video. No slot is ever a dash: a figure that cannot be produced gives its place to the next
   * one that can.
   */
  const headline = $derived.by((): Headline[] => {
    const out: Headline[] = []
    if (lib) {
      out.push({
        id: 'charts',
        label: 'Charts',
        value: lib.chartCount.toLocaleString(),
        note:
          lib.charterCount === 0
            ? 'none of them names a charter'
            : `from ${lib.charterCount.toLocaleString()} ${lib.charterCount === 1 ? 'charter' : 'charters'}`
      })
      const unlengthed = lib.chartCount - lib.chartsWithLength
      out.push(
        lib.chartsWithLength === 0
          ? {
              id: 'music',
              label: 'Music',
              value: 'Not read',
              note: 'no chart has a length yet, a rescan reads them',
              pending: true
            }
          : {
              id: 'music',
              label: 'Music',
              value: runningTime(lib.totalLengthMs),
              // A chart with no stored length adds nothing to the sum, so with some missing
              // the figure is a floor, and the note stops promising the whole library.
              note:
                unlengthed > 0
                  ? `at least: ${pluralCharts(unlengthed)} have no length`
                  : lib.chartCount === 1
                    ? 'if you played it once'
                    : 'if you played every chart once',
              title: 'The length of every chart in your library, added up.'
            }
      )
    }
    const candidates = [playedTile, monthTile, ...storageTiles].filter(
      (tile): tile is Headline => tile !== null
    )
    return [...out, ...candidates.slice(0, 2)]
  })

  // ── the most played, and what stands in for it ─────────────────────────────

  /** How many of the most played are drawn before the reader asks for the rest. */
  const TOP_SHOWN = 5
  let allTop = $state(false)
  const topCharts = $derived(stats?.topCharts ?? [])
  const shownTop = $derived(allTop ? topCharts : topCharts.slice(0, TOP_SHOWN))

  /** A record Encore went looking for and found no file of, which is what Settings can fix. */
  const missing = (reason: string | undefined): boolean =>
    reason === 'noFile' || reason === 'unknownPlatform'

  /**
   * Whether to point at the score folder setting.
   *
   * Only for a record that is absent because nothing was found where Encore looked. A file that
   * was found and could not be read is not a wrong folder, and neither is a log that is being
   * watched and has simply recorded nothing yet.
   */
  const folderFixable = $derived(
    (status !== null && !status.available && missing(status.reason)) ||
      (lifetime !== null && !lifetime.status.available && missing(lifetime.status.reason))
  )
</script>

<!--
  The source tag a heading carries once the page draws both records.

  Rendered as a snippet rather than copied into every heading so the wording cannot drift apart
  between them, which is the failure mode a labelling scheme has: six sections saying the same
  thing six slightly different ways stops being a scheme and goes back to being prose.

  The headline figures and the legend under the title render the same tag, so the three places
  cannot say it differently.
-->
{#snippet source(kind: 'lifetime' | 'observed' | 'both')}
  {#if tagged}
    <span
      class="src {kind}"
      title={kind === 'lifetime'
        ? LIFETIME_HINT
        : kind === 'observed'
          ? observedHint
          : `Both records. ${LIFETIME_HINT} ${observedHint}`}
    >
      {kind === 'lifetime' ? 'ALL TIME' : kind === 'observed' ? observedTag : 'BOTH RECORDS'}
    </span>
  {/if}
{/snippet}

<!--
  Why Encore's own log has nothing, in one line.

  None of the four is a fault the user has to fix, so none is worded as one. The path Encore
  looked at is not in the line: it is the hover on the element that renders this, for the user
  who keeps Clone Hero somewhere unusual, and the folder itself is set in Settings.
-->
{#snippet logEmpty()}
  {#if status?.reason === 'unknownPlatform'}
    Encore has no established location for Clone Hero's score files on this system.
  {:else if status?.reason === 'noFile'}
    Nothing to show yet. Clone Hero has written no score file where Encore looks.
  {:else if status?.reason === 'unreadable'}
    A score file is there but Encore could not read it. One caught mid-save fixes itself on the next
    song.
  {:else}
    Encore has recorded no play yet. Finish a song in Clone Hero or YARG and your totals start here.
  {/if}
{/snippet}

<!--
  The same for Clone Hero's own table, when it has nothing either.

  A refused pair is worded apart from an unreadable file because the two send a reader somewhere
  different: Encore matches the two files' rows on a field nobody has decoded, so a pair it
  cannot read together may be a perfectly good one, and the line must not have anyone hunting
  through an install that is fine.
-->
{#snippet lifetimeEmpty(reason: string, pairRefused: boolean)}
  {#if reason === 'unknownPlatform'}
    Clone Hero's own score table: no location for it has been established on this system.
  {:else if reason === 'noFile'}
    Clone Hero's own score table, which holds what you played before Encore, was not found either.
  {:else if reason === 'unreadable' && pairRefused}
    Encore read both of Clone Hero's score files and could not match them to each other. That is not
    a damaged install, and nothing has been written to either file.
  {:else if reason === 'unreadable'}
    Clone Hero's own score table could not be read.
  {:else}
    Clone Hero's own score table holds no score yet.
  {/if}
{/snippet}

<!--
  One ranked list: the most common values of a field, each a way into the Library.

  The bars are drawn against the list's own first row. What did not make the list, and the charts
  with no value at all, are under it as two plain counts with no bar. They are data and they are
  printed, but they are not entries in a ranking: "306 other charters" as a bar would be the
  longest in the card by a factor of five, and a chart whose point is who the top five are would
  be a chart of one bar and five stubs.
-->
{#snippet ranked(kind: 'genre' | 'charter', title: string, list: RankedCounts)}
  {@const max = topCount(list)}
  <section class="card" aria-labelledby={`stats-${kind}s`}>
    <h2 id={`stats-${kind}s`}>{title}</h2>
    {#if list.top.length === 0}
      <p class="line">No chart in your library names a {kind}.</p>
    {:else}
      <ol class="ranking {kind}">
        {#each list.top as entry (entry.value)}
          <li>
            {#snippet row()}
              <span class="rk-name" title={entry.value}>{entry.value}</span>
              <span class="rk-track" aria-hidden="true">
                <span class="rk-fill" style={`width: ${barWidth(entry.count, max)}`}></span>
              </span>
              <span class="rk-count mono">{entry.count.toLocaleString()}</span>
            {/snippet}
            {#if onNavigate}
              <button
                type="button"
                class="rk-row"
                aria-label={`${entry.value}, ${pluralCharts(entry.count)}. Show in Library`}
                onclick={() => showInLibrary({ [kind]: entry.value })}
              >
                {@render row()}
              </button>
            {:else}
              <div class="rk-row">{@render row()}</div>
            {/if}
          </li>
        {/each}
      </ol>
    {/if}
    {#if list.otherValues > 0 || list.unknownCharts > 0}
      <ul class="rest">
        {#if list.otherValues > 0}
          <li>
            <span class="rest-name">
              {list.otherValues.toLocaleString()} other {list.otherValues === 1 ? kind : `${kind}s`}
            </span>
            <span class="rk-count mono">{list.otherCharts.toLocaleString()}</span>
          </li>
        {/if}
        {#if list.unknownCharts > 0}
          <li>
            <span class="rest-name">No {kind} named</span>
            <span class="rk-count mono">{list.unknownCharts.toLocaleString()}</span>
          </li>
        {/if}
      </ul>
    {/if}
  </section>
{/snippet}

<!--
  One column chart: a count above each bar, a label under it.

  A list rather than an image. Each column is a list item whose text is the whole fact in words
  ("1990s: 148 charts"), with the figures a sighted reader sees marked as decoration beside it,
  so the chart and its text alternative are one element and cannot disagree. The count is printed
  above every bar, zero included, so nothing here needs a hover to be read.

  A column that has charts is never drawn at no height: 2px is the least that tells "one chart"
  from "none", and the number above it says how many. A column with none draws no bar at all.
-->
{#snippet columns(cols: Column[], name: string, tone: string, hue: string | null)}
  {@const peak = cols.reduce((max, col) => (col.count > max ? col.count : max), 0)}
  <ol class="cols {tone}" aria-label={name} style={hue ? `--pip: var(${hue})` : undefined}>
    {#each cols as col (col.key)}
      <li class="c-col">
        {#snippet body()}
          <span class="sr-only">{col.name}: {pluralCharts(col.count)}</span>
          <span class="c-plot" aria-hidden="true">
            <span class="c-count mono">{col.count.toLocaleString()}</span>
            <span
              class="c-bar"
              class:none={col.count === 0}
              style={`height: calc((100% - 18px) * ${peak > 0 ? col.count / peak : 0})`}
            ></span>
          </span>
          <span class="c-label mono" aria-hidden="true">{col.label}</span>
        {/snippet}
        {#if col.pick && onNavigate}
          <button
            type="button"
            class="c-body"
            title={`${col.name}: ${pluralCharts(col.count)}. Show in Library`}
            onclick={col.pick}
          >
            {@render body()}
          </button>
        {:else}
          <div class="c-body" title={`${col.name}: ${pluralCharts(col.count)}`}>
            {@render body()}
          </div>
        {/if}
      </li>
    {/each}
  </ol>
{/snippet}

<!--
  The play history when there is none, which is the ordinary state and not a failure. It says
  why in a line, and offers the one control that can change the answer when the answer is
  "nothing was found where Encore looked".

  Drawn under the library and not in the row with the two rankings, where the most played list
  goes when there is one. A card with a list in it earns a place beside them. Two lines saying
  there is nothing yet do not, and in that slot they stood between the reader and three charts
  that had something to show.
-->
{#snippet playsNone()}
  <section class="card plays-none" aria-labelledby="stats-plays">
    <!-- With Clone Hero's table on the page this card is about the other record only, and is
         headed with that record's own name so it is not read as "you have no plays". -->
    <h2 id="stats-plays">{lifetimeTotals ? 'What Encore has watched' : 'Your plays'}</h2>
    {#if error}
      <p class="line" role="status">Encore could not read your play history: {error}</p>
    {:else}
      <p class="line" role="status" title={where ?? undefined}>{@render logEmpty()}</p>
      {#if lifetime && !lifetime.status.available}
        <!-- Only when the channel actually answered. A bridge that has no lifetime read at
             all leaves `lifetime` null, and a line about files nothing looked for would be
             reporting on a search that never happened. -->
        <p class="line" title={lifetime.status.scoreDataPath ?? undefined}>
          {@render lifetimeEmpty(lifetime.status.reason, lifetime.status.pairRefused)}
        </p>
      {/if}
      {#if folderFixable}
        <div class="actions">
          {#if onNavigate}
            {@render settingsButton('Choose the score folder in Settings')}
          {:else}
            <p class="sub-note">The score folder is chosen in Settings.</p>
          {/if}
        </div>
      {/if}
    {/if}
  </section>
{/snippet}

{#snippet settingsButton(label: string)}
  {#if onNavigate}
    <button type="button" class="hairline" onclick={() => onNavigate('settings')}>{label}</button>
  {/if}
{/snippet}

<div class="stats selectable">
  <header class="head">
    <h1>Insights</h1>
    <span class="lede">What your library is made of, and what you play</span>
  </header>

  {#if loading}
    <p class="status" role="status">LOADING…</p>
  {:else}
    {#if anything}
      <!-- Above every play figure on the page, deliberately, and one line. A user who reads one
           figure and stops has still passed this. With both records it is the legend for the
           tags and nothing more; with one, it says which one, which is correct when every play
           figure below does come from the one place. -->
      <p class="caveat">
        {#if tagged}
          {@render source('lifetime')}
          <span>Clone Hero's own table, with no dates.</span>
          {@render source('observed')}
          <span>Encore's own log.</span>
        {:else if lifetimeTotals}
          Play figures are Clone Hero's own counts, with no dates. Encore has watched no play of its
          own yet.
        {:else if since}
          Play figures are not your lifetime totals. Encore's log starts {since}.
        {:else}
          Play figures are not your lifetime totals. Encore counts a play only while it is running.
        {/if}
      </p>
    {/if}

    {#if $composition === null}
      {#if $compositionError}
        <p class="line" role="status">Encore could not count your library: {$compositionError}</p>
      {:else}
        <p class="status" role="status">COUNTING YOUR LIBRARY…</p>
      {/if}
    {:else if $compositionError}
      <!-- The last count is still on screen, which is the store's rule for a failed refresh, so
           the page says that is what it is. -->
      <p class="sub-note" role="status">
        Encore could not recount your library, so these are the figures from the last count.
      </p>
    {/if}

    {#if headline.length > 0}
      <div class="headline">
        {#each headline as figure (figure.id)}
          <div class="card figure" class:pending={figure.pending} title={figure.title}>
            <span class="f-label">
              {figure.label}
              {#if figure.kind}{@render source(figure.kind)}{/if}
            </span>
            <span class="f-value mono" role={figure.pending ? 'status' : undefined}>
              {figure.value}
            </span>
            <span class="f-note">{figure.note}</span>
          </div>
        {/each}
      </div>
    {/if}

    {#if $composition !== null && $composition.chartCount === 0}
      <section class="card empty" aria-labelledby="stats-empty">
        <h2 id="stats-empty">Your library is empty</h2>
        <p class="line">Insights counts the charts Encore has scanned, and there are none yet.</p>
        {#if onNavigate}
          <div class="actions">
            {@render settingsButton('Add a folder in Settings')}
            <button type="button" class="hairline" onclick={() => onNavigate('browse')}>
              Find charts in Explore
            </button>
          </div>
        {/if}
      </section>
    {/if}

    {#if lib || topCharts.length > 0}
      <div class="trio" class:solo={!lib} class:duo={topCharts.length === 0}>
        {#if lib}
          {@render ranked('genre', 'Genres', lib.genres)}
          {@render ranked('charter', 'Charters', lib.charters)}
        {/if}

        {#if topCharts.length > 0}
          <section class="card play third most" aria-labelledby="stats-most">
            <!-- The heading a reader is most likely to take for a lifetime list, and the one the
                 tag beside it is most load-bearing on: these are the charts played most SINCE
                 Encore started watching, which need not be the charts played most. -->
            <h2 id="stats-most">Most played {@render source('observed')}</h2>
            <ol class="top">
              {#each shownTop as chartRow, index (chartRow.checksum)}
                <li class="top-row">
                  <span class="rank mono">{index + 1}</span>
                  <span class="song">
                    <span class="name">{named(chartRow.songName, 'Unnamed chart')}</span>
                    <span class="meta">{chartMeta(chartRow)}</span>
                  </span>
                  <span class="numbers">
                    <span class="plays mono">{pluralPlays(chartRow.timesPlayed)}</span>
                    <span class="score mono" title="Best score Encore watched">
                      {count(chartRow.bestScore)}
                    </span>
                  </span>
                </li>
              {/each}
            </ol>
            <!-- These names are the ones the game wrote alongside the play, not the catalog's,
                 so a chart deleted since still has its row and its name here. That is on purpose:
                 it is history, and dropping it would quietly shrink the user's own record. -->
            <div class="most-foot">
              <p class="sub-note">
                Named as the game recorded them, so a chart since deleted is still listed.
              </p>
              {#if topCharts.length > TOP_SHOWN}
                <button
                  type="button"
                  class="hairline"
                  aria-expanded={allTop}
                  onclick={() => (allTop = !allTop)}
                >
                  {allTop ? `Show the top ${TOP_SHOWN}` : `Show all ${topCharts.length}`}
                </button>
              {/if}
            </div>
          </section>
        {/if}
      </div>
    {/if}

    {#if lib}
      <div class="charts">
        <section class="card" aria-labelledby="stats-released">
          <!-- In the same head the two cards beside it have, though it holds nothing but the
               heading: the three plots line up only if the three headings are one height. -->
          <div class="card-head">
            <h2 id="stats-released">Released</h2>
          </div>
          {#if decadeColumns.length === 0}
            <p class="line">No chart in your library has a year.</p>
          {:else}
            {@render columns(
              decadeColumns,
              'Charts by the decade they were released',
              'plain',
              null
            )}
          {/if}
          {#if lib.decades.unknownCharts > 0 && decadeColumns.length > 0}
            <p class="sub-note">{pluralCharts(lib.decades.unknownCharts)} with no year</p>
          {/if}
        </section>

        <section class="card intensity" aria-labelledby="stats-intensity">
          <div class="card-head">
            <h2 id="stats-intensity">Intensity</h2>
            {#if part && parts.length > 0}
              <!-- Every part some chart carries, with how many, so the choice is made knowing
                   which of them is a tenth of the library and which is all of it. -->
              <select
                aria-label="Instrument"
                value={part.instrument}
                onchange={(e) => (pickedPart = e.currentTarget.value as IntensityInstrument)}
              >
                {#each parts as choice (choice.instrument)}
                  <option value={choice.instrument}>
                    {partLabel(choice.instrument)} ({choice.charted.toLocaleString()})
                  </option>
                {/each}
              </select>
            {/if}
          </div>
          {#if part}
            <div class="int-body">
              {@render columns(
                intensityColumns,
                `${partLabel(part.instrument)} charts at each intensity rating`,
                'inst',
                instrumentColorVar(part.instrument)
              )}
              <ul class="notes">
                <li>{pluralCharts(part.charted)} with a {partLabel(part.instrument)} part</li>
                {#if part.unrated > 0}
                  <li class="unrated">
                    <span class="swatch" aria-hidden="true"></span>
                    {part.unrated.toLocaleString()} unrated, which is not a 0 and is in no bar
                  </li>
                {/if}
                {#if part.open.count > 0 && part.open.max !== null}
                  <li>
                    {part.open.from}+ {part.open.max > part.open.from
                      ? `runs up to ${part.open.max}`
                      : `is all rated ${part.open.from}`}
                  </li>
                {/if}
              </ul>
            </div>
          {:else}
            <p class="line">No part has been read from your charts yet. A rescan reads them.</p>
          {/if}
        </section>

        <section class="card" aria-labelledby="stats-length">
          <div class="card-head">
            <h2 id="stats-length">Length</h2>
            <span class="unit">minutes</span>
          </div>
          {#if lib.chartsWithLength === 0}
            <p class="line">No chart in your library has a length yet. A rescan reads them.</p>
          {:else}
            {@render columns(lengthColumns, 'Charts by length in minutes', 'soft', null)}
            {#if lib.lengths.unknownCharts > 0}
              <p class="sub-note">{pluralCharts(lib.lengths.unknownCharts)} with no length</p>
            {/if}
          {/if}
        </section>
      </div>
    {/if}

    {#if topCharts.length === 0}
      {@render playsNone()}
    {/if}

    {#if anything}
      <div class="plays-grid">
        {#if lifetimeTotals}
          <!-- First of the two records, because it is the bigger and the older and the one a
               reader means by "how much have I played this". -->
          <section class="card play" aria-labelledby="stats-lifetime">
            <h2 id="stats-lifetime">What Clone Hero kept {@render source('lifetime')}</h2>
            <div class="tiles">
              {#each lifetimeTiles as tile (tile.label)}
                <div class="tile lifetime" title={tile.title}>
                  <span class="t-label">{tile.label}</span>
                  <span class="t-value mono">{tile.value}</span>
                  <span class="t-note">{tile.note}</span>
                </div>
              {/each}
            </div>
            <p class="sub-note">One record per chart: a play count and a best score, no dates.</p>
            {#if lifetimeTotals.chartsWithUnconfirmedRows > 0}
              <p class="sub-note" title={UNCONFIRMED_HINT}>
                {lifetimeTotals.chartsWithUnconfirmedRows.toLocaleString()} of those charts also carry
                a score of a kind Encore cannot read. Their play counts stand, and only that score is
                left out.
              </p>
            {/if}
          </section>
        {/if}

        {#if stats && observed}
          <section class="card play" aria-labelledby="stats-totals">
            <h2 id="stats-totals">What Encore has watched {@render source('observed')}</h2>
            <div class="tiles">
              {#each tiles as tile (tile.label)}
                <div class="tile" title={tile.title}>
                  <span class="t-label">{tile.label}</span>
                  <span class="t-value mono">{tile.value}</span>
                  <span class="t-note">{tile.note}</span>
                </div>
              {/each}
            </div>
            {#if lifetimeTotals}
              <!-- The line that stops the two blocks being added. It sits here, between them,
                   rather than in the legend at the top, because the addition is a thing a reader
                   does with two figures in front of them. -->
              <p class="sub-note">
                Already inside the lifetime count, so adding the two would count them twice.
              </p>
            {/if}
          </section>
        {/if}

        {#if insights}
          <!-- The one place on this page where the difference between "Encore has not seen you
               play this" and "you have never played this" can be lost, so each shortfall is its
               own labelled count. They have unrelated causes: one is a chart Encore cannot
               identify, and no amount of playing fixes it. -->
          <section class="card play wide reach" aria-labelledby="stats-library">
            <h2 id="stats-library">Library played {@render source(reachKind)}</h2>
            <div class="reach-body">
              {#if reach}
                <div class="reach-bars">
                  <div class="bars">
                    {#each reach.rows as row (row.label ?? 'only')}
                      <div class="r-row">
                        {#if row.label}<span class="r-key">{row.label}</span>{/if}
                        <span class="r-track">
                          <span
                            class="r-fill"
                            class:life={row.label === 'Clone Hero'}
                            style={`width: ${reachWidth(row.count, reach.of)}`}
                          ></span>
                        </span>
                        <span class="r-count mono">{row.count.toLocaleString()}</span>
                      </div>
                    {/each}
                  </div>
                  <p class="sub-note">
                    of {reach.of.toLocaleString()} charts Encore can match a play to
                  </p>
                </div>
              {/if}
              <ul class="facts">
                {#if insights.coverage.identified === 0}
                  <!-- Nothing scanned, or nothing scanned since Encore started recording Clone
                     Hero's identity for a chart. Either way there is no ratio to state, and
                     stating one against a zero would read as "you have played none of your
                     library". -->
                  <li>
                    Nothing in your library can be matched to a play yet. Scan your library and the
                    charts you play start appearing here.
                  </li>
                {:else if lifetimeTotals && unrecorded > 0}
                  <li>
                    {unrecorded.toLocaleString()} have nothing in Clone Hero's table, which is still not
                    the same as never played.
                  </li>
                {:else if !lifetimeTotals && unplayed > 0}
                  <li>
                    {unplayed.toLocaleString()} have no play on record, which is not the same as never
                    played.
                  </li>
                {/if}
                {#if unidentified > 0}
                  <li>
                    {unidentified.toLocaleString()} of your
                    {insights.coverage.inLibrary.toLocaleString()} charts carry no Clone Hero checksum
                    yet. A rescan gives them one.
                  </li>
                {/if}
                {#if insights.coverage.playsOffLibrary > 0}
                  <li>
                    {pluralPlays(insights.coverage.playsOffLibrary)} on record are of charts your library
                    does not hold.
                  </li>
                {/if}
              </ul>
            </div>
          </section>
        {/if}

        {#if stats && chart}
          <!-- When and what, in one card. The answer to "how do I play" is the shape over time
               next to the parts and the difficulties it is made of. -->
          <section class="card play wide" aria-labelledby="stats-when">
            <h2 id="stats-when">How you play {@render source('observed')}</h2>
            <div class="when">
              <div class="when-chart">
                <!-- The axis starts at the first recorded play and not a day earlier: an empty
                     week before it would be drawing a silence that is Encore's, not the user's. -->
                <div class="chart" role="img" aria-label={chartSummary}>
                  {#each chart.blocks as block (block.start)}
                    <div
                      class="col"
                      title={`${blockRange(block.start, block.end)}: ${pluralPlays(block.plays)}`}
                    >
                      <div class="fill" style={`height: ${barHeight(block.plays)}`}></div>
                    </div>
                  {/each}
                </div>
                <!-- Both ends are dates rather than a date and the word "today": the window runs
                     to today in every ordinary case, and to a play stamped later than today in
                     the one case a wrong clock produces, where "today" would be the wrong word. -->
                <div class="axis">
                  <span class="mono">{playedOn(chart.blocks[0].start)}</span>
                  <span class="mono">{playedOn(chart.blocks.at(-1)?.end ?? null)}</span>
                </div>
                <p class="sub-note">
                  {blockLabel}{chart.blocks.at(-1)?.partial ? ', the last one still filling' : ''}.
                  {#if chart.busiest}
                    Busiest day on record: {pluralPlays(chart.busiest.plays)} on {playedOn(
                      chart.busiest.day
                    )}.
                  {/if}
                  You played on {chart.activeDays.toLocaleString()} of the
                  {chart.windowDays.toLocaleString()} days since the record started.
                </p>
              </div>

              {#if stats.byInstrument.length > 0 || stats.byDifficulty.length > 0}
                <div class="when-parts">
                  {#each [{ title: 'Instrument', rows: stats.byInstrument, colored: true }, { title: 'Difficulty', rows: stats.byDifficulty, colored: false }] as group (group.title)}
                    {#if group.rows.length > 0}
                      <div class="breakdown">
                        <h3>{group.title}</h3>
                        {#each group.rows as row (row.key)}
                          {@const hue = group.colored ? instrumentColor(row.key) : null}
                          <div class="bd-row" style={hue ? `--pip: var(${hue})` : undefined}>
                            <!-- The hover because the track is 90px and these are the game's own
                                 names, not a list this app controls: "Pro Drums (Real)" measured
                                 ellipsised there, and an ellipsised instrument is a bar nobody
                                 can name. -->
                            <span class="bd-key" title={row.key}>{row.key}</span>
                            <span class="bd-track">
                              <span
                                class="bd-fill"
                                style={`width: ${barWidth(row.plays, widest(group.rows))}`}
                              ></span>
                            </span>
                            <span class="bd-count mono">{row.plays.toLocaleString()}</span>
                          </div>
                        {/each}
                      </div>
                    {/if}
                  {/each}
                  <!-- Clone Hero writes these per play, and a play it wrote neither for is in the
                       totals above but in neither list here. Saying so beats two lists that
                       quietly disagree with the count at the top of the card. -->
                  <p class="sub-note">
                    Counted from the plays where Clone Hero recorded an instrument and a difficulty.
                  </p>
                </div>
              {/if}
            </div>
          </section>
        {/if}

        {#if insights && insights.topCharters.length > 0}
          <section class="card play" aria-labelledby="stats-charters">
            <h2 id="stats-charters">Charters you play {@render source('observed')}</h2>
            <ul class="charters">
              {#each insights.topCharters as row (row.charter)}
                <li class="ch-row">
                  <span class="name">{charterName(row)}</span>
                  <span class="bd-track">
                    <span class="bd-fill" style={`width: ${barWidth(row.plays, charterWidest)}`}
                    ></span>
                  </span>
                  <span class="plays mono">{pluralPlays(row.plays)}</span>
                  <span class="owned mono">
                    {row.played.toLocaleString()} of {row.owned.toLocaleString()} played
                  </span>
                </li>
              {/each}
            </ul>
            <!-- Counted off the catalog rather than off the plays, which is the opposite of the
                 most-played list and has the opposite consequence: a charter whose charts are
                 all deleted is not here, because "of theirs you own" would have nothing to
                 count. -->
            <p class="sub-note">
              Counted from charts you own, so a charter you no longer own is not listed.
              {#if lifetimeTotals}
                Plays are Encore's count: Clone Hero keeps no charter beside a score.
              {/if}
            </p>
          </section>
        {/if}

        {#if insights && insights.recent.length > 0}
          <section class="card play" aria-labelledby="stats-recent">
            <h2 id="stats-recent">Recently played {@render source('observed')}</h2>
            <ol class="top">
              {#each insights.recent as play (play.checksum + play.playedAt)}
                <li class="recent-row">
                  <span class="song">
                    <span class="name">{named(play.songName, 'Unnamed chart')}</span>
                    <span class="meta">{chartMeta(play)}</span>
                  </span>
                  <span class="played">
                    <span class="when-on mono">{playedOn(play.playedAt)}</span>
                    <span class="as">{playedAs(play)}</span>
                  </span>
                  <span class="numbers">
                    <span class="score mono">{count(play.score)}</span>
                    <span class="acc mono">
                      {percent(play.accuracy)}
                      {#if play.isPfc}
                        <span class="tag" title="Perfect full combo">PFC</span>
                      {:else if play.isFc}
                        <span class="tag" title="Full combo">FC</span>
                      {/if}
                    </span>
                  </span>
                </li>
              {/each}
            </ol>
          </section>
        {/if}
      </div>
    {/if}
  {/if}
</div>

<style>
  /* Cards on the window, in rows, which is the 0.5 design's page. The play history used to be
     this whole view and was one raised block over flat bands; it is the lower half now, in the
     same cards as the library above it, so a figure about what you own and a figure about what
     you play are the same kind of object and are told apart by the tag on the heading, which
     is the thing that was always meant to tell them apart. */
  .stats {
    padding: 22px 24px 26px;
    /* What every multi-column rule below asks about. Queried on the page rather than on the
       grids, which are the elements those rules size: an element cannot be sized by a query it
       feeds. Named, because the cards are containers too and an unnamed query would answer
       about whichever of the two happened to be nearest. */
    container: page / inline-size;
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 12px;
    margin-bottom: 16px;
  }
  h1 {
    font-size: var(--fs-heading);
    font-weight: 700;
    letter-spacing: var(--ls-tight);
  }
  .lede {
    font-size: var(--fs-secondary);
    color: var(--text-3);
  }
  h2 {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 0;
    font-size: var(--fs-secondary);
    font-weight: 600;
    color: var(--text-2);
    margin-bottom: 10px;
  }
  h3 {
    font-size: var(--fs-caption);
    font-weight: 600;
    color: var(--text-3);
    margin: 0 0 6px;
  }
  .mono {
    font-family: var(--font-mono);
  }
  /* A card is a container so that what is inside it can ask how wide the CARD is. The same card
     is a third of the page at one window and all of it at another, and a row of four tracks
     that fits the second leaves a name 22px in the first. */
  .card {
    background: var(--ground-3);
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
    padding: 16px;
    min-width: 0;
    container: card / inline-size;
  }
  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 10px;
    min-height: 24px;
  }
  .card-head h2 {
    margin-bottom: 0;
  }
  .unit {
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    color: var(--text-3);
  }
  select {
    max-width: 62%;
    background: var(--ground-4);
    color: var(--text-1);
    border: 1px solid var(--border-2);
    border-radius: var(--radius-sm);
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    padding: 3px 6px;
    cursor: pointer;
  }
  .status {
    font-family: var(--font-mono);
    letter-spacing: var(--ls-caps);
    color: var(--text-3);
    font-size: var(--fs-secondary);
    padding: 10px 0;
  }
  /* One line of status or explanation. Short by construction: every one of these is a sentence
     or two, so the measure is a ceiling for a wide card and not a column of prose. */
  .line {
    font-size: var(--fs-secondary);
    line-height: var(--lh-prose);
    color: var(--text-2);
    max-width: 64ch;
  }
  .line + .line {
    margin-top: 6px;
  }
  .stats > .line,
  .stats > .status,
  .stats > .sub-note {
    margin: 0 0 12px;
  }
  .sub-note {
    margin: 8px 0 0;
    max-width: 78ch;
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-3);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 12px;
  }
  .actions .sub-note {
    margin: 0;
  }
  /* The quiet button, the same one Health uses for the same weight of action. */
  .hairline {
    background: var(--ground-4);
    border: 1px solid var(--hairline);
    border-radius: var(--radius-sm);
    color: var(--text-2);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    padding: 4px 11px;
    cursor: pointer;
    transition:
      color var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease),
      background var(--t-fast) var(--ease);
  }
  .hairline:hover {
    color: var(--text-1);
    border-color: var(--border-2);
    background: var(--ground-5);
  }

  /* The legend, or the one line that stands in for it. Above every play figure, and a single
     row of text at any width the shell goes to: it wraps between its two halves, never inside
     a tag. */
  .caveat {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 8px;
    margin: 0 0 14px;
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-2);
  }
  .caveat .src {
    margin-left: 0;
  }
  .caveat span + .src {
    margin-left: 8px;
  }
  /* The source tag, which is the whole of how this page says which record a figure came from.
     Mono micro-caps, boxed so it reads as a label ON the heading rather than as more of the
     heading. nowrap on the tag and a normal wrap on the heading, so a narrow card drops the tag
     to its own line intact instead of breaking the date across two. */
  .src {
    display: inline-block;
    white-space: nowrap;
    border: 1px solid var(--border-1);
    border-radius: 4px;
    padding: 2px 5px;
    margin-left: 8px;
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    font-weight: 500;
    letter-spacing: var(--ls-caps);
    line-height: var(--lh-flat);
    color: var(--text-3);
  }
  /* The lifetime tag takes the accent, the same one the FC tag takes and for the same reason:
     it is the rarer of the two and the one a reader is scanning the page to find again. The
     observed tag stays in the hairline register, because it is the page's default and a page
     where both tags shout has no emphasis left. */
  .src.lifetime {
    color: var(--accent-text);
    border-color: var(--accent);
  }

  /* The headline. auto-fit rather than four fixed tracks: the row is four figures in every
     ordinary state and fewer in two real ones (a count that failed, a library with nothing in
     it), and three figures in four tracks is a hole. 150px is under a quarter of the narrowest
     page the shell makes, so four is four across everywhere the window can go. */
  .headline {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 12px;
    margin-bottom: 14px;
  }
  .figure {
    display: flex;
    flex-direction: column;
  }
  .f-label {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 0;
    font-size: var(--fs-caption);
    color: var(--text-3);
  }
  .f-value {
    margin: 6px 0 4px;
    font-size: var(--fs-display);
    font-weight: 500;
    line-height: var(--lh-display);
    letter-spacing: var(--ls-tight);
    color: var(--text-1);
    overflow-wrap: anywhere;
  }
  /* A state in the slot where a figure goes. Smaller and quieter than a figure on purpose, so
     "Measuring" cannot be read at a glance as a measurement. The padding makes up the height a
     display-size line would have had, and keeps the note under it level with its neighbours'. */
  .figure.pending .f-value {
    font-family: var(--font-ui);
    font-size: var(--fs-emphasis);
    letter-spacing: 0;
    color: var(--text-2);
    padding: 6px 0 5px;
  }
  .f-note {
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-2);
  }
  .empty {
    margin-bottom: 14px;
  }

  /* Genres, charters and the most played. Three across once each card can hold a name, a bar
     and a count; under that the two rankings share a row and the third card takes the one
     below it, because a ranking's bar is the first thing a narrow card loses. */
  .trio {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
    margin-bottom: 14px;
  }
  @container page (min-width: 560px) {
    .trio {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .trio .third {
      grid-column: 1 / -1;
    }
  }
  @container page (min-width: 1160px) {
    .trio {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
    .trio .third {
      grid-column: auto;
    }
    /* With no library counted the third card is the only one, and a third of a row is not
       where a page's only card goes. With no list of plays there is no third card, and the two
       rankings share the row between them. */
    .trio.solo .third {
      grid-column: 1 / -1;
    }
    .trio.duo {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  .plays-none {
    margin-bottom: 14px;
  }

  .ranking,
  .rest,
  .notes,
  .facts {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .rk-row {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 5px 0;
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
  }
  /* A row that goes somewhere. The hit area is the whole row and reaches 6px past the text on
     each side, so the hover has an edge that is not the first letter of the name. */
  button.rk-row {
    width: calc(100% + 12px);
    margin: 0 -6px;
    padding: 5px 6px;
    cursor: pointer;
    transition: background var(--t-fast) var(--ease);
  }
  button.rk-row:hover {
    background: var(--ground-4);
  }
  button.rk-row:hover .rk-name {
    color: var(--text-1);
  }
  .rk-name {
    flex: 0 0 clamp(118px, 36%, 220px);
    min-width: 0;
    color: var(--text-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rk-track {
    flex: 1 1 0;
    min-width: 0;
    height: 8px;
    border-radius: 4px;
    background: var(--ground-5);
  }
  .rk-fill {
    display: block;
    height: 100%;
    border-radius: 4px;
    background: var(--accent);
  }
  .ranking.charter .rk-fill {
    background: var(--accent-hi);
  }
  .rk-count {
    flex: none;
    min-width: 40px;
    text-align: right;
    font-size: var(--fs-caption);
    color: var(--text-1);
  }
  /* What the ranking left out, under a rule and with no bar: a count, not an entry. */
  .rest {
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px solid var(--border-1);
  }
  .rest li {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    padding: 3px 0;
    font-size: var(--fs-secondary);
    color: var(--text-3);
  }
  .rest .rk-count {
    color: var(--text-2);
  }

  /* The three column charts. Three across from the width where a card still holds eight columns
     with a five-digit count over one of them: measured at 1440, the narrowest window that gets
     three, a card is 380px and "10,480" clears the count beside it by 5px. Two and one under
     that, with the intensity chart, which has the most columns and a list of notes beside it,
     taking the full row; and one to a row at the narrowest window, where half the page is not
     enough for any of them.

     1160px is between what a 1366 window and a 1440 one leave the page, with or without a
     scrollbar in either. A threshold inside one of those ranges would lay the page out one way
     while it scrolls and another way when it does not.

     `order` moves the intensity card after the length card without moving it in the document.
     The card it trades places with never holds a control, so the tab order still runs down the
     page. */
  .charts {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
    margin-bottom: 14px;
  }
  @container page (min-width: 840px) {
    .charts {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .charts .intensity {
      grid-column: 1 / -1;
      order: 1;
    }
  }
  @container page (min-width: 1160px) {
    .charts {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
    .charts .intensity {
      grid-column: auto;
      order: 0;
    }
  }
  /* Plain boxes rather than an SVG: the bars have to follow the card's width, which flex does
     for free and a viewBox does by stretching the bars' own geometry. A column is capped so a
     wide card draws the same chart with room beside it, not the same chart with bars turned
     into slabs. */
  .cols {
    display: flex;
    align-items: stretch;
    gap: 8px;
    list-style: none;
    margin: 0;
    padding: 0;
    min-width: 0;
  }
  .c-col {
    flex: 1 1 0;
    min-width: 0;
    max-width: 64px;
  }
  .c-body {
    display: flex;
    flex-direction: column;
    width: 100%;
    padding: 0;
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    color: inherit;
    font: inherit;
  }
  button.c-body {
    cursor: pointer;
  }
  /* The plot is a fixed height and the bar is a share of what is left once the count above it
     has its line, so the tallest bar and its count together are exactly the plot. */
  .c-plot {
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    align-items: center;
    height: 120px;
  }
  .c-count {
    margin-bottom: 6px;
    font-size: var(--fs-caption);
    line-height: var(--lh-flat);
    color: var(--text-3);
    white-space: nowrap;
  }
  .c-bar {
    flex: none;
    width: 100%;
    min-height: 2px;
    border-radius: 4px 4px 0 0;
    background: var(--accent);
    transition: filter var(--t-fast) var(--ease);
  }
  .c-bar.none {
    min-height: 0;
  }
  /* --pip is the instrument's own colour, set on the chart by the part it is drawing: the same
     handle DiffPips sets, pointing at the same steps in tokens.css, so this chart and the
     difficulty chips agree about what a guitar looks like. */
  .cols.inst .c-bar {
    background: var(--pip, var(--accent));
  }
  /* The length chart takes the accent's second step, not a hue of its own. The design drew it
     in teal, and teal in this app is the vocals part: a hue names a part and nothing else. */
  .cols.soft .c-bar {
    background: var(--accent-hi);
  }
  .c-label {
    display: flex;
    justify-content: center;
    margin-top: 6px;
    font-size: var(--fs-caption);
    line-height: var(--lh-flat);
    color: var(--text-3);
    white-space: nowrap;
  }
  button.c-body:hover .c-bar {
    filter: brightness(1.18);
  }
  button.c-body:hover .c-count,
  button.c-body:hover .c-label {
    color: var(--text-1);
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  /* The chart and what the chart leaves out, side by side while the card has room for both and
     one under the other when it does not. The notes are part of the chart: the charts a part
     has with no rating are counted here because they are in no bar. */
  .int-body {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 12px 28px;
  }
  /* 568px is eight columns at their cap and the gaps between them. The chart asks for that and
     gives it up before the notes do, so in a wide card the notes sit beside a chart at full
     size and in a narrow one the chart takes the row and the notes go under it. */
  .int-body .cols {
    flex: 0 1 568px;
  }
  .notes {
    flex: 1 1 200px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-3);
  }
  .notes .unrated {
    color: var(--text-2);
  }
  /* An empty dashed box where a bar's colour would be: the key for the charts that have no
     bar. */
  .swatch {
    display: inline-block;
    width: 8px;
    height: 8px;
    margin-right: 5px;
    border: 1px dashed var(--text-3);
    border-radius: 2px;
  }

  /* The play history. Cards that take half the page while half the page is 400px, and all of
     it under that. flex rather than a grid so a card with no neighbour grows to fill its row:
     which of these exist depends on which records answered, and a grid would leave a hole
     where the missing one was. */
  .plays-grid {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
  }
  .plays-grid > .card {
    flex: 1 1 400px;
  }
  .plays-grid > .card.wide {
    flex-basis: 100%;
  }

  /* Figures inside a play card are flat, a rule down the left and nothing else. They sit on a
     card already, and a box on a card for each of five numbers is a card of boxes. */
  .tiles {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    gap: 14px 16px;
  }
  .tile {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    padding-left: 10px;
    border-left: 2px solid var(--border-2);
  }
  /* A second, quieter signal on the figures themselves, for a tile read without its heading in
     view: the lifetime figures take the accent the ALL TIME tag takes. */
  .tile.lifetime {
    border-left-color: var(--accent);
  }
  .t-label {
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    letter-spacing: var(--ls-caps);
    color: var(--text-3);
  }
  .t-value {
    font-size: var(--fs-heading);
    line-height: var(--lh-display);
    letter-spacing: var(--ls-tight);
    color: var(--text-1);
    overflow-wrap: anywhere;
  }
  .t-note {
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-3);
  }

  .bars {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .r-row {
    display: grid;
    grid-template-columns: minmax(0, 74px) minmax(0, 1fr) minmax(0, 56px);
    gap: 8px;
    align-items: center;
  }
  /* One record on the page means no row label, and the track takes the space back rather than
     leaving a 74px hole where a name is not. */
  .r-row:not(:has(.r-key)) {
    grid-template-columns: minmax(0, 1fr) minmax(0, 56px);
  }
  .r-key {
    font-size: var(--fs-caption);
    color: var(--text-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .r-track {
    display: block;
    height: 10px;
    border-radius: 5px;
    background: var(--ground-0);
    border: 1px solid var(--border-1);
    overflow: hidden;
  }
  .r-fill {
    display: block;
    height: 100%;
    background: var(--accent-hi);
  }
  /* The lifetime bar takes the accent the ALL TIME tag takes, so the two rows are told apart by
     the same colour that tells the two records apart everywhere else on the page. */
  .r-fill.life {
    background: var(--accent);
  }
  .r-count {
    font-size: var(--fs-caption);
    color: var(--text-2);
    text-align: right;
  }
  /* The bars beside what the bars leave out once the card can hold both, and over it until
     then. */
  .reach-body {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px 32px;
  }
  @container card (min-width: 820px) {
    .reach-body:has(.reach-bars) {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    }
  }
  .reach-bars {
    min-width: 0;
  }
  /* Each shortfall as its own line beside the bars: a count and what it is a count of. */
  .facts {
    display: flex;
    flex-direction: column;
    gap: 5px;
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-2);
  }
  .facts:empty {
    display: none;
  }

  /* The history beside what it is made of once the card can hold both, and over it until then. */
  .when {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 16px 32px;
  }
  @container card (min-width: 820px) {
    .when {
      grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
    }
  }
  .when-chart,
  .when-parts {
    min-width: 0;
  }
  /* The activity chart. Plain boxes for the reason the column charts are. */
  .chart {
    display: flex;
    align-items: flex-end;
    gap: 2px;
    height: 110px;
    padding-bottom: 1px;
    border-bottom: 1px solid var(--border-1);
  }
  .col {
    flex: 1 1 0;
    min-width: 2px;
    height: 100%;
    display: flex;
    align-items: flex-end;
  }
  .fill {
    width: 100%;
    background: var(--accent);
    border-radius: 2px 2px 0 0;
    transition: background var(--t-fast) var(--ease);
  }
  .col:hover .fill {
    background: var(--accent-hi);
  }
  .axis {
    display: flex;
    justify-content: space-between;
    padding-top: 5px;
    font-size: var(--fs-caption);
    letter-spacing: var(--ls-caps);
    color: var(--text-3);
  }
  .breakdown {
    min-width: 0;
  }
  .breakdown + .breakdown {
    margin-top: 14px;
  }
  .bd-row {
    display: grid;
    grid-template-columns: minmax(0, 90px) minmax(0, 1fr) minmax(0, 56px);
    gap: 10px;
    align-items: center;
    padding: 4px 0;
  }
  .bd-key {
    font-size: var(--fs-secondary);
    color: var(--text-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .bd-track {
    display: block;
    height: 8px;
    border-radius: 4px;
    background: var(--ground-5);
    overflow: hidden;
  }
  /* --pip is the instrument's own colour, set inline by the row that has one. The fallback is
     the accent, which is what every other bar in the play history is and what a row whose key
     names no instrument this app knows gets. */
  .bd-fill {
    display: block;
    height: 100%;
    background: var(--pip, var(--accent));
    border-radius: 4px;
  }
  .bd-count {
    font-size: var(--fs-caption);
    color: var(--text-2);
    text-align: right;
  }

  .top {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  /* Rank, the song, and its two numbers stacked at the end. The numbers used to be two tracks
     side by side, which a card a third of the page wide cannot afford: stacked, the title keeps
     the width and neither number is dropped. */
  .top-row {
    display: grid;
    grid-template-columns: 20px minmax(0, 1fr) auto;
    gap: 10px;
    align-items: center;
    padding: 6px 0;
    border-bottom: 1px solid var(--border-1);
  }
  .recent-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    gap: 14px;
    align-items: center;
    padding: 6px 0;
    border-bottom: 1px solid var(--border-1);
  }
  .top > li:last-child {
    border-bottom: 0;
  }
  /* What the list is, and the control that shows the rest of it, on one line under it. */
  .most-foot {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    margin-top: 10px;
  }
  .most-foot .sub-note {
    margin: 0;
  }
  .most-foot .hairline {
    flex: none;
  }
  .rank {
    font-size: var(--fs-caption);
    color: var(--text-3);
    text-align: right;
  }
  .song {
    display: flex;
    flex-direction: column;
    min-width: 0;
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
  .meta {
    font-size: var(--fs-secondary);
    line-height: var(--lh-tight);
    color: var(--text-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .played,
  .numbers {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    min-width: 0;
  }
  .when-on,
  .as {
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-3);
    white-space: nowrap;
  }
  .plays,
  .score,
  .acc,
  .owned {
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-3);
    white-space: nowrap;
  }
  .numbers .plays,
  .recent-row .score {
    color: var(--text-2);
  }
  .acc {
    display: flex;
    align-items: center;
    gap: 5px;
  }
  /* A full combo is the one thing in a play row worth a colour: it is rare, and it is the
     difference between two plays with the same score. */
  .tag {
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    letter-spacing: var(--ls-caps);
    line-height: var(--lh-flat);
    color: var(--accent-text);
    border: 1px solid var(--accent);
    border-radius: 4px;
    padding: 2px 4px;
  }

  .charters {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  /* The two counts are fixed tracks, not `auto`. Each row is its own grid, so a track sized by
     its content is a different width on a row reading "9 plays" than on one reading "31 plays",
     and the meters beside them start in a different place on every line. */
  .ch-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 120px) 68px 126px;
    gap: 12px;
    align-items: center;
    padding: 5px 0;
    border-bottom: 1px solid var(--border-1);
  }
  .charters > li:last-child {
    border-bottom: 0;
  }
  /* Below this the four columns leave the name nothing: in a card half the page wide the name
     box measured 22px, which is a row of ellipses where the charter's name should be. The meter
     is what goes, because it is the only one of the four whose job the number beside it already
     does. Asked of the card and not the page, since it is the card that is narrow. */
  @container card (max-width: 560px) {
    .ch-row {
      grid-template-columns: minmax(0, 1fr) 68px 126px;
    }
    .ch-row .bd-track {
      display: none;
    }
  }
  .ch-row .name {
    font-weight: 500;
  }
  .ch-row .plays,
  .owned {
    text-align: right;
  }
</style>
