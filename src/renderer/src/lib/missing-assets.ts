import { encore } from './stores/bridge'

/**
 * How many charts lack one of the four assets Asset Studio fills in.
 *
 * This is Asset Studio's own read and not a second definition of "missing". Its default scope
 * asks the catalog for charts missing at least one of the four kinds (`missingMode: 'any'`), and
 * each of its chips asks for one kind; Assets.svelte builds those filters in `buildFilter`. The
 * same filters are sent here through the same `catalog:count`, so the figure Health draws is the
 * length of the list Asset Studio opens on. missing-assets.test.ts reads the kinds back out of
 * Assets.svelte, so a fifth kind added there fails here until it is counted.
 */
export const ASSET_KINDS = [
  { kind: 'albumArt', label: 'Album art' },
  { kind: 'video', label: 'Video' },
  { kind: 'background', label: 'Background' },
  { kind: 'lyrics', label: 'Lyrics' }
] as const

export type AssetKind = (typeof ASSET_KINDS)[number]['kind']

export interface MissingAssets {
  /** Charts in the catalog, whatever they hold. */
  total: number
  /** Charts missing at least one of the four. */
  any: number
  /** Charts missing each kind. These overlap, so they do not add up to `any`. */
  byKind: Record<AssetKind, number>
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0

/**
 * Ask the catalog for the six counts. Rejects on an answer that is not a count, so a caller can
 * draw "could not be read" and never a figure made of `undefined`.
 */
export async function countMissingAssets(): Promise<MissingAssets> {
  const base = { search: '', offset: 0, limit: 1 }
  const kinds = ASSET_KINDS.map((asset) => asset.kind)
  const [total, any, ...each] = await Promise.all([
    encore().catalogCount(base),
    encore().catalogCount({ ...base, missing: [...kinds], missingMode: 'any' }),
    ...kinds.map((kind) => encore().catalogCount({ ...base, missing: [kind] }))
  ])
  if (![total, any, ...each].every(isCount)) throw new Error('Missing assets: invalid answer')
  return {
    total,
    any,
    byKind: Object.fromEntries(kinds.map((kind, i) => [kind, each[i]])) as Record<AssetKind, number>
  }
}
