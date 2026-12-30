import { fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChartRecordSchema, defaultSettings, type ChartRecord } from '../../../../shared/schemas'
import { assetJobs } from '../stores/assets'
import { settings } from '../stores/settings'
import { TAGGED_CHARTER, TAGGED_CHARTER_TEXT } from '../../../../../test/helpers/marked-up-names'
import Assets from './Assets.svelte'
// Vite's ?raw hands back the component's own bytes, untransformed. jsdom applies no CSS and
// computes no layout, so reading the stylesheet as text is the only way a test here can see
// the narrow-pane rules at all. See the note on narrowLayoutBlock().
import assetsSource from './Assets.svelte?raw'

const CHART_PATH = '/library/Rush - YYZ'

/**
 * Goes through the real schema so the fields the row reads are the ones the catalog would hand
 * it, rather than a hand-written literal that can drift from the row shape.
 */
const chart = (overrides: Partial<ChartRecord> = {}): ChartRecord =>
  ChartRecordSchema.parse({
    path: CHART_PATH,
    chartType: 'folder',
    folderHash: CHART_PATH,
    modifiedTime: 0,
    name: 'YYZ',
    artist: 'Rush',
    ...overrides
  })

function renderAssets(rows: ChartRecord[]): void {
  vi.stubGlobal('encore', {
    catalogQuery: (): Promise<ChartRecord[]> => Promise.resolve(rows),
    catalogCount: (): Promise<number> => Promise.resolve(rows.length),
    sidecarStatus: (): Promise<{ installed: boolean }> => Promise.resolve({ installed: false })
  })
  render(Assets)
}

afterEach(() => {
  vi.unstubAllGlobals()
  settings.set(defaultSettings())
  assetJobs.set(new Map())
})

/** `onMount` fetches the list on a microtask, so the first paint has no rows in it. */
async function firstRow(): Promise<HTMLElement> {
  return waitFor(() => {
    const row = document.querySelector('.list .row')
    if (!(row instanceof HTMLElement)) throw new Error('no chart row rendered')
    return row
  })
}

/**
 * The pane width at which the row stops fitting on one line. Moved from 900px to 960px when
 * the type scale landed: --fs-caption widened both the pills and the need-count, so the single
 * line runs out about 60px earlier than it used to. Named here so a future change to the
 * threshold is a one-line edit that reads as deliberate.
 */
const NARROW_PANE = '960px'

/**
 * The body of the `@container` block that lays the row out as two lines in a narrow pane.
 *
 * Braces are balanced by hand rather than matched with a regex because the block nests one
 * level, and throwing beats guessing: if the block is renamed or its threshold changes, the
 * tests below should say "update this parser", not quietly pass against nothing.
 */
function narrowLayoutBlock(): string {
  const open = assetsSource.indexOf(`@container (max-width: ${NARROW_PANE}) {`)
  if (open === -1) {
    throw new Error(`no \`@container (max-width: ${NARROW_PANE})\` block in Assets.svelte`)
  }
  let depth = 0
  for (let i = assetsSource.indexOf('{', open); i < assetsSource.length; i++) {
    if (assetsSource[i] === '{') depth++
    else if (assetsSource[i] === '}' && --depth === 0) {
      return assetsSource.slice(assetsSource.indexOf('{', open) + 1, i)
    }
  }
  throw new Error('unbalanced braces in the @container block')
}

/** The class selectors given an explicit rule inside that block, e.g. `.thumb` -> `thumb`. */
const narrowLayoutSelectors = (): Set<string> =>
  new Set([...narrowLayoutBlock().matchAll(/^\s*\.([a-z-]+)\s*\{/gm)].map((m) => m[1]))

describe('Asset Studio chart row', () => {
  it('lays the row out as thumb, pills, song and need-count', async () => {
    renderAssets([chart()])

    const children = [...(await firstRow()).children]
    expect(children.map((c) => c.className.split(/\s+/)[0])).toEqual([
      'thumb',
      'pills',
      'song',
      'need'
    ])
  })

  /**
   * The defect this guards: `.detail` is a fixed 400px and `.pills` never compresses, so at a
   * narrow window the `1fr` title track absorbed the whole deficit and collapsed to zero,
   * measured at 0px in the running app at both 960 and 1000, with the need-count spilling out
   * of the row. jsdom cannot see that; it computes no layout. What it CAN check is that the
   * rules that fix it are still present and still cover every cell the row renders.
   */
  it('gives every child of the row an explicit place in the narrow two-line layout', async () => {
    renderAssets([chart()])

    const rendered = [...(await firstRow()).children].map((c) => c.className.split(/\s+/)[0])
    const placed = narrowLayoutSelectors()

    // An unplaced child auto-places into the next free cell, which in a two-line grid means
    // silently overlapping one of the others. Adding a column to the row has to mean choosing
    // where it goes when the row stacks.
    const unplaced = rendered.filter((cls) => !placed.has(cls))
    expect(unplaced).toEqual([])
  })

  // The block is inert without this: `@container` only matches inside a declared container,
  // so dropping this one line would silently restore the collapsing row at every width.
  it('declares the query container the narrow layout is measured against', () => {
    const assetsRule = /^\s*\.assets\s*\{([^}]*)\}/m.exec(assetsSource)
    if (!assetsRule) throw new Error('no `.assets {…}` rule in Assets.svelte')
    expect(assetsRule[1]).toMatch(/container-type:\s*inline-size\s*;/)
  })

  /**
   * The narrow layout only fits because the inspector gives width back, and how much it gives
   * back is load-bearing rather than cosmetic. The pills line spans `1fr + gap + need`, so it
   * is what `.detail` leaves over: measured at the 960px window minimum it is 297.0px with
   * `.detail` at 344px, against a 274.5px worst case, and at 400px it would be 241.0px, a clip
   * on the one element the row exists to state correctly. Pinned to the number, not just to the
   * selector's presence, because widening `.detail` again is precisely the edit that would
   * silently reintroduce the clip.
   */
  it('narrows the inspector in the same block that stacks the row', () => {
    expect(narrowLayoutSelectors()).toContain('detail')
    expect(narrowLayoutBlock()).toMatch(/\.detail\s*\{[^}]*width:\s*344px/)
  })

  /**
   * The pills state which assets a chart is missing, which is the whole point of the row, so
   * they are the one thing that must never be compressed to make something else fit. Both
   * layouts are built around that, so it is asserted rather than left as a convention.
   */
  it('never lets the asset pills shrink', () => {
    const pillsRule = /^\s*\.pills\s*\{([^}]*)\}/m.exec(assetsSource)
    if (!pillsRule) throw new Error('no `.pills {…}` rule in Assets.svelte')
    expect(pillsRule[1]).toMatch(/flex-shrink:\s*0\s*;/)
  })

  it('shows a pill for each of the four assets, marking the missing ones', async () => {
    renderAssets([chart({ hasVideo: true, hasAlbumArt: false })])
    const row = await firstRow()

    const pills = [...row.querySelectorAll('.pill')]
    // The mark is an Icon, which is decorative and invisible to textContent; `data-icon` is
    // the one thing that says whether a pill shows the tick or the plus.
    const mark = (p: Element): string =>
      `${p.querySelector('svg')?.getAttribute('data-icon')} ${p.textContent?.trim()}`
    expect(pills.map(mark)).toEqual(['check Video', 'plus Art', 'plus Background', 'plus Lyrics'])
    expect(await screen.findByText('3 MISSING')).toBeTruthy()
  })
})

/**
 * Asset Studio draws the same catalog names Installed does, in its list and in its detail pane.
 * Text assertions; jsdom applies no CSS.
 */
describe('Asset Studio names written in Clone Hero markup', () => {
  it('draws the row title and artist as text', async () => {
    renderAssets([chart({ name: '<b>YYZ</b>', artist: TAGGED_CHARTER })])
    const row = await firstRow()
    expect(row.querySelector('.title')?.textContent?.trim()).toBe('YYZ')
    expect(row.querySelector('.artist')?.textContent?.trim()).toBe(TAGGED_CHARTER_TEXT)
  })

  it('draws the detail pane heading and artist as text', async () => {
    renderAssets([chart({ name: '<b>YYZ</b>', artist: TAGGED_CHARTER })])
    await fireEvent.click(await firstRow())
    expect(document.querySelector('.d-title')?.textContent?.trim()).toBe('YYZ')
    expect(document.querySelector('.d-artist')?.textContent?.trim()).toBe(TAGGED_CHARTER_TEXT)
  })
})

/**
 * The view opened on a Library selection. What every test here is really about is one sentence:
 * nothing in a scoped view may reach a chart that was not handed to it.
 *
 * So the catalog in these tests always holds a chart nobody selected, and the stub would hand
 * it to any query that asked. A view that went to the catalog for its list would draw it, and
 * "Complete missing" would send it.
 */
describe('Asset Studio on a Library selection', () => {
  const OUTSIDER = chart({ path: '/library/Outsider', name: 'Nobody ticked this' })
  const needsAll = chart({ path: '/library/A', name: 'Alpha' })
  const needsArt = chart({
    path: '/library/B',
    name: 'Bravo',
    artist: 'Motörhead',
    hasVideo: true,
    hasBackground: true,
    hasLyrics: true
  })
  const complete = chart({
    path: '/library/C',
    name: 'Charlie',
    hasVideo: true,
    hasAlbumArt: true,
    hasBackground: true,
    hasLyrics: true
  })
  const finished = (row: ChartRecord): ChartRecord => ({
    ...row,
    hasVideo: true,
    hasAlbumArt: true,
    hasBackground: true,
    hasLyrics: true
  })

  interface Bridge {
    catalogQuery: ReturnType<typeof vi.fn>
    catalogCount: ReturnType<typeof vi.fn>
    rescanCharts: ReturnType<typeof vi.fn>
    assetCompleteCharts: ReturnType<typeof vi.fn>
    assetBatchCancel: ReturnType<typeof vi.fn>
  }

  /** A catalog holding `library`, which every query is answered from whatever it asked. */
  function bridge(library: ChartRecord[] = [OUTSIDER]): Bridge {
    const stub = {
      catalogQuery: vi.fn((): Promise<ChartRecord[]> => Promise.resolve(library)),
      catalogCount: vi.fn((): Promise<number> => Promise.resolve(library.length)),
      rescanCharts: vi.fn((paths: string[]): Promise<ChartRecord[]> =>
        Promise.resolve(library.filter((c) => paths.includes(c.path)))
      ),
      assetCompleteCharts: vi.fn((): Promise<void> => Promise.resolve()),
      assetBatchCancel: vi.fn((): Promise<void> => Promise.resolve()),
      sidecarStatus: (): Promise<{ installed: boolean }> => Promise.resolve({ installed: false })
    }
    vi.stubGlobal('encore', stub)
    return stub
  }

  /**
   * `waitFor` with room. Its default second is enough for any of these alone, and was not once
   * the whole suite was running beside them: drawing a hundred rows takes most of it.
   */
  const eventually = (check: () => void): Promise<void> => waitFor(check, { timeout: 8000 })

  const listed = (): string[] =>
    [...document.querySelectorAll('.list .row .title')].map((t) => t.textContent?.trim() ?? '')
  const banner = (): string =>
    document.querySelector('.scope-note')?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
  const batchButton = (): HTMLButtonElement => {
    const button = document.querySelector('.head-tools button')
    if (!(button instanceof HTMLButtonElement)) throw new Error('no batch button in the header')
    return button
  }
  /** What the batch job's progress channel would deliver, without a main process to send it. */
  const batchIs = (status: 'running' | 'done' | 'canceled'): void =>
    assetJobs.set(
      new Map([
        [
          'asset-batch',
          { jobId: 'asset-batch', kind: 'asset', phase: status, percent: 0, message: null, status }
        ]
      ])
    )

  it('lists only the selected charts that need something, and counts the rest', async () => {
    const api = bridge()
    render(Assets, { props: { scopeCharts: [needsAll, needsArt, complete] } })

    await eventually(() => expect(listed()).toEqual(['Alpha', 'Bravo']))
    expect(banner()).toContain('Showing 3 charts from your Library selection')
    expect(banner()).toContain('1 of 3 has everything')
    // The row still says what that one chart is missing, not what the selection is.
    const bravo = [...document.querySelectorAll('.list .row')][1]
    expect(bravo.querySelector('.need')?.textContent?.trim()).toBe('1 MISSING')
    // The list never came from the catalog, so the chart nobody ticked had no way in.
    expect(api.catalogQuery).not.toHaveBeenCalled()
  })

  /**
   * The test that matters most. Mutation-checked: with the scoped branch at the top of `load()`
   * taken out, the list comes from the catalog and this fails on the chart nobody ticked. The
   * two other ways such a chart could get in, an empty selection read as no selection and a
   * whole-library answer landing late, each have a test of their own below, checked the same
   * way.
   */
  it('hands Complete missing the selected charts and nothing outside them', async () => {
    const api = bridge()
    render(Assets, { props: { scopeCharts: [needsAll, needsArt, complete] } })
    await eventually(() => expect(listed()).toEqual(['Alpha', 'Bravo']))

    expect(batchButton().textContent?.trim()).toBe('Complete missing (2)')
    await fireEvent.click(batchButton())

    expect(api.assetCompleteCharts).toHaveBeenCalledTimes(1)
    expect(api.assetCompleteCharts).toHaveBeenCalledWith(['/library/A', '/library/B'])
  })

  it('treats an empty selection as a selection of nothing, never as the whole library', async () => {
    const api = bridge()
    render(Assets, { props: { scopeCharts: [] } })

    expect(await screen.findByText('No charts in this selection.')).toBeTruthy()
    expect(banner()).toContain('Showing 0 charts from your Library selection')
    expect(listed()).toEqual([])
    expect(batchButton().disabled).toBe(true)
    // jsdom delivers a click to a disabled button where a browser would not, which makes this
    // the handler asked directly: with nothing listed it has nothing to send.
    await fireEvent.click(batchButton())
    expect(api.assetCompleteCharts).not.toHaveBeenCalled()
    expect(api.catalogQuery).not.toHaveBeenCalled()
  })

  it('says so when every selected chart already has everything', async () => {
    const api = bridge()
    render(Assets, { props: { scopeCharts: [complete, finished(needsAll)] } })

    expect(
      await screen.findByText('Nothing to do. Every chart in this selection has all four assets.')
    ).toBeTruthy()
    expect(banner()).toContain('2 of 2 have everything')
    expect(batchButton().disabled).toBe(true)

    // They were counted, not dropped: asking for all charts draws both.
    await fireEvent.click(screen.getByRole('button', { name: 'All charts' }))
    await eventually(() => expect(listed()).toEqual(['Charlie', 'Alpha']))
    expect(api.catalogQuery).not.toHaveBeenCalled()
  })

  it('counts a selected chart the catalog no longer holds, and stops listing it', async () => {
    // The catalog has Alpha, with its assets filled in by the batch, and has lost Bravo.
    const api = bridge([finished(needsAll), OUTSIDER])
    render(Assets, { props: { scopeCharts: [needsAll, needsArt] } })
    await eventually(() => expect(listed()).toEqual(['Alpha', 'Bravo']))

    await fireEvent.click(batchButton())
    batchIs('running')
    await eventually(() => expect(batchButton().textContent?.trim()).toBe('Cancel batch'))
    batchIs('done')

    await eventually(() => expect(banner()).toContain('1 no longer in your library'))
    expect(api.rescanCharts).toHaveBeenCalledWith(['/library/A', '/library/B'])
    expect(banner()).toContain('Showing 1 chart from your Library selection')
    expect(banner()).toContain('1 of 1 has everything')
    expect(listed()).toEqual([])
    expect(api.catalogQuery).not.toHaveBeenCalled()
  })

  it('adds nothing for a chart a refresh answers about without being asked', async () => {
    const api = bridge()
    api.rescanCharts.mockImplementation(() => Promise.resolve([needsAll, needsArt, OUTSIDER]))
    render(Assets, { props: { scopeCharts: [needsAll, needsArt] } })
    await eventually(() => expect(listed()).toEqual(['Alpha', 'Bravo']))

    await fireEvent.click(batchButton())
    batchIs('running')
    await eventually(() => expect(batchButton().textContent?.trim()).toBe('Cancel batch'))
    batchIs('done')

    await eventually(() => expect(api.rescanCharts).toHaveBeenCalled())
    await eventually(() => expect(batchButton().textContent?.trim()).toBe('Complete missing (2)'))
    expect(listed()).toEqual(['Alpha', 'Bravo'])
  })

  /**
   * The race `loadSeq` exists for: the whole-library query is still out when a selection
   * arrives, and its answer lands afterwards. Without the check that answer replaces the list,
   * and the button under it would send a chart nobody selected.
   */
  it('drops a whole-library answer that lands after a selection has arrived', async () => {
    const api = bridge()
    let answer: (rows: ChartRecord[]) => void = () => {}
    api.catalogQuery.mockImplementation(
      () => new Promise<ChartRecord[]>((resolve) => (answer = resolve))
    )
    const { rerender } = render(Assets)
    await eventually(() => expect(api.catalogQuery).toHaveBeenCalledTimes(1))

    await rerender({ scopeCharts: [needsAll] })
    await eventually(() => expect(listed()).toEqual(['Alpha']))
    answer([OUTSIDER])
    // Long enough for the late answer to have been applied, had it been going to be.
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(listed()).toEqual(['Alpha'])
    await fireEvent.click(batchButton())
    expect(api.assetCompleteCharts).toHaveBeenCalledWith(['/library/A'])
  })

  /**
   * The inspector's Complete button and its three pickers write to whichever chart is open, so
   * a chart left open from the whole library would be a way to change something outside the
   * selection from inside it.
   */
  it('closes a chart that is open when a selection arrives without it', async () => {
    bridge()
    const { rerender } = render(Assets)
    await fireEvent.click(await firstRow())
    expect(document.querySelector('.d-title')?.textContent?.trim()).toBe('Nobody ticked this')

    await rerender({ scopeCharts: [needsAll] })

    await eventually(() => expect(listed()).toEqual(['Alpha']))
    expect(document.querySelector('.d-title')).toBeNull()
    expect(document.querySelector('.detail button')).toBeNull()
  })

  it('completes one selected chart from the inspector, and only that one', async () => {
    const api = bridge()
    render(Assets, { props: { scopeCharts: [needsAll, needsArt] } })
    await eventually(() => expect(listed()).toEqual(['Alpha', 'Bravo']))

    await fireEvent.click([...document.querySelectorAll('.list .row')][1])
    await fireEvent.click(screen.getByRole('button', { name: 'Complete' }))

    expect(api.assetCompleteCharts).toHaveBeenCalledTimes(1)
    expect(api.assetCompleteCharts).toHaveBeenCalledWith(['/library/B'])
  })

  it('filters inside the selection with the chips and the search box', async () => {
    const api = bridge()
    render(Assets, { props: { scopeCharts: [needsAll, needsArt, complete] } })
    await eventually(() => expect(listed()).toEqual(['Alpha', 'Bravo']))

    // Missing video: Bravo has one, so only Alpha is left.
    await fireEvent.click(screen.getByRole('button', { name: 'Video' }))
    await eventually(() => expect(listed()).toEqual(['Alpha']))
    await fireEvent.click(screen.getByRole('button', { name: 'Video' }))
    await eventually(() => expect(listed()).toEqual(['Alpha', 'Bravo']))

    // The start of a word of the artist, typed without its accent, as the catalog would match.
    const box = screen.getByRole('textbox', { name: 'Filter charts' })
    await fireEvent.input(box, { target: { value: 'motor' } })
    await eventually(() => expect(listed()).toEqual(['Bravo']))
    await fireEvent.input(box, { target: { value: 'nobody' } })
    await eventually(() => expect(listed()).toEqual([]))
    expect(
      screen.getByText(
        'No charts in this selection match. Change the filters, or switch to All charts.'
      )
    ).toBeTruthy()
    expect(api.catalogQuery).not.toHaveBeenCalled()
  })

  it('pages a large selection, and sends the first hundred of it and no more', async () => {
    const api = bridge()
    const many = Array.from({ length: 150 }, (_, i) =>
      chart({ path: `/library/Many ${String(i).padStart(3, '0')}`, name: `Many ${i}` })
    )
    render(Assets, { props: { scopeCharts: many } })

    await eventually(() => expect(listed()).toHaveLength(100))
    expect(batchButton().textContent?.trim()).toBe('Complete missing (100)')
    await fireEvent.click(batchButton())
    expect(api.assetCompleteCharts).toHaveBeenCalledWith(many.slice(0, 100).map((c) => c.path))

    await fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await eventually(() => expect(listed()).toHaveLength(150))
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  }, 30000)

  it('counts a chart handed over twice once', async () => {
    bridge()
    render(Assets, { props: { scopeCharts: [needsAll, needsAll, complete] } })

    await eventually(() => expect(listed()).toEqual(['Alpha']))
    expect(banner()).toContain('Showing 2 charts from your Library selection')
  })

  it('goes back to the whole library and tells its owner', async () => {
    const api = bridge()
    const onClearScope = vi.fn()
    render(Assets, { props: { scopeCharts: [needsAll], onClearScope } })
    await eventually(() => expect(listed()).toEqual(['Alpha']))

    await fireEvent.click(screen.getByRole('button', { name: 'Show whole library' }))

    await eventually(() => expect(listed()).toEqual(['Nobody ticked this']))
    expect(onClearScope).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.scope-note')).toBeNull()
    expect(api.catalogQuery).toHaveBeenCalledTimes(1)
  })

  it('goes back to the whole library for an owner that passed no callback', async () => {
    bridge()
    render(Assets, { props: { scopeCharts: [needsAll] } })
    await eventually(() => expect(listed()).toEqual(['Alpha']))

    await fireEvent.click(screen.getByRole('button', { name: 'Show whole library' }))

    await eventually(() => expect(listed()).toEqual(['Nobody ticked this']))
    expect(document.querySelector('.scope-note')).toBeNull()
  })
})

/** With no selection the view is what it was: its own query over the whole library. */
describe('Asset Studio on the whole library', () => {
  it('asks the catalog for charts missing any of the four, and draws no banner', async () => {
    const catalogQuery = vi.fn((): Promise<ChartRecord[]> => Promise.resolve([chart()]))
    const assetCompleteCharts = vi.fn((): Promise<void> => Promise.resolve())
    vi.stubGlobal('encore', {
      catalogQuery,
      catalogCount: (): Promise<number> => Promise.resolve(1),
      assetCompleteCharts,
      sidecarStatus: (): Promise<{ installed: boolean }> => Promise.resolve({ installed: false })
    })
    render(Assets, { props: { scopeCharts: null } })
    await firstRow()

    expect(catalogQuery).toHaveBeenCalledTimes(1)
    expect(catalogQuery).toHaveBeenCalledWith({
      search: '',
      offset: 0,
      limit: 100,
      missing: ['video', 'albumArt', 'background', 'lyrics'],
      missingMode: 'any'
    })
    expect(document.querySelector('.scope-note')).toBeNull()

    const button = document.querySelector('.head-tools button')
    if (!(button instanceof HTMLButtonElement)) throw new Error('no batch button in the header')
    expect(button.textContent?.trim()).toBe('Complete missing (1)')
    await fireEvent.click(button)
    expect(assetCompleteCharts).toHaveBeenCalledWith([CHART_PATH])
  })
})
