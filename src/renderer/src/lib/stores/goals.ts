import { writable, type Writable } from 'svelte/store'
import type { Goal } from '../../../../shared/goals'
import { encore } from './bridge'
import { scanProgress } from './scan'

/** What to aim for next, or null until main has answered. Empty for a player with no scores. */
export const goals: Writable<Goal[] | null> = writable(null)

let asked = 0

/**
 * Read the goals. A failed read leaves what was there: goals are an invitation, and an error
 * message where one would be says nothing the player can act on.
 */
export async function loadGoals(): Promise<void> {
  const mine = ++asked
  try {
    const answer = (await encore().playGoals()) as { goals?: unknown } | null
    if (mine === asked && Array.isArray(answer?.goals)) goals.set(answer.goals as Goal[])
  } catch {
    /* see above */
  }
}

/** Read now, and again after a play or a finished scan, while the caller is mounted. */
export function initGoals(): () => void {
  void loadGoals()
  let stopPlays: () => void = () => {}
  try {
    stopPlays = encore().onPlayRecorded(() => void loadGoals())
  } catch {
    // A bridge without the event still answered the read above.
  }
  let last: string | null | undefined
  const stopScan = scanProgress.subscribe((progress) => {
    const status = progress?.status ?? null
    if (last !== undefined && status === 'done' && last !== 'done') void loadGoals()
    last = status
  })
  return () => {
    stopPlays()
    stopScan()
  }
}

/** Forget the answer. For tests; nothing in the app calls it. */
export function resetGoals(): void {
  asked += 1
  goals.set(null)
}
