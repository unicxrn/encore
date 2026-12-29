import { get, writable } from 'svelte/store'
import { isLibraryComposition, type LibraryComposition } from '../../../../shared/library-stats'
import { encore } from './bridge'
import { scanProgress } from './scan'

/**
 * What the library is made of, as main last counted it, and null until somebody has asked.
 *
 * Module-scoped for the reason the duplicate report is: App destroys and recreates its views on
 * every navigation, so a component-owned copy would recount the library each time the user came
 * back to Insights and draw an empty screen while it did. Held here, the last answer is on screen
 * at once and a newer one replaces it when it arrives.
 *
 * Nothing reads it at launch. The count is one statement over the catalog, 65 ms on a generated
 * 20,000 row library, and it is paid when a screen that draws it asks, not before the first
 * paint on behalf of a screen the user may not open.
 */
export const composition = writable<LibraryComposition | null>(null)

/** Why the last read failed, and null when it did not. A failure leaves the last answer alone. */
export const compositionError = writable<string | null>(null)

/**
 * Count the library and hold the answer.
 *
 * `top` is how many genres and how many charters main names before it sums the rest; omitted,
 * main names five. A caller that wants a different number passes it every time, since the
 * refresh after a scan repeats whatever was asked for last.
 *
 * The shape is checked before it is stored, by the rule stores/duplicates.ts states about its
 * own report. Whatever this holds is handed to every subscriber inside a store notification,
 * and svelte/store's notification queue is module-global: a subscriber that reads
 * `genres.top.length` off something that is not a composition throws there, the queue is left
 * non-empty, and every `set` in the renderer afterwards updates its value and tells nobody. The
 * app keeps running and stops redrawing. An answer that is not a composition is therefore a
 * failed read, which is a state a screen can draw.
 */
export async function loadComposition(top?: number): Promise<void> {
  if (top !== undefined) lastTop = top
  try {
    const answer = await encore().catalogComposition(lastTop === undefined ? {} : { top: lastTop })
    if (!isLibraryComposition(answer)) throw new Error('Library composition: invalid answer')
    composition.set(answer)
    compositionError.set(null)
  } catch (err) {
    compositionError.set(err instanceof Error ? err.message : String(err))
  }
}

let lastTop: number | undefined

/**
 * Keep an answer somebody already asked for in step with the catalog: recount when a scan stops.
 *
 * Only when there is an answer to keep. Before the first `loadComposition` nothing is drawing
 * this, and counting the library after every scan for nobody is the cost the lazy read above was
 * written to avoid.
 *
 * 'canceled' counts along with 'done': a cancelled scan keeps every row it wrote, so the catalog
 * really has moved.
 */
export function initComposition(): () => void {
  let last: string | null = null
  return scanProgress.subscribe((progress) => {
    const status = progress?.status ?? null
    const settled = status === 'done' || status === 'canceled'
    if (settled && status !== last && get(composition) !== null) void loadComposition()
    last = status
  })
}

/** Forget the answer and the `top` it was asked with. For tests; nothing in the app calls it. */
export function resetComposition(): void {
  lastTop = undefined
  composition.set(null)
  compositionError.set(null)
}
