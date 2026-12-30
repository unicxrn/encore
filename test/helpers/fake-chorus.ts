import type { CatalogDb } from '../../src/main/catalog/db'

/**
 * A Chorus index that lives in the test, answering `/search/advanced` the way the live service
 * was measured to on 2026-12-29: exact text filters that ignore case, `modifiedAfter` compared
 * against `modifiedTime` and listed oldest first, a hundred rows to a page at most, `found` for
 * the whole match, and the three rate-limit headers on every answer.
 *
 * It exists so the library-wide update check can be run to the end, thousands of charts at a
 * time, without a request leaving the machine. It is a model of what was observed and no more:
 * a behaviour the service has that was not probed is not here, and a test passing against this
 * says the check is right about the service as measured.
 */
export interface FakeUpload {
  chartId: number
  name: string
  artist: string
  charter: string
  chartHash: string
  md5: string
  modifiedTime: string
  tempoMapHash?: string | null
  noteCount?: number
  hasVideoBackground?: boolean
}

export interface FakeRequest {
  /** The clock when the request arrived. */
  at: number
  charter: string | null
  name: string | null
  modifiedAfter: string | null
  page: number
}

export interface FakeChorus {
  uploads: FakeUpload[]
  requests: FakeRequest[]
  /** Answer the next `count` requests with a 429 carrying these headers. */
  rateLimitNext: (count: number, headers?: Record<string, string>) => void
  /** Answer every request matching this with the given status. */
  failWhen: (matches: (request: FakeRequest) => boolean, status?: number) => void
  /** What `x-ratelimit-remaining` says on the next answers. Counts down per request. */
  remaining: number
  /** When the window resets, in the clock's milliseconds. */
  resetAt: number
  /** Called before each answer, for a test that acts mid-run. */
  onRequest: ((request: FakeRequest) => void) | null
  fetchFn: typeof fetch
}

const PAGE = 100

export function fakeChorus(clock: { now: number }): FakeChorus {
  let limited = 0
  let limitHeaders: Record<string, string> = {}
  const failures: { matches: (request: FakeRequest) => boolean; status: number }[] = []

  const chorus: FakeChorus = {
    uploads: [],
    requests: [],
    remaining: 49,
    resetAt: 0,
    onRequest: null,
    rateLimitNext: (count, headers = {}) => {
      limited = count
      limitHeaders = headers
    },
    failWhen: (matches, status = 500) => {
      failures.push({ matches, status })
    },
    fetchFn: (async (_url: unknown, init?: RequestInit) => {
      if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      const body = JSON.parse(String(init?.body)) as {
        page: number
        per_page: number
        charter?: { value: string; exact: boolean }
        name?: { value: string; exact: boolean }
        modifiedAfter?: string
      }
      const request: FakeRequest = {
        at: clock.now,
        charter: body.charter?.value ?? null,
        name: body.name?.value ?? null,
        modifiedAfter: body.modifiedAfter ?? null,
        page: body.page
      }
      chorus.requests.push(request)
      chorus.onRequest?.(request)
      if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError')

      if (limited > 0) {
        limited -= 1
        return new Response('{}', { status: 429, headers: limitHeaders })
      }
      const failure = failures.find((f) => f.matches(request))
      if (failure) return new Response('{}', { status: failure.status })

      const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()
      let matched = chorus.uploads.filter(
        (upload) =>
          (request.charter === null || same(upload.charter, request.charter)) &&
          (request.name === null || same(upload.name, request.name)) &&
          (request.modifiedAfter === null ||
            Date.parse(upload.modifiedTime) > Date.parse(request.modifiedAfter))
      )
      if (request.modifiedAfter !== null) {
        matched = [...matched].sort(
          (a, b) => Date.parse(a.modifiedTime) - Date.parse(b.modifiedTime)
        )
      }
      const data = matched.slice((body.page - 1) * PAGE, body.page * PAGE).map((upload) => ({
        chartId: upload.chartId,
        name: upload.name,
        artist: upload.artist,
        charter: upload.charter,
        chartHash: upload.chartHash,
        md5: upload.md5,
        modifiedTime: upload.modifiedTime,
        hasVideoBackground: upload.hasVideoBackground ?? false,
        notesData: {
          tempoMapHash: upload.tempoMapHash ?? null,
          noteCounts: [{ count: upload.noteCount ?? 100 }]
        }
      }))
      chorus.remaining = Math.max(0, chorus.remaining - 1)
      return new Response(JSON.stringify({ found: matched.length, page: body.page, data }), {
        status: 201,
        headers: {
          'x-ratelimit-limit': '50',
          'x-ratelimit-remaining': String(chorus.remaining),
          'x-ratelimit-reset': String(Math.ceil(chorus.resetAt / 1000))
        }
      })
    }) as typeof fetch
  }
  return chorus
}

let nextId = 1

/** An upload with the fields a test does not care about filled in. */
export function upload(
  fields: Partial<FakeUpload> & { name: string; charter: string }
): FakeUpload {
  const id = nextId++
  return {
    chartId: id,
    artist: 'Artist',
    chartHash: `hash-${id}`,
    md5: id.toString(16).padStart(32, '0'),
    modifiedTime: '2026-01-01T00:00:00.000Z',
    ...fields
  }
}

export interface LocalChartFields {
  path: string
  name: string | null
  artist?: string | null
  charter: string | null
  chartHash: string | null
  tempoMapHash?: string | null
  chartType?: 'folder' | 'sng'
}

/** A catalog row as a scan leaves it, in the fields the update check and its lists read. */
export function addLocalChart(db: CatalogDb, chart: LocalChartFields): void {
  db.prepare(
    `INSERT INTO charts (path, chartType, folderHash, modifiedTime, name, artist, charter,
			chartHash, tempoMapHash)
		 VALUES (@path, @chartType, 'stamp', 1, @name, @artist, @charter, @chartHash, @tempoMapHash)`
  ).run({ artist: 'Artist', tempoMapHash: null, chartType: 'sng', ...chart })
}
