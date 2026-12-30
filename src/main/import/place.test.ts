import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { tmpDir } from '../../../test/helpers/tmp'
import { resolveChartFolderName } from '../../shared/naming'
import { chooseDestination, importFolderName, moveIntoPlace, pathTaken } from './place'
import { ImportRefused } from './refusal'

const TEMPLATE = '{artist} - {name} ({charter})'

describe('importFolderName', () => {
  it('is the name a download of the same chart would get', () => {
    const meta = { name: 'Everlong', artist: 'Foo Fighters', charter: 'GuitarHero' }
    expect(importFolderName(TEMPLATE, meta, 'whatever')).toBe(
      resolveChartFolderName(TEMPLATE, meta)
    )
  })

  it('uses the name the chart arrived under when it has no title of its own', () => {
    expect(
      importFolderName(TEMPLATE, { name: null, artist: null, charter: null }, 'From A Friend')
    ).toBe('From A Friend')
    // Artist and charter without a title is still a chart that does not name itself.
    expect(importFolderName(TEMPLATE, { name: '', artist: 'Band', charter: 'X' }, 'Mystery')).toBe(
      'Mystery'
    )
  })

  it('cannot be made to climb out of the library by a title or by an arrival name', () => {
    for (const name of [
      importFolderName(TEMPLATE, { name: '../../etc/passwd', artist: '..', charter: '/' }, 'x'),
      importFolderName('{name}', { name: '..', artist: null, charter: null }, 'x'),
      importFolderName(TEMPLATE, { name: null, artist: null, charter: null }, '../../escape'),
      importFolderName(TEMPLATE, { name: null, artist: null, charter: null }, '..'),
      importFolderName(TEMPLATE, { name: null, artist: null, charter: null }, 'C:\\Windows')
    ]) {
      expect(name).not.toMatch(/[/\\]/)
      expect(name).not.toBe('..')
      expect(name).not.toBe('.')
      expect(name).not.toBe('')
    }
  })
})

describe('chooseDestination', () => {
  it('uses the name as it is when nothing holds it', () => {
    const lib = tmpDir('place')
    expect(chooseDestination(lib, 'Song', 'folder')).toEqual({
      path: join(lib, 'Song'),
      name: 'Song',
      renamed: false
    })
    expect(chooseDestination(lib, 'Song', 'sng').name).toBe('Song.sng')
  })

  it('counts up past every name that is taken', () => {
    const lib = tmpDir('place-count')
    mkdirSync(join(lib, 'Song'))
    mkdirSync(join(lib, 'Song (2)'))
    writeFileSync(join(lib, 'Song (3)'), 'a file counts too')
    expect(chooseDestination(lib, 'Song', 'folder')).toEqual({
      path: join(lib, 'Song (4)'),
      name: 'Song (4)',
      renamed: true
    })
  })

  it('treats a folder and a .sng of the same name as different names, as a download does', () => {
    const lib = tmpDir('place-shapes')
    mkdirSync(join(lib, 'Song'))
    expect(chooseDestination(lib, 'Song', 'sng')).toMatchObject({
      name: 'Song.sng',
      renamed: false
    })
  })

  it('counts a dangling link as taken', () => {
    const lib = tmpDir('place-dangling')
    symlinkSync(join(lib, 'nowhere'), join(lib, 'Song'))
    expect(existsSync(join(lib, 'Song'))).toBe(false)
    expect(pathTaken(join(lib, 'Song'))).toBe(true)
    expect(chooseDestination(lib, 'Song', 'folder').name).toBe('Song (2)')
  })

  it('stays off reserved names, whatever their case', () => {
    const lib = tmpDir('place-reserved')
    expect(chooseDestination(lib, 'Song', 'sng', new Set(['song.sng'])).name).toBe('Song (2).sng')
    expect(chooseDestination(lib, 'Song', 'folder', new Set(['song.sng'])).name).toBe('Song')
  })

  it('refuses a name that is more than one path segment', () => {
    const lib = tmpDir('place-climb')
    for (const base of ['../escape', 'a/b', '..', '.']) {
      expect(() => chooseDestination(lib, base, 'folder')).toThrow(ImportRefused)
    }
  })

  it('gives up when ninety-nine names are taken', () => {
    const lib = tmpDir('place-full')
    mkdirSync(join(lib, 'Song'))
    for (let i = 2; i <= 99; i++) mkdirSync(join(lib, `Song (${i})`))
    expect(() => chooseDestination(lib, 'Song', 'folder')).toThrow(/already holds 99 charts/)
  })
})

describe('moveIntoPlace', () => {
  it('moves a staged folder to a free path', () => {
    const lib = tmpDir('move')
    mkdirSync(join(lib, 'staged'))
    writeFileSync(join(lib, 'staged', 'notes.chart'), 'notes')
    moveIntoPlace(join(lib, 'staged'), join(lib, 'Song'))
    expect(readFileSync(join(lib, 'Song', 'notes.chart'), 'utf8')).toBe('notes')
    expect(existsSync(join(lib, 'staged'))).toBe(false)
  })

  /**
   * MUTATION: the check in front of the rename.
   *
   * `rename` on a file replaces what is there and reports success, so without the check this
   * test's destination ends up holding the staged bytes. Remove the `pathTaken` test from
   * `moveIntoPlace` and this goes red on the content assertion.
   */
  it('MUTATION: refuses to move a .sng onto a file that is already there', () => {
    const lib = tmpDir('move-over')
    writeFileSync(join(lib, 'staged.sng'), 'the new one')
    writeFileSync(join(lib, 'Song.sng'), 'the one that was here')
    expect(() => moveIntoPlace(join(lib, 'staged.sng'), join(lib, 'Song.sng'))).toThrow(
      ImportRefused
    )
    expect(readFileSync(join(lib, 'Song.sng'), 'utf8')).toBe('the one that was here')
    // And the staged copy is still in staging, for the caller to discard.
    expect(readFileSync(join(lib, 'staged.sng'), 'utf8')).toBe('the new one')
  })

  it('MUTATION: refuses to move a folder onto an empty folder, which rename would replace', () => {
    const lib = tmpDir('move-over-dir')
    mkdirSync(join(lib, 'staged'))
    writeFileSync(join(lib, 'staged', 'notes.chart'), 'notes')
    mkdirSync(join(lib, 'Song'))
    expect(() => moveIntoPlace(join(lib, 'staged'), join(lib, 'Song'))).toThrow(ImportRefused)
    expect(existsSync(join(lib, 'staged', 'notes.chart'))).toBe(true)
  })
})
