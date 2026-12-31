<script lang="ts">
  import { onMount } from 'svelte'
  import type { ChartData } from '../api/enchor'
  import {
    ANY_MIX,
    ERAS,
    GENRES,
    LENGTHS,
    LEVELS,
    PARTS,
    READY_LISTS,
    mixTitle,
    type Mix,
    type Part,
    type ReadyList
  } from '../discover'
  import {
    arrived,
    download,
    downloadAsSetlist,
    draw,
    forYou,
    isWaitingFor,
    loadForYou,
    results,
    say,
    stopWaiting,
    suggested,
    waitFor,
    type Source
  } from '../stores/discover'
  import { patchSettings, settings } from '../stores/settings'
  import DiscoverSong from './DiscoverSong.svelte'
  import type { ChartTarget } from './Home.svelte'
  import type { ViewId } from './Sidebar.svelte'

  /**
   * Discover: songs for somebody who wants to play and does not have one in mind.
   *
   * Explore answers "is this song there". This page answers "what shall I play", so it asks
   * for a mood and never for a title, and it always draws at random from what fits. The one box
   * to type in is for an artist, because the commonest way to end up here is to have looked for
   * one nobody has charted.
   */
  let {
    onSelectChart,
    onNavigate,
    openChartId = null
  }: {
    onSelectChart: (target: ChartTarget) => void
    onNavigate: (id: ViewId) => void
    openChartId?: number | null
  } = $props()

  const part = $derived<Part>($settings.playedPart)

  /** What the page is set to. Starts at the last mix drawn, so coming back finds it as it was. */
  let mix = $state<Mix>(
    $results?.source.kind === 'mix' ? { ...$results.source.mix } : { ...ANY_MIX }
  )
  /** Whether the user has said how hard. Until then the level their scores point at stands. */
  let levelChosen = $state($results?.source.kind === 'mix')
  $effect(() => {
    if (!levelChosen && $suggested !== null) mix.level = $suggested
  })

  let actionError = $state<string | null>(null)
  let actionDone = $state<string | null>(null)
  let taking = $state(false)
  let artist = $state('')
  let resultsHead = $state<HTMLElement | null>(null)

  onMount(() => {
    if ($forYou.status === 'idle') void loadForYou(part)
  })

  function start(source: Source): void {
    actionError = actionDone = null
    void draw(source)
    // The lists are at the foot of the page and what one finds is near the top of it.
    resultsHead?.scrollIntoView?.({ block: 'nearest' })
  }
  const findMix = (): void => start({ kind: 'mix', part, mix: { ...mix } })
  const openList = (list: ReadyList): void =>
    start({ kind: 'list', part, list, level: levelChosen ? mix.level : null })
  function findArtist(name: string): void {
    const clean = name.trim()
    if (clean !== '') start({ kind: 'artist', part, name: clean })
  }

  async function act(work: () => Promise<unknown>): Promise<void> {
    actionError = null
    try {
      await work()
    } catch (err) {
      actionError = say(err)
    }
  }

  /** Checked before anything is queued: one sentence, and not one failure for each song. */
  function hasFolder(): boolean {
    if ($settings.libraryFolders.length > 0) return true
    actionError =
      'There is no library folder yet, so songs have nowhere to go. Add one in Settings.'
    return false
  }
  const getOne = (chart: ChartData): void => {
    if (hasFolder()) void act(() => download(chart))
  }
  async function getAll(): Promise<void> {
    const found = $results
    if (found === null || taking || !hasFolder()) return
    taking = true
    actionDone = null
    await act(async () => {
      const name = await downloadAsSetlist(found.title, found.charts)
      actionDone = `Downloading ${found.charts.length} songs. They are on a new setlist called "${name}".`
    })
    taking = false
  }

  /** Saved mixes this build still understands. A later Encore may have saved one it does not. */
  const saved = $derived(
    $settings.savedMixes.filter(
      (one) =>
        (one.level === null || LEVELS.some((l) => l.id === one.level)) &&
        (one.length === null || LENGTHS.some((l) => l.id === one.length)) &&
        (one.era === null || ERAS.some((e) => e.id === one.era))
    ) as Mix[]
  )
  const isSaved = $derived(saved.some((one) => mixTitle(one) === mixTitle(mix)))
  const saveMix = (): Promise<void> =>
    act(() => patchSettings({ savedMixes: [...$settings.savedMixes, { ...mix }] }))
  const forget = (gone: Mix): Promise<void> =>
    act(() =>
      patchSettings({
        savedMixes: $settings.savedMixes.filter((one) => mixTitle(one as Mix) !== mixTitle(gone))
      })
    )
  function useMix(one: Mix): void {
    mix = { ...one }
    levelChosen = true
    findMix()
  }

  const waitingFor = (name: string): boolean => isWaitingFor($settings.waitingArtists, name)

  /** The three questions with a handful of answers each. Genre has its own row of chips. */
  const pickLevel = (id: Mix['level']): void => {
    levelChosen = true
    mix.level = id
  }
</script>

{#snippet segments(
  label: string,
  options: readonly { id: string; label: string }[],
  held: string | null,
  pick: (id: string | null) => void,
  any: string | null
)}
  <div class="ask" role="group" aria-label={label}>
    <span class="ask-label" aria-hidden="true">{label}</span>
    <div class="seg">
      {#if any !== null}
        <button class="seg-btn" aria-pressed={held === null} onclick={() => pick(null)}
          >{any}</button
        >
      {/if}
      {#each options as option (option.id)}
        <button class="seg-btn" aria-pressed={held === option.id} onclick={() => pick(option.id)}
          >{option.label}</button
        >
      {/each}
    </div>
  </div>
{/snippet}

<div class="discover">
  <header class="head">
    <h1>Discover</h1>
    <p class="lede">Songs you do not have yet, picked by mood instead of by name</p>
  </header>

  <section class="card mood" aria-labelledby="discover-mood">
    <h2 id="discover-mood">What are you in the mood for?</h2>
    <div class="chips" role="group" aria-label="Genre">
      <button class="chip" aria-pressed={mix.genre === null} onclick={() => (mix.genre = null)}
        >Anything</button
      >
      {#each GENRES as genre (genre)}
        <button class="chip" aria-pressed={mix.genre === genre} onclick={() => (mix.genre = genre)}
          >{genre}</button
        >
      {/each}
    </div>
    <div class="asks">
      {@render segments(
        'I play',
        PARTS,
        part,
        (id) => void act(() => patchSettings({ playedPart: id as Part })),
        null
      )}
      {@render segments(
        'How hard',
        LEVELS,
        mix.level,
        (id) => pickLevel(id as Mix['level']),
        'Any'
      )}
      {@render segments(
        'How long',
        LENGTHS,
        mix.length,
        (id) => (mix.length = id as Mix['length']),
        'Any'
      )}
      {@render segments('From', ERAS, mix.era, (id) => (mix.era = id as Mix['era']), 'Any year')}
    </div>
    {#if !levelChosen && $suggested !== null && mix.level === $suggested}
      <p class="hint">
        {LEVELS.find((l) => l.id === $suggested)?.label} is about what your Expert guitar scores say you
        can hit. Change it whenever you like.
      </p>
    {/if}
    <div class="go">
      <button class="btn primary" onclick={findMix}>Find me songs</button>
      {#if !isSaved}
        <button class="btn" onclick={() => void saveMix()}>Save this mix</button>
      {/if}
      {#each saved as one (mixTitle(one))}
        <span class="saved">
          <button class="saved-name" onclick={() => useMix(one)}>{mixTitle(one)}</button>
          <button
            class="saved-x"
            aria-label={`Forget the mix ${mixTitle(one)}`}
            onclick={() => void forget(one)}>×</button
          >
        </span>
      {/each}
    </div>
  </section>

  <div class="anchor" bind:this={resultsHead}></div>
  {#if actionError !== null}
    <p class="error" role="alert">
      {actionError}
      {#if $settings.libraryFolders.length === 0}
        <button class="btn" onclick={() => onNavigate('settings')}>Open Settings</button>
      {/if}
    </p>
  {/if}
  {#if $results !== null}
    {@const found = $results}
    <section aria-labelledby="discover-results" aria-busy={found.status === 'loading'}>
      <header class="block-head">
        <h2 id="discover-results">{found.title}</h2>
        {#if found.status === 'loading'}
          <span class="quiet" role="status">Asking Chorus Encore</span>
        {:else if found.charts.length > 0}
          <div class="acts">
            <button class="btn" onclick={() => void draw(found.source, 'shown')}>
              Give me others
            </button>
            <button class="btn" onclick={() => void draw(found.source, 'songs')}>Add more</button>
            <button class="btn primary" disabled={taking} onclick={() => void getAll()}>
              Download all as a setlist
            </button>
          </div>
        {/if}
      </header>
      {#if actionDone !== null}
        <p class="note" role="status">
          {actionDone}
          <button class="link" onclick={() => onNavigate('setlists')}>Open Setlists</button>
        </p>
      {/if}
      {#if !found.checked}
        <p class="note">
          Encore could not read your library, so you may already have some of these.
        </p>
      {/if}
      {#if found.charts.length > 0}
        <div class="tiles">
          {#each found.charts as chart (chart.chartId)}
            <DiscoverSong
              target={{ kind: 'remote', chart }}
              layout="tile"
              current={chart.chartId === openChartId}
              onSelect={onSelectChart}
              onDownload={() => getOne(chart)}
            />
          {/each}
        </div>
      {:else if found.status === 'ready' && found.error !== null}
        <p class="error" role="alert">
          {found.error}
          <button class="btn" onclick={() => void draw(found.source)}>Try again</button>
        </p>
      {:else if found.status === 'ready' && found.source.kind === 'artist' && found.total === 0}
        {@const name = found.source.name}
        <div class="nobody">
          <p>
            <strong>Nobody has charted {name} yet.</strong>
            {#if waitingFor(name)}
              Encore looks for {name} each time it starts, and Discover says so when there is one.
            {:else}
              Encore can look again each time it starts. Meanwhile, pick the genre above that comes
              closest.
            {/if}
          </p>
          {#if !waitingFor(name)}
            <button class="btn primary" onclick={() => void act(() => waitFor(name))}>
              Tell me when there is one
            </button>
          {/if}
        </div>
      {:else if found.status === 'ready'}
        <p class="note" role="status">
          {found.total === 0
            ? 'Nothing on Chorus fits all of that. Set one of your answers back to Any.'
            : 'You have seen or already own everything that came up. Try again for a different draw.'}
          {#if found.total !== 0}
            <button class="btn" onclick={() => void draw(found.source)}>Start over</button>
          {/if}
        </p>
      {/if}
    </section>
  {/if}

  <section class="card finder" aria-labelledby="discover-artist">
    <div>
      <h2 id="discover-artist">After a certain artist?</h2>
      <p class="quiet">If nobody has charted them yet, Encore can wait for you.</p>
    </div>
    <form
      onsubmit={(e) => {
        e.preventDefault()
        findArtist(artist)
      }}
    >
      <input type="text" aria-label="Artist" placeholder="Artist" bind:value={artist} />
      <button class="btn" type="submit" disabled={artist.trim() === ''}>Look</button>
    </form>
    {#if $settings.waitingArtists.length > 0}
      <ul class="waiting" aria-label="Artists you are waiting for">
        {#each $settings.waitingArtists as name (name)}
          {@const count = $arrived.get(name)}
          <li>
            <span class="w-name">{name}</span>
            {#if count === undefined}
              <span class="quiet">Nothing yet</span>
            {:else}
              <button class="btn primary" onclick={() => findArtist(name)}>
                {count.toLocaleString()}
                {count === 1 ? 'chart' : 'charts'} now
              </button>
            {/if}
            <button
              class="link"
              aria-label={`Stop waiting for ${name}`}
              onclick={() => void act(() => stopWaiting(name))}>Remove</button
            >
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  {#if $forYou.shelves.length > 0 || $forYou.status === 'loading'}
    <section aria-labelledby="discover-you">
      <header class="block-head">
        <h2 id="discover-you">For you</h2>
        {#if $forYou.status === 'loading'}
          <span class="quiet" role="status">Looking at what you play</span>
        {:else}
          <button class="btn" onclick={() => void loadForYou(part)}>Show me different ones</button>
        {/if}
      </header>
      <div class="shelves">
        {#each $forYou.shelves as shelf (shelf.id)}
          <section class="card shelf" aria-label={shelf.title}>
            <header class="block-head">
              <h3>{shelf.title}</h3>
              {#if shelf.kind === 'remote'}
                <button
                  class="link"
                  aria-label={`More like: ${shelf.title}`}
                  onclick={() => start(shelf.source)}>More</button
                >
              {/if}
            </header>
            {#if shelf.kind === 'remote'}
              {#each shelf.charts as chart (chart.chartId)}
                <DiscoverSong
                  target={{ kind: 'remote', chart }}
                  layout="line"
                  current={chart.chartId === openChartId}
                  onSelect={onSelectChart}
                  onDownload={() => getOne(chart)}
                />
              {/each}
            {:else}
              {#each shelf.records as record (record.path)}
                <DiscoverSong
                  target={{ kind: 'local', record }}
                  layout="line"
                  onSelect={onSelectChart}
                />
              {/each}
            {/if}
          </section>
        {/each}
      </div>
    </section>
  {/if}

  <section aria-labelledby="discover-lists">
    <header class="block-head">
      <h2 id="discover-lists">Ready-made lists</h2>
      <span class="quiet">
        {levelChosen && mix.level !== null
          ? `At the level you picked: ${LEVELS.find((l) => l.id === mix.level)?.label}`
          : 'Different songs every time'}
      </span>
    </header>
    <div class="lists">
      {#each READY_LISTS as list (list.id)}
        <button class="list" onclick={() => openList(list)}>
          <span class="l-title">{list.title}</span>
          <span class="l-about">{list.about}</span>
        </button>
      {/each}
    </div>
  </section>
</div>

<style>
  /* A container for the reason Home is one: the chart panel takes 374px of the window or none. */
  .discover {
    display: flex;
    flex-direction: column;
    gap: 22px;
    padding: 22px 24px 26px;
    container: discover / inline-size;
  }
  h1,
  h2,
  h3,
  p {
    margin: 0;
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 12px;
    margin-bottom: -8px;
  }
  h1 {
    font-size: var(--fs-heading);
    font-weight: 700;
    letter-spacing: var(--ls-tight);
    line-height: var(--lh-display);
  }
  h2 {
    font-size: var(--fs-emphasis);
    font-weight: 700;
    line-height: var(--lh-tight);
  }
  h3 {
    font-size: var(--fs-body);
    font-weight: 600;
    line-height: var(--lh-tight);
  }
  .lede,
  .quiet {
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-3);
  }
  .card {
    padding: 16px;
    background: var(--ground-3);
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
  }
  .mood {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .chips,
  .go,
  .acts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .go,
  .acts {
    gap: 8px;
  }
  .chip {
    height: 30px;
    padding: 0 12px;
    border: 1px solid var(--border-2);
    border-radius: 15px;
    background: var(--ground-4);
    color: var(--text-2);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    font-weight: 600;
    cursor: pointer;
    transition:
      background var(--t-fast) var(--ease),
      color var(--t-fast) var(--ease);
  }
  .chip:hover {
    background: var(--ground-5);
    color: var(--text-1);
  }
  .chip[aria-pressed='true'] {
    border-color: var(--accent);
    background: var(--accent-dim);
    color: var(--accent-tint);
  }
  .asks {
    display: flex;
    flex-wrap: wrap;
    gap: 10px 20px;
  }
  .ask {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    min-width: 0;
  }
  .ask-label {
    font-size: var(--fs-secondary);
    color: var(--text-2);
  }
  .seg {
    display: flex;
    flex-wrap: wrap;
    gap: 2px;
    padding: 3px;
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
    background: var(--ground-0);
  }
  .seg-btn {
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
  .seg-btn[aria-pressed='true'] {
    background: var(--ground-5);
    color: var(--text-1);
  }
  .hint,
  .note {
    font-size: var(--fs-secondary);
    line-height: var(--lh-prose);
    color: var(--text-2);
  }
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 30px;
    padding: 0 12px;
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
  .btn:hover:not(:disabled) {
    background: var(--ground-5);
    border-color: var(--border-hover);
  }
  .btn.primary {
    border-color: transparent;
    background: var(--accent-grad);
    color: var(--on-accent);
  }
  .btn.primary:hover:not(:disabled) {
    background: var(--accent-grad);
    filter: brightness(1.1);
  }
  .btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .link {
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent-text);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    font-weight: 600;
    cursor: pointer;
  }
  .link:hover {
    text-decoration: underline;
  }
  .saved {
    display: inline-flex;
    align-items: center;
    height: 30px;
    border: 1px solid var(--border-2);
    border-radius: var(--radius-sm);
    color: var(--text-2);
  }
  .saved button {
    height: 100%;
    border: 0;
    background: none;
    color: inherit;
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    cursor: pointer;
  }
  .saved button:hover {
    color: var(--text-1);
  }
  .saved-name {
    padding: 0 2px 0 10px;
  }
  .saved-x {
    padding: 0 9px 0 6px;
  }
  /* Nothing to see: it is where the page scrolls to, and the gap it would add is taken back. */
  .anchor {
    margin-bottom: -22px;
  }
  .block-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 12px;
    min-height: 30px;
    margin-bottom: 12px;
  }
  .note,
  .error {
    margin-bottom: 12px;
  }
  .error {
    padding-left: 10px;
    border-left: 2px solid var(--danger);
    font-size: var(--fs-secondary);
    line-height: var(--lh-prose);
    color: var(--text-1);
  }
  .tiles {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(158px, 1fr));
    gap: 12px;
  }
  .nobody {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 16px;
    border: 1px solid var(--border-2);
    border-radius: var(--radius);
    font-size: var(--fs-body);
    line-height: var(--lh-prose);
    color: var(--text-2);
  }
  .nobody p {
    max-width: 62ch;
  }
  .nobody strong {
    display: block;
    color: var(--text-1);
  }
  .finder {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .finder form {
    display: flex;
    gap: 8px;
    flex: 0 1 340px;
  }
  .finder input {
    flex: 1;
    min-width: 0;
    height: 30px;
    padding: 0 10px;
    border: 1px solid var(--border-2);
    border-radius: var(--radius-sm);
    background: var(--ground-0);
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
  }
  .waiting {
    flex-basis: 100%;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .waiting li {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 38px;
    border-top: 1px solid var(--row-rule);
  }
  .w-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--fs-body);
    font-weight: 600;
  }
  .shelves {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 380px), 1fr));
    gap: 12px;
  }
  .shelf {
    min-width: 0;
    padding: 12px 8px 8px;
  }
  .shelf .block-head {
    margin: 0 8px 4px;
    min-height: 0;
  }
  .lists {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(214px, 1fr));
    gap: 12px;
  }
  .list {
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-height: 84px;
    padding: 14px;
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
    background: var(--ground-3);
    font-family: var(--font-ui);
    text-align: left;
    cursor: pointer;
    transition:
      background var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .list:hover {
    background: var(--ground-4);
    border-color: var(--border-2);
  }
  .l-title {
    font-size: var(--fs-emphasis);
    font-weight: 700;
    line-height: var(--lh-tight);
    color: var(--text-1);
  }
  .l-about {
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-3);
  }
</style>
