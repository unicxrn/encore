<script lang="ts" module>
  import { writable } from 'svelte/store'

  /**
   * Whether the list leaves out the charts already installed.
   *
   * Module-scoped for the reason `browseSearch` is: this view is remounted by every navigation,
   * and a toggle held per instance would come back off every time the user looked at a chart and
   * came back. It is not in the search store because it narrows nothing that was asked of Chorus:
   * the answer is the same either way, and what changes is which of its rows are drawn.
   *
   * Not persisted either. It is the answer to "what is left for me here", which is a question
   * about this visit, and a filter that silently outlives the session is a list that looks wrong
   * the next time it is opened.
   *
   * Exported for the same reason `browseSearch` is reachable from outside: a singleton one test
   * leaves set is the next test's first paint, so the suite has to be able to put it back.
   */
  export const hideOwned = writable(false)
</script>

<script lang="ts">
  import { tick } from 'svelte'
  import { get } from 'svelte/store'
  import { SvelteSet } from 'svelte/reactivity'
  import { browseSearch } from '../stores/search'
  import { globalQuery } from '../stores/global-search'
  import { settings } from '../stores/settings'
  import {
    INSTRUMENTS,
    DIFFICULTIES,
    SORT_OPTIONS,
    albumArtUrl,
    type ChartData,
    type FilterOption
  } from '../api/enchor'
  import {
    ADVANCED_FLAGS,
    ADVANCED_RANGES,
    ADVANCED_SINGLES,
    ADVANCED_TEXT_FIELDS,
    INTENSITY_CEILINGS,
    INTENSITY_FLOORS,
    advancedBody,
    type AdvancedQuery,
    type AdvancedTextField,
    type IntensityBound,
    type RangeSpec,
    type TextFilter
  } from '../api/advanced'
  import { msToTime, stripRichText } from '../../../../shared/format'
  import { instrumentColorVar } from '../matrix'
  import { issueSummary, issueTitle } from '../issue-summary'
  import { encore } from '../stores/bridge'
  import { surprise } from '../stores/surprise'
  import AdvancedSearch from './AdvancedSearch.svelte'
  import DiffPips from './DiffPips.svelte'
  import Icon from './Icon.svelte'
  import type { ChartTarget } from './Home.svelte'

  /**
   * A row hands its chart to the chart panel beside the list, and the list stays where it is.
   *
   * Explore is where 95,000 charts are scanned, and the panel is what answers the question that
   * scanning asks: the instruments, the health mark, the statistics and the highway all say
   * whether this is the version to take. A page swap per row is the wrong weight for a question
   * asked that often, and it costs the filters, the sort and the scroll position every time.
   *
   * There is deliberately nothing here that opens the chart page. The route to it is one control
   * in the panel, beside the chart it would open; the caller is what decides where a chart goes
   * when the window is too narrow for the panel to be drawn at all.
   *
   * `openChartId` is the other direction: which chart the panel is showing, so the row it came
   * from can say so. Null whenever the panel is shut, which is the resting state. The caller owns
   * it because the caller owns the panel; a copy kept here would go on marking a row after the
   * panel had been closed from its own control.
   */
  let {
    onSelectChart,
    openChartId = null
  }: {
    onSelectChart: (target: ChartTarget) => void
    openChartId?: number | null
  } = $props()

  // Shared module-scoped store: this view is remounted by every navigation and
  // by opening a chart Detail, and a per-instance store would re-query the API
  // (and drop the pages already loaded) each time.
  const search = browseSearch
  const { results, groups, found, loading, error, searched, expanded, mode, selected } = search
  const { advancedCount, advancedOpen, hasMore, atAutoCap, presented } = search
  const { advancedDropped, advancedDraftCount } = search
  // The applied query, not the draft: a filter drawn in the header has to be one the rows came
  // back for. `advancedDraft` is what the panel is holding, which may never have been asked.
  const { advanced, sort: sortKey, filters } = search
  // Read from the store on every paint rather than copied once on mount. Explore is remounted
  // by every navigation and the store is what survives that, so a copy held here was a second
  // record of one choice, and the segments are drawn from the first.
  const instrument = $derived($filters.instrument)
  const difficulty = $derived($filters.difficulty)

  // Which songId groups show their alternate versions also lives in the shared
  // store; see its comment. It used to be a per-instance SvelteSet, which
  // collapsed every open group on the way back from a chart Detail.

  let tableEl = $state<HTMLDivElement | null>(null)
  let sentinelEl = $state<HTMLButtonElement | null>(null)

  /** How far past the edge of the scrolling box the end of the list still counts as reached. */
  const LOOKAHEAD_PX = 400

  /**
   * The box the results scroll in, found rather than assumed.
   *
   * `.table` is that box today, measured in the desktop app: 609px of box around 1219px of rows
   * at 1280x800. The observer's root, the restore below and the scroll listener all have to name
   * the same element, and a layout change that moved the overflow to an ancestor would leave all
   * three pointing at one that clips nothing. That fails quietly rather than visibly, so the
   * element is looked up instead of written down. `tableEl` is the fallback for a document with
   * no scrolling ancestor at all, which is every jsdom test: they apply no CSS.
   */
  function scrollBox(): HTMLElement | null {
    for (let node: HTMLElement | null = tableEl; node; node = node.parentElement) {
      const { overflowY } = getComputedStyle(node)
      if (overflowY === 'auto' || overflowY === 'scroll') return node
    }
    return tableEl
  }

  /**
   * The offset the restore below wrote, until a scroll event accounts for it.
   *
   * Setting `scrollTop` makes the browser fire a scroll event of its own, and treating that one
   * as the user's would arm auto-append at exactly the offset they left. On a list they had
   * scrolled to the bottom, that is one unasked-for request on every trip back from a chart
   * Detail, spent fetching a page nobody looked for. A scroll to any other offset is theirs.
   */
  let restoredTo: number | null = null
  /**
   * Whether reaching the bottom may fetch.
   *
   * True from the first paint, and false only while a restored offset is still unaccounted for:
   * the thing it guards against is the restore fetching a page nobody asked for, and a list with
   * an offset to restore is by definition long enough to scroll, so a scroll event is a signal
   * that exists there.
   *
   * It used to start false on every mount and wait for a scroll event, which is the defect this
   * replaces. Measured in the desktop app: at 1920x1080 the first 25 charts are 889px of grid in
   * a box 889px tall, and at 2560x1440 1249px in a box 1249px tall. Nothing overflows, so nothing
   * can be scrolled, so no scroll event is ever fired and Explore stopped at one page with the
   * end of the list already on screen. At 1280x800 the same page is 1219px in a 609px box and
   * auto-append worked, which is how this shipped.
   */
  let armed = $state(search.savedScroll() <= 0)
  /** Whether the sentinel is on screen, as the observer last saw it. */
  let atBottom = $state(false)

  // Put the list back where the user left it. Runs once, when bind:this fills
  // tableEl on mount; the rows are already in the DOM by then because the
  // results live in the shared store, so there is nothing to wait for.
  //
  // Not covered by any test: jsdom performs no layout, so scrollTop there is always 0 and a test
  // could only assert that this line ran. Measured in the desktop app instead: a list scrolled to
  // 900px, a chart Detail opened from it and left again, comes back at 900px.
  $effect(() => {
    const box = scrollBox()
    if (!box) return
    const saved = search.savedScroll()
    if (saved <= 0) return
    restoredTo = saved
    box.scrollTop = saved
  })

  // The scroll listener goes on whichever element turns out to scroll, for the reason
  // `scrollBox` exists. In the markup it could only name `.table`.
  $effect(() => {
    const box = scrollBox()
    if (!box) return undefined
    const onScroll = (): void => onTableScroll(box.scrollTop)
    box.addEventListener('scroll', onScroll, { passive: true })
    return () => box.removeEventListener('scroll', onScroll)
  })

  function onTableScroll(top: number): void {
    if (restoredTo !== null && top === restoredTo) restoredTo = null
    else armed = true
    search.saveScroll(top)
  }

  /**
   * Watch the button at the end of the list and record whether it is in view.
   *
   * The decision is not taken here, because the callback is not where the guards are; the effect
   * below takes it. `rootMargin` starts the next page a screenful early, so the rows arrive
   * before the user reaches the end rather than after they have stared at the bottom of the list.
   *
   * Held in `observer` so `fillToTheEnd` can ask it again. Not covered by any test as written:
   * jsdom ships no IntersectionObserver and computes no layout, so the tests stub the observer
   * and drive it by hand. What the real one does with this root and this margin was measured in
   * the desktop app: with the first page not filling the box it reports the sentinel visible on
   * the first paint, and reports it gone once an appended page has pushed it past the margin.
   */
  let observer: IntersectionObserver | null = null

  $effect(() => {
    const el = sentinelEl
    if (!el || !tableEl || typeof IntersectionObserver === 'undefined') return undefined
    const watching = new IntersectionObserver(
      (entries) => {
        atBottom = entries.some((entry) => entry.isIntersecting)
      },
      { root: scrollBox(), rootMargin: `${LOOKAHEAD_PX}px 0px` }
    )
    watching.observe(el)
    observer = watching
    return () => {
      watching.disconnect()
      if (observer === watching) observer = null
    }
  })

  /**
   * Load the next page when the end of the list is in view.
   *
   * Every guard here is about spending requests the user did not ask for. `armed` keeps a restored
   * scroll position from fetching; `$loading` keeps one request in flight at a time (the store
   * checks it again, so a scroll that crosses the sentinel twice in a turn still costs one);
   * `$error` stops a failed page being asked for over and over, which is how a rate-limited client
   * stays rate-limited, and leaves the error card's Retry as the way back; `$atAutoCap` is where
   * appending stops and the button takes over.
   */
  $effect(() => {
    if (!armed || !atBottom || $loading || $error || !$hasMore || $atAutoCap) return
    void fillToTheEnd()
  })

  /**
   * One page, then ask the observer where the sentinel is now.
   *
   * The decision is consumed rather than left standing. Left standing it would fire again the
   * instant `$loading` went back to false, which is before the observer has had a chance to say
   * the sentinel moved, and a scroll to the end of a catalog this size would then run pages
   * off as fast as the network answered.
   *
   * That alone stops too early. An observer only speaks when the sentinel crosses the edge of its
   * root, and a page that lands with the end of the list still on screen crosses nothing, so the
   * consumed decision would never be retaken and the list would sit one page long with its end in
   * view. Observing a target again delivers its current state, which is what re-observing here is
   * for: it keeps filling until the sentinel is genuinely past the margin, which is also the point
   * at which there is something to scroll. Every guard above still applies to each page, and the
   * cap still stops it at 500.
   */
  async function fillToTheEnd(): Promise<void> {
    atBottom = false
    await search.loadMore()
    // After the rows are in the DOM: the observer answers from layout, and the page that just
    // landed is what moves the sentinel.
    await tick()
    const el = sentinelEl
    if (!el || !observer) return
    observer.unobserve(el)
    observer.observe(el)
  }

  // chartIds whose name+artist+charter match a local catalog row. A metadata
  // match means "this song by this charter is in your library", not
  // necessarily this exact chart version.
  //
  // Raw names, never stripped: both sides of the comparison are what the chart says, and
  // stripping one side would make an owned chart look missing.
  const inLibraryIds = new SvelteSet<number>()
  let metaGeneration = 0

  $effect(() => {
    const snapshot = $results
    const gen = ++metaGeneration
    if (!snapshot.length) {
      inLibraryIds.clear()
      return
    }
    const keys = snapshot.map((c) => ({ name: c.name, artist: c.artist, charter: c.charter }))
    // The IPC boundary caps batches at 250 keys; loadMore can grow results past
    // that, so chunk and reassemble in order.
    const chunks: Promise<boolean[]>[] = []
    for (let i = 0; i < keys.length; i += 250) {
      chunks.push(encore().existsByMeta(keys.slice(i, i + 250)))
    }
    Promise.all(chunks)
      .then((parts) => parts.flat())
      .then((flags) => {
        // Results changed while the call was in flight: discard the stale response.
        if (gen !== metaGeneration) return
        inLibraryIds.clear()
        flags.forEach((hit, i) => {
          if (hit) inLibraryIds.add(snapshot[i].chartId)
        })
      })
      .catch(() => {
        // Non-fatal: badges are a best-effort enhancement.
      })
  })

  // The global top-bar search drives the query: this runs once on mount (empty
  // query = wildcard browse-all) and again whenever the global query changes.
  // setQuery ignores a query it already answered, which is what makes the
  // on-mount run a no-op, including for the expansion and scroll state the
  // store discards only when a new result set actually replaces the rows.
  $effect(() => {
    search.setQuery($globalQuery)
  })

  const named = (opt: FilterOption): opt is FilterOption & { value: string } => opt.value !== null

  /**
   * The instruments drawn as segments, and the six kept in a list at the end of them.
   *
   * The endpoint takes ten (`INSTRUMENTS`, measured), and ten segments do not fit a row that
   * also has to hold difficulty, the filters, the order and the layout. These four are the band
   * Clone Hero is played in and the four a row draws a chip for; the others are a second guitar
   * part and the six-fret controller's versions of the same parts, asked for far less often and
   * kept one press away under More, in the same group and writing the same filter.
   *
   * There is no Vocals segment, which the approved drawing has. The endpoint has no such
   * instrument: sending it answers 400 and names these ten back (measured 2026-09-15), so a
   * segment for it would be a filter that can only fail. A chart's vocals are drawn on its row,
   * from the lyric flag, and "has vocals" is askable under Filter, in the advanced search.
   */
  const SEGMENT_KEYS: readonly string[] = ['guitar', 'bass', 'drums', 'keys']
  const SEGMENT_INSTRUMENTS = INSTRUMENTS.filter(named).filter((opt) =>
    SEGMENT_KEYS.includes(opt.value)
  )
  const MORE_INSTRUMENTS = INSTRUMENTS.filter(named).filter(
    (opt) => !SEGMENT_KEYS.includes(opt.value)
  )
  const ANY_INSTRUMENT = INSTRUMENTS.find((opt) => opt.value === null)?.label ?? 'Any instrument'
  const ANY_DIFFICULTY = DIFFICULTIES.find((opt) => opt.value === null)?.label ?? 'Any difficulty'

  /** Whether the chosen instrument is one of the six under More, so that control is the lit one. */
  const moreChosen = $derived(MORE_INSTRUMENTS.some((opt) => opt.value === instrument))

  /**
   * The chosen segment is lit in its instrument's own colour, the one its chip on a row is
   * drawn in. `--pip` is the handle `DiffPips` uses for the same thing: one element pointing at
   * one of the instrument colours, which stay in tokens.css.
   */
  function litStyle(value: string): string | undefined {
    const colorVar = instrumentColorVar(value)
    return colorVar ? `--pip: var(${colorVar})` : undefined
  }

  /**
   * Pressing the segment that is already lit asks nothing.
   *
   * A select only fires when its value changes, which is what this control used to be. A button
   * fires on every press, and each press that reached the store was one of the 50 requests a
   * minute the API allows, spent on the rows already on screen.
   */
  function chooseInstrument(next: string | null): void {
    if (next === instrument) return
    search.setFilters(next, difficulty)
  }

  function chooseDifficulty(next: string | null): void {
    if (next === difficulty) return
    search.setFilters(instrument, next)
  }

  /** What to call the chosen instrument out loud, so the band can say what it is a band of. */
  const instrumentLabel = $derived(
    INSTRUMENTS.find((opt) => opt.value === instrument)?.label ?? 'the chosen instrument'
  )

  /**
   * The difficulties as a scale, easy on the left.
   *
   * One at a time, because that is what the endpoint takes. It names its whole enum back in the
   * 400 it answers a bad value with: `'expert' | 'hard' | 'medium' | 'easy'`, and an array of
   * two comes back as `received: array` from the same check (measured against the live service
   * on 2026-09-16). So this is a segmented control with one segment lit and not a set of
   * toggles, and Any is a segment of its own rather than a second press on the lit one.
   *
   * Reversed out of `DIFFICULTIES` rather than written out again, so the list stays in one
   * place. That list starts at expert because a select puts the most-asked-for option first; a
   * row of segments is read left to right as a scale, and a scale runs upwards.
   *
   * The letter is what the segment draws when the view is at its narrowest, the same four
   * letters the chart panel's own difficulty control uses. The name stays on the control.
   */
  const DIFFICULTY_LETTERS: Record<string, string> = {
    easy: 'E',
    medium: 'M',
    hard: 'H',
    expert: 'X'
  }
  const DIFFICULTY_SEGMENTS = DIFFICULTIES.filter(named).reverse()

  /**
   * A field with an editor small enough to hang off the filter row.
   *
   * Every one names a field the advanced panel already holds, by the key the panel holds it
   * under, and is written through `setAdvancedField`, which sets the applied query and the
   * panel's draft in one act. An editor here is therefore a second way into one filter and
   * never a second filter.
   *
   * Text fields and ranges only. A text editor is one box, and deliberately carries no Exact or
   * Exclude: those change what the word means rather than what it is, and the panel is where a
   * modifier belongs. The feature flags, the two hashes and the date have no editor here at
   * all: a flag has nothing to edit, and the other three are the panel's.
   */
  type Editor =
    | { kind: 'text'; id: string; label: string; field: AdvancedTextField }
    | { kind: 'range'; id: string; label: string; range: RangeSpec }

  /**
   * `year` is a text field as well as a range, because the endpoint takes both (see
   * `ADVANCED_TEXT_FIELDS`). The range is the one people mean by Year, so it keeps the name and
   * the text field is told apart from it: two filters called Year in one row are two controls a
   * screen reader cannot point at.
   */
  const TEXT_EDITORS = ADVANCED_TEXT_FIELDS.map((field): Extract<Editor, { kind: 'text' }> => ({
    kind: 'text',
    id: field.key === 'year' ? 'year-text' : field.key,
    label: field.key === 'year' ? 'Year text' : field.label,
    field: field.key
  }))
  const RANGE_EDITORS = ADVANCED_RANGES.map((range): Extract<Editor, { kind: 'range' }> => ({
    kind: 'range',
    id: range.label.toLowerCase().replace(/ /g, '-'),
    label: range.label,
    range
  }))

  /**
   * What the Filter button offers by name, in the order people reach for them.
   *
   * The five the header used to draw as a row of chips reading "Any", and intensity, which had
   * a pair of selects of its own. Everything else the endpoint takes is under the last entry of
   * the same menu, which opens the whole form: exact and exclude matching, the two notes per
   * second ranges, the eleven chart features, the two hashes and the date.
   *
   * Read out of the two lists above by id rather than declared again, so a label or a unit is
   * written down once and this is only an order.
   */
  const QUICK_IDS: readonly string[] = ['genre', 'year', 'length', 'intensity', 'charter', 'album']
  const QUICK = QUICK_IDS.flatMap((id) =>
    [...TEXT_EDITORS, ...RANGE_EDITORS].filter((editor) => editor.id === id)
  )

  const isIntensity = (editor: Editor): boolean =>
    editor.kind === 'range' && editor.range.min === 'minIntensity'

  /** The decades the Year editor offers, ending at the one we are in. */
  const DECADES = (() => {
    const newest = Math.floor(new Date().getFullYear() / 10) * 10
    const decades: number[] = []
    for (let start = 1950; start <= newest; start += 10) decades.push(start)
    return decades.reverse()
  })()

  /**
   * A range as a filter reads it, or nothing when neither end is bounded.
   *
   * The unit is the panel's own, read off `ADVANCED_RANGES` rather than written here. Length is
   * MINUTES: the last time that was restated it was restated as seconds, a 60x conversion was
   * built on it, and a 3 to 6 minute search answered with charts 3 to 6 hours long. Nothing here
   * converts anything.
   *
   * A year range that is exactly one decade is named as that decade, which is the only decade
   * this API can answer for: there is no decade field, only `minYear` and `maxYear`.
   *
   * Nothing is clamped and no end is assumed. A floor of 7 with no ceiling reads "7 and up",
   * because ratings run past the top of the scale Clone Hero draws.
   */
  function rangeText(range: RangeSpec, lo: number | undefined, hi: number | undefined): string {
    if (lo === undefined && hi === undefined) return ''
    const tail = range.unit ? ` ${range.unit}` : ''
    if (lo !== undefined && hi !== undefined) {
      if (range.min === 'minYear' && lo % 10 === 0 && hi === lo + 9) return `${lo}s`
      return lo === hi ? `${lo}${tail}` : `${lo} to ${hi}${tail}`
    }
    if (lo !== undefined) return `${lo}${tail} and up`
    return `up to ${hi}${tail}`
  }

  /** One filter that is narrowing the answer right now, as the row draws it. */
  interface Applied {
    /** What the list keys on and what an open editor is anchored to. */
    key: string
    /** What the filter is called out loud: the name on its remove control. */
    name: string
    /** The chip itself out loud: the field and what it is held to, as one phrase. */
    reads: string
    /** The quiet half of the chip, which is the field. */
    label: string
    /** The half that is read: what the field is being held to. */
    value: string
    /** The whole claim as a sentence, for the tooltip, with the modifiers the chip leaves out. */
    says: string
    /** The editor a press opens, or null where only the panel can edit the field. */
    editor: Editor | null
    /** Takes this filter, and only this one, out of a query. */
    clear: (query: AdvancedQuery) => void
  }

  /**
   * The filters in force, read off the request and not off the form.
   *
   * `advancedBody` is what goes on the wire, so a chip exists exactly when the endpoint is told
   * about the field: a blank box, a half-typed `1e` and an Exact tick beside an empty value are
   * in the form and not in the request, and none of them draws anything. An unset filter draws
   * nothing at all, which is the point of this row. It used to carry five chips reading "Any".
   *
   * Nothing is stored here. Each chip is derived from the applied query on every change of it,
   * so the row cannot hold a filter the panel does not, and whatever applies one (an editor
   * here, the panel's Search, a tag on a chart page) draws the same chip.
   *
   * An excluded text field is named as an exclusion, because Exclude inverts what the value
   * means and a chip reading "Rock" over a search that is refusing Rock would be the one lie
   * this row can tell. Exact does not change what the word is, so it is in the tooltip and not
   * on the chip.
   */
  const appliedFilters = $derived.by((): Applied[] => {
    const body = advancedBody($advanced)
    const out: Applied[] = []
    for (const editor of TEXT_EDITORS) {
      const sent = body[editor.field] as TextFilter | undefined
      if (sent === undefined) continue
      const verb = sent.exclude
        ? sent.exact
          ? 'is not exactly'
          : 'does not contain'
        : sent.exact
          ? 'is exactly'
          : 'contains'
      // Worked out once, so what the chip draws and what it is called cannot come apart.
      const value = sent.exclude ? `not ${sent.value}` : sent.value
      out.push({
        key: `text:${editor.field}`,
        name: editor.label,
        reads: `${editor.label}: ${value}`,
        label: editor.label,
        value,
        says: `${editor.label} ${verb} "${sent.value}"`,
        editor,
        clear: (query) => {
          query.text[editor.field] = { value: '', exact: false, exclude: false }
        }
      })
    }
    for (const editor of RANGE_EDITORS) {
      const { range } = editor
      const text = rangeText(
        range,
        body[range.min] as number | undefined,
        body[range.max] as number | undefined
      )
      if (!text) continue
      out.push({
        key: `range:${range.min}`,
        name: editor.label,
        reads: `${editor.label}: ${text}`,
        label: editor.label,
        value: text,
        says: isIntensity(editor)
          ? `Intensity ${text}, rated for ${instrumentLabel}`
          : `${editor.label} ${text}`,
        editor,
        clear: (query) => {
          query.numbers[range.min] = ''
          query.numbers[range.max] = ''
        }
      })
    }
    for (const flag of ADVANCED_FLAGS) {
      if (body[flag.key] !== true) continue
      // "Has issues" is already a sentence; the rest are the thing the chart has to have.
      const thing = flag.label.replace(/^Has /, '')
      const value = thing.charAt(0).toLowerCase() + thing.slice(1)
      out.push({
        key: `flag:${flag.key}`,
        name: flag.label,
        reads: `Has ${value}`,
        label: 'Has',
        value,
        says: `Only charts that have ${value}`,
        editor: null,
        clear: (query) => {
          query.flags[flag.key] = false
        }
      })
    }
    for (const single of ADVANCED_SINGLES) {
      const sent = body[single.key] as string | undefined
      if (sent === undefined) continue
      out.push({
        key: `single:${single.key}`,
        name: single.label,
        reads: `${single.label}: ${sent}`,
        label: single.label,
        value: sent,
        says: `${single.label} ${sent}`,
        editor: null,
        clear: (query) => {
          query.singles[single.key] = ''
        }
      })
    }
    return out
  })

  /** What the Filter menu shows beside a field that is already set, so the list is also a summary. */
  function appliedValue(editor: Editor): string {
    const key = editor.kind === 'text' ? `text:${editor.field}` : `range:${editor.range.min}`
    return appliedFilters.find((chip) => chip.key === key)?.value ?? ''
  }

  /** The anchor the Filter button's own menu and editors hang off; a chip's is its key. */
  const FILTER_ANCHOR = 'filter'

  /** Whether the Filter menu is open. One floating thing at a time, and none is the resting state. */
  let menuOpen = $state(false)
  /** The editor that is open and the control it hangs off, or null. */
  let editing = $state<{ editor: Editor; anchor: string } | null>(null)
  let pendingText = $state('')
  let pendingLow = $state('')
  let pendingHigh = $state('')

  function closeFloating(): void {
    menuOpen = false
    editing = null
  }

  /** The filter row, and the Filter button in it, for handing the keyboard back. */
  let filtersEl = $state<HTMLDivElement | null>(null)
  let filterButtonEl = $state<HTMLButtonElement | null>(null)

  /**
   * Shut the open menu or editor from inside it, and give the keyboard back to what opened it.
   *
   * Opening one moves focus into it (see `floating`), so shutting it destroys the element that
   * has focus, and focus then falls back to the document: a keyboard user who pressed Escape,
   * or Apply, would be at the top of the window with the filter row to find again. The control
   * that opened it is where they were. A chip that the edit just took away is not there to go
   * back to, so the Filter button stands in for it.
   *
   * Not used for a press somewhere else on the page. That press has already said where the
   * user is going, and pulling focus back here would be taking it off them.
   */
  function shut(): void {
    const opener = filtersEl?.querySelector<HTMLElement>(
      '.anchor.open .fchip-body, .anchor.open > .ghost'
    )
    closeFloating()
    void tick().then(() => (opener?.isConnected ? opener : filterButtonEl)?.focus())
  }

  /** The Filter button: shuts whatever it has open, and otherwise opens the menu. */
  function toggleMenu(): void {
    const wasOpen = menuOpen || editing?.anchor === FILTER_ANCHOR
    closeFloating()
    menuOpen = !wasOpen
  }

  function openEditor(editor: Editor, anchor: string): void {
    // Seeded from the applied query, so the editor opens on what the rows on screen came back
    // for rather than on whatever the last editor left in these three variables.
    const applied = get(search.advanced)
    if (editor.kind === 'text') pendingText = applied.text[editor.field].value
    else {
      pendingLow = applied.numbers[editor.range.min]
      pendingHigh = applied.numbers[editor.range.max]
    }
    menuOpen = false
    editing = { editor, anchor }
  }

  /**
   * A press on a chip: its editor, or the panel for a field only the panel can edit.
   *
   * A second press on the chip whose editor is open shuts it, the way the Filter button does.
   */
  function pressChip(chip: Applied): void {
    if (editing?.anchor === chip.key) {
      editing = null
      return
    }
    if (chip.editor === null) {
      closeFloating()
      search.setAdvancedOpen(true)
      return
    }
    openEditor(chip.editor, chip.key)
  }

  function applyEditor(editor: Editor): void {
    if (editor.kind === 'text') {
      const value = pendingText.trim()
      search.setAdvancedField((query) => {
        // An emptied box takes the field's two modifiers with it. Left behind, an Exclude with
        // no word beside it would invert the next word typed here without anything on this
        // editor saying so.
        if (value) query.text[editor.field].value = value
        else query.text[editor.field] = { value: '', exact: false, exclude: false }
      })
    } else {
      const low = pendingLow.trim()
      const high = pendingHigh.trim()
      search.setAdvancedField((query) => {
        query.numbers[editor.range.min] = low
        query.numbers[editor.range.max] = high
      })
    }
    shut()
  }

  function clearEditor(editor: Editor): void {
    pendingText = ''
    pendingLow = ''
    pendingHigh = ''
    applyEditor(editor)
  }

  function pickDecade(editor: Editor, start: number): void {
    pendingLow = String(start)
    pendingHigh = String(start + 9)
    applyEditor(editor)
  }

  /** The x on a chip. One filter out of the applied query and out of the panel's draft, together. */
  function removeFilter(chip: Applied): void {
    if (editing?.anchor === chip.key) editing = null
    search.setAdvancedField(chip.clear)
  }

  /**
   * One end of the intensity band, as the editor offers it.
   *
   * The two lists are the measured ones: a floor that ends in an open 7+, because charters rate
   * past the top of the scale Clone Hero draws, and a ceiling that stops at 6 because an open
   * top is what Any already is. The panel's two boxes take any integer, so the applied band can
   * hold a number neither list has. It is added rather than dropped: a select with no option
   * for its own value draws a blank, and Apply would then send whatever the blank fell back to.
   */
  function boundsFor(list: readonly IntensityBound[], held: string): readonly IntensityBound[] {
    const value = held.trim()
    return list.some((bound) => bound.value === value) ? list : [...list, { value, label: value }]
  }

  /**
   * A press anywhere else shuts the open menu or editor.
   *
   * Without it the only ways out are Apply, Escape and the control that opened it, and an
   * editor left hanging over the first rows of the list is a popover the user has to work out
   * how to dismiss. `pointerdown` rather than `click` so it does not race the press that opens
   * the next one.
   */
  $effect(() => {
    if (!menuOpen && editing === null) return undefined
    const onDown = (e: PointerEvent): void => {
      if (e.target instanceof Element && e.target.closest('.anchor.open')) return
      closeFloating()
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  })

  /**
   * Keep an opened menu or editor inside the view, and put the keyboard in it.
   *
   * It hangs from the left edge of the control that opened it, which is right for a control at
   * the start of the row and pushes it off the edge for one at the end: the view is 535px wide
   * at its narrowest and an editor is about 250px. Measured on the way in, because where the
   * control sits depends on how the row wrapped, and again whenever the view changes width,
   * because the row wraps again under an editor that is still open: measured at a 1280px
   * window with the chart panel open, an editor placed once reached 7px past the edge after
   * the window was narrowed around it.
   *
   * jsdom computes no layout, reports every box as zero wide and has no ResizeObserver, so no
   * test can see any of this; `scripts/measure-explore-header.mjs` does, with `OPEN=` naming
   * the editor to leave open while it sweeps the widths.
   */
  function floating(node: HTMLElement): { destroy: () => void } | undefined {
    const view = node.closest('.main')
    const place = (): void => {
      node.classList.remove('flip')
      if (view && node.getBoundingClientRect().right > view.getBoundingClientRect().right - 8) {
        node.classList.add('flip')
      }
    }
    place()
    node.querySelector<HTMLElement>('input, select, button')?.focus()
    if (!view || typeof ResizeObserver === 'undefined') return undefined
    const watching = new ResizeObserver(place)
    watching.observe(view)
    return { destroy: () => watching.disconnect() }
  }

  function selectChart(chart: ChartData): void {
    onSelectChart({ kind: 'remote', chart })
  }

  // Album art that 404'd or failed to decode, keyed by md5 the way Home's
  // Latest Charts row keys its own set, so the card falls back to the
  // surface-2 placeholder instead of a broken icon and the dead URL is not
  // requested again.
  //
  // The set is per-visit: Explore is unmounted by every navigation, so a URL
  // that failed is tried once more on the way back. M7 recorded the same about
  // the list views' failure sets: self-healing beats a stale cache of
  // failures, and the cost is one request per remount.
  const artFailed = new SvelteSet<string>()

  function artFor(chart: ChartData): string | null {
    if (!chart.albumArtMd5 || artFailed.has(chart.albumArtMd5)) return null
    return albumArtUrl(chart.albumArtMd5)
  }

  // A row (and a grid card) is a plain container, not a button, so it can hold
  // controls of its own, since a button may not contain one. Enter and Space come
  // from the real <button> around the title inside it; this handler only widens
  // the mouse target back out to the whole row or card, which is what it was
  // when the row itself was the button.
  //
  // Widening it that far means clicks a control inside has already answered
  // arrive here too, so this is the single place that stands aside for them.
  // Without it the title button would hand the same chart over twice, and the
  // version toggle would expand a group and then replace the panel's subject
  // with the group's primary.
  function onRowClick(chart: ChartData, e: MouseEvent): void {
    if (e.target instanceof Element && e.target.closest('button, input, a, select')) return
    selectChart(chart)
  }

  // Every alternate version of a song repeats its title and artist, so a name
  // that stopped at the title would announce them identically. The charter is
  // what distinguishes them.
  //
  // Stripped, like the row it names: a screen reader reading out a colour tag while the eye
  // reads the name is worse than either one alone.
  function chartLabel(chart: ChartData): string {
    const name = stripRichText(chart.name)
    const artist = stripRichText(chart.artist)
    const charter = stripRichText(chart.charter)
    const attribution = [artist ? `by ${artist}` : '', charter ? `charted by ${charter}` : '']
      .filter(Boolean)
      .join(', ')
    return attribution ? `${name} ${attribution}` : name
  }

  // The selected rows, and the subset of them a bulk download would actually
  // fetch. Every selected chartId is in `$results` by construction: the
  // selection is cleared exactly when a run replaces the rows.
  //
  // Nothing here filters out charts already in the download queue. The manager
  // ignores an md5 it is already holding (queued, running, done or errored),
  // so re-adding one is a no-op, and a second copy of that rule in the renderer
  // would be a second place for it to be wrong. What the queue cannot know is
  // what an earlier session downloaded, which is exactly what `inLibraryIds`
  // answers, so that is the one thing left out here.
  /**
   * The groups as the list draws them, which is all of them until Hide owned is on.
   *
   * A group is a song and its alternate versions, and ownership is per chart, so hiding cannot
   * work a group at a time: the case that matters is owning one version of a song and wanting
   * the others. What is dropped is the owned charts, and the first version left standing becomes
   * the one the row is drawn for. A group with nothing left disappears.
   *
   * `songId` is what the {#each} keys on and every chart in a group shares it, so promoting an
   * alternate does not re-key the row; it re-draws it.
   */
  const shownGroups = $derived(
    $hideOwned
      ? $groups.flatMap((group) => {
          const kept = [group.primary, ...group.others].filter((c) => !inLibraryIds.has(c.chartId))
          return kept.length === 0 ? [] : [{ primary: kept[0], others: kept.slice(1) }]
        })
      : $groups
  )

  /** How many loaded charts Hide owned is keeping off the screen, for the line that says so. */
  const hiddenCount = $derived(
    $hideOwned ? $results.length - shownGroups.reduce((n, g) => n + 1 + g.others.length, 0) : 0
  )

  /**
   * Every chart the user can currently point at: the shown primaries, and the alternates of the
   * groups that are open. A collapsed group's alternates are not on screen, which is the same
   * rule `deselectAlternates` enforces in the store.
   */
  const onScreen = $derived(
    new Set(
      shownGroups.flatMap((g) => [
        g.primary.chartId,
        ...(g.primary.songId !== null && $expanded.has(g.primary.songId)
          ? g.others.map((c) => c.chartId)
          : [])
      ])
    )
  )

  /**
   * Hiding a chart takes its checkbox off the screen, so anything ticked among the hidden ones
   * would leave the selection bar counting rows nobody can see and a bulk download fetching a
   * chart the user cannot point at. The same rule collapsing a group already follows, arrived at
   * from the other direction. Every chart this drops is one Encore had already refused to
   * download, so nothing that would have been fetched is lost.
   */
  $effect(() => {
    if (!$hideOwned) return
    for (const chartId of $selected) {
      if (!onScreen.has(chartId)) search.toggleSelected(chartId)
    }
  })

  const picked = $derived($results.filter((c) => $selected.has(c.chartId)))
  const toQueue = $derived(picked.filter((c) => !inLibraryIds.has(c.chartId)))
  const alreadyOwned = $derived(picked.length - toQueue.length)

  let bulkError = $state<string | null>(null)
  let queueing = $state(false)

  // The message is about the batch that was on screen when Download was
  // pressed, so changing the batch retires it rather than leaving a sentence
  // that describes a selection the user has since edited.
  $effect(() => {
    void $selected
    bulkError = null
  })

  async function downloadSelected(): Promise<void> {
    if (queueing || toQueue.length === 0) return
    bulkError = null
    // `downloadAdd` resolves whether or not a library folder is configured: the
    // rejection lives in the download runner, which runs once per queued chart.
    // Enqueuing regardless would therefore put N identical failures in the
    // queue instead of answering the question once, here, having queued
    // nothing. Explore is reachable in this state: the first-run welcome's
    // "Explore charts instead" leads straight to it.
    if ($settings.libraryFolders.length === 0) {
      bulkError =
        'No library folder yet, so there is nowhere to put these charts. Add one in Settings.'
      return
    }
    queueing = true
    const batch = toQueue
    const outcomes = await Promise.allSettled(
      batch.map((c) =>
        encore().downloadAdd({
          md5: c.md5,
          hasVideoBackground: c.hasVideoBackground,
          meta: { name: c.name, artist: c.artist, charter: c.charter }
        })
      )
    )
    queueing = false
    const failed = outcomes.filter((o) => o.status === 'rejected').length
    if (failed > 0) {
      // One sentence for the batch, not one per chart. The selection stays so a
      // retry does not mean picking everything again; the queue's md5 dedupe
      // makes re-adding the ones that did get through harmless.
      bulkError = `Encore could not queue ${failed} of ${batch.length} charts. Try Download again.`
      return
    }
    // Handed over: the download panel is where this batch lives now, and ticks
    // left standing invite a second click the queue would silently swallow.
    search.clearSelected()
  }

  /**
   * The five parts a row can draw a chip for, in the order it draws them.
   *
   * Chorus returns thirteen `diff_*` fields and the matrix can list ten instruments. These five
   * are the band Clone Hero is played in and the five the approved design draws: the six-fret
   * variants and the co-op parts are controller and seating arrangements rather than
   * instruments, and they stay in the chart page's matrix, which has room to be complete.
   *
   * A row draws a chip only for the ones the chart has. It used to draw all five on every row,
   * with a dash for each part that was not there, and most of that column was dashes.
   */
  const ROW_PARTS: readonly { key: string; label: string }[] = [
    { key: 'guitar', label: 'Guitar' },
    { key: 'bass', label: 'Bass' },
    { key: 'drums', label: 'Drums' },
    { key: 'keys', label: 'Keys' },
    { key: 'vocals', label: 'Vocals' }
  ]

  function tierOf(chart: ChartData, key: string): number | null {
    if (key === 'bass') return chart.diff_bass
    if (key === 'drums') return chart.diff_drums
    if (key === 'keys') return chart.diff_keys
    if (key === 'vocals') return chart.diff_vocals
    return chart.diff_guitar
  }

  /**
   * scan-chart's reading of which tracks the chart contains, empty when it never read it.
   *
   * Vocals is appended rather than read out of the list, because it is never in the list: the
   * scan counts playable note tracks and a lyric track is not one, which is why the chart page's
   * matrix has no vocals row either. `hasVocals` is the same scan's answer to the same question
   * for that one track, so a chart with lyrics draws a vocals chip and one without draws none.
   */
  function partsOf(chart: ChartData): readonly string[] {
    const scanned = chart.notesData?.instruments ?? []
    if (!chart.notesData?.hasVocals) return scanned
    return scanned.includes('vocals') ? scanned : [...scanned, 'vocals']
  }

  /**
   * The badges, chosen for how rarely they are true.
   *
   * A badge earns its place by splitting the list, and a flag that is set on more than half of
   * Chorus splits nothing. Measured over 100 charts from api.enchor.us on 2026-09-15:
   * hasLyrics 62, hasOpenNotes 61, hasTapNotes 57, hasSoloSections 44. Four badges on most
   * rows would be four things to read past on the way to the title. They are out.
   *
   * These three are in because they are uncommon and because each one changes a decision.
   * VIDEO is most of what a download weighs and Encore can strip it. 2X KICK is a chart a
   * drummer either has the pedals for or does not. MODCHART is rare enough (0 of that 100)
   * that when it is there it is the most surprising thing about the chart.
   *
   * `packName` is not a badge: it was null on all 100. A badge nothing ever sets is markup
   * that only ever costs.
   */
  function badgesFor(chart: ChartData): { key: string; text: string; title: string }[] {
    const badges: { key: string; text: string; title: string }[] = []
    if (chart.hasVideoBackground) {
      badges.push({
        key: 'video',
        text: 'VIDEO',
        title: 'Ships a background video, which is most of the download. Settings can skip it.'
      })
    }
    if (chart.notesData?.has2xKick) {
      badges.push({ key: 'kick', text: '2X KICK', title: 'The drum chart uses a double pedal.' })
    }
    if (chart.modchart) {
      badges.push({
        key: 'mod',
        text: 'MODCHART',
        title: 'Drives scripted effects, not just notes.'
      })
    }
    return badges
  }

  // `explainIssue` needs to know which machine this is, because badVideo is a fault on Linux
  // and a portability note everywhere else. Read once: it cannot change while the app runs.
  const platform = encore().platform

  /**
   * What Chorus found wrong with a chart, as a mark that can be read without a legend.
   *
   * `short` is the words the mark draws: how many, and of which kind. It used to be a bare ring
   * or disc at the end of the row, which said that something was being claimed and not what. A
   * count and a noun is the least that says it, and the full sentence is still the tooltip and
   * the accessible name.
   *
   * Breakage wins the mark when a chart has both kinds: "2 problems" is the thing to know before
   * downloading, and the charting notes are in the sentence behind it.
   */
  function healthOf(chart: ChartData): {
    summary: ReturnType<typeof issueSummary>
    title: string
    short: string
  } {
    const summary = issueSummary(chart, platform)
    const short =
      summary.blocking > 0
        ? `${summary.blocking} ${summary.blocking === 1 ? 'problem' : 'problems'}`
        : `${summary.quality} ${summary.quality === 1 ? 'note' : 'notes'}`
    // Chorus Encore is who looked: these issues arrived with the search result, and nothing
    // local has read the chart.
    return { summary, title: issueTitle(summary, 'Chorus') ?? '', short }
  }

  /** Artist, album and year on one line, with the separators of the empty fields dropped. */
  function metaOf(chart: ChartData): string {
    return [chart.artist, chart.album, chart.year]
      .map((part) => stripRichText(part ?? ''))
      .filter(Boolean)
      .join(' · ')
  }

  /**
   * Queueing one chart from its own row, next to the selection that queues many.
   *
   * Same call, same guard and same md5 dedupe as `downloadSelected`: the manager ignores an
   * md5 it already holds, so a second press costs nothing, and a library folder that is not
   * set is answered once here rather than as one failure per chart in the queue.
   *
   * The set is what the button reads, so a row that has been queued says so for the rest of
   * the visit. It is not persistence: the download panel is where a queue actually lives, and
   * a chart that finishes downloading turns up as In library on the next visit anyway.
   */
  const queued = new SvelteSet<number>()
  let rowError = $state<string | null>(null)

  async function downloadOne(chart: ChartData): Promise<void> {
    rowError = null
    if ($settings.libraryFolders.length === 0) {
      rowError =
        'No library folder yet, so there is nowhere to put this chart. Add one in Settings.'
      return
    }
    queued.add(chart.chartId)
    try {
      await encore().downloadAdd({
        md5: chart.md5,
        hasVideoBackground: chart.hasVideoBackground,
        meta: { name: chart.name, artist: chart.artist, charter: chart.charter }
      })
    } catch {
      // Taken back out, so the button offers the action again rather than claiming it is done.
      queued.delete(chart.chartId)
      rowError = `Encore could not queue "${stripRichText(chart.name)}". Try again.`
    }
  }

  // Gated on `searched` rather than on the rows alone: the store debounces for 300ms before it
  // requests anything, and during that window an unasked question looks exactly like one that
  // came back empty. `error` has its own card above the table and speaks for itself.
  // `$presented` is the fourth condition because a handed-over set that came back with nothing
  // has already said so in its own line above the list, and the branches below would answer the
  // same emptiness with a sentence about a search nobody ran.
  const showEmpty = $derived(
    $searched && !$loading && !$error && $results.length === 0 && $presented === null
  )
  /** Rows came back and Hide owned left none of them on screen; see the note beside the markup. */
  const allHidden = $derived(!$error && $results.length > 0 && shownGroups.length === 0)
  const activeQuery = $derived($globalQuery.trim())
</script>

<div class="browse">
  <div class="main">
    <!-- No search box here. The field in the title bar is the search: choosing its Chorus row
         writes `globalQuery`, and the effect above hands that to the store. Explore used to draw a second box of the
         same name directly under it, bound to the same store, which was one question asked in
         two places a centimetre apart.

         One row holds everything that shapes the answer, and it wraps: the view is 535px wide at
         its narrowest (a 1121px window with the chart panel open) and 1708px at its widest.
         Measured rather than guessed, by scripts/measure-explore-header.mjs. -->
    <div class="filters" bind:this={filtersEl}>
      <!-- Segments rather than a select, with the chosen one lit in its own colour: which
           instrument is being asked for is the first thing this view is read for, and a closed
           select shows it as grey text among five other grey controls. -->
      <div class="seg" role="group" aria-label="Filter by instrument">
        <button
          class="seg-btn"
          aria-label={ANY_INSTRUMENT}
          aria-pressed={instrument === null}
          onclick={() => chooseInstrument(null)}>Any</button
        >
        {#each SEGMENT_INSTRUMENTS as opt (opt.value)}
          <button
            class="seg-btn inst"
            style={litStyle(opt.value)}
            aria-pressed={instrument === opt.value}
            onclick={() => chooseInstrument(opt.value)}>{opt.label}</button
          >
        {/each}
        <!-- The other six the endpoint takes, as the last segment. A select, because six more
             words do not fit and a list is what a select is; it reads More until one of its own
             is chosen and then reads that one, lit like any other segment. The placeholder
             option is hidden so it names the control without being something to pick. -->
        <select
          class="seg-btn others inst"
          class:lit={moreChosen}
          style={moreChosen && instrument !== null ? litStyle(instrument) : undefined}
          aria-label="More instruments"
          value={moreChosen ? instrument : ''}
          onchange={(e) => chooseInstrument(e.currentTarget.value || null)}
        >
          <option value="" hidden>More</option>
          {#each MORE_INSTRUMENTS as opt (opt.value)}
            <option value={opt.value}>{opt.label}</option>
          {/each}
        </select>
      </div>
      <!-- One at a time, easy on the left; see `DIFFICULTY_SEGMENTS` for why it cannot be a set
           of toggles. This is which difficulties a chart was written at. How hard it is to play
           is intensity, which is a filter of its own under the button beside this. -->
      <div class="seg" role="group" aria-label="Filter by difficulty">
        <button
          class="seg-btn"
          aria-label={ANY_DIFFICULTY}
          aria-pressed={difficulty === null}
          onclick={() => chooseDifficulty(null)}>Any</button
        >
        {#each DIFFICULTY_SEGMENTS as opt (opt.value)}
          <button
            class="seg-btn"
            aria-label={opt.label}
            aria-pressed={difficulty === opt.value}
            title="Charts written at {opt.label.toLowerCase()}"
            onclick={() => chooseDifficulty(opt.value)}
          >
            <span class="long">{opt.label}</span>
            <span class="short" aria-hidden="true">{DIFFICULTY_LETTERS[opt.value]}</span>
          </button>
        {/each}
      </div>
      <!-- The editor a filter is set in, hanging off whichever control opened it. Defined once
           and rendered in two places, under a chip and under the Filter button, so editing a
           filter and adding one are the same form. -->
      {#snippet editorPop(editor: Editor)}
        <!-- svelte-ignore a11y_no_static_element_interactions
             (Escape on the container, because the key has to work from every control inside it
             and a handler per input is four copies of one rule.) -->
        <div
          class="pop"
          id="filter-{editor.id}"
          use:floating
          onkeydown={(e) => {
            if (e.key === 'Escape') shut()
          }}
        >
          {#if editor.kind === 'text'}
            <input
              class="text-input"
              type="text"
              autocomplete="off"
              aria-label="{editor.label} contains"
              value={pendingText}
              oninput={(e) => (pendingText = e.currentTarget.value)}
              onkeydown={(e) => {
                if (e.key === 'Enter') applyEditor(editor)
              }}
            />
          {:else if isIntensity(editor)}
            <!-- Two lists rather than two boxes, and one request for the pair. The floor ends in
                 an open 7+ and the ceiling at 6, which is the honest asymmetry: ratings run past
                 where Clone Hero's scale is drawn, so the open end says the scale carries on,
                 while a maximum is a bound the user picked and Any is already the open top.
                 Nothing is clamped: 7+ sends 7, and a chart rated 20 still reads 20 on its row.

                 It used to be two selects in the header that each searched on change, so a band
                 of 4 to 6 cost two requests and a moment between them showing neither. -->
            <div class="pop-range">
              <select
                class="num"
                aria-label="Lowest intensity for {instrumentLabel}"
                title="7+ is every rating above 6. Charters rate past the top of the drawn scale."
                value={pendingLow}
                onchange={(e) => (pendingLow = e.currentTarget.value)}
              >
                {#each boundsFor(INTENSITY_FLOORS, pendingLow) as bound (bound.value)}
                  <option value={bound.value}>{bound.label}</option>
                {/each}
              </select>
              <span class="pop-to">to</span>
              <select
                class="num"
                aria-label="Highest intensity for {instrumentLabel}"
                value={pendingHigh}
                onchange={(e) => (pendingHigh = e.currentTarget.value)}
              >
                {#each boundsFor(INTENSITY_CEILINGS, pendingHigh) as bound (bound.value)}
                  <option value={bound.value}>{bound.label}</option>
                {/each}
              </select>
            </div>
            <p class="pop-note">Rated for {instrumentLabel}, the instrument chosen above.</p>
          {:else}
            {@const unit = editor.range.unit}
            <div class="pop-range">
              <!-- Named "from" and "to" rather than "lowest" and "highest", which is what the
                   panel's own boxes are called: two controls with one accessible name is one
                   control a screen reader cannot point at, and the panel can be open while
                   this is. No max on either end, for the reason the panel has none. -->
              <input
                class="num"
                type="number"
                step={editor.range.step}
                inputmode="decimal"
                placeholder="any"
                aria-label="{editor.label} from{unit ? `, in ${unit}` : ''}"
                value={pendingLow}
                oninput={(e) => (pendingLow = e.currentTarget.value)}
                onkeydown={(e) => {
                  if (e.key === 'Enter') applyEditor(editor)
                }}
              />
              <span class="pop-to">to</span>
              <input
                class="num"
                type="number"
                step={editor.range.step}
                inputmode="decimal"
                placeholder="any"
                aria-label="{editor.label} to{unit ? `, in ${unit}` : ''}"
                value={pendingHigh}
                oninput={(e) => (pendingHigh = e.currentTarget.value)}
                onkeydown={(e) => {
                  if (e.key === 'Enter') applyEditor(editor)
                }}
              />
              {#if unit}<span class="pop-to">{unit}</span>{/if}
            </div>
            {#if editor.range.min === 'minYear'}
              <!-- The decades, as the two fields they actually are. The endpoint has `minYear`
                   and `maxYear` and nothing else, so a decade is a way to fill the range in one
                   press, and the chip reads back "2000s" when the range is exactly one. -->
              <div class="pop-presets">
                {#each DECADES as start (start)}
                  <button class="preset" onclick={() => pickDecade(editor, start)}>{start}s</button>
                {/each}
              </div>
            {/if}
          {/if}
          <div class="pop-actions">
            <button class="pop-apply" onclick={() => applyEditor(editor)}>Apply</button>
            <button class="pop-clear" onclick={() => clearEditor(editor)}>Clear</button>
          </div>
        </div>
      {/snippet}
      <!-- The filters in force, each one saying what it is and each with its own way out. An
           unset filter draws nothing here. A chip is two controls, because it does two things:
           the words open the field to change it, and the x takes the filter off.

           None of these is a filter of its own. `appliedFilters` is derived from the applied
           query, and both controls write through `setAdvancedField`, which sets the applied
           query and the panel's draft together, so opening the panel shows what a chip set and
           a keystroke in the panel cannot quietly undo it. -->
      <!-- The term, first among them. The field in the title bar empties when its list closes,
           so without this the words being searched for would be on screen nowhere, and there
           would be no way to stop searching for them short of typing nothing and pressing
           Enter. Its words are not a control: the term is changed where it was typed. -->
      {#if activeQuery}
        <span class="fchip term" title="Searching Chorus Encore for {activeQuery}">
          <span class="fchip-body"
            ><em>Search</em><span class="fchip-value">{activeQuery}</span></span
          >
          <button
            class="fchip-x"
            aria-label="Clear the search for {activeQuery}"
            onclick={() => globalQuery.set('')}><Icon name="x" size={12} /></button
          >
        </span>
      {/if}
      {#each appliedFilters as chip (chip.key)}
        <span class="anchor" class:open={editing?.anchor === chip.key}>
          <span class="fchip" title={chip.says}>
            <button
              class="fchip-body"
              aria-label={chip.reads}
              aria-expanded={chip.editor === null ? undefined : editing?.anchor === chip.key}
              onclick={() => pressChip(chip)}
            >
              <em>{chip.label}</em><span class="fchip-value">{chip.value}</span>
            </button>
            <button
              class="fchip-x"
              aria-label="Remove the {chip.name} filter"
              onclick={() => removeFilter(chip)}><Icon name="x" size={12} /></button
            >
          </span>
          {#if editing !== null && editing.anchor === chip.key}
            {@render editorPop(editing.editor)}
          {/if}
        </span>
      {/each}
      <!-- One button adds a filter, whichever filter it is. It opens a short list of the fields
           people reach for, and the last entry of that list is the whole form. -->
      <span class="anchor" class:open={menuOpen || editing?.anchor === FILTER_ANCHOR}>
        <button
          class="ghost"
          bind:this={filterButtonEl}
          aria-expanded={menuOpen}
          aria-controls="filter-menu"
          onclick={toggleMenu}
        >
          <Icon name="plus" size={14} />Filter
        </button>
        {#if menuOpen}
          <!-- svelte-ignore a11y_no_noninteractive_element_interactions
               (Escape on the container, as on the editor above.) -->
          <div
            class="pop menu"
            id="filter-menu"
            role="group"
            aria-label="Add a filter"
            use:floating
            onkeydown={(e) => {
              if (e.key === 'Escape') shut()
            }}
          >
            {#each QUICK as editor (editor.id)}
              {@const held = appliedValue(editor)}
              {#if isIntensity(editor) && instrument === null}
                <!-- Off until an instrument is chosen, and it says why: a disabled control with
                     no reason beside it is a dead end. Intensity is rated one instrument at a
                     time, and with none named the endpoint reads the band against all of them
                     at once: an uncharted instrument carries -1, so a maximum of 1 matches
                     95,093 of the 95,299 charts there are. See ADVANCED_RANGES.

                     `aria-disabled` rather than `disabled`, so the reason is reachable by
                     keyboard and read out, where a disabled button is skipped altogether. -->
                <button
                  class="menu-item"
                  aria-disabled="true"
                  title="A chart is rated one instrument at a time, so intensity means nothing until one is chosen."
                >
                  {editor.label}<span class="menu-note">Pick an instrument first</span>
                </button>
              {:else}
                <button class="menu-item" onclick={() => openEditor(editor, FILTER_ANCHOR)}>
                  {editor.label}{#if held}<span class="menu-note">{held}</span>{/if}
                </button>
              {/if}
            {/each}
            <!-- The whole form, for everything the list above does not name and for the two
                 modifiers on a text field. It opens under this row, as part of the header, and
                 this entry is also how it is shut again from here. -->
            <button
              class="menu-item all"
              aria-expanded={$advancedOpen}
              aria-controls="advanced-panel"
              onclick={() => {
                menuOpen = false
                search.setAdvancedOpen(!$advancedOpen)
              }}
            >
              {$advancedOpen ? 'Hide advanced search' : 'Advanced search'}<span class="menu-note"
                >Exact and exclude, notes per second, chart features, hashes</span
              >
            </button>
          </div>
        {:else if editing !== null && editing.anchor === FILTER_ANCHOR}
          {@render editorPop(editing.editor)}
        {/if}
      </span>
      <!-- Only with two or more on: with one, its own x is the same press. The panel's draft is
           emptied with them, which is what Clear filters in the panel does. -->
      {#if appliedFilters.length > 1}
        <button class="ghost" onclick={() => search.clearAdvanced()}>Clear all</button>
      {/if}
      <!-- At the far end and grouped: none of these narrows the results. Two arrange what came
           back, and one replaces it with five charts nobody asked for by name. Everything to
           their left is a filter. -->
      <div class="arrange">
        <!-- Surprise me, in the view it fills. It was a glyph in the title bar, on every view,
             and pressing it from anywhere else replaced the screen with this one. Quiet, because
             it is the one control in this row that is not about the question being asked. The
             word is dropped when the row is short of room; the name stays on the control. -->
        <button
          class="ghost surprise"
          aria-label="Surprise me"
          title="Five charts you do not have, drawn at random from Chorus Encore."
          onclick={() => void surprise.roll()}
        >
          <svg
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
            <path
              d="m18 14 4 4-4 4m0-20 4 4-4 4M2 18h1.97a4 4 0 0 0 3.3-1.7l5.46-8.6a4 4 0 0 1 3.3-1.7H22M2 6h1.97a4 4 0 0 1 3.6 2.2M22 18h-6.04a4 4 0 0 1-3.3-1.8l-.36-.45"
            />
          </svg>
          <span class="long" aria-hidden="true">Surprise me</span>
        </button>
        <select
          class="order"
          aria-label="Order results"
          value={$sortKey}
          onchange={(e) => search.setSort(e.currentTarget.value)}
        >
          {#each SORT_OPTIONS as opt (opt.value)}
            <option value={opt.value}>{opt.label}</option>
          {/each}
        </select>
        <!-- Two buttons rather than one that toggles: the label of a toggle names
             the state you are leaving or the one you are going to, and which of
             those it means is a coin flip. Here each button names a layout and
             says whether it is the one you are in. -->
        <div class="seg" role="group" aria-label="Result layout">
          <button
            class="seg-btn"
            aria-pressed={$mode === 'list'}
            onclick={() => search.setMode('list')}>List</button
          >
          <button
            class="seg-btn"
            aria-pressed={$mode === 'grid'}
            onclick={() => search.setMode('grid')}>Grid</button
          >
        </div>
      </div>
    </div>
    {#if $advancedOpen}
      <AdvancedSearch {search} />
    {/if}
    <!-- The term in the title bar and the filters above cannot both narrow one query (see
         `setQuery`), so typing drops the filters, and what that owes the user is this note.
         Results changing under someone for a reason they did not ask for is the failure the
         whole rule exists to avoid, and chips vanishing from the row above is not a reason
         anyone can see.

         role="status" rather than "alert": it follows something the user just did and is not an
         interruption, and Restore is the way back rather than a warning to heed. -->
    {#if $advancedDropped > 0}
      <p class="dropped" role="status">
        <span>
          Searching cleared {$advancedDropped}
          {$advancedDropped === 1 ? 'advanced filter' : 'advanced filters'}. Chorus Encore does not
          take a search term alongside them.
        </span>
        {#if $advancedDraftCount > 0}
          <!-- The panel still holds every field, so this is the same act as opening it and
               pressing Search, offered where the news is. -->
          <button class="dropped-action" onclick={() => search.restoreAdvanced()}>
            Restore filters
          </button>
        {/if}
        <button class="dropped-action" onclick={() => search.dismissAdvancedDropped()}>
          Dismiss
        </button>
      </p>
    {/if}
    <!-- Where the rows came from, when they did not come from the header above.
         `SearchStore.presented` is what decides: it holds the sentence while a handed-over set is
         on screen and is emptied by the next real search, so this band cannot outlive the rows it
         describes. The only such set today is Surprise me, and Shuffle draws another.

         role="status" and not "alert": it follows something the user pressed and is not an
         interruption. It sits above the result bar because it is about the whole answer, where
         the bar below it is about how the answer is drawn. -->
    {#if $presented !== null}
      <p class="dropped" role="status">
        <span>{$presented}</span>
        <button class="dropped-action" onclick={() => void surprise.roll()}>Shuffle</button>
      </p>
    {/if}
    <!-- The bar over the list: how many charts came back, what is being left out of the drawing,
         and what to do with the ones that are ticked. It is about the answer, where everything
         above it is about the question.

         There is no "direct downloads only" here, which an earlier design had. Every one of the
         66 fields a search result carries was dumped on 2026-09-16 and none of them distinguishes
         one kind of download from another: Encore fetches every chart from the same
         files.enchor.us address, by md5, so on this source the toggle would be on or off over
         the same list. A control that cannot change the answer is worse than a missing one. -->
    <div class="rbar">
      <!-- Not a live region: the list already has one, off screen at the end of it, and two that
           announce the same number is one of them read out twice.

           "results" and not "charts", which is the word the approved drawing uses. The number is
           the service's `found`, and that counts songs: a page carries every version of each
           song it lists (see `hasMore` in the store), so the charts on screen outnumber it. -->
      <span class="found">
        {#if $loading && $results.length === 0}
          Searching…
        {:else if $found}
          <b>{$found.toLocaleString()}</b> results
        {/if}
      </span>
      <!-- A button with aria-pressed rather than a checkbox: it is not a field in a form that
           gets submitted, it takes effect on the press, and the pressed state is the thing a
           screen reader has to hear. -->
      <button
        class="cbx"
        aria-pressed={$hideOwned}
        onclick={() => hideOwned.update((on) => !on)}
        title="Leaves out the charts whose song, artist and charter match one already installed."
      >
        <i aria-hidden="true"></i>Hide what I own
      </button>
      {#if hiddenCount > 0}
        <!-- Counted over the rows that are loaded, not over the answer: Chorus was not asked
             about the library and its total does not know about it. Saying so is the difference
             between a number and a claim nobody can check. -->
        <span class="hidden-note">{hiddenCount} of the loaded charts hidden</span>
      {/if}
      <!-- Only while there is a selection: an empty selection is the state this
           list is in nearly all the time, and a bar that is always there would
           charge every visit for an occasional action. -->
      {#if $selected.size > 0}
        <div class="selbar">
          <span class="sel-count">{$selected.size} selected</span>
          <button
            class="sel-btn primary"
            disabled={toQueue.length === 0 || queueing}
            onclick={() => void downloadSelected()}
          >
            {toQueue.length > 0 ? `Download ${toQueue.length}` : 'Nothing to download'}
          </button>
          <button
            class="sel-btn"
            aria-label="Clear selection"
            onclick={() => search.clearSelected()}>Clear</button
          >
        </div>
      {:else if $results.length > 0}
        <!-- The tick box on a chart is drawn only under the pointer, on focus or once ticked, so
             that it is not a mark on every cover. This is what says it is there. -->
        <span class="sel-hint">Select charts to download several at once</span>
      {/if}
      {#if alreadyOwned > 0}
        <!-- Named rather than quietly dropped: a batch that downloads fewer charts than were
             ticked has to say so, and re-fetching a chart the user already owns is the
             alternative nobody asked for. On a line of its own under the bar, because it is a
             sentence and the bar is a row of chips. -->
        <span class="sel-note"
          >{alreadyOwned} already in your library, so left out of the download</span
        >
      {/if}
      {#if bulkError}
        <span class="sel-error">{bulkError}</span>
      {/if}
    </div>
    <!-- One line for the whole list rather than one inside each row: a download that could not
         be queued has a sentence's worth of reason, and a row has no space for a sentence. It
         sits above the results because that is where the rest of the list's news is.

         role="status" rather than "alert": it follows a button the user just pressed. -->
    {#if rowError}
      <p class="row-error" role="status">
        <span>{rowError}</span>
        <button class="dropped-action" onclick={() => (rowError = null)}>Dismiss</button>
      </p>
    {/if}
    {#if $error}
      <!-- role="alert": a failed search replaces the list with this card and nothing else moves,
           so a screen reader that is not told is left with a list that quietly stopped. -->
      <div class="error" role="alert">
        {$error} <button onclick={() => search.retry()}>Retry</button>
      </div>
    {/if}
    <!-- One definition for the row's tick box and the card's: the two differ only in the size
         of the cover they sit on, and a second copy is how the accessible name on one drifts
         from the other.

         It sits over the corner of the cover and is drawn only under the pointer, on keyboard
         focus, or once ticked. It was permanent, a white box on every piece of album art in the
         grid and a column of its own in the list, for an action most visits never take. Hidden
         by opacity and not by `display`, so it is still in the tab order and focus is what
         reveals it. jsdom applies no CSS, so what the tests pin is that the rules are declared;
         scripts/measure-explore-row.mjs reads the opacity a real engine computes. -->
    {#snippet pick(c: ChartData)}
      <input
        class="pick"
        type="checkbox"
        aria-label="Select {chartLabel(c)}"
        checked={$selected.has(c.chartId)}
        onchange={() => search.toggleSelected(c.chartId)}
      />
    {/snippet}
    <!-- The things a result says about a chart, each defined once. The row, the row an expanded
         group adds under it and the grid card all render these, and a second copy of any of
         them is how one layout comes to claim something the other does not. -->
    {#snippet badges(c: ChartData)}
      {#each badgesFor(c) as badge (badge.key)}
        <span class="badge mono" title={badge.title}>{badge.text}</span>
      {/each}
    {/snippet}
    <!-- A chip for each instrument the chart has, and nothing for one it lacks. `DiffPips`
         decides which of the five are drawn; this only hands it each part in order. Both
         layouts render it, so switching between them changes the shape and not the subject. -->
    {#snippet parts(c: ChartData)}
      {#each ROW_PARTS as part (part.key)}
        <DiffPips
          instrument={part.key}
          label={part.label}
          instruments={partsOf(c)}
          tier={tierOf(c, part.key)}
        />
      {/each}
    {/snippet}
    <!-- Nothing at all for a clean chart. A mark on every row is a mark that means nothing;
         this one only appears where there is something to say. Chorus runs scan-chart over
         everything it ingests and sends the findings with the search result, so this costs no
         request.

         How many rows that leaves marked depends on what is on screen. 60 charts in 100 were
         clean in a sample read on 2026-09-15; of the 25 the default order led with on
         2026-12-30, five were, and seventeen of the twenty that were not carried the same one
         charting note, that the album art is the wrong size. So on some pages most rows carry a
         quiet mark. It stays for those, because which charts have a note is still the question
         the mark answers, and breakage is the one drawn in colour.

         A glyph and a count, where it used to be a bare 8px ring. The two kinds differ in shape
         as well as colour, a triangle for breakage and a circle for a charting note, which is
         what keeps them apart for a red-green colour blind reader. role="img" with the whole
         sentence as its name, so the count is not read out on its own. -->
    {#snippet health(c: ChartData)}
      {@const found = healthOf(c)}
      {#if found.summary.worst !== null}
        <span
          class="health mono"
          class:broken={found.summary.worst === 'blocking'}
          role="img"
          aria-label={found.title}
          title={found.title}
        >
          <svg
            viewBox="0 0 24 24"
            width="12"
            height="12"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            {#if found.summary.worst === 'blocking'}
              <path
                d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3M12 9v4M12 17h.01"
              />
            {:else}
              <path d="M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M12 16v-4M12 8h.01" />
            {/if}
          </svg>
          {found.short}
        </span>
      {/if}
    {/snippet}
    <!-- One action, and it says which of the two is true: Download for a chart that is not
         installed, and a statement in the same place for one that is. The metadata match behind
         "In library" means this song by this charter is installed, which is why there is no
         button: there is nothing useful to press.

         A third state belongs here, ahead of the statement: Update, for an installed chart that
         Chorus now holds a newer version of. Nothing in a search result or in `existsByMeta`
         says so, so nothing draws it. The column is as wide as the widest of the three so that
         adding it moves nothing. -->
    {#snippet action(c: ChartData)}
      {#if inLibraryIds.has(c.chartId)}
        <span class="owned"><Icon name="check" size={14} />In library</span>
      {:else if queued.has(c.chartId)}
        <span class="owned">Queued</span>
      {:else}
        <button
          class="get"
          aria-label="Download {chartLabel(c)}"
          onclick={() => void downloadOne(c)}
        >
          <svg
            viewBox="0 0 24 24"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />
          </svg>
          Download
        </button>
      {/if}
    {/snippet}
    <!-- Primary and alternate cards differ only in the version chip and the
         badge, so they share one snippet: two near-identical blocks is how the
         accessible name on one of them drifts from the other. -->
    {#snippet card(c: ChartData, alternates: number, isExpanded: boolean, isAlt: boolean)}
      {@const art = artFor(c)}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions
           (As on .row: this widens the mouse target to the whole card, and the
           keyboard path is the .name button inside it.) -->
      <div
        class="card"
        class:alt={isAlt}
        class:current={c.chartId === openChartId}
        onclick={(e) => onRowClick(c, e)}
      >
        <span class="art-cell">
          {#if art}
            <img
              class="art"
              src={art}
              alt=""
              loading="lazy"
              onerror={() => c.albumArtMd5 && artFailed.add(c.albumArtMd5)}
            />
          {:else}
            <div class="art placeholder"></div>
          {/if}
          {@render pick(c)}
        </span>
        <span class="c-title">
          <button
            class="name"
            aria-label={chartLabel(c)}
            aria-current={c.chartId === openChartId ? 'true' : undefined}
            onclick={() => selectChart(c)}>{stripRichText(c.name)}</button
          >
          {#if alternates > 0 && c.songId !== null}
            <button
              class="ver-chip"
              onclick={() => search.toggleExpanded(c.songId as number)}
              aria-expanded={isExpanded}
              aria-label="{alternates + 1} versions">+{alternates}</button
            >
          {/if}
          {#if isAlt}
            <span class="alt-badge">OTHER VERSION</span>
          {/if}
        </span>
        <span class="c-artist">{stripRichText(c.artist)}</span>
        <!-- The charter and the health mark share a line, and the name is what gives way: a
             card is 160px wide at its narrowest, and a count of problems is worth more of it
             than the end of a long name. -->
        <span class="c-by">
          <span class="c-charter">{stripRichText(c.charter)}</span>
          {@render health(c)}
        </span>
        <!-- The same chips the row draws. They wrap, because a card is narrower than five of
             them; a chart with five parts is rare, and cards on one line of the grid are
             stretched to one height either way. No flag badges here, unlike the row: the grid
             is for browsing by cover and the list is for comparing charts. -->
        <span class="c-parts">{@render parts(c)}</span>
        <span class="c-foot">{@render action(c)}</span>
      </div>
    {/snippet}
    <!-- One row, drawn for a song's first version and again, quieter, for each alternate an
         expanded group adds under it. What it says is what the chart has: the cover, the title
         with the artist, album and year under it, who charted it, a chip per instrument that is
         actually there, how long it is, and the one thing to do about it.

         The row is a plain container, not a button, so it can hold controls of its own. Enter
         and Space come from the real <button> around the title; `onRowClick` only widens the
         mouse target back out to the whole row. -->
    {#snippet row(c: ChartData, alternates: number, isExpanded: boolean, isAlt: boolean)}
      {@const art = artFor(c)}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions
           (This handler only widens the mouse target; the keyboard path is the .name
           button inside, and giving the container a widget role would put that button
           inside a widget again.) -->
      <div
        class="row"
        class:sub-row={isAlt}
        class:current={c.chartId === openChartId}
        onclick={(e) => onRowClick(c, e)}
      >
        <span class="cover-cell">
          {#if art}
            <img
              class="cover"
              src={art}
              alt=""
              loading="lazy"
              onerror={() => c.albumArtMd5 && artFailed.add(c.albumArtMd5)}
            />
          {:else}
            <div class="cover placeholder"></div>
          {/if}
          {@render pick(c)}
        </span>
        <span class="song">
          <span class="title">
            <button
              class="name"
              aria-label={chartLabel(c)}
              aria-current={c.chartId === openChartId ? 'true' : undefined}
              onclick={() => selectChart(c)}>{stripRichText(c.name)}</button
            >
            {#if alternates > 0 && c.songId !== null}
              <button
                class="ver-chip"
                onclick={() => search.toggleExpanded(c.songId as number)}
                aria-expanded={isExpanded}
                aria-label="{alternates + 1} versions">+{alternates}</button
              >
            {/if}
            <!-- What is wrong with the chart ahead of what is unusual about it, because this
                 group is what gives way when the line is short and it is cut from its far end. -->
            <span class="marks">
              {@render health(c)}
              {@render badges(c)}
            </span>
          </span>
          <span class="artist">{metaOf(c)}</span>
        </span>
        <!-- What the chart is, on one line beside the song and under it when the view is too
             narrow for both. The charter is the one that gives way: a name has no bound on its
             length, and everything after it is a few fixed characters. -->
        <span class="facts">
          {#if stripRichText(c.charter)}
            <span class="charter mono" title="Charted by {stripRichText(c.charter)}"
              >{stripRichText(c.charter)}</span
            >
          {/if}
          <span class="parts">{@render parts(c)}</span>
          <span class="length mono">
            {#if c.song_length != null && c.song_length >= 0}{msToTime(c.song_length)}{/if}
          </span>
        </span>
        <span class="act">{@render action(c)}</span>
      </div>
    {/snippet}
    <!-- No `onscroll` here: the listener is attached to the element that actually scrolls, which
         is this one today and is looked up rather than assumed. See `scrollBox`. -->
    <div class="table selectable" bind:this={tableEl}>
      {#if $mode === 'grid'}
        <div class="grid">
          {#each shownGroups as group (group.primary.songId !== null ? group.primary.songId : `c:${group.primary.chartId}`)}
            {@const chart = group.primary}
            {@const isExpanded = chart.songId !== null && $expanded.has(chart.songId)}
            {@render card(chart, group.others.length, isExpanded, false)}
            {#if isExpanded}
              <!-- A card cannot expand in place the way a row does, so the
                   alternates become cards of their own, straight after the one
                   they belong to and marked as versions of it. They are the same
                   `expanded` set the list uses, so a group opened in one layout
                   is open in the other. -->
              {#each group.others as alt (alt.chartId)}
                {@render card(alt, 0, false, true)}
              {/each}
            {/if}
          {/each}
        </div>
      {:else}
        {#each shownGroups as group (group.primary.songId !== null ? group.primary.songId : `c:${group.primary.chartId}`)}
          {@const chart = group.primary}
          {@const isExpanded = chart.songId !== null && $expanded.has(chart.songId)}
          {@render row(chart, group.others.length, isExpanded, false)}
          {#if isExpanded}
            {#each group.others as alt (alt.chartId)}
              {@render row(alt, 0, false, true)}
            {/each}
          {/if}
        {/each}
      {/if}
      <!-- One control, two jobs. Reaching it loads the next page on its own until the cap, and
           pressing it loads one past the cap, so a keyboard or screen-reader user who never makes
           a scroll gesture reaches the same rows by tabbing to it and pressing Enter.

           Deliberately not disabled while a page is in flight: disabling the control that has
           focus throws focus back to the document, which loses a keyboard user their place in the
           list every time a page lands. The store ignores a call made while one is already
           running, so a press during a load costs nothing. -->
      {#if !$error && $hasMore}
        <div class="more-row">
          <button bind:this={sentinelEl} class="more" onclick={() => void search.loadMore()}>
            {#if $loading}Loading more…{:else if $atAutoCap}Keep loading{:else}Load more{/if}
          </button>
          {#if $atAutoCap && !$loading}
            <p class="more-note">
              {$results.length.toLocaleString()} of {$found.toLocaleString()} loaded. Explore stops adding
              them on its own here, because everything loaded stays on screen and a list this long is
              what slows down next, not the search.
            </p>
          {/if}
        </div>
      {/if}
      <!-- The rows appear below the fold, so nothing about an appended page is announced without
           this. Rendered from the first paint rather than when the first page lands: a live region
           added to the page at the same moment as its text is not reliably read out. -->
      <p class="sr-only" role="status">
        {#if $loading}
          Loading more charts
        {:else if $results.length}
          {$results.length.toLocaleString()} of {$found.toLocaleString()} charts loaded
        {/if}
      </p>
      {#if showEmpty}
        <p class="empty">
          <!-- Ahead of the query branches, because the endpoint that answered ignores the search
               term when advanced filters are on, so naming the term would credit it for an empty
               answer it had no part in. Reached most often from a chart Detail's tag chips: a
               charter or an album read off an installed chart need not exist on Chorus at all,
               and the branch below would have called that the service having trouble. -->
          {#if $advancedCount > 0}
            No charts on Chorus Encore match those advanced filters. Try turning off Exact for a
            field, or clear the filters.
          {:else if activeQuery && (instrument || difficulty)}
            Nothing matches "{activeQuery}" with those filters on. Try clearing the instrument or
            difficulty first.
          {:else if activeQuery}
            Nothing on Chorus Encore matches "{activeQuery}". Try the artist on its own, or fewer
            words.
          {:else if instrument || difficulty}
            No charts match those filters. Set both back to Any to see everything.
          {:else}
            <!-- No query and no filters is the wildcard listing of the whole remote catalog, so an
                 empty answer is the service's, not the user's. Retry is the only useful action. -->
            Chorus Encore returned no charts at all. It may be having trouble.
            <button class="retry" onclick={() => search.retry()}>Retry</button>
          {/if}
        </p>
      {/if}
      <!-- Charts came back and every one of them is already installed. Without this the list is
           blank with a result count over it, which reads as a bug rather than as an answer, and
           the way out is not the search field but the toggle that emptied it. -->
      {#if allHidden}
        <p class="empty">
          Every chart loaded here is already in your library. Turn off Hide what I own to see them,
          or load more.
        </p>
      {/if}
    </div>
  </div>
</div>

<style>
  .browse {
    display: flex;
    height: 100%;
  }
  /* The width the header and the results row lay themselves out against. On `.main` and not on
     `.table`, which is the element that scrolls: `container-type` brings layout containment
     with it, and the scroller carries the restore, the scroll listener and the observer root
     that auto-append depends on. `.main` is a flex item with `min-width: 0`, so its inline size
     already comes from the frame around it and containing it changes nothing.

     A container query rather than a media query because window width does not tell you how
     wide this column is. The chart panel is 374px and is drawn only while a chart is selected
     and only above 1120px, so the view is 908px at a 1120px window and, with the panel open,
     535px at a 1121px one. A media query would have to encode that backwards step and whether
     the panel is open; the container just measures. */
  .main {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
    container-type: inline-size;
    container-name: results;
  }
  /* One row, which wraps. It holds two segmented controls, however many filters are on, the
     button that adds one, and at the far end the order and the layout, and the column it sits
     in is 535px at its narrowest and 1708px at its widest. Measured by
     scripts/measure-explore-header.mjs with nothing set: one line from 1068px of view up, which
     is a 1280px window with the panel shut, and two below that, down to the narrowest. Every
     filter that is on is a chip in this row, so a narrowed search can take a line more.
     `row-gap` matches the column gap so a wrapped second line is not a different rhythm from
     the first. */
  .filters {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 20px 24px 12px;
  }
  /* A segmented control: a recessed well with one raised segment in it. The same drawing for
     the instrument, the difficulty and the layout, because all three are one choice out of a
     few and should read as the same kind of control. */
  .seg {
    display: flex;
    flex: none;
    gap: 2px;
    padding: 3px;
    border-radius: var(--radius);
    background: var(--ground-0);
    border: 1px solid var(--border-1);
  }
  .seg-btn {
    appearance: none;
    height: 26px;
    padding: 0 10px;
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-3);
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition:
      background var(--t-fast) var(--ease),
      color var(--t-fast) var(--ease);
  }
  .seg-btn:hover {
    color: var(--text-1);
  }
  /* The lit segment is the only raised thing in its well, which is what makes the group
     readable as "you are here" rather than as a row of buttons. */
  .seg-btn[aria-pressed='true'],
  .seg-btn.lit {
    background: var(--ground-5);
    color: var(--text-1);
  }
  /* An instrument is lit in its own colour, the one its chip on a row is drawn in. `--pip` is
     set inline to whichever instrument colour the segment stands for; the fallback is for a key
     this app has no colour for, which is drawn like any other lit segment. */
  .seg-btn.inst[aria-pressed='true'],
  .seg-btn.inst.lit {
    color: var(--pip, var(--text-1));
  }
  /* The last segment is a select. `field-sizing` makes it as wide as the word it is showing and
     not as wide as its longest option, which is "Guitar co-op" and would cost the row 40px on
     every visit for an instrument almost nobody picks. The arrow is drawn in the padding.
     `.others` and not `.more`, which is the button at the end of the list. */
  .seg-btn.others {
    field-sizing: content;
    padding-right: 22px;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 10 10' fill='none'%3E%3Cpath d='M2 3.5L5 6.5L8 3.5' stroke='%23948dab' stroke-width='1.7' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
    background-repeat: no-repeat;
    background-position: right 7px center;
  }
  /* The word a control draws while there is room, and the one it draws when there is not. Only
     one of the pair is ever on screen; the container queries at the end of this block are what
     swap them. The control's name is on the control, so neither span is what a screen reader
     reads. */
  .short {
    display: none;
  }
  /* What a control with something hanging off it is positioned against: a chip with its editor,
     the Filter button with its menu. */
  .anchor {
    position: relative;
    display: inline-flex;
    min-width: 0;
  }
  /* A filter that is on. Lit, because it is narrowing the answer, and in two halves: the words
     open it and the x takes it off. */
  .fchip {
    display: inline-flex;
    align-items: stretch;
    height: 30px;
    min-width: 0;
    border-radius: 8px;
    background: var(--accent-dim);
    border: 1px solid var(--accent);
    color: var(--accent-tint);
  }
  .fchip-body,
  .fchip-x {
    appearance: none;
    border: 0;
    background: none;
    color: inherit;
    cursor: pointer;
  }
  .fchip-body {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    padding: 0 3px 0 11px;
    border-radius: 7px 0 0 7px;
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    font-weight: 500;
    white-space: nowrap;
  }
  /* The term's words open nothing, so they do not take the pointer a control takes. */
  .fchip.term .fchip-body {
    cursor: default;
  }
  /* The field name, quieter than the value: the value is what changes and what is being read. */
  .fchip-body em {
    font-style: normal;
    color: var(--accent-hi);
  }
  /* The value is the half with no bound on its length: a charter's name is whatever the charter
     called themselves, and a chart hash is 32 characters. It ellipsises at this cap, and the
     whole of it is in the chip's tooltip and its name. */
  .fchip-value {
    max-width: 180px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .fchip-x {
    display: grid;
    place-items: center;
    width: 26px;
    border-radius: 0 7px 7px 0;
    color: var(--accent-hi);
    transition: color var(--t-fast) var(--ease);
  }
  .fchip-body:hover,
  .fchip-x:hover {
    color: var(--text-1);
  }
  /* A button that does not look like one until it is reached for: Filter, Clear all and
     Surprise me. None of them is the state of anything, so none of them is drawn as a state. */
  .ghost {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    flex: none;
    height: 28px;
    padding: 0 10px;
    border: 1px solid transparent;
    border-radius: 8px;
    background: transparent;
    color: var(--text-2);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition:
      background var(--t-fast) var(--ease),
      color var(--t-fast) var(--ease);
  }
  .ghost:hover,
  .ghost[aria-expanded='true'] {
    background: var(--ground-4);
    color: var(--text-1);
  }
  /* Over the list rather than pushing it down: an editor that shifted every row under it would
     cost the list on every press rather than only while it is open. `--z-popover`, because the
     rows under it have positioned children of their own. */
  .pop {
    position: absolute;
    z-index: var(--z-popover);
    top: calc(100% + 6px);
    left: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px;
    min-width: 232px;
    background: var(--ground-4);
    border: 1px solid var(--border-2);
    border-radius: var(--radius);
    box-shadow: var(--elev-3);
  }
  /* Hung from the right edge of its control instead, for one that would otherwise reach past
     the edge of the view. The class is put on by `floating`, which is the only thing that can
     know: where a control sits depends on how the row wrapped. */
  .pop:global(.flip) {
    left: auto;
    right: 0;
  }
  .pop .text-input,
  .pop .num {
    flex: none;
    background: var(--ground-0);
    border: 1px solid var(--border-1);
    border-radius: var(--radius-sm);
    padding: 5px 9px;
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
  }
  .pop .num {
    width: 74px;
  }
  .pop-range {
    display: flex;
    align-items: center;
    gap: 7px;
  }
  .pop-to,
  .pop-note {
    margin: 0;
    font-size: var(--fs-caption);
    color: var(--text-3);
  }
  .pop-presets {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    max-width: 232px;
  }
  .preset {
    background: none;
    border: 1px solid var(--border-1);
    border-radius: var(--radius-sm);
    color: var(--text-2);
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    padding: 2px 8px;
    cursor: pointer;
    transition:
      color var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .preset:hover,
  .preset:focus-visible {
    color: var(--text-1);
    border-color: var(--accent);
  }
  .pop-actions {
    display: flex;
    gap: 6px;
  }
  .pop-apply,
  .pop-clear {
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-2);
    background: none;
    color: var(--text-2);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    font-weight: 600;
    padding: 4px 12px;
    cursor: pointer;
    transition:
      color var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .pop-apply {
    background: var(--accent-dim);
    border-color: var(--accent);
    color: var(--text-1);
  }
  .pop-clear:hover,
  .pop-clear:focus-visible {
    color: var(--text-1);
  }
  /* The Filter button's list. The same floating box as an editor, holding rows instead of a
     form. */
  .menu {
    gap: 1px;
    padding: 5px;
    min-width: 252px;
  }
  .menu-item {
    appearance: none;
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 14px;
    padding: 6px 9px;
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    font-weight: 500;
    text-align: left;
    cursor: pointer;
    transition: background var(--t-fast) var(--ease);
  }
  .menu-item:hover,
  .menu-item:focus-visible {
    background: var(--ground-5);
  }
  /* What a field is already set to, or why it cannot be set, at the end of its row. */
  .menu-note {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--fs-caption);
    font-weight: 400;
    color: var(--text-3);
  }
  .menu-item[aria-disabled='true'] {
    color: var(--text-3);
    cursor: default;
  }
  .menu-item[aria-disabled='true']:hover {
    background: none;
  }
  /* The last entry is a different kind of thing from the fields above it, so it is ruled off
     and its note goes under the name rather than beside it: it is a sentence, not a value. */
  .menu-item.all {
    flex-direction: column;
    align-items: flex-start;
    gap: 1px;
    margin-top: 4px;
    padding-top: 9px;
    border-top: 1px solid var(--border-1);
    border-radius: 0 0 var(--radius-sm) var(--radius-sm);
  }
  .menu-item.all .menu-note {
    white-space: normal;
    line-height: var(--lh-snug);
  }
  /* Sits at the far end of the row. `margin-left: auto` on the group rather than on one of its
     members, so the three travel together. When the row wraps this lands flush right on the
     line it wraps to. */
  .arrange {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-left: auto;
    flex: none;
  }
  /* Surprise me is a glyph until the view has room for the word. 1100px of view is where the
     word stops costing the row its one line; see the query at the end of this block. */
  .surprise {
    padding: 0 7px;
  }
  .surprise .long {
    display: none;
  }
  /* The order, drawn as the button it is in the approved design and still a select, because
     there are eleven orders and a list is what a select is. `field-sizing` for the reason the
     More segment has it: "Recently updated" is half as long again as "Best match". */
  .order {
    appearance: none;
    field-sizing: content;
    flex: none;
    height: 28px;
    padding: 0 26px 0 10px;
    border: 1px solid var(--border-2);
    border-radius: 8px;
    background-color: var(--ground-4);
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    font-weight: 600;
    cursor: pointer;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 10 10' fill='none'%3E%3Cpath d='M2 3.5L5 6.5L8 3.5' stroke='%23948dab' stroke-width='1.7' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
    background-repeat: no-repeat;
    background-position: right 9px center;
    transition: border-color var(--t-fast) var(--ease);
  }
  .order:hover,
  .order:focus {
    border-color: var(--accent);
  }
  /* Error is a quiet card, not accent-coloured text: the accent budget is spent
     on primary actions and active states, not on status copy. */
  .error {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 0 24px 10px;
    padding: 9px 12px;
    background: var(--surface-1);
    border: 1px solid var(--hairline);
    border-radius: var(--radius);
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    line-height: var(--lh-prose);
    color: var(--text-2);
  }
  .error button {
    margin-left: auto;
    flex-shrink: 0;
    background: none;
    border: 1px solid var(--border-2);
    border-radius: var(--radius-sm);
    color: var(--text-2);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    padding: 4px 11px;
    cursor: pointer;
    transition:
      color var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .error button:hover {
    color: var(--text-1);
    border-color: var(--accent);
  }
  /* Matches Installed's and Asset Studio's empty line, so the three read as one idea. */
  .empty {
    padding: 24px 10px;
    color: var(--text-3);
    font-size: var(--fs-secondary);
    line-height: var(--lh-prose);
    max-width: 60ch;
  }
  .retry {
    margin-left: 8px;
    background: none;
    border: 1px solid var(--border-2);
    border-radius: var(--radius-sm);
    color: var(--text-2);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    padding: 3px 10px;
    cursor: pointer;
    transition:
      color var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .retry:hover {
    color: var(--text-1);
    border-color: var(--accent);
  }
  /* The gutter is padding on the scroller, so the scrollbar is at the edge of the view and the
     rows are inset from it. */
  .table {
    flex: 1;
    overflow-y: auto;
    padding: 0 24px 26px;
  }
  /* The row: a cover, the song, what the chart is, and the one action. One line while the view
     can afford it and two below that; see the container query at the end of this block.

     `minmax(0, 1fr)` on the song rather than a bare `1fr`: a grid track's automatic minimum is
     the widest thing in it, so a chart with a long title pushes the row wider than the box
     instead of ellipsising inside it, and the whole list then scrolls sideways. This is the
     rule that keeps Explore from doing that.

     The facts track is `auto`, so it is as wide as what the chart has and no wider: a chart
     with one instrument gives the rest to its title. The action track is fixed at the width of
     the widest state it can hold, so the three states line up down the list and the title does
     not move when one row is owned and the next is not. */
  .row {
    position: relative;
    display: grid;
    grid-template-columns: 44px minmax(0, 1fr) auto 112px;
    column-gap: 12px;
    align-items: center;
    padding: 9px 10px;
    margin-bottom: 2px;
    border-radius: var(--radius);
    cursor: pointer;
    /* On the row, not on `:hover`: declared only under the hover rule, the fade played on the
       way in and snapped on the way out. */
    transition: background var(--t-fast) var(--ease);
  }
  .row:hover,
  .card:hover {
    background: var(--ground-3);
  }
  /* The chart the panel beside the list is showing. A raised row and a bar down its leading
     edge, which is two signals: the bar is what a row hovered at the same moment does not have.
     Drawn as a pseudo-element and clipped by the row's own radius. */
  .row.current,
  .card.current {
    background: var(--ground-4);
    overflow: hidden;
  }
  .row.current::before,
  .card.current::before {
    content: '';
    position: absolute;
    inset: 0 auto 0 0;
    width: 3px;
    background: var(--accent);
  }
  /* An alternate version, under the row it is a version of. Indented by its cover rather than
     tinted: the rows have no rule between them any more, and a tint on a rounded row reads as a
     hover that got stuck. */
  .sub-row {
    padding-left: 34px;
  }
  .sub-row .name {
    font-weight: 500;
    color: var(--text-2);
  }
  /* What the tick box is positioned against, in both layouts. */
  .cover-cell,
  .art-cell {
    position: relative;
    display: block;
  }
  /* Fixed rather than aspect-ratio: a square that takes its height from its width is a square
     that changes the row's height when the column does, and rows of two heights are the thing
     the eye trips over when scanning a list. 44px, which is the size in the approved design. */
  .cover {
    width: 44px;
    height: 44px;
    border-radius: var(--radius-sm);
    object-fit: cover;
    display: block;
    background: var(--ground-4);
  }
  /* The tick box, over the corner of the cover and drawn only when it is wanted: under the
     pointer, on keyboard focus, or once it is ticked. Hidden by opacity so it stays in the tab
     order and focus is what brings it back; `display: none` would take it away from the
     keyboard altogether.

     16px, not the UA's 13: the tick has to be readable over album art. */
  .pick {
    position: absolute;
    top: 3px;
    left: 3px;
    z-index: var(--z-raised);
    margin: 0;
    width: 16px;
    height: 16px;
    cursor: pointer;
    accent-color: var(--accent);
    opacity: 0;
    transition: opacity var(--t-fast) var(--ease);
  }
  .card .pick {
    top: 8px;
    left: 8px;
  }
  .row:hover .pick,
  .card:hover .pick,
  .pick:focus-visible,
  .pick:checked {
    opacity: 1;
  }
  .song {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  /* `overflow: hidden` so the chips on this line clip against the cell rather than painting
     over the column beside it and dragging the whole list sideways, and a floor under the
     title below so the thing that gives way is a badge and not the chart's name. */
  .title,
  .c-title {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
    font-size: var(--fs-body);
    font-weight: 600;
    line-height: var(--lh-tight);
    color: var(--text-1);
  }
  /* The title is the row's own button, and the row around it is a plain container,
     because a button cannot hold the version toggle beside it. Pressing it puts the
     chart in the chart panel, which is what the row's own click does; the name is
     what it is called because the name is what it says. Reset to look like the text
     it replaced, and keep the ellipsis rules that were on that text: they are what
     makes a long title truncate instead of pushing the version chip out of the flex
     row. */
  .name {
    background: none;
    border: 0;
    padding: 0;
    font: inherit;
    color: inherit;
    text-align: left;
    cursor: pointer;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
    flex: 0 1 auto;
  }
  /* The marks after the title: what Chorus found wrong, and the rare flags. They keep their
     width while there is room and the title is what shortens, and they may never take more than
     the line less 100px, which is the room a title of about eight characters and a version chip
     need. Past that it is the marks that are cut, so a row always shows some of its title: a
     row carrying a version chip and two badges once measured a 0px one.

     A cap on this group rather than a floor under the name. The floor was `min-width: 64px`,
     and a title shorter than that was padded out to it, which left a gap between a short name
     and the marks that belong beside it. */
  .marks {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: none;
    max-width: calc(100% - 100px);
    overflow: hidden;
  }
  /* On a card the title shares its line with at most a version chip and the label of an
     alternate, and the label is the one that gives way. */
  .alt-badge {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .artist,
  .c-artist {
    font-size: var(--fs-secondary);
    line-height: var(--lh-tight);
    color: var(--text-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* What the chart is: who charted it, the instruments it has, how long it is. 14px between the
     three and 5px between the instrument chips, so the chips read as one group. */
  .facts {
    display: flex;
    align-items: center;
    gap: 14px;
    min-width: 0;
  }
  .mono {
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
  }
  /* The one fact with no bound on its length, so the one that gives way: capped, and able to
     shrink below the cap when the line is short. */
  .charter {
    flex: 0 1 auto;
    min-width: 0;
    max-width: 150px;
    padding: 4px 7px;
    border: 1px solid var(--border-1);
    border-radius: 5px;
    background: var(--ground-4);
    color: var(--text-2);
    line-height: var(--lh-flat);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .parts,
  .c-parts {
    display: flex;
    flex: none;
    gap: 5px;
  }
  /* Wide enough for a time under an hour and right-aligned, so the lengths line up down the
     list. A minimum rather than a width: a chart over an hour long takes what it needs. */
  .length {
    flex: none;
    min-width: 38px;
    text-align: right;
    line-height: var(--lh-flat);
    color: var(--text-3);
  }
  .act,
  .c-foot {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    min-width: 0;
  }
  /* One of these on every row that is not owned, so not the accent: ninety accent buttons down
     a list is a list with no primary action at all. Raised one step off the row instead. */
  .get {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 28px;
    padding: 0 10px;
    border: 1px solid var(--border-2);
    border-radius: 8px;
    background: var(--ground-4);
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition:
      background var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .get:hover,
  .get:focus-visible {
    background: var(--ground-5);
    border-color: var(--accent);
  }
  /* A statement where the button would be, because "you have this" is the answer to the
     question that button asks. Text and a tick, with no box around it: nothing here is to be
     pressed, and a box is what says press. */
  .owned {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    font-size: var(--fs-secondary);
    font-weight: 500;
    color: var(--text-3);
    white-space: nowrap;
  }
  /* Version chip: mono and quiet. A real <button> since the row stopped being one;
     appearance:none so the platform does not draw its own control underneath, and
     font-weight:inherit because the UA's `font: 400 …` shorthand would otherwise
     lighten it off the weight it inherits from the title line. */
  .ver-chip {
    appearance: none;
    display: inline-flex;
    font-weight: inherit;
    align-items: center;
    background: none;
    border: 1px solid var(--border-2);
    border-radius: 4px;
    padding: 0 4px;
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    color: var(--text-3);
    cursor: pointer;
    line-height: var(--lh-tight);
    flex-shrink: 0;
  }
  .ver-chip:hover {
    border-color: var(--accent);
    color: var(--text-1);
  }
  /* The flags that survived the cut, drawn like the version chip beside them: they label the
     chart, they are not something to press. `--lh-tight` and no vertical padding, so a chip on
     the title line is no taller than the title and the line does not grow around it: rows with
     a badge once measured 4px taller than rows without, which is a list that steps as you scan
     it. */
  .badge,
  .alt-badge {
    border: 1px solid var(--border-1);
    border-radius: 4px;
    padding: 0 4px;
    color: var(--text-3);
    font-weight: 400;
    line-height: var(--lh-tight);
    letter-spacing: var(--ls-caps);
    white-space: nowrap;
  }
  .badge {
    flex-shrink: 0;
    cursor: help;
  }
  .alt-badge {
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
  }
  /* What Chorus found wrong, as a glyph and a count. Quiet for a charting note, which is most
     of them and means the chart plays; the danger colour only for breakage. */
  .health {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
    font-weight: 400;
    line-height: var(--lh-tight);
    white-space: nowrap;
    color: var(--text-3);
    cursor: help;
  }
  .health.broken {
    color: var(--danger);
  }
  /* auto-fill rather than a declared track count: the window is resizable, so a
     fixed number of columns would either strand a gutter or overflow. */
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
    gap: 10px 8px;
  }
  .card {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
    padding: 8px;
    border-radius: var(--radius);
    cursor: pointer;
    transition: background var(--t-fast) var(--ease);
  }
  /* The background fills the box both for `.placeholder` (no art, or art that
     failed) and for a lazy image that has not decoded yet, so a card never
     flashes a transparent square as the grid scrolls. */
  .art {
    width: 100%;
    aspect-ratio: 1;
    border-radius: var(--radius-sm);
    object-fit: cover;
    display: block;
    margin-bottom: 5px;
    background: var(--ground-4);
  }
  .c-by {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    min-width: 0;
  }
  .c-charter {
    min-width: 0;
    font-size: var(--fs-caption);
    color: var(--text-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* The chips wrap on a card, which is narrower than five of them. Cards on one line of the
     grid are stretched to one height, and `margin-top: auto` on the foot pins the action to
     the bottom of each, so a line of cards has its buttons on one line whatever each one
     carries above it. */
  .c-parts {
    flex-wrap: wrap;
    margin-top: 4px;
  }
  .c-foot {
    justify-content: flex-start;
    margin-top: auto;
    padding-top: 6px;
  }
  /* The bar over the list. One line of the things that are about the answer rather than about
     the question: the count, what is being hidden, and what to do with what is ticked. It wraps
     rather than clips, because two of its children are sentences that only appear sometimes. */
  .rbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 14px;
    min-height: 28px;
    padding: 0 24px 8px;
    flex: none;
  }
  .found {
    font-size: var(--fs-secondary);
    color: var(--text-2);
  }
  .found b {
    font-family: var(--font-mono);
    font-weight: 500;
    color: var(--text-1);
  }
  .hidden-note {
    font-size: var(--fs-caption);
    color: var(--text-3);
  }
  /* What the far end of the bar says while nothing is ticked. It gives its place to the
     selection bar the moment something is. */
  .sel-hint {
    margin-left: auto;
    font-size: var(--fs-secondary);
    color: var(--text-3);
    white-space: nowrap;
  }
  /* A tick box drawn rather than an <input>, because this is a button: the control is 14px of
     mark with its word beside it, and the whole thing is the target. */
  .cbx {
    display: flex;
    align-items: center;
    gap: 7px;
    background: none;
    border: 0;
    padding: 0;
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    color: var(--text-2);
    cursor: pointer;
    transition: color var(--t-fast) var(--ease);
  }
  .cbx:hover,
  .cbx:focus {
    color: var(--text-1);
  }
  .cbx i {
    width: 14px;
    height: 14px;
    flex: none;
    display: grid;
    place-items: center;
    border: 1.5px solid var(--border-2);
    border-radius: 4px;
    transition:
      background var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .cbx[aria-pressed='true'] {
    color: var(--text-1);
  }
  .cbx[aria-pressed='true'] i {
    background: var(--accent);
    border-color: var(--accent);
  }
  /* The tick itself: two borders of a box, rotated. Drawn rather than a glyph so it is the same
     mark at the same weight whatever font the platform falls back to. */
  .cbx[aria-pressed='true'] i::after {
    content: '';
    width: 6px;
    height: 3px;
    border-left: 1.8px solid var(--text-1);
    border-bottom: 1.8px solid var(--text-1);
    transform: rotate(-45deg) translate(1px, -1px);
  }
  /* Pushed to the far end of the bar, and lit, because it is the one thing in the row that is
     an action rather than a reading. */
  .selbar {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-left: auto;
    padding: 2px 3px 2px 11px;
    background: var(--accent-dim);
    border: 1px solid var(--accent);
    border-radius: 8px;
  }
  .sel-count {
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    color: var(--text-1);
  }
  /* Both of these are sentences rather than chips, so they take the whole line under the bar
     instead of squeezing the buttons off the end of it. */
  .sel-note {
    flex-basis: 100%;
    font-size: var(--fs-secondary);
    color: var(--text-2);
  }
  .sel-error {
    flex-basis: 100%;
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    line-height: var(--lh-prose);
    color: var(--text-2);
  }
  .sel-btn {
    background: none;
    border: 1px solid var(--border-2);
    border-radius: var(--radius-sm);
    color: var(--text-2);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    padding: 3px 11px;
    cursor: pointer;
    transition:
      color var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .sel-btn:hover:not(:disabled) {
    color: var(--text-1);
    border-color: var(--accent);
  }
  .sel-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
  /* The one action the bar exists for; Clear stays a ghost beside it. Same
     gradient and weight as Detail's Download, because it is the same action. */
  .sel-btn.primary {
    border: 0;
    background: var(--accent-grad);
    color: var(--text-1);
    font-weight: 600;
  }
  .sel-btn.primary:hover:not(:disabled) {
    color: var(--text-1);
    filter: brightness(1.12);
  }
  .more-row {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: 12px 16px 20px;
  }
  .more {
    background: var(--ground-4);
    border: 1px solid var(--border-2);
    border-radius: 8px;
    color: var(--text-2);
    padding: 7px 18px;
    font-size: var(--fs-secondary);
    font-family: var(--font-ui);
    font-weight: 600;
    cursor: pointer;
    transition:
      color var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .more:hover {
    color: var(--text-1);
    border-color: var(--accent);
  }
  .more-note {
    margin: 0;
    max-width: 52ch;
    text-align: center;
    font-size: var(--fs-caption);
    line-height: var(--lh-prose);
    color: var(--text-3);
  }
  /* The two lines that report something the user's last action caused: filters dropped by a
     search, and a row that could not be queued. A wrapping flex row rather than a paragraph with
     buttons after it, so the actions stay attached to the sentence at any width: each is the
     only account the user gets of why the list changed. */
  .dropped,
  .row-error {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin: 0 24px 10px;
    max-width: 68ch;
    font-size: var(--fs-caption);
    line-height: var(--lh-prose);
    color: var(--text-3);
  }
  .dropped-action {
    appearance: none;
    background: var(--ground-4);
    border: 1px solid var(--border-2);
    border-radius: var(--radius-sm);
    font-size: var(--fs-caption);
    font-family: var(--font-ui);
    color: var(--text-2);
    padding: 2px 10px;
    cursor: pointer;
    white-space: nowrap;
    transition:
      border-color var(--t-fast) var(--ease),
      color var(--t-fast) var(--ease);
  }
  .dropped-action:hover,
  .dropped-action:focus {
    color: var(--text-1);
    border-color: var(--accent);
  }
  /* Off screen rather than `display: none`, which takes an element out of the accessibility tree
     along with the layout and would silence the live region entirely. */
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }
  /* Room for the word beside Surprise me's glyph, from the width at which it no longer costs
     the row its one line. */
  @container results (min-width: 1100px) {
    .surprise {
      padding: 0 10px;
    }
    .surprise .long {
      display: inline;
    }
  }
  /* Where what the chart is stops fitting beside the song and takes a line of its own under
     it. With five instruments and a long charter the facts and the action come to about 500px,
     so below 840px of view the song would be left under 250px on the rows that carry the most.
     Two lines hold from there down to the narrowest view the shell has.

     Every child is placed by hand rather than left to fall where it may: auto-placement runs in
     passes, and an item with a definite row and an automatic column is resolved in a different
     pass from one with neither. */
  @container results (max-width: 839px) {
    .row {
      grid-template-columns: 44px minmax(0, 1fr) 112px;
      row-gap: 7px;
    }
    .row .cover-cell {
      grid-area: 1 / 1 / 3 / 2;
      align-self: start;
    }
    .row .song {
      grid-area: 1 / 2 / 2 / 3;
    }
    .row .act {
      grid-area: 1 / 3 / 2 / 4;
    }
    .row .facts {
      grid-area: 2 / 2 / 3 / 4;
    }
  }
  /* The narrowest the view gets: 535px, at a 1121px window with the chart panel open. The two
     segmented controls alone are 606px at full size, so here the segments are tightened, the
     difficulties are drawn as the four letters the panel beside them uses, and the gutter is
     the 16px the rest of the app has. That is what keeps the header to two lines. The hint in
     the results bar goes too: it is a sentence, and the bar is one line. */
  @container results (max-width: 639px) {
    .filters {
      padding: 16px 16px 10px;
    }
    .rbar {
      padding: 0 16px 8px;
    }
    .table {
      padding: 0 16px 20px;
    }
    .dropped,
    .row-error,
    .error {
      margin-left: 16px;
      margin-right: 16px;
    }
    .seg-btn {
      padding: 0 7px;
    }
    .seg-btn.others {
      padding-right: 20px;
    }
    .seg-btn .long {
      display: none;
    }
    .seg-btn .short {
      display: inline;
    }
    .sel-hint {
      display: none;
    }
  }
</style>
