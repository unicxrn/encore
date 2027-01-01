<script lang="ts" module>
  export type ViewId =
    | 'home'
    | 'discover'
    | 'browse'
    | 'library'
    | 'setlists'
    | 'assets'
    | 'stats'
    | 'tools'
    | 'duplicates'
    | 'metadata'
    | 'settings'
</script>

<script lang="ts">
  import { onMount } from 'svelte'
  import { encore } from '../stores/bridge'
  import { appUpdate } from '../stores/app-update'
  import { arrived } from '../stores/discover'
  import { downloads } from '../stores/downloads'
  import { issueTally } from '../stores/issue-tally'
  import { scanProgress } from '../stores/scan'
  import { setlistCount } from '../stores/setlists'
  import { APP_VERSION } from '../../../../shared/constants'

  let {
    view,
    downloadsOpen,
    onNavigate,
    onToggleDownloads,
    onShowShortcuts
  }: {
    view: ViewId
    downloadsOpen: boolean
    onNavigate: (id: ViewId) => void
    onToggleDownloads: () => void
    onShowShortcuts: () => void
  } = $props()

  interface NavItem {
    view: ViewId
    label: string
    d: string
    /** Which of the four figures below belongs on this row, if any. */
    count?: CountId
  }

  /**
   * The four numbers a nav row can carry, and what each one costs to know.
   *
   * The rule they all obey: **a count is drawn only when it is greater than zero.** On every one
   * of these, a zero is at least as likely to mean "nothing has looked" as "there is none". An
   * unscanned catalog counts no charts; a library no check has finished on has no report. A nav
   * drawing the same glyph for both would be telling the user something it does not know, so it
   * draws none. An absent count claims nothing, which is the honest thing to claim.
   *
   * - `library` is `catalogCount({})`, the same call Home's hero makes, on the same channel. One
   *   indexed `SELECT COUNT(*)`, asked once on mount and again when a library scan stops. Nothing
   *   is asked per render.
   * - `issues` is the charts main's stored report finds broken. Main keeps the report in the
   *   catalog, checks by itself after every library scan and counts it in SQL, so the figure is
   *   there at launch for a library that has ever been checked, and is absent only until the
   *   first check finishes. stores/issue-tally.ts reads it off the health summary and carries
   *   the reasoning.
   * - `setlists` is how many setlists there are, off the store App loads once per launch. It costs
   *   one property read per render and no query at all: the list is already in memory so the
   *   chart panel can draw which setlists hold a chart, and this is a second reader of it. It
   *   counts setlists and not the charts in them, because the row names the destination rather
   *   than its contents.
   *
   * - `arrived` is how many of the artists the user is waiting for have charts now. Asked of
   *   Chorus once a launch, and only when somebody is waiting for one.
   *
   * The spare-copy count that sat beside Duplicates went with that row. Health's
   * Duplicates tile draws the count now.
   */
  type CountId = 'library' | 'issues' | 'setlists' | 'arrived'

  /** Charts in the catalog, or null before the count answers and after one that failed. */
  let libraryTotal = $state<number | null>(null)

  const countValues = $derived<Record<CountId, number | null>>({
    library: libraryTotal,
    issues: $issueTally?.brokenCharts ?? null,
    setlists: $setlistCount,
    arrived: $arrived.size
  })

  /**
   * What each figure means, said in words for the row's accessible name.
   *
   * Without this a screen reader gets "Library 1,204", which is a number with no unit attached.
   * The figure on screen is the same one; only the reading changes.
   */
  const COUNT_SAYS: Record<CountId, (n: number) => string> = {
    library: (n) => `${n.toLocaleString()} ${n === 1 ? 'chart' : 'charts'}`,
    issues: (n) => `${n} ${n === 1 ? 'chart is' : 'charts are'} broken`,
    setlists: (n) => `${n} ${n === 1 ? 'setlist' : 'setlists'}`,
    arrived: (n) => `${n} ${n === 1 ? 'artist' : 'artists'} you were waiting for`
  }

  /** The Health figure is a warning and is drawn as one; the others are quiet. */
  const isPill = (id: CountId): boolean => id === 'issues'

  function countOf(item: NavItem): { figure: string; says: string; pill: boolean } | null {
    if (item.count === undefined) return null
    const n = countValues[item.count]
    if (n === null || n <= 0) return null
    return {
      figure: n.toLocaleString(),
      says: COUNT_SAYS[item.count](n),
      pill: isPill(item.count)
    }
  }

  /**
   * Two groups, and the ORDER inside them is what `Mod+1…9` means. Settings, in the footer under
   * them, is the tenth and has `Mod+,`.
   *
   * SHORTCUT_VIEWS in shortcuts.ts is this list read top to bottom with Settings after it, pinned
   * against this component by its own test, so moving a row between groups is free and moving
   * one past another is not.
   *
   * The first group is the library and the ways into it; the second is the work done on it.
   * Three of the labels are newer than the ids beside them: `library` was Installed, `stats` was
   * Statistics and `tools` was Issues. The ids stayed because every view spells them in its
   * props, and a rename there would have changed nothing a user can see.
   *
   * Duplicates has no row. It is still a view, and Health carries the card that opens it: the
   * report it holds is a kind of health finding, and a row of its own had it competing with the
   * list it belongs to.
   *
   * `label` is written before `d` in every entry. WelcomeTour's test reads each glyph back out of
   * this source by looking for the path that follows a label, so an entry written the other way
   * round would hand it the next row's drawing.
   */
  const SECTIONS: { header: string; items: NavItem[] }[] = [
    {
      header: 'LIBRARY',
      items: [
        {
          view: 'home',
          label: 'Home',
          d: 'M4 11 12 4l8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z'
        },
        {
          view: 'discover',
          label: 'Discover',
          // A compass: somewhere to go, and not yet which song.
          d: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm3.6 5.4-2.1 5.1-5.1 2.1 2.1-5.1z',
          count: 'arrived'
        },
        {
          view: 'browse',
          label: 'Explore',
          d: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm9 16-3.6-3.6'
        },
        {
          view: 'library',
          label: 'Library',
          d: 'M4 5h16M4 10h16M4 15h10M4 20h7',
          count: 'library'
        },
        {
          view: 'setlists',
          label: 'Setlists',
          // Lines of a list with a note beside them. Not a heart and not a folder, because a
          // setlist is neither the charts you liked nor a place on disk.
          d: 'M4 6h11M4 12h11M4 18h7M18 8v9m0 0a2 2 0 1 1-2-2',
          count: 'setlists'
        },
        {
          view: 'stats',
          label: 'Insights',
          d: 'M4 20V10m6 10V4m6 16v-7m6 7H2'
        }
      ]
    },
    {
      header: 'MAINTAIN',
      items: [
        {
          view: 'tools',
          label: 'Health',
          // A shield: what the view reports is whether the library is sound.
          d: 'M12 3 5 6v5.5c0 4.4 3 8.3 7 9.5 4-1.2 7-5.1 7-9.5V6z',
          count: 'issues'
        },
        {
          view: 'assets',
          // "Assets" read as a second copy of the library; "Asset Studio" names the job.
          label: 'Asset Studio',
          // A picture in a frame, because art is the asset most charts are missing.
          d: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4'
        },
        {
          view: 'metadata',
          label: 'Metadata',
          // A pencil over lines of text: the fields it edits are the ones a row prints.
          d: 'M4 7h9M4 12h6M4 17h5m6.5-1.5L20 10l-2-2-4.5 5.5L13 17z'
        }
      ]
    }
  ]

  /**
   * The Downloads row, and what it has to say while something is coming down.
   *
   * Every figure here is counted off the queue the downloads panel lists, so the row and the
   * panel it opens cannot disagree. The queue keeps what has finished until the user clears it,
   * and runs as many at once as the setting allows, which is why the sentence is "3 of 7 done"
   * and not "downloading 3 of 7": the second is an ordinal, and with three running side by side
   * there is no third. Failed and cancelled items are left out of both numbers, since they are
   * neither downloaded nor about to be.
   *
   * "done" and not "downloaded" on screen, and that is a measurement rather than a taste. The
   * label shares 145px with the glyph and the percent, which leaves it 113: "3 of 7 downloaded"
   * fills that to the pixel and "12 of 30 downloaded" is ellipsised. The short word fits a queue
   * of four figures on both sides. The row's accessible name says "downloaded" in full.
   *
   * `percent` is the whole batch and not the item in front. A running item with no percent yet
   * counts as nothing done, so the bar starts where the finished items put it and only moves
   * forward.
   *
   * Null while nothing is running or waiting, which is the count rule the nav rows follow said
   * for a row with more than a figure: an idle queue draws a plain row and claims nothing.
   */
  const downloading = $derived.by(() => {
    let left = 0
    let finished = 0
    let partial = 0
    for (const item of $downloads) {
      if (item.status === 'running' || item.status === 'queued') {
        left += 1
        if (item.status === 'running') partial += item.percent ?? 0
      } else if (item.status === 'done') {
        finished += 1
      }
    }
    if (left === 0) return null
    const total = finished + left
    return {
      left,
      finished,
      total,
      percent: Math.min(100, Math.max(0, Math.round((finished * 100 + partial) / total)))
    }
  })

  /**
   * Encore's own next release: one line for every state, and whether it is worth lighting up.
   *
   * `line` is the whole sentence, and it is always somewhere: on the Settings row as its tooltip
   * and in the polite status region above that row. `label` and `figure` are the same sentence
   * cut in two for the lit strip, which has 150px and sets the version in the mono face.
   *
   * Three of the seven states are Encore holding a release for the user: one offered, one coming
   * down, one waiting to be installed. Those are `waiting`, and they are the only ones drawn. The
   * other four have nothing to press, and the footer used to spend two lines of capitals on them
   * on every launch; they are said quietly now and Settings has the row that owns them.
   *
   * `appUpdate` is cast from the bridge rather than parsed (see the store), so a payload whose
   * `state` is not one of the seven the union names is reachable, not impossible. It says so
   * instead of rendering an empty line, which is how this was found: the offscreen measurement
   * script's fake bridge answered `{ state: 'idle' }`, a string where the union has an object.
   * `.kind` on a string is undefined, which lands in `default` and is not one of the three.
   */
  interface UpdateSays {
    line: string
    label: string
    figure: string | null
    waiting: boolean
  }
  const quiet = (line: string): UpdateSays => ({ line, label: line, figure: null, waiting: false })
  const lit = (line: string, label: string, figure: string | null): UpdateSays => ({
    line,
    label,
    figure,
    waiting: true
  })

  const update = $derived.by((): UpdateSays => {
    const state = $appUpdate?.state
    if (state === undefined) return quiet('Update …')
    switch (state.kind) {
      case 'idle':
        return quiet('Updates not checked')
      case 'checking':
        return quiet('Checking for updates')
      case 'current':
        return quiet('Up to date')
      case 'available':
        return lit(`Update ${state.version} available`, 'Update available', state.version)
      case 'downloading':
        return state.percent === null
          ? lit('Downloading update', 'Downloading update', null)
          : lit(`Downloading update ${state.percent}%`, 'Downloading update', `${state.percent}%`)
      case 'ready':
        return lit(`Update ${state.version} ready`, 'Update ready', state.version)
      case 'error':
        return quiet('Update check failed')
      default:
        return quiet('Update state unknown')
    }
  })

  /**
   * How many charts the catalog holds.
   *
   * `catalogCount({})` is what Home's hero asks for the same figure, on the same channel: this is
   * a second reader of one question, not a second way to ask it. A failure leaves the number null
   * and the row draws nothing, which is right: a sidebar that answered a failed count with 0
   * would be reporting an empty library.
   */
  async function readLibraryTotal(): Promise<void> {
    try {
      libraryTotal = await encore().catalogCount({})
    } catch {
      libraryTotal = null
    }
  }

  /**
   * A scan that has stopped has moved the catalog under this number, so it is re-asked.
   *
   * 'canceled' counts along with 'done' for the reason the scan store gives: a cancelled scan
   * keeps every row it wrote. The `mounted` guard is what stops an already-settled status from
   * firing a second read on top of the one onMount does.
   */
  let mounted = false
  $effect(() => {
    const status = $scanProgress?.status
    if (mounted && (status === 'done' || status === 'canceled')) void readLibraryTotal()
  })

  onMount(() => {
    void readLibraryTotal()
    mounted = true
  })
</script>

<!-- Named because it is not the only navigation landmark a screen reader will
     find in this window, and "navigation" twice over is no help to anyone. -->
<nav class="sidebar" aria-label="Sections">
  <!-- The mark from build/logo/encore-small.svg: the strike bar and the five frets, on the
       rounded square the icon files paint behind them. The tile is the accent rather than the
       icon's near-black ground, so the bar is white at half strength rather than the file's
       #4b4270, which was picked for that ground and is invisible on violet.

       This is the only place the real mark appears in the app; everywhere else the brand is the
       word. Decorative: the word beside it is the name. -->
  <div class="brand">
    <span class="mark-tile" aria-hidden="true">
      <svg class="mark" viewBox="17 80 116 24">
        <rect x="17" y="97" width="116" height="5" rx="2.5" fill="rgba(255, 255, 255, 0.5)" />
        <rect x="19" y="82" width="20" height="15" rx="7" fill="#35c759" />
        <rect x="42" y="82" width="20" height="15" rx="7" fill="#ff453a" />
        <rect x="65" y="82" width="20" height="15" rx="7" fill="#ffd60a" />
        <rect x="88" y="82" width="20" height="15" rx="7" fill="#0a84ff" />
        <rect x="111" y="82" width="20" height="15" rx="7" fill="#ff9f0a" />
      </svg>
    </span>
    <span class="wordmark">Encore</span>
  </div>

  <!-- Which game's library this is, said once. It is a label and not a control, and that is the
       whole point of drawing it this way: Encore reads Clone Hero's folders, score files and
       checksum and nothing else's, so there is one answer and nothing to choose between. The two
       tiles this replaced offered YARG as a disabled half of a switcher, which spent 64px of the
       column on a choice that did not exist. It has the box of a control so that it can become
       one, a menu in this same place, on the day a second game is supported; until then it has
       no chevron, no pointer and no role, because each of those would be promising a menu. -->
  <div class="library" title="Encore reads Clone Hero libraries">
    <span class="library-dot" aria-hidden="true"></span>
    <span class="library-name">Clone Hero</span>
  </div>

  <!-- The list is the scroller and the blocks either side of it are not, so the footer is on
       screen at every window height and what would give way in a short one is the middle.
       Measured (scripts/measure-sidebar.mjs): at the 600px window minimum all eight rows are
       whole with nothing to scroll, in every state the footer has, where the column this
       replaced showed five of eleven. -->
  <div class="navwrap">
    {#each SECTIONS as section (section.header)}
      <!-- The visible header names the group, so it is pointed at rather than duplicated into
           an aria-label. Without this the two headers are decoration and the sidebar is one
           flat run of buttons. -->
      <div class="section" role="group" aria-labelledby="sidebar-{section.header}">
        <div class="section-header" id="sidebar-{section.header}">{section.header}</div>
        {#each section.items as item (item.view)}
          {@const count = countOf(item)}
          <!-- A view is a destination, so the active one is `aria-current="page"`, not
               `aria-selected`, which only means anything inside a tablist or a listbox. -->
          <button
            class="item"
            class:active={view === item.view}
            aria-current={view === item.view ? 'page' : undefined}
            aria-label={count === null ? undefined : `${item.label}, ${count.says}`}
            title={count === null ? undefined : count.says}
            onclick={() => onNavigate(item.view)}
          >
            <!-- Decorative: every item's name is the text beside the glyph. -->
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.7"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d={item.d} />
            </svg>
            <!-- The label is its own box so it can ellipsise against the figure beside it rather
                 than pushing it out of the column. -->
            <span class="label">{item.label}</span>
            <!-- aria-hidden because the row's own `aria-label` already reads the figure with its
                 unit attached; announced here as well it would be a bare number after a noun. -->
            {#if count !== null}
              <span class="count" class:pill={count.pill} aria-hidden="true">{count.figure}</span>
            {/if}
          </button>
        {/each}
      </div>
    {/each}
  </div>

  <div class="foot">
    <!-- Not a destination: it opens a panel over the app, so its state word is `aria-expanded`
         and never `aria-current`. The classes split the same way. `active` is the page marker
         and this row never carries it; `open` is the panel's own state. The row used to borrow
         `active` while the panel was open, so on Health or Settings two rows lit identically and
         a sighted user had no way to tell the page from the panel.

         The name always begins "Downloads", whatever the row is drawing, so a screen reader and
         every caller that asks for the row by name find one control whether or not a queue is
         running. The progress is in the name as well, in words. -->
    <button
      class="item downloads"
      class:busy={downloading !== null}
      class:open={downloadsOpen}
      aria-expanded={downloadsOpen}
      aria-label={downloading === null
        ? undefined
        : `Downloads, ${downloading.finished} of ${downloading.total} downloaded, ${downloading.left} still to download`}
      title={downloading === null ? undefined : `${downloading.left} still to download`}
      onclick={() => onToggleDownloads()}
    >
      <span class="downloads-line">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M12 4v11m0 0 4-4m-4 4-4-4M5 20h14" />
        </svg>
        {#if downloading === null}
          <span class="label">Downloads</span>
        {:else}
          <span class="label">{downloading.finished} of {downloading.total} done</span>
          <span class="count" aria-hidden="true">{downloading.percent}%</span>
        {/if}
      </span>
      <!-- Decorative: the percent beside the sentence is the same number, and the row's name
           says the sentence. A bar that also announced itself would be a third telling. -->
      {#if downloading !== null}
        <span class="bar" aria-hidden="true">
          <span class="bar-fill" style:width="{downloading.percent}%"></span>
        </span>
      {/if}
    </button>

    <!-- One region for all seven update states, always here, so the change from one to the next
         is announced whether or not anything is drawn. Polite: it rewrites itself when the
         startup check answers, which is seconds after mount and nowhere near the user's
         attention. What it holds is a button in the three states with something to act on and a
         line nobody sees in the other four. -->
    <div class="update-slot" role="status">
      {#if update.waiting}
        <!-- Goes to Settings, whose Updates row owns the percent, the failure and the Restart
             button. This strip is the pointer at that row and not a second copy of it. -->
        <button
          class="update"
          title="Open Settings, where the update is"
          onclick={() => onNavigate('settings')}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M12 4v11m0 0 4-4m-4 4-4-4M5 20h14" />
          </svg>
          <span class="update-label">{update.label}</span>
          {#if update.figure !== null}
            <span class="update-figure">{update.figure}</span>
          {/if}
        </button>
      {:else}
        <span class="unseen">{update.line}</span>
      {/if}
    </div>

    <div class="settings-row">
      <!-- The ninth destination, drawn in the footer because that is where a user looks for it.
           The version beside it is `aria-hidden` and said in the tooltip instead, with the
           update state after it: read as part of the name it would rename the row to
           "Settings 0.5.0" and every caller that asks for Settings would stop finding it. -->
      <button
        class="item"
        class:active={view === 'settings'}
        aria-current={view === 'settings' ? 'page' : undefined}
        title="Encore {APP_VERSION}. {update.line}"
        onclick={() => onNavigate('settings')}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path
            d="M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zm0-6v3m0 12v3M3 12h3m12 0h3M5.6 5.6l2.1 2.1m8.6 8.6 2.1 2.1m0-12.8-2.1 2.1M7.7 16.3l-2.1 2.1"
          />
        </svg>
        <span class="label">Settings</span>
        <span class="count" aria-hidden="true">{APP_VERSION}</span>
      </button>
      <!-- `?` opens the same sheet. This is here because a shortcut nobody can find is not a
           feature, and the sheet is the only place the nine digits above are written down. The
           key is in the tooltip rather than the label: `title` is only a fallback for the
           accessible name, so it adds the hint without renaming the button. -->
      <button
        class="keys"
        aria-label="Keyboard shortcuts"
        title="Keyboard shortcuts. Press ? anywhere"
        onclick={onShowShortcuts}
      >
        <span aria-hidden="true">?</span>
      </button>
    </div>
  </div>
</nav>

<style>
  /* No width here: the app shell's grid owns column 1, and a component that also declared one
     would be a second answer to the same question.

     The ground is --ground-2, one step above the window, so the column reads as a thing
     standing beside the content rather than as a region of the background. */
  .sidebar {
    background: var(--ground-2);
    border-right: 1px solid var(--hairline);
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow: hidden;
    padding: 0 10px 12px;
  }
  /* The sidebar runs to the window's top edge, so this block is beside the title bar rather
     than under it, and has to drag the window like the title bar does. It holds no control, so
     nothing inside needs `no-drag`. Its height matches row 1 of the shell, which is what keeps
     the wordmark's baseline level with the search field's. The negative margin runs the drag
     region out to the column's edges through the padding the column gives everything else. */
  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 50px;
    flex-shrink: 0;
    margin: 0 -10px;
    padding: 0 16px;
    -webkit-app-region: drag;
  }
  /* The tile the icon files paint. 28px square, and the accent gradient the primary buttons
     already use, so the mark is the same violet as everything else the app calls its own.

     No shadow under it: tokens.test.ts holds every component's box-shadow to one of the four
     --elev steps, all of which are black, and a violet glow is not a shadow anyway. */
  .mark-tile {
    width: 28px;
    height: 28px;
    flex-shrink: 0;
    border-radius: var(--radius-sm);
    background: var(--accent-grad);
    display: grid;
    place-items: center;
  }
  /* The viewBox is cropped to the frets and the bar (116x24 units). 19px wide inside a 28px
     tile leaves 4.5px of gradient either side. */
  .mark {
    width: 19px;
    height: 3.93px;
    display: block;
  }
  .wordmark {
    font-size: var(--fs-emphasis);
    font-weight: 700;
    line-height: var(--lh-flat);
    letter-spacing: var(--ls-tighter);
    color: var(--text-1);
  }
  /* -- which library -------------------------------------------------------- */
  /* The box of a control and none of its behaviour; the markup says why. `cursor: default` is
     the one line that matters: the hand over a box that does nothing is a broken promise. */
  .library {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 38px;
    flex-shrink: 0;
    margin-bottom: 8px;
    padding: 0 10px;
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
    background: var(--ground-3);
    cursor: default;
  }
  /* --success and not the accent. Violet in this column means "you are here" or "this is open";
     this dot says the library is the one being read, which is a state and not a selection. */
  .library-dot {
    width: 7px;
    height: 7px;
    flex-shrink: 0;
    border-radius: 50%;
    background: var(--success);
  }
  .library-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--fs-secondary);
    font-weight: 500;
    line-height: var(--lh-tight);
    color: var(--text-1);
  }
  /* -- the scroller ---------------------------------------------------------- */
  /* `min-height: 0` is what makes `flex: 1` mean "what is left" rather than "at least my
     content": without it a flex child refuses to shrink below its content and the footer is
     pushed off the bottom of the window instead of the list scrolling.

     One arrangement at every height. The column this replaced had two, switched by a media
     query at 940px, because its fixed blocks took 340px and a pinned footer left a 600px window
     with no nav rows at all. The blocks either side of the list take about 190px at rest now,
     so the footer can stay pinned at the window minimum and the list still fits whole above
     it. A short window tightens the spacing (see the last rule in this file) and
     changes nothing about which block scrolls.

     The negative margin and the padding that undoes it are for the focus ring. A scroller clips
     what it holds on both axes, and the ring is drawn 4px outside a row (2px of offset, 2px of
     line; see tokens.css), so a scroller exactly as wide as its rows cuts the ring's left and
     right sides off. Run out through the column's own padding, the scroller's edge is 10px
     past the rows and the ring is whole. The 4px under the last row is the same room below. */
  .navwrap {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: 0 -10px;
    padding: 0 10px 4px;
  }
  /* -- nav ------------------------------------------------------------------- */
  .section {
    display: flex;
    flex-direction: column;
    gap: 4px;
    flex-shrink: 0;
  }
  /* Exception: 0.14em, wider than --ls-caps. Two words set as labels over a list, in capitals
     at the smallest size the scale has; the extra tracking is what keeps them from reading as
     a ninth and tenth row. tokens.test.ts allows this one by name. */
  .section-header {
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    line-height: var(--lh-tight);
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--text-3);
    padding: 12px 8px 6px;
  }
  .item {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    height: 34px;
    flex-shrink: 0;
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-2);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    font-weight: 500;
    line-height: var(--lh-tight);
    text-align: left;
    padding: 0 10px;
    cursor: pointer;
    transition:
      background var(--t-fast) var(--ease),
      color var(--t-fast) var(--ease);
  }
  .item:hover {
    color: var(--text-1);
    background: var(--ground-3);
  }
  /* The page row: the top step of the ground scale, the label at full strength and a step
     heavier, and the glyph in the accent. No bar in the gutter any more. It was drawn at
     `left: -10px`, outside the row, to mark the page on a column whose rows had no fill worth
     the name; this fill is three steps off the column and needs no second mark. */
  .item.active {
    background: var(--ground-5);
    color: var(--text-1);
    font-weight: 600;
  }
  .item svg {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
    color: var(--text-3);
  }
  .item:hover svg {
    color: var(--text-2);
  }
  .item.active svg {
    color: var(--accent-text);
  }
  /* The label gives way, never the figure. `min-width: 0` is what lets it: without it a flex item
     refuses to shrink below its content and the count is pushed past the column's right edge
     instead.

     Measured rather than assumed (scripts/measure-sidebar.mjs): the row track is 191px and the
     padding, glyph and gap take 46 of them, so a label and a figure share 145px. The harness
     prints what every label has left beside a figure of each width, and the ellipsis this rule
     declares has nothing to do at any figure a library can reach. */
  .item .label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .item .count {
    margin-left: auto;
    flex-shrink: 0;
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    line-height: var(--lh-flat);
    /* So a figure changing from 999 to 1,000 does not shuffle the digits left of it. */
    font-variant-numeric: tabular-nums;
    font-weight: 400;
    color: var(--text-3);
  }
  /* Health alone. It is the only figure that is a report of something wrong, and it is drawn as
     a warning rather than as a tally. Dark text on --warning, which is the pairing tokens.css
     intends for that colour as a fill. */
  .item .count.pill {
    color: var(--ground-0);
    background: var(--warning);
    border-radius: 9px;
    padding: 2px 6px;
    font-weight: 500;
  }
  /* -- footer ---------------------------------------------------------------- */
  /* Out of the scroller: what the app is doing should not have to be scrolled to. The 8px above
     it and the 4px the scroller keeps under its last row are the 12px the list and the footer
     are never closer than, in a window short enough that the list has no slack of its own. */
  .foot {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    padding-top: 8px;
  }
  /* The Downloads row is a nav row with a second line it only has while something is coming
     down, so it stacks, and its height is its content's rather than the fixed 34px.

     The border is always there and usually transparent, so the row does not move by a pixel
     when it starts to matter. It is how the row says its panel is open: an accent outline, which
     is nothing the page row is. That row is a fill with no edge; this one is an edge with no
     fill, so the two cannot be mistaken for each other when both are lit, which they are
     whenever the panel is open. */
  .item.downloads {
    flex-direction: column;
    align-items: stretch;
    gap: 7px;
    height: auto;
    min-height: 34px;
    justify-content: center;
    border: 1px solid transparent;
    padding: 0 9px;
  }
  .downloads-line {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  /* Busy, it is a card: lifted, edged, and holding a bar. Idle, it is a row like the ones
     above it. The same control either way, so the panel is one click away in both. */
  .item.downloads.busy {
    padding: 9px;
    border-color: var(--border-1);
    border-radius: var(--radius);
    background: var(--ground-3);
    color: var(--text-1);
    font-weight: 600;
  }
  .item.downloads.busy svg {
    color: var(--accent-text);
  }
  .item.downloads.open {
    border-color: var(--accent);
    color: var(--text-1);
  }
  .item.downloads.open svg {
    color: var(--accent-text);
  }
  .bar {
    display: block;
    height: 4px;
    border-radius: 2px;
    background: var(--ground-5);
    overflow: hidden;
  }
  .bar-fill {
    display: block;
    height: 4px;
    border-radius: 2px;
    background: var(--accent);
    transition: width var(--t-med) var(--ease);
  }
  /* -- update ---------------------------------------------------------------- */
  /* The region takes no room of its own. In the four quiet states its one child is out of
     flow and the box is empty, which is why the footer spaces its rows with margins rather
     than a flex gap: a gap is paid either side of an empty item, and the Settings row would
     sit 8px under Downloads instead of 4. */
  .update-slot {
    flex-shrink: 0;
  }
  /* Read out, never drawn. Clipped rather than `display: none`, which would take it out of the
     accessibility tree and leave the live region with nothing to announce. `position: absolute`
     is what stops it costing the footer a row. */
  .unseen {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  /* Lit, and only ever drawn lit: accent border and an accent wash running off it, which is the
     treatment the footer card had in the same three states. It wraps rather than cutting a
     long version short, because a version the user cannot read is no version. */
  .update {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 6px;
    width: 100%;
    min-height: 34px;
    margin-top: 4px;
    border: 1px solid var(--accent);
    border-radius: var(--radius);
    background: linear-gradient(100deg, var(--accent-dim), var(--ground-3));
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    font-weight: 600;
    line-height: var(--lh-tight);
    text-align: left;
    padding: 6px 9px;
    cursor: pointer;
    transition: background var(--t-fast) var(--ease);
  }
  .update:hover {
    background: linear-gradient(100deg, var(--accent-dim), var(--ground-4));
  }
  .update svg {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
    color: var(--accent-text);
  }
  .update-figure {
    margin-left: auto;
    font-family: var(--font-mono);
    font-weight: 400;
    font-variant-numeric: tabular-nums;
    color: var(--accent-tint);
  }
  /* -- settings -------------------------------------------------------------- */
  .settings-row {
    display: flex;
    align-items: center;
    gap: 2px;
    margin-top: 4px;
  }
  .settings-row .item {
    flex: 1 1 auto;
    width: auto;
    min-width: 0;
  }
  /* A key cap, because the thing it opens is the list of keys and `?` is the key that opens it.
     Quiet until it is pointed at: it is the least used control in the column. */
  .keys {
    width: 26px;
    height: 26px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    border: 1px solid var(--border-2);
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-3);
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    line-height: var(--lh-flat);
    cursor: pointer;
    transition:
      border-color var(--t-fast) var(--ease),
      color var(--t-fast) var(--ease);
  }
  .keys:hover {
    border-color: var(--accent);
    color: var(--text-1);
  }
  /* -- a short window -------------------------------------------------------- */
  /* The footer is tallest when a queue is running under a lit update strip: 147px where it
     rests at 80, and that height comes out of the list. At full size the column then needs
     633px, so the 600px window minimum (src/main/index.ts) would put the last row behind a
     scroll for as long as a download took. Below 640px the column gives up 41px of air instead:
     2px a row, 1px a gap, 6px off each header, and 4px above the footer. Measured at 600px in
     that worst state, all eight rows are whole with 13px to spare. Nothing here shrinks type,
     and no row drops under 32px. */
  @media (max-height: 640px) {
    .navwrap,
    .section {
      gap: 3px;
    }
    .section-header {
      padding: 8px 8px 4px;
    }
    .section .item {
      height: 32px;
    }
    .foot {
      padding-top: 4px;
    }
  }
</style>
