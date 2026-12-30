import type { ChartRecord } from '../../../../shared/schemas'

const isTextOrNull = (value: unknown): value is string | null =>
  value === null || typeof value === 'string'

/**
 * Whether one row main answered `catalog:query` with can be drawn as a chart and handed on.
 *
 * Main parses every row through `ChartRecordSchema` before it sends one, so this is not a second
 * schema. It checks the fields a Home card reads off the row inside a store notification, where
 * a throw stops every store in the renderer (stores/duplicates.ts has the whole of that), and
 * the two a selected chart is keyed and opened by. A row short of these is one a stub or an
 * older preload sent, and it is refused where it arrives.
 */
export function isCatalogRow(value: unknown): value is ChartRecord {
  if (typeof value !== 'object' || value === null) return false
  const row = value as Record<string, unknown>
  return (
    typeof row.path === 'string' &&
    row.path !== '' &&
    (row.chartType === 'folder' || row.chartType === 'sng') &&
    isTextOrNull(row.name ?? null) &&
    isTextOrNull(row.artist ?? null) &&
    isTextOrNull(row.charter ?? null) &&
    isTextOrNull(row.albumArtMd5 ?? null) &&
    isTextOrNull(row.cloneHeroChecksum ?? null) &&
    (row.addedAt == null || (typeof row.addedAt === 'number' && Number.isFinite(row.addedAt)))
  )
}

/** A whole answer: a list, every entry of which is a row. */
export function isCatalogRowList(value: unknown): value is ChartRecord[] {
  return Array.isArray(value) && value.every(isCatalogRow)
}
