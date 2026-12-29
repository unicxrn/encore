import { fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import { get } from 'svelte/store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppUpdateStatus } from '../../../../shared/app-update'
import type { ScoreFolderReport } from '../../../../shared/score-folder'
import type { GameExecutableReport } from '../../../../shared/game-launch'
import type { FixBackup } from '../../../../main/issues/backup-store'
import { appUpdate } from '../stores/app-update'
import { closeWhatsNew, whatsNew } from '../stores/whats-new'
import { APP_VERSION } from '../../../../shared/constants'
import { finishTour, tourOpen } from '../stores/tour'
import { settings } from '../stores/settings'
import { defaultSettings } from '../../../../shared/settings-defaults'
import Settings from './Settings.svelte'

/**
 * The Settings tab's undo-history panel.
 *
 * jsdom applies no CSS and computes no layout, so nothing here says anything about how the panel
 * looks or where it sits; that is desktop QA. What it does pin down is the behaviour that keeps
 * "we keep backups forever" honest: the cost is stated, the control that reclaims it exists, and
 * it takes two presses because it is the one action in Encore that makes a completed repair
 * permanent.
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
    gameExecutable: () => Promise.resolve(GAME_UNSET),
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
})

/**
 * The sidecar rows' third state.
 *
 * `installed` and `version` are separate answers, and a binary that is on disk but did not answer
 * the version probe (non-zero exit, no output, or killed for running past the probe's timeout)
 * is both installed and version-less. That used to render as NOT INSTALLED, beside an Update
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

    expect(await screen.findAllByText('VERSION UNKNOWN')).toHaveLength(1)
    // Still installed, so the button that acts on an installed tool is the one offered.
    expect(screen.queryByRole('button', { name: 'Install yt-dlp' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Update yt-dlp' })).toBeTruthy()
  })

  it('still says NOT INSTALLED when the file is genuinely absent', async () => {
    stubEncore({ sidecarStatus: () => Promise.resolve(statusFor({ installed: false })) })
    render(Settings)

    expect(await screen.findAllByText('NOT INSTALLED')).toHaveLength(2)
    expect(screen.queryByText('VERSION UNKNOWN')).toBeNull()
  })
})

describe('Settings: undo history', () => {
  it('says there is nothing to undo, and offers no button, on a fresh install', async () => {
    stubEncore()
    render(Settings)

    expect(await screen.findByText('NOTHING TO UNDO')).toBeTruthy()
    // A Clear button over an empty store is a control that can only disappoint.
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
  })

  it('states what the history costs, in the same units the Issues tab uses', async () => {
    stubEncore({
      backupsList: () =>
        Promise.resolve({
          backups: [backupFor('a'), backupFor('b')],
          totalBytes: 3_000_000
        })
    })
    render(Settings)

    expect(await screen.findByText('2 UNDOABLE · 2.9 MB')).toBeTruthy()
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
      expect(screen.getByText('NOTHING TO UNDO')).toBeTruthy()
    })
  })

  it('offers Clear over a store holding bytes it cannot undo', async () => {
    // A backup interrupted between its files and its manifest is not undoable and is not listed,
    // and the ones most likely to be interrupted are the large ones. A button keyed on the count
    // would leave a gigabyte with no way to reclaim it.
    stubEncore({ backupsList: () => Promise.resolve({ backups: [], totalBytes: 50_000_000 }) })
    render(Settings)

    expect(await screen.findByText('0 UNDOABLE · 48 MB')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Clear' })).toBeTruthy()
  })

  it('shows no Clear button when the store could not be listed', async () => {
    // An unknown store is not an empty one. Offering to clear something whose contents could not
    // be read is the one case where the button is actively dangerous.
    stubEncore({ backupsList: () => Promise.reject(new Error('no ipc')) })
    render(Settings)

    expect(await screen.findByText('NOTHING TO UNDO')).toBeTruthy()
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
    // this state, and the two tool rows in the Downloads group draw the same placeholder for the
    // same reason.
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
    expect(await screen.findByText('CHECKING…')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Check for an Encore update' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Checking for an Encore update' })).toHaveProperty(
      'disabled',
      true
    )
  })

  it('says up to date against the version that is running', async () => {
    renderWith({ ...APPIMAGE_STATUS, state: { kind: 'current' } })
    expect(await screen.findByText('0.1.0 · UP TO DATE')).toBeTruthy()
  })

  it('names the version it found, and offers to download that one', async () => {
    renderWith({ ...APPIMAGE_STATUS, state: { kind: 'available', version: '0.2.0' } })
    expect(await screen.findByText('0.2.0 AVAILABLE')).toBeTruthy()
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

  it('shows download progress in the same place the sidecars show theirs', async () => {
    renderWith({
      ...APPIMAGE_STATUS,
      state: { kind: 'downloading', version: '0.2.0', percent: 42 }
    })

    // Twice, exactly as the yt-dlp and ffmpeg rows do it: in the status line, and on the button
    // that has become the in-flight guard. The second one is what stops a user pressing Download
    // again into a job that is already running.
    await waitFor(() => {
      expect(screen.getAllByText('42%')).toHaveLength(2)
    })
    expect(screen.getByRole('button', { name: 'Downloading Encore 0.2.0' })).toHaveProperty(
      'disabled',
      true
    )
  })

  it('says a restart is what applies it, and does not claim it is installed', async () => {
    renderWith({ ...APPIMAGE_STATUS, state: { kind: 'ready', version: '0.2.0' } })

    expect(await screen.findByText('0.2.0 READY')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Restart Encore to finish the update' })).toBeTruthy()
    expect(
      screen.getByText(
        'The update is downloaded. Encore stays on this version until you restart it.'
      )
    ).toBeTruthy()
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
    await screen.findByText('0.1.0 · UP TO DATE')
    expect(screen.queryByRole('button', { name: /What is new in Encore/ })).toBeNull()
  })
})

/**
 * The score folder row.
 *
 * jsdom applies no CSS and computes no layout, so nothing below says anything about how the row
 * looks or where it sits in the page; that is desktop QA, and this section is a visual change
 * nobody has seen yet. What is pinned here is the behaviour the setting exists for: the search's
 * own answer is on screen before anyone decides whether to override it, a folder with no score
 * files in it is refused out loud rather than stored, and clearing goes back to the search.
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
    expect(
      await screen.findByText(`Found scoredata.bin and scoresext.bin in ${SCORE_DIR}.`)
    ).toBeTruthy()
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
    await fireEvent.click(await screen.findByRole('button', { name: 'Choose score folder' }))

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
    await fireEvent.click(await screen.findByRole('button', { name: 'Choose score folder' }))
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
    await fireEvent.click(await screen.findByRole('button', { name: 'Choose score folder' }))

    await waitFor(() => {
      expect(settingsSet).toHaveBeenCalledWith(
        expect.objectContaining({ scoreFolder: '/mnt/games/CloneHero' })
      )
    })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(
      await screen.findByText(`Found scoredata.bin and scoresext.bin in /mnt/games/CloneHero.`)
    ).toBeTruthy()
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
    expect(await screen.findByText(/Choose the folder yourself/)).toBeTruthy()
  })
})

/**
 * The four groups.
 *
 * jsdom applies no CSS, so nothing here says the page looks grouped; what it pins is that the
 * five regions exist and are named, which is what a screen reader navigates by and what the
 * previous seven-section version was rearranged into. The names are the claim: each one is a
 * thing somebody came here to do, not a subsystem that owns a value.
 */
describe('Settings: the groups', () => {
  it('names five regions, in the order a visit tends to want them', async () => {
    stubEncore()
    render(Settings)
    await screen.findByText('NOTHING TO UNDO')

    // Appearance is the fifth, since 0.5, and sits where the approved design puts it: after the
    // two groups that decide what Encore does and before the two about Encore itself.
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Library',
      'Downloads',
      'Appearance',
      'Encore',
      'Undo history'
    ])
  })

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
 * The program the Launch button starts.
 *
 * The one path in this view with no probe behind it: Encore knows where the songs are because
 * somebody named a folder it scans, and where the score files are because Clone Hero writes them
 * to a fixed place, but the game itself is wherever its owner installed it. So the tests that
 * matter are about the refusal. A path that cannot run must not be stored, because storing it
 * turns Launch into a button that never works and never says why, which is the same silent
 * failure the score-folder override exists to have fixed.
 *
 * jsdom applies no CSS, so nothing here is about where the block sits; it pins which sentence is
 * shown, what is written, and what is not.
 */
describe('Settings: Clone Hero itself', () => {
  const GAME = '/opt/clonehero/Clone Hero'

  const reportFor = (over: Partial<GameExecutableReport>): GameExecutableReport => ({
    ...GAME_UNSET,
    ...over
  })

  it('describes what Encore makes of the stored path, asking about the stored one', async () => {
    const gameExecutable = vi
      .fn()
      .mockResolvedValue(reportFor({ path: GAME, kind: 'file', executable: true, usable: true }))
    stubEncore({ gameExecutable })
    render(Settings)

    expect(await screen.findByText(`Encore starts Clone Hero with ${GAME}.`)).toBeTruthy()
    // The empty path is the "whatever is stored" call, so the row says where Encore would really
    // look rather than what was true when the path was chosen.
    expect(gameExecutable).toHaveBeenCalledWith('')
  })

  it('says nothing is chosen, which is where everybody starts', async () => {
    stubEncore()
    render(Settings)

    expect(await screen.findByText(/No Clone Hero chosen yet/)).toBeTruthy()
  })

  it('refuses an AppImage nothing can start, and stores nothing', async () => {
    const settingsSet = vi.fn().mockResolvedValue(undefined)
    stubEncore({
      settingsSet,
      pickExecutable: () => Promise.resolve('/home/u/CloneHero.AppImage'),
      gameExecutable: (path: string) =>
        Promise.resolve(
          path === ''
            ? GAME_UNSET
            : reportFor({ path, kind: 'file', executable: false, usable: false })
        )
    })
    render(Settings)
    await screen.findByText(/No Clone Hero chosen yet/)

    await fireEvent.click(screen.getByRole('button', { name: 'Choose Clone Hero' }))

    const refusal = await screen.findByRole('alert')
    expect(refusal.textContent).toContain('chmod +x')
    expect(settingsSet).not.toHaveBeenCalled()
  })

  it('stores a path this platform could actually run', async () => {
    const settingsSet = vi.fn().mockResolvedValue(undefined)
    stubEncore({
      settingsSet,
      pickExecutable: () => Promise.resolve(GAME),
      gameExecutable: (path: string) =>
        Promise.resolve(
          path === ''
            ? GAME_UNSET
            : reportFor({ path, kind: 'file', executable: true, usable: true })
        )
    })
    render(Settings)
    await screen.findByText(/No Clone Hero chosen yet/)

    await fireEvent.click(screen.getByRole('button', { name: 'Choose Clone Hero' }))

    await waitFor(() =>
      expect(settingsSet).toHaveBeenCalledWith(expect.objectContaining({ gamePath: GAME }))
    )
  })

  it('writes nothing when the picker is cancelled', async () => {
    const settingsSet = vi.fn().mockResolvedValue(undefined)
    stubEncore({ settingsSet, pickExecutable: () => Promise.resolve(null) })
    render(Settings)
    await screen.findByText(/No Clone Hero chosen yet/)

    await fireEvent.click(screen.getByRole('button', { name: 'Choose Clone Hero' }))

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(settingsSet).not.toHaveBeenCalled()
  })

  it('offers to forget a stored path, and only then', async () => {
    const settingsSet = vi.fn().mockResolvedValue(undefined)
    stubEncore({ settingsSet })
    render(Settings)
    await screen.findByText(/No Clone Hero chosen yet/)
    expect(screen.queryByRole('button', { name: 'Forget it' })).toBeNull()

    settings.set({ ...defaultSettings(), gamePath: GAME })
    await fireEvent.click(await screen.findByRole('button', { name: 'Forget it' }))

    await waitFor(() =>
      expect(settingsSet).toHaveBeenCalledWith(expect.objectContaining({ gamePath: '' }))
    )
  })

  /**
   * macOS is out on purpose (main/game/executable.ts). The row says so and offers no control:
   * a Choose button that refused every file anybody picked would be worse than no button.
   */
  it('says so on a platform Encore does not launch the game on, and offers nothing to press', async () => {
    stubEncore({
      gameExecutable: () => Promise.resolve(reportFor({ platform: 'darwin', supported: false }))
    })
    render(Settings)

    expect(await screen.findByText(/does not launch Clone Hero on macOS/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Choose Clone Hero' })).toBeNull()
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
    await screen.findByText('NOTHING TO UNDO')

    expect(options('Theme')).toEqual(['Violet', 'Midnight', 'Light'])
    expect(options('Interface size')).toEqual(['Compact', 'Default', 'Large'])
    expect(options('Open Explore as')).toEqual(['List', 'Grid'])
  })

  it('lights the defaults for settings that have never been touched', async () => {
    stubEncore()
    render(Settings)
    await screen.findByText('NOTHING TO UNDO')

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
    await screen.findByText('NOTHING TO UNDO')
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
    await screen.findByText('NOTHING TO UNDO')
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
    await screen.findByText('NOTHING TO UNDO')

    await press(name, option)

    await waitFor(() => expect(settingsSet).toHaveBeenCalledTimes(1))
    expect(settingsSet).toHaveBeenCalledWith({ ...defaultSettings(), ...patch })
    expect(get(settings)).toEqual({ ...defaultSettings(), ...patch })
    await waitFor(() => expect(chosen(name)).toBe(option))
  })

  it('belongs to a region a screen reader can name', async () => {
    stubEncore()
    render(Settings)
    await screen.findByText('NOTHING TO UNDO')

    const region = screen.getByRole('region', { name: 'Appearance' })
    for (const name of ['Theme', 'Interface size', 'Open Explore as'])
      expect(region.contains(group(name))).toBe(true)
  })
})
