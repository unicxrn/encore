/** What the Library can be gathered by. */
export const GROUP_KINDS = ['artist', 'genre', 'level'] as const
export type GroupKind = (typeof GROUP_KINDS)[number]

/** Charts that share one artist, genre or level. */
export interface CatalogGroup {
  /** What the matching filter takes. A level's id, or the text the catalog holds. */
  value: string
  count: number
  /** A cover out of the group, by its md5 in the art cache. Null when none of its charts has one. */
  art: string | null
}

export interface CatalogGroups {
  groups: CatalogGroup[]
  /** Charts the filter matched that say nothing to group by, so they are not in any of them. */
  ungrouped: number
}
