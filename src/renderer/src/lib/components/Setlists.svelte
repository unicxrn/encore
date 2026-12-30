<script lang="ts">
  import { tick, untrack } from 'svelte'
  import { SvelteMap, SvelteSet } from 'svelte/reactivity'
  import { artUrl } from '../../../../shared/art'
  import { msToTime, fallbackChartName, stripRichText } from '../../../../shared/format'
  import {
    SETLISTS_ARE_ENCORES,
    SETLIST_NAME_MAX,
    setlistEntryId,
    setlistName,
    type Setlist,
    type SetlistEntry
  } from '../../../../shared/setlists'
  import type { ChartRecord } from '../../../../shared/schemas'
  import Icon from './Icon.svelte'
  import { encore } from '../stores/bridge'
  import {
    createSetlist,
    deleteSetlist,
    moveSetlistEntry,
    reloadSetlists,
    renameSetlist,
    setlists,
    setSetlistEntry
  } from '../stores/setlists'
  import { cardLine, mosaicCovers, setlistTotals, totalsParts, type Held } from '../setlist-view'
  import type { ChartTarget } from './Home.svelte'

  /**
   * The Setlists view: where a setlist is read, played and put in order.
   *
   * ## What a setlist is here, and the one thing it is not
   *
   * Clone Hero has no setlist format. That was checked rather than assumed, and shared/setlists.ts
   * lists what was looked at. The screen says so in one short line beside its title, with the
   * whole account on that line's hover, and again in the card a user with no setlists meets
   * before they build one. It is not repeated on each row or each card, because a caveat read
   * four times is one a reader stops reading.
   *
   * ## Why the shape is a list of setlists beside the open one
   *
   * The setlists are a column of cards and the open one is the table beside them, as long as the
   * view has the room for both. Under 820px of view the cards move above the table instead: the
   * table is an ORDER, readable only as rows the eye can run down, and it is the half that must
   * not be squeezed. The chart panel takes 374px off this view when a row is opened, so that
   * narrower shape is an ordinary one and not a corner case.
   *
   * ## Why a row is drawn from the entry and not from a record
   *
   * The Library's row is a chart the catalog holds. Half the rows here may have no record at all:
   * a setlist entry is three names (shared/setlists.ts), so it survives the chart being deleted,
   * and it can be made for a chart on Chorus that was never downloaded. So a row is drawn from the
   * ENTRY, and the catalog's answer adds the cover, the length and the way into the chart panel
   * to the ones the library has.
   */
  let {
    onSelectChart,
    onPlayAll,
    onFindChart
  }: {
    /** Hand a chart the library holds to the chart panel, as the Library and Explore do. */
    onSelectChart?: (target: ChartTarget) => void
    /**
     * Play the open setlist in its own order. Handed only the entries the library holds: an
     * entry for a chart that was deleted or never downloaded has nothing to play, and the
     * queue would only step over it. Optional, and with none passed the button is not drawn.
     */
    onPlayAll?: (charts: ChartRecord[]) => void
    /**
     * Look for a chart the library does not hold on Chorus Encore: the text goes to the global
     * search and the app goes to Explore. Optional, and with none passed the link is not drawn.
     */
    onFindChart?: (text: string) => void
  } = $props()

  let openId = $state<string | null>(null)
  let loadError = $state<string | null>(null)
  let actionError = $state<string | null>(null)
  let creating = $state(false)
  let newName = $state('')
  let renaming = $state(false)
  let renameValue = $state('')
  /** The setlist a delete is waiting on. Confirmed in place; see the button's comment. */
  let confirmingDelete = $state<string | null>(null)

  let newInput = $state<HTMLInputElement | null>(null)
  let newButton = $state<HTMLButtonElement | null>(null)
  let renameInput = $state<HTMLInputElement | null>(null)
  let renameButton = $state<HTMLButtonElement | null>(null)
  let deleteButton = $state<HTMLButtonElement | null>(null)
  let keepButton = $state<HTMLButtonElement | null>(null)
  let rowsBody = $state<HTMLTableSectionElement | null>(null)

  /**
   * What the library holds for each setlist's entries, by setlist and then by entry.
   *
   * By ENTRY and not by position. The answer from main is a list aligned to the entries as they
   * stood when it was asked, and this view reorders and removes entries without asking again.
   * An earlier version kept the list as it came and read it by index, so after a move every
   * length and every "not in your library" below the moved row sat against the wrong chart.
   *
   * An entry with nothing here has not been answered for, which is a third state and not the
   * same as missing: see `Held` in setlist-view.ts.
   */
  const held = new SvelteMap<string, Map<string, ChartRecord | null>>()
  /** Covers that failed to load, so a tile falls back to the placeholder instead of a torn image. */
  const artFailed = new SvelteSet<string>()

  const open = $derived($setlists.find((list) => list.id === openId) ?? null)
  /** No setlists, and that is known: the list was read and came back empty. */
  const nothingYet = $derived($setlists.length === 0 && loadError === null)

  const recordOf = (listId: string, entry: SetlistEntry): Held =>
    held.get(listId)?.get(setlistEntryId(entry))
  const recordsOf = (list: Setlist): Held[] => list.entries.map((entry) => recordOf(list.id, entry))

  /** The open setlist's answers, in its own order. */
  const charts = $derived(open === null ? [] : recordsOf(open))
  /** The open setlist's charts the library holds, in the setlist's order. */
  const playable = $derived(
    charts.filter((record): record is ChartRecord => record !== null && record !== undefined)
  )
  const totals = $derived(setlistTotals(charts))

  /**
   * Open the first setlist when nothing is open, and close one that has gone.
   *
   * Reading `$setlists` rather than owning a copy is what makes a setlist deleted in this view and
   * one deleted from the chart panel behave the same way: the list is main's answer, and this
   * follows it.
   */
  $effect(() => {
    const lists = $setlists
    if (lists.length === 0) {
      openId = null
      return
    }
    if (openId === null || !lists.some((list) => list.id === openId)) openId = lists[0].id
  })

  /**
   * The setlists a read is in flight for. A plain record and not a reactive set on purpose:
   * nothing is drawn from it, and `readCharts` is called from inside effects, which would
   * otherwise depend on the very thing they write.
   */
  const reading: Record<string, true> = {}
  const signature = (list: Setlist): string => list.entries.map(setlistEntryId).join('\u0001')

  /**
   * Ask main what the library holds for one setlist, and keep the answer only if it still fits.
   *
   * The answer is aligned to the entries by index, so it is only as good as the entries it was
   * asked about. A write that lands while the read is in flight changes them, and a move changes
   * them without changing how many there are, which no length check would notice. So the entries
   * are compared before and after, and a read that was overtaken is thrown away and asked again.
   *
   * A failure leaves the setlist unanswered on purpose: every row still draws from its entry,
   * and what is lost is the covers, the lengths and Play all. A message about a failed join would
   * be a screen-wide alarm for a column of blanks.
   */
  async function readCharts(id: string): Promise<void> {
    if (reading[id]) return
    const asked = $setlists.find((list) => list.id === id)
    if (asked === undefined || asked.entries.length === 0) return
    reading[id] = true
    const was = signature(asked)
    let overtaken = false
    try {
      const answer: unknown = await encore().setlistsCharts({ id })
      const now = $setlists.find((list) => list.id === id)
      if (now !== undefined) {
        if (signature(now) !== was) {
          overtaken = true
        } else if (Array.isArray(answer) && answer.length === now.entries.length) {
          held.set(
            id,
            new Map(
              now.entries.map((entry, index) => [
                setlistEntryId(entry),
                (answer[index] as ChartRecord | null | undefined) ?? null
              ])
            )
          )
        }
      }
    } catch {
      // Left unanswered. See above.
    } finally {
      delete reading[id]
    }
    if (overtaken) void readCharts(id)
  }

  /**
   * Every setlist is asked about, not only the open one, because each card draws covers and a
   * running time. A setlist whose entries are all answered for is skipped, which is what makes a
   * move or a removal cost no read at all.
   */
  $effect(() => {
    for (const list of $setlists) {
      const known = untrack(() => held.get(list.id))
      if (list.entries.every((entry) => known?.has(setlistEntryId(entry)))) continue
      void readCharts(list.id)
    }
  })

  /**
   * The open setlist is asked about again each time it is opened, answered or not: what the
   * library holds is the one part of a setlist that changes behind this view's back, when a
   * download lands or a chart is removed. The rows keep what they had until the new answer is in.
   */
  $effect(() => {
    const id = openId
    if (id !== null) untrack(() => void readCharts(id))
  })

  $effect(() => {
    void reloadSetlists().catch((err: unknown) => {
      loadError = err instanceof Error ? err.message : String(err)
    })
  })

  const entryTitle = (entry: SetlistEntry, record: Held): string =>
    stripRichText(entry.name) || (record ? fallbackChartName(record.path) : entry.name)

  const coverOf = (record: Held): string | null =>
    record?.albumArtMd5 && !artFailed.has(record.albumArtMd5) ? artUrl(record.albumArtMd5) : null

  const setlistCountLabel = (n: number): string => `${n} ${n === 1 ? 'setlist' : 'setlists'}`

  async function act(work: () => Promise<void>): Promise<boolean> {
    actionError = null
    try {
      await work()
      return true
    } catch (err) {
      actionError = err instanceof Error ? err.message : String(err)
      return false
    }
  }

  function pick(id: string): void {
    openId = id
    renaming = false
    confirmingDelete = null
  }

  async function startNew(): Promise<void> {
    creating = true
    await tick()
    newInput?.focus()
  }

  async function cancelNew(): Promise<void> {
    creating = false
    newName = ''
    await tick()
    newButton?.focus()
  }

  async function submitNew(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    const wanted = newName
    if (setlistName(wanted) === '') return
    await act(async () => {
      await createSetlist(wanted)
      newName = ''
      creating = false
      // Open what was just made. The store's list is main's answer and main stores the name
      // collapsed, so the new setlist is found by the name as stored and not as typed.
      const made = $setlists.find((list) => list.name === setlistName(wanted))
      if (made !== undefined) pick(made.id)
    })
  }

  async function startRename(list: Setlist): Promise<void> {
    renameValue = list.name
    renaming = true
    confirmingDelete = null
    await tick()
    renameInput?.focus()
    renameInput?.select()
  }

  async function stopRename(): Promise<void> {
    renaming = false
    await tick()
    renameButton?.focus()
  }

  async function submitRename(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    const list = open
    if (list === null) return
    if (await act(() => renameSetlist(list.id, renameValue))) await stopRename()
  }

  /**
   * The first press of Delete. It only arms the second.
   *
   * Focus goes to Keep, and Keep is drawn where Delete was. Both are so that the second press of
   * a double click, or a second Enter, lands on the button that changes nothing: a confirmation
   * that the same gesture walks straight through is not one.
   */
  async function askDelete(list: Setlist): Promise<void> {
    confirmingDelete = list.id
    await tick()
    keepButton?.focus()
  }

  async function keep(): Promise<void> {
    confirmingDelete = null
    await tick()
    deleteButton?.focus()
  }

  async function confirmDelete(list: Setlist): Promise<void> {
    if (await act(() => deleteSetlist(list.id))) confirmingDelete = null
  }

  const rowButton = (index: number, which: string): HTMLButtonElement | null =>
    rowsBody?.rows[index]?.querySelector<HTMLButtonElement>(`button.${which}`) ?? null

  /**
   * Move an entry one place, and keep the keyboard on it.
   *
   * The row is moved in the document when the order changes, and a moved element loses focus, so
   * a second press of the same key would otherwise go nowhere. Focus goes back to the same
   * button on the same chart, or to its opposite when the chart has reached an end and that
   * button is now disabled.
   *
   * One place at a time is all there is, and there is no dragging a row, because one place is
   * the only move main offers: `setlists:move-entry` takes a step of one. A drag of twenty
   * places would be twenty writes, any of which can be refused with the row left part of the
   * way. It waits for a channel that moves an entry to a position in one write.
   */
  async function move(list: Setlist, entry: SetlistEntry, delta: -1 | 1): Promise<void> {
    const id = setlistEntryId(entry)
    if (!(await act(() => moveSetlistEntry(list.id, entry, delta)))) return
    await tick()
    const index =
      $setlists.find((l) => l.id === list.id)?.entries.findIndex((e) => setlistEntryId(e) === id) ??
      -1
    if (index < 0) return
    const [first, second] = delta < 0 ? ['up', 'down'] : ['down', 'up']
    const target = rowButton(index, first)
    ;(target !== null && !target.disabled ? target : rowButton(index, second))?.focus()
  }

  /** Take an entry out, and leave the keyboard on the row that took its place. */
  async function remove(list: Setlist, entry: SetlistEntry, index: number): Promise<void> {
    if (!(await act(() => setSetlistEntry(list.id, entry, false)))) return
    await tick()
    const left = $setlists.find((l) => l.id === list.id)?.entries.length ?? 0
    if (left > 0) rowButton(Math.min(index, left - 1), 'remove')?.focus()
  }

  /** What Chorus is asked for: the song and who it is by, which is how a person would type it. */
  const findText = (entry: SetlistEntry): string =>
    [stripRichText(entry.name), stripRichText(entry.artist)].filter(Boolean).join(' ')
</script>

{#snippet mosaic(covers: string[])}
  <!-- Decorative: the name beside it already says which setlist this is. One cover is drawn
       whole, because a quarter of a picture beside three blanks reads as a fault. -->
  <span class="mosaic" class:one={covers.length === 1} aria-hidden="true">
    {#if covers.length === 1}
      <img src={artUrl(covers[0])} alt="" loading="lazy" onerror={() => artFailed.add(covers[0])} />
    {:else}
      {#each [0, 1, 2, 3] as slot (slot)}
        {#if covers[slot]}
          <img
            src={artUrl(covers[slot])}
            alt=""
            loading="lazy"
            onerror={() => artFailed.add(covers[slot])}
          />
        {:else}
          <span class="tile"></span>
        {/if}
      {/each}
    {/if}
  </span>
{/snippet}

<!-- The one way a setlist is made, drawn in one of two places: in the title row, or in the card
     a user with no setlists is looking at, where a second button in the corner would be the
     same offer made twice. -->
{#snippet newSetlist()}
  {#if creating}
    <form class="inline" onsubmit={(e) => void submitNew(e)}>
      <input
        class="typed"
        type="text"
        aria-label="New setlist name"
        placeholder="Setlist name"
        maxlength={SETLIST_NAME_MAX}
        bind:value={newName}
        bind:this={newInput}
        onkeydown={(e) => {
          if (e.key === 'Escape') void cancelNew()
        }}
      />
      <button class="btn primary" type="submit" disabled={setlistName(newName) === ''}
        >Create</button
      >
      <button class="btn ghost" type="button" onclick={() => void cancelNew()}>Cancel</button>
    </form>
  {:else}
    <button class="btn primary" bind:this={newButton} onclick={() => void startNew()}>
      <Icon name="plus" size={13} />
      New setlist
    </button>
  {/if}
{/snippet}

<div class="setlists">
  <div class="page">
    <header class="head">
      <div class="titles">
        <h1>Setlists</h1>
        {#if $setlists.length > 0}
          <span class="count">{setlistCountLabel($setlists.length)}</span>
        {/if}
        <!-- The one thing a setlist is not, in a line short enough to be read every visit. The
             whole account is on the hover; see the component comment. -->
        <span class="where" title={SETLISTS_ARE_ENCORES}
          >Kept in Encore, not read by Clone Hero</span
        >
      </div>
      {#if !nothingYet}
        <div class="head-tools">
          {@render newSetlist()}
        </div>
      {/if}
    </header>

    {#if loadError !== null}
      <p class="error" role="alert">Encore could not read your setlists: {loadError}</p>
    {/if}
    {#if actionError !== null}
      <p class="error" role="alert">{actionError}</p>
    {/if}

    {#if $setlists.length === 0}
      <!-- Not drawn over a failed read: "no setlists yet" would be a claim about the user's
           setlists made by a screen that could not read them. -->
      {#if nothingYet}
        <div class="blank">
          {@render mosaic([])}
          <h2 class="blank-title">No setlists yet</h2>
          <p class="blank-text">
            A setlist is charts in the order you mean to play them, with a running time. It is kept
            in Encore: Clone Hero does not read it and nothing on disk moves.
          </p>
          <div class="blank-new">{@render newSetlist()}</div>
        </div>
      {/if}
    {:else}
      <div class="body">
        <!-- `aria-pressed` rather than a tablist: these are buttons that change what the page is
             about, and the table beside them is the page rather than a tab panel inside it. -->
        <div class="lists" role="group" aria-label="Your setlists">
          {#each $setlists as list (list.id)}
            {@const records = recordsOf(list)}
            <button class="card" aria-pressed={list.id === openId} onclick={() => pick(list.id)}>
              {@render mosaic(mosaicCovers(records, artFailed))}
              <span class="card-text">
                <span class="card-name">{list.name}</span>
                <span class="card-meta">{cardLine(setlistTotals(records))}</span>
              </span>
            </button>
          {/each}
        </div>

        {#if open !== null}
          <section class="open" aria-label={open.name}>
            <header class="open-head">
              {#if renaming}
                <form class="inline rename" onsubmit={(e) => void submitRename(e)}>
                  <input
                    class="typed"
                    type="text"
                    aria-label="Setlist name"
                    maxlength={SETLIST_NAME_MAX}
                    bind:value={renameValue}
                    bind:this={renameInput}
                    onkeydown={(e) => {
                      if (e.key === 'Escape') void stopRename()
                    }}
                  />
                  <button class="btn" type="submit" disabled={setlistName(renameValue) === ''}
                    >Save</button
                  >
                  <button class="btn ghost" type="button" onclick={() => void stopRename()}
                    >Cancel</button
                  >
                </form>
              {:else}
                <div class="open-titles">
                  <h2 class="open-name" title={open.name}>{open.name}</h2>
                  <p class="s-summary">{totalsParts(totals).join(' · ')}</p>
                </div>
                <div class="open-acts">
                  {#if onPlayAll && playable.length > 0}
                    <button
                      class="btn primary"
                      title={playable.length === open.entries.length
                        ? 'Play this setlist in order'
                        : `Play the ${playable.length} of ${open.entries.length} that are in your library, in order`}
                      onclick={() => onPlayAll(playable)}
                    >
                      <Icon name="play" size={12} />Play all
                    </button>
                  {/if}
                  {#if confirmingDelete === open.id}
                    <!-- Confirmed in place rather than in a dialog. Deleting a setlist takes
                         nothing off disk (catalog/setlists.ts holds no path to take), so the
                         whole cost of getting it wrong is retyping a name and re-adding charts,
                         which a second button covers and a modal would over-dress. Keep is last
                         so it sits where Delete was: see `askDelete`. -->
                    <button
                      class="btn danger"
                      aria-label={`Delete ${open.name}, charts stay`}
                      onclick={() => void confirmDelete(open)}>Delete, charts stay</button
                    >
                    <button class="btn" bind:this={keepButton} onclick={() => void keep()}
                      >Keep</button
                    >
                  {:else}
                    <button
                      class="btn"
                      bind:this={renameButton}
                      onclick={() => void startRename(open)}>Rename</button
                    >
                    <button
                      class="btn"
                      bind:this={deleteButton}
                      onclick={() => void askDelete(open)}>Delete</button
                    >
                  {/if}
                </div>
              {/if}
            </header>

            {#if open.entries.length === 0}
              <div class="hollow">
                <h3 class="hollow-title">No charts in this setlist yet</h3>
                <p class="hollow-text">
                  Tick charts in the Library and press Add to setlist, or open a chart and use the
                  Add to setlist button in the chart panel.
                </p>
              </div>
            {:else}
              <div class="table">
                <table aria-label={`Charts in ${open.name}`}>
                  <thead>
                    <tr>
                      <th class="c-pos" scope="col"><span class="sr-only">Position</span>#</th>
                      <th class="c-chart" scope="col">Chart</th>
                      <th class="c-charter" scope="col">Charter</th>
                      <th class="c-length" scope="col">Length</th>
                      <th class="c-acts" scope="col"><span class="sr-only">Order</span></th>
                    </tr>
                  </thead>
                  <tbody bind:this={rowsBody}>
                    {#each open.entries as entry, index (setlistEntryId(entry))}
                      {@const record = recordOf(open.id, entry)}
                      {@const title = entryTitle(entry, record)}
                      {@const art = coverOf(record)}
                      {@const opens = record !== null && record !== undefined && !!onSelectChart}
                      <!-- The row takes the pointer and the title inside it takes the keyboard,
                           as the Library's row does: the title's press arrives here as a click
                           like any other, which is why the row needs no key handler. Only a row
                           the library holds opens anything. -->
                      <!-- svelte-ignore a11y_click_events_have_key_events -->
                      <tr
                        class="s-row"
                        class:missing={record === null}
                        class:opens
                        onclick={() => {
                          if (record && onSelectChart) onSelectChart({ kind: 'local', record })
                        }}
                      >
                        <td class="c-pos mono">{index + 1}</td>
                        <th class="c-chart" scope="row">
                          <span class="chart">
                            {#if art}
                              <img
                                class="thumb"
                                src={art}
                                alt=""
                                loading="lazy"
                                onerror={() =>
                                  record?.albumArtMd5 && artFailed.add(record.albumArtMd5)}
                              />
                            {:else}
                              <span class="thumb placeholder" aria-hidden="true"></span>
                            {/if}
                            <span class="song">
                              {#if opens}
                                <button
                                  class="s-name title"
                                  aria-label={`Show ${title} in the chart panel`}
                                  title="Show this chart in the panel on the right">{title}</button
                                >
                              {:else}
                                <span class="s-name title">{title}</span>
                              {/if}
                              <span class="meta">
                                <span class="artist"
                                  >{stripRichText(entry.artist) || 'No artist'}</span
                                >
                                {#if record === null}
                                  <!-- Not an error and not a warning. The entry is doing exactly
                                       what it was designed to do: hold onto a chart the library
                                       does not currently have. -->
                                  <span class="s-gone"
                                    ><span class="said">Not in your library</span><span
                                      class="said-short">Missing</span
                                    ></span
                                  >
                                  {#if onFindChart}
                                    <button
                                      class="find"
                                      aria-label={`Find ${title} on Chorus`}
                                      onclick={() => onFindChart(findText(entry))}
                                      >Find on Chorus</button
                                    >
                                  {/if}
                                {/if}
                              </span>
                            </span>
                          </span>
                        </th>
                        <td class="c-charter">
                          <span class="charter">{stripRichText(entry.charter)}</span>
                        </td>
                        <!-- Blank while the library has not answered, a dash once it has and
                             there is no length to print, which is what `msToTime` answers for
                             none. A dash before the answer would say the chart has no length,
                             which nothing has checked. -->
                        <td class="c-length mono s-len"
                          >{record === undefined ? '' : msToTime(record?.songLength)}</td
                        >
                        <!-- svelte-ignore a11y_click_events_have_key_events -->
                        <td class="c-acts" onclick={(e) => e.stopPropagation()}>
                          <span class="acts">
                            <button
                              class="icon up"
                              aria-label={`Move ${title} up`}
                              title="Move up"
                              disabled={index === 0}
                              onclick={() => void move(open, entry, -1)}
                            >
                              <svg viewBox="0 0 24 24" aria-hidden="true"
                                ><path d="m6 14 6-6 6 6" /></svg
                              >
                            </button>
                            <button
                              class="icon down"
                              aria-label={`Move ${title} down`}
                              title="Move down"
                              disabled={index === open.entries.length - 1}
                              onclick={() => void move(open, entry, 1)}
                            >
                              <svg viewBox="0 0 24 24" aria-hidden="true"
                                ><path d="m6 10 6 6 6-6" /></svg
                              >
                            </button>
                            <button
                              class="icon remove"
                              aria-label={`Take ${title} out of ${open.name}`}
                              title="Take out of this setlist. The chart stays in your library."
                              onclick={() => void remove(open, entry, index)}
                            >
                              <svg viewBox="0 0 24 24" aria-hidden="true"
                                ><path d="M18 6 6 18M6 6l12 12" /></svg
                              >
                            </button>
                          </span>
                        </td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            {/if}
          </section>
        {/if}
      </div>
    {/if}
  </div>
</div>

<style>
  /* The width the page lays itself out against. A container query rather than a media query
     because window width does not answer it: the chart panel is 374px and opens when a row here
     is pressed, so this column is 908px at a 1120px window and 694px at a 1280px one with the
     panel open. Declared on the root and the padding put on `.page` inside it, because a
     container query cannot restyle the container it is asking about. */
  .setlists {
    height: 100%;
    container-type: inline-size;
    container-name: setlists;
  }
  /* The Library's page box, to the pixel: the same inset, so the two titles sit on one line as
     the sidebar moves between them. */
  .page {
    display: flex;
    flex-direction: column;
    height: 100%;
    padding: 18px 24px 16px;
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    min-height: 28px;
    margin-bottom: 12px;
  }
  .titles {
    display: flex;
    align-items: baseline;
    gap: 12px;
    min-width: 0;
  }
  h1 {
    margin: 0;
    font-size: var(--fs-heading);
    font-weight: 700;
    letter-spacing: var(--ls-tight);
    line-height: var(--lh-display);
  }
  .count,
  .where {
    font-size: var(--fs-secondary);
    color: var(--text-3);
    white-space: nowrap;
  }
  /* The line gives way before the title and the count do. Its full account is on the hover, so
     an ellipsis here loses nothing that cannot be read. */
  .where {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: help;
  }
  .count + .where::before {
    content: '\00b7';
    margin-right: 12px;
  }
  .head-tools {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-left: auto;
  }
  .inline {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .typed {
    flex: 1 1 220px;
    min-width: 0;
    width: 220px;
    height: 28px;
    padding: 0 10px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-1);
    background: var(--ground-0);
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    transition: border-color var(--t-fast) var(--ease);
  }
  .typed:hover,
  .typed:focus {
    border-color: var(--border-2);
  }

  /* The Library's button, so a control here and a control there are the same object. */
  .btn {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    flex: none;
    height: 28px;
    padding: 0 10px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-2);
    background: var(--ground-4);
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    font-weight: 600;
    line-height: var(--lh-flat);
    white-space: nowrap;
    cursor: pointer;
    transition:
      border-color var(--t-fast) var(--ease),
      background var(--t-fast) var(--ease),
      filter var(--t-fast) var(--ease);
  }
  .btn:hover:not(:disabled) {
    background: var(--ground-5);
  }
  .btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
  /* --accent-grad and not --accent: tokens.css records white on the flat accent as under AA on
     the two dark themes, and the gradient is the fill that clears it. */
  .btn.primary {
    background: var(--accent-grad);
    border-color: transparent;
    color: var(--on-accent);
  }
  .btn.primary:hover:not(:disabled) {
    background: var(--accent-grad);
    filter: brightness(1.12);
  }
  /* Red text on the quiet box, not a red box: it has to be findable and must not be louder than
     Play all beside it. */
  .btn.danger {
    border-color: var(--danger);
    background: transparent;
    color: var(--danger);
  }
  .btn.danger:hover:not(:disabled) {
    background: var(--ground-4);
  }
  .btn.ghost {
    background: transparent;
    border-color: transparent;
    color: var(--text-2);
  }
  .error {
    margin: 0 0 12px;
    max-width: 78ch;
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--warning);
  }

  /* Four covers in a square. The tiles are drawn even when there is nothing to put in them, so
     a card is the same shape whether or not its covers have arrived. */
  .mosaic {
    flex: none;
    display: grid;
    grid-template-columns: 1fr 1fr;
    grid-template-rows: 1fr 1fr;
    gap: 1px;
    width: 44px;
    height: 44px;
    border-radius: var(--radius-sm);
    overflow: hidden;
    background: var(--border-1);
  }
  .mosaic.one {
    display: block;
  }
  .mosaic img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
    background: var(--ground-4);
  }
  .mosaic .tile {
    background: var(--ground-4);
  }

  /* No setlists at all: one card in the upper part of the page, where the eye already is after
     the title, and not centred in a pane that can be a thousand pixels tall. */
  .blank {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    align-self: center;
    width: min(440px, 100%);
    margin-top: 6vh;
    padding: 28px 28px 26px;
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
    background: var(--ground-2);
    text-align: center;
  }
  .blank .mosaic {
    width: 56px;
    height: 56px;
    margin-bottom: 4px;
  }
  .blank-title,
  .hollow-title {
    margin: 0;
    font-size: var(--fs-emphasis);
    font-weight: 600;
    line-height: var(--lh-tight);
    color: var(--text-1);
  }
  .blank-text,
  .hollow-text {
    margin: 0;
    font-size: var(--fs-secondary);
    line-height: var(--lh-prose);
    color: var(--text-2);
  }
  .blank-new {
    display: flex;
    justify-content: center;
    max-width: 100%;
    margin-top: 6px;
  }

  /* The setlists and the open one, side by side. The column of cards is a share of the width
     held between two sizes: under 248px a name of ordinary length is cut, and past 320px it is
     taking room from the table for nothing. */
  .body {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: clamp(248px, 22%, 320px) minmax(0, 1fr);
    gap: 16px;
  }
  .lists {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-height: 0;
    overflow-y: auto;
    /* Room for the focus ring, which the scroller would otherwise clip on every side. */
    margin: -3px;
    padding: 3px;
  }
  .card {
    flex: none;
    display: flex;
    align-items: center;
    gap: 11px;
    min-width: 0;
    padding: 8px;
    border-radius: var(--radius);
    border: 1px solid var(--border-1);
    background: var(--ground-2);
    color: var(--text-1);
    font-family: var(--font-ui);
    text-align: left;
    cursor: pointer;
    transition:
      border-color var(--t-fast) var(--ease),
      background var(--t-fast) var(--ease);
  }
  .card:hover {
    background: var(--ground-3);
  }
  /* --accent-dim is the wash a ticked row in the Library carries, so "this one" is the same
     colour in both places. */
  .card[aria-pressed='true'] {
    border-color: var(--accent);
    background: var(--accent-dim);
  }
  .card-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  /* The name gives way before the figure under it does: a cut name is still recognisable and a
     cut count is a different number. */
  .card-name {
    font-size: var(--fs-body);
    font-weight: 600;
    line-height: var(--lh-tight);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .card-meta {
    font-size: var(--fs-caption);
    line-height: var(--lh-tight);
    color: var(--text-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* The open setlist: the Library's list card with a header inside it. A container of its own,
     because how many columns the table can afford depends on this box and this box is the page
     minus the cards in one layout and the whole page in the other. */
  .open {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
    background: var(--ground-2);
    overflow: hidden;
    container-type: inline-size;
    container-name: open;
  }
  .open-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px 12px;
    padding: 12px 14px;
    border-bottom: 1px solid var(--border-1);
  }
  .open-titles {
    flex: 1 1 200px;
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .open-name {
    margin: 0;
    font-size: var(--fs-emphasis);
    font-weight: 600;
    line-height: var(--lh-tight);
    color: var(--text-1);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .s-summary {
    margin: 0;
    font-size: var(--fs-secondary);
    line-height: var(--lh-tight);
    color: var(--text-3);
  }
  .open-acts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-left: auto;
  }
  .inline.rename {
    flex: 1;
  }
  .inline.rename .typed {
    max-width: 420px;
  }
  .hollow {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 44px 24px;
    text-align: center;
  }
  .hollow-text {
    max-width: 52ch;
  }

  /* The only thing on the page that scrolls, as the Library's list is. */
  .table {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
  }
  /* `table-layout: fixed` with every width on the header cells and the chart column left the
     rest, for the Library's reason: under the automatic algorithm one long title scrolls the
     list sideways, and under this one it ellipsises. */
  table {
    width: 100%;
    table-layout: fixed;
    border-collapse: separate;
    border-spacing: 0;
  }
  thead th {
    position: sticky;
    top: 0;
    z-index: var(--z-raised);
    padding: 8px 10px;
    border-bottom: 1px solid var(--border-1);
    background: var(--ground-2);
    text-align: left;
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    font-weight: 500;
    letter-spacing: var(--ls-caps);
    line-height: var(--lh-tight);
    text-transform: uppercase;
    color: var(--text-3);
    white-space: nowrap;
  }
  .c-pos {
    width: 46px;
  }
  .c-charter {
    width: 20%;
  }
  .c-length {
    width: 72px;
  }
  /* Three 26px buttons, two 2px gaps and the cell's padding. */
  .c-acts {
    width: 106px;
  }
  thead th.c-pos,
  td.c-pos {
    padding-left: 14px;
    padding-right: 0;
    text-align: right;
  }
  /* The Library's row: 8px either side of a 38px cover and the rule under it, 55px. */
  tbody td,
  tbody th {
    padding: 8px 10px;
    border-bottom: 1px solid var(--border-1);
    vertical-align: middle;
    text-align: left;
    font-weight: 400;
    overflow: hidden;
    transition: background var(--t-fast) var(--ease);
  }
  tbody tr:last-child > * {
    border-bottom-color: transparent;
  }
  .s-row:hover > * {
    background: var(--ground-3);
  }
  .s-row.opens {
    cursor: pointer;
  }
  /* The ring goes round the row, not the title, as in the Library: the title sits in a cell
     that clips its overflow, which would cut the app's outward ring on three sides. */
  .s-row:has(.title:focus-visible) {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
  .title:focus-visible {
    outline: none;
  }
  td.c-pos {
    color: var(--text-3);
    font-variant-numeric: tabular-nums;
  }
  .chart {
    display: flex;
    align-items: center;
    gap: 11px;
    min-width: 0;
  }
  .thumb {
    flex: none;
    width: 38px;
    height: 38px;
    border-radius: var(--radius-sm);
    object-fit: cover;
    background: var(--surface-2);
  }
  .thumb.placeholder {
    display: block;
    border: 1px solid var(--hairline);
  }
  /* Dashed where the library holds no chart: an empty frame, which is what it is. */
  .s-row.missing .thumb.placeholder {
    background: transparent;
    border: 1px dashed var(--border-2);
  }
  .song {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: flex-start;
    gap: 1px;
    min-width: 0;
  }
  .title {
    max-width: 100%;
    min-width: 0;
    padding: 0;
    border: 0;
    background: none;
    font-family: var(--font-ui);
    font-size: var(--fs-body);
    font-weight: 600;
    line-height: var(--lh-tight);
    color: var(--text-1);
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  button.title {
    cursor: pointer;
  }
  /* Dimmed rather than struck through or coloured as a fault: the entry is intact and the
     library is what is missing, which is a difference the row has to keep. */
  .s-row.missing .title {
    color: var(--text-2);
  }
  .meta {
    display: flex;
    align-items: baseline;
    gap: 8px;
    max-width: 100%;
    min-width: 0;
    font-size: var(--fs-caption);
    line-height: var(--lh-tight);
    color: var(--text-3);
  }
  /* The artist is what gives way on a missing row. The two things beside it are what the row
     is there to say and to offer. */
  .artist {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .s-gone {
    flex: none;
    white-space: nowrap;
  }
  .s-gone::before {
    content: '\00b7';
    margin-right: 8px;
  }
  .find {
    flex: none;
    padding: 0;
    border: 0;
    background: none;
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    font-weight: 600;
    line-height: var(--lh-tight);
    color: var(--accent-text);
    white-space: nowrap;
    cursor: pointer;
  }
  .find:hover {
    text-decoration: underline;
  }
  .charter {
    display: block;
    font-size: var(--fs-secondary);
    color: var(--text-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .mono {
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
  }
  td.c-length {
    color: var(--text-2);
  }
  th.c-acts,
  td.c-acts {
    padding-left: 0;
    padding-right: 12px;
  }
  .acts {
    display: flex;
    justify-content: flex-end;
    gap: 2px;
  }
  /* Quiet until the row is under the pointer or the keyboard is in it: three boxed buttons on
     each of three hundred rows would be a column of furniture beside the titles. */
  .icon {
    flex: none;
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    padding: 0;
    border-radius: var(--radius-sm);
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-3);
    cursor: pointer;
    transition:
      border-color var(--t-fast) var(--ease),
      background var(--t-fast) var(--ease),
      color var(--t-fast) var(--ease);
  }
  .icon:hover:not(:disabled) {
    border-color: var(--border-2);
    background: var(--ground-4);
    color: var(--text-1);
  }
  .icon:disabled {
    opacity: 0.3;
    cursor: default;
  }
  .icon svg {
    width: 14px;
    height: 14px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  /* Both forms of the words are in the document and one is drawn. Which one is a question of
     width, and `display: none` takes the other out of what a screen reader is read as well. */
  .said-short {
    display: none;
  }

  /* What the table gives up as its card narrows, and in what order. The chart column is the one
     with no width of its own, so everything else is paid for out of the title, and a missing
     row is the one that needs the most of it: the artist, the words and the link on one line.

     Under 720px the charter column goes, and the title takes its fifth back. The charter is the
     least of the three names to a reader choosing what to play next.

     Under 620px a missing row says "Missing" in place of the four words. Measured at the
     narrowest this card is drawn, 503px in a 1121px window with the chart panel open: the four
     words and the link want 213px of a 193px line, which pushed the link out of the cell. */
  @container open (max-width: 719px) {
    .c-charter {
      display: none;
    }
  }
  @container open (max-width: 619px) {
    .said {
      display: none;
    }
    .said-short {
      display: inline;
    }
  }

  /* The Library's own step, at the Library's own width: under 770px of view the page gives 8px
     a side back to its content. Kept in step so the two titles stay on one line at every
     window width, which scripts/measure-setlists.mjs reads off the Library itself. */
  @container setlists (max-width: 769px) {
    .page {
      padding-left: 16px;
      padding-right: 16px;
    }
  }

  /* Under 820px of view there is no room for a column of cards beside a table worth reading, so
     the cards go above it as a grid. Two rows of them and the top of a third, so that a third
     row announces itself, and the rest scroll inside the strip rather than pushing the table
     off the page. */
  @container setlists (max-width: 819px) {
    .body {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .lists {
      flex: none;
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
      gap: 6px;
      max-height: 152px;
    }
    .open {
      flex: 1;
    }
  }
</style>
