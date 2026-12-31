import { describe, expect, it } from 'vitest'
import type { QueuedDownload } from '../../../shared/schemas'
import type { RemoteChart } from '../../../shared/updates'
import {
  noteDifference,
  replaceCost,
  uploadDay,
  versionFacts,
  versionProgress
} from './version-offers'

const remote = (fields: Partial<RemoteChart> = {}): RemoteChart => ({
  chartId: 1,
  name: 'n',
  artist: 'a',
  charter: 'c',
  chartHash: 'h',
  md5: 'a'.repeat(32),
  modifiedTime: '2026-05-16T23:34:48.885Z',
  tempoMapHash: null,
  noteCount: 12374,
  hasVideoBackground: false,
  ...fields
})

describe('comparing a version with the copy on disk', () => {
  it('says which way the note count goes, and by how much', () => {
    expect(noteDifference(12377, 12374)).toBe('3 notes fewer than yours')
    expect(noteDifference(10, 11)).toBe('1 note more than yours')
  })

  it('does not let an equal count read as the same chart', () => {
    expect(noteDifference(554, 554)).toBe('as many notes as yours, but not the same chart')
  })

  it("gives the day on Chorus's own clock, and none when there is none", () => {
    expect(uploadDay('2026-05-16T23:34:48.885Z')).toContain('16')
    expect(uploadDay(null)).toBeNull()
    expect(uploadDay('soon')).toBeNull()
    expect(versionFacts(remote({ modifiedTime: null, noteCount: 1 }))).toBe('1 note')
    expect(versionFacts(remote({ hasVideoBackground: true }))).toMatch(/ · dated .* · has video$/)
  })

  it('warns about a video only when one would be lost', () => {
    const lost = /this one does not/
    const theirs = remote({ hasVideoBackground: true })
    expect(replaceCost(true, remote(), true)).toMatch(lost)
    expect(replaceCost(true, theirs, true)).not.toMatch(/video and|Settings/)
    expect(replaceCost(false, remote(), false)).not.toMatch(/video and|Settings/)
    expect(replaceCost(false, remote(), true)).toMatch(/scores stay with the old one/)
    // Encore fetches the upload without its video then, so replacing loses the one on disk.
    expect(replaceCost(true, theirs, false)).toMatch(/Settings says not to download/)
  })

  it('follows a download to the end of its checks, and no further', () => {
    const job = (fields: Partial<QueuedDownload>): QueuedDownload =>
      ({ status: 'running', percent: null, ...fields }) as QueuedDownload
    expect(versionProgress(undefined)).toBeNull()
    expect(versionProgress(job({ status: 'queued' }))).toBe('Queued')
    expect(versionProgress(job({}))).toBe('Downloading')
    expect(versionProgress(job({ percent: 40 }))).toBe('Downloading 40%')
    expect(versionProgress(job({ percent: 100 }))).toBe('Checking it')
    for (const status of ['done', 'error', 'canceled'] as const) {
      expect(versionProgress(job({ status }))).toBeNull()
    }
  })
})
