import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueuedDownload } from '../../../../shared/schemas'
import type { RemoteChart } from '../../../../shared/updates'
import { downloads } from '../stores/downloads'
import VersionOffers from './VersionOffers.svelte'

const PATH = '/library/Eden - Crash (Chezy).sng'
const version = (letter: string): RemoteChart => ({
  chartId: 1,
  name: 'Crash',
  artist: 'Eden',
  charter: 'Chezy',
  chartHash: letter,
  md5: letter.repeat(32),
  modifiedTime: null,
  tempoMapHash: null,
  noteCount: letter === 'a' ? 554 : 560,
  hasVideoBackground: false
})
const updatesApply = vi.fn()

const job = (letter: string, fields: Partial<QueuedDownload>): QueuedDownload => ({
  md5: letter.repeat(32),
  url: '',
  folderName: 'x',
  status: 'running',
  percent: 40,
  message: null,
  finalPath: null,
  version: { path: PATH, chartType: 'sng', how: 'replace', localHash: 'l', remoteHash: letter },
  ...fields
})

function shown(offers = [version('a'), version('b')]): void {
  render(VersionOffers, {
    props: { path: PATH, name: 'Crash', noteCount: 554, hasVideo: false, offers }
  })
}
const buttons = (name: RegExp): HTMLButtonElement[] =>
  screen.queryAllByRole<HTMLButtonElement>('button', { name })

beforeEach(() => {
  updatesApply.mockReset().mockResolvedValue(undefined)
  vi.stubGlobal('encore', { updatesApply })
  downloads.set([])
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('VersionOffers', () => {
  it('replaces on the second press and on no other', async () => {
    shown()
    await fireEvent.click(buttons(/^Replace mine/)[1])
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByText(/system Trash/)).toBeNull()
    expect(updatesApply).not.toHaveBeenCalled()

    await fireEvent.click(buttons(/^Replace mine/)[1])
    await fireEvent.click(screen.getByRole('button', { name: 'Replace' }))
    expect(updatesApply).toHaveBeenCalledExactlyOnceWith({
      path: PATH,
      md5: 'b'.repeat(32),
      how: 'replace'
    })
  })

  it('keeps both on one press, since nothing is given up', async () => {
    shown()
    await fireEvent.click(buttons(/^Keep both/)[0])
    expect(updatesApply).toHaveBeenCalledExactlyOnceWith({
      path: PATH,
      md5: 'a'.repeat(32),
      how: 'keep'
    })
  })

  it('takes one version of a chart at a time', async () => {
    shown()
    downloads.set([job('a', {})])
    expect(await screen.findByText('Downloading 40%')).toBeTruthy()
    expect(buttons(/^Replace mine/).map((b) => b.disabled)).toEqual([true])
    expect(buttons(/^Keep both/).map((b) => b.disabled)).toEqual([true])
  })

  it('says why one failed, and lets it be tried again', async () => {
    shown([version('a')])
    downloads.set([job('a', { status: 'error', message: 'This chart has changed' })])
    expect((await screen.findByRole('alert')).textContent).toBe('This chart has changed')
    expect(buttons(/^Replace mine/)[0].disabled).toBe(false)
  })

  it('says why main would not queue one', async () => {
    updatesApply.mockRejectedValue(new Error('no longer on offer'))
    shown([version('a')])
    await fireEvent.click(buttons(/^Keep both/)[0])
    expect((await screen.findByRole('alert')).textContent).toBe('no longer on offer')
  })

  it('leaves alone a download of the same upload for another chart', async () => {
    shown([version('a')])
    const other = job('a', {})
    downloads.set([{ ...other, version: { ...other.version!, path: '/library/other.sng' } }])
    expect(screen.queryByText(/Downloading/)).toBeNull()
    expect(buttons(/^Replace mine/)[0].disabled).toBe(false)
  })
})
