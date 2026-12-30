import { describe, expect, it } from 'vitest'
import { assertNoCollisions, collisionKey, safeEntrySegments } from './entry-name'
import { ImportRefused } from './refusal'

const refusal = (run: () => unknown): string | null => {
  try {
    run()
    return null
  } catch (err) {
    if (err instanceof ImportRefused) return err.code
    throw err
  }
}

describe('safeEntrySegments', () => {
  it('splits an ordinary name into its folders and file', () => {
    expect(safeEntrySegments('Pack/Artist - Song/notes.chart')).toEqual([
      'Pack',
      'Artist - Song',
      'notes.chart'
    ])
  })

  it('reads a backslash as a separator on every platform', () => {
    // The Linux case is the one that matters: without this the name would be one file called
    // `Pack\Song\notes.chart` here and three path segments on Windows.
    for (const platform of ['linux', 'darwin', 'win32'] as const) {
      expect(safeEntrySegments('Pack\\Song\\notes.chart', platform)).toEqual([
        'Pack',
        'Song',
        'notes.chart'
      ])
    }
  })

  it('drops the segments that say nothing', () => {
    expect(safeEntrySegments('./Pack//Song/./notes.chart')).toEqual(['Pack', 'Song', 'notes.chart'])
    expect(safeEntrySegments('./')).toEqual([])
    expect(safeEntrySegments('')).toEqual([])
  })

  it.each([
    ['../escape.txt'],
    ['../../../../etc/cron.d/x'],
    ['Pack/../../escape.txt'],
    // Stays inside once resolved, and is refused all the same.
    ['Pack/../other.txt'],
    ['..\\escape.txt'],
    ['Pack\\..\\..\\escape.txt'],
    ['..']
  ])('refuses a name that climbs: %s', (name) => {
    expect(refusal(() => safeEntrySegments(name))).toBe('unsafe-name')
  })

  it.each([
    ['/etc/passwd'],
    ['\\Windows\\System32\\x.dll'],
    ['//server/share/x'],
    ['\\\\server\\share\\x'],
    ['C:\\Users\\x\\Startup\\a.bat'],
    ['C:/Users/x'],
    ['c:relative.txt']
  ])('refuses an absolute path, in any spelling: %s', (name) => {
    expect(refusal(() => safeEntrySegments(name))).toBe('unsafe-name')
  })

  it.each([['song.ini\0.txt'], ['notes\n.chart'], ['a/b\x07c'], ['del\x7f']])(
    'refuses a control character: %j',
    (name) => {
      expect(refusal(() => safeEntrySegments(name))).toBe('unsafe-name')
    }
  )

  it('keeps a name that only looks odd', () => {
    // Dots that are not a whole segment are a file name, not a climb.
    expect(safeEntrySegments('Pack/..hidden/...and more/a..b')).toEqual([
      'Pack',
      '..hidden',
      '...and more',
      'a..b'
    ])
    // Legal on Linux and macOS, where a chart folder really can be called this.
    expect(safeEntrySegments('What? - Why: A Song/notes.chart', 'linux')).toEqual([
      'What? - Why: A Song',
      'notes.chart'
    ])
  })

  it.each([
    // An alternate data stream of song.ini, not a file of its own.
    ['Song/song.ini:hidden'],
    // Windows drops the trailing dot and the trailing space, so each of these IS song.ini.
    ['Song/song.ini.'],
    ['Song/song.ini '],
    // Devices. The extension does not save them.
    ['Song/nul'],
    ['Song/CON.txt'],
    ['Song/com1'],
    ['Song/what?.ogg'],
    ['Song/a<b']
  ])('on Windows, refuses a name the filesystem would write somewhere else: %s', (name) => {
    expect(refusal(() => safeEntrySegments(name, 'win32'))).toBe('unsafe-name')
  })
})

describe('collisionKey', () => {
  it('is one key for names that differ only by case or Unicode form', () => {
    expect(collisionKey(['Song', 'Notes.Chart'])).toBe(collisionKey(['song', 'notes.chart']))
    // "é" as one code point and as "e" plus a combining accent.
    expect(collisionKey(['Caf\u00e9'])).toBe(collisionKey(['Cafe\u0301']))
    expect(collisionKey(['a', 'b'])).not.toBe(collisionKey(['a', 'c']))
  })
})

describe('assertNoCollisions', () => {
  const entry = (
    name: string,
    directory = false
  ): { segments: string[]; directory: boolean; name: string } => ({
    name,
    directory,
    segments: safeEntrySegments(name)
  })

  it('accepts a pack whose charts share a parent folder', () => {
    expect(() =>
      assertNoCollisions([
        entry('Pack/', true),
        entry('Pack/A/notes.chart'),
        entry('Pack/A/song.ini'),
        entry('Pack/B/notes.chart'),
        entry('Pack/B/song.ini')
      ])
    ).not.toThrow()
  })

  it('refuses the same name twice', () => {
    expect(
      refusal(() => assertNoCollisions([entry('Song/song.ini'), entry('Song/song.ini')]))
    ).toBe('name-collision')
  })

  it('refuses two files that differ only by case', () => {
    expect(
      refusal(() => assertNoCollisions([entry('Song/song.ini'), entry('Song/Song.INI')]))
    ).toBe('name-collision')
  })

  it('refuses two files that differ only by Unicode form', () => {
    expect(
      refusal(() => assertNoCollisions([entry('Caf\u00e9/song.ini'), entry('Cafe\u0301/song.ini')]))
    ).toBe('name-collision')
  })

  it('refuses two folders that differ only by case, even with different files in them', () => {
    // Two half charts on this disk, one whole chart on a case-insensitive one.
    expect(
      refusal(() => assertNoCollisions([entry('Song/notes.chart'), entry('song/song.ini')]))
    ).toBe('name-collision')
  })

  it('refuses a file where another entry needs a folder, in either order', () => {
    expect(refusal(() => assertNoCollisions([entry('a'), entry('a/b')]))).toBe('name-collision')
    expect(refusal(() => assertNoCollisions([entry('a/b'), entry('a')]))).toBe('name-collision')
    expect(refusal(() => assertNoCollisions([entry('a'), entry('A/', true)]))).toBe(
      'name-collision'
    )
  })
})
