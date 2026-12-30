import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { DuplicateCopy, DuplicateReport } from '../../shared/duplicates'
import { VIDEO_ON_DISK_RE } from './media-re'
import type { ChartSizes } from './queries'

/**
 * Bytes a chart occupies: the file itself for a .sng, the sum of the tree for a folder chart.
 *
 * Null rather than 0 for anything that cannot be read, which covers the chart that has left the
 * disk since the last scan as well as the one behind a permission the user does not have. Zero
 * would be a claim ("this copy is empty, take it") about a directory nobody could open.
 *
 * Apparent size, not blocks: what is summed is `size`, so two copies of one chart report the
 * same number whatever the filesystem has done about sparseness or tail packing underneath. The
 * number is there to be compared between copies, and a figure that moved with the allocator
 * would make identical copies look different for a reason the user could not see.
 */
export function chartSizeOnDisk(path: string): number | null {
  try {
    const stat = statSync(path)
    if (!stat.isDirectory()) return stat.size
    return measureFolder(path).sizeBytes
  } catch {
    return null
  }
}

/**
 * The regular files under `dir`, recursively: all of them summed, and the videos among them.
 *
 * `withFileTypes` answers each entry's kind from the directory read itself, which also settles
 * what happens to a symlink: it is neither a file nor a directory here, so it is skipped rather
 * than followed. A chart holding a link into the rest of the library must not report somebody
 * else's bytes as its own.
 *
 * One walk for both numbers, and the one definition of a folder chart's size: the duplicate
 * report's per-copy figure above and the library total in catalog/storage.ts both come through
 * here, so the two screens cannot print different sizes for one chart.
 *
 * Throws when the folder cannot be read. A caller that stores the answer must be able to tell
 * "could not look" from "looked, and it is empty".
 */
export function measureFolder(dir: string): ChartSizes {
  const sizes: ChartSizes = { sizeBytes: 0, videoBytes: 0 }
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const child = join(current, entry.name)
      if (entry.isDirectory()) walk(child)
      else if (entry.isFile()) {
        const { size } = statSync(child)
        sizes.sizeBytes += size
        if (VIDEO_ON_DISK_RE.test(entry.name)) sizes.videoBytes += size
      }
    }
  }
  walk(dir)
  return sizes
}

/**
 * The same two numbers for a `.sng`, from its size on disk and the file table in its header.
 *
 * The total is the archive itself, header and all, because that is what the chart costs the
 * disk. The video share is the declared length of each video entry: the bytes are stored
 * masked, not compressed, so an entry's length in the table is its length in the file.
 */
export function measureSng(
  fileSize: number,
  layout: readonly { fileName: string; byteLength: number }[]
): ChartSizes {
  let videoBytes = 0
  for (const entry of layout) {
    if (VIDEO_ON_DISK_RE.test(entry.fileName)) videoBytes += entry.byteLength
  }
  return { sizeBytes: fileSize, videoBytes }
}

/**
 * Fill in `sizeBytes` for the copies of one chart: the identical tier and the versions tier.
 *
 * Kept out of `findDuplicates`, which is two SQL statements and a walk over their rows and does
 * not open, stat or even name a file. The third tier is left unsized. Those are different charts
 * of one song, a library can hold hundreds of them, and how big each is decides nothing.
 *
 * Bounded by the number of copies in those two tiers. `sizeOf` is a parameter so a test can count
 * the calls, and a copy listed in both tiers is measured once.
 */
export function withCopySizes(
  report: DuplicateReport,
  sizeOf: (path: string) => number | null = chartSizeOnDisk
): DuplicateReport {
  const measured = new Map<string, number | null>()
  const sized = (copy: DuplicateCopy): DuplicateCopy => {
    let sizeBytes = measured.get(copy.path)
    if (sizeBytes === undefined) {
      sizeBytes = sizeOf(copy.path)
      measured.set(copy.path, sizeBytes)
    }
    return { ...copy, sizeBytes }
  }
  return {
    ...report,
    identical: report.identical.map((group) => ({ ...group, copies: group.copies.map(sized) })),
    versions: report.versions.map((group) => ({ ...group, copies: group.copies.map(sized) }))
  }
}
