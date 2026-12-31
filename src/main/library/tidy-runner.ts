import type { TidyPlan, TidyProgress, TidyResult } from '../../shared/tidy'
import type { ScanRunner } from '../catalog/scan-runner'
import {
  fromLibrary,
  lastTidy,
  planTidy,
  runTidy,
  undoTidy,
  type PlannedMove,
  type TidyDeps
} from './tidy'

export interface TidyRunnerOptions {
  /** Read when it is needed, since the library folders can change while Encore is open. */
  deps: () => TidyDeps
  scanner: Pick<ScanRunner, 'hold' | 'release'>
  /** Stopped meanwhile: Windows will not rename or remove some folders that are being watched. */
  watcher: { stop: () => Promise<void>; start: (roots: string[]) => Promise<void> }
  /** Why songs cannot be moved right now, in the user's words, or null when they can. */
  busy: () => string | null
  onProgress: (progress: TidyProgress) => void
}

/**
 * One tidy up at a time, and never beside a library scan.
 *
 * A scan walks the folders first and reads the songs after. A song moved in between would be
 * looked for where it was, and its row taken for a song that has gone. So scans wait until the
 * moves are done, and one runs then.
 */
export class TidyRunner {
  private planned: { id: number; moves: PlannedMove[] } | null = null
  private ids = 0
  private running: AbortController | null = null

  constructor(private readonly opts: TidyRunnerOptions) {}

  private roots(): string[] {
    return this.opts.deps().libraryFolders.map((folder) => folder.path)
  }

  /** `keepFolders` leaves songs that are already in a folder of some kind. */
  plan(keepFolders = false): TidyPlan {
    const { db } = this.opts.deps()
    const roots = this.roots()
    const { moves, settled, skipped } = planTidy(db, roots, { keepFolders })
    this.planned = { id: ++this.ids, moves }
    return {
      id: this.ids,
      moves: moves.map(({ from, to }) => ({
        from: fromLibrary(from, roots),
        to: fromLibrary(to, roots)
      })),
      settled,
      skipped: skipped.map(({ path, why }) => ({ path: fromLibrary(path, roots), why })),
      last: lastTidy(db)
    }
  }

  /** Make the moves of the plan with this id, which has to be the last one handed out. */
  async run(id: number): Promise<TidyResult> {
    const { planned } = this
    if (planned === null || planned.id !== id) {
      throw new Error('This list is out of date. Open Tidy up again.')
    }
    return this.exclusively((signal) => {
      this.planned = null
      return runTidy(planned.moves, this.opts.deps(), this.opts.onProgress, signal)
    })
  }

  undo(): Promise<TidyResult> {
    return this.exclusively((signal) => undoTidy(this.opts.deps(), this.opts.onProgress, signal))
  }

  /** Stop after the song being moved. */
  stop(): void {
    this.running?.abort()
  }

  private async exclusively(
    work: (signal: AbortSignal) => Promise<TidyResult>
  ): Promise<TidyResult> {
    if (this.running !== null) throw new Error('Encore is still moving songs.')
    const busy = this.opts.busy()
    if (busy !== null) throw new Error(busy)
    if (!this.opts.scanner.hold()) {
      throw new Error('Encore is still scanning the library. Try again when it is done.')
    }
    const controller = new AbortController()
    this.running = controller
    try {
      await this.opts.watcher.stop()
      const result = await work(controller.signal)
      const roots = this.roots()
      const failed = result.failed.map((f) => ({ ...f, path: fromLibrary(f.path, roots) }))
      return { ...result, failed }
    } finally {
      this.running = null
      // Unawaited: the scan below picks up whatever changes before it is watching again.
      this.opts.watcher
        .start(this.roots())
        .catch((err: unknown) => console.error('LibraryWatcher restart failed:', err))
      this.opts.scanner.release()
    }
  }
}
