import { describe, expect, it, vi } from 'vitest'
import { RateLimitedError, searchAdvancedPage, searchCharts } from './client'

const ok = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  })

const row = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  chartId: 1,
  name: 'Song',
  artist: 'Band',
  charter: 'Charter',
  chartHash: 'HASH',
  md5: 'a'.repeat(32),
  modifiedTime: '2026-05-16T18:34:48.885Z',
  hasVideoBackground: false,
  notesData: { tempoMapHash: 'TEMPO', noteCounts: [{ count: 10 }, { count: 5 }] },
  ...over
})

describe('searchCharts', () => {
  it('maps a row, summing note counts across tracks', async () => {
    const fetchFn = vi.fn(async () => ok({ found: 1, data: [row()] }))
    const [chart] = await searchCharts('Band Song', fetchFn as unknown as typeof fetch)
    expect(chart).toMatchObject({
      chartId: 1,
      charter: 'Charter',
      chartHash: 'HASH',
      tempoMapHash: 'TEMPO',
      noteCount: 15
    })
  })

  it('posts the query with the 100-row page size', async () => {
    const fetchFn = vi.fn(async () => ok({ found: 1, data: [row()] }))
    await searchCharts('Band Song', fetchFn as unknown as typeof fetch)
    const init = (fetchFn.mock.calls as unknown as [string, RequestInit][])[0][1]
    const body = JSON.parse(init.body as string)
    expect(body).toMatchObject({ search: 'Band Song', per_page: 100, page: 1 })
  })

  /** notesData is null on charts the API has not finished processing; those rows carry no hash. */
  it('drops rows that cannot be compared or downloaded', async () => {
    const fetchFn = vi.fn(async () =>
      ok({ found: 3, data: [row(), row({ chartHash: null }), row({ md5: null })] })
    )
    expect(await searchCharts('q', fetchFn as unknown as typeof fetch)).toHaveLength(1)
  })

  it('tolerates a row whose notesData is null', async () => {
    const fetchFn = vi.fn(async () => ok({ found: 1, data: [row({ notesData: null })] }))
    const [chart] = await searchCharts('q', fetchFn as unknown as typeof fetch)
    expect(chart).toMatchObject({ noteCount: 0, tempoMapHash: null })
  })

  it('pages until it has as many rows as the response claims exist', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(ok({ found: 2, data: [row({ chartId: 1 })] }))
      .mockResolvedValueOnce(ok({ found: 2, data: [row({ chartId: 2 })] }))
    const charts = await searchCharts('q', fetchFn as unknown as typeof fetch)
    expect(charts.map((c) => c.chartId)).toEqual([1, 2])
  })

  it('stops at maxPages rather than walking a huge artist forever', async () => {
    const fetchFn = vi.fn(async () => ok({ found: 999, data: [row()] }))
    await searchCharts('q', fetchFn as unknown as typeof fetch, { maxPages: 3 })
    expect(fetchFn).toHaveBeenCalledTimes(3)
  })

  it('stops when a page comes back empty even if found overstates the total', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(ok({ found: 99, data: [row()] }))
      .mockResolvedValueOnce(ok({ found: 99, data: [] }))
    await searchCharts('q', fetchFn as unknown as typeof fetch, { maxPages: 5 })
    expect(fetchFn).toHaveBeenCalledTimes(2)
  })

  it('names rate limiting specifically, because the fix is to wait', async () => {
    const fetchFn = vi.fn(async () => new Response('', { status: 429 }))
    await expect(searchCharts('q', fetchFn as unknown as typeof fetch)).rejects.toThrow(
      /rate-limiting/
    )
  })

  it('does not retry a rate-limited request', async () => {
    const fetchFn = vi.fn(async () => new Response('', { status: 429 }))
    await expect(searchCharts('q', fetchFn as unknown as typeof fetch)).rejects.toThrow()
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('surfaces other failures with their status', async () => {
    const fetchFn = vi.fn(async () => new Response('', { status: 500 }))
    await expect(searchCharts('q', fetchFn as unknown as typeof fetch)).rejects.toThrow(
      /Update check failed: 500/
    )
  })
})

/**
 * The page reader the library-wide check is built on. The body shapes pinned here are the ones
 * that were sent to the live service on 2026-12-29 and answered: a text filter needs all three
 * of its keys or the endpoint answers 400, and the search term is the wildcard because the
 * endpoint ignores a term.
 */
describe('searchAdvancedPage', () => {
  const answer = (body: unknown, headers: Record<string, string> = {}, status = 201): Response =>
    new Response(JSON.stringify(body), { status, headers })

  const sent = (
    fetchFn: ReturnType<typeof vi.fn>
  ): { url: string; body: Record<string, unknown> } => {
    const [url, init] = (fetchFn.mock.calls as unknown as [string, RequestInit][])[0]
    return { url, body: JSON.parse(init.body as string) }
  }

  it('asks the advanced endpoint for one exact charter, a hundred to a page', async () => {
    const fetchFn = vi.fn(async () => answer({ found: 0, data: [] }))
    await searchAdvancedPage({ charter: 'Wagsii' }, 3, fetchFn as unknown as typeof fetch)

    const { url, body } = sent(fetchFn)
    expect(url).toBe('https://api.enchor.us/search/advanced')
    expect(body).toEqual({
      search: '*',
      per_page: 100,
      page: 3,
      instrument: null,
      difficulty: null,
      drumType: null,
      drumsReviewed: true,
      sort: null,
      source: 'api',
      charter: { value: 'Wagsii', exact: true, exclude: false }
    })
  })

  it('narrows to one chart with an exact title beside the charter', async () => {
    const fetchFn = vi.fn(async () => answer({ found: 0, data: [] }))
    await searchAdvancedPage(
      { charter: 'Harmonix', name: 'Psychobilly Freakout (cover) [First 3 acts]' },
      1,
      fetchFn as unknown as typeof fetch
    )

    expect(sent(fetchFn).body).toMatchObject({
      charter: { value: 'Harmonix', exact: true, exclude: false },
      name: { value: 'Psychobilly Freakout (cover) [First 3 acts]', exact: true, exclude: false }
    })
  })

  it('walks what changed oldest first, so a walk cut short has seen a stretch and not a sample', async () => {
    const fetchFn = vi.fn(async () => answer({ found: 0, data: [] }))
    await searchAdvancedPage(
      { modifiedAfter: '2026-12-28T00:00:00.000Z' },
      1,
      fetchFn as unknown as typeof fetch
    )

    const { body } = sent(fetchFn)
    expect(body.modifiedAfter).toBe('2026-12-28T00:00:00.000Z')
    expect(body.sort).toEqual({ type: 'modifiedTime', direction: 'asc' })
    expect(body.charter).toBeUndefined()
  })

  it('maps the rows and says how many there are and how many it was sent', async () => {
    const fetchFn = vi.fn(async () =>
      answer({
        found: 240,
        data: [row(), row({ chartId: 2, chartHash: null }), row({ chartId: 3 })]
      })
    )
    const page = await searchAdvancedPage({ charter: 'C' }, 1, fetchFn as unknown as typeof fetch)

    // The row with no hash cannot be compared and is dropped, but it was still sent: paging
    // counts what the server sent, or a charter with unprocessed charts never ends.
    expect(page.rows.map((r) => r.chartId)).toEqual([1, 3])
    expect(page.received).toBe(3)
    expect(page.found).toBe(240)
  })

  it('reads what the service says is left of the budget', async () => {
    const fetchFn = vi.fn(async () =>
      answer(
        { found: 0, data: [] },
        {
          'x-ratelimit-limit': '50',
          'x-ratelimit-remaining': '47',
          'x-ratelimit-reset': '1798587110'
        }
      )
    )
    const page = await searchAdvancedPage({ charter: 'C' }, 1, fetchFn as unknown as typeof fetch)

    expect(page.rateLimit).toEqual({ remaining: 47, resetAt: 1_798_587_110_000 })
  })

  it('reports no budget when the headers are missing or are not numbers', async () => {
    const none = vi.fn(async () => answer({ found: 0, data: [] }))
    const junk = vi.fn(async () =>
      answer({ found: 0, data: [] }, { 'x-ratelimit-remaining': 'lots', 'x-ratelimit-reset': '' })
    )
    expect(
      (await searchAdvancedPage({ charter: 'C' }, 1, none as unknown as typeof fetch)).rateLimit
    ).toBeNull()
    expect(
      (await searchAdvancedPage({ charter: 'C' }, 1, junk as unknown as typeof fetch)).rateLimit
    ).toBeNull()
  })

  it('throws a 429 as its own kind of error, carrying when to come back', async () => {
    const fetchFn = vi.fn(async () => answer({}, { 'Retry-After': '12' }, 429))
    const failure = await searchAdvancedPage(
      { charter: 'C' },
      1,
      fetchFn as unknown as typeof fetch,
      {
        now: () => 1_000
      }
    ).catch((err: unknown) => err)

    expect(failure).toBeInstanceOf(RateLimitedError)
    expect((failure as RateLimitedError).retryAt).toBe(13_000)
  })

  it('prefers the millisecond header, then seconds, then the reset of the window', async () => {
    const at = async (headers: Record<string, string>): Promise<number | null> => {
      const fetchFn = vi.fn(async () => answer({}, headers, 429))
      const failure = await searchAdvancedPage(
        { charter: 'C' },
        1,
        fetchFn as unknown as typeof fetch,
        { now: () => 1_000 }
      ).catch((err: unknown) => err)
      return (failure as RateLimitedError).retryAt
    }

    expect(await at({ 'X-Search-Backoff-Ms': '250', 'Retry-After': '12' })).toBe(1_250)
    expect(await at({ 'Retry-After': '12', 'x-ratelimit-reset': '9' })).toBe(13_000)
    expect(await at({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '9' })).toBe(9_000)
    expect(await at({})).toBeNull()
  })

  it('throws on any other failure, without retrying underneath the caller', async () => {
    const fetchFn = vi.fn(async () => answer({}, {}, 503))
    await expect(
      searchAdvancedPage({ charter: 'C' }, 1, fetchFn as unknown as typeof fetch)
    ).rejects.toThrow('Update check failed: 503')
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('passes the abort signal through', async () => {
    const fetchFn = vi.fn(async () => answer({ found: 0, data: [] }))
    const controller = new AbortController()
    await searchAdvancedPage({ charter: 'C' }, 1, fetchFn as unknown as typeof fetch, {
      signal: controller.signal
    })
    const init = (fetchFn.mock.calls as unknown as [string, RequestInit][])[0][1]
    expect(init.signal).toBe(controller.signal)
  })
})
