<script lang="ts">
  import { SvelteSet } from 'svelte/reactivity'
  import { artUrl } from '../../../../shared/art'
  import type { CatalogGroup, CatalogGroups, GroupKind } from '../../../../shared/catalog-groups'
  import { stripRichText } from '../../../../shared/format'
  import { LEVELS, PARTS, levelHint, type Level, type Part } from '../../../../shared/levels'

  /** The library as cards, one for each artist, genre or level in it. */
  let {
    by,
    part,
    data,
    onOpen,
    onPart
  }: {
    by: GroupKind
    part: Part
    data: CatalogGroups
    onOpen: (value: string) => void
    onPart: (part: Part) => void
  } = $props()

  let order = $state<'count' | 'name'>('count')

  const nameOf = (group: CatalogGroup): string =>
    by === 'level'
      ? (LEVELS.find((level) => level.id === group.value)?.label ?? group.value)
      : stripRichText(group.value) || group.value

  // Main answers biggest first. Levels keep their own order, which is easiest first.
  const shown = $derived(
    by === 'level' || order === 'count'
      ? data.groups
      : [...data.groups].sort((a, b) =>
          nameOf(a).localeCompare(nameOf(b), undefined, { sensitivity: 'base', numeric: true })
        )
  )

  const songs = (n: number): string => `${n.toLocaleString()} ${n === 1 ? 'song' : 'songs'}`
  const partLabel = $derived(PARTS.find((entry) => entry.id === part)?.label.toLowerCase() ?? part)
  const missing = $derived(
    by === 'level' ? `no Expert ${partLabel} part` : `no ${by === 'artist' ? 'artist' : by} written`
  )

  // A cover missing from the art cache answers with an error, and the note glyph takes its place.
  const failed = new SvelteSet<string>()
</script>

<div class="groups">
  {#if by === 'level'}
    <div class="bar" role="group" aria-label="Part">
      {#each PARTS as entry (entry.id)}
        <button class="pill" aria-pressed={part === entry.id} onclick={() => onPart(entry.id)}
          >{entry.label}</button
        >
      {/each}
    </div>
  {:else if data.groups.length > 1}
    <div class="bar" role="group" aria-label="Order">
      <button class="pill" aria-pressed={order === 'count'} onclick={() => (order = 'count')}
        >Most songs</button
      >
      <button class="pill" aria-pressed={order === 'name'} onclick={() => (order = 'name')}
        >A to Z</button
      >
    </div>
  {/if}

  <div class="grid" class:levels={by === 'level'}>
    {#each shown as group (group.value)}
      <button
        class="group"
        disabled={group.count === 0}
        title={nameOf(group)}
        onclick={() => onOpen(group.value)}
      >
        <span class="cover">
          {#if group.art !== null && !failed.has(group.art)}
            {@const art = group.art}
            <img src={artUrl(art)} alt="" loading="lazy" onerror={() => failed.add(art)} />
          {:else}
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor">
              <path
                d="M9 18V5l12-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM21 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"
              />
            </svg>
          {/if}
        </span>
        <span class="text">
          <span class="name">{nameOf(group)}</span>
          {#if by === 'level'}
            <span class="hint">{levelHint(part, group.value as Level)}</span>
          {/if}
          <span class="n">{songs(group.count)}</span>
        </span>
      </button>
    {/each}
  </div>

  {#if data.ungrouped > 0}
    <p class="rest">
      {songs(data.ungrouped)}
      {data.ungrouped === 1 ? 'has' : 'have'}
      {missing}, so {data.ungrouped === 1 ? 'it is' : 'they are'} only under Songs.
    </p>
  {/if}
</div>

<style>
  .groups {
    padding: 14px;
  }
  .bar {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 12px;
  }
  .pill {
    height: 28px;
    padding: 0 12px;
    border: 1px solid var(--border-1);
    border-radius: 8px;
    background: transparent;
    color: var(--text-2);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    cursor: pointer;
  }
  .pill:hover {
    color: var(--text-1);
    border-color: var(--border-2);
  }
  .pill[aria-pressed='true'] {
    border-color: var(--accent);
    background: var(--accent-dim);
    color: var(--accent-tint);
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
    gap: 10px;
  }
  .grid.levels {
    grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  }
  /* A library can hold thousands of artists. The ones off screen are not laid out or painted
     until they are scrolled to, and the size keeps the scroll bar honest until then. */
  .group {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
    padding: 10px;
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
    background: var(--ground-3);
    color: var(--text-1);
    font-family: var(--font-ui);
    text-align: left;
    cursor: pointer;
    content-visibility: auto;
    contain-intrinsic-size: auto 70px;
    transition:
      background var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .group:hover:not(:disabled) {
    background: var(--ground-4);
    border-color: var(--border-2);
  }
  .group:disabled {
    cursor: default;
    opacity: 0.55;
  }
  .cover {
    display: grid;
    place-items: center;
    flex: none;
    width: 48px;
    height: 48px;
    border-radius: var(--radius-sm);
    background: var(--ground-5);
    color: var(--text-3);
    overflow: hidden;
  }
  .cover img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .name {
    overflow: hidden;
    font-size: var(--fs-body);
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .hint,
  .n,
  .rest {
    font-size: var(--fs-secondary);
    color: var(--text-3);
  }
  .hint {
    color: var(--text-2);
  }
  .rest {
    margin: 14px 2px 0;
  }
</style>
