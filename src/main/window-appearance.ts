import { INTERFACE_SCALE, WINDOW_GROUND } from '../shared/settings-defaults'
import type { Settings } from '../shared/schemas'

/** The smallest window the layout is designed for, in the renderer's own pixels. */
export const MIN_CONTENT = { width: 960, height: 600 } as const

/** Rounded up, but not for the hair of float error a product like 960 * 1.1 arrives with. */
const wholePixels = (n: number): number => Math.ceil(n - 1e-6)

export interface WindowAppearance {
  /** What Chromium paints before the renderer's first frame: the theme's window ground. */
  backgroundColor: string
  zoomFactor: number
  minWidth: number
  minHeight: number
}

/**
 * What the window itself has to know about the appearance settings.
 *
 * The minimum size grows with the zoom, because the layout's floor is 960 by 600 of the
 * renderer's pixels and a window zoomed to 1.1 holds that many only once it is a tenth larger.
 * Left at 960, a Large window at its smallest would give the views 873 pixels, below every
 * width they were measured at.
 */
export function windowAppearance(
  settings: Pick<Settings, 'theme' | 'interfaceSize'>
): WindowAppearance {
  const zoomFactor = INTERFACE_SCALE[settings.interfaceSize] ?? 1
  return {
    backgroundColor: WINDOW_GROUND[settings.theme] ?? WINDOW_GROUND.violet,
    zoomFactor,
    minWidth: wholePixels(MIN_CONTENT.width * zoomFactor),
    minHeight: wholePixels(MIN_CONTENT.height * zoomFactor)
  }
}
