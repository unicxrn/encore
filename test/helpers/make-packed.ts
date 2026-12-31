import path from 'node:path'
import { crc32 } from 'node:zlib'
import { build } from 'vite'
import { tmpDir } from './tmp'

/**
 * Builds `.7z` and `.rar` archives byte by byte, for the reason make-zip.ts gives: the tests need
 * ones that lie, and nothing free writes a RAR at all.
 *
 * Everything in them is stored, so what they test is Encore's side: names, sizes, links and
 * endings. That libarchive decompresses is its own business, and was checked by hand against
 * 7-Zip's and unrar's checksums when this was written.
 */
export interface PackedFixtureEntry {
  name: string
  data?: Uint8Array
  directory?: boolean
  /** Makes the entry a symbolic link to this. */
  linkTo?: string
  /** In a RAR 5, which kind of reference `linkTo` is instead: 4 a hard link, 5 a repeated file. */
  linkKind?: number
  /** Lies about how long the entry is. */
  declaredSize?: number
  /** Lies about its checksum. */
  declaredCrc?: number
}

const NOTHING = Buffer.alloc(0)
const u16 = (value: number): Buffer => Buffer.from([value & 0xff, (value >> 8) & 0xff])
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

// ── RAR 5 ──────────────────────────────────────────────────────────────────────────────────

const vint = (value: number): Buffer => {
  const out: number[] = []
  let rest = value
  while (rest >= 0x80) {
    out.push((rest % 0x80) | 0x80)
    rest = Math.floor(rest / 0x80)
  }
  return Buffer.from([...out, rest])
}

function rarBlock(body: Buffer): Buffer {
  const sized = Buffer.concat([vint(body.length), body])
  return Buffer.concat([u32(crc32(sized)), sized])
}

export function makeRar(
  entries: PackedFixtureEntry[],
  options: { encryptedHeaders?: boolean; volume?: boolean } = {}
): Buffer {
  const parts: Buffer[] = [Buffer.from('526172211a070100', 'hex')]
  // Type 4 is the header that says every header after it is encrypted.
  if (options.encryptedHeaders) {
    parts.push(
      rarBlock(Buffer.concat([vint(4), vint(0), vint(0), vint(0), vint(15), Buffer.alloc(16)]))
    )
  }
  parts.push(rarBlock(Buffer.concat([vint(1), vint(0), vint(options.volume ? 1 : 0)])))
  for (const entry of entries) {
    const data = Buffer.from(entry.data ?? NOTHING)
    const name = Buffer.from(entry.name)
    const target = Buffer.from(entry.linkTo ?? '')
    const link =
      entry.linkTo === undefined
        ? NOTHING
        : Buffer.concat([vint(5), vint(entry.linkKind ?? 1), vint(0), vint(target.length), target])
    const extra = link.length === 0 ? NOTHING : Buffer.concat([vint(link.length), link])
    parts.push(
      rarBlock(
        Buffer.concat([
          vint(2),
          vint(extra.length > 0 ? 3 : 2),
          extra.length > 0 ? vint(extra.length) : NOTHING,
          vint(data.length),
          vint(entry.directory ? 1 : 4),
          vint(entry.declaredSize ?? data.length),
          vint(
            entry.linkTo !== undefined && entry.linkKind === undefined
              ? 0o120777
              : entry.directory
                ? 0o040755
                : 0o100644
          ),
          entry.directory ? NOTHING : u32(entry.declaredCrc ?? crc32(data)),
          vint(0),
          vint(1),
          vint(name.length),
          name,
          extra
        ])
      ),
      data
    )
  }
  parts.push(rarBlock(Buffer.concat([vint(5), vint(0), vint(0)])))
  return Buffer.concat(parts)
}

// ── RAR 4 ──────────────────────────────────────────────────────────────────────────────────

function rar4Block(type: number, flags: number, body: Buffer): Buffer {
  const rest = Buffer.concat([Buffer.from([type]), u16(flags), u16(7 + body.length), body])
  return Buffer.concat([u16(crc32(rest) & 0xffff), rest])
}

export function makeRar4(entries: { name: string; data: Uint8Array }[]): Buffer {
  const parts: Buffer[] = [
    Buffer.from('526172211a0700', 'hex'),
    rar4Block(0x73, 0, Buffer.alloc(6))
  ]
  for (const { name, data } of entries) {
    const body = Buffer.concat([
      u32(data.length),
      u32(data.length),
      Buffer.from([3]),
      u32(crc32(data)),
      u32(0x5a210000),
      Buffer.from([20, 0x30]),
      u16(name.length),
      u32(0o100644),
      Buffer.from(name)
    ])
    parts.push(rar4Block(0x74, 0x8000, body), Buffer.from(data))
  }
  parts.push(rar4Block(0x7b, 0x4000, NOTHING))
  return Buffer.concat(parts)
}

// ── 7z ─────────────────────────────────────────────────────────────────────────────────────

/** 7z's own number: one byte while it fits in seven bits, and otherwise its longest form. */
const num = (value: number): Buffer =>
  value < 0x80 ? Buffer.from([value]) : Buffer.concat([Buffer.from([0xff]), u64(value)])

const bits = (flags: boolean[]): Buffer => {
  const out = Buffer.alloc(Math.ceil(flags.length / 8))
  flags.forEach((on, i) => {
    if (on) out[i >> 3] |= 0x80 >> (i & 7)
  })
  return out
}

export function make7z(entries: PackedFixtureEntry[]): Buffer {
  const content = (entry: PackedFixtureEntry): Buffer =>
    Buffer.from(entry.linkTo !== undefined ? Buffer.from(entry.linkTo) : (entry.data ?? NOTHING))
  const full = entries.filter((entry) => !entry.directory && content(entry).length > 0)
  const packed = Buffer.concat(full.map(content))
  const property = (id: number, body: Buffer): Buffer =>
    Buffer.concat([Buffer.from([id]), num(body.length), body])
  const streams =
    full.length === 0
      ? NOTHING
      : Buffer.concat([
          Buffer.from([0x04, 0x06, 0, 1, 0x09]),
          num(packed.length),
          Buffer.from([0, 0x07, 0x0b, 1, 0, 1, 0x01, 0x00, 0x0c]),
          num(packed.length),
          Buffer.from([0, 0x08, 0x0d]),
          num(full.length),
          full.length > 1 ? Buffer.from([0x09]) : NOTHING,
          ...full.slice(0, -1).map((entry) => num(content(entry).length)),
          Buffer.from([0x0a, 1]),
          ...full.map((entry) => u32(entry.declaredCrc ?? crc32(content(entry)))),
          Buffer.from([0, 0])
        ])
  const names = Buffer.concat(entries.map((entry) => Buffer.from(`${entry.name}\0`, 'utf16le')))
  const empty = entries.map((entry) => !full.includes(entry))
  const mode = (entry: PackedFixtureEntry): number =>
    entry.linkTo !== undefined ? 0o120777 : entry.directory ? 0o040755 : 0o100644
  const header = Buffer.concat([
    Buffer.from([0x01]),
    streams,
    Buffer.from([0x05]),
    num(entries.length),
    empty.includes(true) ? property(0x0e, bits(empty)) : NOTHING,
    // Which of the empty ones are files and not folders.
    empty.includes(true)
      ? property(0x0f, bits(entries.filter((_, i) => empty[i]).map((entry) => !entry.directory)))
      : NOTHING,
    property(0x11, Buffer.concat([Buffer.from([0]), names])),
    property(
      0x15,
      Buffer.concat([
        Buffer.from([1, 0]),
        ...entries.map((entry) =>
          u32(((mode(entry) << 16) | 0x8000 | (entry.directory ? 0x10 : 0)) >>> 0)
        )
      ])
    ),
    Buffer.from([0, 0])
  ])
  const start = Buffer.concat([u64(packed.length), u64(header.length), u32(crc32(header))])
  return Buffer.concat([
    Buffer.from('377abcaf271c0004', 'hex'),
    u32(crc32(start)),
    start,
    packed,
    header
  ])
}

/** `archive-worker.ts` built into one file, as electron-vite builds it. Answers with its path. */
export async function buildArchiveWorker(): Promise<string> {
  const outDir = tmpDir('archive-worker')
  await build({
    configFile: false,
    logLevel: 'error',
    ssr: { noExternal: true },
    build: {
      ssr: path.resolve(import.meta.dirname, '../../src/main/import/archive-worker.ts'),
      outDir,
      minify: false,
      rollupOptions: { output: { format: 'cjs', entryFileNames: 'archive-worker.js' } }
    }
  })
  return path.join(outDir, 'archive-worker.js')
}
