import { get, writable, type Readable, type Writable } from 'svelte/store'
import {
  isHealthBreakdown,
  isHealthEvent,
  isHealthMarkList,
  isHealthRowsPage,
  isHealthSummary,
  type HealthBreakdown,
  type HealthCheckProgress,
  type HealthMark,
  type HealthRowsPage,
  type HealthRowsRequest,
  type HealthSummary
} from '../../../../shared/health'
import { encore } from './bridge'

/**
 * The library's health as main last counted it, and null until main has answered.
 *
 * Main keeps the issue report in the catalog and checks it by itself after every library scan,
 * so this is a mirror: it is read once when something starts listening and again each time main
 * says the report changed. Nothing here starts a check on its own.
 *
 * Module-scoped for the reason the duplicate report is. App destroys and recreates its views on
 * every navigation, the sidebar draws a number off this for the whole launch, and Home and
 * Health both draw the same counts.
 *
 * Three states, and a screen should draw all three: null is "main has not answered yet", a
 * summary whose `checkedAt` is null is "no check has ever finished", and anything else is a
 * report, which may still say zero charts are broken.
 */
export const healthSummary: Writable<HealthSummary | null> = writable(null)

/** Why the last read failed, and null when it did not. A failure leaves the last summary alone. */
export const healthError: Writable<string | null> = writable(null)

/**
 * The check running in main now, or null.
 *
 * From main's own events, so it covers the check nobody pressed a button for as well as the one
 * somebody did. `kind` says which: `full` reads every chart and is what Check now starts,
 * `incremental` reads only what the last scan touched.
 */
export const healthCheck: Writable<HealthCheckProgress | null> = writable(null)

/**
 * Counts up each time main says the stored report changed.
 *
 * For a screen holding something this store does not: a page of marks, a page of findings. It
 * subscribes to this and asks again when the number moves, which is one request per change for
 * the page it is showing and nothing for the pages it is not.
 */
export const healthRevision: Writable<number> = writable(0)

/**
 * Ask main for the summary and hold it.
 *
 * The shape is checked before it is stored, by the rule stores/duplicates.ts states about its
 * own report. Whatever this holds is handed to every subscriber inside a store notification, and
 * svelte/store's notification queue is module-global: a subscriber that reads
 * `bySeverity.blocking.charts` off something that is not a summary throws there, the queue is
 * left non-empty, and every `set` in the renderer afterwards updates its value and tells nobody.
 * The app keeps running and stops redrawing. An answer that is not a summary is therefore a
 * failed read, which is a state a screen can draw.
 */
export async function loadHealthSummary(): Promise<void> {
  try {
    const answer = await encore().healthSummary()
    if (!isHealthSummary(answer)) throw new Error('Health summary: invalid answer')
    healthSummary.set(answer)
    healthCheck.set(answer.running)
    healthError.set(null)
  } catch (err) {
    healthError.set(err instanceof Error ? err.message : String(err))
  }
}

const breakdown: Writable<HealthBreakdown | null> = writable(null)

/**
 * The findings counted by group and by code, and null until somebody has asked.
 *
 * Nothing reads it at launch. It costs main more than the summary does on a large library, and
 * only a page that lists the library's problems by kind draws it; once that page has asked, it
 * is kept in step with the report for as long as anything is listening.
 */
export const healthBreakdown: Readable<HealthBreakdown | null> = breakdown

/** Why the last read of the breakdown failed, and null when it did not. */
export const healthBreakdownError: Writable<string | null> = writable(null)

/** Ask main for the breakdown and hold it. Checked at the door, as the summary is. */
export async function loadHealthBreakdown(): Promise<void> {
  try {
    const answer = await encore().healthBreakdown()
    if (!isHealthBreakdown(answer)) throw new Error('Health breakdown: invalid answer')
    breakdown.set(answer)
    healthBreakdownError.set(null)
  } catch (err) {
    healthBreakdownError.set(err instanceof Error ? err.message : String(err))
  }
}

let listeners = 0
let stopListening: (() => void) | null = null

/**
 * Listen to main for the life of the caller: one read now, and another whenever the report
 * changes or a check ends.
 *
 * Counted, so two callers share one subscription and the second to leave is the one that drops
 * it. The sidebar's count and a Health page both want this, and neither should have to know
 * whether the other is mounted.
 *
 * An event that is not one is dropped without a word. It arrives inside an IPC callback, where
 * there is nobody to report to, and what it would have said is recovered by the next one.
 */
export function initHealth(): () => void {
  listeners += 1
  if (listeners === 1) {
    void loadHealthSummary()
    try {
      stopListening = encore().onHealth((raw) => {
        if (!isHealthEvent(raw)) return
        healthCheck.set(raw.check)
        if (raw.changed) {
          healthRevision.update((n) => n + 1)
          // Only when there is an answer to keep in step. Before the first
          // `loadHealthBreakdown` nothing is drawing it.
          if (get(breakdown) !== null) void loadHealthBreakdown()
        }
        // Also when a check ends having changed nothing: when the library was last checked is
        // on the summary, and a check that found nothing to read still moved it. Progress in
        // between is neither, and reads nothing.
        if (raw.changed || raw.check === null) void loadHealthSummary()
      })
    } catch (err) {
      // A bridge without the method: a preload older than this renderer, or a test's stub. The
      // read above still answers or reports its own failure; what is lost is hearing about
      // changes, and saying so here is all there is to do about it.
      healthError.set(err instanceof Error ? err.message : String(err))
    }
  }
  let stopped = false
  return () => {
    if (stopped) return
    stopped = true
    listeners -= 1
    if (listeners === 0) {
      stopListening?.()
      stopListening = null
    }
  }
}

const marks: Writable<ReadonlyMap<string, HealthMark>> = writable(new Map())

/**
 * What each chart on the page last asked about carries, by path.
 *
 * A chart with no entry has not been checked, and is drawn as such: absence means "not looked
 * at", never "clean". A clean chart has an entry whose `worst` is null.
 *
 * Replaced whole by each `refreshHealthMarks`, so it only ever describes one page.
 */
export const healthMarks: Readable<ReadonlyMap<string, HealthMark>> = marks

let marksAsked = 0

/**
 * Ask main about one page of charts and hold the answer. One request per page, never per row.
 *
 * Failures are swallowed on purpose, as `refreshVerdicts` swallows its own: the marks decorate a
 * list that is complete without them, and the previous page's marks are left alone rather than
 * blanked. An answer that is not a list of marks is one of those failures, for the reason
 * `loadHealthSummary` gives.
 *
 * Only the newest request's answer is kept. Paging quickly sends two, and the older one arriving
 * second would put the last page's marks under this page's rows.
 */
export async function refreshHealthMarks(paths: readonly string[]): Promise<void> {
  const asked = ++marksAsked
  try {
    const answer = await encore().healthMarks([...paths])
    if (asked !== marksAsked) return
    if (!isHealthMarkList(answer)) throw new Error('Health marks: invalid answer')
    marks.set(new Map(answer.map((mark) => [mark.path, mark])))
  } catch {
    /* see above */
  }
}

/**
 * One page of findings, or a rejection.
 *
 * Not held in a store: which page is showing and how it is narrowed is the screen's own state.
 * It goes through here all the same so the answer is checked at the same door as the rest, and
 * a caller that puts it straight into a store of its own is handed something it can read.
 */
export async function fetchHealthRows(
  request: Partial<HealthRowsRequest> = {}
): Promise<HealthRowsPage> {
  const answer = await encore().healthRows(request)
  if (!isHealthRowsPage(answer)) throw new Error('Health rows: invalid answer')
  return answer
}

/**
 * Read every chart again and hold the summary that produces.
 *
 * Rejects when the check was cancelled, because main's does: which of "stopped" and "failed"
 * this is comes from the button the caller pressed, not from the message. The summary is left
 * as it was in both cases, which is right: a cancelled check stores nothing.
 */
export async function runHealthCheck(): Promise<void> {
  const answer = await encore().healthCheck()
  if (!isHealthSummary(answer)) throw new Error('Health check: invalid answer')
  healthSummary.set(answer)
  healthCheck.set(answer.running)
  healthError.set(null)
}

/** Ask main to stop the running check, whichever kind it is. Charts already open finish first. */
export async function cancelHealthCheck(): Promise<void> {
  await encore().issuesScanCancel()
}

/** Forget everything. For tests; nothing in the app calls it. */
export function resetHealth(): void {
  stopListening?.()
  stopListening = null
  listeners = 0
  marksAsked += 1
  healthSummary.set(null)
  healthError.set(null)
  breakdown.set(null)
  healthBreakdownError.set(null)
  healthCheck.set(null)
  healthRevision.set(0)
  marks.set(new Map())
}
