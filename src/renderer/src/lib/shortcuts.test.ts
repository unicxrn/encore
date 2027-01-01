import { describe, expect, it } from 'vitest'
import {
  SHORTCUTS,
  SHORTCUT_GROUPS,
  SHORTCUT_DIGITS,
  SHORTCUT_VIEWS,
  isTypingTarget,
  matchShortcut,
  renderKeys,
  type KeyChord
} from './shortcuts'

/** A chord with everything released and nothing focused, overridden per test. */
function chord(over: Partial<KeyChord>): KeyChord {
  return {
    key: '',
    code: '',
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    target: { tagName: 'BODY' },
    ...over
  }
}

const inField = { tagName: 'INPUT' }

describe('isTypingTarget', () => {
  it.each(['INPUT', 'TEXTAREA', 'SELECT'])('claims a focused <%s>', (tagName) => {
    expect(isTypingTarget({ tagName })).toBe(true)
  })

  it('is case-insensitive about the tag name, because XHTML-ish DOMs report lowercase', () => {
    expect(isTypingTarget({ tagName: 'input' })).toBe(true)
  })

  it('claims a contenteditable element whatever it is', () => {
    expect(isTypingTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true)
  })

  it.each(['BODY', 'BUTTON', 'DIV', 'CHART-PREVIEW-PLAYER'])('leaves <%s> alone', (tagName) => {
    expect(isTypingTarget({ tagName })).toBe(false)
  })

  it('survives a target that is not an element at all', () => {
    expect(isTypingTarget(null)).toBe(false)
    expect(isTypingTarget(undefined)).toBe(false)
    // window is the target of a keydown that reaches the listener with nothing focused
    // in some engines, and it has no tagName.
    expect(isTypingTarget({})).toBe(false)
  })
})

describe('matchShortcut: not firing while the user types', () => {
  it('does not play/pause on Space typed into a field', () => {
    expect(matchShortcut(chord({ key: ' ', code: 'Space', target: inField }))).toBeNull()
  })

  it('does not open the sheet on ? typed into a field', () => {
    expect(matchShortcut(chord({ key: '?', shiftKey: true, target: inField }))).toBeNull()
  })

  it('still allows Mod+K from inside a field, since a modifier combo is not text', () => {
    expect(matchShortcut(chord({ key: 'k', code: 'KeyK', ctrlKey: true, target: inField }))).toBe(
      'focus-search'
    )
  })

  it('still allows Escape from inside a field, since no layout types an Escape', () => {
    expect(matchShortcut(chord({ key: 'Escape', target: inField }))).toBe('dismiss')
  })

  it('still allows a view switch from inside a field', () => {
    expect(matchShortcut(chord({ key: '2', code: 'Digit2', ctrlKey: true, target: inField }))).toBe(
      'go:discover'
    )
  })
})

describe('matchShortcut: keys the chart-preview element already owns', () => {
  // The embedded <chart-preview-player> binds Space, arrows, M, F and
  // Escape-while-fullscreen on its host, and those events bubble to window. The app
  // must decline every one of them so the two layers never both act.
  it.each([
    ['ArrowUp', 'ArrowUp'],
    ['ArrowDown', 'ArrowDown'],
    ['ArrowLeft', 'ArrowLeft'],
    ['ArrowRight', 'ArrowRight'],
    ['m', 'KeyM'],
    ['f', 'KeyF']
  ])('declines %s, which the preview binds', (key, code) => {
    expect(matchShortcut(chord({ key, code }))).toBeNull()
  })

  it('declines Space when the preview element itself has focus', () => {
    // The element sets tabindex="0", so a click puts focus on it and its own handler runs.
    expect(
      matchShortcut(chord({ key: ' ', code: 'Space', target: { tagName: 'CHART-PREVIEW-PLAYER' } }))
    ).toBeNull()
  })

  it('declines Space when a button has focus, so Space still activates the button', () => {
    expect(
      matchShortcut(chord({ key: ' ', code: 'Space', target: { tagName: 'BUTTON' } }))
    ).toBeNull()
  })

  it('takes Space only when nothing at all is focused', () => {
    expect(matchShortcut(chord({ key: ' ', code: 'Space' }))).toBe('toggle-play')
  })
})

describe('matchShortcut: the bindings', () => {
  it('focuses search on Ctrl+K and on Cmd+K', () => {
    expect(matchShortcut(chord({ key: 'k', code: 'KeyK', ctrlKey: true }))).toBe('focus-search')
    expect(matchShortcut(chord({ key: 'K', code: 'KeyK', metaKey: true }))).toBe('focus-search')
  })

  it('leaves Ctrl+Shift+K and Ctrl+Alt+K alone', () => {
    expect(
      matchShortcut(chord({ key: 'k', code: 'KeyK', ctrlKey: true, shiftKey: true }))
    ).toBeNull()
    expect(matchShortcut(chord({ key: 'k', code: 'KeyK', ctrlKey: true, altKey: true }))).toBeNull()
  })

  it('maps Mod+1…9 onto the first nine destinations in sidebar order', () => {
    for (const [i, view] of SHORTCUT_VIEWS.slice(0, SHORTCUT_DIGITS).entries()) {
      expect(
        matchShortcut(chord({ key: String(i + 1), code: `Digit${i + 1}`, ctrlKey: true }))
      ).toBe(`go:${view}`)
    }
  })

  // The loop above walks whatever the list holds, so it would pass on a list that had quietly
  // grown another entry or lost one. Ten destinations and nine digits, pinned as numbers.
  it('has one destination more than there are digits, and it is Settings', () => {
    expect(SHORTCUT_VIEWS).toHaveLength(SHORTCUT_DIGITS + 1)
    expect(new Set(SHORTCUT_VIEWS).size).toBe(SHORTCUT_DIGITS + 1)
    expect(SHORTCUT_VIEWS[SHORTCUT_DIGITS]).toBe('settings')
  })

  it('reads the digit off `code`, so AZERTY reaches the views too', () => {
    // On AZERTY the unshifted top-row 1 key produces '&'. A key-based match would
    // leave every view switch unreachable for those users.
    expect(matchShortcut(chord({ key: '&', code: 'Digit1', ctrlKey: true }))).toBe('go:home')
  })

  /**
   * The whole table, written out. The digits are the sidebar read top to bottom: the LIBRARY
   * group, the MAINTAIN group, then Settings in the footer. Each is pinned rather than only the
   * ends, because a view that took a digit it is not drawn at would satisfy the loop above and
   * still be wrong, and eight of these nine moved when Discover took the second row.
   */
  it.each([
    [1, 'home'],
    [2, 'discover'],
    [3, 'browse'],
    [4, 'library'],
    [5, 'setlists'],
    [6, 'stats'],
    [7, 'tools'],
    [8, 'assets'],
    [9, 'metadata']
  ])('reaches the view at position %i, which is %s', (digit, view) => {
    expect(matchShortcut(chord({ key: String(digit), code: `Digit${digit}`, ctrlKey: true }))).toBe(
      `go:${view}`
    )
  })

  // The one row past the digits. Read off `key`, so a layout with its comma elsewhere has it too.
  it('reaches Settings on Mod+comma, wherever the layout keeps the comma', () => {
    for (const code of ['Comma', 'KeyM']) {
      expect(matchShortcut(chord({ key: ',', code, ctrlKey: true }))).toBe('go:settings')
    }
    expect(matchShortcut(chord({ key: ',', code: 'Comma' }))).toBeNull()
  })

  // Duplicates is still a view. It has no row in the sidebar, so it has no place in a list that
  // is the sidebar, and no digit: it is reached from Health.
  it('gives Duplicates no digit, because it is not a sidebar row any more', () => {
    for (let digit = 1; digit <= SHORTCUT_DIGITS; digit++) {
      expect(
        matchShortcut(chord({ key: String(digit), code: `Digit${digit}`, ctrlKey: true }))
      ).not.toBe('go:duplicates')
    }
  })

  it('gives Mod+0 to nobody', () => {
    expect(matchShortcut(chord({ key: '0', code: 'Digit0', ctrlKey: true }))).toBeNull()
  })

  it('opens the sheet on ?', () => {
    expect(matchShortcut(chord({ key: '?', shiftKey: true }))).toBe('show-shortcuts')
  })

  it('dismisses on Escape', () => {
    expect(matchShortcut(chord({ key: 'Escape' }))).toBe('dismiss')
  })

  it('ignores an auto-repeating key, so holding Space does not stutter the player', () => {
    expect(matchShortcut(chord({ key: ' ', code: 'Space', repeat: true }))).toBeNull()
  })

  it('ignores a chord pressed mid-IME-composition', () => {
    expect(matchShortcut(chord({ key: ' ', code: 'Space', isComposing: true }))).toBeNull()
  })

  it('claims no bare letter, so typing into an unfocused view is never a command', () => {
    for (const key of 'abcdefghijklmnopqrstuvwxyz') {
      expect(matchShortcut(chord({ key, code: `Key${key.toUpperCase()}` }))).toBeNull()
    }
  })
})

describe('the sheet is generated from the bindings', () => {
  // Every view, since each has a chord. A sheet row for a view with none would print
  // a shortcut with nothing to press, which is worse than leaving it off a list of shortcuts.
  it('lists every shortcut matchShortcut can return, and nothing it cannot', () => {
    const listed = new Set(SHORTCUTS.map((s) => s.id))
    const expected = new Set<string>([
      'focus-search',
      'toggle-play',
      'dismiss',
      'show-shortcuts',
      ...SHORTCUT_VIEWS.map((v) => `go:${v}`)
    ])
    expect(listed).toEqual(expected)
  })

  it('puts every entry in a group the sheet renders', () => {
    for (const spec of SHORTCUTS) expect(SHORTCUT_GROUPS).toContain(spec.group)
  })

  it('names the views the way the sidebar does, not by their view ids', () => {
    const what = SHORTCUTS.filter((s) => s.id.startsWith('go:')).map((s) => s.what)
    expect(what).toEqual([
      'Go to Home',
      'Go to Discover',
      'Go to Explore',
      'Go to Library',
      'Go to Setlists',
      'Go to Insights',
      'Go to Health',
      'Go to Asset Studio',
      'Go to Metadata',
      'Go to Settings'
    ])
    // The three names the sidebar no longer uses, and the view with no row. A sheet that still
    // said any of them would be sending the user to look for a row that is not there.
    for (const gone of ['Installed', 'Statistics', 'Issues', 'Duplicates', 'tools']) {
      expect(what).not.toContain(`Go to ${gone}`)
    }
  })
})

describe('renderKeys', () => {
  it('spells Mod as Ctrl off macOS', () => {
    expect(renderKeys('Mod K', 'Linux x86_64')).toEqual(['Ctrl', 'K'])
    expect(renderKeys('Mod 3', 'Win32')).toEqual(['Ctrl', '3'])
  })

  it('spells Mod as ⌘ on macOS', () => {
    expect(renderKeys('Mod K', 'MacIntel')).toEqual(['⌘', 'K'])
  })

  it('leaves a chord with no Mod alone', () => {
    expect(renderKeys('Esc', 'Linux x86_64')).toEqual(['Esc'])
  })
})
