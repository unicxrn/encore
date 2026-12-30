import { open, type FileHandle } from 'node:fs/promises'
import type { LibraryStorage } from '../../shared/library-stats'
import { readRepackPlanFromStream, sourceByteLength } from '../downloads/sng-repack'
import { measureFolder, measureSng } from './chart-size'
import type { CatalogDb } from './db'
import type { ChartSizes } from './queries'

/**
 * How big the library is, and how much of it is video, without walking it to find out.
 *
 * ## Where the numbers live
 *
 * On the row: `charts.sizeBytes` and `charts.videoBytes`, written by the scanner for every chart
 * it parses (it is already holding the directory listing or the archive header the two numbers
 * come from). The figure a screen asks for is then one `SUM` over the catalog, which is what
 * makes it affordable on every launch and every render: no folder is opened to answer it.
 *
 * ## The rows that have none
 *
 * A null means "not measured", and three kinds of row carry one: every row written before
 * schema 11, a row a build older than that wrote since, and a row whose chart could not be read
 * when it was last tried. `libraryStorage` measures exactly those rows before it answers, so
 * the first ask after an upgrade is the one that pays, and the cost is a directory listing per
 * folder chart and one small read per `.sng`. No chart is parsed and nothing is hashed. A
 * rescan is not required and SCAN_VERSION did not move: nothing starts a scan on launch, so a
 * number waiting for one could wait indefinitely.
 *
 * Measured over a generated 20,000 row catalog. With every row measured, the answer is the one
 * `SUM`: 17 ms, a single pass over `charts`. With none measured and 20,000 real chart folders
 * of five files each on a warm disk, the first ask took 1.9 s, in slices that leave the main
 * process free, and the second took 17 ms again. A cold disk was not measured and will be
 * slower by however long it takes to read 20,000 directories, which is the same reading a scan
 * of that library does before it parses anything.
 *
 * No index over the two columns, though one would take the `SUM` from 17 ms to under 1 ms. The
 * renderer asks once per launch and once after each scan (stores/library-storage.ts), so the
 * index would be maintained on every row written to save 16 ms per launch.
 *
 * ## How it stays true when files change outside Encore
 *
 * By the same mechanism the rest of the row does, and no better. A scan compares each chart's
 * content stamp (names, sizes and modification times of a folder's files; the modification time
 * of a `.sng`) against the one stored, and re-parses the chart when it moved. Every re-parse
 * writes the sizes again, so anything that would make the catalog notice a change also corrects
 * the figure, and Encore's own writes go back through `scanChart` and do the same.
 *
 * What that leaves out is what the stamp leaves out. A change with Encore closed is unseen until
 * the next scan, as it is for every other column. A change inside a SUBFOLDER of a chart folder
 * that adds and removes nothing in the folder itself does not move the stamp at all, so the size
 * keeps the old value until something else touches the chart. And a chart whose stored size is
 * null because its drive was unplugged is simply left out of the total until it can be read,
 * which `measuredCharts` reports.
 */

/** One 4 KiB read covers the header of every archive measured; a longer one costs a second. */
const HEADER_CHUNK_BYTES = 4 * 1024

/**
 * The file table of a `.sng`, read from its first few kilobytes.
 *
 * Not `readRepackPlan`, which opens a stream that reads 64 KiB before the parser has asked for
 * anything. That is nothing for one archive and 1.2 GiB for a library of 20,000 of them, to
 * learn a table that fits in the first two kilobytes. The parsing itself is the same function:
 * `readRepackPlanFromStream` takes whatever stream it is handed.
 */
async function readSngLayout(
  handle: FileHandle
): Promise<{ fileName: string; byteLength: number }[]> {
  let position = 0
  let done = false
  const source = new ReadableStream<Uint8Array>(
    {
      pull: async (controller) => {
        // Only reachable if the parser is still asking. Once the plan has resolved the stream is
        // abandoned, and a pull that outlived it must not read from a descriptor being closed.
        if (done) {
          controller.close()
          return
        }
        const buffer = new Uint8Array(HEADER_CHUNK_BYTES)
        const { bytesRead } = await handle.read(buffer, 0, HEADER_CHUNK_BYTES, position)
        position += bytesRead
        if (bytesRead === 0) controller.close()
        else controller.enqueue(buffer.subarray(0, bytesRead))
      }
    },
    // Zero, so a chunk is read only when the parser is waiting for one. See the same choice in
    // downloads/sng-read-selective.ts.
    { highWaterMark: 0 }
  )
  const plan = await readRepackPlanFromStream(source)
  done = true
  return plan.entries.map((entry) => ({
    fileName: entry.fileName,
    byteLength: sourceByteLength(entry.source)
  }))
}

/** What a row needs to say for itself to be measured. */
export interface UnmeasuredChart {
  path: string
  chartType: string
}

/**
 * Measure one chart from disk, or null when it cannot be read.
 *
 * Null covers the chart that has left the disk, the folder behind a permission and the archive
 * whose header does not parse. None of them is an error to report: the row keeps its null and
 * is tried again on the next ask.
 */
export async function measureChart(chart: UnmeasuredChart): Promise<ChartSizes | null> {
  try {
    if (chart.chartType !== 'sng') return measureFolder(chart.path)
    const handle = await open(chart.path, 'r')
    try {
      const { size } = await handle.stat()
      return measureSng(size, await readSngLayout(handle))
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

const SUMMARY_SQL = `SELECT COUNT(*) AS chartCount, COUNT(sizeBytes) AS measuredCharts,
		COALESCE(SUM(sizeBytes), 0) AS totalBytes, COALESCE(SUM(videoBytes), 0) AS videoBytes
	FROM charts`

/** The figure as the catalog holds it right now. One statement, no disk. */
export function storedStorage(db: CatalogDb): LibraryStorage {
  return db.prepare(SUMMARY_SQL).get() as LibraryStorage
}

export interface StorageDeps {
  /** Seam for the tests, which count the calls. Defaults to `measureChart`. */
  measure?: (chart: UnmeasuredChart) => Promise<ChartSizes | null>
}

/** How long the fill may hold the main process before letting everything else have a turn. */
const SLICE_MS = 8

/** How many measurements are written per transaction. */
const WRITE_BATCH = 500

/**
 * Measure every row that has no size, and store what was found.
 *
 * A folder is measured synchronously, as the scanner hashes one, and the loop yields to the
 * event loop whenever a slice has run its time, so a first fill over a large library delays an
 * IPC answer by a few milliseconds and never by the length of the fill.
 *
 * The write names the content stamp it read. A scan can run while this does, and a chart the
 * scan re-parses in between has had its size written from the files as they are now; the stamp
 * no longer matches, this write misses, and the measurement taken before the change is dropped
 * on the floor where it belongs. `sizeBytes IS NULL` in the same condition is what stops it
 * overwriting a size the scan wrote for an unchanged stamp.
 */
async function fillUnmeasured(db: CatalogDb, deps: StorageDeps): Promise<void> {
  const measure = deps.measure ?? measureChart
  const rows = db
    .prepare(`SELECT path, chartType, folderHash FROM charts WHERE sizeBytes IS NULL`)
    .all() as (UnmeasuredChart & { folderHash: string })[]
  if (rows.length === 0) return
  const store = db.prepare(
    `UPDATE charts SET sizeBytes = ?, videoBytes = ?
		 WHERE path = ? AND folderHash = ? AND sizeBytes IS NULL`
  )
  let pending: { sizes: ChartSizes; path: string; folderHash: string }[] = []
  const flush = db.transaction(() => {
    for (const { sizes, path, folderHash } of pending) {
      store.run(sizes.sizeBytes, sizes.videoBytes, path, folderHash)
    }
    pending = []
  })
  let sliceStart = Date.now()
  for (const row of rows) {
    const sizes = await measure(row)
    if (sizes !== null) pending.push({ sizes, path: row.path, folderHash: row.folderHash })
    if (pending.length >= WRITE_BATCH) flush()
    if (Date.now() - sliceStart >= SLICE_MS) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      sliceStart = Date.now()
    }
  }
  flush()
}

/**
 * One fill at a time per catalog. Two screens asking at launch would otherwise each walk every
 * unmeasured chart, and the second walk would find every write already made.
 */
const filling = new WeakMap<CatalogDb, Promise<void>>()

/**
 * The answer to `catalog:storage`: measure what has never been measured, then add it all up.
 *
 * Resolves with the complete figure and not with a partial one to be corrected later, because a
 * storage tile that reads 12 GB and then 41 GB a few seconds on has told the user something
 * false in between. The caller draws its own waiting state for the one ask that takes time.
 *
 * Never rejects for a chart it could not read; see `measuredCharts` on what the caller is told
 * instead.
 */
export async function libraryStorage(
  db: CatalogDb,
  deps: StorageDeps = {}
): Promise<LibraryStorage> {
  const stored = storedStorage(db)
  if (stored.measuredCharts === stored.chartCount) return stored
  let fill = filling.get(db)
  if (fill === undefined) {
    fill = fillUnmeasured(db, deps).finally(() => filling.delete(db))
    filling.set(db, fill)
  }
  await fill
  return storedStorage(db)
}
