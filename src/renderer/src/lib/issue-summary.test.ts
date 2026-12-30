import { describe, expect, it } from 'vitest'
import { issueSummary, issueTitle, summarizeIssues, summaryOfMark } from './issue-summary'
import type { ChartData } from './api/enchor'

const LINUX = 'linux'

function chart(over: Partial<ChartData> = {}): ChartData {
  return {
    chartId: 1,
    songId: null,
    md5: 'm',
    albumArtMd5: null,
    hasVideoBackground: false,
    name: 'Song',
    artist: 'Artist',
    album: '',
    genre: '',
    year: '',
    charter: 'Charter',
    song_length: 1000,
    diff_guitar: null,
    diff_bass: null,
    diff_drums: null,
    diff_keys: null,
    diff_vocals: null,
    ...over
  }
}

describe('issueSummary', () => {
  it('calls a chart with no issue arrays clean', () => {
    // 60 of the 100 charts sampled from api.enchor.us on 2026-09-15 are in this state, so it
    // is the common case and not the edge one.
    expect(issueSummary(chart(), LINUX)).toEqual({ blocking: 0, labels: [] })
    expect(issueTitle(issueSummary(chart(), LINUX), 'Chorus')).toBeNull()
  })

  it('counts a missing audio file as breakage', () => {
    const summary = issueSummary(
      chart({
        folderIssues: [{ folderIssue: 'noAudio', description: 'This chart has no audio file.' }]
      }),
      LINUX
    )
    expect(summary.blocking).toBe(1)
    expect(summary.labels).toContain('No audio')
  })

  it('says nothing about wrongly sized album art, on a chart that plays', () => {
    // The single most common finding in the sample: 40 charts in 100 carry albumArtSize and
    // nothing else. A row that called those broken would call 40% of Chorus broken.
    const summary = issueSummary(
      chart({
        folderIssues: [{ folderIssue: 'albumArtSize', description: 'Album art is 1000x1000.' }]
      }),
      LINUX
    )
    expect(summary).toEqual({ blocking: 0, labels: [] })
    expect(issueTitle(summary, 'Chorus')).toBeNull()
  })

  it('reads the three arrays together and counts only the breakage in them', () => {
    const summary = issueSummary(
      chart({
        folderIssues: [{ folderIssue: 'albumArtSize', description: 'Album art is 1000x1000.' }],
        metadataIssues: [
          {
            metadataIssue: 'missingValue',
            description: 'Metadata is missing the "artist" property.'
          }
        ],
        notesData: {
          chartIssues: [
            { noteIssue: 'noNotes', description: 'x' },
            {
              instrument: 'guitar',
              difficulty: 'expert',
              noteIssue: 'babySustain',
              description: 'x'
            }
          ]
        }
      }),
      LINUX
    )
    expect(summary).toEqual({ blocking: 1, labels: ['No notes'] })
  })

  it('does not mark a chart for its video format, on any platform', () => {
    // The chart plays without it, and after the download Health offers the conversion.
    for (const platform of ['win32', LINUX]) {
      const found = chart({ folderIssues: [{ folderIssue: 'badVideo', description: 'video.mp4' }] })
      expect(issueSummary(found, platform).blocking).toBe(0)
    }
  })

  it('names distinct problems once each rather than once per row', () => {
    const summary = issueSummary(
      chart({
        notesData: {
          chartIssues: Array.from({ length: 50 }, () => ({
            noteIssue: 'noNotes',
            description: 'This chart has no notes.'
          }))
        }
      }),
      LINUX
    )
    expect(summary.blocking).toBe(50)
    expect(summary.labels).toHaveLength(1)
  })
})

describe('summaryOfMark', () => {
  const top = (
    ...codes: [string, 'blocking' | 'quality'][]
  ): Parameters<typeof summaryOfMark>[0]['top'] =>
    codes.map(([code, severity]) => ({ code, severity }))

  it('takes the count main already made, and looks up only the labels', () => {
    const summary = summaryOfMark(
      { blocking: 1, top: top(['badSustainGap', 'quality'], ['noChart', 'blocking']) },
      LINUX
    )
    expect(summary).toEqual(summarizeIssues([{ code: 'noChart', description: '' }], LINUX))
  })

  it('is no mark at all for a chart with nothing broken in it, notes or none', () => {
    for (const mark of [
      { blocking: 0, top: [] },
      { blocking: 0, top: top(['badSustainGap', 'quality']) }
    ]) {
      const summary = summaryOfMark(mark, LINUX)
      expect(summary).toEqual({ blocking: 0, labels: [] })
      expect(issueTitle(summary, "Encore's last check")).toBeNull()
    }
  })

  it('names at most three kinds, each once', () => {
    const codes = ['a', 'a', 'b', 'c', 'd'].map((code): [string, 'blocking'] => [code, 'blocking'])
    const { labels } = summaryOfMark({ blocking: 9, top: top(...codes) }, LINUX)
    expect(labels).toHaveLength(3)
    expect(new Set(labels).size).toBe(3)
  })
})

describe('issueTitle', () => {
  it('says how many problems there are, who found them and what they are', () => {
    const title = issueTitle(
      issueSummary(chart({ folderIssues: [{ folderIssue: 'noChart', description: 'x' }] }), LINUX),
      'Chorus'
    )
    expect(title).toBe('Chorus found 1 problem in this chart. No chart file.')
  })
})
