import { fireEvent, render, screen } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QueuedDownload } from '../../../../shared/schemas'
import { downloads } from '../stores/downloads'
import DownloadsPanel from './DownloadsPanel.svelte'

/**
 * jsdom applies no CSS, so where the panel sits (above the player bar, clear of the runtime
 * error strip) is a claim that rests on screenshots of the running app. What is pinnable is
 * what the panel says: every status the queue can report has a word, and the word is not the
 * enum.
 */

const item = (status: QueuedDownload['status'], percent: number | null = null): QueuedDownload => ({
  md5: `md5-${status}`,
  url: `https://example.invalid/${status}`,
  folderName: `Artist - Song (${status})`,
  status,
  percent,
  message: null,
  finalPath: null
})

afterEach(() => {
  downloads.set([])
  vi.unstubAllGlobals()
})

describe('DownloadsPanel', () => {
  it('tells you where downloads come from when nothing is queued', () => {
    const { container } = render(DownloadsPanel, { props: { onclose: () => {} } })
    expect(container.querySelector('.empty')?.textContent).toBe(
      'No downloads yet. Pick charts in Explore and press Download.'
    )
  })

  it('labels every status in words rather than the enum it is stored as', () => {
    downloads.set([
      item('queued'),
      item('running', 42),
      item('done'),
      item('canceled'),
      item('error')
    ])
    const { container } = render(DownloadsPanel, { props: { onclose: () => {} } })
    const labels = [...container.querySelectorAll('.status')].map((el) => el.textContent?.trim())
    expect(labels).toEqual(['Queued', 'Downloading · 42%', 'Done', 'Canceled', 'Failed'])
    // None of the raw enum values reach the screen.
    for (const raw of ['queued', 'running', 'canceled', 'error']) {
      expect(labels).not.toContain(raw)
    }
  })

  it('heads itself, and closes from a button that says what it closes', async () => {
    const onclose = vi.fn()
    render(DownloadsPanel, { props: { onclose } })

    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Downloads')
    await fireEvent.click(screen.getByRole('button', { name: 'Close downloads' }))
    expect(onclose).toHaveBeenCalledOnce()
  })

  it('offers Clear finished only once something has finished, and it clears only those', async () => {
    const clearFinished = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('encore', { clearFinished })

    downloads.set([item('queued'), item('running', 10)])
    const { unmount } = render(DownloadsPanel, { props: { onclose: () => {} } })
    expect(screen.queryByRole('button', { name: 'Clear finished' })).toBeNull()
    unmount()

    for (const finished of ['done', 'canceled', 'error'] as const) {
      downloads.set([item('running', 10), item(finished)])
      const view = render(DownloadsPanel, { props: { onclose: () => {} } })
      expect(screen.getByRole('button', { name: 'Clear finished' }), finished).toBeTruthy()
      view.unmount()
    }

    downloads.set([item('done')])
    render(DownloadsPanel, { props: { onclose: () => {} } })
    await fireEvent.click(screen.getByRole('button', { name: 'Clear finished' }))
    expect(clearFinished).toHaveBeenCalledOnce()
  })

  it('prints the reason a download failed, and the whole folder name in a tooltip', () => {
    downloads.set([{ ...item('error'), message: 'ENOSPC: no space left on device, write' }])
    const { container } = render(DownloadsPanel, { props: { onclose: () => {} } })

    expect(container.querySelector('.msg')?.textContent).toBe(
      'ENOSPC: no space left on device, write'
    )
    // The name ellipsises in a 340px panel; the reason wraps, and that it does is a rule in the
    // stylesheet that scripts/measure-first-run.mjs's screenshots are the evidence for.
    expect(container.querySelector('.name')?.getAttribute('title')).toBe('Artist - Song (error)')
  })

  it('offers Retry only to a failed item and Cancel only to a live one', () => {
    downloads.set([
      item('queued'),
      item('running', 10),
      item('done'),
      item('canceled'),
      item('error')
    ])
    const { container } = render(DownloadsPanel, { props: { onclose: () => {} } })
    const actions = [...container.querySelectorAll('.item')].map(
      (row) => row.querySelector('button')?.textContent?.trim() ?? null
    )
    expect(actions).toEqual(['Cancel', 'Cancel', null, null, 'Retry'])
  })
})
