import { derived, get, writable, type Readable, type Writable } from 'svelte/store'
import {
  setlistEntryKey,
  setlistsHolding,
  type Setlist,
  type SetlistEntryKey
} from '../../../../shared/setlists'
import { encore } from './bridge'

/** The three fields a chart names itself by, as whatever screen is asking carries them. */
export type ChartNames = { name?: string | null; artist?: string | null; charter?: string | null }

/**
 * Every setlist the user built, entries included, as main has it.
 *
 * Module-scoped and loaded once, for the reasons the favourites store is: App destroys and
 * recreates its views on every navigation, the rail asks which setlists hold a different chart on
 * each one, and the sidebar draws how many there are the whole time. A component-owned copy would
 * be a `setlists:list` per navigation and a count that blinked out between views.
 *
 * Never written except from an answer main gave. Every channel replies with the whole list, so a
 * write that fails leaves this exactly as the last successful one left it rather than half-applied.
 */
export const setlists: Writable<Setlist[]> = writable([])

/**
 * How many setlists there are, which is what the sidebar row draws.
 *
 * Costs one property read per render and no IPC at all: the list is already in memory for the rail
 * and this is a second reader of it, the same arrangement the Downloads count has with the queue.
 * It is a count of SETLISTS and not of the charts in them, because the row names the destination
 * rather than its contents, and because a user with four setlists holding 300 charts between them
 * is told something useless by "300".
 */
export const setlistCount: Readable<number> = derived(setlists, (list) => list.length)

/** The ids of the setlists holding this chart. Fields as the chart carries them. */
export function setlistsWith(list: Setlist[], chart: ChartNames): Set<string> {
  return setlistsHolding(list, setlistEntryKey(chart))
}

/**
 * The list main answered with, or a throw.
 *
 * `setlistCount` reads `.length` off whatever this store holds, and the sidebar holds that
 * subscription for the life of the launch, so the read runs inside a store notification.
 * svelte/store's notification queue is module-global and an exception escaping one leaves it
 * non-empty: every `set` in the renderer afterwards updates its value and tells nobody, so the
 * app keeps running, stops redrawing, and reports nothing while `get` goes on answering
 * correctly. Measured in a real engine with this channel answering undefined: the window is
 * frozen before the first click, and nothing on screen says so.
 *
 * Every call below goes through this. Each already rejects with main's own sentence when main
 * refuses, and an answer that is not a list is the same kind of failure.
 */
function accept(list: unknown): Setlist[] {
  if (!Array.isArray(list)) throw new Error('Setlists: invalid answer')
  return list as Setlist[]
}

let loaded = false

/**
 * Read the list once per launch.
 *
 * Unlike the favourites store, a failure here is NOT swallowed silently by the caller that shows
 * it: the sidebar's count simply stays absent, which is what it draws for zero anyway, but the
 * Setlists view asks again on mount and reports what went wrong, because an empty list there would
 * claim the user has no setlists rather than that Encore could not read them.
 */
export async function loadSetlists(): Promise<void> {
  if (loaded) return
  loaded = true
  try {
    setlists.set(accept(await encore().setlistsList()))
  } catch (err) {
    loaded = false
    throw err
  }
}

/** Re-read the list, for a screen that wants to know it is looking at what main has. */
export async function reloadSetlists(): Promise<void> {
  setlists.set(accept(await encore().setlistsList()))
  loaded = true
}

/**
 * The five writes.
 *
 * Deliberately not optimistic, for the reason the heart is not: each is a handful of statements
 * against a file that is already open, so there is nothing to hide behind a guess, and a row that
 * appeared and then vanished again would be worse than one that waits a frame. Each rejects with
 * main's own sentence when main refuses, and the caller puts that sentence where the press was.
 */
export async function createSetlist(name: string): Promise<void> {
  setlists.set(accept(await encore().setlistsCreate({ name })))
}

export async function renameSetlist(id: string, name: string): Promise<void> {
  setlists.set(accept(await encore().setlistsRename({ id, name })))
}

export async function deleteSetlist(id: string): Promise<void> {
  setlists.set(accept(await encore().setlistsDelete({ id })))
}

export async function setSetlistEntry(
  id: string,
  chart: ChartNames,
  member: boolean
): Promise<void> {
  setlists.set(
    accept(
      await encore().setlistsSetEntry({
        id,
        name: chart.name ?? null,
        artist: chart.artist ?? null,
        charter: chart.charter ?? null,
        member
      })
    )
  )
}

export async function moveSetlistEntry(
  id: string,
  chart: SetlistEntryKey,
  delta: -1 | 1
): Promise<void> {
  setlists.set(
    accept(
      await encore().setlistsMoveEntry({
        id,
        name: chart.name,
        artist: chart.artist,
        charter: chart.charter,
        delta
      })
    )
  )
}

export interface BatchAdd {
  /** How many entries the setlist gained, counted off main's own answers. */
  added: number
  /** Main's sentence if a write was refused. The writes before it stand. */
  error: string | null
}

/**
 * Put several charts on a setlist, in the order given.
 *
 * One `setlists:set-entry` per chart, awaited in turn, because that is the channel there is and
 * because main puts a new entry at the end: the order of the calls is the order on the list. It
 * is not one transaction, so a write refused part of the way leaves the ones before it in. That
 * is reported and not hidden: the answer carries how many went in and main's sentence, and it
 * does not throw, because "nothing happened" is the one thing a caller must not conclude.
 *
 * The store is set once, from the last answer, and not once per write. Every answer is the whole
 * list, and a view drawing a setlist as it grew by one row five hundred times would do five
 * hundred renders of a table for one press. It is set even when a write fails, so what is on
 * screen is what main has.
 *
 * `added` is the difference in the setlist's length, not the number of calls: main ignores a
 * chart the setlist already holds, and a count of calls would report that as an addition.
 */
export async function addSetlistEntries(
  id: string,
  charts: ChartNames[],
  options: { onProgress?: (done: number, total: number) => void; stopped?: () => boolean } = {}
): Promise<BatchAdd> {
  const sizeOf = (lists: Setlist[]): number =>
    lists.find((list) => list.id === id)?.entries.length ?? 0
  const before = sizeOf(get(setlists))
  let last: Setlist[] | null = null
  let error: string | null = null
  try {
    for (const [index, chart] of charts.entries()) {
      if (options.stopped?.()) break
      last = accept(
        await encore().setlistsSetEntry({
          id,
          name: chart.name ?? null,
          artist: chart.artist ?? null,
          charter: chart.charter ?? null,
          member: true
        })
      )
      options.onProgress?.(index + 1, charts.length)
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
  }
  if (last !== null) setlists.set(last)
  return { added: last === null ? 0 : Math.max(0, sizeOf(last) - before), error }
}
