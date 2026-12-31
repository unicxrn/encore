import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { readSngEntriesForScan } from '../downloads/sng-read-selective'

/**
 * YARG's own identity for a chart: a SHA-1 over the bytes of the chart file alone.
 *
 * The YARG counterpart of `catalog/chart-checksum.ts`, over the same bytes and with a different
 * digest. YARG writes it as 40 upper hex digits in a playlist and as 20 raw bytes in its score
 * database. Checked on 2026-12-31 against a play YARG v0.15 had recorded: the SHA-1 of that
 * chart's `notes.mid` is the value in the database.
 *
 * Read from the file when it is asked for, and not kept in the catalog. A column would be filled
 * by the next scan only, so adding one means every user reads their whole library again, for a
 * value two callers want about a handful of charts at a time.
 */
export async function yargChecksum(chart: {
  path: string
  chartType: string
}): Promise<string | null> {
  const data =
    chart.chartType === 'sng' ? await fromArchive(chart.path) : await fromFolder(chart.path)
  if (data === null || data.length === 0) return null
  return createHash('sha1').update(data).digest('hex').toUpperCase()
}

/** The order YARG tries the names in, which is also the order the catalog's own checksum uses. */
const CHART_FILES = ['notes.mid', 'notes.chart']

async function fromArchive(path: string): Promise<Uint8Array | null> {
  const { entries } = await readSngEntriesForScan(path)
  for (const wanted of CHART_FILES) {
    const entry = entries.find((e) => e.fileName.toLowerCase() === wanted)
    if (entry !== undefined && entry.data.length > 0) return entry.data
  }
  return null
}

async function fromFolder(path: string): Promise<Uint8Array | null> {
  const names = await readdir(path)
  for (const wanted of CHART_FILES) {
    const name = names.find((n) => n.toLowerCase() === wanted)
    if (name !== undefined) return readFile(join(path, name))
  }
  return null
}
