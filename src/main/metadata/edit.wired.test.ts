import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { tmpDir } from '../../../test/helpers/tmp'
import type * as Issues from '../catalog/issues'
import { writeChartMetadata } from './edit'

/**
 * That `writeChartMetadata` CALLS the two identity assertions, which edit.test.ts cannot show.
 *
 * The mutation tests there prove each assertion can fire when it is handed a moved number. They
 * call the assertion themselves, so deleting either call from `writeChartMetadata` left all of
 * them passing: the write would report success on a chart that no longer matched anyone else's.
 * This editor has no honest way to move an identity (its fields are the unhashed ones, which is
 * the point of it), so the second scan is made to say one moved. Everything else is the real
 * thing: a real chart in a scratch folder, the real write path, the real first scan.
 *
 * A file of its own because the mock replaces `scanChartIssues` for every test in the file it
 * is declared in, and edit.test.ts wants the real one throughout.
 */

const tamper = vi.hoisted(() => ({
  /** Which scan of the run to alter, counted from 1, and null to alter none. */
  scan: null as number | null,
  change: null as ((report: Record<string, unknown>) => Record<string, unknown>) | null,
  seen: 0
}))

vi.mock('../catalog/issues', async (importOriginal) => {
  const real = await importOriginal<typeof Issues>()
  return {
    ...real,
    scanChartIssues: async (...args: Parameters<typeof real.scanChartIssues>) => {
      const report = await real.scanChartIssues(...args)
      tamper.seen += 1
      if (tamper.scan !== tamper.seen || tamper.change === null) return report
      return tamper.change(report as unknown as Record<string, unknown>) as unknown as typeof report
    }
  }
})

const NOTES =
  '[Song]\n{\n  Name = "Fixture"\n  Resolution = 192\n}\n[SyncTrack]\n{\n  0 = TS 4\n  0 = B 120000\n}\n[ExpertSingle]\n{\n  192 = N 0 0\n  384 = N 1 0\n  576 = N 2 96\n}\n'
const SONG_INI = '[song]\nname = Fixture\nartist = Tester\ncharter = Tester\npro_drums = True\n'

const scratchDirs: string[] = []

function folderChart(): string {
  const parent = tmpDir('metawired')
  scratchDirs.push(parent)
  const dir = join(parent, 'Tester - Fixture')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'notes.chart'), NOTES)
  writeFileSync(join(dir, 'song.ini'), SONG_INI)
  return dir
}

const folders = (chart: string): { path: string }[] => [{ path: join(chart, '..') }]

afterEach(() => {
  tamper.scan = null
  tamper.change = null
  tamper.seen = 0
  while (scratchDirs.length > 0) rmSync(scratchDirs.pop()!, { recursive: true, force: true })
})

describe('MUTATION: writeChartMetadata refuses to report success when an identity moved', () => {
  it('reports success when neither moved, so the two refusals below are the tampering and nothing else', async () => {
    const chart = folderChart()
    const result = await writeChartMetadata(chart, { album: 'Moving Pictures' }, folders(chart))
    expect(result.changed).toEqual(['album'])
    // Before the write and after it, and no third.
    expect(tamper.seen).toBe(2)
  })

  it('rejects when the scan after the write reports another chart hash', async () => {
    const chart = folderChart()
    tamper.scan = 2
    tamper.change = (report) => ({ ...report, chartHash: 'moved' })

    await expect(
      writeChartMetadata(chart, { album: 'Moving Pictures' }, folders(chart))
    ).rejects.toThrow(/changed the chart hash/)
  })

  it('rejects when the scan after the write reports another Clone Hero checksum', async () => {
    const chart = folderChart()
    tamper.scan = 2
    tamper.change = (report) => ({ ...report, cloneHeroChecksum: 'moved' })

    await expect(
      writeChartMetadata(chart, { album: 'Moving Pictures' }, folders(chart))
    ).rejects.toThrow(/changed the checksum Clone Hero records/)
  })

  it('compares against the scan taken before the write, not a number of its own', async () => {
    // The first scan altered instead of the second. The chart did not change at all, and the
    // write must still refuse, because what it was told the chart was is not what it is now.
    const chart = folderChart()
    tamper.scan = 1
    tamper.change = (report) => ({ ...report, chartHash: 'something else before' })

    await expect(
      writeChartMetadata(chart, { album: 'Moving Pictures' }, folders(chart))
    ).rejects.toThrow(/changed the chart hash/)
  })
})
