/** Sorting song folders into Artist / Song. See main/library/tidy.ts. */

/** One song folder or .sng, and where it would go. Paths are from the library folder down. */
export interface TidyMove {
  from: string
  to: string
}

/** Why a song is left where it is. */
export type TidySkip = 'noTitle' | 'missing' | 'otherDrive' | 'link' | 'nameTaken' | 'tooLong'

export const TIDY_SKIPS: Record<TidySkip, string> = {
  noTitle: 'It has no title, so there is nothing to name its folder after.',
  missing: 'It is not where it was. Scan the library first.',
  otherDrive: 'It is on another drive, reached through a link.',
  link: 'It is a link to a song somewhere else.',
  nameTaken: 'Something else already has the name its folder would get.',
  tooLong: 'The new path would be too long for Clone Hero to open.'
}

export interface TidyPlan {
  /** Handed back to start it, so what runs is what was shown. */
  id: number
  moves: TidyMove[]
  /** Songs already where they belong. */
  settled: number
  skipped: { path: string; why: TidySkip }[]
  /** The last tidy up, while there is still something of it to undo. */
  last: { songs: number; at: number } | null
}

export interface TidyProgress {
  done: number
  total: number
}

export interface TidyResult {
  moved: number
  /** Songs that stayed where they were, each with the reason. */
  failed: { path: string; error: string }[]
  /** True when it was stopped before the end. What had moved by then stays moved. */
  stopped: boolean
  /** The last tidy up as it stands now, as in the plan. */
  last: TidyPlan['last']
}
