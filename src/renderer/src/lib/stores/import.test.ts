import { get } from 'svelte/store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  EMPTY_IMPORT_SNAPSHOT,
  type ImportChartResult,
  type ImportSnapshot,
  type ImportSource
} from '../../../../shared/import'
import {
  cancelImport,
  clearImports,
  closeImport,
  importDropped,
  importLandedAt,
  importNotice,
  importOpen,
  imports,
  initImport,
  keepBothVersions,
  openImport,
  pickAndImport
} from './import'

const chart = (outcome: ImportChartResult['outcome']): ImportChartResult => ({
  label: 'Artist - Song',
  outcome,
  code:
    outcome === 'imported' ? 'imported' : outcome === 'skipped' ? 'already-present' : 'no-notes',
  message: 'A sentence.',
  path: null,
  problems: []
})

const source = (fields: Partial<ImportSource> = {}): ImportSource => ({
  id: 1,
  name: 'pack.zip',
  shape: 'zip',
  status: 'running',
  phase: 'unpacking',
  percent: 40,
  message: null,
  charts: [],
  ...fields
})

const RUNNING: ImportSnapshot = { busy: true, sources: [source()] }
const LANDED: ImportSnapshot = {
  busy: false,
  sources: [source({ status: 'done', phase: null, percent: null, charts: [chart('imported')] })]
}
const NOTHING_LANDED: ImportSnapshot = {
  busy: false,
  sources: [source({ status: 'done', phase: null, percent: null, charts: [chart('skipped')] })]
}

/** The bridge as this store sees it. This project runs under node, where there is no window. */
function stub(over: Record<string, unknown> = {}): {
  api: Record<string, ReturnType<typeof vi.fn>>
  push: (snapshot: unknown) => void
} {
  let listener: (snapshot: unknown) => void = () => {}
  const api = {
    importDropped: vi.fn().mockResolvedValue(1),
    importPick: vi.fn().mockResolvedValue(1),
    importKeepBoth: vi.fn().mockResolvedValue(true),
    importCancel: vi.fn().mockResolvedValue(undefined),
    importClearFinished: vi.fn().mockResolvedValue(undefined),
    importList: vi.fn().mockResolvedValue(EMPTY_IMPORT_SNAPSHOT),
    onImportUpdate: vi.fn((callback: (snapshot: unknown) => void) => {
      listener = callback
      return () => {
        listener = () => {}
      }
    }),
    ...over
  }
  ;(globalThis as Record<string, unknown>).window = { encore: api }
  return { api: api as never, push: (snapshot) => listener(snapshot) }
}

const FILE = { name: 'pack.zip' } as unknown as File

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window
  imports.set(EMPTY_IMPORT_SNAPSHOT)
  importOpen.set(false)
  importNotice.set(null)
  importLandedAt.set(0)
})

describe('the import store', () => {
  it('starts with nothing imported and the dialog closed', () => {
    expect(get(imports)).toEqual(EMPTY_IMPORT_SNAPSHOT)
    expect(get(importOpen)).toBe(false)
  })

  it('opens and closes the dialog, and closing clears what it had to say', () => {
    openImport()
    importNotice.set('something')
    expect(get(importOpen)).toBe(true)
    closeImport()
    expect(get(importOpen)).toBe(false)
    expect(get(importNotice)).toBeNull()
  })

  it('hands dropped files to the preload as they are, and opens the dialog', async () => {
    const { api } = stub()
    await importDropped([FILE])
    expect(api.importDropped).toHaveBeenCalledWith([FILE])
    expect(get(importOpen)).toBe(true)
    expect(get(importNotice)).toBeNull()
  })

  it('does nothing at all for a drop with no files in it', async () => {
    const { api } = stub()
    await importDropped([])
    expect(api.importDropped).not.toHaveBeenCalled()
    expect(get(importOpen)).toBe(false)
  })

  it('says so when nothing dropped was a file on this computer', async () => {
    stub({ importDropped: vi.fn().mockResolvedValue(0) })
    await importDropped([FILE])
    expect(get(importOpen)).toBe(true)
    expect(get(importNotice)).toBe(
      'Nothing in that drop was a file or a folder on this computer, so there was nothing to import.'
    )
  })

  it('says why when the call to main fails', async () => {
    stub({ importDropped: vi.fn().mockRejectedValue(new Error('no ipc')) })
    await importDropped([FILE])
    expect(get(importNotice)).toBe('The import could not be started (no ipc).')
  })

  it('opens a picker for files by default, and for a folder when asked', async () => {
    const { api } = stub()
    await pickAndImport()
    expect(api.importPick).toHaveBeenLastCalledWith('files')
    await pickAndImport('folder')
    expect(api.importPick).toHaveBeenLastCalledWith('folder')
    expect(get(importOpen)).toBe(true)
  })

  it('leaves the dialog as it was when the system picker was dismissed', async () => {
    stub({ importPick: vi.fn().mockResolvedValue(0) })
    await pickAndImport()
    expect(get(importOpen)).toBe(false)
  })

  it('passes cancel, clear and keep-both straight to main', async () => {
    const { api } = stub()
    await cancelImport()
    await clearImports()
    await keepBothVersions(7)
    expect(api.importCancel).toHaveBeenCalledTimes(1)
    expect(api.importClearFinished).toHaveBeenCalledTimes(1)
    expect(api.importKeepBoth).toHaveBeenCalledWith(7)
  })
})

describe('the import store, hearing from main', () => {
  it('holds each snapshot main sends', () => {
    const { push } = stub()
    const off = initImport()
    push(RUNNING)
    expect(get(imports)).toEqual(RUNNING)
    off()
  })

  it('drops a value that is not a snapshot and keeps the last good one', () => {
    const { push } = stub()
    const off = initImport()
    push(RUNNING)
    for (const bad of [undefined, null, {}, { busy: false }, { busy: false, sources: [null] }]) {
      push(bad)
    }
    expect(get(imports)).toEqual(RUNNING)
    off()
  })

  it('brings the dialog back when an import finishes while it was closed', () => {
    const { push } = stub()
    const off = initImport()
    push(RUNNING)
    closeImport()
    push(LANDED)
    expect(get(importOpen)).toBe(true)
    off()
  })

  it('does not open the dialog for a snapshot that was never busy', () => {
    const { push } = stub()
    const off = initImport()
    push(LANDED)
    expect(get(importOpen)).toBe(false)
    off()
  })

  it('marks the moment an import landed something, and only then', () => {
    const { push } = stub()
    const off = initImport()
    push(RUNNING)
    push(NOTHING_LANDED)
    expect(get(importLandedAt)).toBe(0)
    push(RUNNING)
    push(LANDED)
    expect(get(importLandedAt)).toBeGreaterThan(0)
    off()
  })

  it('seeds from what main already holds, unless an event got there first', async () => {
    const first = stub({ importList: vi.fn().mockResolvedValue(RUNNING) })
    const off = initImport()
    await Promise.resolve()
    await Promise.resolve()
    expect(get(imports)).toEqual(RUNNING)
    off()
    void first

    let release: (value: unknown) => void = () => {}
    const { push } = stub({
      importList: vi.fn(() => new Promise((resolve) => (release = resolve)))
    })
    const offAgain = initImport()
    push(LANDED)
    release(RUNNING)
    await Promise.resolve()
    await Promise.resolve()
    // The event is the newer of the two.
    expect(get(imports)).toEqual(LANDED)
    offAgain()
  })

  it('stops listening when told to', () => {
    const { push } = stub()
    const off = initImport()
    off()
    push(RUNNING)
    expect(get(imports)).toEqual(EMPTY_IMPORT_SNAPSHOT)
  })
})
