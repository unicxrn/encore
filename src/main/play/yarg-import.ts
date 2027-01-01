import { watch, type FSWatcher } from 'chokidar'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { CatalogDb } from '../catalog/db'
import { yargChecksum } from '../game/yarg-id'
import { stripRichText } from '../../shared/format'
import { recordPlay } from './store'
import { readYargPlays, type YargPlay } from './yarg-scores'

/**
 * Brings YARG's plays into the `plays` table, under the checksum the rest of Encore joins on.
 *
 * YARG and Clone Hero identify a chart by different digests of the same bytes, so neither can be
 * worked out from the other. The song's name is what finds the charts worth hashing, and the hash
 * is what decides: two charts of one song by two charters are two charts, and a play goes to the
 * one that was played or to none.
 *
 * A play of a song the library does not hold is left out and looked at again on the next run, so
 * it arrives when the song does.
 */

interface Candidate {
  path: string
  chartType: string
  checksum: string
  modifiedTime: string | number | null
}

/** YARG checksums already worked out, by path and by the time the chart was last changed. */
const known = new Map<string, string | null>()

async function checksumOf(chart: Candidate): Promise<string | null> {
  let stamp: number
  try {
    stamp = statSync(chart.path).mtimeMs
  } catch {
    return null
  }
  const key = `${chart.path}\u0000${stamp}\u0000${chart.checksum}`
  const held = known.get(key)
  if (held !== undefined) return held
  const value = await yargChecksum(chart).catch((): null => null)
  known.set(key, value)
  return value
}

/** Record what is new. Returns how many plays were added. */
export async function importYargPlays(db: CatalogDb, plays: readonly YargPlay[]): Promise<number> {
  const recorded = new Set(
    (
      db.prepare(`SELECT playedAt FROM plays WHERE game = 'yarg'`).all() as { playedAt: string }[]
    ).map((row) => row.playedAt)
  )
  const byName = db.prepare(
    `SELECT path, chartType, cloneHeroChecksum AS checksum, modifiedTime FROM charts
      WHERE nameStripped = ? COLLATE NOCASE AND cloneHeroChecksum IS NOT NULL`
  )
  const found = new Map<string, string | null>()
  let added = 0
  for (const play of plays) {
    if (recorded.has(play.playedAt) || play.songName === null) continue
    let checksum = found.get(play.yargChecksum)
    if (checksum === undefined) {
      checksum = null
      for (const chart of byName.all(stripRichText(play.songName)) as Candidate[]) {
        if ((await checksumOf(chart)) === play.yargChecksum) {
          checksum = chart.checksum
          break
        }
      }
      found.set(play.yargChecksum, checksum)
    }
    if (checksum === null) continue
    if (recordPlay(db, { ...play, checksum }, 'yarg')) added += 1
  }
  return added
}

export interface YargScoreWatcherOptions {
  db: CatalogDb
  /** YARG's build folders. Asked for on each start, so one installed later is found next launch. */
  builds: () => string[]
  /** Called only when a play was added. */
  onImport?: () => void
  /** How long a change has to be over before the file is read. YARG writes a play in steps. */
  settleMs?: number
}

export class YargScoreWatcher {
  private fsWatcher: FSWatcher | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private running: Promise<void> = Promise.resolve()
  private stopped = false

  constructor(private readonly opts: YargScoreWatcherOptions) {}

  /** Read every build once. Runs one at a time, and never rejects. */
  refresh(): Promise<void> {
    this.running = this.running.then(async () => {
      if (this.stopped) return
      let added = 0
      let again = false
      for (const build of this.opts.builds()) {
        const plays = readYargPlays(build)
        if (plays === null) again = true
        else added += await importYargPlays(this.opts.db, plays)
      }
      if (this.stopped) return
      if (added > 0) this.opts.onImport?.()
      // Caught in the middle of a write, or damaged. One more look; after that a change says so.
      if (again && this.retried === false) {
        this.retried = true
        this.later()
      } else if (!again) this.retried = false
    })
    return (this.running = this.running.catch((err: unknown) => {
      if (!this.stopped) console.error('YARG score import failed:', err)
    }))
  }
  private retried = false

  private later = (): void => {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.refresh(), this.opts.settleMs ?? 1500)
  }

  async start(): Promise<void> {
    await this.refresh()
    const dirs = this.opts
      .builds()
      .map((build) => join(build, 'scores'))
      .filter((dir) => existsSync(dir))
    if (dirs.length === 0 || this.stopped) return
    this.fsWatcher = watch(dirs, { ignoreInitial: true, depth: 0 })
    this.fsWatcher.on('add', this.later).on('change', this.later)
    this.fsWatcher.on('error', () => {})
  }

  async stop(): Promise<void> {
    this.stopped = true
    clearTimeout(this.timer)
    await this.fsWatcher?.close()
    this.fsWatcher = null
  }
}
