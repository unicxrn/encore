import { get, writable } from 'svelte/store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '../../../../shared/schemas'
import { defaultSettings } from '../../../../shared/settings-defaults'
import {
  ALL_GAMES,
  canLaunchGames,
  chosenGames,
  gamesChosenIn,
  launchGame,
  type LaunchOutcome
} from './games'
import { settings } from './settings'

const CLONE_HERO = '/opt/clonehero/clonehero'
const YARG = '/home/u/YARC/YARG Installs/0d2f/installation/YARG'

/** The bridge as this store sees it: this project runs under node, where there is no window. */
function stub(
  gameLaunch: (game?: string) => Promise<void> = () => Promise.resolve(),
  platform = 'linux'
): ReturnType<typeof vi.fn> {
  const launch = vi.fn(gameLaunch)
  ;(globalThis as Record<string, unknown>).window = { encore: { gameLaunch: launch, platform } }
  return launch
}

const withPaths = (paths: Partial<Settings>): void =>
  settings.set({ ...defaultSettings(), ...paths })

const ids = (games: { id: string }[]): string[] => games.map((game) => game.id)

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window
  settings.set(defaultSettings())
})

describe('the games Encore knows', () => {
  it('lists Clone Hero then YARG, each with the words a launch control says', () => {
    expect(ALL_GAMES).toEqual([
      { id: 'cloneHero', name: 'Clone Hero', launchLabel: 'Launch Clone Hero' },
      { id: 'yarg', name: 'YARG', launchLabel: 'Launch YARG' }
    ])
  })
})

describe('chosenGames', () => {
  it('is empty until a program has been chosen, which is where everybody starts', () => {
    expect(get(chosenGames)).toEqual([])
  })

  it('holds the one game that is set, whichever it is', () => {
    withPaths({ gamePath: CLONE_HERO })
    expect(ids(get(chosenGames))).toEqual(['cloneHero'])

    withPaths({ yargPath: YARG })
    expect(ids(get(chosenGames))).toEqual(['yarg'])
    expect(get(chosenGames)[0].launchLabel).toBe('Launch YARG')
  })

  it('holds both, Clone Hero first, when both are set', () => {
    withPaths({ gamePath: CLONE_HERO, yargPath: YARG })
    expect(ids(get(chosenGames))).toEqual(['cloneHero', 'yarg'])
  })

  it('follows the setting when a path is forgotten', () => {
    withPaths({ gamePath: CLONE_HERO, yargPath: YARG })
    withPaths({ gamePath: CLONE_HERO, yargPath: '' })
    expect(ids(get(chosenGames))).toEqual(['cloneHero'])
  })
})

/**
 * A settings record that does not have the field.
 *
 * Not hypothetical: every offscreen harness in scripts/ answers `settingsGet` with a record
 * written before `yargPath` existed, and `initSettings` checks only that the record is an object
 * with a list of folders. `undefined !== ''` is true, so a rule written as "the path is not
 * empty" would call YARG chosen for all of them.
 *
 * Mutation: `path !== ''` in place of the string check fails the first three.
 */
describe('gamesChosenIn: a record that is not what it should be', () => {
  it.each([
    ['a record from before the field existed', { libraryFolders: [], gamePath: '' }],
    ['a path that is null', { gamePath: null, yargPath: null }],
    ['a path that is a number', { gamePath: 0, yargPath: 7 }],
    ['a path that is only spaces', { gamePath: '  ', yargPath: '\t' }],
    ['an empty record', {}]
  ])('calls nothing chosen for %s', (_what, record) => {
    expect(gamesChosenIn(record)).toEqual([])
  })

  it.each([
    ['nothing at all', undefined],
    ['null', null],
    ['a string', 'gamePath'],
    ['a list', [CLONE_HERO, YARG]]
  ])('calls nothing chosen for %s, and does not throw', (_what, record) => {
    expect(gamesChosenIn(record)).toEqual([])
  })

  it('still finds Clone Hero in a record that has never heard of YARG', () => {
    expect(ids(gamesChosenIn({ libraryFolders: [], gamePath: CLONE_HERO }))).toEqual(['cloneHero'])
  })

  /**
   * The derived store reads the record inside a store notification, and an exception escaping
   * one stops every store in the renderer (stores/duplicates.ts). So the bad records go through
   * the store itself, with a subscriber held, and a canary says whether stores still notify.
   */
  it('leaves every other store working when the settings store is handed one of them', () => {
    const stop = chosenGames.subscribe(() => {})
    for (const bad of [undefined, null, 'x', { gamePath: 7 }, {}]) {
      settings.set(bad as unknown as Settings)
      expect(get(chosenGames)).toEqual([])
    }
    stop()

    const canary = writable(0)
    let heard = 0
    const stopCanary = canary.subscribe((v) => (heard = v))
    canary.set(7)
    stopCanary()
    expect(heard).toBe(7)
  })
})

describe('canLaunchGames', () => {
  it('is true on Linux and Windows and false on macOS', () => {
    stub(undefined, 'linux')
    expect(canLaunchGames()).toBe(true)
    stub(undefined, 'win32')
    expect(canLaunchGames()).toBe(true)
    stub(undefined, 'darwin')
    expect(canLaunchGames()).toBe(false)
  })
})

describe('launchGame', () => {
  it('asks main for the game by name, and never hands it a path', async () => {
    withPaths({ gamePath: CLONE_HERO, yargPath: YARG })
    const launch = stub()

    expect(await launchGame('yarg')).toEqual({ kind: 'started' })
    expect(launch).toHaveBeenLastCalledWith('yarg')
    expect(await launchGame('cloneHero')).toEqual({ kind: 'started' })
    expect(launch).toHaveBeenLastCalledWith('cloneHero')

    for (const call of launch.mock.calls) {
      expect(call).toHaveLength(1)
      expect(call[0]).not.toContain('/')
    }
  })

  /**
   * An unset game is not asked of main at all: the answer to "start a thing Encore has no
   * program for" is the screen where one is chosen, and that is the caller's to open.
   *
   * Mutation: dropping the check sends the launch, and the first expectation fails.
   */
  it('says the game is unset without asking main, for each game on its own', async () => {
    const launch = stub()
    expect(await launchGame('cloneHero')).toEqual({ kind: 'unset' })
    expect(await launchGame('yarg')).toEqual({ kind: 'unset' })

    // One set does not make the other set.
    withPaths({ gamePath: CLONE_HERO })
    expect(await launchGame('yarg')).toEqual({ kind: 'unset' })
    expect(launch).not.toHaveBeenCalled()

    expect(await launchGame('cloneHero')).toEqual({ kind: 'started' })
    expect(launch).toHaveBeenCalledTimes(1)
  })

  it("hands main's refusal back as the sentence to show, and does not throw", async () => {
    withPaths({ yargPath: YARG })
    stub(() => Promise.reject(new Error(`There is nothing at ${YARG}.`)))

    const outcome: LaunchOutcome = await launchGame('yarg')
    expect(outcome).toEqual({ kind: 'refused', message: `There is nothing at ${YARG}.` })
  })

  it('makes a sentence of a rejection that is not an Error', async () => {
    withPaths({ gamePath: CLONE_HERO })
    stub(() => Promise.reject('spawn EACCES'))
    expect(await launchGame('cloneHero')).toEqual({ kind: 'refused', message: 'spawn EACCES' })

    // A bridge with no such channel throws where it stands, before there is a promise.
    ;(globalThis as Record<string, unknown>).window = { encore: {} }
    const outcome = await launchGame('cloneHero')
    expect(outcome.kind).toBe('refused')
  })
})
