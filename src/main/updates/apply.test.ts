import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { chartSng, writeChartFolder, type ChartSpec } from '../../../test/helpers/import-charts'
import { tmpDir } from '../../../test/helpers/tmp'
import type { DownloadInput, VersionTarget } from '../../shared/schemas'
import { openCatalog, type CatalogDb } from '../catalog/db'
import { getChartByPath } from '../catalog/queries'
import { scanChart } from '../catalog/scanner'
import type { runDownload } from '../downloads/download'
import { extractSngEntries, readSngFile } from '../downloads/sng'
import { inspectChart } from '../import/inspect'
import { applyVersion, recordVersion, type ApplyVersionDeps } from './apply'
import { outdatedCount, storedVerdicts } from './library-store'

const SONG: ChartSpec = { name: 'Crash', artist: 'Eden', charter: 'Chezy' }
const OLD = { ...SONG, version: 0 }
const NEW = { ...SONG, version: 3 }
const MD5 = 'd'.repeat(32)
type Shape = 'sng' | 'folder'

function put(path: string, shape: Shape, spec: ChartSpec): string {
  mkdirSync(dirname(path), { recursive: true })
  if (shape === 'sng') writeFileSync(path, chartSng(spec))
  else writeChartFolder(path, spec)
  return path
}

const hashOf = async (path: string, type: Shape): Promise<string> =>
  (await inspectChart({ path, type })).chartHash!

/** The real finalize step over bytes from memory: a `.sng` always arrives, whatever is wanted. */
function serving(spec: ChartSpec): typeof runDownload {
  return async (job) => {
    const part = join(job.tmpDir, `${job.tmpKey}.part`)
    writeFileSync(part, chartSng(spec))
    if (job.format === 'sng') {
      renameSync(part, join(job.destDir, `${job.folderName}.sng`))
      return join(job.destDir, `${job.folderName}.sng`)
    }
    const dir = join(job.destDir, job.folderName)
    mkdirSync(dir)
    for (const { fileName, data } of await readSngFile(part, extractSngEntries)) {
      writeFileSync(join(dir, fileName), data)
    }
    rmSync(part)
    return dir
  }
}

interface Rig {
  lib: string
  path: string
  trashed: string[]
  input: DownloadInput & { version: VersionTarget }
  deps: ApplyVersionDeps
  run: (signal?: AbortSignal) => Promise<string>
  /** Everything in the library but the staging folder. */
  files: () => string[]
}

async function rig(shape: Shape, how: VersionTarget['how'], at = 'packs/My Crash'): Promise<Rig> {
  const lib = tmpDir('apply-version')
  const bin = tmpDir('apply-trash')
  const path = put(join(lib, shape === 'sng' ? `${at}.sng` : at), shape, OLD)
  const wanted = put(join(tmpDir('apply-wanted'), 'new.sng'), 'sng', NEW)
  const trashed: string[] = []
  const r: Rig = {
    lib,
    path,
    trashed,
    input: {
      md5: MD5,
      url: 'https://files.example/x.sng',
      folderName: 'Eden - Crash (Chezy)',
      version: {
        path,
        chartType: shape,
        how,
        localHash: await hashOf(path, shape),
        remoteHash: await hashOf(wanted, 'sng')
      }
    },
    deps: {
      libraryFolders: [{ path: lib }],
      trash: async (target) => {
        renameSync(target, join(bin, `${trashed.length}`))
        trashed.push(target)
      },
      download: serving(NEW)
    },
    run: (signal = new AbortController().signal) => applyVersion(r.input, r.deps, vi.fn(), signal),
    files: () =>
      readdirSync(lib, { recursive: true })
        .map(String)
        .filter((name) => !name.startsWith('.encore-tmp'))
        .sort()
  }
  return r
}

describe.each<Shape>(['sng', 'folder'])('replacing a %s chart', (shape) => {
  it('puts the new version exactly where the old one was, and the old one in the Trash', async () => {
    const r = await rig(shape, 'replace')
    const names = r.files()
    expect(await r.run()).toBe(r.path)
    expect(await hashOf(r.path, shape)).toBe(r.input.version.remoteHash)
    expect(r.trashed).toEqual([r.path])
    if (shape === 'sng') expect(r.files()).toEqual(names)
    expect(readdirSync(join(r.lib, '.encore-tmp'))).toEqual([])
  })

  it('keeps both, the new one beside the old under a name of its own', async () => {
    const r = await rig(shape, 'keep')
    const landed = await r.run()
    const suffix = shape === 'sng' ? '.sng' : ''
    expect(landed).toBe(join(r.lib, 'packs', `Eden - Crash (Chezy)${suffix}`))
    expect(await hashOf(landed, shape)).toBe(r.input.version.remoteHash)
    expect(await hashOf(r.path, shape)).toBe(r.input.version.localHash)
    expect(r.trashed).toEqual([])
  })

  it('numbers the new name when the old copy already has it', async () => {
    const r = await rig(shape, 'keep', 'Eden - Crash (Chezy)')
    expect(await r.run()).toMatch(/Eden - Crash \(Chezy\) \(2\)(\.sng)?$/)
    expect(await hashOf(r.path, shape)).toBe(r.input.version.localHash)
  })
})

/** Every one of these has to leave the library as it was, byte for byte. */
describe('when something is wrong before the Trash', () => {
  async function refuses(r: Rig, message: RegExp, signal?: AbortSignal): Promise<void> {
    const names = r.files()
    const bytes = existsSync(r.path) ? readFileSync(r.path) : null
    await expect(r.run(signal)).rejects.toThrow(message)
    expect(r.trashed).toEqual([])
    expect(r.files()).toEqual(names)
    if (bytes !== null) expect(readFileSync(r.path).equals(bytes)).toBe(true)
    if (existsSync(join(r.lib, '.encore-tmp'))) {
      expect(readdirSync(join(r.lib, '.encore-tmp'))).toEqual([])
    }
  }

  // Mutation: drop the remoteHash comparison and the wrong chart takes the old one's place.
  it('refuses a chart that is not the one Chorus listed', async () => {
    const r = await rig('sng', 'replace')
    r.deps.download = serving({ ...SONG, version: 9 })
    await refuses(r, /different chart from the one it listed/)
  })

  it('refuses something that is not a chart', async () => {
    const r = await rig('sng', 'replace')
    r.deps.download = async (job) => {
      writeFileSync(join(job.destDir, 'chart.sng'), '<html>busy</html>')
      return join(job.destDir, 'chart.sng')
    }
    await refuses(r, /What Chorus sent could not be read/)
  })

  // Mutation: drop the localHash comparison and a chart nobody was shown goes to the Trash.
  // Two versions of one chart taken one after the other is how a user gets here.
  it('refuses to replace a chart that is no longer the one compared', async () => {
    const r = await rig('sng', 'replace')
    writeFileSync(r.path, chartSng({ ...SONG, version: 5 }))
    await refuses(r, /has changed since Encore compared it/)
  })

  it('leaves everything alone when the Trash refuses', async () => {
    const r = await rig('sng', 'replace')
    r.deps.trash = () => Promise.reject(new Error('no trash on this drive'))
    await refuses(r, /no trash on this drive/)
  })

  it('stops for a cancel that arrives after the download', async () => {
    const r = await rig('sng', 'replace')
    const controller = new AbortController()
    const download = serving(NEW)
    r.deps.download = async (...args) => {
      const staged = await download(...args)
      controller.abort()
      return staged
    }
    await refuses(r, /abort/i, controller.signal)
  })

  it('refuses a chart outside the library, and one that has moved', async () => {
    const outside = await rig('sng', 'replace')
    outside.deps.libraryFolders = [{ path: tmpDir('another-library') }]
    await refuses(outside, /outside the library folders/)
    const moved = await rig('sng', 'replace')
    rmSync(moved.path)
    await refuses(moved, /not where it was/)
  })
})

describe('when something is wrong after the Trash', () => {
  /**
   * The assertion that what is in place is what was verified, by both multiplayer identities.
   *
   * Mutation: drop the `sameIdentity` check and this resolves.
   */
  it('does not report success for a chart that changed on its way in', async () => {
    const r = await rig('sng', 'replace')
    r.deps.place = (_staged, destination) =>
      writeFileSync(destination, chartSng({ ...SONG, version: 7 }))
    await expect(r.run()).rejects.toThrow(/did not arrive intact\. Your old copy is in the Trash\./)
  })

  it('says where the old copy is when the new one cannot be moved in', async () => {
    const r = await rig('sng', 'replace')
    r.deps.place = () => {
      throw new Error('disk full')
    }
    await expect(r.run()).rejects.toThrow('disk full. Your old copy is in the Trash.')
  })

  it('lands beside something that took the name meanwhile, and not over it', async () => {
    const r = await rig('sng', 'replace')
    const { trash } = r.deps
    r.deps.trash = async (target) => {
      await trash(target)
      writeFileSync(target, 'somebody else')
    }
    expect(await r.run()).toBe(join(r.lib, 'packs', 'Eden - Crash (Chezy).sng'))
    expect(readFileSync(r.path, 'utf8')).toBe('somebody else')
  })
})

describe('what the catalog says afterwards', () => {
  const art = { dir: tmpDir('apply-art'), encode: () => null } as never

  async function indexed(r: Rig): Promise<CatalogDb> {
    const db = openCatalog(join(tmpDir('apply-db'), 'catalog.db'))
    await scanChart(db, { path: r.path, type: r.input.version.chartType }, art)
    return db
  }

  it('holds the new notes at the old path, and knows Chorus serves them', async () => {
    const r = await rig('sng', 'replace')
    const db = await indexed(r)
    const before = getChartByPath(db, r.path)
    const verdict = await recordVersion(db, r.input.version, before, await r.run(), art, 9_000)
    expect(verdict?.kind).toBe('current')
    expect(getChartByPath(db, r.path)?.chartHash).toBe(r.input.version.remoteHash)
    expect(storedVerdicts(db).get(r.path)).toEqual({
      chartHash: r.input.version.remoteHash,
      verdict: 'current',
      checkedAt: 9_000
    })
    expect(outdatedCount(db)).toBe(0)
  })

  it('drops the old row when the new version had to land beside it', async () => {
    const r = await rig('sng', 'replace')
    const db = await indexed(r)
    const beside = put(join(r.lib, 'packs', 'beside.sng'), 'sng', NEW)
    const before = getChartByPath(db, r.path)
    await recordVersion(db, r.input.version, before, beside, art, 1)
    expect(getChartByPath(db, r.path)).toBeNull()
    expect(getChartByPath(db, beside)).not.toBeNull()
  })

  it('leaves the old row alone when both were kept', async () => {
    const r = await rig('sng', 'keep')
    const db = await indexed(r)
    const landed = await r.run()
    await recordVersion(db, r.input.version, getChartByPath(db, r.path), landed, art, 1)
    expect(getChartByPath(db, r.path)?.chartHash).toBe(r.input.version.localHash)
    expect(getChartByPath(db, landed)?.chartHash).toBe(r.input.version.remoteHash)
  })
})
