import { get, writable, type Readable, type Writable } from 'svelte/store'
import {
  isOutdatedChartList,
  isUpdateLibraryStatus,
  isUpdateMarkList,
  type OutdatedChart,
  type UpdateLibraryStatus,
  type UpdateMark
} from '../../../../shared/updates'
import { encore } from './bridge'
import { refreshVerdicts } from './updates'

/**
 * Where the library-wide check against Chorus stands, and null until main has answered.
 *
 * Not `stores/updates.ts`, which holds the session's answers from the check a user runs on one
 * chart. This mirrors the check main runs over the whole library, by itself at most once a day,
 * whose answers are kept in the catalog and are there at launch.
 *
 * `outdated` on it is the number a Home tile draws. "Outdated" means Chorus no longer serves the
 * chart's notes and serves others by the same charter under the same title; shared/updates.ts
 * says what that is and is not a claim about.
 */
export const updateStatus: Writable<UpdateLibraryStatus | null> = writable(null)

/** Why the last read failed, and null when it did not. A failure leaves the last status alone. */
export const updateStatusError: Writable<string | null> = writable(null)

/**
 * The outdated charts and what is on offer for each, and null until somebody has asked.
 *
 * Nothing reads it at launch. The count is on `updateStatus`; the list is for the screen that
 * shows it, and is kept in step from then on.
 */
export const outdated: Writable<OutdatedChart[] | null> = writable(null)

/** Why the last read of the list failed, and null when it did not. */
export const outdatedError: Writable<string | null> = writable(null)

/**
 * Hold a status main sent, if it is one.
 *
 * Every status goes through here, whether it answered a call or arrived as an event, and for
 * the reason stores/duplicates.ts gives: it is handed to subscribers inside a store
 * notification, and one that reads `running.requests` off something that is not a status throws
 * there and stops every store in the renderer from notifying again.
 */
function accept(answer: unknown): UpdateLibraryStatus {
  if (!isUpdateLibraryStatus(answer)) throw new Error('Update status: invalid answer')
  return answer
}

/**
 * Take a status in, and re-read the list if it is being shown and the status says it has moved.
 *
 * "Moved" is the count differing from the list's length, or a run having just ended. The second
 * matters because a run can replace one offer with another and leave the count where it was.
 */
function take(status: UpdateLibraryStatus): void {
  const before = get(updateStatus)
  updateStatus.set(status)
  updateStatusError.set(null)
  const list = get(outdated)
  if (list === null) return
  const runEnded = before?.running != null && status.running === null
  if (runEnded || status.outdated !== list.length) void loadOutdated()
}

export async function loadUpdateStatus(): Promise<void> {
  try {
    take(accept(await encore().updatesLibraryStatus()))
  } catch (err) {
    updateStatusError.set(err instanceof Error ? err.message : String(err))
  }
}

/** Ask main for the outdated charts and hold them. Checked at the door like everything else. */
export async function loadOutdated(): Promise<void> {
  try {
    const answer = await encore().updatesOutdated()
    if (!isOutdatedChartList(answer)) throw new Error('Outdated charts: invalid answer')
    outdated.set(answer)
    outdatedError.set(null)
  } catch (err) {
    outdatedError.set(err instanceof Error ? err.message : String(err))
  }
}

/**
 * Listen to main for the life of the caller: one read now, and every status it sends after.
 *
 * An event that is not a status is dropped: it arrives inside an IPC callback with nobody to
 * report to, and the next one replaces it.
 */
export function initLibraryUpdates(): () => void {
  void loadUpdateStatus()
  try {
    return encore().onUpdatesLibrary((raw) => {
      if (!isUpdateLibraryStatus(raw)) return
      take(raw)
      // Outside a run, a status is sent because a version was taken or one chart was checked.
      // Either settles what the chart page and the Library badge say about that chart.
      if (raw.running === null) void refreshVerdicts()
    })
  } catch (err) {
    // A bridge without the method: a preload older than this renderer, or a test's stub.
    updateStatusError.set(err instanceof Error ? err.message : String(err))
    return () => {}
  }
}

/**
 * Run the check now and hold the status it ends on.
 *
 * Main does not reject for a run that was stopped, ran out of budget or was rate-limited: those
 * are outcomes, and `lastOutcome` on the status says which. So a rejection here is the bridge
 * not carrying the call, or an answer that is not a status, and it is reported like a failed
 * read.
 *
 * `full` asks about every chart again. Leave it out for the ordinary "check now", which asks
 * about what is due and is a handful of requests on a library that has been checked before.
 */
export async function checkLibraryUpdates(full = false): Promise<void> {
  try {
    take(accept(await encore().updatesLibraryCheck(full)))
  } catch (err) {
    updateStatusError.set(err instanceof Error ? err.message : String(err))
  }
}

/** Stop listing what is on offer for one chart. The status it answers with re-reads the list. */
export async function ignoreUpdates(path: string): Promise<void> {
  take(accept(await encore().updatesIgnore(path)))
}

/** List every ignored version again. */
export async function unignoreUpdates(): Promise<void> {
  take(accept(await encore().updatesUnignore()))
}

/** Stop the running check. What it had learned is kept; the status arrives as an event. */
export async function cancelLibraryUpdates(): Promise<void> {
  await encore().updatesLibraryCancel()
}

const marks: Writable<ReadonlyMap<string, UpdateMark>> = writable(new Map())

/**
 * What the check last concluded about each chart on the page last asked about, by path.
 *
 * A chart with no entry has not been checked against the notes it holds now, and is drawn as
 * such: absence means "not asked", never "current". Replaced whole by each `refreshUpdateMarks`.
 */
export const updateMarks: Readable<ReadonlyMap<string, UpdateMark>> = marks

let marksAsked = 0

/**
 * Ask main about one page of charts and hold the answer. One request per page, never per row,
 * and none of it reaches Chorus: main answers from what the check stored.
 *
 * Failures are swallowed and the newest request wins, both for the reasons
 * `refreshHealthMarks` gives.
 */
export async function refreshUpdateMarks(paths: readonly string[]): Promise<void> {
  const asked = ++marksAsked
  try {
    const answer = await encore().updatesMarks([...paths])
    if (asked !== marksAsked) return
    if (!isUpdateMarkList(answer)) throw new Error('Update marks: invalid answer')
    marks.set(new Map(answer.map((mark) => [mark.path, mark])))
  } catch {
    /* see above */
  }
}

/** Forget everything. For tests; nothing in the app calls it. */
export function resetLibraryUpdates(): void {
  marksAsked += 1
  updateStatus.set(null)
  updateStatusError.set(null)
  outdated.set(null)
  outdatedError.set(null)
  marks.set(new Map())
}
