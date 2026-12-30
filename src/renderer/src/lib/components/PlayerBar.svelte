<script lang="ts">
  import { onMount } from 'svelte'
  import { msToTime } from '../../../../shared/format'
  import { downloads } from '../stores/downloads'
  import { scanProgress } from '../stores/scan'
  import { settings } from '../stores/settings'
  import { LANE_CROP_STYLE, instrumentType } from '../preview/lane-skin'
  import {
    type NowPlaying,
    nowPlaying,
    playerError,
    playerRepeat,
    playerState,
    playerVolume,
    previewHost,
    previewInstrument,
    progress,
    queue,
    queueNeighbours,
    registerLane,
    seekTo,
    setPlayerVolume,
    skipNext,
    skipPrevious,
    togglePlay,
    toggleRepeat
  } from '../stores/preview-controller'
  import DownloadsPanel from './DownloadsPanel.svelte'
  import Highway from './Highway.svelte'
  import QueuePanel from './QueuePanel.svelte'

  // Bindable so App-level chrome (sidebar Downloads item) can toggle the panel too.
  let { open = $bindable(false) }: { open?: boolean } = $props()

  const active = $derived($downloads.filter((d) => d.status === 'running' || d.status === 'queued'))
  const running = $derived($downloads.find((d) => d.status === 'running'))

  /**
   * The states this bar can be in, which is what every control below is decided against.
   *
   *   idle      nothing loaded and nothing queued.
   *   loaded    a preview exists. It is on a surface (the chart panel or the chart page) or in
   *             the bar's own lane, and the bar drives it either way: there is one handle.
   *   waiting   a queue exists and is not what is loaded. Either a preview played by hand
   *             interrupted it, in which case that preview is loaded and the bar names it, or
   *             nothing is loaded and the bar names the entry the queue stopped on.
   *
   * The bar used to cede its play and seek to whichever surface held the preview, on the
   * reasoning that two transports over one handle is a duplication. That left it a title and an
   * empty middle in every state where it had a chart in it, which is the one place a transport
   * is on screen wherever the user goes. It drives the handle now, and the surfaces keep theirs:
   * they are two views of one player and cannot disagree, because both read the same stores.
   */
  const queued = $derived($queue.entries.length)
  const waiting = $derived(queued > 0 && !$queue.active ? $queue.entries[$queue.index] : null)
  const loaded = $derived($nowPlaying !== null)
  const hosting = $derived($previewHost === 'bar')

  /**
   * What the name group says: the chart that is loaded, or the one the queue is waiting on.
   *
   * A derived object, so it is one object for as long as neither source changes, which is what
   * the cover's failure below is pinned to.
   */
  const shown = $derived.by<NowPlaying | null>(() => {
    if ($nowPlaying) return $nowPlaying
    if (!waiting) return null
    return { title: waiting.title, artist: waiting.artist, artUrl: waiting.artUrl, track: '' }
  })
  /** Why the entry the queue stopped on is not playing, when the reason is that it would not load. */
  const stoppedOn = $derived(!loaded && waiting ? ($queue.failed.get(waiting.id) ?? null) : null)

  const isPlaying = $derived($playerState === 'playing')
  const isLoading = $derived(loaded && $playerState === 'loading')
  const isBroken = $derived(loaded && $playerState === 'error')
  // A waiting queue shows where it was interrupted, so the scrubber is not at zero under a
  // chart that is two minutes in. There are no times to go with it until the chart is loaded.
  const percent = $derived(loaded ? ($progress?.percent ?? 0) : waiting ? $queue.resumeAt : 0)
  const currentMs = $derived($progress?.currentMs ?? 0)
  const totalMs = $derived($progress?.totalMs ?? 0)

  /**
   * Why each control cannot act, or null when it can.
   *
   * Every control in this bar is drawn in every state, so that nothing moves when a chart
   * arrives, and a control that is drawn has to either act or say why not. These are the
   * sentences. Each is the control's `title` and its `aria-disabled`, never `disabled`:
   * Chromium suppresses every event on a disabled control, the tooltip included, so a reason
   * put on one is a reason nobody can read.
   */
  const playRefused = $derived.by<string | null>(() => {
    if (isLoading) return 'Loading the chart'
    if (isBroken) return `This preview did not load${$playerError ? `: ${$playerError}` : ''}`
    if (loaded || waiting) return null
    return 'Nothing to play. Press play on a chart.'
  })
  const previousRefused = $derived.by<string | null>(() => {
    if (isLoading) return 'Loading the chart'
    if (waiting) return null
    if (isBroken) return 'This preview did not load, so there is no start to go back to'
    return loaded ? null : 'Nothing is playing'
  })
  const nextRefused = $derived.by<string | null>(() => {
    if ($queueNeighbours.next !== null) return null
    if (queued === 0) return 'Nothing is queued after this'
    if (queued === 1) return 'This is the only chart in the queue'
    return 'This is the last chart in the queue. Repeat starts it again.'
  })
  const seekRefused = $derived.by<string | null>(() => {
    if (!loaded) return waiting ? 'Press play to pick the queue back up' : 'Nothing is playing'
    if (isLoading) return 'Loading the chart'
    if (isBroken) return 'This preview did not load'
    // The player reports no length until its first progress event, and a seek before that has
    // nothing to be a fraction of.
    return totalMs > 0 ? null : 'Loading the chart'
  })
  const laneRefused = $derived.by<string | null>(() => {
    if (hosting) return null
    if ($previewHost === 'surface') {
      return 'The lane is already on screen, where this preview was started'
    }
    return waiting ? 'Press play to pick the queue back up' : 'Nothing is playing in the bar'
  })

  /** What Previous will do, which is two different things. See `skipPrevious`. */
  const previousSays = $derived(
    queued > 1 ? 'Previous chart, or back to the start of this one' : 'Back to the start'
  )
  const repeatSays = $derived(
    queued > 1 ? 'Start the queue again when it ends' : 'Play the preview again when it ends'
  )

  // Local covers come from the art protocol, which answers 404 when a chart's md5 has no
  // cached file (cache cleared, or a sweep raced the catalog row) and 400 when the md5 is
  // malformed; both arrive here as a failed load, and both should show the bar's placeholder
  // rather than a broken-image glyph.
  //
  // The failure is pinned to the NowPlaying object it happened on, not to the URL: the bar is
  // mounted outside the view chain and lives for the whole session, so a URL-keyed flag would
  // stay dead until restart even after a rescan repaired the file. The controller publishes a
  // fresh object on every open, so pinning to it expires the failure at the next play,
  // including a replay of the same chart.
  //
  // `$state.raw` and not `$state`: plain `$state` deep-proxies the object it is assigned, and the
  // proxy is never `===` the raw object the store still holds, so the comparison below would be
  // true forever and the placeholder would never appear at all.
  let failedTrack = $state.raw<NowPlaying | null>(null)
  const art = $derived(shown && shown !== failedTrack ? shown.artUrl : null)

  // The live volume while a preview owns one, the stored volume otherwise; both are written only
  // by the controller. Writable so a drag lands at once, and re-derived the moment either source
  // moves: the preview element's own shortcuts (↑/↓/M) change the live value behind this
  // slider's back, settings load asynchronously after mount, and while PreviewPane is mounted its
  // slider sits beside this one and commits through the controller into settings. A bar that
  // stopped listening once touched would sit at its own last value while the pane moved on.
  let volume = $derived($playerVolume ?? $settings.previewVolume)

  function onSeekClick(e: MouseEvent): void {
    if (seekRefused !== null) return
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    if (rect.width === 0) return
    seekTo(Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) * 100)
  }

  /**
   * The scrubber from the keyboard: five seconds a press, which is the step the player's own
   * arrow keys take, and Home for the start.
   *
   * It is a `slider` to a screen reader and a slider answers the arrow keys, so this is what
   * makes the role true rather than a label on a thing only a mouse can use.
   */
  const SEEK_STEP_MS = 5000
  function onSeekKey(e: KeyboardEvent): void {
    if (seekRefused !== null || totalMs <= 0) return
    let to: number
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') to = currentMs - SEEK_STEP_MS
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') to = currentMs + SEEK_STEP_MS
    else if (e.key === 'Home') to = 0
    else return
    e.preventDefault()
    seekTo((Math.min(totalMs, Math.max(0, to)) / totalMs) * 100)
  }

  function onVolumeInput(value: number): void {
    volume = value
    setPlayerVolume(value, { persist: false })
  }

  function onVolumeCommit(): void {
    setPlayerVolume(volume)
  }

  // ─── the queue list ───────────────────────────────────────────────────────
  /**
   * The queue's panel and the downloads panel float in the same place, so one closes the other.
   *
   * Opening the queue clears `open`, which is App's and is what the sidebar's Downloads row
   * reads, so that row stops saying its panel is showing. Downloads opening, from either of the
   * two controls that can open it, closes this.
   */
  let queueOpen = $state(false)
  let queueButton = $state<HTMLButtonElement | null>(null)
  function toggleQueue(): void {
    queueOpen = !queueOpen
    if (queueOpen) open = false
  }
  $effect(() => {
    if (open) queueOpen = false
  })
  /**
   * Dismissed by Escape and by a press anywhere else, which is what a popover is. The bar has
   * to do this itself: it is mounted outside the view chain, so nothing above it knows this
   * panel exists and no navigation would close it.
   */
  $effect(() => {
    if (!queueOpen) return undefined
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') queueOpen = false
    }
    const onPress = (e: PointerEvent): void => {
      const at = e.target
      if (!(at instanceof Node)) return
      if (queueButton?.contains(at)) return
      if (at instanceof Element && at.closest('.playerbar .panel')) return
      queueOpen = false
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onPress)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', onPress)
    }
  })

  /** How many entries are marked as not loading, for the queue button to own up to. */
  const skipped = $derived($queue.failed.size)
  /**
   * The last chart that was stepped over, said once for a screen reader.
   *
   * The queue list keeps every reason beside its chart. This is the announcement, because a
   * queue that moves on silently is a chart missing from what somebody was listening to.
   */
  let announced = $state('')
  let seenFailures = 0
  $effect(() => {
    const failed = $queue.failed
    if (failed.size > seenFailures) {
      const [id, why] = [...failed].at(-1) as [string, string]
      const entry = $queue.entries.find((e) => e.id === id)
      announced = `Skipped ${entry?.title ?? 'a chart'}, which would not load: ${why}`
    }
    seenFailures = failed.size
  })

  // ─── the bar's own lane ───────────────────────────────────────────────────
  /**
   * Where the queue plays, and why the bar has a highway of its own.
   *
   * Playback is view-bound: the player element disposes itself when it leaves the document, so
   * a preview can only exist inside an element that is on the page. The chart panel and the
   * chart page each have one and each comes and goes with the screen. A queue has to outlive
   * both, or it stops when the user closes the panel or opens Settings. This element is the one
   * that does not go: the bar is mounted for the life of the window.
   *
   * It is always laid out, at the size it is shown at, and the Lane toggle only decides whether
   * it is visible. Hidden by `visibility`, never by `display`: the renderer measures its
   * element once when a chart loads, and an element that had no box at that moment draws
   * nothing when it is shown.
   *
   * Off until asked for, which is how the design draws it: a queue is something to listen
   * through while looking at something else, and the lane is one press away.
   */
  let laneEl = $state<HTMLDivElement | null>(null)
  let laneOn = $state(false)
  const laneShown = $derived(laneOn && hosting)
  // The still lane stands in until the player has something to draw, the same as on a surface.
  const laneDrawn = $derived(
    hosting && $playerState !== 'idle' && $playerState !== 'loading' && $playerState !== 'error'
  )
  onMount(() => (laneEl ? registerLane(laneEl) : undefined))
</script>

<footer class="playerbar">
  <!-- The three groups, in a box of their own so the box can be measured. The panels and the
       lane below are siblings of it and not children: a container is a containing block for
       anything positioned inside it, and all three of those must anchor to App's `.foot`. -->
  <div class="row">
    <!-- The same three-part shape whether a chart is loaded or not: a tile, a name, and a line
         under it. What it says with nothing loaded is what is true and where a preview comes
         from, in the slots it will use for the chart's own name the moment there is one. -->
    <div class="now">
      {#if shown}
        {#if art}
          <img class="art" src={art} alt="" onerror={() => (failedTrack = shown)} />
        {:else}
          <div class="art placeholder"></div>
        {/if}
        <div class="meta">
          <!-- The whole name is the tooltip, because the box is a fixed share of the bar and
               the longest real title does not fit in it below a wide window. -->
          <span class="title" title={shown.title}>{shown.title}</span>
          {#if stoppedOn !== null}
            <!-- The queue stopped here because this chart would not load and there was nowhere
                 further to go. Said in the bar, since nothing is playing to explain itself. -->
            <span class="line"
              ><span class="artist stopped" title={stoppedOn}>Would not load: {stoppedOn}</span
              ></span
            >
          {:else}
            <!-- Artist and track on one line, which is the design's arrangement. The artist is
                 the half that ellipsises and the track is pinned beside it, deliberately: the
                 title above already carries the song, so a long artist crowding out which
                 instrument and difficulty are playing would lose the only thing on this line
                 the rest of the bar does not say. -->
            <span class="line">
              <span class="artist">{shown.artist}</span>
              <span class="track-name">{shown.track}</span>
            </span>
          {/if}
        </div>
      {:else}
        <div class="art tile" aria-hidden="true">
          <svg viewBox="0 0 24 24"
            ><path d="M9 17V6.2l9-2v10.6" /><circle cx="6.6" cy="17.2" r="2.6" /><circle
              cx="15.6"
              cy="14.9"
              r="2.6"
            /></svg
          >
        </div>
        <div class="meta">
          <span class="title resting">Nothing playing</span>
          <span class="line"><span class="artist">Press play on a chart</span></span>
        </div>
      {/if}
    </div>

    <!-- Previous, play, next and repeat, then the scrubber between its two times. Every one of
         them is drawn in every state and none of them moves: what changes is whether it can
         act, and one that cannot says why in its tooltip. See the block of `Refused` values in
         the script for each sentence and the state it belongs to. -->
    <div class="transport">
      <button
        class="skip"
        aria-label="Previous"
        aria-disabled={previousRefused !== null}
        title={previousRefused ?? previousSays}
        onclick={() => previousRefused === null && skipPrevious()}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 6v12M19 6v12l-9-6z" /></svg>
      </button>
      <button
        class="play"
        aria-label={isPlaying ? 'Pause preview' : 'Play preview'}
        aria-disabled={playRefused !== null}
        title={playRefused ??
          (isPlaying ? 'Pause' : waiting && !loaded ? 'Play the queue' : 'Play')}
        onclick={() => playRefused === null && togglePlay()}
      >
        {#if isPlaying}
          <svg viewBox="0 0 24 24" aria-hidden="true"
            ><rect x="8" y="7" width="3" height="10" /><rect
              x="13"
              y="7"
              width="3"
              height="10"
            /></svg
          >
        {:else}
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6.5 17.5 12 9 17.5Z" /></svg>
        {/if}
      </button>
      <button
        class="skip"
        aria-label="Next"
        aria-disabled={nextRefused !== null}
        title={nextRefused ?? 'Next chart in the queue'}
        onclick={() => nextRefused === null && skipNext()}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 6v12M5 6v12l9-6z" /></svg>
      </button>
      <!-- Never refused, unlike its neighbours: it is a mode rather than an action, it outlives
           the chart it was armed on, and arming it before pressing Play is a thing to do. -->
      <button
        class="repeat"
        onclick={toggleRepeat}
        aria-pressed={$playerRepeat}
        title={repeatSays}
        aria-label="Repeat"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"
          ><path
            d="M17 3l3 3-3 3M4 12V9a3 3 0 0 1 3-3h13M7 21l-3-3 3-3M20 12v3a3 3 0 0 1-3 3H4"
          /></svg
        >
      </button>
      <span class="time">{totalMs > 0 ? msToTime(currentMs) : '0:00'}</span>
      <div
        class="seek"
        class:refused={seekRefused !== null}
        role="slider"
        tabindex="0"
        aria-label="Seek"
        aria-valuemin="0"
        aria-valuemax="100"
        aria-valuenow={Math.round(percent)}
        aria-valuetext={totalMs > 0
          ? `${msToTime(currentMs)} of ${msToTime(totalMs)}`
          : `${Math.round(percent)} percent`}
        aria-disabled={seekRefused !== null}
        title={seekRefused ?? undefined}
        onclick={onSeekClick}
        onkeydown={onSeekKey}
      >
        <div class="track"><div class="fill" style:--p={percent / 100}></div></div>
        <div class="knob" style:--p={percent / 100}></div>
      </div>
      <span class="time total">{totalMs > 0 ? msToTime(totalMs) : '0:00'}</span>
    </div>

    <div class="right">
      <!-- Always opens, even on an empty queue: the panel is what says the queue is empty and
           how it fills, which is more than a dimmed button could. The count is the whole
           queue and not what is left of it, so it is the number the panel's heading shows. -->
      <button
        class="chip"
        class:open={queueOpen}
        class:warn={skipped > 0}
        bind:this={queueButton}
        aria-expanded={queueOpen}
        aria-label={queued > 0 ? `Queue, ${queued.toLocaleString()} charts` : 'Queue'}
        title={skipped > 0
          ? `${skipped.toLocaleString()} in the queue would not load. Open it for the reasons.`
          : 'Show the queue'}
        onclick={toggleQueue}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"
          ><path d="M4 6h12M4 12h12M4 18h7m7-4v6m-3-3h6" /></svg
        >
        <span class="word">Queue</span>
        {#if queued > 0}<span class="count">{queued.toLocaleString()}</span>{/if}
      </button>
      <!-- Shows and hides the bar's own highway, which only has something in it while the
           queue is what is playing. A preview started from the chart panel or the chart page
           is drawn there, and cannot be drawn here as well. -->
      <button
        class="chip"
        class:on={laneShown}
        aria-pressed={laneShown}
        aria-label="Lane"
        aria-disabled={laneRefused !== null}
        title={laneRefused ?? (laneOn ? 'Hide the note highway' : 'Show the note highway')}
        onclick={() => laneRefused === null && (laneOn = !laneOn)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4 4 20h16L15 4zM7 14h10" /></svg>
        <span class="word">Lane</span>
      </button>
      <span class="vol-glyph" aria-hidden="true">
        <svg viewBox="0 0 24 24"><path d="M4 9v6h3.5L12 19V5L7.5 9zm12 .5a3.5 3.5 0 0 1 0 5" /></svg
        >
      </span>
      <input
        class="vol"
        type="range"
        min="0"
        max="100"
        step="1"
        value={volume}
        aria-label="Preview volume"
        oninput={(e) => onVolumeInput(Number(e.currentTarget.value))}
        onchange={onVolumeCommit}
      />
      <!-- The same panel the sidebar's Downloads row toggles, so the same state word
           (`aria-expanded`) and the same open-state visual (`.open`), off the same `open`
           that App binds both to. A glyph where there was a word: the sidebar row beside it
           already says "Downloads" in full, and the word is what this bar had no room for
           once it carried a transport. The name is still the word, for a screen reader. -->
      <button
        class="dl"
        class:open
        aria-expanded={open}
        aria-label={active.length
          ? `DOWNLOADING ${active.length}${running?.percent != null ? ` · ${running.percent}%` : ''}`
          : 'DOWNLOADS'}
        title="Downloads"
        onclick={() => (open = !open)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"
          ><path d="M12 4v10m0 0 3.5-3.5M12 14l-3.5-3.5M5 19h14" /></svg
        >
        {#if active.length}<span class="count">{active.length}</span>{/if}
      </button>
      {#if $scanProgress && $scanProgress.status === 'running'}
        <span class="scan"
          >SCAN {$scanProgress.percent != null
            ? `${$scanProgress.percent}%`
            : $scanProgress.phase.toUpperCase()}</span
        >
      {/if}
    </div>
  </div>

  <!-- The bar's own highway. Always in the document and always laid out, because it is where
       the queue plays whether or not anyone is looking at it; the Lane toggle is what makes it
       visible. `inert` while hidden, so the player element inside it cannot take focus or a
       keyboard shortcut from somewhere the user cannot see. -->
  <div
    class="lane"
    class:shown={laneShown}
    class:beside={open || queueOpen}
    inert={!laneShown}
    aria-hidden={!laneShown}
  >
    <!-- `fixed-dark`, like the chart panel's frame: a screen showing a game, dark in every
         theme. -->
    <div class="frame fixed-dark">
      <!-- The controller appends `<chart-preview-player>` here; Svelte never renders into it.
           Cropped the way the chart panel's frame is: see `LANE_CROP_STYLE`. -->
      <div class="viewport" style={LANE_CROP_STYLE} bind:this={laneEl}></div>
      <!-- The still lane, while a chart is being fetched and parsed. Only drawn while the lane
           is showing: hidden, it would be thirty shapes in the document that nobody sees. -->
      {#if laneShown}
        <div class="rest" class:gone={laneDrawn} style={LANE_CROP_STYLE}>
          <Highway
            state={$playerState === 'loading' ? 'opening' : 'rest'}
            type={instrumentType($previewInstrument)}
          />
        </div>
      {/if}
    </div>
  </div>

  <p class="announce" role="status">{announced}</p>

  <!-- Inside the footer, not after it, so each panel opens and closes with the bar's own
       state. Where they sit is App's business: a panel anchors to App's `.foot`, the box
       holding this bar AND the runtime error strip above it (see DownloadsPanel's `.panel`). -->
  {#if queueOpen}
    <QueuePanel onclose={() => (queueOpen = false)} />
  {/if}
  {#if open}
    <DownloadsPanel onclose={() => (open = false)} />
  {/if}
</footer>

<style>
  .playerbar {
    /* Row 3 of the app shell is 70px and this bar is what fills it. The number lives here
       rather than being inherited from the row, because the row is content-sized against this
       box: see App's `.foot`, where that is what lets the error strip appear without moving
       the bar. It is the same 70px with nothing loaded: a bar that grew when a chart started
       would resize the view above it on every Play. */
    height: 70px;
    flex-shrink: 0;
    background: var(--surface-1);
    border-top: 1px solid var(--hairline);
    /* Deliberately NOT `position: relative`: the downloads panel must anchor to App's `.foot`,
       not to this bar, or it lands on the runtime error strip. */
  }
  /* The measured box. `container-type` makes an element the containing block for anything
     positioned inside it, which is exactly what the comment above forbids of the bar, so the
     container is this row and the panels are its siblings.

     The three groups share it the way the design shares it: the name and the right-hand group
     take equal shares either side of a transport that takes twice as much, so the transport
     sits in the middle of the bar and stays there whatever is playing. A name box sized to its
     own text would slide the play button along the bar every time the chart changed. */
  .row {
    container-type: inline-size;
    display: flex;
    align-items: center;
    gap: 16px;
    height: 100%;
    padding: 0 16px;
  }
  /* 336px is the cover, its gap and the 282px the longest real title measures (47 characters,
     "Untouched (live for Like A Version) (Harmonies)", on api.enchor.us on 2026-09-16), so from
     the width where the row can afford that basis the name is never cut. Below it the name gives
     way twice as readily as the transport, because a name has an ellipsis and a tooltip to fall
     back on and a scrubber has nothing. */
  .now {
    display: flex;
    align-items: center;
    gap: 11px;
    flex: 1 2 336px;
    /* The floor it gives way to: the cover and about fourteen characters of a name. Under that
       a name is a fragment, and the transport is the one that has to find the room. */
    min-width: 140px;
  }
  .art {
    width: 42px;
    height: 42px;
    border-radius: var(--radius-sm);
    object-fit: cover;
    flex-shrink: 0;
  }
  .art.placeholder {
    background: var(--surface-2);
  }
  /* The resting tile. Outlined rather than filled flat, so the empty group reads as a box
     waiting for a cover rather than as a grey smudge, and a glyph rather than a play triangle:
     a triangle in the slot beside a real play button is a second button that does nothing. */
  .art.tile {
    background: var(--ground-2);
    border: 1px solid var(--border-1);
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text-3);
  }
  .art.tile svg {
    width: 17px;
    height: 17px;
    fill: currentColor;
    stroke: currentColor;
    stroke-width: 1.7;
  }
  .art.tile path {
    fill: none;
  }
  /* Takes the whole of what the cover leaves, rather than the width of its own words. The
     track's cap further down is half of this box: sized to its text, the box was only as wide
     as a short artist and its track, and half of that cut "Expert Guitar" down to "Expert"
     with two hundred pixels of bar standing empty beside it. */
  .meta {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
  }
  .title,
  .artist {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .title {
    font-size: var(--fs-secondary);
    font-weight: 600;
    color: var(--text-1);
  }
  /* An absence is not a name: the resting line takes the second text level, so the bar with
     nothing in it does not sit at the same weight of voice as the bar with a song in it. */
  .title.resting {
    color: var(--text-2);
  }
  .line {
    display: flex;
    align-items: baseline;
    min-width: 0;
  }
  .artist {
    min-width: 0;
    font-size: var(--fs-caption);
    color: var(--text-2);
  }
  /* The amber the queue list gives the same sentence, so the two read as one fact. */
  .artist.stopped {
    color: var(--warning);
  }
  /* Never shrinks under the artist, but never takes more than half the line either. The
     common track ("Expert Guitar") draws whole, and the longest this app can name ("Medium
     Rhythm (GHL)") is what the cap is for: left to itself it would leave a long artist about
     nine characters, and half the line is the floor below which an artist stops being a name.

     The separator belongs to the track and not to the artist, so a chart whose artist is empty
     gets the track with nothing in front of it rather than a middot floating at the start. And
     it is only drawn for a track that says something: a queue entry is named before its track
     is known, and for that moment there is an artist and no track to separate it from.

     Named `.track-name` and not `.track`, which is what it was for an afternoon: the scrubber's
     4px bar further down is `.track` too, and one `max-width: 50%` meant for a label halved
     the seek bar in every window. `scripts/measure-player-bar.mjs` is what said so, by reporting
     the handle hanging 26px past the end of a track that had no business being 26px wide. */
  .track-name {
    flex: none;
    max-width: 50%;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: var(--fs-caption);
    color: var(--text-3);
    white-space: nowrap;
  }
  .artist:not(:empty) + .track-name:not(:empty)::before {
    content: ' · ';
    white-space: pre;
  }
  /* The floor is its six fixed controls and a scrubber 56px wide, which is as short as a
     scrubber can be and still be aimed at. It is what stops a busy right-hand group (a queue's
     count, a scan's progress) squeezing the scrubber out from between its two times. */
  .transport {
    flex: 2 1 430px;
    min-width: 288px;
    max-width: 760px;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  /* The buttons either side of play and the two in the right-hand group share one refusal:
     dimmed, and the arrow rather than the hand. `aria-disabled` and not `disabled`, so the
     tooltip that says why still appears. */
  .playerbar [aria-disabled='true'] {
    cursor: default;
  }
  .skip {
    width: 30px;
    height: 30px;
    flex-shrink: 0;
    border: 0;
    border-radius: 50%;
    background: none;
    color: var(--text-2);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    position: relative;
    transition:
      background var(--t-fast) var(--ease),
      color var(--t-fast) var(--ease),
      opacity var(--t-fast) var(--ease);
  }
  /* 30px of circle and 44px of reach, the same invisible overhang play and repeat carry. It is
     7px a side, and the 8px gap between two neighbours is shared between their two reaches. */
  .skip::after {
    content: '';
    position: absolute;
    inset: -7px -4px;
  }
  .skip:hover:not([aria-disabled='true']) {
    background: var(--surface-2);
    color: var(--text-1);
  }
  .skip[aria-disabled='true'] {
    opacity: 0.4;
  }
  .skip svg {
    width: 14px;
    height: 14px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .play {
    width: 36px;
    height: 36px;
    flex-shrink: 0;
    border: 0;
    border-radius: 50%;
    background: var(--accent);
    color: var(--bg);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    position: relative;
    transition:
      background var(--t-fast) var(--ease),
      color var(--t-fast) var(--ease);
  }
  /* A 36px circle is the visual; the thing the pointer has to land on is 44px. The extra
     reach is invisible and the bar is 70px tall, so it costs nothing on screen. */
  .play::after {
    content: '';
    position: absolute;
    inset: -4px;
  }
  .play:hover:not([aria-disabled='true']) {
    background: var(--accent-hi);
  }
  .play[aria-disabled='true'] {
    background: var(--surface-2);
    color: var(--text-3);
  }
  .play svg {
    width: 16px;
    height: 16px;
    fill: currentColor;
  }
  /* Quieter than play and smaller, which is the design's own ratio between the two. */
  .repeat {
    width: 28px;
    height: 28px;
    flex-shrink: 0;
    border: 0;
    border-radius: 50%;
    background: none;
    color: var(--text-2);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    position: relative;
    transition:
      background var(--t-fast) var(--ease),
      color var(--t-fast) var(--ease);
  }
  .repeat::after {
    content: '';
    position: absolute;
    inset: -8px -4px;
  }
  .repeat:hover {
    background: var(--surface-2);
    color: var(--text-1);
  }
  .repeat svg {
    width: 14px;
    height: 14px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
  }
  /* --accent-text measures 7.3:1 on --surface-1 (tokens.css), which is the same violet the
     downloads glyph goes when its panel is open, so the bar has one colour for "this is on". */
  .repeat[aria-pressed='true'] {
    color: var(--accent-text);
  }
  /* Colour is not the whole signal. `aria-pressed` carries the state to a screen reader and this
     dot carries it to anyone who cannot separate --accent-text from --text-2, which is the same
     pair of hues the rest of the bar asks nobody to tell apart. */
  .repeat[aria-pressed='true']::before {
    content: '';
    position: absolute;
    left: 50%;
    bottom: 0;
    width: 3px;
    height: 3px;
    margin-left: -1.5px;
    border-radius: 50%;
    background: currentColor;
  }
  .time {
    flex: none;
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    color: var(--text-3);
    min-width: 4ch;
    text-align: center;
  }
  /* The 4px track the design draws, inside a 20px box the pointer can hit. Vertical padding
     only, so the box a click is measured against is still exactly the track's width. */
  .seek {
    position: relative;
    flex: 1 1 0;
    min-width: 56px;
    padding: 8px 0;
    border-radius: var(--radius-sm);
    cursor: pointer;
  }
  .seek.refused {
    cursor: default;
  }
  .seek.refused .knob {
    visibility: hidden;
  }
  .track {
    height: 4px;
    border-radius: 999px;
    background: var(--surface-2);
    overflow: hidden;
  }
  /* Driven by `--p` (0 to 1) through a transform rather than by an animated width: a width change
     re-lays out the track on every progress tick, while scaleX is composited. Same visual.
     The gradient is painted before the scale, so it runs across the filled part rather than
     across the whole track, which is the design's own arrangement. */
  .fill {
    height: 100%;
    width: 100%;
    border-radius: 999px;
    background: linear-gradient(90deg, var(--accent), var(--accent-hi));
    transform-origin: left;
    transform: scaleX(var(--p, 0));
    transition: transform var(--t-fast) linear;
  }
  /* A waiting queue's position is where it was left, not where anything is: drawn in the
     neutral step so it does not read as a chart in progress. */
  .seek.refused .fill {
    background: var(--border-2);
  }
  /* The handle the design draws, and the thing that says this bar can be dragged rather than
     merely watched. A zero-height box the width of the track, translated by a percentage of its
     own width and therefore of the track: the same composited move as the fill, with no
     arithmetic that needs to know how wide the bar is. The dot hangs off the box's left edge so
     that edge is the position and the dot is centred on it. */
  .knob {
    position: absolute;
    left: 0;
    top: 50%;
    width: 100%;
    height: 0;
    pointer-events: none;
    transform: translateX(calc(var(--p, 0) * 100%));
    transition: transform var(--t-fast) linear;
  }
  .knob::after {
    content: '';
    position: absolute;
    left: -5px;
    top: -5px;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--on-accent);
    box-shadow: var(--elev-1);
  }
  /* Never shrinks: every control in it is a fixed size, and a group that gave way would give
     way by pushing one of them out of the bar. It grows at the name group's rate, which is
     what puts the transport in the middle. */
  .right {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    flex: 1 0 auto;
  }
  /* Queue and Lane: a glyph and a word, in the design's own box. */
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 28px;
    flex-shrink: 0;
    padding: 0 10px;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--text-2);
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    position: relative;
    transition:
      background var(--t-fast) var(--ease),
      color var(--t-fast) var(--ease),
      opacity var(--t-fast) var(--ease);
  }
  /* 28px tall in a 70px bar: the reach above and below makes the target 44. */
  .chip::after {
    content: '';
    position: absolute;
    inset: -8px 0;
  }
  .chip:hover:not([aria-disabled='true']) {
    background: var(--surface-2);
    color: var(--text-1);
  }
  .chip[aria-disabled='true'] {
    opacity: 0.4;
  }
  .chip svg,
  .dl svg,
  .vol-glyph svg {
    width: 14px;
    height: 14px;
    flex: none;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .chip.open,
  .chip.on {
    color: var(--accent-text);
  }
  /* The middot belongs to the count and is only there while the word is: with the word
     hidden on a narrow bar the count stands beside the glyph on its own. */
  .count {
    font-family: var(--font-mono);
    font-weight: 500;
  }
  .word + .count::before {
    content: '· ';
  }
  /* Something in the queue would not load. A dot on the glyph, in the colour the queue list
     gives the reason, so the button owns up to it before the list is opened. */
  .chip.warn::before {
    content: '';
    position: absolute;
    left: 19px;
    top: 4px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--warning);
  }
  .vol-glyph {
    display: flex;
    flex: none;
    color: var(--text-3);
  }
  .vol-glyph svg {
    width: 15px;
    height: 15px;
  }
  .vol {
    width: 64px;
    flex: none;
    accent-color: var(--accent);
    /* The one control in the bar that showed the arrow cursor. */
    cursor: pointer;
  }
  .scan {
    flex: none;
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    letter-spacing: var(--ls-caps);
    color: var(--text-3);
    white-space: nowrap;
  }
  /* The glyph is 14px and the box 28, with the same reach as the chips beside it. */
  .dl {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    min-width: 28px;
    flex-shrink: 0;
    justify-content: center;
    padding: 0 7px;
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--text-3);
    font-size: var(--fs-caption);
    cursor: pointer;
    position: relative;
    transition:
      background var(--t-fast) var(--ease),
      color var(--t-fast) var(--ease);
  }
  .dl::after {
    content: '';
    position: absolute;
    inset: -8px 0;
  }
  .dl:hover {
    background: var(--surface-2);
    color: var(--text-1);
  }
  /* Panel open: the glyph goes violet, which is the same signal the sidebar's Downloads row
     gives (its glyph and chevron turn --accent-text). Colour only, and no fill: the open panel
     is sitting right above this control. --accent-text measures 6.8:1 on --surface-1
     (tokens.css). Hover keeps its text-1, above, so the control still answers the mouse. */
  .dl.open {
    color: var(--accent-text);
  }
  .dl.open:hover {
    color: var(--text-1);
  }

  /* The two words go and their glyphs stay, in every window narrower than about 1340px.
     Measured with `scripts/measure-player-bar.mjs` at the 1280px the app opens at: with the
     words, and a queue's count beside one of them, the right-hand group is 323px and the longest
     real title and a usable scrubber cannot both be had; with the glyphs it is 236px, the title
     is whole and the scrubber is over 200px. The names are still the controls' accessible names
     and their tooltips, and the count stays beside its glyph. */
  @container (max-width: 1060px) {
    .word {
      display: none;
    }
    /* The middot separates the count from the word, and the word is gone. */
    .word + .count::before {
      content: none;
    }
    .chip {
      padding: 0 7px;
      gap: 5px;
    }
    .chip.warn::before {
      left: 16px;
    }
  }
  /* The minimum window, where the row is 716px. Two things go that are neither a control nor
     the only place their fact is shown: the volume glyph, beside a slider that is labelled for a
     screen reader and looks like nothing else in the bar, and the chart's length, which the
     scrubber's own position already implies and the chart panel prints. What that buys is the
     track on the second line drawn whole and a scrubber still over 100px. */
  @container (max-width: 760px) {
    .vol-glyph,
    .time.total {
      display: none;
    }
    .vol {
      width: 56px;
    }
    .row {
      gap: 12px;
    }
    /* The transport gives way first here, down to its floor, which is 38px lower with the
       length gone. That is what keeps the name box wide enough for "Expert Guitar" to draw
       whole beside an artist when a queue's count has widened the group on the right. */
    .now {
      flex: 1 1 222px;
    }
    .transport {
      flex: 2 4 302px;
      min-width: 250px;
    }
  }

  /* The bar's own highway: a card floating above the bar's right end, in the downloads panel's
     place and to its left when that panel, or the queue's, is open beside it. Anchored to
     App's `.foot` for the reason those are. */
  .lane {
    position: absolute;
    z-index: var(--z-popover);
    bottom: calc(100% + 10px);
    right: 12px;
    width: 320px;
    visibility: hidden;
    opacity: 0;
    pointer-events: none;
    transition:
      opacity var(--t-fast) var(--ease),
      visibility 0s linear var(--t-fast);
  }
  .lane.shown {
    visibility: visible;
    opacity: 1;
    pointer-events: auto;
    transition:
      opacity var(--t-fast) var(--ease),
      visibility 0s linear;
  }
  /* 340px of panel and the 10px the panels keep from each other. */
  .lane.beside {
    right: 362px;
  }
  /* The chart panel's frame: 16:9, `content-box` so the picture is 16:9 and the border is
     outside it, and what crops the lane. */
  .frame {
    position: relative;
    box-sizing: content-box;
    aspect-ratio: 16 / 9;
    border: 1px solid var(--border-2);
    border-radius: var(--radius);
    background: var(--ground-0);
    overflow: hidden;
    box-shadow: var(--elev-3);
  }
  .viewport,
  .rest {
    position: absolute;
    left: 0;
    width: 100%;
  }
  .viewport :global(chart-preview-player) {
    display: block;
    width: 100%;
    height: 100%;
  }
  .rest {
    pointer-events: none;
    transition:
      opacity var(--t-med) var(--ease),
      visibility 0s linear;
  }
  .rest.gone {
    opacity: 0;
    visibility: hidden;
    transition:
      opacity var(--t-med) var(--ease),
      visibility 0s linear var(--t-med);
  }
  /* For a screen reader only: the sentence is in the queue list for everyone else. */
  .announce {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
</style>
