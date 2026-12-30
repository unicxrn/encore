import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { artUrl } from '../../../../shared/art'
import { ChartRecordSchema, type ChartRecord } from '../../../../shared/schemas'
import type { ChartData } from '../api/enchor'
import { albumArtUrl, chartDownloadUrl } from '../api/enchor'
import type { ChartTarget } from '../components/Home.svelte'
import type { QueueEntry } from '../stores/preview-controller'

/**
 * The controller is mocked, and only its `playQueue`. Everything this module does happens
 * before that call: what it is handed is the whole of what this module decided, and the queue
 * itself is tested where it lives.
 */
const playQueue = vi.fn(async (entries: readonly QueueEntry[]) => entries.length > 0)
vi.mock('../stores/preview-controller', () => ({
  playQueue: (...args: unknown[]) => playQueue(...(args as [QueueEntry[]]))
}))

let chartReadFiles: ReturnType<typeof vi.fn>

beforeEach(() => {
  chartReadFiles = vi.fn(async () => [{ fileName: 'notes.chart', data: new Uint8Array([1]) }])
  ;(globalThis as Record<string, unknown>).window = { encore: { chartReadFiles } }
})

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window
  playQueue.mockClear()
})

const counts = (
  ...tracks: [instrument: string, difficulty: string][]
): { instrument: string; difficulty: string; count: number }[] =>
  tracks.map(([instrument, difficulty]) => ({ instrument, difficulty, count: 100 }))

function local(overrides: Partial<ChartRecord> = {}): ChartTarget {
  return {
    kind: 'local',
    record: ChartRecordSchema.parse({
      path: '/library/Rush - YYZ',
      chartType: 'folder',
      folderHash: 'yyz',
      modifiedTime: 0,
      name: 'YYZ',
      artist: 'Rush',
      noteCounts: counts(['guitar', 'expert'], ['guitar', 'hard'], ['drums', 'expert']),
      ...overrides
    })
  }
}

function remote(overrides: Partial<ChartData> = {}): ChartTarget {
  return {
    kind: 'remote',
    chart: {
      chartId: 1,
      songId: 1,
      md5: 'a'.repeat(32),
      albumArtMd5: 'b'.repeat(32),
      hasVideoBackground: true,
      name: 'Antivist',
      artist: 'Bring Me The Horizon',
      album: 'Sempiternal',
      genre: 'Metalcore',
      year: '2013',
      charter: 'SanicStudios',
      song_length: 196000,
      diff_guitar: 4,
      diff_bass: 3,
      diff_drums: 5,
      diff_keys: null,
      diff_vocals: null,
      notesData: {
        noteCounts: counts(['bass', 'expert'], ['bass', 'medium'], ['drums', 'hard'])
      } as ChartData['notesData'],
      ...overrides
    }
  }
}

async function load(): Promise<typeof import('./queue-entry')> {
  return import('./queue-entry')
}

describe('pickTrack: which track a queue plays, with no selects to ask', () => {
  it('lands where the chart panel lands when it first opens: Expert Guitar', async () => {
    const { pickTrack } = await load()
    expect(pickTrack(local())).toEqual({
      instrument: 'guitar',
      difficulty: 'expert',
      label: 'Expert Guitar'
    })
  })

  it('plays what was asked for on a chart that has it', async () => {
    const { pickTrack } = await load()
    expect(pickTrack(local(), { instrument: 'drums', difficulty: 'expert' })).toEqual({
      instrument: 'drums',
      difficulty: 'expert',
      label: 'Expert Drums'
    })
    expect(pickTrack(local(), { difficulty: 'hard' })).toMatchObject({
      instrument: 'guitar',
      difficulty: 'hard',
      label: 'Hard Guitar'
    })
  })

  /**
   * The reason the pick is a rule and not a requirement. A queue started from a list filtered
   * to one track meets charts that do not have it, and refusing each of those would turn a
   * filter into a list of failures.
   */
  it('falls back to the first instrument the chart lists, which is guitar when it has one', async () => {
    const { pickTrack } = await load()
    expect(pickTrack(local(), { instrument: 'keys' })).toMatchObject({ instrument: 'guitar' })
    // Guitar comes first however the chart's own counts happen to be ordered: the matrix is in
    // one fixed order, and that is the order a pick falls back through.
    const drumsFirst = local({ noteCounts: counts(['drums', 'expert'], ['guitar', 'expert']) })
    expect(pickTrack(drumsFirst, { instrument: 'keys' })).toMatchObject({ instrument: 'guitar' })
    // No guitar at all: the head of what there is.
    expect(pickTrack(remote(), { instrument: 'keys' })).toEqual({
      instrument: 'bass',
      difficulty: 'expert',
      label: 'Expert Bass'
    })
  })

  it('falls back to the hardest difficulty the instrument has', async () => {
    const { pickTrack } = await load()
    // Drums is charted at Hard only here, and Expert is the default wish.
    expect(pickTrack(remote(), { instrument: 'drums' })).toEqual({
      instrument: 'drums',
      difficulty: 'hard',
      label: 'Hard Drums'
    })
    expect(pickTrack(remote(), { instrument: 'bass', difficulty: 'easy' })).toMatchObject({
      difficulty: 'expert'
    })
  })

  it('names a six-fret track the way the panel names it', async () => {
    const { pickTrack } = await load()
    const ghl = local({ noteCounts: counts(['guitarghl', 'medium']) })
    expect(pickTrack(ghl)).toEqual({
      instrument: 'guitarghl',
      difficulty: 'medium',
      label: 'Medium Guitar (GHL)'
    })
  })

  /**
   * A chart scanned before the catalog stored note counts has no matrix. The panel offers
   * Guitar for it on the same reasoning: the track may well be there and unrecorded.
   */
  it('tries Expert Guitar, or the wish, on a chart nothing has read the notes of', async () => {
    const { pickTrack } = await load()
    const unread = local({ noteCounts: [] })
    expect(pickTrack(unread)).toEqual({
      instrument: 'guitar',
      difficulty: 'expert',
      label: 'Expert Guitar'
    })
    expect(pickTrack(unread, { instrument: 'drums', difficulty: 'hard' })).toEqual({
      instrument: 'drums',
      difficulty: 'hard',
      label: 'Hard drums'
    })
    expect(pickTrack(remote({ notesData: null }))).toMatchObject({ instrument: 'guitar' })
  })
})

describe('chartQueueEntry: a chart, as something the queue can open', () => {
  it('names a library chart at once and reads its files only when asked', async () => {
    const { chartQueueEntry } = await load()
    const target = local({ albumArtMd5: 'c'.repeat(32) })
    const entry = chartQueueEntry(target)

    expect(entry).toMatchObject({
      id: 'library:/library/Rush - YYZ',
      title: 'YYZ',
      artist: 'Rush',
      artUrl: artUrl('c'.repeat(32)),
      // Known from the catalog row, which is what lets the bar's lane wait as the right lane.
      instrument: 'guitar'
    })
    expect(chartReadFiles).not.toHaveBeenCalled()

    const request = await entry.request()
    expect(chartReadFiles).toHaveBeenCalledWith({
      path: '/library/Rush - YYZ',
      chartType: 'folder'
    })
    expect(request).toEqual({
      title: 'YYZ',
      artist: 'Rush',
      artUrl: artUrl('c'.repeat(32)),
      track: 'Expert Guitar',
      source: { kind: 'files', files: [{ fileName: 'notes.chart', data: new Uint8Array([1]) }] },
      instrument: 'guitar',
      difficulty: 'expert'
    })
  })

  it('reads the files again every time it is opened, so a repaired chart gets a fresh try', async () => {
    const { chartQueueEntry } = await load()
    const entry = chartQueueEntry(local())
    await entry.request()
    await entry.request()
    expect(chartReadFiles).toHaveBeenCalledTimes(2)
  })

  it('lets a failed read reject, which is what the queue steps over', async () => {
    const { chartQueueEntry } = await load()
    chartReadFiles.mockRejectedValueOnce(new Error('The chart folder is gone'))
    await expect(chartQueueEntry(local()).request()).rejects.toThrow('The chart folder is gone')
  })

  it('streams a Chorus chart from its download address and reads nothing off disk', async () => {
    const { chartQueueEntry } = await load()
    const entry = chartQueueEntry(remote(), { instrument: 'drums' })

    expect(entry).toMatchObject({
      id: `chorus:${'a'.repeat(32)}`,
      title: 'Antivist',
      artist: 'Bring Me The Horizon',
      artUrl: albumArtUrl('b'.repeat(32)),
      instrument: 'drums'
    })
    const request = await entry.request()
    expect(chartReadFiles).not.toHaveBeenCalled()
    expect(request.source).toEqual({ kind: 'url', url: chartDownloadUrl('a'.repeat(32), true) })
    expect(request).toMatchObject({ instrument: 'drums', difficulty: 'hard', track: 'Hard Drums' })
  })

  it('has no cover for a chart that ships none, of either kind', async () => {
    const { chartQueueEntry } = await load()
    expect(chartQueueEntry(local()).artUrl).toBeNull()
    expect(chartQueueEntry(remote({ albumArtMd5: null })).artUrl).toBeNull()
  })

  /**
   * The same names the chart panel shows for the same chart, so the bar says one thing
   * whichever of them started the preview: markup out, and a chart with no name of its own
   * under its folder's.
   */
  it('names a chart the way the chart panel names it', async () => {
    const { chartQueueEntry } = await load()
    const marked = chartQueueEntry(
      local({ name: '<b>YYZ</b>', artist: '<color=#ff0000>Rush</color>' })
    )
    expect(marked).toMatchObject({ title: 'YYZ', artist: 'Rush' })

    const unnamed = chartQueueEntry(local({ name: null, artist: null }))
    expect(unnamed.title).toBe('Rush - YYZ')
    expect(unnamed.artist).toBe('')
  })

  it('tells a library chart from the Chorus chart it was downloaded from', async () => {
    const { chartQueueEntry } = await load()
    expect(chartQueueEntry(local()).id).not.toBe(chartQueueEntry(remote()).id)
  })
})

describe('playCharts: the call a view makes', () => {
  it('queues the list in the order it was given and starts where it was told to', async () => {
    const { playCharts } = await load()
    const list = [local(), remote(), local({ path: '/library/other', name: 'Other' })]

    expect(await playCharts(list, 2)).toBe(true)

    expect(playQueue).toHaveBeenCalledTimes(1)
    const [entries, start] = playQueue.mock.calls[0] as unknown as [QueueEntry[], number]
    expect(entries.map((e) => e.title)).toEqual(['YYZ', 'Antivist', 'Other'])
    expect(start).toBe(2)
    // Building the queue read nothing: the read is the entry's, at its turn.
    expect(chartReadFiles).not.toHaveBeenCalled()
  })

  it('starts at the top when no position is given, which is Play all', async () => {
    const { playCharts } = await load()
    await playCharts([local(), remote()])
    expect((playQueue.mock.calls[0] as unknown as [QueueEntry[], number])[1]).toBe(0)
  })

  it('carries a wish to every entry', async () => {
    const { playCharts } = await load()
    await playCharts([local(), remote()], 0, { instrument: 'drums' })
    const [entries] = playQueue.mock.calls[0] as unknown as [QueueEntry[]]
    expect((await entries[0].request()).track).toBe('Expert Drums')
    expect((await entries[1].request()).track).toBe('Hard Drums')
  })

  it('hands an empty list on to be refused, rather than deciding that here', async () => {
    const { playCharts } = await load()
    expect(await playCharts([])).toBe(false)
    expect(playQueue).toHaveBeenCalledWith([], 0)
  })
})
