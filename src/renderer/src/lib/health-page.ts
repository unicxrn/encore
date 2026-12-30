import type { HealthBreakdown, HealthRow, HealthSummary } from '../../../shared/health'
import { fixForRow, type FixActionCode } from '../../../shared/issue-fixes'
import type { UpdateLibraryStatus, UpdateOffer } from '../../../shared/updates'

/**
 * What the Health page works out from the answers main gives it, kept out of the component so
 * each rule can be tested without mounting anything.
 *
 * Nothing here asks main a question. Every function takes a shape from shared/health.ts or
 * shared/updates.ts and returns what the page draws from it.
 */

/**
 * Which of its faces the page is showing.
 *
 * `never` and `clean` are the two that must not be confused: a library nobody has checked and a
 * library with nothing wrong both have no findings to list, and only one of them is good news.
 * `clean` means nothing broken and nothing to repair. Findings can still be on file: scan-chart
 * notes something about most charts, none of it stops them playing, and the page does not list it.
 */
export type HealthFace = 'reading' | 'failed' | 'never' | 'empty' | 'clean' | 'findings'

export function healthFace(summary: HealthSummary | null, error: string | null): HealthFace {
  if (summary === null) return error === null ? 'reading' : 'failed'
  if (summary.checkedAt === null) return 'never'
  if (summary.chartsChecked === 0) return 'empty'
  if (summary.attentionCharts === 0) return 'clean'
  return 'findings'
}

/**
 * The number in the ring: the share of checked charts with nothing broken in them, in percent.
 *
 * Rounded down, so the ring reads 100 only when no chart is broken. Rounded to nearest, one
 * broken chart in a library of 24,000 would read 100 beside a tile that says 1.
 *
 * Broken charts and not charts with any finding. A report is about a hundred charting notes for
 * every fault and most charts carry a note, so a ring counting those would sit near zero on a
 * library where everything plays.
 *
 * Null when no check has finished or the library is empty: there is nothing to take a share of.
 */
export function playableShare(summary: HealthSummary): number | null {
  if (summary.checkedAt === null || summary.chartsChecked === 0) return null
  const sound = Math.max(0, summary.chartsChecked - summary.brokenCharts)
  return Math.min(100, Math.floor((sound / summary.chartsChecked) * 100))
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/**
 * How long ago something happened, in the register a status line wants.
 *
 * A day is 24 hours, as it is in `addedLabel`. Past a week it is a date, because "23 days ago"
 * makes the reader do the subtraction a date has already done. A time ahead of the clock reads
 * "just now": the clock moved.
 */
export function agoLabel(at: number, now: number): string {
  const age = now - at
  if (age < MINUTE) return 'just now'
  if (age < HOUR) return `${Math.floor(age / MINUTE)} min ago`
  if (age < DAY) return `${Math.floor(age / HOUR)} h ago`
  if (age < 2 * DAY) return 'yesterday'
  if (age < 7 * DAY) return `${Math.floor(age / DAY)} days ago`
  return new Date(at).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  })
}

/** `1 chart`, `1,204 charts`. */
export function countOf(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`
}

/**
 * The codes each repair covers.
 *
 * `fixForRow` in shared/issue-fixes.ts is the rule; this is the same rule read the other way
 * round, because the page has to ask main for "every finding this repair covers" and a request
 * narrows by code. Keyed by the action so a fifth action added to `FixActionCode` fails to
 * compile here, and health-page.test.ts runs a row of every code through `fixForRow` so the two
 * cannot drift.
 */
export const CODES_OF_ACTION: Record<FixActionCode, readonly string[]> = {
  badVideo: ['badVideo'],
  extraValue: ['extraValue'],
  albumArtSize: ['albumArtSize'],
  invalidIni: ['invalidIni', 'multipleIniFiles']
}

/** A row scan-chart would really write for each action, so its title can be read off the rule. */
const SAMPLE_ROW: Record<FixActionCode, { kind: string; code: string; description: string }> = {
  badVideo: { kind: 'folder', code: 'badVideo', description: '' },
  extraValue: {
    kind: 'metadata',
    code: 'extraValue',
    description: 'Metadata contains "diff_bass", but bass is not charted.'
  },
  albumArtSize: { kind: 'folder', code: 'albumArtSize', description: '' },
  invalidIni: { kind: 'folder', code: 'multipleIniFiles', description: '' }
}

/** What a repair does, in the words the confirmation heads itself with. */
export function actionTitle(action: FixActionCode): string {
  return fixForRow(SAMPLE_ROW[action])?.title ?? action
}

/** One repair Encore can make, and how much of the report it reaches. */
export interface RepairGroup {
  action: FixActionCode
  title: string
  /** The codes of this action that have a repairable finding right now. */
  codes: string[]
  /** Repairable findings under those codes. */
  findings: number
  /**
   * True when every finding here is a portability note: nothing is broken on this machine and
   * the action is an offer to convert, not a repair. Only `badVideo` off Linux.
   */
  conversion: boolean
}

/**
 * The repairs on offer, one per action, repairs first and conversions last.
 *
 * Counted from `fixable` on each code and not from its findings: `extraValue` is only repairable
 * when its wording names a key Encore recognises, so a code can have findings and no repair.
 */
export function repairGroups(breakdown: HealthBreakdown): RepairGroup[] {
  const groups: RepairGroup[] = []
  for (const action of Object.keys(CODES_OF_ACTION) as FixActionCode[]) {
    const entries = breakdown.byCode.filter(
      (entry) => entry.fixable > 0 && CODES_OF_ACTION[action].includes(entry.code)
    )
    if (entries.length === 0) continue
    groups.push({
      action,
      title: actionTitle(action),
      codes: [...new Set(entries.map((entry) => entry.code))],
      findings: entries.reduce((sum, entry) => sum + entry.fixable, 0),
      conversion: entries.every((entry) => entry.severity === 'portability')
    })
  }
  return groups.sort((a, b) => Number(a.conversion) - Number(b.conversion))
}

/** One chart's findings as they sit together in a page: the chart once, its findings under it. */
export interface ChartEntry {
  chartPath: string
  chart: HealthRow['chart']
  rows: HealthRow[]
}

/**
 * Fold a page of findings into one entry per chart, in the order the charts first appear.
 *
 * A page arrives ordered by code and then chart, so a chart with no audio and no notes is two
 * rows with other charts between them. Both are reasons to replace that one chart, and it gets
 * one row and one pair of buttons.
 */
export function chartEntries(rows: readonly HealthRow[]): ChartEntry[] {
  const entries = new Map<string, ChartEntry>()
  for (const row of rows) {
    const have = entries.get(row.chartPath)
    if (have !== undefined) have.rows.push(row)
    else entries.set(row.chartPath, { chartPath: row.chartPath, chart: row.chart, rows: [row] })
  }
  return [...entries.values()]
}

/**
 * Whether two rows are the same finding: all four fields `issues:fix` takes.
 *
 * Not identity, because a repair hands back fresh objects for its chart. Not a unique key
 * either, since scan-chart really does write byte-identical rows, but two identical rows are
 * two spellings of one repair.
 */
export function sameFinding(
  a: { chartPath: string; kind: string; code: string; description: string },
  b: { chartPath: string; kind: string; code: string; description: string }
): boolean {
  return (
    a.chartPath === b.chartPath &&
    a.kind === b.kind &&
    a.code === b.code &&
    a.description === b.description
  )
}

/**
 * How the last run of the library-wide update check ended, as a sentence, or null when there is
 * nothing to add to the coverage line: it finished, or one is running and says so itself.
 *
 * `due` is in every unfinished outcome because it is the part a reader can act on: how much of
 * the library still has no answer.
 */
export function updateOutcomeLine(status: UpdateLibraryStatus): string | null {
  if (status.running !== null) return null
  if (status.lastRunAt === null) return 'Not checked yet. A check runs by itself once a day.'
  const left = `${countOf(status.due, 'chart')} still to ask.`
  switch (status.lastOutcome) {
    case 'budget':
      return `Stopped at the daily request budget. ${left} It carries on tomorrow.`
    case 'canceled':
      return `Stopped. ${left}`
    case 'rate-limited':
      return `Chorus is limiting requests. ${left}`
    case 'failed':
      return `Could not reach Chorus. ${left}`
    default:
      return null
  }
}

/** What a running update check is doing right now. */
export function updateRunLine(status: UpdateLibraryStatus): string | null {
  const run = status.running
  if (run === null) return null
  if (run.waitingUntil !== null) {
    const until = new Date(run.waitingUntil).toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit'
    })
    return `Waiting for the rate limit until ${until}`
  }
  if (run.phase === 'delta') return 'Reading what changed on Chorus'
  return `Asking Chorus about ${run.chartsDone.toLocaleString()} of ${run.chartsTotal.toLocaleString()}`
}

/**
 * What queueing an offer would do, which is the whole of what the page promises about it.
 *
 * The download path never writes over a chart and never removes one (`runDownload` in
 * main/downloads/download.ts refuses a destination that exists). So an update is always a second
 * copy, and the only question is whether there is room for it:
 *
 * - `free`: the new copy lands at the destination and the old one stays where it is.
 * - `taken-self`: the old copy is at the destination, so the download would be refused.
 * - `taken-other`: something else is there, and the download would be refused the same way.
 * - `nowhere`: no library folder is configured.
 *
 * Only `free` can be queued. The other three say why and queue nothing.
 */
export type OfferRoom = 'free' | 'taken-self' | 'taken-other' | 'nowhere'

export function offerRoom(offer: UpdateOffer): OfferRoom {
  if (offer.destination === null) return 'nowhere'
  if (!offer.destinationTaken) return 'free'
  return offer.destinationIsThisChart ? 'taken-self' : 'taken-other'
}

/** The one line under an offer that says where it would go and what is in the way. */
export function offerLine(offer: UpdateOffer): string {
  switch (offerRoom(offer)) {
    case 'nowhere':
      return 'No library folder is set, so there is nowhere to save it.'
    case 'free':
      return `Saves to ${offer.destination}. The copy you have stays where it is.`
    case 'taken-self':
      return `The copy you have is at ${offer.destination}, and a download never writes over a chart. Move or remove it first.`
    case 'taken-other':
      return `Another chart is at ${offer.destination}, and a download never writes over a chart. Move or remove it first.`
  }
}
