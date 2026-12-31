import { formatBytes } from '../../../shared/format'
import type { HealthCheckProgress, HealthSummary } from '../../../shared/health'
import type { LibraryComposition, LibraryStorage } from '../../../shared/library-stats'
import type { UpdateLibraryStatus } from '../../../shared/updates'
import { addedLabel } from './added-label'

/**
 * What each of Home's four tiles says, decided away from the component that draws them.
 *
 * Pure, and in its own module for the reason `play-activity.ts` is: the node test project can
 * compile a `.ts` file and cannot compile a component, so every state of every tile is testable
 * without a DOM. There are a lot of states. Each tile mirrors a store with three of its own
 * (not answered, answered with nothing, answered), two of them can have a check running over
 * the top of any of those, and every read can fail.
 *
 * The one rule all four keep: a tile never prints a number nobody counted. Where the figure is
 * not known the tile says so in a word, `words` is set, and the component draws that word in
 * the figure's place at a size that does not pass for one. A zero is only ever a counted zero.
 */
export interface Tile {
  /** The figure, or the word standing in for one. */
  value: string
  /** True when `value` is a word. See above. */
  words: boolean
  /** What the figure's colour says. `good` and `warn` are Health's, `accent` is Updates'. */
  tone: 'plain' | 'good' | 'warn' | 'accent'
  /** The one line under the figure. */
  line: string
  /** The caveat the line has no room for, as the tile's hover. Empty when there is none. */
  title: string
  /** How far a running check has got, 0 to 1, and null when none is running. */
  progress: number | null
}

/** A counted figure and what its colour says. The half of a tile a running check leaves alone. */
type Figure = Pick<Tile, 'value' | 'tone'>

const tile = (fields: Partial<Tile> & Pick<Tile, 'value' | 'line'>): Tile => ({
  words: false,
  tone: 'plain',
  title: '',
  progress: null,
  ...fields
})

/** A count as the rest of the app prints one, with the separators English uses. */
export const count = (n: number): string => n.toLocaleString('en-US')

const plural = (n: number, one: string, many: string): string =>
  `${count(n)} ${n === 1 ? one : many}`

const share = (done: number, total: number): number =>
  total > 0 ? Math.min(1, Math.max(0, done / total)) : 0

/**
 * A length of music in the unit somebody would say it in.
 *
 * Whole hours once there is one, because "62 h" is the figure and the minutes after it are
 * noise; minutes below that, so a library of four charts does not read "0 h of music".
 */
export function musicLength(ms: number): string {
  const minutes = Math.round(ms / 60_000)
  return minutes < 60 ? `${count(minutes)} min` : `${count(Math.round(minutes / 60))} h`
}

/**
 * Library: how many charts, with how much music and how many charters under it.
 *
 * `total` is the catalog's own count and is known before the composition is, so the figure does
 * not wait for the line. A composition that failed costs the line and never the figure.
 */
export function libraryTile(
  total: number | null,
  composition: LibraryComposition | null,
  compositionError: string | null
): Tile {
  if (total === null) return tile({ value: 'Counting', words: true, line: 'Reading the catalog' })
  const value = count(total)
  if (composition === null) {
    return compositionError === null
      ? tile({ value, line: 'Adding up the music' })
      : tile({ value, line: 'The music could not be added up', title: compositionError })
  }
  const parts: string[] = []
  if (composition.totalLengthMs > 0)
    parts.push(`${musicLength(composition.totalLengthMs)} of music`)
  if (composition.charterCount > 0)
    parts.push(plural(composition.charterCount, 'charter', 'charters'))
  const unlengthed = composition.chartCount - composition.chartsWithLength
  return tile({
    value,
    line: parts.length > 0 ? parts.join(' · ') : 'No lengths or charters on record',
    title:
      unlengthed > 0 && composition.totalLengthMs > 0
        ? `${plural(unlengthed, 'chart has', 'charts have')} no length stored, so the music is at least this long.`
        : ''
  })
}

/**
 * Health: the charts the stored report calls broken.
 *
 * Three answers that must not be confused: nobody has answered, no check has ever finished, and
 * a check finished and found nothing. Only the last prints a zero. A running check is drawn over
 * whichever of those is underneath: with a report to show it keeps showing it, since the stored
 * count stays true until the check ends and replaces it.
 */
export function healthTile(
  summary: HealthSummary | null,
  check: HealthCheckProgress | null,
  error: string | null
): Tile {
  const reported = summary !== null && summary.checkedAt !== null
  const figure: Figure | null = reported
    ? { value: count(summary.brokenCharts), tone: summary.brokenCharts > 0 ? 'warn' : 'good' }
    : null
  if (check !== null) {
    const progress = share(check.done, check.total)
    const read = `${count(check.done)} of ${count(check.total)}`
    return figure
      ? tile({ ...figure, line: `Checking now, ${read}`, progress })
      : tile({ value: 'Checking', words: true, line: `${read} charts read`, progress })
  }
  if (summary === null) {
    return error === null
      ? tile({ value: 'Loading', words: true, line: 'Reading the stored report' })
      : tile({
          value: 'Unavailable',
          words: true,
          line: 'The report could not be read',
          title: error
        })
  }
  if (figure === null || summary.checkedAt === null) {
    return tile({ value: 'Not checked', words: true, line: 'No check has finished yet' })
  }
  const repairs =
    summary.fixable.charts > 0
      ? ` Encore has a repair for ${plural(summary.fixable.charts, 'chart', 'charts')}.`
      : ''
  return tile({
    ...figure,
    line: `broken of ${count(summary.chartsChecked)} checked`,
    title: `Last checked ${new Date(summary.checkedAt).toLocaleString()}.${repairs}`
  })
}

/** What "outdated" is a claim about, for the hover. shared/updates.ts has the long form. */
export const OUTDATED_MEANS =
  'Chorus no longer has the exact version you have of these charts, and has a different one by the same charter. It does not say which is newer.'

/**
 * Updates: the charts the library-wide check calls outdated, and when it last ran.
 *
 * "Never run" is `lastRunAt` null with nothing checked. The second half matters: a status with
 * answers and no finished run is a run that is still going or was cut off by a quit, and its
 * count is a real count of what it reached.
 */
export function updatesTile(
  status: UpdateLibraryStatus | null,
  error: string | null,
  now: number
): Tile {
  if (status === null) {
    return error === null
      ? tile({ value: 'Loading', words: true, line: 'Reading the last check' })
      : tile({
          value: 'Unavailable',
          words: true,
          line: 'The update check could not be read',
          title: error
        })
  }
  const answered = status.lastRunAt !== null || status.checked > 0
  const figure: Figure = {
    value: count(status.outdated),
    tone: status.outdated > 0 ? 'accent' : 'plain'
  }
  if (status.running !== null) {
    const run = status.running
    const progress = share(run.chartsDone, run.chartsTotal)
    const line =
      run.waitingUntil !== null
        ? 'Waiting on the Chorus Encore rate limit'
        : `Checking now, ${count(run.chartsDone)} of ${count(run.chartsTotal)}`
    return answered
      ? tile({ ...figure, line, title: OUTDATED_MEANS, progress })
      : tile({ value: 'Checking', words: true, line, progress })
  }
  if (!answered) {
    return tile({
      value: 'Not checked',
      words: true,
      line:
        status.checkable === 0 ? 'No chart here can be checked' : 'The daily check has not run yet'
    })
  }
  const partial =
    status.checked < status.checkable
      ? ` ${count(status.checked)} of ${count(status.checkable)} charts have an answer so far.`
      : ''
  const cutShort =
    status.lastOutcome === 'failed' || status.lastOutcome === 'rate-limited'
      ? ' The last run stopped before it finished.'
      : ''
  return tile({
    ...figure,
    line:
      status.lastRunAt !== null
        ? `different on Chorus · checked ${addedLabel(status.lastRunAt, now)}`
        : `different on Chorus, of ${count(status.checked)} checked`,
    title: `${OUTDATED_MEANS}${partial}${cutShort}`
  })
}

/**
 * Storage: what the library takes on disk, and how much of that is video.
 *
 * The first ask after upgrading from a build without stored sizes measures every chart before
 * it answers, which is seconds on a large library, and that wait is drawn as a word. A figure
 * already held stays on screen through a later read; `loading` only matters while there is none.
 */
export function storageTile(
  storage: LibraryStorage | null,
  loading: boolean,
  error: string | null
): Tile {
  if (storage === null) {
    return error !== null && !loading
      ? tile({
          value: 'Unavailable',
          words: true,
          line: 'The library could not be measured',
          title: error
        })
      : tile({ value: 'Measuring', words: true, line: 'Sizing every chart, once' })
  }
  const unmeasured = Math.max(0, storage.chartCount - storage.measuredCharts)
  if (storage.chartCount > 0 && storage.measuredCharts === 0) {
    return tile({
      value: 'Not measured',
      words: true,
      line: `${plural(unmeasured, 'chart', 'charts')} could not be read`
    })
  }
  const video =
    storage.videoBytes > 0 ? `${formatBytes(storage.videoBytes)} of it is video` : 'No video in it'
  return tile({
    value: formatBytes(storage.totalBytes),
    line: unmeasured > 0 ? `${video} · ${count(unmeasured)} unmeasured` : video,
    title:
      unmeasured > 0
        ? `${plural(unmeasured, 'chart', 'charts')} could not be read when the library was measured and ${unmeasured === 1 ? 'is' : 'are'} left out of both figures.`
        : ''
  })
}
