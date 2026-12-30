import { writable } from 'svelte/store'
import { isLibraryStorage, type LibraryStorage } from '../../../../shared/library-stats'
import { encore } from './bridge'
import { scanProgress } from './scan'

/**
 * How big the library is and how much of it is video, and null until main has answered.
 *
 * Module-scoped and read once per launch, then again whenever a scan stops, for the reasons the
 * duplicate report is: Home and the Library header both draw it, App recreates both on every
 * navigation, and the figure only moves when the catalog does.
 *
 * Null is "not known yet" and must be drawn as that, not as zero. See `storageLoading`.
 */
export const storage = writable<LibraryStorage | null>(null)

/** Why the last read failed, and null when it did not. A failure leaves the last figure alone. */
export const storageError = writable<string | null>(null)

/**
 * True while a read is in flight.
 *
 * Usually for a few milliseconds. The exception is the first read after upgrading from a build
 * that did not store sizes, when main measures every chart before it answers: about two seconds
 * for 20,000 chart folders on a warm disk, and longer on a cold one. A screen showing a storage
 * figure should show that it is being worked out for that long, which is what this is for.
 */
export const storageLoading = writable(false)

let inFlight: Promise<void> | null = null

/**
 * Ask main for the figure and hold it.
 *
 * One read at a time. Home and the Library header can both ask in the same tick, and main
 * already shares one measuring pass between callers, so the second request here would only be a
 * second copy of the same answer arriving a moment after the first.
 *
 * The shape is checked before it is stored, by the rule stores/duplicates.ts states about its
 * own report: this is handed to subscribers inside a store notification, an exception escaping
 * one freezes every store in the renderer, and an answer that is not four counts is a failed
 * read, which a screen can draw.
 */
export function loadStorage(): Promise<void> {
  if (inFlight !== null) return inFlight
  storageLoading.set(true)
  // The read is closed in a `.finally` on the promise and not in a `finally` inside it. An
  // async function runs as far as its first await before it returns, so a call that throws
  // where it stands (a bridge with no such channel) is caught and finished before the
  // assignment below has happened. Clearing `inFlight` in there cleared nothing, the assignment
  // then stored the finished read, and every later caller was handed it: one failed read and
  // the figure could never be asked for again. A `.finally` callback always runs later.
  inFlight = (async () => {
    try {
      const answer = await encore().catalogStorage()
      if (!isLibraryStorage(answer)) throw new Error('Library storage: invalid answer')
      storage.set(answer)
      storageError.set(null)
    } catch (err) {
      storageError.set(err instanceof Error ? err.message : String(err))
    }
  })().finally(() => {
    inFlight = null
    storageLoading.set(false)
  })
  return inFlight
}

/**
 * Subscribe for the life of the launch: one read now, and another whenever a library scan stops.
 *
 * 'canceled' counts along with 'done': a cancelled scan keeps every row it wrote, and each of
 * those rows carries a size measured during it.
 */
export function initStorage(): () => void {
  void loadStorage()
  let last: string | null = null
  return scanProgress.subscribe((progress) => {
    const status = progress?.status ?? null
    const settled = status === 'done' || status === 'canceled'
    if (settled && status !== last) void loadStorage()
    last = status
  })
}
