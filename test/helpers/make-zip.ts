import { crc32, deflateRawSync } from 'node:zlib'

/**
 * Builds zip archives byte by byte, including ones no archiver would write.
 *
 * The import path's tests need archives that lie: an entry named `../../x`, one whose mode
 * says it is a symlink, one that declares ten bytes and inflates to a megabyte. No tool
 * produces those on request, and a checked-in binary fixture would be a file nobody could read
 * to see what it claims. So the archive is assembled here from fields a test names, and every
 * field that can be a lie has an override.
 *
 * It writes what a reader needs and nothing else: local headers, a central directory, the
 * trailer, and the zip64 records when `zip64` asks for them. An honest archive from here tests
 * clean in Info-ZIP's `unzip -t`, 7-Zip and Python's zipfile, in both the plain and the zip64
 * form, which was checked by hand when this was written. The reader's own tests do not rest on
 * that: zip.test.ts also holds it to an archive Info-ZIP itself wrote.
 */
export interface ZipFixtureEntry {
  /** A Buffer is written as given, for names that are not valid UTF-8. */
  name: string | Buffer
  data?: Uint8Array
  /** Defaults to deflate for anything with data, stored for the empty and for directories. */
  method?: 'store' | 'deflate'
  /** A full Unix mode, file type included: 0o120777 for a symlink, 0o040755 for a directory. */
  mode?: number
  /** Raw general purpose flags. UTF-8 (bit 11) is set unless `flags` is given. */
  flags?: number
  /** Overrides the compression method number, for one this reader does not know. */
  rawMethod?: number
  /** Lies. Each replaces the true value in BOTH headers. */
  declaredSize?: number
  declaredCompressedSize?: number
  declaredCrc?: number
}

export interface ZipFixtureOptions {
  /** Write zip64 records and mark every size and offset as "see the extra field". */
  zip64?: boolean
  /** Replaces the entry count in the trailer. */
  declaredEntryCount?: number
  comment?: Buffer
}

const u16 = (value: number): Buffer => {
  const b = Buffer.alloc(2)
  b.writeUInt16LE(value)
  return b
}
const u32 = (value: number): Buffer => {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(value >>> 0)
  return b
}
const u64 = (value: number): Buffer => {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(BigInt(value))
  return b
}

export function makeZip(entries: ZipFixtureEntry[], options: ZipFixtureOptions = {}): Buffer {
  const zip64 = options.zip64 === true
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const name = typeof entry.name === 'string' ? Buffer.from(entry.name, 'utf8') : entry.name
    const data = Buffer.from(entry.data ?? new Uint8Array(0))
    const method = entry.method ?? (data.length > 0 ? 'deflate' : 'store')
    const packed = method === 'deflate' ? deflateRawSync(data) : data
    const methodNumber = entry.rawMethod ?? (method === 'deflate' ? 8 : 0)
    const flags = entry.flags ?? 0x800
    const crc = entry.declaredCrc ?? crc32(data)
    const size = entry.declaredSize ?? data.length
    const packedSize = entry.declaredCompressedSize ?? packed.length
    const externalAttributes = entry.mode === undefined ? 0 : (entry.mode << 16) >>> 0
    // 3 in the high byte is "made on Unix", which is what gives the mode bits their meaning to
    // other tools. This reader looks at the bits whatever the byte says.
    const madeBy = entry.mode === undefined ? 20 : (3 << 8) | 20

    const localExtra = zip64
      ? Buffer.concat([u16(0x0001), u16(16), u64(size), u64(packedSize)])
      : Buffer.alloc(0)
    const local = Buffer.concat([
      u32(0x04034b50),
      u16(zip64 ? 45 : 20),
      u16(flags),
      u16(methodNumber),
      u16(0),
      u16(0x21),
      u32(crc),
      u32(zip64 ? 0xffffffff : packedSize),
      u32(zip64 ? 0xffffffff : size),
      u16(name.length),
      u16(localExtra.length),
      name,
      localExtra,
      packed
    ])

    const centralExtra = zip64
      ? Buffer.concat([u16(0x0001), u16(24), u64(size), u64(packedSize), u64(offset)])
      : Buffer.alloc(0)
    centrals.push(
      Buffer.concat([
        u32(0x02014b50),
        u16(madeBy),
        u16(zip64 ? 45 : 20),
        u16(flags),
        u16(methodNumber),
        u16(0),
        u16(0x21),
        u32(crc),
        u32(zip64 ? 0xffffffff : packedSize),
        u32(zip64 ? 0xffffffff : size),
        u16(name.length),
        u16(centralExtra.length),
        u16(0),
        u16(0),
        u16(0),
        u32(externalAttributes),
        u32(zip64 ? 0xffffffff : offset),
        name,
        centralExtra
      ])
    )
    locals.push(local)
    offset += local.length
  }

  const directory = Buffer.concat(centrals)
  const count = options.declaredEntryCount ?? entries.length
  const comment = options.comment ?? Buffer.alloc(0)
  const tail: Buffer[] = []
  if (zip64) {
    tail.push(
      Buffer.concat([
        u32(0x06064b50),
        u64(44),
        u16(45),
        u16(45),
        u32(0),
        u32(0),
        u64(count),
        u64(count),
        u64(directory.length),
        u64(offset)
      ]),
      Buffer.concat([u32(0x07064b50), u32(0), u64(offset + directory.length), u32(1)])
    )
  }
  tail.push(
    Buffer.concat([
      u32(0x06054b50),
      u16(0),
      u16(0),
      u16(zip64 ? 0xffff : Math.min(count, 0xffff)),
      u16(zip64 ? 0xffff : Math.min(count, 0xffff)),
      u32(zip64 ? 0xffffffff : directory.length),
      u32(zip64 ? 0xffffffff : offset),
      u16(comment.length),
      comment
    ])
  )
  return Buffer.concat([...locals, directory, ...tail])
}

const encoder = new TextEncoder()

/** Text as bytes, for the entries a test writes inline. */
export const text = (value: string): Uint8Array => encoder.encode(value)
