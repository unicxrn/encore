import { fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TidyPlan, TidyResult } from '../../../../shared/tidy'
import TidyDialog from './TidyDialog.svelte'

const PLAN: TidyPlan = {
  id: 7,
  moves: [
    { from: 'pack/one', to: 'Rush/Limelight (Al)' },
    { from: 'two.sng', to: 'Yes\\Roundabout.sng' }
  ],
  settled: 1,
  skipped: [{ path: '/lib/x', why: 'noTitle' }],
  last: null
}
const DONE: TidyResult = { moved: 2, failed: [], stopped: false, last: { songs: 2, at: 1 } }

type Api = Record<string, ReturnType<typeof vi.fn>>
let api: Api
let tell: (progress: unknown) => void
const onclose = vi.fn()

beforeEach(() => {
  onclose.mockReset()
  api = {
    tidyPlan: vi.fn().mockResolvedValue(PLAN),
    tidyRun: vi.fn().mockResolvedValue(DONE),
    tidyUndo: vi.fn().mockResolvedValue({ ...DONE, last: null }),
    tidyStop: vi.fn().mockResolvedValue(undefined),
    onTidy: vi.fn((callback: (progress: unknown) => void) => {
      tell = callback
      return () => {}
    })
  }
  ;(window as unknown as { encore: Api }).encore = api
})
const button = (name: string | RegExp): HTMLElement => screen.getByRole('button', { name })

describe('TidyDialog', () => {
  it('shows every move and moves nothing until it is told to', async () => {
    render(TidyDialog, { onclose })
    expect(await screen.findByText('Rush / Limelight (Al)')).toBeTruthy()
    expect(screen.getByText('now pack / one')).toBeTruthy()
    expect(screen.getByText('Yes / Roundabout.sng')).toBeTruthy()
    expect(screen.getByText('1 song cannot be sorted')).toBeTruthy()
    expect(api.tidyRun).not.toHaveBeenCalled()
    await fireEvent.click(button('Move 2 songs'))
    expect(api.tidyRun).toHaveBeenCalledWith(7)
    expect(await screen.findByText(/2 songs moved/)).toBeTruthy()
    await fireEvent.click(button('Undo'))
    expect(await screen.findByText(/2 songs put back where they were/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('asks again when songs in folders are to be left alone', async () => {
    render(TidyDialog, { onclose })
    await fireEvent.click(await screen.findByRole('checkbox'))
    await waitFor(() => expect(api.tidyPlan).toHaveBeenLastCalledWith(true))
  })

  it('stays open while songs are moving, and can be stopped', async () => {
    let finish: (result: TidyResult) => void = () => {}
    api.tidyRun.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    render(TidyDialog, { onclose })
    await fireEvent.click(await screen.findByRole('button', { name: 'Move 2 songs' }))
    tell({ done: 1, total: 2 })
    expect(await screen.findByText('1 of 2')).toBeTruthy()
    await fireEvent.keyDown(window, { key: 'Escape' })
    expect(onclose).not.toHaveBeenCalled()
    await fireEvent.click(button('Stop'))
    expect(api.tidyStop).toHaveBeenCalledTimes(1)
    finish({ ...DONE, moved: 1, stopped: true })
    expect(await screen.findByText(/You stopped it before the end/)).toBeTruthy()
    await fireEvent.keyDown(window, { key: 'Escape' })
    expect(onclose).toHaveBeenCalledTimes(1)
  })

  it('says why it cannot start, in words, and keeps the list', async () => {
    api.tidyRun.mockRejectedValue(
      new Error("Error invoking remote method 'tidy:run': Error: Encore is still scanning.")
    )
    render(TidyDialog, { onclose })
    await fireEvent.click(await screen.findByRole('button', { name: 'Move 2 songs' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Encore is still scanning.')
    expect(screen.getByText('Rush / Limelight (Al)')).toBeTruthy()
  })

  it('names the songs that stayed behind, with the reason', async () => {
    api.tidyRun.mockResolvedValue({ ...DONE, failed: [{ path: '/lib/one', error: 'Locked.' }] })
    render(TidyDialog, { onclose })
    await fireEvent.click(await screen.findByRole('button', { name: 'Move 2 songs' }))
    expect(await screen.findByText('1 song could not be moved')).toBeTruthy()
    expect(screen.getByText('Locked.')).toBeTruthy()
  })

  it('says so when there is nothing to do, and still offers the last undo', async () => {
    api.tidyPlan.mockResolvedValue({
      ...PLAN,
      moves: [],
      skipped: [],
      last: { songs: 5, at: Date.now() }
    })
    render(TidyDialog, { onclose })
    expect(await screen.findByText('Nothing to move.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Move/ })).toBeNull()
    await fireEvent.click(button('Put 5 songs back'))
    expect(api.tidyUndo).toHaveBeenCalledTimes(1)
  })
})
