import { describe, expect, it, vi } from 'vitest'
import type { ChartRecord } from '../../../shared/schemas'
import {
  CHOICE_LIMIT,
  PASTE_LINE_MAX,
  SEARCH_LIMIT,
  coreOf,
  fitOf,
  fold,
  heldKeys,
  matchLines,
  outcome,
  parsePaste,
  planAdd,
  rank,
  reviewRows,
  type Candidate,
  type Confidence,
  type LineMatch,
  type PastedLine,
  type ReviewRow,
  type RowStatus
} from './setlist-paste'

const chart = (name: string, artist: string, charter = 'Neversoft', path?: string): ChartRecord =>
  ({
    path: path ?? `/lib/${artist} - ${name} (${charter})`,
    chartType: 'folder',
    name,
    artist,
    charter,
    albumArtMd5: null,
    songLength: 200_000
  }) as unknown as ChartRecord

const one = (text: string): PastedLine => {
  const { lines } = parsePaste(text)
  expect(lines).toHaveLength(1)
  return lines[0]
}

/**
 * A stand-in for `catalog:query` that answers the way the catalog does: every word of the
 * search has to start some word of the title, the artist or the charter, case and accents aside.
 */
const library =
  (charts: ChartRecord[]) =>
  async (text: string, limit: number): Promise<unknown> => {
    const typed = fold(text).split(' ').filter(Boolean)
    return charts
      .filter((c) => {
        const words = fold(`${c.name} ${c.artist} ${c.charter}`).split(' ')
        return typed.every((t) => words.some((w) => w.startsWith(t)))
      })
      .slice(0, limit)
  }

const instantly = { pause: async (): Promise<void> => {} }

describe('parsePaste: which lines name a song', () => {
  it('reads one song per line and numbers them as pasted', () => {
    const { lines, over } = parsePaste('Foo Fighters - Everlong\nRush - YYZ')
    expect(lines.map((l) => [l.number, l.text])).toEqual([
      [1, 'Foo Fighters - Everlong'],
      [2, 'Rush - YYZ']
    ])
    expect(over).toBe(0)
  })

  it('skips blank lines and keeps the numbers of the lines around them', () => {
    const { lines } = parsePaste('\n\nEverlong\n   \n\t\nYYZ\n')
    expect(lines.map((l) => l.number)).toEqual([3, 6])
  })

  it('skips a line with no letter or digit in it', () => {
    expect(parsePaste('-----\n***\n \u2014 \n...\nEverlong').lines.map((l) => l.text)).toEqual([
      'Everlong'
    ])
  })

  it('reads Windows and old Mac line endings', () => {
    expect(parsePaste('Everlong\r\nYYZ\rPainkiller').lines.map((l) => l.text)).toEqual([
      'Everlong',
      'YYZ',
      'Painkiller'
    ])
  })

  it('answers nothing for nothing', () => {
    expect(parsePaste('')).toEqual({ lines: [], over: 0 })
    expect(parsePaste('   \n\n')).toEqual({ lines: [], over: 0 })
  })

  it('keeps the line as pasted beside the cleaned one', () => {
    const line = one('  12.   Foo Fighters   -  Everlong   4:10 ')
    expect(line.raw).toBe('12. Foo Fighters - Everlong 4:10')
    expect(line.text).toBe('Foo Fighters - Everlong')
  })

  it('reads five hundred lines, and every one of them', () => {
    const text = Array.from({ length: 500 }, (_, i) => `${i + 1}. Artist ${i} - Song ${i}`).join(
      '\n'
    )
    const { lines, over } = parsePaste(text)
    expect(lines).toHaveLength(500)
    expect(over).toBe(0)
    expect(lines[0].text).toBe('Artist 0 - Song 0')
    expect(lines[499].text).toBe('Artist 499 - Song 499')
    expect(lines[499].number).toBe(500)
  })

  it('stops reading at the cap and says how many it left', () => {
    const text = Array.from({ length: PASTE_LINE_MAX + 25 }, (_, i) => `Song ${i}`).join('\n')
    const { lines, over } = parsePaste(text)
    expect(lines).toHaveLength(PASTE_LINE_MAX)
    expect(over).toBe(25)
  })
})

describe('parsePaste: numbering, bullets and lengths', () => {
  const cleaned = (text: string): string[] => parsePaste(text).lines.map((l) => l.text)

  it('takes a number with a full stop or a bracket off the front', () => {
    expect(cleaned('1. Everlong\n12) YYZ\n(3) Painkiller\n#4. 505\n7.Hostage')).toEqual([
      'Everlong',
      'YYZ',
      'Painkiller',
      '505',
      'Hostage'
    ])
  })

  it('leaves a title that starts with a number alone', () => {
    expect(cleaned('505\n99 Luftballons\n1979\n1.21 Gigawatts\n7 Nation Army')).toEqual([
      '505',
      '99 Luftballons',
      '1979',
      '1.21 Gigawatts',
      '7 Nation Army'
    ])
  })

  // The number is taken once. Taking it twice turned "3. 99 Luftballons" into "Luftballons".
  it('takes the numbering off and leaves the number that is part of the title', () => {
    expect(cleaned('1. 505\n2. 99 Luftballons\n3. 7 Nation Army')).toEqual([
      '505',
      '99 Luftballons',
      '7 Nation Army'
    ])
  })

  it('does not read a year and a dash as numbering', () => {
    expect(cleaned('1979 - The Smashing Pumpkins')).toEqual(['1979 - The Smashing Pumpkins'])
  })

  it('reads bare numbers as numbering when the lines count upward', () => {
    expect(
      cleaned('1 Foo Fighters - Everlong\n2 Rush - YYZ\n3 505\n4 - Judas Priest - Painkiller')
    ).toEqual(['Foo Fighters - Everlong', 'Rush - YYZ', '505', 'Judas Priest - Painkiller'])
  })

  it('does not read bare numbers as numbering when they do not count', () => {
    expect(cleaned('7 Nation Army\n99 Luftballons\n505 Live')).toEqual([
      '7 Nation Army',
      '99 Luftballons',
      '505 Live'
    ])
  })

  it('takes bullets off the front', () => {
    expect(cleaned('- Everlong\n* YYZ\n\u2022 Painkiller\n\u2013 505\n> Hostage')).toEqual([
      'Everlong',
      'YYZ',
      'Painkiller',
      '505',
      'Hostage'
    ])
  })

  it('takes a length off the end, bare, bracketed or after a dash', () => {
    expect(
      cleaned(
        'Everlong 4:10\nYYZ (4:25)\nPainkiller [6:06]\nRush - 2112 - 20:33\nTool - Lateralus 1:02:03'
      )
    ).toEqual(['Everlong', 'YYZ', 'Painkiller', 'Rush - 2112', 'Tool - Lateralus'])
  })

  it('keeps a title that is a time', () => {
    expect(cleaned('4:20')).toEqual(['4:20'])
  })

  it('takes quotes off a title, straight and curly', () => {
    expect(one('"Everlong"').readings[0].title).toBe('Everlong')
    expect(one('\u201cEverlong\u201d by Foo Fighters').readings[0]).toEqual({
      title: 'Everlong',
      artist: 'Foo Fighters'
    })
  })

  it('reads a non-breaking space as a space', () => {
    expect(one('Foo\u00a0Fighters\u00a0-\u00a0Everlong').readings[0]).toEqual({
      artist: 'Foo Fighters',
      title: 'Everlong'
    })
  })
})

describe('parsePaste: how a line is read', () => {
  it('reads Artist - Title, and Title - Artist as the second guess', () => {
    expect(one('Foo Fighters - Everlong').readings).toEqual([
      { artist: 'Foo Fighters', title: 'Everlong' },
      { artist: 'Everlong', title: 'Foo Fighters' }
    ])
  })

  it('splits on an en dash, an em dash, a bar and a tilde', () => {
    for (const mark of [' \u2013 ', ' \u2014 ', '\u2014', ' | ', ' ~ ', ' -- ']) {
      expect(one(`Rush${mark}YYZ`).readings[0], mark).toEqual({ artist: 'Rush', title: 'YYZ' })
    }
  })

  it('does not split a hyphen inside a name', () => {
    expect(one('Blink-182 - All the Small Things').readings[0]).toEqual({
      artist: 'Blink-182',
      title: 'All the Small Things'
    })
    expect(one('Jay-Z').readings).toEqual([{ title: 'Jay-Z', artist: null }])
  })

  it('reads Title by Artist, and keeps the whole line as a title too', () => {
    expect(one('Everlong by Foo Fighters').readings).toEqual([
      { title: 'Everlong', artist: 'Foo Fighters' },
      { title: 'Everlong by Foo Fighters', artist: null }
    ])
  })

  it('splits at the last by, so a title with one in it survives', () => {
    expect(one('Stand by Me by Ben E. King').readings[0]).toEqual({
      title: 'Stand by Me',
      artist: 'Ben E. King'
    })
  })

  it('reads By in any case', () => {
    expect(one('Everlong BY Foo Fighters').readings[0]).toEqual({
      title: 'Everlong',
      artist: 'Foo Fighters'
    })
  })

  it('reads a bare title as a title', () => {
    expect(one('Everlong').readings).toEqual([{ title: 'Everlong', artist: null }])
  })

  it('reads tab-separated columns, dropping a row number and a length', () => {
    const line = one('4\tGorillaz\tFeel Good Inc.\tDemon Days\t3:41')
    expect(line.readings).toEqual([
      { artist: 'Gorillaz', title: 'Feel Good Inc.' },
      { artist: 'Feel Good Inc.', title: 'Gorillaz' }
    ])
    expect(line.text).toBe('Gorillaz - Feel Good Inc.')
  })

  it('reads a tab row with one column left as a plain line', () => {
    expect(one('3\tFoo Fighters - Everlong\t4:10').readings[0]).toEqual({
      artist: 'Foo Fighters',
      title: 'Everlong'
    })
  })

  it('offers the middle part as the title when a line has three', () => {
    expect(one('Queen - Radio Ga Ga - Live at Wembley').readings).toEqual([
      { artist: 'Queen', title: 'Radio Ga Ga - Live at Wembley' },
      { artist: 'Radio Ga Ga - Live at Wembley', title: 'Queen' },
      { artist: 'Queen', title: 'Radio Ga Ga' }
    ])
  })
})

describe('parsePaste: what the catalog is asked', () => {
  it('asks for every word first, then the title alone', () => {
    expect(one('Foo Fighters - Everlong').queries).toEqual([
      'Foo Fighters Everlong',
      'Everlong',
      'Foo Fighters'
    ])
  })

  // The catalog ANDs the words, so the swapped reading's search is the same search.
  it('does not ask the same words twice in another order', () => {
    const queries = one('Rush - YYZ').queries
    expect(queries.filter((q) => q.includes('Rush') && q.includes('YYZ'))).toHaveLength(1)
  })

  it('leaves the word by out of the search for Title by Artist', () => {
    expect(one('Everlong by Foo Fighters').queries[0]).toBe('Foo Fighters Everlong')
  })

  it('asks again without a guest credit and a release note', () => {
    expect(one('Santana feat. Rob Thomas - Smooth (Remastered 1999)').queries).toEqual([
      'Santana feat. Rob Thomas Smooth (Remastered 1999)',
      'Santana Smooth',
      'Smooth',
      'Santana'
    ])
  })

  it('drops a term that is only punctuation and keeps punctuation inside a word', () => {
    expect(one('AC/DC & Friends - T.N.T.').queries[0]).toBe('AC/DC Friends T.N.T.')
  })

  it('takes a double quote out of a term, which would end the phrase main builds', () => {
    expect(one('Say "Hello" Loudly').queries[0]).toBe('Say Hello Loudly')
  })

  it('always has something to ask', () => {
    const text = ['Everlong', 'a - b', 'x by y', '1. z', '(Live)', 'feat. Somebody'].join('\n')
    for (const line of parsePaste(text).lines) {
      expect(line.queries.length, line.raw).toBeGreaterThan(0)
      expect(line.queries.every((q) => q.trim() !== '')).toBe(true)
    }
  })
})

describe('fold and coreOf', () => {
  it('folds case, accents, punctuation and the ampersand', () => {
    expect(fold('Motörhead')).toBe('motorhead')
    expect(fold('BEYONCÉ')).toBe('beyonce')
    expect(fold('Chop Suey!')).toBe('chop suey')
    expect(fold('Guns N\u2019 Roses')).toBe('guns n roses')
    expect(fold("Don't Stop")).toBe('dont stop')
    expect(fold('Simon & Garfunkel')).toBe('simon and garfunkel')
    expect(fold('  AC/DC  ')).toBe('ac dc')
  })

  it('reads a marked-up name by the text on screen', () => {
    expect(fold('<color=#8200f3>SirMonkfish</color>')).toBe('sirmonkfish')
  })

  it('answers the empty string for nothing', () => {
    expect(fold(null)).toBe('')
    expect(fold(undefined)).toBe('')
  })

  it('takes release notes and guest credits off', () => {
    expect(coreOf('Everlong (Acoustic)')).toBe('Everlong')
    expect(coreOf('Smooth [Remastered 1999]')).toBe('Smooth')
    expect(coreOf('Santana feat. Rob Thomas')).toBe('Santana')
    expect(coreOf('Santana ft Rob Thomas')).toBe('Santana')
    expect(coreOf('Santana Featuring Rob Thomas')).toBe('Santana')
    expect(coreOf('Smooth (feat. Rob Thomas)')).toBe('Smooth')
  })

  it('keeps a title that would otherwise be nothing', () => {
    expect(coreOf('(Live)')).toBe('(Live)')
    expect(coreOf('No Mean Feat')).toBe('No Mean Feat')
  })
})

describe('fitOf: how sure a match is', () => {
  it('is exact when the title and the artist are the line`s'.replace('`', "'"), () => {
    expect(
      fitOf(one('Foo Fighters - Everlong'), chart('Everlong', 'Foo Fighters'))?.confidence
    ).toBe('exact')
  })

  it('is exact either way round', () => {
    expect(
      fitOf(one('Everlong - Foo Fighters'), chart('Everlong', 'Foo Fighters'))?.confidence
    ).toBe('exact')
  })

  it('is exact whatever the case and the accents', () => {
    expect(
      fitOf(one('motorhead - ACE OF SPADES'), chart('Ace of Spades', 'Motörhead'))?.confidence
    ).toBe('exact')
    expect(fitOf(one('Beyoncé - Halo'), chart('Halo', 'Beyonce'))?.confidence).toBe('exact')
  })

  it('is exact for a bare title that is the chart`s title'.replace('`', "'"), () => {
    expect(fitOf(one('Stand by Me'), chart('Stand by Me', 'Ben E. King'))?.confidence).toBe('exact')
  })

  it('is exact across a guest credit and a release note', () => {
    const line = one('Santana feat. Rob Thomas - Smooth (Remastered 1999)')
    expect(fitOf(line, chart('Smooth', 'Santana'))?.confidence).toBe('exact')
    expect(
      fitOf(one('Santana - Smooth'), chart('Smooth (feat. Rob Thomas)', 'Santana'))?.confidence
    ).toBe('exact')
  })

  it('is exact when the chart credits the artist with a guest', () => {
    expect(
      fitOf(one('Santana - Smooth'), chart('Smooth', 'Santana feat. Rob Thomas'))?.confidence
    ).toBe('exact')
  })

  // A note on the line is noise from wherever the list was copied. A note on the chart says
  // which take the chart is, and a line that does not ask for that take only nearly matches.
  it('is close when the chart is a named take the line did not ask for', () => {
    const line = one('Foo Fighters - Everlong')
    expect(fitOf(line, chart('Everlong (Acoustic)', 'Foo Fighters'))?.confidence).toBe('close')
    expect(fitOf(line, chart('Everlong [Live at Wembley]', 'Foo Fighters'))?.confidence).toBe(
      'close'
    )
    expect(
      fitOf(one('Foo Fighters - Everlong (Acoustic)'), chart('Everlong (Acoustic)', 'Foo Fighters'))
        ?.confidence
    ).toBe('exact')
    expect(
      fitOf(one('Foo Fighters - Everlong (Remastered)'), chart('Everlong', 'Foo Fighters'))
        ?.confidence
    ).toBe('exact')
  })

  it('is close when one title is the start of the other', () => {
    expect(
      fitOf(one('Foo Fighters - Everlong'), chart('Everlong Acoustic Version', 'Foo Fighters'))
        ?.confidence
    ).toBe('close')
  })

  it('is close for artist and title run together with no separator', () => {
    expect(fitOf(one('Foo Fighters Everlong'), chart('Everlong', 'Foo Fighters'))?.confidence).toBe(
      'close'
    )
  })

  // What a cover looks like: the song, by somebody else.
  it('is weak when the title fits and the artist is somebody else', () => {
    expect(
      fitOf(one('Foo Fighters - Everlong'), chart('Everlong', 'Covers R Us'))?.confidence
    ).toBe('weak')
  })

  // The catalog finds words anywhere. Another song by the same artist is not a match.
  it('is nothing at all when the title is another title', () => {
    expect(fitOf(one('Foo Fighters - Everlong'), chart('Monkey Wrench', 'Foo Fighters'))).toBeNull()
    expect(fitOf(one('Greatest Hits'), chart('Everlong', 'Foo Fighters'))).toBeNull()
  })

  it('does not take part of a word for a title', () => {
    expect(fitOf(one('Ever'), chart('Everlong', 'Foo Fighters'))).toBeNull()
  })

  it('scores the same title higher with the artist than without', () => {
    const line = one('Foo Fighters - Everlong')
    const right = fitOf(line, chart('Everlong', 'Foo Fighters'))
    const cover = fitOf(line, chart('Everlong', 'Covers R Us'))
    expect(right?.score).toBeGreaterThan(cover?.score ?? Infinity)
  })
})

describe('rank: the charts one answer offers', () => {
  const line = one('Foo Fighters - Everlong')

  it('puts the surest first, whatever order the catalog sent', () => {
    const found = rank(line, [
      chart('Everlong', 'Covers R Us'),
      chart('Everlong (Acoustic)', 'Foo Fighters', 'A'),
      chart('Everlong', 'Foo Fighters', 'B')
    ])
    expect(found.map((c) => [c.record.charter, c.confidence])).toEqual([
      ['B', 'exact'],
      ['A', 'close'],
      ['Neversoft', 'weak']
    ])
  })

  // Sureness before score: a full title by the wrong artist outscores half a title by the right
  // one with a looser artist, and must still come second.
  it('puts a chart worth ticking above one that is not, even when it scores lower', () => {
    const found = rank(one('Foo Fighters - Everlong'), [
      chart('Everlong', 'Covers R Us'),
      chart('Everlong Live', 'Foo Fighters and Friends', 'A')
    ])
    expect(found.map((c) => c.confidence)).toEqual(['close', 'weak'])
    expect(found[0].score).toBeLessThan(found[1].score)
  })

  it('keeps the catalog order between charts that fit equally', () => {
    const found = rank(line, [
      chart('Everlong', 'Foo Fighters', 'Zed'),
      chart('Everlong', 'Foo Fighters', 'Alpha'),
      chart('Everlong', 'Foo Fighters', 'Mid')
    ])
    expect(found.map((c) => c.record.charter)).toEqual(['Zed', 'Alpha', 'Mid'])
  })

  it('offers two copies of one chart once', () => {
    const found = rank(line, [
      chart('Everlong', 'Foo Fighters', 'Neversoft', '/lib/a'),
      chart('EVERLONG', 'Foo Fighters', 'Neversoft', '/lib/b')
    ])
    expect(found).toHaveLength(1)
    expect(found[0].record.path).toBe('/lib/a')
  })

  it('leaves out a chart with no name of its own, which no setlist can hold', () => {
    expect(rank(one('Foo Fighters'), [chart('', 'Foo Fighters')])).toEqual([])
  })

  it('leaves out other songs by the same artist', () => {
    expect(
      rank(line, [chart('Monkey Wrench', 'Foo Fighters'), chart('Best of You', 'Foo Fighters')])
    ).toEqual([])
  })

  it('offers no more than the chooser holds', () => {
    const many = Array.from({ length: 30 }, (_, i) => chart('Everlong', 'Foo Fighters', `C${i}`))
    expect(rank(line, many)).toHaveLength(CHOICE_LIMIT)
  })

  it('answers nothing for an answer that is not a list, and skips rows that are not charts', () => {
    expect(rank(line, undefined)).toEqual([])
    expect(rank(line, 'nope')).toEqual([])
    expect(rank(line, { length: 3 })).toEqual([])
    const found = rank(line, [null, 7, { name: 'Everlong' }, chart('Everlong', 'Foo Fighters')])
    expect(found).toHaveLength(1)
  })
})

describe('matchLines', () => {
  const LIB = [
    chart('Everlong', 'Foo Fighters'),
    chart('Everlong', 'Foo Fighters', 'Harmonix'),
    chart('Monkey Wrench', 'Foo Fighters'),
    chart('YYZ', 'Rush'),
    chart('Ace of Spades', 'Motörhead'),
    chart('Smooth', 'Santana'),
    chart('Hurt', 'Johnny Cash'),
    chart('Stand by Me', 'Ben E. King')
  ]

  const run = (text: string, charts = LIB): Promise<LineMatch[]> =>
    matchLines(parsePaste(text).lines, library(charts), instantly)

  it('matches each line to its chart, in the order pasted', async () => {
    const matches = await run('Rush - YYZ\nMotorhead - Ace of Spades\nStand by Me by Ben E. King')
    expect(matches.map((m) => m.candidates[0]?.record.name)).toEqual([
      'YYZ',
      'Ace of Spades',
      'Stand by Me'
    ])
    expect(matches.every((m) => m.candidates[0]?.confidence === 'exact')).toBe(true)
  })

  it('offers every chart of the song and says the pick was a tie', async () => {
    const [match] = await run('Foo Fighters - Everlong')
    expect(match.candidates.map((c) => c.record.charter)).toEqual(['Neversoft', 'Harmonix'])
    expect(match.tied).toBe(true)
  })

  it('does not call one chart a tie', async () => {
    const [match] = await run('Rush - YYZ')
    expect(match.candidates).toHaveLength(1)
    expect(match.tied).toBe(false)
  })

  it('finds nothing for a song the library does not hold, even by an artist it does', async () => {
    const [match] = await run('Foo Fighters - The Pretender')
    expect(match.candidates).toEqual([])
  })

  it('falls back to the search without the guest credit', async () => {
    const [match] = await run('Santana feat. Rob Thomas - Smooth (Remastered 1999)')
    expect(match.candidates[0]?.record.name).toBe('Smooth')
    expect(match.candidates[0]?.confidence).toBe('exact')
  })

  it('offers a cover unticked: found by the title alone, by somebody else', async () => {
    const [match] = await run('Nine Inch Nails - Hurt')
    expect(match.candidates[0]?.record.artist).toBe('Johnny Cash')
    expect(match.candidates[0]?.confidence).toBe('weak')
    expect(reviewRows([match], new Set())[0].ticked).toBe(false)
  })

  it('stops asking once a search has found a chart worth ticking', async () => {
    const search = vi.fn(library(LIB))
    await matchLines(parsePaste('Rush - YYZ').lines, search, instantly)
    expect(search).toHaveBeenCalledTimes(1)
    expect(search).toHaveBeenCalledWith('Rush YYZ', SEARCH_LIMIT)
  })

  it('asks every search a line has before calling it not found', async () => {
    const search = vi.fn(library(LIB))
    const lines = parsePaste('Nobody - Nothing').lines
    await matchLines(lines, search, instantly)
    expect(search.mock.calls.map((c) => c[0])).toEqual(lines[0].queries)
  })

  it('asks once for a song listed twice', async () => {
    const search = vi.fn(library(LIB))
    const matches = await matchLines(
      parsePaste('Rush - YYZ\nYYZ - Rush\nrush - yyz').lines,
      search,
      instantly
    )
    expect(search).toHaveBeenCalledTimes(1)
    expect(matches.map((m) => m.candidates[0]?.record.name)).toEqual(['YYZ', 'YYZ', 'YYZ'])
  })

  it('asks one search at a time', async () => {
    let inFlight = 0
    let most = 0
    const base = library(LIB)
    const search = async (text: string, limit: number): Promise<unknown> => {
      inFlight++
      most = Math.max(most, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 1))
      inFlight--
      return base(text, limit)
    }
    await matchLines(
      parsePaste('Rush - YYZ\nSantana - Smooth\nJohnny Cash - Hurt').lines,
      search,
      instantly
    )
    expect(most).toBe(1)
  })

  it('pauses every few lines and not after the last', async () => {
    const pause = vi.fn(async () => {})
    const text = Array.from({ length: 20 }, (_, i) => `Song ${i}`).join('\n')
    await matchLines(parsePaste(text).lines, library([]), { pause, every: 5 })
    expect(pause).toHaveBeenCalledTimes(3)
  })

  it('says how far it has got after every line', async () => {
    const onProgress = vi.fn()
    await matchLines(parsePaste('Rush - YYZ\nSantana - Smooth').lines, library(LIB), {
      ...instantly,
      onProgress
    })
    expect(onProgress.mock.calls).toEqual([
      [1, 2],
      [2, 2]
    ])
  })

  it('stops when told to and answers what it has', async () => {
    let done = 0
    const matches = await matchLines(
      parsePaste('Rush - YYZ\nSantana - Smooth\nJohnny Cash - Hurt').lines,
      library(LIB),
      { ...instantly, onProgress: (n) => (done = n), stopped: () => done >= 2 }
    )
    expect(matches).toHaveLength(2)
  })

  // A paste half matched against a catalog that stopped answering would list the rest as not in
  // the library, which nothing has checked.
  it('fails as a whole when a search fails', async () => {
    const search = vi
      .fn()
      .mockResolvedValueOnce([chart('YYZ', 'Rush')])
      .mockRejectedValueOnce(new Error('The catalog is closed'))
    await expect(
      matchLines(parsePaste('Rush - YYZ\nSantana - Smooth').lines, search, instantly)
    ).rejects.toThrow('The catalog is closed')
  })

  it('treats an answer that is not a list as nothing found, and goes on', async () => {
    const search = vi.fn().mockResolvedValue(undefined)
    const matches = await matchLines(parsePaste('Rush - YYZ').lines, search, instantly)
    expect(matches[0].candidates).toEqual([])
  })

  it('matches five hundred lines in order, with one search each', async () => {
    const charts = Array.from({ length: 500 }, (_, i) => chart(`Song${i}x`, `Artist${i}x`))
    const text = charts.map((c, i) => `${i + 1}. ${c.artist} - ${c.name}  3:2${i % 10}`).join('\n')
    const base = library(charts)
    const search = vi.fn(base)
    const pause = vi.fn(async () => {})
    const matches = await matchLines(parsePaste(text).lines, search, { pause })
    expect(matches).toHaveLength(500)
    expect(matches.map((m) => m.candidates[0]?.record.name)).toEqual(charts.map((c) => c.name))
    expect(search).toHaveBeenCalledTimes(500)
    expect(pause.mock.calls.length).toBeGreaterThan(50)
  })
})

describe('reviewRows and planAdd', () => {
  const candidate = (name: string, confidence: Confidence = 'exact', charter = 'N'): Candidate => {
    const record = chart(name, 'Artist', charter)
    return {
      key: `${name.toLowerCase()}\0artist\0${charter.toLowerCase()}`,
      record,
      score: 100,
      confidence
    }
  }
  const match = (number: number, ...candidates: Candidate[]): LineMatch => ({
    line: { number, raw: `line ${number}`, text: `line ${number}`, readings: [], queries: [] },
    candidates,
    tied: false
  })
  const none = new Set<string>()

  it('opens with the best match chosen and ticked', () => {
    const rows = reviewRows([match(1, candidate('A'), candidate('A', 'exact', 'Other'))], none)
    expect(rows[0]).toMatchObject({ chosen: 0, ticked: true })
  })

  it('opens a close match ticked and a weak one unticked', () => {
    const rows = reviewRows(
      [match(1, candidate('A', 'close')), match(2, candidate('B', 'weak'))],
      none
    )
    expect(rows.map((r) => r.ticked)).toEqual([true, false])
  })

  it('opens a line with no match unticked', () => {
    expect(reviewRows([match(1)], none)[0].ticked).toBe(false)
  })

  // A line whose song is already on the list is marked and left alone, and stays unticked if
  // the user picks another charter's chart of it.
  it('opens a chart the setlist already holds unticked', () => {
    const a = candidate('A', 'exact', 'One')
    const rows = reviewRows(
      [match(1, a, candidate('A', 'exact', 'Two')), match(2, candidate('B'))],
      new Set([a.key])
    )
    expect(rows.map((r) => r.ticked)).toEqual([false, true])
    rows[0].chosen = 1
    expect(planAdd(rows, new Set([a.key])).statuses).toEqual(['off', 'add'])
  })

  it('reads the charts a setlist holds by the identity a candidate carries', () => {
    const [found] = rank(one('Foo Fighters - Everlong'), [chart('Everlong', 'Foo Fighters')])
    const keys = heldKeys([{ name: 'EVERLONG', artist: 'foo fighters', charter: 'Neversoft' }])
    expect(keys.has(found.key)).toBe(true)
    expect(
      heldKeys([{ name: 'Everlong', artist: 'Foo Fighters', charter: 'Other' }]).has(found.key)
    ).toBe(false)
  })

  it('adds the ticked matches in the order pasted', () => {
    const rows = reviewRows(
      [match(1, candidate('C')), match(2, candidate('A')), match(3, candidate('B'))],
      none
    )
    const plan = planAdd(rows, none)
    expect(plan.add.map((r) => r.name)).toEqual(['C', 'A', 'B'])
    expect(plan.statuses).toEqual(['add', 'add', 'add'])
    expect(plan.counts).toEqual({ add: 3, off: 0, held: 0, repeat: 0, none: 0 })
  })

  // The guard the whole feature rests on. A row with no match has nothing to add, whatever its
  // tick says.
  it('never adds a line that matched nothing, ticked or not', () => {
    const rows: ReviewRow[] = [
      { match: match(1), chosen: 0, ticked: true },
      { match: match(2, candidate('A')), chosen: 0, ticked: true },
      { match: match(3), chosen: 4, ticked: true }
    ]
    const plan = planAdd(rows, none)
    expect(plan.add.map((r) => r.name)).toEqual(['A'])
    expect(plan.statuses).toEqual(['none', 'add', 'none'])
    expect(plan.counts.none).toBe(2)
  })

  it('leaves out what the user unticked', () => {
    const rows = reviewRows([match(1, candidate('A')), match(2, candidate('B'))], none)
    rows[0].ticked = false
    const plan = planAdd(rows, none)
    expect(plan.add.map((r) => r.name)).toEqual(['B'])
    expect(plan.statuses).toEqual(['off', 'add'])
  })

  it('adds the chart that was chosen, not the first one offered', () => {
    const rows = reviewRows(
      [match(1, candidate('A', 'exact', 'One'), candidate('A', 'exact', 'Two'))],
      none
    )
    rows[0].chosen = 1
    expect(planAdd(rows, none).add.map((r) => r.charter)).toEqual(['Two'])
  })

  it('falls back to the first chart when the choice points at nothing', () => {
    const rows = reviewRows([match(1, candidate('A', 'exact', 'One'))], none)
    rows[0].chosen = 9
    expect(planAdd(rows, none).add.map((r) => r.charter)).toEqual(['One'])
  })

  it('marks a chart the setlist already holds and does not add it, ticked or not', () => {
    const a = candidate('A')
    const rows = reviewRows([match(1, a), match(2, candidate('B'))], none)
    const plan = planAdd(rows, new Set([a.key]))
    expect(plan.statuses).toEqual(['held', 'add'])
    expect(plan.add.map((r) => r.name)).toEqual(['B'])
  })

  it(
    'judges held by the chart chosen, so another charter`s chart can still go in'.replace('`', "'"),
    () => {
      const one = candidate('A', 'exact', 'One')
      const rows = reviewRows([match(1, one, candidate('A', 'exact', 'Two'))], none)
      expect(planAdd(rows, new Set([one.key])).statuses).toEqual(['held'])
      rows[0].chosen = 1
      expect(planAdd(rows, new Set([one.key])).statuses).toEqual(['add'])
    }
  )

  it('adds a chart listed twice once, at its first place, and says which line has it', () => {
    const rows = reviewRows(
      [match(4, candidate('A')), match(7, candidate('B')), match(9, candidate('A'))],
      none
    )
    const plan = planAdd(rows, none)
    expect(plan.add.map((r) => r.name)).toEqual(['A', 'B'])
    expect(plan.statuses).toEqual(['add', 'add', 'repeat'])
    expect(plan.repeatOf).toEqual([null, null, 4])
  })

  it('lets the second listing in when the first is unticked', () => {
    const rows = reviewRows([match(4, candidate('A')), match(9, candidate('A'))], none)
    rows[0].ticked = false
    const plan = planAdd(rows, none)
    expect(plan.statuses).toEqual(['off', 'add'])
    expect(plan.add).toHaveLength(1)
  })

  it('counts every row exactly once', () => {
    const a = candidate('A')
    const rows = reviewRows(
      [
        match(1, a),
        match(2, candidate('B')),
        match(3, candidate('B')),
        match(4),
        match(5, candidate('C', 'weak'))
      ],
      none
    )
    const plan = planAdd(rows, new Set([a.key]))
    expect(plan.counts).toEqual({ add: 1, off: 1, held: 1, repeat: 1, none: 1 })
    expect(Object.values(plan.counts).reduce((x, y) => x + y, 0)).toBe(rows.length)
  })

  it('plans five hundred rows in order', () => {
    const rows = reviewRows(
      Array.from({ length: 500 }, (_, i) =>
        i % 10 === 3 ? match(i + 1) : match(i + 1, candidate(`S${i}`))
      ),
      none
    )
    const plan = planAdd(rows, none)
    expect(plan.add).toHaveLength(450)
    expect(plan.counts.none).toBe(50)
    expect(plan.add.map((r) => r.name)).toEqual(
      Array.from({ length: 500 }, (_, i) => i)
        .filter((i) => i % 10 !== 3)
        .map((i) => `S${i}`)
    )
  })
})

describe('outcome', () => {
  const counts = (over: Partial<Record<RowStatus, number>>): Record<RowStatus, number> => ({
    add: 0,
    off: 0,
    held: 0,
    repeat: 0,
    none: 0,
    ...over
  })

  it('says how many went in and to which setlist', () => {
    expect(outcome('Friday night', 37, counts({ add: 37 }))).toBe(
      'Added 37 charts to Friday night.'
    )
    expect(outcome('Friday night', 1, counts({ add: 1 }))).toBe('Added 1 chart to Friday night.')
  })

  it('says how many lines matched nothing and were left out', () => {
    expect(outcome('F', 3, counts({ add: 3, none: 5 }))).toBe(
      'Added 3 charts to F. Left out: 5 lines matched nothing in your library and stay in Paste a list.'
    )
    expect(outcome('F', 3, counts({ add: 3, none: 1 }))).toContain(
      '1 line matched nothing in your library and stays in Paste a list.'
    )
  })

  it('lists every reason something was left out', () => {
    expect(outcome('F', 2, counts({ add: 2, none: 1, held: 2, repeat: 3, off: 4 }))).toBe(
      'Added 2 charts to F. Left out: 1 line matched nothing in your library and stays in Paste a list, 2 already in the setlist, 3 listed twice, 4 you left unticked.'
    )
  })

  // What main reports the setlist gained, not what was asked for.
  it('says so when fewer went in than were meant to', () => {
    expect(outcome('F', 240, counts({ add: 500 }))).toBe(
      'Added 240 charts to F. 260 charts did not go in.'
    )
  })
})
