import { writable, type Writable } from 'svelte/store'
import type { PlayAvailability, RecentPlay } from '../../../../shared/play'
import type { ChartRecord } from '../../../../shared/schemas'
import { encore } from './bridge'
import { isCatalogRow } from './catalog-rows'
import { scanProgress } from './scan'

/** How many charts Home's Jump back in row draws. */
export const JUMP_BACK_COUNT = 4

/** One chart the library holds, with the newest play Encore saw of it. */
export interface JumpBackEntry {
  record: ChartRecord
  play: RecentPlay
}

/**
 * The charts played most recently, or why there are none.
 *
 * Everything here comes from Encore's own log, which is the plays it watched Clone Hero finish
 * since it was installed (see shared/play.ts). The game's own score table reaches further back
 * and carries no dates, so it cannot say what was played last and is not read here.
 *
 * - `none`: no play has been recorded. `reason` picks the wording and is never an error.
 * - `plays`: plays are on record. `entries` holds the ones whose chart is still in the library,
 *   newest first, and is empty when every recent play was of a chart the library no longer has.
 */
export type JumpBack =
  { kind: 'none'; reason: PlayAvailability } | { kind: 'plays'; entries: JumpBackEntry[] }

/** Null until main has answered. Module-scoped for the reason `recentlyAdded` is. */
export const jumpBack: Writable<JumpBack | null> = writable(null)

/** Why the last read failed, and null when it did not. A failure leaves the last answer alone. */
export const jumpBackError: Writable<string | null> = writable(null)

const REASONS: readonly unknown[] = ['ok', 'noFile', 'unknownPlatform', 'unreadable']

const isTextOrNull = (value: unknown): value is string | null =>
  value === null || typeof value === 'string'

/** The fields of a play a card reads. Checked for the reason every answer here is. */
function isRecentPlay(value: unknown): value is RecentPlay {
  if (typeof value !== 'object' || value === null) return false
  const play = value as Record<string, unknown>
  return (
    typeof play.checksum === 'string' &&
    typeof play.playedAt === 'string' &&
    isTextOrNull(play.songName) &&
    isTextOrNull(play.artistName) &&
    isTextOrNull(play.instrument) &&
    isTextOrNull(play.difficulty) &&
    (play.accuracy === null || typeof play.accuracy === 'number') &&
    typeof play.isFc === 'boolean' &&
    typeof play.isPfc === 'boolean'
  )
}

/** How many rows one lookup reads. A title shared by more versions than this is not found. */
const LOOKUP_LIMIT = 50

/**
 * The catalog row a play belongs to, or null when the library has none.
 *
 * A play is keyed by Clone Hero's checksum and the catalog has no query by checksum, so the row
 * is found the way a person would find it: search for the title the game recorded, then keep
 * the one result whose checksum is the play's. The checksum is what makes this exact. Two
 * versions of one song by two charters share a title and differ here.
 *
 * Asked with the artist first, because a one-word title matches half a library, and again with
 * the title alone in case the artist was edited since the play. A search that throws is a chart
 * not found: one title the index cannot parse must not empty the whole row.
 */
async function findRecord(play: RecentPlay): Promise<ChartRecord | null> {
  const name = (play.songName ?? '').trim()
  if (name === '') return null
  const artist = (play.artistName ?? '').trim()
  const searches = artist === '' ? [name] : [`${name} ${artist}`, name]
  for (const search of searches) {
    try {
      const rows: unknown = await encore().catalogQuery({ search, offset: 0, limit: LOOKUP_LIMIT })
      if (!Array.isArray(rows)) continue
      const match = rows.find(
        (row): row is ChartRecord => isCatalogRow(row) && row.cloneHeroChecksum === play.checksum
      )
      if (match !== undefined) return match
    } catch {
      /* see above */
    }
  }
  return null
}

let asked = 0

/**
 * Read the recent plays and find the library's chart for each.
 *
 * `playStatus` is asked first, as every consumer of the play data does: most machines have no
 * score file where Encore looks, and that is a state to draw, not a failed read. Each chart
 * appears once, under its newest play, however many times it was played in a row.
 *
 * Checked before it is stored, by the rule stores/duplicates.ts states, and only the newest
 * request's answer is kept.
 */
export async function loadJumpBack(limit = JUMP_BACK_COUNT): Promise<void> {
  const mine = ++asked
  try {
    const status = (await encore().playStatus()) as unknown
    const fields = status as { available?: unknown; reason?: unknown } | null
    if (
      typeof fields !== 'object' ||
      fields === null ||
      typeof fields.available !== 'boolean' ||
      !REASONS.includes(fields.reason)
    ) {
      throw new Error('Play status: invalid answer')
    }
    if (!fields.available) {
      if (mine !== asked) return
      jumpBack.set({ kind: 'none', reason: fields.reason as PlayAvailability })
      jumpBackError.set(null)
      return
    }
    const insights = (await encore().playInsights()) as unknown
    const recent = (insights as { recent?: unknown } | null)?.recent
    if (!Array.isArray(recent) || !recent.every(isRecentPlay)) {
      throw new Error('Recent plays: invalid answer')
    }
    // Newest first already, so the first play met for a checksum is that chart's latest.
    const latest: RecentPlay[] = []
    for (const play of recent as RecentPlay[]) {
      if (!latest.some((kept) => kept.checksum === play.checksum)) latest.push(play)
    }
    const records = await Promise.all(latest.map(findRecord))
    if (mine !== asked) return
    const entries: JumpBackEntry[] = []
    latest.forEach((play, i) => {
      const record = records[i]
      if (record !== null && entries.length < limit) entries.push({ record, play })
    })
    jumpBack.set({ kind: 'plays', entries })
    jumpBackError.set(null)
  } catch (err) {
    if (mine !== asked) return
    jumpBackError.set(err instanceof Error ? err.message : String(err))
  }
}

/**
 * Read now, and again when a play is recorded or a scan stops while the caller is mounted.
 *
 * A scan counts because the join above is to the catalog: a chart played before it was scanned
 * has a play and no row until the scan that finds it.
 */
export function initJumpBack(limit = JUMP_BACK_COUNT): () => void {
  void loadJumpBack(limit)
  let stopPlays: () => void = () => {}
  try {
    stopPlays = encore().onPlayRecorded(() => void loadJumpBack(limit))
  } catch {
    // A bridge without the event: a preload older than this renderer, or a test's stub. The
    // read above still answers; what is lost is hearing about a play made while Home is open.
  }
  let lastStatus: string | null | undefined
  const stopScan = scanProgress.subscribe((progress) => {
    const status = progress?.status ?? null
    const settled = status === 'done' || status === 'canceled'
    if (lastStatus !== undefined && settled && status !== lastStatus) void loadJumpBack(limit)
    lastStatus = status
  })
  return () => {
    stopPlays()
    stopScan()
  }
}

/** Forget the answer. For tests; nothing in the app calls it. */
export function resetJumpBack(): void {
  asked += 1
  jumpBack.set(null)
  jumpBackError.set(null)
}
