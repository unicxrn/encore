import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeZip, text, type ZipFixtureEntry } from '../../../test/helpers/make-zip'
import { tmpDir } from '../../../test/helpers/tmp'
import { ImportCanceled, ImportRefused } from './refusal'
import { containedPath, extractZip, readZipListing, type ZipLimits } from './zip'

const LIMITS: ZipLimits = { maxEntries: 1000, maxTotalBytes: 8 * 1024 * 1024 }

/**
 * Somewhere to unpack into, with something next to it that must not change.
 *
 * `dest` is where an archive is allowed to write. `outer` holds it, a bystander file and
 * nothing else, so "nothing was written outside the destination" is a statement about a
 * directory this test owns entirely: list `outer` before and after and compare.
 */
function arena(): { outer: string; dest: string; zip: (bytes: Buffer) => string } {
  const outer = tmpDir('zip')
  const dest = join(outer, 'dest')
  mkdirSync(dest)
  writeFileSync(join(outer, 'bystander.txt'), 'untouched')
  // The archive itself lives elsewhere, so it is not part of what is compared.
  const archives = tmpDir('zip-src')
  let n = 0
  return {
    outer,
    dest,
    zip: (bytes) => {
      const path = join(archives, `a${n++}.zip`)
      writeFileSync(path, bytes)
      return path
    }
  }
}

/** Every path under `root`, with what kind of thing it is. Links are named, never followed. */
function everything(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      const stat = lstatSync(path)
      const kind = stat.isSymbolicLink() ? 'link' : stat.isDirectory() ? 'dir' : 'file'
      out.push(`${kind} ${relative(root, path)}`)
      if (kind === 'dir') walk(path)
    }
  }
  walk(root)
  return out
}

/** The refusal an extraction ends in, or null if it did not refuse. */
async function refusalOf(run: Promise<unknown>): Promise<string | null> {
  try {
    await run
    return null
  } catch (err) {
    if (err instanceof ImportRefused) return err.code
    throw err
  }
}

const CHART: ZipFixtureEntry[] = [
  { name: 'Song/', mode: 0o040755 },
  { name: 'Song/song.ini', data: text('[song]\nname = Zipped\n') },
  { name: 'Song/notes.chart', data: text('x'.repeat(5000)) },
  { name: 'Song/stored.bin', data: text('kept as it is'), method: 'store' },
  { name: 'Song/empty.txt' }
]

/**
 * What Info-ZIP 3.0 wrote for a folder holding a chart: `zip -r -X infozip.zip Pack`.
 *
 * A real archive from a real tool, so the reader is held to something other than the builder in
 * test/helpers/make-zip.ts. It carries what that builder does not write: explicit directory
 * entries with DOS and Unix attributes together, a version-made-by of 3.0 on Unix, and one
 * deflated and two stored files.
 */
const INFOZIP = Buffer.from(
  'UEsDBAoAAAAAALu9nV0AAAAAAAAAAAAAAAAFAAAAUGFjay9QSwMECgAAAAAAu72dXQAAAAAAAAAAAAAAABMAAABQYWNrL0Fy' +
    'dGlzdCAtIFNvbmcvUEsDBAoAAAAAALu9nV0AAAAAAAAAAAAAAAAcAAAAUGFjay9BcnRpc3QgLSBTb25nL2VtcHR5LnR4dFBL' +
    'AwQUAAAACAC7vZ1d8+Kc4AcAAABJAAAAHgAAAFBhY2svQXJ0aXN0IC0gU29uZy9ub3Rlcy5jaGFydEtMpA7gAgBQSwMECgAA' +
    'AAAAu72dXRcj+xwVAAAAFQAAABsAAABQYWNrL0FydGlzdCAtIFNvbmcvc29uZy5pbmlbc29uZ10KbmFtZSA9IFppcHBlZApQ' +
    'SwECHgMKAAAAAAC7vZ1dAAAAAAAAAAAAAAAABQAAAAAAAAAAABAA7UEAAAAAUGFjay9QSwECHgMKAAAAAAC7vZ1dAAAAAAAA' +
    'AAAAAAAAEwAAAAAAAAAAABAA7UEjAAAAUGFjay9BcnRpc3QgLSBTb25nL1BLAQIeAwoAAAAAALu9nV0AAAAAAAAAAAAAAAAc' +
    'AAAAAAAAAAAAAACkgVQAAABQYWNrL0FydGlzdCAtIFNvbmcvZW1wdHkudHh0UEsBAh4DFAAAAAgAu72dXfPinOAHAAAASQAA' +
    'AB4AAAAAAAAAAQAAAKSBjgAAAFBhY2svQXJ0aXN0IC0gU29uZy9ub3Rlcy5jaGFydFBLAQIeAwoAAAAAALu9nV0XI/scFQAA' +
    'ABUAAAAbAAAAAAAAAAEAAACkgdEAAABQYWNrL0FydGlzdCAtIFNvbmcvc29uZy5pbmlQSwUGAAAAAAUABQBTAQAAHwEAAAAA',
  'base64'
)

describe('extractZip, on an honest archive', () => {
  it('unpacks folders, deflated files, stored files and an empty file', async () => {
    const { dest, zip } = arena()
    const listing = await extractZip(zip(makeZip(CHART)), dest, { limits: LIMITS })

    expect(everything(dest)).toEqual([
      'dir Song',
      'file Song/empty.txt',
      'file Song/notes.chart',
      'file Song/song.ini',
      'file Song/stored.bin'
    ])
    expect(readFileSync(join(dest, 'Song/song.ini'), 'utf8')).toBe('[song]\nname = Zipped\n')
    expect(readFileSync(join(dest, 'Song/notes.chart'), 'utf8')).toBe('x'.repeat(5000))
    expect(readFileSync(join(dest, 'Song/stored.bin'), 'utf8')).toBe('kept as it is')
    expect(statSync(join(dest, 'Song/empty.txt')).size).toBe(0)
    expect(listing.fileCount).toBe(4)
    expect(listing.totalBytes).toBe(21 + 5000 + 13)
  })

  it('reads an archive Info-ZIP wrote', async () => {
    const { dest, zip } = arena()
    await extractZip(zip(INFOZIP), dest, { limits: LIMITS })
    expect(everything(dest)).toEqual([
      'dir Pack',
      'dir Pack/Artist - Song',
      'file Pack/Artist - Song/empty.txt',
      'file Pack/Artist - Song/notes.chart',
      'file Pack/Artist - Song/song.ini'
    ])
    expect(readFileSync(join(dest, 'Pack/Artist - Song/song.ini'), 'utf8')).toBe(
      '[song]\nname = Zipped\n'
    )
    expect(readFileSync(join(dest, 'Pack/Artist - Song/notes.chart'), 'utf8')).toBe(
      `${'a'.repeat(72)}\n`
    )
  })

  it('reads a zip64 archive', async () => {
    const { dest, zip } = arena()
    await extractZip(zip(makeZip(CHART, { zip64: true })), dest, { limits: LIMITS })
    expect(readFileSync(join(dest, 'Song/notes.chart'), 'utf8')).toBe('x'.repeat(5000))
    expect(readFileSync(join(dest, 'Song/stored.bin'), 'utf8')).toBe('kept as it is')
  })

  it('makes the folders a file needs when the archive lists no folder entries', async () => {
    const { dest, zip } = arena()
    await extractZip(zip(makeZip([{ name: 'a/b/c/deep.txt', data: text('deep') }])), dest, {
      limits: LIMITS
    })
    expect(readFileSync(join(dest, 'a/b/c/deep.txt'), 'utf8')).toBe('deep')
  })

  it('treats a backslash in a name as a folder separator', async () => {
    const { dest, zip } = arena()
    await extractZip(zip(makeZip([{ name: 'Song\\song.ini', data: text('ini') }])), dest, {
      limits: LIMITS
    })
    expect(everything(dest)).toEqual(['dir Song', 'file Song/song.ini'])
  })

  it('finds the trailer behind an archive comment', async () => {
    const { dest, zip } = arena()
    const comment = Buffer.from('made by somebody, with a comment')
    await extractZip(zip(makeZip(CHART, { comment })), dest, { limits: LIMITS })
    expect(existsSync(join(dest, 'Song/song.ini'))).toBe(true)
  })

  it('reads a name that is not UTF-8 without losing the difference between two of them', async () => {
    const { dest, zip } = arena()
    // 0xE9 and 0xE8 alone are not UTF-8. Whatever they are read as, they must stay two names.
    await extractZip(
      zip(
        makeZip([
          { name: Buffer.from([0x61, 0xe9, 0x2e, 0x74, 0x78, 0x74]), data: text('1'), flags: 0 },
          { name: Buffer.from([0x61, 0xe8, 0x2e, 0x74, 0x78, 0x74]), data: text('2'), flags: 0 }
        ])
      ),
      dest,
      { limits: LIMITS }
    )
    expect(readdirSync(dest)).toHaveLength(2)
  })

  it('reports progress in bytes up to the total it declared', async () => {
    const { dest, zip } = arena()
    const seen: [number, number][] = []
    await extractZip(zip(makeZip(CHART)), dest, {
      limits: LIMITS,
      onProgress: (done, total) => seen.push([done, total])
    })
    expect(seen.at(-1)).toEqual([5034, 5034])
  })
})

/**
 * Every archive below tries to write somewhere it should not, or to be something other than
 * files. Each test makes the same three assertions: it is refused, with the code of the guard
 * that should have caught it; the destination is empty, so the refusal came before any byte
 * was written; and the directory around the destination is exactly as it was.
 */
describe('extractZip, on a hostile archive', () => {
  async function expectTurnedAway(entries: ZipFixtureEntry[], code: string): Promise<void> {
    const { outer, dest, zip } = arena()
    const before = everything(outer)
    expect(await refusalOf(extractZip(zip(makeZip(entries)), dest, { limits: LIMITS }))).toBe(code)
    expect(readdirSync(dest)).toEqual([])
    expect(everything(outer)).toEqual(before)
  }

  it('refuses an entry that climbs out with ..', async () => {
    await expectTurnedAway(
      [
        { name: 'Song/song.ini', data: text('fine') },
        { name: '../escaped.txt', data: text('outside') }
      ],
      'unsafe-name'
    )
  })

  it('refuses a climb hidden behind a folder, and one written with backslashes', async () => {
    await expectTurnedAway([{ name: 'Song/../../escaped.txt', data: text('x') }], 'unsafe-name')
    await expectTurnedAway([{ name: '..\\escaped.txt', data: text('x') }], 'unsafe-name')
  })

  it('refuses an absolute path, and does not write to it', async () => {
    const { outer, dest, zip } = arena()
    // A real absolute path this test owns, so "it was not written" is checked where it
    // would have landed.
    const target = join(outer, 'escaped-absolute.txt')
    const before = everything(outer)
    expect(
      await refusalOf(
        extractZip(
          zip(
            makeZip([
              { name: 'ok.txt', data: text('fine') },
              { name: target, data: text('outside') }
            ])
          ),
          dest,
          { limits: LIMITS }
        )
      )
    ).toBe('unsafe-name')
    expect(existsSync(target)).toBe(false)
    expect(readdirSync(dest)).toEqual([])
    expect(everything(outer)).toEqual(before)
  })

  it('refuses a drive letter and a network path', async () => {
    await expectTurnedAway([{ name: 'C:\\Users\\Public\\x.bat', data: text('x') }], 'unsafe-name')
    await expectTurnedAway([{ name: '\\\\server\\share\\x', data: text('x') }], 'unsafe-name')
  })

  it('refuses a symlink entry, and the file an attacker meant to write through it', async () => {
    const { outer, dest, zip } = arena()
    const before = everything(outer)
    // The classic pair: a link pointing out of the destination, then a file "inside" the link.
    const archive = makeZip([
      { name: 'Song/song.ini', data: text('fine') },
      { name: 'Song/link', data: text(outer), mode: 0o120777, method: 'store' },
      { name: 'Song/link/escaped.txt', data: text('outside') }
    ])
    expect(await refusalOf(extractZip(zip(archive), dest, { limits: LIMITS }))).toBe('link-entry')
    expect(readdirSync(dest)).toEqual([])
    expect(everything(outer)).toEqual(before)
    expect(existsSync(join(outer, 'escaped.txt'))).toBe(false)
  })

  it('refuses a symlink entry even when the archive claims it was not made on Unix', async () => {
    const { dest, zip } = arena()
    // The mode bits with the "made by" byte left at DOS: a reader that only believed the bits
    // from a Unix archive would let this through as a file.
    const bytes = makeZip([{ name: 'link', data: text('/etc'), mode: 0o120777, method: 'store' }])
    const central = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
    bytes[central + 5] = 0
    expect(await refusalOf(extractZip(zip(bytes), dest, { limits: LIMITS }))).toBe('link-entry')
  })

  it('refuses a device or a pipe', async () => {
    await expectTurnedAway([{ name: 'fifo', mode: 0o010644 }], 'link-entry')
    await expectTurnedAway([{ name: 'null', mode: 0o020666 }], 'link-entry')
  })

  it('refuses the same name twice', async () => {
    await expectTurnedAway(
      [
        { name: 'Song/song.ini', data: text('the one a scanner would read') },
        { name: 'Song/song.ini', data: text('the one that would survive') }
      ],
      'name-collision'
    )
  })

  it('refuses two names that differ only by case or by Unicode form', async () => {
    await expectTurnedAway(
      [
        { name: 'Song/song.ini', data: text('a') },
        { name: 'Song/SONG.INI', data: text('b') }
      ],
      'name-collision'
    )
    await expectTurnedAway(
      [
        { name: 'Caf\u00e9/song.ini', data: text('a') },
        { name: 'Cafe\u0301/song.ini', data: text('b') }
      ],
      'name-collision'
    )
  })

  it('refuses a password protected entry and a compression method it cannot read', async () => {
    await expectTurnedAway([{ name: 'a.txt', data: text('x'), flags: 0x801 }], 'encrypted')
    // 9 is Deflate64, which Windows writes for a file past 2 GiB.
    await expectTurnedAway(
      [{ name: 'a.txt', data: text('x'), rawMethod: 9 }],
      'unsupported-compression'
    )
  })
})

describe('extractZip, on an archive built to fill the disk', () => {
  it('refuses on declared size alone, before unpacking anything', async () => {
    const { outer, dest, zip } = arena()
    const before = everything(outer)
    // Honest and simply too big: 3 MiB of zeros in each of four entries is a few kilobytes of
    // archive that unpacks past the 8 MiB ceiling.
    const big = new Uint8Array(3 * 1024 * 1024)
    const archive = makeZip([
      { name: 'a.bin', data: big },
      { name: 'b.bin', data: big },
      { name: 'c.bin', data: big }
    ])
    expect(archive.length).toBeLessThan(64 * 1024)
    expect(await refusalOf(extractZip(zip(archive), dest, { limits: LIMITS }))).toBe('too-large')
    expect(readdirSync(dest)).toEqual([])
    expect(everything(outer)).toEqual(before)
  })

  it('cuts off an entry that inflates past the size it declared', async () => {
    const { outer, dest, zip } = arena()
    const before = everything(outer).filter((line) => !line.includes('dest'))
    // The lie: the directory says 100 bytes, the data inflates to 4 MiB. The declared total is
    // far under the ceiling, so only the guard on the stream itself can catch it.
    const archive = makeZip([
      { name: 'bomb.bin', data: new Uint8Array(4 * 1024 * 1024), declaredSize: 100 }
    ])
    expect(await refusalOf(extractZip(zip(archive), dest, { limits: LIMITS }))).toBe('too-large')
    // Whatever reached the disk before the cut is at most one chunk past the declaration,
    // nowhere near the four megabytes the entry held.
    const written = existsSync(join(dest, 'bomb.bin')) ? statSync(join(dest, 'bomb.bin')).size : 0
    expect(written).toBeLessThan(128 * 1024)
    expect(everything(outer).filter((line) => !line.includes('dest'))).toEqual(before)
  })

  it('refuses more entries than the ceiling, from the trailer alone', async () => {
    const { dest, zip } = arena()
    const many = Array.from({ length: 1001 }, (_, i) => ({ name: `f${i}.txt` }))
    expect(await refusalOf(extractZip(zip(makeZip(many)), dest, { limits: LIMITS }))).toBe(
      'too-many-entries'
    )
    expect(readdirSync(dest)).toEqual([])
  })

  it('counts a zip64 archive by its real entry count, not the marker in the old trailer', async () => {
    const { dest, zip } = arena()
    const many = Array.from({ length: 1001 }, (_, i) => ({ name: `f${i}.txt` }))
    expect(
      await refusalOf(extractZip(zip(makeZip(many, { zip64: true })), dest, { limits: LIMITS }))
    ).toBe('too-many-entries')
  })
})

describe('extractZip, on a damaged archive', () => {
  it('refuses a file that is not a zip', async () => {
    const { dest, zip } = arena()
    expect(
      await refusalOf(extractZip(zip(Buffer.from('just some text')), dest, { limits: LIMITS }))
    ).toBe('not-a-zip')
    expect(await refusalOf(extractZip(zip(Buffer.alloc(0)), dest, { limits: LIMITS }))).toBe(
      'not-a-zip'
    )
  })

  it('refuses an archive cut short', async () => {
    const { dest, zip } = arena()
    const whole = makeZip(CHART)
    expect(
      await refusalOf(
        extractZip(zip(whole.subarray(0, whole.length - 30)), dest, { limits: LIMITS })
      )
    ).toBe('not-a-zip')
  })

  it('refuses an entry whose bytes do not match its checksum', async () => {
    const { dest, zip } = arena()
    const archive = makeZip([{ name: 'a.txt', data: text('hello'), declaredCrc: 0x12345678 }])
    expect(await refusalOf(extractZip(zip(archive), dest, { limits: LIMITS }))).toBe('damaged')
  })

  it('refuses an entry shorter than it declares', async () => {
    const { dest, zip } = arena()
    const archive = makeZip([{ name: 'a.txt', data: text('hello'), declaredSize: 500 }])
    expect(await refusalOf(extractZip(zip(archive), dest, { limits: LIMITS }))).toBe('damaged')
  })

  it('refuses an entry whose data is not a deflate stream', async () => {
    const { dest, zip } = arena()
    const bytes = makeZip([{ name: 'a.txt', data: text('hello world, hello world') }])
    // Past the 30 byte local header and the 5 byte name: the first bytes of the payload.
    bytes.fill(0xff, 35, 40)
    expect(await refusalOf(extractZip(zip(bytes), dest, { limits: LIMITS }))).toBe('damaged')
  })

  it('refuses a trailer that promises more entries than the index holds', async () => {
    const { dest, zip } = arena()
    const archive = makeZip(CHART, { declaredEntryCount: 40 })
    expect(await refusalOf(extractZip(zip(archive), dest, { limits: LIMITS }))).toBe('damaged')
  })
})

describe('extractZip, and what is already there', () => {
  it('never replaces a file that is already in the destination', async () => {
    const { dest, zip } = arena()
    mkdirSync(join(dest, 'Song'))
    writeFileSync(join(dest, 'Song/song.ini'), 'the one that was here')
    await expect(extractZip(zip(makeZip(CHART)), dest, { limits: LIMITS })).rejects.toThrow(
      /EEXIST/
    )
    expect(readFileSync(join(dest, 'Song/song.ini'), 'utf8')).toBe('the one that was here')
  })

  it('stops between entries when it is canceled', async () => {
    const { dest, zip } = arena()
    const controller = new AbortController()
    const entries = Array.from({ length: 50 }, (_, i) => ({
      name: `f${String(i).padStart(2, '0')}.txt`,
      data: text('x'.repeat(100))
    }))
    await expect(
      extractZip(zip(makeZip(entries)), dest, {
        limits: LIMITS,
        signal: controller.signal,
        onProgress: (done) => {
          if (done >= 500) controller.abort()
        }
      })
    ).rejects.toBeInstanceOf(ImportCanceled)
    const written = readdirSync(dest).length
    expect(written).toBeGreaterThan(0)
    expect(written).toBeLessThan(50)
  })
})

describe('readZipListing', () => {
  it('says what an archive holds without unpacking it', async () => {
    const { zip } = arena()
    const listing = await readZipListing(zip(makeZip(CHART)), LIMITS)
    expect(listing.entries.map((e) => e.segments.join('/'))).toEqual([
      'Song',
      'Song/song.ini',
      'Song/notes.chart',
      'Song/stored.bin',
      'Song/empty.txt'
    ])
    expect(listing.entries[0].directory).toBe(true)
    expect(listing.fileCount).toBe(4)
  })
})

/**
 * MUTATION: the second guard, provoked on its own.
 *
 * `safeEntrySegments` refuses every climbing name before `containedPath` is reached, so no
 * archive can show that `containedPath` works: with its body deleted every test above still
 * passes. This hands it the segments directly, which is the state the function exists for: the
 * first guard has a bug, and something that climbs got through. second-guard.test.ts drives the
 * same thing end to end, with the first guard replaced by one that lets everything pass.
 */
describe('MUTATION: containedPath is a guard in its own right', () => {
  it('refuses segments that leave the root, which the name check would never hand it', () => {
    const root = tmpDir('contain')
    const code = (segments: string[]): string | null => {
      try {
        containedPath(root, segments, segments.join('/'))
        return null
      } catch (err) {
        return err instanceof ImportRefused ? err.code : 'threw something else'
      }
    }
    expect(code(['..', 'escaped.txt'])).toBe('escapes')
    expect(code(['a', '..', '..', 'escaped.txt'])).toBe('escapes')
    // A sibling whose name starts with the root's own name is outside it.
    expect(code(['..', `${root.split('/').pop()}-evil`, 'x'])).toBe('escapes')
    // The root itself is not inside the root: an entry may not replace the destination.
    expect(code(['a', '..'])).toBe('escapes')
    expect(code(['Song', 'song.ini'])).toBeNull()
  })
})
