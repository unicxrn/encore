import type { Settings } from './schemas'

/**
 * The three appearance choices, as the lists the schema, the Settings view and the renderer's
 * applier all read. Here and not in schemas.ts for the reason the defaults are: the renderer
 * needs the lists at startup and must not pull zod in to get them.
 *
 * The first entry of each is not the default by position. The default is named in
 * SETTINGS_DEFAULTS below, and schemas.test.ts holds every default to being a member of its list.
 */
export const THEMES = ['violet', 'midnight', 'light'] as const
export type Theme = (typeof THEMES)[number]

/**
 * What a window in each theme is filled with before the renderer has drawn into it: that theme's
 * --ground-1, the window step of the ground scale.
 *
 * The renderer cannot do this part. `BrowserWindow`'s `backgroundColor` is what Chromium paints
 * behind the page, and it shows whenever the page has not caught up: for the first instant of a
 * launch and along the growing edge of a window being dragged larger. Left at Violet's
 * near-black, a Light window has a dark edge chasing the pointer on every resize.
 *
 * These are copies of values in tokens.css, which is the thing that file exists to prevent, so
 * tokens.test.ts holds each one to the step it copies. They are here because main cannot read a
 * stylesheet and has to be handed a literal.
 */
export const WINDOW_GROUND: Record<Theme, string> = {
  violet: '#0a0914',
  midnight: '#0a0a0b',
  light: '#faf9fe'
}

export const INTERFACE_SIZES = ['compact', 'default', 'large'] as const
export type InterfaceSize = (typeof INTERFACE_SIZES)[number]

/**
 * What each interface size multiplies the window's zoom factor by.
 *
 * A zoom factor and not a stylesheet value, which is the whole of the decision. The type scale
 * in tokens.css is in px and the spacing in the components is not tokenised at all, so nothing
 * in a stylesheet scales the interface except CSS `zoom`, and CSS `zoom` was measured in this
 * app's engine and does two things wrong. It leaves the viewport alone, so the shell's one media
 * query still fires at 1120 real pixels while everything inside it is a tenth larger, which puts
 * the view column at 407px where the layouts were measured down to 509. And it scales viewport
 * units along with everything else, so the shell's `height: 100vh` becomes 110% of the window
 * and the player bar is pushed off the bottom of it.
 *
 * The zoom factor has neither problem because it changes what a CSS pixel is: the viewport, the
 * media query, the container queries and every length scale together, so the chart panel
 * appears at 1120 CSS pixels of window at every size, which is 1008, 1120 and 1232 real ones.
 * It is also what Ctrl and plus already does in this window.
 *
 * It can only be set from the main process, which is why this table is in `shared`.
 *
 * A tenth each way. Compact at 0.9 puts the 12px floor of the type scale at 10.8 real pixels,
 * and a step further would put it under 10; Large at 1.1 leaves the 960px minimum window 873
 * CSS pixels wide, which is under the breakpoint and so still the two-column shell.
 */
export const INTERFACE_SCALE: Record<InterfaceSize, number> = {
  compact: 0.9,
  default: 1,
  large: 1.1
}

export const EXPLORE_LAYOUTS = ['list', 'grid'] as const
export type ExploreLayout = (typeof EXPLORE_LAYOUTS)[number]

/**
 * Settings defaults as a plain literal, deliberately free of any zod import.
 *
 * The renderer needs exactly this one value to seed its settings store. When it
 * came from `schemas.ts` (as `SettingsSchema.parse({})`) the whole zod runtime
 * and every schema in the app landed in the renderer's startup bundle:
 * measured at 461 kB, and 294 kB once this import was cut. That is 167 kB of JS
 * parsed and compiled on every launch for one object.
 *
 * `SettingsSchema` derives its `.default()`s from here, and schemas.test.ts
 * asserts `SettingsSchema.parse({})` still equals `defaultSettings()`, so there
 * is one source of truth rather than two lists that can drift.
 */
/** The part Discover looks for. The keys Chorus uses. */
export const PLAYED_PARTS = ['guitar', 'bass', 'drums', 'keys'] as const

export const SETTINGS_DEFAULTS = {
  downloadFormat: 'sng',
  downloadConcurrency: 3,
  downloadVideos: false,
  chartFolderName: '{artist} - {name} ({charter})',
  previewVolume: 50,
  /**
   * Whether the welcome tour has been shown. Finishing OR skipping sets it: a tour that came
   * back on every launch until it was walked to the end would be a nag, not an introduction.
   * False here also covers a settings.json from before the field existed, so anyone upgrading
   * sees the tour once.
   */
  tourSeen: false,
  /**
   * The version whose changelog entry has already been put in front of this user, which is what
   * makes the "what's new" panel appear once after an update and not again. Empty means nothing
   * has been recorded yet: a fresh install, or an upgrade from a build that predates this field.
   * `whatsNewOnLaunch` in shared/changelog.ts is what tells those two apart.
   */
  lastSeenVersion: '',
  /**
   * The folder holding Clone Hero's score files, when the user has pointed Encore at one.
   *
   * Empty is the default and means "probe", which is what every user starts on and what clearing
   * the setting returns to (main/play/location.ts). It is stored only after the folder has been
   * checked and found to hold at least one score file, so an empty string is the one and only
   * "no override" value and a stored path is one that was useful when it was chosen.
   */
  scoreFolder: '',
  /**
   * The program the Launch button starts, when the user has pointed Encore at one.
   *
   * Empty is the default and is the honest state for everybody until they answer: unlike the
   * songs folder and the score files, Clone Hero's own executable is wherever its owner put it,
   * so there is nothing to probe and Encore does not guess. It is stored only after
   * `inspectGameExecutable` has said the path is something this platform could actually run, so
   * an empty string is the one and only "not set" value.
   */
  gamePath: '',
  /**
   * The program Launch YARG starts, on the same terms as `gamePath` and checked by the same
   * `inspectGameExecutable` before it is stored. A second field beside the first, not a list of
   * games: every settings.json written before 0.5 already holds `gamePath`, and it has to go on
   * meaning Clone Hero. Empty also covers those files, which have no such key at all.
   */
  yargPath: '',
  /**
   * Which of the three palettes in tokens.css the window is drawn in. Violet is the one the app
   * has always had, so a settings.json from before the field existed opens looking as it did.
   */
  theme: 'violet',
  /** The step of INTERFACE_SCALE the window is zoomed by. */
  interfaceSize: 'default',
  /**
   * How Explore draws its results when it is first opened in a session.
   *
   * List, where this was grid until 0.5 and was not a setting. The grid shows a cover and a
   * title; the list shows the charter, the parts and their difficulties beside every result,
   * which is what choosing between six charts of one song turns on.
   *
   * It seeds the view and does not own it: switching layout in Explore itself holds for the
   * session and is not written back here.
   */
  exploreLayout: 'list',
  playedPart: 'guitar'
} as const

/** A fresh Settings object; `libraryFolders` is a new array on every call. */
export const defaultSettings = (): Settings => ({
  libraryFolders: [],
  waitingArtists: [],
  savedMixes: [],
  ...SETTINGS_DEFAULTS
})
