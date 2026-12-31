import { get, writable } from 'svelte/store'
import {
  EMPTY_IMPORT_SNAPSHOT,
  isImportSnapshot,
  tallyImport,
  type ImportPickKind,
  type ImportSnapshot
} from '../../../../shared/import'
import { encore } from './bridge'

/**
 * Chart import, as the renderer holds it.
 *
 * main runs the import and owns every path in it; this is the snapshot main sends after each
 * change, plus whether the dialog that draws it is open. Module-scoped, like the download
 * queue's store, because an import outlives any one view: it is started from wherever the drop
 * landed and reported on wherever the user is when it ends.
 */
export const imports = writable<ImportSnapshot>(EMPTY_IMPORT_SNAPSHOT)

/** Whether the import dialog is on screen. */
export const importOpen = writable(false)

/**
 * Something to say that is not about any one dropped item, and null when there is nothing.
 *
 * Two things land here: a drop in which nothing was a file on this computer, and a call to
 * main that failed outright. Both leave the snapshot exactly as it was.
 */
export const importNotice = writable<string | null>(null)

/**
 * The moment the last import finished with at least one chart landed, and 0 before any has.
 *
 * For a view that lists the library and wants to redraw as soon as an import lands something,
 * without waiting for the watcher's rescan two seconds later. A timestamp and not a counter so
 * a subscriber that mounts late can still tell a fresh one from an old one.
 */
export const importLandedAt = writable(0)

/** What an Import button calls: put the dialog on screen. From there the user picks or drops. */
export function openImport(): void {
  importOpen.set(true)
}

export function closeImport(): void {
  importOpen.set(false)
  importNotice.set(null)
}

const failure = (err: unknown): string =>
  `The import could not be started (${err instanceof Error ? err.message : String(err)}).`

/**
 * Import what was dropped on the window.
 *
 * The File objects go to the preload as they are. It reads their paths and hands them to main;
 * nothing here ever holds one. The dialog opens whatever the answer, because a drop that did
 * nothing with no word about why is the failure this whole surface exists to avoid.
 */
export async function importDropped(files: readonly File[]): Promise<void> {
  if (files.length === 0) return
  importNotice.set(null)
  importOpen.set(true)
  try {
    const queued = await encore().importDropped(files)
    if (queued === 0) {
      importNotice.set(
        'Nothing in that drop was a file or a folder on this computer, so there was nothing to import.'
      )
    }
  } catch (err) {
    importNotice.set(failure(err))
  }
}

/**
 * Open a system dialog and import what is chosen.
 *
 * `files` offers archives and .sng, `folder` offers folders; they are two dialogs because only
 * macOS has one that does both. The import dialog opens once something was chosen, and stays
 * as it was when the system dialog was dismissed.
 */
export async function pickAndImport(kind: ImportPickKind = 'files'): Promise<void> {
  importNotice.set(null)
  try {
    const queued = await encore().importPick(kind)
    if (queued > 0) importOpen.set(true)
  } catch (err) {
    importNotice.set(failure(err))
    importOpen.set(true)
  }
}

export async function cancelImport(): Promise<void> {
  await encore().importCancel()
}

export async function clearImports(): Promise<void> {
  await encore().importClearFinished()
}

/** Import a finished item again, landing the different versions it skipped beside the old ones. */
export async function keepBothVersions(id: number): Promise<void> {
  try {
    await encore().importKeepBoth(id)
  } catch (err) {
    importNotice.set(failure(err))
  }
}

/**
 * Take a snapshot from main, if it is one.
 *
 * Checked before it is stored for the reason stores/duplicates.ts records: a subscriber that
 * dereferences a malformed value throws inside svelte/store's drain loop, and that freezes
 * every store in the window. A value that is not a snapshot is dropped and the last good one
 * stays on screen.
 *
 * The moment an import stops being busy is the moment its results exist, so that is when the
 * dialog comes back if it was closed while the import ran: the per-item report is the point of
 * the feature, and an import that finished unseen is one the user has to go looking for.
 */
function receive(value: unknown): void {
  if (!isImportSnapshot(value)) return
  const before = get(imports)
  imports.set(value)
  if (before.busy && !value.busy) {
    importOpen.set(true)
    const landed = value.sources.some((source) => tallyImport(source.charts).imported > 0)
    if (landed) importLandedAt.set(Date.now())
  }
}

/**
 * Subscribe to main for the life of the surface, and seed from whatever is already there.
 *
 * The seed matters after a reload of the window with an import still running in main: the
 * events only carry changes from now on. An event that arrives before the seed's answer wins,
 * because it is the newer of the two.
 */
export function initImport(): () => void {
  let heard = false
  const off = encore().onImportUpdate((snapshot) => {
    heard = true
    receive(snapshot)
  })
  void encore()
    .importList()
    .then((snapshot) => {
      if (!heard && isImportSnapshot(snapshot)) imports.set(snapshot)
    })
    .catch(() => {
      // Nothing to seed from. The first event will carry the whole list anyway.
    })
  return off
}
