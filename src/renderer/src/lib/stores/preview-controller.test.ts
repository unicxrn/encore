import { get } from 'svelte/store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { artUrl } from '../../../../shared/art'
import type { QueueState } from './preview-controller'

// The player wrapper lazily imports 'chart-preview' (extends HTMLElement at
// import time and crashes in node). Mock the four helpers it pulls out of the
// module. The wrapper drives the package's "pre-processed data" path so it can
// keep the parsed chart, rather than the one-call loadFromUrl, and asks the
// package which kind of highway it is about to draw so it can paint Encore's
// lane over it. `textures: null` below is what makes that a no-op here: the
// skin is best effort and there is nothing to skin. See preview/lane-skin.ts.
const fetchSngFile = vi.fn(async () => new Uint8Array([1, 2, 3]))
const extractSngFile = vi.fn(async () => [{ fileName: 'notes.chart', data: new Uint8Array() }])
const prepareChartData = vi.fn(async () => preparedChart)
vi.mock('chart-preview', () => ({
  fetchSngFile: (...args: unknown[]) => fetchSngFile(...(args as [])),
  extractSngFile: (...args: unknown[]) => extractSngFile(...(args as [])),
  prepareChartData: (...args: unknown[]) => prepareChartData(...(args as [])),
  getInstrumentType: (instrument: string) => (instrument === 'drums' ? 2 : 1)
}))

/** Stands in for `prepareChartData`'s result: two sections, four notes, 100 s long. */
const preparedChart = {
  parsedChart: {
    sections: [
      { tick: 0, name: 'Intro', msTime: 0, msLength: 0 },
      { tick: 1, name: 'Chorus', msTime: 50_000, msLength: 0 }
    ],
    trackData: [
      {
        instrument: 'guitar',
        difficulty: 'expert',
        noteEventGroups: [
          [{ msTime: 0 }, { msTime: 0 }],
          [{ msTime: 50_000 }],
          [{ msTime: 99_999 }]
        ]
      }
    ]
  },
  textures: null,
  audioFiles: [],
  instrument: 'guitar',
  difficulty: 'expert',
  startDelayMs: 0,
  audioLengthMs: 100_000,
  initialSeekPercent: 0
}

interface FakeElement {
  isConnected: boolean
  shadowRoot: { appendChild: ReturnType<typeof vi.fn>; children: { textContent: string }[] }
  loadChart: ReturnType<typeof vi.fn>
  play: ReturnType<typeof vi.fn>
  pause: ReturnType<typeof vi.fn>
  setVolume: ReturnType<typeof vi.fn>
  seek: ReturnType<typeof vi.fn>
  toggleFullscreen: ReturnType<typeof vi.fn>
  dispose: ReturnType<typeof vi.fn>
  addEventListener: ReturnType<typeof vi.fn>
  removeEventListener: ReturnType<typeof vi.fn>
  getAttribute: ReturnType<typeof vi.fn>
  remove: ReturnType<typeof vi.fn>
  attributes: Record<string, string>
  fire(type: string, detail: unknown): void
  /** Mimics the element writing its `volume` attribute (setVolume, ↑/↓, mute). */
  setVolumeAttribute(value: string): void
}

/** Records observers so a test can drive the wrapper's volume-attribute watcher. */
let observers: { target: unknown; notify: () => void }[]

function makeFakeElement(): FakeElement {
  const listeners = new Map<string, Set<(event: unknown) => void>>()
  const shadowChildren: { textContent: string }[] = []
  const el: FakeElement = {
    // Set by the fake viewport's appendChild, cleared when the element is
    // removed. It is the real DOM property the player wrapper gates its listeners on.
    isConnected: false,
    shadowRoot: {
      appendChild: vi.fn((child: { textContent: string }) => shadowChildren.push(child)),
      children: shadowChildren
    },
    loadChart: vi.fn().mockResolvedValue(undefined),
    play: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn().mockResolvedValue(undefined),
    setVolume: vi.fn(),
    seek: vi.fn().mockResolvedValue(undefined),
    toggleFullscreen: vi.fn().mockResolvedValue(undefined),
    dispose: vi.fn(),
    addEventListener: vi.fn((type: string, listener: (event: unknown) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type)?.add(listener)
    }),
    removeEventListener: vi.fn((type: string, listener: (event: unknown) => void) => {
      listeners.get(type)?.delete(listener)
    }),
    attributes: {},
    getAttribute: vi.fn((name: string) => el.attributes[name] ?? null),
    remove: vi.fn(),
    fire(type: string, detail: unknown): void {
      for (const listener of listeners.get(type) ?? []) listener({ detail })
    },
    setVolumeAttribute(value: string): void {
      el.attributes.volume = value
      for (const observer of observers) if (observer.target === el) observer.notify()
    }
  }
  return el
}

/**
 * Detaches the element the way Svelte does when the pane unmounts: the DOM
 * removal runs first, and `<chart-preview-player>`'s disconnectedCallback then
 * disposes itself, emitting one last state change while the controller is
 * still subscribed.
 */
function simulateDomRemoval(el: FakeElement): void {
  el.isConnected = false
  el.fire('player-statechange', { state: 'idle', previousState: 'playing' })
}

let elements: FakeElement[]
let settingsSet: ReturnType<typeof vi.fn>

function makeViewport(): { el: HTMLElement; appendChild: ReturnType<typeof vi.fn> } {
  const appendChild = vi.fn((child: FakeElement) => {
    child.isConnected = true
  })
  return { el: { appendChild } as unknown as HTMLElement, appendChild }
}

const request = {
  title: 'Song',
  artist: 'Artist',
  artUrl: 'https://art.example/x.jpg',
  // The words, not the keys below: the surface that opens a preview owns the label list, and
  // this is what the player bar's second line prints.
  track: 'Expert Guitar',
  source: { kind: 'url' as const, url: 'https://files.enchor.us/abc.sng' },
  instrument: 'guitar',
  difficulty: 'expert'
}

beforeEach(() => {
  elements = []
  observers = []
  settingsSet = vi.fn().mockResolvedValue(undefined)
  ;(globalThis as Record<string, unknown>).document = {
    createElement: vi.fn((tag: string) => {
      // The wrapper also creates a <style> for the shadow root; only the player
      // element goes on the list the tests reach for.
      if (tag === 'style') return { textContent: '' }
      const el = makeFakeElement()
      elements.push(el)
      return el
    })
  }
  ;(globalThis as Record<string, unknown>).window = {
    encore: {
      settingsGet: vi.fn().mockResolvedValue({}),
      settingsSet
    }
  }
  // Node has no MutationObserver; the wrapper watches the element's `volume`
  // attribute with one because the element has no volume event.
  ;(globalThis as Record<string, unknown>).MutationObserver = class {
    private entries: { target: unknown; notify: () => void }[] = []
    constructor(private callback: () => void) {}
    observe(target: unknown): void {
      const entry = { target, notify: this.callback }
      this.entries.push(entry)
      observers.push(entry)
    }
    disconnect(): void {
      observers = observers.filter((o) => !this.entries.includes(o))
      this.entries = []
    }
  }
})

afterEach(() => {
  delete (globalThis as Record<string, unknown>).document
  delete (globalThis as Record<string, unknown>).window
  delete (globalThis as Record<string, unknown>).MutationObserver
  vi.resetModules()
  vi.restoreAllMocks()
  fetchSngFile.mockClear()
  extractSngFile.mockClear()
  prepareChartData.mockClear()
})

async function importController(): Promise<typeof import('./preview-controller')> {
  return import('./preview-controller')
}

describe('preview controller', () => {
  it('openPreview appends into the registered viewport, loads, plays and wires stores', async () => {
    const ctl = await importController()
    const viewport = makeViewport()
    ctl.registerViewport(viewport.el)
    await ctl.openPreview(request)

    expect(elements).toHaveLength(1)
    const el = elements[0]
    expect(viewport.appendChild).toHaveBeenCalledWith(el)
    expect(fetchSngFile).toHaveBeenCalledWith(request.source.url, expect.anything())
    expect(prepareChartData).toHaveBeenCalledWith(
      await extractSngFile.mock.results[0].value,
      'guitar',
      'expert',
      0,
      {}
    )
    expect(el.loadChart).toHaveBeenCalledWith(preparedChart)
    // Volume comes from the settings store default (50).
    expect(el.setVolume).toHaveBeenCalledWith(50)
    expect(el.play).toHaveBeenCalledTimes(1)
    expect(get(ctl.nowPlaying)).toEqual({
      title: 'Song',
      artist: 'Artist',
      artUrl: 'https://art.example/x.jpg',
      track: 'Expert Guitar'
    })
    expect(get(ctl.previewHost)).toBe('surface')
    expect(get(ctl.previewInstrument)).toBe('guitar')

    el.fire('player-statechange', { state: 'playing', previousState: 'ready' })
    expect(get(ctl.playerState)).toBe('playing')

    el.fire('player-progress', { percent: 0.25, currentMs: 30000, totalMs: 120000 })
    expect(get(ctl.progress)).toEqual({ percent: 25, currentMs: 30000, totalMs: 120000 })

    el.fire('player-error', { error: new Error('boom') })
    expect(get(ctl.playerState)).toBe('error')
  })

  it("carries a local chart's art-protocol URL into nowPlaying unchanged", async () => {
    // The player bar renders $nowPlaying.artUrl verbatim, so anything the controller does to
    // the URL (normalising, stripping the custom scheme) would silently blank the cover for
    // every local chart. Pins the pass-through.
    const ctl = await importController()
    ctl.registerViewport(makeViewport().el)
    const cover = artUrl('b'.repeat(32))
    await ctl.openPreview({ ...request, artUrl: cover })

    expect(get(ctl.nowPlaying)?.artUrl).toBe(cover)
  })

  it('openPreview rejects when no viewport is registered', async () => {
    const ctl = await importController()
    await expect(ctl.openPreview(request)).rejects.toThrow(/viewport/i)
    expect(get(ctl.nowPlaying)).toBeNull()
    expect(get(ctl.playerState)).toBe('idle')
  })

  it('a second openPreview disposes the first handle before starting the next', async () => {
    const ctl = await importController()
    const viewport = makeViewport()
    ctl.registerViewport(viewport.el)
    await ctl.openPreview(request)
    await ctl.openPreview({ ...request, title: 'Other' })

    expect(elements).toHaveLength(2)
    expect(elements[0].dispose).toHaveBeenCalledTimes(1)
    expect(elements[1].dispose).not.toHaveBeenCalled()
    expect(viewport.appendChild).toHaveBeenLastCalledWith(elements[1])
    expect(get(ctl.nowPlaying)?.title).toBe('Other')
  })

  it('unregistering the viewport closes the active preview (view-bound playback)', async () => {
    const ctl = await importController()
    const viewport = makeViewport()
    const unregister = ctl.registerViewport(viewport.el)
    await ctl.openPreview(request)

    unregister()
    expect(elements[0].dispose).toHaveBeenCalledTimes(1)
    expect(get(ctl.nowPlaying)).toBeNull()
    expect(get(ctl.playerState)).toBe('idle')
    expect(get(ctl.progress)).toBeNull()
    // With the viewport gone, a new open must reject again.
    await expect(ctl.openPreview(request)).rejects.toThrow(/viewport/i)
  })

  it('registering a new viewport flushes a stale preview even without unregistering the old one', async () => {
    // Svelte can mount the replacement viewport BEFORE destroying the old one,
    // in which case the old unregister no-ops on its container guard. The new
    // registration must still flush the handle, whose element the DOM already
    // disposed on disconnect.
    const ctl = await importController()
    const a = makeViewport()
    ctl.registerViewport(a.el)
    await ctl.openPreview(request)
    elements[0].fire('player-statechange', { state: 'playing', previousState: 'ready' })
    elements[0].fire('player-progress', { percent: 0.5, currentMs: 60000, totalMs: 120000 })

    const b = makeViewport()
    ctl.registerViewport(b.el)

    expect(elements[0].dispose).toHaveBeenCalledTimes(1)
    expect(get(ctl.nowPlaying)).toBeNull()
    expect(get(ctl.playerState)).toBe('idle')
    expect(get(ctl.progress)).toBeNull()

    // B is the live container: the next open lands there, not in A.
    await ctl.openPreview(request)
    expect(b.appendChild).toHaveBeenCalledWith(elements[1])
    expect(a.appendChild).toHaveBeenCalledTimes(1)
  })

  it('publishes whether a surface has a viewport registered', async () => {
    // The player bar used to read this to cede its transport to the pane. It no longer cedes,
    // and what is left is the fact itself, which the tests of the hand-back wait on: this goes
    // false exactly when a surface gives the preview up.
    const ctl = await importController()
    expect(get(ctl.viewportMounted)).toBe(false)

    const unregister = ctl.registerViewport(makeViewport().el)
    expect(get(ctl.viewportMounted)).toBe(true)

    unregister()
    expect(get(ctl.viewportMounted)).toBe(false)
  })

  it('a stale unregister does not report the replacement viewport as gone', async () => {
    // Same lifecycle ordering as the flush test above: the new pane registers before the old
    // pane's cleanup runs. The old unregister already no-ops on its container guard; it must
    // no-op on this flag too, or a live pane would be reported as having given its preview up.
    const ctl = await importController()
    const unregisterA = ctl.registerViewport(makeViewport().el)
    const unregisterB = ctl.registerViewport(makeViewport().el)
    expect(get(ctl.viewportMounted)).toBe(true)

    unregisterA()
    expect(get(ctl.viewportMounted)).toBe(true)

    unregisterB()
    expect(get(ctl.viewportMounted)).toBe(false)
  })

  it('the player bar follows the chart you switch to after going back', async () => {
    // The reported bug: preview chart A, press Back, open chart B, press Play,
    // and the bottom bar stayed on A. Going Back removes the pane's DOM, and the
    // element's disconnectedCallback emits a final state change from inside
    // Svelte's removal pass. Publishing that event there threw
    // `state_unsafe_mutation`, which aborted the unmount before the viewport
    // cleanup could call closePreview: nowPlaying kept chart A forever.
    const ctl = await importController()
    const a = makeViewport()
    const unregisterA = ctl.registerViewport(a.el)
    await ctl.openPreview({ ...request, title: 'Chart A' })
    elements[0].fire('player-statechange', { state: 'playing', previousState: 'ready' })
    expect(get(ctl.nowPlaying)?.title).toBe('Chart A')

    simulateDomRemoval(elements[0])
    expect(get(ctl.playerState)).toBe('playing')
    unregisterA()
    expect(get(ctl.nowPlaying)).toBeNull()
    expect(get(ctl.playerState)).toBe('idle')

    const b = makeViewport()
    ctl.registerViewport(b.el)
    await ctl.openPreview({ ...request, title: 'Chart B', artist: 'Other' })
    expect(get(ctl.nowPlaying)).toEqual({
      title: 'Chart B',
      artist: 'Other',
      artUrl: request.artUrl,
      track: request.track
    })
    expect(b.appendChild).toHaveBeenCalledWith(elements[1])
  })

  it('togglePlay pauses while playing and plays otherwise', async () => {
    const ctl = await importController()
    const viewport = makeViewport()
    ctl.registerViewport(viewport.el)
    await ctl.openPreview(request)
    const el = elements[0]
    expect(el.play).toHaveBeenCalledTimes(1)

    el.fire('player-statechange', { state: 'playing', previousState: 'ready' })
    ctl.togglePlay()
    expect(el.pause).toHaveBeenCalledTimes(1)

    el.fire('player-statechange', { state: 'paused', previousState: 'playing' })
    ctl.togglePlay()
    expect(el.play).toHaveBeenCalledTimes(2)
  })

  it('seekTo forwards our 0-100 percent to the element 0-1 seek', async () => {
    const ctl = await importController()
    const viewport = makeViewport()
    ctl.registerViewport(viewport.el)
    await ctl.openPreview(request)
    ctl.seekTo(37)
    expect(elements[0].seek).toHaveBeenCalledWith(0.37)
  })

  it('setPlayerVolume adjusts the handle and persists previewVolume', async () => {
    const ctl = await importController()
    const viewport = makeViewport()
    ctl.registerViewport(viewport.el)
    await ctl.openPreview(request)
    ctl.setPlayerVolume(80)
    expect(elements[0].setVolume).toHaveBeenCalledWith(80)
    expect(settingsSet).toHaveBeenCalledWith(expect.objectContaining({ previewVolume: 80 }))
  })

  it('setPlayerVolume can skip persistence for live drag updates', async () => {
    const ctl = await importController()
    const viewport = makeViewport()
    ctl.registerViewport(viewport.el)
    await ctl.openPreview(request)
    ctl.setPlayerVolume(65, { persist: false })
    expect(elements[0].setVolume).toHaveBeenCalledWith(65)
    expect(settingsSet).not.toHaveBeenCalled()
  })

  it("hides the element's own control bar everywhere but fullscreen", async () => {
    // The component ships a play/volume/seek/fullscreen bar of its own, which
    // used to sit 13px above the pane's transport. Scoping the rule to
    // `:not(.fullscreen)` is the whole point: in fullscreen the pane's transport
    // is off-screen, so the component's bar has to come back.
    const ctl = await importController()
    ctl.registerViewport(makeViewport().el)
    await ctl.openPreview(request)

    const styles = elements[0].shadowRoot.children.map((c) => c.textContent)
    expect(styles).toHaveLength(1)
    expect(styles[0]).toContain('.player-container:not(.fullscreen) .controls')
    expect(styles[0]).toContain('display: none')
  })

  it("publishes the chart's sections and note density for the seek bar", async () => {
    const ctl = await importController()
    ctl.registerViewport(makeViewport().el)
    await ctl.openPreview(request)

    const map = get(ctl.chartMap)
    expect(map?.sections).toEqual([
      { msTime: 0, name: 'Intro' },
      { msTime: 50_000, name: 'Chorus' }
    ])
    // Four notes over a 100 s chart: two at 0, one at the halfway mark, one just
    // shy of the end. The buckets are uniform, so they land at 0, half and last.
    expect(map?.density.reduce((sum, n) => sum + n, 0)).toBe(4)
    expect(map?.peak).toBe(2)
    expect(map?.lengthMs).toBe(100_000)
    const buckets = map?.density ?? []
    expect(buckets[0]).toBe(2)
    expect(buckets[buckets.length / 2]).toBe(1)
    expect(buckets[buckets.length - 1]).toBe(1)
  })

  it('follows volume the element changes on its own (its ↑/↓/M shortcuts)', async () => {
    // The element owns keyboard shortcuts that call its own setVolume. Nothing
    // is dispatched, so the app's sliders would silently drift away from what
    // you hear; the `volume` attribute it writes is the only signal.
    const ctl = await importController()
    ctl.registerViewport(makeViewport().el)
    await ctl.openPreview(request)
    expect(get(ctl.playerVolume)).toBe(50)

    elements[0].setVolumeAttribute('70')
    expect(get(ctl.playerVolume)).toBe(70)

    // Out-of-range values are clamped rather than trusted.
    elements[0].setVolumeAttribute('400')
    expect(get(ctl.playerVolume)).toBe(100)
  })

  it('toggleFullscreen forwards to the element and no-ops while idle', async () => {
    const ctl = await importController()
    ctl.toggleFullscreen()
    ctl.registerViewport(makeViewport().el)
    await ctl.openPreview(request)
    ctl.toggleFullscreen()
    expect(elements[0].toggleFullscreen).toHaveBeenCalledTimes(1)
  })

  /**
   * Repeat against one chart: the preview a surface opens, with no list behind it.
   *
   * The edges a single preview has are the end of the chart, no chart at all, and the mode
   * being flipped at each of those. What repeat means with a queue behind it is in the queue's
   * own tests at the foot of this file.
   */
  describe('repeat', () => {
    it('lets a chart stop at its end while it is off', async () => {
      const ctl = await importController()
      ctl.registerViewport(makeViewport().el)
      await ctl.openPreview(request)
      const el = elements[0]
      expect(el.play).toHaveBeenCalledTimes(1)
      expect(get(ctl.playerRepeat)).toBe(false)

      el.fire('player-statechange', { state: 'ended', previousState: 'playing' })

      expect(el.play).toHaveBeenCalledTimes(1)
      expect(get(ctl.playerState)).toBe('ended')
    })

    it('starts the chart again at its end while it is on', async () => {
      const ctl = await importController()
      ctl.registerViewport(makeViewport().el)
      await ctl.openPreview(request)
      const el = elements[0]
      ctl.toggleRepeat()
      expect(get(ctl.playerRepeat)).toBe(true)

      el.fire('player-statechange', { state: 'ended', previousState: 'playing' })
      expect(el.play).toHaveBeenCalledTimes(2)

      // And again on the next lap: one press of repeat is not one extra play.
      el.fire('player-statechange', { state: 'playing', previousState: 'ended' })
      el.fire('player-statechange', { state: 'ended', previousState: 'playing' })
      expect(el.play).toHaveBeenCalledTimes(3)
    })

    it('starts a chart that has already ended the moment it is turned on', async () => {
      // Otherwise the control lights up and nothing happens until the next chart, which is the
      // state it was pressed to leave.
      const ctl = await importController()
      ctl.registerViewport(makeViewport().el)
      await ctl.openPreview(request)
      const el = elements[0]
      el.fire('player-statechange', { state: 'ended', previousState: 'playing' })
      expect(el.play).toHaveBeenCalledTimes(1)

      ctl.toggleRepeat()
      expect(el.play).toHaveBeenCalledTimes(2)
    })

    it('does not start a chart that is still playing when it is turned on', async () => {
      // The counterpart of the test above: only `ended` is the state where arming repeat has
      // something to do right now.
      const ctl = await importController()
      ctl.registerViewport(makeViewport().el)
      await ctl.openPreview(request)
      const el = elements[0]
      el.fire('player-statechange', { state: 'playing', previousState: 'ready' })

      ctl.toggleRepeat()
      expect(el.play).toHaveBeenCalledTimes(1)
      expect(get(ctl.playerState)).toBe('playing')
    })

    it('lets the chart run out once it is turned off again', async () => {
      const ctl = await importController()
      ctl.registerViewport(makeViewport().el)
      await ctl.openPreview(request)
      const el = elements[0]
      ctl.toggleRepeat()
      ctl.toggleRepeat()
      expect(get(ctl.playerRepeat)).toBe(false)

      el.fire('player-statechange', { state: 'ended', previousState: 'playing' })
      expect(el.play).toHaveBeenCalledTimes(1)
    })

    it('toggles with nothing playing, and arms the next preview rather than throwing', async () => {
      const ctl = await importController()
      ctl.toggleRepeat()
      expect(get(ctl.playerRepeat)).toBe(true)

      ctl.registerViewport(makeViewport().el)
      await ctl.openPreview(request)
      const el = elements[0]
      el.fire('player-statechange', { state: 'ended', previousState: 'playing' })
      expect(el.play).toHaveBeenCalledTimes(2)
    })

    it('cannot keep a preview looping after it has been handed back', async () => {
      // The rail gives the viewport back when the window narrows past the shell's breakpoint,
      // and that closes the preview. A repeat that outlived the close would be a chart playing
      // on behind a column that is no longer on screen, with nothing left to stop it.
      const ctl = await importController()
      const unregister = ctl.registerViewport(makeViewport().el)
      await ctl.openPreview(request)
      const el = elements[0]
      ctl.toggleRepeat()

      unregister()
      el.fire('player-statechange', { state: 'ended', previousState: 'playing' })

      expect(el.play).toHaveBeenCalledTimes(1)
      expect(get(ctl.playerState)).toBe('idle')
    })

    it('survives the close, because it is a mode and not a fact about the chart', async () => {
      // Every navigation runs through closePreview. A repeat reset there would be a control the
      // user has to re-arm for each chart, which is not what a transport mode is.
      const ctl = await importController()
      ctl.registerViewport(makeViewport().el)
      await ctl.openPreview(request)
      ctl.toggleRepeat()

      ctl.closePreview()
      expect(get(ctl.playerRepeat)).toBe(true)
    })
  })

  it('closePreview disposes and resets the stores to idle', async () => {
    const ctl = await importController()
    const viewport = makeViewport()
    ctl.registerViewport(viewport.el)
    await ctl.openPreview(request)
    const el = elements[0]
    el.fire('player-statechange', { state: 'playing', previousState: 'ready' })
    el.fire('player-progress', { percent: 0.5, currentMs: 60000, totalMs: 120000 })

    ctl.closePreview()
    expect(el.dispose).toHaveBeenCalledTimes(1)
    expect(get(ctl.nowPlaying)).toBeNull()
    expect(get(ctl.playerState)).toBe('idle')
    expect(get(ctl.progress)).toBeNull()
    expect(get(ctl.chartMap)).toBeNull()
    expect(get(ctl.playerVolume)).toBeNull()

    // Stale events from the disposed element no longer reach the stores.
    el.fire('player-statechange', { state: 'ended', previousState: 'playing' })
    expect(get(ctl.playerState)).toBe('idle')
  })
})

/**
 * The queue: a list of charts, a position in it, and the player bar's own lane to play it in.
 *
 * Every test here is an edge, because the middle of a queue is the part that cannot go wrong:
 * the end of the list, a list of one, a list of none, a chart that will not load, repeat at
 * each of those, and what a preview played by hand does to a queue that was playing. Each of
 * these was mutation-tested: the line in the controller that decides it was broken on purpose
 * and the test named for it went red.
 *
 * The lane is a fake viewport like any other here. What makes it the lane is which function it
 * was registered with.
 */
describe('the play queue', () => {
  type Controller = Awaited<ReturnType<typeof importController>>

  /** A queue entry whose request is a spy, so a test can ask whether it was called. */
  interface SpiedEntry {
    id: string
    title: string
    artist: string
    artUrl: null
    request: ReturnType<typeof vi.fn<() => Promise<typeof request>>>
  }

  /** An entry that opens the shared request under its own name. */
  function entry(id: string, load?: () => Promise<typeof request>): SpiedEntry {
    return {
      id,
      title: `Chart ${id}`,
      artist: 'Artist',
      artUrl: null,
      request: vi.fn(load ?? (async () => ({ ...request, title: `Chart ${id}` })))
    }
  }

  async function withLane(): Promise<{ ctl: Controller; lane: ReturnType<typeof makeViewport> }> {
    const ctl = await importController()
    const lane = makeViewport()
    ctl.registerLane(lane.el)
    return { ctl, lane }
  }

  /** Waits until the `n`th player element has been told to play, and says it is playing. */
  async function playing(n: number): Promise<FakeElement> {
    await vi.waitFor(() => expect(elements[n]?.play).toHaveBeenCalled(), { interval: 1 })
    elements[n].fire('player-statechange', { state: 'playing', previousState: 'ready' })
    return elements[n]
  }

  /** Lets every open that is going to start have started, for asserting that none did. */
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0))
  }

  /**
   * Where the last load was asked to start, as the fraction the player takes. It is the fourth
   * thing `prepareChartData` is handed; the mock above is declared as taking nothing, hence the
   * cast.
   */
  const seekAsked = (): number =>
    (prepareChartData.mock.calls[0] as unknown as [unknown, unknown, unknown, number])[3]

  const ended = (el: FakeElement): void =>
    el.fire('player-statechange', { state: 'ended', previousState: 'playing' })

  describe('starting one', () => {
    it('plays the entry it was started at, in the lane and not on a surface', async () => {
      const { ctl, lane } = await withLane()
      const surface = makeViewport()
      ctl.registerViewport(surface.el)
      const entries = [entry('a'), entry('b'), entry('c')]

      expect(await ctl.playQueue(entries, 1)).toBe(true)
      const el = await playing(0)

      expect(lane.appendChild).toHaveBeenCalledWith(el)
      expect(surface.appendChild).not.toHaveBeenCalled()
      expect(get(ctl.queue)).toMatchObject({ index: 1, active: true })
      expect(get(ctl.previewHost)).toBe('bar')
      expect(get(ctl.nowPlaying)).toEqual({
        title: 'Chart b',
        artist: 'Artist',
        artUrl: null,
        track: 'Expert Guitar'
      })
    })

    it('asks only the entry whose turn it is for its files', async () => {
      // A library chart's request reads the chart off disk. A queue of a thousand that read
      // them all up front would be a thousand reads to play one.
      const { ctl } = await withLane()
      const entries = [entry('a'), entry('b'), entry('c')]
      await ctl.playQueue(entries, 1)
      await playing(0)

      expect(entries[1].request).toHaveBeenCalledTimes(1)
      expect(entries[0].request).not.toHaveBeenCalled()
      expect(entries[2].request).not.toHaveBeenCalled()
    })

    it('names the chart before its files are read, and the track once they are', async () => {
      const { ctl } = await withLane()
      let release: (() => void) | undefined
      const slow = entry(
        'a',
        () =>
          new Promise((resolve) => {
            release = () => resolve({ ...request, title: 'Chart a', track: 'Hard Drums' })
          })
      )
      void ctl.playQueue([slow])
      await vi.waitFor(() => expect(release).toBeDefined(), { interval: 1 })

      expect(get(ctl.nowPlaying)).toMatchObject({ title: 'Chart a', track: '' })
      expect(get(ctl.playerState)).toBe('loading')

      release?.()
      await playing(0)
      expect(get(ctl.nowPlaying)?.track).toBe('Hard Drums')
    })

    /**
     * The bar's lane draws a still highway while an entry loads, and three different lanes can
     * arrive. An entry that knows its instrument says so before anything is read, so the lane
     * that waits is the lane that comes.
     */
    it('says which lane is coming before the files are read, when the entry knows', async () => {
      const { ctl } = await withLane()
      let release: (() => void) | undefined
      const drums = {
        ...entry(
          'a',
          () =>
            new Promise((resolve) => {
              release = () => resolve({ ...request, instrument: 'drums', track: 'Expert Drums' })
            })
        ),
        instrument: 'drums'
      }
      void ctl.playQueue([drums])
      await vi.waitFor(() => expect(release).toBeDefined(), { interval: 1 })
      expect(get(ctl.previewInstrument)).toBe('drums')

      release?.()
      await playing(0)
      expect(get(ctl.previewInstrument)).toBe('drums')
      ctl.closePreview()
      expect(get(ctl.previewInstrument)).toBeNull()
    })

    it('learns the lane from the request when the entry could not say', async () => {
      const { ctl } = await withLane()
      void ctl.playQueue([entry('a', async () => ({ ...request, instrument: 'guitarghl' }))])
      expect(get(ctl.previewInstrument)).toBeNull()
      await playing(0)
      expect(get(ctl.previewInstrument)).toBe('guitarghl')
    })

    it('refuses an empty list and leaves what was playing alone', async () => {
      const { ctl } = await withLane()
      await ctl.playQueue([entry('a'), entry('b')])
      const el = await playing(0)

      expect(await ctl.playQueue([])).toBe(false)
      await settle()

      expect(el.dispose).not.toHaveBeenCalled()
      expect(get(ctl.queue).entries).toHaveLength(2)
      expect(get(ctl.queue)).toMatchObject({ index: 0, active: true })
      expect(get(ctl.nowPlaying)?.title).toBe('Chart a')
    })

    it('clamps a start that is off either end of the list', async () => {
      const { ctl } = await withLane()
      await ctl.playQueue([entry('a'), entry('b')], 7)
      expect(get(ctl.queue).index).toBe(1)
      await ctl.playQueue([entry('a'), entry('b')], -3)
      expect(get(ctl.queue).index).toBe(0)
    })

    it('rejects when the bar has no lane to play it in', async () => {
      const ctl = await importController()
      await expect(ctl.playQueue([entry('a')])).rejects.toThrow(/lane/i)
      expect(get(ctl.queue).entries).toHaveLength(0)
    })

    it('replaces the queue that was there, and only the newer of two starts plays', async () => {
      const { ctl } = await withLane()
      const first = [entry('a'), entry('b')]
      const second = [entry('x'), entry('y'), entry('z')]
      void ctl.playQueue(first)
      await ctl.playQueue(second, 2)
      await settle()

      expect(get(ctl.queue).entries.map((e) => e.id)).toEqual(['x', 'y', 'z'])
      expect(get(ctl.nowPlaying)?.title).toBe('Chart z')
      // Whatever the first start got as far as creating was thrown away, not left playing.
      const live = elements.filter((el) => el.dispose.mock.calls.length === 0)
      expect(live).toHaveLength(1)
    })
  })

  describe('the end of a chart', () => {
    it('goes on to the next entry', async () => {
      const { ctl, lane } = await withLane()
      await ctl.playQueue([entry('a'), entry('b')])
      const first = await playing(0)

      ended(first)
      const second = await playing(1)

      expect(first.dispose).toHaveBeenCalledTimes(1)
      expect(lane.appendChild).toHaveBeenLastCalledWith(second)
      expect(get(ctl.queue)).toMatchObject({ index: 1, active: true })
      expect(get(ctl.nowPlaying)?.title).toBe('Chart b')
    })

    it('stops at the end of the list, with the last chart still loaded', async () => {
      const { ctl } = await withLane()
      await ctl.playQueue([entry('a'), entry('b')], 1)
      const last = await playing(0)

      ended(last)
      await settle()

      expect(elements).toHaveLength(1)
      expect(last.dispose).not.toHaveBeenCalled()
      expect(get(ctl.queue)).toMatchObject({ index: 1, active: true })
      expect(get(ctl.playerState)).toBe('ended')
      expect(get(ctl.nowPlaying)?.title).toBe('Chart b')
      // And Play starts that chart again, rather than doing nothing.
      ctl.togglePlay()
      expect(last.play).toHaveBeenCalledTimes(2)
    })

    it('goes round to the first entry at the end of the list while repeat is on', async () => {
      const { ctl } = await withLane()
      ctl.toggleRepeat()
      await ctl.playQueue([entry('a'), entry('b')], 1)
      ended(await playing(0))
      await playing(1)

      expect(get(ctl.queue)).toMatchObject({ index: 0, active: true })
      expect(get(ctl.nowPlaying)?.title).toBe('Chart a')
    })

    it('starts the queue again the moment repeat is turned on after it ran out', async () => {
      const { ctl } = await withLane()
      await ctl.playQueue([entry('a'), entry('b')], 1)
      ended(await playing(0))
      await settle()
      expect(elements).toHaveLength(1)

      ctl.toggleRepeat()
      await playing(1)
      expect(get(ctl.queue).index).toBe(0)
    })
  })

  describe('a queue of one', () => {
    it('stops at its end, and has nowhere to go in either direction', async () => {
      const { ctl } = await withLane()
      await ctl.playQueue([entry('a')])
      const el = await playing(0)
      expect(get(ctl.queueNeighbours)).toEqual({ next: null, previous: null })

      ended(el)
      await settle()
      expect(elements).toHaveLength(1)
      expect(el.play).toHaveBeenCalledTimes(1)

      ctl.skipNext()
      await settle()
      expect(elements).toHaveLength(1)
    })

    it('plays its one chart again under repeat, in the same player', async () => {
      const { ctl } = await withLane()
      ctl.toggleRepeat()
      await ctl.playQueue([entry('a')])
      const el = await playing(0)
      // Still no neighbour: the chart after the only chart is not a different chart.
      expect(get(ctl.queueNeighbours)).toEqual({ next: null, previous: null })

      ended(el)
      await settle()
      expect(elements).toHaveLength(1)
      expect(el.play).toHaveBeenCalledTimes(2)
    })
  })

  describe('a chart that will not load', () => {
    it('is stepped over, and the reason is kept against it', async () => {
      const { ctl } = await withLane()
      const broken = entry('b', async () => {
        throw new Error('The chart folder is gone')
      })
      await ctl.playQueue([entry('a'), broken, entry('c')])
      ended(await playing(0))
      await playing(1)

      expect(get(ctl.nowPlaying)?.title).toBe('Chart c')
      expect(get(ctl.queue)).toMatchObject({ index: 2, active: true })
      expect(get(ctl.queue).failed.get('b')).toBe('The chart folder is gone')
    })

    it('is stepped over when it is the parse that fails, not the read', async () => {
      const { ctl } = await withLane()
      prepareChartData.mockRejectedValueOnce(new Error('No guitar track at expert'))
      await ctl.playQueue([entry('a'), entry('b')])
      // The first element is the one whose load was refused.
      await playing(1)

      expect(elements[0].dispose).toHaveBeenCalled()
      expect(get(ctl.nowPlaying)?.title).toBe('Chart b')
      expect(get(ctl.queue).failed.get('a')).toBe('No guitar track at expert')
    })

    it('is stepped over when the player itself reports the failure', async () => {
      // `loadChart` catches its own errors and says so with an event rather than a rejection.
      const { ctl } = await withLane()
      await ctl.playQueue([entry('a'), entry('b')])
      await vi.waitFor(() => expect(elements[0]?.loadChart).toHaveBeenCalled(), { interval: 1 })
      elements[0].fire('player-error', { error: new Error('Audio would not decode') })
      await playing(1)

      expect(get(ctl.nowPlaying)?.title).toBe('Chart b')
      expect(get(ctl.queue).failed.get('a')).toBe('Audio would not decode')
    })

    it('stops on the last entry when that is the one that fails, with nothing playing', async () => {
      const { ctl } = await withLane()
      const broken = entry('b', async () => {
        throw new Error('gone')
      })
      await ctl.playQueue([entry('a'), broken])
      ended(await playing(0))
      await settle()

      expect(get(ctl.nowPlaying)).toBeNull()
      expect(get(ctl.playerState)).toBe('idle')
      expect(get(ctl.queue)).toMatchObject({ index: 1, active: false })
      expect(get(ctl.queue).failed.get('b')).toBe('gone')
    })

    it('tries every entry once and then stops, even with repeat on', async () => {
      // Without the count this is a queue that spins for ever the day a library drive is
      // unplugged: every entry fails, repeat wraps, and it starts again.
      const { ctl } = await withLane()
      ctl.toggleRepeat()
      const dead = (id: string): SpiedEntry =>
        entry(id, async () => {
          throw new Error(`${id} is gone`)
        })
      const entries = [dead('a'), dead('b'), dead('c')]
      await ctl.playQueue(entries, 1)
      await settle()

      for (const e of entries) expect(e.request).toHaveBeenCalledTimes(1)
      expect(get(ctl.queue).active).toBe(false)
      expect(get(ctl.queue).failed.size).toBe(3)
      expect(get(ctl.nowPlaying)).toBeNull()
    })

    it('is forgiven once it plays', async () => {
      const { ctl } = await withLane()
      let gone = true
      const flaky = entry('a', async () => {
        if (gone) throw new Error('gone')
        return { ...request, title: 'Chart a' }
      })
      await ctl.playQueue([flaky, entry('b')])
      await playing(0)
      expect(get(ctl.queue).failed.has('a')).toBe(true)

      gone = false
      ctl.playQueueEntry(0)
      await playing(1)
      expect(get(ctl.queue).failed.has('a')).toBe(false)
    })

    it('is stepped over backwards when the queue was going backwards', async () => {
      const { ctl } = await withLane()
      const broken = entry('b', async () => {
        throw new Error('gone')
      })
      await ctl.playQueue([entry('a'), broken, entry('c')], 2)
      await playing(0)

      ctl.skipPrevious()
      await playing(1)
      expect(get(ctl.nowPlaying)?.title).toBe('Chart a')
      expect(get(ctl.queue).index).toBe(0)
    })
  })

  describe('next and previous', () => {
    it('next goes to the entry after, and does nothing at the end of the list', async () => {
      const { ctl } = await withLane()
      await ctl.playQueue([entry('a'), entry('b')])
      await playing(0)
      expect(get(ctl.queueNeighbours).next).toBe(1)

      ctl.skipNext()
      await playing(1)
      expect(get(ctl.queue).index).toBe(1)
      expect(get(ctl.queueNeighbours).next).toBeNull()

      ctl.skipNext()
      await settle()
      expect(elements).toHaveLength(2)
      expect(get(ctl.queue).index).toBe(1)
    })

    it('next and previous go round the ends while repeat is on', async () => {
      const { ctl } = await withLane()
      ctl.toggleRepeat()
      await ctl.playQueue([entry('a'), entry('b'), entry('c')], 2)
      await playing(0)
      expect(get(ctl.queueNeighbours)).toEqual({ next: 0, previous: 1 })

      ctl.skipNext()
      await playing(1)
      expect(get(ctl.queue).index).toBe(0)
      expect(get(ctl.queueNeighbours)).toEqual({ next: 1, previous: 2 })

      ctl.skipPrevious()
      await playing(2)
      expect(get(ctl.queue).index).toBe(2)
    })

    it('previous goes to the entry before within three seconds of the start', async () => {
      const { ctl } = await withLane()
      await ctl.playQueue([entry('a'), entry('b')], 1)
      const el = await playing(0)
      el.fire('player-progress', { percent: 0.02, currentMs: 2000, totalMs: 100000 })

      ctl.skipPrevious()
      await playing(1)
      expect(get(ctl.queue).index).toBe(0)
    })

    it('previous starts the chart again once it is more than three seconds in', async () => {
      const { ctl } = await withLane()
      await ctl.playQueue([entry('a'), entry('b')], 1)
      const el = await playing(0)
      el.fire('player-progress', { percent: 0.3, currentMs: 30000, totalMs: 100000 })

      ctl.skipPrevious()
      await settle()

      expect(elements).toHaveLength(1)
      expect(get(ctl.queue).index).toBe(1)
      expect(el.seek).toHaveBeenCalledWith(0)
      // It was playing, and a seek leaves the player paused, so it is told to carry on.
      expect(el.play).toHaveBeenCalledTimes(2)
    })

    it('previous starts the first entry again, having nothing before it', async () => {
      const { ctl } = await withLane()
      await ctl.playQueue([entry('a'), entry('b')])
      const el = await playing(0)
      el.fire('player-progress', { percent: 0.01, currentMs: 1000, totalMs: 100000 })

      ctl.skipPrevious()
      await settle()
      expect(elements).toHaveLength(1)
      expect(el.seek).toHaveBeenCalledWith(0)
    })

    it('previous starts a lone preview again, and leaves a paused one paused', async () => {
      const ctl = await importController()
      ctl.registerViewport(makeViewport().el)
      await ctl.openPreview(request)
      const el = elements[0]
      el.fire('player-statechange', { state: 'playing', previousState: 'ready' })
      el.fire('player-statechange', { state: 'paused', previousState: 'playing' })
      el.fire('player-progress', { percent: 0.5, currentMs: 50000, totalMs: 100000 })

      ctl.skipPrevious()
      await settle()

      expect(el.seek).toHaveBeenCalledWith(0)
      expect(el.play).toHaveBeenCalledTimes(1)
      expect(get(ctl.progress)).toMatchObject({ percent: 0, currentMs: 0 })
    })

    it('the queue list can start any entry, and ignores one that is not there', async () => {
      const { ctl } = await withLane()
      await ctl.playQueue([entry('a'), entry('b'), entry('c')])
      await playing(0)

      ctl.playQueueEntry(2)
      await playing(1)
      expect(get(ctl.nowPlaying)?.title).toBe('Chart c')

      ctl.playQueueEntry(3)
      ctl.playQueueEntry(-1)
      ctl.playQueueEntry(1.5)
      await settle()
      expect(elements).toHaveLength(2)
      expect(get(ctl.queue).index).toBe(2)
    })
  })

  describe('a preview played by hand over a queue', () => {
    /** A queue 40% through the entry it was started at, and a surface that then plays something. */
    async function interrupted(start = 0): Promise<{
      ctl: Controller
      lane: ReturnType<typeof makeViewport>
      surface: ReturnType<typeof makeViewport>
      unregister: () => void
      queued: FakeElement
      byHand: FakeElement
    }> {
      const { ctl, lane } = await withLane()
      await ctl.playQueue([entry('a'), entry('b'), entry('c')], start)
      const queued = await playing(0)
      queued.fire('player-progress', { percent: 0.4, currentMs: 40000, totalMs: 100000 })

      const surface = makeViewport()
      const unregister = ctl.registerViewport(surface.el)
      await ctl.openPreview({ ...request, title: 'By hand' })
      const byHand = elements[1]
      byHand.fire('player-statechange', { state: 'playing', previousState: 'ready' })
      return { ctl, lane, surface, unregister, queued, byHand }
    }

    it('interrupts the queue and keeps its place', async () => {
      const { ctl, surface, queued, byHand } = await interrupted()

      expect(queued.dispose).toHaveBeenCalledTimes(1)
      expect(surface.appendChild).toHaveBeenCalledWith(byHand)
      expect(get(ctl.nowPlaying)?.title).toBe('By hand')
      expect(get(ctl.previewHost)).toBe('surface')
      expect(get(ctl.queue)).toMatchObject({ index: 0, active: false, resumeAt: 40 })
      expect(get(ctl.queue).entries).toHaveLength(3)
    })

    it('does not go on to the queue when the chart played by hand ends', async () => {
      const { ctl, byHand } = await interrupted()
      ended(byHand)
      await settle()

      expect(elements).toHaveLength(2)
      expect(get(ctl.nowPlaying)?.title).toBe('By hand')
      expect(get(ctl.queue).active).toBe(false)
    })

    it('does not pick the queue back up on its own when the surface gives the preview back', async () => {
      // The panel was closed. Sound starting from nowhere at that moment is the one thing a
      // user who just closed a panel did not ask for.
      const { ctl, unregister } = await interrupted()
      unregister()
      await settle()

      expect(elements).toHaveLength(2)
      expect(get(ctl.nowPlaying)).toBeNull()
      expect(get(ctl.playerState)).toBe('idle')
      expect(get(ctl.queue)).toMatchObject({ index: 0, active: false, resumeAt: 40 })
    })

    it('picks the queue back up where it was when Play is pressed with nothing loaded', async () => {
      const { ctl, lane, unregister } = await interrupted()
      unregister()
      prepareChartData.mockClear()

      ctl.togglePlay()
      const resumed = await playing(2)

      expect(lane.appendChild).toHaveBeenLastCalledWith(resumed)
      expect(get(ctl.queue)).toMatchObject({ index: 0, active: true })
      // 40% of the way in, which the player takes as a fraction.
      expect(seekAsked()).toBeCloseTo(0.4, 6)
    })

    it('next goes on to the entry after the interrupted one and takes the preview back', async () => {
      const { ctl, lane, surface, byHand } = await interrupted()
      expect(get(ctl.viewportOwner)).toBe(surface.el)

      ctl.skipNext()
      const next = await playing(2)

      expect(byHand.dispose).toHaveBeenCalledTimes(1)
      expect(lane.appendChild).toHaveBeenLastCalledWith(next)
      expect(get(ctl.queue)).toMatchObject({ index: 1, active: true })
      // The surface is told the way it would be told another surface had taken over.
      expect(get(ctl.viewportOwner)).toBeNull()
      expect(get(ctl.viewportMounted)).toBe(false)
      expect(get(ctl.previewHost)).toBe('bar')
    })

    it('previous goes back to the interrupted entry, from its start', async () => {
      // Started on the second entry, so there is an entry before it to go to by mistake: what
      // played before the chart played by hand was the interrupted one, not the one before that.
      const { ctl } = await interrupted(1)
      prepareChartData.mockClear()

      ctl.skipPrevious()
      await playing(2)

      expect(get(ctl.queue)).toMatchObject({ index: 1, active: true })
      expect(get(ctl.nowPlaying)?.title).toBe('Chart b')
      expect(seekAsked()).toBe(0)
    })

    it('previous starts the interrupted entry again once the surface has given the preview back', async () => {
      // Nothing is loaded now, and the entry the queue is waiting on had got 40% of the way
      // through: that is the same "more than a moment in" that restarts a playing chart.
      const { ctl, unregister } = await interrupted(1)
      unregister()
      prepareChartData.mockClear()

      ctl.skipPrevious()
      await playing(2)

      expect(get(ctl.queue)).toMatchObject({ index: 1, active: true })
      expect(seekAsked()).toBe(0)
    })

    it('is not closed by the surface it took the preview from going away', async () => {
      // The panel is destroyed while the queue it lost the preview to is playing. Its
      // unregister is stale, and must not reach the chart in the bar.
      const { ctl, unregister } = await interrupted()
      ctl.skipNext()
      const next = await playing(2)

      unregister()

      expect(next.dispose).not.toHaveBeenCalled()
      expect(get(ctl.queue).active).toBe(true)
      expect(get(ctl.nowPlaying)?.title).toBe('Chart b')
    })

    it('refuses to open on a surface the queue took the preview from, until it registers again', async () => {
      const { ctl, surface } = await interrupted()
      ctl.skipNext()
      await playing(2)

      await expect(ctl.openPreview(request)).rejects.toThrow(/viewport/i)
      ctl.registerViewport(surface.el)
      await ctl.openPreview({ ...request, title: 'Again' })
      expect(get(ctl.nowPlaying)?.title).toBe('Again')
      expect(get(ctl.queue)).toMatchObject({ index: 1, active: false })
    })
  })

  describe('a waiting queue with nothing loaded', () => {
    it('previous goes to the entry before when the waiting one had not started', async () => {
      const { ctl } = await withLane()
      const broken = entry('c', async () => {
        throw new Error('gone')
      })
      await ctl.playQueue([entry('a'), entry('b'), broken], 2)
      await settle()
      expect(get(ctl.queue)).toMatchObject({ index: 2, active: false, resumeAt: 0 })

      ctl.skipPrevious()
      await playing(0)
      expect(get(ctl.queue).index).toBe(1)
    })

    it('Play tries the entry it stopped on again', async () => {
      const { ctl } = await withLane()
      let gone = true
      const flaky = entry('b', async () => {
        if (gone) throw new Error('gone')
        return { ...request, title: 'Chart b' }
      })
      await ctl.playQueue([entry('a'), flaky], 1)
      await settle()
      expect(get(ctl.queue)).toMatchObject({ index: 1, active: false })

      gone = false
      ctl.togglePlay()
      await playing(0)
      expect(get(ctl.nowPlaying)?.title).toBe('Chart b')
    })
  })

  describe('clearing and tearing down', () => {
    it('clearing stops the queue when the queue is what is playing', async () => {
      const { ctl } = await withLane()
      await ctl.playQueue([entry('a'), entry('b')])
      const el = await playing(0)

      ctl.clearQueue()

      expect(el.dispose).toHaveBeenCalledTimes(1)
      expect(get(ctl.queue)).toMatchObject({ entries: [], index: -1, active: false })
      expect(get(ctl.nowPlaying)).toBeNull()
      expect(get(ctl.queueNeighbours)).toEqual({ next: null, previous: null })
    })

    it('clearing leaves a preview played by hand playing', async () => {
      const { ctl } = await withLane()
      await ctl.playQueue([entry('a'), entry('b')])
      await playing(0)
      ctl.registerViewport(makeViewport().el)
      await ctl.openPreview({ ...request, title: 'By hand' })

      ctl.clearQueue()

      expect(elements[1].dispose).not.toHaveBeenCalled()
      expect(get(ctl.nowPlaying)?.title).toBe('By hand')
      expect(get(ctl.queue).entries).toHaveLength(0)
    })

    it('the lane going away stops the queue it was playing, and keeps its place', async () => {
      const ctl = await importController()
      const unregisterLane = ctl.registerLane(makeViewport().el)
      await ctl.playQueue([entry('a'), entry('b')])
      const el = await playing(0)

      unregisterLane()

      expect(el.dispose).toHaveBeenCalledTimes(1)
      expect(get(ctl.nowPlaying)).toBeNull()
      expect(get(ctl.queue)).toMatchObject({ index: 0, active: false })
    })

    it('the lane going away leaves a surface preview alone', async () => {
      const ctl = await importController()
      const unregisterLane = ctl.registerLane(makeViewport().el)
      ctl.registerViewport(makeViewport().el)
      await ctl.openPreview(request)

      unregisterLane()

      expect(elements[0].dispose).not.toHaveBeenCalled()
      expect(get(ctl.nowPlaying)?.title).toBe('Song')
    })

    it('closing the preview does not empty the queue', async () => {
      const { ctl } = await withLane()
      await ctl.playQueue([entry('a'), entry('b')])
      const el = await playing(0)
      el.fire('player-progress', { percent: 0.25, currentMs: 25000, totalMs: 100000 })

      ctl.closePreview()

      expect(get(ctl.queue).entries).toHaveLength(2)
      expect(get(ctl.queue)).toMatchObject({ index: 0, active: false, resumeAt: 25 })
    })

    it('a queue left on a chart that had ended picks up from its start', async () => {
      const { ctl } = await withLane()
      await ctl.playQueue([entry('a')])
      const el = await playing(0)
      el.fire('player-progress', { percent: 1, currentMs: 100000, totalMs: 100000 })
      ended(el)

      ctl.closePreview()
      expect(get(ctl.queue).resumeAt).toBe(0)
    })
  })

  describe('where a step lands', () => {
    it('is worked out in one place, for every end of every list', async () => {
      const { queueNeighbour } = await importController()
      const at = (count: number, index: number): QueueState => ({
        entries: Array.from({ length: count }, (_, i) => entry(String(i))),
        index,
        active: true,
        resumeAt: 0,
        failed: new Map<string, string>()
      })

      expect(queueNeighbour(at(0, -1), 1, false)).toBeNull()
      expect(queueNeighbour(at(0, -1), 1, true)).toBeNull()
      expect(queueNeighbour(at(1, 0), 1, true)).toBeNull()
      expect(queueNeighbour(at(1, 0), -1, true)).toBeNull()
      expect(queueNeighbour(at(3, 0), 1, false)).toBe(1)
      expect(queueNeighbour(at(3, 0), -1, false)).toBeNull()
      expect(queueNeighbour(at(3, 0), -1, true)).toBe(2)
      expect(queueNeighbour(at(3, 2), 1, false)).toBeNull()
      expect(queueNeighbour(at(3, 2), 1, true)).toBe(0)
      expect(queueNeighbour(at(3, 2), -1, false)).toBe(1)
    })
  })
})
