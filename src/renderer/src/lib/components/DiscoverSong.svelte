<script lang="ts">
  import { artUrl } from '../../../../shared/art'
  import { fallbackChartName, msToTime, stripRichText } from '../../../../shared/format'
  import { albumArtUrl } from '../api/enchor'
  import { downloads } from '../stores/downloads'
  import type { ChartTarget } from './Home.svelte'
  import Icon from './Icon.svelte'

  /**
   * One song on Discover: a cover to browse by in the results, a line in a recommendation.
   *
   * The title is the real button and the rest of the tile widens its target, as a row on Home
   * and in Explore does.
   */
  let {
    target,
    layout,
    current = false,
    onSelect,
    onDownload
  }: {
    target: ChartTarget
    layout: 'tile' | 'line'
    current?: boolean
    onSelect: (target: ChartTarget) => void
    /** Left out for a chart already in the library, which has nothing to download. */
    onDownload?: () => void
  } = $props()

  const song = $derived(
    target.kind === 'remote'
      ? {
          name: stripRichText(target.chart.name) || 'Unnamed chart',
          artist: stripRichText(target.chart.artist),
          charter: stripRichText(target.chart.charter),
          length: target.chart.song_length,
          art: target.chart.albumArtMd5 ? albumArtUrl(target.chart.albumArtMd5) : null
        }
      : {
          name: stripRichText(target.record.name) || fallbackChartName(target.record.path),
          artist: stripRichText(target.record.artist),
          charter: stripRichText(target.record.charter),
          length: target.record.songLength,
          art: target.record.albumArtMd5 ? artUrl(target.record.albumArtMd5) : null
        }
  )

  let artFailed = $state<string | null>(null)

  /** Read off the queue and not remembered here, so a failed download offers itself again. */
  const job = $derived(
    target.kind === 'remote' ? $downloads.find((d) => d.md5 === target.chart.md5) : undefined
  )
  const status = $derived(
    job?.status === 'done'
      ? 'In library'
      : job?.status === 'queued' || job?.status === 'running'
        ? 'Downloading'
        : null
  )
  const facts = $derived([song.charter, song.length ? msToTime(song.length) : ''].filter(Boolean))

  function onTileClick(e: MouseEvent): void {
    if (e.target instanceof Element && e.target.closest('button')) return
    onSelect(target)
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="song {layout}" class:current onclick={onTileClick}>
  {#if song.art !== null && song.art !== artFailed}
    <img
      class="cover"
      src={song.art}
      alt=""
      loading="lazy"
      onerror={() => (artFailed = song.art)}
    />
  {:else}
    <span class="cover placeholder" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor">
        <path
          d="M9 18V5l12-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM21 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"
        />
      </svg>
    </span>
  {/if}
  <div class="text">
    <button
      class="name"
      title={song.name}
      aria-label={[song.name, song.artist, song.charter && `charted by ${song.charter}`]
        .filter(Boolean)
        .join(', ')}
      aria-current={current ? 'true' : undefined}
      onclick={() => onSelect(target)}>{song.name}</button
    >
    <span class="artist">{song.artist}</span>
    {#if layout === 'tile'}
      <span class="facts">{facts.join(' · ')}</span>
    {/if}
  </div>
  {#if status !== null}
    <span class="btn done"><Icon name="check" size={14} />{status}</span>
  {:else if onDownload}
    <button class="btn" aria-label={`Download ${song.name}, ${song.artist}`} onclick={onDownload}>
      Download
    </button>
  {/if}
</div>

<style>
  .song {
    position: relative;
    display: flex;
    min-width: 0;
    border-radius: var(--radius);
    cursor: pointer;
    transition: background var(--t-fast) var(--ease);
  }
  .tile {
    flex-direction: column;
    gap: 9px;
    padding: 10px;
    background: var(--ground-3);
    border: 1px solid var(--border-1);
  }
  .line {
    align-items: center;
    gap: 12px;
    padding: 8px;
  }
  .song:hover,
  .song.current {
    background: var(--ground-4);
  }
  .song.current {
    outline: 1px solid var(--accent);
    outline-offset: -1px;
  }
  .cover {
    display: block;
    flex: none;
    object-fit: cover;
    background: var(--ground-4);
    border-radius: var(--radius-sm);
  }
  .tile .cover {
    width: 100%;
    aspect-ratio: 1;
  }
  .line .cover {
    width: 44px;
    height: 44px;
  }
  .cover.placeholder {
    display: grid;
    place-items: center;
    color: var(--text-3);
  }
  .placeholder svg {
    stroke-width: 1.75;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .text {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    min-width: 0;
  }
  .name,
  .artist,
  .facts {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    line-height: var(--lh-tight);
  }
  .name {
    padding: 0;
    border: 0;
    background: none;
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-body);
    font-weight: 600;
    text-align: left;
    cursor: pointer;
  }
  .artist {
    font-size: var(--fs-secondary);
    color: var(--text-2);
  }
  .facts {
    font-size: var(--fs-caption);
    color: var(--text-3);
  }
  .btn {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 28px;
    padding: 0 10px;
    border: 1px solid var(--border-2);
    border-radius: var(--radius-sm);
    background: var(--ground-4);
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition: background var(--t-fast) var(--ease);
  }
  .song:hover button.btn {
    background: var(--ground-5);
  }
  button.btn:hover {
    border-color: var(--border-hover);
  }
  .btn.done {
    border-color: transparent;
    background: none;
    color: var(--text-2);
    cursor: default;
  }
</style>
