import type { IssueSeverity } from '../../../shared/issue-labels'

/**
 * Two rules about an issue report that more than one place has to agree on: how findings are
 * counted by severity, and which findings Encore declines to repair and why.
 *
 * The counting rule is main's now. The report is kept in the catalog and counted in SQL
 * (catalog/health.ts), and the Health page draws those counts and no longer holds the rows to
 * count for itself. `countBySeverity` stays as the rule stated in the fewest lines, with the
 * tests that pin it: shared/health.ts names it as the reason its own counts overlap.
 */

/** A graded row, in the fields the counts read. A `HealthRow` satisfies it. */
export interface GradedRow {
  chartPath: string
  severity: IssueSeverity
}

export interface SeverityCount {
  /** Distinct charts carrying at least one finding of this severity. */
  charts: number
  /** Findings of this severity, which on a real library is the much larger number. */
  findings: number
}

export type SeverityCounts = Record<IssueSeverity, SeverityCount>

/**
 * Charts and findings per severity.
 *
 * **Charts are counted once per severity they carry, not once in total.** A chart with no audio
 * and a hundred short sustains is counted by the broken card and by the charting-notes card, so
 * the three counts overlap and do not sum to the size of the report. That is the deliberate half
 * of this: the alternative, filing each chart under the worst thing in it, would make the counts
 * a clean partition and then disagree with the list underneath them, which shows every row of the
 * chosen severity whatever else its chart carries. A card whose number does not match the list it
 * opens is worse than one that overlaps its neighbour and says so, which the card's own sentence
 * does.
 */
export function countBySeverity(rows: GradedRow[]): SeverityCounts {
  const counts: SeverityCounts = {
    blocking: { charts: 0, findings: 0 },
    quality: { charts: 0, findings: 0 },
    portability: { charts: 0, findings: 0 }
  }
  const seen: Record<IssueSeverity, Set<string>> = {
    blocking: new Set(),
    quality: new Set(),
    portability: new Set()
  }
  for (const row of rows) {
    counts[row.severity].findings += 1
    seen[row.severity].add(row.chartPath)
  }
  for (const severity of Object.keys(counts) as IssueSeverity[]) {
    counts[severity].charts = seen[severity].size
  }
  return counts
}

/**
 * Why a row Encore could repair in principle carries no button, in the two cases where the answer
 * is a decision rather than a gap.
 *
 * Every other row without a Fix button is one nothing could fix from a button: a chord shape a
 * charter chose, a note two milliseconds from the last sustain. Those need no sentence, and the
 * view deliberately draws them bare rather than implying Encore could help if only it were asked.
 * These two are different. Both look repairable, both were looked at, and both were refused, so
 * the row says which and why rather than leaving a user to read the absence of a button as an
 * oversight and go looking for the setting that turns it on.
 *
 * The wording is ours, not scan-chart's, and it is kept beside the counts rather than in
 * `shared/issue-labels.ts` because only this view draws it; the labels file is the part both
 * processes read.
 */
const MULTIPLE_CHART_DECISION =
  'Encore will not delete a chart file. The chart file is what Clone Hero matches charts by, so ' +
  "removing the wrong one changes this chart's identity and costs it multiplayer and its " +
  'play history. Moving one of them out yourself is the way to settle it.'

/**
 * The second half of what the row already says, and the half that is a measurement.
 *
 * The meaning `explainIssue` returns for this flavour already says only the charter can set a
 * difficulty rating. What it does not say is that the obvious workaround was tried: the M14 fix
 * work looked all 78 of the reference library's `missingValue` rows up on Chorus by exact chart
 * hash, and every matched entry carried the same `-1` that raises the issue. An exact hash match
 * means Chorus ingested this same upload, so its copy of song.ini holds this same blank.
 */
const MISSING_RATING_DECISION =
  'Chorus cannot fill it either: a chart it matches by hash is this same upload, carrying the ' +
  'same blank.'

/** Same test `explainIssue` uses to tell the two `missingValue` flavours apart. */
const MISSING_DIFFICULTY_RATING = /missing a "diff_/

export function unrepairableNote(code: string, description: string): string | null {
  if (code === 'multipleChart') return MULTIPLE_CHART_DECISION
  if (code === 'missingValue' && MISSING_DIFFICULTY_RATING.test(description)) {
    return MISSING_RATING_DECISION
  }
  return null
}
