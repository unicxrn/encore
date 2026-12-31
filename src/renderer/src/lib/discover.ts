import { stripRichText } from '../../../shared/format'
import { emptyAdvanced, type AdvancedQuery } from './api/advanced'
import type { ChartData, SearchParams } from './api/enchor'

/**
 * What Discover offers, and what each offer asks Chorus Encore for.
 *
 * Nothing here makes a request. Chorus has no ratings and no download counts, so nothing on the
 * page claims a chart is good: the ready-made lists are bands people know, and the rest is a
 * random draw out of what matches.
 */

export const PARTS = [
  { id: 'guitar', label: 'Guitar' },
  { id: 'bass', label: 'Bass' },
  { id: 'drums', label: 'Drums' },
  { id: 'keys', label: 'Keys' }
] as const
export type Part = (typeof PARTS)[number]['id']

export const LEVELS = [
  { id: 'relaxed', label: 'Relaxed' },
  { id: 'medium', label: 'Medium' },
  { id: 'hard', label: 'Hard' },
  { id: 'intense', label: 'Intense' }
] as const
export type Level = (typeof LEVELS)[number]['id']

/**
 * Where one level ends and the next begins, in average notes a second on Expert.
 *
 * Notes a second and not the intensity a charter writes down, because the first is counted and
 * the second is an opinion many charts never state. Each part has its own, since a relaxed drum
 * chart has more notes in it than a hard keys one. Measured on Chorus on 2026-12-31, the four
 * levels hold roughly 9, 32, 41 and 22 percent of 89,807 guitar charts; 18, 38, 26 and 18 of
 * 8,254 drum charts; 16, 25, 40 and 18 of 17,215 bass charts; and 27, 24, 38 and 11 of 3,337
 * keys charts. Guitar adds up to more than 100 because a chart on a boundary is in both.
 */
const LEVEL_EDGES: Record<Part, readonly [number, number, number]> = {
  guitar: [2.5, 4, 6],
  bass: [2, 3, 4.5],
  drums: [6, 8, 10],
  keys: [1, 2, 4]
}

export const GENRES = [
  'Rock',
  'Metal',
  'Metalcore',
  'Punk',
  'Pop Punk',
  'Alternative',
  'Indie',
  'Pop',
  'Prog',
  'Electronic',
  'Classic Rock',
  'Emo',
  'Deathcore',
  'J-Rock',
  'J-Pop',
  'Hip Hop',
  'Funk',
  'Blues',
  'Country',
  'Soundtrack',
  'Video Game'
] as const

/**
 * The longest thing drawn, in minutes, when nobody said how long. Chorus holds whole albums and
 * concerts as single charts, and one of those among twelve songs is not a song. Looking for an
 * artist by name leaves it off, because then the album may be what was wanted.
 */
const SONG_MAX = '10'

/** "Over 5 min" stops at 15 for the reason `SONG_MAX` is there, and later because it was asked. */
export const LENGTHS = [
  { id: 'short', label: 'Under 3 min', min: '', max: '3' },
  { id: 'normal', label: '3 to 5 min', min: '3', max: '5' },
  { id: 'long', label: 'Over 5 min', min: '5', max: '15' }
] as const
export type Length = (typeof LENGTHS)[number]['id']

export const ERAS = [
  { id: 'old', label: 'Before 1980', min: '', max: '1979' },
  { id: '80s', label: '80s', min: '1980', max: '1989' },
  { id: '90s', label: '90s', min: '1990', max: '1999' },
  { id: '00s', label: '2000s', min: '2000', max: '2009' },
  { id: '10s', label: '2010s', min: '2010', max: '2019' },
  { id: 'new', label: '2020 and later', min: '2020', max: '' }
] as const
export type Era = (typeof ERAS)[number]['id']

/** One set of answers to the page's questions. Null is "any". */
export interface Mix {
  genre: string | null
  level: Level | null
  length: Length | null
  era: Era | null
}

export const ANY_MIX: Mix = { genre: null, level: null, length: null, era: null }

const labelOf = (list: readonly { id: string; label: string }[], id: string | null): string =>
  list.find((entry) => entry.id === id)?.label ?? ''

/** A mix in words, which is its heading, its saved name and its setlist's name. */
export function mixTitle(mix: Mix): string {
  const said = [
    mix.genre ?? '',
    labelOf(LEVELS, mix.level),
    labelOf(LENGTHS, mix.length),
    labelOf(ERAS, mix.era)
  ].filter(Boolean)
  return said.length === 0 ? 'A bit of everything' : said.join(', ')
}

/** One question for Chorus. The page number is the draw's to choose. */
export type Ask = Omit<SearchParams, 'page' | 'perPage'>

interface AskFields extends Partial<Mix> {
  artist?: string
  /** A substring and not the whole name. "blink 182" finds blink-182 this way and not exactly. */
  artistContains?: string
  charter?: string
  /** Changed on Chorus since this day, `YYYY-MM-DD`. */
  since?: string
}

const boundsOf = (
  list: readonly { id: string; min: string; max: string }[],
  id: string | null | undefined
): { min: string; max: string } => list.find((entry) => entry.id === id) ?? { min: '', max: '' }

export function askFor(part: Part, fields: AskFields): Ask {
  const query: AdvancedQuery = emptyAdvanced()
  if (fields.genre) query.text.genre.value = fields.genre
  if (fields.artist) query.text.artist = { value: fields.artist, exact: true, exclude: false }
  if (fields.artistContains) query.text.artist.value = fields.artistContains
  if (fields.charter) query.text.charter = { value: fields.charter, exact: true, exclude: false }
  if (fields.since) query.singles.modifiedAfter = fields.since
  const length = boundsOf(LENGTHS, fields.length)
  query.numbers.minLength = length.min
  query.numbers.maxLength = length.max || (fields.artistContains ? '' : SONG_MAX)
  const era = boundsOf(ERAS, fields.era)
  query.numbers.minYear = era.min
  query.numbers.maxYear = era.max
  if (fields.level) {
    const [low, middle, high] = LEVEL_EDGES[part]
    const edges = {
      relaxed: ['', low],
      medium: [low, middle],
      hard: [middle, high],
      intense: [high, '']
    }
    const [min, max] = edges[fields.level]
    query.numbers.minAverageNPS = String(min)
    query.numbers.maxAverageNPS = String(max)
  }
  return { search: '*', instrument: part, difficulty: 'expert', sort: null, advanced: query }
}

/** A list Encore ships. Bands by name, or a question like the ones the page asks. */
export interface ReadyList {
  id: string
  title: string
  about: string
  artists?: readonly string[]
  charters?: readonly string[]
  mix?: Partial<Mix>
  /** Only charts changed on Chorus in this many days. */
  days?: number
}

/**
 * The lists.
 *
 * The bands are picked by hand, because a random page of a genre is mostly bands nobody on the
 * couch has heard of. Every name was looked up on Chorus on 2026-12-31 in the spelling it has
 * here, since an exact artist search answers a misspelling with nothing.
 */
export const READY_LISTS: readonly ReadyList[] = [
  {
    id: 'pop-punk',
    title: 'Pop punk sing-alongs',
    about: 'blink-182, Green Day, Paramore, Sum 41',
    artists: [
      'blink-182',
      'Green Day',
      'Paramore',
      'Sum 41',
      'Fall Out Boy',
      'My Chemical Romance',
      'All Time Low',
      'Neck Deep',
      'Simple Plan',
      'Good Charlotte',
      'New Found Glory',
      'The Offspring',
      'A Day to Remember',
      'State Champs'
    ]
  },
  {
    id: 'classic-rock',
    title: 'Classic rock anthems',
    about: 'Queen, AC/DC, Van Halen, Aerosmith',
    artists: [
      'Queen',
      'AC/DC',
      'Led Zeppelin',
      "Guns N' Roses",
      'Aerosmith',
      'Van Halen',
      'Journey',
      'Boston',
      'Kansas',
      'Deep Purple',
      'The Rolling Stones',
      'ZZ Top',
      'Lynyrd Skynyrd',
      'Heart'
    ]
  },
  {
    id: 'metal',
    title: 'Metal essentials',
    about: 'Metallica, Iron Maiden, Slipknot, Pantera',
    artists: [
      'Metallica',
      'Iron Maiden',
      'Slipknot',
      'Megadeth',
      'Black Sabbath',
      'Judas Priest',
      'Pantera',
      'System of a Down',
      'Avenged Sevenfold',
      'Trivium',
      'Slayer',
      'Disturbed'
    ]
  },
  {
    id: 'metalcore',
    title: 'Metalcore now',
    about: 'Bring Me the Horizon, Architects, I Prevail',
    artists: [
      'Bring Me the Horizon',
      'Architects',
      'Killswitch Engage',
      'Parkway Drive',
      'Asking Alexandria',
      'August Burns Red',
      'Ice Nine Kills',
      'I Prevail',
      'Electric Callboy',
      'Spiritbox',
      'As I Lay Dying',
      'The Devil Wears Prada'
    ]
  },
  {
    id: 'nu-metal',
    title: 'Nu metal throwback',
    about: 'Linkin Park, Korn, Limp Bizkit, Papa Roach',
    artists: [
      'Linkin Park',
      'Korn',
      'Limp Bizkit',
      'Papa Roach',
      'Deftones',
      'P.O.D.',
      'Evanescence',
      'Three Days Grace',
      'Breaking Benjamin'
    ]
  },
  {
    id: 'alt-rock',
    title: 'Alt rock radio',
    about: 'Foo Fighters, Nirvana, Muse, The Killers',
    artists: [
      'Foo Fighters',
      'Nirvana',
      'Red Hot Chili Peppers',
      'Muse',
      'Arctic Monkeys',
      'The Killers',
      'Pearl Jam',
      'Weezer',
      'Rage Against the Machine',
      'Radiohead',
      'The Strokes',
      'Franz Ferdinand'
    ]
  },
  {
    id: 'pop-party',
    title: 'Pop party',
    about: 'ABBA, Lady Gaga, Michael Jackson, Daft Punk',
    artists: [
      'Lady Gaga',
      'Taylor Swift',
      'ABBA',
      'Michael Jackson',
      'Rick Astley',
      'Bruno Mars',
      'Dua Lipa',
      'Katy Perry',
      'Daft Punk',
      'The Weeknd',
      'a-ha',
      'Earth, Wind & Fire'
    ]
  },
  {
    id: 'shred',
    title: 'Show off',
    about: 'DragonForce, Joe Satriani, Polyphia',
    artists: [
      'DragonForce',
      'Joe Satriani',
      'Steve Vai',
      'Yngwie Malmsteen',
      'Buckethead',
      'Polyphia',
      'Jason Becker',
      'Animals as Leaders',
      'Dream Theater',
      'Necrophagist'
    ]
  },
  {
    id: 'games',
    title: 'From the games',
    about: 'Charted by Harmonix and Neversoft for Rock Band and Guitar Hero',
    charters: ['Harmonix', 'Neversoft']
  },
  { id: '80s', title: '80s night', about: 'Anything from 1980 to 1989', mix: { era: '80s' } },
  {
    id: 'quick',
    title: 'Quick ones',
    about: 'Under three minutes each',
    mix: { length: 'short' }
  },
  {
    id: 'fresh',
    title: 'New on Chorus',
    about: 'Uploaded or changed in the last two weeks',
    days: 14
  }
]

/** One question of a draw, and how many of its charts to take. */
export interface PlannedAsk {
  ask: Ask
  take: number
  /** How many songs one artist may have. A page of a genre can be one band's whole album. */
  perArtist: number
}

/** How many songs one press adds. */
export const DRAW_COUNT = 12
/** How many bands of a list one press asks about. Each is a request, and Chorus allows 50 a minute. */
const BANDS_PER_DRAW = 6

/** What drawing from a list asks. `order` puts its bands in the order to use them. */
export function planList(
  list: ReadyList,
  part: Part,
  level: Level | null,
  order: (names: readonly string[]) => string[],
  now: number
): PlannedAsk[] {
  if (list.artists) {
    return order(list.artists)
      .slice(0, BANDS_PER_DRAW)
      .map((artist) => ({
        ask: askFor(part, { artist, level }),
        take: DRAW_COUNT / BANDS_PER_DRAW,
        perArtist: DRAW_COUNT / BANDS_PER_DRAW
      }))
  }
  if (list.charters) {
    const { charters } = list
    return charters.map((charter) => ({
      ask: askFor(part, { charter, level }),
      take: DRAW_COUNT / charters.length,
      perArtist: 1
    }))
  }
  const since =
    list.days === undefined
      ? undefined
      : new Date(now - list.days * 86_400_000).toISOString().slice(0, 10)
  return [{ ask: askFor(part, { ...list.mix, level, since }), take: DRAW_COUNT, perArtist: 1 }]
}

/** A name with everything but its letters and digits gone, so "blink 182" is "blink-182". */
export const looseName = (name: string): string =>
  stripRichText(name)
    .toLowerCase()
    .replace(/^the\s+/, '')
    .replace(/[^\p{L}\p{N}]/gu, '')

/** Two charters' versions of one song are one song to somebody picking what to play. */
export const songKey = (chart: Pick<ChartData, 'artist' | 'name'>): string =>
  `${looseName(chart.artist)}|${looseName(chart.name)}`

/** The first `take` of `charts` that are new songs, with no artist over `perArtist`. */
export function pickSongs(
  charts: readonly ChartData[],
  take: number,
  perArtist: number,
  shown: ReadonlySet<string>
): ChartData[] {
  const songs = new Set(shown)
  const byArtist = new Map<string, number>()
  const picked: ChartData[] = []
  for (const chart of charts) {
    if (picked.length === take) break
    const artist = looseName(chart.artist)
    const held = byArtist.get(artist) ?? 0
    if (held >= perArtist || songs.has(songKey(chart))) continue
    songs.add(songKey(chart))
    byArtist.set(artist, held + 1)
    picked.push(chart)
  }
  return picked
}

/** One chart the player has a score on: how busy it is, and how much of it they hit. */
export interface ScoredChart {
  notesPerSecond: number
  percent: number
}

/** Fewer good scores than this say more about which charts were tried than about the player. */
const SCORES_NEEDED = 5
const GOOD_PERCENT = 90

/**
 * The guitar level to start somebody on, from their Expert scores, or null when they say little.
 *
 * The busiest quarter of what they hit nine notes in ten of: hard enough to be worth playing,
 * and known to be within reach.
 */
export function suggestLevel(scores: readonly ScoredChart[]): Level | null {
  const good = scores
    .filter((score) => score.percent >= GOOD_PERCENT && Number.isFinite(score.notesPerSecond))
    .map((score) => score.notesPerSecond)
    .sort((a, b) => a - b)
  if (good.length < SCORES_NEEDED) return null
  const reach = good[Math.floor((good.length - 1) * 0.75)]
  const [low, middle, high] = LEVEL_EDGES.guitar
  if (reach < low) return 'relaxed'
  if (reach < middle) return 'medium'
  return reach < high ? 'hard' : 'intense'
}
