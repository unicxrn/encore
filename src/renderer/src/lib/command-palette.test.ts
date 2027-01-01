import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { THEMES } from '../../../shared/settings-defaults'
import {
  CHART_LIMIT,
  CLOSE_LIMIT,
  COMMANDS,
  COMMAND_GROUPS,
  COMMAND_LIMIT,
  LOOKUP_DEBOUNCE_MS,
  POPUP,
  buildSections,
  createLookup,
  editDistance,
  matchCommands,
  moveActive,
  normalizeQuery,
  placePopup,
  readCharts,
  stillMatches,
  words,
  type LookupAnswer,
  type PaletteAction,
  type PaletteContext,
  type PaletteRow
} from './command-palette'
import { SHORTCUTS, SHORTCUT_VIEWS, SHORTCUT_VIEW_LABELS } from './shortcuts'

/**
 * What these can and cannot check.
 *
 * Everything here is arithmetic on strings and on the order of promises, which is the part of a
 * palette that is wrong long before it looks wrong: which rows a word finds, which answer is
 * allowed to land, where a key moves the highlight. None of it needs a DOM and none of it has
 * one. What the palette looks like, whether its list fits a window and whether a long title
 * ellipsises are measured by scripts/measure-command-palette.mjs in a real engine.
 */

const ready: PaletteContext = {
  canLaunchGame: true,
  gameChosen: true,
  yargChosen: true,
  hasLibraryFolder: true,
  scanning: false,
  theme: 'violet',
  canImport: true
}

const titles = (text: string): string[] => matchCommands(text).exact.map((c) => c.title)
const near = (text: string): string[] => matchCommands(text).close.map((c) => c.title)

const chart = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  path: '/library/Rush - YYZ',
  chartType: 'folder',
  name: 'YYZ',
  artist: 'Rush',
  album: 'Moving Pictures',
  charter: 'Harmonix',
  albumArtMd5: 'a'.repeat(32),
  ...over
})

describe('the command list', () => {
  it('holds every command the palette is specified to run', () => {
    expect(COMMANDS.map((c) => c.title)).toEqual([
      'Launch Clone Hero',
      'Launch YARG',
      'Surprise me',
      'Scan library',
      'Import charts',
      'Open library folder',
      'Go to Home',
      'Go to Discover',
      'Go to Explore',
      'Go to Library',
      'Go to Setlists',
      'Go to Insights',
      'Go to Health',
      'Go to Asset Studio',
      'Go to Metadata',
      'Go to Settings',
      'Switch to Violet theme',
      'Switch to Midnight theme',
      'Switch to Light theme',
      'Show keyboard shortcuts',
      "What's new",
      'Check for updates'
    ])
  })

  it('gives every command an id of its own, a group the palette lists and something to do', () => {
    expect(new Set(COMMANDS.map((c) => c.id)).size).toBe(COMMANDS.length)
    for (const command of COMMANDS) {
      expect(COMMAND_GROUPS, command.id).toContain(command.group)
      expect(command.title.trim(), command.id).not.toBe('')
      expect(command.keywords.length, command.id).toBeGreaterThan(0)
    }
  })

  it('reaches the ten destinations in sidebar order, under the names the sidebar draws', () => {
    const go = COMMANDS.filter((c) => c.run.kind === 'navigate')
    expect(go.map((c) => (c.run.kind === 'navigate' ? c.run.view : null))).toEqual([
      ...SHORTCUT_VIEWS
    ])
    expect(go.map((c) => c.title)).toEqual(
      SHORTCUT_VIEWS.map((view) => `Go to ${SHORTCUT_VIEW_LABELS[view]}`)
    )
  })

  it('offers each theme the settings do, once', () => {
    const themes = COMMANDS.flatMap((c) => (c.run.kind === 'theme' ? [c.run.theme] : []))
    expect([...themes].sort()).toEqual([...THEMES].sort())
  })

  it('names each action exactly once, so no handler in App is unreachable', () => {
    const actions = COMMANDS.flatMap((c) => (c.run.kind === 'action' ? [c.run.action] : []))
    const every: PaletteAction[] = [
      'launchGame',
      'launchYarg',
      'surpriseMe',
      'scanLibrary',
      'importCharts',
      'openLibraryFolder',
      'showShortcuts',
      'whatsNew',
      'checkUpdates'
    ]
    expect([...actions].sort()).toEqual([...every].sort())
  })

  /**
   * The palette prints a key beside a command, and the app binds keys in shortcuts.ts. If the
   * two were typed separately they could disagree, so the palette reads the binding. This is
   * what holds it to that: every key it prints is one the matcher implements, for that command.
   */
  it('prints only the keys the app binds, each beside the command it runs', () => {
    for (const command of COMMANDS) {
      const id =
        command.run.kind === 'navigate'
          ? `go:${command.run.view}`
          : command.id === 'show-shortcuts'
            ? 'show-shortcuts'
            : null
      const bound = SHORTCUTS.find((spec) => spec.id === id)?.keys ?? null
      expect(command.shortcut, command.id).toBe(bound)
    }
    expect(COMMANDS.find((c) => c.id === 'go:home')?.shortcut).toBe('Mod 1')
    expect(COMMANDS.find((c) => c.id === 'go:settings')?.shortcut).toBe('Mod ,')
    expect(COMMANDS.find((c) => c.id === 'show-shortcuts')?.shortcut).toBe('?')
  })
})

describe('words and queries', () => {
  it('lowercases, drops accents and apostrophes, and splits on everything else', () => {
    expect(words("What's NEW")).toEqual(['whats', 'new'])
    expect(words('Motörhead - Ace of Spades (2x)')).toEqual([
      'motorhead',
      'ace',
      'of',
      'spades',
      '2x'
    ])
    expect(words('  ')).toEqual([])
  })

  it('keeps letters of every script, so a title that is not Latin still has words', () => {
    expect(words('東京 事変')).toEqual(['東京', '事変'])
  })

  it('normalises a query without changing what it says', () => {
    expect(normalizeQuery('  through   the fire ')).toBe('through the fire')
    expect(normalizeQuery('   ')).toBe('')
  })

  it('counts a swap of two neighbours as one edit', () => {
    expect(editDistance('light', 'light')).toBe(0)
    expect(editDistance('ligth', 'light')).toBe(1)
    expect(editDistance('setings', 'settings')).toBe(1)
    expect(editDistance('lunch', 'launch')).toBe(1)
    expect(editDistance('home', 'hero')).toBe(3)
    expect(editDistance('', 'abc')).toBe(3)
  })
})

describe('matching commands', () => {
  it('ignores case', () => {
    expect(titles('SETTINGS')).toEqual(titles('settings'))
    expect(titles('Scan Library')[0]).toBe('Scan library')
  })

  it('finds a command from the start of any word of its name', () => {
    expect(titles('sett')).toEqual(['Go to Settings'])
    expect(titles('stud')).toEqual(['Go to Asset Studio'])
    expect(titles('lau')).toEqual(['Launch Clone Hero', 'Launch YARG'])
    expect(titles('hero')).toEqual(['Launch Clone Hero'])
    expect(titles('yarg')).toEqual(['Launch YARG'])
  })

  it('needs every typed word to fit, in any order', () => {
    expect(titles('go to settings')).toEqual(['Go to Settings'])
    expect(titles('theme light')).toEqual(['Switch to Light theme'])
    expect(titles('light theme')).toEqual(['Switch to Light theme'])
    expect(titles('library scan')).toEqual(['Scan library'])
    expect(titles('settings banana')).toEqual([])
  })

  it('treats an apostrophe as nothing, so both spellings find the same row', () => {
    expect(titles("what's new")).toEqual(["What's new"])
    expect(titles('whats new')).toEqual(["What's new"])
  })

  it('answers to synonyms, including the names three views used to have', () => {
    expect(titles('installed')).toEqual(['Go to Library'])
    expect(titles('statistics')).toEqual(['Go to Insights'])
    expect(titles('issues')).toEqual(['Go to Health'])
    expect(titles('play')[0]).toBe('Launch Clone Hero')
    expect(titles('random')).toEqual(['Surprise me'])
    expect(titles('changelog')).toEqual(["What's new"])
    expect(titles('upgrade')).toEqual(['Check for updates'])
    expect(titles('preferences')).toEqual(['Go to Settings'])
    expect(titles('hotkeys')).toEqual(['Show keyboard shortcuts'])
    expect(titles('rescan')).toEqual(['Scan library'])
    expect(titles('zip')).toEqual(['Import charts'])
    expect(titles('dark')).toEqual(['Switch to Violet theme', 'Switch to Midnight theme'])
  })

  it('puts the command whose name was typed in full above the ones that merely contain it', () => {
    expect(titles('library')).toEqual(['Go to Library', 'Scan library', 'Open library folder'])
    expect(titles('home')[0]).toBe('Go to Home')
    expect(titles('light')[0]).toBe('Switch to Light theme')
  })

  it('ranks the name above the verb, and the name above a synonym', () => {
    // "s" starts a word in a dozen commands. The ones named with it come before "Switch to",
    // which only has it in the verb, and before Launch, which only answers to "start".
    const all = matchCommands('s').exact.map((c) => c.title)
    expect(all.indexOf('Scan library')).toBeLessThan(all.indexOf('Switch to Violet theme'))
    expect(all.indexOf('Go to Settings')).toBeLessThan(all.indexOf('Switch to Violet theme'))
    expect(all.indexOf('Switch to Violet theme')).toBeLessThan(all.indexOf('Launch Clone Hero'))
  })

  it('breaks ties in list order, so the order is a function of the text', () => {
    expect(titles('theme')).toEqual([
      'Switch to Violet theme',
      'Switch to Midnight theme',
      'Switch to Light theme'
    ])
    expect(titles('go')).toEqual(SHORTCUT_VIEWS.map((v) => `Go to ${SHORTCUT_VIEW_LABELS[v]}`))
  })

  /**
   * The rule that the list never reorders under the cursor starts here: for one text there is
   * one order. Asked a hundred times, with other texts asked in between, it does not move.
   */
  it('gives the same rows in the same order however often it is asked', () => {
    const first = matchCommands('s')
    for (let i = 0; i < 100; i++) {
      matchCommands(['li', 'theme', 'go', 'x'][i % 4])
      const again = matchCommands('s')
      expect(again.exact.map((c) => c.id)).toEqual(first.exact.map((c) => c.id))
      expect(again.close.map((c) => c.id)).toEqual(first.close.map((c) => c.id))
    }
  })

  it('forgives a small typo in a command name, as a near miss and never as a match', () => {
    for (const [typed, title] of [
      ['setings', 'Go to Settings'],
      ['settigns', 'Go to Settings'],
      ['ligth', 'Switch to Light theme'],
      ['libary', 'Go to Library'],
      ['luanch', 'Launch Clone Hero'],
      ['midnigt', 'Switch to Midnight theme'],
      ['shorcuts', 'Show keyboard shortcuts'],
      ['exlpore', 'Go to Explore'],
      ['insihgts', 'Go to Insights'],
      ['updtes', 'Check for updates']
    ]) {
      expect(near(typed), typed).toContain(title)
      expect(titles(typed), typed).toEqual([])
    }
  })

  it('forgives a typo in a word that is still being typed', () => {
    expect(near('setin')).toContain('Go to Settings')
    expect(near('midnig')).toEqual([])
    expect(titles('midnig')).toEqual(['Switch to Midnight theme'])
  })

  it('forgives one word of several and still needs the rest to fit', () => {
    expect(near('ligth theme')).toEqual(['Switch to Light theme'])
    expect(near('ligth banana')).toEqual([])
  })

  /**
   * "lunch" is one edit from "launch". It is offered under the Chorus row and is never the row
   * Enter takes, which is the difference between a field that forgives a typo and one that
   * starts the game because somebody searched for a song.
   */
  it('never promotes a guess: an ordinary word one edit from a command is a near miss', () => {
    expect(titles('lunch')).toEqual([])
    expect(near('lunch')).toEqual(['Launch Clone Hero', 'Launch YARG'])
    expect(titles('scar')).toEqual([])
  })

  it('does not forgive a word too short to mean it, or one whose first letter is wrong', () => {
    expect(near('sat')).toEqual([])
    expect(near('hom')).toEqual([])
    expect(near('aunch')).toEqual([])
    expect(near('zettings')).toEqual([])
  })

  it('never forgives a typo against a synonym, only against the name', () => {
    expect(near('plya')).toEqual([])
    expect(near('rnadom')).toEqual([])
    expect(near('changelgo')).toEqual([])
  })

  it('finds nothing for a song, and nothing for no words at all', () => {
    expect(matchCommands('metallica')).toEqual({ exact: [], close: [] })
    expect(matchCommands('through the fire and flames')).toEqual({ exact: [], close: [] })
    expect(matchCommands('')).toEqual({ exact: [], close: [] })
    expect(matchCommands(' !!! ')).toEqual({ exact: [], close: [] })
  })
})

describe('reading a catalog answer', () => {
  it('reads what a row draws and keeps the record for the chart panel', () => {
    const record = chart({ name: '<color=#f00>YYZ</color>', charter: '<b>Harmonix</b>' })
    const [read] = readCharts([record])
    expect(read.name).toBe('YYZ')
    expect(read.artist).toBe('Rush')
    expect(read.charter).toBe('Harmonix')
    expect(read.artMd5).toBe('a'.repeat(32))
    // The same object, not a copy: the panel is handed the catalog's record as it arrived.
    expect(read.record).toBe(record)
  })

  it('names a chart with no title by its folder, and one with no cover by nothing', () => {
    const [read] = readCharts([chart({ name: null, albumArtMd5: '' })])
    expect(read.name).toBe('Rush - YYZ')
    expect(read.artMd5).toBeNull()
    expect(readCharts([chart({ artist: undefined, charter: null })])[0].artist).toBe('')
  })

  /**
   * The failure this exists for. A read that answers with the wrong shape must cost the palette
   * its chart rows and nothing more: every one of these was a throw before the check.
   */
  it('answers with no charts for anything that is not a list', () => {
    for (const answer of [undefined, null, 0, 'charts', {}, { length: 3 }, () => []]) {
      expect(readCharts(answer)).toEqual([])
    }
  })

  it('leaves out a row that is not a chart and keeps the ones beside it', () => {
    const bomb = Object.defineProperty({}, 'path', {
      get() {
        throw new Error('a getter that throws')
      }
    })
    const read = readCharts([
      null,
      undefined,
      42,
      'a row',
      [],
      {},
      bomb,
      chart({ path: '' }),
      chart({ path: 7 }),
      chart({ chartType: 'zip' }),
      chart({ name: 12 }),
      chart({ artist: ['Rush'] }),
      chart({ charter: {} }),
      chart({ album: 1981 }),
      chart({ albumArtMd5: 5 }),
      chart({ path: '/library/the one that is fine' })
    ])
    expect(read.map((c) => c.path)).toEqual(['/library/the one that is fine'])
  })

  it('lists a path once, because the rows are keyed by it', () => {
    const read = readCharts([chart(), chart({ name: 'YYZ again' }), chart({ path: '/other' })])
    expect(read.map((c) => c.path)).toEqual(['/library/Rush - YYZ', '/other'])
    expect(read[0].name).toBe('YYZ')
  })

  it('stops at the limit, counting only rows it kept', () => {
    const many = Array.from({ length: 30 }, (_, i) => (i % 2 ? chart({ path: `/c/${i}` }) : null))
    expect(readCharts(many)).toHaveLength(CHART_LIMIT)
    expect(readCharts(many, 3).map((c) => c.path)).toEqual(['/c/1', '/c/3', '/c/5'])
  })
})

describe('charts between a keystroke and its answer', () => {
  const [yyz] = readCharts([chart()])

  it('keeps a chart whose title, artist, album or charter still starts every typed word', () => {
    expect(stillMatches(yyz, 'yy')).toBe(true)
    expect(stillMatches(yyz, 'RUSH yyz')).toBe(true)
    expect(stillMatches(yyz, 'moving pic')).toBe(true)
    expect(stillMatches(yyz, 'harm')).toBe(true)
  })

  it('drops one that no longer fits, and everything when there are no words to judge by', () => {
    expect(stillMatches(yyz, 'yyzz')).toBe(false)
    expect(stillMatches(yyz, 'rush tom sawyer')).toBe(false)
    expect(stillMatches(yyz, 'ush')).toBe(false)
    expect(stillMatches(yyz, '   ')).toBe(false)
  })
})

describe('the rows', () => {
  const charts = readCharts([
    chart(),
    chart({ path: '/library/Rush - Limelight', name: 'Limelight' })
  ])
  const sections = (
    text: string,
    over: Partial<PaletteContext> = {},
    answer: { charts?: typeof charts; chartsFor?: string } = {}
  ): ReturnType<typeof buildSections> =>
    buildSections({
      text,
      charts: answer.charts ?? [],
      chartsFor: answer.chartsFor ?? normalizeQuery(text),
      context: { ...ready, ...over }
    })
  const flat = (found: ReturnType<typeof buildSections>): PaletteRow[] =>
    found.flatMap((s) => s.rows)
  const command = (found: ReturnType<typeof buildSections>, id: string): PaletteRow | undefined =>
    flat(found).find((row) => row.id === `command:${id}`)

  describe('on Explore', () => {
    it('leads with the Chorus row, so Enter on a fresh term searches for it', () => {
      const found = sections('settings', { onExplore: true }, { charts, chartsFor: 'settings' })
      expect(flat(found)[0]).toEqual({ kind: 'chorus', id: 'chorus', text: 'settings' })
      // Still one Chorus row, and the command it would otherwise have sat under is still there.
      expect(flat(found).filter((row) => row.kind === 'chorus')).toHaveLength(1)
      expect(command(found, 'go:settings')).toBeDefined()
    })

    it('leaves the Chorus row under the library and the commands everywhere else', () => {
      const found = sections('settings', { onExplore: false }, { charts, chartsFor: 'settings' })
      expect(flat(found)[0].kind).not.toBe('chorus')
      expect(flat(found).filter((row) => row.kind === 'chorus')).toHaveLength(1)
    })
  })

  describe('with nothing typed', () => {
    it('lists every command, grouped, with what people open Encore to do first', () => {
      const found = sections('')
      expect(found.map((s) => s.label)).toEqual([...COMMAND_GROUPS])
      expect(
        flat(found).map((row) => (row.kind === 'command' ? row.command.id : row.kind))
      ).toEqual(COMMANDS.map((c) => c.id))
      expect(flat(found)[0].id).toBe('command:launch-game')
    })

    it('lists no chart and no Chorus row, even holding an answer from before', () => {
      const found = sections('  ', {}, { charts, chartsFor: 'rush' })
      expect(flat(found).every((row) => row.kind === 'command')).toBe(true)
    })
  })

  describe('with something typed', () => {
    it('orders the sections library, commands, Chorus, near misses', () => {
      const [lib] = readCharts([chart({ path: '/library/Setings', name: 'Setings Sun' })])
      // One text that fills all four: a chart, a command it names ("set" would, this needs the
      // typo), the Chorus row and a near miss.
      const found = sections('setings', {}, { charts: [lib] })
      expect(found.map((s) => s.id)).toEqual(['library', 'chorus', 'close'])
      const both = sections('light', {}, { charts: [lib] })
      expect(both.map((s) => s.id)).toEqual(['library', 'commands', 'chorus'])
      expect(both.map((s) => s.label)).toEqual(['In your library', 'Commands', 'Chorus Encore'])
    })

    it('always has exactly one Chorus row, carrying the text as the library was asked for it', () => {
      for (const text of ['metallica', 'settings', '  through   the fire ', '!!!']) {
        const chorus = flat(sections(text)).filter((row) => row.kind === 'chorus')
        expect(chorus).toHaveLength(1)
        expect(chorus[0].kind === 'chorus' && chorus[0].text).toBe(normalizeQuery(text))
      }
    })

    it('makes the Chorus row the first row only when nothing local matched', () => {
      expect(flat(sections('metallica'))[0].kind).toBe('chorus')
      expect(flat(sections('settings'))[0].id).toBe('command:go:settings')
      expect(flat(sections('rush', {}, { charts }))[0].id).toBe('chart:/library/Rush - YYZ')
    })

    it('lists near misses only when the text names no command outright', () => {
      // "sett" is one letter from the start of Setlists, and the matcher says so.
      expect(matchCommands('sett').close.map((c) => c.id)).toContain('go:setlists')
      expect(sections('sett').map((s) => s.id)).toEqual(['commands', 'chorus'])
    })

    it('puts a near miss under the Chorus row, so a guess is never what Enter takes', () => {
      const rows = flat(sections('lunch'))
      expect(rows.map((row) => row.id)).toEqual([
        'chorus',
        'command:launch-game',
        'command:launch-yarg'
      ])
    })

    it('shows the answer it holds when the answer is for this text', () => {
      const rows = flat(sections('rush', {}, { charts }))
      expect(rows.filter((row) => row.kind === 'chart').map((row) => row.id)).toEqual([
        'chart:/library/Rush - YYZ',
        'chart:/library/Rush - Limelight'
      ])
    })

    it('filters an answer for older text down to what still fits, until the new one lands', () => {
      const stale = { charts, chartsFor: 'rush' }
      const ids = (text: string): string[] =>
        flat(sections(text, {}, stale))
          .filter((row) => row.kind === 'chart')
          .map((row) => row.id)
      expect(ids('rush l')).toEqual(['chart:/library/Rush - Limelight'])
      expect(ids('rush x')).toEqual([])
      // A fresh answer is not second-guessed: the catalog's tokenizer is not this one.
      expect(
        flat(sections('zzz', {}, { charts, chartsFor: 'zzz' })).filter((r) => r.kind === 'chart')
      ).toHaveLength(2)
    })

    it('caps each section', () => {
      const many = readCharts(
        Array.from({ length: 30 }, (_, i) => chart({ path: `/c/${i}` })),
        30
      )
      const found = sections('s', {}, { charts: many })
      expect(found.find((s) => s.id === 'library')?.rows).toHaveLength(CHART_LIMIT)
      expect(found.find((s) => s.id === 'commands')?.rows).toHaveLength(COMMAND_LIMIT)
      expect(CLOSE_LIMIT).toBeLessThan(COMMAND_LIMIT)
    })
  })

  describe('a command that cannot run', () => {
    it('says why Launch cannot run with no game chosen, and where that is fixed', () => {
      const row = command(sections('launch', { gameChosen: false }), 'launch-game')
      expect(row?.kind === 'command' && row.blocked).toEqual({
        reason: 'No game chosen yet. Opens Settings to pick it.',
        fix: 'settings'
      })
      // Still a row, and still where its name puts it: blocked is not hidden.
      expect(flat(sections('launch', { gameChosen: false }))[0].id).toBe('command:launch-game')
    })

    it('leaves Launch out where Encore cannot start the game at all', () => {
      expect(command(sections('', { canLaunchGame: false }), 'launch-game')).toBeUndefined()
      expect(command(sections('launch', { canLaunchGame: false }), 'launch-game')).toBeUndefined()
    })

    it('sends the three library commands to Settings while there is no library folder', () => {
      const found = sections('', { hasLibraryFolder: false })
      for (const id of ['scan-library', 'import-charts', 'open-library-folder']) {
        const row = command(found, id)
        expect(row?.kind === 'command' && row.blocked, id).toEqual({
          reason: 'No library folder yet. Opens Settings to add one.',
          fix: 'settings'
        })
      }
    })

    it('sends Scan to Home while a scan is running, where the scan is', () => {
      const row = command(sections('', { scanning: true }), 'scan-library')
      expect(row?.kind === 'command' && row.blocked).toEqual({
        reason: 'A scan is already running. Opens Home to watch it.',
        fix: 'home'
      })
    })

    it('leaves Import out of a build that cannot import', () => {
      expect(command(sections('', { canImport: false }), 'import-charts')).toBeUndefined()
      expect(command(sections('', { canImport: true }), 'import-charts')).toBeDefined()
    })

    it('sends Launch YARG to Settings until a program is chosen, and hides it where no game starts', () => {
      const unset = command(sections('', { yargChosen: false }), 'launch-yarg')
      expect(unset?.kind === 'command' && unset.blocked).toEqual({
        reason: 'YARG is not chosen yet. Opens Settings to pick it.',
        fix: 'settings'
      })
      // A record from before 0.5 has no such field, and no field is not a chosen game.
      const absent = command(sections('', { yargChosen: undefined }), 'launch-yarg')
      expect(absent?.kind === 'command' && absent.blocked).not.toBeNull()
      expect(command(sections('', { canLaunchGame: false }), 'launch-yarg')).toBeUndefined()
      // Clone Hero's row does not depend on it.
      const hero = command(sections('', { yargChosen: false }), 'launch-game')
      expect(hero?.kind === 'command' && hero.blocked).toBeNull()
    })

    it('blocks nothing when everything is in place', () => {
      for (const row of flat(sections(''))) {
        expect(row.kind === 'command' && row.blocked, row.id).toBeNull()
      }
    })

    it('marks the theme in use rather than hiding it', () => {
      const found = sections('', { theme: 'midnight' })
      const current = flat(found).filter((row) => row.kind === 'command' && row.current)
      expect(current.map((row) => row.id)).toEqual(['command:theme:midnight'])
    })
  })
})

describe('moving the highlight', () => {
  const ids = ['a', 'b', 'c']

  it('steps down and up', () => {
    expect(moveActive(ids, 'a', 'next')).toBe('b')
    expect(moveActive(ids, 'c', 'prev')).toBe('b')
  })

  it('wraps at both ends', () => {
    expect(moveActive(ids, 'c', 'next')).toBe('a')
    expect(moveActive(ids, 'a', 'prev')).toBe('c')
  })

  it('goes to the ends', () => {
    expect(moveActive(ids, 'b', 'first')).toBe('a')
    expect(moveActive(ids, 'b', 'last')).toBe('c')
  })

  it('counts a highlight nobody has moved as being on the first row', () => {
    expect(moveActive(ids, null, 'next')).toBe('b')
    expect(moveActive(ids, null, 'prev')).toBe('c')
    expect(moveActive(ids, 'gone', 'next')).toBe('b')
  })

  it('has nowhere to go in an empty list, and stays put in a list of one', () => {
    expect(moveActive([], 'a', 'next')).toBeNull()
    expect(moveActive(['only'], 'only', 'next')).toBe('only')
    expect(moveActive(['only'], 'only', 'prev')).toBe('only')
  })
})

describe('the library lookup', () => {
  /** A read whose answer the test decides the moment of. */
  interface Pending {
    text: string
    limit: number
    resolve: (value: unknown) => void
    reject: (reason: unknown) => void
  }

  let asked: Pending[]
  let answers: LookupAnswer[]
  const search = (text: string, limit: number): Promise<unknown> =>
    new Promise((resolve, reject) => asked.push({ text, limit, resolve, reject }))
  const paths = (answer: LookupAnswer): string[] => answer.charts.map((c) => c.path)
  /** Let every promise that can settle, settle. */
  const drain = async (): Promise<void> => {
    await vi.advanceTimersByTimeAsync(0)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    asked = []
    answers = []
  })
  afterEach(() => vi.useRealTimers())

  const make = (): ReturnType<typeof createLookup> =>
    createLookup({ search, onAnswer: (answer) => answers.push(answer) })

  it('asks once for a burst of keystrokes, with the text it ended on', async () => {
    const lookup = make()
    for (const text of ['m', 'me', 'met', 'meta', 'metal']) {
      lookup.request(text)
      await vi.advanceTimersByTimeAsync(LOOKUP_DEBOUNCE_MS - 1)
    }
    expect(asked).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(asked.map((a) => a.text)).toEqual(['metal'])
    expect(asked[0].limit).toBe(CHART_LIMIT)
  })

  it('delivers the answer with the text it was asked for', async () => {
    const lookup = make()
    lookup.request('rush')
    await vi.advanceTimersByTimeAsync(LOOKUP_DEBOUNCE_MS)
    asked[0].resolve([chart()])
    await drain()
    expect(answers).toHaveLength(1)
    expect(answers[0].text).toBe('rush')
    expect(answers[0].failed).toBe(false)
    expect(paths(answers[0])).toEqual(['/library/Rush - YYZ'])
  })

  /**
   * The rule. Two reads are in flight and the older one is the slower: it resolves last. If an
   * answer were applied whenever it arrived, the results for "me" would end up under a field
   * that says "metal". Only the newer one is delivered, and the older one is never heard from.
   *
   * Mutation: take `if (mine !== turn) return` out of the resolve path in createLookup and this
   * fails with two answers, the last of them for "me".
   */
  it('lets a slow answer for an old query land after a newer one and changes nothing', async () => {
    const lookup = make()
    lookup.request('me')
    await vi.advanceTimersByTimeAsync(LOOKUP_DEBOUNCE_MS)
    lookup.request('metal')
    await vi.advanceTimersByTimeAsync(LOOKUP_DEBOUNCE_MS)
    expect(asked.map((a) => a.text)).toEqual(['me', 'metal'])

    asked[1].resolve([chart({ path: '/newer' })])
    await drain()
    asked[0].resolve([chart({ path: '/older' })])
    await drain()

    expect(answers.map((a) => a.text)).toEqual(['metal'])
    expect(paths(answers[0])).toEqual(['/newer'])
  })

  it('disowns the old answer even when it is the first to arrive', async () => {
    const lookup = make()
    lookup.request('me')
    await vi.advanceTimersByTimeAsync(LOOKUP_DEBOUNCE_MS)
    lookup.request('metal')
    await vi.advanceTimersByTimeAsync(LOOKUP_DEBOUNCE_MS)

    asked[0].resolve([chart({ path: '/older' })])
    await drain()
    expect(answers).toEqual([])
    asked[1].resolve([chart({ path: '/newer' })])
    await drain()
    expect(answers.map((a) => a.text)).toEqual(['metal'])
  })

  /**
   * The gap an "is this the latest request issued" check leaves open. The text has changed, so
   * the old answer is already wrong, but its replacement is still waiting out the debounce and
   * has not been asked for. The turn is taken at `request`, not when the read goes out, so the
   * old answer is disowned from the keystroke on.
   */
  it('disowns an answer that lands while its replacement is still waiting to be asked', async () => {
    const lookup = make()
    lookup.request('me')
    await vi.advanceTimersByTimeAsync(LOOKUP_DEBOUNCE_MS)
    lookup.request('metal')
    asked[0].resolve([chart({ path: '/older' })])
    await drain()
    expect(answers).toEqual([])
    expect(asked).toHaveLength(1)
  })

  it('disowns a rejection the same way', async () => {
    const lookup = make()
    lookup.request('me')
    await vi.advanceTimersByTimeAsync(LOOKUP_DEBOUNCE_MS)
    lookup.request('metal')
    await vi.advanceTimersByTimeAsync(LOOKUP_DEBOUNCE_MS)
    asked[0].reject(new Error('slow and broken'))
    await drain()
    expect(answers).toEqual([])
  })

  it('flushes what is waiting, once, and has nothing to flush after', async () => {
    const lookup = make()
    lookup.flush()
    expect(asked).toEqual([])
    lookup.request('rush')
    lookup.flush()
    expect(asked.map((a) => a.text)).toEqual(['rush'])
    lookup.flush()
    await vi.advanceTimersByTimeAsync(LOOKUP_DEBOUNCE_MS * 2)
    expect(asked).toHaveLength(1)
    asked[0].resolve([chart()])
    await drain()
    expect(answers.map((a) => a.text)).toEqual(['rush'])
  })

  it('cancels what is waiting and disowns what is in flight', async () => {
    const lookup = make()
    lookup.request('waiting')
    lookup.cancel()
    await vi.advanceTimersByTimeAsync(LOOKUP_DEBOUNCE_MS * 2)
    expect(asked).toEqual([])

    lookup.request('flying')
    await vi.advanceTimersByTimeAsync(LOOKUP_DEBOUNCE_MS)
    lookup.cancel()
    asked[0].resolve([chart()])
    await drain()
    expect(answers).toEqual([])
  })

  it('answers as failed, with no charts, when the read rejects', async () => {
    const lookup = make()
    lookup.request('rush')
    await vi.advanceTimersByTimeAsync(LOOKUP_DEBOUNCE_MS)
    asked[0].reject(new Error('the catalog is closed'))
    await drain()
    expect(answers).toEqual([{ text: 'rush', charts: [], failed: true }])
  })

  it('answers as failed when the read throws before it returns a promise', async () => {
    const lookup = createLookup({
      search: () => {
        throw new Error('no bridge')
      },
      onAnswer: (answer) => answers.push(answer)
    })
    lookup.request('rush')
    await vi.advanceTimersByTimeAsync(LOOKUP_DEBOUNCE_MS)
    await drain()
    expect(answers).toEqual([{ text: 'rush', charts: [], failed: true }])
  })

  it('answers as failed for a shape that is not a list, and not for a list with bad rows', async () => {
    const lookup = make()
    lookup.request('a')
    await vi.advanceTimersByTimeAsync(LOOKUP_DEBOUNCE_MS)
    asked[0].resolve(undefined)
    await drain()
    lookup.request('b')
    await vi.advanceTimersByTimeAsync(LOOKUP_DEBOUNCE_MS)
    asked[1].resolve([null, chart(), 'junk'])
    await drain()
    expect(answers.map((a) => [a.text, a.failed, a.charts.length])).toEqual([
      ['a', true, 0],
      ['b', false, 1]
    ])
  })

  it('takes a read that answers without a promise', async () => {
    const lookup = createLookup({
      search: () => [chart()],
      onAnswer: (answer) => answers.push(answer)
    })
    lookup.request('rush')
    await vi.advanceTimersByTimeAsync(LOOKUP_DEBOUNCE_MS)
    await drain()
    expect(answers.map((a) => a.charts.length)).toEqual([1])
  })
})

describe('placing the list', () => {
  const field = (left: number, width: number, bottom = 42): Parameters<typeof placePopup>[0] => ({
    left,
    width,
    bottom
  })

  it('hangs straight down from a field with room beside it, at its preferred width', () => {
    expect(placePopup(field(226, 300), { width: 1280, height: 800 })).toEqual({
      left: 0,
      width: POPUP.width,
      maxHeight: POPUP.maxHeight
    })
  })

  it('is as wide as the field when the field is the wider of the two', () => {
    expect(placePopup(field(226, 640), { width: 1920, height: 1080 }).width).toBe(640)
  })

  it('moves left to stay inside the window, and no further than the margin', () => {
    const placed = placePopup(field(700, 200), { width: 960, height: 600 })
    expect(placed.width).toBe(POPUP.width)
    expect(700 + placed.left + placed.width).toBe(960 - POPUP.margin)
    const tight = placePopup(field(8, 200), { width: 400, height: 600 })
    expect(8 + tight.left).toBe(POPUP.margin)
    expect(tight.width).toBe(400 - 2 * POPUP.margin)
  })

  it('never ends up wider than the window or outside it, at any size', () => {
    for (const width of [320, 600, 960, 1280, 1920, 3840]) {
      for (const left of [0, 14, 226, width - 200, width - 20]) {
        for (const fieldWidth of [180, 320, 560]) {
          const placed = placePopup(field(left, fieldWidth), { width, height: 600 })
          const from = left + placed.left
          expect(from, `${width} ${left} ${fieldWidth}`).toBeGreaterThanOrEqual(POPUP.margin)
          expect(from + placed.width, `${width} ${left} ${fieldWidth}`).toBeLessThanOrEqual(
            width - POPUP.margin
          )
        }
      }
    }
  })

  it('is as tall as the window leaves under the field, between its two bounds', () => {
    expect(placePopup(field(0, 300, 42), { width: 1280, height: 600 }).maxHeight).toBe(
      POPUP.maxHeight
    )
    expect(placePopup(field(0, 300, 42), { width: 1280, height: 400 }).maxHeight).toBe(
      400 - 42 - POPUP.gap - POPUP.margin
    )
    expect(placePopup(field(0, 300, 380), { width: 1280, height: 400 }).maxHeight).toBe(
      POPUP.minHeight
    )
  })
})
