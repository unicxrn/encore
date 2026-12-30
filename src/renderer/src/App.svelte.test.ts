import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte'
import { get, readable } from 'svelte/store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultSettings } from '../../shared/settings-defaults'
import { APP_VERSION } from '../../shared/constants'
import { ChartRecordSchema, type Settings } from '../../shared/schemas'
import App from './App.svelte'
import { settings, settingsError, settingsLoaded } from './lib/stores/settings'
import { browseSearch } from './lib/stores/search'
import { globalQuery } from './lib/stores/global-search'
import { emptyAdvanced } from './lib/api/advanced'
import { runtimeError } from './lib/stores/runtime-errors'
import {
  closePreview,
  nowPlaying,
  viewportMounted,
  viewportOwner
} from './lib/stores/preview-controller'
import { finishTour } from './lib/stores/tour'
import { appUpdate } from './lib/stores/app-update'
import { targetCapability, type AppUpdateStatus } from '../../shared/app-update'

/**
 * A version the running build is not already on. Derived rather than written down, because the
 * literal that used to sit here was `0.4.0`, and the release that made the app 0.4.0 turned two
 * update-prompt tests red: an update to the version you are running is not an update, so the
 * prompt correctly refused to draw and the assertions read the what's-new panel instead.
 */
const NEXT_VERSION = ((): string => {
  const [major, minor] = APP_VERSION.split('.')
  return `${major}.${Number(minor) + 1}.0`
})()

/**
 * The Tools view, replaced by something that throws while Svelte renders it.
 *
 * A Svelte 5 component is a function the compiler calls to build its DOM, so a function that
 * throws instead is a component that fails to render, which is exactly the situation
 * `<svelte:boundary>` exists for, reached without shipping a deliberately broken component in
 * `src/`. `remaining` lets a test make the failure transient, which is the only honest way to
 * check that Try again really re-renders rather than merely clearing the message.
 */
const boom = vi.hoisted(() => ({ remaining: Infinity }))

vi.mock('./lib/components/Tools.svelte', () => ({
  default: (): void => {
    if (boom.remaining <= 0) return
    boom.remaining -= 1
    throw new Error('Tools exploded')
  }
}))

/**
 * Explore's own search, which App mounts as soon as anything is typed in the title bar.
 *
 * Mocked at the module the way Browse's tests mock it: `browseSearch` was built with the real
 * `fetch` at import time, so nothing stubbed afterwards reaches it, and an unmocked run here is a
 * test that talks to api.enchor.us.
 */
const searchCharts = vi.fn()
vi.mock('./lib/api/enchor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lib/api/enchor')>()),
  searchCharts: (...args: unknown[]) => searchCharts(...args) as Promise<unknown>
}))

// The latest-charts store fetches from the Enchor API, and Surprise me reads it. Stubbed at
// the store so nothing below reaches the network.
vi.mock('./lib/stores/latest-charts', () => ({
  latestCharts: readable({ charts: [], loading: false, error: null, total: null }),
  loadLatestCharts: (): Promise<void> => Promise.resolve()
}))

/**
 * The settings a returning user has: no folder yet, but the tour already seen and the running
 * version already recorded.
 *
 * `lastSeenVersion` for the same reason as `tourSeen`: leaving it empty on a user who HAS seen the
 * tour is the one combination that means "upgraded from a build before the field existed", and
 * App opens the what's new panel on it. That is correct behaviour and it is tested where it
 * belongs (stores/whats-new.test.ts); here it would be a modal holding every shortcut below.
 */
const seenSettings = (): Settings => ({
  ...defaultSettings(),
  tourSeen: true,
  lastSeenVersion: APP_VERSION
})

function stubEncore(over: Record<string, unknown> = {}): Record<string, ReturnType<typeof vi.fn>> {
  const api = {
    // `tourSeen: true`, not the bare defaults: the bare defaults are a first run, and a first run
    // opens the welcome tour, which is modal and would hold every shortcut the tests below press.
    // The tour's own tests hand in the bare defaults deliberately.
    settingsGet: vi.fn().mockResolvedValue(seenSettings()),
    settingsSet: vi.fn().mockResolvedValue(undefined),
    // Welcome, underneath the tour on a first run, probes for a library on mount.
    libraryDetect: vi.fn().mockResolvedValue([]),
    pickFolder: vi.fn().mockResolvedValue(null),
    downloadList: vi.fn().mockResolvedValue([]),
    onDownloadUpdate: vi.fn(() => () => {}),
    onScanProgress: vi.fn(() => () => {}),
    // The import surface is mounted beside the shortcut sheet for the whole life of the shell, so
    // every App test subscribes to it. Nothing is ever imported here.
    onImportUpdate: vi.fn(() => () => {}),
    importList: vi.fn().mockResolvedValue({ sources: [], busy: false }),
    onAssetProgress: vi.fn(() => () => {}),
    // Subscribed for the life of the app, so that the startup check's result and any download
    // percent are not missed while Settings is closed.
    onAppUpdate: vi.fn(() => () => {}),
    appUpdateStatus: vi.fn().mockResolvedValue({
      currentVersion: '0.1.0',
      target: 'unpackaged',
      canApply: false,
      note: 'This copy runs from source rather than from an installed build, so there is nothing for Encore to replace.',
      state: { kind: 'idle' }
    }),
    catalogQuery: vi.fn().mockResolvedValue([]),
    catalogCount: vi.fn().mockResolvedValue(0),
    // Read once for the launch, for Health's card and for the view: an empty report is the
    // right answer here, since a library with duplicates in it would put paths and buttons on
    // screen for every test below to step around.
    catalogDuplicates: vi.fn().mockResolvedValue({
      identical: [],
      versions: [],
      alternates: [],
      totalCharts: 0,
      unidentifiedCharts: 0
    }),
    sidecarStatus: vi.fn().mockResolvedValue({ installed: false, version: null }),
    windowControl: vi.fn().mockResolvedValue(undefined),
    backupsList: vi.fn().mockResolvedValue({ backups: [], totalBytes: 0 }),
    // Settings asks where Encore is reading Clone Hero's score files as soon as it mounts, so
    // the tab can show the search's own answer before anyone decides to override it.
    scoreFolderReport: vi.fn().mockResolvedValue({
      folder: null,
      exists: false,
      lookedFor: ['scoredata.bin', 'scoresext.bin'],
      found: [],
      quarantined: [],
      usable: false
    }),
    // Settings asks what Encore makes of the stored Clone Hero path as soon as it mounts, the
    // same way it asks about the score folder. Nothing is chosen here, which is the state every
    // user starts in.
    gameExecutable: vi.fn().mockResolvedValue({
      path: '',
      platform: 'linux',
      supported: true,
      kind: 'missing',
      executable: false,
      usable: false
    }),
    pickExecutable: vi.fn().mockResolvedValue(null),
    gameLaunch: vi.fn().mockResolvedValue(undefined),
    chartReveal: vi.fn().mockResolvedValue(undefined),
    // The Stats tab asks the gate first and draws its "nothing recorded" sentence on this,
    // which is the answer for a machine with no Clone Hero on it.
    playStatus: vi.fn().mockResolvedValue({
      available: false,
      reason: 'noFile',
      path: '/home/u/.clonehero/scorestats.json',
      playCount: 0
    }),
    onPlayRecorded: vi.fn(() => () => {}),
    ...over
  }
  vi.stubGlobal('encore', api)
  return api
}

/**
 * Click a sidebar entry by its exact accessible name.
 *
 * Exact, not a regex: the fallback's own "Go to Home" would otherwise match a search for the
 * sidebar's "Home" and the test would be asserting against the wrong button.
 */
async function navigate(name: string): Promise<void> {
  await fireEvent.click(screen.getByRole('button', { name }))
}

/** The chart panel's column, or null while it is not in the document. */
const panel = (): HTMLElement | null => document.querySelector('.rail')

/** The panel, for a test that has already established it is there. */
function rail(): HTMLElement {
  const found = panel()
  if (found === null) throw new Error('no chart panel in the document')
  return found
}

/**
 * A window under the shell's breakpoint, as far as the code under test can tell.
 *
 * jsdom applies no component stylesheet, so App.svelte's media query never runs here and no
 * width a test could set would change anything. What the query DOES is one declaration, and
 * that is reproduced exactly: a stylesheet rule turning the panel's column off. It has to be a
 * rule and cannot be an inline style, because the panel is drawn on demand: before a chart is
 * selected there is no element to style, and the question App asks is put to the element in
 * the same breath it is created. `railOnScreen` reads computed `display`, which is why one
 * rule here stands in for the whole query.
 *
 * Removed after every test by the `afterEach` below, since a rule left in the document would
 * hide the panel from every test that follows.
 */
function narrowWindow(): void {
  const sheet = document.createElement('style')
  sheet.dataset.narrow = ''
  sheet.textContent = '.rail { display: none }'
  document.head.append(sheet)
}

beforeEach(() => {
  boom.remaining = Infinity
  searchCharts.mockResolvedValue({ found: 0, out_of: 0, page: 1, data: [] })
  stubEncore()
  // `settingsLoaded` false leaves Home deliberately empty, which is the quietest starting
  // point: nothing else in the pane can throw while a boundary test is running.
  settings.set(defaultSettings())
  settingsLoaded.set(false)
  // Module state, and a failure left behind by one test would replace the whole window in the
  // next one.
  settingsError.set(null)
  runtimeError.set(null)
  // Main's mirror is module state, so a test that leaves a release on offer would put a modal in
  // front of the next one. Null is what it holds before main has answered anything.
  appUpdate.set(null)
})

afterEach(() => {
  for (const sheet of document.head.querySelectorAll('style[data-narrow]')) sheet.remove()
  settingsError.set(null)
  // Before the unstub: the tour's request flag is module state, and a test that opened the tour
  // and stopped there would leave it open over the next test. Finishing writes through the still
  // stubbed bridge when the tour had not been seen.
  finishTour()
  vi.unstubAllGlobals()
  runtimeError.set(null)
})

describe('App error boundaries', () => {
  it('shows a fallback instead of a blank window when a view throws', async () => {
    render(App)
    await navigate('Health')

    // The alert is the message itself: that is what a screen reader hears, not the stack beneath.
    expect((await screen.findByRole('alert')).textContent?.trim()).toBe('Tools exploded')
  })

  it('keeps the sidebar alive, so a broken view is not a trap', async () => {
    render(App)
    await navigate('Health')
    await screen.findByRole('alert')

    // The whole reason the boundary is around the pane and not the window.
    expect(screen.getByRole('button', { name: 'Home' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Settings' })).toBeTruthy()
  })

  it('clears the fallback when the user navigates away', async () => {
    // A boundary that has failed keeps rendering its fallback until it is reset; without the
    // {#key} in App this navigation would leave the Tools crash on screen.
    render(App)
    await navigate('Health')
    await screen.findByRole('alert')

    await navigate('Settings')

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('Go to Home leaves the broken view without touching the sidebar', async () => {
    render(App)
    await navigate('Health')
    await screen.findByRole('alert')

    await fireEvent.click(screen.getByRole('button', { name: 'Go to Home' }))

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('Try again re-renders the view, and it comes back when the error was transient', async () => {
    boom.remaining = 1
    render(App)
    await navigate('Health')
    await screen.findByRole('alert')

    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('fails again on Try again when the error is deterministic, which is why Go to Home exists', async () => {
    render(App)
    await navigate('Health')
    await screen.findByRole('alert')

    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    expect((await screen.findByRole('alert')).textContent?.trim()).toBe('Tools exploded')
  })

  it('names the broken view in the report, not just the stack', async () => {
    render(App)
    await navigate('Health')
    await screen.findByRole('alert')

    // "Health view", the sidebar's own word for it. The view id "tools" appears nowhere on
    // screen and would not help whoever reads the report.
    expect(screen.getByText(/Encore \d.*Health view/)).toBeTruthy()
  })
})

/**
 * What the window shows when the settings could not be read.
 *
 * Nothing in the app can be drawn honestly then: every view is built on a setting, starting with
 * which folders the library is. So this is a whole-window screen rather than the background
 * strip, and it is deliberately not the welcome with defaults underneath, which would offer to
 * point a scan at a folder to a user whose real library is simply unread.
 */
describe('App when the settings cannot be read', () => {
  it('replaces the window, and says what happened and what was not done', async () => {
    stubEncore({ settingsGet: vi.fn().mockRejectedValue(new Error('settings:get rejected')) })
    render(App)

    expect(await screen.findByText('Encore could not read your settings')).toBeTruthy()
    // The sentence the user can act on: what state the app is in, and what to do next.
    expect(
      screen.getByText(/does not know where your library is.*has not opened or scanned anything/s)
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reload Encore' })).toBeTruthy()
    // Main's own sentence, so a report says which failure this was.
    expect((await screen.findByRole('alert')).textContent?.trim()).toBe('settings:get rejected')
  })

  it('takes the shell with it, because a sidebar leads nowhere useful', async () => {
    stubEncore({ settingsGet: vi.fn().mockRejectedValue(new Error('settings:get rejected')) })
    render(App)
    await screen.findByText('Encore could not read your settings')

    expect(screen.queryByRole('button', { name: 'Explore' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Library' })).toBeNull()
  })

  it('says the same thing when the answer is not settings at all', async () => {
    stubEncore({ settingsGet: vi.fn().mockResolvedValue(undefined) })
    render(App)

    expect(await screen.findByText('Encore could not read your settings')).toBeTruthy()
    // Not "invalid answer" and not the name of a store: this is the sentence a user reads out.
    expect((await screen.findByRole('alert')).textContent).toContain('not in a shape it recognises')
  })

  it('reports the failure once, with nothing left unhandled behind the screen', async () => {
    stubEncore({ settingsGet: vi.fn().mockRejectedValue(new Error('settings:get rejected')) })
    render(App)
    await screen.findByText('Encore could not read your settings')

    // Half of this claim is enforced by vitest rather than by the line below: every test in this
    // describe rejects `settings:get`, and dropping App's own catch turns each one into an
    // Unhandled Rejection that fails the file. In a packaged build that rejection is what
    // `installGlobalErrorHandlers` turns into a BACKGROUND ERROR strip, which would then appear
    // from behind this screen the moment a Try again succeeded. jsdom does not route an
    // unhandled rejection to a window listener, so the strip itself cannot be provoked here.
    expect(screen.queryByText('BACKGROUND ERROR')).toBeNull()
  })

  it('Try again re-reads, and the app comes back when the read succeeds', async () => {
    const settingsGet = vi
      .fn()
      .mockRejectedValueOnce(new Error('settings:get rejected'))
      .mockResolvedValue(seenSettings())
    stubEncore({ settingsGet })
    render(App)
    await screen.findByText('Encore could not read your settings')

    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    await waitFor(() =>
      expect(screen.queryByText('Encore could not read your settings')).toBeNull()
    )
    expect(screen.getByRole('button', { name: 'Explore' })).toBeTruthy()
  })

  it('stays out of the way on a launch that reads them', async () => {
    render(App)
    await waitFor(() => expect(get(settingsLoaded)).toBe(true))

    expect(screen.queryByText('Encore could not read your settings')).toBeNull()
  })
})

describe('App background-error strip', () => {
  it('stays out of the way while nothing has gone wrong', () => {
    render(App)
    expect(screen.queryByText('BACKGROUND ERROR')).toBeNull()
  })

  it('surfaces an unhandled rejection, which no boundary can catch', async () => {
    render(App)

    runtimeError.set({
      context: 'unhandled promise rejection',
      value: new Error('catalog:query rejected')
    })

    expect(await screen.findByText('catalog:query rejected')).toBeTruthy()
  })

  it('can be dismissed', async () => {
    render(App)
    runtimeError.set({ context: 'unhandled error', value: new Error('transient') })
    await screen.findByText('transient')

    await fireEvent.click(screen.getByRole('button', { name: /dismiss background error/i }))

    await waitFor(() => expect(screen.queryByText('transient')).toBeNull())
  })
})

/**
 * Fire a key at the window listener the way the browser would, from a given target.
 *
 * The target matters more than usual here: the typing guard and the play/pause
 * guard both read it, so a helper that always fired at `window` would make every
 * one of those tests pass for the wrong reason.
 */
function press(target: Element | Window, init: Partial<KeyboardEventInit> & { key: string }): void {
  fireEvent.keyDown(target, { code: '', ...init })
}

/** The sidebar entry for a view, so its `aria-current` can be read back. */
function navItem(name: string): HTMLElement {
  return screen.getByRole('button', { name })
}

/** The title bar's one field, which is a combobox over the library, Chorus and the commands. */
function paletteField(): HTMLInputElement {
  return screen.getByRole('combobox', { name: 'Search or run a command' })
}

/**
 * Hand a term to Chorus the way a person does: type it, then choose the Chorus row.
 *
 * The row is clicked rather than reached with Enter because where it sits depends on the view
 * and on what the library answered, and none of these tests is about that order.
 */
async function searchChorus(term: string): Promise<void> {
  await fireEvent.input(paletteField(), { target: { value: term } })
  await fireEvent.click(await screen.findByRole('option', { name: /Search Chorus Encore for/ }))
}

describe('App keyboard shortcuts', () => {
  beforeEach(() => {
    // These tests navigate into Health, which the mock at the top of this file
    // otherwise blows up on purpose.
    boom.remaining = 0
  })

  it('marks the current view, which is how these assertions read the destination', () => {
    render(App)
    expect(navItem('Home').getAttribute('aria-current')).toBe('page')
    expect(navItem('Explore').getAttribute('aria-current')).toBeNull()
  })

  it.each([
    ['Digit1', 'Home'],
    ['Digit2', 'Explore'],
    ['Digit3', 'Library'],
    ['Digit4', 'Setlists'],
    ['Digit5', 'Insights'],
    ['Digit6', 'Health'],
    ['Digit7', 'Asset Studio'],
    ['Digit8', 'Metadata'],
    ['Digit9', 'Settings']
  ])('Ctrl+%s goes to %s', async (code, label) => {
    render(App)
    press(document.body, { key: 'x', code, ctrlKey: true })
    await waitFor(() => expect(navItem(label).getAttribute('aria-current')).toBe('page'))
  })

  // Settings is in the footer and not in the list, and takes the ninth digit all the same. Pinned
  // end to end rather than only in the matcher, because for two releases the sheet told users
  // this view had no key, and "it has one again" is a claim about the app.
  it('reaches Settings on Ctrl+9 from anywhere, and by its footer row', async () => {
    render(App)
    press(document.body, { key: 'x', code: 'Digit8', ctrlKey: true })
    await waitFor(() => expect(navItem('Metadata').getAttribute('aria-current')).toBe('page'))

    press(document.body, { key: 'x', code: 'Digit9', ctrlKey: true })
    await waitFor(() => expect(navItem('Settings').getAttribute('aria-current')).toBe('page'))

    press(document.body, { key: 'x', code: 'Digit1', ctrlKey: true })
    await waitFor(() => expect(navItem('Home').getAttribute('aria-current')).toBe('page'))
    await fireEvent.click(navItem('Settings'))
    await waitFor(() => expect(navItem('Settings').getAttribute('aria-current')).toBe('page'))
  })

  it('opens the command palette on Ctrl+K, with the keyboard in its field', async () => {
    render(App)
    const field = paletteField()
    expect(document.activeElement).not.toBe(field)
    expect(field.getAttribute('aria-expanded')).toBe('false')

    press(document.body, { key: 'k', code: 'KeyK', ctrlKey: true })

    await waitFor(() => expect(document.activeElement).toBe(field))
    expect(field.getAttribute('aria-expanded')).toBe('true')
  })

  it('opens the shortcut sheet on ?', async () => {
    render(App)
    press(document.body, { key: '?', shiftKey: true })
    expect(await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })).toBeTruthy()
  })

  it('closes the shortcut sheet on Escape', async () => {
    render(App)
    press(document.body, { key: '?', shiftKey: true })
    await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })

    press(document.body, { key: 'Escape' })

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('opens the same sheet from the sidebar, because ? is not discoverable', async () => {
    render(App)
    await fireEvent.click(screen.getByRole('button', { name: 'Keyboard shortcuts' }))
    expect(await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })).toBeTruthy()
  })

  it('closes the downloads panel on Escape', async () => {
    render(App)
    await fireEvent.click(navItem('Downloads'))
    expect(navItem('Downloads').getAttribute('aria-expanded')).toBe('true')

    press(document.body, { key: 'Escape' })

    await waitFor(() => expect(navItem('Downloads').getAttribute('aria-expanded')).toBe('false'))
  })

  it('leaves a bare key alone while the user is typing, which is the whole point of the guard', async () => {
    render(App)
    const search = paletteField()

    press(search, { key: '?', shiftKey: true })

    // Nothing to wait for, so a settle is forced before asserting the absence.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('still takes Ctrl+K from inside a field, which is the point of exempting combos', async () => {
    render(App)
    // A field that is not the palette's own, which closes itself on the same key: what is under
    // test is that App's guard lets a combination through from wherever the caret is.
    const other = document.createElement('input')
    document.body.append(other)
    other.focus()

    press(other, { key: 'k', code: 'KeyK', ctrlKey: true })

    await waitFor(() => expect(document.activeElement).toBe(paletteField()))
    other.remove()
  })

  it('stands down entirely while a modal dialog owns the keyboard', async () => {
    // The Health repair confirmation is one of these and handles its own Escape.
    // Faked rather than driven through Tools, because what is under test is App's
    // guard, not that view.
    render(App)
    await fireEvent.click(navItem('Downloads'))
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    document.body.appendChild(dialog)
    try {
      press(document.body, { key: 'x', code: 'Digit2', ctrlKey: true })
      press(document.body, { key: 'Escape' })

      await waitFor(() => expect(navItem('Home').getAttribute('aria-current')).toBe('page'))
      expect(navItem('Downloads').getAttribute('aria-expanded')).toBe('true')
    } finally {
      dialog.remove()
    }
  })
})

/**
 * The welcome tour, as App wires it: when it opens on its own, what closing writes, and how it
 * sits in the dismiss order with the shortcut sheet.
 */
/**
 * The title bar's search box, which is the one that had no idea Explore's advanced filters
 * existed. It set the query, Explore re-ran the search, and `/search/advanced` threw the term
 * away, so the results moved for reasons unrelated to what was typed.
 *
 * The rule it now obeys lives in the store rather than here, which is why this file needs no
 * change to `onSearchInput`: the field's Chorus row writes `globalQuery`, and `setQuery` is where
 * a plain term and the applied filters are reconciled. These tests are that the title bar really
 * does reach it.
 */
describe('App title bar search against advanced filters', () => {
  afterEach(async () => {
    browseSearch.clearAdvanced()
    globalQuery.set('')
    browseSearch.setQuery('')
    // The store debounces 300ms, so the run that reset arms is waited out here rather than
    // landing in the middle of another test.
    await new Promise((r) => setTimeout(r, 400))
  })

  /** Applies one filter the way a chart Detail's tag chip does. */
  function applyCharterFilter(): void {
    const query = emptyAdvanced()
    query.text.charter.value = 'Harmonix'
    browseSearch.setAdvancedDraft(query)
    browseSearch.applyAdvanced()
  }

  it('clears the applied filters, and runs the term that was typed', async () => {
    render(App)
    applyCharterFilter()
    expect(get(browseSearch.advancedCount)).toBe(1)

    await searchChorus('everlong')

    await waitFor(() => expect(get(browseSearch.advancedCount)).toBe(0))
    await waitFor(() =>
      expect((searchCharts.mock.calls.at(-1)?.[0] as { search: string }).search).toBe('everlong')
    )
  })

  it('leaves the panel draft intact, so the filter set is not destroyed', async () => {
    render(App)
    applyCharterFilter()

    await searchChorus('yyz')
    await waitFor(() => expect(get(browseSearch.advancedCount)).toBe(0))

    // The whole safety property: what was applied is gone, what was typed into the panel is not.
    expect(get(browseSearch.advancedDraftCount)).toBe(1)
    expect(get(browseSearch.advancedDraft).text.charter.value).toBe('Harmonix')
    expect(get(browseSearch.advancedDropped)).toBe(1)
  })
})

describe('App welcome tour', () => {
  const TOUR = 'What Encore does'
  const SHEET = 'Keyboard shortcuts'

  beforeEach(() => {
    boom.remaining = 0
  })

  it('opens on first run, over the folder picker rather than instead of it', async () => {
    stubEncore({ settingsGet: vi.fn().mockResolvedValue(defaultSettings()) })
    render(App)

    expect(await screen.findByRole('dialog', { name: TOUR })).toBeTruthy()
    // Welcome is underneath and already probing, so the picker is ready the moment the tour goes.
    expect(await screen.findByRole('button', { name: /choose a folder/i })).toBeTruthy()
  })

  it('skipping lands on the folder picker and is remembered as seen', async () => {
    const api = stubEncore({ settingsGet: vi.fn().mockResolvedValue(defaultSettings()) })
    render(App)
    await screen.findByRole('dialog', { name: TOUR })

    await fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.settingsSet).toHaveBeenCalledWith(expect.objectContaining({ tourSeen: true }))
    expect(screen.getByRole('button', { name: /choose a folder/i })).toBeTruthy()
  })

  it('does not come back on a later launch once seen', async () => {
    render(App)
    await screen.findByRole('button', { name: /choose a folder/i })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('closes on Escape through App, and that counts as seen too', async () => {
    const api = stubEncore({ settingsGet: vi.fn().mockResolvedValue(defaultSettings()) })
    render(App)
    await screen.findByRole('dialog', { name: TOUR })

    press(document.body, { key: 'Escape' })

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.settingsSet).toHaveBeenCalledWith(expect.objectContaining({ tourSeen: true }))
  })

  it('reopens from Settings with a folder set, without the picker and without a second write', async () => {
    const api = stubEncore({
      settingsGet: vi.fn().mockResolvedValue({
        ...seenSettings(),
        libraryFolders: [{ path: '/songs', isDefault: true }]
      })
    })
    render(App)
    await navigate('Settings')

    await fireEvent.click(
      await screen.findByRole('button', { name: 'Show the welcome tour again' })
    )
    expect(await screen.findByRole('dialog', { name: TOUR })).toBeTruthy()
    await fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // Still on Settings; the folder picker never appeared, because a folder is configured.
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /choose a folder|use this folder/i })).toBeNull()
    expect(api.settingsSet).not.toHaveBeenCalled()
  })

  it('reopens from the shortcut sheet, which closes to make room', async () => {
    stubEncore()
    render(App)
    press(document.body, { key: '?', shiftKey: true })
    await screen.findByRole('dialog', { name: SHEET })

    await fireEvent.click(screen.getByRole('button', { name: 'Show the welcome tour' }))

    expect(await screen.findByRole('dialog', { name: TOUR })).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: SHEET })).toBeNull()
  })

  it('lets ? open the sheet over it, and Escape closes the sheet first', async () => {
    // The last screen says ? works any time. It has to be true while that sentence is on screen.
    stubEncore({ settingsGet: vi.fn().mockResolvedValue(defaultSettings()) })
    render(App)
    await screen.findByRole('dialog', { name: TOUR })

    press(document.body, { key: '?', shiftKey: true })
    expect(await screen.findByRole('dialog', { name: SHEET })).toBeTruthy()

    press(document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: SHEET })).toBeNull())
    expect(screen.getByRole('dialog', { name: TOUR })).toBeTruthy()

    press(document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('holds the view shortcuts while it is open, like any other modal', async () => {
    stubEncore({ settingsGet: vi.fn().mockResolvedValue(defaultSettings()) })
    render(App)
    await screen.findByRole('dialog', { name: TOUR })

    press(document.body, { key: 'x', code: 'Digit2', ctrlKey: true })

    await waitFor(() => expect(navItem('Home').getAttribute('aria-current')).toBe('page'))
    expect(navItem('Explore').getAttribute('aria-current')).toBeNull()
  })
})

/**
 * The downloads panel as App wires it: which sidebar row it lights and how, that the bar's
 * toggle and the sidebar's row agree, and that going anywhere else closes it.
 *
 * jsdom applies no CSS, so what the open row LOOKS like (no accent bar, a violet glyph and a
 * chevron) rests on screenshots of the running app. What is pinned here is the class and the
 * state attribute each control carries, which is what the stylesheet keys the visual on.
 */
describe('App downloads panel', () => {
  // The panel's own empty-state sentence: the one string that is on screen only while the panel
  // is, since "DOWNLOADS" is also the bar's toggle and "Close" is also the window control.
  const PANEL = /No downloads yet/
  const barToggle = (): HTMLElement => screen.getByRole('button', { name: 'DOWNLOADS' })
  const panelOpen = (): boolean => screen.queryByText(PANEL) !== null

  /** Settings that render Home rather than Welcome: a folder configured, the tour seen. */
  const homeSettings = (): Settings => ({
    ...seenSettings(),
    libraryFolders: [{ path: '/songs', isDefault: true }]
  })
  const record = ChartRecordSchema.parse({
    path: '/songs/Rush - YYZ',
    name: 'YYZ',
    artist: 'Rush',
    chartType: 'folder',
    folderHash: 'yyz',
    modifiedTime: 0
  })

  beforeEach(() => {
    boom.remaining = 0
  })

  it('lights the panel row as expanded and leaves the page row the only aria-current', async () => {
    render(App)
    await navigate('Health')
    await fireEvent.click(navItem('Downloads'))
    expect(await screen.findByText(PANEL)).toBeTruthy()

    // The page row: unchanged by the panel.
    expect(navItem('Health').getAttribute('aria-current')).toBe('page')
    expect(navItem('Health').classList.contains('active')).toBe(true)
    // The panel row: expanded, and never wearing the page's marker.
    const downloads = navItem('Downloads')
    expect(downloads.getAttribute('aria-expanded')).toBe('true')
    expect(downloads.getAttribute('aria-current')).toBeNull()
    expect(downloads.classList.contains('open')).toBe(true)
    expect(downloads.classList.contains('active')).toBe(false)
  })

  it('keeps the bar toggle and the sidebar row on one state, whichever one was pressed', async () => {
    render(App)
    expect(barToggle().getAttribute('aria-expanded')).toBe('false')
    expect(navItem('Downloads').getAttribute('aria-expanded')).toBe('false')

    await fireEvent.click(navItem('Downloads'))
    await waitFor(() => expect(barToggle().getAttribute('aria-expanded')).toBe('true'))
    expect(barToggle().classList.contains('open')).toBe(true)
    expect(navItem('Downloads').getAttribute('aria-expanded')).toBe('true')
    expect(panelOpen()).toBe(true)

    await fireEvent.click(barToggle())
    await waitFor(() => expect(navItem('Downloads').getAttribute('aria-expanded')).toBe('false'))
    expect(barToggle().getAttribute('aria-expanded')).toBe('false')
    expect(barToggle().classList.contains('open')).toBe(false)
    expect(panelOpen()).toBe(false)
  })

  it('closes when the sidebar navigates', async () => {
    render(App)
    await navigate('Health')
    await fireEvent.click(navItem('Downloads'))
    await screen.findByText(PANEL)

    await navigate('Settings')

    await waitFor(() => expect(panelOpen()).toBe(false))
    expect(navItem('Downloads').getAttribute('aria-expanded')).toBe('false')
    expect(barToggle().getAttribute('aria-expanded')).toBe('false')
    expect(navItem('Settings').getAttribute('aria-current')).toBe('page')
  })

  it('closes on a view shortcut', async () => {
    render(App)
    await fireEvent.click(navItem('Downloads'))
    await screen.findByText(PANEL)

    press(document.body, { key: 'x', code: 'Digit2', ctrlKey: true })

    await waitFor(() => expect(navItem('Explore').getAttribute('aria-current')).toBe('page'))
    await waitFor(() => expect(panelOpen()).toBe(false))
    expect(navItem('Downloads').getAttribute('aria-expanded')).toBe('false')
  })

  it('closes when a Home link navigates', async () => {
    stubEncore({ settingsGet: vi.fn().mockResolvedValue(homeSettings()) })
    render(App)
    // The empty library's own way into Explore, which is a link on Home like any other.
    const explore = await screen.findByRole('button', { name: /^Find charts/ })
    await fireEvent.click(navItem('Downloads'))
    await screen.findByText(PANEL)

    await fireEvent.click(explore)

    await waitFor(() => expect(navItem('Explore').getAttribute('aria-current')).toBe('page'))
    await waitFor(() => expect(panelOpen()).toBe(false))
  })

  /**
   * Open the chart page from Home, which is two steps rather than one.
   *
   * A Home row fills the rail, as an Explore row does, and the route to the page is the rail's
   * own All details beside the chart it is showing. Both tests below are about what the panel
   * does when the PAGE opens, so the rail is on the way rather than the destination.
   */
  const railDetails = (): Promise<HTMLElement> =>
    screen.findByRole('button', { name: 'All details' })

  it('closes when a chart opens', async () => {
    stubEncore({
      settingsGet: vi.fn().mockResolvedValue(homeSettings()),
      catalogQuery: vi.fn().mockResolvedValue([record]),
      catalogCount: vi.fn().mockResolvedValue(1)
    })
    render(App)
    await fireEvent.click(await screen.findByRole('button', { name: /YYZ/ }))
    const details = await railDetails()
    await fireEvent.click(navItem('Downloads'))
    await screen.findByText(PANEL)

    await fireEvent.click(details)

    expect(await screen.findByRole('heading', { name: 'YYZ' })).toBeTruthy()
    await waitFor(() => expect(panelOpen()).toBe(false))
    expect(navItem('Downloads').getAttribute('aria-expanded')).toBe('false')
  })

  it('does not close for a toggle of its own, which is not a navigation', async () => {
    // The closer keys on the view changing. Opening the panel does not change it, and
    // reopening on the same view must not be answered by an immediate close.
    render(App)
    await navigate('Health')
    await fireEvent.click(navItem('Downloads'))
    await screen.findByText(PANEL)
    await fireEvent.click(navItem('Downloads'))
    await waitFor(() => expect(panelOpen()).toBe(false))

    await fireEvent.click(navItem('Downloads'))

    expect(await screen.findByText(PANEL)).toBeTruthy()
    expect(navItem('Health').getAttribute('aria-current')).toBe('page')
  })

  it('still yields to Escape before the chart underneath, so the dismiss order holds', async () => {
    stubEncore({
      settingsGet: vi.fn().mockResolvedValue(homeSettings()),
      catalogQuery: vi.fn().mockResolvedValue([record]),
      catalogCount: vi.fn().mockResolvedValue(1)
    })
    render(App)
    await fireEvent.click(await screen.findByRole('button', { name: /YYZ/ }))
    await fireEvent.click(await railDetails())
    await screen.findByRole('heading', { name: 'YYZ' })
    await fireEvent.click(navItem('Downloads'))
    await screen.findByText(PANEL)

    press(document.body, { key: 'Escape' })

    await waitFor(() => expect(panelOpen()).toBe(false))
    // The chart is still open: Escape took the panel and stopped.
    expect(screen.getByRole('heading', { name: 'YYZ' })).toBeTruthy()

    press(document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'YYZ' })).toBeNull())
  })
})

/**
 * The launch prompt for a newer Encore, as App wires it.
 *
 * Three independent decisions can want this layer when Encore starts: the first-run tour, the
 * what's new panel after an update, and this. What these pin is the order between them, that only
 * one of the three is ever on screen, and that Skip is written nowhere.
 *
 * The status is pushed through the store rather than through the bridge stub, because that is
 * where main's answer lands either way: `initAppUpdate` subscribes the store to `ev:app-update`
 * and App reads nothing else.
 */
describe('App update prompt', () => {
  const PROMPT = 'Update available'
  const NOTES = "What's new"

  /** What main pushes when the startup check has found a release. */
  function available(over: Partial<AppUpdateStatus> = {}): AppUpdateStatus {
    const { canApply, note } = targetCapability(over.target ?? 'appimage')
    return {
      currentVersion: '0.3.0',
      target: 'appimage',
      canApply,
      note,
      state: { kind: 'available', version: NEXT_VERSION },
      ...over
    }
  }

  beforeEach(() => {
    // Nothing in the content pane may throw while a modal test is running.
    boom.remaining = 0
  })

  it('says there is a newer release, and offers to install it', async () => {
    appUpdate.set(available())
    render(App)

    const prompt = await screen.findByRole('dialog', { name: PROMPT })
    expect(prompt.textContent).toContain(`Encore ${NEXT_VERSION} is available`)
    expect(
      screen.getByRole('button', { name: `Download and install Encore ${NEXT_VERSION}` })
    ).toBeTruthy()
  })

  it('offers no install on a copy Encore cannot replace, and says what does', async () => {
    // A snap never reaches this in the shipped app: main short-circuits the check before it can
    // find anything (see AppUpdateService.check). The prompt is still built to be handed one,
    // because the rule it has to keep is about the control, and the control is here.
    appUpdate.set(available({ target: 'snap', ...targetCapability('snap') }))
    render(App)

    const prompt = await screen.findByRole('dialog', { name: PROMPT })
    expect(prompt.textContent).toContain('snap refresh encore')
    expect(screen.queryByRole('button', { name: /Download and install/ })).toBeNull()
  })

  it('says nothing when this build is the latest', async () => {
    appUpdate.set({ ...available(), state: { kind: 'current' } })
    render(App)
    await screen.findByRole('button', { name: /choose a folder/i })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('says nothing when the check failed', async () => {
    // A failed check belongs in the Settings row that offers to try again, not in a modal over a
    // launch nobody asked a question during.
    appUpdate.set({
      ...available(),
      state: {
        kind: 'error',
        message: 'Could not reach GitHub. Check your connection and try again.'
      }
    })
    render(App)
    await screen.findByRole('button', { name: /choose a folder/i })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('skips for this launch, and stays skipped while the launch lasts', async () => {
    appUpdate.set(available())
    render(App)
    await screen.findByRole('dialog', { name: PROMPT })

    await fireEvent.click(
      screen.getByRole('button', { name: 'Skip this update until the next launch' })
    )

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // Main pushing the same answer again, which it does on any state change, must not bring it
    // back: the user answered this launch's question.
    appUpdate.set(available())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('asks again on the next launch, because Skip is written nowhere', async () => {
    // The owner's rule for this prompt: Skip means not now, not never. The flag lives on the App
    // component, so a new launch is a new answer. A store or a setting would outlive it.
    appUpdate.set(available())
    const first = render(App)
    await screen.findByRole('dialog', { name: PROMPT })
    await fireEvent.click(
      screen.getByRole('button', { name: 'Skip this update until the next launch' })
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    first.unmount()
    render(App)

    expect(await screen.findByRole('dialog', { name: PROMPT })).toBeTruthy()
  })

  it('skips on Escape, under the dismiss order rather than beside it', async () => {
    appUpdate.set(available())
    render(App)
    await screen.findByRole('dialog', { name: PROMPT })

    press(document.body, { key: 'Escape' })

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('lets ? open the shortcut sheet over it, and Escape closes the sheet first', async () => {
    appUpdate.set(available())
    render(App)
    await screen.findByRole('dialog', { name: PROMPT })

    press(document.body, { key: '?', shiftKey: true })
    expect(await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })).toBeTruthy()

    press(document.body, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull()
    )
    expect(screen.getByRole('dialog', { name: PROMPT })).toBeTruthy()
  })

  it('starts the download through the Settings flow and shows the user where it went', async () => {
    // Not a second download path: this is the call the Updates row makes, and the user is put in
    // front of that row, where the percent, the failure and the Restart button already are.
    const api = stubEncore({
      settingsGet: vi.fn().mockResolvedValue(seenSettings()),
      appUpdateDownload: vi.fn().mockResolvedValue(available())
    })
    appUpdate.set(available())
    render(App)
    await screen.findByRole('dialog', { name: PROMPT })

    await fireEvent.click(
      screen.getByRole('button', { name: `Download and install Encore ${NEXT_VERSION}` })
    )

    await waitFor(() => expect(api.appUpdateDownload).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: PROMPT })).toBeNull()
  })

  it('opens the notes without spending the skip, and comes back when they close', async () => {
    // Pressing "What's new" is someone deciding, not someone declining. The panel outranks this
    // prompt on the shared layer, so the prompt waits under it rather than stacking with it.
    appUpdate.set(available())
    render(App)
    await screen.findByRole('dialog', { name: PROMPT })

    await fireEvent.click(
      screen.getByRole('button', { name: `What is new in Encore ${NEXT_VERSION}` })
    )

    const notes = await screen.findByRole('dialog', { name: NOTES })
    expect(notes.textContent).toContain(`Encore ${NEXT_VERSION} is available`)
    expect(screen.queryByRole('dialog', { name: PROMPT })).toBeNull()
    // A regression guard on the layer itself rather than on either of the two things that keep
    // it clear: one card, whatever route put something on it.
    expect(screen.getAllByRole('dialog')).toHaveLength(1)

    await fireEvent.click(screen.getByRole('button', { name: 'Done' }))

    expect(await screen.findByRole('dialog', { name: PROMPT })).toBeTruthy()
  })
})

/**
 * What happens when more than one thing wants the launch.
 *
 * The answer App implements: one interruption per launch, decided once, with the update prompt
 * last in the order and yielding the whole launch rather than queueing behind. It asks again next
 * time, which costs one launch; the alternatives cost the user two cards, or a race.
 */
describe('App launch collisions', () => {
  const PROMPT = 'Update available'
  const TOUR = 'What Encore does'
  const NOTES = "What's new"

  function available(): AppUpdateStatus {
    return {
      currentVersion: '0.3.0',
      target: 'appimage',
      ...targetCapability('appimage'),
      state: { kind: 'available', version: NEXT_VERSION }
    }
  }

  beforeEach(() => {
    boom.remaining = 0
  })

  it('leaves a first run to the tour, and does not follow it once the tour is gone', async () => {
    // A fresh install has no business being told about an update. The tour owns this launch; the
    // prompt asks on the next one.
    stubEncore({ settingsGet: vi.fn().mockResolvedValue(defaultSettings()) })
    appUpdate.set(available())
    render(App)

    expect(await screen.findByRole('dialog', { name: TOUR })).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: PROMPT })).toBeNull()

    await fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // The whole point of yielding rather than queueing: dismissing the tour does not hand the
    // user a second card they never asked for.
    expect(screen.queryByRole('dialog', { name: PROMPT })).toBeNull()
  })

  it('leaves the launch after an update to the what is new panel', async () => {
    // The panel opens itself on the first launch after an update. An update prompt behind it
    // would be two cards about releases at once.
    stubEncore({
      settingsGet: vi.fn().mockResolvedValue({
        ...seenSettings(),
        lastSeenVersion: '0.0.1'
      })
    })
    appUpdate.set(available())
    render(App)

    expect(await screen.findByRole('dialog', { name: NOTES })).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: PROMPT })).toBeNull()

    await fireEvent.click(screen.getByRole('button', { name: 'Done' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('takes the launch when nothing else wanted it, however late the check answers', async () => {
    // The ordinary case, and the reason the decision waits for an answer rather than being made
    // at mount: the check is a network round trip and lands well after the settings load.
    render(App)
    await screen.findByRole('button', { name: /choose a folder/i })
    expect(screen.queryByRole('dialog')).toBeNull()

    appUpdate.set(available())

    expect(await screen.findByRole('dialog', { name: PROMPT })).toBeTruthy()
  })
})

/**
 * The launch prompt when the check finished before anyone was listening.
 *
 * Main starts the update check immediately after `createWindow()`, and the renderer has to load,
 * mount and subscribe before the answer is pushed. On a fast connection it loses that race, the
 * push lands with nothing listening, and it is gone: `ev:app-update` is an event, not a value.
 *
 * The tests above push the status into the store by hand, which is a fair way to pin what App
 * does with an offer and is exactly why this went unnoticed. It skips the question of how the
 * offer gets there. Encore shipped with the prompt appearing when Settings was opened, because
 * `refreshAppUpdate` in Settings' `onMount` was the only thing that ever asked main what it had
 * decided. So this one never fires the subscription at all.
 */
describe('App update prompt, when the push was missed', () => {
  const offered = {
    currentVersion: '0.2.9',
    target: 'appimage' as const,
    canApply: true,
    note: 'Encore will fetch the release and apply it when you restart.',
    state: { kind: 'available' as const, version: '0.3.0' }
  }

  it('asks main what it already decided, rather than waiting for an event that has been and gone', async () => {
    stubEncore({
      // The push happened before this subscription existed, so it never arrives.
      onAppUpdate: vi.fn(() => () => {}),
      appUpdateStatus: vi.fn().mockResolvedValue(offered)
    })
    settingsLoaded.set(true)
    render(App)

    expect(await screen.findByRole('dialog', { name: 'Update available' })).toBeTruthy()
  })

  it('lets a push that arrives first stand, rather than resolving an older read on top of it', async () => {
    let emit: ((raw: unknown) => void) | null = null
    stubEncore({
      onAppUpdate: vi.fn((cb: (raw: unknown) => void) => {
        emit = cb
        return () => {}
      }),
      // Main answers with the state as it was when the call was dispatched. A change that lands
      // while it is in flight is newer, and must not be overwritten when this resolves.
      appUpdateStatus: vi.fn(
        () =>
          new Promise((resolve) => {
            setTimeout(() => resolve(offered), 0)
          })
      )
    })
    settingsLoaded.set(true)
    render(App)
    emit?.({ ...offered, state: { kind: 'downloading', percent: 40 } })

    // The download is in progress, so there is no offer to accept and no prompt.
    await new Promise((r) => setTimeout(r, 10))
    expect(screen.queryByRole('dialog', { name: 'Update available' })).toBeNull()
  })
})

/**
 * Explore's destination, wired end to end: the row, the rail and the one route out of it.
 *
 * The parts are pinned in their own files (Browse hands its chart to a callback, the rail offers
 * All details, `railOnScreen` reads a display). What only App can answer is what a user sees: the
 * list still on screen behind a filled rail, and the chart page reached from the rail rather than
 * from the row.
 *
 * jsdom applies no stylesheet, so the media query that hides the rail below 1120px never runs
 * here. The narrow case is reached the way `Rail.svelte.test.ts` reaches it, by setting the
 * column's display directly, because that is exactly what the query does and what the code reads.
 */
describe('App: Explore fills the panel rather than leaving the list', () => {
  const EVERLONG = {
    chartId: 1,
    songId: 42,
    md5: 'a'.repeat(32),
    albumArtMd5: null,
    hasVideoBackground: false,
    name: 'Everlong',
    artist: 'Foo Fighters',
    album: '',
    genre: '',
    year: '1997',
    charter: 'CharterA',
    song_length: 250_000,
    diff_guitar: 4,
    diff_bass: null,
    diff_drums: null,
    diff_keys: null,
    diff_vocals: null
  }

  /** The row's own control, named after the chart and nothing else. */
  const ROW = /^Everlong by Foo Fighters, charted by CharterA$/

  afterEach(async () => {
    globalQuery.set('')
    browseSearch.setQuery('')
    // The store debounces 300ms; waited out here rather than landing mid-test in the next one.
    await new Promise((r) => setTimeout(r, 400))
  })

  /**
   * Explore, showing one row.
   *
   * The term is this block's own and appears in no other test, because `browseSearch` is module
   * state shared across the whole run and answers a question it has already been asked from what
   * it holds. Set on `globalQuery` rather than on the store, since Explore re-applies the global
   * query from an effect on every mount and would otherwise overwrite it.
   */
  async function showExplore(): Promise<void> {
    searchCharts.mockResolvedValue({ found: 1, out_of: 1, page: 1, data: [EVERLONG] })
    stubEncore({ existsByMeta: vi.fn().mockResolvedValue([false]) })
    settingsLoaded.set(true)
    globalQuery.set('everlong in the rail')
    render(App)
    await fireEvent.click(navItem('Explore'))
    await screen.findByRole('button', { name: ROW }, { timeout: 3000 })
  }

  it('opens the panel on the chart and leaves Explore where it was', async () => {
    await showExplore()
    // Nothing selected, so no panel: the list has the whole width and there is no placeholder.
    expect(panel()).toBeNull()

    await fireEvent.click(screen.getByRole('button', { name: ROW }))

    await waitFor(() => expect(rail().textContent).toContain('Everlong'))
    // The list is still the view, with its row still in it. Detail would have replaced both.
    expect(navItem('Explore').getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('button', { name: ROW })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
  })

  it('opens the chart page from the rail, which is the one route to it', async () => {
    await showExplore()
    await fireEvent.click(screen.getByRole('button', { name: ROW }))
    await waitFor(() => expect(rail().textContent).toContain('Everlong'))

    await fireEvent.click(screen.getByRole('button', { name: 'All details' }))

    // The chart page, which carries the four things the rail does not: the full difficulty
    // matrix, the version check, the ABOUT table and the chips that search on a charter.
    expect(await screen.findByRole('button', { name: 'Back' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: ROW })).toBeNull()
  })

  it('comes back to the list, still holding its rows, when the page is left', async () => {
    await showExplore()
    await fireEvent.click(screen.getByRole('button', { name: ROW }))
    await waitFor(() => expect(rail().textContent).toContain('Everlong'))
    await fireEvent.click(screen.getByRole('button', { name: 'All details' }))
    await screen.findByRole('button', { name: 'Back' })

    await fireEvent.click(screen.getByRole('button', { name: 'Back' }))

    expect(await screen.findByRole('button', { name: ROW })).toBeTruthy()
  })

  // Below the shell's breakpoint the panel is not drawn, and a row click that only filled a
  // hidden column would be a click with nothing to show for it. There the chart page is the
  // only place the answer can go.
  it('opens the chart page instead when the window is too narrow for the panel', async () => {
    await showExplore()
    narrowWindow()

    await fireEvent.click(screen.getByRole('button', { name: ROW }))

    expect(await screen.findByRole('button', { name: 'Back' })).toBeTruthy()
  })

  // The chart is selected either way, so the panel is in the document, hidden, and holding it:
  // a window widened after the fact finds the column showing what was picked while it was away.
  it('still selects the chart it opened the page for, so a wider window finds it', async () => {
    await showExplore()
    narrowWindow()

    await fireEvent.click(screen.getByRole('button', { name: ROW }))
    await screen.findByRole('button', { name: 'Back' })

    expect(rail().textContent).toContain('Everlong')
  })
})

/**
 * Home's destination, wired end to end, and it is Explore's.
 *
 * Home is the other view where charts are scanned rather than read: six from Chorus and six from
 * the library, none of them yet the one the user means. So a row hands the rail the chart and
 * leaves the page alone, and the route to the chart page is the rail's own control beside it.
 *
 * jsdom applies no stylesheet, so the media query that hides the panel below 1120px never runs
 * here. The narrow case is reached the way the Explore block above reaches it, through
 * `narrowWindow`, because that is exactly what the query does and what the code reads.
 */
describe('App: Home fills the panel rather than leaving the page', () => {
  const record = ChartRecordSchema.parse({
    path: '/songs/Rush - YYZ',
    name: 'YYZ',
    artist: 'Rush',
    chartType: 'folder',
    folderHash: 'yyz',
    modifiedTime: 0
  })

  /** Home's row button, named for the chart the way every list names one. */
  const ROW = /^YYZ Rush/

  async function showHome(): Promise<void> {
    stubEncore({
      settingsGet: vi.fn().mockResolvedValue({
        ...defaultSettings(),
        tourSeen: true,
        lastSeenVersion: APP_VERSION,
        libraryFolders: [{ path: '/songs', isDefault: true }]
      }),
      catalogQuery: vi.fn().mockResolvedValue([record]),
      catalogCount: vi.fn().mockResolvedValue(1)
    })
    render(App)
    await screen.findByRole('button', { name: ROW })
  }

  it('opens the panel on the chart and leaves Home where it was', async () => {
    await showHome()
    expect(panel()).toBeNull()

    await fireEvent.click(screen.getByRole('button', { name: ROW }))

    await waitFor(() => expect(rail().textContent).toContain('YYZ'))
    // Home is still the view, with its row still in it. Detail would have replaced both.
    expect(navItem('Home').getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('button', { name: ROW })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
  })

  it('opens the chart page from the rail, which is the one route to it', async () => {
    await showHome()
    await fireEvent.click(screen.getByRole('button', { name: ROW }))
    await waitFor(() => expect(rail().textContent).toContain('YYZ'))

    await fireEvent.click(screen.getByRole('button', { name: 'All details' }))

    expect(await screen.findByRole('heading', { name: 'YYZ' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: ROW })).toBeNull()
  })

  // Below the shell's breakpoint there is no panel to fill, and a click that filled a hidden
  // column would be a click with nothing to show for it.
  it('opens the chart page instead when the window is too narrow for the panel', async () => {
    await showHome()
    narrowWindow()

    await fireEvent.click(screen.getByRole('button', { name: ROW }))

    expect(await screen.findByRole('heading', { name: 'YYZ' })).toBeTruthy()
  })

  // The chart is selected either way, so a window widened after the fact finds the column
  // already holding what was picked while it was hidden.
  it('still selects the chart it opened the page for, so a wider window finds it', async () => {
    await showHome()
    narrowWindow()

    await fireEvent.click(screen.getByRole('button', { name: ROW }))
    await screen.findByRole('heading', { name: 'YYZ' })

    expect(rail().textContent).toContain('YYZ')
  })
})

/**
 * The chart panel opens on demand.
 *
 * It was a permanent third column: 374px on every view, a blank placeholder until the first
 * chart of a session, and standing beside Settings and Insights with nothing to say about
 * either. Now it is in the document only while a chart is selected, never on the three views
 * that have no use for it, and it has a close control.
 *
 * jsdom computes no layout, so nothing here can see the view get wider. What these pin is the
 * two things the width hangs on: whether the panel is in the document, and whether the shell
 * carries `with-panel`, which is the class its third grid column is declared on. That the view
 * really does take the width is measured, in scripts/measure-sidebar.mjs.
 */
describe('App: the chart panel opens on demand', () => {
  const record = ChartRecordSchema.parse({
    path: '/songs/Rush - YYZ',
    name: 'YYZ',
    artist: 'Rush',
    chartType: 'folder',
    folderHash: 'yyz',
    modifiedTime: 0
  })
  const ROW = /^YYZ Rush/

  /** Whether the shell is laid out with a third column for the panel. */
  const hasPanelColumn = (): boolean =>
    document.querySelector('.app')?.classList.contains('with-panel') === true

  beforeEach(() => {
    // Health is one of the views walked through below, and the mock at the top of this file
    // otherwise blows it up on purpose.
    boom.remaining = 0
  })

  afterEach(() => {
    closePreview()
    viewportMounted.set(false)
    viewportOwner.set(null)
  })

  async function showHome(): Promise<void> {
    stubEncore({
      settingsGet: vi.fn().mockResolvedValue({
        ...defaultSettings(),
        tourSeen: true,
        lastSeenVersion: APP_VERSION,
        libraryFolders: [{ path: '/songs', isDefault: true }]
      }),
      catalogQuery: vi.fn().mockResolvedValue([record]),
      catalogCount: vi.fn().mockResolvedValue(1),
      chartReadFiles: vi.fn().mockResolvedValue([])
    })
    render(App)
    await screen.findByRole('button', { name: ROW })
  }

  /**
   * A sidebar row by the label it draws, whatever figure it is carrying.
   *
   * This library holds one chart, so the Library row's accessible name is "Library, 1 chart" and
   * asking for it by the bare label misses. The label's own box never carries the figure.
   */
  function sideRow(label: string): HTMLElement {
    const found = [...document.querySelectorAll<HTMLElement>('nav.sidebar .item')].find(
      (item) => item.querySelector('.label')?.textContent?.trim() === label
    )
    if (found === undefined) throw new Error(`no sidebar row labelled ${label}`)
    return found
  }

  /** Go to a view by its sidebar row, and wait until that row is the page. */
  async function go(label: string): Promise<void> {
    await fireEvent.click(sideRow(label))
    await waitFor(() => expect(sideRow(label).getAttribute('aria-current')).toBe('page'))
  }

  /** Home, with YYZ selected and the panel open on it. */
  async function selectYYZ(): Promise<void> {
    await showHome()
    await fireEvent.click(screen.getByRole('button', { name: ROW }))
    await waitFor(() => expect(rail().textContent).toContain('YYZ'))
  }

  it('draws no panel and no column for one while nothing is selected', async () => {
    await showHome()
    expect(panel()).toBeNull()
    expect(hasPanelColumn()).toBe(false)
    // No placeholder either, which is what the column used to hold until the first selection.
    expect(document.body.textContent).not.toContain('Open a chart and it stays here')
  })

  it.each(['Explore', 'Library', 'Setlists', 'Insights', 'Health', 'Metadata', 'Settings'])(
    'draws none on %s either, on a launch that has selected nothing',
    async (label) => {
      await showHome()
      await go(label)
      expect(panel()).toBeNull()
      expect(hasPanelColumn()).toBe(false)
    }
  )

  it('opens on the chart a row selects, and gives the shell its third column', async () => {
    await selectYYZ()
    expect(hasPanelColumn()).toBe(true)
    expect(screen.getByRole('button', { name: 'Close chart panel' })).toBeTruthy()
  })

  it('closes from its own control, and the view has the whole width again', async () => {
    await selectYYZ()

    await fireEvent.click(screen.getByRole('button', { name: 'Close chart panel' }))

    await waitFor(() => expect(panel()).toBeNull())
    expect(hasPanelColumn()).toBe(false)
    // Closing the panel is not leaving the view: Home is still the page and its row is there.
    expect(navItem('Home').getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('button', { name: ROW })).toBeTruthy()
  })

  // Closing clears the selection rather than hiding a panel that is still holding it. The proof
  // is a view that would draw the panel if anything were selected, and does not.
  it('clears the selection on close, so the panel does not come back by navigating', async () => {
    await selectYYZ()
    await fireEvent.click(screen.getByRole('button', { name: 'Close chart panel' }))
    await waitFor(() => expect(panel()).toBeNull())

    await go('Explore')

    expect(panel()).toBeNull()
  })

  it('opens again on the next chart that is selected', async () => {
    await selectYYZ()
    await fireEvent.click(screen.getByRole('button', { name: 'Close chart panel' }))
    await waitFor(() => expect(panel()).toBeNull())

    await fireEvent.click(screen.getByRole('button', { name: ROW }))

    await waitFor(() => expect(rail().textContent).toContain('YYZ'))
    expect(hasPanelColumn()).toBe(true)
  })

  // Settings is a form, Insights is a page of figures and Metadata is an editor with a table of
  // its own. None of them lists charts to pick from, and each wants the width. Asset Studio has
  // an inspector of its own, and the panel beside both left its list 191px wide.
  it.each(['Settings', 'Insights', 'Metadata', 'Asset Studio'])(
    'is never drawn on %s, whatever is selected',
    async (label) => {
      await selectYYZ()

      await go(label)

      expect(panel()).toBeNull()
      expect(hasPanelColumn()).toBe(false)
    }
  )

  // The selection is something the user made, and walking through Settings is not the user
  // unmaking it. The panel is gone while they are there and is back, on the same chart, after.
  it.each(['Settings', 'Insights', 'Metadata', 'Asset Studio'])(
    'keeps the selection through %s, and is back on the same chart on a view that draws it',
    async (label) => {
      await selectYYZ()
      await go(label)
      expect(panel()).toBeNull()

      await go('Home')

      await waitFor(() => expect(rail().textContent).toContain('YYZ'))
      expect(hasPanelColumn()).toBe(true)
    }
  )

  it.each(['Explore', 'Library', 'Setlists', 'Health'])(
    'stays drawn on %s, which is a view that keeps it',
    async (label) => {
      await selectYYZ()

      await go(label)

      expect(rail().textContent).toContain('YYZ')
      expect(hasPanelColumn()).toBe(true)
    }
  )

  // The chart page is one of the places a chart is selected from, and closing the panel beside
  // a page is not leaving the page.
  it('closes beside the chart page and leaves the page open', async () => {
    await selectYYZ()
    await fireEvent.click(screen.getByRole('button', { name: 'All details' }))
    await screen.findByRole('heading', { name: 'YYZ' })

    await fireEvent.click(screen.getByRole('button', { name: 'Close chart panel' }))

    await waitFor(() => expect(panel()).toBeNull())
    expect(screen.getByRole('heading', { name: 'YYZ' })).toBeTruthy()
  })

  /**
   * The hand-back: nothing is left playing behind a panel that has gone.
   *
   * `viewportMounted` is what the player bar reads to decide whether to cede its transport, and
   * `viewportOwner` is the element the preview is drawn into. If either is still set after the
   * panel has left the screen, a chart is playing in a column the user cannot see and the bar
   * under it has given its play button away to that column. There are three ways the panel
   * leaves: it is closed, the view changes to one that does not draw it, and the window narrows.
   * The first two destroy it and the third hides it, so they are two mechanisms and each is
   * driven here through the real app rather than assumed from the other.
   *
   * `openPreview` gets as far as setting its stores and then fails on the player module, which
   * jsdom cannot load. That is after `registerViewport`, which is the claim being given back.
   */
  async function startPreview(): Promise<void> {
    await selectYYZ()
    // Scoped to the panel: Home's own rows carry a Play preview each.
    await fireEvent.click(within(rail()).getByRole('button', { name: 'Play preview' }))
    await waitFor(() => {
      if (!get(viewportMounted)) throw new Error('viewport not claimed')
    })
    expect(get(viewportOwner)).toBe(rail().querySelector('.viewport'))
  }

  const expectHandedBack = (): void => {
    expect(get(viewportMounted)).toBe(false)
    expect(get(viewportOwner)).toBeNull()
    expect(get(nowPlaying)).toBeNull()
  }

  it('gives the preview back when the panel is closed', async () => {
    await startPreview()

    await fireEvent.click(screen.getByRole('button', { name: 'Close chart panel' }))

    await waitFor(() => expect(panel()).toBeNull())
    expectHandedBack()
  })

  it.each(['Settings', 'Insights', 'Metadata'])(
    'gives the preview back when the view changes to %s, which never draws the panel',
    async (label) => {
      await startPreview()

      await go(label)

      expect(panel()).toBeNull()
      expectHandedBack()
    }
  )

  it('gives the preview back on a view shortcut, which is navigation by another door', async () => {
    await startPreview()

    press(document.body, { key: 'x', code: 'Digit9', ctrlKey: true })

    await waitFor(() => expect(panel()).toBeNull())
    expectHandedBack()
  })

  // The resize case, which hides the panel and leaves it mounted. Rail's own test covers the
  // mechanism; this is the same thing through the shell, with the rule the query applies.
  it('gives the preview back when the window narrows past the panel', async () => {
    await startPreview()

    narrowWindow()
    window.dispatchEvent(new Event('resize'))

    expectHandedBack()
    // Hidden, not destroyed: the selection is kept for a window that widens again.
    expect(rail().textContent).toContain('YYZ')
  })

  // The other half of the rule. A navigation that keeps the panel keeps what it is playing, or
  // the guarantee above would have been bought by stopping every preview on every click.
  it('keeps the preview through a navigation that keeps the panel', async () => {
    await startPreview()

    await go('Explore')

    expect(get(viewportMounted)).toBe(true)
    expect(get(viewportOwner)).toBe(rail().querySelector('.viewport'))
  })
})

/**
 * The two buttons the approved design puts in the title bar.
 *
 * jsdom applies no CSS and computes no layout, so nothing here says the bar is still 50px tall or
 * that the buttons fit beside the search field; `scripts/measure-top-bar.mjs` is what answers
 * that, in a real engine, at five widths. What IS pinnable is every branch of what the two do:
 * where they lead when Encore has not been told enough to do the thing, what they ask main for
 * when it has, and that a refusal from main lands on screen rather than in a console the user of
 * a packaged build cannot open.
 */
describe('the title bar buttons', () => {
  const GAME = '/opt/clonehero/Clone Hero'

  const withSettings = (
    over: Partial<Settings>,
    api: Record<string, unknown> = {}
  ): Record<string, ReturnType<typeof vi.fn>> =>
    stubEncore({
      settingsGet: vi.fn().mockResolvedValue({ ...seenSettings(), ...over }),
      ...api
    })

  it('holds both of them, in the order the design puts them', async () => {
    render(App)
    const buttons = screen.getAllByRole('button').map((b) => b.textContent?.trim())
    expect(buttons).toContain('Launch Clone Hero')
    expect(buttons).toContain('My library')
    expect(buttons.indexOf('Launch Clone Hero')).toBeLessThan(buttons.indexOf('My library'))
  })

  it('leads to the setting rather than failing when no Clone Hero is chosen', async () => {
    const api = withSettings({ gamePath: '' })
    render(App)
    await waitFor(() => expect(get(settings).gamePath).toBe(''))

    await fireEvent.click(screen.getByRole('button', { name: 'Launch Clone Hero' }))

    expect(await screen.findByRole('heading', { name: 'Settings', level: 1 })).toBeTruthy()
    // Nothing was asked of main: there is no path to run, and a rejected invoke would be a
    // failure report for a question the user has not been given the chance to answer.
    expect(api.gameLaunch).not.toHaveBeenCalled()
  })

  it('starts the stored game, and asks main for nothing else', async () => {
    const api = withSettings({ gamePath: GAME })
    render(App)
    await waitFor(() => expect(get(settings).gamePath).toBe(GAME))

    await fireEvent.click(screen.getByRole('button', { name: 'Launch Clone Hero' }))

    await waitFor(() => expect(api.gameLaunch).toHaveBeenCalledTimes(1))
    // Which game, and no path. The path main runs is the one main stored, not one the renderer
    // named.
    expect(api.gameLaunch).toHaveBeenCalledWith('cloneHero')
  })

  it('offers YARG beside Clone Hero once it has a program, and starts the one pressed', async () => {
    const api = withSettings({ gamePath: GAME, yargPath: '/opt/yarg/YARG' })
    render(App)
    await waitFor(() => expect(get(settings).yargPath).toBe('/opt/yarg/YARG'))

    await fireEvent.click(await screen.findByRole('button', { name: 'Launch YARG' }))

    await waitFor(() => expect(api.gameLaunch).toHaveBeenCalledTimes(1))
    expect(api.gameLaunch).toHaveBeenCalledWith('yarg')
    // Clone Hero's button is still there, and was not the one that ran.
    expect(screen.getByRole('button', { name: 'Launch Clone Hero' })).toBeTruthy()
  })

  it('draws no Launch YARG while YARG has no program, and no Clone Hero button for YARG alone', async () => {
    withSettings({ gamePath: GAME })
    const { unmount } = render(App)
    await waitFor(() => expect(get(settings).gamePath).toBe(GAME))
    expect(screen.queryByRole('button', { name: 'Launch YARG' })).toBeNull()
    unmount()

    withSettings({ gamePath: '', yargPath: '/opt/yarg/YARG' })
    render(App)
    await screen.findByRole('button', { name: 'Launch YARG' })
    expect(screen.queryByRole('button', { name: 'Launch Clone Hero' })).toBeNull()
  })

  it('puts a refused launch on screen, where the user pressing the button is looking', async () => {
    withSettings(
      { gamePath: GAME },
      { gameLaunch: vi.fn().mockRejectedValue(new Error('There is nothing at /opt/gone.')) }
    )
    render(App)
    await waitFor(() => expect(get(settings).gamePath).toBe(GAME))

    await fireEvent.click(screen.getByRole('button', { name: 'Launch Clone Hero' }))

    const note = await screen.findByRole('alert')
    expect(note.textContent).toContain('There is nothing at /opt/gone.')
  })

  it('lets the note be dismissed, since the app is still working', async () => {
    withSettings({ gamePath: GAME }, { gameLaunch: vi.fn().mockRejectedValue(new Error('nope')) })
    render(App)
    await waitFor(() => expect(get(settings).gamePath).toBe(GAME))
    await fireEvent.click(screen.getByRole('button', { name: 'Launch Clone Hero' }))
    await screen.findByRole('alert')

    await fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  /**
   * The reveal is `chartReveal`, which is the point rather than an implementation detail: main
   * already has one guarded route from a path to the desktop shell, and it refuses anything
   * outside the configured folders. A second channel would be a second place for that guard to
   * be forgotten.
   */
  it('opens the folder downloads land in, through the reveal the rail already uses', async () => {
    const api = withSettings({
      libraryFolders: [
        { path: '/mnt/other', isDefault: false },
        { path: '/mnt/songs', isDefault: true }
      ]
    })
    render(App)
    await waitFor(() => expect(get(settings).libraryFolders).toHaveLength(2))

    await fireEvent.click(screen.getByRole('button', { name: 'My library' }))

    await waitFor(() => expect(api.chartReveal).toHaveBeenCalledWith('/mnt/songs'))
  })

  it('leads to the setting when there is no library folder to open', async () => {
    const api = withSettings({ libraryFolders: [] })
    render(App)

    await fireEvent.click(screen.getByRole('button', { name: 'My library' }))

    expect(await screen.findByRole('heading', { name: 'Settings', level: 1 })).toBeTruthy()
    expect(api.chartReveal).not.toHaveBeenCalled()
  })

  it('reports a refused reveal on the same note', async () => {
    withSettings(
      { libraryFolders: [{ path: '/mnt/songs', isDefault: true }] },
      { chartReveal: vi.fn().mockRejectedValue(new Error('Refusing to open a path outside')) }
    )
    render(App)
    await waitFor(() => expect(get(settings).libraryFolders).toHaveLength(1))

    await fireEvent.click(screen.getByRole('button', { name: 'My library' }))

    expect((await screen.findByRole('alert')).textContent).toContain('Refusing to open a path')
  })

  /**
   * macOS gets no Launch button at all.
   *
   * Encore does not launch the game there (main/game/executable.ts says why), and a control that
   * can never work is worth less than the room it takes in a 50px row. My library is unaffected:
   * revealing a folder is the desktop shell's job on every platform.
   */
  it('draws no Launch button on a platform Encore does not launch the game on', async () => {
    stubEncore({ platform: 'darwin' })
    render(App)

    expect(screen.queryByRole('button', { name: 'Launch Clone Hero' })).toBeNull()
    expect(screen.getByRole('button', { name: 'My library' })).toBeTruthy()
  })
})

/**
 * The one search field, which is the title bar's.
 *
 * Explore used to draw a second box of the same name directly under it, bound to the same store.
 * These pin that there is one, on Explore as on every other view, and that it is still the way a
 * term reaches the list. It does not search Chorus on every letter any more: Chorus allows fifty
 * requests a minute, and a keystroke is not a search. The term is handed over by choosing the
 * field's Chorus row, and taken off again by the chip Explore draws for it.
 */
describe('the one search field', () => {
  const lastTerm = (): string | undefined =>
    (searchCharts.mock.calls.at(-1)?.[0] as { search: string } | undefined)?.search

  afterEach(async () => {
    globalQuery.set('')
    browseSearch.setQuery('')
    await new Promise((r) => setTimeout(r, 400))
  })

  it('is the only one on screen, on Explore as everywhere else', async () => {
    stubEncore({ existsByMeta: vi.fn().mockResolvedValue([]) })
    searchCharts.mockResolvedValue({ found: 0, out_of: 0, page: 1, data: [] })
    settingsLoaded.set(true)
    render(App)
    expect(screen.getAllByRole('combobox', { name: 'Search or run a command' })).toHaveLength(1)

    await fireEvent.click(navItem('Explore'))
    await screen.findByRole('group', { name: 'Filter by instrument' })

    expect(screen.getAllByRole('combobox', { name: 'Search or run a command' })).toHaveLength(1)
    expect(paletteField().closest('header.topbar')).not.toBeNull()
    // And no text box in the view: nothing on Explore takes a term but the title bar.
    expect(
      document.querySelectorAll('main input[type="text"], main input:not([type])')
    ).toHaveLength(0)
  })

  it('searches Chorus for nothing while the term is only being typed', async () => {
    stubEncore({ existsByMeta: vi.fn().mockResolvedValue([]) })
    searchCharts.mockResolvedValue({ found: 0, out_of: 0, page: 1, data: [] })
    settingsLoaded.set(true)
    render(App)

    await fireEvent.input(paletteField(), { target: { value: 'not yet a search' } })
    // Longer than the store's own 300ms debounce, so a search that was going to run has run.
    await new Promise((r) => setTimeout(r, 450))

    expect(
      searchCharts.mock.calls.some(
        (c) => (c[0] as { search: string }).search === 'not yet a search'
      )
    ).toBe(false)
    expect(get(globalQuery)).toBe('')
  })

  it('searches Explore for the term its Chorus row is handed, and shows the term there', async () => {
    stubEncore({ existsByMeta: vi.fn().mockResolvedValue([]) })
    searchCharts.mockResolvedValue({ found: 0, out_of: 0, page: 1, data: [] })
    settingsLoaded.set(true)
    render(App)

    await searchChorus('one search field')

    // Choosing the row is what takes the user to the list the answer is in.
    expect(navItem('Explore').getAttribute('aria-current')).toBe('page')
    await waitFor(() => expect(lastTerm()).toBe('one search field'), { timeout: 2000 })
    // The field empties when its list closes, so the chip is the only place the term is written.
    expect(paletteField().value).toBe('')
    const clear = await screen.findByRole('button', {
      name: 'Clear the search for one search field'
    })

    await fireEvent.click(clear)

    // No term is the whole catalog, which the API calls "*".
    await waitFor(() => expect(lastTerm()).toBe('*'), { timeout: 2000 })
    expect(
      screen.queryByRole('button', { name: 'Clear the search for one search field' })
    ).toBeNull()
  })

  it('leads with the Chorus row on Explore, so Enter there is a search', async () => {
    stubEncore({ existsByMeta: vi.fn().mockResolvedValue([]) })
    searchCharts.mockResolvedValue({ found: 0, out_of: 0, page: 1, data: [] })
    settingsLoaded.set(true)
    render(App)
    await fireEvent.click(navItem('Explore'))
    await screen.findByRole('group', { name: 'Filter by instrument' })

    // "settings" names a command outright. Anywhere else Enter would go to Settings.
    await fireEvent.input(paletteField(), { target: { value: 'settings' } })
    await screen.findByRole('option', { name: /Search Chorus Encore for/ })
    press(paletteField(), { key: 'Enter' })

    await waitFor(() => expect(lastTerm()).toBe('settings'), { timeout: 2000 })
    expect(navItem('Explore').getAttribute('aria-current')).toBe('page')
  })
})

/**
 * Surprise me, which left the sidebar for the title bar and has now left the title bar for the
 * view it fills, and has to do exactly what it did.
 *
 * Last in the file on purpose. `browseSearch` is module state shared by the whole run, and a
 * handed-over result set is the one thing in it that a later test would inherit: it records the
 * wildcard as already answered, which is exactly what stops a remount re-querying and would
 * therefore stop somebody else's `setQuery('')` from running.
 */
describe('Surprise me', () => {
  it('is in Explore, not in the title bar, and draws a random page out of Chorus Encore', async () => {
    stubEncore({ existsByMeta: vi.fn().mockResolvedValue([]) })
    searchCharts.mockResolvedValue({ found: 95_299, out_of: 95_299, page: 1, data: [] })
    settingsLoaded.set(true)
    render(App)
    // Not on Home, which is where a launch starts: the title bar no longer carries it, so it is
    // not one press away from every view any more. That is the price of putting it where the
    // five charts land.
    expect(navItem('Home').getAttribute('aria-current')).toBe('page')
    expect(screen.queryByRole('button', { name: 'Surprise me' })).toBeNull()

    await fireEvent.click(navItem('Explore'))
    const surprise = await screen.findByRole('button', { name: 'Surprise me' })
    // In Explore's own filter row, and in neither piece of chrome it has lived in before.
    expect(surprise.closest('main')).not.toBeNull()
    expect(surprise.closest('header.topbar')).toBeNull()
    expect(surprise.closest('nav')).toBeNull()

    await fireEvent.click(surprise)

    expect(navItem('Explore').getAttribute('aria-current')).toBe('page')
    await waitFor(() =>
      expect(
        searchCharts.mock.calls.some((call) => (call[0] as { perPage?: number }).perPage === 100)
      ).toBe(true)
    )
    // The list says what it is showing, rather than leaving five rows under an empty search box.
    await waitFor(() => expect(get(browseSearch.presented)).not.toBeNull())
  })
})
