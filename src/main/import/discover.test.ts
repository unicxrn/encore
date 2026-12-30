import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { writeTree } from '../../../test/helpers/import-charts'
import { tmpDir } from '../../../test/helpers/tmp'
import { findChartPaths } from '../catalog/scanner'
import { findChartsNoFollow } from './discover'
import { ImportCanceled, ImportRefused } from './refusal'

const OPTIONS = { maxDirectories: 1000 }

const byPath = <T extends { path: string }>(found: T[]): T[] =>
  [...found].sort((a, b) => (a.path < b.path ? -1 : 1))

describe('findChartsNoFollow', () => {
  /**
   * The rule for what a chart folder is lives in the scanner, and this walk restates it. The
   * two are run over one tree, with every shape the rule distinguishes and no links, and must
   * agree: a chart the import would find and the scanner would not is a chart that lands in
   * the library and never shows up in it.
   */
  it('finds exactly what the scanner finds, in a tree with no links', async () => {
    const root = tmpDir('discover')
    writeTree(root, {
      'Folder Chart/notes.chart': '',
      'Folder Chart/song.ini': '',
      'Midi Chart/notes.mid': '',
      'Ini Only/song.ini': '',
      'Upper/NOTES.CHART': '',
      'Pack/Deep/Deeper/notes.chart': '',
      'Pack/loose.sng': '',
      'Pack/UPPER.SNG': '',
      'top.sng': '',
      'Not A Chart/readme.txt': '',
      'Not A Chart/notes.txt': '',
      // A chart folder is a leaf: what is under it is part of the chart, not another one.
      'Folder Chart/extras/notes.chart': '',
      'Folder Chart/inner.sng': '',
      '.encore-tmp/leftover/notes.chart': '',
      '.encore-tmp/leftover.sng': ''
    })
    mkdirSync(join(root, 'Empty'))

    const mine = await findChartsNoFollow(root, OPTIONS)
    expect(byPath(mine)).toEqual(byPath(findChartPaths(root)))
    expect(mine).toHaveLength(8)
  })

  it('treats the folder it is given as a chart when it is one', async () => {
    const root = tmpDir('discover-self')
    writeTree(root, { 'notes.chart': '', 'song.ini': '' })
    expect(await findChartsNoFollow(root, OPTIONS)).toEqual([{ path: root, type: 'folder' }])
  })

  it('does not follow a linked folder, a linked chart file or a linked .sng', async () => {
    const elsewhere = tmpDir('discover-elsewhere')
    writeTree(elsewhere, { 'Real/notes.chart': '', 'real.sng': '', 'notes.chart': '' })
    const root = tmpDir('discover-links')
    writeTree(root, { 'Honest/notes.chart': '' })
    symlinkSync(join(elsewhere, 'Real'), join(root, 'Linked Folder'))
    symlinkSync(join(elsewhere, 'real.sng'), join(root, 'linked.sng'))
    mkdirSync(join(root, 'Chart By Link'))
    symlinkSync(join(elsewhere, 'notes.chart'), join(root, 'Chart By Link', 'notes.chart'))

    expect(await findChartsNoFollow(root, OPTIONS)).toEqual([
      { path: join(root, 'Honest'), type: 'folder' }
    ])
    // The scanner, which follows links because a library is the user's own, finds all four.
    expect(findChartPaths(root)).toHaveLength(4)
  })

  it('survives a link that loops back on its own parent', async () => {
    const root = tmpDir('discover-loop')
    writeTree(root, { 'Pack/Song/notes.chart': '' })
    symlinkSync(root, join(root, 'Pack', 'again'))
    expect(await findChartsNoFollow(root, OPTIONS)).toHaveLength(1)
  })

  it('skips what a Mac leaves in a zip', async () => {
    const root = tmpDir('discover-mac')
    writeTree(root, {
      'Song/notes.chart': '',
      '__MACOSX/Song/._notes.chart': '',
      '__MACOSX/Other/notes.chart': ''
    })
    expect(await findChartsNoFollow(root, OPTIONS)).toEqual([
      { path: join(root, 'Song'), type: 'folder' }
    ])
  })

  it('lists a pack in name order', async () => {
    const root = tmpDir('discover-order')
    for (const name of ['c', 'a', 'b']) writeTree(root, { [`${name}/notes.chart`]: '' })
    writeFileSync(join(root, 'aa.sng'), '')
    const found = await findChartsNoFollow(root, OPTIONS)
    expect(found.map((f) => f.path.slice(root.length + 1))).toEqual(['a', 'aa.sng', 'b', 'c'])
  })

  it('leaves a folder unopened when told to skip it', async () => {
    const root = tmpDir('discover-skip')
    writeTree(root, { 'Library/Song/notes.chart': '', 'Beside/Song/notes.chart': '' })
    const found = await findChartsNoFollow(root, {
      ...OPTIONS,
      skip: (dir) => dir === join(root, 'Library')
    })
    expect(found).toEqual([{ path: join(root, 'Beside', 'Song'), type: 'folder' }])
  })

  it('gives up past the folder ceiling', async () => {
    const root = tmpDir('discover-many')
    for (let i = 0; i < 12; i++) mkdirSync(join(root, `d${i}`))
    await expect(findChartsNoFollow(root, { maxDirectories: 10 })).rejects.toMatchObject({
      code: 'too-much-to-search'
    })
    await expect(findChartsNoFollow(root, { maxDirectories: 13 })).resolves.toEqual([])
    await expect(findChartsNoFollow(root, { maxDirectories: 10 })).rejects.toBeInstanceOf(
      ImportRefused
    )
  })

  it('stops when it is canceled', async () => {
    const root = tmpDir('discover-cancel')
    writeTree(root, { 'a/b/c/notes.chart': '' })
    const controller = new AbortController()
    controller.abort()
    await expect(
      findChartsNoFollow(root, { ...OPTIONS, signal: controller.signal })
    ).rejects.toBeInstanceOf(ImportCanceled)
  })
})
