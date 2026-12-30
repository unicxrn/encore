import { derived, get } from 'svelte/store'
import { GAMES, GAME_NAMES, GAME_PATH_KEY, type GameId } from '../../../../shared/game-launch'
import { errorHeadline } from '../errors'
import { encore } from './bridge'
import { settings } from './settings'

/**
 * Which games Encore can start, for everything that offers to start one.
 *
 * Three places ask: the title bar's launch button, the command palette and Settings. Before
 * YARG there was one game and each of them read `$settings.gamePath` for itself. With two, the
 * rule for "is this game set up" and the call that starts it live here, so a third game is one
 * entry in shared/game-launch.ts and not an edit in three components.
 *
 * Nothing here knows where a game is or whether its path still works. Main checks the stored
 * path on every launch and its refusal is the sentence to show (main/game/launch.ts).
 */

/** One game as a launcher draws it. */
export interface LaunchableGame {
  id: GameId
  /** `Clone Hero`, `YARG`. */
  name: string
  /** What a button or a palette row that starts it says. */
  launchLabel: string
}

/** Every game Encore knows, in the order Settings lists them, chosen or not. */
export const ALL_GAMES: readonly LaunchableGame[] = GAMES.map((id) => ({
  id,
  name: GAME_NAMES[id],
  launchLabel: `Launch ${GAME_NAMES[id]}`
}))

/**
 * The games a settings record holds a program for.
 *
 * Takes `unknown` and checks every step, because it runs inside a store notification and the
 * rule stores/duplicates.ts records applies: an exception escaping one leaves svelte/store's
 * queue poisoned and the whole renderer stops redrawing. `initSettings` already refuses a
 * record that is not an object, so that half is belt and braces.
 *
 * The half that is not: a path counts only when it is a non-empty string. A record from before
 * 0.5, or from a bridge that does not know the field, has no `yargPath` at all, and `undefined`
 * is not the empty string. Comparing against `''` alone would call YARG chosen on every one of
 * those and draw a Launch YARG that main then refuses.
 */
export function gamesChosenIn(record: unknown): LaunchableGame[] {
  if (typeof record !== 'object' || record === null) return []
  const paths = record as Record<string, unknown>
  return ALL_GAMES.filter((game) => {
    const path = paths[GAME_PATH_KEY[game.id]]
    return typeof path === 'string' && path.trim() !== ''
  })
}

/** The games the user has chosen a program for, in the order to offer them. Empty at first. */
export const chosenGames = derived(settings, ($settings) => gamesChosenIn($settings))

/**
 * Whether Encore starts games on this machine at all.
 *
 * Linux and Windows; see `gameLaunchSupported` in main/game/executable.ts for why macOS is out.
 * Read off the bridge because the platform is a value there and not a channel, and it cannot
 * change while the process runs. A function and not a constant so that it is read when asked:
 * this module is imported before a test has put a bridge on `window`.
 */
export function canLaunchGames(): boolean {
  return typeof window === 'undefined' || window.encore?.platform !== 'darwin'
}

/**
 * What became of one press of a launch control.
 *
 * - `started`: the operating system accepted the process. Encore has let go of it.
 * - `unset`: no program is stored for this game, so nothing was asked of main. The caller's
 *   answer is Settings, where one can be chosen.
 * - `refused`: main would not start it, or the spawn failed. `message` is a whole sentence, the
 *   same one Settings shows for that path, and belongs beside the control that was pressed.
 */
export type LaunchOutcome =
  { kind: 'started' } | { kind: 'unset' } | { kind: 'refused'; message: string }

/**
 * Start one game, and say what happened instead of throwing.
 *
 * Never rejects. Every caller wants the same three branches and none of them wants a try block
 * around a button press, so the failure is a value.
 *
 * The path is not passed along and could not be: the channel takes the game and nothing else,
 * and main reads the path from its own settings file. The check for an unset path here is only
 * what saves a round trip and tells "go and choose one" apart from "the one you chose is
 * broken"; main makes the same check again and would refuse.
 */
export async function launchGame(id: GameId): Promise<LaunchOutcome> {
  if (!gamesChosenIn(get(settings)).some((game) => game.id === id)) return { kind: 'unset' }
  try {
    await encore().gameLaunch(id)
    return { kind: 'started' }
  } catch (err) {
    return { kind: 'refused', message: errorHeadline(err) }
  }
}
