import { fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChartMetadataRead } from '../../../../main/metadata/edit'
import type { ChartListMove } from '../../../../shared/chart-key'
import type { ChartRecord } from '../../../../shared/schemas'
import { favourites } from '../stores/favourites'
import { setlists } from '../stores/setlists'
import MetadataEditor from './MetadataEditor.svelte'

/**
 * The metadata editor, which is the one view in Encore that writes what a user typed into a chart
 * they own and cannot get back.
 *
 * jsdom applies no CSS and computes no layout, so nothing here says anything about how the form
 * looks, where the rows sit or whether a label fits beside its box; that is the offscreen
 * measurement in scripts/measure-metadata-editor.mjs. What these pin down is the part that would
 * be a defect rather than an eyesore:
 *
 *   - the form offers the six fields and NOT the seven keys Clone Hero matches charts by,
 *   - a save carries only what the user changed,
 *   - the values on screen are the raw ones from the file, not scan-chart's reading of them,
 *   - a refusal or a failed save is shown in main's own words, with the typed values still there.
 */

const CHART: ChartRecord = {
  path: '/library/Rush - YYZ',
  chartType: 'folder',
  name: 'YYZ',
  artist: 'Rush',
  album: null,
  genre: 'Rock',
  year: null,
  charter: 'Harmonix'
} as unknown as ChartRecord

const SNG: ChartRecord = { ...CHART, path: '/library/rush.sng', chartType: 'sng' }

/** What the file says, including the two blanks that bring somebody to this view. */
const READ: ChartMetadataRead = {
  chartPath: CHART.path,
  chartType: 'folder',
  iniName: 'song.ini',
  synthetic: false,
  fields: { name: 'YYZ', artist: 'Rush', album: '', genre: 'Rock', year: '', charter: 'Harmonix' },
  gameplay: [
    { key: 'hopo_frequency', value: '3' },
    { key: 'pro_drums', value: 'True' }
  ],
  refusal: null
}

function stubEncore(over: Record<string, unknown> = {}): Record<string, ReturnType<typeof vi.fn>> {
  const api = {
    chartReadMetadata: vi.fn().mockResolvedValue(READ),
    chartWriteMetadata: vi.fn().mockResolvedValue({
      chartPath: CHART.path,
      chartType: 'folder',
      changed: ['album'],
      chartHash: 'hash',
      cloneHeroChecksum: 'checksum',
      record: { ...CHART, album: 'Moving Pictures' }
    }),
    catalogQuery: vi.fn().mockResolvedValue([CHART]),
    ...over
  }
  vi.stubGlobal('encore', api)
  return api as unknown as Record<string, ReturnType<typeof vi.fn>>
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  // Both stores are module-scoped and loaded once per launch, so a test that seeds one would
  // otherwise seed every test after it in this file.
  favourites.set([])
  setlists.set([])
})

/** The heart on this chart, as the store holds it: the readable form of its three names. */
const HEARTED = {
  name: 'YYZ',
  artist: 'Rush',
  charter: 'Harmonix',
  addedAt: '2025-01-01T00:00:00Z'
}

/** What main reports when a save renamed a chart that was in the user's favourites. */
const MOVED: ChartListMove = {
  from: { name: 'YYZ', artist: 'Rush', charter: 'Harmonix' },
  to: { name: 'YYZ', artist: 'Rush (Canada)', charter: 'Harmonix' },
  favourite: true,
  setlists: [],
  oldKeyKept: false,
  stranded: false,
  merged: false
}

/** The box for one field, by the label the form gives it. */
const box = (label: string): HTMLInputElement => screen.getByLabelText(label) as HTMLInputElement

async function openOnChart(chart: ChartRecord = CHART): Promise<void> {
  render(MetadataEditor, { chart })
  await waitFor(() => expect(box('Album')).toBeTruthy())
}

describe('MetadataEditor', () => {
  it('shows the raw values from the file, blanks included', async () => {
    stubEncore()

    await openOnChart()

    expect(box('Title').value).toBe('YYZ')
    expect(box('Artist').value).toBe('Rush')
    // Empty, not "Unknown Album". The catalog row stores scan-chart's reading, where an unset
    // album is that string, and a form seeded from the row would offer to write those words into
    // the user's song.ini.
    expect(box('Album').value).toBe('')
    expect(box('Year').value).toBe('')
  })

  it('offers a box for the six fields and for nothing else', async () => {
    stubEncore()

    await openOnChart()

    const editable = screen
      .getAllByRole('textbox')
      .map((el) => el.getAttribute('id'))
      .filter((id) => id?.startsWith('metaedit-'))
    expect(editable).toEqual([
      'metaedit-name',
      'metaedit-artist',
      'metaedit-album',
      'metaedit-genre',
      'metaedit-year',
      'metaedit-charter'
    ])
  })

  it('shows the gameplay keys it will not edit, with the reason, and no control', async () => {
    stubEncore()

    await openOnChart()

    // The keys are on screen: a form that silently lacked them would leave a user looking for the
    // setting that turns them on.
    expect(screen.getByText('pro_drums')).toBeTruthy()
    expect(screen.getByText('hopo_frequency')).toBeTruthy()
    expect(screen.getByText(/matches charts between players/)).toBeTruthy()
    // And they are text, not boxes. This is the assertion that would fail if someone ever added
    // the seven to METADATA_FIELDS.
    expect(screen.queryByLabelText('pro_drums')).toBeNull()
    expect(screen.queryByLabelText('hopo_frequency')).toBeNull()
  })

  it('says so when the chart leaves all seven at their defaults', async () => {
    stubEncore({ chartReadMetadata: vi.fn().mockResolvedValue({ ...READ, gameplay: [] }) })

    await openOnChart()

    expect(screen.getByText(/leaves all seven at their defaults/)).toBeTruthy()
  })

  it('cannot be saved until something is typed', async () => {
    stubEncore()

    await openOnChart()

    const save = screen.getByRole('button', { name: 'Save to the chart' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    await fireEvent.input(box('Album'), { target: { value: 'Moving Pictures' } })
    expect(save.disabled).toBe(false)
  })

  it('sends only the fields that changed', async () => {
    const api = stubEncore()

    await openOnChart()
    await fireEvent.input(box('Album'), { target: { value: 'Moving Pictures' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Save to the chart' }))

    // Not all six. A key absent from this payload is a line the ini editor never looks at, which
    // is what keeps a save from rewriting five lines the user did not touch.
    await waitFor(() =>
      expect(api.chartWriteMetadata).toHaveBeenCalledWith({
        path: CHART.path,
        chartType: 'folder',
        fields: { album: 'Moving Pictures' }
      })
    )
  })

  it('sends an empty string for a field cleared on purpose', async () => {
    const api = stubEncore()

    await openOnChart()
    await fireEvent.input(box('Genre'), { target: { value: '' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Save to the chart' }))

    await waitFor(() =>
      expect(api.chartWriteMetadata).toHaveBeenCalledWith(
        expect.objectContaining({ fields: { genre: '' } })
      )
    )
  })

  it('shows the value it is about to replace, for as long as it is unsaved', async () => {
    stubEncore()

    await openOnChart()
    expect(screen.queryByText(/^Was/)).toBeNull()
    await fireEvent.input(box('Artist'), { target: { value: 'RUSH' } })

    // The editor's undo. There is no backup store behind a metadata edit, because the value being
    // replaced is one the user is looking at rather than one Encore chose for them.
    const was = screen.getByText(/^Was/)
    expect(was.textContent).toContain('Rush')
  })

  it('reverts to what the file says', async () => {
    stubEncore()

    await openOnChart()
    await fireEvent.input(box('Artist'), { target: { value: 'RUSH' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Revert' }))

    expect(box('Artist').value).toBe('Rush')
    expect(
      (screen.getByRole('button', { name: 'Save to the chart' }) as HTMLButtonElement).disabled
    ).toBe(true)
  })

  it('refuses a year the catalog could not store, before anything is written', async () => {
    const api = stubEncore()

    await openOnChart()
    await fireEvent.input(box('Year'), { target: { value: 'late nineties' } })

    expect(screen.getByRole('alert').textContent).toMatch(/four digits/)
    expect(
      (screen.getByRole('button', { name: 'Save to the chart' }) as HTMLButtonElement).disabled
    ).toBe(true)
    expect(api.chartWriteMetadata).not.toHaveBeenCalled()
  })

  it('names what it saved and hands the fresh row back', async () => {
    const saved: ChartRecord[] = []
    stubEncore()

    render(MetadataEditor, { chart: CHART, onSaved: (record: ChartRecord) => saved.push(record) })
    await waitFor(() => expect(box('Album')).toBeTruthy())
    await fireEvent.input(box('Album'), { target: { value: 'Moving Pictures' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Save to the chart' }))

    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/^Saved\. Album is/))
    expect(saved).toHaveLength(1)
    expect(saved[0].album).toBe('Moving Pictures')
  })

  it('names two saved fields as a pair, not as a list with a comma in it', async () => {
    stubEncore({
      chartWriteMetadata: vi.fn().mockResolvedValue({
        chartPath: CHART.path,
        chartType: 'folder',
        changed: ['album', 'year'],
        chartHash: 'hash',
        cloneHeroChecksum: 'checksum',
        record: null
      })
    })

    await openOnChart()
    await fireEvent.input(box('Album'), { target: { value: 'Moving Pictures' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Save to the chart' }))

    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toMatch(/^Saved\. Album and Year are now/)
    )
  })

  it('re-reads the chart after a save, so a second save diffs against the file', async () => {
    const api = stubEncore()

    await openOnChart()
    await fireEvent.input(box('Album'), { target: { value: 'Moving Pictures' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Save to the chart' }))

    // Twice: once on mount, once after the write. Assuming the written value instead would let a
    // second save send a field the first one had already put on disk.
    await waitFor(() => expect(api.chartReadMetadata).toHaveBeenCalledTimes(2))
  })

  it("shows main's message when a save is refused, and keeps what was typed", async () => {
    stubEncore({
      chartWriteMetadata: vi
        .fn()
        .mockRejectedValue(
          new Error(
            '/library/Rush - YYZ is not there any more, so Encore has not changed anything.'
          )
        )
    })

    await openOnChart()
    await fireEvent.input(box('Album'), { target: { value: 'Moving Pictures' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Save to the chart' }))

    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/not there any more/))
    // Still in the box. A failed save that also cleared the form would cost the user the typing
    // as well as the edit.
    expect(box('Album').value).toBe('Moving Pictures')
  })

  /**
   * The three fields this form writes are the three a favourite and a setlist entry are keyed by,
   * so a save can rename the thing those rows name. Main carries them across; these are the two
   * places the user is told, which is what stops the two features undoing each other quietly.
   */
  describe('a save that renames the chart', () => {
    it('warns before the press, naming the lists the chart is on', async () => {
      stubEncore()
      favourites.set([HEARTED])
      setlists.set([
        { id: 'l1', name: 'Friday night', createdAt: '2025-01-01T00:00:00Z', entries: [HEARTED] }
      ])

      await openOnChart()
      expect(screen.queryByText(/carries this one over/)).toBeNull()
      await fireEvent.input(box('Artist'), { target: { value: 'Rush (Canada)' } })

      expect(screen.getByText(/carries this one over/).textContent).toContain(
        'your favourites and the setlist "Friday night"'
      )
    })

    it('says nothing before a save that leaves the three fields alone', async () => {
      stubEncore()
      favourites.set([HEARTED])

      await openOnChart()
      await fireEvent.input(box('Album'), { target: { value: 'Moving Pictures' } })

      expect(screen.queryByText(/carries this one over/)).toBeNull()
    })

    it('says nothing when the only change is one of case, which no comparison here sees', async () => {
      stubEncore()
      favourites.set([HEARTED])

      await openOnChart()
      await fireEvent.input(box('Artist'), { target: { value: 'RUSH' } })

      expect(screen.queryByText(/carries this one over/)).toBeNull()
    })

    it('reports what moved, and re-reads the two stores main has just written', async () => {
      const api = stubEncore({
        chartWriteMetadata: vi.fn().mockResolvedValue({
          chartPath: CHART.path,
          chartType: 'folder',
          changed: ['artist'],
          chartHash: 'hash',
          cloneHeroChecksum: 'checksum',
          record: { ...CHART, artist: 'Rush (Canada)' },
          listMove: MOVED
        }),
        favouritesList: vi.fn().mockResolvedValue([]),
        setlistsList: vi.fn().mockResolvedValue([])
      })

      await openOnChart()
      await fireEvent.input(box('Artist'), { target: { value: 'Rush (Canada)' } })
      await fireEvent.click(screen.getByRole('button', { name: 'Save to the chart' }))

      await waitFor(() =>
        expect(screen.getByText(/Encore moved this chart/).textContent).toContain('your favourites')
      )
      // Without these the heart on the rail would keep drawing the old title as the favourited
      // one until the next launch: main moved rows neither store was told about.
      expect(api.favouritesList).toHaveBeenCalledTimes(1)
      expect(api.setlistsList).toHaveBeenCalledTimes(1)
    })

    it('leaves the stores alone when the save moved nothing', async () => {
      const api = stubEncore({
        favouritesList: vi.fn().mockResolvedValue([]),
        setlistsList: vi.fn().mockResolvedValue([])
      })

      await openOnChart()
      await fireEvent.input(box('Album'), { target: { value: 'Moving Pictures' } })
      await fireEvent.click(screen.getByRole('button', { name: 'Save to the chart' }))

      await waitFor(() => expect(screen.getByText(/^Saved\./)).toBeTruthy())
      expect(screen.queryByText(/Encore moved this chart/)).toBeNull()
      // Two IPC calls per album correction would be noise on the commonest save this view makes.
      expect(api.favouritesList).not.toHaveBeenCalled()
      expect(api.setlistsList).not.toHaveBeenCalled()
    })
  })

  it('replaces the form with the reason when a chart cannot be edited at all', async () => {
    stubEncore({
      chartReadMetadata: vi.fn().mockResolvedValue({
        ...READ,
        chartPath: SNG.path,
        chartType: 'sng',
        synthetic: false,
        refusal: '/library/rush.sng packs its own song.ini as well as header metadata.'
      })
    })

    render(MetadataEditor, { chart: SNG })

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toMatch(/packs its own song\.ini/)
    )
    // No boxes at all, rather than boxes whose Save would fail.
    expect(screen.queryByLabelText('Album')).toBeNull()
  })

  it('says a .sng save rebuilds the archive rather than writing a file', async () => {
    stubEncore({
      chartReadMetadata: vi
        .fn()
        .mockResolvedValue({ ...READ, chartPath: SNG.path, chartType: 'sng', synthetic: true })
    })

    render(MetadataEditor, { chart: SNG })

    await waitFor(() => expect(screen.getByText(/rebuilds the archive/)).toBeTruthy())
  })

  it('opens on a finder when nothing handed it a chart', async () => {
    const api = stubEncore()
    vi.useFakeTimers()

    render(MetadataEditor)
    expect(screen.getByLabelText('Find a chart')).toBeTruthy()
    // No chart, so nothing was read.
    expect(api.chartReadMetadata).not.toHaveBeenCalled()

    await fireEvent.input(screen.getByLabelText('Find a chart'), { target: { value: 'yyz' } })
    await vi.advanceTimersByTimeAsync(250)
    vi.useRealTimers()

    await waitFor(() => expect(screen.getByText('YYZ')).toBeTruthy())
    expect(api.catalogQuery).toHaveBeenCalledWith({ search: 'yyz', limit: 25 })
  })

  /**
   * The finder's own states. Each one is a line or a row a user reads to decide what to do next,
   * and each replaced a different arrangement when the page was rebuilt, which is why they are
   * pinned one by one and not by a snapshot.
   */
  describe('the finder', () => {
    /** Types into the finder and lets its debounce run, so the next line can read the answer. */
    async function search(term: string): Promise<void> {
      vi.useFakeTimers()
      render(MetadataEditor)
      await fireEvent.input(screen.getByLabelText('Find a chart'), { target: { value: term } })
      await vi.advanceTimersByTimeAsync(250)
      vi.useRealTimers()
    }

    it('says what to do before anything is typed, and lists nothing', () => {
      stubEncore()

      render(MetadataEditor)

      expect(screen.getByText(/Search for the one to correct/)).toBeTruthy()
      expect(screen.queryByRole('list', { name: 'Matching charts' })).toBeNull()
    })

    it('draws a match as a row with its cover, its details and its chart shape', async () => {
      stubEncore({
        catalogQuery: vi
          .fn()
          .mockResolvedValue([
            { ...CHART, album: 'Moving Pictures', year: 1981, albumArtMd5: 'abc' }
          ])
      })

      await search('yyz')
      await waitFor(() => expect(screen.getByText('YYZ')).toBeTruthy())

      const row = screen.getByText('YYZ').closest('button') as HTMLButtonElement
      expect(row.querySelector('img.thumb')?.getAttribute('src')).toBe('encore-art://abc')
      expect(row.textContent).toContain('Rush · Moving Pictures · 1981 · Rock')
      expect(row.textContent).toContain('Harmonix')
      expect(row.textContent).toContain('Folder')
      expect(screen.getByText('1 match')).toBeTruthy()
    })

    it('draws a placeholder for a chart with no cover, and again for a cover that fails', async () => {
      stubEncore({
        catalogQuery: vi
          .fn()
          .mockResolvedValue([CHART, { ...SNG, name: 'Limelight', albumArtMd5: 'gone' }])
      })

      await search('rush')
      await waitFor(() => expect(screen.getByText('Limelight')).toBeTruthy())

      const bare = screen.getByText('YYZ').closest('button') as HTMLButtonElement
      expect(bare.querySelector('img')).toBeNull()
      expect(bare.querySelector('.thumb.placeholder')).toBeTruthy()

      // The engine's broken-image mark is what this replaces: a cover the catalog has a hash for
      // and the art cache no longer holds.
      const broken = screen.getByText('Limelight').closest('button') as HTMLButtonElement
      await fireEvent.error(broken.querySelector('img') as HTMLImageElement)
      expect(broken.querySelector('img')).toBeNull()
      expect(broken.querySelector('.thumb.placeholder')).toBeTruthy()
      expect(broken.textContent).toContain('.sng')
    })

    it('calls a full page the first 25 and not 25, because there may be a 26th', async () => {
      stubEncore({
        catalogQuery: vi.fn().mockResolvedValue(
          Array.from({ length: 25 }, (_, i) => ({
            ...CHART,
            path: `/library/${i}`,
            name: `Song ${i}`
          }))
        )
      })

      await search('song')

      await waitFor(() => expect(screen.getByText('First 25 matches')).toBeTruthy())
    })

    it('says so when nothing matches, and why a new chart might be missing', async () => {
      stubEncore({ catalogQuery: vi.fn().mockResolvedValue([]) })

      await search('nothing')

      await waitFor(() =>
        expect(screen.getByText(/No chart in your library matches/).textContent).toMatch(
          /since the last scan/
        )
      )
    })

    it("shows main's message when the search itself fails", async () => {
      stubEncore({ catalogQuery: vi.fn().mockRejectedValue(new Error('The catalog is locked.')) })

      await search('yyz')

      await waitFor(() =>
        expect(screen.getByRole('alert').textContent).toBe('The catalog is locked.')
      )
    })

    it('goes back to the finder from a chart, and reads nothing on the way', async () => {
      const api = stubEncore()

      await openOnChart()
      await fireEvent.click(screen.getByRole('button', { name: 'Choose another chart' }))

      expect(screen.getByLabelText('Find a chart')).toBeTruthy()
      expect(screen.queryByLabelText('Album')).toBeNull()
      // No bar either: Save with no chart behind it would be a button that cannot do anything.
      expect(screen.queryByRole('button', { name: 'Save to the chart' })).toBeNull()
      expect(api.chartReadMetadata).toHaveBeenCalledTimes(1)
    })
  })

  /**
   * The sheet: the chart's identity beside its fields, and the bar that says what Save will do.
   * jsdom cannot say where any of it sits; that is scripts/measure-metadata-editor.mjs.
   */
  describe('the sheet', () => {
    it('names the chart beside the form, from the file and not from the catalog row', async () => {
      stubEncore({
        chartReadMetadata: vi
          .fn()
          .mockResolvedValue({ ...READ, fields: { ...READ.fields, name: 'YYZ (Live)' } })
      })

      await openOnChart({ ...CHART, albumArtMd5: 'abc' } as ChartRecord)

      const identity = screen.getByRole('complementary', { name: 'Chart' })
      expect(identity.textContent).toContain('YYZ (Live)')
      expect(identity.textContent).toContain('Rush')
      expect(identity.textContent).toContain(CHART.path)
      expect(identity.querySelector('img.cover')?.getAttribute('src')).toBe('encore-art://abc')
    })

    it('draws no cover box for a chart that has none', async () => {
      stubEncore()

      await openOnChart()

      expect(
        screen.getByRole('complementary', { name: 'Chart' }).querySelector('.cover')
      ).toBeNull()
    })

    it('says beside Save that nothing has changed, and which file a save writes', async () => {
      stubEncore()

      await openOnChart()

      expect(screen.getByText('No changes. A save writes song.ini.')).toBeTruthy()
    })

    it('names exactly the fields a save will write, as they are typed', async () => {
      stubEncore()

      await openOnChart()
      await fireEvent.input(box('Album'), { target: { value: 'Moving Pictures' } })
      expect(screen.getByText('Changes Album in song.ini.')).toBeTruthy()

      await fireEvent.input(box('Year'), { target: { value: '1981' } })
      expect(screen.getByText('Changes Album and Year in song.ini.')).toBeTruthy()

      await fireEvent.input(box('Artist'), { target: { value: 'RUSH' } })
      expect(screen.getByText('Changes Artist, Album and Year in song.ini.')).toBeTruthy()

      // Typed back to what the file says, so it is no longer something a save would write.
      await fireEvent.input(box('Album'), { target: { value: '' } })
      expect(screen.getByText('Changes Artist and Year in song.ini.')).toBeTruthy()
    })

    it('says a .sng save writes the header and rebuilds the archive, with the fields named', async () => {
      stubEncore({
        chartReadMetadata: vi
          .fn()
          .mockResolvedValue({ ...READ, chartPath: SNG.path, chartType: 'sng', synthetic: true })
      })

      render(MetadataEditor, { chart: SNG })
      await waitFor(() => expect(box('Album')).toBeTruthy())
      await fireEvent.input(box('Album'), { target: { value: 'Moving Pictures' } })

      expect(
        screen.getByText('Changes Album in the header, and rebuilds the archive around it.')
      ).toBeTruthy()
    })

    it('marks the box holding an unsaved value, and only that one', async () => {
      stubEncore()

      await openOnChart()
      await fireEvent.input(box('Artist'), { target: { value: 'RUSH' } })

      expect(box('Artist').closest('.field')?.classList.contains('changed')).toBe(true)
      expect(box('Title').closest('.field')?.classList.contains('changed')).toBe(false)
    })

    it('says a blank is what a filled-in field replaced', async () => {
      stubEncore()

      await openOnChart()
      await fireEvent.input(box('Album'), { target: { value: 'Moving Pictures' } })

      expect(screen.getByText('Was empty')).toBeTruthy()
    })

    it('puts the year refusal under the year box, where the mistake is', async () => {
      stubEncore()

      await openOnChart()
      await fireEvent.input(box('Year'), { target: { value: 'late nineties' } })

      expect(box('Year').closest('.field')?.contains(screen.getByRole('alert'))).toBe(true)
    })

    it('keeps a failed save beside the button that made it, in place of the summary', async () => {
      stubEncore({ chartWriteMetadata: vi.fn().mockRejectedValue(new Error('The write failed.')) })

      await openOnChart()
      await fireEvent.input(box('Album'), { target: { value: 'Moving Pictures' } })
      await fireEvent.click(screen.getByRole('button', { name: 'Save to the chart' }))

      const alert = await screen.findByRole('alert')
      expect(alert.closest('footer')).toBeTruthy()
      expect(screen.queryByText(/^Changes Album/)).toBeNull()
      // Still pressable: the typed value is still there and the refusal may be one that passes.
      expect(
        (screen.getByRole('button', { name: 'Save to the chart' }) as HTMLButtonElement).disabled
      ).toBe(false)
    })

    it('offers no Save for a chart that cannot be edited at all', async () => {
      stubEncore({
        chartReadMetadata: vi.fn().mockResolvedValue({ ...READ, refusal: 'Not this one.' })
      })

      render(MetadataEditor, { chart: CHART })

      await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Not this one.'))
      expect(screen.queryByRole('button', { name: 'Save to the chart' })).toBeNull()
    })

    it('says nothing about the gameplay keys of a chart it could not read', async () => {
      // The gameplay card used to be drawn for any chosen chart, read or not, so a failed read
      // put "leaves all seven at their defaults" under the error: a statement about a file
      // nobody had opened.
      stubEncore({
        chartReadMetadata: vi.fn().mockRejectedValue(new Error('The chart has moved.'))
      })

      render(MetadataEditor, { chart: CHART })

      await waitFor(() =>
        expect(screen.getByRole('alert').textContent).toBe('The chart has moved.')
      )
      expect(screen.queryByText(/leaves all seven at their defaults/)).toBeNull()
      expect(screen.queryByText(/matches charts between players/)).toBeNull()
    })
  })

  it('loads the chart the finder picked', async () => {
    const api = stubEncore()
    vi.useFakeTimers()
    render(MetadataEditor)
    await fireEvent.input(screen.getByLabelText('Find a chart'), { target: { value: 'yyz' } })
    await vi.advanceTimersByTimeAsync(250)
    vi.useRealTimers()
    await waitFor(() => expect(screen.getByText('YYZ')).toBeTruthy())

    await fireEvent.click(screen.getByText('YYZ'))

    await waitFor(() => expect(box('Album')).toBeTruthy())
    expect(api.chartReadMetadata).toHaveBeenCalledWith({
      path: CHART.path,
      chartType: 'folder'
    })
  })
})
