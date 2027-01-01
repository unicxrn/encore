import { fireEvent, render, screen, within } from '@testing-library/svelte'
import { tick } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChartRecord } from '../../../../shared/schemas'
import { CHART_LIMIT, COMMANDS, LOOKUP_DEBOUNCE_MS, SETTLE_WAIT_MS } from '../command-palette'
import CommandPalette from './CommandPalette.svelte'

/**
 * What these can and cannot check.
 *
 * jsdom applies no stylesheet and computes no layout. Nothing here can see that the list fits
 * the window, that it scrolls inside itself, that a long title ellipsises, or what any of it
 * looks like in a theme: every box is zero pixels and `scrollIntoView` does not exist. All of
 * that is measured in a real engine by scripts/measure-command-palette.mjs.
 *
 * What IS pinnable is everything a palette gets wrong while looking right: the roles and states
 * a screen reader is told, which row a key lands on, where focus is afterwards, and which
 * library answer is on screen when two of them arrive in the wrong order.
 */

interface Pending {
  text: string
  limit: number
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
}

const record = (over: Partial<ChartRecord> = {}): ChartRecord =>
  ({
    path: '/library/Rush - YYZ',
    chartType: 'folder',
    name: 'YYZ',
    artist: 'Rush',
    album: 'Moving Pictures',
    charter: 'Harmonix',
    albumArtMd5: 'a'.repeat(32),
    ...over
  }) as ChartRecord

const limelight = record({ path: '/library/Rush - Limelight', name: 'Limelight' })

function setup(over: Record<string, unknown> = {}): {
  input: HTMLInputElement
  pending: Pending[]
  props: {
    searchLibrary: ReturnType<typeof vi.fn>
    actions: Record<string, ReturnType<typeof vi.fn>>
    onNavigate: ReturnType<typeof vi.fn>
    onSelectChart: ReturnType<typeof vi.fn>
    onSearchChorus: ReturnType<typeof vi.fn>
    onSetTheme: ReturnType<typeof vi.fn>
  }
  open: () => void
  unmount: () => void
} {
  const pending: Pending[] = []
  const props = {
    searchLibrary: vi.fn(
      (text: string, limit: number) =>
        new Promise<unknown>((resolve, reject) => pending.push({ text, limit, resolve, reject }))
    ),
    conditions: {
      canLaunchGame: true,
      gameChosen: true,
      hasLibraryFolder: true,
      scanning: false,
      theme: 'violet'
    },
    actions: {
      launchGame: vi.fn(),
      surpriseMe: vi.fn(),
      scanLibrary: vi.fn(),
      importCharts: vi.fn(),
      openLibraryFolder: vi.fn(),
      showShortcuts: vi.fn(),
      whatsNew: vi.fn(),
      checkUpdates: vi.fn()
    },
    onNavigate: vi.fn(),
    onSelectChart: vi.fn(),
    onSearchChorus: vi.fn(),
    onSetTheme: vi.fn(),
    ...over
  }
  const view = render(CommandPalette, { props } as never)
  return {
    input: screen.getByRole('combobox') as HTMLInputElement,
    pending,
    props: props as never,
    open: () => (view.component as unknown as { open: () => void }).open(),
    unmount: view.unmount
  }
}

/** Let `ms` pass, with every timer and promise that comes due in it, then let Svelte redraw. */
const wait = async (ms = 0): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms)
  await tick()
}
const type = async (input: HTMLInputElement, value: string): Promise<void> => {
  await fireEvent.input(input, { target: { value } })
}
/** Type, wait out the debounce, and answer the read that goes out. */
const search = async (
  input: HTMLInputElement,
  pending: Pending[],
  value: string,
  answer: unknown
): Promise<void> => {
  await type(input, value)
  await wait(LOOKUP_DEBOUNCE_MS)
  pending[pending.length - 1].resolve(answer)
  await wait()
}
const press = async (input: HTMLInputElement, key: string, init: object = {}): Promise<void> => {
  await fireEvent.keyDown(input, { key, ...init })
  await tick()
}
const options = (): HTMLElement[] => screen.queryAllByRole('option')
const selected = (): HTMLElement => screen.getByRole('option', { selected: true })
const titleOf = (option: HTMLElement): string =>
  option.querySelector('.title')?.textContent?.trim() ?? ''
const titles = (): string[] => options().map(titleOf)

let scrolled: Element[]

beforeEach(() => {
  vi.useFakeTimers()
  scrolled = []
  // jsdom has no layout and so no `scrollIntoView`. Given one, the test can see which row the
  // palette asked to have brought into view.
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this)
  }
})
afterEach(() => {
  vi.useRealTimers()
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
})

describe('CommandPalette: the pattern a screen reader is told', () => {
  it('is a named combobox that says it is closed and points at nothing', () => {
    const { input } = setup()
    expect(screen.getByRole('combobox', { name: 'Search or run a command' })).toBe(input)
    expect(input.getAttribute('aria-autocomplete')).toBe('list')
    expect(input.getAttribute('aria-expanded')).toBe('false')
    // Not in the document while closed, so there is nothing for these to name.
    expect(input.hasAttribute('aria-controls')).toBe(false)
    expect(input.hasAttribute('aria-activedescendant')).toBe(false)
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('says the placeholder the design approved, and the key that opens it', () => {
    const { input } = setup()
    expect(input.placeholder).toBe('Search your library and Chorus, or type a command')
    // jsdom's platform is '', which renderKeys reads as not macOS.
    const cap = document.querySelector('kbd.hint')
    expect(cap?.textContent).toBe('Ctrl K')
    expect(cap?.getAttribute('aria-hidden')).toBe('true')
  })

  it('opens a listbox it controls, with the first option active without being asked', async () => {
    const { input, open } = setup()
    open()
    await tick()
    const list = screen.getByRole('listbox', { name: 'Results' })
    expect(input.getAttribute('aria-expanded')).toBe('true')
    expect(input.getAttribute('aria-controls')).toBe(list.id)
    const first = options()[0]
    expect(input.getAttribute('aria-activedescendant')).toBe(first.id)
    expect(first.getAttribute('aria-selected')).toBe('true')
  })

  it('marks exactly one option selected, and it is the one the field points at', async () => {
    const { input, open } = setup()
    open()
    await tick()
    for (const key of ['ArrowDown', 'ArrowDown', 'End', 'ArrowUp', 'Home']) {
      await press(input, key)
      const marked = options().filter((o) => o.getAttribute('aria-selected') === 'true')
      expect(marked, key).toHaveLength(1)
      expect(input.getAttribute('aria-activedescendant'), key).toBe(marked[0].id)
    }
  })

  it('gives every option an id of its own', async () => {
    const { open } = setup()
    open()
    await tick()
    const ids = options().map((o) => o.id)
    expect(ids.every((id) => id !== '')).toBe(true)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('groups the options, each group named by the heading drawn over it', async () => {
    const { open } = setup()
    open()
    await tick()
    const groups = within(screen.getByRole('listbox')).getAllByRole('group')
    expect(
      groups.map((g) =>
        document.getElementById(g.getAttribute('aria-labelledby')!)?.textContent?.trim()
      )
    ).toEqual(['Actions', 'Go to', 'Appearance', 'Encore'])
    expect(within(groups[1]).getAllByRole('option')).toHaveLength(10)
  })

  it('keeps the list and every option out of the tab order: focus is the field and only the field', async () => {
    const { input, open } = setup()
    open()
    await tick()
    expect(options().every((o) => o.getAttribute('tabindex') === '-1')).toBe(true)
    // The list too. It scrolls, and a scroller is a tab stop in a real engine unless it opts
    // out; jsdom has no such rule, so this pins the attribute and the harness presses Tab.
    expect(screen.getByRole('listbox').getAttribute('tabindex')).toBe('-1')
    expect(document.activeElement).toBe(input)
  })

  it('tells a screen reader how many rows there are, and nothing while closed', async () => {
    const { input, pending, open } = setup()
    const status = screen.getByRole('status')
    expect(status.textContent).toBe('')
    open()
    await tick()
    expect(status.textContent).toBe(`${COMMANDS.length} results`)
    await search(input, pending, 'metallica', [])
    expect(status.textContent).toBe('1 result')
  })
})

describe('CommandPalette: with nothing typed', () => {
  it('lists every command and no chart, and asks the library nothing', async () => {
    const { open, props } = setup()
    open()
    await wait(LOOKUP_DEBOUNCE_MS * 3)
    expect(titles()).toEqual(COMMANDS.map((c) => c.title))
    expect(document.querySelector('.cover')).toBeNull()
    expect(props.searchLibrary).not.toHaveBeenCalled()
  })

  it('prints the key a command already has, as caps, and none where there is none', async () => {
    const { open } = setup()
    open()
    await tick()
    const caps = (title: string): string[] =>
      [
        ...options()
          .find((o) => titleOf(o) === title)!
          .querySelectorAll('kbd')
      ].map((k) => k.textContent ?? '')
    expect(caps('Go to Home')).toEqual(['Ctrl', '1'])
    expect(caps('Go to Settings')).toEqual(['Ctrl', ','])
    expect(caps('Show keyboard shortcuts')).toEqual(['?'])
    expect(caps('Scan library')).toEqual([])
  })

  it('marks the theme in use', async () => {
    const { open } = setup({
      conditions: {
        canLaunchGame: true,
        gameChosen: true,
        hasLibraryFolder: true,
        scanning: false,
        theme: 'light'
      }
    })
    open()
    await tick()
    const current = options().filter((o) => o.textContent?.includes('Current'))
    expect(current.map(titleOf)).toEqual(['Switch to Light theme'])
  })

  it('leaves Import out when App hands it no way to import', async () => {
    const { open } = setup({
      actions: {
        launchGame: vi.fn(),
        surpriseMe: vi.fn(),
        scanLibrary: vi.fn(),
        openLibraryFolder: vi.fn(),
        showShortcuts: vi.fn(),
        whatsNew: vi.fn(),
        checkUpdates: vi.fn()
      }
    })
    open()
    await tick()
    expect(titles()).not.toContain('Import charts')
    expect(titles()).toHaveLength(COMMANDS.length - 1)
  })
})

describe('CommandPalette: while typing', () => {
  it('lists library charts with cover, name and artist, then the Chorus row', async () => {
    const { input, pending } = setup()
    await search(input, pending, 'rush', [record(), limelight])
    expect(titles()).toEqual(['YYZ', 'Limelight', 'Search Chorus Encore for "rush"'])
    const first = options()[0]
    expect(first.querySelector('img.cover')?.getAttribute('src')).toBe(
      `encore-art://${'a'.repeat(32)}`
    )
    expect(first.querySelector('.sub')?.textContent).toBe('Rush · Harmonix')
  })

  it('asks the library once for a burst of typing, for a handful, and never per keystroke', async () => {
    const { input, props } = setup()
    for (const value of ['r', 'ru', 'rus', 'rush']) {
      await type(input, value)
      await wait(LOOKUP_DEBOUNCE_MS - 20)
    }
    expect(props.searchLibrary).not.toHaveBeenCalled()
    await wait(20)
    expect(props.searchLibrary.mock.calls).toEqual([['rush', CHART_LIMIT]])
  })

  it('does not ask again for the same words with different spacing', async () => {
    const { input, pending, props } = setup()
    await search(input, pending, 'rush', [record()])
    await type(input, 'rush ')
    await wait(LOOKUP_DEBOUNCE_MS * 2)
    expect(props.searchLibrary).toHaveBeenCalledTimes(1)
    expect(titles()[0]).toBe('YYZ')
  })

  it('draws a placeholder for a chart with no cover, and for a cover that will not load', async () => {
    const { input, pending } = setup()
    await search(input, pending, 'rush', [record({ albumArtMd5: null }), limelight])
    expect(options()[0].querySelector('img')).toBeNull()
    expect(options()[0].querySelector('.cover.placeholder')).not.toBeNull()
    await fireEvent.error(options()[1].querySelector('img')!)
    expect(options()[1].querySelector('img')).toBeNull()
    expect(options()[1].querySelector('.cover.placeholder')).not.toBeNull()
  })

  it('lists a command the text names above the Chorus row, and a near miss below it', async () => {
    const { input, pending } = setup()
    await search(input, pending, 'sett', [])
    expect(titles()).toEqual(['Go to Settings', 'Search Chorus Encore for "sett"'])
    await search(input, pending, 'setings', [])
    expect(titles()).toEqual(['Search Chorus Encore for "setings"', 'Go to Settings'])
  })

  it('goes back to the commands, with no chart, when the field is emptied', async () => {
    const { input, pending } = setup()
    await search(input, pending, 'rush', [record()])
    await type(input, '')
    expect(titles()).toEqual(COMMANDS.map((c) => c.title))
  })

  it('highlights the first row again whenever the text changes', async () => {
    const { input, pending } = setup()
    await search(input, pending, 'rush', [record(), limelight])
    await press(input, 'ArrowDown')
    expect(titleOf(selected())).toBe('Limelight')
    await type(input, 'rush y')
    expect(selected()).toBe(options()[0])
  })
})

describe('CommandPalette: the keys', () => {
  it('moves down and up, one row a press', async () => {
    const { input, open } = setup()
    open()
    await tick()
    await press(input, 'ArrowDown')
    expect(selected()).toBe(options()[1])
    await press(input, 'ArrowDown')
    expect(selected()).toBe(options()[2])
    await press(input, 'ArrowUp')
    expect(selected()).toBe(options()[1])
  })

  it('wraps from the first row to the last and back', async () => {
    const { input, open } = setup()
    open()
    await tick()
    await press(input, 'ArrowUp')
    expect(selected()).toBe(options()[options().length - 1])
    await press(input, 'ArrowDown')
    expect(selected()).toBe(options()[0])
  })

  it('goes to the last row on End and the first on Home', async () => {
    const { input, open } = setup()
    open()
    await tick()
    await press(input, 'End')
    expect(selected()).toBe(options()[options().length - 1])
    await press(input, 'Home')
    expect(selected()).toBe(options()[0])
  })

  it('claims the keys it acts on, so the caret does not move with the highlight', async () => {
    const { input, open } = setup()
    open()
    await tick()
    for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End']) {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      input.dispatchEvent(event)
      expect(event.defaultPrevented, key).toBe(true)
    }
  })

  it('leaves the editing keys to the field', async () => {
    const { input, open } = setup()
    open()
    await tick()
    const before = selected()
    for (const init of [
      { key: 'ArrowLeft' },
      { key: 'ArrowRight' },
      { key: 'Home', shiftKey: true },
      { key: 'End', shiftKey: true },
      { key: 'a', ctrlKey: true },
      { key: 'ArrowDown', altKey: true },
      { key: 'Backspace' }
    ]) {
      const event = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true })
      input.dispatchEvent(event)
      expect(event.defaultPrevented, JSON.stringify(init)).toBe(false)
    }
    await tick()
    expect(selected()).toBe(before)
  })

  it('leaves Home and End to the field while the list is closed', () => {
    const { input } = setup()
    for (const key of ['Home', 'End', 'Enter']) {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      input.dispatchEvent(event)
      expect(event.defaultPrevented, key).toBe(false)
    }
  })

  it('opens on the first Down without moving, and moves on the second', async () => {
    const { input } = setup()
    input.focus()
    expect(screen.queryByRole('listbox')).toBeNull()
    await press(input, 'ArrowDown')
    expect(selected()).toBe(options()[0])
    await press(input, 'ArrowDown')
    expect(selected()).toBe(options()[1])
  })

  it('does nothing with a key pressed mid-composition, which belongs to the input method', async () => {
    const { input, open, props } = setup()
    open()
    await tick()
    await press(input, 'Enter', { isComposing: true })
    await press(input, 'ArrowDown', { isComposing: true })
    expect(props.actions.launchGame).not.toHaveBeenCalled()
    expect(selected()).toBe(options()[0])
  })

  /**
   * jsdom cannot scroll, so what is pinned is that the palette asks: the row the highlight moved
   * to is the element `scrollIntoView` was called on. That the row then IS in view is measured.
   */
  it('asks for the highlighted row to be scrolled into view', async () => {
    const { input, open } = setup()
    open()
    await tick()
    await press(input, 'ArrowDown')
    await press(input, 'ArrowDown')
    expect(scrolled).toEqual([options()[1], options()[2]])
  })

  it('never takes focus out of the field, whatever is pressed or typed', async () => {
    const { input, pending, open } = setup()
    open()
    await tick()
    for (const key of ['ArrowDown', 'ArrowDown', 'End', 'Home', 'ArrowUp']) {
      await press(input, key)
      expect(document.activeElement, key).toBe(input)
    }
    await search(input, pending, 'rush', [record(), limelight])
    await press(input, 'ArrowDown')
    expect(document.activeElement).toBe(input)
  })
})

describe('CommandPalette: choosing a row', () => {
  it('selects a library chart, handing over the record the catalog gave', async () => {
    const { input, pending, props } = setup()
    const yyz = record()
    await search(input, pending, 'rush', [yyz, limelight])
    await press(input, 'Enter')
    expect(props.onSelectChart).toHaveBeenCalledTimes(1)
    const target = props.onSelectChart.mock.calls[0][0]
    expect(target.kind).toBe('local')
    expect(target.record).toBe(yyz)
  })

  it('hands the text to Chorus from the Chorus row, trimmed', async () => {
    const { input, pending, props } = setup()
    await search(input, pending, '  through   the fire ', [])
    expect(titles()).toEqual(['Search Chorus Encore for "through the fire"'])
    await press(input, 'Enter')
    expect(props.onSearchChorus.mock.calls).toEqual([['through the fire']])
  })

  it('reaches the Chorus row in one Up from the top, past whatever the library found', async () => {
    const { input, pending, props } = setup()
    await search(input, pending, 'rush', [record(), limelight])
    await press(input, 'ArrowUp')
    await press(input, 'Enter')
    expect(props.onSearchChorus.mock.calls).toEqual([['rush']])
    expect(props.onSelectChart).not.toHaveBeenCalled()
  })

  it('navigates, switches theme and runs an action, each through its own callback', async () => {
    const { input, pending, props } = setup()
    await search(input, pending, 'health', [])
    await press(input, 'Enter')
    expect(props.onNavigate.mock.calls).toEqual([['tools']])

    await search(input, pending, 'midnight', [])
    await press(input, 'Enter')
    expect(props.onSetTheme.mock.calls).toEqual([['midnight']])

    await search(input, pending, 'surprise', [])
    await press(input, 'Enter')
    expect(props.actions.surpriseMe).toHaveBeenCalledTimes(1)
    expect(props.onNavigate).toHaveBeenCalledTimes(1)
  })

  it('runs every action from its own row and no other', async () => {
    const wanted: [string, string][] = [
      ['launch', 'launchGame'],
      ['surprise', 'surpriseMe'],
      ['scan', 'scanLibrary'],
      ['import', 'importCharts'],
      ['open library folder', 'openLibraryFolder'],
      ['keyboard shortcuts', 'showShortcuts'],
      ['whats new', 'whatsNew'],
      ['check for updates', 'checkUpdates']
    ]
    const { input, pending, props } = setup()
    for (const [typed, action] of wanted) {
      await search(input, pending, typed, [])
      await press(input, 'Enter')
      const called = Object.keys(props.actions).filter(
        (name) => props.actions[name].mock.calls.length > 0
      )
      expect(called, typed).toEqual([action])
      props.actions[action].mockClear()
    }
  })

  it('runs the row that was clicked', async () => {
    const { input, pending, props } = setup()
    await search(input, pending, 'rush', [record(), limelight])
    await fireEvent.click(options()[1])
    expect(props.onSelectChart.mock.calls[0][0].record).toBe(limelight)
  })

  it('closes and empties the field once a row has been chosen', async () => {
    const { input, pending } = setup()
    await search(input, pending, 'health', [])
    await press(input, 'Enter')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(input.value).toBe('')
    expect(input.getAttribute('aria-expanded')).toBe('false')
  })

  /**
   * The order matters to whatever the row opens. The shortcut sheet records the focused element
   * as it mounts, to give focus back to when it closes, and that has to be the user's button and
   * not this field.
   */
  it('gives focus back before it calls the callback', async () => {
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()
    let focusedDuring: Element | null = null
    const { input, open } = setup({
      onNavigate: () => {
        focusedDuring = document.activeElement
      }
    })
    open()
    await tick()
    expect(document.activeElement).toBe(input)
    await press(input, 'ArrowDown')
    await type(input, 'health')
    await press(input, 'Enter')
    await wait(SETTLE_WAIT_MS)
    expect(focusedDuring).toBe(opener)
    opener.remove()
  })
})

describe('CommandPalette: a command that cannot run', () => {
  const noGame = {
    conditions: {
      canLaunchGame: true,
      gameChosen: false,
      hasLibraryFolder: true,
      scanning: false,
      theme: 'violet'
    }
  }

  it('says why on the row, and goes to where it is fixed instead of failing', async () => {
    const { input, pending, props } = setup(noGame)
    await search(input, pending, 'launch', [])
    const row = options()[0]
    expect(titleOf(row)).toBe('Launch Clone Hero')
    expect(row.querySelector('.sub')?.textContent).toBe(
      'No game chosen yet. Opens Settings to pick it.'
    )
    await press(input, 'Enter')
    expect(props.onNavigate.mock.calls).toEqual([['settings']])
    expect(props.actions.launchGame).not.toHaveBeenCalled()
  })

  it('stays in the empty list as well, where it would otherwise be the first row', async () => {
    const { open } = setup(noGame)
    open()
    await tick()
    expect(titleOf(options()[0])).toBe('Launch Clone Hero')
    expect(options()[0].classList.contains('blocked')).toBe(true)
  })

  it('sends a scan that is already running to Home', async () => {
    const { input, pending, props } = setup({
      conditions: { ...noGame.conditions, gameChosen: true, scanning: true }
    })
    await search(input, pending, 'scan', [])
    await press(input, 'Enter')
    expect(props.onNavigate.mock.calls).toEqual([['home']])
    expect(props.actions.scanLibrary).not.toHaveBeenCalled()
  })
})

describe('CommandPalette: opening, closing and where focus goes', () => {
  let opener: HTMLButtonElement
  let other: HTMLButtonElement

  beforeEach(() => {
    opener = document.createElement('button')
    other = document.createElement('button')
    document.body.append(opener, other)
    opener.focus()
  })
  afterEach(() => {
    opener.remove()
    other.remove()
  })

  it('takes focus and opens when App calls open(), selecting what was typed', async () => {
    const { input, open } = setup()
    open()
    await tick()
    expect(document.activeElement).toBe(input)
    expect(screen.getByRole('listbox')).toBeTruthy()
  })

  it('opens from a press on the field, glyph and key cap included', async () => {
    const { input } = setup()
    await fireEvent.pointerDown(document.querySelector('.field .glyph')!)
    expect(screen.getByRole('listbox')).toBeTruthy()
    expect(document.activeElement).toBe(input)
  })

  it('does not open just because focus arrived, so tabbing past it shows nothing', async () => {
    const { input } = setup()
    input.focus()
    await tick()
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('closes on Escape and returns focus to where it was', async () => {
    const { input, open } = setup()
    open()
    await tick()
    await type(input, 'rush')
    await press(input, 'Escape')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(input.value).toBe('')
    expect(document.activeElement).toBe(opener)
  })

  it('leaves focus on nothing when there was nothing to return it to', async () => {
    opener.blur()
    const { input, open } = setup()
    open()
    await tick()
    await press(input, 'Escape')
    expect(document.activeElement).toBe(document.body)
  })

  it('does not return focus to something that has left the document', async () => {
    const { input, open } = setup()
    open()
    await tick()
    opener.remove()
    await press(input, 'Escape')
    expect(document.activeElement).toBe(document.body)
  })

  /**
   * App's own Escape closes the next thing down: the downloads panel, then the chart page. One
   * press has to close one thing, so the palette's Escape never reaches the window. An Escape
   * with the list already closed is not the palette's and goes through untouched.
   */
  it('keeps its Escape from App while open, and lets Escape through while closed', async () => {
    const seen: string[] = []
    const listen = (event: KeyboardEvent): void => void seen.push(event.key)
    window.addEventListener('keydown', listen)
    const { input, open } = setup()
    open()
    await tick()
    await press(input, 'Escape')
    expect(seen).toEqual([])
    input.focus()
    await press(input, 'Escape')
    expect(seen).toEqual(['Escape'])
    window.removeEventListener('keydown', listen)
  })

  it('closes on a press outside and returns focus to where it was', async () => {
    const { input, open } = setup()
    open()
    await tick()
    await type(input, 'rush')
    await fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(input.value).toBe('')
    await wait()
    expect(document.activeElement).toBe(opener)
  })

  it('lets a press outside keep the focus it gave to what was pressed', async () => {
    const { open } = setup()
    open()
    await tick()
    await fireEvent.pointerDown(other)
    // What the browser does next, which jsdom does not: the press focuses the button.
    other.focus()
    await wait()
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(document.activeElement).toBe(other)
  })

  it('stays open for a press inside it, and keeps the field focused through one on the list', async () => {
    const { input, open } = setup()
    open()
    await tick()
    const list = screen.getByRole('listbox')
    await fireEvent.pointerDown(list)
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    list.dispatchEvent(down)
    // Prevented, which is what stops the browser moving focus to the list or to nothing.
    expect(down.defaultPrevented).toBe(true)
    expect(screen.getByRole('listbox')).toBeTruthy()
    expect(document.activeElement).toBe(input)
  })

  it('closes behind Tab without pulling focus back: it traps nothing', async () => {
    const { input, open } = setup()
    open()
    await tick()
    other.focus()
    await tick()
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(document.activeElement).toBe(other)
    expect(input.value).toBe('')
  })

  it('stays open when the window loses focus, which is a blur to nowhere', async () => {
    const { input, open } = setup()
    open()
    await tick()
    await type(input, 'rush')
    await fireEvent.blur(input, { relatedTarget: null })
    expect(screen.getByRole('listbox')).toBeTruthy()
    expect(input.value).toBe('rush')
  })

  it('still returns focus to the opener after the window has been away and come back', async () => {
    const { input, open } = setup()
    open()
    await tick()
    await fireEvent.blur(input, { relatedTarget: null })
    await fireEvent.focus(input, { relatedTarget: null })
    await press(input, 'Escape')
    expect(document.activeElement).toBe(opener)
  })

  it('forgets the opener between openings', async () => {
    const { input, open } = setup()
    open()
    await tick()
    await press(input, 'Escape')
    expect(document.activeElement).toBe(opener)
    // Opened again from nowhere: Escape must not send focus to the button from last time.
    opener.blur()
    await fireEvent.pointerDown(input)
    input.focus()
    await tick()
    await press(input, 'Escape')
    expect(document.activeElement).toBe(document.body)
  })

  it('closes on Mod+K while open, so the key is a toggle, and keeps that press from App', async () => {
    const seen: string[] = []
    const listen = (event: KeyboardEvent): void => void seen.push(event.key)
    window.addEventListener('keydown', listen)
    const { input, open } = setup()
    open()
    await tick()
    await press(input, 'k', { code: 'KeyK', ctrlKey: true })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(document.activeElement).toBe(opener)
    expect(seen).toEqual([])
    window.removeEventListener('keydown', listen)
  })

  it('closes on Mod+digit and lets App have the key, which is the navigation', async () => {
    const seen: string[] = []
    const listen = (event: KeyboardEvent): void => void seen.push(event.code)
    window.addEventListener('keydown', listen)
    const { input, open } = setup()
    open()
    await tick()
    await press(input, '3', { code: 'Digit3', ctrlKey: true })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(seen).toEqual(['Digit3'])
    window.removeEventListener('keydown', listen)
  })

  /**
   * The title bar maximises the window on a double click, and a double click in a text field
   * selects a word. What is pinned is that the palette stops the event at its own root. App's
   * handler is one of Svelte's delegated ones, which honour that the same way the DOM does; the
   * old search field relied on exactly this.
   */
  it('stops a double click at its own root, so the title bar does not maximise the window', async () => {
    let reached = false
    const bar = document.createElement('header')
    const mount = document.createElement('div')
    bar.appendChild(mount)
    bar.addEventListener('dblclick', () => (reached = true))
    document.body.appendChild(bar)
    render(CommandPalette, { target: mount, props: setupProps() } as never)
    await fireEvent.dblClick(mount.querySelector('input')!)
    expect(reached).toBe(false)
    bar.remove()
  })
})

/** Props for a palette mounted somewhere other than the document body. */
function setupProps(): Record<string, unknown> {
  return {
    searchLibrary: vi.fn(() => new Promise(() => {})),
    conditions: {
      canLaunchGame: true,
      gameChosen: true,
      hasLibraryFolder: true,
      scanning: false,
      theme: 'violet'
    },
    actions: {
      launchGame: vi.fn(),
      surpriseMe: vi.fn(),
      scanLibrary: vi.fn(),
      openLibraryFolder: vi.fn(),
      showShortcuts: vi.fn(),
      whatsNew: vi.fn(),
      checkUpdates: vi.fn()
    },
    onNavigate: vi.fn(),
    onSelectChart: vi.fn(),
    onSearchChorus: vi.fn(),
    onSetTheme: vi.fn()
  }
}

describe('CommandPalette: the pointer and the highlight', () => {
  it('moves the highlight to a row the pointer moves onto', async () => {
    const { open } = setup()
    open()
    await tick()
    await fireEvent.pointerMove(options()[3], { clientX: 40, clientY: 200 })
    expect(selected()).toBe(options()[3])
  })

  /**
   * The bug this is here for. Down scrolls the list, the rows travel under a mouse that is
   * sitting still, and a palette that listens for the pointer entering a row moves the highlight
   * to wherever the mouse is parked. An event at the coordinates of the last one is not a move.
   */
  it('ignores a pointer that has not moved while the rows travel under it', async () => {
    const { input, open } = setup()
    open()
    await tick()
    await fireEvent.pointerMove(options()[3], { clientX: 40, clientY: 200 })
    await press(input, 'ArrowDown')
    expect(selected()).toBe(options()[4])
    // The list scrolled: the same point is now over a different row.
    await fireEvent.pointerMove(options()[6], { clientX: 40, clientY: 200 })
    expect(selected()).toBe(options()[4])
    await fireEvent.pointerMove(options()[6], { clientX: 41, clientY: 200 })
    expect(selected()).toBe(options()[6])
  })
})

describe('CommandPalette: answers that arrive in the wrong order', () => {
  /**
   * Two reads in flight, and the older is the slower. Applied as they arrive, the charts for
   * "ru" would be drawn under a field that says "rush". The older answer changes nothing.
   *
   * Mutation: with `if (mine !== turn) return` taken out of createLookup, the last assertion
   * fails listing 'Runaway'.
   */
  it('never lets a slow answer for old text overwrite a newer one', async () => {
    const { input, pending } = setup()
    await type(input, 'ru')
    await wait(LOOKUP_DEBOUNCE_MS)
    await type(input, 'rush')
    await wait(LOOKUP_DEBOUNCE_MS)
    expect(pending.map((p) => p.text)).toEqual(['ru', 'rush'])

    pending[1].resolve([record()])
    await wait()
    expect(titles()).toEqual(['YYZ', 'Search Chorus Encore for "rush"'])

    pending[0].resolve([record({ path: '/library/Runaway', name: 'Runaway', artist: 'Bon Jovi' })])
    await wait()
    expect(titles()).toEqual(['YYZ', 'Search Chorus Encore for "rush"'])
  })

  it('draws nothing from an old answer that arrives first, and the new one when it lands', async () => {
    const { input, pending } = setup()
    await type(input, 'ru')
    await wait(LOOKUP_DEBOUNCE_MS)
    await type(input, 'rush')
    pending[0].resolve([record({ path: '/library/Runaway', name: 'Runaway', artist: 'Bon Jovi' })])
    await wait(LOOKUP_DEBOUNCE_MS)
    expect(titles()).toEqual(['Search Chorus Encore for "rush"'])
    pending[1].resolve([record()])
    await wait()
    expect(titles()).toEqual(['YYZ', 'Search Chorus Encore for "rush"'])
  })

  it('draws nothing from an answer that lands after the palette has closed', async () => {
    const { input, pending, open } = setup()
    await type(input, 'rush')
    await wait(LOOKUP_DEBOUNCE_MS)
    await press(input, 'Escape')
    pending[0].resolve([record()])
    await wait()
    open()
    await tick()
    expect(document.querySelector('.cover')).toBeNull()
    expect(titles()).toEqual(COMMANDS.map((c) => c.title))
  })

  it('draws nothing after it is destroyed, and throws nothing either', async () => {
    const { input, pending, unmount } = setup()
    await type(input, 'rush')
    await wait(LOOKUP_DEBOUNCE_MS)
    unmount()
    pending[0].resolve([record()])
    await wait(SETTLE_WAIT_MS * 2)
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('keeps the charts that still fit while the next answer is on its way, and drops the rest', async () => {
    const { input, pending } = setup()
    await search(input, pending, 'rush', [record(), limelight])
    await type(input, 'rush l')
    expect(titles()).toEqual(['Limelight', 'Search Chorus Encore for "rush l"'])
  })
})

describe('CommandPalette: keys act on a list that has stopped moving', () => {
  /**
   * Type and press Enter before the library has answered. Without the hold, the first row at
   * that instant is the command, and whether a chart or Settings opens depends on which of the
   * keystroke and the read finished first.
   *
   * Mutation: with `press` calling `apply` whether or not the list has settled, this fails with
   * onNavigate called with 'settings'.
   */
  it('holds Enter until the library answers, then takes the first row there really is', async () => {
    const { input, pending, props } = setup()
    const settle = record({ path: '/library/Settle Down', name: 'Settle Down' })
    await type(input, 'sett')
    await press(input, 'Enter')
    expect(props.onNavigate).not.toHaveBeenCalled()
    // The wait skips what was left of the debounce.
    expect(pending.map((p) => p.text)).toEqual(['sett'])
    pending[0].resolve([settle])
    await wait()
    expect(props.onSelectChart.mock.calls[0][0].record).toBe(settle)
    expect(props.onNavigate).not.toHaveBeenCalled()
  })

  it('takes the command when the library answers that it has nothing', async () => {
    const { input, pending, props } = setup()
    await type(input, 'sett')
    await press(input, 'Enter')
    pending[0].resolve([])
    await wait()
    expect(props.onNavigate.mock.calls).toEqual([['settings']])
  })

  it('replays the arrows it held, in order, on the list the answer made', async () => {
    const { input, pending } = setup()
    await type(input, 'rush')
    await press(input, 'ArrowDown')
    await press(input, 'ArrowDown')
    // Nothing has moved yet: the only row so far is the Chorus row.
    expect(titleOf(selected())).toBe('Search Chorus Encore for "rush"')
    pending[0].resolve([record(), limelight])
    await wait()
    // Two Downs from the first chart, not from a row that has since moved.
    expect(titles()).toEqual(['YYZ', 'Limelight', 'Search Chorus Encore for "rush"'])
    expect(titleOf(selected())).toBe('Search Chorus Encore for "rush"')
    expect(selected()).toBe(options()[2])
  })

  it('drops what it held when the text changes, because that was for another list', async () => {
    const { input, pending, props } = setup()
    await type(input, 'sett')
    await press(input, 'Enter')
    await type(input, 'setti')
    pending[0].resolve([])
    await wait(LOOKUP_DEBOUNCE_MS)
    pending[1].resolve([])
    await wait(SETTLE_WAIT_MS)
    expect(props.onNavigate).not.toHaveBeenCalled()
    expect(screen.getByRole('listbox')).toBeTruthy()
  })

  /**
   * The bound. A catalog that never answers must not take Enter with it: after the wait the keys
   * act on the list as it stands, and the answer, if it ever comes, is disowned, because by then
   * the user is arrowing through a list that must not move.
   */
  it('stops waiting for a library that does not answer, and then ignores its late answer', async () => {
    const { input, pending } = setup()
    await type(input, 'sett')
    await press(input, 'ArrowDown')
    await wait(SETTLE_WAIT_MS - 1)
    expect(titleOf(selected())).toBe('Go to Settings')
    await wait(1)
    expect(titleOf(selected())).toBe('Search Chorus Encore for "sett"')
    const before = titles()

    pending[0].resolve([record({ path: '/library/Settle Down', name: 'Settle Down' })])
    await wait()
    expect(titles()).toEqual(before)
    expect(titleOf(selected())).toBe('Search Chorus Encore for "sett"')
    expect(screen.getByText(/Your library could not be searched/)).toBeTruthy()
  })

  it('moves at once on a list that has already settled', async () => {
    const { input, pending } = setup()
    await search(input, pending, 'rush', [record(), limelight])
    await press(input, 'ArrowDown')
    expect(titleOf(selected())).toBe('Limelight')
  })
})

describe('CommandPalette: a library that answers wrongly', () => {
  /**
   * Every one of these has to cost the palette its chart rows and nothing else. The commands and
   * the Chorus row do not depend on the catalog and must still be there, and still work.
   */
  it.each([
    ['undefined', undefined],
    ['null', null],
    ['an object', { rows: [] }],
    ['a string', 'no'],
    ['a number', 3]
  ])('survives an answer of %s and says the library could not be searched', async (_n, answer) => {
    const { input, pending, props } = setup()
    await search(input, pending, 'sett', answer)
    expect(titles()).toEqual(['Go to Settings', 'Search Chorus Encore for "sett"'])
    expect(screen.getByText(/Your library could not be searched/)).toBeTruthy()
    await press(input, 'Enter')
    expect(props.onNavigate.mock.calls).toEqual([['settings']])
  })

  it('survives a rejected read the same way', async () => {
    const { input, pending, props } = setup()
    await type(input, 'sett')
    await wait(LOOKUP_DEBOUNCE_MS)
    pending[0].reject(new Error('the catalog is closed'))
    await wait()
    expect(titles()).toEqual(['Go to Settings', 'Search Chorus Encore for "sett"'])
    expect(screen.getByText(/Your library could not be searched/)).toBeTruthy()
    await press(input, 'ArrowDown')
    await press(input, 'Enter')
    expect(props.onSearchChorus.mock.calls).toEqual([['sett']])
  })

  it('survives a read that throws instead of returning a promise', async () => {
    const { input } = setup({
      searchLibrary: () => {
        throw new Error('no bridge')
      }
    })
    await type(input, 'sett')
    await wait(LOOKUP_DEBOUNCE_MS)
    expect(titles()).toEqual(['Go to Settings', 'Search Chorus Encore for "sett"'])
  })

  it('draws the rows that are charts out of a list that also holds rubbish', async () => {
    const { input, pending } = setup()
    await search(input, pending, 'rush', [null, 7, { path: 3 }, record(), 'x', record(), limelight])
    // The record listed twice is one row: a repeated key would be an error, not a repeat.
    expect(titles()).toEqual(['YYZ', 'Limelight', 'Search Chorus Encore for "rush"'])
    expect(screen.queryByText(/Your library could not be searched/)).toBeNull()
  })

  it('works again on the next search, with the note gone', async () => {
    const { input, pending } = setup()
    await search(input, pending, 'rush', undefined)
    await search(input, pending, 'rush y', [record()])
    expect(titles()).toEqual(['YYZ', 'Search Chorus Encore for "rush y"'])
    expect(screen.queryByText(/Your library could not be searched/)).toBeNull()
  })
})
