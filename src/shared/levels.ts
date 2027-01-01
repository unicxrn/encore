/**
 * How hard a chart is, in four words, for the part somebody plays.
 *
 * One definition for both sides: Discover asks Chorus for a level, and the Library groups what is
 * already there by the same ones, so "Hard" is the same songs in both places.
 */

export const PARTS = [
  { id: 'guitar', label: 'Guitar' },
  { id: 'bass', label: 'Bass' },
  { id: 'drums', label: 'Drums' },
  { id: 'keys', label: 'Keys' }
] as const
export type Part = (typeof PARTS)[number]['id']
export const PART_IDS = PARTS.map((part) => part.id) as [Part, ...Part[]]

export const LEVELS = [
  { id: 'relaxed', label: 'Relaxed' },
  { id: 'medium', label: 'Medium' },
  { id: 'hard', label: 'Hard' },
  { id: 'intense', label: 'Intense' }
] as const
export type Level = (typeof LEVELS)[number]['id']
export const LEVEL_IDS = LEVELS.map((level) => level.id) as [Level, ...Level[]]

/**
 * Where one level ends and the next begins, in average notes a second on Expert.
 *
 * Notes a second and not the intensity a charter writes down, because the first is counted and
 * the second is an opinion many charts never state. Each part has its own, since a relaxed drum
 * chart has more notes in it than a hard keys one. Measured on Chorus on 2026-12-31, the four
 * levels hold roughly 9, 32, 41 and 22 percent of 89,807 guitar charts; 18, 38, 26 and 18 of
 * 8,254 drum charts; 16, 25, 40 and 18 of 17,215 bass charts; and 27, 24, 38 and 11 of 3,337
 * keys charts. Guitar adds up to more than 100 because a chart on a boundary is in both there.
 */
export const LEVEL_EDGES: Record<Part, readonly [number, number, number]> = {
  guitar: [2.5, 4, 6],
  bass: [2, 3, 4.5],
  drums: [6, 8, 10],
  keys: [1, 2, 4]
}

/** The notes a second a level covers. Null is an open end. */
export function levelRange(part: Part, level: Level): [number | null, number | null] {
  const [low, middle, high] = LEVEL_EDGES[part]
  return {
    relaxed: [null, low],
    medium: [low, middle],
    hard: [middle, high],
    intense: [high, null]
  }[level] as [number | null, number | null]
}

/** What each level means, in the words the Library prints under it. */
export function levelHint(part: Part, level: Level): string {
  const [min, max] = levelRange(part, level)
  if (min === null) return `under ${max} notes a second`
  if (max === null) return `${min} notes a second or more`
  return `${min} to ${max} notes a second`
}
