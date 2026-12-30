import { realpathSync } from 'node:fs'
import type { DuplicateCopy, DuplicateReport } from '../../shared/duplicates'

/** Where a path really leads, or the path itself when it cannot be followed. */
function realPath(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** One copy per real file: the one listed under its own path, or the first when none is. */
function distinct(copies: DuplicateCopy[], realOf: (path: string) => string): DuplicateCopy[] {
  const kept = new Map<string, DuplicateCopy>()
  for (const copy of copies) {
    const real = realOf(copy.path)
    if (!kept.has(real) || copy.path === real) kept.set(real, copy)
  }
  return [...kept.values()]
}

/**
 * Leave only the copies a removal could take without taking more than it says.
 *
 * Two kinds of row look like a copy and are not one. The first is one chart on disk listed under
 * two paths. A scan follows links, and its guard against walking a folder twice covers one
 * library folder at a time, so a library folder linked into another, or a linked `.sng`, is two
 * rows with one checksum: exactly what a spare copy looks like. Moving either to the Trash would
 * take the only chart there is.
 *
 * The second is a row outside the library folders, left by a folder taken out of Settings until
 * the next scan drops it. Main refuses to remove a chart there, so it would be a copy whose one
 * button always fails.
 *
 * Outside `findDuplicates` for the reason sizes are: that is SQL, and this asks the filesystem.
 */
export function removableCopies(
  report: DuplicateReport,
  inLibrary: (path: string) => boolean,
  realOf: (path: string) => string = realPath
): DuplicateReport {
  const keep = (copies: DuplicateCopy[]): DuplicateCopy[] =>
    distinct(
      copies.filter((copy) => inLibrary(copy.path)),
      realOf
    )
  return {
    ...report,
    identical: report.identical
      .map((group) => ({ ...group, copies: keep(group.copies) }))
      .filter((group) => group.copies.length > 1),
    versions: report.versions
      .map((group) => ({ ...group, copies: keep(group.copies) }))
      .filter((group) => group.copies.length > 1),
    alternates: report.alternates
      .map((group) => ({
        ...group,
        charters: group.charters
          .map((charter) => ({ ...charter, copies: keep(charter.copies) }))
          .filter((charter) => charter.copies.length > 0)
      }))
      .filter((group) => group.charters.length > 1)
  }
}
