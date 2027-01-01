import { mkdir, open, readFile, realpath, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { ArchiveJob, ArchiveReply } from './archive-worker'
import { assertNoCollisions, safeEntrySegments } from './entry-name'
import { ImportCanceled, ImportRefused, throwIfCanceled } from './refusal'
import { assertFileType, assertUnderLimits, containedPath, type ZipLimits } from './zip'

/**
 * Reads `.7z` and `.rar`, under the rules zip.ts sets out for an archive from anywhere.
 *
 * The same guards in the same order: the whole listing is judged before a byte is written, names
 * go through `safeEntrySegments` and `assertNoCollisions`, links are refused, sizes and counts
 * are capped, the joined path is checked again at the write, and every file is created
 * exclusively. The decoding is libarchive's, in a thread of its own; see archive-worker.ts.
 *
 * Two things differ from a zip. The decoder needs the whole archive in memory, so there is a
 * largest one it takes. And the listing costs a full read of an archive packed as one block,
 * which many are, because nothing short of unpacking it says where the next file starts.
 */

/**
 * The largest archive that is opened.
 *
 * The decoder's memory ends at 2 GiB, and it has to hold the archive, the largest file in it and
 * the window the compression looks back through.
 */
export const MAX_ARCHIVE_BYTES = 1.5 * 1024 ** 3

const SEVEN_ZIP = Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])
/** What RAR 4 and RAR 5 files both start with. */
const RAR = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07])
const SEVEN_ZIP_HEADER = 32

export interface PackedEntry {
  /** The name as the archive spells it, for messages. Never joined to a path. */
  name: string
  segments: string[]
  directory: boolean
  size: number
}

export interface PackedListing {
  entries: PackedEntry[]
  totalBytes: number
  fileCount: number
}

export interface OpenPackedOptions {
  limits: ZipLimits
  /** The built `archive-worker.ts`. */
  workerFile: string
  signal?: AbortSignal
}

/** Whether the file starts as one of the two, and is as long as it says. */
async function checkStart(path: string): Promise<void> {
  const file = await open(path, 'r')
  try {
    const { size } = await file.stat()
    const start = Buffer.alloc(SEVEN_ZIP_HEADER)
    const { bytesRead } = await file.read(start, 0, start.length, 0)
    const isSevenZip = start.subarray(0, SEVEN_ZIP.length).equals(SEVEN_ZIP)
    // The decoder tries every format it knows on what it is given, disc images and tape archives
    // among them, so what gets that far is held to the two that were offered.
    if (!isSevenZip && !start.subarray(0, RAR.length).equals(RAR)) {
      throw new ImportRefused('not-an-archive', 'it is not a .7z or .rar archive')
    }
    // A .7z keeps its index at the end, and the decoder takes one with no index for an empty one.
    const cutShort =
      isSevenZip &&
      (bytesRead < SEVEN_ZIP_HEADER ||
        start.readBigUInt64LE(12) + start.readBigUInt64LE(20) > BigInt(size - SEVEN_ZIP_HEADER))
    if (cutShort) throw new ImportRefused('damaged', 'the archive is damaged or cut short')
    if (size > MAX_ARCHIVE_BYTES) {
      throw new ImportRefused(
        'too-large',
        'it is over 1.5 GB, which is the most Encore can open of this kind. Unpack it first and drop the folder it makes'
      )
    }
  } finally {
    await file.close()
  }
}

let decoder: Promise<Uint8Array> | null = null

/** libarchive itself, read once and handed to each worker. */
function decoderBytes(): Promise<Uint8Array> {
  decoder ??= readFile(
    createRequire(import.meta.url).resolve('libarchive.js/dist/libarchive.wasm')
  ).catch((err: unknown) => {
    decoder = null
    throw err
  })
  return decoder
}

export class PackedArchive {
  private constructor(
    private readonly worker: Worker,
    private readonly signal: AbortSignal | undefined,
    readonly listing: PackedListing
  ) {}

  /** Open an archive and judge its listing. The caller has to `close` what this returns. */
  static async open(path: string, options: OpenPackedOptions): Promise<PackedArchive> {
    throwIfCanceled(options.signal)
    await checkStart(path)
    const job: ArchiveJob = { path, wasm: await decoderBytes(), ...options.limits }
    const worker = new Worker(options.workerFile, { workerData: job })
    try {
      const reply = await answer(worker, options.signal)
      if (reply.kind !== 'listing') throw new Error(`Expected a listing, got ${reply.kind}`)
      const entries: PackedEntry[] = []
      let totalBytes = 0
      let fileCount = 0
      for (const { name, type, size } of reply.entries) {
        const directory = assertFileType(type, name) || /[/\\]$/.test(name)
        const segments = safeEntrySegments(name)
        if (!directory) {
          if (segments.length === 0) {
            throw new ImportRefused('damaged', 'the archive is damaged (an entry has no name)')
          }
          totalBytes += size
          fileCount++
        }
        entries.push({ name, segments, directory, size })
        assertUnderLimits(entries.length, totalBytes, options.limits)
      }
      assertNoCollisions(entries)
      return new PackedArchive(worker, options.signal, { entries, totalBytes, fileCount })
    } catch (err) {
      await worker.terminate()
      throw err
    }
  }

  /** Unpack into `destDir`, which must exist and should be empty. As `extractZip`. */
  async extract(
    destDir: string,
    onProgress?: (doneBytes: number, totalBytes: number) => void
  ): Promise<void> {
    const root = await realpath(destDir)
    let done = 0
    for (const [index, entry] of this.listing.entries.entries()) {
      throwIfCanceled(this.signal)
      if (entry.segments.length === 0) continue
      const target = containedPath(root, entry.segments, entry.name)
      if (entry.directory) {
        await mkdir(target, { recursive: true })
        continue
      }
      const reply = await answer(this.worker, this.signal, index)
      if (reply.kind !== 'data' || reply.data.length !== entry.size) {
        throw new ImportRefused('damaged', `the archive is damaged ("${entry.name}")`)
      }
      await mkdir(dirname(target), { recursive: true })
      // 'wx' for the reason zip.ts gives: nothing in a fresh staging directory should be there.
      await writeFile(target, reply.data, { flag: 'wx' })
      done += entry.size
      onProgress?.(done, this.listing.totalBytes)
    }
    await answer(this.worker, this.signal, 'end')
  }

  /** Ends the thread, which is what gives its memory back. */
  async close(): Promise<void> {
    await this.worker.terminate()
  }
}

/** Ask the worker something, or nothing the first time, and wait for the one reply it sends. */
function answer(
  worker: Worker,
  signal: AbortSignal | undefined,
  ask?: number | 'end'
): Promise<ArchiveReply> {
  return new Promise((resolve, reject) => {
    const settle = (finish: () => void): void => {
      worker.off('message', onMessage)
      worker.off('error', onError)
      worker.off('exit', onExit)
      signal?.removeEventListener('abort', onAbort)
      finish()
    }
    const onMessage = (reply: ArchiveReply): void =>
      settle(() =>
        reply.kind === 'refused'
          ? reject(new ImportRefused(reply.code, reply.message))
          : resolve(reply)
      )
    const onError = (err: Error): void => settle(() => reject(err))
    const onExit = (): void => settle(() => reject(new Error('The archive reader stopped')))
    const onAbort = (): void => {
      void worker.terminate()
      settle(() => reject(new ImportCanceled()))
    }
    worker.on('message', onMessage)
    worker.on('error', onError)
    worker.on('exit', onExit)
    signal?.addEventListener('abort', onAbort)
    if (signal?.aborted) onAbort()
    else if (ask !== undefined) worker.postMessage(ask)
  })
}
