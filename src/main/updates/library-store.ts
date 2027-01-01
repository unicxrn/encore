import type {
  ChartVerdict,
  LocalChartIdentity,
  OutdatedChart,
  RemoteChart,
  UpdateMark,
  UpdateRunOutcome
} from '../../shared/updates'
import { readableColumn, type CatalogDb } from '../catalog/db'
import { readMeta, readMetaTime, writeMeta } from '../catalog/meta'

/**
 * What the library-wide check has learned, kept in the catalog.
 *
 * The check on a chart's own page holds its answers for the session and says why: they describe
 * a remote index that moves, and a badge restored from disk could point at an offer that is no
 * longer there. That reasoning still holds, and three things here are what answer it for a check
 * that has to persist because it is too expensive to repeat on every launch:
 *
 * - Every stored verdict carries the `chartHash` it was reached about, and every read joins on
 *   it. A chart that has been replaced or edited since has a row that matches nothing, so it
 *   counts for nothing until the chart is asked about again.
 * - Every stored verdict carries when it was reached, and the check asks again once it is old
 *   enough: a week for an offer, which is the claim a screen acts on, and a month for the rest.
 * - A chart's row goes with its catalog row, by the `charts_reports_ad` trigger.
 *
 * So what a screen reads is never older than those ages, never about notes that are not on disk,
 * and never about a chart that is not in the library.
 */

const LAST_RUN_AT = 'updates.lastRunAt'
const LAST_OUTCOME = 'updates.lastOutcome'
const LAST_COMPLETE_AT = 'updates.lastCompleteAt'
const LAST_AUTO_AT = 'updates.lastAutoAt'
const DELTA_WATERMARK = 'updates.deltaWatermark'

/** Every chart in the catalog, in the fields the matcher reads. */
export function localCharts(db: CatalogDb): LocalChartIdentity[] {
  return db
    .prepare('SELECT path, name, artist, charter, chartHash, tempoMapHash FROM charts')
    .all() as LocalChartIdentity[]
}

export interface StoredVerdict {
  /** The notes the verdict was reached about. */
  chartHash: string
  verdict: ChartVerdict['kind']
  checkedAt: number
}

/**
 * Every stored verdict by path, including the ones about notes that have since changed.
 *
 * Unfiltered on purpose: the caller is the check, which holds each chart's current `chartHash`
 * already and compares it itself, so a second join here would only hide the stale rows it is
 * about to overwrite.
 */
export function storedVerdicts(db: CatalogDb): Map<string, StoredVerdict> {
  const rows = db
    .prepare('SELECT path, chartHash, verdict, checkedAt FROM chart_updates')
    .all() as (StoredVerdict & { path: string })[]
  return new Map(rows.map(({ path, ...verdict }) => [path, verdict]))
}

/**
 * Store what the check concluded about these charts.
 *
 * A verdict about a chart with no `chartHash` is dropped: there is nothing to record it against,
 * and `isCheckable` keeps such a chart out of the check in the first place.
 */
export function writeVerdicts(db: CatalogDb, verdicts: readonly ChartVerdict[], now: number): void {
  if (verdicts.length === 0) return
  const upsert = db.prepare(
    `INSERT INTO chart_updates (path, chartHash, verdict, checkedAt, alternates)
		 VALUES (?, ?, ?, ?, ?)
		 ON CONFLICT(path) DO UPDATE SET chartHash = excluded.chartHash, verdict = excluded.verdict,
			checkedAt = excluded.checkedAt, alternates = excluded.alternates`
  )
  // Only for a chart the catalog still holds. A chart can be removed while the check is waiting
  // on Chorus about it, the trigger has already taken its row, and writing one back would leave
  // an entry nothing will ever clear.
  const listed = db.prepare('SELECT 1 FROM charts WHERE path = ?')
  db.transaction(() => {
    for (const verdict of verdicts) {
      const { path, chartHash } = verdict.local
      if (chartHash === null || listed.get(path) === undefined) continue
      upsert.run(
        path,
        chartHash,
        verdict.kind,
        now,
        JSON.stringify(verdict.kind === 'alternate' ? verdict.alternates : [])
      )
    }
  })()
}

/**
 * Make verdicts old enough to be asked about again: the ones at `paths`, or with no list every
 * one that is not an offer.
 *
 * In the rows and not in a set the run holds, because a run can be cut short by its budget, by
 * the rate limit or by a quit, and what it had decided needed asking again has to survive that.
 * The whole table is for a check that has been away too long to walk what changed in between,
 * when every stored answer may have been overtaken. A list is for the charts that walk touched.
 */
export function expireVerdicts(db: CatalogDb, paths?: readonly string[]): void {
  if (paths === undefined) {
    db.prepare(`UPDATE chart_updates SET checkedAt = 0 WHERE verdict <> 'alternate'`).run()
    return
  }
  const expire = db.prepare('UPDATE chart_updates SET checkedAt = 0 WHERE path = ?')
  db.transaction(() => {
    for (const path of paths) expire.run(path)
  })()
}

/** The uploads a stored row offers, or none when the column holds something else. */
function parseAlternates(raw: string): RemoteChart[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as RemoteChart[]) : []
  } catch {
    return []
  }
}

/**
 * The versions on offer for a chart, less the ones there is nothing left to decide about.
 *
 * Two kinds are taken out. One is a version the library already holds, under any path: a user
 * who kept both has it, and being told about it for ever would be the reward for doing so. The
 * other is one the user ignored for these exact notes, unless `withIgnored` asks for them.
 *
 * A SQL fragment over `u` (chart_updates) and not a filter in JS, because the count on the Home
 * tile and the list in Health both need it and must not be able to disagree.
 */
function openOffers(withIgnored = false): string {
  return `SELECT o.value FROM json_each(
			CASE WHEN json_valid(u.alternates) THEN u.alternates ELSE '[]' END) o
		WHERE json_extract(o.value, '$.chartHash') NOT IN (
			SELECT chartHash FROM charts WHERE chartHash IS NOT NULL)
		${
      withIgnored
        ? ''
        : `AND NOT EXISTS (
			SELECT 1 FROM update_ignores i WHERE i.localHash = u.chartHash
				AND i.remoteHash = json_extract(o.value, '$.chartHash'))`
    }`
}

/** Notes over every instrument and difficulty, the way `RemoteChart.noteCount` is summed. */
function totalNotes(raw: string): number {
  try {
    return (JSON.parse(raw) as { count: number }[]).reduce((sum, n) => sum + n.count, 0)
  } catch {
    return 0
  }
}

/**
 * Every chart Chorus no longer serves the notes of, by the name on screen.
 *
 * The join on `chartHash` is what keeps an offer from outliving the notes it was made about. A
 * chart with nothing left on offer is left out: it is not something a screen can act on.
 */
export function outdatedCharts(db: CatalogDb): OutdatedChart[] {
  const rows = db
    .prepare(
      `SELECT c.path, c.chartType, c.name, c.artist, c.charter, c.albumArtMd5, c.noteCounts,
				c.hasVideo, u.checkedAt, u.alternates,
				(SELECT json_group_array(json_extract(value, '$.chartHash')) FROM (${openOffers()})) AS open
			FROM chart_updates u JOIN charts c ON c.path = u.path AND c.chartHash = u.chartHash
			WHERE u.verdict = 'alternate'
			ORDER BY ${readableColumn('name', 'c.')} COLLATE NOCASE, c.path`
    )
    .all() as (Omit<OutdatedChart, 'offers' | 'noteCount' | 'hasVideo'> & {
    alternates: string
    noteCounts: string
    hasVideo: number
    open: string
  })[]
  const charts: OutdatedChart[] = []
  for (const { alternates, noteCounts, hasVideo, open, ...chart } of rows) {
    const listed = new Set(JSON.parse(open) as string[])
    const offers = parseAlternates(alternates).filter((remote) => listed.has(remote.chartHash))
    if (offers.length === 0) continue
    charts.push({ ...chart, noteCount: totalNotes(noteCounts), hasVideo: hasVideo === 1, offers })
  }
  return charts
}

/** One stored offer, with the chart it is for as the catalog has it now. */
export interface StoredOffer {
  local: { path: string; chartType: 'folder' | 'sng'; chartHash: string }
  remote: RemoteChart
}

/**
 * The upload `md5` as an offer for the chart at `path`, or null when it is not one.
 *
 * Null covers a chart that has gone or changed since the check as well as an md5 nothing
 * offered, and the caller refuses all three the same way: the screen that asked is out of date.
 */
export function storedOffer(db: CatalogDb, path: string, md5: string): StoredOffer | null {
  const row = db
    .prepare(
      `SELECT c.path, c.chartType, c.chartHash, u.alternates
			FROM chart_updates u JOIN charts c ON c.path = u.path AND c.chartHash = u.chartHash
			WHERE u.path = ? AND u.verdict = 'alternate'`
    )
    .get(path) as (StoredOffer['local'] & { alternates: string }) | undefined
  if (row === undefined) return null
  const { alternates, ...local } = row
  const remote = parseAlternates(alternates).find((r) => r.md5 === md5)
  return remote === undefined ? null : { local, remote }
}

/** Stop listing everything on offer for the chart at `path`. */
export function ignoreOffers(db: CatalogDb, path: string, now: number): void {
  db.prepare(
    `INSERT OR IGNORE INTO update_ignores (localHash, remoteHash, ignoredAt)
			SELECT u.chartHash, json_extract(o.value, '$.chartHash'), ?
			FROM chart_updates u JOIN charts c ON c.path = u.path AND c.chartHash = u.chartHash,
				json_each(CASE WHEN json_valid(u.alternates) THEN u.alternates ELSE '[]' END) o
			WHERE u.path = ? AND u.verdict = 'alternate'`
  ).run(now, path)
}

/** List every ignored version again. */
export function forgetIgnoredOffers(db: CatalogDb): void {
  db.prepare('DELETE FROM update_ignores').run()
}

const placeholders = (count: number): string => new Array(count).fill('?').join(', ')

/**
 * What the check last concluded about each of these charts, for one page of Library rows.
 *
 * A path with no verdict about its current notes is left out, which is how a caller tells a
 * chart nobody has asked about from one whose notes Chorus still holds unchanged.
 */
export function updateMarks(db: CatalogDb, paths: readonly string[]): UpdateMark[] {
  if (paths.length === 0) return []
  const rows = db
    .prepare(
      `SELECT u.path, u.verdict, u.checkedAt, u.alternates
			FROM chart_updates u JOIN charts c ON c.path = u.path AND c.chartHash = u.chartHash
			WHERE u.path IN (${placeholders(paths.length)})`
    )
    .all(...paths) as (Omit<UpdateMark, 'offers'> & { alternates: string })[]
  return rows.map(({ alternates, ...mark }) => ({
    ...mark,
    offers: mark.verdict === 'alternate' ? parseAlternates(alternates).length : 0
  }))
}

function countWithOffers(db: CatalogDb, withIgnored: boolean): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n
			FROM chart_updates u JOIN charts c ON c.path = u.path AND c.chartHash = u.chartHash
			WHERE u.verdict = 'alternate' AND EXISTS (${openOffers(withIgnored)})`
    )
    .get() as { n: number }
  return row.n
}

/** How many charts are outdated, counted the way `outdatedCharts` lists them. */
export function outdatedCount(db: CatalogDb): number {
  return countWithOffers(db, false)
}

/** How many more would be listed if nothing had been ignored. */
export function ignoredCount(db: CatalogDb): number {
  return countWithOffers(db, true) - countWithOffers(db, false)
}

/** What is remembered about the runs themselves. */
export interface RunRecord {
  lastRunAt: number | null
  lastOutcome: UpdateRunOutcome | null
  lastCompleteAt: number | null
  /** When an automatic run last STARTED, which is what the once-a-day rule counts from. */
  lastAutoAt: number | null
  /** The time up to which "what changed on Chorus" has been walked. */
  deltaWatermark: number | null
}

const OUTCOMES: readonly string[] = ['complete', 'budget', 'canceled', 'rate-limited', 'failed']

export function readRunRecord(db: CatalogDb): RunRecord {
  const outcome = readMeta(db, LAST_OUTCOME)
  return {
    lastRunAt: readMetaTime(db, LAST_RUN_AT),
    lastOutcome:
      outcome !== null && OUTCOMES.includes(outcome) ? (outcome as UpdateRunOutcome) : null,
    lastCompleteAt: readMetaTime(db, LAST_COMPLETE_AT),
    lastAutoAt: readMetaTime(db, LAST_AUTO_AT),
    deltaWatermark: readMetaTime(db, DELTA_WATERMARK)
  }
}

export function recordRunEnd(db: CatalogDb, now: number, outcome: UpdateRunOutcome): void {
  writeMeta(db, LAST_RUN_AT, String(now))
  writeMeta(db, LAST_OUTCOME, outcome)
  if (outcome === 'complete') writeMeta(db, LAST_COMPLETE_AT, String(now))
}

export function recordAutoStart(db: CatalogDb, now: number): void {
  writeMeta(db, LAST_AUTO_AT, String(now))
}

export function recordDeltaWatermark(db: CatalogDb, at: number): void {
  writeMeta(db, DELTA_WATERMARK, String(at))
}
