import { fireEvent, render, screen } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  DuplicateCopy,
  DuplicateReport,
  IdenticalGroup,
  VersionGroup,
  AlternateGroup
} from '../../../../shared/duplicates'
import {
  EIGHT_TAG_CHARTER,
  EIGHT_TAG_CHARTER_TEXT,
  TAGGED_CHARTER,
  TAGGED_CHARTER_TEXT
} from '../../../../../test/helpers/marked-up-names'
import { duplicates, duplicatesError, loadDuplicates } from '../stores/duplicates'
import Duplicates from './Duplicates.svelte'

/**
 * What these can and cannot show.
 *
 * jsdom applies no stylesheet and computes no layout, so nothing here says how the page looks.
 * What is pinned is what each copy says about itself, what a removal says it costs before it
 * happens, and exactly which paths are sent to be removed.
 */

const copy = (path: string, fields: Partial<DuplicateCopy> = {}): DuplicateCopy => ({
  path,
  chartType: path.endsWith('.sng') ? 'sng' : 'folder',
  name: 'YYZ',
  artist: 'Rush',
  charter: 'Ann',
  album: null,
  songLength: 300_000,
  modifiedTime: 1,
  noteTotal: null,
  cloneHeroChecksum: 'a'.repeat(32),
  hasAlbumArt: false,
  hasVideo: false,
  hasBackground: false,
  hasLyrics: false,
  sizeBytes: null,
  ...fields
})

const report = (fields: Partial<DuplicateReport> = {}): DuplicateReport => ({
  identical: [],
  versions: [],
  alternates: [],
  totalCharts: 200,
  unidentifiedCharts: 0,
  ...fields
})

const identical = (): IdenticalGroup => ({
  checksum: 'a'.repeat(32),
  copies: [copy('/library/Rush - YYZ'), copy('/library/Rush - YYZ (1)')]
})

const versions = (): VersionGroup => ({
  artist: 'Rush',
  name: 'YYZ',
  charter: 'Ann',
  copies: [
    copy('/library/Rush - YYZ'),
    copy('/library/Rush - YYZ v2', { cloneHeroChecksum: 'b'.repeat(32) })
  ],
  versionCount: 2,
  unknownCount: 0
})

const alternates = (): AlternateGroup => ({
  artist: 'Rush',
  name: 'YYZ',
  charters: [
    { charter: 'Ann', copies: [copy('/library/Rush - YYZ (Ann)')] },
    { charter: 'Bo', copies: [copy('/library/Rush - YYZ (Bo).sng', { charter: 'Bo' })] }
  ]
})

interface Stubs {
  reveal: ReturnType<typeof vi.fn>
  remove: ReturnType<typeof vi.fn>
}

function stub(result: DuplicateReport, extra: Record<string, unknown> = {}): Stubs {
  const reveal = vi.fn(() => Promise.resolve())
  // Never the real channel, which would hand a path to shell.trashItem. What is pinned here is
  // what the view asks for and what it does with each answer; the trashing itself is covered in
  // main/catalog/remove-chart.test.ts.
  const remove = vi.fn((path: string) => Promise.resolve({ path, outcome: 'trashed' as const }))
  vi.stubGlobal('encore', {
    catalogDuplicates: (): Promise<DuplicateReport> => Promise.resolve(result),
    chartReveal: reveal,
    chartRemove: remove,
    saveTextFile: (): Promise<string | null> => Promise.resolve(null),
    ...extra
  })
  return { reveal, remove }
}

/**
 * Load the report through the store, then render the page it feeds.
 *
 * The page reads a launch-wide store rather than fetching on mount, so a test drives the load
 * itself. That is also what it buys: everything below is settled before the first assertion, with
 * no `findBy` waiting on a fetch that has already happened.
 */
async function open(result: DuplicateReport): Promise<Stubs> {
  const stubs = stub(result)
  await loadDuplicates()
  render(Duplicates)
  return stubs
}

/** The same, for the tests that need a stub of their own. */
async function show(): Promise<void> {
  await loadDuplicates()
  render(Duplicates)
}

/** Open the confirmation for one copy. Nothing is removed until the second press. */
async function confirmFor(path: string): Promise<void> {
  await fireEvent.click(screen.getByRole('button', { name: `Remove this copy: ${path}` }))
}

afterEach(() => {
  vi.unstubAllGlobals()
  // Module state: a report left behind would be the next test's starting point.
  duplicates.set(null)
  duplicatesError.set(null)
})

describe('Duplicates: a library with none', () => {
  it('says so in one line and offers nothing to open', async () => {
    stub(report())
    await show()

    expect(screen.getByText('Nothing in your library is installed twice.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Export this list as CSV' })).toBeNull()
  })

  it('reports a failed read rather than an empty library', async () => {
    // The two are different answers and must not look alike: "no duplicates" off a query that
    // never ran is the one wrong thing this view could say.
    vi.stubGlobal('encore', {
      catalogDuplicates: (): Promise<DuplicateReport> => Promise.reject(new Error('no ipc'))
    })
    await show()

    expect(screen.getByText('Could not be read: no ipc')).toBeTruthy()
    expect(screen.queryByText(/Nothing in your library/)).toBeNull()
  })
})

describe('Duplicates: the same chart installed twice', () => {
  it('counts the spare copies in the summary and lists every copy', async () => {
    await open(report({ identical: [identical()] }))

    expect(screen.getByText(/2 charts are the same chart file \(1 copy is spare\)/)).toBeTruthy()
    expect(screen.getByText('The same chart, installed twice')).toBeTruthy()
    // By the name on disk, which is what tells them apart, with the whole path on hover.
    expect(screen.getByText('Rush - YYZ (1)').getAttribute('title')).toBe('/library/Rush - YYZ (1)')
    expect(screen.getAllByRole('button', { name: /^Remove this copy/ })).toHaveLength(2)
  })

  it('opens one copy in the file manager without touching the other', async () => {
    const { reveal } = await open(report({ identical: [identical()] }))

    await fireEvent.click(
      screen.getByRole('button', { name: 'Show in folder: /library/Rush - YYZ (1)' })
    )
    expect(reveal).toHaveBeenCalledTimes(1)
    expect(reveal).toHaveBeenCalledWith('/library/Rush - YYZ (1)')
  })

  it('shows a refused reveal against the path that was refused', async () => {
    stub(report({ identical: [identical()] }), {
      chartReveal: vi.fn(() => Promise.reject(new Error('Refusing to open a path outside')))
    })
    await show()

    await fireEvent.click(
      screen.getByRole('button', { name: 'Show in folder: /library/Rush - YYZ' })
    )
    expect(await screen.findByText(/Refusing to open a path outside/)).toBeTruthy()
  })
})

describe('Duplicates: removing one copy of an identical pair', () => {
  /**
   * The decision this view exists to inform, and the one it must not make.
   *
   * Two copies with one checksum are the same notes and can still differ in everything around
   * them, so the test that matters most is not that the button works: it is that the difference
   * is on screen before the button is pressed, and that Encore never points at one of the two.
   */
  const mixed = (): IdenticalGroup => ({
    checksum: 'a'.repeat(32),
    copies: [
      copy('/library/Rush - YYZ', {
        hasAlbumArt: true,
        hasVideo: true,
        sizeBytes: 42_000_000,
        noteTotal: 2140
      }),
      copy('/library/Rush - YYZ (1)', { hasAlbumArt: true, sizeBytes: 3_000_000 })
    ]
  })

  it('shows what each copy holds, its notes and its size, before anything is pressed', async () => {
    await open(report({ identical: [mixed()] }))

    expect(screen.getByText(/Has album art and video/)).toBeTruthy()
    expect(screen.getByText('Only copy with video')).toBeTruthy()
    expect(screen.getByText(/^2,140 notes · 40 MB · modified /)).toBeTruthy()
    expect(screen.getByText(/^2\.9 MB · modified /)).toBeTruthy()
  })

  it('says so plainly when a copy holds none of the four', async () => {
    // An absent line and a line saying "nothing" look the same to a reader only if the absent
    // one is allowed, so it is not.
    await open(report({ identical: [identical()] }))

    expect(screen.getAllByText('No art, video, background or lyrics')).toHaveLength(2)
  })

  it('preselects nothing and recommends nothing', async () => {
    await open(report({ identical: [mixed()] }))

    // Both copies are equally offered, in the order they arrived, and no wording nominates one.
    expect(
      screen.getByRole('button', { name: 'Remove this copy: /library/Rush - YYZ' })
    ).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'Remove this copy: /library/Rush - YYZ (1)' })
    ).toBeTruthy()
    const panel = screen.getByText('The same chart, installed twice').closest('.tier')
    const text = panel?.textContent?.toLowerCase() ?? ''
    for (const word of ['recommend', 'we suggest', 'keep this one', 'safe to remove']) {
      expect(text).not.toContain(word)
    }
  })

  it('asks first, naming the chart, the path, the Trash and the play history', async () => {
    const { remove } = await open(report({ identical: [mixed()] }))

    await confirmFor('/library/Rush - YYZ (1)')

    expect(remove).not.toHaveBeenCalled()
    expect(screen.getByText(/Remove this copy of Rush - YYZ\?/)).toBeTruthy()
    // The panel says it for itself, rather than relying on the paragraph at the top of the
    // report that the user may have scrolled past.
    const panel = screen.getByText(/Remove this copy of Rush - YYZ\?/)
    expect(panel.textContent).toContain('goes to your system Trash')
    expect(panel.textContent).toContain('Your play history is kept')
    expect(screen.getByText('/library/Rush - YYZ (1)')).toBeTruthy()
  })

  it('warns in the confirmation when this copy is the only one holding something', async () => {
    await open(report({ identical: [mixed()] }))

    await confirmFor('/library/Rush - YYZ')

    expect(
      screen.getByText(/It is the only copy here with video, and that goes with it/)
    ).toBeTruthy()
  })

  it('says the opposite when nothing would be lost', async () => {
    await open(report({ identical: [mixed()] }))

    await confirmFor('/library/Rush - YYZ (1)')

    expect(screen.getByText(/Everything this copy holds is in another copy as well/)).toBeTruthy()
  })

  it('removes only the copy that was confirmed, and drops the group with it', async () => {
    const { remove } = await open(report({ identical: [mixed()] }))

    await confirmFor('/library/Rush - YYZ (1)')
    await fireEvent.click(screen.getByRole('button', { name: 'Move to Trash' }))

    expect(remove).toHaveBeenCalledTimes(1)
    expect(remove).toHaveBeenCalledWith('/library/Rush - YYZ (1)')
    expect(await screen.findByText('Moved Rush - YYZ to the Trash.')).toBeTruthy()
    // One copy left is not a duplicate of anything, so the set goes rather than sitting there
    // with a Remove button over the last copy of a chart.
    expect(screen.queryByRole('button', { name: /^Remove this copy/ })).toBeNull()
  })

  it('changes nothing on the way out of the confirmation', async () => {
    const { remove } = await open(report({ identical: [mixed()] }))

    await confirmFor('/library/Rush - YYZ (1)')
    await fireEvent.click(screen.getByRole('button', { name: 'Keep it' }))

    expect(remove).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Move to Trash' })).toBeNull()
    expect(screen.getByText('Rush - YYZ (1)')).toBeTruthy()
  })

  it('keeps the copy on screen and says it is still there when trashing fails', async () => {
    // The failure the whole design turns on. Nothing was deleted, so the row must not vanish and
    // the user must not be left thinking it did.
    stub(report({ identical: [mixed()] }), {
      chartRemove: vi.fn(() => Promise.reject(new Error('Failed to move item to trash')))
    })
    await show()

    await confirmFor('/library/Rush - YYZ (1)')
    await fireEvent.click(screen.getByRole('button', { name: 'Move to Trash' }))

    expect(await screen.findByText(/Failed to move item to trash/)).toBeTruthy()
    expect(screen.getByText(/still on disk and still in your library/)).toBeTruthy()
    expect(screen.getByText('Rush - YYZ (1)')).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'Remove this copy: /library/Rush - YYZ (1)' })
    ).toBeTruthy()
  })

  it('reports a chart that had already left the disk as the non-event it is', async () => {
    stub(report({ identical: [mixed()] }), {
      chartRemove: vi.fn((path: string) =>
        Promise.resolve({ path, outcome: 'already-gone' as const })
      )
    })
    await show()

    await confirmFor('/library/Rush - YYZ (1)')
    await fireEvent.click(screen.getByRole('button', { name: 'Move to Trash' }))

    expect(
      await screen.findByText(
        'Rush - YYZ was no longer on disk, so only its catalog entry was removed.'
      )
    ).toBeTruthy()
    expect(screen.queryByText(/Could not move this copy/)).toBeNull()
  })

  it('leaves a size and a note count out when they are not known, rather than saying zero', async () => {
    await open(
      report({
        identical: [
          {
            checksum: 'a'.repeat(32),
            copies: [copy('/library/Rush - YYZ'), copy('/library/Rush - YYZ (1)')]
          }
        ]
      })
    )

    expect(screen.getAllByText(/^modified /)).toHaveLength(2)
    expect(screen.queryByText(/0 B|0 notes/)).toBeNull()
  })
})

describe('Duplicates: removing every spare copy at once', () => {
  const pair = (
    name: string,
    first: Partial<DuplicateCopy>,
    second: Partial<DuplicateCopy>
  ): IdenticalGroup => ({
    checksum: name.padStart(32, '0'),
    copies: [copy(`/library/${name}`, first), copy(`/library/${name} (1)`, second)]
  })
  /** One set where the second copy is the richer, one plain, and one where each has its own. */
  const three = (): DuplicateReport =>
    report({
      identical: [
        pair('a', {}, { hasVideo: true }),
        pair('b', {}, {}),
        pair('c', { hasLyrics: true }, { hasVideo: true })
      ]
    })

  it('names what stays and what goes, and removes nothing until confirmed', async () => {
    const { remove } = await open(three())

    await fireEvent.click(screen.getByRole('button', { name: 'Remove 2 spare copies' }))
    expect(screen.getByText('Keeps /library/a (1)')).toBeTruthy()
    expect(screen.getByText('Removes /library/a')).toBeTruthy()
    expect(screen.getByText('Keeps /library/b')).toBeTruthy()
    expect(screen.getByText('Removes /library/b (1)')).toBeTruthy()
    // Whichever of these went, something would go with it. That is not for a batch.
    expect(screen.queryByText(/(Keeps|Removes) \/library\/c/)).toBeNull()

    await fireEvent.click(screen.getByRole('button', { name: 'Keep them' }))
    expect(remove).not.toHaveBeenCalled()
  })

  it('sends exactly the copies it named, and leaves the undecided set on the page', async () => {
    const { remove } = await open(three())
    await fireEvent.click(screen.getByRole('button', { name: 'Remove 2 spare copies' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Move 2 to Trash' }))

    expect(await screen.findByText('Moved 2 spare copies to the Trash.')).toBeTruthy()
    expect(remove.mock.calls).toEqual([['/library/a'], ['/library/b (1)']])
    expect(screen.queryByRole('button', { name: /spare/ })).toBeNull()
    expect(screen.getAllByRole('button', { name: /^Remove this copy: \/library\/c/ })).toHaveLength(
      2
    )
  })

  it('carries on past a copy that will not go, and says it is still there', async () => {
    const remove = vi.fn((path: string) =>
      path === '/library/a'
        ? Promise.reject(new Error('no trash here'))
        : Promise.resolve({ path, outcome: 'trashed' as const })
    )
    stub(three(), { chartRemove: remove })
    await show()
    await fireEvent.click(screen.getByRole('button', { name: 'Remove 2 spare copies' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Move 2 to Trash' }))

    expect(
      await screen.findByText('Moved 1 spare copy to the Trash. 1 still in your library.')
    ).toBeTruthy()
    expect(screen.getByText(/no trash here/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Remove this copy: /library/a' })).toBeTruthy()
  })

  it('stops after the copy in hand', async () => {
    let finish: () => void = () => {}
    const remove = vi.fn(
      (path: string) =>
        new Promise((resolve) => (finish = () => resolve({ path, outcome: 'trashed' })))
    )
    stub(three(), { chartRemove: remove })
    await show()
    await fireEvent.click(screen.getByRole('button', { name: 'Remove 2 spare copies' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Move 2 to Trash' }))
    expect(screen.getByText('Removing 1 of 2 spare copies…')).toBeTruthy()

    await fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    finish()
    expect(await screen.findByText(/^Moved 1 spare copy to the Trash\./)).toBeTruthy()
    expect(remove).toHaveBeenCalledTimes(1)
  })

  it('is not offered when every set has something to lose', async () => {
    await open(report({ identical: [pair('c', { hasLyrics: true }, { hasVideo: true })] }))
    expect(screen.queryByRole('button', { name: /spare/ })).toBeNull()
  })

  it('is never offered for two versions or two charters', async () => {
    await open(report({ versions: [versions()], alternates: [alternates()] }))
    expect(screen.queryByRole('button', { name: /spare/ })).toBeNull()
  })
})

describe('Duplicates: two versions of one chart', () => {
  it('names the charter and offers either version, without calling one spare', async () => {
    await open(report({ versions: [versions()] }))

    expect(screen.getByText('Two versions of one chart')).toBeTruthy()
    expect(screen.getByText('charted by Ann')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /^Remove this copy/ })).toHaveLength(2)
    expect(screen.queryByText(/spare/)).toBeNull()
  })

  it('says before removing one that scores belong to the version they were set on', async () => {
    const { remove } = await open(report({ versions: [versions()] }))
    await confirmFor('/library/Rush - YYZ')

    expect(screen.getByText(/A score is recorded against the version it was set on/)).toBeTruthy()
    expect(remove).not.toHaveBeenCalled()
    await fireEvent.click(screen.getByRole('button', { name: 'Move to Trash' }))
    expect(remove.mock.calls).toEqual([['/library/Rush - YYZ']])
  })

  it('says when a copy could not be compared rather than counting it as a version', async () => {
    await open(report({ versions: [{ ...versions(), versionCount: 1, unknownCount: 1 }] }))

    expect(screen.getByText('1 not compared')).toBeTruthy()
  })
})

describe('Duplicates: the same song by different charters', () => {
  /**
   * The one outcome worse than not shipping this tier is shipping it as a fault. A user who keeps
   * four charts of a song on purpose must not be told their library has four problems.
   */
  it('is closed until asked for, and introduced as nothing to fix', async () => {
    await open(report({ identical: [identical()], alternates: [alternates()] }))

    const tier = document.querySelector<HTMLDetailsElement>('[data-tier="alternates"]')!
    expect(tier.tagName).toBe('DETAILS')
    expect(tier.open).toBe(false)
    const heading = tier.querySelector('summary')!.textContent!.toLowerCase()
    expect(heading).toContain('both fine to keep')
    for (const word of ['spare', 'waste', 'extra', 'delete', 'remove', 'duplicate']) {
      expect(heading).not.toContain(word)
    }
    // The two that are worth working through are open on the page.
    expect(document.querySelector('[data-tier="identical"]')!.tagName).toBe('DIV')
  })

  it('names each copy by its charter, and says a removal takes a different chart', async () => {
    await open(report({ alternates: [alternates()] }))

    expect(screen.getByText('By Ann')).toBeTruthy()
    expect(screen.getByText('By Bo')).toBeTruthy()
    await confirmFor('/library/Rush - YYZ (Bo).sng')
    expect(screen.getByText(/the other one is a different chart/)).toBeTruthy()
  })
})

describe('Duplicates: a report too long to draw whole', () => {
  it('draws the first 25 sets and folds the rest behind a button that names the total', async () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      checksum: String(i).padStart(32, '0'),
      copies: [copy(`/library/song-${i}`), copy(`/library/song-${i} (1)`)]
    }))
    await open(report({ identical: many }))

    expect(document.querySelectorAll('.group')).toHaveLength(25)
    await fireEvent.click(screen.getByRole('button', { name: 'Show all 40' }))
    expect(document.querySelectorAll('.group')).toHaveLength(40)
    // Reversible: the cap is a rendering budget, not a filter the user asked for, so going back
    // to it has to be possible without reloading the view.
    await fireEvent.click(screen.getByRole('button', { name: 'Show first 25' }))
    expect(document.querySelectorAll('.group')).toHaveLength(25)
  })
})

describe('Duplicates: charts the comparison cannot see', () => {
  it('says how many charts have no chart ID yet, above everything else', async () => {
    stub(report({ unidentifiedCharts: 12, totalCharts: 200 }))
    await show()

    expect(screen.getByText(/12 of your 200 charts carry no chart ID yet/)).toBeTruthy()
  })

  it('says nothing about it when every chart has one', async () => {
    stub(report({ identical: [identical()] }))
    await show()

    expect(screen.getByText('The same chart, installed twice')).toBeTruthy()
    expect(screen.queryByText(/carry no chart ID yet/)).toBeNull()
  })
})

describe('Duplicates: export', () => {
  it('writes one row per copy, tier first, for every tier', async () => {
    let written = ''
    stub(report({ identical: [identical()], versions: [versions()], alternates: [alternates()] }), {
      saveTextFile: (req: { content: string }): Promise<string | null> => {
        written = req.content
        return Promise.resolve('/tmp/encore-duplicates.csv')
      }
    })
    await show()
    await fireEvent.click(screen.getByRole('button', { name: 'Export this list as CSV' }))

    await screen.findByText(/^Saved /)
    const lines = written.trim().split('\r\n')
    expect(lines[0]).toBe('tier,group,artist,title,charter,chartType,path,cloneHeroChecksum')
    // Two identical copies, two versions, two alternates, plus the header.
    expect(lines).toHaveLength(7)
    expect(lines.filter((l) => l.startsWith('identical,'))).toHaveLength(2)
    expect(lines.filter((l) => l.startsWith('versions,'))).toHaveLength(2)
    expect(lines.filter((l) => l.startsWith('alternates,'))).toHaveLength(2)
  })
})

/**
 * The one place in this view where the two halves part company: a name is read as text on
 * screen, and goes out of the CSV exactly as the chart wrote it.
 */
describe('Duplicates names written in Clone Hero markup', () => {
  const markedVersions = (): VersionGroup => ({
    ...versions(),
    name: '<b>YYZ</b>',
    charter: EIGHT_TAG_CHARTER,
    copies: [copy('/library/tagged', { name: '<b>YYZ</b>', charter: EIGHT_TAG_CHARTER })]
  })

  it('names a group, and the charter under it, as text', async () => {
    await open(report({ versions: [markedVersions()] }))
    expect(screen.getByText('Rush - YYZ')).toBeTruthy()
    expect(screen.getByText(`charted by ${EIGHT_TAG_CHARTER_TEXT}`)).toBeTruthy()
  })

  it('names an identical group from the copy it holds, as text', async () => {
    await open(
      report({
        identical: [
          {
            checksum: 'a'.repeat(32),
            copies: [
              copy('/library/one', { name: TAGGED_CHARTER }),
              copy('/library/two', { name: TAGGED_CHARTER })
            ]
          }
        ]
      })
    )
    expect(screen.getByText(`Rush - ${TAGGED_CHARTER_TEXT}`)).toBeTruthy()
  })

  it('exports the name the chart actually carries, markup and all', async () => {
    // Deliberately not stripped. This file sits next to each copy's path and Clone Hero
    // checksum so it can be joined against a library, and a name Encore had rewritten on the
    // way out would match neither the song.ini it came from nor the catalog. The stripper is
    // lossy, so nothing downstream could put the original back.
    let written = ''
    stub(report({ versions: [markedVersions()] }), {
      saveTextFile: (req: { content: string }): Promise<string | null> => {
        written = req.content
        return Promise.resolve('/tmp/encore-duplicates.csv')
      }
    })
    await show()
    await fireEvent.click(screen.getByRole('button', { name: 'Export this list as CSV' }))

    await screen.findByText(/^Saved /)
    expect(written).toContain(EIGHT_TAG_CHARTER)
    expect(written).not.toContain(`,${EIGHT_TAG_CHARTER_TEXT},`)
  })
})

describe('Duplicates: mounted inside Health', () => {
  /** Health heads the section itself, so the page title and the summary line are left out. */
  async function embed(result: DuplicateReport): Promise<Stubs> {
    const stubs = stub(result)
    await loadDuplicates()
    render(Duplicates, { embedded: true })
    return stubs
  }

  it('draws no page title and no summary of its own', async () => {
    await embed(report({ identical: [identical()] }))

    expect(screen.queryByRole('heading', { level: 1 })).toBeNull()
    expect(screen.queryByText(/2 charts are the same chart file/)).toBeNull()
  })

  it('keeps the whole report and every rule about removing from it', async () => {
    const { remove } = await embed(report({ identical: [identical()], versions: [versions()] }))

    expect(screen.getByText('The same chart, installed twice')).toBeTruthy()
    expect(screen.getByText('Rush - YYZ (1)')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Export this list as CSV' })).toBeTruthy()
    // Still two presses, and nothing leaves on the first.
    await confirmFor('/library/Rush - YYZ (1)')
    expect(remove).not.toHaveBeenCalled()
  })

  it('still says the report could not be read', async () => {
    stub(report(), { catalogDuplicates: () => Promise.reject(new Error('locked')) })
    await loadDuplicates()
    render(Duplicates, { embedded: true })

    expect(screen.getByText('Could not be read: locked')).toBeTruthy()
  })
})
