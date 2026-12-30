import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { tmpDir } from '../../../test/helpers/tmp'
import type { DuplicateCopy, DuplicateReport } from '../../shared/duplicates'
import { ChartRecordSchema } from '../../shared/schemas'
import { openCatalog } from './db'
import { findDuplicates } from './duplicates'
import { upsertChart } from './queries'
import { removableCopies } from './removable-copies'
import { findChartPaths } from './scanner'

/** The report for charts found by the real scanner's own walk, all holding the same notes. */
function reportOf(roots: string[]): DuplicateReport {
  const db = openCatalog(join(tmpDir('linked-db'), 'catalog.db'))
  for (const { path, type } of roots.flatMap((root) => findChartPaths(root))) {
    upsertChart(
      db,
      ChartRecordSchema.parse({
        path,
        chartType: type,
        folderHash: 'h',
        modifiedTime: 1,
        name: 'YYZ',
        artist: 'Rush',
        charter: 'Ann',
        cloneHeroChecksum: 'a'.repeat(32)
      })
    )
  }
  return findDuplicates(db)
}

function folderChart(root: string, name: string): string {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'notes.chart'), 'x')
  return dir
}

const anywhere = (): boolean => true

const paths = (report: DuplicateReport): string[][] =>
  report.identical.map((group) => group.copies.map((copy) => copy.path))

describe('one chart listed under two paths', () => {
  it('is not a duplicate when a second library folder is a link to the first', () => {
    const base = tmpDir('linked')
    const library = join(base, 'songs')
    folderChart(library, 'Rush - YYZ')
    const linked = join(base, 'linked')
    symlinkSync(library, linked)

    const report = reportOf([library, linked])
    // The catalog really does hold it twice, which is what makes this worth taking out.
    expect(paths(report)).toHaveLength(1)
    expect(paths(removableCopies(report, anywhere))).toEqual([])
  })

  it('is not a duplicate when a .sng is a link to another', () => {
    const library = tmpDir('linked-sng')
    writeFileSync(join(library, 'YYZ.sng'), 'x')
    symlinkSync(join(library, 'YYZ.sng'), join(library, 'Also YYZ.sng'))

    const report = reportOf([library])
    expect(paths(report)).toHaveLength(1)
    expect(paths(removableCopies(report, anywhere))).toEqual([])
  })

  it('keeps a real second copy, and names the chart by its own path and not by the link', () => {
    const library = tmpDir('linked-mixed')
    writeFileSync(join(library, 'YYZ.sng'), 'x')
    writeFileSync(join(library, 'YYZ copy.sng'), 'x')
    symlinkSync(join(library, 'YYZ.sng'), join(library, 'A link.sng'))

    const report = reportOf([library])
    expect(paths(report)[0]).toHaveLength(3)
    expect(paths(removableCopies(report, anywhere))[0].sort()).toEqual([
      join(library, 'YYZ copy.sng'),
      join(library, 'YYZ.sng')
    ])
  })

  it('leaves a copy whose path cannot be followed in the report', () => {
    const copy = (path: string): DuplicateCopy => ({ path }) as DuplicateCopy
    const gone = tmpDir('linked-gone')
    const report: DuplicateReport = {
      identical: [{ checksum: 'a', copies: [copy(join(gone, 'one')), copy(join(gone, 'two'))] }],
      versions: [],
      alternates: [],
      totalCharts: 2,
      unidentifiedCharts: 0
    }
    expect(removableCopies(report, anywhere)).toEqual(report)
  })

  it('takes a linked copy out of the versions tier too, and the group with it', () => {
    const copy = (path: string): DuplicateCopy => ({ path }) as DuplicateCopy
    const group = (copies: DuplicateCopy[]): DuplicateReport['versions'][number] => ({
      artist: 'Rush',
      name: 'YYZ',
      charter: 'Ann',
      copies,
      versionCount: 2,
      unknownCount: 0
    })
    const report: DuplicateReport = {
      identical: [],
      versions: [
        group([copy('/a'), copy('/link'), copy('/b')]),
        group([copy('/a'), copy('/link')])
      ],
      alternates: [],
      totalCharts: 3,
      unidentifiedCharts: 0
    }
    const after = removableCopies(report, anywhere, (path) => (path === '/link' ? '/a' : path))
    expect(after.versions.map((each) => each.copies.map((c) => c.path))).toEqual([['/a', '/b']])
  })
})

describe('a row outside the library folders', () => {
  const copy = (path: string): DuplicateCopy => ({ path }) as DuplicateCopy
  const inLibrary = (path: string): boolean => path.startsWith('/lib/')
  const report: DuplicateReport = {
    identical: [{ checksum: 'a', copies: [copy('/lib/a'), copy('/old/a')] }],
    versions: [
      {
        artist: 'Rush',
        name: 'YYZ',
        charter: 'Ann',
        copies: [copy('/lib/a'), copy('/old/a')],
        versionCount: 2,
        unknownCount: 0
      }
    ],
    alternates: [
      {
        artist: 'Rush',
        name: 'YYZ',
        charters: [
          { charter: 'Ann', copies: [copy('/lib/a')] },
          { charter: 'Bo', copies: [copy('/old/b')] }
        ]
      }
    ],
    totalCharts: 3,
    unidentifiedCharts: 0
  }

  it('is no copy of anything, in any of the three tiers', () => {
    expect(removableCopies(report, inLibrary)).toMatchObject({
      identical: [],
      versions: [],
      alternates: []
    })
  })

  it('leaves a report whose rows are all in the library as it was', () => {
    expect(removableCopies(report, () => true)).toEqual(report)
  })
})
