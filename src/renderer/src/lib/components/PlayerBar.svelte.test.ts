import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fireEvent, render, screen, within } from '@testing-library/svelte'
import { tick } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type NowPlaying,
  type QueueEntry,
  clearQueue,
  nowPlaying,
  playQueueEntry,
  playerError,
  playerRepeat,
  playerState,
  playerVolume,
  previewHost,
  previewInstrument,
  progress,
  queue,
  registerLane,
  seekTo,
  skipNext,
  skipPrevious,
  togglePlay
} from '../stores/preview-controller'
import { downloads } from '../stores/downloads'
import { LANE_CROP_STYLE } from '../preview/lane-skin'
import { settings } from '../stores/settings'
import PlayerBar from './PlayerBar.svelte'

/**
 * The stores are the controller's own, and so is repeat. The actions are spies.
 *
 * jsdom cannot load the player, so nothing here has a real handle, and a real `togglePlay` with
 * no handle is a no-op: a test that pressed Play and looked for an effect would pass whether or
 * not the button was wired to anything. So the bar is driven by setting the stores the way the
 * controller would, and what a press reaches is read off the spy. What each action then does is
 * the controller's own test file's business.
 */
vi.mock('../stores/preview-controller', async (importOriginal) => {
  const real = await importOriginal<typeof import('../stores/preview-controller')>()
  return {
    ...real,
    togglePlay: vi.fn(),
    skipNext: vi.fn(),
    skipPrevious: vi.fn(),
    seekTo: vi.fn(),
    playQueueEntry: vi.fn(),
    clearQueue: vi.fn(),
    registerLane: vi.fn(real.registerLane)
  }
})

const EMPTY_QUEUE = {
  entries: [] as QueueEntry[],
  index: -1,
  active: false,
  resumeAt: 0,
  failed: new Map<string, string>()
}

beforeEach(() => {
  vi.clearAllMocks()
})

/**
 * The controller's stores are module singletons, so a track left playing by one test would leak
 * into the next one's first paint. Reset them the way `closePreview()` does.
 */
afterEach(() => {
  nowPlaying.set(null)
  playerState.set('idle')
  playerError.set(null)
  progress.set(null)
  playerVolume.set(null)
  previewHost.set(null)
  previewInstrument.set(null)
  queue.set(EMPTY_QUEUE)
  downloads.set([])
  // The settings store is a singleton too, and the bar's slider follows `previewVolume` in it.
  settings.update((s) => ({ ...s, previewVolume: 50 }))
  // Repeat is deliberately NOT reset by `closePreview()`, which is the point of it: a mode
  // outlives the chart. That makes it the one store here a test has to put back by hand.
  playerRepeat.set(false)
})

const ART_URL = 'encore-art://d4e5f6'

/**
 * A fresh object every call, which is what `openPreview()` publishes on every open, including a
 * replay of the chart that just failed. Identity, not field values, is what the bar keys its
 * failure on, so tests that need "the same chart again" must still get a new object.
 */
function playing(overrides: Partial<NowPlaying> = {}): NowPlaying {
  return { title: 'YYZ', artist: 'Rush', artUrl: ART_URL, track: 'Expert Guitar', ...overrides }
}

/** A queue entry. Nothing here opens one, so its request is never called. */
function entry(id: string): QueueEntry {
  return {
    id,
    title: `Chart ${id}`,
    artist: `Artist ${id}`,
    artUrl: null,
    request: () => Promise.reject(new Error('not opened in this test'))
  }
}

/** The queue as the controller would leave it, with `over` on top. */
function queued(ids: string[], over: Partial<typeof EMPTY_QUEUE> = {}): void {
  queue.set({ ...EMPTY_QUEUE, entries: ids.map(entry), index: 0, ...over })
}

/** A preview on a surface: the chart panel or the chart page started it. */
function onSurface(state = 'playing'): void {
  nowPlaying.set(playing())
  playerState.set(state)
  previewHost.set('surface')
}

/** The queue's entry at `index`, loaded in the bar's own lane. */
function inTheBar(ids: string[], index = 0, state = 'playing'): void {
  queued(ids, { index, active: true })
  nowPlaying.set(playing({ title: `Chart ${ids[index]}`, artist: `Artist ${ids[index]}` }))
  playerState.set(state)
  previewHost.set('bar')
}

const control = (name: string | RegExp): HTMLElement => screen.getByRole('button', { name })
const refused = (el: Element): boolean => el.getAttribute('aria-disabled') === 'true'
const scrubber = (): HTMLElement => screen.getByRole('slider', { name: 'Seek' })

/**
 * The cover is `alt=""` (decorative, the title next to it already names the track) so it has no
 * accessible role or name to query by; the tag itself is the only handle on it. Absence of the
 * element is the assertion that matters either way: it is what stops a broken-image glyph.
 */
const cover = (container: HTMLElement): HTMLImageElement | null =>
  container.querySelector('img.art')

describe('PlayerBar: the cover fallback', () => {
  // The art protocol answers 404 when a chart's md5 has no cached file and 400 when the md5 is
  // malformed; both land here as a failed load, and the bar has to swap in its own placeholder.
  it('replaces a cover that fails to load with the placeholder', async () => {
    nowPlaying.set(playing())
    const { container } = render(PlayerBar)

    const img = cover(container)
    expect(img).toBeTruthy()
    expect(img?.getAttribute('src')).toBe(ART_URL)

    await fireEvent.error(img as HTMLImageElement)

    expect(cover(container)).toBeNull()
    // The placeholder is an empty styled div with no text, role or label, so its class is the
    // only evidence the bar drew a tile rather than collapsing the slot.
    expect(container.querySelector('.art.placeholder')).toBeTruthy()
  })

  // PlayerBar is mounted outside App's view chain, so it is never destroyed by navigation and a
  // sticky failure flag would outlive every route change for the rest of the session.
  it('tries a cover again when a different track starts playing', async () => {
    nowPlaying.set(playing())
    const { container } = render(PlayerBar)
    await fireEvent.error(cover(container) as HTMLImageElement)
    expect(cover(container)).toBeNull()

    nowPlaying.set(playing({ title: 'Tom Sawyer', artUrl: 'encore-art://a1b2c3' }))
    await tick()

    expect(cover(container)?.getAttribute('src')).toBe('encore-art://a1b2c3')
  })

  // The failure is pinned to the NowPlaying object, not to the URL, and this is the difference:
  // after a rescan repairs the cached file the user replays the same chart at the same art URL.
  // A URL-keyed (or plain boolean) flag would keep showing the placeholder until restart.
  it('tries a cover again when the same chart is replayed at the same url', async () => {
    nowPlaying.set(playing())
    const { container } = render(PlayerBar)
    await fireEvent.error(cover(container) as HTMLImageElement)
    expect(cover(container)).toBeNull()

    nowPlaying.set(null)
    nowPlaying.set(playing())
    await tick()

    expect(cover(container)?.getAttribute('src')).toBe(ART_URL)
  })
})

describe('PlayerBar: the volume slider', () => {
  const slider = (container: HTMLElement): HTMLInputElement | null =>
    container.querySelector('input[aria-label="Preview volume"]')

  // The preview element owns keyboard shortcuts (↑/↓/M) that call its own setVolume without
  // dispatching anything. `playerVolume` is the app's only view of them, and a slider that
  // ignored it would sit at the last value the user dragged to while the audio was elsewhere.
  it('follows a volume the preview changed on its own', async () => {
    nowPlaying.set(playing())
    const { container } = render(PlayerBar)
    playerVolume.set(70)
    await tick()
    expect(slider(container)?.value).toBe('70')

    playerVolume.set(0)
    await tick()
    expect(slider(container)?.value).toBe('0')
  })

  // …and keeps following it after the user has taken over the slider, because a keyboard
  // shortcut is the same user acting through a different control.
  it('keeps following it after the user has dragged the slider', async () => {
    nowPlaying.set(playing())
    const { container } = render(PlayerBar)
    await fireEvent.input(slider(container) as HTMLInputElement, { target: { value: '25' } })
    expect(slider(container)?.value).toBe('25')

    playerVolume.set(90)
    await tick()
    expect(slider(container)?.value).toBe('90')
  })

  // With PreviewPane mounted its slider sits beside this one, and until playback starts there is
  // no live volume to follow: each slider commits through the controller into settings, and that
  // store is the one truth. The bar has to keep following it after its own drag, or the two
  // sliders disagree until the next play snaps them together. The store is driven directly here
  // because `patchSettings` sets it synchronously before its IPC write, and that update is all
  // the bar can see of the pane's commit.
  it('keeps following the stored volume after the user has dragged the slider', async () => {
    const { container } = render(PlayerBar)
    await fireEvent.input(slider(container) as HTMLInputElement, { target: { value: '65' } })
    expect(slider(container)?.value).toBe('65')

    settings.update((s) => ({ ...s, previewVolume: 40 }))
    await tick()
    expect(slider(container)?.value).toBe('40')
  })
})

/**
 * What every control does in every state, which is the whole of what this bar is for.
 *
 * It used to cede its play and seek to whichever surface held the preview, and a preview can
 * only exist while a surface holds one, so in every state where it had a chart in it the bar was
 * a title and an empty middle. It drives the one handle now, wherever that handle is drawn.
 *
 * Every control is drawn in every state, so nothing in the bar moves when a chart arrives. One
 * that cannot act is refused with `aria-disabled` and says why in its `title`. It is never
 * `disabled`: Chromium suppresses every event on a disabled control, the tooltip included, so a
 * reason put on one is a reason nobody can read.
 */
describe('PlayerBar: every control, in every state', () => {
  /** Each control's refusal, or null where it can act. Repeat and Queue are never refused. */
  const reasons = (): Record<string, string | null> => {
    const why = (el: HTMLElement): string | null => (refused(el) ? el.getAttribute('title') : null)
    return {
      previous: why(control('Previous')),
      play: why(control(/^(Play|Pause) preview$/)),
      next: why(control('Next')),
      seek: why(scrubber()),
      lane: why(control('Lane'))
    }
  }

  it('draws all of them with nothing loaded, each refused for a reason it gives', () => {
    render(PlayerBar)

    expect(reasons()).toEqual({
      previous: 'Nothing is playing',
      play: 'Nothing to play. Press play on a chart.',
      next: 'Nothing is queued after this',
      seek: 'Nothing is playing',
      lane: 'Nothing is playing in the bar'
    })
    // The two that are never refused: a mode that can be armed, and a list that can be opened.
    expect(refused(control('Repeat'))).toBe(false)
    expect(refused(control('Queue'))).toBe(false)
  })

  it('never uses `disabled`, which would take the tooltip away with the click', () => {
    const { container } = render(PlayerBar)
    for (const button of container.querySelectorAll('button')) {
      expect(button.disabled, button.getAttribute('aria-label') ?? '').toBe(false)
    }
  })

  it('drives a preview a surface is showing, which is the state it used to go blank in', async () => {
    onSurface()
    progress.set({ percent: 10, currentMs: 10_000, totalMs: 100_000 })
    render(PlayerBar)

    expect(reasons()).toEqual({
      previous: null,
      play: null,
      // One chart, played by hand, with no list behind it.
      next: 'Nothing is queued after this',
      seek: null,
      // It is in the chart panel or on the chart page, and cannot be in two places.
      lane: 'The lane is already on screen, where this preview was started'
    })

    await fireEvent.click(control('Pause preview'))
    expect(togglePlay).toHaveBeenCalledTimes(1)
    await fireEvent.click(control('Previous'))
    expect(skipPrevious).toHaveBeenCalledTimes(1)
    await fireEvent.click(control('Next'))
    expect(skipNext).not.toHaveBeenCalled()
  })

  it('says Pause while it is playing and Play while it is not', async () => {
    onSurface('playing')
    render(PlayerBar)
    expect(screen.queryByRole('button', { name: 'Pause preview' })).toBeTruthy()

    playerState.set('paused')
    await tick()
    expect(screen.queryByRole('button', { name: 'Play preview' })).toBeTruthy()
    expect(refused(control('Play preview'))).toBe(false)

    // An ended chart is one Play starts again.
    playerState.set('ended')
    await tick()
    expect(refused(control('Play preview'))).toBe(false)
  })

  it('refuses play, previous and seek while a chart is loading', async () => {
    onSurface('loading')
    render(PlayerBar)

    expect(reasons()).toMatchObject({
      previous: 'Loading the chart',
      play: 'Loading the chart',
      seek: 'Loading the chart'
    })
    await fireEvent.click(control('Play preview'))
    await fireEvent.click(control('Previous'))
    expect(togglePlay).not.toHaveBeenCalled()
    expect(skipPrevious).not.toHaveBeenCalled()
  })

  it('refuses play on a preview that did not load, and says what went wrong', () => {
    onSurface('error')
    playerError.set('No guitar track at expert')
    render(PlayerBar)

    expect(reasons()).toMatchObject({
      play: 'This preview did not load: No guitar track at expert',
      seek: 'This preview did not load'
    })
  })

  it('refuses the scrubber until the player has reported how long the chart is', async () => {
    onSurface()
    render(PlayerBar)
    expect(reasons().seek).toBe('Loading the chart')

    progress.set({ percent: 0, currentMs: 0, totalMs: 100_000 })
    await tick()
    expect(reasons().seek).toBeNull()
  })

  it('has every control live while the queue plays in the bar', async () => {
    inTheBar(['a', 'b', 'c'], 1)
    progress.set({ percent: 10, currentMs: 10_000, totalMs: 100_000 })
    render(PlayerBar)

    expect(reasons()).toEqual({ previous: null, play: null, next: null, seek: null, lane: null })

    await fireEvent.click(control('Next'))
    expect(skipNext).toHaveBeenCalledTimes(1)
    await fireEvent.click(control('Previous'))
    expect(skipPrevious).toHaveBeenCalledTimes(1)
    await fireEvent.click(control('Pause preview'))
    expect(togglePlay).toHaveBeenCalledTimes(1)
  })

  it('refuses next on the last chart, and takes it back when repeat would go round', async () => {
    inTheBar(['a', 'b', 'c'], 2)
    render(PlayerBar)
    expect(reasons().next).toBe('This is the last chart in the queue. Repeat starts it again.')

    playerRepeat.set(true)
    await tick()
    expect(reasons().next).toBeNull()
  })

  it('refuses next in a queue of one, whatever repeat says', async () => {
    inTheBar(['a'])
    render(PlayerBar)
    expect(reasons().next).toBe('This is the only chart in the queue')

    playerRepeat.set(true)
    await tick()
    expect(reasons().next).toBe('This is the only chart in the queue')
    // Previous is still live: it starts the chart again.
    expect(reasons().previous).toBeNull()
  })

  it('offers to pick a waiting queue back up, with nothing loaded', async () => {
    queued(['a', 'b', 'c'], { index: 1, active: false, resumeAt: 40 })
    render(PlayerBar)

    expect(reasons()).toEqual({
      previous: null,
      play: null,
      next: null,
      seek: 'Press play to pick the queue back up',
      lane: 'Press play to pick the queue back up'
    })
    await fireEvent.click(control('Play preview'))
    expect(togglePlay).toHaveBeenCalledTimes(1)
  })

  it('keeps next and previous on the queue while a chart played by hand is over it', async () => {
    queued(['a', 'b', 'c'], { index: 1, active: false, resumeAt: 40 })
    onSurface()
    render(PlayerBar)

    expect(reasons()).toMatchObject({ previous: null, play: null, next: null })
    await fireEvent.click(control('Next'))
    expect(skipNext).toHaveBeenCalledTimes(1)
  })

  it('says what Previous will do, which is two different things', async () => {
    onSurface()
    render(PlayerBar)
    expect(control('Previous').getAttribute('title')).toBe('Back to the start')

    queued(['a', 'b'], { active: false })
    await tick()
    expect(control('Previous').getAttribute('title')).toBe(
      'Previous chart, or back to the start of this one'
    )
  })
})

describe('PlayerBar: the DOWNLOADS toggle', () => {
  const toggle = (container: HTMLElement): HTMLButtonElement | null =>
    container.querySelector('button.dl')

  // The bar's toggle and the sidebar's Downloads row open the same panel, so they have to say
  // the same thing about it. `aria-expanded` is what the sidebar row already carries; the `open`
  // class is the hook the stylesheet hangs the shared open-state visual on. jsdom cannot see
  // the paint, so the class is the only evidence here.
  it('says the panel is closed until it is opened', () => {
    const { container } = render(PlayerBar)
    const button = toggle(container)
    expect(button?.getAttribute('aria-expanded')).toBe('false')
    expect(button?.classList.contains('open')).toBe(false)
    expect(container.querySelector('.panel')).toBeNull()
  })

  it('reflects the panel it opened, and closes it on the next press', async () => {
    const { container } = render(PlayerBar)
    const button = toggle(container) as HTMLButtonElement

    await fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(button.classList.contains('open')).toBe(true)
    expect(container.querySelector('.panel')).toBeTruthy()

    await fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(button.classList.contains('open')).toBe(false)
    expect(container.querySelector('.panel')).toBeNull()
  })

  it('follows the state App binds in, so the sidebar can open it too', () => {
    const { container } = render(PlayerBar, { open: true })
    const button = toggle(container) as HTMLButtonElement
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(button.classList.contains('open')).toBe(true)
    expect(container.querySelector('.panel')).toBeTruthy()
  })

  /**
   * A glyph where there was a word, because the word is what the bar had no room for once it
   * carried a transport, and the sidebar row beside it says "Downloads" in full. The name a
   * screen reader hears is still the word, and still the count while something is coming down.
   */
  it('is named in words though it is drawn as a glyph', async () => {
    render(PlayerBar)
    expect(control('DOWNLOADS').textContent?.trim()).toBe('')

    downloads.set([
      { md5: 'a', folderName: 'A', status: 'running', percent: 40 },
      { md5: 'b', folderName: 'B', status: 'queued', percent: null },
      { md5: 'c', folderName: 'C', status: 'done', percent: 100 }
    ] as never)
    await tick()
    const busy = control('DOWNLOADING 2 · 40%')
    expect(busy.querySelector('.count')?.textContent).toBe('2')
  })
})

describe('PlayerBar: repeat', () => {
  /**
   * With the transport, which is where the design draws it. It was moved out to sit by the
   * volume slider when the transport was ceded to the surface in every state that had a chart
   * in it: a repeat drawn there could only be reached while nothing was playing. The transport
   * is never ceded now, so it is back.
   */
  it('sits in the transport, after next', () => {
    const { container } = render(PlayerBar)
    const order = [...container.querySelectorAll('.transport button')].map((b) =>
      b.getAttribute('aria-label')
    )
    expect(order).toEqual(['Previous', 'Play preview', 'Next', 'Repeat'])
  })

  it('draws no shuffle, which nothing in the app can do', () => {
    render(PlayerBar)
    expect(screen.queryByRole('button', { name: /shuffle/i })).toBeNull()
    expect(screen.queryByTitle(/shuffle/i)).toBeNull()
  })

  it('starts off and says so', () => {
    nowPlaying.set(playing())
    render(PlayerBar)
    expect(control('Repeat').getAttribute('aria-pressed')).toBe('false')
  })

  it('turns on and off again, and says which it is', async () => {
    nowPlaying.set(playing())
    render(PlayerBar)
    const repeat = control('Repeat')

    await fireEvent.click(repeat)
    expect(repeat.getAttribute('aria-pressed')).toBe('true')

    await fireEvent.click(repeat)
    expect(repeat.getAttribute('aria-pressed')).toBe('false')
  })

  it('follows the store, so a second transport cannot disagree with it', async () => {
    // PreviewPane's transport sits beside this one on the chart page, and both read the same
    // mode. A button that only followed its own clicks would drift the moment anything else
    // set it.
    nowPlaying.set(playing())
    render(PlayerBar)
    playerRepeat.set(true)
    await tick()
    expect(control('Repeat').getAttribute('aria-pressed')).toBe('true')
  })

  it('stays pressable with nothing playing, unlike the play button', async () => {
    // A mode, not an action: it outlives the chart it was armed on, and arming it before
    // pressing Play in the rail is a thing to do.
    render(PlayerBar)
    const repeat = control('Repeat')
    expect(refused(repeat)).toBe(false)

    await fireEvent.click(repeat)
    expect(repeat.getAttribute('aria-pressed')).toBe('true')
  })

  it('keeps its state across the track it was armed on', async () => {
    // closePreview runs on every navigation and clears `nowPlaying`. The mode is not track
    // state and must not go with it.
    nowPlaying.set(playing())
    render(PlayerBar)
    await fireEvent.click(control('Repeat'))

    nowPlaying.set(null)
    await tick()
    expect(control('Repeat').getAttribute('aria-pressed')).toBe('true')

    nowPlaying.set(playing({ title: 'Limelight' }))
    await tick()
    expect(control('Repeat').getAttribute('aria-pressed')).toBe('true')
  })

  it('says what it would repeat, which is the queue when there is one', async () => {
    onSurface()
    render(PlayerBar)
    expect(control('Repeat').getAttribute('title')).toBe('Play the preview again when it ends')

    queued(['a', 'b'], { active: false })
    await tick()
    expect(control('Repeat').getAttribute('title')).toBe('Start the queue again when it ends')
  })
})

/**
 * The left group, which is the bar at rest and the bar with a song in it.
 *
 * jsdom applies no CSS and computes no layout, so nothing here can see how wide the box is or
 * which half of the second line gives way first. `scripts/measure-player-bar.mjs` prints both, at
 * every width the shell supports, against the longest title measured on api.enchor.us. What is
 * pinnable is what the group SAYS, and that it says it in the same three slots either way.
 */
describe('PlayerBar: the name group', () => {
  const slots = (container: HTMLElement): string[] =>
    [...(container.querySelector('.now')?.children ?? [])].map((el) => el.className.split(' ')[0])

  /**
   * The bar used to answer "nothing is previewing" with the word ENCORE, which named the app in
   * the one place nobody needs telling and left two thirds of the group blank. Two states, one
   * shape: a tile, a name and a line under it, whether or not there is a chart to put in them.
   */
  it('is composed with nothing playing, rather than a wordmark in an empty box', () => {
    const { container } = render(PlayerBar)

    expect(container.querySelector('.wordmark')).toBeNull()
    expect(container.textContent).not.toContain('ENCORE')
    expect(screen.getByText('Nothing playing')).toBeTruthy()
    expect(screen.getByText('Press play on a chart')).toBeTruthy()
    expect(slots(container)).toEqual(['art', 'meta'])
  })

  it('keeps that shape when a chart arrives, so nothing in the bar jumps', () => {
    nowPlaying.set(playing())
    const { container } = render(PlayerBar)

    expect(slots(container)).toEqual(['art', 'meta'])
    expect(container.querySelector('.now .title')?.textContent).toBe('YYZ')
  })

  /**
   * The track, which is the one thing on this line the rest of the bar does not already say.
   *
   * It is not derived here from `instrument` and `difficulty`: those are the chart format's keys
   * ('guitarghl', 'expert') and the surface that opened the preview is the one holding the label
   * list. The controller carries the words across, so the bar names the track in the words the
   * rail's badge and the pane's selects use.
   */
  it('names the chart and the track being previewed', () => {
    nowPlaying.set(playing({ artist: 'Rush', track: 'Hard Bass' }))
    const { container } = render(PlayerBar)

    expect(container.querySelector('.now .title')?.textContent).toBe('YYZ')
    expect(container.querySelector('.now .artist')?.textContent).toBe('Rush')
    expect(container.querySelector('.now .track-name')?.textContent).toBe('Hard Bass')
  })

  it('still names the track for a chart that credits no artist', () => {
    nowPlaying.set(playing({ artist: '', track: 'Expert Drums' }))
    const { container } = render(PlayerBar)

    expect(container.querySelector('.now .artist')?.textContent).toBe('')
    expect(container.querySelector('.now .track-name')?.textContent).toBe('Expert Drums')
  })

  it('carries the whole name as a tooltip, because the box is a fixed share of the bar', () => {
    const long = 'Untouched (live for Like A Version) (Harmonies)'
    nowPlaying.set(playing({ title: long }))
    const { container } = render(PlayerBar)
    expect(container.querySelector('.now .title')?.getAttribute('title')).toBe(long)
  })

  /**
   * A queue that was interrupted, or that stopped, still has a chart it is on. The bar names
   * that chart rather than going back to "Nothing playing", because Play would start it.
   */
  it('names the chart a waiting queue is on, with nothing loaded', () => {
    queued(['a', 'b', 'c'], { index: 1, active: false })
    const { container } = render(PlayerBar)

    expect(container.querySelector('.now .title')?.textContent).toBe('Chart b')
    expect(container.querySelector('.now .artist')?.textContent).toBe('Artist b')
    expect(container.querySelector('.now .track-name')?.textContent).toBe('')
    expect(screen.queryByText('Nothing playing')).toBeNull()
  })

  it('names the chart that is loaded over the one the queue is waiting on', () => {
    queued(['a', 'b'], { index: 1, active: false })
    onSurface()
    const { container } = render(PlayerBar)
    expect(container.querySelector('.now .title')?.textContent).toBe('YYZ')
  })

  it('says why the queue stopped, when it stopped on a chart that would not load', () => {
    queued(['a', 'b'], {
      index: 1,
      active: false,
      failed: new Map([['b', 'The chart folder is gone']])
    })
    const { container } = render(PlayerBar)

    expect(container.querySelector('.now .title')?.textContent).toBe('Chart b')
    expect(container.querySelector('.now .stopped')?.textContent).toBe(
      'Would not load: The chart folder is gone'
    )
  })

  /**
   * Rules jsdom cannot compute, read out of the source instead, because each is a decision
   * rather than a default and each fails silently.
   *
   * The track is pinned beside the artist and never shrinks: the title above already carries the
   * song, so a long artist crowding out which instrument and difficulty are playing would lose
   * the only new thing on the line. And the separator belongs to the track rather than to the
   * artist, so a chart with no artist gets the track with nothing in front of it, and a queue
   * entry whose track is not known yet gets no separator with nothing after it.
   */
  it('declares the rules on that line that jsdom cannot show', () => {
    const styles = barStyles()

    expect(/\.track-name\s*\{[^}]*flex:\s*none/.test(styles)).toBe(true)
    // And never more than half the line, so a track nobody can shorten cannot cut the artist
    // down to nine characters.
    expect(/\.track-name\s*\{[^}]*max-width:\s*50%/.test(styles)).toBe(true)
    // The artist is the half that gives way, through the ellipsis rule it shares with the title.
    expect(/\.title,\s*\n\s*\.artist\s*\{[^}]*text-overflow:\s*ellipsis/.test(styles)).toBe(true)
    expect(/\.artist\s*\{[^}]*min-width:\s*0/.test(styles)).toBe(true)
    // The cap above is half of the box the two lines are in, so that box has to be the room
    // there is and not the width of its own words: sized to a short artist and its track, half
    // of it cut "Expert Guitar" short beside an empty bar. Seen in `scripts/measure-queue.mjs`.
    expect(/\.meta\s*\{[^}]*flex:\s*1;/.test(styles)).toBe(true)
    expect(
      /\.artist:not\(:empty\)\s*\+\s*\.track-name:not\(:empty\)::before\s*\{[^}]*content:/.test(
        styles
      )
    ).toBe(true)
  })
})

/** The component's stylesheet with the comments out, since half of them describe the rules. */
function barStyles(): string {
  const source = readFileSync(join(__dirname, 'PlayerBar.svelte'), 'utf8')
  return (/<style>([\s\S]*)<\/style>/.exec(source)?.[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '')
}

describe('PlayerBar: the scrubber', () => {
  /** jsdom lays nothing out, so the scrubber is given the box a click is measured against. */
  function sized(el: HTMLElement, left: number, width: number): void {
    el.getBoundingClientRect = () =>
      ({
        left,
        width,
        right: left + width,
        top: 0,
        bottom: 20,
        height: 20,
        x: left,
        y: 0
      }) as DOMRect
  }

  it('draws a fill and a handle, both off the same number, between the two times', async () => {
    onSurface()
    progress.set({ percent: 42, currentMs: 42_000, totalMs: 100_000 })
    const { container } = render(PlayerBar)
    await tick()

    const fill = container.querySelector('.seek .fill') as HTMLElement
    const knob = container.querySelector('.seek .knob') as HTMLElement
    expect(fill.style.getPropertyValue('--p')).toBe('0.42')
    expect(knob.style.getPropertyValue('--p')).toBe('0.42')
    expect([...container.querySelectorAll('.transport .time')].map((el) => el.textContent)).toEqual(
      ['0:42', '1:40']
    )
  })

  it('seeks to where it was pressed', async () => {
    onSurface()
    progress.set({ percent: 0, currentMs: 0, totalMs: 100_000 })
    render(PlayerBar)
    sized(scrubber(), 100, 400)

    await fireEvent.click(scrubber(), { clientX: 200 })
    expect(seekTo).toHaveBeenCalledWith(25)
    // A press that lands outside the box is the nearer end of it, not a seek past the chart.
    await fireEvent.click(scrubber(), { clientX: 900 })
    expect(seekTo).toHaveBeenLastCalledWith(100)
  })

  it('is a slider to a screen reader, and says where it is in time', async () => {
    onSurface()
    progress.set({ percent: 42, currentMs: 42_000, totalMs: 100_000 })
    render(PlayerBar)
    await tick()

    expect(scrubber().getAttribute('aria-valuenow')).toBe('42')
    expect(scrubber().getAttribute('aria-valuetext')).toBe('0:42 of 1:40')
    expect(scrubber().getAttribute('tabindex')).toBe('0')
  })

  it('answers the arrow keys in five second steps, and Home', async () => {
    onSurface()
    progress.set({ percent: 50, currentMs: 50_000, totalMs: 100_000 })
    render(PlayerBar)

    // The seek is a percentage worked out from milliseconds, so it is close to and not equal.
    const last = (): number => vi.mocked(seekTo).mock.lastCall?.[0] ?? NaN
    await fireEvent.keyDown(scrubber(), { key: 'ArrowRight' })
    expect(last()).toBeCloseTo(55, 9)
    await fireEvent.keyDown(scrubber(), { key: 'ArrowLeft' })
    expect(last()).toBeCloseTo(45, 9)
    await fireEvent.keyDown(scrubber(), { key: 'Home' })
    expect(last()).toBe(0)
    // Any other key is not the scrubber's to take.
    await fireEvent.keyDown(scrubber(), { key: 'a' })
    expect(seekTo).toHaveBeenCalledTimes(3)
  })

  it('does not run past either end of the chart from the keyboard', async () => {
    onSurface()
    progress.set({ percent: 98, currentMs: 98_000, totalMs: 100_000 })
    render(PlayerBar)
    await fireEvent.keyDown(scrubber(), { key: 'ArrowRight' })
    expect(seekTo).toHaveBeenLastCalledWith(100)

    progress.set({ percent: 2, currentMs: 2000, totalMs: 100_000 })
    await tick()
    await fireEvent.keyDown(scrubber(), { key: 'ArrowLeft' })
    expect(seekTo).toHaveBeenLastCalledWith(0)
  })

  it('seeks nothing while it is refused, from the pointer or the keyboard', async () => {
    render(PlayerBar)
    sized(scrubber(), 0, 400)
    await fireEvent.click(scrubber(), { clientX: 200 })
    await fireEvent.keyDown(scrubber(), { key: 'ArrowRight' })
    expect(seekTo).not.toHaveBeenCalled()
  })

  it('shows where a waiting queue was left, without claiming a time it does not have', async () => {
    queued(['a', 'b'], { index: 0, active: false, resumeAt: 40 })
    const { container } = render(PlayerBar)
    await tick()

    const fill = container.querySelector('.seek .fill') as HTMLElement
    expect(fill.style.getPropertyValue('--p')).toBe('0.4')
    expect(scrubber().getAttribute('aria-valuetext')).toBe('40 percent')
    expect([...container.querySelectorAll('.transport .time')].map((el) => el.textContent)).toEqual(
      ['0:00', '0:00']
    )
  })
})

describe('PlayerBar: the queue button and its list', () => {
  const list = (container: HTMLElement): HTMLElement | null =>
    container.querySelector('[aria-label="Play queue"]')

  it('carries the count, and says it in words to a screen reader', () => {
    queued(
      Array.from({ length: 12 }, (_, i) => String(i)),
      { active: false }
    )
    render(PlayerBar)

    const button = control('Queue, 12 charts')
    expect(button.querySelector('.word')?.textContent).toBe('Queue')
    expect(button.querySelector('.count')?.textContent).toBe('12')
  })

  it('draws no count for an empty queue, and still opens to say it is empty', async () => {
    const { container } = render(PlayerBar)
    const button = control('Queue')
    expect(button.querySelector('.count')).toBeNull()
    expect(button.getAttribute('aria-expanded')).toBe('false')

    await fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(list(container)?.textContent).toContain('The queue is empty')
    // Nothing to clear, so no Clear.
    expect(
      within(list(container) as HTMLElement).queryByRole('button', { name: 'Clear' })
    ).toBeNull()
  })

  it('lists the queue, marks the chart it is on, and says what that chart is doing', async () => {
    inTheBar(['a', 'b', 'c'], 1)
    const { container } = render(PlayerBar)
    await fireEvent.click(control('Queue, 3 charts'))

    const rows = [...(list(container) as HTMLElement).querySelectorAll('.row')]
    expect(rows.map((r) => r.querySelector('.name')?.textContent)).toEqual([
      'Chart a',
      'Chart b',
      'Chart c'
    ])
    expect(rows.map((r) => r.getAttribute('aria-current'))).toEqual([null, 'true', null])
    expect(rows[1].querySelector('.doing')?.textContent).toBe('Playing')

    playerState.set('paused')
    await tick()
    expect(rows[1].querySelector('.doing')?.textContent).toBe('Paused')
  })

  it('says a queue that is not what is loaded is waiting', async () => {
    queued(['a', 'b'], { index: 1, active: false })
    const { container } = render(PlayerBar)
    await fireEvent.click(control('Queue, 2 charts'))
    expect(list(container)?.querySelector('.row.current .doing')?.textContent).toBe('Waiting')
  })

  it('plays the row that is pressed', async () => {
    inTheBar(['a', 'b', 'c'])
    const { container } = render(PlayerBar)
    await fireEvent.click(control('Queue, 3 charts'))

    await fireEvent.click((list(container) as HTMLElement).querySelectorAll('.row')[2])
    expect(playQueueEntry).toHaveBeenCalledWith(2)
  })

  it('clears from the list', async () => {
    inTheBar(['a', 'b'])
    const { container } = render(PlayerBar)
    await fireEvent.click(control('Queue, 2 charts'))

    await fireEvent.click(
      within(list(container) as HTMLElement).getByRole('button', { name: 'Clear' })
    )
    expect(clearQueue).toHaveBeenCalledTimes(1)
  })

  /**
   * A chart that would not load is stepped over, and that has to be said somewhere or the user
   * is left wondering where a chart went. The button owns up to it before the list is opened,
   * the list keeps the reason beside the chart, and a screen reader is told as it happens.
   */
  it('owns up to a chart that would not load, and keeps the reason beside it', async () => {
    inTheBar(['a', 'b', 'c'], 2)
    const { container } = render(PlayerBar)
    const button = control('Queue, 3 charts')
    expect(button.classList.contains('warn')).toBe(false)
    expect(screen.getByRole('status').textContent).toBe('')

    queue.update((q) => ({ ...q, failed: new Map([['b', 'The chart folder is gone']]) }))
    await tick()

    expect(button.classList.contains('warn')).toBe(true)
    expect(button.getAttribute('title')).toBe(
      '1 in the queue would not load. Open it for the reasons.'
    )
    expect(screen.getByRole('status').textContent).toBe(
      'Skipped Chart b, which would not load: The chart folder is gone'
    )

    await fireEvent.click(button)
    const rows = [...(list(container) as HTMLElement).querySelectorAll('.row')]
    expect(rows[1].querySelector('.why')?.textContent).toBe(
      'Would not load: The chart folder is gone'
    )
    expect(rows[0].querySelector('.why')).toBeNull()
  })

  /**
   * "Play all" on a library is a queue of thousands. The list draws where the user is and what
   * is coming, and says how much more there is, instead of mounting a button for every chart.
   */
  it('draws a window of a long queue and counts the rest', async () => {
    const ids = Array.from({ length: 500 }, (_, i) => String(i))
    inTheBar(ids, 100)
    const { container } = render(PlayerBar)
    await fireEvent.click(control('Queue, 500 charts'))

    const panel = list(container) as HTMLElement
    const rows = [...panel.querySelectorAll('.row')]
    // Two behind, the current one, and forty ahead.
    expect(rows).toHaveLength(43)
    expect(rows[0].querySelector('.pos')?.textContent).toBe('99')
    expect(rows[2].getAttribute('aria-current')).toBe('true')
    expect(rows[2].querySelector('.pos')?.textContent).toBe('101')
    expect(panel.textContent).toContain('98 before these')
    expect(panel.textContent).toContain('and 359 more after these')
    // The position a row plays is its place in the queue, not its place in the window.
    await fireEvent.click(rows[5])
    expect(playQueueEntry).toHaveBeenCalledWith(103)
  })

  it('lists the same chart twice when it was queued twice', async () => {
    inTheBar(['a', 'a', 'b'])
    const { container } = render(PlayerBar)
    await fireEvent.click(control('Queue, 3 charts'))
    expect((list(container) as HTMLElement).querySelectorAll('.row')).toHaveLength(3)
  })

  /**
   * The queue's list and the downloads panel float in the same place. Opening one closes the
   * other, and the downloads panel's state is App's, so closing it here is what stops the
   * sidebar's Downloads row saying its panel is still showing.
   */
  it('closes the downloads panel when it opens, and closes when that panel opens', async () => {
    const { container } = render(PlayerBar, { open: true })
    expect(container.querySelector('button.dl')?.getAttribute('aria-expanded')).toBe('true')

    await fireEvent.click(control('Queue'))
    expect(list(container)).toBeTruthy()
    expect(container.querySelector('button.dl')?.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelectorAll('.panel')).toHaveLength(1)

    await fireEvent.click(container.querySelector('button.dl') as HTMLElement)
    expect(list(container)).toBeNull()
    expect(control('Queue').getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelectorAll('.panel')).toHaveLength(1)
  })

  it('closes from its own control, on Escape, and on a press anywhere else', async () => {
    const { container } = render(PlayerBar)

    await fireEvent.click(control('Queue'))
    await fireEvent.click(screen.getByRole('button', { name: 'Close queue' }))
    expect(list(container)).toBeNull()

    await fireEvent.click(control('Queue'))
    await fireEvent.keyDown(window, { key: 'Escape' })
    expect(list(container)).toBeNull()

    await fireEvent.click(control('Queue'))
    await fireEvent.pointerDown(document.body)
    expect(list(container)).toBeNull()
  })

  it('stays open for a press inside it, and for the press on its own button', async () => {
    inTheBar(['a', 'b'])
    const { container } = render(PlayerBar)
    const button = control('Queue, 2 charts')
    await fireEvent.click(button)

    await fireEvent.pointerDown((list(container) as HTMLElement).querySelector('.row') as Element)
    expect(list(container)).toBeTruthy()
    // The button's own click is what closes it. A pointerdown that closed it first would be
    // followed by a click that opened it again.
    await fireEvent.pointerDown(button)
    expect(list(container)).toBeTruthy()
    await fireEvent.click(button)
    expect(list(container)).toBeNull()
  })
})

/**
 * The bar's own highway, which is where the queue plays.
 *
 * Playback is view-bound: the player element disposes itself when it leaves the document, so a
 * preview can only exist inside an element that is on the page. The chart panel and the chart
 * page each have one and each goes with the screen; the bar's is the one that does not, which is
 * what lets a queue outlive closing the panel or opening Settings.
 *
 * jsdom has no WebGL and lays nothing out, so that a chart really draws in here is
 * `scripts/measure-queue.mjs`'s to show. What is pinned is that the element is handed to the
 * controller, that it is in the document whether or not it is shown, and what the toggle does.
 */
describe('PlayerBar: the lane', () => {
  const lane = (container: HTMLElement): HTMLElement =>
    container.querySelector('.lane') as HTMLElement
  const hidden = (el: HTMLElement): boolean =>
    (el as HTMLElement & { inert?: boolean }).inert === true || el.hasAttribute('inert')

  it('hands the controller an element of its own for the queue, once', () => {
    const { container } = render(PlayerBar)
    expect(registerLane).toHaveBeenCalledTimes(1)
    expect(registerLane).toHaveBeenCalledWith(container.querySelector('.lane .viewport'))
  })

  it('keeps that element in the document while the lane is hidden', () => {
    const { container } = render(PlayerBar)
    expect(lane(container).classList.contains('shown')).toBe(false)
    expect(hidden(lane(container))).toBe(true)
    expect(lane(container).getAttribute('aria-hidden')).toBe('true')
    // Still there, and Svelte has drawn nothing into it: that is the controller's to fill.
    expect(container.querySelector('.lane .viewport')?.children).toHaveLength(0)
  })

  it('crops its frame the way the chart panel crops its own', () => {
    const { container } = render(PlayerBar)
    expect(container.querySelector('.lane .viewport')?.getAttribute('style')).toBe(LANE_CROP_STYLE)
  })

  it('is off until asked for, and shows and hides on the toggle while the queue plays', async () => {
    inTheBar(['a', 'b'])
    const { container } = render(PlayerBar)
    const toggle = control('Lane')
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    expect(lane(container).classList.contains('shown')).toBe(false)

    await fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(lane(container).classList.contains('shown')).toBe(true)
    expect(hidden(lane(container))).toBe(false)

    await fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    expect(lane(container).classList.contains('shown')).toBe(false)
  })

  it("does nothing when pressed with nothing of the bar's to show", async () => {
    onSurface()
    const { container } = render(PlayerBar)
    await fireEvent.click(control('Lane'))

    expect(control('Lane').getAttribute('aria-pressed')).toBe('false')
    expect(lane(container).classList.contains('shown')).toBe(false)

    // And the refused press armed nothing: a queue that starts afterwards does not arrive with
    // its lane already open, as if the user had asked for it.
    inTheBar(['a', 'b'])
    await tick()
    expect(lane(container).classList.contains('shown')).toBe(false)
  })

  /**
   * The toggle is a mode, like repeat. A queue interrupted by a chart played by hand hides the
   * lane, because the chart is being drawn somewhere else, and the lane is back when the queue is.
   */
  it('goes away while the queue is interrupted and comes back with it', async () => {
    inTheBar(['a', 'b'])
    const { container } = render(PlayerBar)
    await fireEvent.click(control('Lane'))
    expect(lane(container).classList.contains('shown')).toBe(true)

    queue.update((q) => ({ ...q, active: false }))
    previewHost.set('surface')
    await tick()
    expect(lane(container).classList.contains('shown')).toBe(false)
    expect(control('Lane').getAttribute('aria-pressed')).toBe('false')

    queue.update((q) => ({ ...q, active: true }))
    previewHost.set('bar')
    await tick()
    expect(lane(container).classList.contains('shown')).toBe(true)
  })

  it('draws the still lane while a chart loads, and only while the lane is showing', async () => {
    inTheBar(['a', 'b'], 0, 'loading')
    const { container } = render(PlayerBar)
    // Hidden: no drawing at all. The still lane is thirty shapes nobody would see.
    expect(container.querySelector('.lane svg.highway')).toBeNull()

    await fireEvent.click(control('Lane'))
    const still = container.querySelector('.lane .rest') as HTMLElement
    expect(still.querySelector('svg.highway.opening')).toBeTruthy()
    expect(still.classList.contains('gone')).toBe(false)

    playerState.set('playing')
    await tick()
    expect(still.classList.contains('gone')).toBe(true)
  })

  /**
   * The bar has no selects to read the instrument off, so the controller says which lane is
   * coming. A drum chart waits as four lanes and a six-fret chart as three.
   */
  it('waits as the lane that is coming, not always as five frets', async () => {
    inTheBar(['a', 'b'], 0, 'loading')
    const { container } = render(PlayerBar)
    await fireEvent.click(control('Lane'))
    const lanes = (): number => container.querySelectorAll('.lane svg.highway .lane').length
    expect(lanes()).toBe(5)

    previewInstrument.set('drums')
    await tick()
    expect(lanes()).toBe(4)

    previewInstrument.set('guitarghl')
    await tick()
    expect(lanes()).toBe(3)
  })

  it('moves over when a panel is open beside it', async () => {
    inTheBar(['a', 'b'])
    const { container } = render(PlayerBar)
    expect(lane(container).classList.contains('beside')).toBe(false)

    await fireEvent.click(control('Queue, 2 charts'))
    expect(lane(container).classList.contains('beside')).toBe(true)
  })

  /**
   * Hidden by `visibility`, never by `display`. The renderer measures its element once when a
   * chart loads, and an element with no box at that moment draws nothing when it is shown.
   */
  it('hides without giving up its box, which the renderer measures once', () => {
    const styles = barStyles()
    const rule = /\n {2}\.lane\s*\{([^}]*)\}/.exec(styles)?.[1] ?? ''
    expect(rule).toMatch(/visibility:\s*hidden/)
    expect(rule).not.toMatch(/display:\s*none/)
    expect(/\.lane\.shown\s*\{[^}]*visibility:\s*visible/.test(styles)).toBe(true)
    // And the frame is the 16:9 the crop is worked out for.
    expect(/\.frame\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9/.test(styles)).toBe(true)
  })
})

/**
 * The bar's own box, read out of the source because jsdom computes none of it.
 * `scripts/measure-player-bar.mjs` is where the pixels are.
 */
describe('PlayerBar: what it declares about its own layout', () => {
  const styles = barStyles()
  const rule = (selector: string): string =>
    new RegExp(`\\n {2}${selector}\\s*\\{([^}]*)\\}`).exec(styles)?.[1] ?? ''

  it('is 70px tall whatever it holds, which is the row App gives it', () => {
    expect(rule('\\.playerbar')).toMatch(/height:\s*70px/)
  })

  /**
   * The downloads panel, the queue list and the lane all anchor to App's `.foot`, the box that
   * also holds the runtime error strip. Either of these on the bar would make the bar their
   * containing block instead, and put them on top of the strip.
   */
  it('does not make itself the containing block the panels anchor to', () => {
    expect(rule('\\.playerbar')).not.toMatch(/position:\s*relative/)
    expect(rule('\\.playerbar')).not.toMatch(/container-type/)
    // The measured box is the row inside it, and the panels are that row's siblings.
    expect(rule('\\.row')).toMatch(/container-type:\s*inline-size/)
  })

  it('keeps the panels and the lane outside the measured row', () => {
    inTheBar(['a', 'b'])
    const { container } = render(PlayerBar, { open: true })
    expect(container.querySelector('.row .panel')).toBeNull()
    expect(container.querySelector('.row .lane')).toBeNull()
    expect(container.querySelector('.playerbar > .lane')).toBeTruthy()
    expect(container.querySelector('.playerbar > .panel')).toBeTruthy()
  })

  it('drops the two words on a narrow bar and keeps their glyphs', () => {
    const blocks = [...styles.matchAll(/@container \(max-width: (\d+)px\) \{/g)].map((m) => m[1])
    expect(blocks.length).toBeGreaterThan(0)
    const first = styles.slice(styles.indexOf(`@container (max-width: ${blocks[0]}px)`))
    expect(first).toMatch(/\.word\s*\{\s*display:\s*none/)
    // And the middot that separated the count from the word goes with the word.
    expect(first).toMatch(/\.word \+ \.count::before\s*\{\s*content:\s*none/)
  })

  it('never lets the right-hand group shrink, since every control in it is a fixed size', () => {
    expect(rule('\\.right')).toMatch(/flex:\s*1 0 auto/)
  })
})
