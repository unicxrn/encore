import { describe, expect, it } from 'vitest'
import { songKey } from './song-key'

const same = (a: [string, string], b: [string, string]): boolean =>
  songKey({ artist: a[0], name: a[1] }) === songKey({ artist: b[0], name: b[1] })

describe('songKey', () => {
  it('is one song however it is typed and whatever the chart is a version of', () => {
    expect(same(['blink-182', 'All The Small Things'], ['Blink 182', 'all the small things'])).toBe(
      true
    )
    expect(
      same(['Asking Alexandria', 'A Prophecy (RB3 version)'], ['Asking Alexandria', 'A Prophecy'])
    ).toBe(true)
    expect(same(['Bad Omens', 'V.A.N. (feat. Poppy)'], ['Bad Omens', 'V.A.N.'])).toBe(true)
    expect(same(['Rush', 'YYZ [2x Bass Pedal]'], ['Rush', '<color=#f00>YYZ</color>'])).toBe(true)
  })

  it('keeps different songs apart', () => {
    expect(same(['Rush', 'YYZ (Live)'], ['Rush', 'YYZ'])).toBe(false)
    expect(same(['Rush', 'Fear (Part I)'], ['Rush', 'Fear (Part II)'])).toBe(false)
    expect(same(['Rush', 'Limelight'], ['Yes', 'Limelight'])).toBe(false)
    // A title that is nothing but such a word is still a title.
    expect(same(['Rush', '(Version)'], ['Rush', '(Remastered)'])).toBe(false)
  })
})
