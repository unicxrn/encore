import { derived, get, writable } from 'svelte/store'
// A dedicated `import type` (not an inline `type` modifier, which still emits a
// side-effect import) so the schemas module, and with it the whole zod runtime,
// stays out of the renderer's startup bundle.
import type { Settings } from '../../../../shared/schemas'
import { defaultSettings } from '../../../../shared/settings-defaults'
import { encore } from './bridge'

export const settings = writable<Settings>(defaultSettings())

/**
 * False until the first `settingsGet` has come back, true forever after.
 *
 * `settings` starts at `defaultSettings()`, whose `libraryFolders` is `[]`. The store cannot
 * tell "not loaded yet" from "genuinely nothing configured" on its own, and anything keyed off
 * the empty list would fire on every cold start before the real settings arrived.
 */
export const settingsLoaded = writable(false)

/**
 * Set when the user answers the welcome with "Explore charts instead".
 *
 * Session-scoped on purpose, and deliberately **not** a `Settings` field. "Explore instead"
 * answers "right now", not "ever": the next launch of an app that still has no library folder
 * is best opened on onboarding, and a persisted flag would replace that with a Home whose every
 * local row is empty. Within the session it does need to hold, because bouncing the user back
 * into onboarding when they click Home would make the sidebar lie about where it leads. Task 3 is
 * what makes that safe: Home's empty rows now name the folder, the scan, and where both live,
 * so nobody lands on a dead end.
 */
export const welcomeDismissed = writable(false)

/**
 * Whether to show the first-run welcome instead of Home.
 *
 * The condition is "no library folder configured", not "no charts": a user whose library folder
 * is empty, or whose scan found nothing, has already made the choice this view exists to ask
 * for, and sending them back through onboarding on every launch would be worse than the empty
 * state they get instead.
 */
export const needsWelcome = derived(
  [settings, settingsLoaded, welcomeDismissed],
  ([$settings, $loaded, $dismissed]) =>
    $loaded && !$dismissed && $settings.libraryFolders.length === 0
)

/**
 * Whether a library folder is configured: the renderer's one answer to "is there anything to open".
 *
 * The same list `needsWelcome` reads, behind the same load gate, minus the session-only
 * dismissal: "Explore instead" hides the picker but sets no folder, and a door into Installed
 * or Issues would still open on nothing. Read by the welcome tour to decide whether each view
 * screen may open its view.
 */
export const hasLibrary = derived(
  [settings, settingsLoaded],
  ([$settings, $loaded]) => $loaded && $settings.libraryFolders.length > 0
)

/**
 * Why the settings could not be read, and null while they could.
 *
 * Read by App, which draws the error screen over the whole window while it is set. Nothing else
 * in the renderer renders then, which is the point: every view is built on a setting.
 */
export const settingsError = writable<Error | null>(null)

/** The headline the error screen shows when main answered with something that is not settings. */
export const UNREADABLE_SETTINGS =
  'Encore read your settings but they were not in a shape it recognises.'

/**
 * The settings main answered with, or a throw.
 *
 * `tourOpen` reads `$settings.tourSeen` and App subscribes to it from its first render, so that
 * read runs inside a store notification. svelte/store's notification queue is module-global and
 * an exception escaping one leaves it non-empty, so every `set` in the renderer afterwards
 * updates its value and tells nobody: the app keeps running, stops redrawing, and reports
 * nothing while `get` goes on answering correctly. This read happens before the user has touched
 * anything. `needsWelcome` and `hasLibrary` read `$settings.libraryFolders.length` a moment
 * later, behind the load gate and from the welcome tour.
 *
 * Measured with this guard removed and the answer undefined: the queue is left poisoned, and
 * what the user gets is the shell boundary's own screen saying Encore crashed, over a renderer
 * where nothing else can redraw. Reload works and nothing else does.
 *
 * Only the two things those readers touch, for the reason `isReport` in duplicates.ts gives: an
 * object is enough for `.tourSeen`, which cannot throw however absent it is, and the list is what
 * `.length` needs. The rest of the record is read from runes, where a throw costs one component
 * rather than the renderer.
 */
function acceptSettings(value: unknown): Settings {
  if (typeof value !== 'object' || value === null) throw new Error(UNREADABLE_SETTINGS)
  if (!Array.isArray((value as Partial<Settings>).libraryFolders))
    throw new Error(UNREADABLE_SETTINGS)
  return value as Settings
}

/**
 * Read the settings once per launch, or put an error screen up instead.
 *
 * Refused at the door rather than caught after the fact: by the time a `settings.set` of a bad
 * record has thrown, the notification queue is already poisoned and the catch would only file
 * the exception somewhere nobody reads.
 *
 * Deliberately NOT a fall back to defaults. The defaults are a first run, so Encore would draw
 * the welcome at somebody whose library is configured, and the first thing that screen offers is
 * to point a scan at a folder. A scan aimed at the wrong place by settings Encore could not read
 * is worse than a screen saying so.
 *
 * Still rejects, so a caller that awaits it learns what happened; App is not one of those, and
 * swallows it because `settingsError` is the screen it would otherwise report to twice.
 */
export async function initSettings(): Promise<void> {
  try {
    settings.set(acceptSettings(await encore().settingsGet()))
    settingsError.set(null)
  } catch (err) {
    settingsError.set(err instanceof Error ? err : new Error(String(err)))
    throw err
  } finally {
    // Released even on failure, so that a Try again that succeeds lands on a working app rather
    // than on a view gated shut for the rest of the session.
    settingsLoaded.set(true)
  }
}

export async function patchSettings(patch: Partial<Settings>): Promise<void> {
  const next = { ...get(settings), ...patch }
  settings.set(next)
  await encore().settingsSet(next)
}
