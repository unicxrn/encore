import { join } from 'node:path'
import { resolveChartFolderName } from '../../shared/naming'
import type {
  ChartVerdict,
  LocalChartIdentity,
  OutdatedChart,
  RemoteChart,
  UpdateMark,
  UpdateOffer,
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

/** Where the existing download path would put a chart, as things stand in Settings. */
export interface DownloadTarget {
  /** The default library folder. */
  destDir: string
  format: 'sng' | 'folder'
  /** The folder-name pattern from Settings, `{artist} - {name} ({charter})` by default. */
  folderName: string
}

/**
 * One upload as an offer: the request that queues it, and what would happen if it were queued.
 *
 * The destination is worked out by the same rule the download path uses (`resolveChartFolderName`
 * and the format's suffix; see `runDownload`), because the point of saying it is to predict what
 * that path will do. It refuses to write over anything, so a new version of a chart that was
 * itself downloaded by Encore, under the same pattern, has its destination taken by the very copy
 * it is meant to replace.
 */
export function offerFor(
  localPath: string,
  remote: RemoteChart,
  target: DownloadTarget | null,
  exists: (path: string) => boolean
): UpdateOffer {
  const meta = { name: remote.name, artist: remote.artist, charter: remote.charter }
  const download = { md5: remote.md5, hasVideoBackground: remote.hasVideoBackground, meta }
  if (target === null) {
    return {
      remote,
      download,
      destination: null,
      destinationTaken: false,
      destinationIsThisChart: false
    }
  }
  const folder = resolveChartFolderName(target.folderName, meta)
  const destination = join(target.destDir, target.format === 'sng' ? `${folder}.sng` : folder)
  return {
    remote,
    download,
    destination,
    destinationTaken: exists(destination),
    destinationIsThisChart: destination === localPath
  }
}

/**
 * Every chart Chorus no longer serves the notes of, by the name on screen.
 *
 * The join on `chartHash` is what keeps an offer from outliving the notes it was made about. A
 * row whose offers do not parse is left out: an outdated chart with nothing on offer is not
 * something a screen can act on.
 */
export function outdatedCharts(
  db: CatalogDb,
  target: DownloadTarget | null,
  exists: (path: string) => boolean
): OutdatedChart[] {
  const rows = db
    .prepare(
      `SELECT c.path, c.chartType, c.name, c.artist, c.charter, c.albumArtMd5,
				u.checkedAt, u.alternates
			FROM chart_updates u JOIN charts c ON c.path = u.path AND c.chartHash = u.chartHash
			WHERE u.verdict = 'alternate'
			ORDER BY ${readableColumn('name', 'c.')} COLLATE NOCASE, c.path`
    )
    .all() as (Omit<OutdatedChart, 'offers'> & { alternates: string })[]
  const charts: OutdatedChart[] = []
  for (const { alternates, ...chart } of rows) {
    const offers = parseAlternates(alternates).map((remote) =>
      offerFor(chart.path, remote, target, exists)
    )
    if (offers.length > 0) charts.push({ ...chart, offers })
  }
  return charts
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

/** How many charts are outdated, counted the way `outdatedCharts` lists them. */
export function outdatedCount(db: CatalogDb): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n
			FROM chart_updates u JOIN charts c ON c.path = u.path AND c.chartHash = u.chartHash
			WHERE u.verdict = 'alternate'
				AND CASE WHEN json_valid(u.alternates) THEN json_array_length(u.alternates) ELSE 0 END > 0`
    )
    .get() as { n: number }
  return row.n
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
