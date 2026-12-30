<script lang="ts">
  import { clearQueue, playQueueEntry, playerState, queue } from '../stores/preview-controller'
  import Icon from './Icon.svelte'

  let { onclose }: { onclose: () => void } = $props()

  /**
   * How much of the queue is drawn: the two entries behind the current one, and what is next.
   *
   * A window and not the list. "Play all" on a library is a queue of thousands, and a popover
   * that mounted a button for each would take a visible moment to open in order to show the
   * forty rows that fit in it. What a user comes here for is where they are and what is coming,
   * so that is what is drawn, and the line under it says how many more there are.
   */
  const BEHIND = 2
  const AHEAD = 40

  const count = $derived($queue.entries.length)
  const from = $derived(Math.max(0, $queue.index - BEHIND))
  const to = $derived(Math.min(count, Math.max(0, $queue.index) + 1 + AHEAD))
  const rows = $derived(
    $queue.entries.slice(from, to).map((entry, offset) => ({ entry, index: from + offset }))
  )

  /** What the current row says it is doing, which is the one row that is doing anything. */
  const currentState = $derived.by(() => {
    if (!$queue.active) return 'Waiting'
    if ($playerState === 'playing') return 'Playing'
    if ($playerState === 'loading') return 'Loading'
    if ($playerState === 'ended') return 'Ended'
    return 'Paused'
  })
</script>

<div class="panel" role="dialog" aria-label="Play queue">
  <div class="head">
    <span class="label">QUEUE{count > 0 ? ` · ${count.toLocaleString()}` : ''}</span>
    {#if count > 0}
      <!-- Stops the queue if the queue is what is playing, and only then: a preview started by
           hand from the chart panel is not part of it. -->
      <button class="clear" onclick={clearQueue}>Clear</button>
    {/if}
    <button class="icon-btn x" onclick={onclose} aria-label="Close queue"><Icon name="x" /></button>
  </div>
  {#if count === 0}
    <p class="empty">The queue is empty. Play a list of charts and it shows up here.</p>
  {:else}
    {#if from > 0}
      <p class="more">{from.toLocaleString()} before these</p>
    {/if}
    <ol class="list" start={from + 1}>
      <!-- Keyed by position. An entry's id is the chart's, and the same chart queued twice is
           two rows with one id, which a keyed block would refuse. -->
      {#each rows as { entry, index } (index)}
        {@const current = index === $queue.index}
        {@const why = $queue.failed.get(entry.id)}
        <li>
          <button
            class="row"
            class:current
            aria-current={current ? 'true' : undefined}
            onclick={() => playQueueEntry(index)}
          >
            <span class="pos mono">{index + 1}</span>
            <span class="info">
              <span class="name">{entry.title}</span>
              <span class="by">{entry.artist}</span>
              {#if why !== undefined}
                <!-- Why it was stepped over, kept beside the chart it happened to. Pressing
                     the row tries it again. -->
                <span class="why">Would not load: {why}</span>
              {/if}
            </span>
            {#if current}
              <span class="doing mono">{currentState}</span>
            {/if}
          </button>
        </li>
      {/each}
    </ol>
    {#if to < count}
      <p class="more">and {(count - to).toLocaleString()} more after these</p>
    {/if}
  {/if}
</div>

<style>
  /* The downloads panel's card, in the downloads panel's place: both float 10px above the
     bottom stack from the bar's right end, anchored to App's `.foot` and not to the bar (see
     DownloadsPanel for the measurement that decided that). Only one of the two is ever open. */
  .panel {
    position: absolute;
    z-index: var(--z-popover);
    bottom: calc(100% + 10px);
    right: 12px;
    width: 340px;
    max-height: 45vh;
    overflow-y: auto;
    background: var(--surface-1);
    border: 1px solid var(--hairline);
    border-radius: var(--radius);
    box-shadow: var(--elev-3);
    padding: 12px 14px;
  }
  .mono {
    font-family: var(--font-mono);
  }
  .head {
    display: flex;
    align-items: center;
    margin: -4px 0 4px;
  }
  .label {
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    color: var(--text-3);
    letter-spacing: var(--ls-caps);
  }
  .clear {
    margin-left: auto;
    background: var(--surface-2);
    border: 1px solid var(--hairline);
    border-radius: var(--radius-sm);
    color: var(--text-2);
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    padding: 3px 9px;
    cursor: pointer;
    transition:
      color var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .clear:hover {
    color: var(--text-1);
    border-color: var(--border-2);
  }
  /* Box, colour and hit area come from the global `.icon-btn` (tokens.css). With no Clear
     beside it the close button is what takes the head's free end. */
  .x {
    margin-left: 8px;
    margin-right: -6px;
  }
  .label + .x {
    margin-left: auto;
  }
  .empty,
  .more {
    color: var(--text-3);
    font-size: var(--fs-secondary);
  }
  .more {
    padding: 6px 0;
    font-size: var(--fs-caption);
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .row {
    display: flex;
    align-items: baseline;
    gap: 10px;
    padding: 7px 8px;
    /* The negative margin is the row's own reach, so the hover fill runs to the card's padding
       without the text moving out to meet it. */
    margin: 0 -8px;
    width: calc(100% + 16px);
    background: none;
    border: 0;
    border-radius: var(--radius-sm);
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition: background var(--t-fast) var(--ease);
  }
  .row:hover {
    background: var(--surface-2);
  }
  .row.current {
    background: var(--accent-dim);
  }
  .pos {
    flex: none;
    min-width: 3ch;
    font-size: var(--fs-caption);
    color: var(--text-3);
    text-align: right;
  }
  .info {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
  }
  .name,
  .by {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .name {
    font-size: var(--fs-secondary);
    font-weight: 600;
    color: var(--text-1);
  }
  .by {
    font-size: var(--fs-caption);
    color: var(--text-2);
  }
  /* Wraps, unlike the two lines above it: a reason cut off at an ellipsis is a reason nobody
     can act on, and this panel scrolls. */
  .why {
    font-size: var(--fs-caption);
    color: var(--warning);
    overflow-wrap: anywhere;
  }
  .doing {
    flex: none;
    font-size: var(--fs-caption);
    letter-spacing: var(--ls-caps);
    text-transform: uppercase;
    color: var(--accent-text);
  }
</style>
