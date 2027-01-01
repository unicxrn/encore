import { fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueuedDownload } from '../../../../shared/schemas'
import { APP_VERSION } from '../../../../shared/constants'
import { SHORTCUTS, SHORTCUT_VIEWS, SHORTCUT_VIEW_LABELS, renderKeys } from '../shortcuts'
import { appUpdate } from '../stores/app-update'
import { downloads } from '../stores/downloads'
import { issueTally } from '../stores/issue-tally'
import { scanProgress } from '../stores/scan'
import { setlists } from '../stores/setlists'
import Sidebar from './Sidebar.svelte'
import sidebarSource from './Sidebar.svelte?raw'

/**
 * What these can and cannot check.
 *
 * jsdom applies no stylesheet and computes no layout, so nothing here can see that the list
 * starts under the library label, that eight rows fit a 600px window, or what the lit rows
 * LOOK like. All of that is measured in a real engine by scripts/measure-sidebar.mjs. What is
 * pinnable is what the column holds and in what order, which row carries which class and which
 * state attribute, and what each control says: the class is the hook the stylesheet hangs the
 * visual on, so a row carrying the wrong one is the bug whether or not a test can see the paint.
 */

/** The bridge the sidebar actually uses: the library count, and nothing else. */
function stubBridge(over: Record<string, unknown> = {}): Record<string, ReturnType<typeof vi.fn>> {
  const api = {
    // An empty catalog, which is what leaves the Library row carrying no figure at all.
    catalogCount: vi.fn().mockResolvedValue(0),
    ...over
  }
  vi.stubGlobal('encore', api)
  return api
}

beforeEach(() => {
  stubBridge()
})

afterEach(() => {
  vi.unstubAllGlobals()
  // Every one of these is module state that would otherwise be the next test's starting point.
  downloads.set([])
  issueTally.set(null)
  scanProgress.set(null)
  setlists.set([])
  appUpdate.set(null)
})

function renderSidebar(
  over: Partial<{ view: 'tools' | 'settings' | 'duplicates'; downloadsOpen: boolean }> = {}
): {
  onNavigate: ReturnType<typeof vi.fn>
  onToggleDownloads: ReturnType<typeof vi.fn>
  onShowShortcuts: ReturnType<typeof vi.fn>
  unmount: () => void
} {
  const onNavigate = vi.fn()
  const onToggleDownloads = vi.fn()
  const onShowShortcuts = vi.fn()
  const { unmount } = render(Sidebar, {
    view: 'tools',
    downloadsOpen: false,
    onNavigate,
    onToggleDownloads,
    onShowShortcuts,
    ...over
  })
  return { onNavigate, onToggleDownloads, onShowShortcuts, unmount }
}

const row = (name: string): HTMLElement => screen.getByRole('button', { name })

/** The eight rows of the list, as the column draws them, top to bottom. */
const NAV = [
  'Home',
  'Discover',
  'Explore',
  'Library',
  'Setlists',
  'Insights',
  'Health',
  'Asset Studio',
  'Metadata'
]

/** Every label the column reads top to bottom: the list, then Settings in the footer. */
const drawnLabels = (): string[] =>
  [...document.querySelectorAll('nav.sidebar .item')]
    .filter((button) => button.getAttribute('aria-expanded') === null)
    .map((button) => button.querySelector('.label')?.textContent?.trim() ?? '')

/**
 * What the column holds, in order, and what it stopped holding.
 *
 * The audit behind this: the first 400px of the old column was two game tiles (one disabled),
 * a disabled Import playlist tile, a Surprise me tile, and a source list with two dead entries
 * and a line apologising for them, so the navigation began halfway down and five of its eleven
 * rows fitted a 600px window. Each of those is pinned absent by the thing a user would have
 * read on it, because a deleted block that came back would come back with its words.
 */
describe('Sidebar: what the column holds', () => {
  it('groups the nav under Library and Maintain, in the order the design draws them', () => {
    renderSidebar()
    const groups = [...document.querySelectorAll('.section')].map((section) => ({
      header: section.querySelector('.section-header')?.textContent,
      rows: [...section.querySelectorAll('.item .label')].map((el) => el.textContent?.trim())
    }))
    expect(groups).toEqual([
      {
        header: 'LIBRARY',
        rows: ['Home', 'Discover', 'Explore', 'Library', 'Setlists', 'Insights']
      },
      { header: 'MAINTAIN', rows: ['Health', 'Asset Studio', 'Metadata'] }
    ])
  })

  it('names each group for a screen reader by the header it draws', () => {
    renderSidebar()
    expect(screen.getByRole('group', { name: 'LIBRARY' })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'MAINTAIN' })).toBeTruthy()
  })

  // Nothing between the library label and the first group. The label is the element before the
  // scroller and the first group is the scroller's first child, so a block put back above the
  // list would have to land in one of those two places and would fail here.
  it('starts the navigation directly under the library label', () => {
    renderSidebar()
    // `classList[0]`, because Svelte appends its own scoping class to every element it styles.
    const children = [...(document.querySelector('nav.sidebar')?.children ?? [])].map(
      (el) => el.classList[0]
    )
    expect(children).toEqual(['brand', 'library', 'navwrap', 'foot'])
    expect(document.querySelector('.navwrap')?.firstElementChild?.classList[0]).toBe('section')
  })

  it('says which game the library belongs to, once, as a label and not as a control', () => {
    renderSidebar()
    const label = document.querySelector('.library')
    expect(label?.textContent?.trim()).toBe('Clone Hero')
    // One game, so nothing to choose between: no button, no radio, no menu, nothing focusable.
    // The day YARG is supported this becomes a menu, and this test is what has to change.
    expect(label?.tagName).toBe('DIV')
    expect(label?.querySelector('button, [role], [tabindex]')).toBeNull()
    expect(label?.getAttribute('role')).toBeNull()
    expect(screen.queryByRole('radiogroup')).toBeNull()
    expect(screen.queryByRole('radio')).toBeNull()
  })

  it.each([
    ['the YARG tile', 'YARG'],
    ['the YARG tile saying it is not ready', 'Not yet'],
    ['the Import playlist tile', 'Import playlist'],
    ['the Import playlist tile saying it is not ready', 'Not built yet'],
    ['the source list header', 'SOURCE'],
    ['the Chorus Encore source', 'Chorus Encore'],
    ['the RhythmVerse source', 'RhythmVerse'],
    ['the Both source', 'Both'],
    ['the apology for the dead sources', 'Not connected yet'],
    ['the Surprise me tile, which is in Explore now', 'Surprise me'],
    ['the sidecar line', 'YT-DLP'],
    ['the Duplicates row, which Health opens now', 'Duplicates'],
    ['the old name for Library', 'Installed'],
    ['the old name for Insights', 'Statistics'],
    ['the old name for Health', 'Issues'],
    ['the old name for Metadata', 'Metadata editor'],
    ['the footer link the Settings row replaced', 'Open Settings']
  ])('no longer draws %s', (_what, text) => {
    renderSidebar()
    expect(document.querySelector('nav.sidebar')?.textContent ?? '').not.toContain(text)
  })

  // The sidecar probe was only ever asked for the footer line that is gone. A call left behind
  // would be an IPC round trip on every launch for a string nothing draws.
  it('does not ask about the sidecar it no longer reports on', () => {
    const api = stubBridge({ sidecarStatus: vi.fn().mockResolvedValue({ installed: false }) })
    renderSidebar()
    expect(api.sidecarStatus).not.toHaveBeenCalled()
  })

  it('disables nothing, because nothing in the column is a control that is not ready', () => {
    renderSidebar()
    const dead = [...document.querySelectorAll('nav.sidebar button')].filter(
      (button) => (button as HTMLButtonElement).disabled
    )
    expect(dead).toEqual([])
  })
})

describe('Sidebar: the page row and the panel row', () => {
  it('marks the current view as the page, and nothing else', () => {
    renderSidebar({ view: 'tools' })
    expect(row('Health').getAttribute('aria-current')).toBe('page')
    expect(row('Health').classList.contains('active')).toBe(true)
    for (const other of [...NAV.filter((name) => name !== 'Health'), 'Settings']) {
      expect(row(other).getAttribute('aria-current')).toBeNull()
      expect(row(other).classList.contains('active')).toBe(false)
    }
  })

  it('marks Settings as the page from the footer, the same way a list row is marked', () => {
    renderSidebar({ view: 'settings' })
    expect(row('Settings').getAttribute('aria-current')).toBe('page')
    expect(row('Settings').classList.contains('active')).toBe(true)
    for (const other of NAV) expect(row(other).getAttribute('aria-current')).toBeNull()
  })

  // Duplicates is a view with no row. While it is showing, no row is the page, and Health in
  // particular must not claim to be: the user is one click away from it, not on it.
  it('marks no row at all while Duplicates is the view', () => {
    renderSidebar({ view: 'duplicates' })
    expect(document.querySelectorAll('nav.sidebar [aria-current]').length).toBe(0)
    expect(document.querySelectorAll('nav.sidebar .active').length).toBe(0)
  })

  // The audit's finding: with the panel open on Issues, two rows lit the same way and nothing
  // told a sighted user which was the page. The panel row must never borrow the page's class.
  it('lights the Downloads row as expanded while the panel is open, never as the page', () => {
    renderSidebar({ view: 'tools', downloadsOpen: true })
    const downloadsRow = row('Downloads')
    expect(downloadsRow.getAttribute('aria-expanded')).toBe('true')
    expect(downloadsRow.getAttribute('aria-current')).toBeNull()
    expect(downloadsRow.classList.contains('open')).toBe(true)
    expect(downloadsRow.classList.contains('active')).toBe(false)
    // The page row is untouched by the panel.
    expect(row('Health').getAttribute('aria-current')).toBe('page')
    expect(row('Health').classList.contains('active')).toBe(true)
    expect(row('Health').classList.contains('open')).toBe(false)
  })

  it('drops the expanded state with the panel', () => {
    renderSidebar({ view: 'settings', downloadsOpen: false })
    const downloadsRow = row('Downloads')
    expect(downloadsRow.getAttribute('aria-expanded')).toBe('false')
    expect(downloadsRow.classList.contains('open')).toBe(false)
    expect(downloadsRow.classList.contains('active')).toBe(false)
  })

  it('never puts `open` on a view row, whatever the panel is doing', () => {
    renderSidebar({ view: 'tools', downloadsOpen: true })
    for (const name of [...NAV, 'Settings']) {
      expect(row(name).classList.contains('open')).toBe(false)
      expect(row(name).getAttribute('aria-expanded')).toBeNull()
    }
  })

  it('routes a view row to onNavigate and the Downloads row to onToggleDownloads', async () => {
    const { onNavigate, onToggleDownloads } = renderSidebar()
    await fireEvent.click(row('Settings'))
    expect(onNavigate).toHaveBeenCalledWith('settings')
    expect(onToggleDownloads).not.toHaveBeenCalled()

    await fireEvent.click(row('Downloads'))
    expect(onToggleDownloads).toHaveBeenCalledTimes(1)
    expect(onNavigate).toHaveBeenCalledTimes(1)
  })

  // The three renamed rows kept their view ids, which is the whole of what "label only" means.
  // A rename that had also moved an id would send the row to a view App does not have.
  it.each([
    ['Library', 'library'],
    ['Insights', 'stats'],
    ['Health', 'tools'],
    ['Metadata', 'metadata']
  ])('sends the %s row to the view it always went to', async (label, view) => {
    const { onNavigate } = renderSidebar()
    await fireEvent.click(row(label))
    expect(onNavigate).toHaveBeenCalledWith(view)
  })
})

/**
 * `Mod+1…9` is the sidebar read top to bottom, and nothing else says so.
 *
 * `SHORTCUT_VIEWS` is a list in shortcuts.ts and the nav is a list in this component, and the
 * digits only mean what the sheet says they mean while the two are in the same order. A row
 * inserted higher up moves every digit below it, and the only symptom would be a help sheet
 * quietly describing the wrong keys.
 */
describe('Sidebar order and the view shortcuts', () => {
  it('lists the destinations in the order the digits follow', () => {
    renderSidebar()
    // The Downloads row opens a panel rather than going anywhere: it carries aria-expanded and
    // no view, so it takes no digit and `drawnLabels` leaves it out. Read in document order,
    // which is the order a user reads the column in: the two groups, then the footer.
    expect(drawnLabels()).toEqual(SHORTCUT_VIEWS.map((view) => SHORTCUT_VIEW_LABELS[view]))
    expect(drawnLabels()).toEqual([...NAV, 'Settings'])
  })

  // Written out rather than derived, because a derived table agrees with itself. Nine
  // digits, each one the row's position counted from the top, and a comma for the tenth row.
  it.each([
    ['go:home', 'Go to Home', '1'],
    ['go:discover', 'Go to Discover', '2'],
    ['go:browse', 'Go to Explore', '3'],
    ['go:library', 'Go to Library', '4'],
    ['go:setlists', 'Go to Setlists', '5'],
    ['go:stats', 'Go to Insights', '6'],
    ['go:tools', 'Go to Health', '7'],
    ['go:assets', 'Go to Asset Studio', '8'],
    ['go:metadata', 'Go to Metadata', '9'],
    ['go:settings', 'Go to Settings', ',']
  ])('gives %s the key its row earns', (id, what, digit) => {
    const spec = SHORTCUTS.find((s) => s.id === id)
    expect(spec?.what).toBe(what)
    expect(renderKeys(spec?.keys ?? '', 'Linux x86_64')).toEqual(['Ctrl', digit])
  })

  // Duplicates stopped being a row and is reached from Health. A view
  // with no row has no place in a list that is the rows.
  it('gives Duplicates no shortcut, because it has no row to count from', () => {
    expect(SHORTCUTS.find((s) => s.id === ('go:duplicates' as string))).toBeUndefined()
    expect(drawnLabels()).not.toContain('Duplicates')
  })

  it('opens the shortcut sheet from the key cap beside Settings, because ? is not discoverable', async () => {
    const { onShowShortcuts, onNavigate } = renderSidebar()
    const cap = screen.getByRole('button', { name: 'Keyboard shortcuts' })
    // The key itself is in the tooltip: `title` is only a fallback for the accessible name, so
    // it adds the hint without renaming the button.
    expect(cap.getAttribute('title')).toContain('?')

    await fireEvent.click(cap)

    expect(onShowShortcuts).toHaveBeenCalledTimes(1)
    expect(onNavigate).not.toHaveBeenCalled()
  })
})

/**
 * Encore's own update state, which the footer card used to show and the Settings row carries now.
 *
 * Seven states. Three are Encore holding a release for the user (offered, coming down, waiting
 * to be installed), and those are drawn, lit, directly above the Settings row. The other four
 * have nothing to press and are not drawn: the two lines of capitals the card spent on them on
 * every launch are gone. They are still said, in the row's tooltip and in a polite status
 * region that is always in the document, so a state changing is announced whether or not
 * anything is drawn.
 *
 * `appUpdate` is cast from the bridge rather than parsed, so a payload whose state is not one of
 * the seven the union names is reachable. The line has to say something either way.
 *
 * jsdom applies no stylesheet, so what the lit strip LOOKS like rests on the offscreen capture.
 * Whether it is in the document is the hook, and a strip drawn in the wrong state is the bug.
 */
describe('Sidebar: the update state on the Settings row', () => {
  const withState = (state: unknown): void =>
    appUpdate.set({
      currentVersion: '0.3.1',
      target: 'appimage',
      canApply: true,
      note: 'note',
      state
    } as never)

  const strip = (): HTMLElement | null => document.querySelector('.update')
  const region = (): HTMLElement => screen.getByRole('status')
  /** One line of text, whichever of the two forms the region is holding. */
  const said = (): string => (region().textContent ?? '').replace(/\s+/g, ' ').trim()

  /** Every state, the sentence it has always meant, and whether it is worth lighting up. */
  const STATES: readonly [what: string, state: unknown, line: string, lit: boolean][] = [
    ['idle', { kind: 'idle' }, 'Updates not checked', false],
    ['checking', { kind: 'checking' }, 'Checking for updates', false],
    ['current', { kind: 'current' }, 'Up to date', false],
    ['available', { kind: 'available', version: '0.5.0' }, 'Update 0.5.0 available', true],
    [
      'downloading with a percent',
      { kind: 'downloading', version: '0.5.0', percent: 42 },
      'Downloading update 42%',
      true
    ],
    [
      'downloading before the first percent',
      { kind: 'downloading', version: '0.5.0', percent: null },
      'Downloading update',
      true
    ],
    ['ready', { kind: 'ready', version: '0.5.0' }, 'Update 0.5.0 ready', true],
    ['error', { kind: 'error', message: 'offline' }, 'Update check failed', false],
    // The cast payload the union does not cover: a bare string where it has an object, which is
    // exactly what the measurement script's fake bridge once answered.
    ['a state the union does not name', 'idle', 'Update state unknown', false]
  ]

  it.each(STATES)('says the %s state in the Settings row tooltip', (_what, state, line) => {
    withState(state)
    renderSidebar()
    expect(row('Settings').getAttribute('title')).toBe(`Encore ${APP_VERSION}. ${line}`)
  })

  it.each(STATES.filter(([, , , lit]) => lit))(
    'lights a strip above Settings for the %s state',
    (_what, state) => {
      withState(state)
      renderSidebar()
      expect(strip()).not.toBeNull()
      // Directly above the Settings row: the region is the footer child before it.
      expect(region().nextElementSibling?.classList[0]).toBe('settings-row')
      expect(region().contains(strip())).toBe(true)
    }
  )

  it.each(STATES.filter(([, , , lit]) => !lit))(
    'draws nothing for the %s state, and still says it to a screen reader',
    (_what, state, line) => {
      withState(state)
      renderSidebar()
      expect(strip()).toBeNull()
      expect(said()).toBe(line)
    }
  )

  // The strip cuts the sentence in two so the version can sit in the mono face at the far edge.
  // Both halves are in the region, so what is announced is still the whole of it.
  it('names the version a release offers, and the percent of one coming down', () => {
    withState({ kind: 'available', version: '0.5.0' })
    const first = renderSidebar()
    expect(strip()?.querySelector('.update-label')?.textContent).toBe('Update available')
    expect(strip()?.querySelector('.update-figure')?.textContent).toBe('0.5.0')
    expect(said()).toBe('Update available 0.5.0')
    first.unmount()

    withState({ kind: 'downloading', version: '0.5.0', percent: 42 })
    const second = renderSidebar()
    expect(strip()?.querySelector('.update-label')?.textContent).toBe('Downloading update')
    expect(strip()?.querySelector('.update-figure')?.textContent).toBe('42%')
    second.unmount()

    // No percent yet is no figure, not "null%" and not "0%".
    withState({ kind: 'downloading', version: '0.5.0', percent: null })
    const third = renderSidebar()
    expect(strip()?.querySelector('.update-figure')).toBeNull()
    third.unmount()

    withState({ kind: 'ready', version: '0.5.0' })
    renderSidebar()
    expect(strip()?.querySelector('.update-label')?.textContent).toBe('Update ready')
    expect(strip()?.querySelector('.update-figure')?.textContent).toBe('0.5.0')
  })

  it('says nothing has answered yet before the first state arrives, and lights nothing', () => {
    renderSidebar()
    expect(strip()).toBeNull()
    expect(said()).toBe('Update …')
  })

  // Settings is where the Updates row is: the percent, the failure and the Restart button. The
  // strip is the pointer at that row and not a second copy of it.
  it('takes the user to Settings when the lit strip is pressed', async () => {
    withState({ kind: 'ready', version: '0.5.0' })
    const { onNavigate } = renderSidebar()

    await fireEvent.click(screen.getByRole('button', { name: /Update ready/ }))

    expect(onNavigate).toHaveBeenCalledWith('settings')
  })

  it('lights up when a quiet state turns into one holding a release, without a remount', async () => {
    withState({ kind: 'checking' })
    renderSidebar()
    expect(strip()).toBeNull()

    withState({ kind: 'ready', version: '0.5.0' })

    await waitFor(() => expect(strip()).not.toBeNull())
    // The same region throughout, which is what lets the change be announced.
    expect(region().contains(strip())).toBe(true)
  })

  // The version is on the row and out of its name. Read as part of the name it would rename
  // the row to "Settings 0.5.0", and every caller that asks for Settings would stop finding it.
  it('draws the app version beside Settings without renaming the row', () => {
    renderSidebar()
    const version = row('Settings').querySelector('.count')
    expect(version?.textContent).toBe(APP_VERSION)
    expect(version?.getAttribute('aria-hidden')).toBe('true')
    expect(row('Settings').getAttribute('title')).toContain(`Encore ${APP_VERSION}`)
  })
})

/**
 * The figures beside the nav items, and the one rule they all share.
 *
 * **Nothing here ever draws a zero.** Each of these numbers has a state where zero and "not
 * checked" are the same reading: an unscanned catalog counts no charts, a launch where nobody
 * opened Health has no report. A figure that could mean either is a figure the sidebar has no
 * business drawing, so the row draws none and claims nothing.
 *
 * jsdom applies no stylesheet and computes no layout, so nothing here says what happens when a
 * five-digit figure meets the longest label in a 212px column. That is measured, in
 * scripts/measure-sidebar.mjs, and the classes these tests pin are the hooks those rules hang on.
 */
const figure = (label: string): string | null =>
  screen.getByRole('button', { name: new RegExp(`^${label}`) }).querySelector('.count')
    ?.textContent ?? null

const queued = (
  md5: string,
  status: QueuedDownload['status'],
  percent: number | null = null
): QueuedDownload => ({
  md5,
  url: `https://example.invalid/${md5}`,
  folderName: md5,
  status,
  percent,
  message: null,
  finalPath: null
})

describe('Sidebar: the figures on the nav items', () => {
  it('draws the size of the library beside Library, grouped and read out in words', async () => {
    stubBridge({ catalogCount: vi.fn().mockResolvedValue(1204) })
    renderSidebar()

    await waitFor(() => expect(figure('Library')).toBe('1,204'))
    // The name carries the unit. "Library 1,204" alone is a number with nothing attached to it,
    // which is what a screen reader would otherwise read out.
    expect(screen.getByRole('button', { name: 'Library, 1,204 charts' })).toBeTruthy()
  })

  it('says chart rather than charts for a library of one', async () => {
    stubBridge({ catalogCount: vi.fn().mockResolvedValue(1) })
    renderSidebar()

    await waitFor(() => expect(figure('Library')).toBe('1'))
    expect(screen.getByRole('button', { name: 'Library, 1 chart' })).toBeTruthy()
  })

  it('asks for the count the way Home asks for it, once, over the whole catalog', async () => {
    const api = stubBridge({ catalogCount: vi.fn().mockResolvedValue(9) })
    renderSidebar()

    await waitFor(() => expect(api.catalogCount).toHaveBeenCalledTimes(1))
    expect(api.catalogCount).toHaveBeenCalledWith({})
  })

  it('asks again when a scan stops, because the catalog has moved under the number', async () => {
    const api = stubBridge({ catalogCount: vi.fn().mockResolvedValue(9) })
    renderSidebar()
    await waitFor(() => expect(api.catalogCount).toHaveBeenCalledTimes(1))

    scanProgress.set({
      jobId: 'scan-1',
      kind: 'scan',
      phase: 'scanning',
      percent: 100,
      message: null,
      status: 'done'
    })

    await waitFor(() => expect(api.catalogCount).toHaveBeenCalledTimes(2))
  })

  it('draws no figure at all when the count fails, rather than an empty library', async () => {
    const api = stubBridge({ catalogCount: vi.fn().mockRejectedValue(new Error('no ipc')) })
    renderSidebar()

    await waitFor(() => expect(api.catalogCount).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('button', { name: 'Library' })).toBeTruthy()
    expect(figure('Library')).toBeNull()
  })

  // An empty catalog and an unscanned one count the same, so neither is drawn.
  it('draws no figure beside Library while the catalog counts nothing', async () => {
    const api = stubBridge({ catalogCount: vi.fn().mockResolvedValue(0) })
    renderSidebar()

    await waitFor(() => expect(api.catalogCount).toHaveBeenCalledTimes(1))
    expect(figure('Library')).toBeNull()
  })

  // The row's figure is how many SETLISTS there are, not how many charts they hold between them:
  // the row names the destination, and a user with four setlists is told nothing by "300".
  it('counts the setlists beside Setlists, not the charts in them', () => {
    const entry = { name: 'Everlong', artist: '', charter: '', addedAt: 'now' }
    setlists.set([
      {
        id: 'a',
        name: 'Friday night',
        createdAt: 'now',
        entries: [entry, { ...entry, name: 'B' }]
      },
      { id: 'b', name: 'Encores', createdAt: 'now', entries: [] }
    ])
    renderSidebar()

    expect(figure('Setlists')).toBe('2')
    expect(screen.getByRole('button', { name: 'Setlists, 2 setlists' })).toBeTruthy()
  })

  it('says setlist rather than setlists when there is one of them', () => {
    setlists.set([{ id: 'a', name: 'Friday night', createdAt: 'now', entries: [] }])
    renderSidebar()

    expect(screen.getByRole('button', { name: 'Setlists, 1 setlist' })).toBeTruthy()
  })

  // The rule every one of these counts follows: a zero is at least as likely to mean nothing has
  // looked as it is to mean there is none, so nothing is drawn.
  it('draws no figure beside Setlists until there is one', () => {
    renderSidebar()

    expect(figure('Setlists')).toBeNull()
    expect(screen.getByRole('button', { name: 'Setlists' })).toBeTruthy()
  })

  /**
   * The count that cannot be asked for, and it is the one the Issues row carried.
   *
   * Main's issue report is a cache that is null until a scan completes in this launch, so on a
   * launch where nobody opens Health there is nothing to draw and nothing is drawn. A pill
   * reading 0 over a library full of broken charts is the failure this shape exists to prevent.
   */
  it('draws nothing beside Health until something in this launch has scanned', () => {
    renderSidebar()

    expect(figure('Health')).toBeNull()
    expect(screen.getByRole('button', { name: 'Health' })).toBeTruthy()
  })

  it('draws the broken charts beside Health as a warning once a scan has published them', () => {
    issueTally.set({ brokenCharts: 33 })
    renderSidebar()

    expect(figure('Health')).toBe('33')
    expect(screen.getByRole('button', { name: 'Health, 33 charts are broken' })).toBeTruthy()
    // The one figure that is a report of something wrong, and the only one drawn as a warning.
    // What `pill` looks like is a stylesheet jsdom never reads; this pins the hook.
    const pill = screen.getByRole('button', { name: /^Health/ }).querySelector('.count')
    expect(pill?.classList.contains('pill')).toBe(true)
  })

  it('says chart rather than charts when one is broken', () => {
    issueTally.set({ brokenCharts: 1 })
    renderSidebar()

    expect(screen.getByRole('button', { name: 'Health, 1 chart is broken' })).toBeTruthy()
  })

  it('draws nothing beside Health when the scan that ran found nothing broken', () => {
    issueTally.set({ brokenCharts: 0 })
    renderSidebar()

    expect(figure('Health')).toBeNull()
  })

  it('keeps the other two figures quiet rather than warnings', async () => {
    stubBridge({ catalogCount: vi.fn().mockResolvedValue(12) })
    setlists.set([{ id: 'a', name: 'Friday night', createdAt: 'now', entries: [] }])
    renderSidebar()

    await waitFor(() => expect(figure('Library')).toBe('12'))
    for (const label of ['Library', 'Setlists']) {
      const count = screen
        .getByRole('button', { name: new RegExp(`^${label}`) })
        .querySelector('.count')
      expect(count).not.toBeNull()
      expect(count?.classList.contains('pill')).toBe(false)
    }
  })

  it('carries a figure on three rows and no others', async () => {
    stubBridge({ catalogCount: vi.fn().mockResolvedValue(12) })
    setlists.set([{ id: 'a', name: 'Friday night', createdAt: 'now', entries: [] }])
    issueTally.set({ brokenCharts: 3 })
    renderSidebar()

    await waitFor(() => expect(figure('Library')).toBe('12'))
    const carrying = [...document.querySelectorAll('.section .item')]
      .filter((item) => item.querySelector('.count') !== null)
      .map((item) => item.querySelector('.label')?.textContent)
    expect(carrying).toEqual(['Library', 'Setlists', 'Health'])
  })

  it('keeps the figure out of the label, which is what lets the label give way', async () => {
    stubBridge({ catalogCount: vi.fn().mockResolvedValue(12) })
    renderSidebar()

    await waitFor(() => expect(figure('Library')).toBe('12'))
    const libraryRow = screen.getByRole('button', { name: /^Library/ })
    expect(libraryRow.querySelector('.label')?.textContent).toBe('Library')
    expect(libraryRow.querySelector('.count')?.textContent).toBe('12')
  })
})

/**
 * The Downloads row, which draws live progress while something is coming down.
 *
 * It follows the count rule the nav rows follow, said for a row with more than a figure: an idle
 * queue draws a plain row and claims nothing. Every number it does draw is counted off the queue
 * the downloads panel lists, so the row and the panel it opens cannot disagree.
 */
describe('Sidebar: the Downloads row', () => {
  const downloadsRow = (): HTMLElement => screen.getByRole('button', { name: /^Downloads/ })

  it('is a plain row while nothing is downloading, with no figure and no bar', () => {
    renderSidebar()
    expect(downloadsRow().querySelector('.label')?.textContent).toBe('Downloads')
    expect(downloadsRow().querySelector('.count')).toBeNull()
    expect(downloadsRow().querySelector('.bar')).toBeNull()
    expect(downloadsRow().classList.contains('busy')).toBe(false)
    expect(downloadsRow().getAttribute('aria-label')).toBeNull()
  })

  it('stays a plain row once the queue has drained, whatever is left listed in it', () => {
    downloads.set([queued('d', 'done'), queued('e', 'error'), queued('f', 'canceled')])
    renderSidebar()

    expect(downloadsRow().querySelector('.label')?.textContent).toBe('Downloads')
    expect(downloadsRow().querySelector('.bar')).toBeNull()
    expect(downloadsRow().classList.contains('busy')).toBe(false)
  })

  /**
   * Three finished, one running at 80%, three waiting: seven the panel lists as done or to come.
   * (3 * 100 + 80) / 7 is 54.3, so 54. The failed and the cancelled one are in neither number,
   * since they are not downloaded and are not going to be.
   */
  it('says how many are down out of how many, and how far through the whole batch is', () => {
    downloads.set([
      queued('a', 'done'),
      queued('b', 'done'),
      queued('c', 'done'),
      queued('d', 'running', 80),
      queued('e', 'queued'),
      queued('f', 'queued'),
      queued('g', 'queued'),
      queued('h', 'error'),
      queued('i', 'canceled')
    ])
    renderSidebar()

    expect(downloadsRow().querySelector('.label')?.textContent).toBe('3 of 7 done')
    expect(downloadsRow().querySelector('.count')?.textContent).toBe('54%')
    expect(downloadsRow().classList.contains('busy')).toBe(true)
    const fill = downloadsRow().querySelector('.bar-fill') as HTMLElement
    expect(fill.style.width).toBe('54%')
  })

  // The name still begins "Downloads" while the row is drawing a sentence, so the control a
  // user learned by one name does not become a different one because a queue started.
  it('keeps its name while it is busy, and says the progress in words', () => {
    downloads.set([queued('a', 'done'), queued('b', 'running', 50), queued('c', 'queued')])
    renderSidebar()

    expect(
      screen.getByRole('button', {
        name: 'Downloads, 1 of 3 downloaded, 2 still to download'
      })
    ).toBeTruthy()
    // The percent and the bar are the same number as the sentence, drawn. Announced as well
    // they would be a second and a third telling.
    expect(downloadsRow().querySelector('.count')?.getAttribute('aria-hidden')).toBe('true')
    expect(downloadsRow().querySelector('.bar')?.getAttribute('aria-hidden')).toBe('true')
  })

  // A running item reports no percent until its first chunk arrives. It counts as nothing done,
  // so the bar starts where the finished items put it and never draws "NaN%" or "null%".
  it('counts a running download with no percent yet as nothing done', () => {
    downloads.set([queued('a', 'running'), queued('b', 'queued')])
    renderSidebar()

    expect(downloadsRow().querySelector('.label')?.textContent).toBe('0 of 2 done')
    expect(downloadsRow().querySelector('.count')?.textContent).toBe('0%')
  })

  // Several run at once (the setting allows it), so the percent is the batch and not whichever
  // item happens to be first: two halves of two is half.
  it('adds up every running download, because more than one runs at a time', () => {
    downloads.set([queued('a', 'running', 50), queued('b', 'running', 50)])
    renderSidebar()

    expect(downloadsRow().querySelector('.count')?.textContent).toBe('50%')
  })

  it('follows the queue as it moves, and goes back to a plain row when it empties', async () => {
    downloads.set([queued('a', 'running', 10)])
    renderSidebar()
    expect(downloadsRow().querySelector('.count')?.textContent).toBe('10%')

    downloads.set([queued('a', 'running', 90)])
    await waitFor(() => expect(downloadsRow().querySelector('.count')?.textContent).toBe('90%'))

    downloads.set([queued('a', 'done')])
    await waitFor(() => expect(downloadsRow().querySelector('.bar')).toBeNull())
    expect(downloadsRow().querySelector('.label')?.textContent).toBe('Downloads')
  })

  it('opens the panel whether or not anything is downloading', async () => {
    downloads.set([queued('a', 'running', 10)])
    const busy = renderSidebar()
    await fireEvent.click(downloadsRow())
    expect(busy.onToggleDownloads).toHaveBeenCalledTimes(1)
    busy.unmount()

    downloads.set([])
    const idle = renderSidebar()
    await fireEvent.click(downloadsRow())
    expect(idle.onToggleDownloads).toHaveBeenCalledTimes(1)
  })
})

/**
 * Two things about the source itself that other files lean on.
 */
describe('Sidebar: what other files read out of its source', () => {
  // WelcomeTour's test finds each glyph by looking for the first `d:` after a `label:`. An entry
  // written with its path first would hand that test the next row's drawing, and the tour would
  // pass while showing the wrong icon.
  it('writes every nav entry with its label before its path', () => {
    for (const label of NAV) {
      const at = sidebarSource.indexOf(`label: '${label}'`)
      expect(at, label).toBeGreaterThan(-1)
      const nextPath = sidebarSource.indexOf(' d: ', at)
      const nextLabel = sidebarSource.indexOf('label: ', at + 1)
      expect(nextPath, label).toBeGreaterThan(at)
      if (nextLabel !== -1) expect(nextPath, label).toBeLessThan(nextLabel)
    }
  })

  // tokens.test.ts allows this file one raw letter-spacing, by name. It is the two group
  // headers', and a second one would fail there with a message about the wrong rule.
  it('spends its one raw letter-spacing on the group headers', () => {
    const rule = /\.section-header \{[^}]*letter-spacing: 0\.14em;/.exec(sidebarSource)
    expect(rule).not.toBeNull()
  })
})
