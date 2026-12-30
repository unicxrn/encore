import type { ChartRecord } from '../../../shared/schemas'

/**
 * The sums the Setlists view prints, kept out of the component so they can be tested as numbers.
 *
 * A setlist entry is three names (shared/setlists.ts), and what the library holds under those
 * names is a separate answer that arrives later and can be partial. So every figure here is
 * computed from two things: the entries, and what is known about each one. That second part has
 * three values, and the difference between two of them is the reason this module exists.
 */

/**
 * What the library says about one entry.
 *
 * `undefined` is "not asked yet, or the answer never came". `null` is "asked, and the library
 * holds nothing under these names". They must not be confused: drawing the first as the second
 * marks a whole setlist as missing for the frame the read takes, and for good when the read
 * fails.
 */
export type Held = ChartRecord | null | undefined

export interface SetlistTotals {
  /** How many entries the setlist has. */
  total: number
  /** False until every entry has an answer. Nothing below is final while this is false. */
  known: boolean
  /** Entries the library holds. */
  held: number
  /** Entries the library was asked about and does not hold. */
  missing: number
  /** Held entries that carry a length. Only these are in `ms`. */
  timed: number
  ms: number
}

export function setlistTotals(records: Held[]): SetlistTotals {
  let held = 0
  let missing = 0
  let timed = 0
  let ms = 0
  for (const record of records) {
    if (record === undefined) continue
    if (record === null) {
      missing += 1
      continue
    }
    held += 1
    // A chart the scanner recorded no length for is left out of the sum and out of `timed`,
    // never added as zero: a total that quietly counted it would be wrong instead of partial.
    if (record.songLength !== null && record.songLength !== undefined && record.songLength >= 0) {
      timed += 1
      ms += record.songLength
    }
  }
  return {
    total: records.length,
    known: held + missing === records.length,
    held,
    missing,
    timed,
    ms
  }
}

/**
 * A running time as a person would say it.
 *
 * Minutes and seconds under an hour, the way every length in the app is written, and hours and
 * minutes past it. `msToTime` would print a three-hour setlist as "187:42", which is a number a
 * reader has to divide.
 */
export function runningTime(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000))
  if (totalSeconds < 3600) {
    return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, '0')}`
  }
  const totalMinutes = Math.round(totalSeconds / 60)
  return `${Math.floor(totalMinutes / 60)} h ${totalMinutes % 60} min`
}

export const chartCount = (n: number): string =>
  `${n.toLocaleString()} ${n === 1 ? 'chart' : 'charts'}`

/**
 * The parts of the line under a setlist's name: how many charts, how many the library does not
 * hold, and how long it runs.
 *
 * The time counts only what can be timed and says so when that is not everything, because a
 * figure that silently omits a third of the list reads as the whole list. A setlist with nothing
 * timed prints no time at all: "0:00" would read as a list of silent songs.
 */
export function totalsParts(totals: SetlistTotals): string[] {
  if (totals.total === 0) return ['No charts yet']
  const parts = [chartCount(totals.total)]
  if (totals.missing > 0) parts.push(`${totals.missing.toLocaleString()} not in your library`)
  if (totals.timed > 0) {
    parts.push(
      totals.known && totals.timed === totals.total
        ? runningTime(totals.ms)
        : `${runningTime(totals.ms)} across the ${totals.timed.toLocaleString()} timed`
    )
  }
  return parts
}

/**
 * The shorter form a setlist's card carries: the count and the time, nothing else.
 *
 * A partial time is marked rather than explained. The card is 240px and the open setlist beside
 * it says in words what is missing.
 */
export function cardLine(totals: SetlistTotals): string {
  if (totals.total === 0) return 'Empty'
  if (totals.timed === 0) return chartCount(totals.total)
  const partial = !(totals.known && totals.timed === totals.total)
  return `${chartCount(totals.total)} · ${runningTime(totals.ms)}${partial ? '+' : ''}`
}

/**
 * The first four different covers a setlist can show, in its own order.
 *
 * Different, because a setlist of one album would otherwise be the same picture four times, and
 * skipping what failed to load, because a tile that draws nothing is worse than the next cover.
 */
export function mosaicCovers(records: Held[], failed: ReadonlySet<string>): string[] {
  const picked: string[] = []
  for (const record of records) {
    const md5 = record?.albumArtMd5
    if (!md5 || failed.has(md5) || picked.includes(md5)) continue
    picked.push(md5)
    if (picked.length === 4) break
  }
  return picked
}
