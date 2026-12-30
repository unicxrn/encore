import { get, writable } from 'svelte/store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChartData } from '../api/enchor'
import { charterUploads, loadCharterUploads, resetCharterUploads } from './charter-uploads'

const upload = (chartId: number, fields: Partial<ChartData> = {}): ChartData =>
  ({
    chartId,
    songId: chartId,
    md5: String(chartId).padStart(32, 'a'),
    albumArtMd5: null,
    hasVideoBackground: false,
    name: `Chart ${chartId}`,
    artist: 'Ember Atlas',
    charter: 'Ashgrove',
    modifiedTime: new Date(Date.UTC(2026, 11, chartId)).toISOString(),
    ...fields
  }) as ChartData

const answerWith = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify({ found: 1, out_of: 1, page: 1, search_time_ms: 1, data }), {
    status
  })

/** A fetch that answers each call with the next entry and records what it was asked. */
function chorus(...replies: (() => Response | Promise<Response>)[]): ReturnType<typeof vi.fn> {
  let call = 0
  return vi.fn(() => Promise.resolve(replies[Math.min(call++, replies.length - 1)]()))
}

/** The bridge's one call here. `owned` names the charts the library already holds. */
function stubOwnership(
  reply: (charts: { name: string }[]) => unknown = (charts) => charts.map(() => false)
): ReturnType<typeof vi.fn> {
  const existsByMeta = vi.fn((charts: { name: string }[]) => Promise.resolve(reply(charts)))
  ;(globalThis as Record<string, unknown>).window = { encore: { existsByMeta } }
  return existsByMeta
}

const bodyOf = (fetchFn: ReturnType<typeof vi.fn>, call = 0): Record<string, unknown> =>
  JSON.parse((fetchFn.mock.calls[call][1] as { body: string }).body) as Record<string, unknown>

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window
  resetCharterUploads()
})

describe('asking Chorus Encore about the charters a library holds', () => {
  it('has asked nothing and holds nothing before it is called', () => {
    expect(get(charterUploads)).toEqual({
      status: 'idle',
      charts: [],
      charters: [],
      error: null,
      ownershipChecked: true
    })
  })

  it('sends one request, about the first charter, exact and newest first', async () => {
    stubOwnership()
    const fetchFn = chorus(() => answerWith([upload(1), upload(2)]))
    await loadCharterUploads(['Ashgrove', 'Quillfeather'], fetchFn as never)

    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(String(fetchFn.mock.calls[0][0])).toMatch(/\/search\/advanced$/)
    const body = bodyOf(fetchFn)
    expect(body.charter).toEqual({ value: 'Ashgrove', exact: true, exclude: false })
    expect(body.sort).toEqual({ type: 'modifiedTime', direction: 'desc' })
    expect(get(charterUploads)).toMatchObject({ status: 'ready', charters: ['Ashgrove'] })
  })

  it('lists the newest upload first whatever order Chorus answered in', async () => {
    stubOwnership()
    await loadCharterUploads(
      ['Ashgrove'],
      chorus(() => answerWith([upload(1), upload(9), upload(4)])) as never
    )
    expect(get(charterUploads).charts.map((c) => c.chartId)).toEqual([9, 4, 1])
  })

  it('sends nothing at all for a library that names no charter', async () => {
    const fetchFn = chorus(() => answerWith([]))
    await loadCharterUploads([], fetchFn as never)
    await loadCharterUploads(['', '   '], fetchFn as never)

    expect(fetchFn).not.toHaveBeenCalled()
    expect(get(charterUploads).status).toBe('idle')
  })

  it('asks about the next charter down on the next visit, and never twice about one', async () => {
    stubOwnership()
    const fetchFn = chorus(
      () => answerWith([upload(1)]),
      () => answerWith([upload(2, { charter: 'Quillfeather' })])
    )
    const charters = ['Ashgrove', 'Quillfeather']
    await loadCharterUploads(charters, fetchFn as never)
    await loadCharterUploads(charters, fetchFn as never)
    expect(fetchFn).toHaveBeenCalledTimes(2)
    expect((bodyOf(fetchFn, 1).charter as { value: string }).value).toBe('Quillfeather')
    expect(get(charterUploads).charters).toEqual(charters)
    expect(get(charterUploads).charts.map((c) => c.chartId)).toEqual([2, 1])

    // Every charter has answered: a third visit costs Chorus nothing.
    await loadCharterUploads(charters, fetchFn as never)
    await loadCharterUploads(['ASHGROVE ', 'quillfeather'], fetchFn as never)
    expect(fetchFn).toHaveBeenCalledTimes(2)
  })

  it('joins a request that is already out and does not send a second', async () => {
    stubOwnership()
    let release: (r: Response) => void = () => {}
    const fetchFn = vi.fn(() => new Promise<Response>((resolve) => (release = resolve)))
    const first = loadCharterUploads(['Ashgrove', 'Quillfeather'], fetchFn as never)
    const second = loadCharterUploads(['Ashgrove', 'Quillfeather'], fetchFn as never)
    expect(get(charterUploads).status).toBe('loading')

    release(answerWith([upload(1)]))
    await Promise.all([first, second])
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('shows one chart once when two charters both answer with it', async () => {
    stubOwnership()
    const fetchFn = chorus(
      () => answerWith([upload(1)]),
      () => answerWith([upload(1), upload(2)])
    )
    await loadCharterUploads(['A', 'B'], fetchFn as never)
    await loadCharterUploads(['A', 'B'], fetchFn as never)
    expect(get(charterUploads).charts.map((c) => c.chartId)).toEqual([2, 1])
  })
})

/**
 * The budget is one request per visit. The search client retries a failed request three more
 * times, so "one" is only true if a failure stops it, and these count the calls to prove it.
 */
describe('a Chorus that does not answer', () => {
  it('is asked exactly once when it answers 503', async () => {
    stubOwnership()
    const fetchFn = chorus(() => new Response('down', { status: 503 }))
    await loadCharterUploads(['Ashgrove'], fetchFn as never)

    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(get(charterUploads)).toMatchObject({
      status: 'failed',
      error: 'Search failed: 503',
      charts: []
    })
  })

  it('is asked exactly once when the network is down', async () => {
    stubOwnership()
    const fetchFn = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')))
    await loadCharterUploads(['Ashgrove'], fetchFn as never)

    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(get(charterUploads)).toMatchObject({ status: 'failed', error: 'Failed to fetch' })
  })

  it('is asked exactly once when it says the rate limit is spent, and passes its sentence on', async () => {
    stubOwnership()
    const fetchFn = chorus(() => new Response('', { status: 429 }))
    await loadCharterUploads(['Ashgrove'], fetchFn as never)

    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(get(charterUploads).error).toMatch(/Too many searches/)
  })

  it('asks about the same charter again on the next visit, since it never answered', async () => {
    stubOwnership()
    const fetchFn = chorus(
      () => new Response('down', { status: 503 }),
      () => answerWith([upload(1)])
    )
    await loadCharterUploads(['Ashgrove', 'Quillfeather'], fetchFn as never)
    await loadCharterUploads(['Ashgrove', 'Quillfeather'], fetchFn as never)

    expect((bodyOf(fetchFn, 1).charter as { value: string }).value).toBe('Ashgrove')
    expect(get(charterUploads)).toMatchObject({ status: 'ready', error: null })
  })

  it('keeps what earlier visits found when a later request fails', async () => {
    stubOwnership()
    const fetchFn = chorus(
      () => answerWith([upload(1)]),
      () => new Response('down', { status: 500 })
    )
    await loadCharterUploads(['Ashgrove', 'Quillfeather'], fetchFn as never)
    await loadCharterUploads(['Ashgrove', 'Quillfeather'], fetchFn as never)

    expect(get(charterUploads)).toMatchObject({ status: 'failed', charters: ['Ashgrove'] })
    expect(get(charterUploads).charts.map((c) => c.chartId)).toEqual([1])
  })
})

describe('charts the library already holds', () => {
  it('are left out, by the one ownership test the app has', async () => {
    const existsByMeta = stubOwnership((charts) => charts.map((c) => c.name === 'Chart 2'))
    await loadCharterUploads(
      ['Ashgrove'],
      chorus(() => answerWith([upload(1), upload(2), upload(3)])) as never
    )

    expect(existsByMeta).toHaveBeenCalledWith([
      { name: 'Chart 1', artist: 'Ember Atlas', charter: 'Ashgrove' },
      { name: 'Chart 2', artist: 'Ember Atlas', charter: 'Ashgrove' },
      { name: 'Chart 3', artist: 'Ember Atlas', charter: 'Ashgrove' }
    ])
    expect(get(charterUploads).charts.map((c) => c.chartId)).toEqual([3, 1])
    expect(get(charterUploads).ownershipChecked).toBe(true)
  })

  it('are checked again on a later visit, so a chart downloaded since drops out', async () => {
    let owned: string[] = []
    stubOwnership((charts) => charts.map((c) => owned.includes(c.name)))
    const fetchFn = chorus(() => answerWith([upload(1), upload(2)]))
    await loadCharterUploads(['Ashgrove'], fetchFn as never)
    expect(get(charterUploads).charts).toHaveLength(2)

    owned = ['Chart 1']
    await loadCharterUploads(['Ashgrove'], fetchFn as never)
    expect(get(charterUploads).charts.map((c) => c.chartId)).toEqual([2])
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('are shown anyway, flagged, when the ownership check fails or answers with nonsense', async () => {
    for (const reply of [
      (): unknown => {
        throw new Error('no such channel')
      },
      (): unknown => [true],
      (): unknown => 'yes'
    ]) {
      resetCharterUploads()
      stubOwnership(reply as never)
      await loadCharterUploads(
        ['Ashgrove'],
        chorus(() => answerWith([upload(1), upload(2)])) as never
      )
      expect(get(charterUploads)).toMatchObject({ status: 'ready', ownershipChecked: false })
      expect(get(charterUploads).charts).toHaveLength(2)
    }
  })

  it('does not ask the library about an empty answer', async () => {
    const existsByMeta = stubOwnership()
    await loadCharterUploads(['Ashgrove'], chorus(() => answerWith([])) as never)
    expect(existsByMeta).not.toHaveBeenCalled()
    expect(get(charterUploads)).toMatchObject({
      status: 'ready',
      charts: [],
      charters: ['Ashgrove']
    })
  })
})

describe('an answer from Chorus that is not a list of charts', () => {
  const canarySings = (): void => {
    const canary = writable(0)
    let heard = 0
    const stopCanary = canary.subscribe((v) => (heard = v))
    canary.set(7)
    stopCanary()
    expect(heard).toBe(7)
  }

  it('is a failed request when there is no list in it', async () => {
    stubOwnership()
    for (const data of [undefined, null, 'charts', { 0: upload(1) }]) {
      resetCharterUploads()
      await loadCharterUploads(['Ashgrove'], chorus(() => answerWith(data)) as never)
      expect(get(charterUploads)).toMatchObject({
        status: 'failed',
        error: 'Charter uploads: invalid answer',
        charts: []
      })
      canarySings()
    }
  })

  it('is a failed request when the body is not JSON', async () => {
    stubOwnership()
    await loadCharterUploads(
      ['Ashgrove'],
      chorus(() => new Response('<html>', { status: 200 })) as never
    )
    expect(get(charterUploads)).toMatchObject({ status: 'failed', charts: [] })
    canarySings()
  })

  it('drops the rows that cannot be drawn and keeps the ones that can', async () => {
    const existsByMeta = stubOwnership()
    await loadCharterUploads(
      ['Ashgrove'],
      chorus(() =>
        answerWith([
          null,
          'chart',
          { ...upload(1), name: null },
          { ...upload(2), md5: undefined },
          { ...upload(3), chartId: '3' },
          { ...upload(4), artist: 5 },
          { ...upload(5), charter: null },
          upload(6)
        ])
      ) as never
    )

    expect(get(charterUploads).charts.map((c) => c.chartId)).toEqual([6])
    expect(existsByMeta.mock.calls[0][0]).toHaveLength(1)
    canarySings()
  })

  it('sorts a chart with no date, or one that is not a date, after the ones that have one', async () => {
    stubOwnership()
    await loadCharterUploads(
      ['Ashgrove'],
      chorus(() =>
        answerWith([
          upload(1, { modifiedTime: undefined }),
          upload(2, { modifiedTime: 'soon' as never }),
          upload(3)
        ])
      ) as never
    )
    expect(get(charterUploads).charts[0].chartId).toBe(3)
  })
})
