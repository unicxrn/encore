<script lang="ts">
  import { onDestroy, tick } from 'svelte'
  import { SvelteSet } from 'svelte/reactivity'
  import { artUrl } from '../../../../shared/art'
  import type { Theme } from '../../../../shared/settings-defaults'
  import {
    buildSections,
    createLookup,
    moveActive,
    normalizeQuery,
    placePopup,
    POPUP,
    SETTLE_WAIT_MS,
    type Move,
    type PaletteActions,
    type PaletteChart,
    type PaletteContext,
    type PaletteRow,
    type Placement
  } from '../command-palette'
  import { matchShortcut, renderKeys, type ShortcutView } from '../shortcuts'
  import type { ChartTarget } from './Home.svelte'

  /**
   * The title bar's one field: it searches the library, hands a search to Chorus Encore, and
   * runs commands.
   *
   * What is listed, in what order and why is `command-palette.ts`, which has no DOM in it. This
   * file is the part that needs one: the field, the list that hangs from it, the keys and where
   * focus goes.
   *
   * ## The pattern
   *
   * An editable combobox with a listbox popup and list autocomplete, as the ARIA Authoring
   * Practices describe it, with the first suggestion selected automatically. Four things follow
   * from that and are easy to get wrong by improvising:
   *
   * - DOM focus never leaves the field. The highlighted row is named by
   *   `aria-activedescendant`, so a screen reader announces it while the caret stays where the
   *   typing is. No row is ever focused, which is also what makes "typing never loses focus"
   *   true by construction rather than by care.
   * - `aria-expanded` says whether the list is there, and `aria-controls` names it only while
   *   it is, because the list is not in the document otherwise.
   * - The rows are `option`s inside `group`s inside the `listbox`, each group named by its
   *   heading. The highlighted one carries `aria-selected`.
   * - Left, Right, Shift+Home and every other editing key are the field's. Only the keys the
   *   pattern gives to the list are taken, and only while the list is open.
   *
   * Home and End move the highlight to the first and last row. The pattern allows that or moving
   * the caret, and a field that holds one short phrase needs the list more than it needs a key
   * for the start of the line.
   *
   * ## Keys act on a list that has stopped moving
   *
   * The commands and the Chorus row are known the instant a letter is typed. The library's
   * charts arrive a moment later and are the first section, so their arrival moves every row
   * under them. A key that acted during that moment would act on a row that is about to be
   * somewhere else: type a word, press Enter a tenth of a second later, and whether a chart
   * opened or Chorus was searched would depend on which of the two got there first.
   *
   * So Down, Up, Home, End and Enter are held while the library has been asked and has not
   * answered, and replayed in order the moment it does. The wait skips what is left of the
   * debounce and is bounded by `SETTLE_WAIT_MS`, after which the keys act on the list as it
   * stands and the late answer is disowned. From then until the text changes, nothing can change
   * the rows. That is the whole of the rule that the list never reorders under the cursor: the
   * rows are a function of the text and of one answer, and a key waits for the answer.
   *
   * ## It traps nothing
   *
   * The list is not a dialog and holds no focus. Escape closes it and puts focus back where it
   * was before the field took it. A click outside closes it and lets the click do what it was
   * for; if that left focus nowhere, it goes back the same way. Tab moves on and the list closes
   * behind it. Closing always empties the field: text left in it would read as a filter that is
   * still applied, and nothing is.
   *
   * ## What it is told and what it tells
   *
   * Everything arrives as a prop and everything leaves as a callback, so this component reads
   * no store and calls no channel. `searchLibrary` is the catalog query; `conditions` is the facts
   * that decide whether a command can run; the rest are what choosing a row does. App calls
   * `open()` for Mod+K.
   */
  interface Props {
    /** The library search. Its answer is checked before a row is drawn from it. */
    searchLibrary: (text: string, limit: number) => Promise<unknown>
    /** What decides whether a command can run. Named for what it is, and not `context`, which
     *  is one of the options Svelte's own `mount` takes. */
    conditions: Omit<PaletteContext, 'canImport'>
    actions: PaletteActions
    onNavigate: (view: ShortcutView) => void
    onSelectChart: (target: ChartTarget) => void
    onSearchChorus: (text: string) => void
    onSetTheme: (theme: Theme) => void
  }

  let {
    searchLibrary,
    conditions,
    actions,
    onNavigate,
    onSelectChart,
    onSearchChorus,
    onSetTheme
  }: Props = $props()

  const uid = $props.id()
  const listId = `${uid}-list`

  // Read once and passed in, so `renderKeys` stays pure. See ShortcutSheet for why this and not
  // userAgentData.
  const platform = typeof navigator === 'undefined' ? '' : navigator.platform
  const hint = renderKeys('Mod K', platform).join(' ')

  let root = $state<HTMLElement | null>(null)
  let input = $state<HTMLInputElement | null>(null)
  let list = $state<HTMLElement | null>(null)

  let text = $state('')
  let expanded = $state(false)
  let charts = $state.raw<PaletteChart[]>([])
  let chartsFor = $state('')
  let libraryFailed = $state(false)
  /** Null means the highlight is where it starts: on the first row, whatever that row is. */
  let activeId = $state<string | null>(null)
  let place = $state.raw<Placement>({ left: 0, width: POPUP.width, maxHeight: POPUP.maxHeight })
  /** Covers that would not load, so their rows fall back to the placeholder. */
  const brokenArt = new SvelteSet<string>()

  // Not state: nothing is drawn from these.
  /** Whether the rows on screen are the final ones for the text in the field. */
  let settled = true
  /** The text the library was last asked for. */
  let asked = ''
  let held: (Move | 'run')[] = []
  let waitTimer: ReturnType<typeof setTimeout> | null = null
  /** What had focus before the field took it, which is where Escape puts it back. */
  let opener: HTMLElement | null = null
  let pointer = { x: -1, y: -1 }

  const sections = $derived(
    buildSections({
      text,
      charts,
      chartsFor,
      context: { ...conditions, canImport: actions.importCharts !== undefined }
    })
  )
  const rows = $derived(sections.flatMap((section) => section.rows))
  const position = $derived(new Map(rows.map((row, i) => [row.id, i])))
  const active = $derived(rows.find((row) => row.id === activeId) ?? rows[0] ?? null)

  const optionId = (row: PaletteRow): string => `${uid}-option-${position.get(row.id) ?? 0}`

  const lookup = createLookup({
    search: (query, limit) => searchLibrary(query, limit),
    onAnswer: (answer) => {
      charts = answer.charts
      chartsFor = answer.text
      libraryFailed = answer.failed
      settle()
    }
  })

  function stopWaiting(): void {
    if (waitTimer !== null) clearTimeout(waitTimer)
    waitTimer = null
  }

  /** The rows are final. Anything held is replayed on them, in the order it was pressed. */
  function settle(): void {
    settled = true
    stopWaiting()
    // A highlight the pointer put somewhere stays on that row if the row survived. One that was
    // never moved is on the first row, and the first row may just have changed, so show it.
    if (activeId === null && list !== null) list.scrollTop = 0
    const steps = held
    held = []
    for (const step of steps) apply(step)
  }

  /** The library did not answer in time. Disown it, and let the keys through. */
  function giveUp(): void {
    waitTimer = null
    lookup.cancel()
    libraryFailed = true
    settle()
  }

  function apply(step: Move | 'run'): void {
    if (step === 'run') {
      if (active !== null) run(active)
      return
    }
    activeId = moveActive(
      rows.map((row) => row.id),
      active?.id ?? null,
      step
    )
    void reveal()
  }

  /** A key for the list: now if the list is final, and when it is if it is not. */
  function press(step: Move | 'run'): void {
    if (settled) {
      apply(step)
      return
    }
    held.push(step)
    lookup.flush()
    if (waitTimer === null) waitTimer = setTimeout(giveUp, SETTLE_WAIT_MS)
  }

  /**
   * Scroll the highlighted row into view, after the rows it may have just joined are drawn.
   *
   * The two ends go to the ends of the scroller rather than to the row, so the first row brings
   * its section heading with it and the last one its padding. `scrollIntoView` is absent in
   * jsdom, which is why it is called through `?.`.
   */
  async function reveal(): Promise<void> {
    await tick()
    if (active === null || list === null) return
    const at = position.get(active.id) ?? 0
    if (at === 0) list.scrollTop = 0
    else if (at === rows.length - 1) list.scrollTop = list.scrollHeight
    else document.getElementById(optionId(active))?.scrollIntoView?.({ block: 'nearest' })
  }

  function measure(): void {
    if (root === null) return
    place = placePopup(root.getBoundingClientRect(), {
      width: window.innerWidth,
      height: window.innerHeight
    })
  }

  function expand(): void {
    if (expanded) return
    measure()
    expanded = true
  }

  /** Give focus back to what had it, or to nothing if that has gone. */
  function giveFocusBack(to: HTMLElement | null): void {
    if (to !== null && to.isConnected && to !== input) to.focus()
    else input?.blur()
  }

  /**
   * Close the list and empty the field. Returns what had focus before, for the one caller that
   * gives it back later than this.
   *
   * The opener is forgotten here because it belongs to one opening. Kept, it would be where
   * Escape sent focus the next time the field was clicked from nowhere.
   */
  function close(restore: boolean): HTMLElement | null {
    const back = opener
    opener = null
    expanded = false
    text = ''
    charts = []
    chartsFor = ''
    libraryFailed = false
    activeId = null
    held = []
    settled = true
    asked = ''
    stopWaiting()
    lookup.cancel()
    if (restore) giveFocusBack(back)
    return back
  }

  /**
   * Open the palette: what App calls for Mod+K.
   *
   * The opener is taken before focus moves, and only when focus is actually moving. Called while
   * the field already has focus, what it had before that is still the right place to go back to.
   */
  export function open(): void {
    if (input === null) return
    const before = document.activeElement
    if (before !== input) {
      input.focus()
      opener = before instanceof HTMLElement && before !== document.body ? before : null
    }
    expand()
    input.select()
  }

  function onFocus(event: FocusEvent): void {
    const from = event.relatedTarget
    // A focus with no origin while the list is open is the window coming back from another
    // application, and that must not forget where Escape is going to return to.
    if (from instanceof HTMLElement) opener = from
    else if (!expanded) opener = null
  }

  function onBlur(event: FocusEvent): void {
    if (!expanded) return
    const to = event.relatedTarget
    // Focus going to another element is Tab, or a click on a control: close, and leave focus
    // where it was sent. Focus going nowhere is the window losing focus, which closes nothing,
    // or a click on something unfocusable, which the pointer listener below answers.
    if (to instanceof Node && root !== null && !root.contains(to)) close(false)
  }

  function onInput(value: string): void {
    text = value
    expand()
    // New text is a new list: the highlight starts over and nothing pressed for the old one
    // carries across.
    activeId = null
    held = []
    stopWaiting()
    if (list !== null) list.scrollTop = 0
    const query = normalizeQuery(value)
    if (query === '') {
      lookup.cancel()
      asked = ''
      charts = []
      chartsFor = ''
      libraryFailed = false
      settled = true
    } else if (query !== asked) {
      asked = query
      settled = false
      lookup.request(query)
    }
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.isComposing) return
    // The two app shortcuts that reach a focused field. Mod+K with the list open closes it,
    // which is what makes the key a toggle; it is stopped here so App does not open it again.
    // Mod+digit navigates, in App, so the list goes and the event carries on up to it.
    const shortcut = matchShortcut(event)
    if (shortcut === 'focus-search' && expanded) {
      event.preventDefault()
      event.stopPropagation()
      close(true)
      return
    }
    if (shortcut !== null && shortcut.startsWith('go:') && expanded) {
      close(false)
      return
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return

    if (event.key === 'Escape') {
      if (!expanded) return
      // Stopped as well as prevented. App's own Escape closes the next thing down (the downloads
      // panel, then the chart page), and one press must close one thing.
      event.preventDefault()
      event.stopPropagation()
      close(true)
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      // On a closed list the first press opens it and moves nothing, as the pattern has it.
      if (!expanded) expand()
      else press(event.key === 'ArrowDown' ? 'next' : 'prev')
    } else if ((event.key === 'Home' || event.key === 'End') && expanded && !event.shiftKey) {
      event.preventDefault()
      press(event.key === 'Home' ? 'first' : 'last')
    } else if (event.key === 'Enter' && expanded) {
      event.preventDefault()
      press('run')
    }
  }

  /**
   * The pointer moved onto a row.
   *
   * `pointermove`, not `pointerenter`. When the keyboard scrolls the list, the rows travel under
   * a pointer that is sitting still, and an enter event fires for each one. Measured with the
   * handler on `pointerenter`: nine Downs from the fourth row ended on the sixth, because the
   * highlight kept going back to wherever the mouse was parked. On `pointermove` it ended on
   * the thirteenth, which is nine rows on.
   *
   * The comparison is a second guard and the measurement did not need it: this engine sent no
   * move for a pointer that had not moved. It is kept because that is the engine's choice and
   * not a promise, and a move at the coordinates of the last one is not a move whoever sent it.
   */
  function onHover(event: PointerEvent, row: PaletteRow): void {
    if (event.clientX === pointer.x && event.clientY === pointer.y) return
    pointer = { x: event.clientX, y: event.clientY }
    activeId = row.id
  }

  /**
   * Do what a row is for.
   *
   * Closed first, and focus put back first, so whatever the row opens finds the app as it was
   * before the palette: the shortcut sheet records the element to return to as it mounts, and
   * that has to be the user's and not this field.
   */
  function run(row: PaletteRow): void {
    close(true)
    if (row.kind === 'chart') onSelectChart({ kind: 'local', record: row.chart.record })
    else if (row.kind === 'chorus') onSearchChorus(row.text)
    else if (row.blocked !== null) onNavigate(row.blocked.fix)
    else if (row.command.run.kind === 'navigate') onNavigate(row.command.run.view)
    else if (row.command.run.kind === 'theme') onSetTheme(row.command.run.theme)
    else void actions[row.command.run.action]?.()
  }

  /**
   * While the list is open: close on a press outside it, and follow the window's size.
   *
   * Capture phase, so a control that stops its own pointer events still closes the list. The
   * press is not consumed. Its focus change, if it has one, happens after this handler returns,
   * so the question of whether it left focus nowhere is asked a task later.
   */
  $effect(() => {
    if (!expanded) return undefined
    const onDown = (event: PointerEvent): void => {
      if (root !== null && event.target instanceof Node && root.contains(event.target)) return
      const back = close(false)
      setTimeout(() => {
        const now = document.activeElement
        if (now === null || now === document.body || now === input) giveFocusBack(back)
      }, 0)
    }
    document.addEventListener('pointerdown', onDown, true)
    window.addEventListener('resize', measure)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('resize', measure)
    }
  })

  onDestroy(() => {
    stopWaiting()
    lookup.cancel()
  })

  const cover = (chart: PaletteChart): string | null =>
    chart.artMd5 !== null && !brokenArt.has(chart.artMd5) ? artUrl(chart.artMd5) : null

  const credit = (chart: PaletteChart): string =>
    [chart.artist, chart.charter].filter((part) => part !== '').join(' · ')

  const count = $derived(`${rows.length} ${rows.length === 1 ? 'result' : 'results'}`)
</script>

<!-- The root is the flex item App's title bar lays out, and the box the list is placed against.
     A double click on the bar maximises the window, so one that lands here stops here. -->
<div class="palette" bind:this={root} ondblclick={(event) => event.stopPropagation()} role="none">
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <!-- A press anywhere on the field is a press on the input: the glyph and the key cap are
       decoration around it. Prevented so the input keeps focus if it already has it. -->
  <div
    class="field"
    class:open={expanded}
    onpointerdown={(event) => {
      if (event.target !== input) {
        event.preventDefault()
        input?.focus()
      }
      expand()
    }}
  >
    <svg
      class="glyph"
      viewBox="0 0 24 24"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      stroke-width="1.7"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm9 16-3.6-3.6" />
    </svg>
    <input
      bind:this={input}
      type="text"
      role="combobox"
      aria-label="Search or run a command"
      aria-autocomplete="list"
      aria-expanded={expanded}
      aria-controls={expanded ? listId : undefined}
      aria-activedescendant={expanded && active !== null ? optionId(active) : undefined}
      autocomplete="off"
      autocapitalize="off"
      spellcheck="false"
      placeholder="Search your library and Chorus, or type a command"
      value={text}
      oninput={(event) => onInput(event.currentTarget.value)}
      onkeydown={onKeydown}
      onfocus={onFocus}
      onblur={onBlur}
    />
    <!-- aria-hidden for the reason App's old hint was: the field's label already names it, and
         the key is of no use to somebody who is already in the field. -->
    <kbd class="hint" aria-hidden="true">{hint}</kbd>
  </div>

  {#if expanded}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <!-- A press on the list must not take focus from the field: the rows are chosen by click,
         and the caret has to still be there afterwards. This is the pointer half of "typing
         never loses focus"; the keyboard half is that no row is focusable. -->
    <div
      class="popup"
      style:left="{place.left}px"
      style:width="{place.width}px"
      style:max-height="{place.maxHeight}px"
      onmousedown={(event) => event.preventDefault()}
    >
      <!-- `tabindex="-1"` is not decoration. A box that scrolls is a tab stop in this engine
           unless it says otherwise, so without it Tab went from the field to the list, which is
           inside the palette, and so neither closed it nor left it: the caret was gone and the
           list was still up. Measured with a real Tab in scripts/measure-command-palette.mjs. -->
      <div
        class="list"
        role="listbox"
        id={listId}
        aria-label="Results"
        tabindex="-1"
        bind:this={list}
      >
        {#each sections as section (section.id)}
          <div class="group" role="group" aria-labelledby="{uid}-{section.id}">
            <div class="group-label" role="presentation" id="{uid}-{section.id}">
              {section.label}
            </div>
            {#each section.rows as row (row.id)}
              <!-- svelte-ignore a11y_click_events_have_key_events -->
              <!-- The keys are on the combobox, which is where the pattern puts them: focus
                   never reaches an option. `tabindex="-1"` keeps it out of the tab order. -->
              <div
                class="row"
                class:active={row.id === active?.id}
                class:blocked={row.kind === 'command' && row.blocked !== null}
                role="option"
                id={optionId(row)}
                aria-selected={row.id === active?.id}
                tabindex="-1"
                onpointermove={(event) => onHover(event, row)}
                onclick={() => run(row)}
              >
                {#if row.kind === 'chart'}
                  {@const art = cover(row.chart)}
                  {#if art !== null}
                    <img
                      class="cover"
                      src={art}
                      alt=""
                      loading="lazy"
                      onerror={() => {
                        if (row.chart.artMd5 !== null) brokenArt.add(row.chart.artMd5)
                      }}
                    />
                  {:else}
                    <span class="cover placeholder"></span>
                  {/if}
                  <span class="words">
                    <span class="title">{row.chart.name}</span>
                    {#if credit(row.chart) !== ''}
                      <span class="sub">{credit(row.chart)}</span>
                    {/if}
                  </span>
                {:else if row.kind === 'chorus'}
                  <span class="mark">
                    <svg
                      viewBox="0 0 24 24"
                      width="15"
                      height="15"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.7"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm9 16-3.6-3.6" />
                    </svg>
                  </span>
                  <span class="words">
                    <span class="title">Search Chorus Encore for "{row.text}"</span>
                  </span>
                  <span class="aside">Opens Explore</span>
                {:else}
                  <span class="mark">
                    <svg
                      viewBox="0 0 24 24"
                      width="15"
                      height="15"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.7"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      aria-hidden="true"
                    >
                      <path d="m9 18 6-6-6-6" />
                    </svg>
                  </span>
                  <span class="words">
                    <span class="title">{row.command.title}</span>
                    {#if row.blocked !== null}
                      <span class="sub">{row.blocked.reason}</span>
                    {/if}
                  </span>
                  {#if row.current}
                    <span class="aside">Current</span>
                  {/if}
                  {#if row.command.shortcut !== null}
                    <span class="keys">
                      {#each renderKeys(row.command.shortcut, platform) as cap, i (i)}
                        <kbd>{cap}</kbd>
                      {/each}
                    </span>
                  {/if}
                {/if}
              </div>
            {/each}
          </div>
        {/each}
      </div>
      {#if libraryFailed && text.trim() !== ''}
        <p class="note">
          Your library could not be searched. Commands and Chorus Encore still work.
        </p>
      {/if}
    </div>
  {/if}
  <!-- Said to a screen reader and drawn for nobody: how many rows there are to arrow through,
       which the highlighted row alone does not tell them. -->
  <div class="status" role="status">{expanded ? count : ''}</div>
</div>

<style>
  /* The flex item in the title bar. The basis and the cap are the approved design's; the
     minimum is the old search field's, which is what the bar was measured to survive at the
     960px window. `no-drag` because the bar it sits in is the window's drag region. */
  .palette {
    position: relative;
    flex: 1 1 320px;
    min-width: 180px;
    max-width: 560px;
    -webkit-app-region: no-drag;
  }
  /* Recessed, on the well step of the ground scale, so the field reads as something to type
     into rather than as another button in a row of them. */
  .field {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 34px;
    padding: 0 8px 0 12px;
    border: 1px solid var(--hairline);
    border-radius: var(--radius);
    background: var(--ground-0);
    color: var(--text-3);
    cursor: text;
    transition: border-color var(--t-fast) var(--ease);
  }
  .field:hover,
  .field.open {
    border-color: var(--border-2);
  }
  /* The ring goes on the box the user sees as the field, not on the borderless input inside
     it. Same colour and width as everywhere else; only the target moves. */
  .field:has(input:focus-visible) {
    outline: 2px solid var(--focus-ring);
    outline-offset: 2px;
  }
  .glyph {
    flex: none;
  }
  input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: transparent;
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    text-overflow: ellipsis;
  }
  input:focus-visible {
    outline: none;
  }
  input::placeholder {
    color: var(--text-3);
  }
  kbd {
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    line-height: var(--lh-flat);
    color: var(--text-3);
    border: 1px solid var(--border-2);
    border-radius: 4px;
    padding: 3px 5px;
    white-space: nowrap;
  }
  .hint {
    flex: none;
    pointer-events: none;
  }

  /* Hung from the field. Its left edge, width and height are set from `placePopup`, because
     only arithmetic on the field's own box can keep it inside the window.

     One above the popover layer and not on it: the downloads panel is the app's other popover
     and comes later in the document, so at the same layer it would paint over this where the
     two meet in a short window. This is the one the user has just asked for. Still under every
     dialog, which is right: a dialog opening closes this first. */
  .popup {
    position: absolute;
    top: calc(100% + 6px);
    z-index: calc(var(--z-popover) + 1);
    display: flex;
    flex-direction: column;
    border: 1px solid var(--border-2);
    border-radius: var(--radius);
    background: var(--surface-2);
    box-shadow: var(--elev-3);
    overflow: hidden;
    -webkit-app-region: no-drag;
  }
  /* The scroller. `min-height: 0` is what lets a flex child be shorter than its content, which
     is the whole of "the list scrolls inside the palette". */
  .list {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 6px;
  }
  .group + .group {
    margin-top: 4px;
  }
  /* Same mono micro-caps as the shortcut sheet's group heads. */
  .group-label {
    padding: 7px 8px 5px;
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    font-weight: 500;
    letter-spacing: var(--ls-caps);
    text-transform: uppercase;
    color: var(--text-3);
  }
  .row {
    position: relative;
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 34px;
    padding: 5px 8px;
    border-radius: var(--radius-sm);
    color: var(--text-1);
    cursor: pointer;
  }
  /* The highlighted row: the top step of the ground scale, which tokens.css names for a
     selected row, and an accent bar at its leading edge. Both, because the fill alone is one
     step of lightness and this is the one mark a keyboard user steers by. It was --accent-dim,
     which the screenshots showed to be nearly the popover's own lightness on Violet: there on
     Midnight, all but invisible on the default theme. Every ink a row uses is measured on this
     step in tokens.css, so nothing changes colour when the highlight arrives.

     No hover rule: the pointer moves the same highlight the keys do, so there is one marked row
     and never two. */
  .row.active {
    background: var(--ground-5);
  }
  .row.active::before {
    content: '';
    position: absolute;
    left: 0;
    top: 7px;
    bottom: 7px;
    width: 3px;
    border-radius: 2px;
    background: var(--accent);
  }
  .row:focus-visible {
    outline: none;
  }
  /* One leading column for every kind of row, the width of a cover, so the titles of charts
     and of commands start on the same line down the list. */
  .cover,
  .mark {
    flex: none;
    width: 32px;
  }
  .cover {
    height: 32px;
    border-radius: 4px;
    object-fit: cover;
    background: var(--ground-5);
  }
  .mark {
    display: grid;
    place-items: center;
    color: var(--text-3);
  }
  /* `min-width: 0` on the flex child is what lets the title inside it ellipsise instead of
     pushing the row, and through it the list, wider than the palette. */
  .words {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .title,
  .sub {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .title {
    font-size: var(--fs-secondary);
    font-weight: 500;
  }
  .sub {
    font-size: var(--fs-caption);
    color: var(--text-2);
  }
  .row.blocked .title {
    color: var(--text-2);
  }
  .aside {
    flex: none;
    font-size: var(--fs-caption);
    color: var(--text-3);
    white-space: nowrap;
  }
  .keys {
    flex: none;
    display: flex;
    gap: 4px;
  }
  .keys kbd {
    color: var(--text-2);
    background: var(--ground-3);
  }
  .row.active .mark {
    color: var(--accent-hi);
  }
  .row.active.blocked .title {
    color: var(--text-1);
  }
  .note {
    flex: none;
    padding: 8px 14px 10px;
    border-top: 1px solid var(--border-2);
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-2);
  }
  /* In the accessibility tree and nowhere on screen. */
  .status {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
</style>
