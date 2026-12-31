import { fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChartRecord } from '../../../../shared/schemas'
import { SETLISTS_IN_GAMES, type Setlist, type SetlistEntry } from '../../../../shared/setlists'
import { get } from 'svelte/store'
import { noPaste, pasteDraft } from '../stores/paste-draft'
import { setlists } from '../stores/setlists'
import Setlists from './Setlists.svelte'

/**
 * The Setlists view.
 *
 * jsdom applies no CSS and computes no layout, so nothing here says anything about where the
 * cards sit, whether a name is clipped, how tall a row is or what is under the pointer after a
 * press; that is the offscreen measurement in scripts/measure-setlists.mjs. What these pin down
 * is what would be a defect rather than an eyesore:
 *
 *   - the screen says, in one line and not a paragraph, that Clone Hero will not see a setlist,
 *   - an entry whose chart the library does not hold is still drawn, says which it is, and
 *     offers a way to find it,
 *   - an entry the library has not answered for yet is not called missing,
 *   - a length stays with its chart when the order changes,
 *   - the running time counts only what it can actually time, and says so,
 *   - a delete takes two presses, and the second is not where the first was,
 *   - a refusal from main is shown where the user pressed.
 */

const entry = (
  name: string,
  over: Partial<{ artist: string; charter: string }> = {}
): SetlistEntry => ({
  name,
  artist: over.artist ?? 'Foo Fighters',
  charter: over.charter ?? 'Neversoft',
  addedAt: '2026-09-16T00:00:00.000Z'
})

const list = (id: string, name: string, names: string[] = []): Setlist => ({
  id,
  name,
  createdAt: '2026-09-16T00:00:00.000Z',
  entries: names.map((n) => entry(n))
})

const record = (
  path: string,
  songLength: number | null,
  albumArtMd5: string | null = null
): ChartRecord => ({ path, chartType: 'folder', songLength, albumArtMd5 }) as unknown as ChartRecord

function stubBridge(over: Record<string, unknown> = {}): Record<string, ReturnType<typeof vi.fn>> {
  const api = {
    // The view re-reads on mount, so main's answer has to be what the store already holds or the
    // read would wipe the fixture out from under the assertions.
    setlistsList: vi.fn().mockImplementation(async () => get(setlists)),
    setlistsCharts: vi.fn().mockResolvedValue([]),
    setlistsGames: vi.fn().mockResolvedValue({ cloneHero: false, yarg: false }),
    ...over
  }
  // `encore` and not `window`: replacing the whole of `window` takes `document` with it, and
  // testing-library has nothing left to query.
  vi.stubGlobal('encore', api)
  return api as Record<string, ReturnType<typeof vi.fn>>
}

/** What main answers per setlist, by id. Anything not listed is an empty answer. */
const chartsBy = (answers: Record<string, (ChartRecord | null)[]>): ReturnType<typeof vi.fn> =>
  vi.fn().mockImplementation(async ({ id }: { id: string }) => answers[id] ?? [])

const rowTitles = (): (string | null)[] =>
  [...document.querySelectorAll('tbody .s-name')].map((r) => r.textContent)

const rows = (): HTMLTableRowElement[] => [
  ...document.querySelectorAll<HTMLTableRowElement>('tbody .s-row')
]

beforeEach(() => {
  setlists.set([])
  pasteDraft.set(noPaste())
})
afterEach(() => {
  vi.unstubAllGlobals()
  setlists.set([])
  pasteDraft.set(noPaste())
})

describe('Setlists: sending one to a game', () => {
  const both = { cloneHero: true, yarg: true }
  const withOne = (over: Record<string, unknown> = {}): ReturnType<typeof stubBridge> => {
    setlists.set([list('a', 'Friday night', ['Everlong'])])
    return stubBridge({
      setlistsGames: vi.fn().mockResolvedValue(both),
      setlistsCharts: chartsBy({ a: [record('/x', 1000)] }),
      ...over
    })
  }

  it('offers each game that is on this computer, and says no song is touched', async () => {
    withOne({ setlistsGames: vi.fn().mockResolvedValue({ cloneHero: true, yarg: false }) })
    render(Setlists)
    const button = await screen.findByRole('button', { name: 'Send to Clone Hero' })
    expect(screen.queryByRole('button', { name: 'Send to YARG' })).toBeNull()
    expect(button.closest('.send')?.getAttribute('title')).toBe(SETLISTS_IN_GAMES)
  })

  it('offers nothing when the library holds none of the songs', async () => {
    const api = withOne({ setlistsCharts: chartsBy({ a: [null] }) })
    render(Setlists)
    await waitFor(() => expect(api.setlistsGames).toHaveBeenCalled())
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(document.querySelector('.send')).toBeNull()
  })

  it('sends the open setlist and says where to find it in the game', async () => {
    const api = withOne({
      setlistsSend: vi
        .fn()
        .mockResolvedValue({ game: 'cloneHero', name: 'Friday night', songs: 1, left: 2 })
    })
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'Send to Clone Hero' }))
    expect(api.setlistsSend).toHaveBeenCalledWith({ id: 'a', game: 'cloneHero' })
    const said = await screen.findByText(/is in Clone Hero with 1 song/)
    expect(said.textContent).toContain('2 left out, because they are not in your library')
    expect(said.textContent).toContain('Load Setlist')
  })

  it('names the game when a send fails', async () => {
    withOne({ setlistsSend: vi.fn().mockRejectedValue(new Error('The disk is full')) })
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'Send to YARG' }))
    expect((await screen.findByRole('alert')).textContent).toBe('YARG: The disk is full')
  })
})

describe('Setlists: with none', () => {
  it('says what a setlist is for, and offers to make one', async () => {
    stubBridge()
    render(Setlists)
    expect(await screen.findByRole('heading', { name: 'No setlists yet' })).toBeTruthy()
    const card = document.querySelector('.blank')
    expect(card?.textContent).toContain('in the order you want to play them')
    expect(card?.textContent?.replace(/\s+/g, ' ')).toContain('send it to Clone Hero or YARG')
    // One offer, in the card. A second in the corner would be the same button twice.
    expect(screen.getAllByRole('button', { name: 'New setlist' })).toHaveLength(1)
    expect(card?.contains(screen.getByRole('button', { name: 'New setlist' }))).toBe(true)
  })

  it('draws no count beside the title', async () => {
    stubBridge()
    render(Setlists)
    await screen.findByRole('heading', { name: 'No setlists yet' })
    expect(document.querySelector('.count')).toBeNull()
  })

  it('makes the first setlist from the card', async () => {
    const api = stubBridge({
      setlistsCreate: vi.fn().mockResolvedValue([list('n', 'Friday night')])
    })
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'New setlist' }))
    const box = screen.getByLabelText('New setlist name')
    await waitFor(() => expect(document.activeElement).toBe(box))
    await fireEvent.input(box, { target: { value: 'Friday night' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    expect(api.setlistsCreate).toHaveBeenCalledWith({ name: 'Friday night' })
    // The card has gone, the new setlist is open, and it says how charts get into it.
    expect(
      await screen.findByRole('heading', { name: 'No charts in this setlist yet' })
    ).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'No setlists yet' })).toBeNull()
  })

  it('says so when the list could not be read, rather than claiming there are none', async () => {
    stubBridge({ setlistsList: vi.fn().mockRejectedValue(new Error('The catalog is closed')) })
    render(Setlists)
    expect((await screen.findByRole('alert')).textContent).toContain('The catalog is closed')
    expect(screen.queryByRole('heading', { name: 'No setlists yet' })).toBeNull()
    // Still a way to make one: the failed read says nothing about whether a write would work.
    expect(screen.getAllByRole('button', { name: 'New setlist' })).toHaveLength(1)
  })
})

describe('Setlists: the title row', () => {
  it('counts the setlists, and agrees in number', async () => {
    setlists.set([list('a', 'Friday night'), list('b', 'Encores')])
    stubBridge()
    const view = render(Setlists)
    await waitFor(() => expect(document.querySelector('.count')?.textContent).toBe('2 setlists'))
    view.unmount()
    setlists.set([list('a', 'Friday night')])
    render(Setlists)
    await waitFor(() => expect(document.querySelector('.count')?.textContent).toBe('1 setlist'))
  })

  it('opens a field from New setlist, creates by the name typed and opens what it made', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong'])])
    const api = stubBridge({
      setlistsCreate: vi
        .fn()
        .mockResolvedValue([list('a', 'Friday night', ['Everlong']), list('n', 'Saturday night')])
    })
    render(Setlists)
    expect(screen.queryByLabelText('New setlist name')).toBeNull()
    await fireEvent.click(await screen.findByRole('button', { name: 'New setlist' }))
    const box = screen.getByLabelText('New setlist name')
    // Typed with a doubled space: main collapses it, and the view has to find what main stored.
    await fireEvent.input(box, { target: { value: 'Saturday  night' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    expect(api.setlistsCreate).toHaveBeenCalledWith({ name: 'Saturday  night' })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Saturday night/, pressed: true })).toBeTruthy()
    )
    expect(screen.queryByLabelText('New setlist name')).toBeNull()
  })

  it('will not create one with no name, or with a name of spaces', async () => {
    setlists.set([list('a', 'Friday night')])
    const api = stubBridge({ setlistsCreate: vi.fn().mockResolvedValue([]) })
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'New setlist' }))
    const create = screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement
    expect(create.disabled).toBe(true)
    const box = screen.getByLabelText('New setlist name')
    await fireEvent.input(box, { target: { value: '   ' } })
    expect(create.disabled).toBe(true)
    await fireEvent.submit(box.closest('form') as HTMLFormElement)
    expect(api.setlistsCreate).not.toHaveBeenCalled()
  })

  it('closes the field on Escape without creating, and hands focus back', async () => {
    setlists.set([list('a', 'Friday night')])
    const api = stubBridge({ setlistsCreate: vi.fn().mockResolvedValue([]) })
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'New setlist' }))
    const box = screen.getByLabelText('New setlist name')
    await fireEvent.input(box, { target: { value: 'Half typed' } })
    await fireEvent.keyDown(box, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByLabelText('New setlist name')).toBeNull())
    expect(api.setlistsCreate).not.toHaveBeenCalled()
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New setlist' }))
    )
  })

  it("shows main's refusal where the user pressed, and keeps what was typed", async () => {
    setlists.set([list('a', 'F')])
    stubBridge({
      setlistsCreate: vi.fn().mockRejectedValue(new Error('You already have a setlist called F.'))
    })
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'New setlist' }))
    const box = screen.getByLabelText('New setlist name') as HTMLInputElement
    await fireEvent.input(box, { target: { value: 'F' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    expect((await screen.findByRole('alert')).textContent).toContain(
      'You already have a setlist called F.'
    )
    expect((screen.getByLabelText('New setlist name') as HTMLInputElement).value).toBe('F')
  })
})

describe('Setlists: the cards', () => {
  it('draws one per setlist with its count, and Empty for one with nothing in it', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong']), list('b', 'Encores')])
    stubBridge()
    render(Setlists)
    const cards = await waitFor(() => {
      const found = [...document.querySelectorAll('.lists .card')]
      expect(found).toHaveLength(2)
      return found
    })
    expect(cards[0].querySelector('.card-name')?.textContent).toBe('Friday night')
    expect(cards[0].querySelector('.card-meta')?.textContent).toBe('1 chart')
    expect(cards[1].querySelector('.card-meta')?.textContent).toBe('Empty')
  })

  it('asks about every setlist that holds charts, and adds the running time to each card', async () => {
    setlists.set([
      list('a', 'Friday night', ['Everlong', 'Painkiller']),
      list('b', 'Encores', ['YYZ']),
      list('c', 'Later')
    ])
    const api = stubBridge({
      setlistsCharts: chartsBy({
        a: [record('/lib/Everlong', 200_000), record('/lib/Painkiller', 250_000)],
        b: [null]
      })
    })
    render(Setlists)
    await waitFor(() =>
      expect([...document.querySelectorAll('.card-meta')].map((el) => el.textContent)).toEqual([
        '2 charts \u00b7 7:30',
        '1 chart',
        'Empty'
      ])
    )
    const asked = api.setlistsCharts.mock.calls.map((call) => call[0].id)
    expect(asked).toContain('a')
    expect(asked).toContain('b')
    // Nothing to ask about an empty one.
    expect(asked).not.toContain('c')
  })

  it('draws the first four covers of a setlist, and blank tiles where there are fewer', async () => {
    setlists.set([list('a', 'Friday night', ['One', 'Two', 'Three', 'Four', 'Five'])])
    stubBridge({
      setlistsCharts: chartsBy({
        a: ['m1', 'm2', 'm3', 'm4', 'm5'].map((md5, i) => record(`/lib/${i}`, 1000, md5))
      })
    })
    render(Setlists)
    await waitFor(() =>
      expect(
        [...document.querySelectorAll('.card .mosaic img')].map((img) => img.getAttribute('src'))
      ).toEqual(['encore-art://m1', 'encore-art://m2', 'encore-art://m3', 'encore-art://m4'])
    )
    expect(document.querySelectorAll('.card .mosaic .tile')).toHaveLength(0)
  })

  it('draws a lone cover whole rather than as a quarter', async () => {
    setlists.set([list('a', 'Friday night', ['One', 'Two'])])
    stubBridge({
      setlistsCharts: chartsBy({ a: [record('/lib/0', 1000, 'm1'), record('/lib/1', 1000)] })
    })
    render(Setlists)
    await waitFor(() => expect(document.querySelector('.card .mosaic.one img')).not.toBeNull())
    expect(document.querySelectorAll('.card .mosaic .tile')).toHaveLength(0)
  })

  it('draws four blank tiles before any cover is known', async () => {
    setlists.set([list('a', 'Friday night', ['One'])])
    stubBridge()
    render(Setlists)
    await waitFor(() => expect(document.querySelectorAll('.card .mosaic .tile')).toHaveLength(4))
  })

  it('drops a cover that fails to load and takes the next one', async () => {
    setlists.set([list('a', 'Friday night', ['One', 'Two', 'Three', 'Four', 'Five'])])
    stubBridge({
      setlistsCharts: chartsBy({
        a: ['m1', 'm2', 'm3', 'm4', 'm5'].map((md5, i) => record(`/lib/${i}`, 1000, md5))
      })
    })
    render(Setlists)
    const first = await waitFor(() => {
      const img = document.querySelector('.card .mosaic img')
      expect(img).not.toBeNull()
      return img as HTMLImageElement
    })
    await fireEvent.error(first)
    await waitFor(() =>
      expect(
        [...document.querySelectorAll('.card .mosaic img')].map((img) => img.getAttribute('src'))
      ).toEqual(['encore-art://m2', 'encore-art://m3', 'encore-art://m4', 'encore-art://m5'])
    )
    // The row's own cover falls back too, to the placeholder.
    expect(rows()[0].querySelector('img.thumb')).toBeNull()
    expect(rows()[0].querySelector('.thumb.placeholder')).not.toBeNull()
  })

  it('opens the first one, and switches to the one that was picked', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong']), list('b', 'Encores', ['Painkiller'])])
    stubBridge()
    render(Setlists)
    await waitFor(() => expect(rowTitles()).toEqual(['Everlong']))
    expect(screen.getByRole('button', { name: /Friday night/, pressed: true })).toBeTruthy()
    await fireEvent.click(screen.getByRole('button', { name: /Encores/ }))
    await waitFor(() => expect(rowTitles()).toEqual(['Painkiller']))
    expect(screen.getByRole('button', { name: /Encores/, pressed: true })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Friday night/, pressed: false })).toBeTruthy()
  })
})

describe('Setlists: the open setlist', () => {
  it('draws its charts in its own order, numbered', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong', 'Painkiller']), list('b', 'Encores')])
    stubBridge()
    render(Setlists)
    await waitFor(() => expect(rowTitles()).toEqual(['Everlong', 'Painkiller']))
    expect([...document.querySelectorAll('tbody td.c-pos')].map((c) => c.textContent)).toEqual([
      '1',
      '2'
    ])
    expect(screen.getByRole('table', { name: 'Charts in Friday night' })).toBeTruthy()
  })

  it('draws the artist, the charter, the cover and the length of a chart the library holds', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong'])])
    stubBridge({ setlistsCharts: chartsBy({ a: [record('/lib/Everlong', 250_000, 'abc')] }) })
    render(Setlists)
    await waitFor(() => expect(document.querySelector('.s-len')?.textContent).toBe('4:10'))
    const row = rows()[0]
    expect(row.querySelector('.artist')?.textContent).toBe('Foo Fighters')
    expect(row.querySelector('.charter')?.textContent).toBe('Neversoft')
    expect(row.querySelector('img.thumb')?.getAttribute('src')).toBe('encore-art://abc')
  })

  it('says how to add charts to a setlist with none, and draws no table', async () => {
    setlists.set([list('a', 'Friday night')])
    stubBridge()
    render(Setlists)
    expect(
      await screen.findByRole('heading', { name: 'No charts in this setlist yet' })
    ).toBeTruthy()
    const hint = document.querySelector('.hollow')?.textContent ?? ''
    expect(hint).toContain('Tick charts in the Library and press Add to setlist')
    expect(hint).toContain('Add to setlist button in the chart panel')
    expect(document.querySelector('table')).toBeNull()
    expect(document.querySelector('.s-summary')?.textContent).toBe('No charts yet')
  })

  it('says how many are missing and times only the ones it can', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong', 'Painkiller'])])
    stubBridge({ setlistsCharts: chartsBy({ a: [record('/lib/Everlong', 250_000), null] }) })
    render(Setlists)
    const summary = await waitFor(() => {
      const el = document.querySelector('.s-summary')
      expect(el?.textContent).toContain('not in your library')
      return el
    })
    expect(summary?.textContent).toBe(
      '2 charts \u00b7 1 not in your library \u00b7 4:10 across the 1 timed'
    )
  })

  // A chart the scanner never recorded a length for. A total that quietly counted it as zero
  // would be a running time that is wrong rather than one that is partial.
  it('draws a dash rather than a zero for a chart with no length', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong'])])
    stubBridge({ setlistsCharts: chartsBy({ a: [record('/lib/Everlong', null)] }) })
    render(Setlists)
    await waitFor(() => expect(document.querySelector('.s-len')?.textContent).toBe('\u2014'))
  })

  it('times nothing at all when the charts it holds carry no length', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong', 'Painkiller'])])
    stubBridge({
      setlistsCharts: chartsBy({
        a: [record('/lib/Everlong', null), record('/lib/Painkiller', null)]
      })
    })
    render(Setlists)
    await waitFor(() => expect(document.querySelectorAll('.s-len')[1]?.textContent).toBe('\u2014'))
    const summary = document.querySelector('.s-summary')?.textContent
    expect(summary).toBe('2 charts')
  })

  it('prints a setlist of over an hour in hours and minutes', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong', 'Painkiller'])])
    stubBridge({
      setlistsCharts: chartsBy({
        a: [record('/lib/Everlong', 3_000_000), record('/lib/Painkiller', 2_000_000)]
      })
    })
    render(Setlists)
    await waitFor(() =>
      expect(document.querySelector('.s-summary')?.textContent).toBe('2 charts \u00b7 1 h 23 min')
    )
  })
})

describe('Setlists: what the library has not answered for', () => {
  // The read takes a frame and can fail. Either way an entry nobody has answered for is not a
  // missing chart, and calling it one marks a whole setlist as gone.
  it('calls nothing missing while the read is in flight, and prints no length', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong', 'Painkiller'])])
    stubBridge({ setlistsCharts: vi.fn().mockReturnValue(new Promise(() => {})) })
    render(Setlists, { onFindChart: vi.fn(), onPlayAll: vi.fn() })
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(screen.queryByText('Not in your library')).toBeNull()
    expect(screen.queryByRole('button', { name: /on Chorus/ })).toBeNull()
    expect(document.querySelectorAll('.s-row.missing')).toHaveLength(0)
    expect([...document.querySelectorAll('.s-len')].map((c) => c.textContent)).toEqual(['', ''])
    expect(document.querySelector('.s-summary')?.textContent).toBe('2 charts')
    expect(screen.queryByRole('button', { name: 'Play all' })).toBeNull()
  })

  it('calls nothing missing when the read fails, and still draws every entry', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong', 'Painkiller'])])
    const api = stubBridge({ setlistsCharts: vi.fn().mockRejectedValue(new Error('closed')) })
    render(Setlists)
    await waitFor(() => expect(api.setlistsCharts).toHaveBeenCalled())
    await waitFor(() => expect(rowTitles()).toEqual(['Everlong', 'Painkiller']))
    expect(screen.queryByText('Not in your library')).toBeNull()
    // A failed join is a column of blanks, not a screen-wide alarm.
    expect(screen.queryByRole('alert')).toBeNull()
  })

  // Main answers [] for a setlist that was deleted under the request, and an answer of the wrong
  // length lines up with nothing.
  it('throws away an answer that is not one per entry', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong', 'Painkiller'])])
    const api = stubBridge({
      setlistsCharts: vi.fn().mockResolvedValue([record('/lib/Everlong', 200_000)])
    })
    render(Setlists)
    await waitFor(() => expect(api.setlistsCharts).toHaveBeenCalled())
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect([...document.querySelectorAll('.s-len')].map((c) => c.textContent)).toEqual(['', ''])
  })

  // The answer is aligned to the entries by index. A move that lands while the read is in flight
  // changes which entry each index means without changing how many there are.
  it('throws away an answer that a write overtook, and asks again', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong', 'Painkiller'])])
    let answerFirst: (value: (ChartRecord | null)[]) => void = () => {}
    const setlistsCharts = vi
      .fn()
      .mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValue([null, record('/lib/Everlong', 200_000)])
    stubBridge({ setlistsCharts })
    render(Setlists)
    await waitFor(() => expect(setlistsCharts).toHaveBeenCalledTimes(1))
    // The order changes under the read, as a move from the chart panel would change it.
    setlists.set([list('a', 'Friday night', ['Painkiller', 'Everlong'])])
    // The stale answer, aligned to the order that was asked about.
    answerFirst([record('/lib/Everlong', 200_000), null])
    await waitFor(() => expect(setlistsCharts).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(document.querySelectorAll('.s-row.missing')).toHaveLength(1))
    const missing = document.querySelector('.s-row.missing')
    expect(missing?.querySelector('.s-name')?.textContent).toBe('Painkiller')
    expect([...document.querySelectorAll('.s-len')].map((c) => c.textContent)).toEqual([
      '\u2014',
      '3:20'
    ])
  })
})

describe('Setlists: playing one', () => {
  it('hands over the charts the library holds, in the setlist order, and none it does not', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong', 'Painkiller', 'YYZ'])])
    const everlong = record('/lib/Everlong', 200_000)
    const yyz = record('/lib/YYZ', 260_000)
    stubBridge({ setlistsCharts: vi.fn().mockResolvedValue([everlong, null, yyz]) })
    const onPlayAll = vi.fn()
    render(Setlists, { onPlayAll })

    const play = await screen.findByRole('button', { name: 'Play all' })
    // Two of three: the button says so before it is pressed, where a queue that came up short
    // would otherwise be the first the user heard of it.
    expect(play.getAttribute('title')).toContain('2 of 3')
    await fireEvent.click(play)

    expect(onPlayAll).toHaveBeenCalledTimes(1)
    expect(onPlayAll.mock.calls[0][0]).toEqual([everlong, yyz])
  })

  it('draws no Play all for a setlist with nothing the library holds', async () => {
    setlists.set([list('a', 'Friday night', ['Painkiller'])])
    stubBridge({ setlistsCharts: vi.fn().mockResolvedValue([null]) })
    render(Setlists, { onPlayAll: vi.fn() })
    await waitFor(() => expect(screen.getAllByText('Not in your library')).toHaveLength(1))

    expect(screen.queryByRole('button', { name: 'Play all' })).toBeNull()
  })

  it('draws no Play all when nothing was given to play with', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong'])])
    stubBridge({ setlistsCharts: vi.fn().mockResolvedValue([record('/lib/Everlong', 200_000)]) })
    render(Setlists)
    await waitFor(() => expect(document.querySelectorAll('.s-row')).toHaveLength(1))

    expect(screen.queryByRole('button', { name: 'Play all' })).toBeNull()
  })

  // The order handed over is the order on screen, after a move as before it.
  it('plays in the new order after a move', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong', 'YYZ'])])
    const everlong = record('/lib/Everlong', 200_000)
    const yyz = record('/lib/YYZ', 260_000)
    stubBridge({
      setlistsCharts: vi.fn().mockResolvedValue([everlong, yyz]),
      setlistsMoveEntry: vi.fn().mockResolvedValue([list('a', 'Friday night', ['YYZ', 'Everlong'])])
    })
    const onPlayAll = vi.fn()
    render(Setlists, { onPlayAll })
    await screen.findByRole('button', { name: 'Play all' })
    await fireEvent.click(screen.getByRole('button', { name: 'Move YYZ up' }))
    await waitFor(() => expect(rowTitles()).toEqual(['YYZ', 'Everlong']))
    await fireEvent.click(screen.getByRole('button', { name: 'Play all' }))
    expect(onPlayAll.mock.calls[0][0]).toEqual([yyz, everlong])
  })
})

describe('Setlists: a chart the library does not hold', () => {
  // Which of the two is drawn is a container query, which jsdom does not apply. What can be
  // pinned is that both are there to choose between; scripts/measure-setlists.mjs measures that
  // the long one is what pushed the link out of its cell at 535px of view.
  it('carries the words in a long form and a short one for a narrow table', async () => {
    setlists.set([list('a', 'Friday night', ['Painkiller'])])
    stubBridge({ setlistsCharts: chartsBy({ a: [null] }) })
    render(Setlists)
    const said = await screen.findByText('Not in your library')
    expect(said.classList.contains('said')).toBe(true)
    expect(said.parentElement?.querySelector('.said-short')?.textContent).toBe('Missing')
  })

  it('still draws the entry, and says which one is missing', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong', 'Painkiller'])])
    stubBridge({ setlistsCharts: chartsBy({ a: [record('/lib/Everlong', 200_000), null] }) })
    render(Setlists)
    await waitFor(() => expect(screen.getAllByText('Not in your library')).toHaveLength(1))
    expect(rowTitles()).toEqual(['Everlong', 'Painkiller'])
    expect(rows()[1].classList.contains('missing')).toBe(true)
    expect(rows()[1].textContent).toContain('Not in your library')
    expect(rows()[0].classList.contains('missing')).toBe(false)
  })

  it('offers to find it on Chorus, by the song and who it is by', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong', 'Painkiller'])])
    stubBridge({ setlistsCharts: chartsBy({ a: [record('/lib/Everlong', 200_000), null] }) })
    const onFindChart = vi.fn()
    const onSelectChart = vi.fn()
    render(Setlists, { onFindChart, onSelectChart })
    await fireEvent.click(await screen.findByRole('button', { name: 'Find Painkiller on Chorus' }))
    expect(onFindChart).toHaveBeenCalledTimes(1)
    expect(onFindChart).toHaveBeenCalledWith('Painkiller Foo Fighters')
    // The press is the link's, not the row's.
    expect(onSelectChart).not.toHaveBeenCalled()
    // One link, on the missing row and not on the one the library holds.
    expect(screen.getAllByRole('button', { name: /on Chorus$/ })).toHaveLength(1)
  })

  it('draws no link when it was given nowhere to search', async () => {
    setlists.set([list('a', 'Friday night', ['Painkiller'])])
    stubBridge({ setlistsCharts: chartsBy({ a: [null] }) })
    render(Setlists)
    await screen.findByText('Not in your library')
    expect(screen.queryByRole('button', { name: /on Chorus/ })).toBeNull()
  })

  it('has no way into the chart panel, from the title or from the row', async () => {
    setlists.set([list('a', 'Friday night', ['Painkiller'])])
    stubBridge({ setlistsCharts: chartsBy({ a: [null] }) })
    const onSelectChart = vi.fn()
    render(Setlists, { onSelectChart })
    await screen.findByText('Not in your library')
    expect(screen.queryByRole('button', { name: /in the chart panel/ })).toBeNull()
    await fireEvent.click(rows()[0])
    expect(onSelectChart).not.toHaveBeenCalled()
  })

  it('can still be moved and taken out', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong', 'Painkiller'])])
    const api = stubBridge({
      setlistsCharts: chartsBy({ a: [record('/lib/Everlong', 200_000), null] }),
      setlistsSetEntry: vi.fn().mockResolvedValue([list('a', 'Friday night', ['Everlong'])])
    })
    render(Setlists)
    await screen.findByText('Not in your library')
    expect(
      (screen.getByRole('button', { name: 'Move Painkiller up' }) as HTMLButtonElement).disabled
    ).toBe(false)
    await fireEvent.click(
      screen.getByRole('button', { name: 'Take Painkiller out of Friday night' })
    )
    expect(api.setlistsSetEntry).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'a', name: 'Painkiller', member: false })
    )
  })
})

describe('Setlists: opening a chart', () => {
  it('hands a chart the library holds to the panel from its title', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong'])])
    stubBridge({ setlistsCharts: chartsBy({ a: [record('/lib/Everlong', 200_000)] }) })
    const onSelectChart = vi.fn()
    render(Setlists, { props: { onSelectChart } })
    await fireEvent.click(
      await screen.findByRole('button', { name: 'Show Everlong in the chart panel' })
    )
    expect(onSelectChart).toHaveBeenCalledTimes(1)
    expect(onSelectChart).toHaveBeenCalledWith({
      kind: 'local',
      record: record('/lib/Everlong', 200_000)
    })
  })

  it('hands it over from a press anywhere on the row', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong'])])
    stubBridge({ setlistsCharts: chartsBy({ a: [record('/lib/Everlong', 200_000)] }) })
    const onSelectChart = vi.fn()
    render(Setlists, { props: { onSelectChart } })
    await waitFor(() => expect(rows()[0].classList.contains('opens')).toBe(true))
    await fireEvent.click(rows()[0].querySelector('td.c-length') as HTMLElement)
    expect(onSelectChart).toHaveBeenCalledTimes(1)
  })

  // The three buttons at the end of a row are about the list, not the chart.
  it('does not open the chart when a row button is pressed', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong', 'YYZ'])])
    stubBridge({
      setlistsCharts: chartsBy({ a: [record('/lib/Everlong', 200_000), record('/lib/YYZ', 1)] }),
      setlistsMoveEntry: vi.fn().mockResolvedValue([list('a', 'Friday night', ['YYZ', 'Everlong'])])
    })
    const onSelectChart = vi.fn()
    render(Setlists, { props: { onSelectChart } })
    await waitFor(() => expect(rows()[0].classList.contains('opens')).toBe(true))
    await fireEvent.click(screen.getByRole('button', { name: 'Move Everlong down' }))
    await waitFor(() => expect(rowTitles()).toEqual(['YYZ', 'Everlong']))
    expect(onSelectChart).not.toHaveBeenCalled()
  })

  it('draws the title as plain text when there is no panel to hand it to', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong'])])
    stubBridge({ setlistsCharts: chartsBy({ a: [record('/lib/Everlong', 200_000)] }) })
    render(Setlists)
    await waitFor(() => expect(document.querySelector('.s-len')?.textContent).toBe('3:20'))
    expect(screen.queryByRole('button', { name: /in the chart panel/ })).toBeNull()
    expect(rows()[0].classList.contains('opens')).toBe(false)
  })
})

describe('Setlists: putting one in order', () => {
  it('cannot move the first entry up or the last one down', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong', 'Painkiller'])])
    stubBridge()
    render(Setlists)
    const up = await screen.findByRole('button', { name: 'Move Everlong up' })
    expect((up as HTMLButtonElement).disabled).toBe(true)
    const down = screen.getByRole('button', { name: 'Move Painkiller down' })
    expect((down as HTMLButtonElement).disabled).toBe(true)
    expect(
      (screen.getByRole('button', { name: 'Move Everlong down' }) as HTMLButtonElement).disabled
    ).toBe(false)
  })

  it('asks main to move one place in the direction pressed', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong', 'Painkiller'])])
    const api = stubBridge({ setlistsMoveEntry: vi.fn().mockResolvedValue([]) })
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'Move Painkiller up' }))
    expect(api.setlistsMoveEntry).toHaveBeenCalledWith({
      id: 'a',
      name: 'Painkiller',
      artist: 'Foo Fighters',
      charter: 'Neversoft',
      delta: -1
    })
  })

  // The defect the old view had: it read the library's answer by position, so after a move every
  // length below the moved row sat against the wrong chart. The answer is kept by entry now.
  it('keeps each length and each missing mark with its own chart after a move, without asking again', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong', 'Painkiller', 'YYZ'])])
    const api = stubBridge({
      setlistsCharts: chartsBy({
        a: [record('/lib/Everlong', 200_000), null, record('/lib/YYZ', 260_000)]
      }),
      setlistsMoveEntry: vi
        .fn()
        .mockResolvedValue([list('a', 'Friday night', ['Painkiller', 'Everlong', 'YYZ'])])
    })
    render(Setlists)
    await screen.findByText('Not in your library')
    const asked = api.setlistsCharts.mock.calls.length
    await fireEvent.click(screen.getByRole('button', { name: 'Move Painkiller up' }))
    await waitFor(() => expect(rowTitles()).toEqual(['Painkiller', 'Everlong', 'YYZ']))
    expect([...document.querySelectorAll('.s-len')].map((c) => c.textContent)).toEqual([
      '\u2014',
      '3:20',
      '4:20'
    ])
    expect(rows().map((r) => r.classList.contains('missing'))).toEqual([true, false, false])
    expect(api.setlistsCharts.mock.calls.length).toBe(asked)
  })

  // A moved row loses focus, so without this the second press of a key goes nowhere. Whether
  // focus really survives a move in a real engine is measured in scripts/measure-setlists.mjs.
  it('leaves focus on the chart that was moved', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong', 'Painkiller', 'YYZ'])])
    stubBridge({
      setlistsMoveEntry: vi
        .fn()
        .mockResolvedValue([list('a', 'Friday night', ['Painkiller', 'Everlong', 'YYZ'])])
    })
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'Move Everlong down' }))
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Move Everlong down')
    )
  })

  it('moves focus to the opposite button when the chart reaches an end', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong', 'Painkiller'])])
    stubBridge({
      setlistsMoveEntry: vi
        .fn()
        .mockResolvedValue([list('a', 'Friday night', ['Painkiller', 'Everlong'])])
    })
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'Move Everlong down' }))
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Move Everlong up')
    )
  })

  it('takes a chart out of the setlist without touching the chart', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong'])])
    const api = stubBridge({ setlistsSetEntry: vi.fn().mockResolvedValue([]) })
    render(Setlists)
    const out = await screen.findByRole('button', { name: 'Take Everlong out of Friday night' })
    await fireEvent.click(out)
    expect(api.setlistsSetEntry).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'a', name: 'Everlong', member: false })
    )
    // Nothing that removes, trashes or reveals a chart is ever asked for.
    expect(Object.keys(api).sort()).toEqual([
      'setlistsCharts',
      'setlistsGames',
      'setlistsList',
      'setlistsSetEntry'
    ])
  })

  it('leaves focus on the row that took the place of the one taken out', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong', 'Painkiller', 'YYZ'])])
    stubBridge({
      setlistsSetEntry: vi.fn().mockResolvedValue([list('a', 'Friday night', ['Everlong', 'YYZ'])])
    })
    render(Setlists)
    await fireEvent.click(
      await screen.findByRole('button', { name: 'Take Painkiller out of Friday night' })
    )
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('aria-label')).toBe(
        'Take YYZ out of Friday night'
      )
    )
  })

  it("shows main's refusal of a move, and leaves the order as it was", async () => {
    setlists.set([list('a', 'Friday night', ['Everlong', 'Painkiller'])])
    stubBridge({
      setlistsMoveEntry: vi.fn().mockRejectedValue(new Error('That setlist no longer exists.'))
    })
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'Move Painkiller up' }))
    expect((await screen.findByRole('alert')).textContent).toContain(
      'That setlist no longer exists.'
    )
    expect(rowTitles()).toEqual(['Everlong', 'Painkiller'])
  })
})

describe('Setlists: renaming one', () => {
  it('renames the open setlist in place, starting from its name', async () => {
    setlists.set([list('a', 'Friday night')])
    const api = stubBridge({
      setlistsRename: vi.fn().mockResolvedValue([list('a', 'Saturday night')])
    })
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'Rename' }))
    const box = screen.getByLabelText('Setlist name') as HTMLInputElement
    expect(box.value).toBe('Friday night')
    await waitFor(() => expect(document.activeElement).toBe(box))
    await fireEvent.input(box, { target: { value: 'Saturday night' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(api.setlistsRename).toHaveBeenCalledWith({ id: 'a', name: 'Saturday night' })
    expect(await screen.findByRole('heading', { name: 'Saturday night' })).toBeTruthy()
    expect(screen.queryByLabelText('Setlist name')).toBeNull()
  })

  it('leaves the name alone on Escape', async () => {
    setlists.set([list('a', 'Friday night')])
    const api = stubBridge({ setlistsRename: vi.fn().mockResolvedValue([]) })
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'Rename' }))
    const box = screen.getByLabelText('Setlist name')
    await fireEvent.input(box, { target: { value: 'Half typed' } })
    await fireEvent.keyDown(box, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByLabelText('Setlist name')).toBeNull())
    expect(api.setlistsRename).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: 'Friday night' })).toBeTruthy()
  })

  it('will not save a name of nothing', async () => {
    setlists.set([list('a', 'Friday night')])
    stubBridge()
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'Rename' }))
    await fireEvent.input(screen.getByLabelText('Setlist name'), { target: { value: '  ' } })
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it("shows main's refusal and keeps the field open", async () => {
    setlists.set([list('a', 'Friday night'), list('b', 'Encores')])
    stubBridge({
      setlistsRename: vi
        .fn()
        .mockRejectedValue(new Error('You already have a setlist called Encores.'))
    })
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'Rename' }))
    await fireEvent.input(screen.getByLabelText('Setlist name'), { target: { value: 'Encores' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect((await screen.findByRole('alert')).textContent).toContain(
      'You already have a setlist called Encores.'
    )
    expect((screen.getByLabelText('Setlist name') as HTMLInputElement).value).toBe('Encores')
  })
})

describe('Setlists: deleting one', () => {
  // A delete asks twice and says what it is and is not taking, because the button under it is
  // the only thing between a typed name plus an ordered list and nothing.
  it('asks before deleting, and says the charts stay', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong'])])
    const api = stubBridge({ setlistsDelete: vi.fn().mockResolvedValue([]) })
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    expect(api.setlistsDelete).not.toHaveBeenCalled()
    const confirm = screen.getByRole('button', { name: 'Delete Friday night, charts stay' })
    expect(confirm.textContent).toBe('Delete, charts stay')
    await fireEvent.click(confirm)
    expect(api.setlistsDelete).toHaveBeenCalledTimes(1)
    expect(api.setlistsDelete).toHaveBeenCalledWith({ id: 'a' })
  })

  // The second press of a double click, or a second Enter, must land on the button that changes
  // nothing. Where the pointer is after the first press is measured in a real engine; where
  // focus is can be pinned here.
  it('puts focus on Keep after the first press, so a second Enter deletes nothing', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong'])])
    const api = stubBridge({ setlistsDelete: vi.fn().mockResolvedValue([]) })
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    const keep = screen.getByRole('button', { name: 'Keep' })
    await waitFor(() => expect(document.activeElement).toBe(keep))
    // Keep is the last button in the row, which is where Delete was.
    const buttons = [...document.querySelectorAll('.open-acts button')]
    expect(buttons[buttons.length - 1]).toBe(keep)
    await fireEvent.click(document.activeElement as HTMLElement)
    expect(api.setlistsDelete).not.toHaveBeenCalled()
    // And the question is withdrawn.
    expect(screen.queryByRole('button', { name: /charts stay/ })).toBeNull()
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete' }))
    )
  })

  it('withdraws the question when another setlist is opened', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong']), list('b', 'Encores')])
    const api = stubBridge({ setlistsDelete: vi.fn().mockResolvedValue([]) })
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    await fireEvent.click(screen.getByRole('button', { name: /Encores/ }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Encores' })).toBeTruthy())
    // Encores was never asked about, so it offers the first press and not the second.
    expect(screen.queryByRole('button', { name: /charts stay/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy()
    // Nor is Friday night still armed on the way back.
    await fireEvent.click(screen.getByRole('button', { name: /Friday night/ }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Friday night' })).toBeTruthy())
    expect(screen.queryByRole('button', { name: /charts stay/ })).toBeNull()
    expect(api.setlistsDelete).not.toHaveBeenCalled()
  })

  it('opens the next setlist once one is deleted', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong']), list('b', 'Encores', ['Painkiller'])])
    stubBridge({
      setlistsDelete: vi.fn().mockResolvedValue([list('b', 'Encores', ['Painkiller'])])
    })
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Delete Friday night, charts stay' }))
    await waitFor(() => expect(rowTitles()).toEqual(['Painkiller']))
    expect(document.querySelectorAll('.lists .card')).toHaveLength(1)
  })

  it("shows main's refusal and deletes nothing from the screen", async () => {
    setlists.set([list('a', 'Friday night', ['Everlong'])])
    stubBridge({ setlistsDelete: vi.fn().mockRejectedValue(new Error('The catalog is closed')) })
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Delete Friday night, charts stay' }))
    expect((await screen.findByRole('alert')).textContent).toContain('The catalog is closed')
    expect(document.querySelectorAll('.lists .card')).toHaveLength(1)
  })
})

/**
 * Pasting a list of songs.
 *
 * The reading of a line and the ranking of what it matched are pinned in setlist-paste.test.ts,
 * and the batched write in stores/setlists.test.ts. What is pinned here is the view's part: that
 * nothing is written before the review, that the review says what each line matched and how
 * sure that is, that what is added is exactly what is ticked and in the order pasted, and that
 * a line the library has nothing for cannot reach main.
 */
describe('Setlists: pasting a list', () => {
  const chart = (name: string, artist: string, charter = 'Neversoft'): ChartRecord =>
    ({
      path: `/lib/${artist} - ${name} (${charter})`,
      chartType: 'folder',
      name,
      artist,
      charter,
      albumArtMd5: null,
      songLength: 200_000
    }) as unknown as ChartRecord

  const LIBRARY = [
    chart('Everlong', 'Foo Fighters'),
    chart('Everlong', 'Foo Fighters', 'Harmonix'),
    chart('YYZ', 'Rush'),
    chart('Painkiller', 'Judas Priest'),
    chart('Smooth', 'Santana'),
    chart('Hurt', 'Johnny Cash'),
    chart('Hostage', 'Billie Eilish')
  ]

  const words = (text: string): string[] =>
    text
      .normalize('NFD')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .split(' ')
      .filter(Boolean)

  /** `catalog:query` as main answers a search: every word starts a word of the three names. */
  const searching = (charts: ChartRecord[]): ReturnType<typeof vi.fn> =>
    vi.fn(async ({ search, limit }: { search: string; limit: number }) => {
      const typed = words(search)
      return charts
        .filter((c) => {
          const has = words(`${c.name} ${c.artist} ${c.charter}`)
          return typed.every((t) => has.some((w) => w.startsWith(t)))
        })
        .slice(0, limit)
    })

  /**
   * `setlists:set-entry` as main does it: a new chart at the end, one already held ignored.
   *
   * It keeps its own lists, read from the store on the first call, as main keeps its own. The
   * store is not set again until a batch is over, so a stand-in that read the store on every
   * call would answer each write as if it were the first.
   */
  type Ask = { id: string; name: string; artist: string; charter: string }
  const writing = (): ((ask: Ask) => Promise<Setlist[]>) => {
    let lists: Setlist[] | null = null
    return async (ask) => {
      lists = (lists ?? get(setlists)).map((l) =>
        l.id !== ask.id ||
        l.entries.some(
          (e) => e.name === ask.name && e.artist === ask.artist && e.charter === ask.charter
        )
          ? l
          : { ...l, entries: [...l.entries, entry(ask.name, ask)] }
      )
      return lists
    }
  }

  const bridge = (over: Record<string, unknown> = {}): Record<string, ReturnType<typeof vi.fn>> =>
    stubBridge({ catalogQuery: searching(LIBRARY), setlistsSetEntry: vi.fn(writing()), ...over })

  const box = (): HTMLTextAreaElement =>
    screen.getByRole('textbox', { name: 'Paste a list of songs' }) as HTMLTextAreaElement

  const pasteRows = (): HTMLTableRowElement[] => [
    ...document.querySelectorAll<HTMLTableRowElement>('tbody .p-row')
  ]
  const tick = (row: HTMLTableRowElement): HTMLInputElement =>
    row.querySelector<HTMLInputElement>('input[type="checkbox"]') as HTMLInputElement
  const statuses = (): (string | undefined)[] => pasteRows().map((r) => r.dataset.status)
  const sent = (api: Record<string, ReturnType<typeof vi.fn>>): string[] =>
    api.setlistsSetEntry.mock.calls.map(([ask]) => `${ask.artist} - ${ask.name} (${ask.charter})`)

  /** Open the paste on the open setlist, type the text, look it up, and wait for the review. */
  async function review(text: string): Promise<void> {
    await fireEvent.click(await screen.findByRole('button', { name: 'Paste a list' }))
    await fireEvent.input(box(), { target: { value: text } })
    await fireEvent.click(screen.getByRole('button', { name: 'Look up in library' }))
    await screen.findByRole('heading', { name: 'Check what each line matched' })
  }

  it('offers it on the open setlist and puts the keyboard in the box', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong'])])
    bridge()
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'Paste a list' }))
    await waitFor(() => expect(document.activeElement).toBe(box()))
    // The table gives its place to the panel: two scrollers in one column would fight.
    expect(rows()).toHaveLength(0)
    expect(box().getAttribute('aria-describedby')).toBe('setlist-paste-hint')
    expect(document.getElementById('setlist-paste-hint')?.textContent).toContain(
      'nothing is added until you have checked'
    )
  })

  it('says so in an empty setlist, where it is the quickest way to fill one', async () => {
    setlists.set([list('a', 'Friday night')])
    bridge()
    render(Setlists)
    await screen.findByRole('heading', { name: 'No charts in this setlist yet' })
    expect(document.querySelector('.hollow')?.textContent).toContain('press Paste a list')
    expect(screen.getAllByRole('button', { name: 'Paste a list' })).toHaveLength(1)
  })

  it('waits for a line that names a song, and says how many there are', async () => {
    setlists.set([list('a', 'Friday night')])
    bridge()
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'Paste a list' }))
    const look = screen.getByRole('button', { name: 'Look up in library' }) as HTMLButtonElement
    expect(look.disabled).toBe(true)
    expect(screen.getByText('Nothing to look up yet')).toBeTruthy()
    await fireEvent.input(box(), { target: { value: '\n---\n\n' } })
    expect(look.disabled).toBe(true)
    await fireEvent.input(box(), { target: { value: '1. Rush - YYZ\n\n2. Everlong\n' } })
    expect(look.disabled).toBe(false)
    expect(screen.getByText('2 lines')).toBeTruthy()
  })

  it('closes on Cancel and on Escape, keeps the text, and gives the keyboard back', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong'])])
    bridge()
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'Paste a list' }))
    await fireEvent.input(box(), { target: { value: 'Rush - YYZ' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Paste a list' }))
    )
    expect(rows()).toHaveLength(1)
    await fireEvent.click(screen.getByRole('button', { name: 'Paste a list' }))
    expect(box().value).toBe('Rush - YYZ')
    await fireEvent.keyDown(box(), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
  })

  it('asks the library about each line and nothing else, and writes nothing yet', async () => {
    setlists.set([list('a', 'Friday night')])
    const api = bridge()
    render(Setlists)
    await review('Rush - YYZ\nPainkiller by Judas Priest')
    expect(api.catalogQuery.mock.calls.map(([ask]) => ask)).toEqual([
      { search: 'Rush YYZ', limit: 50 },
      { search: 'Judas Priest Painkiller', limit: 50 }
    ])
    expect(api.setlistsSetEntry).not.toHaveBeenCalled()
    // Only the library was asked. A search of Chorus per line would be refused within a minute.
    expect(
      Object.keys(api)
        .filter((name) => api[name].mock.calls.length > 0)
        .sort()
    ).toEqual(['catalogQuery', 'setlistsGames', 'setlistsList'])
  })

  it('shows each line beside the chart it matched', async () => {
    setlists.set([list('a', 'Friday night')])
    bridge()
    render(Setlists)
    await review('3. Rush - YYZ  4:25\nPainkiller by Judas Priest')
    const [first, second] = pasteRows()
    // The line as it was read, which is what was looked up. As pasted, it is on the hover.
    expect(first.querySelector('.from')?.textContent).toBe('Rush - YYZ')
    expect(first.querySelector('.from')?.getAttribute('title')).toBe('3. Rush - YYZ 4:25')
    expect(first.querySelector('.title')?.textContent).toBe('YYZ')
    expect(first.querySelector('.artist')?.textContent).toBe('Rush \u00b7 Neversoft')
    expect(second.querySelector('.title')?.textContent).toBe('Painkiller')
    expect(statuses()).toEqual(['add', 'add'])
    expect(tick(first).checked).toBe(true)
    // An exact match says nothing more. Every mark is a reason to look twice.
    expect(first.querySelector('.mark')).toBeNull()
    expect(screen.getByText('2 to add')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add 2 charts' })).toBeTruthy()
  })

  // Enter on arrival must not add anything.
  it('puts the keyboard on the heading of the review and not on Add', async () => {
    setlists.set([list('a', 'Friday night')])
    bridge()
    render(Setlists)
    await review('Rush - YYZ')
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('heading', { name: 'Check what each line matched' })
      )
    )
  })

  it('adds what is ticked in one press, in the order pasted, and says what it did', async () => {
    setlists.set([list('a', 'Friday night')])
    const api = bridge()
    render(Setlists)
    await review('Santana - Smooth\nRush - YYZ\nJudas Priest - Painkiller\nBillie Eilish - Hostage')
    await fireEvent.click(screen.getByRole('button', { name: 'Add 4 charts' }))
    await waitFor(() => expect(rowTitles()).toEqual(['Smooth', 'YYZ', 'Painkiller', 'Hostage']))
    // Mutation: adding from the end, or sorted by title, fails this.
    expect(sent(api)).toEqual([
      'Santana - Smooth (Neversoft)',
      'Rush - YYZ (Neversoft)',
      'Judas Priest - Painkiller (Neversoft)',
      'Billie Eilish - Hostage (Neversoft)'
    ])
    expect(api.setlistsSetEntry.mock.calls.every(([ask]) => ask.id === 'a' && ask.member)).toBe(
      true
    )
    expect(screen.getByRole('status').textContent).toContain('Added 4 charts to Friday night.')
    // Everything went in, so the text is done with.
    await fireEvent.click(screen.getByRole('button', { name: 'Paste a list' }))
    expect(box().value).toBe('')
  })

  // The guard the feature rests on. Mutation: sending every row's first chart, or every ticked
  // row, in place of the plan fails this.
  it('never adds a line the library has nothing for, and says how many were left out', async () => {
    setlists.set([list('a', 'Friday night')])
    const api = bridge()
    const onFindChart = vi.fn()
    render(Setlists, { onFindChart })
    await review('Rush - YYZ\nNobody - A Song Nobody Charted\nFoo Fighters - The Pretender\nSmooth')
    expect(statuses()).toEqual(['add', 'none', 'none', 'add'])
    const gone = pasteRows()[1]
    expect(gone.querySelector('.title')?.textContent).toBe('Not in your library')
    expect(tick(gone).checked).toBe(false)
    expect(tick(gone).disabled).toBe(true)
    expect(screen.getByText('2 to add \u00b7 2 not in your library')).toBeTruthy()

    await fireEvent.click(screen.getByRole('button', { name: 'Add 2 charts' }))
    await waitFor(() => expect(rowTitles()).toEqual(['YYZ', 'Smooth']))
    expect(sent(api)).toEqual(['Rush - YYZ (Neversoft)', 'Santana - Smooth (Neversoft)'])
    expect(screen.getByRole('status').textContent).toBe(
      'Added 2 charts to Friday night. Left out: 2 lines matched nothing in your library and stay in Paste a list.'
    )
    // And they do: what is left in the box is the lines to look up again once the charts are
    // downloaded, as they were pasted.
    await fireEvent.click(screen.getByRole('button', { name: 'Paste a list' }))
    expect(box().value).toBe('Nobody - A Song Nobody Charted\nFoo Fighters - The Pretender')
  })

  it('offers to find an unmatched line on Chorus, by its words', async () => {
    setlists.set([list('a', 'Friday night')])
    bridge()
    const onFindChart = vi.fn()
    render(Setlists, { onFindChart })
    await review('7. Foo Fighters - The Pretender (4:29)\nRush - YYZ')
    expect(screen.getAllByRole('button', { name: /on Chorus$/ })).toHaveLength(1)
    await fireEvent.click(
      screen.getByRole('button', { name: 'Find Foo Fighters - The Pretender on Chorus' })
    )
    expect(onFindChart).toHaveBeenCalledWith('Foo Fighters The Pretender')
  })

  it('draws no link when nothing can follow it', async () => {
    setlists.set([list('a', 'Friday night')])
    bridge()
    render(Setlists)
    await review('Foo Fighters - The Pretender')
    expect(statuses()).toEqual(['none'])
    expect(screen.queryByRole('button', { name: /on Chorus$/ })).toBeNull()
  })

  it('leaves out a line the user unticks', async () => {
    setlists.set([list('a', 'Friday night')])
    const api = bridge()
    render(Setlists)
    await review('Rush - YYZ\nSantana - Smooth\nJudas Priest - Painkiller')
    await fireEvent.click(tick(pasteRows()[1]))
    expect(statuses()).toEqual(['add', 'off', 'add'])
    expect(screen.getByText('2 to add \u00b7 1 unticked')).toBeTruthy()
    await fireEvent.click(screen.getByRole('button', { name: 'Add 2 charts' }))
    await waitFor(() => expect(rowTitles()).toEqual(['YYZ', 'Painkiller']))
    expect(sent(api)).toEqual(['Rush - YYZ (Neversoft)', 'Judas Priest - Painkiller (Neversoft)'])
    expect(screen.getByRole('status').textContent).toContain('Left out: 1 you left unticked.')
  })

  it('has nothing to add once everything is unticked', async () => {
    setlists.set([list('a', 'Friday night')])
    const api = bridge()
    render(Setlists)
    await review('Rush - YYZ')
    await fireEvent.click(tick(pasteRows()[0]))
    const add = screen.getByRole('button', { name: 'Add 0 charts' }) as HTMLButtonElement
    expect(add.disabled).toBe(true)
    await fireEvent.click(add)
    expect(api.setlistsSetEntry).not.toHaveBeenCalled()
  })

  // Never a silent guess: the pick is shown as a pick, with the others one press away.
  it('shows every chart a line could be, says the pick was a tie, and adds the one chosen', async () => {
    setlists.set([list('a', 'Friday night')])
    const api = bridge()
    render(Setlists)
    await review('Foo Fighters - Everlong')
    const [row] = pasteRows()
    const chooser = screen.getByRole('combobox', { name: 'Chart for line 1' }) as HTMLSelectElement
    expect([...chooser.options].map((o) => o.textContent)).toEqual([
      'Everlong \u00b7 Foo Fighters \u00b7 Neversoft',
      'Everlong \u00b7 Foo Fighters \u00b7 Harmonix'
    ])
    expect(chooser.selectedIndex).toBe(0)
    expect(row.querySelector('.mark')?.textContent).toBe('2 charts match equally')

    await fireEvent.change(chooser, { target: { value: '1' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Add 1 chart' }))
    await waitFor(() => expect(rowTitles()).toEqual(['Everlong']))
    // Mutation: adding the first candidate whatever was chosen fails this.
    expect(sent(api)).toEqual(['Foo Fighters - Everlong (Harmonix)'])
  })

  it('draws no chooser for a line that could only be one chart', async () => {
    setlists.set([list('a', 'Friday night')])
    bridge()
    render(Setlists)
    await review('Rush - YYZ')
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('offers the song by somebody else unticked, and adds it only if ticked', async () => {
    setlists.set([list('a', 'Friday night')])
    const api = bridge()
    render(Setlists)
    await review('Nine Inch Nails - Hurt\nRush - YYZ')
    const [cover] = pasteRows()
    expect(cover.querySelector('.title')?.textContent).toBe('Hurt')
    expect(cover.querySelector('.artist')?.textContent).toBe('Johnny Cash \u00b7 Neversoft')
    expect(cover.querySelector('.mark.warn')?.textContent).toBe('By a different artist')
    expect(tick(cover).checked).toBe(false)
    expect(tick(cover).disabled).toBe(false)
    expect(statuses()).toEqual(['off', 'add'])

    await fireEvent.click(tick(cover))
    await fireEvent.click(screen.getByRole('button', { name: 'Add 2 charts' }))
    await waitFor(() => expect(rowTitles()).toEqual(['Hurt', 'YYZ']))
    expect(sent(api)[0]).toBe('Johnny Cash - Hurt (Neversoft)')
  })

  // Mutation: opening every matched row ticked, or sending a held row, fails this.
  it('marks a chart the setlist already holds, unticked, and does not send it', async () => {
    setlists.set([
      {
        ...list('a', 'Friday night'),
        entries: [entry('YYZ', { artist: 'Rush', charter: 'Neversoft' })]
      }
    ])
    const api = bridge()
    render(Setlists)
    await review('Santana - Smooth\nrush - yyz\nJudas Priest - Painkiller')
    expect(statuses()).toEqual(['add', 'held', 'add'])
    const held = pasteRows()[1]
    expect(held.querySelector('.mark')?.textContent).toBe('Already in this setlist')
    expect(tick(held).checked).toBe(false)
    expect(tick(held).disabled).toBe(true)
    expect(screen.getByText('2 to add \u00b7 1 already in this setlist')).toBeTruthy()

    await fireEvent.click(screen.getByRole('button', { name: 'Add 2 charts' }))
    await waitFor(() => expect(rowTitles()).toEqual(['YYZ', 'Smooth', 'Painkiller']))
    expect(sent(api)).toEqual([
      'Santana - Smooth (Neversoft)',
      'Judas Priest - Painkiller (Neversoft)'
    ])
    expect(screen.getByRole('status').textContent).toBe(
      'Added 2 charts to Friday night. Left out: 1 already in the setlist.'
    )
  })

  it("leaves another charter's chart of a held song for the user to tick", async () => {
    setlists.set([
      {
        ...list('a', 'Friday night'),
        entries: [entry('Everlong', { artist: 'Foo Fighters', charter: 'Neversoft' })]
      }
    ])
    bridge()
    render(Setlists)
    await review('Foo Fighters - Everlong')
    const [row] = pasteRows()
    expect(statuses()).toEqual(['held'])
    await fireEvent.change(screen.getByRole('combobox', { name: 'Chart for line 1' }), {
      target: { value: '1' }
    })
    expect(statuses()).toEqual(['off'])
    expect(tick(row).disabled).toBe(false)
    expect(tick(row).checked).toBe(false)
  })

  it('adds a song listed twice once, and says which line has it', async () => {
    setlists.set([list('a', 'Friday night')])
    const api = bridge()
    render(Setlists)
    await review('Rush - YYZ\nSantana - Smooth\n\nYYZ by Rush')
    expect(statuses()).toEqual(['add', 'add', 'repeat'])
    expect(pasteRows()[2].querySelector('.mark')?.textContent).toBe('Same chart as line 1')
    await fireEvent.click(screen.getByRole('button', { name: 'Add 2 charts' }))
    await waitFor(() => expect(rowTitles()).toEqual(['YYZ', 'Smooth']))
    expect(sent(api)).toHaveLength(2)
    expect(screen.getByRole('status').textContent).toContain('Left out: 1 listed twice.')
  })

  it('looks a line up again once it is retyped, in its own place', async () => {
    setlists.set([list('a', 'Friday night')])
    const api = bridge()
    render(Setlists)
    await review('Rush - YYZ\nSanatna - Smoth\nJudas Priest - Painkiller')
    expect(statuses()).toEqual(['add', 'none', 'add'])
    await fireEvent.click(screen.getByRole('button', { name: 'Change line 2' }))
    const typed = screen.getByRole('textbox', { name: 'Line 2' }) as HTMLInputElement
    await waitFor(() => expect(document.activeElement).toBe(typed))
    expect(typed.value).toBe('Sanatna - Smoth')
    await fireEvent.input(typed, { target: { value: 'Santana - Smooth' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Look up' }))
    await waitFor(() => expect(statuses()).toEqual(['add', 'add', 'add']))
    expect(pasteRows()[1].querySelector('.title')?.textContent).toBe('Smooth')
    expect(pasteRows()[1].querySelector('.p-num')?.textContent).toBe('2')
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Change line 2' }))
    )
    await fireEvent.click(screen.getByRole('button', { name: 'Add 3 charts' }))
    await waitFor(() => expect(rowTitles()).toEqual(['YYZ', 'Smooth', 'Painkiller']))
    expect(sent(api)[1]).toBe('Santana - Smooth (Neversoft)')
  })

  it('leaves a line as it was when the retyping is cancelled', async () => {
    setlists.set([list('a', 'Friday night')])
    bridge()
    render(Setlists)
    await review('Rush - YYZ')
    await fireEvent.click(screen.getByRole('button', { name: 'Change line 1' }))
    const typed = screen.getByRole('textbox', { name: 'Line 1' })
    await fireEvent.input(typed, { target: { value: 'Something else' } })
    await fireEvent.keyDown(typed, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Line 1' })).toBeNull())
    expect(pasteRows()[0].querySelector('.title')?.textContent).toBe('YYZ')
    expect(statuses()).toEqual(['add'])
  })

  // A review of the lines answered before the failure would call the rest not in the library.
  it('goes back to the text with what went wrong when the library cannot be searched', async () => {
    setlists.set([list('a', 'Friday night')])
    const catalogQuery = vi
      .fn()
      .mockResolvedValueOnce([chart('YYZ', 'Rush')])
      .mockRejectedValue(new Error('The catalog is closed'))
    const api = bridge({ catalogQuery })
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'Paste a list' }))
    await fireEvent.input(box(), { target: { value: 'Rush - YYZ\nSantana - Smooth' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Look up in library' }))
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Encore could not search your library: The catalog is closed'
    )
    expect(pasteRows()).toHaveLength(0)
    expect(box().value).toBe('Rush - YYZ\nSantana - Smooth')
    expect(api.setlistsSetEntry).not.toHaveBeenCalled()
  })

  it('treats an answer that is not a list of charts as nothing found', async () => {
    setlists.set([list('a', 'Friday night')])
    const api = bridge({ catalogQuery: vi.fn().mockResolvedValue({ rows: 'nope' }) })
    render(Setlists)
    await review('Rush - YYZ')
    expect(statuses()).toEqual(['none'])
    expect(api.setlistsSetEntry).not.toHaveBeenCalled()
  })

  it('says how many went in when main refuses part of the way, and keeps the text', async () => {
    setlists.set([list('a', 'Friday night')])
    const write = writing()
    const setlistsSetEntry = vi.fn((ask: Ask) =>
      ask.name === 'Painkiller' ? Promise.reject(new Error('The catalog is closed')) : write(ask)
    )
    bridge({ setlistsSetEntry })
    render(Setlists)
    const text = 'Rush - YYZ\nSantana - Smooth\nJudas Priest - Painkiller\nBillie Eilish - Hostage'
    await review(text)
    await fireEvent.click(screen.getByRole('button', { name: 'Add 4 charts' }))
    await waitFor(() => expect(rowTitles()).toEqual(['YYZ', 'Smooth']))
    expect(screen.getByRole('status').textContent).toBe(
      'Added 2 charts to Friday night. 2 charts did not go in.'
    )
    expect(screen.getByRole('alert').textContent).toBe('The catalog is closed')
    expect(setlistsSetEntry).toHaveBeenCalledTimes(3)
    await fireEvent.click(screen.getByRole('button', { name: 'Paste a list' }))
    expect(box().value).toBe(text)
  })

  it('stops between writes when told to, and keeps what went in', async () => {
    setlists.set([list('a', 'Friday night')])
    const write = writing()
    const waiting: (() => void)[] = []
    const setlistsSetEntry = vi.fn(
      (ask: Ask) => new Promise((resolve) => waiting.push(() => resolve(write(ask))))
    )
    bridge({ setlistsSetEntry })
    render(Setlists)
    await review('Rush - YYZ\nSantana - Smooth\nJudas Priest - Painkiller')
    await fireEvent.click(screen.getByRole('button', { name: 'Add 3 charts' }))
    expect((await screen.findByRole('status')).textContent).toContain(
      'Adding 3 charts to Friday night'
    )
    // Not while a paste is being written.
    expect((screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(
      true
    )
    await fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    waiting[0]()
    await waitFor(() => expect(rowTitles()).toEqual(['YYZ']))
    expect(setlistsSetEntry).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('status').textContent).toBe(
      'Added 1 chart to Friday night. 2 charts did not go in.'
    )
  })

  it('goes back to the text from the review, and looks it up afresh', async () => {
    setlists.set([list('a', 'Friday night')])
    bridge()
    render(Setlists)
    await review('Rush - YYZ')
    await fireEvent.click(screen.getByRole('button', { name: 'Edit the list' }))
    await waitFor(() => expect(document.activeElement).toBe(box()))
    expect(box().value).toBe('Rush - YYZ')
    await fireEvent.input(box(), { target: { value: 'Rush - YYZ\nSmooth' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Look up in library' }))
    await waitFor(() => expect(pasteRows()).toHaveLength(2))
  })

  it('closes when another setlist is opened, and keeps the text for either', async () => {
    setlists.set([list('a', 'Friday night', ['Everlong']), list('b', 'Encores', ['Painkiller'])])
    const api = bridge()
    render(Setlists)
    await review('Rush - YYZ')
    await fireEvent.click(screen.getByRole('button', { name: /Encores/ }))
    await waitFor(() => expect(rowTitles()).toEqual(['Painkiller']))
    expect(pasteRows()).toHaveLength(0)
    await fireEvent.click(screen.getByRole('button', { name: /Friday night/ }))
    // Not still open on the way back, and nothing was written on the way.
    await waitFor(() => expect(rowTitles()).toEqual(['Everlong']))
    expect(api.setlistsSetEntry).not.toHaveBeenCalled()
    await fireEvent.click(screen.getByRole('button', { name: 'Paste a list' }))
    expect(box().value).toBe('Rush - YYZ')
  })

  it('lets the result be dismissed', async () => {
    setlists.set([list('a', 'Friday night')])
    bridge()
    render(Setlists)
    await review('Rush - YYZ')
    await fireEvent.click(screen.getByRole('button', { name: 'Add 1 chart' }))
    await waitFor(() => expect(rowTitles()).toEqual(['YYZ']))
    await fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('status')).toBeNull()
  })

  /**
   * App tears this view down on every navigation, and Find on Chorus is a navigation. These
   * unmount and render again, which is what going to Explore and coming back is.
   */
  describe('across the view being torn down', () => {
    it('comes back to the review as it was left: ticks, choices and all', async () => {
      setlists.set([list('a', 'Friday night'), list('b', 'Encores', ['Painkiller'])])
      const api = bridge()
      const first = render(Setlists)
      await review('Foo Fighters - Everlong\nRush - YYZ\nSantana - Smooth')
      await fireEvent.change(screen.getByRole('combobox', { name: 'Chart for line 1' }), {
        target: { value: '1' }
      })
      await fireEvent.click(tick(pasteRows()[1]))
      first.unmount()

      render(Setlists)
      await screen.findByRole('heading', { name: 'Check what each line matched' })
      expect(statuses()).toEqual(['add', 'off', 'add'])
      expect(
        (screen.getByRole('combobox', { name: 'Chart for line 1' }) as HTMLSelectElement)
          .selectedIndex
      ).toBe(1)
      expect(tick(pasteRows()[1]).checked).toBe(false)
      await fireEvent.click(screen.getByRole('button', { name: 'Add 2 charts' }))
      await waitFor(() => expect(rowTitles()).toEqual(['Everlong', 'Smooth']))
      expect(sent(api)).toEqual([
        'Foo Fighters - Everlong (Harmonix)',
        'Santana - Smooth (Neversoft)'
      ])
    })

    // The reason to come back from Explore is that the chart is now downloaded.
    it('looks the lines it had nothing for up again on the way back', async () => {
      setlists.set([list('a', 'Friday night')])
      const held = [...LIBRARY]
      bridge({ catalogQuery: searching(held) })
      const onFindChart = vi.fn()
      const first = render(Setlists, { onFindChart })
      await review('Rush - YYZ\nFoo Fighters - The Pretender')
      expect(statuses()).toEqual(['add', 'none'])
      await fireEvent.click(tick(pasteRows()[0]))
      await fireEvent.click(screen.getByRole('button', { name: /The Pretender on Chorus$/ }))
      first.unmount()

      held.push(chart('The Pretender', 'Foo Fighters'))
      render(Setlists, { onFindChart })
      await waitFor(() => expect(statuses()).toEqual(['off', 'add']))
      expect(pasteRows()[1].querySelector('.title')?.textContent).toBe('The Pretender')
      // The row that was left alone is as it was left.
      expect(tick(pasteRows()[0]).checked).toBe(false)
    })

    it('keeps the rows as they were when the library cannot be asked again', async () => {
      setlists.set([list('a', 'Friday night')])
      const catalogQuery = searching(LIBRARY)
      bridge({ catalogQuery })
      const first = render(Setlists)
      await review('Rush - YYZ\nFoo Fighters - The Pretender')
      first.unmount()
      catalogQuery.mockRejectedValue(new Error('The catalog is closed'))
      render(Setlists)
      await screen.findByRole('heading', { name: 'Check what each line matched' })
      await waitFor(() => expect(catalogQuery.mock.calls.length).toBeGreaterThan(3))
      expect(statuses()).toEqual(['add', 'none'])
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('comes back to the text when it was left before the lookup', async () => {
      setlists.set([list('a', 'Friday night', ['Everlong']), list('b', 'Encores', ['Painkiller'])])
      bridge()
      const first = render(Setlists)
      await fireEvent.click(await screen.findByRole('button', { name: /Encores/ }))
      await fireEvent.click(await screen.findByRole('button', { name: 'Paste a list' }))
      await fireEvent.input(box(), { target: { value: 'Rush - YYZ' } })
      first.unmount()

      render(Setlists)
      // On the setlist it was opened on, not on the first one.
      expect(await screen.findByRole('heading', { name: 'Encores' })).toBeTruthy()
      expect(box().value).toBe('Rush - YYZ')
    })

    it('keeps the text and stays closed when it was closed', async () => {
      setlists.set([list('a', 'Friday night', ['Everlong'])])
      bridge()
      const first = render(Setlists)
      await fireEvent.click(await screen.findByRole('button', { name: 'Paste a list' }))
      await fireEvent.input(box(), { target: { value: 'Rush - YYZ' } })
      await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      first.unmount()

      render(Setlists)
      await waitFor(() => expect(rowTitles()).toEqual(['Everlong']))
      expect(screen.queryByRole('textbox')).toBeNull()
      await fireEvent.click(screen.getByRole('button', { name: 'Paste a list' }))
      expect(box().value).toBe('Rush - YYZ')
    })

    it('does not restore a paste onto another setlist when its own has gone', async () => {
      setlists.set([list('a', 'Friday night'), list('b', 'Encores', ['Painkiller'])])
      bridge()
      const first = render(Setlists)
      await review('Rush - YYZ')
      first.unmount()
      setlists.set([list('b', 'Encores', ['Painkiller'])])

      const second = render(Setlists)
      await waitFor(() => expect(rowTitles()).toEqual(['Painkiller']))
      expect(pasteRows()).toHaveLength(0)
      expect(screen.queryByRole('heading', { name: 'Check what each line matched' })).toBeNull()
      // Nor is it carried on underneath, to come back if a setlist is later given that id.
      second.unmount()
      expect(get(pasteDraft).openOn).toBeNull()
      expect(get(pasteDraft).rows).toEqual([])
    })

    // Half a list added without a word is worse than a result nobody was there to read.
    // Mutation: stopping the run when the view is torn down fails this.
    it('finishes an add that was under way, in order', async () => {
      setlists.set([list('a', 'Friday night')])
      const write = writing()
      const waiting: (() => void)[] = []
      const setlistsSetEntry = vi.fn(
        (ask: Ask) => new Promise((resolve) => waiting.push(() => resolve(write(ask))))
      )
      bridge({ setlistsSetEntry })
      const first = render(Setlists)
      await review('Rush - YYZ\nSantana - Smooth\nJudas Priest - Painkiller')
      await fireEvent.click(screen.getByRole('button', { name: 'Add 3 charts' }))
      await waitFor(() => expect(waiting).toHaveLength(1))
      first.unmount()
      for (let i = 0; i < 3; i++) {
        await waitFor(() => expect(waiting).toHaveLength(i + 1))
        waiting[i]()
      }
      await waitFor(() =>
        expect(get(setlists)[0].entries.map((e) => e.name)).toEqual(['YYZ', 'Smooth', 'Painkiller'])
      )
      // And it does not come back as a paste still to do.
      expect(get(pasteDraft)).toEqual(noPaste())
    })

    it('abandons a lookup that was under way and writes nothing', async () => {
      setlists.set([list('a', 'Friday night')])
      const waiting: (() => void)[] = []
      const catalogQuery = vi.fn(
        () => new Promise((resolve) => waiting.push(() => resolve([chart('YYZ', 'Rush')])))
      )
      const api = bridge({ catalogQuery })
      const first = render(Setlists)
      await fireEvent.click(await screen.findByRole('button', { name: 'Paste a list' }))
      await fireEvent.input(box(), { target: { value: 'Rush - YYZ\nSantana - Smooth' } })
      await fireEvent.click(screen.getByRole('button', { name: 'Look up in library' }))
      await waitFor(() => expect(waiting).toHaveLength(1))
      first.unmount()
      waiting[0]()
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(catalogQuery).toHaveBeenCalledTimes(1)
      expect(api.setlistsSetEntry).not.toHaveBeenCalled()
      // The text is there to look up again.
      expect(get(pasteDraft).text).toBe('Rush - YYZ\nSantana - Smooth')
      expect(get(pasteDraft).rows).toEqual([])
    })
  })

  it('reviews five hundred lines and adds the ticked ones in order', async () => {
    const charts = Array.from({ length: 500 }, (_, i) => chart(`Song${i}x`, `Artist${i}x`))
    // Every tenth line is a song the library does not hold.
    const text = charts
      .map((c, i) => `${i + 1}. ${c.artist} - ${i % 10 === 7 ? 'Missing' : c.name}  3:2${i % 10}`)
      .join('\n')
    setlists.set([list('a', 'Friday night')])
    const api = bridge({ catalogQuery: searching(charts) })
    render(Setlists)
    await fireEvent.click(await screen.findByRole('button', { name: 'Paste a list' }))
    await fireEvent.input(box(), { target: { value: text } })
    expect(screen.getByText('500 lines')).toBeTruthy()
    await fireEvent.click(screen.getByRole('button', { name: 'Look up in library' }))
    await screen.findByRole(
      'heading',
      { name: 'Check what each line matched' },
      { timeout: 20_000 }
    )
    expect(pasteRows()).toHaveLength(500)
    expect(screen.getByText('450 to add \u00b7 50 not in your library')).toBeTruthy()

    await fireEvent.click(screen.getByRole('button', { name: 'Add 450 charts' }))
    await waitFor(() => expect(get(setlists)[0].entries).toHaveLength(450), { timeout: 20_000 })
    const wanted = charts.filter((_, i) => i % 10 !== 7).map((c) => c.name)
    expect(api.setlistsSetEntry.mock.calls.map(([ask]) => ask.name)).toEqual(wanted)
    expect(get(setlists)[0].entries.map((e) => e.name)).toEqual(wanted)
    expect(screen.getByRole('status').textContent).toBe(
      'Added 450 charts to Friday night. Left out: 50 lines matched nothing in your library and stay in Paste a list.'
    )
  }, 60_000)
})
