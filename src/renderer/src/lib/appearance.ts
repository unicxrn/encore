import { derived } from 'svelte/store'
// `import type` for the reason stores/settings.ts gives: the schemas module must stay out of the
// renderer's startup bundle.
import type { Settings } from '../../../shared/schemas'
import {
  EXPLORE_LAYOUTS,
  SETTINGS_DEFAULTS,
  THEMES,
  type ExploreLayout,
  type Theme
} from '../../../shared/settings-defaults'
import { browseSearch } from './stores/search'
import { settings, settingsError, settingsLoaded } from './stores/settings'

/**
 * Applies the two appearance settings the renderer can apply, and is the only thing that does.
 *
 * The theme is an attribute on the root, which tokens.css keys its two override blocks on.
 * Explore's layout is the mode of the store Explore already reads. Interface size is not here:
 * it is the window's zoom factor, which only the main process can set. `INTERFACE_SCALE` in
 * shared/settings-defaults.ts says why a stylesheet cannot do it.
 *
 * The settings store is the one source of truth for both, and this follows it. Nothing else
 * writes the attribute, and the Settings view writes the setting and never the attribute.
 */

/**
 * Where the last theme that was applied is remembered, for the one moment the store cannot cover.
 *
 * The settings arrive over IPC, so the first frame is drawn before they do, and the store holds
 * its defaults until then. Without this a Light window opens as a Violet one and turns over a
 * few milliseconds later, on every launch. This is that frame's answer and nothing more: it is
 * read once, before the app mounts, and the store replaces it as soon as it has loaded. It is
 * never read after that, so it cannot disagree with the setting for longer than the IPC takes.
 *
 * localStorage, because it is the only storage the renderer can read synchronously. It lives in
 * the same userData directory as settings.json, so the two travel together.
 */
export const THEME_MEMORY_KEY = 'encore.theme'

const isTheme = (value: unknown): value is Theme => THEMES.includes(value as Theme)
const isLayout = (value: unknown): value is ExploreLayout =>
  EXPLORE_LAYOUTS.includes(value as ExploreLayout)

/**
 * The theme a settings record asks for, or the default.
 *
 * Tolerant on purpose. Main parses the record before it is sent, so in the app the field is
 * always one of the three, but the measurement harnesses in scripts/ answer `settingsGet` from a
 * stub written before the field existed, and an attribute of "undefined" on the root would match
 * no block in tokens.css and look like Violet while being a lie in the DOM.
 */
export const themeOf = (record: Partial<Settings> | null | undefined): Theme =>
  isTheme(record?.theme) ? record.theme : SETTINGS_DEFAULTS.theme

/** The Explore layout a settings record asks for, or the default. Tolerant as `themeOf` is. */
export const exploreLayoutOf = (record: Partial<Settings> | null | undefined): ExploreLayout =>
  isLayout(record?.exploreLayout) ? record.exploreLayout : SETTINGS_DEFAULTS.exploreLayout

/** Puts `theme` on the root. Violet is written too: an absent attribute is not a statement. */
export function applyTheme(theme: Theme, doc: Document = document): void {
  doc.documentElement.dataset.theme = theme
}

/**
 * The theme remembered from the last session, or null when there is none worth trusting.
 *
 * Null for anything that is not one of the three, and null when storage throws, which it does
 * when the profile is unwritable: a remembered theme is a courtesy to the first frame, and no
 * failure of it may stop the app from mounting.
 */
export function rememberedTheme(storage: Pick<Storage, 'getItem'> | undefined): Theme | null {
  try {
    const value = storage?.getItem(THEME_MEMORY_KEY)
    return isTheme(value) ? value : null
  } catch {
    return null
  }
}

function rememberTheme(storage: Pick<Storage, 'setItem'> | undefined, theme: Theme): void {
  try {
    storage?.setItem(THEME_MEMORY_KEY, theme)
  } catch {
    // The next launch opens one frame in Violet. Not worth a report.
  }
}

/** Reading `localStorage` itself can throw, not only the calls on it. */
function storageOf(view: Window | null): Storage | undefined {
  try {
    return view?.localStorage
  } catch {
    return undefined
  }
}

/**
 * Starts following the settings store. Call once, before the app mounts.
 *
 * Two halves. The synchronous one puts the remembered theme on the root in the same task that
 * mounts the app, so no frame is drawn with the app in it and the wrong palette under it. The
 * subscription then takes over, and from the moment the settings have loaded the attribute is
 * whatever the store says.
 *
 * Nothing is applied from the store before it has loaded, because until then it holds defaults
 * and applying those is the flash this exists to prevent. Nothing is applied while the settings
 * are unreadable either: the store still holds defaults then, and writing Violet over a
 * remembered Light would make the error screen flip palette and would forget the theme for the
 * launch after the file is repaired.
 *
 * Explore's layout is handed over when the settings first load and again each time the setting
 * itself changes, and at no other time. That is what lets a choice made in Explore hold for the
 * session: every other write to the settings store (a folder added, a volume moved) passes
 * through here too, and none of them may put the view back.
 *
 * Returns the unsubscribe, which the app never calls and the tests do.
 */
export function followAppearance(doc: Document = document): () => void {
  const storage = storageOf(doc.defaultView)
  const remembered = rememberedTheme(storage)
  if (remembered !== null) applyTheme(remembered, doc)

  let layout: ExploreLayout | null = null
  const ready = derived(
    [settings, settingsLoaded, settingsError],
    ([$settings, $loaded, $error]) => ($loaded && $error === null ? $settings : null)
  )
  return ready.subscribe((record) => {
    if (record === null) return
    const theme = themeOf(record)
    applyTheme(theme, doc)
    rememberTheme(storage, theme)

    const wanted = exploreLayoutOf(record)
    if (wanted !== layout) {
      layout = wanted
      browseSearch.setMode(wanted)
    }
  })
}
