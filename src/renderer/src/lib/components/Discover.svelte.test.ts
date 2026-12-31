import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte'
import { get } from 'svelte/store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultSettings } from '../../../../shared/settings-defaults'
import type { ChartData } from '../api/enchor'
import { downloads } from '../stores/downloads'
import { arrived, resetDiscover, results, suggested, type Results } from '../stores/discover'
import { settings } from '../stores/settings'
import Discover from './Discover.svelte'

const chart = {
  chartId: 7,
  md5: 'a'.repeat(32),
  name: 'YYZ',
  artist: 'Rush',
  charter: 'Ann',
  song_length: 200_000,
  albumArtMd5: null,
  hasVideoBackground: false,
  notesData: { noteCounts: [{ instrument: 'guitar', difficulty: 'expert', count: 9 }] }
} as unknown as ChartData

let sent: Record<string, unknown>[]
let found: ChartData[]
const downloadAdd = vi.fn()
const onSelectChart = vi.fn()
const onNavigate = vi.fn()

function open(): void {
  render(Discover, { props: { onSelectChart, onNavigate } })
}
const button = (name: string | RegExp): HTMLElement => screen.getByRole('button', { name })
const press = (name: string | RegExp): Promise<boolean> => fireEvent.click(button(name))
const ready = (fields: Partial<Results>): void =>
  results.set({
    source: { kind: 'artist', part: 'guitar', name: 'Nobody' },
    title: 'Nobody',
    charts: [],
    status: 'ready',
    error: null,
    checked: true,
    total: 0,
    ...fields
  })

beforeEach(() => {
  sent = []
  found = [chart]
  for (const fn of [downloadAdd, onSelectChart, onNavigate]) fn.mockReset()
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    sent.push(JSON.parse(init.body))
    return new Response(JSON.stringify({ found: found.length, data: found }), { status: 201 })
  })
  vi.stubGlobal('encore', {
    platform: 'linux',
    existsByMeta: async (keys: unknown[]) => keys.map(() => false),
    settingsSet: async () => undefined,
    downloadAdd,
    playStats: async () => ({ topCharts: [], byInstrument: [] }),
    catalogCount: async () => 0,
    catalogQuery: async () => [],
    catalogComposition: async () => ({ genres: { top: [] } })
  })
  settings.set({ ...defaultSettings(), libraryFolders: [{ path: '/l', isDefault: true }] })
  downloads.set([])
  resetDiscover()
})
afterEach(() => {
  cleanup()
  resetDiscover()
  vi.unstubAllGlobals()
})

describe('Discover', () => {
  it('asks Chorus nothing until something is pressed', async () => {
    open()
    await screen.findByText('Ready-made lists')
    expect(sent).toHaveLength(0)
  })

  it('finds songs for the mood that is set', async () => {
    open()
    await press('Metalcore')
    await fireEvent.click(
      within(screen.getByRole('group', { name: 'How hard' })).getByRole('button', { name: 'Hard' })
    )
    await press('Find me songs')
    expect(await screen.findByRole('heading', { name: 'Metalcore, Hard' })).toBeTruthy()
    await fireEvent.click(await screen.findByRole('button', { name: /^YYZ, Rush/ }))
    expect(onSelectChart).toHaveBeenCalledExactlyOnceWith({ kind: 'remote', chart })
    expect(sent[0]).toMatchObject({ minAverageNPS: 4, maxAverageNPS: 6, instrument: 'guitar' })
  })

  it('starts on the level the scores suggest, says why, and stands aside once one is picked', async () => {
    open()
    suggested.set('medium')
    expect(await screen.findByText(/your Expert guitar scores say/)).toBeTruthy()
    expect(button('Medium').getAttribute('aria-pressed')).toBe('true')
    await press('Relaxed')
    expect(screen.queryByText(/your Expert guitar scores say/)).toBeNull()
    expect(button('Relaxed').getAttribute('aria-pressed')).toBe('true')
  })

  it('downloads one song, and says where it has got to from the queue', async () => {
    ready({ charts: [chart], total: 1 })
    open()
    await press('Download YYZ, Rush')
    expect(downloadAdd).toHaveBeenCalledExactlyOnceWith({
      md5: chart.md5,
      hasVideoBackground: false,
      meta: { name: 'YYZ', artist: 'Rush', charter: 'Ann' }
    })
    downloads.set([{ md5: chart.md5, status: 'running' }] as never)
    expect(await screen.findByText('Downloading')).toBeTruthy()
    downloads.set([{ md5: chart.md5, status: 'done' }] as never)
    expect(await screen.findByText('In library')).toBeTruthy()
  })

  it('queues nothing without a library folder, and shows the way to one', async () => {
    settings.set(defaultSettings())
    ready({ charts: [chart], total: 1 })
    open()
    await press('Download YYZ, Rush')
    await press('Open Settings')
    expect(downloadAdd).not.toHaveBeenCalled()
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith('settings')
  })

  it('offers to wait for an artist nobody has charted', async () => {
    found = []
    open()
    await fireEvent.input(screen.getByRole('textbox', { name: 'Artist' }), {
      target: { value: 'Nobody' }
    })
    await press('Look')
    expect(await screen.findByText('Nobody has charted Nobody yet.')).toBeTruthy()
    await press('Tell me when there is one')
    await waitFor(() => expect(get(settings).waitingArtists).toEqual(['Nobody']))
    expect(await screen.findByText('Nothing yet')).toBeTruthy()

    arrived.set(new Map([['Nobody', 2]]))
    await fireEvent.click(await screen.findByRole('button', { name: /2\s+charts now/ }))
    await waitFor(() => expect(sent).toHaveLength(2))
  })

  it('tells nothing there from everything seen', async () => {
    ready({
      source: {
        kind: 'mix',
        part: 'guitar',
        mix: { genre: 'Funk', level: null, length: null, era: null }
      }
    })
    open()
    expect(screen.getByText(/Nothing on Chorus fits all of that/)).toBeTruthy()
    ready({ source: get(results)!.source, total: 40 })
    expect(await screen.findByText(/seen or already own everything/)).toBeTruthy()
  })

  it('saves a mix, plays it again and forgets it', async () => {
    open()
    await press('Funk')
    await press('Save this mix')
    await waitFor(() => expect(get(settings).savedMixes).toHaveLength(1))
    await press('Anything')
    await fireEvent.click(screen.getAllByRole('button', { name: 'Funk' }).at(-1)!)
    expect(await screen.findByRole('heading', { name: 'Funk' })).toBeTruthy()
    await press('Forget the mix Funk')
    await waitFor(() => expect(get(settings).savedMixes).toEqual([]))
  })

  it('ignores a saved mix from a later Encore that it cannot read', () => {
    const odd = { genre: null, level: 'impossible', length: null, era: null }
    settings.set({ ...defaultSettings(), savedMixes: [odd] })
    open()
    expect(screen.queryByRole('button', { name: /^Forget the mix/ })).toBeNull()
  })
})
