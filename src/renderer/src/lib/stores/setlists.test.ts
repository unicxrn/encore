import { get, writable } from 'svelte/store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Setlist } from '../../../../shared/setlists'
import {
  addSetlistEntries,
  createSetlist,
  moveSetlistEntry,
  setlistCount,
  setlists,
  setlistsWith,
  setSetlistEntry
} from './setlists'

const EVERLONG = { name: 'Everlong', artist: 'Foo Fighters', charter: 'Neversoft' }

/** Entries as MAIN stores them: normalised already, which is what the store is handed. */
const list = (
  id: string,
  entries: { name: string; artist?: string; charter?: string }[] = []
): Setlist => ({
  id,
  name: id,
  createdAt: '2026-09-16T00:00:00.000Z',
  entries: entries.map((e) => ({
    name: e.name,
    artist: e.artist ?? '',
    charter: e.charter ?? '',
    addedAt: '2026-09-16T00:00:00.000Z'
  }))
})

beforeEach(() => setlists.set([]))
afterEach(() => vi.unstubAllGlobals())

describe('the setlists store', () => {
  it('counts setlists rather than the charts in them', () => {
    setlists.set([list('a', [{ name: 'A' }, { name: 'B' }]), list('b')])
    expect(get(setlistCount)).toBe(2)
  })
  it('counts nothing before anything is read, which is what the sidebar draws no figure for', () => {
    expect(get(setlistCount)).toBe(0)
  })
  it('names every setlist holding a chart, by what the chart calls itself', () => {
    setlists.set([list('a', [{ ...EVERLONG }]), list('b')])
    expect([...setlistsWith(get(setlists), EVERLONG)]).toEqual(['a'])
  })
  it('reads a chart whose charter carries markup by the text on screen', () => {
    setlists.set([list('a', [{ ...EVERLONG, charter: 'SirMonkfish' }])])
    const marked = { ...EVERLONG, charter: '<color=#8200f3>SirMonkfish</color>' }
    expect(setlistsWith(get(setlists), marked).size).toBe(1)
  })
  it('reads a chart that credits nobody, where the fields arrive as null', () => {
    setlists.set([list('a', [{ name: 'Untitled' }])])
    const nameless = { name: 'Untitled', artist: null, charter: null }
    expect(setlistsWith(get(setlists), nameless).size).toBe(1)
  })
  it('takes the list main answers with rather than applying its own guess', async () => {
    const setlistsCreate = vi.fn().mockResolvedValue([list('a')])
    vi.stubGlobal('window', { encore: { setlistsCreate } })
    await createSetlist('Friday night')
    expect(get(setlists)).toEqual([list('a')])
    expect(setlistsCreate).toHaveBeenCalledWith({ name: 'Friday night' })
  })
  it('hands main the three fields raw, so main decides what gets stored', async () => {
    const setlistsSetEntry = vi.fn().mockResolvedValue([])
    vi.stubGlobal('window', { encore: { setlistsSetEntry } })
    await setSetlistEntry('a', { name: 'Everlong', artist: null }, true)
    expect(setlistsSetEntry).toHaveBeenCalledWith({
      id: 'a',
      name: 'Everlong',
      artist: null,
      charter: null,
      member: true
    })
  })
  it('asks for a move of one place, in the direction it was given', async () => {
    const setlistsMoveEntry = vi.fn().mockResolvedValue([])
    vi.stubGlobal('window', { encore: { setlistsMoveEntry } })
    await moveSetlistEntry('a', { name: 'Everlong', artist: '', charter: '' }, -1)
    expect(setlistsMoveEntry).toHaveBeenCalledWith({
      id: 'a',
      name: 'Everlong',
      artist: '',
      charter: '',
      delta: -1
    })
  })
  it('leaves the list alone when a write fails, rather than half-applying it', async () => {
    setlists.set([list('a')])
    vi.stubGlobal('window', {
      encore: { setlistsSetEntry: vi.fn().mockRejectedValue(new Error('The catalog is closed')) }
    })
    await expect(setSetlistEntry('a', EVERLONG, true)).rejects.toThrow('The catalog is closed')
    expect(get(setlists)).toEqual([list('a')])
  })
})

/**
 * An answer that is not a list of setlists.
 *
 * `setlistCount` reads `.length` off whatever this store holds, and the sidebar holds that
 * subscription for the life of the launch, so the read runs inside a store notification.
 * svelte/store's notification queue is module-global, so an exception escaping one leaves it
 * non-empty and every `set` in the renderer afterwards notifies nobody: the app keeps running and
 * stops redrawing. The canary at the end is the whole point.
 */
describe('a setlists call answered with something that is not a list', () => {
  const badAnswers: [string, unknown][] = [
    ['nothing at all', undefined],
    ['null', null],
    ['an object', { 0: 'x' }]
  ]
  for (const [what, answer] of badAnswers) {
    it(`refuses ${what} and leaves the list alone`, async () => {
      setlists.set([list('a'), list('b')])
      // The sidebar holds this for the life of the launch, which is what makes the count run
      // inside the notification rather than on the next read.
      const stop = setlistCount.subscribe(() => {})
      vi.stubGlobal('window', { encore: { setlistsCreate: () => Promise.resolve(answer) } })

      await expect(createSetlist('c')).rejects.toThrow('invalid answer')
      expect(get(setlistCount)).toBe(2)
      stop()

      // One throw inside a notification stops every store in the renderer, this one included.
      const canary = writable(0)
      let heard = 0
      const stopCanary = canary.subscribe((v) => (heard = v))
      canary.set(7)
      stopCanary()
      expect(heard).toBe(7)
    })
  }
})

/**
 * A stand-in for main's `setlists:set-entry`: a new chart goes at the end and one the setlist
 * already holds is ignored, which is what `INSERT OR IGNORE` does there.
 */
type Ask = {
  id: string
  name: string | null
  artist: string | null
  charter: string | null
  member: boolean
}

function mainHolding(start: Setlist[]): (ask: Ask) => Promise<Setlist[]> {
  let lists = start
  return async (ask) => {
    lists = lists.map((l) =>
      l.id !== ask.id || l.entries.some((e) => e.name === ask.name)
        ? l
        : {
            ...l,
            entries: [
              ...l.entries,
              {
                name: ask.name ?? '',
                artist: ask.artist ?? '',
                charter: ask.charter ?? '',
                addedAt: '2026-09-16T00:00:00.000Z'
              }
            ]
          }
    )
    return lists
  }
}

describe('adding several charts to a setlist at once', () => {
  const songs = (n: number): { name: string; artist: string; charter: string }[] =>
    Array.from({ length: n }, (_, i) => ({ name: `Song ${i}`, artist: 'A', charter: 'C' }))

  // Main puts a new entry at the end, so the order of the calls is the order on the list.
  // Mutation: sending the calls at once with Promise.all, or walking the list backwards, fails
  // the first two expectations.
  it('asks main for each chart in the order given, one at a time', async () => {
    setlists.set([list('a')])
    const main = mainHolding([list('a')])
    let inFlight = 0
    let most = 0
    const setlistsSetEntry = vi.fn(async (ask: Ask) => {
      inFlight++
      most = Math.max(most, inFlight)
      await Promise.resolve()
      inFlight--
      return main(ask)
    })
    vi.stubGlobal('window', { encore: { setlistsSetEntry } })

    const result = await addSetlistEntries('a', songs(5))

    expect(setlistsSetEntry.mock.calls.map(([ask]) => ask.name)).toEqual(
      songs(5).map((s) => s.name)
    )
    expect(most).toBe(1)
    expect(
      setlistsSetEntry.mock.calls.every(([ask]) => ask.id === 'a' && ask.member === true)
    ).toBe(true)
    expect(get(setlists)[0].entries.map((e) => e.name)).toEqual(songs(5).map((s) => s.name))
    expect(result).toEqual({ added: 5, error: null })
  })

  it('sets the list once, from the last answer, however many charts went in', async () => {
    setlists.set([list('a')])
    const main = mainHolding([list('a')])
    vi.stubGlobal('window', { encore: { setlistsSetEntry: main } })
    let heard = 0
    const stop = setlists.subscribe(() => heard++)
    heard = 0

    await addSetlistEntries('a', songs(40))

    stop()
    expect(heard).toBe(1)
    expect(get(setlists)[0].entries).toHaveLength(40)
  })

  // Main ignores a chart the setlist already holds, and a count of calls would call that an
  // addition.
  it('counts what the setlist gained, not what was asked for', async () => {
    const start = [list('a', [{ name: 'Song 1' }, { name: 'Song 3' }])]
    setlists.set(start)
    const main = mainHolding(start)
    vi.stubGlobal('window', { encore: { setlistsSetEntry: main } })
    expect(await addSetlistEntries('a', songs(5))).toEqual({ added: 3, error: null })
  })

  it('keeps what went in before a write was refused, and says what main said', async () => {
    setlists.set([list('a')])
    const main = mainHolding([list('a')])
    const setlistsSetEntry = vi.fn((ask: Ask) =>
      ask.name === 'Song 3' ? Promise.reject(new Error('The catalog is closed')) : main(ask)
    )
    vi.stubGlobal('window', { encore: { setlistsSetEntry } })

    const result = await addSetlistEntries('a', songs(6))

    expect(result).toEqual({ added: 3, error: 'The catalog is closed' })
    expect(setlistsSetEntry).toHaveBeenCalledTimes(4)
    expect(get(setlists)[0].entries.map((e) => e.name)).toEqual(['Song 0', 'Song 1', 'Song 2'])
  })

  it('leaves the list alone when the first write is refused', async () => {
    setlists.set([list('a', [{ name: 'Kept' }])])
    vi.stubGlobal('window', {
      encore: { setlistsSetEntry: vi.fn().mockRejectedValue(new Error('No such setlist')) }
    })
    expect(await addSetlistEntries('a', songs(3))).toEqual({ added: 0, error: 'No such setlist' })
    expect(get(setlists)).toEqual([list('a', [{ name: 'Kept' }])])
  })

  it('refuses an answer that is not a list, keeping the last one that was', async () => {
    setlists.set([list('a')])
    const main = mainHolding([list('a')])
    const setlistsSetEntry = vi.fn((ask: Ask) =>
      ask.name === 'Song 2' ? Promise.resolve(undefined) : main(ask)
    )
    vi.stubGlobal('window', { encore: { setlistsSetEntry } })
    const result = await addSetlistEntries('a', songs(4))
    expect(result).toEqual({ added: 2, error: 'Setlists: invalid answer' })
    expect(get(setlists)[0].entries).toHaveLength(2)
  })

  it('stops when told to, and says how far it got as it goes', async () => {
    setlists.set([list('a')])
    const main = mainHolding([list('a')])
    vi.stubGlobal('window', { encore: { setlistsSetEntry: main } })
    const seen: [number, number][] = []
    const result = await addSetlistEntries('a', songs(10), {
      onProgress: (done, total) => seen.push([done, total]),
      stopped: () => seen.length >= 4
    })
    expect(result).toEqual({ added: 4, error: null })
    expect(seen).toEqual([
      [1, 10],
      [2, 10],
      [3, 10],
      [4, 10]
    ])
  })

  it('asks main for nothing when there is nothing to add', async () => {
    setlists.set([list('a')])
    const setlistsSetEntry = vi.fn()
    vi.stubGlobal('window', { encore: { setlistsSetEntry } })
    expect(await addSetlistEntries('a', [])).toEqual({ added: 0, error: null })
    expect(setlistsSetEntry).not.toHaveBeenCalled()
  })
})
