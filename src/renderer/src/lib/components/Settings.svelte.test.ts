import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte'
import { get } from 'svelte/store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppUpdateStatus } from '../../../../shared/app-update'
import type { ScoreFolderReport } from '../../../../shared/score-folder'
import type { GameExecutableReport, GameId } from '../../../../shared/game-launch'
import type { FixBackup } from '../../../../main/issues/backup-store'
import { appUpdate } from '../stores/app-update'
import { closeWhatsNew, whatsNew } from '../stores/whats-new'
import { assetJobs } from '../stores/assets'
import { APP_VERSION } from '../../../../shared/constants'
import { finishTour, tourOpen } from '../stores/tour'
import { settings } from '../stores/settings'
import { defaultSettings } from '../../../../shared/settings-defaults'
import Settings from './Settings.svelte'

/**
 * The Settings view.
 *
 * jsdom applies no CSS and computes no layout, so nothing here says anything about how the page
 * looks, what wraps or where the section list sits: scripts/measure-settings.mjs measures that in
 * a real engine. What is pinned here is what each row does: what it reads, what it writes, what
 * it refuses to write, and what it says before the two actions that cannot be taken back.
 *
 * The rows say very little, on purpose, and several tests below used to assert a paragraph. Each
 * of those now asserts the state the paragraph was describing, and the behaviour the paragraph
 * was explaining is still asserted beside it: a refusal still refuses and stores nothing, and a
 * warning still appears before the irreversible press and not after it.
 */

const SIDECAR = { installed: false, version: null, path: '/s/bin' }

const SCORE_DIR = '/home/u/.config/unity3d/srylain Inc_/Clone Hero'
const LOOKED_FOR = [
  'scoredata.bin',
  'scoresext.bin',
  'scoredata_backup.bin',
  'scoresext_backup.bin'
]
const SCORE_FOLDER_FOUND: ScoreFolderReport = {
  folder: SCORE_DIR,
  exists: true,
  lookedFor: LOOKED_FOR,
  found: ['scoredata.bin', 'scoresext.bin'],
  quarantined: [],
  usable: true
}

/** No Clone Hero chosen: the state every user starts in, and what the row describes on mount. */
const GAME_UNSET: GameExecutableReport = {
  game: 'cloneHero',
  path: '',
  platform: 'linux',
  supported: true,
  kind: 'missing',
  executable: false,
  usable: false
}

const APPIMAGE_STATUS: AppUpdateStatus = {
  currentVersion: '0.1.0',
  target: 'appimage',
  canApply: true,
  note: 'Encore downloads the new AppImage and replaces this one when you restart.',
  state: { kind: 'idle' }
}

function stubEncore(over: Record<string, unknown> = {}): void {
  vi.stubGlobal('encore', {
    settingsGet: () => Promise.resolve({ libraryFolders: [], scoreFolder: '' }),
    scoreFolderReport: () => Promise.resolve(SCORE_FOLDER_FOUND),
    // Both rows ask, each about its own game, and each is told nothing is chosen for it.
    gameExecutable: (_path: string, game: GameId = 'cloneHero') =>
      Promise.resolve({ ...GAME_UNSET, game }),
    pickExecutable: () => Promise.resolve(null),
    sidecarStatus: () => Promise.resolve(SIDECAR),
    backupsList: (): Promise<{ backups: FixBackup[]; totalBytes: number }> =>
      Promise.resolve({ backups: [], totalBytes: 0 }),
    backupsClear: () => Promise.resolve(),
    appUpdateStatus: () => Promise.resolve(APPIMAGE_STATUS),
    appUpdateCheck: () => Promise.resolve(APPIMAGE_STATUS),
    appUpdateDownload: () => Promise.resolve(APPIMAGE_STATUS),
    appUpdateInstall: () => Promise.resolve(false),
    ...over
  })
}

/**
 * Put the store where main would have put it, and render.
 *
 * The panel reads main's state rather than owning one, so this is how every state below is set
 * up: the component's job is to draw what it is given, and nothing here should be reachable only
 * by driving it through a real check.
 */
function renderWith(status: AppUpdateStatus, over: Record<string, unknown> = {}): void {
  stubEncore({ appUpdateStatus: () => Promise.resolve(status), ...over })
  render(Settings)
  appUpdate.set(status)
}

function backupFor(id: string): FixBackup {
  return {
    id,
    createdAt: 1_700_000_000_000,
    chartPath: '/library/Rush - YYZ',
    chartType: 'folder',
    code: 'badVideo',
    actionCode: 'badVideo',
    describe: 'Convert video.mp4 to video.webm and remove video.mp4.',
    chartHash: 'abc123',
    files: [{ fileName: 'video.mp4', blob: '0.bin', byteLength: 1_500_000, sha256: 'aa' }],
    remove: ['video.webm'],
    metadata: [],
    guard: { chartType: 'folder', files: [] },
    sizeBytes: 1_500_000
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  appUpdate.set(null)
  closeWhatsNew()
  settings.set(defaultSettings())
  // A job left running would hold the next test's Install button.
  assetJobs.set(new Map())
})

/**
 * The sidecar rows' third state.
 *
 * `installed` and `version` are separate answers, and a binary that is on disk but did not answer
 * the version probe (non-zero exit, no output, or killed for running past the probe's timeout)
 * is both installed and version-less. That used to render as not installed, beside an Update
 * button that only exists because it is installed.
 *
 * jsdom applies no CSS, so this says nothing about where the line sits or how it reads next to
 * the row; it pins the text and which button is offered.
 */
describe('Settings: sidecar version states', () => {
  const statusFor = (over: Record<string, unknown>): Record<string, unknown> => ({
    installed: true,
    version: null,
    path: '/s/bin',
    ...over
  })

  it('names an installed tool that did not answer the version probe', async () => {
    stubEncore({
      sidecarStatus: (name: string) =>
        Promise.resolve(statusFor(name === 'ytdlp' ? {} : { version: 'ffmpeg version 6.1' }))
    })
    render(Settings)

    expect(await screen.findAllByText('Version unknown')).toHaveLength(1)
    // Still installed, so the button that acts on an installed tool is the one offered.
    expect(screen.queryByRole('button', { name: 'Install yt-dlp' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Update yt-dlp' })).toBeTruthy()
  })

  it('still says Not installed when the file is genuinely absent', async () => {
    stubEncore({ sidecarStatus: () => Promise.resolve(statusFor({ installed: false })) })
    render(Settings)

    expect(await screen.findAllByText('Not installed')).toHaveLength(2)
    expect(screen.queryByText('Version unknown')).toBeNull()
  })
})

describe('Settings: undo history', () => {
  it('says there is nothing to undo, and offers no button, on a fresh install', async () => {
    stubEncore()
    render(Settings)

    expect(await screen.findByText('Nothing to undo')).toBeTruthy()
    // A Clear button over an empty store is a control that can only disappoint.
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
  })

  it('states what the history costs, in the same units Health uses', async () => {
    stubEncore({
      backupsList: () =>
        Promise.resolve({
          backups: [backupFor('a'), backupFor('b')],
          totalBytes: 3_000_000
        })
    })
    render(Settings)

    expect(await screen.findByText('2 undoable · 2.9 MB')).toBeTruthy()
  })

  it('needs a second press, on a button that says what it will do, before it deletes anything', async () => {
    const clear = vi.fn(() => Promise.resolve())
    stubEncore({
      backupsList: vi
        .fn()
        .mockResolvedValueOnce({ backups: [backupFor('a')], totalBytes: 1_500_000 })
        .mockResolvedValue({ backups: [], totalBytes: 0 }),
      backupsClear: clear
    })
    render(Settings)

    await fireEvent.click(await screen.findByRole('button', { name: 'Clear' }))

    // Armed, not fired: the label is the confirmation, and it names the consequence rather than
    // asking "are you sure?".
    expect(clear).not.toHaveBeenCalled()
    const armed = screen.getByRole('button', { name: 'Delete them permanently' })

    await fireEvent.click(armed)

    expect(clear).toHaveBeenCalledTimes(1)
    // And the panel re-reads the store rather than assuming it emptied.
    await waitFor(() => {
      expect(screen.getByText('Nothing to undo')).toBeTruthy()
    })
  })

  /**
   * What clearing costs used to be a paragraph under the row, on screen whether or not anybody
   * was about to clear anything. It is said by the first press now: after it and before the
   * second, which is the only stretch of time in which it can change what somebody does.
   */
  it('says what clearing costs after the first press, and not before it', async () => {
    const clear = vi.fn(() => Promise.resolve())
    stubEncore({
      backupsList: () => Promise.resolve({ backups: [backupFor('a')], totalBytes: 1_500_000 }),
      backupsClear: clear
    })
    render(Settings)
    const button = await screen.findByRole('button', { name: 'Clear' })
    expect(screen.queryByText(/becomes permanent/)).toBeNull()

    await fireEvent.click(button)

    const warning = screen.getByText(
      'This cannot be undone. Every fix made so far becomes permanent.'
    )
    // Tied to the button that would do it, so it is read out with that button and not only seen.
    expect(
      screen
        .getByRole('button', { name: 'Delete them permanently' })
        .getAttribute('aria-describedby')
    ).toBe(warning.id)
    expect(clear).not.toHaveBeenCalled()
  })

  it('backs out of the first press without clearing anything', async () => {
    const clear = vi.fn(() => Promise.resolve())
    stubEncore({
      backupsList: () => Promise.resolve({ backups: [backupFor('a')], totalBytes: 1_500_000 }),
      backupsClear: clear
    })
    render(Settings)
    await fireEvent.click(await screen.findByRole('button', { name: 'Clear' }))

    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.getByRole('button', { name: 'Clear' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Delete them permanently' })).toBeNull()
    expect(screen.queryByText(/becomes permanent/)).toBeNull()
    expect(clear).not.toHaveBeenCalled()
  })

  it('offers Clear over a store holding bytes it cannot undo', async () => {
    // A backup interrupted between its files and its manifest is not undoable and is not listed,
    // and the ones most likely to be interrupted are the large ones. A button keyed on the count
    // would leave a gigabyte with no way to reclaim it.
    stubEncore({ backupsList: () => Promise.resolve({ backups: [], totalBytes: 50_000_000 }) })
    render(Settings)

    expect(await screen.findByText('0 undoable · 48 MB')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Clear' })).toBeTruthy()
  })

  it('shows no Clear button when the store could not be listed', async () => {
    // An unknown store is not an empty one. Offering to clear something whose contents could not
    // be read is the one case where the button is actively dangerous.
    stubEncore({ backupsList: () => Promise.reject(new Error('no ipc')) })
    render(Settings)

    expect(await screen.findByText('Nothing to undo')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
  })
})

describe('Settings: welcome tour', () => {
  it('can bring the tour back for someone who skipped it', async () => {
    stubEncore({ settingsSet: () => Promise.resolve() })
    render(Settings)

    await fireEvent.click(screen.getByRole('button', { name: 'Show the welcome tour again' }))

    expect(get(tourOpen)).toBe(true)
    finishTour()
  })
})

/**
 * The Updates row.
 *
 * Nothing an updater does can be exercised here, and nothing tries to. What these pin down is
 * the promise the row makes: that it never says something the state does not support, and that
 * an install which cannot update itself says so instead of showing a button that does nothing.
 * Both of those failures look perfectly fine in a screenshot.
 */
describe('Settings: updating Encore', () => {
  it('offers a check, and names the running version, before anything has been asked', async () => {
    renderWith(APPIMAGE_STATUS)
    expect(await screen.findByRole('button', { name: 'Check for an Encore update' })).toBeTruthy()
    expect(screen.getByText('0.1.0')).toBeTruthy()
  })

  it('shows a placeholder rather than a verdict before main has answered', async () => {
    // Not the same as up to date. A view opened in the first moment of a session is genuinely in
    // this state, and the two tool rows under Downloads draw the same placeholder for the same
    // reason.
    stubEncore({ appUpdateStatus: () => new Promise<never>(() => {}) })
    render(Settings)
    // Three rows in this view show a status; the two tools are unknown at this point too.
    await waitFor(() => {
      expect(screen.getAllByText('—').length).toBeGreaterThan(0)
    })
    expect(screen.queryByRole('button', { name: 'Check for an Encore update' })).toBeNull()
  })

  it('says it is checking, and does not offer a second press', async () => {
    renderWith({ ...APPIMAGE_STATUS, state: { kind: 'checking' } })
    expect(await screen.findByText('Checking…')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Check for an Encore update' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Checking for an Encore update' })).toHaveProperty(
      'disabled',
      true
    )
  })

  it('says up to date against the version that is running', async () => {
    renderWith({ ...APPIMAGE_STATUS, state: { kind: 'current' } })
    expect(await screen.findByText('0.1.0 · up to date')).toBeTruthy()
  })

  it('names the version it found, and offers to download that one', async () => {
    renderWith({ ...APPIMAGE_STATUS, state: { kind: 'available', version: '0.2.0' } })
    expect(await screen.findByText('0.2.0 available')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Download Encore 0.2.0' })).toBeTruthy()
  })

  it('asks main to download, rather than deciding anything itself', async () => {
    const download = vi.fn().mockResolvedValue({
      ...APPIMAGE_STATUS,
      state: { kind: 'downloading', version: '0.2.0', percent: null }
    })
    renderWith(
      { ...APPIMAGE_STATUS, state: { kind: 'available', version: '0.2.0' } },
      { appUpdateDownload: download }
    )

    await fireEvent.click(await screen.findByRole('button', { name: 'Download Encore 0.2.0' }))

    expect(download).toHaveBeenCalledTimes(1)
  })

  it('shows download progress in the same place the tools show theirs', async () => {
    renderWith({
      ...APPIMAGE_STATUS,
      state: { kind: 'downloading', version: '0.2.0', percent: 42 }
    })

    // Once, in the row's value field, where the two tool rows put theirs. It was on the button
    // as well, which was the same figure twice an inch apart.
    expect(await screen.findByText('Downloading · 42%')).toBeTruthy()
    // The button is still there and still cannot be pressed, which is the part that matters: it
    // is what stops a user pressing Download again into a job that is already running.
    expect(screen.getByRole('button', { name: 'Downloading Encore 0.2.0' })).toHaveProperty(
      'disabled',
      true
    )
    expect(screen.queryByRole('button', { name: 'Download Encore 0.2.0' })).toBeNull()
  })

  it('says it is downloading before the first percent has arrived', async () => {
    renderWith({
      ...APPIMAGE_STATUS,
      state: { kind: 'downloading', version: '0.2.0', percent: null }
    })
    expect(await screen.findByText('Downloading…')).toBeTruthy()
  })

  it('says a restart is what applies it, and does not claim it is installed', async () => {
    renderWith({ ...APPIMAGE_STATUS, state: { kind: 'ready', version: '0.2.0' } })

    // The state names what applies it. This was a sentence under the row saying Encore stays on
    // the running version until a restart; the state now carries that, in the place the eye
    // already is, and the word "installed" appears nowhere.
    expect(await screen.findByText('0.2.0 ready · restart to install')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Restart Encore to finish the update' })).toBeTruthy()
    expect(
      within(screen.getByRole('region', { name: 'Updates' })).queryByText(/installed/i)
    ).toBeNull()
  })

  it('asks main to restart into the update, and nothing else does', async () => {
    const install = vi.fn().mockResolvedValue(true)
    renderWith(
      { ...APPIMAGE_STATUS, state: { kind: 'ready', version: '0.2.0' } },
      { appUpdateInstall: install }
    )

    await fireEvent.click(
      await screen.findByRole('button', { name: 'Restart Encore to finish the update' })
    )

    expect(install).toHaveBeenCalledTimes(1)
  })

  it('names a failed check against the running version, and keeps the reason', async () => {
    renderWith({ ...APPIMAGE_STATUS, state: { kind: 'error', message: 'No connection.' } })
    expect(await screen.findByText('0.1.0 · check failed')).toBeTruthy()
    expect((await screen.findByRole('alert')).textContent).toContain('No connection.')
  })

  it('prints a failed check where it can be read, not in a console', async () => {
    renderWith({
      ...APPIMAGE_STATUS,
      state: {
        kind: 'error',
        message: 'No release has been published yet, so there is nothing to update to.'
      }
    })

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(
      'No release has been published yet, so there is nothing to update to.'
    )
    // And the row still offers the retry, because the next check may say something different.
    expect(screen.getByRole('button', { name: 'Check for an Encore update' })).toBeTruthy()
  })

  it('offers a snap no button at all, and says where its updates come from', async () => {
    // The failure this replaces is a Check button that calls into an updater which has disabled
    // itself, reports nothing, and leaves the row exactly as it was.
    renderWith({
      currentVersion: '0.1.0',
      target: 'snap',
      canApply: false,
      note: 'This copy came from the Snap Store, which updates it for you. To update it now, run snap refresh encore.',
      state: { kind: 'idle' }
    })

    expect(
      await screen.findByText(
        'This copy came from the Snap Store, which updates it for you. To update it now, run snap refresh encore.'
      )
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Check for an Encore update' })).toBeNull()
  })

  it('warns the deb about the password prompt before the download, not after it', async () => {
    renderWith({
      currentVersion: '0.1.0',
      target: 'deb',
      canApply: true,
      note: 'Installing the update needs administrator rights, so your system asks for your password. If the package manager refuses it, install the deb from the releases page yourself.',
      state: { kind: 'idle' }
    })

    expect(await screen.findByText(/administrator rights/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Check for an Encore update' })).toBeTruthy()
  })
})

/**
 * The two doors into the changelog.
 *
 * Settings does not draw the panel; App does. What these pin down is that both doors exist and
 * that each asks for the right version, because the offered one is the case that can quietly go
 * wrong: a button that opened the changelog on the RUNNING version while a user was deciding
 * whether to download a different one would look right and answer the wrong question.
 */
describe('Settings: what is new', () => {
  it('offers the changelog for the running build at any time', async () => {
    renderWith(APPIMAGE_STATUS)

    await fireEvent.click(
      await screen.findByRole('button', { name: `What's new in Encore ${APP_VERSION}` })
    )

    expect(get(whatsNew)).toEqual({ version: APP_VERSION, offered: false })
  })

  it('offers the notes for a found release before the download, not after it', async () => {
    renderWith({ ...APPIMAGE_STATUS, state: { kind: 'available', version: '0.2.0' } })

    const read = await screen.findByRole('button', { name: 'What is new in Encore 0.2.0' })
    const download = screen.getByRole('button', { name: 'Download Encore 0.2.0' })
    // Reading comes first in the row, because it comes first in the decision.
    expect(read.compareDocumentPosition(download) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    await fireEvent.click(read)

    // Flagged as offered: the panel needs to know this is a version the build cannot describe.
    expect(get(whatsNew)).toEqual({ version: '0.2.0', offered: true })
  })

  it('does not offer a release button when there is no release to read about', async () => {
    renderWith({ ...APPIMAGE_STATUS, state: { kind: 'current' } })
    await screen.findByText('0.1.0 · up to date')
    expect(screen.queryByRole('button', { name: /What is new in Encore/ })).toBeNull()
  })
})

/**
 * The score folder row.
 *
 * jsdom applies no CSS and computes no layout, so nothing below says anything about how the row
 * looks or where it sits in the page. What is pinned here is the behaviour the setting exists
 * for: the search's own answer is on screen before anyone decides whether to override it, a
 * folder with no score files in it is refused out loud rather than stored, and clearing goes back
 * to the search.
 */
describe('Settings: Clone Hero score folder', () => {
  const reportOf = (over: Partial<ScoreFolderReport>): ScoreFolderReport => ({
    ...SCORE_FOLDER_FOUND,
    ...over
  })

  it('shows where Encore is reading before anyone chooses anything', async () => {
    // The probe is verified on Linux only. A user whose scores are somewhere else can only tell
    // that from seeing where Encore looked.
    stubEncore()
    render(Settings)
    // The state in a word, and the folder as a value beside it. Which files were found there is
    // not on the page any more: it is what a refusal says, when a folder is refused.
    expect(await screen.findByText('Found')).toBeTruthy()
    expect((await screen.findByTitle(SCORE_DIR)).textContent).toBe(SCORE_DIR)
  })

  it('refuses a folder with no score files, and stores nothing', async () => {
    // The failure this setting exists to prevent. A stored path that holds nothing would go on
    // finding nothing for as long as the user left it there, with no way to tell why.
    const settingsSet = vi.fn().mockResolvedValue(undefined)
    const empty = reportOf({
      folder: '/mnt/games/CloneHero',
      found: [],
      usable: false
    })
    stubEncore({
      settingsSet,
      pickFolder: () => Promise.resolve('/mnt/games/CloneHero'),
      scoreFolderReport: (folder: string) =>
        Promise.resolve(folder === '' ? SCORE_FOLDER_FOUND : empty)
    })
    render(Settings)
    await fireEvent.click(await screen.findByRole('button', { name: 'Change score folder' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('No score files in /mnt/games/CloneHero')
    // Named, so the user can go and look for them rather than guess what Encore wanted.
    expect(alert.textContent).toContain('scoredata.bin, scoresext.bin, scoredata_backup.bin')
    expect(settingsSet).not.toHaveBeenCalled()
  })

  it('explains a folder holding only what Clone Hero quarantined', async () => {
    // Not the same as an empty folder: it is the right folder, and the game threw the files away.
    stubEncore({
      settingsSet: vi.fn().mockResolvedValue(undefined),
      pickFolder: () => Promise.resolve('/mnt/games/CloneHero'),
      scoreFolderReport: (folder: string) =>
        Promise.resolve(
          folder === ''
            ? SCORE_FOLDER_FOUND
            : reportOf({
                folder: '/mnt/games/CloneHero',
                found: [],
                quarantined: ['scoredata_corrupted_0.bin'],
                usable: false
              })
        )
    })
    render(Settings)
    await fireEvent.click(await screen.findByRole('button', { name: 'Change score folder' }))
    expect((await screen.findByRole('alert')).textContent).toContain('scoredata_corrupted_0.bin')
  })

  it('stores a folder that has the files, and reads the new one back', async () => {
    const settingsSet = vi.fn().mockResolvedValue(undefined)
    const chosen = reportOf({ folder: '/mnt/games/CloneHero' })
    stubEncore({
      settingsSet,
      pickFolder: () => Promise.resolve('/mnt/games/CloneHero'),
      scoreFolderReport: () => Promise.resolve(chosen)
    })
    render(Settings)
    await fireEvent.click(await screen.findByRole('button', { name: 'Change score folder' }))

    await waitFor(() => {
      expect(settingsSet).toHaveBeenCalledWith(
        expect.objectContaining({ scoreFolder: '/mnt/games/CloneHero' })
      )
    })
    expect(screen.queryByRole('alert')).toBeNull()
    expect((await screen.findByTitle('/mnt/games/CloneHero')).textContent).toBe(
      '/mnt/games/CloneHero'
    )
  })

  it('offers the way back only once a folder has been chosen, and clearing empties it', async () => {
    const settingsSet = vi.fn().mockResolvedValue(undefined)
    stubEncore({ settingsSet })
    render(Settings)
    expect(screen.queryByRole('button', { name: "Use Encore's search" })).toBeNull()

    settings.set({ ...defaultSettings(), scoreFolder: '/mnt/games/CloneHero' })
    await fireEvent.click(await screen.findByRole('button', { name: "Use Encore's search" }))
    await waitFor(() => {
      expect(settingsSet).toHaveBeenCalledWith(expect.objectContaining({ scoreFolder: '' }))
    })
  })

  it('says so when the platform has no location and nothing has been chosen', async () => {
    // Windows and macOS are Unity convention; anything else has no candidate at all, and the
    // honest answer is that the user has to say where.
    stubEncore({
      scoreFolderReport: () =>
        Promise.resolve(reportOf({ folder: null, exists: false, found: [], usable: false }))
    })
    render(Settings)
    // What is missing, and the one control that supplies it.
    expect(await screen.findByText('No known location')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Choose score folder' })).toBeTruthy()
  })

  it('says what is missing when the folder is not there, and where it looked', async () => {
    stubEncore({
      scoreFolderReport: () =>
        Promise.resolve(reportOf({ exists: false, found: [], usable: false }))
    })
    render(Settings)
    expect(await screen.findByText('Folder not found')).toBeTruthy()
    expect(screen.getByTitle(SCORE_DIR)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Choose score folder' })).toBeTruthy()
  })

  it('tells a folder with no score files from one holding only quarantined ones', async () => {
    const report = vi
      .fn()
      .mockResolvedValueOnce(reportOf({ found: [], usable: false }))
      .mockResolvedValue(
        reportOf({ found: [], quarantined: ['scoredata_corrupted_0.bin'], usable: false })
      )
    stubEncore({ scoreFolderReport: report })
    const first = render(Settings)
    expect(await screen.findByText('No score files')).toBeTruthy()
    first.unmount()

    render(Settings)
    expect(await screen.findByText('No readable score files')).toBeTruthy()
  })

  /**
   * The count beside Found is the lifetime channel's total, asked for with an empty list of
   * charts so it answers with the totals and no rows. It follows the play event, which main
   * sends after reading a newly chosen folder and after every play it watches.
   */
  it('counts the plays in the files, and counts again when main says they changed', async () => {
    let plays = 144
    let onPlay: (() => void) | null = null
    const playLifetime = vi.fn(() => Promise.resolve({ totals: { lifetimePlays: plays } }))
    stubEncore({
      playLifetime,
      onPlayRecorded: (listener: () => void) => {
        onPlay = listener
        return () => {}
      }
    })
    render(Settings)

    expect(await screen.findByText('Found · 144 plays')).toBeTruthy()
    // An empty list and not an absent one: absent means every row in the table.
    expect(playLifetime).toHaveBeenCalledWith([])

    plays = 1
    onPlay!()
    expect(await screen.findByText('Found · 1 play')).toBeTruthy()
  })

  it('says Found without a count when the answer has no figure in it', async () => {
    // The measurement harnesses answer this channel from stubs of several ages, and a bridge
    // without it throws. Neither may take the row down or print a number nobody counted.
    stubEncore({ playLifetime: () => Promise.resolve({ available: false }) })
    render(Settings)
    expect(await screen.findByText('Found')).toBeTruthy()
  })

  it('drops the count when the folder changes, because it belonged to the old one', async () => {
    const chosen = reportOf({ folder: '/mnt/games/CloneHero' })
    stubEncore({
      settingsSet: vi.fn().mockResolvedValue(undefined),
      pickFolder: () => Promise.resolve('/mnt/games/CloneHero'),
      scoreFolderReport: (folder: string) =>
        Promise.resolve(folder === '' ? SCORE_FOLDER_FOUND : chosen),
      playLifetime: () => Promise.resolve({ totals: { lifetimePlays: 144 } }),
      onPlayRecorded: () => () => {}
    })
    render(Settings)
    await screen.findByText('Found · 144 plays')

    await fireEvent.click(screen.getByRole('button', { name: 'Change score folder' }))

    await waitFor(() => expect(screen.queryByText('Found · 144 plays')).toBeNull())
    expect(screen.getByText('Found')).toBeTruthy()
  })
})

/**
 * The six sections.
 *
 * jsdom applies no CSS, so nothing here says the page looks sectioned; what it pins is that the
 * six regions exist and are named, which is what a screen reader navigates by. The names are the
 * approved design's, and each is a thing somebody came here to do, not a subsystem that owns a
 * value.
 */
describe('Settings: the sections', () => {
  const SECTION_NAMES = ['Library', 'Downloads', 'Game', 'Appearance', 'Updates', 'Advanced']

  it('names six regions, in the order the design lists them', async () => {
    stubEncore()
    render(Settings)
    await screen.findByText('Nothing to undo')

    // Game is new and holds the two things that are Clone Hero's: the program and its score
    // folder, which were both under Library. Encore became Updates, and Undo history became a
    // row of Advanced, beside the tour.
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(
      SECTION_NAMES
    )
    for (const name of SECTION_NAMES) expect(screen.getByRole('region', { name })).toBeTruthy()
  })

  /**
   * The list beside the page. What jsdom can see of it is the wiring: one row per section, in
   * the page's order, exactly one of them marked, and a press moving the mark and the focus.
   * Whether the page moves, and whether the mark follows a scroll, are measurements.
   *
   * Each row is named with "settings" on the end. The sidebar has a Library and a Downloads of
   * its own, and App's tests find those by exact name while this view is open.
   */
  const sectionLinks = (): HTMLElement[] =>
    within(screen.getByRole('navigation', { name: 'Settings sections' })).getAllByRole('button')
  const current = (): string[] =>
    sectionLinks()
      .filter((link) => link.getAttribute('aria-current') !== null)
      .map((link) => link.textContent?.trim() ?? '')

  it('lists every section beside the page, in the page order, under names of its own', async () => {
    stubEncore()
    render(Settings)

    expect(sectionLinks().map((link) => link.textContent?.trim())).toEqual(SECTION_NAMES)
    expect(sectionLinks().map((link) => link.getAttribute('aria-label'))).toEqual(
      SECTION_NAMES.map((name) => `${name} settings`)
    )
    // No second control called Library or Downloads for anything that finds those by name.
    expect(screen.queryByRole('button', { name: 'Library' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Downloads' })).toBeNull()
  })

  it('marks the first section before anything is pressed, and only that one', async () => {
    stubEncore()
    render(Settings)
    expect(current()).toEqual(['Library'])
  })

  it.each(SECTION_NAMES)(
    'marks %s when its row is pressed, and moves focus to it',
    async (name) => {
      stubEncore()
      render(Settings)

      await fireEvent.click(screen.getByRole('button', { name: `${name} settings` }))

      expect(current()).toEqual([name])
      // The heading, so the next Tab lands inside the section that was asked for.
      expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name }))
    }
  )

  it('keeps the two tools with the downloading they serve', async () => {
    // They used to sit beside Encore's own update row. yt-dlp fetches video backgrounds and
    // ffmpeg converts them, so the question they answer is "why has nothing downloaded", which is
    // not the question the Encore group answers.
    stubEncore()
    render(Settings)

    const downloads = screen.getByRole('region', { name: 'Downloads' })
    expect(downloads.contains(await screen.findByLabelText('Install yt-dlp'))).toBe(true)
    expect(downloads.contains(screen.getByLabelText('Install ffmpeg'))).toBe(true)
  })
})

/**
 * The folder a download lands in.
 *
 * The template is the one control here written in a syntax, and what it produces is a name on
 * disk nobody sees until a download has finished. The example line is that name. The second test
 * is the one that matters: the example follows the field as it is typed, and the SETTING still
 * does not, because a write on every keystroke would store the half-typed template of anyone who
 * walked away mid-edit.
 */
describe('Settings: folder name template', () => {
  it('shows what the stored template produces, with the extension the format adds', async () => {
    stubEncore({ settingsSet: () => Promise.resolve() })
    render(Settings)

    expect(await screen.findByText('Rush - YYZ (Harmonix).sng')).toBeTruthy()
  })

  it('names a folder rather than an archive when that is the download format', async () => {
    stubEncore({ settingsSet: () => Promise.resolve() })
    render(Settings)
    settings.set({ ...defaultSettings(), downloadFormat: 'folder' })

    expect(await screen.findByText('Rush - YYZ (Harmonix)')).toBeTruthy()
  })

  it('follows the field as it is typed, and still stores only on change', async () => {
    const settingsSet = vi.fn().mockResolvedValue(undefined)
    stubEncore({ settingsSet })
    render(Settings)

    const field = screen.getByLabelText('Folder name template') as HTMLInputElement
    await fireEvent.input(field, { target: { value: '{name} by {artist}' } })

    expect(await screen.findByText('YYZ by Rush.sng')).toBeTruthy()
    // Nothing written yet: this is a field mid-edit, not a decision.
    expect(settingsSet).not.toHaveBeenCalled()

    await fireEvent.change(field, { target: { value: '{name} by {artist}' } })
    await waitFor(() => {
      expect(settingsSet).toHaveBeenCalledWith(
        expect.objectContaining({ chartFolderName: '{name} by {artist}' })
      )
    })
  })
})

/**
 * The programs the launch controls start, one row per game.
 *
 * The one kind of path in this view with no probe behind it: Encore knows where the songs are
 * because somebody named a folder it scans, and where the score files are because Clone Hero
 * writes them to a fixed place, but a game itself is wherever its owner installed it. So the
 * tests that matter are about the refusal. A path that cannot run must not be stored, because
 * storing it turns Launch into a button that never works and never says why, which is the same
 * silent failure the score-folder override exists to have fixed.
 *
 * Every test runs once for Clone Hero and once for YARG, against the same row. What each run
 * also holds is that the OTHER row did not move: a path chosen for one game is written to that
 * game's field and no other, and a refusal is drawn under the row it belongs to.
 *
 * jsdom applies no CSS, so nothing here is about where a row sits; it pins which state is shown,
 * what is written, and what is not.
 */
const GAME_ROWS: {
  game: GameId
  name: string
  field: 'gamePath' | 'yargPath'
  otherField: 'gamePath' | 'yargPath'
  otherName: string
  path: string
}[] = [
  {
    game: 'cloneHero',
    name: 'Clone Hero',
    field: 'gamePath',
    otherField: 'yargPath',
    otherName: 'YARG',
    path: '/opt/clonehero/Clone Hero'
  },
  {
    game: 'yarg',
    name: 'YARG',
    field: 'yargPath',
    otherField: 'gamePath',
    otherName: 'Clone Hero',
    path: '/opt/YARC/YARG Installs/0d2f/installation/YARG'
  }
]

describe.each(GAME_ROWS)(
  'Settings: the $name row',
  ({ game, name, field, otherField, otherName, path: GAME }) => {
    const reportFor = (over: Partial<GameExecutableReport>): GameExecutableReport => ({
      ...GAME_UNSET,
      game,
      ...over
    })

    /**
     * A bridge that answers for this game as the test says and for the other as unset, which is
     * what makes "the other row did not move" something a test can see.
     */
    const answering =
      (mine: (path: string) => GameExecutableReport) =>
      (asked: string, about: GameId = 'cloneHero'): Promise<GameExecutableReport> =>
        Promise.resolve(about === game ? mine(asked) : { ...GAME_UNSET, game: about })

    const row = (): Promise<HTMLElement> => screen.findByRole('group', { name })
    const otherRow = (): HTMLElement => screen.getByRole('group', { name: otherName })

    it('describes what Encore makes of the stored path, asking about the stored one', async () => {
      const gameExecutable = vi.fn(
        answering(() => reportFor({ path: GAME, kind: 'file', executable: true, usable: true }))
      )
      stubEncore({ gameExecutable })
      render(Settings)

      // The path is the value. It used to be the end of a sentence about what Encore does with it.
      expect((await within(await row()).findByTitle(GAME)).textContent).toBe(GAME)
      expect(within(await row()).getByRole('button', { name: `Change ${name}` })).toBeTruthy()
      // The empty path is the "whatever is stored" call, so the row says where Encore would
      // really look rather than what was true when the path was chosen. Each row asks for itself.
      expect(gameExecutable).toHaveBeenCalledWith('', game)
      // The other game's row is not drawn holding this one's path.
      expect(within(otherRow()).queryByTitle(GAME)).toBeNull()
    })

    it('says nothing is chosen, which is where everybody starts', async () => {
      stubEncore()
      render(Settings)

      expect(await within(await row()).findByText('Not chosen')).toBeTruthy()
      expect(within(await row()).getByRole('button', { name: `Choose ${name}` })).toBeTruthy()
      expect(within(await row()).getByText(`Used by Launch ${name}.`)).toBeTruthy()
    })

    /**
     * A path that was fine when it was chosen and is not now: the game was moved, or an update
     * replaced the AppImage with one that has no execute bit. The row says which, in the words
     * the refusal would have used, and offers the one control that fixes it.
     */
    it('says what is wrong with a stored path that has stopped working', async () => {
      stubEncore({
        gameExecutable: answering(() =>
          reportFor({ path: GAME, kind: 'missing', executable: false, usable: false })
        )
      })
      render(Settings)

      expect(await within(await row()).findByText(`There is nothing at ${GAME}.`)).toBeTruthy()
      expect(within(await row()).getByTitle(GAME)).toBeTruthy()
      expect(within(await row()).getByRole('button', { name: `Change ${name}` })).toBeTruthy()
      // Not an alert: nothing was just refused, and this is drawn on every visit until it is fixed.
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('refuses a program nothing can start, and stores nothing', async () => {
      const settingsSet = vi.fn().mockResolvedValue(undefined)
      stubEncore({
        settingsSet,
        pickExecutable: () => Promise.resolve('/home/u/game.AppImage'),
        gameExecutable: answering((asked) =>
          asked === ''
            ? reportFor({})
            : reportFor({ path: asked, kind: 'file', executable: false, usable: false })
        )
      })
      render(Settings)
      await within(await row()).findByText('Not chosen')

      await fireEvent.click(within(await row()).getByRole('button', { name: `Choose ${name}` }))

      // Under the row it is about, and not under the other game's.
      const refusal = await within(await row()).findByRole('alert')
      expect(refusal.textContent).toContain('chmod +x')
      expect(within(otherRow()).queryByRole('alert')).toBeNull()
      expect(settingsSet).not.toHaveBeenCalled()
      expect(get(settings)[field]).toBe('')
    })

    /**
     * The refusal is main's verdict and not this view's: whatever the report says is unusable is
     * not stored, including a kind of file this view has never heard of.
     *
     * Mutation: storing before asking, or ignoring `usable`, fails the last two lines.
     */
    it('takes the verdict from main, for a folder as for a missing file', async () => {
      const settingsSet = vi.fn().mockResolvedValue(undefined)
      const verdicts: Partial<GameExecutableReport>[] = [
        { kind: 'directory' },
        { kind: 'missing' },
        { kind: 'file', platform: 'win32' }
      ]
      for (const verdict of verdicts) {
        stubEncore({
          settingsSet,
          pickExecutable: () => Promise.resolve('/somewhere/else'),
          gameExecutable: answering((asked) =>
            asked === '' ? reportFor({}) : reportFor({ path: asked, usable: false, ...verdict })
          )
        })
        const { unmount } = render(Settings)
        await fireEvent.click(
          await within(await row()).findByRole('button', { name: `Choose ${name}` })
        )
        expect((await within(await row()).findByRole('alert')).textContent).toContain(
          '/somewhere/else'
        )
        unmount()
      }
      expect(settingsSet).not.toHaveBeenCalled()
      expect(get(settings)[field]).toBe('')
    })

    it("stores a path this platform could actually run, in this game's field and no other", async () => {
      const settingsSet = vi.fn().mockResolvedValue(undefined)
      const gameExecutable = vi.fn(
        answering((asked) =>
          asked === ''
            ? reportFor({})
            : reportFor({ path: asked, kind: 'file', executable: true, usable: true })
        )
      )
      stubEncore({ settingsSet, pickExecutable: () => Promise.resolve(GAME), gameExecutable })
      render(Settings)
      await within(await row()).findByText('Not chosen')

      await fireEvent.click(within(await row()).getByRole('button', { name: `Choose ${name}` }))

      await waitFor(() =>
        expect(settingsSet).toHaveBeenCalledWith(
          expect.objectContaining({ [field]: GAME, [otherField]: '' })
        )
      )
      // The picked path was put to main as this game's, which is what names it in a refusal.
      expect(gameExecutable).toHaveBeenCalledWith(GAME, game)
    })

    it('writes nothing when the picker is cancelled', async () => {
      const settingsSet = vi.fn().mockResolvedValue(undefined)
      stubEncore({ settingsSet, pickExecutable: () => Promise.resolve(null) })
      render(Settings)
      await within(await row()).findByText('Not chosen')

      await fireEvent.click(within(await row()).getByRole('button', { name: `Choose ${name}` }))

      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
      expect(settingsSet).not.toHaveBeenCalled()
    })

    it("offers to forget a stored path, and only then, and leaves the other game's alone", async () => {
      const settingsSet = vi.fn().mockResolvedValue(undefined)
      stubEncore({ settingsSet })
      render(Settings)
      await within(await row()).findByText('Not chosen')
      expect(screen.queryByRole('button', { name: 'Forget it' })).toBeNull()

      settings.set({ ...defaultSettings(), [field]: GAME, [otherField]: '/opt/other/game' })
      // Both are stored, so both rows offer it, and the one in this row is this game's.
      await waitFor(() =>
        expect(screen.getAllByRole('button', { name: 'Forget it' })).toHaveLength(2)
      )
      await fireEvent.click(within(await row()).getByRole('button', { name: 'Forget it' }))

      await waitFor(() =>
        expect(settingsSet).toHaveBeenCalledWith(
          expect.objectContaining({ [field]: '', [otherField]: '/opt/other/game' })
        )
      )
    })

    /**
     * macOS is out on purpose (main/game/executable.ts). The row says so and offers no control:
     * a Choose button that refused every file anybody picked would be worse than no button.
     */
    it('says so on a platform Encore does not launch the game on, and offers nothing to press', async () => {
      stubEncore({
        gameExecutable: (_asked: string, about: GameId = 'cloneHero') =>
          Promise.resolve({ ...GAME_UNSET, game: about, platform: 'darwin', supported: false })
      })
      render(Settings)

      expect(
        await within(await row()).findByText(`Encore does not launch ${name} on macOS.`)
      ).toBeTruthy()
      expect(screen.queryByRole('button', { name: `Choose ${name}` })).toBeNull()
    })
  }
)

/**
 * The two rows together, which is the state the title bar's two launch controls depend on.
 */
describe('Settings: both games', () => {
  it('draws Clone Hero then YARG, each with its own path', async () => {
    const paths: Record<GameId, string> = {
      cloneHero: '/opt/clonehero/clonehero',
      yarg: '/opt/yarg/YARG'
    }
    stubEncore({
      gameExecutable: (_asked: string, about: GameId = 'cloneHero') =>
        Promise.resolve({
          ...GAME_UNSET,
          game: about,
          path: paths[about],
          kind: 'file',
          executable: true,
          usable: true
        })
    })
    const { container } = render(Settings)

    expect(
      (await within(screen.getByRole('group', { name: 'Clone Hero' })).findByTitle(paths.cloneHero))
        .textContent
    ).toBe(paths.cloneHero)
    expect(
      (await within(screen.getByRole('group', { name: 'YARG' })).findByTitle(paths.yarg))
        .textContent
    ).toBe(paths.yarg)

    const labels = [...container.querySelectorAll('[data-section="game"] .row-label')].map(
      (el) => el.textContent
    )
    // Scores is last and is Clone Hero's own: Encore reads no scores of YARG's.
    expect(labels).toEqual(['Clone Hero', 'YARG', 'Scores'])
  })
})

/**
 * The Appearance group: three choices, each written to the settings store and nowhere else.
 *
 * What is not here is any claim that pressing Light makes the window light. This view writes the
 * setting; `lib/appearance.ts` is what puts it on the root and has its own tests, and what the
 * palette then looks like is a claim about tokens.css that jsdom cannot see at all. What can go
 * wrong in THIS file is narrower and is what these pin: a control wired to the wrong field, a
 * button lit for a value the store does not hold, or a group a screen reader cannot name.
 */
describe('Settings: appearance', () => {
  const group = (name: string): HTMLElement => screen.getByRole('radiogroup', { name })
  const options = (name: string): string[] =>
    [...group(name).querySelectorAll('label')].map((l) => l.textContent?.trim() ?? '')
  const chosen = (name: string): string =>
    group(name).querySelector('input:checked')?.parentElement?.textContent?.trim() ?? ''
  const press = (name: string, option: string): Promise<boolean> =>
    fireEvent.click(
      [...group(name).querySelectorAll('label')]
        .find((l) => l.textContent?.trim() === option)!
        .querySelector('input')!
    )

  it('offers the three choices the design names, each with every answer on screen', async () => {
    stubEncore()
    render(Settings)
    await screen.findByText('Nothing to undo')

    expect(options('Theme')).toEqual(['Violet', 'Midnight', 'Light'])
    expect(options('Interface size')).toEqual(['Compact', 'Default', 'Large'])
    expect(options('Open Explore as')).toEqual(['List', 'Grid'])
  })

  it('lights the defaults for settings that have never been touched', async () => {
    stubEncore()
    render(Settings)
    await screen.findByText('Nothing to undo')

    expect(chosen('Theme')).toBe('Violet')
    expect(chosen('Interface size')).toBe('Default')
    expect(chosen('Open Explore as')).toBe('List')
  })

  /**
   * A settings record from before 0.5 has none of the three fields, and the measurement harnesses
   * answer `settingsGet` with exactly such a record. Nothing lit would be a group with no answer,
   * and a throw here would take the whole view down for the sake of a row of buttons.
   */
  it('lights the defaults for a record that predates the fields', async () => {
    stubEncore()
    render(Settings)
    await screen.findByText('Nothing to undo')
    const old: Record<string, unknown> = { ...defaultSettings() }
    for (const field of ['theme', 'interfaceSize', 'exploreLayout']) delete old[field]
    settings.set(old as unknown as ReturnType<typeof defaultSettings>)

    await waitFor(() => expect(chosen('Theme')).toBe('Violet'))
    expect(chosen('Interface size')).toBe('Default')
    expect(chosen('Open Explore as')).toBe('List')
  })

  it('lights what the store holds', async () => {
    stubEncore()
    render(Settings)
    await screen.findByText('Nothing to undo')
    settings.set({
      ...defaultSettings(),
      theme: 'light',
      interfaceSize: 'compact',
      exploreLayout: 'grid'
    })

    await waitFor(() => expect(chosen('Theme')).toBe('Light'))
    expect(chosen('Interface size')).toBe('Compact')
    expect(chosen('Open Explore as')).toBe('Grid')
  })

  // One field per control, and the right one. Each is its own case so a control wired to its
  // neighbour's field fails by name. Mutation: pointing Interface size at `theme` fails the second.
  it.each([
    ['Theme', 'Midnight', { theme: 'midnight' }],
    ['Interface size', 'Large', { interfaceSize: 'large' }],
    ['Open Explore as', 'Grid', { exploreLayout: 'grid' }]
  ] as const)('writes %s to the settings, and only that', async (name, option, patch) => {
    const settingsSet = vi.fn().mockResolvedValue(undefined)
    stubEncore({ settingsSet })
    render(Settings)
    await screen.findByText('Nothing to undo')

    await press(name, option)

    await waitFor(() => expect(settingsSet).toHaveBeenCalledTimes(1))
    expect(settingsSet).toHaveBeenCalledWith({ ...defaultSettings(), ...patch })
    expect(get(settings)).toEqual({ ...defaultSettings(), ...patch })
    await waitFor(() => expect(chosen(name)).toBe(option))
  })

  it('belongs to a region a screen reader can name', async () => {
    stubEncore()
    render(Settings)
    await screen.findByText('Nothing to undo')

    const region = screen.getByRole('region', { name: 'Appearance' })
    for (const name of ['Theme', 'Interface size', 'Open Explore as'])
      expect(region.contains(group(name))).toBe(true)
  })
})

/**
 * The library folders: the setting everything else in Encore is scoped to.
 *
 * Nothing here was tested before the view was rebuilt, and removing a folder had no confirmation
 * at all: what it costs was a standing paragraph beside the Add button. That paragraph is gone,
 * so the tests that matter are the ones saying its content still reaches the user, at the first
 * press of Remove and before anything is written.
 */
describe('Settings: library folders', () => {
  const SONGS = '/home/u/.clonehero/Songs'
  const PACKS = '/mnt/games/CH Packs'
  const EXTRA = '/mnt/music/charts'

  const withFolders = (
    folders: { path: string; isDefault: boolean }[],
    over: Record<string, unknown> = {}
  ): ReturnType<typeof vi.fn> => {
    const settingsSet = vi.fn().mockResolvedValue(undefined)
    stubEncore({ settingsSet, ...over })
    render(Settings)
    settings.set({ ...defaultSettings(), libraryFolders: folders })
    return settingsSet
  }
  /** What an element says, with the template's line breaks folded the way a browser folds them. */
  const said = (el: Element): string => (el.textContent ?? '').replace(/\s+/g, ' ').trim()
  const stored = (settingsSet: ReturnType<typeof vi.fn>): unknown =>
    (settingsSet.mock.calls.at(-1)?.[0] as { libraryFolders: unknown }).libraryFolders

  it('says what is missing when there is no folder, and offers the one thing that fixes it', async () => {
    stubEncore()
    render(Settings)

    expect(
      screen.getByText('Add your Clone Hero Songs folder. Scans and downloads need one.')
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add folder' })).toBeTruthy()
    // No empty list under it: a box with nothing in it reads as a list that failed to load.
    expect(screen.queryByRole('radiogroup', { name: 'Default download folder' })).toBeNull()
  })

  it('adds the first folder as the one downloads go to', async () => {
    const settingsSet = vi.fn().mockResolvedValue(undefined)
    stubEncore({ settingsSet, pickFolder: () => Promise.resolve(SONGS) })
    render(Settings)

    await fireEvent.click(screen.getByRole('button', { name: 'Add folder' }))

    await waitFor(() => expect(settingsSet).toHaveBeenCalledTimes(1))
    expect(stored(settingsSet)).toEqual([{ path: SONGS, isDefault: true }])
    expect(await screen.findByTitle(SONGS)).toBeTruthy()
  })

  it('adds a second folder without moving where downloads go', async () => {
    const settingsSet = withFolders([{ path: SONGS, isDefault: true }], {
      pickFolder: () => Promise.resolve(PACKS)
    })

    await fireEvent.click(screen.getByRole('button', { name: 'Add folder' }))

    await waitFor(() => expect(settingsSet).toHaveBeenCalledTimes(1))
    expect(stored(settingsSet)).toEqual([
      { path: SONGS, isDefault: true },
      { path: PACKS, isDefault: false }
    ])
  })

  it('writes nothing when the picker is cancelled, or names a folder already listed', async () => {
    const pickFolder = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(SONGS)
    const settingsSet = withFolders([{ path: SONGS, isDefault: true }], { pickFolder })

    await fireEvent.click(screen.getByRole('button', { name: 'Add folder' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Add folder' }))

    await waitFor(() => expect(pickFolder).toHaveBeenCalledTimes(2))
    expect(settingsSet).not.toHaveBeenCalled()
  })

  it('marks the folder downloads go to, and moves the mark when another is chosen', async () => {
    const settingsSet = withFolders([
      { path: SONGS, isDefault: true },
      { path: PACKS, isDefault: false }
    ])
    const group = await screen.findByRole('radiogroup', { name: 'Default download folder' })
    const marked = (): string[] =>
      [...group.querySelectorAll<HTMLInputElement>('input')]
        .filter((radio) => radio.checked)
        .map((radio) => radio.getAttribute('aria-label') ?? '')
    expect(marked()).toEqual([`Download to ${SONGS}`])
    // The mark says which it is in words as well, so the state is not carried by a fill alone.
    expect(within(group).getAllByText('Downloads here')).toHaveLength(1)
    expect(within(group).getAllByText('Download here')).toHaveLength(1)

    await fireEvent.click(screen.getByRole('radio', { name: `Download to ${PACKS}` }))

    await waitFor(() => expect(settingsSet).toHaveBeenCalledTimes(1))
    expect(stored(settingsSet)).toEqual([
      { path: SONGS, isDefault: false },
      { path: PACKS, isDefault: true }
    ])
    await waitFor(() => expect(marked()).toEqual([`Download to ${PACKS}`]))
  })

  /**
   * The confirmation. Mutation: making `removeFolder` write on its first press fails the
   * "writes nothing" line here, and dropping the warning fails the line after it.
   */
  it('warns on the first press of Remove, and writes nothing until the second', async () => {
    const settingsSet = withFolders([
      { path: SONGS, isDefault: true },
      { path: PACKS, isDefault: false }
    ])
    const remove = await screen.findByRole('button', { name: `Remove ${PACKS}` })
    expect(screen.queryByText(/stops scanning/)).toBeNull()

    await fireEvent.click(remove)

    // What removing does and does not do, said before it is done.
    const warning = screen.getByRole('status')
    expect(said(warning)).toBe(
      'The files stay on disk. Encore stops scanning this folder and will not write to the charts in it.'
    )
    expect(settingsSet).not.toHaveBeenCalled()
    // The same button, relabelled to say what the second press does, and tied to the warning.
    const confirm = screen.getByRole('button', { name: `Remove folder ${PACKS}` })
    expect(confirm).toBe(remove)
    expect(confirm.textContent?.trim()).toBe('Remove folder')
    expect(confirm.getAttribute('aria-describedby')).toBe(warning.id)

    await fireEvent.click(confirm)

    await waitFor(() => expect(settingsSet).toHaveBeenCalledTimes(1))
    expect(stored(settingsSet)).toEqual([{ path: SONGS, isDefault: true }])
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  })

  it('backs out of a removal without writing anything', async () => {
    const settingsSet = withFolders([
      { path: SONGS, isDefault: true },
      { path: PACKS, isDefault: false }
    ])
    await fireEvent.click(await screen.findByRole('button', { name: `Remove ${PACKS}` }))

    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByRole('button', { name: `Remove ${PACKS}` })).toBeTruthy()
    expect(settingsSet).not.toHaveBeenCalled()
  })

  it('asks about one folder at a time: pressing Remove on another moves the question', async () => {
    const settingsSet = withFolders([
      { path: SONGS, isDefault: true },
      { path: PACKS, isDefault: false },
      { path: EXTRA, isDefault: false }
    ])
    await fireEvent.click(await screen.findByRole('button', { name: `Remove ${PACKS}` }))
    await fireEvent.click(screen.getByRole('button', { name: `Remove ${EXTRA}` }))

    expect(screen.getAllByRole('status')).toHaveLength(1)
    expect(screen.getByRole('button', { name: `Remove folder ${EXTRA}` })).toBeTruthy()
    // The first one is back to its resting label, so its next press asks again and removes
    // nothing.
    expect(screen.getByRole('button', { name: `Remove ${PACKS}` })).toBeTruthy()
    expect(settingsSet).not.toHaveBeenCalled()
  })

  it('says where downloads will go when the folder being removed is the one they go to', async () => {
    const settingsSet = withFolders([
      { path: SONGS, isDefault: true },
      { path: PACKS, isDefault: false }
    ])
    await fireEvent.click(await screen.findByRole('button', { name: `Remove ${SONGS}` }))

    expect(said(screen.getByRole('status'))).toContain(`Downloads go to ${PACKS} instead.`)

    await fireEvent.click(screen.getByRole('button', { name: `Remove folder ${SONGS}` }))

    // And that is where they go: the first folder left becomes the default.
    await waitFor(() => expect(settingsSet).toHaveBeenCalledTimes(1))
    expect(stored(settingsSet)).toEqual([{ path: PACKS, isDefault: true }])
  })

  it('does not mention downloads when the folder being removed is not where they go', async () => {
    withFolders([
      { path: SONGS, isDefault: true },
      { path: PACKS, isDefault: false }
    ])
    await fireEvent.click(await screen.findByRole('button', { name: `Remove ${PACKS}` }))
    expect(said(screen.getByRole('status'))).not.toContain('Downloads go to')
  })

  it('says scans and downloads need a folder when the last one is being removed', async () => {
    const settingsSet = withFolders([{ path: SONGS, isDefault: true }])
    await fireEvent.click(await screen.findByRole('button', { name: `Remove ${SONGS}` }))

    expect(said(screen.getByRole('status'))).toContain('Scans and downloads need a folder.')

    await fireEvent.click(screen.getByRole('button', { name: `Remove folder ${SONGS}` }))
    await waitFor(() => expect(stored(settingsSet)).toEqual([]))
  })
})

/**
 * Paths as values.
 *
 * A path is drawn with the home directory as `~`, and the whole path stays on the field's title.
 * The renderer is not told where home is, so it reads it off the sidecar path, which main builds
 * from its own profile directory. What matters most here is the case that must NOT shorten: a
 * folder under somebody else's home is not under `~`, and drawing it as if it were names a
 * folder that does not exist.
 *
 * jsdom cannot say where a path wraps. That each folder of it is a piece of its own, with nothing
 * between the pieces, is what the wrapping rests on and is what is pinned.
 */
describe('Settings: paths', () => {
  const HOME = '/home/u'
  const atHome = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    sidecarStatus: (name: string) =>
      Promise.resolve({ ...SIDECAR, path: `${HOME}/.config/encore/sidecars/${name}` }),
    ...over
  })
  const showFolders = (...paths: string[]): void => {
    settings.set({
      ...defaultSettings(),
      libraryFolders: paths.map((path, i) => ({ path, isDefault: i === 0 }))
    })
  }

  it('draws the home directory as ~ and keeps the whole path on the field', async () => {
    stubEncore(atHome())
    render(Settings)
    showFolders(`${HOME}/.clonehero/Songs`)

    await waitFor(() =>
      expect(screen.getByTitle(`${HOME}/.clonehero/Songs`).textContent).toBe('~/.clonehero/Songs')
    )
    // The radio and the Remove button are named by the whole path, shortened or not.
    expect(screen.getByRole('radio', { name: `Download to ${HOME}/.clonehero/Songs` })).toBeTruthy()
    expect(screen.getByRole('button', { name: `Remove ${HOME}/.clonehero/Songs` })).toBeTruthy()
  })

  it('shortens the score folder and the game path the same way', async () => {
    stubEncore(
      atHome({
        scoreFolderReport: () =>
          Promise.resolve({ ...SCORE_FOLDER_FOUND, folder: `${HOME}/.config/unity3d/CH` }),
        gameExecutable: (_asked: string, about: GameId = 'cloneHero') =>
          Promise.resolve(
            about === 'cloneHero'
              ? {
                  ...GAME_UNSET,
                  path: `${HOME}/Games/clonehero`,
                  kind: 'file',
                  executable: true,
                  usable: true
                }
              : { ...GAME_UNSET, game: about }
          )
      })
    )
    render(Settings)

    await waitFor(() =>
      expect(screen.getByTitle(`${HOME}/.config/unity3d/CH`).textContent).toBe(
        '~/.config/unity3d/CH'
      )
    )
    expect(screen.getByTitle(`${HOME}/Games/clonehero`).textContent).toBe('~/Games/clonehero')
  })

  // Mutation: matching any `/home/<name>` instead of the one the sidecar path names fails the
  // first of these, and dropping the separator check fails the second.
  it.each([
    ['under somebody else', '/home/sibling/Songs'],
    ['beside home, sharing its first letters', '/home/user2/Songs'],
    ['on another drive', '/mnt/games/CH Packs']
  ])('leaves a folder %s whole', async (_what, path) => {
    stubEncore(atHome())
    render(Settings)
    showFolders(`${HOME}/Songs`, path)

    await waitFor(() => expect(screen.getByTitle(`${HOME}/Songs`).textContent).toBe('~/Songs'))
    expect(screen.getByTitle(path).textContent).toBe(path)
  })

  it('shortens nothing when the sidecar path names no home directory', async () => {
    // A profile moved somewhere else, and every stub older than this. Longer, and still true.
    stubEncore()
    render(Settings)
    showFolders('/home/u/Songs')
    await screen.findByText('Nothing to undo')

    expect(screen.getByTitle('/home/u/Songs').textContent).toBe('/home/u/Songs')
  })

  it('reads a Windows home off a Windows sidecar path', async () => {
    stubEncore({
      sidecarStatus: () =>
        Promise.resolve({
          ...SIDECAR,
          path: 'C:\\Users\\u\\AppData\\Roaming\\encore\\sidecars\\yt-dlp.exe'
        })
    })
    render(Settings)
    showFolders('C:\\Users\\u\\Documents\\Clone Hero\\Songs', 'D:\\Charts')

    await waitFor(() =>
      expect(screen.getByTitle('C:\\Users\\u\\Documents\\Clone Hero\\Songs').textContent).toBe(
        '~\\Documents\\Clone Hero\\Songs'
      )
    )
    expect(screen.getByTitle('D:\\Charts').textContent).toBe('D:\\Charts')
  })

  it('draws one piece per folder, and nothing between the pieces', async () => {
    stubEncore()
    render(Settings)
    const path = '/mnt/games/Clone Hero Songs/From  Chorus/1000 packs'
    showFolders(path)

    // The query folds runs of spaces unless told not to, and the two spaces are the point.
    const field = await screen.findByTitle(path, { normalizer: (text) => text })
    expect([...field.children].map((piece) => piece.textContent)).toEqual([
      '/',
      'mnt/',
      'games/',
      'Clone Hero Songs/',
      'From  Chorus/',
      '1000 packs'
    ])
    // Exactly the path, double space included: a stray space between two pieces would be drawn
    // inside the path and copied with it.
    expect(field.textContent).toBe(path)
  })
})

/**
 * The two tools' failures, which were untested. An install that fails its pinned-hash check is
 * the case where silence is worst, and the line under the row is the only report of it.
 */
describe('Settings: a tool that fails to install', () => {
  it('prints why, where it can be read, and offers the install again', async () => {
    const sidecarInstall = vi.fn().mockRejectedValue(new Error('Checksum mismatch for yt-dlp.'))
    stubEncore({ sidecarInstall })
    render(Settings)

    await fireEvent.click(await screen.findByRole('button', { name: 'Install yt-dlp' }))

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Checksum mismatch for yt-dlp.'
    )
    expect(sidecarInstall).toHaveBeenCalledWith('ytdlp')
    expect(screen.getByRole('button', { name: 'Install yt-dlp' })).toHaveProperty('disabled', false)
  })

  it('holds the button while the job runs, and says how far along it is', async () => {
    stubEncore()
    render(Settings)
    await screen.findByRole('button', { name: 'Install ffmpeg' })

    assetJobs.set(
      new Map([
        [
          'sidecar:ffmpeg',
          {
            jobId: 'sidecar:ffmpeg',
            kind: 'asset',
            phase: 'download',
            status: 'running',
            percent: 42
          }
        ]
      ])
    )

    expect(await screen.findByText('Installing · 42%')).toBeTruthy()
    // The in-flight guard: one install cannot be started on top of another.
    expect(screen.getByRole('button', { name: 'Installing ffmpeg' })).toHaveProperty(
      'disabled',
      true
    )
    expect(screen.queryByRole('button', { name: 'Install ffmpeg' })).toBeNull()
    // The other tool is not held by this one's job.
    expect(screen.getByRole('button', { name: 'Install yt-dlp' })).toHaveProperty('disabled', false)
  })
})

/**
 * How much the page says.
 *
 * The view was rebuilt because it read like a manual: 504 words on a page of fourteen settings,
 * most of them explaining the design to the person trying to use it. This is the number that
 * says whether that is coming back. It is a ceiling and not a target: the fixture below says
 * 154 words, counting every option of every control, so a reworded line does not trip it and a
 * restored paragraph does. The shortest of the old ones was 27 words.
 *
 * Mutation: one of the old standing paragraphs under any row takes this over the ceiling.
 */
describe('Settings: how much it says', () => {
  const words = (el: Element): number => (el.textContent ?? '').trim().split(/\s+/).length

  it('stays under 170 words with a library, a game and an update on screen', async () => {
    const available: AppUpdateStatus = {
      ...APPIMAGE_STATUS,
      state: { kind: 'available', version: '0.2.0' }
    }
    stubEncore({
      appUpdateStatus: () => Promise.resolve(available),
      gameExecutable: (_asked: string, about: GameId = 'cloneHero') =>
        Promise.resolve(
          about === 'cloneHero'
            ? {
                ...GAME_UNSET,
                path: '/opt/clonehero/clonehero',
                kind: 'file',
                executable: true,
                usable: true
              }
            : { ...GAME_UNSET, game: about }
        )
    })
    const { container } = render(Settings)
    settings.set({
      ...defaultSettings(),
      gamePath: '/opt/clonehero/clonehero',
      libraryFolders: [
        { path: '/home/u/.clonehero/Songs', isDefault: true },
        { path: '/mnt/games/CH Packs', isDefault: false }
      ]
    })
    await screen.findByText('0.2.0 available')
    await screen.findByText('Nothing to undo')
    await screen.findByTitle('/opt/clonehero/clonehero')

    expect(words(container)).toBeLessThan(170)
  })

  it('puts at most one line under a name, short enough to stay one line', async () => {
    stubEncore()
    const { container } = render(Settings)
    await screen.findByText('Nothing to undo')
    await screen.findByRole('button', { name: 'Check for an Encore update' })

    const rows = [...container.querySelectorAll('.row')]
    expect(rows).toHaveLength(15)
    for (const row of rows) {
      const hints = row.querySelectorAll('.hint')
      expect(hints.length).toBeLessThanOrEqual(1)
      // The update row's line is main's own sentence about the package, and is main's to cut.
      if (row.getAttribute('aria-labelledby') === 'tool-encore') continue
      // Characters are what jsdom can count. Whether a line of them fits beside its control is
      // a measurement, and scripts/measure-settings.mjs refuses a second line at every width.
      for (const hint of hints) {
        const text = (hint.textContent ?? '').trim().replace(/\s+/g, ' ')
        expect(text.length, text).toBeLessThanOrEqual(64)
      }
    }
  })
})
