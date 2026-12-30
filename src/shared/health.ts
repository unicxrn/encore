import { z } from 'zod'
import type { FixActionCode } from './issue-fixes'
import type { IssueGroupId, IssueSeverity } from './issue-labels'

/**
 * The library's health as main keeps it, in the shapes that cross to the renderer.
 *
 * The report behind these is large: a real library of 219 charts produced 24,151 findings, about
 * a hundred charting-craft notes for every fault. Copying that across the boundary to draw one
 * number is what the sidebar used to be unable to afford, so nothing here is the report. Each
 * shape is the answer to one question a screen asks, counted in SQL in main:
 *
 * - `HealthSummary`: how much is wrong by severity, and when that was last checked against how
 *   many charts. What a badge and a tile draw, and the cheapest of the four.
 * - `HealthBreakdown`: the same findings counted by group and by code, for the page that lists
 *   them.
 * - `HealthMark`: what one chart carries, for a page of charts at a time.
 * - `HealthRowsPage`: the findings themselves, a page at a time, narrowed the way a card is,
 *   worst first, then by code, then chart by chart.
 *
 * The whole report is still there for the two callers that want every row, `issues:last` and the
 * CSV export built from it.
 */

/** Order a list of findings is drawn in, and the order `worst` is decided by. */
export const HEALTH_SEVERITIES = [
  'blocking',
  'portability',
  'quality'
] as const satisfies readonly IssueSeverity[]

export const HEALTH_GROUPS = [
  'missing',
  'chart',
  'damaged',
  'metadata',
  'other',
  'portability'
] as const satisfies readonly IssueGroupId[]

/** The four codes an action reports under. See `FixActionCode` in shared/issue-fixes.ts. */
const FIX_ACTIONS = [
  'badVideo',
  'extraValue',
  'albumArtSize',
  'invalidIni'
] as const satisfies readonly FixActionCode[]

/**
 * Charts and findings under one heading.
 *
 * `charts` is distinct charts carrying at least one such finding. Counts under different
 * headings overlap: a chart with no audio and a hundred short sustains is counted by both, for
 * the reason `countBySeverity` in the renderer gives, which is that a card's number has to match
 * the list it opens.
 */
export interface HealthCount {
  charts: number
  findings: number
}

export interface HealthGroupCount extends HealthCount {
  group: IssueGroupId
  severity: IssueSeverity
}

export interface HealthCodeCount extends HealthCount {
  code: string
  group: IssueGroupId
  severity: IssueSeverity
  /** How many of these findings Encore has a repair for. See `fixForRow`. */
  fixable: number
}

/** A check that is running now. `done` of `total` charts have been read. */
export interface HealthCheckProgress {
  /**
   * `full` reads every chart under the library folders. `incremental` reads only the charts
   * whose content stamp has moved since they were last read, and is what runs after a scan.
   */
  kind: 'full' | 'incremental'
  done: number
  total: number
}

export interface HealthSummary {
  /**
   * When a check last ran to the end, in milliseconds since the epoch, and null when none ever
   * has. A check that was cancelled does not move it, and neither does a repair.
   */
  checkedAt: number | null
  /** Which kind that check was, and null with `checkedAt`. */
  checkedKind: 'full' | 'incremental' | null
  /**
   * Charts the stored report covers, the clean ones included. This is the denominator: after a
   * check that ran to the end it is every chart under the library folders.
   */
  chartsChecked: number
  /** Charts with at least one finding of any severity. */
  chartsWithFindings: number
  /**
   * Charts with at least one `blocking` finding. The number the sidebar draws, and the same
   * number as `bySeverity.blocking.charts`.
   */
  brokenCharts: number
  /**
   * Charts with a `blocking` finding or one Encore can repair, each counted once. A chart that
   * is both broken and repairable is one chart needing attention, not two.
   */
  attentionCharts: number
  bySeverity: Record<IssueSeverity, HealthCount>
  /** Findings Encore has a repair for, and the charts carrying them. */
  fixable: HealthCount
  /** The check running now, or null. */
  running: HealthCheckProgress | null
}

/**
 * The findings counted by what they are.
 *
 * Apart from the summary because it costs more and fewer things want it. The summary is one pass
 * over a row per chart; this groups a row per chart and code, about a dozen times as many, and
 * only a page that lists the library's problems by kind draws it.
 */
export interface HealthBreakdown {
  /** One entry per group and severity that has any finding, in no promised order. */
  byGroup: HealthGroupCount[]
  /** One entry per code and severity that has any finding, most findings first. */
  byCode: HealthCodeCount[]
}

/**
 * One kind of finding the mark names. The code is enough for `explainIssue` to label it, and the
 * severity is already decided, so a caller passes no description to get the label.
 */
export interface HealthMarkFinding {
  code: string
  severity: IssueSeverity
  /** How many findings of this code and severity the chart carries. */
  findings: number
}

/**
 * What one chart carries. A chart that has never been checked has no mark at all, and that
 * absence means "not looked at", never "clean": a clean chart has a mark whose `worst` is null.
 */
export interface HealthMark {
  path: string
  blocking: number
  quality: number
  portability: number
  fixable: number
  /** The first of `HEALTH_SEVERITIES` this chart has a finding of, or null when it has none. */
  worst: IssueSeverity | null
  /** Up to three kinds of finding, worst first and then the most numerous, for a tooltip. */
  top: HealthMarkFinding[]
}

/** The catalog's row for the chart a finding is about, in the fields a list row draws. */
export interface HealthRowChart {
  chartType: 'folder' | 'sng'
  name: string | null
  artist: string | null
  charter: string | null
  albumArtMd5: string | null
}

/** One finding, graded. The first four fields are the row `issues:fix` takes. */
export interface HealthRow {
  chartPath: string
  kind: 'folder' | 'metadata' | 'chart'
  code: string
  description: string
  severity: IssueSeverity
  group: IssueGroupId
  /** The action that repairs this row, or null when Encore has none. */
  fixable: FixActionCode | null
  /** Null for a chart the library scan could not index, which is itself usually the finding. */
  chart: HealthRowChart | null
}

export interface HealthRowsPage {
  rows: HealthRow[]
  /** Findings matching the request, across every page. */
  total: number
  /** Distinct charts those findings are on. */
  charts: number
}

/** Sent on `ev:health` whenever the check or the stored report moves. */
export interface HealthEvent {
  /** The check running now, or null when none is. */
  check: HealthCheckProgress | null
  /** True when the stored report changed, so anything drawn from it is stale. */
  changed: boolean
}

/** One page of Library rows is 100 at most; the cap leaves room and refuses an unbounded IN. */
export const HEALTH_MARKS_MAX = 250

export const HealthMarksRequestSchema = z.object({
  paths: z.array(z.string().min(1)).max(HEALTH_MARKS_MAX)
})
export type HealthMarksRequest = z.infer<typeof HealthMarksRequestSchema>

export const HEALTH_ROWS_LIMIT_MAX = 500

/**
 * Which findings, and which page of them.
 *
 * Every filter narrows and all of them combine. `limit: 0` is allowed and is how a card asks for
 * its two counts without a row.
 */
export const HealthRowsRequestSchema = z.object({
  severity: z.enum(HEALTH_SEVERITIES).optional(),
  group: z.enum(HEALTH_GROUPS).optional(),
  codes: z.array(z.string().min(1).max(200)).max(100).optional(),
  /** True for findings with a repair, false for those without, absent for both. */
  fixable: z.boolean().optional(),
  /** One chart's findings. */
  path: z.string().min(1).optional(),
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(0).max(HEALTH_ROWS_LIMIT_MAX).default(100)
})
export type HealthRowsRequest = z.infer<typeof HealthRowsRequestSchema>

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0

const isSeverity = (value: unknown): value is IssueSeverity =>
  (HEALTH_SEVERITIES as readonly unknown[]).includes(value)

const isGroup = (value: unknown): value is IssueGroupId =>
  (HEALTH_GROUPS as readonly unknown[]).includes(value)

function isHealthCount(value: unknown): value is HealthCount {
  if (typeof value !== 'object' || value === null) return false
  const count = value as Partial<HealthCount>
  return isCount(count.charts) && isCount(count.findings)
}

function isProgress(value: unknown): value is HealthCheckProgress {
  if (typeof value !== 'object' || value === null) return false
  const progress = value as Partial<HealthCheckProgress>
  return (
    (progress.kind === 'full' || progress.kind === 'incremental') &&
    isCount(progress.done) &&
    isCount(progress.total)
  )
}

/**
 * Whether a value is a summary a screen can draw without looking twice.
 *
 * The renderer checks every answer with this before a store holds it. A store hands what it
 * holds to its subscribers inside a notification, svelte/store's notification queue is
 * module-global, and a subscriber that reads `bySeverity.blocking.charts` off something that is
 * not a summary throws there and stops every store in the renderer from notifying again. See
 * stores/duplicates.ts, where that was measured in a real engine.
 */
export function isHealthSummary(value: unknown): value is HealthSummary {
  if (typeof value !== 'object' || value === null) return false
  const summary = value as Partial<HealthSummary>
  const severities = summary.bySeverity as Partial<Record<string, unknown>> | null | undefined
  return (
    (summary.checkedAt === null || isCount(summary.checkedAt)) &&
    (summary.checkedKind === null ||
      summary.checkedKind === 'full' ||
      summary.checkedKind === 'incremental') &&
    isCount(summary.chartsChecked) &&
    isCount(summary.chartsWithFindings) &&
    isCount(summary.brokenCharts) &&
    isCount(summary.attentionCharts) &&
    typeof severities === 'object' &&
    severities !== null &&
    HEALTH_SEVERITIES.every((severity) => isHealthCount(severities[severity])) &&
    isHealthCount(summary.fixable) &&
    (summary.running === null || isProgress(summary.running))
  )
}

/** Whether a value is a breakdown a screen can draw. Checked for the reason the summary is. */
export function isHealthBreakdown(value: unknown): value is HealthBreakdown {
  if (typeof value !== 'object' || value === null) return false
  const breakdown = value as Partial<HealthBreakdown>
  return (
    Array.isArray(breakdown.byGroup) &&
    breakdown.byGroup.every(
      (entry: unknown) =>
        isHealthCount(entry) &&
        isGroup((entry as HealthGroupCount).group) &&
        isSeverity((entry as HealthGroupCount).severity)
    ) &&
    Array.isArray(breakdown.byCode) &&
    breakdown.byCode.every(
      (entry: unknown) =>
        isHealthCount(entry) &&
        typeof (entry as HealthCodeCount).code === 'string' &&
        isGroup((entry as HealthCodeCount).group) &&
        isSeverity((entry as HealthCodeCount).severity) &&
        isCount((entry as HealthCodeCount).fixable)
    )
  )
}

function isMarkFinding(value: unknown): value is HealthMarkFinding {
  if (typeof value !== 'object' || value === null) return false
  const finding = value as Partial<HealthMarkFinding>
  return (
    typeof finding.code === 'string' && isSeverity(finding.severity) && isCount(finding.findings)
  )
}

export function isHealthMark(value: unknown): value is HealthMark {
  if (typeof value !== 'object' || value === null) return false
  const mark = value as Partial<HealthMark>
  return (
    typeof mark.path === 'string' &&
    isCount(mark.blocking) &&
    isCount(mark.quality) &&
    isCount(mark.portability) &&
    isCount(mark.fixable) &&
    (mark.worst === null || isSeverity(mark.worst)) &&
    Array.isArray(mark.top) &&
    mark.top.every(isMarkFinding)
  )
}

/** A whole answer to `health:marks`: a list, every entry of which is a mark. */
export function isHealthMarkList(value: unknown): value is HealthMark[] {
  return Array.isArray(value) && value.every(isHealthMark)
}

function isRowChart(value: unknown): value is HealthRowChart {
  if (typeof value !== 'object' || value === null) return false
  const chart = value as Partial<HealthRowChart>
  const text = (field: unknown): boolean => field === null || typeof field === 'string'
  return (
    (chart.chartType === 'folder' || chart.chartType === 'sng') &&
    text(chart.name) &&
    text(chart.artist) &&
    text(chart.charter) &&
    text(chart.albumArtMd5)
  )
}

function isHealthRow(value: unknown): value is HealthRow {
  if (typeof value !== 'object' || value === null) return false
  const row = value as Partial<HealthRow>
  return (
    typeof row.chartPath === 'string' &&
    (row.kind === 'folder' || row.kind === 'metadata' || row.kind === 'chart') &&
    typeof row.code === 'string' &&
    typeof row.description === 'string' &&
    isSeverity(row.severity) &&
    isGroup(row.group) &&
    (row.fixable === null || (FIX_ACTIONS as readonly unknown[]).includes(row.fixable)) &&
    (row.chart === null || isRowChart(row.chart))
  )
}

export function isHealthRowsPage(value: unknown): value is HealthRowsPage {
  if (typeof value !== 'object' || value === null) return false
  const page = value as Partial<HealthRowsPage>
  return (
    Array.isArray(page.rows) &&
    page.rows.every(isHealthRow) &&
    isCount(page.total) &&
    isCount(page.charts)
  )
}

export function isHealthEvent(value: unknown): value is HealthEvent {
  if (typeof value !== 'object' || value === null) return false
  const event = value as Partial<HealthEvent>
  return (event.check === null || isProgress(event.check)) && typeof event.changed === 'boolean'
}
