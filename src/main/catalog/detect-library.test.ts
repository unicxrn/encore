import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { YARG_CANDIDATE_CAP, detectChartLibraries } from './detect-library'
import { tmpDir } from '../../../test/helpers/tmp'

/** An `exists` probe that answers true for exactly the paths it was given. */
const existsOnly =
  (...paths: string[]): ((p: string) => boolean) =>
  (p) =>
    paths.includes(p)

const nothingExists = (): boolean => false

describe('detectChartLibraries', () => {
  it('finds the Linux Songs folder when it exists', () => {
    const songs = join('/home/ana', '.clonehero', 'Songs')
    expect(detectChartLibraries('/home/ana', 'linux', existsOnly(songs))).toEqual([
      { path: songs, source: 'cloneHero', chartCount: 0, countCapped: false }
    ])
  })

  it('returns nothing when the Linux Songs folder is absent', () => {
    expect(detectChartLibraries('/home/ana', 'linux', nothingExists)).toEqual([])
  })

  it('does not offer the Clone Hero folder when only it, and not Songs, exists', () => {
    // The data root holds settings and skins; without Songs there is no library to add.
    const root = join('/home/ana', '.clonehero')
    expect(detectChartLibraries('/home/ana', 'linux', existsOnly(root))).toEqual([])
  })

  it('finds the macOS Songs folder in the home folder, not in Application Support', () => {
    // ~/Clone Hero since v1.0. ~/Library/Application Support/com.srylain.CloneHero is the
    // pre-v1.0 location and is still where scores live, so probing it would find no songs.
    const songs = join('/Users/ana', 'Clone Hero', 'Songs')
    expect(detectChartLibraries('/Users/ana', 'darwin', existsOnly(songs))).toEqual([
      { path: songs, source: 'cloneHero', chartCount: 0, countCapped: false }
    ])
    const appSupport = join('/Users/ana', 'Library/Application Support/Clone Hero/Songs')
    expect(detectChartLibraries('/Users/ana', 'darwin', existsOnly(appSupport))).toEqual([])
  })

  it('finds the Windows Songs folder under Documents', () => {
    const songs = join('C:\\Users\\ana', 'Documents', 'Clone Hero', 'Songs')
    expect(detectChartLibraries('C:\\Users\\ana', 'win32', existsOnly(songs))).toEqual([
      { path: songs, source: 'cloneHero', chartCount: 0, countCapped: false }
    ])
  })

  it('uses the real Documents folder on Windows when it has been redirected', () => {
    // OneDrive redirects Documents on many consumer installs, and Clone Hero's own
    // troubleshooting page treats the redirected folder as the game's real directory.
    // Main passes Electron's resolved known folder; `home`/Documents is only the fallback.
    const redirected = join('C:\\Users\\ana', 'OneDrive - Contoso', 'Documents')
    const songs = join(redirected, 'Clone Hero', 'Songs')
    expect(detectChartLibraries('C:\\Users\\ana', 'win32', existsOnly(songs), redirected)).toEqual([
      { path: songs, source: 'cloneHero', chartCount: 0, countCapped: false }
    ])
  })

  it('offers nothing on a platform whose Clone Hero location is not established', () => {
    // Better to ask than to probe a guessed path that silently finds nothing.
    expect(detectChartLibraries('/home/ana', 'freebsd', () => true)).toEqual([])
  })

  it('reports an existing but empty folder differently from one holding charts', () => {
    const home = tmpDir('detect')
    const songs = join(home, '.clonehero', 'Songs')
    mkdirSync(songs, { recursive: true })

    const empty = detectChartLibraries(home, 'linux', existsOnly(songs))
    expect(empty).toEqual([{ path: songs, source: 'cloneHero', chartCount: 0, countCapped: false }])

    writeFileSync(join(songs, 'a.sng'), '')
    mkdirSync(join(songs, 'Pack/Deep Song'), { recursive: true })
    writeFileSync(join(songs, 'Pack/Deep Song/notes.chart'), '')

    expect(detectChartLibraries(home, 'linux', existsOnly(songs))).toEqual([
      { path: songs, source: 'cloneHero', chartCount: 2, countCapped: false }
    ])
  })
})

/**
 * The folders YARG's settings list, offered beside Clone Hero's own.
 *
 * The list is passed in here, already read: what the file looks like and where it is are
 * game/yarg-folders.ts's to test. These pin what detection does with it, which is the part that
 * decides what a first run is offered.
 */
describe('detectChartLibraries: folders from YARG', () => {
  const HOME = '/home/ana'
  const CH = join(HOME, '.clonehero', 'Songs')
  const detect = (existing: string[], yarg: string[]): ReturnType<typeof detectChartLibraries> =>
    detectChartLibraries(HOME, 'linux', existsOnly(...existing), join(HOME, 'Documents'), yarg)

  it('offers a folder YARG lists, and says it came from YARG', () => {
    expect(detect(['/mnt/music/YARG Songs'], ['/mnt/music/YARG Songs'])).toEqual([
      { path: '/mnt/music/YARG Songs', source: 'yarg', chartCount: 0, countCapped: false }
    ])
  })

  it("puts Clone Hero's own folder first, whatever order they were found in", () => {
    const found = detect([CH, '/mnt/a'], ['/mnt/a'])
    expect(found.map((c) => [c.source, c.path])).toEqual([
      ['cloneHero', CH],
      ['yarg', '/mnt/a']
    ])
  })

  /**
   * The ordinary way to share one library: YARG is pointed at Clone Hero's songs folder. That
   * is one folder, found twice, and offering it twice would ask the user to choose between a
   * thing and itself.
   *
   * Mutation: comparing the paths as written, without resolving them, offers the second one.
   */
  it("does not offer Clone Hero's folder a second time because YARG lists it too", () => {
    expect(detect([CH], [CH])).toHaveLength(1)
    expect(detect([CH, `${CH}/`], [`${CH}/`])).toEqual([
      { path: CH, source: 'cloneHero', chartCount: 0, countCapped: false }
    ])
  })

  it('offers one folder once when two builds of YARG both list it', () => {
    expect(detect(['/mnt/a'], ['/mnt/a', '/mnt/a']).map((c) => c.path)).toEqual(['/mnt/a'])
  })

  // A library on a drive that is not plugged in is still in YARG's file. Offering it would
  // offer a scan of nothing, and adding it would put a folder that is not there in the catalog.
  it('leaves out a folder that is not there now', () => {
    expect(detect(['/mnt/here'], ['/mnt/unplugged', '/mnt/here']).map((c) => c.path)).toEqual([
      '/mnt/here'
    ])
  })

  /**
   * Each offer is a walk of a folder on the first-run screen, so the list is bounded. Folders
   * that are missing or already offered do not use up the allowance: the cap is on what is
   * counted, not on how far down YARG's list detection is willing to read.
   */
  it('stops at the cap, counting only the folders it actually offers', () => {
    const many = Array.from({ length: YARG_CANDIDATE_CAP + 4 }, (_, i) => `/mnt/pack-${i}`)
    const listed = [CH, '/mnt/unplugged', ...many]
    const found = detect([CH, ...many], listed)
    expect(found.filter((c) => c.source === 'yarg').map((c) => c.path)).toEqual(
      many.slice(0, YARG_CANDIDATE_CAP)
    )
    expect(found[0].source).toBe('cloneHero')
  })

  it('counts the charts in a YARG folder with the same walker the scan uses', () => {
    const home = tmpDir('detect-yarg')
    const songs = join(home, 'YARG Songs')
    mkdirSync(join(songs, 'Pack/Deep Song'), { recursive: true })
    writeFileSync(join(songs, 'Pack/Deep Song/notes.mid'), '')
    writeFileSync(join(songs, 'a.sng'), '')

    expect(
      detectChartLibraries(home, 'linux', existsSync, join(home, 'Documents'), [songs])
    ).toEqual([{ path: songs, source: 'yarg', chartCount: 2, countCapped: false }])
  })

  /**
   * End to end through the default argument, against a settings file in a scratch home: the one
   * test here that reads YARG's file from where YARG keeps it, so the two modules are known to
   * agree about the path and not only about the list.
   */
  it("reads YARG's own settings file when it is not handed a list", () => {
    const home = tmpDir('detect-yarg-file')
    const songs = join(home, 'Charts')
    mkdirSync(songs)
    writeFileSync(join(songs, 'b.sng'), '')
    const release = join(home, '.config', 'unity3d', 'YARC', 'YARG', 'release')
    mkdirSync(release, { recursive: true })
    writeFileSync(
      join(release, 'settings.json'),
      JSON.stringify({ SongFolders: [songs, join(home, 'gone')], ShowAntiPiracyDialog: false })
    )

    expect(detectChartLibraries(home, 'linux')).toEqual([
      { path: songs, source: 'yarg', chartCount: 1, countCapped: false }
    ])
    // Nothing on a platform whose YARG directory is not established, the same file or not.
    expect(detectChartLibraries(home, 'darwin')).toEqual([])
  })
})
