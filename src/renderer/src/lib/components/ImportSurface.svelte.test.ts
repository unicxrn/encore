import { fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  EMPTY_IMPORT_SNAPSHOT,
  IMPORT_ACCEPTS,
  type ImportChartResult,
  type ImportSnapshot,
  type ImportSource
} from '../../../../shared/import'
import { importNotice, importOpen, imports, openImport } from '../stores/import'
import ImportSurface from './ImportSurface.svelte'

/**
 * The drop surface and the import dialog.
 *
 * jsdom applies no CSS and computes no layout, so nothing here says the overlay covers the
 * window, sits above the dialog, or lets the pointer through; and it cannot produce a drag from
 * the operating system, so the events below are built by hand to the shape Chromium gives them.
 * Both of those rest on scripts/check-import.mjs, which drags real files onto the built app.
 *
 * What is pinned here is the decision each event leads to: which drags raise the overlay, which
 * are cancelled, which are left to the browser, and what is handed to the preload.
 */
type Api = Record<string, ReturnType<typeof vi.fn>>
let api: Api
let push: (snapshot: unknown) => void

beforeEach(() => {
  push = () => {}
  api = {
    importDropped: vi.fn().mockResolvedValue(1),
    importPick: vi.fn().mockResolvedValue(0),
    importKeepBoth: vi.fn().mockResolvedValue(true),
    importCancel: vi.fn().mockResolvedValue(undefined),
    importClearFinished: vi.fn().mockResolvedValue(undefined),
    importList: vi.fn().mockResolvedValue(EMPTY_IMPORT_SNAPSHOT),
    onImportUpdate: vi.fn((callback: (snapshot: unknown) => void) => {
      push = callback
      return () => {
        push = () => {}
      }
    })
  }
  ;(window as unknown as { encore: Api }).encore = api
})

afterEach(() => {
  imports.set(EMPTY_IMPORT_SNAPSHOT)
  importOpen.set(false)
  importNotice.set(null)
})

const ZIP = new File(['zip bytes'], 'pack.zip')
const FOLDER = new File([], 'A Chart Folder')

/**
 * A drag event shaped the way Chromium shapes one.
 *
 * `types` is what decides everything: a drag of files from outside lists `Files`, a drag of
 * text lists `text/plain`, a link lists `text/uri-list` as well. `relatedTarget` is null when
 * the drag crosses the edge of the window, which is how leaving is told from moving between
 * two elements.
 */
function drag(
  type: 'dragstart' | 'dragenter' | 'dragover' | 'dragleave' | 'drop' | 'dragend',
  target: EventTarget,
  data: { types: string[]; files?: File[] },
  relatedTarget: EventTarget | null = document.body
): Event & { dataTransfer: { dropEffect: string } } {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', {
    value: { types: data.types, files: data.files ?? [], dropEffect: 'none' }
  })
  Object.defineProperty(event, 'relatedTarget', { value: relatedTarget })
  target.dispatchEvent(event)
  return event as Event & { dataTransfer: { dropEffect: string } }
}

const FILES = { types: ['Files'], files: [ZIP] }
const overlay = (): HTMLElement | null => screen.queryByTestId('import-drop')
const dialog = (): HTMLElement | null => screen.queryByRole('dialog')

describe('ImportSurface at rest', () => {
  it('is in the document and draws nothing', () => {
    const { container } = render(ImportSurface)
    expect(container.querySelector('[data-import-surface]')).not.toBeNull()
    expect(overlay()).toBeNull()
    expect(dialog()).toBeNull()
  })

  it('starts listening to main as soon as it is mounted, and stops when it goes', () => {
    const { unmount } = render(ImportSurface)
    expect(api.onImportUpdate).toHaveBeenCalledTimes(1)
    expect(api.importList).toHaveBeenCalledTimes(1)
    unmount()
    // Its window listeners went with it: a file drag after that raises nothing and is not
    // cancelled, so nothing is left behind to swallow drops.
    const event = drag('dragover', document.body, FILES)
    expect(event.defaultPrevented).toBe(false)
  })
})

describe('ImportSurface while a file is dragged over the window', () => {
  it('covers the window and says what it takes', async () => {
    render(ImportSurface)
    drag('dragenter', document.body, FILES)
    await waitFor(() => expect(overlay()).not.toBeNull())
    expect(overlay()?.textContent).toContain('Drop to import')
    expect(overlay()?.textContent).toContain('A .zip, a .sng or a chart folder.')
    expect(overlay()?.textContent).toContain('Checked for problems on the way in.')
    // And says what it does not take, before the drop and not after it.
    expect(overlay()?.textContent).toContain('cannot open .7z or .rar')
  })

  it('claims the drag, which is what makes the window somewhere a file can be dropped', () => {
    render(ImportSurface)
    const enter = drag('dragenter', document.body, FILES)
    const over = drag('dragover', document.body, FILES)
    expect(enter.defaultPrevented).toBe(true)
    expect(over.defaultPrevented).toBe(true)
    expect(over.dataTransfer.dropEffect).toBe('copy')
  })

  it('stays up while the drag moves between elements inside the window', async () => {
    const { container } = render(ImportSurface)
    const inner = document.createElement('div')
    container.appendChild(inner)
    drag('dragenter', document.body, FILES)
    // Chromium enters the new element before it leaves the old one.
    drag('dragenter', inner, FILES)
    drag('dragleave', document.body, FILES, inner)
    await waitFor(() => expect(overlay()).not.toBeNull())
  })

  it('goes when the drag leaves the window', async () => {
    render(ImportSurface)
    drag('dragenter', document.body, FILES)
    await waitFor(() => expect(overlay()).not.toBeNull())
    drag('dragleave', document.body, FILES, null)
    await waitFor(() => expect(overlay()).toBeNull())
  })

  it('goes when the pointer moves, which it cannot do while a drag is still going on', async () => {
    render(ImportSurface)
    drag('dragenter', document.body, FILES)
    await waitFor(() => expect(overlay()).not.toBeNull())
    // No dragleave ever arrived. A drag suspends pointer events, so this one is over.
    window.dispatchEvent(new Event('pointermove', { bubbles: true }))
    await waitFor(() => expect(overlay()).toBeNull())
  })

  it('goes when the drag is abandoned', async () => {
    render(ImportSurface)
    drag('dragenter', document.body, FILES)
    await waitFor(() => expect(overlay()).not.toBeNull())
    drag('dragend', document.body, FILES)
    await waitFor(() => expect(overlay()).toBeNull())
  })
})

describe('ImportSurface when a file is dropped', () => {
  it('hands the File objects themselves to the preload, wherever the drop landed', async () => {
    render(ImportSurface)
    drag('dragenter', document.body, { types: ['Files'], files: [ZIP, FOLDER] })
    const drop = drag('drop', document.body, { types: ['Files'], files: [ZIP, FOLDER] })

    expect(drop.defaultPrevented).toBe(true)
    expect(api.importDropped).toHaveBeenCalledTimes(1)
    // The same objects, not copies and not their names: the preload needs the File itself to
    // ask Electron where it is on disk.
    const [files] = api.importDropped.mock.calls[0] as [File[]]
    expect(files).toHaveLength(2)
    expect(files[0]).toBe(ZIP)
    expect(files[1]).toBe(FOLDER)
    await waitFor(() => expect(overlay()).toBeNull())
    await waitFor(() => expect(dialog()).not.toBeNull())
  })

  it('imports a file dropped onto a text field, and types nothing into it', () => {
    const { container } = render(ImportSurface)
    const field = document.createElement('input')
    field.value = 'what was typed'
    container.appendChild(field)

    const over = drag('dragover', field, FILES)
    const drop = drag('drop', field, FILES)

    // Claimed in the capture phase, before the field under the pointer could handle it.
    expect(over.defaultPrevented).toBe(true)
    expect(drop.defaultPrevented).toBe(true)
    expect(api.importDropped).toHaveBeenCalledTimes(1)
    expect(field.value).toBe('what was typed')
  })

  it('gets to a drop before an element that would stop it', () => {
    const { container } = render(ImportSurface)
    const greedy = document.createElement('div')
    greedy.addEventListener('drop', (event) => event.stopPropagation())
    container.appendChild(greedy)
    drag('drop', greedy, FILES)
    expect(api.importDropped).toHaveBeenCalledTimes(1)
  })

  it('does not call main for a file drag that carried no files', () => {
    render(ImportSurface)
    drag('drop', document.body, { types: ['Files'], files: [] })
    expect(api.importDropped).not.toHaveBeenCalled()
  })

  it('says so when nothing dropped was a file on this computer', async () => {
    api.importDropped.mockResolvedValue(0)
    render(ImportSurface)
    drag('drop', document.body, FILES)
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Nothing in that drop was a file or a folder on this computer, so there was nothing to import.'
    )
  })
})

/**
 * Everything that is not a file from outside is left exactly as the browser would have it.
 * Nothing is cancelled, so text dragged into a field still lands in the field.
 */
describe('ImportSurface and a drag that is not a file', () => {
  it.each([
    ['selected text', ['text/plain']],
    ['a link', ['text/uri-list', 'text/plain', 'text/html']],
    ['nothing at all', []]
  ])('does nothing for %s', async (_what, types) => {
    render(ImportSurface)
    const events = [
      drag('dragenter', document.body, { types }),
      drag('dragover', document.body, { types }),
      drag('drop', document.body, { types })
    ]
    for (const event of events) expect(event.defaultPrevented).toBe(false)
    expect(overlay()).toBeNull()
    expect(dialog()).toBeNull()
    expect(api.importDropped).not.toHaveBeenCalled()
  })

  it('does nothing for a drag that started inside this window, even one that lists files', async () => {
    render(ImportSurface)
    // What dragging a cover image across the Library looks like: the browser lists `Files`
    // for it, and the only thing that tells it from a real drop is that it began here.
    drag('dragstart', document.body, FILES)
    const enter = drag('dragenter', document.body, FILES)
    const over = drag('dragover', document.body, FILES)
    const drop = drag('drop', document.body, FILES)
    for (const event of [enter, over, drop]) expect(event.defaultPrevented).toBe(false)
    expect(overlay()).toBeNull()
    expect(api.importDropped).not.toHaveBeenCalled()
  })

  it('takes a real drop again once the drag that started inside has ended', () => {
    render(ImportSurface)
    drag('dragstart', document.body, FILES)
    drag('dragend', document.body, FILES)
    drag('drop', document.body, FILES)
    expect(api.importDropped).toHaveBeenCalledTimes(1)
  })
})

const chart = (
  outcome: ImportChartResult['outcome'],
  fields: Partial<ImportChartResult> = {}
): ImportChartResult => ({
  label: `A ${outcome} chart`,
  outcome,
  code:
    outcome === 'imported' ? 'imported' : outcome === 'skipped' ? 'already-present' : 'no-notes',
  message: `What happened to the ${outcome} one.`,
  path: null,
  problems: [],
  ...fields
})

const source = (fields: Partial<ImportSource> = {}): ImportSource => ({
  id: 1,
  name: 'pack.zip',
  shape: 'zip',
  status: 'done',
  phase: null,
  percent: null,
  message: null,
  charts: [],
  ...fields
})

function show(snapshot: ImportSnapshot): HTMLElement {
  // What main already holds when the surface mounts, which is what it seeds itself from.
  api.importList.mockResolvedValue(snapshot)
  const { container } = render(ImportSurface)
  imports.set(snapshot)
  openImport()
  return container
}

const lines = (root: Element, selector: string): string[] =>
  [...root.querySelectorAll(selector)].map((el) =>
    (el.textContent ?? '').replace(/\s+/g, ' ').trim()
  )

describe('the import dialog', () => {
  it('is a modal dialog named by its heading, which is what App leaves Escape to', async () => {
    show(EMPTY_IMPORT_SNAPSHOT)
    const el = await screen.findByRole('dialog', { name: 'Import charts' })
    expect(el.getAttribute('aria-modal')).toBe('true')
  })

  it('says what it takes and offers both pickers, with nothing imported yet', async () => {
    const root = show(EMPTY_IMPORT_SNAPSHOT)
    await screen.findByRole('dialog')
    expect(root.querySelector('.accepts')?.textContent).toBe(`${IMPORT_ACCEPTS}.`)
    await fireEvent.click(screen.getByRole('button', { name: 'Choose .zip or .sng files' }))
    expect(api.importPick).toHaveBeenLastCalledWith('files')
    await fireEvent.click(screen.getByRole('button', { name: 'Choose a folder' }))
    expect(api.importPick).toHaveBeenLastCalledWith('folder')
    expect(root.querySelector('.sources')).toBeNull()
  })

  it('says where each source has got to in words, never as the status it is stored as', async () => {
    const root = show({
      busy: true,
      sources: [
        source({ id: 1, name: 'a.zip', status: 'queued' }),
        source({ id: 2, name: 'b.zip', status: 'running', phase: 'unpacking', percent: 42 }),
        source({ id: 3, name: 'c', status: 'running', phase: 'reading', percent: null }),
        source({ id: 4, name: 'd', status: 'placing' }),
        source({
          id: 5,
          name: 'e.7z',
          status: 'refused',
          message: 'Encore cannot open .7z archives.'
        }),
        source({
          id: 6,
          name: 'f',
          status: 'canceled',
          message: 'Canceled. Nothing from it was imported.'
        }),
        source({ id: 7, name: 'g', status: 'done', charts: [chart('imported'), chart('skipped')] })
      ]
    })
    await screen.findByRole('dialog')
    expect(lines(root, '.source-status')).toEqual([
      'Waiting',
      'Unpacking 42%',
      'Reading',
      'Checked. Moving into your library',
      'Not imported',
      'Canceled',
      '1 imported, 1 already in your library'
    ])
    expect(lines(root, '.source-name')).toEqual(['a.zip', 'b.zip', 'c', 'd', 'e.7z', 'f', 'g'])
    expect(lines(root, '.source-message')).toEqual([
      'Encore cannot open .7z archives.',
      'Canceled. Nothing from it was imported.'
    ])
    for (const raw of ['queued', 'running', 'placing', 'refused', 'done']) {
      expect(lines(root, '.source-status')).not.toContain(raw)
    }
  })

  it('lists what needs reading first: refused, then skipped, then imported', async () => {
    const root = show({
      busy: false,
      sources: [
        source({
          charts: [
            chart('imported', { path: '/library/A - Imported', message: 'Imported.' }),
            chart('skipped', { path: '/library/A - Already Here' }),
            chart('refused'),
            chart('imported', {
              label: 'Silent',
              problems: ["This chart doesn't have an audio file."]
            })
          ]
        })
      ]
    })
    await screen.findByRole('dialog')
    expect(lines(root, '.outcome')).toEqual(['Refused', 'Skipped', 'Imported', 'Imported'])
    expect(lines(root, '.chart-message')[0]).toBe('What happened to the refused one.')
    // A plain import is the word beside the row and no sentence repeating it.
    expect(lines(root, '.chart-message')).not.toContain('Imported.')
    // Where the chart is, for the ones that are somewhere.
    expect(lines(root, '.chart-path')).toEqual([
      '/library/A - Already Here',
      '/library/A - Imported'
    ])
    expect(lines(root, '.chart-problems')).toEqual([
      "Found on the way in: This chart doesn't have an audio file."
    ])
  })

  it('counts a long run of imported charts and never leaves out one that was not', async () => {
    const root = show({
      busy: false,
      sources: [
        source({
          charts: [
            ...Array.from({ length: 45 }, () => chart('imported')),
            chart('refused'),
            chart('skipped')
          ]
        })
      ]
    })
    await screen.findByRole('dialog')
    const outcomes = lines(root, '.outcome')
    expect(outcomes.filter((o) => o === 'Refused')).toHaveLength(1)
    expect(outcomes.filter((o) => o === 'Skipped')).toHaveLength(1)
    expect(outcomes.filter((o) => o === 'Imported')).toHaveLength(30)
    expect(lines(root, '.more')).toEqual(['and 15 more imported.'])
    expect(lines(root, '.source-status')).toEqual([
      '45 imported, 1 already in your library, 1 refused'
    ])
  })

  it('sums the whole import up in one line', async () => {
    const root = show({
      busy: false,
      sources: [
        source({ id: 1, charts: [chart('imported'), chart('imported')] }),
        source({ id: 2, charts: [chart('skipped')] }),
        source({ id: 3, status: 'refused', message: 'No chart was found in it.' })
      ]
    })
    await screen.findByRole('dialog')
    expect(lines(root, '.summary')).toEqual([
      '2 IMPORTED, 1 ALREADY IN YOUR LIBRARY · 1 NOT IMPORTED'
    ])
  })

  it('offers to keep both versions only where a different version was skipped', async () => {
    show({
      busy: false,
      sources: [
        source({ id: 4, name: 'same', charts: [chart('skipped')] }),
        source({
          id: 9,
          name: 'newer',
          charts: [chart('skipped', { code: 'different-version' })]
        })
      ]
    })
    await screen.findByRole('dialog')
    const buttons = screen.getAllByRole('button', {
      name: 'Import the different versions as second copies'
    })
    expect(buttons).toHaveLength(1)
    await fireEvent.click(buttons[0])
    expect(api.importKeepBoth).toHaveBeenCalledWith(9)
  })

  it('offers Cancel while an import runs and Clear once it has finished', async () => {
    show({ busy: true, sources: [source({ status: 'running', phase: 'copying', percent: 10 })] })
    await screen.findByRole('dialog')
    expect(screen.queryByRole('button', { name: 'Clear list' })).toBeNull()
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel import' }))
    expect(api.importCancel).toHaveBeenCalledTimes(1)
    // Hiding the dialog is not cancelling: the button says which of the two it is.
    expect(screen.getByRole('button', { name: 'Hide' })).toBeTruthy()

    imports.set({ busy: false, sources: [source({ charts: [chart('imported')] })] })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel import' })).toBeNull())
    await fireEvent.click(screen.getByRole('button', { name: 'Clear list' }))
    expect(api.importClearFinished).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy()
  })

  it('closes on Escape, on the close button and on the backdrop, and cancels nothing', async () => {
    const root = show({ busy: true, sources: [source({ status: 'running', phase: 'copying' })] })
    const el = await screen.findByRole('dialog')
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    el.dispatchEvent(escape)
    // Claimed, so App's own Escape handling does not also act on the view underneath.
    expect(escape.defaultPrevented).toBe(true)
    await waitFor(() => expect(dialog()).toBeNull())

    openImport()
    await screen.findByRole('dialog')
    await fireEvent.click(screen.getByRole('button', { name: 'Close import' }))
    await waitFor(() => expect(dialog()).toBeNull())

    openImport()
    await screen.findByRole('dialog')
    await fireEvent.click(root.querySelector('.backdrop')!)
    await waitFor(() => expect(dialog()).toBeNull())
    expect(api.importCancel).not.toHaveBeenCalled()
  })

  it('comes back by itself when an import finishes while it was closed', async () => {
    render(ImportSurface)
    push({ busy: true, sources: [source({ status: 'running', phase: 'copying' })] })
    expect(dialog()).toBeNull()
    push({ busy: false, sources: [source({ charts: [chart('imported')] })] })
    await waitFor(() => expect(dialog()).not.toBeNull())
  })

  it('shows the drop overlay over an open dialog', async () => {
    show(EMPTY_IMPORT_SNAPSHOT)
    await screen.findByRole('dialog')
    drag('dragenter', document.body, FILES)
    await waitFor(() => expect(overlay()).not.toBeNull())
    expect(dialog()).not.toBeNull()
  })
})
