import type { ImportPickKind } from '../../shared/import'
import type { IpcDeps } from '../ipc'
import { ChartImporter, type ImporterDeps } from './importer'

export interface ImportHandlerDeps extends ImporterDeps {
  /**
   * Show the system's open dialog and resolve with what was chosen, or with nothing when it
   * was dismissed. A parameter because the dialog is Electron's and this module is tested
   * without it; main/index.ts is where the two meet.
   */
  showPicker: (kind: ImportPickKind, sender: unknown) => Promise<string[]>
}

/** The six import entries of `IpcDeps`. */
export type ImportHandlers = Pick<
  IpcDeps,
  | 'importAdd'
  | 'importPick'
  | 'importKeepBoth'
  | 'importCancel'
  | 'importList'
  | 'importClearFinished'
>

/**
 * The import channels' handlers, over one importer that lives as long as the process.
 *
 * Built here and spread into `registerIpc`'s dependencies so that everything import needs from
 * main/index.ts arrives in one place, and so the importer has exactly one owner: nothing else
 * can start an import, which is what lets it promise one batch at a time.
 *
 * A picked path never goes to the renderer. The dialog's answer is queued here, in main, and
 * what crosses back is how many items were queued; the snapshot the renderer then draws
 * carries each item's name and not where it came from.
 */
export function chartImportHandlers(deps: ImportHandlerDeps): ImportHandlers {
  const { showPicker, ...importerDeps } = deps
  const importer = new ChartImporter(importerDeps)
  return {
    importAdd: ({ paths }) => importer.add(paths),
    importPick: async (kind, sender) => importer.add(await showPicker(kind, sender)),
    importKeepBoth: (id) => importer.keepBoth(id),
    importCancel: () => importer.cancel(),
    importList: () => importer.list(),
    importClearFinished: () => importer.clearFinished()
  }
}
