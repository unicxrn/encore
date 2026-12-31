<script lang="ts">
  import { onMount } from 'svelte'
  import { readableRefusal } from '../../../../shared/ipc-error'
  import {
    TIDY_SKIPS,
    type TidyPlan,
    type TidyProgress,
    type TidyResult
  } from '../../../../shared/tidy'
  import { takeFocus, wrapTab } from '../focus-trap'
  import { encore } from '../stores/bridge'
  import { clearQueue, queue } from '../stores/preview-controller'
  import Icon from './Icon.svelte'

  /**
   * Tidy up: every move is on screen before any is made, and the last run can be undone.
   *
   * While songs are being moved the only way on is Stop, which finishes the song in hand. Closing
   * would hide the one place that says what is happening to the library.
   */
  let { onclose }: { onclose: () => void } = $props()

  let plan = $state.raw<TidyPlan | null>(null)
  let keepFolders = $state(false)
  let result = $state.raw<TidyResult | null>(null)
  let working = $state<'moving' | 'undoing' | null>(null)
  let undone = $state(false)
  let stopping = $state(false)
  let progress = $state.raw<TidyProgress | null>(null)
  let error = $state<string | null>(null)
  let card = $state<HTMLElement | null>(null)

  /** Rows drawn. More are added as the list is scrolled, so every move can be read. */
  const STEP = 100
  let drawn = $state(STEP)

  const songs = (n: number): string => `${n.toLocaleString()} ${n === 1 ? 'song' : 'songs'}`
  /** `Rush / Limelight (Al)`: a place in the library, whichever way the system writes one. */
  const place = (path: string): string => path.split(/[\\/]/).join(' / ')
  const day = (at: number): string =>
    new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })

  const percent = $derived(
    progress === null || progress.total === 0 ? 0 : (progress.done / progress.total) * 100
  )

  let asked = 0
  async function load(): Promise<void> {
    const mine = ++asked
    error = null
    try {
      const answer = await encore().tidyPlan(keepFolders)
      if (mine !== asked) return
      plan = answer
      drawn = STEP
    } catch (err) {
      if (mine === asked) error = said(err)
    }
  }

  const said = (err: unknown): string =>
    readableRefusal(err instanceof Error ? err.message : String(err))

  async function go(kind: 'moving' | 'undoing', work: () => Promise<TidyResult>): Promise<void> {
    error = null
    progress = null
    stopping = false
    working = kind
    try {
      result = await work()
      undone = kind === 'undoing'
      // The queue finds its songs by where they were.
      if (result.moved > 0) clearQueue()
    } catch (err) {
      error = said(err)
    } finally {
      working = null
      // The button that was pressed has gone, and focus with it.
      card?.focus()
    }
  }

  const move = (): Promise<void> => go('moving', () => encore().tidyRun((plan as TidyPlan).id))
  const undo = (): Promise<void> => go('undoing', () => encore().tidyUndo())

  function stop(): void {
    stopping = true
    void encore().tidyStop()
  }

  function close(): void {
    if (working === null) onclose()
  }

  function onScroll(event: Event): void {
    const el = event.currentTarget as HTMLElement
    if (plan !== null && drawn < plan.moves.length) {
      if (el.scrollTop + el.clientHeight > el.scrollHeight - 600) drawn += STEP
    }
  }

  onMount(() => {
    void load()
    return encore().onTidy((data) => {
      progress = data as TidyProgress
    })
  })

  $effect(() => (card ? takeFocus(card) : undefined))
</script>

<svelte:window
  onkeydown={(event) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    event.preventDefault()
    close()
  }}
/>

{#snippet left(rows: { path: string; why: string }[], heading: string)}
  <details class="left">
    <summary>{heading}</summary>
    <ul>
      {#each rows as row, i (i)}
        <li>
          <span class="to">{place(row.path)}</span>
          <span class="from">{row.why}</span>
        </li>
      {/each}
    </ul>
  </details>
{/snippet}

<div class="tidy">
  <button class="backdrop" tabindex="-1" aria-hidden="true" onclick={close}></button>
  <div
    class="card"
    role="dialog"
    aria-modal="true"
    aria-labelledby="tidy-title"
    tabindex="-1"
    bind:this={card}
    onkeydown={(event) => {
      if (card) wrapTab(event, card)
    }}
  >
    <div class="head">
      <h2 class="title" id="tidy-title">Tidy up</h2>
      {#if working === null}
        <button class="icon-btn" aria-label="Close tidy up" onclick={close}>
          <Icon name="x" size={14} />
        </button>
      {/if}
    </div>

    <div class="scroll selectable" onscroll={onScroll}>
      {#if error}<p class="error" role="alert">{error}</p>{/if}

      {#if working !== null}
        <p class="lead" aria-live="polite">
          {working === 'moving' ? 'Moving your songs' : 'Putting your songs back'}
        </p>
        <div
          class="bar"
          role="progressbar"
          aria-label="Songs moved"
          aria-valuemin="0"
          aria-valuemax="100"
          aria-valuenow={Math.round(percent)}
        >
          <div class="bar-fill" style:width="{percent}%"></div>
        </div>
        {#if progress}
          <p class="fine mono-num">
            {progress.done.toLocaleString()} of {progress.total.toLocaleString()}
          </p>
        {/if}
      {:else if result !== null}
        <p class="lead" role="status">
          {#if undone}
            {songs(result.moved)} put back where {result.moved === 1 ? 'it was' : 'they were'}.
          {:else}
            {songs(result.moved)} moved.
          {/if}
          {#if result.stopped}You stopped it before the end.{/if}
        </p>
        <p class="fine">
          {#if undone}
            Your library is being scanned again.
          {:else}
            Favourites, setlists and scores are where you left them. If a game is open, let it scan
            your songs again.
          {/if}
        </p>
        {#if result.failed.length > 0}
          {@render left(
            result.failed.map((f) => ({ path: f.path, why: f.error })),
            `${songs(result.failed.length)} could not be moved`
          )}
        {/if}
      {:else if plan !== null}
        {#if plan.moves.length === 0}
          <p class="lead">Nothing to move.</p>
          <p class="fine">
            {plan.settled === 0
              ? 'There are no songs here to sort.'
              : `${songs(plan.settled)} already in place.`}
          </p>
        {:else}
          <p class="lead">
            {songs(plan.moves.length)} will be sorted into a folder per artist.
          </p>
          <p class="fine">
            Only folders move. The songs themselves are not changed, so scores and online play keep
            working, and you can undo it.
            {#if plan.settled > 0}{songs(plan.settled)} will stay where {plan.settled === 1
                ? 'it is'
                : 'they are'}.{/if}
            {#if $queue.entries.length > 0}Your play queue will be cleared.{/if}
          </p>
        {/if}
        <label class="keep">
          <input type="checkbox" bind:checked={keepFolders} onchange={() => void load()} />
          Leave songs that are already in a folder, such as a pack
        </label>
        {#if plan.skipped.length > 0}
          {@render left(
            plan.skipped.map((s) => ({ path: s.path, why: TIDY_SKIPS[s.why] })),
            `${songs(plan.skipped.length)} cannot be sorted`
          )}
        {/if}
        {#if plan.moves.length > 0}
          <ul class="moves" aria-label="What will move">
            {#each plan.moves.slice(0, drawn) as row (row.from)}
              <li>
                <span class="to">{place(row.to)}</span>
                <span class="from">now {place(row.from)}</span>
              </li>
            {/each}
          </ul>
        {/if}
      {:else if error === null}
        <p class="fine">Looking at your songs…</p>
      {/if}
    </div>

    <div class="foot">
      {#if working !== null}
        <button class="ghost" disabled={stopping} onclick={stop}>
          {stopping ? 'Stopping…' : 'Stop'}
        </button>
      {:else if result !== null}
        {#if !undone && result.last}
          <button class="ghost" onclick={() => void undo()}>Undo</button>
        {/if}
        <button class="primary" onclick={close}>Done</button>
      {:else}
        {#if plan?.last}
          <span class="last">
            Last tidied {day(plan.last.at)}
            <button class="link" onclick={() => void undo()}>
              Put {songs(plan.last.songs)} back
            </button>
          </span>
        {/if}
        <button class="ghost" onclick={close}>Cancel</button>
        {#if plan !== null && plan.moves.length > 0}
          <button class="primary" onclick={() => void move()}>
            Move {songs(plan.moves.length)}
          </button>
        {/if}
      {/if}
    </div>
  </div>
</div>

<style>
  /* The import dialog's geometry, so the two that act on the library look like one kind of thing. */
  .tidy {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
  }
  .backdrop {
    position: absolute;
    inset: 0;
    background: var(--scrim);
    border: 0;
    padding: 0;
    cursor: default;
  }
  .card {
    position: relative;
    display: flex;
    flex-direction: column;
    width: min(640px, 100%);
    max-height: 100%;
    background: var(--surface-1);
    border: 1px solid var(--hairline);
    border-radius: var(--radius);
    box-shadow: var(--elev-4);
  }
  .card:focus-visible {
    outline: none;
  }
  .head {
    display: flex;
    align-items: center;
    padding: 14px 16px 12px 20px;
    border-bottom: 1px solid var(--hairline);
  }
  .title {
    margin: 0;
    font-size: var(--fs-heading);
    font-weight: 700;
    letter-spacing: var(--ls-tight);
    line-height: var(--lh-display);
    color: var(--text-1);
  }
  .head .icon-btn {
    margin-left: auto;
  }
  .scroll {
    overflow-y: auto;
    padding: 16px 20px 18px;
  }
  .lead {
    margin: 0;
    font-size: var(--fs-body);
    font-weight: 600;
    color: var(--text-1);
  }
  .fine {
    margin: 4px 0 0;
    font-size: var(--fs-secondary);
    line-height: var(--lh-prose);
    color: var(--text-2);
  }
  .error {
    margin: 0 0 12px;
    font-size: var(--fs-secondary);
    line-height: var(--lh-prose);
    color: var(--danger);
  }
  .keep {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 14px;
    font-size: var(--fs-secondary);
    color: var(--text-1);
    cursor: pointer;
  }
  .keep input {
    accent-color: var(--accent);
  }
  ul {
    list-style: none;
    margin: 12px 0 0;
    padding: 0;
  }
  li {
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding: 7px 0;
    border-top: 1px solid var(--hairline);
    overflow-wrap: anywhere;
  }
  .to {
    font-size: var(--fs-secondary);
    color: var(--text-1);
  }
  .from {
    font-size: var(--fs-caption);
    color: var(--text-3);
  }
  .left {
    margin-top: 14px;
    font-size: var(--fs-secondary);
    color: var(--warning);
  }
  .left summary {
    cursor: pointer;
  }
  .bar {
    height: 4px;
    margin-top: 12px;
    border-radius: 2px;
    background: var(--surface-2);
    overflow: hidden;
  }
  .bar-fill {
    height: 100%;
    background: var(--accent);
    transition: width var(--t-fast) var(--ease);
  }
  .foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    padding: 12px 20px 14px;
    border-top: 1px solid var(--hairline);
  }
  .last {
    margin-right: auto;
    font-size: var(--fs-secondary);
    color: var(--text-3);
  }
  .link {
    margin-left: 6px;
    padding: 0;
    border: 0;
    background: none;
    font: inherit;
    color: var(--accent-text);
    cursor: pointer;
  }
  .link:hover {
    color: var(--accent-hi);
  }
  .ghost,
  .primary {
    border-radius: var(--radius-sm);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    padding: 6px 14px;
    cursor: pointer;
  }
  .ghost {
    background: var(--surface-2);
    border: 1px solid var(--hairline);
    color: var(--text-1);
  }
  .ghost:hover:not(:disabled) {
    border-color: var(--border-2);
  }
  .ghost:disabled {
    color: var(--text-3);
    cursor: default;
  }
  .primary {
    border: 1px solid transparent;
    background: var(--accent-grad);
    color: var(--on-accent);
    font-weight: 600;
  }
  .primary:hover {
    filter: brightness(1.12);
  }
</style>
