import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { crc32 } from 'node:zlib'
import load, { type LibArchive } from 'libarchive.js/src/webworker/wasm-gen/libarchive.js'
import { readRarHeaders, type RarFile } from './rar-headers'
import { ImportRefused, type RefusalCode } from './refusal'

/**
 * The thread that decodes a `.7z` or a `.rar`, and the only place Encore calls libarchive.
 *
 * A thread because the decoder is synchronous: a large pack would freeze the window for as long
 * as it took. It is also what makes a cancel work, since ending the thread is the only way to
 * stop a decoder that is in the middle of something.
 *
 * It decides nothing and writes nothing. It says what the archive lists and hands over one
 * file's bytes at a time, and `archive.ts` judges every name and does every write. The decoder
 * is C code reading a file from anywhere, compiled to WebAssembly: a flaw in it can spoil this
 * thread's own memory and cannot reach the disk.
 *
 * libarchive's own `libarchive.js` wrapper is not used. It unpacks everything into memory at
 * once, and takes an archive that ends early for one that ends there.
 */

export interface ArchiveJob {
  path: string
  wasm: Uint8Array
  maxEntries: number
  maxTotalBytes: number
}

export interface RawEntry {
  name: string
  /** The file-type bits of a Unix mode. */
  type: number
  size: number
}

export type ArchiveReply =
  | { kind: 'listing'; entries: RawEntry[] }
  | { kind: 'data'; data: Uint8Array }
  | { kind: 'end' }
  | { kind: 'refused'; code: RefusalCode; message: string }

const S_IFDIR = 0o040000

/** Files are read into the decoder's memory in pieces this big. */
const PIECE = 16 * 1024 * 1024

const tooBig = (): ImportRefused =>
  new ImportRefused(
    'too-large',
    'it needs more memory than Encore can give it. Unpack it first and drop the folder it makes'
  )

/** What the decoder said, as something to tell the person who dropped the file. */
function explain(said: string): ImportRefused {
  if (/encrypt|passphrase|password/i.test(said)) {
    return new ImportRefused('encrypted', 'it is password protected')
  }
  if (/codec|filter|volume|not supported|memory/i.test(said)) {
    return new ImportRefused(
      'unsupported-compression',
      'it is packed in a way Encore cannot read. Unpack it first and drop the folder it makes'
    )
  }
  return new ImportRefused('damaged', `the archive is damaged or cut short (${said})`)
}

class Decoder {
  private archive = 0
  /** The index of the entry `next` last moved to. */
  at = -1

  constructor(
    private readonly lib: LibArchive,
    private readonly bytes: number,
    private readonly size: number,
    /** What rar-headers.ts read, and null for a .7z, which libarchive reads in full. */
    private readonly rar: RarFile[] | null
  ) {}

  private text(pointer: number): string {
    if (pointer === 0) return ''
    const heap = this.lib.HEAPU8
    const raw = heap.slice(pointer, heap.indexOf(0, pointer))
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(raw)
    } catch {
      // As zip.ts reads a name in no known code page: one character for each byte, so two names
      // that differ still differ.
      return Buffer.from(raw).toString('latin1')
    }
  }

  /**
   * Refuses the archive if the decoder has complained since the last step.
   *
   * Asked after every step because the return values do not say. A file cut off half way comes
   * back full length with its end missing, and an archive cut off half way looks finished.
   */
  private check(): void {
    const said = this.text(this.lib._archive_error_string(this.archive))
    if (said !== '') throw explain(said)
  }

  /** Go back to before the first entry. */
  rewind(): void {
    if (this.archive !== 0) this.lib.cwrap('archive_close', null, ['number'])(this.archive)
    const open = this.lib.cwrap('archive_open', 'number', ['number', 'number', 'string', 'string'])
    this.archive = open(this.bytes, this.size, null, 'en_US.UTF-8') as number
    if (this.archive === 0) throw explain('it does not open')
    this.at = -1
  }

  next(): RawEntry | null {
    const entry = this.lib._get_next_entry(this.archive)
    this.check()
    if (entry === 0) {
      if (this.rar !== null && this.at + 1 < this.rar.length) throw explain('it ends early')
      return null
    }
    this.at++
    const rar = this.rar?.[this.at]
    if (this.rar !== null && rar === undefined) throw explain('its index does not match')
    if (this.lib._archive_entry_is_encrypted(entry) > 0) throw explain('encrypted')
    const utf8 = this.lib._archive_entry_pathname_utf8(entry)
    return {
      name: this.text(utf8 === 0 ? this.lib._archive_entry_pathname(entry) : utf8),
      type: this.lib._archive_entry_filetype(entry),
      size: rar?.size ?? this.lib._archive_entry_size(entry)
    }
  }

  /** The bytes of the entry `next` returned, as a copy the caller may give away. */
  read(size: number): Uint8Array {
    // The library does not look at what its own allocation answered, so a file there is no room
    // for would be written over the start of its memory.
    const room = this.lib._malloc(size)
    if (room === 0) throw tooBig()
    this.lib._free(room)
    const pointer = this.lib._get_filedata(this.archive, size)
    this.check()
    if (pointer <= 0) throw explain('a file in it does not unpack')
    const data = this.lib.HEAPU8.slice(pointer, pointer + size)
    this.lib._free(pointer)
    const crc = this.rar?.[this.at].crc ?? null
    if (crc !== null && crc32(data) !== crc) throw explain('a file in it fails its checksum')
    return data
  }
}

async function openDecoder(job: ArchiveJob): Promise<Decoder> {
  const lib = await load({ wasmBinary: job.wasm, print: () => {}, printErr: () => {} })
  const file = openSync(job.path, 'r')
  try {
    const { size } = fstatSync(file)
    const bytes = lib._malloc(size)
    if (bytes === 0) throw tooBig()
    for (let at = 0; at < size;) {
      const read = readSync(file, lib.HEAPU8, bytes + at, Math.min(PIECE, size - at), at)
      if (read === 0) throw explain('it got shorter while it was being read')
      at += read
    }
    const whole = lib.HEAPU8.subarray(bytes, bytes + size)
    const isRar = whole[0] === 0x52
    return new Decoder(lib, bytes, size, isRar ? readRarHeaders(whole, job.maxEntries) : null)
  } finally {
    closeSync(file)
  }
}

function list(decoder: Decoder, job: ArchiveJob): RawEntry[] {
  decoder.rewind()
  const entries: RawEntry[] = []
  let total = 0
  for (let entry = decoder.next(); entry !== null; entry = decoder.next()) {
    // Past 2 GiB, which is more than there is memory for. From a .7z such a size comes negative.
    if (entry.size < 0 || entry.size >= 2 ** 31) throw tooBig()
    entries.push(entry)
    total += entry.size
    // Stopped here and judged in archive.ts, which has the words for it. Going on would mean
    // decoding all of an archive that is already refused.
    if (entries.length > job.maxEntries || total > job.maxTotalBytes) break
  }
  return entries
}

/** The bytes of entry `index`, which has to be further on than the last one asked for. */
function readEntry(decoder: Decoder, listed: RawEntry[], index: number): Uint8Array {
  for (;;) {
    const entry = decoder.next()
    const expected = listed[decoder.at]
    if (entry === null || entry.name !== expected?.name || entry.size !== expected.size) {
      throw explain('it does not read the same twice')
    }
    if (decoder.at === index) return decoder.read(entry.size)
    // The skipped ones are folders, which have nothing to read.
    if ((entry.type & 0o170000) !== S_IFDIR) throw explain('its files are out of order')
  }
}

async function main(): Promise<void> {
  const port = parentPort
  if (port === null) return
  const reply = (message: ArchiveReply, give: ArrayBuffer[] = []): void =>
    port.postMessage(message, give)
  const guarded = (work: () => void): void => {
    try {
      work()
    } catch (err) {
      const refused =
        err instanceof ImportRefused
          ? err
          : explain(err instanceof Error ? err.message : String(err))
      reply({ kind: 'refused', code: refused.code, message: refused.message })
    }
  }

  const job = workerData as ArchiveJob
  let decoder: Decoder
  let listed: RawEntry[]
  try {
    decoder = await openDecoder(job)
  } catch (err) {
    guarded(() => {
      throw err
    })
    return
  }
  guarded(() => {
    listed = list(decoder, job)
    decoder.rewind()
    reply({ kind: 'listing', entries: listed })
  })
  port.on('message', (index: number | 'end') =>
    guarded(() => {
      if (index === 'end') {
        // Walks what is left, so a complaint about the last file is not missed.
        while (decoder.next() !== null);
        reply({ kind: 'end' })
        return
      }
      const data = readEntry(decoder, listed, index)
      reply({ kind: 'data', data }, [data.buffer as ArrayBuffer])
    })
  )
}

void main()
