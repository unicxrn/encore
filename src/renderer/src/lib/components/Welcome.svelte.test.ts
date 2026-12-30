import { render, screen, fireEvent, waitFor } from '@testing-library/svelte'
import { get } from 'svelte/store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultSettings } from '../../../../shared/settings-defaults'
import { settings, settingsLoaded } from '../stores/settings'
import { scanProgress } from '../stores/scan'
import Welcome from './Welcome.svelte'
import welcomeSource from './Welcome.svelte?raw'

const SONGS = '/home/u/.clonehero/Songs'
const CANDIDATE = { path: SONGS, chartCount: 207, countCapped: false }

type Api = Record<string, ReturnType<typeof vi.fn>>

function stubEncore(over: Api = {}): Api {
  const api: Api = {
    libraryDetect: vi.fn().mockResolvedValue([CANDIDATE]),
    settingsSet: vi.fn().mockResolvedValue(undefined),
    catalogScan: vi.fn().mockResolvedValue(undefined),
    pickFolder: vi.fn().mockResolvedValue(null),
    ...over
  }
  vi.stubGlobal('encore', api)
  return api
}

afterEach(() => {
  vi.unstubAllGlobals()
  // `settings`, `settingsLoaded` and `scanProgress` are module-level writables shared by every
  // test in this file; a folder left behind by one test is a second folder in the next one's
  // settingsSet payload.
  settings.set(defaultSettings())
  settingsLoaded.set(false)
  scanProgress.set(null)
})

describe('Welcome', () => {
  it('offers the detected library by path and chart count', async () => {
    stubEncore()
    render(Welcome, { onNavigate: () => {} })

    expect(await screen.findByText(SONGS)).toBeTruthy()
    expect(screen.getByText('207 charts')).toBeTruthy()
    expect(screen.getByRole('button', { name: /use this folder/i })).toBeTruthy()
  })

  it('offers neither answer until the probe has answered', async () => {
    stubEncore({ libraryDetect: vi.fn().mockReturnValue(new Promise(() => {})) })
    render(Welcome, { onNavigate: () => {} })

    // The way past is there from the first frame; the offer is not, because "here is your
    // library" and "nothing found" contradict each other and the probe has said neither yet.
    expect(await screen.findByRole('button', { name: /explore/i })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /use this folder/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /choose a folder/i })).toBeNull()
  })

  it('renders a capped count as a floor, never as an exact total', async () => {
    stubEncore({
      libraryDetect: vi
        .fn()
        .mockResolvedValue([{ ...CANDIDATE, chartCount: 1000, countCapped: true }])
    })
    render(Welcome, { onNavigate: () => {} })

    expect(await screen.findByText('1000+ charts')).toBeTruthy()
    expect(screen.queryByText('1000 charts')).toBeNull()
  })

  it('says what the scan will cost before the user starts one', async () => {
    stubEncore()
    render(Welcome, { onNavigate: () => {} })

    // There is no spinner to set the expectation during the scan, so it is set in words before
    // the click. M13 changed what those words may claim: the scan no longer freezes the window,
    // so this asserts on the duration rather than on the old non-response warning.
    const warning = await screen.findByText(/five seconds/i)
    expect(warning.textContent).toMatch(/one-time scan/i)
  })

  it('saves the detected folder and scans it, then hands the view over', async () => {
    const api = stubEncore()
    render(Welcome, { onNavigate: () => {} })

    await fireEvent.click(await screen.findByRole('button', { name: /use this folder/i }))
    await waitFor(() => expect(api.catalogScan).toHaveBeenCalled())

    expect(api.settingsSet).toHaveBeenCalledWith(
      expect.objectContaining({ libraryFolders: [{ path: SONGS, isDefault: true }] })
    )
    // The gate that keeps the welcome on screen reads this store, so the folder landing in it
    // is what leaves the welcome.
    await waitFor(() =>
      expect(get(settings).libraryFolders).toEqual([{ path: SONGS, isDefault: true }])
    )
  })

  it('lets someone with no local library go straight to Explore', async () => {
    const onNavigate = vi.fn()
    const api = stubEncore()
    render(Welcome, { onNavigate })

    await fireEvent.click(await screen.findByRole('button', { name: /explore/i }))

    expect(onNavigate).toHaveBeenCalledWith('browse')
    // Nothing was configured on their behalf, and no folder picker stood in the way.
    expect(api.settingsSet).not.toHaveBeenCalled()
    expect(api.pickFolder).not.toHaveBeenCalled()
  })

  it('names the next step rather than the miss when nothing is detected', async () => {
    stubEncore({ libraryDetect: vi.fn().mockResolvedValue([]) })
    render(Welcome, { onNavigate: () => {} })

    // This is the one screen a new user cannot avoid, and nothing has gone wrong on it: the
    // folder is somewhere this machine does not keep it. The heading used to read NO CLONE HERO
    // FOLDER FOUND, which opened the app on a failure.
    expect(await screen.findByRole('heading', { name: /choose your songs folder/i })).toBeTruthy()
    expect(screen.queryByText(/not found/i)).toBeNull()
    // The explanation still says where it looked, so the answer is not a mystery either.
    expect(screen.getByText(/looked where clone hero keeps its songs by default/i)).toBeTruthy()
  })

  it('contains no em or en dash, anywhere in the file', () => {
    // The file carried one, in the sentence that tells a user with no detected folder what to do.
    expect(welcomeSource).not.toMatch(/[–—]/)
  })

  it('falls back to a folder picker when nothing is detected', async () => {
    const api = stubEncore({
      libraryDetect: vi.fn().mockResolvedValue([]),
      pickFolder: vi.fn().mockResolvedValue('/elsewhere/Songs')
    })
    render(Welcome, { onNavigate: () => {} })

    const choose = await screen.findByRole('button', { name: /choose a folder/i })
    expect(screen.queryByRole('button', { name: /use this folder/i })).toBeNull()

    await fireEvent.click(choose)
    await waitFor(() => expect(api.catalogScan).toHaveBeenCalled())
    expect(api.settingsSet).toHaveBeenCalledWith(
      expect.objectContaining({ libraryFolders: [{ path: '/elsewhere/Songs', isDefault: true }] })
    )
  })

  it('says so, in the card, when the folder could not be saved, and scans nothing', async () => {
    // The one write this screen performs. A rejection leaves the user where they were, with the
    // reason and the button still live: nothing was saved, so there is nothing to scan.
    const api = stubEncore({
      settingsSet: vi.fn().mockRejectedValue(new Error('EACCES: permission denied'))
    })
    render(Welcome, { onNavigate: () => {} })

    const use = (await screen.findByRole('button', {
      name: /use this folder/i
    })) as HTMLButtonElement
    await fireEvent.click(use)

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Encore could not save that folder: EACCES: permission denied')
    expect(alert.closest('section')?.getAttribute('aria-labelledby')).toBe('welcome-offer')
    expect(api.catalogScan).not.toHaveBeenCalled()
    expect(get(settings).libraryFolders).toEqual([])
    await waitFor(() => expect(use.disabled).toBe(false))
  })

  it('heads the screen once and the card in sentence case, with no second name above it', async () => {
    stubEncore()
    render(Welcome, { onNavigate: () => {} })

    // The sidebar beside this screen already says Encore; a wordmark over the heading said it
    // again, in capitals, above the one line that says what to do.
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Point Encore at your songs')
    const card = await screen.findByRole('heading', { level: 2 })
    expect(card.textContent).toBe('Found on this computer')
    expect(screen.queryByText('ENCORE')).toBeNull()
  })

  it('offers both of its actions as the button every view uses', async () => {
    stubEncore()
    render(Welcome, { onNavigate: () => {} })

    // jsdom draws nothing; what is pinned is that both carry the shared class and that only the
    // one that starts a scan is the primary. Their 28px is scripts/measure-first-run.mjs.
    const use = await screen.findByRole('button', { name: /use this folder/i })
    const explore = screen.getByRole('button', { name: /explore/i })
    expect(use.className).toMatch(/\bbtn\b/)
    expect(use.className).toMatch(/\bprimary\b/)
    expect(explore.className).toMatch(/\bbtn\b/)
    expect(explore.className).not.toMatch(/\bprimary\b/)
  })

  it('offers a detected folder that holds no charts without claiming it has any', async () => {
    stubEncore({
      libraryDetect: vi.fn().mockResolvedValue([{ ...CANDIDATE, chartCount: 0 }])
    })
    render(Welcome, { onNavigate: () => {} })

    // Configuring it is still the right move, since downloads land there, but there is nothing
    // to scan, so quoting a scan duration would be describing work that will not happen.
    expect(await screen.findByText(/no charts in it yet/i)).toBeTruthy()
    expect(screen.getByRole('button', { name: /use this folder/i })).toBeTruthy()
    expect(screen.queryByText(/five seconds/i)).toBeNull()
  })
})
