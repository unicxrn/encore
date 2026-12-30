import { get } from 'svelte/store'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultSettings } from '../../../shared/settings-defaults'
import type { Settings } from '../../../shared/schemas'
import {
  THEME_MEMORY_KEY,
  applyTheme,
  exploreLayoutOf,
  followAppearance,
  rememberedTheme,
  themeOf
} from './appearance'
import { browseSearch } from './stores/search'
import { settings, settingsError, settingsLoaded } from './stores/settings'

/**
 * What these can check, and what they cannot.
 *
 * Whether a theme LOOKS right is a claim about tokens.css in a real engine, and nothing in this
 * suite has an engine. What is checked here is the wiring between the settings store and the two
 * things the renderer applies: which attribute is on the root at which moment, and what Explore's
 * store is told and when. Both have a failure that is invisible in a screenshot taken a second
 * after launch: the wrong palette for one frame, and a layout that snaps back when an unrelated
 * setting is saved.
 */

/** A document with a root to put the attribute on, and optionally storage behind it. */
function fakeDoc(stored: Record<string, string> | 'throws' | 'none' = {}): {
  doc: Document
  root: { dataset: Record<string, string> }
  stored: Record<string, string>
} {
  const root = { dataset: {} as Record<string, string> }
  const memory: Record<string, string> = stored === 'throws' || stored === 'none' ? {} : stored
  const localStorage = {
    getItem: (key: string): string | null => {
      if (stored === 'throws') throw new Error('storage is unavailable')
      return memory[key] ?? null
    },
    setItem: (key: string, value: string): void => {
      if (stored === 'throws') throw new Error('storage is unavailable')
      memory[key] = value
    }
  }
  const defaultView = stored === 'none' ? null : { localStorage }
  return {
    doc: { documentElement: root, defaultView } as unknown as Document,
    root,
    stored: memory
  }
}

/** What `initSettings` does on success, in the order it does it. */
function load(record: Partial<Settings> = {}): void {
  settings.set({ ...defaultSettings(), ...record })
  settingsError.set(null)
  settingsLoaded.set(true)
}

let stop: (() => void) | null = null
const follow = (doc: Document): void => {
  stop = followAppearance(doc)
}

afterEach(() => {
  stop?.()
  stop = null
  settings.set(defaultSettings())
  settingsLoaded.set(false)
  settingsError.set(null)
  browseSearch.setMode(defaultSettings().exploreLayout)
})

describe('reading the two fields off a settings record', () => {
  it('answers what the record holds', () => {
    expect(themeOf({ theme: 'light' })).toBe('light')
    expect(exploreLayoutOf({ exploreLayout: 'grid' })).toBe('grid')
  })

  /**
   * The measurement harnesses in scripts/ answer `settingsGet` from a stub written before the
   * fields existed. "undefined" as an attribute matches no block in tokens.css, so it would draw
   * as Violet while the DOM said something else, and `setMode(undefined)` would leave Explore
   * drawing neither layout.
   */
  it('answers the default for a record that predates the field, or holds nonsense in it', () => {
    expect(themeOf({})).toBe('violet')
    expect(themeOf(null)).toBe('violet')
    expect(themeOf({ theme: 'sepia' as Settings['theme'] })).toBe('violet')
    expect(exploreLayoutOf({})).toBe('list')
    expect(exploreLayoutOf(undefined)).toBe('list')
    expect(exploreLayoutOf({ exploreLayout: 'table' as Settings['exploreLayout'] })).toBe('list')
  })
})

describe('the remembered theme', () => {
  it('is whichever of the three was stored', () => {
    expect(rememberedTheme({ getItem: () => 'midnight' })).toBe('midnight')
  })

  it('is nothing when storage holds something else, nothing at all, or throws', () => {
    expect(rememberedTheme({ getItem: () => 'sepia' })).toBeNull()
    expect(rememberedTheme({ getItem: () => null })).toBeNull()
    expect(rememberedTheme(undefined)).toBeNull()
    expect(
      rememberedTheme({
        getItem: () => {
          throw new Error('denied')
        }
      })
    ).toBeNull()
  })
})

describe('the theme on the root', () => {
  it('is written as an attribute, Violet included', () => {
    const { doc, root } = fakeDoc()
    applyTheme('violet', doc)
    expect(root.dataset.theme).toBe('violet')
    applyTheme('light', doc)
    expect(root.dataset.theme).toBe('light')
  })

  /**
   * The first frame. The settings arrive over IPC, so when the app mounts the store still holds
   * its defaults, and the only thing that knows this window was Light yesterday is what was
   * remembered. It has to be on the root when `followAppearance` returns, which is before the
   * mount in main.ts: nothing asynchronous may stand between the two.
   *
   * Mutation: applying the remembered theme inside the subscription leaves the root bare here.
   */
  it('is the remembered one before the settings have loaded, synchronously', () => {
    const { doc, root } = fakeDoc({ [THEME_MEMORY_KEY]: 'light' })
    follow(doc)
    expect(root.dataset.theme).toBe('light')
  })

  /**
   * The flash itself. Until the settings load the store holds `defaultSettings()`, whose theme
   * is Violet, and a subscription that applied whatever the store held would paint Violet over
   * the remembered Light for as long as the IPC takes.
   *
   * Mutation: dropping the `$loaded` gate makes this read 'violet'.
   */
  it('is not overwritten by the defaults the store holds while it waits', () => {
    const { doc, root } = fakeDoc({ [THEME_MEMORY_KEY]: 'light' })
    follow(doc)
    // Any write to the store before the load: App seeds nothing, but nothing forbids it.
    settings.set({ ...defaultSettings(), previewVolume: 10 })
    expect(root.dataset.theme).toBe('light')
  })

  it('is left alone before the load when nothing was remembered', () => {
    const { doc, root } = fakeDoc()
    follow(doc)
    expect(root.dataset.theme).toBeUndefined()
  })

  it('is what the settings say once they have loaded, and is remembered for next time', () => {
    const { doc, root, stored } = fakeDoc({ [THEME_MEMORY_KEY]: 'light' })
    follow(doc)
    load({ theme: 'midnight' })
    expect(root.dataset.theme).toBe('midnight')
    expect(stored[THEME_MEMORY_KEY]).toBe('midnight')
  })

  it('follows the setting when it is changed afterwards', () => {
    const { doc, root, stored } = fakeDoc()
    follow(doc)
    load()
    expect(root.dataset.theme).toBe('violet')

    settings.set({ ...get(settings), theme: 'light' })
    expect(root.dataset.theme).toBe('light')
    expect(stored[THEME_MEMORY_KEY]).toBe('light')
  })

  /**
   * Unreadable settings leave the store on its defaults with `settingsLoaded` true, because the
   * error screen needs the gate released. Applying those defaults would flip a Light window to
   * Violet under the error screen and, worse, remember Violet, so the launch after the file is
   * repaired would open in the wrong palette too.
   *
   * Mutation: dropping `$error === null` from the gate fails both expectations.
   */
  it('keeps the remembered theme, on the root and in storage, when the settings cannot be read', () => {
    const { doc, root, stored } = fakeDoc({ [THEME_MEMORY_KEY]: 'light' })
    follow(doc)
    // What `initSettings` does on failure, in the order it does it.
    settingsError.set(new Error('unreadable'))
    settingsLoaded.set(true)

    expect(root.dataset.theme).toBe('light')
    expect(stored[THEME_MEMORY_KEY]).toBe('light')
  })

  it('still applies the setting when storage throws or is not there at all', () => {
    for (const kind of ['throws', 'none'] as const) {
      const { doc, root } = fakeDoc(kind)
      const off = followAppearance(doc)
      load({ theme: 'light' })
      expect(root.dataset.theme, kind).toBe('light')
      off()
      settingsLoaded.set(false)
    }
  })

  it('stops following when asked to', () => {
    const { doc, root } = fakeDoc()
    follow(doc)
    load({ theme: 'light' })
    stop?.()
    stop = null
    settings.set({ ...get(settings), theme: 'midnight' })
    expect(root.dataset.theme).toBe('light')
  })
})

describe("Explore's layout", () => {
  it('is the setting, once the settings have loaded', () => {
    follow(fakeDoc().doc)
    expect(get(browseSearch.mode)).toBe('list')
    load({ exploreLayout: 'grid' })
    expect(get(browseSearch.mode)).toBe('grid')
  })

  /**
   * "Open Explore as" seeds the view and does not own it. The settings store is written for many
   * reasons that have nothing to do with Explore, and every one of those writes passes through
   * the same subscription: handing the layout over each time would snap the view back whenever
   * the user moved the preview volume.
   *
   * Mutation: calling `setMode` on every emission makes the last expectation read 'list'.
   */
  it('lets a choice made in Explore hold while other settings are written', () => {
    follow(fakeDoc().doc)
    load({ exploreLayout: 'list' })

    browseSearch.setMode('grid')
    settings.set({ ...get(settings), previewVolume: 12 })
    settings.set({ ...get(settings), theme: 'light' })

    expect(get(browseSearch.mode)).toBe('grid')
  })

  it('is handed over again when the setting itself is changed', () => {
    follow(fakeDoc().doc)
    load({ exploreLayout: 'list' })
    browseSearch.setMode('grid')

    // The user picked Grid in the view and then asks Settings for List: the setting was just
    // spoken to, so it wins.
    settings.set({ ...get(settings), exploreLayout: 'grid' })
    settings.set({ ...get(settings), exploreLayout: 'list' })
    expect(get(browseSearch.mode)).toBe('list')
  })

  it('is not touched by settings that could not be read', () => {
    follow(fakeDoc().doc)
    browseSearch.setMode('grid')
    settingsError.set(new Error('unreadable'))
    settingsLoaded.set(true)
    expect(get(browseSearch.mode)).toBe('grid')
  })
})
