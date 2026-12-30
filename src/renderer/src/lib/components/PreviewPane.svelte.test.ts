import { fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import { tick } from 'svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChartRecordSchema, type ChartRecord } from '../../../../shared/schemas'
import type { LyricLinesResult } from '../../../../main/catalog/lyric-lines'
import { get } from 'svelte/store'
import {
  nowPlaying,
  playerState,
  previewHost,
  progress,
  viewportOwner
} from '../stores/preview-controller'
import { LANE_CROP_STYLE } from '../preview/lane-skin'
import type { ChartTarget } from './Home.svelte'
import { TAGGED_CHARTER, TAGGED_CHARTER_TEXT } from '../../../../../test/helpers/marked-up-names'
import PreviewPane from './PreviewPane.svelte'
// Vite's ?raw hands back the component's own bytes, untransformed. jsdom applies no CSS and
// computes no layout, so reading the stylesheet as text is the only way a test here can see
// the two-column rules at all; the widths themselves are measured by scripts/measure-detail.mjs.
import paneSource from './PreviewPane.svelte?raw'

/** Through the real schema, so the fields the pane reads are the catalog's own. */
function localRecord(overrides: Partial<ChartRecord> = {}): ChartTarget {
  return {
    kind: 'local',
    record: ChartRecordSchema.parse({
      path: '/library/Rush - YYZ',
      chartType: 'folder',
      folderHash: 'h',
      modifiedTime: 0,
      songLength: 273_000,
      name: 'YYZ',
      artist: 'Rush',
      ...overrides
    })
  }
}

const LINES: LyricLinesResult = {
  lines: [
    { ms: 1000, endMs: 2000, text: 'Hello world' },
    { ms: 3000, endMs: 4000, text: 'Second line' }
  ]
}

/**
 * The stores are module singletons that survive between tests. Reset them the way
 * `closePreview()` does, so one test's open preview cannot leak into the next.
 */
afterEach(() => {
  nowPlaying.set(null)
  progress.set(null)
  playerState.set('idle')
  previewHost.set(null)
  vi.unstubAllGlobals()
})

/** Stub only what the pane calls: the lyric read at mount. Play is never pressed here. */
function renderPane(
  target: ChartTarget,
  result: Promise<LyricLinesResult> = Promise.resolve(LINES)
): { chartLyricLines: ReturnType<typeof vi.fn>; toggle: () => HTMLButtonElement } {
  const chartLyricLines = vi.fn(() => result)
  vi.stubGlobal('encore', { chartLyricLines })
  render(PreviewPane, { props: { target, instruments: [] } })
  return { chartLyricLines, toggle: lyricsToggle }
}

const lyricsToggle = (): HTMLButtonElement =>
  screen.getByRole('button', { name: 'Lyrics' }) as HTMLButtonElement

/** What the player does on every frame, minus the player: the controller's progress store. */
function playingAt(currentMs: number): void {
  nowPlaying.set({ title: 'YYZ', artist: 'Rush', artUrl: null, track: 'Expert Guitar' })
  progress.set({ percent: (currentMs / 10_000) * 100, currentMs, totalMs: 10_000 })
}

describe('PreviewPane lyrics overlay', () => {
  it("reads the chart's lyrics at mount and offers the toggle, off by default", async () => {
    const { chartLyricLines, toggle } = renderPane(localRecord())
    expect(chartLyricLines).toHaveBeenCalledWith({
      path: '/library/Rush - YYZ',
      chartType: 'folder'
    })
    await waitFor(() => expect(toggle().disabled).toBe(false))
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    playingAt(1500)
    await tick()
    expect(screen.queryByText('Hello world')).toBeNull()
  })

  it('shows the line under the playhead once toggled on, and nothing between lines', async () => {
    const { toggle } = renderPane(localRecord())
    await waitFor(() => expect(toggle().disabled).toBe(false))
    await fireEvent.click(toggle())
    expect(toggle().getAttribute('aria-pressed')).toBe('true')

    playingAt(1500)
    await tick()
    expect(screen.getByText('Hello world')).toBeTruthy()

    playingAt(2500)
    await tick()
    expect(screen.queryByText('Hello world')).toBeNull()
    expect(screen.queryByText('Second line')).toBeNull()

    playingAt(3000)
    await tick()
    expect(screen.getByText('Second line')).toBeTruthy()
  })

  it('shows nothing while no preview is open, whatever the toggle says', async () => {
    const { toggle } = renderPane(localRecord())
    await waitFor(() => expect(toggle().disabled).toBe(false))
    await fireEvent.click(toggle())
    progress.set({ percent: 15, currentMs: 1500, totalMs: 10_000 })
    await tick()
    expect(screen.queryByText('Hello world')).toBeNull()
  })

  it("disables the toggle with the chart's own reason when it has no lyrics", async () => {
    const { toggle } = renderPane(
      localRecord({ chartType: 'sng', path: '/library/x.sng' }),
      Promise.resolve({ none: 'No vocals track in this chart' })
    )
    await waitFor(() => expect(toggle().title).toBe('No vocals track in this chart'))
    expect(toggle().disabled).toBe(true)
  })

  it('says the read is in flight until it lands', () => {
    const { toggle } = renderPane(localRecord(), new Promise(() => {}))
    expect(toggle().disabled).toBe(true)
    expect(toggle().title).toBe('Reading lyrics')
  })

  // A remote chart is streamed by the player itself; main never has its files to read.
  it('does not read lyrics for a remote chart and says why the toggle is off', () => {
    const { chartLyricLines, toggle } = renderPane({
      kind: 'remote',
      chart: {
        chartId: 1,
        songId: null,
        md5: 'd'.repeat(32),
        albumArtMd5: null,
        hasVideoBackground: false,
        name: 'YYZ',
        artist: 'Rush',
        album: null,
        genre: null,
        year: null,
        charter: null,
        song_length: 273_000,
        diff_guitar: 4,
        diff_bass: null,
        diff_drums: null,
        diff_keys: null,
        diff_vocals: null
      }
    })
    expect(chartLyricLines).not.toHaveBeenCalled()
    expect(toggle().disabled).toBe(true)
    expect(toggle().title).toBe('Lyrics are only read from charts in your library')
  })

  // The read is async and the pane can be re-targeted before it lands: a slow answer for the
  // previous chart must not be shown under the next one.
  it('ignores a lyric read that lands after the chart changed', async () => {
    let resolveFirst: (r: LyricLinesResult) => void = () => {}
    const first = new Promise<LyricLinesResult>((resolve) => (resolveFirst = resolve))
    const chartLyricLines = vi
      .fn()
      .mockReturnValueOnce(first)
      .mockReturnValueOnce(Promise.resolve({ none: 'No lyrics in this chart' }))
    vi.stubGlobal('encore', { chartLyricLines })
    const { rerender } = render(PreviewPane, {
      props: { target: localRecord(), instruments: [] }
    })
    await rerender({ target: localRecord({ path: '/library/Other' }), instruments: [] })
    resolveFirst(LINES)
    await tick()
    const toggle = lyricsToggle()
    await waitFor(() => expect(toggle.title).toBe('No lyrics in this chart'))
    expect(toggle.disabled).toBe(true)
  })
})

/**
 * The pane does not draw the name itself: it hands it to `openPreview`, which sets `nowPlaying`,
 * which is the only thing the player bar reads. So stripping here is what puts a readable name
 * in the bar, and this is where it can be pinned. PlayerBar itself needs no change and gets no
 * test: it renders the store verbatim, and a test of that would pass with or without this.
 */
describe('PreviewPane hands the player bar a name it can read', () => {
  it('strips the markup out of the title and artist it opens with', async () => {
    vi.stubGlobal('encore', {
      chartLyricLines: () => Promise.resolve(LINES),
      chartReadFiles: () => Promise.resolve([])
    })
    render(PreviewPane, {
      props: {
        target: localRecord({ name: '<b>YYZ</b>', artist: TAGGED_CHARTER }),
        instruments: []
      }
    })

    await fireEvent.click(screen.getByRole('button', { name: 'Play preview' }))

    // `openPreview` sets the store before it awaits the player module, which jsdom has no way to
    // load; the name is already through by then, and the failure that follows is caught by the
    // pane's own error handling.
    await waitFor(() => {
      if (get(nowPlaying) === null) throw new Error('nothing playing yet')
    })
    expect(get(nowPlaying)).toMatchObject({ title: 'YYZ', artist: TAGGED_CHARTER_TEXT })
  })

  /**
   * The track, in the words the selects above the stage use rather than the keys the chart format
   * uses. The bar prints this verbatim, so composing it here is what keeps the pane and the bar
   * from naming one preview two ways.
   */
  it('names the track it opened in the words its own selects offer', async () => {
    vi.stubGlobal('encore', {
      chartLyricLines: () => Promise.resolve(LINES),
      chartReadFiles: () => Promise.resolve([])
    })
    // Drums and nothing else, so the pick the pane lands on is not the guitar default: the
    // string has to follow the select rather than name whatever loaded first.
    render(PreviewPane, { props: { target: localRecord({ diffDrums: 5 }), instruments: [] } })

    await fireEvent.click(screen.getByRole('button', { name: 'Play preview' }))
    await waitFor(() => {
      if (get(nowPlaying) === null) throw new Error('nothing playing yet')
    })
    expect(get(nowPlaying)?.track).toBe('Expert Drums')
  })
})

/**
 * The still lane, which the pane draws for the same reason the rail does: with nothing playing
 * the viewport is a dark rectangle, and this is the surface a chart page is opened to look at.
 *
 * jsdom applies no CSS and computes no layout, so the drawing itself is checked in
 * `highway.test.ts` and `Highway.svelte.test.ts`. What is pinnable here is that the pane asks
 * for it, over the element the controller writes into rather than inside it, and gets out of the
 * way once there is a preview to see.
 */
describe('PreviewPane draws the still highway with nothing playing', () => {
  it('draws a lane over the viewport rather than leaving it empty', () => {
    renderPane(localRecord())
    const screenBox = document.querySelector('.stage .screen') as HTMLElement
    const rest = screenBox.querySelector('.rest') as HTMLElement

    expect(rest.classList.contains('gone')).toBe(false)
    expect(rest.querySelector('svg.highway .strike')).toBeTruthy()
    const kids = [...screenBox.children].map((el) => el.className.split(' ')[0])
    expect(kids.indexOf('rest')).toBeGreaterThan(kids.indexOf('viewport'))
    expect(document.querySelector('.stage .viewport')?.children).toHaveLength(0)
  })

  it('gets out of the way once something is playing', async () => {
    renderPane(localRecord())
    nowPlaying.set({ title: 'YYZ', artist: 'Rush', artUrl: null, track: 'Expert Guitar' })
    await tick()

    expect(document.querySelector('.stage .rest')?.classList.contains('gone')).toBe(true)
  })

  /**
   * The crop, which is what makes the lane fill the frame. The player and the still lane are
   * laid out in one box, taller than the frame and hung so the frame clips it, and the frame is
   * the dark surface it is in every theme. `scripts/measure-lane-skin.mjs` reads the pixels;
   * this is that both boxes are the cropped one, so pressing Play swaps like for like.
   */
  it('lays the player and the still lane out in the one cropped box, in a frame that stays dark', () => {
    renderPane(localRecord())
    const frame = document.querySelector('.stage .screen') as HTMLElement

    expect(frame.classList.contains('fixed-dark')).toBe(true)
    expect(frame.querySelector('.viewport')?.getAttribute('style')).toBe(LANE_CROP_STYLE)
    expect(frame.querySelector('.rest')?.getAttribute('style')).toBe(LANE_CROP_STYLE)
  })

  // The lane that waits is the lane that arrives: a chart whose only part is drums is drawn as
  // four lanes before Play and four after it.
  it('draws the lane of the instrument its select is on', () => {
    renderPane(localRecord({ diffDrums: 5 }))
    expect(document.querySelectorAll('.stage .rest svg.highway .lane')).toHaveLength(4)
  })
})

/**
 * Whose preview is loaded, which stopped being the same question as whether one is.
 *
 * The pane registers its viewport when it mounts and used to read every controller store as its
 * own from then on. The chart panel beside it can take the preview by pressing Play, and so can
 * a queue starting in the player bar. Either way `viewportOwner` stops being this pane's
 * element, and a pane that went on reading the stores would fade its still lane out over an
 * empty box and run its scrubber for a chart it is not showing.
 */
describe('PreviewPane knows when the preview that is loaded is not its own', () => {
  const playButton = (): HTMLElement =>
    screen.getByRole('button', { name: /^(Play|Pause) preview$/ })

  /** A chart playing somewhere that is not this pane. `owner` is null for the player bar. */
  async function elsewhere(owner: HTMLElement | null): Promise<void> {
    viewportOwner.set(owner)
    previewHost.set(owner === null ? 'bar' : 'surface')
    nowPlaying.set({ title: 'Other', artist: 'Someone', artUrl: null, track: 'Hard Bass' })
    playerState.set('playing')
    progress.set({ percent: 42, currentMs: 42_000, totalMs: 100_000 })
    await tick()
  }

  it('holds the viewport from the moment it mounts', () => {
    renderPane(localRecord())
    expect(get(viewportOwner)).toBe(document.querySelector('.stage .viewport'))
  })

  it.each([
    ['a queue playing in the player bar', null],
    ['the chart panel', document.createElement('div')]
  ])('keeps its still lane and its Play while %s has the preview', async (_, owner) => {
    renderPane(localRecord())
    await elsewhere(owner)

    expect(document.querySelector('.stage .rest')?.classList.contains('gone')).toBe(false)
    expect(playButton().getAttribute('aria-label')).toBe('Play preview')
    expect(
      [...document.querySelectorAll('.stage .transport .time')].map((e) => e.textContent)
    ).toEqual(['0:00', '0:00'])
    expect(document.querySelector('.stage .state')?.textContent).toBe('IDLE')
    // Fullscreen is the loaded player's, and the loaded player is not here.
    expect(
      (screen.getByRole('button', { name: 'Toggle fullscreen preview' }) as HTMLButtonElement)
        .disabled
    ).toBe(true)
  })

  it('takes the viewport back when its own Play is pressed', async () => {
    vi.stubGlobal('encore', {
      chartLyricLines: () => Promise.resolve(LINES),
      chartReadFiles: () => Promise.resolve([])
    })
    render(PreviewPane, { props: { target: localRecord(), instruments: [] } })
    const own = document.querySelector('.stage .viewport')
    await elsewhere(null)
    expect(get(viewportOwner)).toBeNull()

    await fireEvent.click(playButton())

    await waitFor(() => {
      if (get(viewportOwner) !== own) throw new Error('the pane has not taken the viewport back')
    })
    // And what it then opened is its own chart, not the one that was playing elsewhere.
    await waitFor(() => {
      if (get(nowPlaying)?.title !== 'YYZ') throw new Error('the pane has not opened its chart')
    })
    expect(get(previewHost)).toBe('surface')
  })
})

/**
 * The pane shares the chart page's column with the preview rail, and the rail takes 374px of it
 * above the shell's breakpoint. A window at 1121px leaves the page 469px, so the fixed 260px
 * options column this replaced left the highway 191px: a 16:9 video 107px tall.
 *
 * jsdom applies no CSS and computes no layout, so none of that is visible here. What this can
 * check is that the rules that fix it are still declared, and still declared somewhere they can
 * match. `scripts/measure-detail.mjs` is where the pixels are read.
 */
describe('PreviewPane lays itself out against its own column, not the window', () => {
  const WIDE_PANE = '700px'

  /** The body of the `@container` block that puts the options beside the stage. */
  function wideLayoutBlock(): string {
    const open = paneSource.indexOf(`@container (min-width: ${WIDE_PANE}) {`)
    if (open === -1) {
      throw new Error(`no \`@container (min-width: ${WIDE_PANE})\` block in PreviewPane.svelte`)
    }
    let depth = 0
    for (let i = paneSource.indexOf('{', open); i < paneSource.length; i++) {
      if (paneSource[i] === '{') depth++
      else if (paneSource[i] === '}' && --depth === 0) {
        return paneSource.slice(paneSource.indexOf('{', open) + 1, i)
      }
    }
    throw new Error('unbalanced braces in the @container block')
  }

  // The block is inert without this: `@container` only matches inside a declared container, so
  // dropping this one line would silently restore the 191px highway at every width.
  it('declares the container the layout is measured against', () => {
    const rule = /^\s*\.pane-box\s*\{([^}]*)\}/m.exec(paneSource)
    if (!rule) throw new Error('no `.pane-box {…}` rule in PreviewPane.svelte')
    expect(rule[1]).toMatch(/container-type:\s*inline-size\s*;/)
  })

  // A container cannot be queried by its own rules, only by its descendants', so the pane that
  // changes shape has to be inside the box that is measured.
  it('renders the pane inside that container', () => {
    vi.stubGlobal('encore', { chartLyricLines: () => Promise.resolve(LINES) })
    const { container } = render(PreviewPane, {
      props: { target: localRecord(), instruments: [] }
    })
    expect(container.querySelector('.pane-box > .pane')).toBeTruthy()
  })

  it('starts as one column and takes the second only inside the block', () => {
    const base = /^\s*\.pane\s*\{([^}]*)\}/m.exec(paneSource)
    if (!base) throw new Error('no `.pane {…}` rule in PreviewPane.svelte')
    expect(base[1]).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)\s*;/)
    expect(wideLayoutBlock()).toMatch(/grid-template-columns:\s*260px\s+minmax\(0,\s*1fr\)\s*;/)
  })
})
