/**
 * What "duplicate" means in a Clone Hero library, which is three different things.
 *
 * A library collected over years accumulates all three, and flattening them into one list would
 * be wrong in both directions: it would let a chart nobody should delete sit under a heading that
 * implies they should, and it would bury the one case that really is pure waste. So the report
 * keeps them apart and each tier carries its own sentence about what it is.
 *
 * Every copy in every tier can be removed, one at a time and after a question that names it. Only
 * tier 1 has a button that clears several at once, because its claim is the one that survives
 * being acted on without looking: the copies hold the same notes byte for byte. In tiers 2 and 3
 * Encore has no grounds to call either chart spare, so which one goes is the user's to say. See
 * DUPLICATE_TIERS for the wording each tier is presented with, which is the part that has to stay
 * honest.
 */

/** One chart in a duplicate group, as much of its catalog row as the report shows. */
export interface DuplicateCopy {
  path: string
  chartType: 'folder' | 'sng'
  name: string | null
  artist: string | null
  charter: string | null
  album: string | null
  songLength: number | null
  /** Last modified time of the chart, so the newer copy of a pair can be told from the older. */
  modifiedTime: number
  /**
   * Notes across every instrument and difficulty, the count an update offer from Chorus carries
   * too. What tells two versions of one chart apart on screen. Null when none were counted.
   */
  noteTotal: number | null
  /**
   * Clone Hero's own identity for this chart (`ChartRecord.cloneHeroChecksum`). Null for a chart
   * with no readable chart file, and for any row not rescanned since Encore started recording it.
   */
  cloneHeroChecksum: string | null
  /**
   * What this copy holds around the notes, straight off the catalog row.
   *
   * Carried because the checksum does NOT cover any of it. Two copies can be the same chart file
   * and still differ in every one of these four, so "these are identical, remove one" can be a
   * true statement about the charts and a loss of the album art, the video or the synced lyrics
   * in the same moment. They are on the row already; showing them is a read, not a scan.
   */
  hasAlbumArt: boolean
  hasVideo: boolean
  hasBackground: boolean
  hasLyrics: boolean
  /**
   * Size of the chart on disk in bytes: the file for a .sng, the whole folder for a folder chart.
   *
   * Filled for the copies of one chart, tiers 1 and 2, because it is the one field here that is
   * not already in the catalog and has to be read from the filesystem. Null for tier 3, and null for a copy whose size could not be read, which is also what a
   * chart that has since left the disk looks like.
   */
  sizeBytes: number | null
}

/**
 * Tier 1: one chart file, installed more than once.
 *
 * Grouped on `cloneHeroChecksum`, which is an MD5 over the chart file's bytes alone. Two rows
 * sharing one is the same notes, and the game cannot tell them apart either. Metadata is NOT part
 * of the key, so a copy whose song.ini was edited, or which was renamed on the way in, still lands
 * here. This is the only tier where nothing unique is lost by having one copy instead of two.
 *
 * What it does not cover: audio, album art, video, background and lyrics live outside the chart
 * file, so two copies here can still differ in what is around the notes. That is why `sparePlan`
 * only calls a copy spare when the one it keeps has everything the others have.
 */
export interface IdenticalGroup {
  checksum: string
  copies: DuplicateCopy[]
}

/**
 * Tier 2: the same song by the same charter, at more than one chart file.
 *
 * Almost always an update downloaded beside the copy it was meant to replace. The old one is not
 * waste in the way tier 1 is: it is a different chart, and a score set on it is recorded against
 * its checksum rather than the new one's.
 *
 * `versionCount` counts distinct known checksums. `unknownCount` is the copies whose checksum is
 * null, which are the reason a group can qualify without two known versions: rows that cannot be
 * compared must not be reported as identical.
 */
export interface VersionGroup {
  artist: string
  name: string
  charter: string
  copies: DuplicateCopy[]
  versionCount: number
  unknownCount: number
}

/**
 * Tier 3: the same song, charted by different people.
 *
 * Not a duplicate in the sense the other two are, and not a problem at all. People keep several
 * charts of one song deliberately: a drums chart from one charter and a guitar chart from
 * another, a faithful chart and a harder one. It is listed because "why do I have this song three
 * times" is a question with an answer, and the answer is worth showing.
 */
export interface AlternateGroup {
  artist: string
  name: string
  /** One entry per charter, each holding that charter's copies. Always two or more entries. */
  charters: { charter: string; copies: DuplicateCopy[] }[]
}

export interface DuplicateReport {
  identical: IdenticalGroup[]
  versions: VersionGroup[]
  alternates: AlternateGroup[]
  /** Charts in the catalog, for the "3 of 1,204" phrasing the summary uses. */
  totalCharts: number
  /**
   * Charts with no stored `cloneHeroChecksum`, which the identical check cannot see at all.
   *
   * A row gets one when it is scanned by scan version 7 or later, so a catalog that has not been
   * rescanned since carries none, and the answer "no identical copies" would then mean "not
   * looked" rather than "none". The count is shown whenever it is not zero so that distinction
   * reaches the user instead of being swallowed.
   */
  unidentifiedCharts: number
}

/**
 * The four things that live OUTSIDE the chart file, in the order a copy lists them.
 *
 * This list is the whole reason a tier 1 group shows every copy's contents rather than
 * nominating one to keep. `cloneHeroChecksum` is an MD5 over the chart file alone, so none of
 * these is in it: a copy can be byte-identical to its twin and be the only one of the two with
 * a background video.
 */
export type CopyAssetKey = 'hasAlbumArt' | 'hasVideo' | 'hasBackground' | 'hasLyrics'

export const COPY_ASSETS: { key: CopyAssetKey; label: string }[] = [
  { key: 'hasAlbumArt', label: 'album art' },
  { key: 'hasVideo', label: 'video' },
  { key: 'hasBackground', label: 'background' },
  { key: 'hasLyrics', label: 'lyrics' }
]

/** Which of the four this copy has, as labels, in COPY_ASSETS order. */
export function assetsHeld(copy: DuplicateCopy): string[] {
  return COPY_ASSETS.filter((asset) => copy[asset.key]).map((asset) => asset.label)
}

/**
 * Which of the four this copy has that NO other copy in its group has.
 *
 * The set that a removal would actually lose, which is a narrower question than "what does this
 * one have that the one next to it does not": in a group of three, art held by two of them
 * survives either of those two being removed. `group` is the whole group, this copy included;
 * copies are matched by path, since that is what identifies a row.
 */
export function assetsOnlyHere(copy: DuplicateCopy, group: DuplicateCopy[]): string[] {
  const others = group.filter((other) => other.path !== copy.path)
  return COPY_ASSETS.filter(
    (asset) => copy[asset.key] && others.every((other) => !other[asset.key])
  ).map((asset) => asset.label)
}

/** One set of the same chart file: the copy that stays, and the copies that add nothing to it. */
export interface SpareSet {
  keep: DuplicateCopy
  remove: DuplicateCopy[]
}

/**
 * The copies that can go without the library losing a file it does not have twice.
 *
 * Only sets of the same chart file, and in each only when one copy holds every kind of asset any
 * copy holds. A set where one copy has the video and another the lyrics is left out whole: some
 * of it would be lost whichever stayed, and that is the user's call, copy by copy.
 *
 * What is compared is which kinds a copy has and not the bytes of them. Two copies with
 * different album art both "have album art", so the confirmation names each path that goes.
 */
export function sparePlan(groups: readonly IdenticalGroup[]): SpareSet[] {
  const plan: SpareSet[] = []
  for (const { copies } of groups) {
    const keep = copies.find((copy) =>
      COPY_ASSETS.every(({ key }) => copy[key] || !copies.some((other) => other[key]))
    )
    if (keep === undefined || copies.length < 2) continue
    plan.push({ keep, remove: copies.filter((copy) => copy.path !== keep.path) })
  }
  return plan
}

export type DuplicateTierId = 'identical' | 'versions' | 'alternates'

/**
 * How each tier is introduced on screen, and the reason the wording is here rather than inline.
 *
 * Tier 3 is the one that has to be got right. Titling it anything like a problem would tell users
 * their deliberate collection of four charts of one song is a fault in their library, and the
 * worst outcome available here is a user deleting a chart they wanted because Encore implied they
 * should. So its title says what it is, its blurb says outright that nothing is wrong, and it
 * carries no count of anything "wasted".
 */
export const DUPLICATE_TIERS: {
  id: DuplicateTierId
  title: string
  blurb: string
}[] = [
  {
    id: 'identical',
    title: 'The same chart, installed twice',
    blurb: 'Identical notes. Keep whichever copy has the files you want.'
  },
  {
    id: 'versions',
    title: 'Two versions of one chart',
    blurb: 'Same song and charter, different chart files. Usually an update beside the old copy.'
  },
  {
    id: 'alternates',
    title: 'The same song by different charters',
    blurb: 'Different charts, both fine to keep.'
  }
]
