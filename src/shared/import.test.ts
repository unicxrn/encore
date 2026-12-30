import { describe, expect, it } from 'vitest'
import {
  EMPTY_IMPORT_SNAPSHOT,
  IMPORT_ACCEPTS,
  IMPORT_FILE_EXTENSIONS,
  IMPORT_NOT_YET,
  IMPORT_UNSUPPORTED,
  describeTally,
  importShapeOf,
  isImportSnapshot,
  tallyImport,
  type ImportChartResult,
  type ImportSource
} from './import'

const chart = (outcome: ImportChartResult['outcome']): ImportChartResult => ({
  label: 'Artist - Song',
  outcome,
  code:
    outcome === 'imported' ? 'imported' : outcome === 'skipped' ? 'already-present' : 'no-notes',
  message: 'A sentence.',
  path: null,
  problems: []
})

const source = (fields: Partial<ImportSource> = {}): ImportSource => ({
  id: 1,
  name: 'pack.zip',
  shape: 'zip',
  status: 'done',
  phase: null,
  percent: null,
  message: null,
  charts: [],
  ...fields
})

describe('importShapeOf', () => {
  it('reads the two file shapes by extension, whatever the case', () => {
    expect(importShapeOf('pack.zip')).toEqual({ shape: 'zip' })
    expect(importShapeOf('PACK.ZIP')).toEqual({ shape: 'zip' })
    expect(importShapeOf('Artist - Song (Charter).sng')).toEqual({ shape: 'sng' })
    expect(importShapeOf('a.b.c.SnG')).toEqual({ shape: 'sng' })
  })

  it('names the archive formats it knows of and cannot open', () => {
    expect(importShapeOf('pack.7z')).toEqual({ shape: null, unsupported: '7z' })
    expect(importShapeOf('pack.RAR')).toEqual({ shape: null, unsupported: 'rar' })
  })

  it('has nothing to say about anything else', () => {
    for (const name of ['song.mp3', 'notes.chart', 'README', 'zip', '.zip.txt', 'archive.tar.gz']) {
      expect(importShapeOf(name)).toEqual({ shape: null, unsupported: null })
    }
  })
})

/**
 * The sentence on the drop surface is a promise about `importShapeOf`, and the two are written
 * in different places. These hold them together: every format the sentence names is accepted,
 * and no format it turns away is named as accepted.
 */
describe('what the surface says it takes', () => {
  it('names every file format an import accepts, and a folder', () => {
    for (const extension of IMPORT_FILE_EXTENSIONS) {
      expect(IMPORT_ACCEPTS).toContain(`.${extension}`)
      expect(importShapeOf(`x.${extension}`).shape).toBe(extension)
    }
    expect(IMPORT_ACCEPTS).toContain('folder')
  })

  it('does not offer a format an import refuses, and says which ones it refuses', () => {
    for (const extension of IMPORT_UNSUPPORTED) {
      expect(IMPORT_ACCEPTS).not.toContain(extension)
      expect(IMPORT_NOT_YET).toContain(`.${extension}`)
      expect(importShapeOf(`x.${extension}`).shape).toBeNull()
    }
  })
})

describe('describeTally', () => {
  it('counts each outcome and says only the ones that happened, in one order', () => {
    const tally = tallyImport([
      chart('refused'),
      chart('imported'),
      chart('skipped'),
      chart('imported'),
      chart('imported')
    ])
    expect(tally).toEqual({ imported: 3, skipped: 1, refused: 1 })
    expect(describeTally(tally)).toBe('3 imported, 1 already in your library, 1 refused')
    expect(describeTally({ imported: 0, skipped: 2, refused: 0 })).toBe('2 already in your library')
    expect(describeTally({ imported: 1, skipped: 0, refused: 0 })).toBe('1 imported')
  })

  it('says so when there was nothing', () => {
    expect(describeTally(tallyImport([]))).toBe('Nothing to import')
  })
})

describe('isImportSnapshot', () => {
  it('accepts a snapshot, the empty one included', () => {
    expect(isImportSnapshot(EMPTY_IMPORT_SNAPSHOT)).toBe(true)
    expect(
      isImportSnapshot({ busy: true, sources: [source({ charts: [chart('imported')] })] })
    ).toBe(true)
  })

  it('refuses anything a subscriber would throw on', () => {
    for (const bad of [
      undefined,
      null,
      'nope',
      [],
      {},
      { sources: [] },
      { busy: false },
      { busy: 'no', sources: [] },
      { busy: false, sources: 'none' },
      { busy: false, sources: [null] },
      { busy: false, sources: [{ ...source(), charts: undefined }] },
      { busy: false, sources: [{ ...source(), name: 7 }] },
      { busy: false, sources: [source({ charts: [null as unknown as ImportChartResult] })] },
      {
        busy: false,
        sources: [source({ charts: [{ ...chart('imported'), problems: undefined as never }] })]
      }
    ]) {
      expect(isImportSnapshot(bad), JSON.stringify(bad)).toBe(false)
    }
  })
})
