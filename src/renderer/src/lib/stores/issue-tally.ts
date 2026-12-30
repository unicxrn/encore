import { writable } from 'svelte/store'
import { healthSummary, initHealth } from './health'

/**
 * How much of the library the issue report found broken, or null when no check has finished.
 *
 * Main keeps the report in the catalog now and counts it in SQL, so this number has a source
 * that does not depend on which view is open: it is `brokenCharts` from the health summary, and
 * it is there at launch for a library that was checked last week. It used to be handed over by
 * the Health view, which was the only place the rows were in memory, and so was blank on every
 * launch until somebody opened that view and scanned.
 *
 * The store starts itself. The first subscriber, which in the app is the sidebar and lasts the
 * whole launch, is what begins listening to main (`initHealth`), and the last one leaving is
 * what stops. No view has to remember to start it, and a test that never subscribes never
 * reaches for the bridge.
 *
 * Still a `writable`, and the Health view still sets it from its own rows when it loads a
 * report. The two writers count the same thing by the same rule (distinct charts with at least
 * one `blocking` finding, graded for this platform), so they agree; the view's write is simply
 * no longer the only way the number arrives. See the store's own tests for what happens when
 * both write.
 *
 * Null means "no check has ever finished", and it is drawn as nothing at all rather than as a
 * zero. A check that was stopped partway has read some charts, and the count of broken ones
 * among those is not the library's count: a sidebar reading 2 because the first hundred charts
 * held two would be wrong in the direction that reassures. So a summary whose `checkedAt` is
 * null publishes nothing.
 *
 * `brokenCharts` and not a count of findings: a report is roughly a hundred charting-craft notes
 * for every actual fault, and a badge reading 24,151 would be alarming and wrong.
 */
export interface IssueTally {
  brokenCharts: number
}

export const issueTally = writable<IssueTally | null>(null, (set) => {
  const stopHealth = initHealth()
  const stopSummary = healthSummary.subscribe((summary) => {
    if (summary !== null && summary.checkedAt !== null) set({ brokenCharts: summary.brokenCharts })
  })
  return () => {
    stopSummary()
    stopHealth()
  }
})
