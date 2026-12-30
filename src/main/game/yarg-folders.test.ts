import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { tmpDir } from '../../../test/helpers/tmp'
import {
  YARG_SETTINGS_MAX_BYTES,
  parseYargSongFolders,
  yargSettingsCandidates,
  yargSongFolders,
  type ReadTextFn
} from './yarg-folders'

/**
 * Where YARG keeps its settings, and what Encore takes from them.
 *
 * No YARG is installed where this runs and none is needed. The location is a fact read out of
 * YARG's source and Unity's manual (the module comment has each one and where it came from), so
 * the tests pin it as written; what a settings file can look like is described as text.
 */

const settingsFile = (over: Record<string, unknown> = {}): string =>
  // The shape Newtonsoft writes for SettingContainer: public fields under their own names. Only
  // SongFolders is read, and the others are here so a parse that kept the wrong key would show.
  JSON.stringify(
    {
      SongFolders: ['/mnt/music/YARG Songs', '/home/ana/.clonehero/Songs'],
      ShowAntiPiracyDialog: false,
      ShowEngineInconsistencyDialog: true,
      ...over
    },
    null,
    2
  )

describe('yargSettingsCandidates', () => {
  it('looks in the stable build then the nightly, under Unity on Linux', () => {
    const root = join('/home/ana', '.config', 'unity3d', 'YARC', 'YARG')
    expect(yargSettingsCandidates('/home/ana', 'linux')).toEqual([
      join(root, 'release', 'settings.json'),
      join(root, 'nightly', 'settings.json')
    ])
  })

  it('looks under LocalLow on Windows', () => {
    const root = join('C:\\Users\\ana', 'AppData', 'LocalLow', 'YARC', 'YARG')
    expect(yargSettingsCandidates('C:\\Users\\ana', 'win32')).toEqual([
      join(root, 'release', 'settings.json'),
      join(root, 'nightly', 'settings.json')
    ])
  })

  // Unity's manual gives two roots on a Mac depending on which exists, and nobody here can look.
  it('names nothing on macOS, or on a platform it has never heard of', () => {
    expect(yargSettingsCandidates('/Users/ana', 'darwin')).toEqual([])
    expect(yargSettingsCandidates('/home/ana', 'freebsd')).toEqual([])
  })

  // A developer's own checkout writes to `dev`. It is not an install and is not read.
  it('never names the editor build', () => {
    for (const platform of ['linux', 'win32'] as const) {
      for (const file of yargSettingsCandidates('/home/ana', platform)) {
        expect(file).not.toMatch(/[\\/]dev[\\/]/)
      }
    }
  })
})

describe('parseYargSongFolders', () => {
  it('takes the folders in the order YARG lists them', () => {
    expect(parseYargSongFolders(settingsFile())).toEqual([
      '/mnt/music/YARG Songs',
      '/home/ana/.clonehero/Songs'
    ])
  })

  it('answers with nothing for a YARG that has no folders yet', () => {
    expect(parseYargSongFolders(settingsFile({ SongFolders: [] }))).toEqual([])
  })

  /**
   * The file is another program's. It can be caught half written, come from a build that names
   * things differently, or have been edited by hand, and none of that may reach the welcome
   * screen as an exception.
   */
  it.each([
    ['a torn write', '{ "SongFolders": ["/mnt/a"'],
    ['an empty file', ''],
    ['not JSON at all', 'SongFolders=/mnt/a'],
    ['a list where the record should be', '["/mnt/a"]'],
    ['null', 'null'],
    ['a record with no such key', '{"songFolders":["/mnt/a"]}'],
    ['the key holding one path instead of a list', '{"SongFolders":"/mnt/a"}'],
    ['the key holding a record', '{"SongFolders":{"0":"/mnt/a"}}']
  ])('answers with nothing for %s, and does not throw', (_what, text) => {
    expect(parseYargSongFolders(text)).toEqual([])
  })

  it('keeps the entries that are paths and drops the ones that are not', () => {
    const text = settingsFile({ SongFolders: ['/mnt/a', 7, null, '', '   ', ['/mnt/b'], '/mnt/c'] })
    expect(parseYargSongFolders(text)).toEqual(['/mnt/a', '/mnt/c'])
  })

  // Resolving a relative entry would answer with a folder under wherever Encore was started,
  // which is a folder nobody chose.
  it('drops a path that is not absolute', () => {
    expect(
      parseYargSongFolders(settingsFile({ SongFolders: ['Songs', './Songs', '/mnt/a'] }))
    ).toEqual(['/mnt/a'])
  })

  it('reads a file saved with a byte order mark', () => {
    expect(parseYargSongFolders('\uFEFF' + settingsFile({ SongFolders: ['/mnt/a'] }))).toEqual([
      '/mnt/a'
    ])
  })
})

describe('yargSongFolders', () => {
  const [RELEASE, NIGHTLY] = yargSettingsCandidates('/home/ana', 'linux')
  const reading =
    (files: Record<string, string>): ReadTextFn =>
    (path) =>
      files[path] ?? null

  it('answers with nothing when YARG has never run here', () => {
    expect(yargSongFolders('/home/ana', 'linux', () => null)).toEqual([])
  })

  it('reads the stable build and the nightly, stable first, each folder once', () => {
    const read = reading({
      [RELEASE]: settingsFile({ SongFolders: ['/mnt/a', '/mnt/shared'] }),
      [NIGHTLY]: settingsFile({ SongFolders: ['/mnt/shared/', '/mnt/b'] })
    })
    expect(yargSongFolders('/home/ana', 'linux', read)).toEqual([
      resolve('/mnt/a'),
      resolve('/mnt/shared'),
      resolve('/mnt/b')
    ])
  })

  it('still reads the nightly when the stable file cannot be parsed', () => {
    const read = reading({
      [RELEASE]: '{ torn',
      [NIGHTLY]: settingsFile({ SongFolders: ['/mnt/b'] })
    })
    expect(yargSongFolders('/home/ana', 'linux', read)).toEqual([resolve('/mnt/b')])
  })

  it('reads nothing at all on a platform with no known location', () => {
    const asked: string[] = []
    const read: ReadTextFn = (path) => {
      asked.push(path)
      return settingsFile()
    }
    expect(yargSongFolders('/Users/ana', 'darwin', read)).toEqual([])
    expect(asked).toEqual([])
  })

  // The default reader, against a real file in a scratch home.
  it('reads a real settings file from where YARG keeps it', () => {
    const home = tmpDir('yarg-settings')
    const dir = join(home, '.config', 'unity3d', 'YARC', 'YARG', 'release')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'settings.json'), settingsFile({ SongFolders: ['/mnt/a'] }))
    expect(yargSongFolders(home, 'linux')).toEqual([resolve('/mnt/a')])
  })

  it('gives up on a settings file far larger than a settings file is', () => {
    const home = tmpDir('yarg-settings-huge')
    const dir = join(home, '.config', 'unity3d', 'YARC', 'YARG', 'release')
    mkdirSync(dir, { recursive: true })
    const padding = 'x'.repeat(YARG_SETTINGS_MAX_BYTES)
    writeFileSync(join(dir, 'settings.json'), settingsFile({ SongFolders: ['/mnt/a'], padding }))
    expect(yargSongFolders(home, 'linux')).toEqual([])
  })

  /**
   * The other files in that directory are YARG's song cache and its scores, and Encore has no
   * business with either in this release. Reading the settings must leave everything there
   * exactly as it was, and must not have needed to open anything else.
   */
  it('leaves the directory it read from untouched', () => {
    const home = tmpDir('yarg-settings-readonly')
    const dir = join(home, '.config', 'unity3d', 'YARC', 'YARG', 'release')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'settings.json'), settingsFile())
    writeFileSync(join(dir, 'songcache.bin'), 'cache')
    const before = readdirSync(dir).map((name) => {
      const stat = statSync(join(dir, name))
      return [name, stat.size, stat.mtimeMs]
    })

    yargSongFolders(home, 'linux')

    const after = readdirSync(dir).map((name) => {
      const stat = statSync(join(dir, name))
      return [name, stat.size, stat.mtimeMs]
    })
    expect(after).toEqual(before)
  })
})

/**
 * The guard with teeth, in the shape play/read-only.test.ts uses for Clone Hero's score files.
 *
 * "This module only reads" is true of today's code and stops being true the first time somebody
 * adds a convenience. What this proves is narrow and worth stating: the module's only import
 * from `node:fs` is the two reading calls, it imports no process-spawning API, and the only
 * file name it holds is the settings file's. It does not prove the process cannot write; it
 * closes the short route, which is the one anybody would take.
 */
describe('yarg-folders.ts reads one file and writes none', () => {
  const source = readFileSync(new URL('./yarg-folders.ts', import.meta.url), 'utf8')
  // Comments say what the module does not touch, by name, so they are not part of the check.
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

  it('imports only the two reading calls from node:fs', () => {
    const fsImports = [...code.matchAll(/import\s*\{([^}]*)\}\s*from\s*'node:fs(?:\/promises)?'/g)]
    expect(fsImports).toHaveLength(1)
    const names = fsImports[0][1]
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean)
      .sort()
    expect(names).toEqual(['readFileSync', 'statSync'])
  })

  it('imports nothing that could start a process or reach the network', () => {
    const modules = [...code.matchAll(/from\s*'([^']+)'/g)].map((m) => m[1]).sort()
    expect(modules).toEqual(['node:fs', 'node:path'])
    expect(code).not.toMatch(/\brequire\s*\(/)
  })

  it('names no file of YARG other than its settings', () => {
    const literals = [...code.matchAll(/'([^']*\.(?:json|bin|db|sqlite|txt))'/g)].map((m) => m[1])
    expect(literals).toEqual(['settings.json'])
  })

  // MUTATION: the same three checks against a module that does what this one must not.
  it('MUTATION: the checks catch a module that writes, or opens the song cache', () => {
    const writes = "import { readFileSync, statSync, writeFileSync } from 'node:fs'"
    const names = /import\s*\{([^}]*)\}/
      .exec(writes)![1]
      .split(',')
      .map((name) => name.trim())
      .sort()
    expect(names).not.toEqual(['readFileSync', 'statSync'])

    const opensCache = "const CACHE = 'songcache.bin'"
    const literals = [...opensCache.matchAll(/'([^']*\.(?:json|bin|db|sqlite|txt))'/g)].map(
      (m) => m[1]
    )
    expect(literals).not.toEqual([])
  })
})
