import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, open, realpath, writeFile, type FileHandle } from 'node:fs/promises'
import { dirname, join, sep } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { crc32, createInflateRaw } from 'node:zlib'
import { assertNoCollisions, safeEntrySegments } from './entry-name'
import { ImportCanceled, ImportRefused, throwIfCanceled } from './refusal'

/**
 * A zip extractor for archives nobody vouches for.
 *
 * `sidecars/unzip.ts` is not this and could not become it. That reader pulls ONE entry out by
 * exact name, from an archive whose SHA-256 was checked against a pinned value before it was
 * opened, and says in its own header that the failure it has to survive is "our own
 * mis-parsing, not a hostile input". It never joins an entry name to a path, so it has no
 * traversal guard to reuse; it refuses zip64, which a song pack past 4 GiB needs; and it has no
 * ceiling on anything, because the one archive it reads is a known size.
 *
 * An imported archive is the opposite case: whatever the user was handed, from anywhere. So
 * everything here assumes the archive is trying something:
 *
 * - **Names** go through `safeEntrySegments` and `assertNoCollisions` before a single byte is
 *   written, and the joined path is checked for containment again at the write. Either guard
 *   alone is enough; there are two so that a bug in one is not an arbitrary file write.
 * - **Links and special files** are refused by the mode bits in the entry's attributes. Nothing
 *   here creates a symlink in any case: every entry is written as an ordinary file, so a link
 *   entry could only ever become a small text file. Refusing it anyway means an archive built to
 *   attack some other extractor is turned away whole instead of half unpacked.
 * - **Size** is bounded twice. The sizes the directory DECLARES are summed and refused past the
 *   ceiling before anything is unpacked, and each entry is cut off the moment it inflates past
 *   what it declared. The second is what stops a bomb that lies: 42 KiB claiming to be 42 KiB
 *   and inflating to 4 GiB fails at byte 42,001.
 * - **Count** is bounded from the trailer, before the directory is read into memory.
 * - **Nothing is overwritten.** Every file is created exclusively, so two entries that reach one
 *   path by a route the collision check did not foresee fail loudly.
 *
 * Supported: stored and deflated entries, zip64, data descriptors (sizes are read from the
 * central directory, which always has them). Refused whole: encryption, any other compression
 * method (Windows writes Deflate64 for a file past 2 GiB; nothing in Node inflates it), and
 * archives split across volumes.
 *
 * Everything is streamed and nothing is synchronous: this runs in the main process, where a
 * blocking read of a 4 GiB pack would freeze the window for as long as it took.
 */

const EOCD_SIGNATURE = 0x06054b50
const EOCD64_LOCATOR_SIGNATURE = 0x07064b50
const EOCD64_SIGNATURE = 0x06064b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50

/** An end-of-central-directory record with an empty comment, which is its minimum size. */
const EOCD_SIZE = 22
/** The comment length is a uint16, so the record can start at most this far from the end. */
const MAX_COMMENT = 0xffff
const EOCD64_LOCATOR_SIZE = 20
const EOCD64_SIZE = 56
const CENTRAL_HEADER_SIZE = 46
const LOCAL_HEADER_SIZE = 30

const METHOD_STORED = 0
const METHOD_DEFLATED = 8

/** General purpose bit 0: the entry is encrypted. Bit 6 is the strong form of the same thing. */
const FLAG_ENCRYPTED = 0x1 | 0x40
/** General purpose bit 11: the name is UTF-8. */
const FLAG_UTF8 = 0x800

const ZIP64_EXTRA = 0x0001
const MARKER_16 = 0xffff
const MARKER_32 = 0xffffffff

/** The file-type bits of a Unix mode, and the two types an archive may hold. */
const S_IFMT = 0o170000
const S_IFREG = 0o100000
const S_IFDIR = 0o040000
const S_IFLNK = 0o120000

/**
 * The most a central directory may occupy.
 *
 * It is read into memory whole, so its size has to be bounded by something other than the
 * archive's say-so. A real entry costs about a hundred bytes, which puts the ceiling below at
 * several hundred thousand entries, far past `maxEntries`; what it stops is a directory padded
 * with megabytes of extra fields to exhaust memory before the entry count is ever compared.
 */
const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024

export interface ZipLimits {
  /** Entries the archive may declare, files and folders together. */
  maxEntries: number
  /** Bytes the archive may unpack to, summed over what every entry declares. */
  maxTotalBytes: number
}

export interface ZipEntry {
  /** The name exactly as the archive spells it, for messages. Never joined to a path. */
  name: string
  /** The name as safe path segments. Empty for an entry that names nothing. */
  segments: string[]
  directory: boolean
  method: number
  crc32: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
}

export interface ZipListing {
  entries: ZipEntry[]
  /** What the files declare they unpack to, summed. Already checked against the ceiling. */
  totalBytes: number
  fileCount: number
}

interface Trailer {
  entryCount: number
  directoryOffset: number
  directorySize: number
}

const damaged = (what: string): ImportRefused =>
  new ImportRefused('damaged', `the archive is damaged or cut short (${what})`)

/** Reads exactly `length` bytes at `position`, or refuses the archive as truncated. */
async function readAt(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length)
  const { bytesRead } = await handle.read(buffer, 0, length, position)
  if (bytesRead !== length) throw damaged('it ends before its own index does')
  return buffer
}

/** A uint64 as a number, refused when it is past what a number holds exactly. */
function readSafeUInt64(buffer: Buffer, offset: number): number {
  const value = buffer.readBigUInt64LE(offset)
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw damaged('a size in it is not a real size')
  return Number(value)
}

async function readTrailer(handle: FileHandle, size: number): Promise<Trailer> {
  if (size < EOCD_SIZE) throw new ImportRefused('not-a-zip', 'it is not a zip archive')
  const tailSize = Math.min(size, EOCD_SIZE + MAX_COMMENT)
  const tailStart = size - tailSize
  const tail = await readAt(handle, tailStart, tailSize)

  // Backwards, and only accepting a record whose declared comment runs exactly to the end of
  // the file: the four signature bytes turn up by chance in any large compressed payload, and
  // an attacker can plant them on purpose.
  let at = -1
  for (let i = tail.length - EOCD_SIZE; i >= 0; i--) {
    if (tail.readUInt32LE(i) !== EOCD_SIGNATURE) continue
    if (tail.readUInt16LE(i + 20) !== tail.length - i - EOCD_SIZE) continue
    at = i
    break
  }
  if (at === -1) throw new ImportRefused('not-a-zip', 'it is not a zip archive, or it is cut short')

  const disk = tail.readUInt16LE(at + 4)
  const directoryDisk = tail.readUInt16LE(at + 6)
  let entryCount = tail.readUInt16LE(at + 10)
  let directorySize = tail.readUInt32LE(at + 12)
  let directoryOffset = tail.readUInt32LE(at + 16)

  if (
    entryCount === MARKER_16 ||
    directorySize === MARKER_32 ||
    directoryOffset === MARKER_32 ||
    disk === MARKER_16
  ) {
    // Zip64: the real figures are in a second record, found through a locator that sits
    // immediately before this one.
    const locatorAt = tailStart + at - EOCD64_LOCATOR_SIZE
    if (locatorAt < 0) throw damaged('its zip64 index is missing')
    const locator = await readAt(handle, locatorAt, EOCD64_LOCATOR_SIZE)
    if (locator.readUInt32LE(0) !== EOCD64_LOCATOR_SIGNATURE) {
      throw damaged('its zip64 index is missing')
    }
    if (locator.readUInt32LE(4) !== 0 || locator.readUInt32LE(16) > 1) {
      throw new ImportRefused('unsupported-compression', 'it is split across several files')
    }
    const recordAt = readSafeUInt64(locator, 8)
    if (recordAt + EOCD64_SIZE > size) throw damaged('its zip64 index runs past the end')
    const record = await readAt(handle, recordAt, EOCD64_SIZE)
    if (record.readUInt32LE(0) !== EOCD64_SIGNATURE) throw damaged('its zip64 index is unreadable')
    if (record.readUInt32LE(16) !== 0 || record.readUInt32LE(20) !== 0) {
      throw new ImportRefused('unsupported-compression', 'it is split across several files')
    }
    entryCount = readSafeUInt64(record, 32)
    directorySize = readSafeUInt64(record, 40)
    directoryOffset = readSafeUInt64(record, 48)
  } else if (disk !== 0 || directoryDisk !== 0) {
    throw new ImportRefused('unsupported-compression', 'it is split across several files')
  }

  if (directoryOffset + directorySize > size) throw damaged('its index runs past the end')
  return { entryCount, directoryOffset, directorySize }
}

/**
 * An entry's name as text.
 *
 * UTF-8 when the entry says so, and also when it does not but the bytes happen to be valid
 * UTF-8, which is what most tools that forget the flag wrote. Anything else is read as Latin-1.
 * That is not the code page the archive was made in (unflagged names are in whatever the
 * author's machine used, and the format does not record which), but it is the one fallback that
 * maps every byte to a different character, so two names that differ on disk still differ here
 * and the collision check stays sound. The cost is a folder name that reads as mojibake in
 * staging, where nobody sees it: a chart is named in the library from its own `song.ini`.
 */
function decodeName(bytes: Buffer, flags: number): string {
  if (flags & FLAG_UTF8) return bytes.toString('utf8')
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return bytes.toString('latin1')
  }
}

interface Zip64Sizes {
  uncompressedSize: number
  compressedSize: number
  localHeaderOffset: number
}

/**
 * Replaces each field the fixed header marked as "see the zip64 extra field" with the value
 * from that field. The extra field holds only the marked ones, in this order.
 */
function applyZip64(extra: Buffer, fixed: Zip64Sizes): Zip64Sizes {
  const needs =
    fixed.uncompressedSize === MARKER_32 ||
    fixed.compressedSize === MARKER_32 ||
    fixed.localHeaderOffset === MARKER_32
  if (!needs) return fixed
  let at = 0
  while (at + 4 <= extra.length) {
    const id = extra.readUInt16LE(at)
    const length = extra.readUInt16LE(at + 2)
    const body = extra.subarray(at + 4, at + 4 + length)
    if (id === ZIP64_EXTRA) {
      const out = { ...fixed }
      let cursor = 0
      const take = (): number => {
        if (cursor + 8 > body.length) throw damaged('a zip64 size is missing')
        const value = readSafeUInt64(body, cursor)
        cursor += 8
        return value
      }
      if (fixed.uncompressedSize === MARKER_32) out.uncompressedSize = take()
      if (fixed.compressedSize === MARKER_32) out.compressedSize = take()
      if (fixed.localHeaderOffset === MARKER_32) out.localHeaderOffset = take()
      return out
    }
    at += 4 + length
  }
  throw damaged('a zip64 size is missing')
}

/**
 * Reads an archive's directory and decides whether it may be unpacked at all.
 *
 * Opens nothing but the index: no entry's data is touched. Every refusal an archive can earn
 * from its listing alone is earned here, which is what lets the importer turn a hostile or
 * oversized archive away before a staging directory exists for it.
 */
export async function readZipListing(zipPath: string, limits: ZipLimits): Promise<ZipListing> {
  const handle = await open(zipPath, 'r')
  try {
    return await readListing(handle, (await handle.stat()).size, limits)
  } finally {
    await handle.close()
  }
}

async function readListing(
  handle: FileHandle,
  size: number,
  limits: ZipLimits
): Promise<ZipListing> {
  const trailer = await readTrailer(handle, size)
  // Before the directory is read: the count is eight bytes of the trailer, and the directory
  // it describes can be as large as the attacker likes.
  assertUnderLimits(trailer.entryCount, 0, limits)
  if (trailer.directorySize > MAX_DIRECTORY_BYTES) {
    throw new ImportRefused('too-many-entries', 'its index is larger than any real archive needs')
  }
  const directory = await readAt(handle, trailer.directoryOffset, trailer.directorySize)

  const entries: ZipEntry[] = []
  let totalBytes = 0
  let fileCount = 0
  let at = 0
  for (let i = 0; i < trailer.entryCount; i++) {
    if (at + CENTRAL_HEADER_SIZE > directory.length) throw damaged('its index ends mid-entry')
    if (directory.readUInt32LE(at) !== CENTRAL_SIGNATURE) throw damaged('its index is unreadable')
    const flags = directory.readUInt16LE(at + 8)
    const method = directory.readUInt16LE(at + 10)
    const nameLength = directory.readUInt16LE(at + 28)
    const extraLength = directory.readUInt16LE(at + 30)
    const commentLength = directory.readUInt16LE(at + 32)
    const externalAttributes = directory.readUInt32LE(at + 38)
    const nameEnd = at + CENTRAL_HEADER_SIZE + nameLength
    const extraEnd = nameEnd + extraLength
    if (extraEnd + commentLength > directory.length) throw damaged('its index ends mid-entry')

    const name = decodeName(directory.subarray(at + CENTRAL_HEADER_SIZE, nameEnd), flags)
    const sizes = applyZip64(directory.subarray(nameEnd, extraEnd), {
      uncompressedSize: directory.readUInt32LE(at + 24),
      compressedSize: directory.readUInt32LE(at + 20),
      localHeaderOffset: directory.readUInt32LE(at + 42)
    })

    // The top sixteen bits are a Unix mode when the archive was made on one. They are read
    // whatever system the entry claims to be from: that claim is one more byte the author
    // chose, and a link is a link whoever says they made it.
    const type = (externalAttributes >>> 16) & S_IFMT
    const typedDirectory = assertFileType(type, name)
    // 0x10 is the DOS directory attribute. A trailing separator is the convention every
    // archiver follows, and the only signal some of them give.
    const directoryEntry =
      typedDirectory || (externalAttributes & 0x10) !== 0 || /[/\\]$/.test(name)

    const segments = safeEntrySegments(name)

    if (!directoryEntry) {
      if (flags & FLAG_ENCRYPTED) {
        throw new ImportRefused('encrypted', `it is password protected ("${name}")`)
      }
      if (method !== METHOD_STORED && method !== METHOD_DEFLATED) {
        throw new ImportRefused(
          'unsupported-compression',
          `"${name}" is packed with a compression method Encore cannot read (method ${method})`
        )
      }
      if (segments.length === 0) throw damaged('an entry has no name')
      if (method === METHOD_STORED && sizes.compressedSize !== sizes.uncompressedSize) {
        throw damaged(`"${name}" is stored but its two sizes disagree`)
      }
      if (sizes.localHeaderOffset + LOCAL_HEADER_SIZE + sizes.compressedSize > size) {
        throw damaged(`"${name}" runs past the end`)
      }
      totalBytes += sizes.uncompressedSize
      fileCount++
      // Checked as it accumulates so a sum cannot be driven past what a number holds.
      assertUnderLimits(0, totalBytes, limits)
    }

    entries.push({
      name,
      segments,
      directory: directoryEntry,
      method,
      crc32: directory.readUInt32LE(at + 16),
      ...sizes
    })
    at = extraEnd + commentLength
  }

  assertNoCollisions(entries)
  return { entries, totalBytes, fileCount }
}

/** Refuses an entry that is neither file nor folder, by its Unix mode, and says which it is. */
export function assertFileType(type: number, name: string): boolean {
  if (type === S_IFLNK) {
    throw new ImportRefused(
      'link-entry',
      `it holds a link ("${name}"), and Encore does not unpack links`
    )
  }
  if (type !== 0 && type !== S_IFREG && type !== S_IFDIR) {
    throw new ImportRefused('link-entry', `it holds a device or pipe ("${name}"), not a file`)
  }
  return type === S_IFDIR
}

export function assertUnderLimits(entries: number, bytes: number, limits: ZipLimits): void {
  if (entries > limits.maxEntries) {
    throw new ImportRefused(
      'too-many-entries',
      `it holds more than ${limits.maxEntries.toLocaleString('en-US')} entries, which is the most Encore will unpack`
    )
  }
  if (bytes > limits.maxTotalBytes) {
    throw new ImportRefused(
      'too-large',
      `it unpacks to more than ${formatLimit(limits.maxTotalBytes)}, which is the most Encore will unpack from one archive`
    )
  }
}

/** A byte ceiling in the unit a person would say it in. Only ever a round figure. */
function formatLimit(bytes: number): string {
  const gib = bytes / 1024 ** 3
  if (gib >= 1) return `${Number(gib.toFixed(1))} GB`
  const mib = bytes / 1024 ** 2
  if (mib >= 1) return `${Number(mib.toFixed(1))} MB`
  return `${bytes.toLocaleString('en-US')} bytes`
}

/** Byte offset of an entry's payload, which sits after a local header of its own. */
async function dataStart(handle: FileHandle, entry: ZipEntry): Promise<number> {
  const header = await readAt(handle, entry.localHeaderOffset, LOCAL_HEADER_SIZE)
  if (header.readUInt32LE(0) !== LOCAL_SIGNATURE) {
    throw damaged(`"${entry.name}" is not where the index says it is`)
  }
  // The local extra field may differ in length from the directory's copy, so the payload
  // offset comes from this header and not from the entry already read.
  return (
    entry.localHeaderOffset + LOCAL_HEADER_SIZE + header.readUInt16LE(26) + header.readUInt16LE(28)
  )
}

/**
 * Passes bytes through while holding an entry to what it declared.
 *
 * The moment the running count passes `expected` the stream fails, which is the whole of the
 * defence against an entry that declares a small size and inflates to a large one: nothing past
 * the declared length reaches the disk beyond the chunk that crossed it. The checksum is
 * accumulated on the way through, so a damaged entry is caught without a second read.
 */
class Declared extends Transform {
  bytes = 0
  checksum = 0

  constructor(
    private readonly expected: number,
    private readonly entryName: string,
    private readonly onBytes: (count: number) => void
  ) {
    super()
  }

  override _transform(
    chunk: Buffer,
    _encoding: BufferEncoding,
    done: (err?: Error | null, data?: Buffer) => void
  ): void {
    this.bytes += chunk.length
    if (this.bytes > this.expected) {
      done(
        new ImportRefused(
          'too-large',
          `"${this.entryName}" unpacks to more than the ${this.expected.toLocaleString('en-US')} bytes it declares`
        )
      )
      return
    }
    this.checksum = crc32(chunk, this.checksum)
    this.onBytes(chunk.length)
    done(null, chunk)
  }
}

/**
 * Where an entry goes, or a refusal if that is not strictly inside `root`.
 *
 * The second guard. `safeEntrySegments` has already refused every name that could produce a
 * path outside the destination, so this fires only if that function is wrong, and it is here
 * for exactly that day. `root` must already be a real path (no links left to resolve), or the
 * comparison is between two different spellings of the same place.
 *
 * Exported so its test can hand it segments the first guard would never let through.
 */
export function containedPath(root: string, segments: readonly string[], name: string): string {
  const target = join(root, ...segments)
  if (!target.startsWith(root.endsWith(sep) ? root : root + sep)) {
    throw new ImportRefused('escapes', `"${name}" would be written outside the import folder`)
  }
  return target
}

export interface ExtractOptions {
  limits: ZipLimits
  signal?: AbortSignal
  /** Called with the bytes unpacked so far and the total the listing declared. */
  onProgress?: (doneBytes: number, totalBytes: number) => void
  /** A listing already read from this archive, to save reading it twice. */
  listing?: ZipListing
}

/**
 * Unpacks `zipPath` into `destDir`, which must exist and should be empty.
 *
 * Refuses before writing anything when the listing earns a refusal. A failure partway (a
 * damaged entry, a lie about a size, a cancel) leaves a partial tree behind: the caller unpacks
 * into a staging directory and removes it whole, which is the only cleanup that cannot miss a
 * file.
 */
export async function extractZip(
  zipPath: string,
  destDir: string,
  options: ExtractOptions
): Promise<ZipListing> {
  const handle = await open(zipPath, 'r')
  try {
    const listing =
      options.listing ?? (await readListing(handle, (await handle.stat()).size, options.limits))
    await extractEntries(handle, zipPath, listing, destDir, options)
    return listing
  } finally {
    await handle.close()
  }
}

async function extractEntries(
  handle: FileHandle,
  zipPath: string,
  listing: ZipListing,
  destDir: string,
  options: ExtractOptions
): Promise<void> {
  // Resolved once, so every containment check below compares against the place the bytes will
  // really go. A library folder that is itself a link is the user's own arrangement and fine.
  const root = await realpath(destDir)
  const made = new Set<string>([root])
  const ensureDirectory = async (dir: string): Promise<void> => {
    if (made.has(dir)) return
    await mkdir(dir, { recursive: true })
    made.add(dir)
  }

  let doneBytes = 0
  const report = (count: number): void => {
    doneBytes += count
    options.onProgress?.(doneBytes, listing.totalBytes)
  }

  for (const entry of listing.entries) {
    throwIfCanceled(options.signal)
    if (entry.segments.length === 0) continue
    const target = containedPath(root, entry.segments, entry.name)
    if (entry.directory) {
      await ensureDirectory(target)
      continue
    }
    await ensureDirectory(dirname(target))
    const guard = new Declared(entry.uncompressedSize, entry.name, report)
    if (entry.compressedSize === 0) {
      // No byte range to stream. Created exclusively all the same; see below.
      await writeFile(target, '', { flag: 'wx' })
    } else {
      const start = await dataStart(handle, entry)
      // Opened by path, one descriptor per entry, and not as a stream over `handle`: a stream
      // made from a FileHandle keeps it referenced, and closing the handle afterwards waits on
      // a stream that has already ended.
      const source = createReadStream(zipPath, { start, end: start + entry.compressedSize - 1 })
      // 'wx': create, and fail if anything is already there. Nothing in a fresh staging
      // directory should be, so an EEXIST here is two entries reaching one path, and losing
      // either silently is the outcome this flag exists to prevent.
      const sink = createWriteStream(target, { flags: 'wx' })
      try {
        if (entry.method === METHOD_DEFLATED) {
          await pipeline(source, createInflateRaw(), guard, sink, { signal: options.signal })
        } else {
          await pipeline(source, guard, sink, { signal: options.signal })
        }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? ''
        if (err instanceof ImportRefused) throw err
        // The pipeline's own word for a fired signal, said the way the rest of the import says it.
        if ((err as Error).name === 'AbortError') throw new ImportCanceled()
        // A filesystem error is the system's to describe: EEXIST, ENOSPC, EACCES.
        if (/^E[A-Z]+$/.test(code)) throw err
        // What is left is zlib saying the bytes are not a deflate stream.
        throw damaged(`"${entry.name}" does not unpack`)
      }
    }
    if (guard.bytes !== entry.uncompressedSize) {
      throw damaged(`"${entry.name}" is shorter than it declares`)
    }
    if (guard.checksum !== entry.crc32) {
      throw damaged(`"${entry.name}" fails its checksum`)
    }
  }
}
