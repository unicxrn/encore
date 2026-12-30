import { explainIssue, type IssueSeverity } from '../../../shared/issue-labels'
import type { ChartData } from './api/enchor'

/**
 * What a search result already says about its own problems, reduced to one glance.
 *
 * Chorus Encore runs scan-chart over every chart it ingests and hands the three issue arrays
 * back on every search result, so Encore can say whether a chart is broken before anything is
 * downloaded. Nothing else in the row needs a request to make this claim.
 *
 * `explainIssue` is the same severity model Health lists broken charts by, read rather than copied:
 * one list of what counts as breakage, and a scan-chart upgrade that adds a code changes both
 * views at once.
 */
export interface IssueSummary {
  /** Files the chart needs that are missing or cannot be read. */
  blocking: number
  /** Up to three labels for the problems found, for the row's tooltip. */
  labels: string[]
}

/** One issue, reduced to the two fields the severity model reads. */
export interface Counted {
  code: string
  description: string
}

/**
 * Fold a chart's issues into the pair a row draws.
 *
 * Takes the flattened list rather than a result object, because the two views that draw this
 * mark hold their issues in different shapes: Explore has Chorus Encore's three arrays on the
 * search result, and Installed has the rows Encore's own issue scan wrote. One severity fold
 * for both, so the same problem cannot read as breakage in one list and a note in the other.
 *
 * Only breakage is counted. scan-chart also notes how a chart was charted, on most charts, and a
 * row that carries a mark for those is a row saying something is wrong with a chart that plays,
 * with nothing the reader can do about it.
 */
export function summarizeIssues(found: readonly Counted[], platform: string): IssueSummary {
  let blocking = 0
  const labels: string[] = []
  for (const issue of found) {
    const { label, severity } = explainIssue(issue.code, issue.description, platform)
    if (severity !== 'blocking') continue
    blocking++
    // Distinct labels rather than one per issue, so a repeated code is not a repeated sentence.
    if (!labels.includes(label)) labels.push(label)
  }
  return { blocking, labels: labels.slice(0, 3) }
}

/**
 * The same fold over a Chorus Encore search result, whose issues arrive as three arrays under
 * three different key names.
 */
export function issueSummary(chart: ChartData, platform: string): IssueSummary {
  return summarizeIssues(
    [
      ...(chart.folderIssues ?? []).map((i) => ({
        code: i.folderIssue,
        description: i.description
      })),
      ...(chart.metadataIssues ?? []).map((i) => ({
        code: i.metadataIssue,
        description: i.description
      })),
      ...(chart.notesData?.chartIssues ?? []).map((i) => ({
        code: i.noteIssue,
        description: i.description
      }))
    ],
    platform
  )
}

/**
 * The same summary for a chart in the library, from the mark main keeps for it.
 *
 * Main has already graded and counted the findings, so nothing is explained twice here: the
 * count is the mark's, and only the labels are looked up, by code.
 */
export function summaryOfMark(
  mark: { blocking: number; top: readonly { code: string; severity: IssueSeverity }[] },
  platform: string
): IssueSummary {
  const labels = mark.top
    .filter((finding) => finding.severity === 'blocking')
    .map((finding) => explainIssue(finding.code, undefined, platform).label)
  return { blocking: mark.blocking, labels: [...new Set(labels)].slice(0, 3) }
}

/**
 * The sentence the indicator carries, or null for a chart with nothing broken, which draws no
 * mark at all: a mark on every good row is one the eye has to skip to find the few that count.
 *
 * `finder` opens the sentence, and it is a parameter rather than the word "Chorus" spelled into
 * it because the two lists that draw this mark learned it from different places. Explore is
 * repeating what Chorus Encore sent with the search result; Installed is repeating what Encore's
 * own issue scan found on this disk. A hover that named the wrong one would be telling the user
 * a remote service had looked at their local files.
 */
export function issueTitle(summary: IssueSummary, finder: string): string | null {
  if (summary.blocking === 0) return null
  const count = `${summary.blocking} ${summary.blocking === 1 ? 'problem' : 'problems'}`
  return `${finder} found ${count} in this chart. ${summary.labels.join(', ')}.`
}
