import { crc32 } from 'node:zlib'
import { ImportRefused } from './refusal'

/**
 * Reads what a RAR says about its files, without unpacking any of them.
 *
 * libarchive unpacks them, and leaves out four things this is for. It does not hold a file to its
 * checksum: a RAR with a wrong one unpacks without a word. It takes an archive that stops between
 * two files for a whole one. It hands sizes over as 32 bits. And it says nothing of a hard link or
 * of a reference to another file, which come out empty.
 *
 * The layout is RARLAB's published technote for RAR 5, and for RAR 4 the one in its predecessor.
 */
export interface RarFile {
  size: number
  directory: boolean
  /** Null where the archive carries a BLAKE2 hash instead, which Node cannot compute. */
  crc: number | null
}

/** The headers of one file are far under this. RAR 5 allows two megabytes. */
const MAX_HEADER = 2 * 1024 * 1024

const damaged = (what: string): ImportRefused =>
  new ImportRefused('damaged', `the archive is damaged or cut short (${what})`)
const encrypted = (): ImportRefused => new ImportRefused('encrypted', 'it is password protected')
const inParts = (): ImportRefused =>
  new ImportRefused(
    'unsupported-compression',
    'it is one part of an archive in several. Unpack it first and drop the folder it makes'
  )

/** One block: a header, and `data` bytes after it that belong to it. */
interface Block {
  type: number
  end: number
}

/** `bytes` is the whole archive, already known to start as a RAR. */
export function readRarHeaders(bytes: Uint8Array, maxFiles: number): RarFile[] {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const files: RarFile[] = []
  const isFive = view[6] === 1
  const read = isFive ? readBlock5 : readBlock4
  let at = isFive ? 8 : 7
  // Besides its files an archive holds a handful of blocks. More than that is somebody making
  // work for the reader.
  for (let blocks = 0; blocks < maxFiles * 2 + 1000; blocks++) {
    // RAR 4 did not always write an ending. RAR 5 does, so one without it was cut short.
    if (at === view.length && !isFive) return files
    const block = read(view, at, files)
    if (block.end > view.length) throw damaged('it ends in the middle of a file')
    if (block.type === END) return files
    if (files.length > maxFiles) return files
    at = block.end
  }
  throw damaged('its index does not end')
}

const END = -1

// ── RAR 5 ──────────────────────────────────────────────────────────────────────────────────

class Fields {
  constructor(
    private readonly view: Buffer,
    public at: number,
    private readonly end: number
  ) {}

  /** A number in sevens of bits, low ones first, the eighth saying there is more. */
  vint(): number {
    let value = 0
    for (let scale = 1; ; scale *= 128) {
      if (this.at >= this.end) throw damaged('a header ends early')
      const byte = this.view[this.at++]
      value += (byte & 0x7f) * scale
      if (value > Number.MAX_SAFE_INTEGER) throw damaged('a size in it is not a real size')
      if ((byte & 0x80) === 0) return value
    }
  }

  u32(): number {
    if (this.at + 4 > this.end) throw damaged('a header ends early')
    this.at += 4
    return this.view.readUInt32LE(this.at - 4)
  }
}

function readBlock5(view: Buffer, start: number, files: RarFile[]): Block {
  const prefix = new Fields(view, start, view.length)
  const checksum = prefix.u32()
  const sizeAt = prefix.at
  const headerSize = prefix.vint()
  const end = prefix.at + headerSize
  if (headerSize > MAX_HEADER || end > view.length) throw damaged('it ends in the middle of a file')
  if (crc32(view.subarray(sizeAt, end)) !== checksum) throw damaged('a header fails its checksum')

  const head = new Fields(view, prefix.at, end)
  const type = head.vint()
  const flags = head.vint()
  const extraSize = flags & 1 ? head.vint() : 0
  const dataSize = flags & 2 ? head.vint() : 0
  if (type === 4) throw encrypted()
  if (type === 1 && head.vint() & 1) throw inParts()
  if (type === 2) {
    if (flags & 0x18) throw inParts()
    const fileFlags = head.vint()
    const size = head.vint()
    head.vint()
    if (fileFlags & 2) head.u32()
    const crc = fileFlags & 4 ? head.u32() : null
    if (fileFlags & 8) throw damaged('it does not say how long a file is')
    checkExtra5(new Fields(view, end - extraSize, end), end)
    files.push({ size, directory: (fileFlags & 1) !== 0, crc })
  }
  return { type: type === 5 ? END : type, end: end + dataSize }
}

/** The records after a file's own header, two of which make it something Encore will not unpack. */
function checkExtra5(extra: Fields, end: number): void {
  while (extra.at < end) {
    const size = extra.vint()
    const next = extra.at + size
    if (size === 0 || next > end) throw damaged('a header ends early')
    const type = extra.vint()
    if (type === 1) throw encrypted()
    if (type === 5) {
      const COPY = 5
      if (extra.vint() !== COPY) {
        throw new ImportRefused('link-entry', 'it holds a link, and Encore does not unpack links')
      }
      throw new ImportRefused(
        'unsupported-compression',
        'it stores repeated files only once, which Encore cannot read. Unpack it first and drop the folder it makes'
      )
    }
    extra.at = next
  }
}

// ── RAR 4 ──────────────────────────────────────────────────────────────────────────────────

function readBlock4(view: Buffer, start: number, files: RarFile[]): Block {
  if (start + 7 > view.length) throw damaged('it ends in the middle of a file')
  const type = view[start + 2]
  const flags = view.readUInt16LE(start + 3)
  const headerSize = view.readUInt16LE(start + 5)
  const end = start + headerSize
  const isFile = type === 0x74
  const hasData = isFile || type === 0x7a || (flags & 0x8000) !== 0
  const hasHighSizes = (isFile || type === 0x7a) && (flags & 0x100) !== 0
  const least = isFile ? (hasHighSizes ? 40 : 32) : hasHighSizes ? 36 : hasData ? 11 : 7
  if (headerSize < least || end > view.length) throw damaged('a header ends early')
  if (type === 0x7b) return { type: END, end }
  if (type === 0x73) {
    if (flags & 0x80) throw encrypted()
    if (flags & 1) throw inParts()
  }
  const high = (at: number): number => (hasHighSizes ? view.readUInt32LE(start + at) * 2 ** 32 : 0)
  if (isFile) {
    if ((crc32(view.subarray(start + 2, end)) & 0xffff) !== view.readUInt16LE(start)) {
      throw damaged('a header fails its checksum')
    }
    if (flags & 4) throw encrypted()
    if (flags & 3) throw inParts()
    files.push({
      size: view.readUInt32LE(start + 11) + high(36),
      directory: (flags & 0xe0) === 0xe0,
      crc: view.readUInt32LE(start + 16)
    })
  }
  return { type, end: end + (hasData ? view.readUInt32LE(start + 7) + high(32) : 0) }
}
