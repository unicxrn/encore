import { describe, expect, it } from 'vitest'
import { INTERFACE_SCALE, WINDOW_GROUND } from '../shared/settings-defaults'
import { MIN_CONTENT, windowAppearance } from './window-appearance'

describe('windowAppearance', () => {
  it('is the window Encore always opened when nothing was changed', () => {
    expect(windowAppearance({ theme: 'violet', interfaceSize: 'default' })).toEqual({
      backgroundColor: '#0a0914',
      zoomFactor: 1,
      minWidth: 960,
      minHeight: 600
    })
  })

  it('paints each theme with its own window ground before the first frame', () => {
    for (const theme of ['violet', 'midnight', 'light'] as const) {
      expect(windowAppearance({ theme, interfaceSize: 'default' }).backgroundColor).toBe(
        WINDOW_GROUND[theme]
      )
    }
  })

  it('keeps 960 by 600 of the renderer own pixels at every size', () => {
    for (const size of ['compact', 'default', 'large'] as const) {
      const a = windowAppearance({ theme: 'violet', interfaceSize: size })
      expect(a.zoomFactor).toBe(INTERFACE_SCALE[size])
      expect(a.minWidth / a.zoomFactor).toBeGreaterThanOrEqual(MIN_CONTENT.width - 1e-6)
      expect(a.minHeight / a.zoomFactor).toBeGreaterThanOrEqual(MIN_CONTENT.height - 1e-6)
      expect(a.minWidth / a.zoomFactor).toBeLessThan(MIN_CONTENT.width + 2)
    }
  })

  it('falls back to the default window for a value it does not know', () => {
    const a = windowAppearance({ theme: 'sepia', interfaceSize: 'huge' } as never)
    expect(a).toEqual(windowAppearance({ theme: 'violet', interfaceSize: 'default' }))
  })
})
