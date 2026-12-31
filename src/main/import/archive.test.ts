import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  buildArchiveWorker,
  make7z,
  makeRar,
  makeRar4,
  type PackedFixtureEntry
} from '../../../test/helpers/make-packed'
import { makeZip, text } from '../../../test/helpers/make-zip'
import { tmpDir } from '../../../test/helpers/tmp'
import { PackedArchive } from './archive'
import { ImportRefused } from './refusal'

let workerFile: string
beforeAll(async () => {
  workerFile = await buildArchiveWorker()
})

const LIMITS = { maxEntries: 100, maxTotalBytes: 1024 * 1024 }

function files(root: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      const stat = lstatSync(path)
      if (stat.isDirectory()) walk(path)
      else out[relative(root, path)] = stat.isFile() ? readFileSync(path, 'utf8') : 'NOT A FILE'
    }
  }
  walk(root)
  return out
}

interface Unpacked {
  /** The refusal's code, 'ok', or whatever else was thrown. */
  outcome: string
  message: string
  /** Everything there is afterwards, the destination's own surroundings included. */
  files: Record<string, string>
}

async function unpack(
  bytes: Buffer,
  options: { limits?: typeof LIMITS; signal?: AbortSignal; onProgress?: () => void } = {}
): Promise<Unpacked> {
  const outer = tmpDir('archive')
  const dest = join(outer, 'dest')
  mkdirSync(dest)
  const path = join(tmpDir('archive-src'), 'pack')
  writeFileSync(path, bytes)
  let archive: PackedArchive | null = null
  let outcome = 'ok'
  let message = ''
  try {
    archive = await PackedArchive.open(path, { limits: LIMITS, workerFile, ...options })
    await archive.extract(dest, options.onProgress)
  } catch (err) {
    outcome = err instanceof ImportRefused ? err.code : (err as Error).name
    message = (err as Error).message
  } finally {
    await archive?.close()
  }
  return { outcome, message, files: files(outer) }
}

const SONG: PackedFixtureEntry[] = [
  { name: 'Söng 日本', directory: true },
  { name: 'Söng 日本/song.ini', data: text('[song]') },
  { name: 'Söng 日本/empty.txt' },
  { name: 'Söng 日本/notes.chart', data: text('notes') }
]
const UNPACKED = {
  'dest/Söng 日本/empty.txt': '',
  'dest/Söng 日本/notes.chart': 'notes',
  'dest/Söng 日本/song.ini': '[song]'
}

/** Written by 7-Zip 26.06 with its defaults, LZMA2 with a packed index: `a/song.ini`, `a/b.txt`. */
const BY_7ZIP = Buffer.from(
  'N3q8ryccAARoLEh1pQAAAAAAAAAhAAAAAAAAABtOISbgBfAAKF0ANhhAFvgXejwA6kVdAS49ItvmLo47Aoy1+pyMA/tv1iKWJQXE4DsAAAAAAIEzB64P0QDUPKCQoHdexUAYn+rfdQIpz9N7NZInynVkCeqs2zK1wI4ABlM9mV7C+9lI3k5VrF7BR2NuOH/q79BE3L592Gc0LY1rhLSKBIYKq8PAEy3APsEOZUuBOmEeYm/7CH5wNO8SkYyUfeifqsgAAAAXBjABCXUABwsBAAEjAwEBBV0AEAAADICaCgHRUEmIAAA=',
  'base64'
)

describe('unpacking a .7z or .rar', () => {
  it.each([
    ['7z', make7z],
    ['rar', makeRar]
  ])('writes what a %s holds, with names in any script', async (_kind, make) => {
    expect(await unpack(make(SONG))).toEqual({ outcome: 'ok', message: '', files: UNPACKED })
  })

  it('reads a RAR 4 archive, and one 7-Zip compressed', async () => {
    const rar4 = await unpack(makeRar4([{ name: 'a/song.ini', data: text('[song]') }]))
    expect(rar4).toMatchObject({ outcome: 'ok', files: { 'dest/a/song.ini': '[song]' } })
    const lzma = await unpack(BY_7ZIP)
    expect(lzma.outcome).toBe('ok')
    expect(lzma.files['dest/a/song.ini']).toBe('[song]\nname = Packed\n')
    expect(lzma.files['dest/a/b.txt']).toBe('la '.repeat(500))
  })
})

/** What makes an archive hostile is refused from its listing, so nothing is written at all. */
describe('refusing one that is trying something', () => {
  const hostile: [string, PackedFixtureEntry[], string][] = [
    ['climbs out', [{ name: '../out.txt', data: text('x') }], 'unsafe-name'],
    ['is absolute', [{ name: '/tmp/out.txt', data: text('x') }], 'unsafe-name'],
    ['climbs with backslashes', [{ name: 'a\\..\\..\\out.txt', data: text('x') }], 'unsafe-name'],
    ['holds a link', [{ name: 'link', linkTo: '/etc/passwd' }], 'link-entry'],
    [
      'names one file twice',
      [
        { name: 'a/x', data: text('1') },
        { name: 'A/x', data: text('2') }
      ],
      'name-collision'
    ],
    [
      'holds too much',
      [
        { name: 'ok', data: text('x') },
        { name: 'big', data: Buffer.alloc(LIMITS.maxTotalBytes) }
      ],
      'too-large'
    ],
    [
      'holds too many',
      Array.from({ length: 101 }, (_, i) => ({ name: `f${i}`, data: text('x') })),
      'too-many-entries'
    ]
  ]
  for (const [kind, make] of [
    ['7z', make7z],
    ['rar', makeRar]
  ] as const) {
    it.each(hostile)(`a .${kind} that %s`, async (_what, entries, code) => {
      const first = { name: 'first.txt', data: text('fine') }
      expect(await unpack(make([first, ...entries]))).toMatchObject({ outcome: code, files: {} })
    })
  }

  it('one that is password protected, in words', async () => {
    const refused = await unpack(makeRar(SONG, { encryptedHeaders: true }))
    expect(refused).toMatchObject({ outcome: 'encrypted', message: 'it is password protected' })
  })

  it('a rar of kinds it cannot read, saying what to do', async () => {
    const [first] = SONG.filter((entry) => entry.data)
    const link = { name: 'copy', linkTo: first.name }
    expect((await unpack(makeRar([first, { ...link, linkKind: 4 }]))).outcome).toBe('link-entry')
    for (const bytes of [
      makeRar([first, { ...link, linkKind: 5 }]),
      makeRar(SONG, { volume: true })
    ]) {
      const refused = await unpack(bytes)
      expect(refused.outcome).toBe('unsupported-compression')
      expect(refused.message).toMatch(/Unpack it first and drop the folder it makes$/)
    }
  })

  it('one that is something else under the name', async () => {
    for (const bytes of [Buffer.alloc(0), text('hello'), makeZip([{ name: 'a', data: text('x') }])])
      expect((await unpack(Buffer.from(bytes))).outcome).toBe('not-an-archive')
  })
})

describe('refusing one that is damaged', () => {
  it.each([
    ['7z', make7z],
    ['rar', makeRar]
  ])('a %s whose file fails its checksum', async (_kind, make) => {
    const bad = make([{ name: 'a', data: text('hello'), declaredCrc: 1 }])
    expect((await unpack(bad)).outcome).toBe('damaged')
  })

  /**
   * The decoder gives the last file back full length with its end missing, and an archive with no
   * index as an empty one. Every place it can be cut has to come out as a refusal.
   */
  it('one cut short, wherever it is cut', async () => {
    const files = SONG.flatMap(({ name, data }) =>
      data ? [{ name: `f${name.length}`, data }] : []
    )
    const seven = make7z(SONG)
    const five = makeRar(SONG)
    const four = makeRar4(files.map(({ name, data }) => ({ name, data: Buffer.from(data) })))
    const cuts = (whole: Buffer, from: number, to: number): Buffer[] =>
      Array.from({ length: 12 }, (_, i) =>
        whole.subarray(0, from + Math.floor(((to - from) * i) / 11))
      )
    // RAR 4 may leave its ending out, so its last cut is inside the last file.
    for (const cut of [
      ...cuts(seven, 7, seven.length - 1),
      ...cuts(five, 8, five.length - 1),
      ...cuts(four, 8, 19),
      four.subarray(0, four.length - 8)
    ]) {
      expect(`${cut.length}: ${(await unpack(cut)).outcome}`).toBe(`${cut.length}: damaged`)
    }
  })

  it('a rar whose file is not as long as it says', async () => {
    const data = text('hello there, this is a file')
    for (const declaredSize of [data.length + 1, 5000, data.length - 1, 0]) {
      const liar = makeRar([{ name: 'a', data, declaredSize }])
      expect(`${declaredSize} ${(await unpack(liar)).outcome}`).toBe(`${declaredSize} damaged`)
    }
  })
})

describe('stopping', () => {
  it('stops before it starts, and part way', async () => {
    expect((await unpack(make7z(SONG), { signal: AbortSignal.abort() })).outcome).toBe(
      'ImportCanceled'
    )
    const stop = new AbortController()
    const partly = await unpack(make7z(SONG), {
      signal: stop.signal,
      onProgress: () => stop.abort()
    })
    expect(partly.outcome).toBe('ImportCanceled')
    expect(Object.keys(partly.files)).toHaveLength(1)
  })
})
