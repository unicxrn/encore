import type { ChartRecord } from './schemas'

/**
 * Something to aim for, worked out from the scores of both games.
 *
 * - `almost`: hit nearly every note and never all of them.
 * - `stepUp`: done well on one difficulty, never tried on the next one.
 * - `harder`: never played, and a step above what this player does well.
 * - `again`: played more than once, and not for a while.
 */
export type GoalKind = 'almost' | 'stepUp' | 'harder' | 'again'

export interface Goal {
  kind: GoalKind
  chart: ChartRecord
  /** Best share of the notes hit, in whole percent. Null for a chart with no score yet. */
  percent: number | null
  /** The difficulty `percent` was on. */
  difficulty: string | null
  /** The difficulty to try. Only for `stepUp`. */
  next: string | null
  timesPlayed: number
  /** ISO 8601. Only for `again`. */
  lastPlayedAt: string | null
}

/** A score on Expert guitar, with how busy the chart is. What Discover works its level out from. */
export interface LevelScore {
  percent: number
  notesPerSecond: number
}

export interface PlayGoals {
  goals: Goal[]
  /** Empty unless most recorded plays are on guitar. */
  levelScores: LevelScore[]
}

/** The goal in one short line, under the song's name. */
export function goalLine(goal: Goal, now: number): string {
  switch (goal.kind) {
    case 'almost':
      return `${goal.percent}% on ${goal.difficulty}. Go for the full combo.`
    case 'stepUp':
      return `${goal.percent}% on ${goal.difficulty}. Try it on ${goal.next}.`
    case 'harder':
      return 'Not played yet, and a step up from your usual songs.'
    case 'again': {
      const months = Math.floor((now - Date.parse(goal.lastPlayedAt ?? '')) / (30 * 86_400_000))
      const ago = months >= 2 ? `${months} months` : 'over a month'
      const times = goal.timesPlayed === 2 ? 'twice' : `${goal.timesPlayed} times`
      return `Played ${times}, but not for ${ago}.`
    }
  }
}

export const GOAL_TITLES: Record<GoalKind, string> = {
  almost: 'Almost a full combo',
  stepUp: 'Ready for more',
  harder: 'A step up',
  again: 'Been a while'
}
