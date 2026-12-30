import { RECENT_DAYS } from './stores/library-filter'

const HOUR = 3_600_000
const DAY = 24 * HOUR

/**
 * When a chart came into the library, in the few characters a table cell has.
 *
 * Two registers. Inside the window "Recently added" covers, the cell says how long ago, because
 * that is the question being asked of a chart that new: "2 h ago", "yesterday", "3 days ago".
 * Past it the cell says the month, because nobody needs to know a chart arrived 147 days ago
 * and "Sep 2026" is what they would have said themselves. The boundary is the tab's own, so
 * a row that reads as an age is a row that tab would list.
 *
 * A day is 24 hours here, as it is in `addedWithinDays`, so "yesterday" is a span and not a
 * calendar date: a chart added at 23:00 reads "1 h ago" at midnight and not "yesterday".
 *
 * The empty string for a chart with no date, which is a row an older build wrote and this one
 * has not repaired yet. Nothing is drawn for it, since a date nobody worked out is not a date.
 * A timestamp ahead of the clock reads "just now": the clock moved, and the chart is new.
 */
export function addedLabel(addedAt: number | null, now: number): string {
  if (addedAt === null) return ''
  const age = now - addedAt
  if (age < HOUR) {
    const minutes = Math.floor(age / 60_000)
    return minutes < 1 ? 'just now' : `${minutes} min ago`
  }
  if (age < DAY) return `${Math.floor(age / HOUR)} h ago`
  if (age < 2 * DAY) return 'yesterday'
  if (age < RECENT_DAYS * DAY) return `${Math.floor(age / DAY)} days ago`
  return new Date(addedAt).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })
}

/** The whole date and time, for the cell's hover: the label above rounds, and this does not. */
export function addedTitle(addedAt: number | null): string {
  return addedAt === null
    ? 'Encore has not worked out when this chart was added yet.'
    : `Added ${new Date(addedAt).toLocaleString()}`
}
