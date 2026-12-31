import { lstatSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { buildArchiveWorker, make7z } from '../../../test/helpers/make-packed'
import { makeZip, text } from '../../../test/helpers/make-zip'
import { tmpDir } from '../../../test/helpers/tmp'
import { ImportRefused } from './refusal'

/**
 * MUTATION: the name check, replaced by one that refuses nothing.
 *
 * This is the bug the second guard is there for, made on purpose: `safeEntrySegments` splits
 * the name and hands every segment back, `..` included, and the collision check is switched
 * off with it. If extraction is still safe with this in place, containment does not rest on
 * the name check being right.
 *
 * In its own file because the mock replaces the module for every test beside it.
 */
vi.mock('./entry-name', () => ({
  safeEntrySegments: (name: string) => name.replaceAll('\\', '/').split('/').filter(Boolean),
  assertNoCollisions: () => {},
  collisionKey: (segments: string[]) => segments.join('/')
}))

const { extractZip } = await import('./zip')
const { PackedArchive } = await import('./archive')

function everything(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      out.push(relative(root, path))
      if (lstatSync(path).isDirectory()) walk(path)
    }
  }
  walk(root)
  return out
}

describe('MUTATION: extraction with the name check broken', () => {
  it('still writes nothing outside the destination, and says which guard stopped it', async () => {
    const outer = tmpDir('second-guard')
    const dest = join(outer, 'dest')
    mkdirSync(dest)
    writeFileSync(join(outer, 'bystander.txt'), 'untouched')
    const zipPath = join(tmpDir('second-guard-src'), 'climb.zip')
    writeFileSync(
      zipPath,
      makeZip([
        { name: '../escaped.txt', data: text('outside') },
        { name: 'Song/../../escaped-too.txt', data: text('outside') }
      ])
    )

    const refused = await extractZip(zipPath, dest, {
      limits: { maxEntries: 100, maxTotalBytes: 1024 * 1024 }
    }).then(
      () => null,
      (err: unknown) => (err instanceof ImportRefused ? err.code : String(err))
    )

    // 'escapes', not 'unsafe-name': the first guard said nothing, and this is the second.
    expect(refused).toBe('escapes')
    expect(everything(outer)).toEqual(['bystander.txt', 'dest'])
  })

  it('still will not let two entries land on one file', async () => {
    const dest = tmpDir('second-guard-dupe')
    const zipPath = join(tmpDir('second-guard-src2'), 'dupe.zip')
    writeFileSync(
      zipPath,
      makeZip([
        { name: 'song.ini', data: text('first') },
        { name: 'song.ini', data: text('second') }
      ])
    )
    // The collision check is off, so the exclusive create is what is left.
    await expect(
      extractZip(zipPath, dest, { limits: { maxEntries: 100, maxTotalBytes: 1024 * 1024 } })
    ).rejects.toThrow(/EEXIST/)
  })

  it('holds for a .7z as well', async () => {
    const outer = tmpDir('second-guard')
    const dest = join(outer, 'dest')
    mkdirSync(dest)
    const path = join(tmpDir('second-guard-src'), 'climb.7z')
    writeFileSync(path, make7z([{ name: '../escaped.txt', data: text('outside') }]))
    const archive = await PackedArchive.open(path, {
      limits: { maxEntries: 100, maxTotalBytes: 1024 * 1024 },
      workerFile: await buildArchiveWorker()
    })
    await expect(archive.extract(dest)).rejects.toMatchObject({ code: 'escapes' })
    await archive.close()
    expect(everything(outer)).toEqual(['dest'])
  })
})
