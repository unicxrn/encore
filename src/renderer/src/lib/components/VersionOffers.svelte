<script lang="ts">
  import type { RemoteChart, UpdateApplyRequest } from '../../../../shared/updates'
  import { encore } from '../stores/bridge'
  import { downloads } from '../stores/downloads'
  import { settings } from '../stores/settings'
  import { noteDifference, replaceCost, versionFacts, versionProgress } from '../version-offers'

  /**
   * The versions Chorus has of one chart, against the copy on disk, and what can be done about
   * each: take its place, or sit beside it.
   *
   * Shared by Health and the chart page, so the same choice is worded and confirmed one way.
   */
  let {
    path,
    name,
    noteCount,
    hasVideo,
    offers
  }: {
    path: string
    /** The chart as the screen names it, for the buttons' accessible names. */
    name: string
    noteCount: number
    hasVideo: boolean
    offers: RemoteChart[]
  } = $props()

  /** The upload whose replacement is waiting for a yes, by md5. Never more than one. */
  let confirming = $state<string | null>(null)
  /** Why main would not queue a version, by md5. */
  let refused = $state.raw<Record<string, string>>({})

  const jobOf = (
    remote: RemoteChart,
    jobs: typeof $downloads
  ): (typeof $downloads)[number] | undefined =>
    jobs.find((job) => job.md5 === remote.md5 && job.version?.path === path)

  /** One version of a chart at a time: the second would find the chart already changed. */
  const busy = $derived(
    offers.some((remote) => versionProgress(jobOf(remote, $downloads)) !== null)
  )

  async function take(remote: RemoteChart, how: UpdateApplyRequest['how']): Promise<void> {
    confirming = null
    refused = { ...refused, [remote.md5]: '' }
    try {
      await encore().updatesApply({ path, md5: remote.md5, how })
    } catch (err) {
      refused = { ...refused, [remote.md5]: err instanceof Error ? err.message : String(err) }
    }
  }
</script>

<div class="versions">
  <p class="mine">
    <span class="whose">Yours</span>
    <span class="facts mono">
      {noteCount.toLocaleString()}
      {noteCount === 1 ? 'note' : 'notes'}{hasVideo ? ' · has video' : ''}
    </span>
  </p>
  {#each offers as remote (remote.md5)}
    {@const job = jobOf(remote, $downloads)}
    {@const progress = versionProgress(job)}
    {@const error = refused[remote.md5] || (job?.status === 'error' ? job.message : null)}
    <div class="offer">
      <div class="text">
        <p class="theirs">
          <span class="whose">Chorus</span>
          <span class="facts mono">{versionFacts(remote)}</span>
        </p>
        <p class="diff">{noteDifference(noteCount, remote.noteCount)}</p>
      </div>
      <div class="acts">
        {#if progress !== null}
          <span class="progress" role="status">{progress}</span>
        {:else}
          <button
            class="btn"
            disabled={busy}
            aria-expanded={confirming === remote.md5}
            aria-label={`Replace mine: ${name}, ${versionFacts(remote)}`}
            onclick={() => (confirming = confirming === remote.md5 ? null : remote.md5)}
          >
            Replace mine
          </button>
          <button
            class="btn ghost"
            disabled={busy}
            aria-label={`Keep both: ${name}, ${versionFacts(remote)}`}
            onclick={() => void take(remote, 'keep')}
          >
            Keep both
          </button>
        {/if}
      </div>
      {#if confirming === remote.md5 && progress === null}
        <div class="confirm">
          <p>{replaceCost(hasVideo, remote, $settings.downloadVideos)}</p>
          <button class="btn" onclick={() => void take(remote, 'replace')}>Replace</button>
          <button class="btn ghost" onclick={() => (confirming = null)}>Cancel</button>
        </div>
      {/if}
      {#if error}
        <p class="error" role="alert">{error}</p>
      {/if}
    </div>
  {/each}
</div>

<style>
  .versions {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }
  p {
    margin: 0;
  }
  .mine,
  .theirs {
    display: flex;
    align-items: baseline;
    gap: 8px;
  }
  /* One width for both words, so the two note counts start on the same line and compare. */
  .whose {
    flex: none;
    width: 50px;
    font-size: var(--fs-caption);
    color: var(--text-3);
  }
  .facts {
    min-width: 0;
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-1);
  }
  .offer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
  }
  .text {
    flex: 1 1 230px;
    min-width: 0;
  }
  .diff {
    padding-left: 58px;
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-2);
  }
  .acts {
    flex: none;
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .progress {
    font-size: var(--fs-secondary);
    color: var(--text-2);
  }
  .confirm {
    flex-basis: 100%;
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding: 11px 13px;
    border: 1px solid var(--border-2);
    border-radius: var(--radius-sm);
    background: var(--ground-4);
  }
  .confirm p {
    flex-basis: 100%;
    max-width: 78ch;
    font-size: var(--fs-secondary);
    line-height: var(--lh-prose);
    color: var(--text-2);
  }
  /* Settings' mark for a refusal: a rule down the edge and not coloured text, which would have
     to clear contrast on two different grounds in every theme. */
  .error {
    flex-basis: 100%;
    padding-left: 10px;
    border-left: 2px solid var(--danger);
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-1);
    overflow-wrap: anywhere;
  }
  .btn {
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
  }
  .confirm .btn {
    background: var(--ground-5);
  }
  .btn:hover:not(:disabled) {
    background: var(--ground-5);
  }
  .btn.ghost,
  .confirm .btn.ghost {
    background: transparent;
  }
  .btn.ghost:hover:not(:disabled) {
    background: var(--ground-5);
  }
  .btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
