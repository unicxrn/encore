import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { tmpDir } from '../../../test/helpers/tmp'
import { readIssues } from './issues'
import { contentStamp } from './scanner'

/**
 * Something to run in the middle of a chart's read: after its files are in memory, before the
 * parse returns. Null everywhere but the one test that sets it.
 *
 * In a file of its own because the only way to get inside a read is to wrap scan-chart, and a
 * wrapped parser is not something the rest of the issue tests should be running under.
 */
const midRead: { run: (() => void) | null } = { run: null }

vi.mock('scan-chart', async (importOriginal) => {
  const actual = await importOriginal<typeof import('scan-chart')>()
  return {
    ...actual,
    scanChartFolder: (...args: Parameters<typeof actual.scanChartFolder>) => {
      midRead.run?.()
      return actual.scanChartFolder(...args)
    }
  }
})

describe('the stamp a reading is stored under', () => {
  /**
   * The order is the whole safety argument for skipping a chart, so it is pinned.
   *
   * A chart that changes while it is being read has to end up stored under the stamp it had
   * BEFORE the read. The next check then finds a stamp that does not match the catalog's and
   * reads the chart again, which costs one read. Taken after the read, the stamp would describe
   * the new files while the findings describe the old ones, the two would match forever, and
   * nothing short of a full check would ever look at that chart again.
   *
   * Mutation: move `contentStamp(chart)` below `scanOneChart(...)` in `readIssues` and the stamp
   * comes back equal to the one on disk, so this fails.
   */
  it('is the one the chart had before it was read, when the chart changes mid-read', async () => {
    const dir = join(tmpDir('stamp-order'), 'Chart')
    mkdirSync(dir)
    writeFileSync(join(dir, 'song.ini'), '[song]\nname = Chart\nartist = A\ncharter = C\n')
    writeFileSync(
      join(dir, 'notes.chart'),
      '[Song]\n{\n  Resolution = 192\n}\n[SyncTrack]\n{\n  0 = TS 4\n  0 = B 120000\n}\n[ExpertSingle]\n{\n  960 = N 0 0\n}\n'
    )
    const before = contentStamp({ path: dir, type: 'folder' })
    midRead.run = () => appendFileSync(join(dir, 'song.ini'), 'genre = Rock\n')

    let reading
    try {
      ;[reading] = await readIssues([{ path: dir, type: 'folder' }])
    } finally {
      midRead.run = null
    }

    const after = contentStamp({ path: dir, type: 'folder' })
    expect(after).not.toBe(before)
    expect(reading.stamp).toBe(before)
  })
})
