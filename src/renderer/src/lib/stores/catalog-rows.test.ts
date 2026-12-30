import { describe, expect, it } from 'vitest'
import { ChartRecordSchema } from '../../../../shared/schemas'
import { isCatalogRow, isCatalogRowList } from './catalog-rows'

const row = (fields: Record<string, unknown> = {}): Record<string, unknown> => ({
  ...ChartRecordSchema.parse({
    path: '/lib/a',
    name: 'A',
    chartType: 'folder',
    folderHash: 'a',
    modifiedTime: 0
  }),
  ...fields
})

describe('isCatalogRow', () => {
  it('accepts a row main parsed', () => {
    expect(isCatalogRow(row())).toBe(true)
    expect(isCatalogRow(row({ chartType: 'sng', addedAt: 1_798_000_000_000 }))).toBe(true)
  })

  it('accepts a row with the optional text missing or null', () => {
    expect(isCatalogRow({ path: '/lib/a', chartType: 'folder' })).toBe(true)
    expect(isCatalogRow(row({ name: null, artist: null, charter: null }))).toBe(true)
  })

  const bad: [string, unknown][] = [
    ['nothing', undefined],
    ['null', null],
    ['a string', '/lib/a'],
    ['no path', row({ path: undefined })],
    ['an empty path', row({ path: '' })],
    ['a chart type nothing writes', row({ chartType: 'zip' })],
    ['a name that is a number', row({ name: 7 })],
    ['an artist that is an object', row({ artist: {} })],
    ['a charter that is a list', row({ charter: [] })],
    ['a cover that is a number', row({ albumArtMd5: 1 })],
    ['a checksum that is a number', row({ cloneHeroChecksum: 1 })],
    ['a date that is text', row({ addedAt: 'yesterday' })],
    ['a date that is not finite', row({ addedAt: Number.NaN })]
  ]
  for (const [what, value] of bad) {
    it(`refuses ${what}`, () => {
      expect(isCatalogRow(value)).toBe(false)
    })
  }
})

describe('isCatalogRowList', () => {
  it('accepts a list of rows, the empty one included', () => {
    expect(isCatalogRowList([])).toBe(true)
    expect(isCatalogRowList([row(), row({ path: '/lib/b' })])).toBe(true)
  })

  it('refuses a list with one bad row in it, and anything that is not a list', () => {
    expect(isCatalogRowList([row(), null])).toBe(false)
    expect(isCatalogRowList({ length: 0 })).toBe(false)
    expect(isCatalogRowList(undefined)).toBe(false)
  })
})
