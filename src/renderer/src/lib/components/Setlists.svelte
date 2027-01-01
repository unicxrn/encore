<script lang="ts">
  import { onDestroy, onMount, tick, untrack } from 'svelte'
  import { get } from 'svelte/store'
  import { SvelteMap, SvelteSet } from 'svelte/reactivity'
  import { artUrl } from '../../../../shared/art'
  import { msToTime, fallbackChartName, stripRichText } from '../../../../shared/format'
  import {
    SETLISTS_IN_GAMES,
    SETLIST_NAME_MAX,
    setlistEntryId,
    setlistName,
    type Setlist,
    type SetlistEntry
  } from '../../../../shared/setlists'
  import type { ChartRecord } from '../../../../shared/schemas'
  import Icon from './Icon.svelte'
  import {
    GAME_NAMES,
    sentLine,
    type SetlistGame,
    type SetlistGames
  } from '../../../../shared/setlist-send'
  import { encore } from '../stores/bridge'
  import { pasteDraft } from '../stores/paste-draft'
  import {
    addSetlistEntries,
    createSetlist,
    deleteSetlist,
    moveSetlistEntry,
    reloadSetlists,
    renameSetlist,
    setlists,
    setSetlistEntry
  } from '../stores/setlists'
  import {
    cardLine,
    chartCount,
    mosaicCovers,
    setlistTotals,
    totalsParts,
    type Held
  } from '../setlist-view'
  import {
    PASTE_LINE_MAX,
    heldKeys,
    matchLines,
    outcome,
    parsePaste,
    planAdd,
    reviewRows,
    type Candidate,
    type ReviewRow,
    type RowStatus
  } from '../setlist-paste'
  import type { ChartTarget } from './Home.svelte'

  /**
   * The Setlists view: where a setlist is read, played and put in order.
   *
   * ## What a setlist is here, and how it reaches a game
   *
   * A setlist is Encore's list of songs, and a game has it only once it is sent there. The two
   * buttons for that sit on a line of their own under the open setlist's name, each drawn only
   * when that game is on this computer. See shared/setlists.ts and main/game/setlist-files.ts.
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

  /**
   * A paste that was in progress when this view was last torn down: see stores/paste-draft.ts.
   * Dropped if its setlist has gone in the meantime, so nothing below is restored onto another.
   */
  const left = get(pasteDraft)
  const resumed =
    left.openOn !== null && get(setlists).some((list) => list.id === left.openOn)
      ? left.openOn
      : null

  let openId = $state<string | null>(resumed)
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
    // A paste belongs to the setlist it was opened on. Its text is kept, so opening the paste
    // again on either setlist finds it still there.
    if (id !== pasting) leavePaste()
    if (id !== openId) notice = null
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

  /**
   * Pasting a list of songs into the open setlist.
   *
   * Four stages, and the order is the point. The text is typed or pasted. Each line is looked
   * up in the LIBRARY, through the search the Library's own box runs: setlist-paste.ts says why
   * nothing here asks Chorus. The matches are then put in front of the user, line against
   * chart, before anything is written, because a search by title finds covers, live takes and
   * the same song by three charters, and a setlist built from the first hit of each would be
   * wrong in ways nobody would notice until they played it. Only what is still ticked after
   * that is added, in one run, in the order it was pasted.
   *
   * The panel takes the place of the table while it is open rather than opening over it. The
   * review is itself a table of up to a thousand rows, and two tables of that size on one
   * screen would be two scrollers fighting over one column.
   */
  type PasteStage = 'typing' | 'matching' | 'review' | 'adding'
  /** The setlist a paste is open on. The panel is drawn only while that one is the open one. */
  let pasting = $state<string | null>(resumed)
  let pasteStage = $state<PasteStage>(
    resumed !== null && left.rows.length > 0 ? 'review' : 'typing'
  )
  let pasteError = $state<string | null>(null)
  let progress = $state({ done: 0, of: 0 })
  /** Lines past the cap that were not read. Said on the review, not swallowed. */
  let unread = $state(resumed !== null ? left.unread : 0)
  let rows = $state<ReviewRow[]>(resumed !== null ? left.rows : [])
  /** The review row whose line is being retyped, by index. */
  let editing = $state<number | null>(null)
  let editValue = $state('')
  /** What the last paste did. Stays until dismissed or until another setlist is opened. */
  let notice = $state<string | null>(null)

  /** Which games are here to send to. Neither, until main has answered. */
  let games = $state<SetlistGames>({ cloneHero: false, yarg: false })
  let sending = $state<SetlistGame | null>(null)
  const SENDS: SetlistGame[] = ['cloneHero', 'yarg']

  async function send(list: Setlist, game: SetlistGame): Promise<void> {
    if (sending !== null) return
    sending = game
    notice = null
    actionError = null
    try {
      const sent = await encore().setlistsSend({ id: list.id, game })
      // The user may have opened another setlist by now, and this line sits under the open one.
      if (openId === list.id) notice = sentLine(sent)
    } catch (err) {
      actionError = `${GAME_NAMES[game]}: ${err instanceof Error ? err.message : String(err)}`
    } finally {
      sending = null
    }
  }
  /**
   * The lookup or the add in flight. A new object per run, so a run that was left behind can
   * tell: it holds the one it started with, and that one is marked stopped.
   */
  let run = { stopped: false }

  let pasteBox = $state<HTMLTextAreaElement | null>(null)
  let pasteButton = $state<HTMLButtonElement | null>(null)
  let reviewHead = $state<HTMLHeadingElement | null>(null)
  let reviewBody = $state<HTMLTableSectionElement | null>(null)
  let editInput = $state<HTMLInputElement | null>(null)

  const PASTE_EXAMPLE = 'Foo Fighters - Everlong\nYYZ by Rush\n3. Through the Fire and Flames  7:21'

  const pasted = $derived(open !== null && pasting === open.id)
  /** How many lines of the text name a song, which is what the lookup button waits on. */
  const pastedLines = $derived(
    pasted && pasteStage === 'typing' ? parsePaste($pasteDraft.text).lines.length : 0
  )
  const heldIds = $derived(heldKeys(open?.entries ?? []))
  /**
   * What Add will do, worked out in one place (setlist-paste.ts) from the rows as they stand.
   * The figure on the button, the mark on each row and the charts handed to main all read
   * this, so none of them can say something the others do not.
   */
  const plan = $derived(planAdd(rows, heldIds))

  const searchLibrary = (text: string, limit: number): Promise<unknown> =>
    encore().catalogQuery({ search: text, limit })

  const lineCount = (n: number): string => `${n.toLocaleString()} ${n === 1 ? 'line' : 'lines'}`

  /** The review in one line: what Add will do, and what it will leave out and why. */
  const reviewLine = $derived(
    [
      `${plan.counts.add.toLocaleString()} to add`,
      plan.counts.none > 0 ? `${plan.counts.none.toLocaleString()} not in your library` : '',
      plan.counts.held > 0 ? `${plan.counts.held.toLocaleString()} already in this setlist` : '',
      plan.counts.repeat > 0 ? `${plan.counts.repeat.toLocaleString()} listed twice` : '',
      plan.counts.off > 0 ? `${plan.counts.off.toLocaleString()} unticked` : ''
    ]
      .filter(Boolean)
      .join(' \u00b7 ')
  )

  const chartName = (record: ChartRecord): string =>
    stripRichText(record.name) || fallbackChartName(record.path)
  const chartCredit = (record: ChartRecord): string =>
    [stripRichText(record.artist) || 'No artist', stripRichText(record.charter)]
      .filter(Boolean)
      .join(' \u00b7 ')
  /** One line of the chooser. All three names, because the charter is often the only difference. */
  const optionLabel = (option: Candidate): string =>
    `${chartName(option.record)} \u00b7 ${chartCredit(option.record)}`

  /**
   * What a matched row says about its match, beyond the chart itself.
   *
   * Every way a match is less than certain is said here in words, on the row: several charts
   * fit, the pick between them was a tie, the title is only close, the artist is somebody
   * else. A row that says nothing is a title and an artist that are the line's own.
   */
  function marksOf(
    row: ReviewRow,
    status: RowStatus,
    index: number
  ): { text: string; warn: boolean }[] {
    const options = row.match.candidates
    const choice = options[row.chosen] ?? options[0]
    if (choice === undefined) return []
    const marks: { text: string; warn: boolean }[] = []
    if (options.length > 1) {
      marks.push({
        text: row.match.tied
          ? `${options.length} charts match equally`
          : `Best of ${options.length} that match`,
        warn: false
      })
    }
    if (status === 'held') marks.push({ text: 'Already in this setlist', warn: false })
    else if (status === 'repeat') {
      marks.push({ text: `Same chart as line ${plan.repeatOf[index]}`, warn: false })
    } else if (choice.confidence === 'weak')
      marks.push({ text: 'By a different artist', warn: true })
    else if (choice.confidence === 'close') marks.push({ text: 'Close match', warn: false })
    return marks
  }

  /**
   * Drop the paste without touching its text: stop what is in flight and forget the review.
   * The text lives in the draft store and is not this function's to clear.
   */
  function leavePaste(): void {
    run.stopped = true
    pasting = null
    pasteStage = 'typing'
    rows = []
    editing = null
    pasteError = null
  }

  async function openPaste(list: Setlist): Promise<void> {
    pasting = list.id
    pasteStage = 'typing'
    pasteError = null
    notice = null
    renaming = false
    confirmingDelete = null
    await tick()
    pasteBox?.focus()
  }

  async function closePaste(): Promise<void> {
    leavePaste()
    await tick()
    pasteButton?.focus()
  }

  async function backToText(): Promise<void> {
    run.stopped = true
    pasteStage = 'typing'
    editing = null
    await tick()
    pasteBox?.focus()
  }

  /**
   * Look every line up in the library and open the review.
   *
   * A failed search sends the user back to their text with what went wrong, and no review: a
   * review of the lines that were answered before the failure would list the rest as not in
   * the library, which nothing has checked.
   */
  async function lookUp(): Promise<void> {
    const parsed = parsePaste($pasteDraft.text)
    if (parsed.lines.length === 0) return
    const mine = { stopped: false }
    run = mine
    pasteStage = 'matching'
    pasteError = null
    progress = { done: 0, of: parsed.lines.length }
    try {
      const matches = await matchLines(parsed.lines, searchLibrary, {
        onProgress: (done, of) => {
          if (!mine.stopped) progress = { done, of }
        },
        stopped: () => mine.stopped
      })
      if (mine.stopped) return
      rows = reviewRows(matches, heldIds)
      unread = parsed.over
      pasteStage = 'review'
      await tick()
      // The heading and not the Add button: Enter on arrival must not add anything.
      reviewHead?.focus()
    } catch (err) {
      if (mine.stopped) return
      pasteError = err instanceof Error ? err.message : String(err)
      pasteStage = 'typing'
    }
  }

  /**
   * Add what is ticked, in the order it was pasted.
   *
   * `plan.add` is the whole of what is sent. A line that matched nothing has no chart in it to
   * send, whatever its row looks like, so there is no path from "not in your library" to main.
   *
   * When everything meant to go in did, what is left in the box is the lines the library had
   * nothing for, and the result says so: they are the ones the user will want again once the
   * charts are downloaded. After a refusal or a stop the whole text is kept, and looking it up
   * again marks what did go in as already in the setlist.
   *
   * Not stopped by this view being torn down. The run is the store's and finishes without it,
   * because half a list added without a word is worse than a result nobody was there to read.
   */
  async function addTicked(list: Setlist): Promise<void> {
    const todo = plan
    if (todo.add.length === 0) return
    const mine = { stopped: false }
    run = mine
    pasteStage = 'adding'
    actionError = null
    progress = { done: 0, of: todo.add.length }
    const result = await addSetlistEntries(list.id, todo.add, {
      onProgress: (done, of) => (progress = { done, of }),
      stopped: () => mine.stopped
    })
    notice = outcome(list.name, result.added, todo.counts)
    if (result.error !== null) actionError = result.error
    if (result.error === null && result.added === todo.add.length) {
      const unmatched = rows
        .filter((row) => row.match.candidates.length === 0)
        .map((row) => row.match.line.raw)
        .join('\n')
      // Through the store and not the `$` form: this may run after the view has gone.
      pasteDraft.update((draft) => ({ ...draft, text: unmatched }))
    }
    leavePaste()
    await tick()
    pasteButton?.focus()
  }

  /**
   * Look the lines the library had nothing for up again, as a review comes back from being
   * away. The way out of a review that the review itself offers is Find on Chorus, and the
   * reason to come back is that the chart is now downloaded. Everything else is left exactly
   * as it was: what was ticked, what was unticked, which chart was chosen.
   *
   * A failure is swallowed. The rows go on saying what they said, which was true when it was
   * checked, and the pencil on each looks it up again.
   */
  async function recheck(): Promise<void> {
    const mine = run
    const at = rows.flatMap((row, index) => (row.match.candidates.length === 0 ? [index] : []))
    if (at.length === 0) return
    try {
      const matches = await matchLines(
        at.map((index) => $state.snapshot(rows[index].match.line)),
        searchLibrary
      )
      if (mine.stopped) return
      matches.forEach((match, k) => {
        const index = at[k]
        // Retyped while this was in flight: the answer is about a line that is no longer there.
        if (rows[index]?.match.line.text !== match.line.text) return
        if (match.candidates.length > 0) rows[index] = reviewRows([match], heldIds)[0]
      })
    } catch {
      // Left as it was. See above.
    }
  }

  onMount(() => {
    if (pasteStage === 'review') void recheck()
    // Not known means not offered: a button that can only fail is worse than none.
    void (async () => {
      try {
        games = await encore().setlistsGames()
      } catch {
        /* neither game is offered */
      }
    })()
  })

  onDestroy(() => {
    // A lookup is abandoned, because there is nobody to show its review to. An add is not:
    // see `addTicked`.
    const adding = pasteStage === 'adding'
    if (!adding) run.stopped = true
    pasteDraft.update((draft) => ({
      text: draft.text,
      openOn: adding ? null : pasting,
      rows: pasteStage === 'review' && pasting !== null ? $state.snapshot(rows) : [],
      unread
    }))
  })

  const editButton = (index: number): HTMLButtonElement | null =>
    reviewBody?.rows[index]?.querySelector<HTMLButtonElement>('button.edit') ?? null

  async function startEdit(index: number): Promise<void> {
    editing = index
    editValue = rows[index].match.line.text
    pasteError = null
    await tick()
    editInput?.focus()
    editInput?.select()
  }

  async function stopEdit(index: number): Promise<void> {
    editing = null
    await tick()
    editButton(index)?.focus()
  }

  /**
   * Look one line up again as retyped, which is how a match nothing in the chooser fixes is
   * fixed: a typo, an artist the chart spells another way, a title the paste cut short. The row
   * keeps its place and its line number, and opens the way a fresh one would.
   */
  async function submitEdit(event: SubmitEvent, index: number): Promise<void> {
    event.preventDefault()
    const [parsed] = parsePaste(editValue.replace(/[\r\n]+/g, ' ')).lines
    if (parsed === undefined) return
    const line = { ...parsed, number: rows[index].match.line.number }
    const mine = run
    try {
      const [match] = await matchLines([line], searchLibrary)
      if (mine.stopped || match === undefined) return
      rows[index] = reviewRows([match], heldIds)[0]
      await stopEdit(index)
    } catch (err) {
      pasteError = err instanceof Error ? err.message : String(err)
    }
  }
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
            Put songs in the order you want to play them, see how long it runs, and send it to Clone
            Hero or YARG to play it there.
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
                  {#if !pasted}
                    <button
                      class="btn"
                      bind:this={pasteButton}
                      title="Add songs from a list you paste, matched against your library"
                      onclick={() => void openPaste(open)}>Paste a list</button
                    >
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
                    <!-- Not while a paste is being written: a rename is harmless, but a delete
                         part of the way through would turn the rest of the run into refusals. -->
                    <button
                      class="btn"
                      bind:this={renameButton}
                      disabled={pasted && pasteStage === 'adding'}
                      onclick={() => void startRename(open)}>Rename</button
                    >
                    <button
                      class="btn"
                      bind:this={deleteButton}
                      disabled={pasted && pasteStage === 'adding'}
                      onclick={() => void askDelete(open)}>Delete</button
                    >
                  {/if}
                </div>
              {/if}
            </header>

            {#if !renaming && !pasted && playable.length > 0 && (games.cloneHero || games.yarg)}
              <div class="send" title={SETLISTS_IN_GAMES}>
                <span>Play it in the game</span>
                {#each SENDS as game (game)}
                  {#if games[game]}
                    <button
                      class="btn"
                      disabled={sending !== null}
                      onclick={() => void send(open, game)}
                      >{sending === game ? 'Sending' : `Send to ${GAME_NAMES[game]}`}</button
                    >
                  {/if}
                {/each}
              </div>
            {/if}

            {#if notice !== null}
              <p class="done">
                <span role="status">{notice}</span>
                <button class="icon" aria-label="Dismiss" onclick={() => (notice = null)}>
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg
                  >
                </button>
              </p>
            {/if}

            {#if pasted && pasteStage === 'typing'}
              <form
                class="paste"
                onsubmit={(e) => {
                  e.preventDefault()
                  void lookUp()
                }}
              >
                <h3 class="paste-title" id="setlist-paste-title">Paste a list of songs</h3>
                <p class="paste-text" id="setlist-paste-hint">
                  One song per line: Artist - Song, Song by Artist, or the title alone. Numbering,
                  bullets and lengths are ignored. Each line is looked up in your library, and
                  nothing is added until you have checked what it matched.
                </p>
                {#if pasteError !== null}
                  <p class="error" role="alert">
                    Encore could not search your library: {pasteError}
                  </p>
                {/if}
                <textarea
                  class="paste-box"
                  aria-labelledby="setlist-paste-title"
                  aria-describedby="setlist-paste-hint"
                  spellcheck="false"
                  placeholder={PASTE_EXAMPLE}
                  bind:value={$pasteDraft.text}
                  bind:this={pasteBox}
                  onkeydown={(e) => {
                    if (e.key === 'Escape') void closePaste()
                  }}
                ></textarea>
                <div class="paste-foot">
                  <button class="btn primary" type="submit" disabled={pastedLines === 0}
                    >Look up in library</button
                  >
                  <button class="btn ghost" type="button" onclick={() => void closePaste()}
                    >Cancel</button
                  >
                  <span class="paste-count"
                    >{pastedLines === 0 ? 'Nothing to look up yet' : lineCount(pastedLines)}</span
                  >
                </div>
              </form>
            {:else if pasted && (pasteStage === 'matching' || pasteStage === 'adding')}
              <!-- The sentence is the status and it is said once. The count under it changes
                   on every line, and a live region that spoke five hundred times would be the
                   only thing a screen reader user heard. -->
              <div class="paste wait">
                <p class="paste-title" role="status">
                  {pasteStage === 'matching'
                    ? `Looking up ${lineCount(progress.of)} in your library`
                    : `Adding ${chartCount(progress.of)} to ${open.name}`}
                </p>
                <div class="bar" aria-hidden="true">
                  <span
                    style:width={`${progress.of === 0 ? 0 : (progress.done / progress.of) * 100}%`}
                  ></span>
                </div>
                <p class="paste-count mono" aria-hidden="true">
                  {progress.done.toLocaleString()} of {progress.of.toLocaleString()}
                </p>
                {#if pasteStage === 'matching'}
                  <button class="btn" onclick={() => void backToText()}>Cancel</button>
                {:else}
                  <!-- Stop and not Cancel: what has gone in stays in, and the result says how
                       many that was. -->
                  <button class="btn" onclick={() => (run.stopped = true)}>Stop</button>
                {/if}
              </div>
            {:else if pasted}
              <div class="review">
                <div class="review-head">
                  <div class="review-said">
                    <h3 class="paste-title" tabindex="-1" bind:this={reviewHead}>
                      Check what each line matched
                    </h3>
                    <p class="paste-text review-line">{reviewLine}</p>
                    {#if unread > 0}
                      <p class="paste-text">
                        Only the first {PASTE_LINE_MAX.toLocaleString()} lines were read.
                        {lineCount(unread)} after them {unread === 1 ? 'was' : 'were'} left out.
                      </p>
                    {/if}
                    {#if pasteError !== null}
                      <p class="error" role="alert">
                        Encore could not search your library: {pasteError}
                      </p>
                    {/if}
                  </div>
                  <div class="review-acts">
                    <button
                      class="btn primary"
                      disabled={plan.counts.add === 0}
                      onclick={() => void addTicked(open)}>Add {chartCount(plan.counts.add)}</button
                    >
                    <button class="btn" onclick={() => void backToText()}>Edit the list</button>
                    <button class="btn ghost" onclick={() => void closePaste()}>Cancel</button>
                  </div>
                </div>
                <div class="table">
                  <table class="matches" aria-label="The lines you pasted and what each matched">
                    <thead>
                      <tr>
                        <th class="p-tick" scope="col"><span class="sr-only">Add</span></th>
                        <th class="p-num" scope="col"><span class="sr-only">Line</span>#</th>
                        <th class="p-from" scope="col">You pasted</th>
                        <th class="p-match" scope="col">Chart in your library</th>
                        <th class="p-acts" scope="col"><span class="sr-only">Change</span></th>
                      </tr>
                    </thead>
                    <tbody bind:this={reviewBody}>
                      {#each rows as row, index (row.match.line.number)}
                        {@const status = plan.statuses[index]}
                        {@const line = row.match.line}
                        {@const options = row.match.candidates}
                        {@const choice = options[row.chosen] ?? options[0]}
                        {@const art = choice ? coverOf(choice.record) : null}
                        <tr class="p-row" class:none={status === 'none'} data-status={status}>
                          <td class="p-tick">
                            <!-- Disabled where ticking could do nothing: no chart to add, or a
                                 chart main would ignore because the setlist holds it. A box
                                 that can be ticked and then does nothing is a small lie. -->
                            <input
                              type="checkbox"
                              aria-label={`Add line ${line.number}, ${line.text}`}
                              checked={row.ticked && status !== 'none' && status !== 'held'}
                              disabled={status === 'none' || status === 'held'}
                              onchange={(e) => (row.ticked = e.currentTarget.checked)}
                            />
                          </td>
                          <td class="p-num mono">{line.number}</td>
                          <!-- The line as it was read, with its numbering and its length gone,
                               because that is what was looked up. The line as pasted is on the
                               hover. -->
                          <td class="p-from"
                            ><span class="from" title={line.raw}>{line.text}</span></td
                          >
                          <td class="p-match">
                            {#if editing === index}
                              <form class="inline fix" onsubmit={(e) => void submitEdit(e, index)}>
                                <input
                                  class="typed"
                                  type="text"
                                  aria-label={`Line ${line.number}`}
                                  bind:value={editValue}
                                  bind:this={editInput}
                                  onkeydown={(e) => {
                                    if (e.key === 'Escape') void stopEdit(index)
                                  }}
                                />
                                <button class="btn" type="submit" disabled={editValue.trim() === ''}
                                  >Look up</button
                                >
                                <button
                                  class="btn ghost"
                                  type="button"
                                  onclick={() => void stopEdit(index)}>Cancel</button
                                >
                              </form>
                            {:else}
                              <span class="chart">
                                {#if art}
                                  <img
                                    class="thumb"
                                    src={art}
                                    alt=""
                                    loading="lazy"
                                    onerror={() =>
                                      choice?.record.albumArtMd5 &&
                                      artFailed.add(choice.record.albumArtMd5)}
                                  />
                                {:else}
                                  <span class="thumb placeholder" aria-hidden="true"></span>
                                {/if}
                                <span class="song">
                                  <span class="from-narrow" title={line.raw}>{line.text}</span>
                                  {#if choice === undefined}
                                    <span class="named"
                                      ><span class="title">Not in your library</span></span
                                    >
                                    <span class="meta">
                                      {#if onFindChart}
                                        <button
                                          class="find"
                                          aria-label={`Find ${line.text} on Chorus`}
                                          onclick={() => onFindChart(line.queries[0])}
                                          >Find on Chorus</button
                                        >
                                      {/if}
                                    </span>
                                  {:else}
                                    <span class="named">
                                      {#if options.length > 1}
                                        <!-- A native select, as every picker in the Library is.
                                           The pick is the first option and the others are one
                                           press away, so a line that could be several charts
                                           never looks like a line that could only be one. -->
                                        <span class="chooser">
                                          <select
                                            class="pick"
                                            aria-label={`Chart for line ${line.number}`}
                                            value={row.chosen}
                                            onchange={(e) =>
                                              (row.chosen = Number(e.currentTarget.value))}
                                          >
                                            {#each options as option, at (option.key)}
                                              <option value={at}>{optionLabel(option)}</option>
                                            {/each}
                                          </select>
                                          <svg viewBox="0 0 10 10" aria-hidden="true"
                                            ><path d="M2 3.5 5 6.5 8 3.5" /></svg
                                          >
                                        </span>
                                      {:else}
                                        <span class="title">{chartName(choice.record)}</span>
                                      {/if}
                                    </span>
                                    <span class="meta">
                                      {#if options.length === 1}
                                        <span class="artist">{chartCredit(choice.record)}</span>
                                      {/if}
                                      {#each marksOf(row, status, index) as mark (mark.text)}
                                        <span class="mark" class:warn={mark.warn}>{mark.text}</span>
                                      {/each}
                                    </span>
                                  {/if}
                                </span>
                              </span>
                            {/if}
                          </td>
                          <td class="p-acts">
                            <span class="acts">
                              <button
                                class="icon edit"
                                aria-label={`Change line ${line.number}`}
                                title="Retype this line and look it up again"
                                disabled={editing === index}
                                onclick={() => void startEdit(index)}
                              >
                                <svg viewBox="0 0 24 24" aria-hidden="true"
                                  ><path
                                    d="M21.2 6.8a1 1 0 0 0-4-4L3.8 16.2a2 2 0 0 0-.5.8L2 21.4a.5.5 0 0 0 .6.6l4.4-1.3a2 2 0 0 0 .8-.5zM15 5l4 4"
                                  /></svg
                                >
                              </button>
                            </span>
                          </td>
                        </tr>
                      {/each}
                    </tbody>
                  </table>
                </div>
              </div>
            {:else if open.entries.length === 0}
              <div class="hollow">
                <h3 class="hollow-title">No charts in this setlist yet</h3>
                <p class="hollow-text">
                  Tick charts in the Library and press Add to setlist, or open a chart and use the
                  Add to setlist button in the chart panel. To add many at once, press Paste a list.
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
  .count {
    font-size: var(--fs-secondary);
    color: var(--text-3);
    white-space: nowrap;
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
  .s-row.missing .thumb.placeholder,
  .p-row.none .thumb.placeholder {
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
  /* What the last paste did, said where the paste was. A line and not a toast: it carries how
     many lines were left out, which is worth reading slowly. */
  .send {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 8px 14px;
    border-bottom: 1px solid var(--border-1);
    font-size: var(--fs-secondary);
    color: var(--text-2);
  }
  .send span {
    margin-right: 4px;
  }
  .done {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    padding: 6px 8px 6px 14px;
    border-bottom: 1px solid var(--border-1);
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-2);
  }
  .done span {
    flex: 1;
    min-width: 0;
  }

  /* The paste panel, in the table's place. */
  .paste {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-height: 0;
    padding: 16px 14px 14px;
  }
  .paste-title {
    margin: 0;
    font-size: var(--fs-body);
    font-weight: 600;
    line-height: var(--lh-tight);
    color: var(--text-1);
  }
  .paste-title:focus-visible {
    outline: none;
  }
  .paste-text {
    margin: 0;
    max-width: 78ch;
    font-size: var(--fs-secondary);
    line-height: var(--lh-prose);
    color: var(--text-2);
  }
  .paste .error {
    margin: 0;
  }
  /* Mono, because a list of songs is lines and the eye checks them as lines. It takes the room
     there is and stops at 420px: past that the button under it is a long way from the text. */
  .paste-box {
    flex: 1 1 160px;
    min-height: 96px;
    max-height: 420px;
    padding: 10px 12px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-1);
    background: var(--ground-0);
    color: var(--text-1);
    font-family: var(--font-mono);
    font-size: var(--fs-secondary);
    line-height: var(--lh-prose);
    resize: none;
    transition: border-color var(--t-fast) var(--ease);
  }
  .paste-box:hover,
  .paste-box:focus {
    border-color: var(--border-2);
  }
  .paste-box::placeholder {
    color: var(--text-3);
  }
  .paste-foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .paste-count {
    margin: 0;
    font-size: var(--fs-caption);
    line-height: var(--lh-tight);
    color: var(--text-3);
    font-variant-numeric: tabular-nums;
  }
  .paste-foot .paste-count {
    margin-left: 4px;
  }
  .paste.wait {
    align-items: center;
    justify-content: center;
    padding: 44px 24px;
    text-align: center;
  }
  .bar {
    width: min(320px, 100%);
    height: 4px;
    border-radius: var(--radius-sm);
    background: var(--ground-4);
    overflow: hidden;
  }
  .bar span {
    display: block;
    height: 100%;
    background: var(--accent);
  }

  /* The review: what Add will do and the buttons above, the lines below. The head is outside
     the scroller so the figure and the button are on screen however far down the list is. */
  .review {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .review-head {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 10px 12px;
    padding: 12px 14px;
    border-bottom: 1px solid var(--border-1);
  }
  .review-said {
    flex: 1 1 240px;
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .review-line {
    line-height: var(--lh-snug);
    font-variant-numeric: tabular-nums;
  }
  .review-acts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-left: auto;
  }
  .p-tick {
    width: 40px;
  }
  thead th.p-tick,
  td.p-tick {
    padding-left: 14px;
    padding-right: 0;
  }
  /* A block, because the box is an inline-block by default and a cell's line box would put the
     font's descender under it and make this the tallest cell in the row. */
  .p-tick input {
    display: block;
  }
  .p-num {
    width: 44px;
  }
  thead th.p-num,
  td.p-num {
    padding-right: 0;
    text-align: right;
  }
  td.p-num {
    color: var(--text-3);
    font-variant-numeric: tabular-nums;
  }
  .p-from {
    width: 38%;
  }
  /* One 26px button and the cell's padding. */
  .p-acts {
    width: 48px;
  }
  th.p-acts,
  td.p-acts {
    padding-left: 0;
    padding-right: 12px;
  }
  .from {
    display: block;
    font-size: var(--fs-secondary);
    color: var(--text-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* The pasted line again, for when its column has gone. One of the two is drawn; see
     `.said-short`. */
  .from-narrow {
    display: none;
    max-width: 100%;
    font-size: var(--fs-caption);
    line-height: var(--lh-tight);
    color: var(--text-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .p-row:hover > * {
    background: var(--ground-3);
  }
  .p-row.none .title {
    color: var(--text-2);
  }
  /* What is not going in is dimmed, so the ticked rows are the ones the eye lands on. The box
     and the pasted line keep their weight: they are what the user is deciding about. */
  .p-row:not([data-status='add']) .thumb {
    opacity: 0.45;
  }
  .p-row:not([data-status='add']) .title {
    color: var(--text-2);
  }
  /* The line a match is named on, the height of the chooser whether or not it holds one, so a
     row that could be several charts is not a different height from a row that could be one.
     The line under it keeps its height when it has nothing to say, for the same reason. */
  .named {
    display: flex;
    align-items: center;
    width: 100%;
    min-width: 0;
    height: 22px;
  }
  .p-row .meta {
    min-height: 1lh;
  }
  .mark {
    flex: none;
    white-space: nowrap;
  }
  .meta > * + .mark::before {
    content: '\00b7';
    margin-right: 8px;
    color: var(--text-3);
  }
  .mark.warn {
    color: var(--warning);
  }
  /* The chooser, where the title would be. `appearance: none` takes the platform's caret, so
     one is drawn over it in the ink of the text beside it. */
  .chooser {
    position: relative;
    display: block;
    width: 100%;
    max-width: 520px;
  }
  .pick {
    appearance: none;
    display: block;
    width: 100%;
    height: 22px;
    padding: 0 24px 0 7px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-2);
    background: var(--ground-4);
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    font-weight: 600;
    line-height: var(--lh-flat);
    text-overflow: ellipsis;
    cursor: pointer;
  }
  .pick:hover {
    background: var(--ground-5);
  }
  .chooser svg {
    position: absolute;
    top: 50%;
    right: 8px;
    width: 10px;
    height: 10px;
    margin-top: -5px;
    fill: none;
    stroke: var(--text-3);
    stroke-width: 1.7;
    stroke-linecap: round;
    stroke-linejoin: round;
    pointer-events: none;
  }
  .inline.fix .typed {
    flex: 1 1 160px;
    width: auto;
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
    /* The review gives up the pasted column the same way, and says the line over the match
       instead, so the two are still read together. */
    .p-from {
      display: none;
    }
    .from-narrow {
      display: block;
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
