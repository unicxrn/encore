import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { tmpDir } from '../../../test/helpers/tmp'
import { openCatalog, type CatalogDb } from '../catalog/db'
import {
  availableGames,
  cloneHeroSetlist,
  gameFolders,
  sendSetlist,
  setlistFileStem,
  yargPlaylistFile,
  type GameFolders,
  type SendableChart
} from './setlist-files'

const A = '0f57bda89a2b6a2a91fa8a3938419b2f'
const B = '5faf0af5d4222450374d9db92ecfeadd'

/** The 78 bytes Clone Hero v1.1.0.6169 saved for a two-song setlist of its own bundled charts. */
const SAVED_BY_THE_GAME = [
  'eaec330102000000',
  '2030463537424441383941324236413241393146413841333933383431394232466400',
  '2035464146304146354434323232343530333734443944423932454346454144446400'
].join('')

let root: string
let db: CatalogDb
let folders: GameFolders

function chart(name: string, checksum: string | null, notes = `notes of ${name}`): SendableChart {
  const path = join(root, 'songs', name)
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'notes.chart'), notes)
  return { path, chartType: 'folder', cloneHeroChecksum: checksum }
}

beforeEach(() => {
  root = tmpDir('setlist-files-')
  db = openCatalog(join(root, 'catalog.db'))
  const cloneHero = join(root, 'ch')
  const yarg = join(root, 'yarg', 'release')
  mkdirSync(cloneHero, { recursive: true })
  mkdirSync(yarg, { recursive: true })
  folders = { cloneHero, yarg: [yarg] }
})

const inClone = (): string[] => readdirSync(join(root, 'ch', 'Setlists')).sort()
const inYarg = (): string[] => readdirSync(join(root, 'yarg', 'release', 'playlists')).sort()

describe('cloneHeroSetlist', () => {
  it('writes the bytes the game wrote for the same two songs', () => {
    expect(cloneHeroSetlist([A, B]).toString('hex')).toBe(SAVED_BY_THE_GAME)
  })
})

describe('sendSetlist to Clone Hero', () => {
  const list = { id: randomUUID(), name: 'Friday night' }

  it('writes the songs in order and counts what it left out', async () => {
    const sent = await sendSetlist(db, folders, 'cloneHero', list, [
      chart('a', A),
      null,
      chart('b', B),
      chart('c', null)
    ])
    expect(sent).toEqual({ game: 'cloneHero', name: 'Friday night', songs: 2, left: 2 })
    const file = readFileSync(join(root, 'ch', 'Setlists', 'Friday night.setlist'))
    expect(file.toString('hex')).toBe(SAVED_BY_THE_GAME)
  })

  it('replaces its own copy when it is sent again', async () => {
    await sendSetlist(db, folders, 'cloneHero', list, [chart('a', A)])
    await sendSetlist(db, folders, 'cloneHero', list, [chart('a', A), chart('b', B)])
    expect(inClone()).toEqual(['Friday night.setlist'])
    expect(readFileSync(join(root, 'ch', 'Setlists', 'Friday night.setlist')).length).toBe(78)
  })

  it('leaves a setlist made in the game alone and goes in beside it', async () => {
    mkdirSync(join(root, 'ch', 'Setlists'))
    writeFileSync(join(root, 'ch', 'Setlists', 'Friday night.setlist'), 'made in the game')
    const sent = await sendSetlist(db, folders, 'cloneHero', list, [chart('a', A)])
    expect(sent.name).toBe('Friday night 2')
    expect(readFileSync(join(root, 'ch', 'Setlists', 'Friday night.setlist'), 'utf8')).toBe(
      'made in the game'
    )
  })

  it('leaves its own copy alone once the game has changed it', async () => {
    await sendSetlist(db, folders, 'cloneHero', list, [chart('a', A)])
    writeFileSync(join(root, 'ch', 'Setlists', 'Friday night.setlist'), 'edited in the game')
    const sent = await sendSetlist(db, folders, 'cloneHero', list, [chart('a', A)])
    expect(sent.name).toBe('Friday night 2')
    expect(inClone()).toEqual(['Friday night 2.setlist', 'Friday night.setlist'])
  })

  it('takes the old name away when the setlist has been renamed', async () => {
    await sendSetlist(db, folders, 'cloneHero', list, [chart('a', A)])
    await sendSetlist(db, folders, 'cloneHero', { ...list, name: 'Saturday' }, [chart('a', A)])
    expect(inClone()).toEqual(['Saturday.setlist'])
  })

  it('writes nothing when no song can go in', async () => {
    await expect(sendSetlist(db, folders, 'cloneHero', list, [null])).rejects.toThrow(
      'None of these songs are in your library yet.'
    )
    expect(existsSync(join(root, 'ch', 'Setlists'))).toBe(false)
  })
})

describe('sendSetlist to YARG', () => {
  const list = { id: randomUUID(), name: 'Friday night: the loud ones' }

  it('writes a playlist of SHA-1 checksums under the name YARG would use', async () => {
    const sent = await sendSetlist(db, folders, 'yarg', list, [chart('a', A), null])
    expect(sent).toEqual({ game: 'yarg', name: list.name, songs: 1, left: 1 })
    expect(inYarg()).toEqual([`Friday_night__the_lo.${list.id.slice(0, 8)}.json`])
    const file = readFileSync(join(root, 'yarg', 'release', 'playlists', inYarg()[0]), 'utf8')
    expect(JSON.parse(file)).toEqual({
      Name: list.name,
      Author: 'You',
      Id: list.id,
      SongHashes: [createHash('sha1').update('notes of a').digest('hex').toUpperCase()],
      Ephemeral: false,
      Count: 1
    })
  })

  it('gives a second copy an id of its own', async () => {
    await sendSetlist(db, folders, 'yarg', list, [chart('a', A)])
    const first = join(root, 'yarg', 'release', 'playlists', inYarg()[0])
    writeFileSync(first, 'edited in YARG')
    await sendSetlist(db, folders, 'yarg', list, [chart('a', A)])
    const ids = inYarg()
      .filter((name) => join(root, 'yarg', 'release', 'playlists', name) !== first)
      .map((name) =>
        JSON.parse(readFileSync(join(root, 'yarg', 'release', 'playlists', name), 'utf8'))
      )
      .map((playlist: { Id: string }) => playlist.Id)
    expect(ids).toHaveLength(1)
    expect(ids[0]).not.toBe(list.id)
    expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/)
  })

  it('leaves out a chart whose folder has gone', async () => {
    const gone = { path: join(root, 'gone'), chartType: 'folder', cloneHeroChecksum: A }
    const sent = await sendSetlist(db, folders, 'yarg', list, [gone, chart('b', B)])
    expect(sent).toMatchObject({ songs: 1, left: 1 })
  })
})

describe('gameFolders', () => {
  it('takes the folder that holds the game data, and only YARG builds that exist', () => {
    const present = new Set([
      join('/docs', 'Clone Hero', 'settings.ini'),
      join('/home/x', '.config', 'unity3d', 'YARC', 'YARG', 'nightly')
    ])
    const found = gameFolders(
      [join('/docs', 'Clone Hero', 'scorestats.json'), join('/unity', 'scorestats.json')],
      '/home/x',
      'linux',
      (path) => present.has(path)
    )
    expect(found.cloneHero).toBe(join('/docs', 'Clone Hero'))
    expect(found.yarg).toEqual([join('/home/x', '.config', 'unity3d', 'YARC', 'YARG', 'nightly')])
  })

  it('offers neither game when neither is here', () => {
    const none = gameFolders(['/unity/scorestats.json'], '/home/x', 'linux', () => false)
    expect(availableGames(none)).toEqual({ cloneHero: false, yarg: false })
  })
})

describe('file names', () => {
  it.each([
    ['AC/DC night', 'AC DC night'],
    ['...', 'Setlist'],
    ['CON', 'CON setlist'],
    ['What? "Now"', 'What Now']
  ])('%s becomes %s', (name, stem) => {
    expect(setlistFileStem(name)).toBe(stem)
  })

  it('cuts a YARG name before replacing what is not a letter or a digit', () => {
    expect(yargPlaylistFile('12345678-aaaa', 'ab cd')).toBe('ab_cd.12345678.json')
  })
})
