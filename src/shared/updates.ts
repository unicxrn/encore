import { z } from 'zod'
import type { DownloadRequest } from './schemas'

/** The fields of a catalog row the update matcher needs; a `ChartRecord` satisfies it. */
export interface LocalChartIdentity {
  path: string
  name: string | null
  artist: string | null
  charter: string | null
  chartHash: string | null
  tempoMapHash: string | null
}

/** One upload as api.enchor.us describes it, narrowed to the fields the matcher and UI use. */
export interface RemoteChart {
  chartId: number
  name: string
  artist: string
  charter: string
  chartHash: string
  md5: string
  modifiedTime: string | null
  tempoMapHash: string | null
  noteCount: number
  hasVideoBackground: boolean
}

/**
 * What the check concluded about one chart.
 *
 * Deliberately not called "outdated"/"up to date". Chorus exposes nothing that orders two
 * uploads of the same chart (see main/updates/match.ts), so the strongest honest claim is that a
 * DIFFERENT version exists, never that it is a newer one.
 */
export type ChartVerdict =
  /** Chorus still serves these exact notes. */
  | { kind: 'current'; local: LocalChartIdentity }
  /** No upload carries these notes, but the same charter's same song is there under other notes. */
  | { kind: 'alternate'; local: LocalChartIdentity; alternates: RemoteChart[] }
  /** Not found on Chorus, renamed beyond recognition, or unhashable. */
  | { kind: 'unknown'; local: LocalChartIdentity }

export interface UpdateCheckSummary {
  verdicts: ChartVerdict[]
  /** Charts whose lookup failed. Reported `unknown`, never silently `current`. */
  failed: number
  /** Searches actually issued, against `verdicts.length` charts considered. */
  requests: number
}

/**
 * Which charts to check. An empty/omitted list means the whole library.
 *
 * Capped because each path can cost a request against a 50-per-minute budget; the cap is the
 * ceiling on one sweep, not on the library.
 */
export const UpdateCheckRequestSchema = z.object({
  paths: z.array(z.string()).max(5000).default([])
})
export type UpdateCheckRequest = z.infer<typeof UpdateCheckRequestSchema>

/**
 * The library-wide check: what Chorus said about every chart, kept in the catalog.
 *
 * Everything above this line is the check a user runs on one chart from its page, and its
 * answers last for the session. Everything below is the check that covers the library, runs by
 * itself at most once a day, and stores what it learns (main/updates/library.ts). The two share
 * one rule for what a verdict is, `classifyChart`, and nothing else.
 *
 * "Outdated" below is the stored `alternate` verdict and means exactly what that does: Chorus
 * no longer serves this chart's notes, and serves other notes by the same charter under the same
 * artist and title. It is the strongest claim the index supports. It is not a proof that the
 * other notes are newer; main/updates/match.ts records why nothing in the index can order two
 * uploads.
 */

/** One upload on offer for an outdated chart, with what queueing it would do. */
export interface UpdateOffer {
  remote: RemoteChart
  /** The request `download:add` takes for this upload, ready to send as it is. */
  download: DownloadRequest
  /**
   * Where the existing download path would put it: the default library folder, the folder-name
   * pattern from Settings and the download format, all as they stand now. Null when no library
   * folder is configured.
   */
  destination: string | null
  /**
   * Whether something is already at `destination`. The download path refuses to write over
   * anything ("This chart is already in your library"), so a taken destination is a download
   * that fails until whatever is there has been moved or removed.
   */
  destinationTaken: boolean
  /** Whether what is there is the outdated chart itself, which is the usual reason it is taken. */
  destinationIsThisChart: boolean
}

/** One chart Chorus no longer serves the notes of, and what it serves in their place. */
export interface OutdatedChart {
  path: string
  chartType: 'folder' | 'sng'
  name: string | null
  artist: string | null
  charter: string | null
  albumArtMd5: string | null
  /** When Chorus was last asked about this chart, in milliseconds since the epoch. */
  checkedAt: number
  /**
   * Every distinct set of notes on offer, most notes first, which is the order the chart page
   * lists them in. More than one means Chorus holds several versions and nothing says which the
   * charter intends; a screen queueing updates in bulk should only do so for a chart with one.
   */
  offers: UpdateOffer[]
}

/**
 * What the library-wide check last concluded about one chart. A chart with no mark has not been
 * checked against its current notes, and that absence means "not asked", never "current".
 */
export interface UpdateMark {
  path: string
  verdict: ChartVerdict['kind']
  checkedAt: number
  /** How many distinct uploads are on offer. Zero unless the verdict is `alternate`. */
  offers: number
}

/** How a run of the library-wide check ended. */
export type UpdateRunOutcome =
  /** Every chart that was due has an answer. */
  | 'complete'
  /** An automatic run reached its daily request budget with charts still due. */
  | 'budget'
  /** The user stopped it. */
  | 'canceled'
  /** Chorus kept answering 429 after the check had waited as long as it was told to. */
  | 'rate-limited'
  /** The network or the service failed too many times in a row to be worth continuing. */
  | 'failed'

export interface UpdateRunProgress {
  /** `delta` walks what Chorus says changed since the last run; `sweep` asks about charts. */
  phase: 'delta' | 'sweep'
  /** Requests sent so far this run. */
  requests: number
  /** Charts answered so far this run, of the `chartsTotal` that were due when it started. */
  chartsDone: number
  chartsTotal: number
  /** Set while the check is waiting out the rate limit: when it will ask again. */
  waitingUntil: number | null
}

export interface UpdateLibraryStatus {
  /** When a run last ended, however it ended. Null when none has. */
  lastRunAt: number | null
  lastOutcome: UpdateRunOutcome | null
  /** When a run last ended with every due chart answered. Null when none has. */
  lastCompleteAt: number | null
  /** Charts in the library with the identity a check needs: hashed notes, a charter, a title. */
  checkable: number
  /** Of those, how many have a verdict about the notes they hold now. */
  checked: number
  /** Of those, how many are outdated. The number a Home tile draws. */
  outdated: number
  /** Checkable charts with no verdict, or one old enough to be asked about again. */
  due: number
  /** The run in flight, or null. */
  running: UpdateRunProgress | null
  /** The earliest an automatic run may start again. Null when one may start now. */
  nextAutoAt: number | null
}

/** `full` asks about every chart again, whatever is stored. Omitted, only what is due. */
export const UpdateLibraryCheckRequestSchema = z.object({ full: z.boolean().default(false) })
export type UpdateLibraryCheckRequest = z.infer<typeof UpdateLibraryCheckRequestSchema>

/** One page of Library rows is 100 at most; the cap leaves room and refuses an unbounded IN. */
export const UPDATE_MARKS_MAX = 250
export const UpdateMarksRequestSchema = z.object({
  paths: z.array(z.string().min(1)).max(UPDATE_MARKS_MAX)
})
export type UpdateMarksRequest = z.infer<typeof UpdateMarksRequestSchema>

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0

const isTimeOrNull = (value: unknown): value is number | null => value === null || isCount(value)

const OUTCOMES: readonly unknown[] = ['complete', 'budget', 'canceled', 'rate-limited', 'failed']

function isRunProgress(value: unknown): value is UpdateRunProgress {
  if (typeof value !== 'object' || value === null) return false
  const run = value as Partial<UpdateRunProgress>
  return (
    (run.phase === 'delta' || run.phase === 'sweep') &&
    isCount(run.requests) &&
    isCount(run.chartsDone) &&
    isCount(run.chartsTotal) &&
    isTimeOrNull(run.waitingUntil)
  )
}

/**
 * Whether a value is a status a screen can draw. The renderer checks every answer and every
 * event with this before a store holds it, for the reason `isHealthSummary` gives.
 */
export function isUpdateLibraryStatus(value: unknown): value is UpdateLibraryStatus {
  if (typeof value !== 'object' || value === null) return false
  const status = value as Partial<UpdateLibraryStatus>
  return (
    isTimeOrNull(status.lastRunAt) &&
    (status.lastOutcome === null || OUTCOMES.includes(status.lastOutcome)) &&
    isTimeOrNull(status.lastCompleteAt) &&
    isCount(status.checkable) &&
    isCount(status.checked) &&
    isCount(status.outdated) &&
    isCount(status.due) &&
    (status.running === null || isRunProgress(status.running)) &&
    isTimeOrNull(status.nextAutoAt)
  )
}

const isText = (value: unknown): value is string => typeof value === 'string'
const isTextOrNull = (value: unknown): value is string | null => value === null || isText(value)

function isRemoteChart(value: unknown): value is RemoteChart {
  if (typeof value !== 'object' || value === null) return false
  const remote = value as Partial<RemoteChart>
  return (
    typeof remote.chartId === 'number' &&
    isText(remote.name) &&
    isText(remote.artist) &&
    isText(remote.charter) &&
    isText(remote.chartHash) &&
    isText(remote.md5) &&
    isTextOrNull(remote.modifiedTime) &&
    isTextOrNull(remote.tempoMapHash) &&
    typeof remote.noteCount === 'number' &&
    typeof remote.hasVideoBackground === 'boolean'
  )
}

function isUpdateOffer(value: unknown): value is UpdateOffer {
  if (typeof value !== 'object' || value === null) return false
  const offer = value as Partial<UpdateOffer>
  const download = offer.download as Partial<DownloadRequest> | null | undefined
  return (
    isRemoteChart(offer.remote) &&
    typeof download === 'object' &&
    download !== null &&
    isText(download.md5) &&
    typeof download.hasVideoBackground === 'boolean' &&
    typeof download.meta === 'object' &&
    download.meta !== null &&
    isTextOrNull(offer.destination) &&
    typeof offer.destinationTaken === 'boolean' &&
    typeof offer.destinationIsThisChart === 'boolean'
  )
}

function isOutdatedChart(value: unknown): value is OutdatedChart {
  if (typeof value !== 'object' || value === null) return false
  const chart = value as Partial<OutdatedChart>
  return (
    isText(chart.path) &&
    (chart.chartType === 'folder' || chart.chartType === 'sng') &&
    isTextOrNull(chart.name) &&
    isTextOrNull(chart.artist) &&
    isTextOrNull(chart.charter) &&
    isTextOrNull(chart.albumArtMd5) &&
    isCount(chart.checkedAt) &&
    Array.isArray(chart.offers) &&
    chart.offers.every(isUpdateOffer)
  )
}

/** A whole answer to `updates:outdated`: a list, every entry of which is an outdated chart. */
export function isOutdatedChartList(value: unknown): value is OutdatedChart[] {
  return Array.isArray(value) && value.every(isOutdatedChart)
}

function isUpdateMark(value: unknown): value is UpdateMark {
  if (typeof value !== 'object' || value === null) return false
  const mark = value as Partial<UpdateMark>
  return (
    isText(mark.path) &&
    (mark.verdict === 'current' || mark.verdict === 'alternate' || mark.verdict === 'unknown') &&
    isCount(mark.checkedAt) &&
    isCount(mark.offers)
  )
}

/** A whole answer to `updates:marks`: a list, every entry of which is a mark. */
export function isUpdateMarkList(value: unknown): value is UpdateMark[] {
  return Array.isArray(value) && value.every(isUpdateMark)
}
