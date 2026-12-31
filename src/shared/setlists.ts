import { chartKey, chartKeyId, namesAChart, type ChartKey } from './chart-key'

/**
 * What a setlist is, and how it relates to the two games.
 *
 * A setlist is Encore's own list. It names charts rather than files, so it survives a moved
 * folder, a newer download and a rebuilt catalog, and it can hold a song that has not been
 * downloaded yet. Neither game could keep that: both store a setlist as checksums of chart files
 * that are on the disk.
 *
 * So the two are connected by a copy, made when the user asks (`main/game/setlist-files.ts`). An
 * earlier version of this comment said Clone Hero had no setlist file at all. That was true of
 * v1.0 and stopped being true in v1.1, which keeps one file per setlist in its data folder.
 */
export const SETLISTS_IN_GAMES =
  'Encore writes a small list into the setlist folder of the game. No song is moved, renamed or ' +
  'changed. Send it again after you change the setlist here.'

/**
 * Which chart a setlist entry names: the song, the artist and the charter, as a reader sees them.
 *
 * `ChartKey`, under the name this caller knows it by. `shared/chart-key.ts` argues the choice of
 * the readable text over the raw, and `shared/favourites.ts` argues the three fields against the
 * path, `cloneHeroChecksum` and `getChartHash`; every word of both holds here. A setlist has to
 * survive a folder reorganisation, a re-download of a newer version, and a catalog rebuilt from
 * nothing, and it has to be storable for a chart on Chorus that has not been downloaded yet.
 *
 * Calling the same functions is the part that matters. If a setlist folded case one way and a
 * heart another, one chart could be in a setlist and not in it depending on which screen asked, and
 * `catalog:exists-by-meta` would be a third answer again. It was a third answer once, over the raw
 * `song.ini` text rather than the readable form these store; `shared/chart-key.ts` is the reconcile.
 * There is one rule and these are aliases onto it, named for the caller rather than restated for it.
 */
export type SetlistEntryKey = ChartKey
export const setlistEntryKey = chartKey
export const setlistEntryId = chartKeyId

/**
 * Whether this key names a chart a setlist can hold.
 *
 * Refused for exactly the case the heart refuses: a chart whose `song.ini` sets no name is drawn
 * from its folder name, which is a display fallback and not an identity. Two unnamed charts in two
 * folders would be one entry between them and renaming a folder would move it. The metadata editor
 * is the way out, and it is the same way out the heart points at.
 */
export const canJoinASetlist = namesAChart

/** A chart in a setlist: which chart, and when it went in. Position is the array's own order. */
export interface SetlistEntry extends SetlistEntryKey {
  /** ISO 8601. Kept so an entry can say how long it has been on the list; never the sort key. */
  addedAt: string
}

/**
 * One setlist, entries included.
 *
 * Entries travel with the setlist rather than being asked for per setlist, because the whole table
 * is a few short strings per chart on a list a person is meant to read: a setlist long enough for
 * that to cost anything is one nobody could play. The renderer holds the lot and answers "is this
 * chart in that setlist" without a round trip, exactly as the favourites store does.
 *
 * `id` is opaque and generated in main. It is deliberately NOT the name: renaming a setlist must
 * not detach its entries, and two setlists are two setlists even while one is still called
 * "Untitled".
 */
export interface Setlist {
  id: string
  name: string
  /** ISO 8601. The list's own order, oldest first, so a new setlist appears at the bottom. */
  createdAt: string
  /** In the order the user put them in. `position` is not exposed: the array IS the position. */
  entries: SetlistEntry[]
}

/** The longest name a setlist may carry. Past this the sidebar's column and the view's rows lie. */
export const SETLIST_NAME_MAX = 60

/**
 * A name as it will be stored: outer whitespace gone, inner runs collapsed to one space.
 *
 * Collapsing rather than only trimming, because the name is compared for uniqueness and
 * "Friday  night" and "Friday night" read as the same words on screen. A name that is nothing but
 * whitespace collapses to '' and is refused below rather than stored as a setlist with no name.
 */
export function setlistName(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim()
}

/** Whether a normalised name can be stored. Length is checked after collapsing, not before. */
export function isValidSetlistName(name: string): boolean {
  return name.length > 0 && name.length <= SETLIST_NAME_MAX
}

/**
 * The ids of the setlists holding this chart.
 *
 * Built per chart rather than per setlist because that is the question both callers ask: the rail
 * asks it about the one chart in front of it, and the panel it opens draws a tick per setlist from
 * the answer. A setlist's own entry list is already in hand for the other direction.
 */
export function setlistsHolding(setlists: Setlist[], key: SetlistEntryKey): Set<string> {
  const wanted = setlistEntryId(key)
  const ids = new Set<string>()
  for (const list of setlists) {
    if (list.entries.some((entry) => setlistEntryId(entry) === wanted)) ids.add(list.id)
  }
  return ids
}
