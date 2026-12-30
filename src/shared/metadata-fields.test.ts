import { describe, expect, it } from 'vitest'
import { BLANK_FIELD_NAMES, blankDetails, EDITABLE_INI_KEYS } from './metadata-fields'

const full = {
  name: 'YYZ',
  artist: 'Rush',
  album: 'Moving Pictures',
  genre: 'Prog',
  year: 1981,
  charter: 'Ann'
}

describe('which details a chart is missing', () => {
  it('is none for a chart that has all six', () => {
    expect(blankDetails(full)).toEqual([])
  })

  it('counts null, empty and spaces as blank', () => {
    expect(blankDetails({ ...full, album: null })).toHaveLength(1)
    expect(blankDetails({ ...full, album: '' })).toHaveLength(1)
    expect(blankDetails({ ...full, album: '  ' })).toHaveLength(1)
    expect(blankDetails({ ...full, year: null })).toHaveLength(1)
  })

  it('counts the text the scanner stores for a blank field as blank', () => {
    for (const key of EDITABLE_INI_KEYS) {
      expect(blankDetails({ ...full, [key]: BLANK_FIELD_NAMES[key] }), key).toHaveLength(1)
    }
    // Only in its own field: an artist who calls an album "Unknown Artist" has named it.
    expect(blankDetails({ ...full, album: BLANK_FIELD_NAMES.artist })).toEqual([])
  })
})
