<script lang="ts">
  import type { QueuedDownload } from '../../../../shared/schemas'
  import { downloads } from '../stores/downloads'
  import { encore } from '../stores/bridge'
  import Icon from './Icon.svelte'

  let { onclose }: { onclose: () => void } = $props()

  /**
   * The status enum in words. `item.status` is what the queue stores and the IPC contract
   * carries (`running`, `canceled`), and until this it was printed as the item's label. A
   * lookup rather than a formatter: the union is closed, and `Record` over it means a status
   * added without a word for it fails typecheck instead of reaching the screen as the enum.
   */
  const STATUS_LABEL: Record<QueuedDownload['status'], string> = {
    queued: 'Queued',
    running: 'Downloading',
    done: 'Done',
    canceled: 'Canceled',
    error: 'Failed'
  }

  const FINISHED = new Set(['done', 'canceled', 'error'])
  const hasFinished = $derived($downloads.some((item) => FINISHED.has(item.status)))
</script>

<div class="panel">
  <div class="head">
    <h2 class="label">Downloads</h2>
    {#if hasFinished}
      <button class="btn" onclick={() => void encore().clearFinished()}>Clear finished</button>
    {/if}
    <button class="icon-btn x" onclick={onclose} aria-label="Close downloads">
      <Icon name="x" />
    </button>
  </div>
  {#if $downloads.length === 0}
    <p class="empty">No downloads yet. Pick charts in Explore and press Download.</p>
  {:else}
    {#each $downloads as item (item.md5)}
      <div class="item">
        <div class="info">
          <span class="name" title={item.folderName}>{item.folderName}</span>
          <span class="status"
            >{STATUS_LABEL[item.status]}{item.percent != null ? ` · ${item.percent}%` : ''}</span
          >
          {#if item.message}<span class="msg">{item.message}</span>{/if}
        </div>
        {#if item.status === 'error'}
          <button class="btn" onclick={() => void encore().downloadRetry(item.md5)}>Retry</button>
        {:else if item.status === 'queued' || item.status === 'running'}
          <button class="btn" onclick={() => void encore().downloadCancel(item.md5)}>
            Cancel
          </button>
        {/if}
      </div>
    {/each}
  {/if}
</div>

<style>
  /* Floating card 10px above the bottom stack, so it reads as a card rather than a
     slab welded to the window corner.

     Anchored with `bottom: calc(100% + 10px)` to App's `.foot` (the positioned box holding
     the player bar AND the runtime error strip above it), NOT to the window and NOT to the
     bar. A fixed `bottom` against the app shell (the bar's height plus the gap) was only true while
     nothing sat above the bar; anchoring to the bar itself was no better, because the strip
     stacks above the bar, not below it. Measured at 1280×800 with the strip showing, both of
     those put the panel at y 657-727 over a strip at 699-736, covering its Copy and Dismiss
     buttons (707-729). Against `.foot` the panel's bottom edge is 10px above the strip's top. */
  .panel {
    position: absolute;
    z-index: var(--z-popover);
    bottom: calc(100% + 10px);
    right: 12px;
    width: 340px;
    max-height: 45vh;
    overflow-y: auto;
    background: var(--ground-3);
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
    /* A popover: it floats over the view from the player bar and is dismissed, not answered. */
    box-shadow: var(--elev-3);
    padding: 10px 14px 12px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 4px;
  }
  /* A card heading as Insights and Settings write one. It takes the row, which is what keeps
     the close button at the far edge whether or not Clear finished is beside it: with the
     margin on Clear, a panel with nothing finished drew the X against the title. */
  .label {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-secondary);
    font-weight: 600;
    line-height: var(--lh-tight);
    color: var(--text-2);
  }
  /* Box, colour and hit area come from the global `.icon-btn` (tokens.css). Pulled out by the
     glyph's own inset, so the X ends where the rows under it end. */
  .x {
    flex-shrink: 0;
    margin-right: -6px;
  }
  .empty {
    color: var(--text-3);
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
  }
  .item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 0;
    border-bottom: 1px solid var(--row-rule);
  }
  .item:last-child {
    border-bottom: 0;
    padding-bottom: 0;
  }
  .info {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
    flex: 1;
  }
  /* Folder name is a filesystem path segment, so mono, like every other path in
     the app. */
  .name {
    font-family: var(--font-mono);
    font-size: var(--fs-secondary);
    color: var(--text-1);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* The word as it is written, in the interface font: it is a state and not a path. */
  .status {
    font-size: var(--fs-caption);
    color: var(--text-3);
  }
  /* Wraps, where the name above it ellipsises: this is the reason a download failed, and a
     reason cut off at the panel's edge is not one. */
  .msg {
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-2);
    overflow-wrap: anywhere;
  }
  /* The one button shape Library and Settings use. None of Retry, Cancel and Clear finished is
     the panel's primary action, so none takes the accent. */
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
    transition: background var(--t-fast) var(--ease);
  }
  .btn:hover {
    background: var(--ground-5);
  }
</style>
