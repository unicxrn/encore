// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { PANELLESS_VIEWS, railOnScreen, railWanted } from './rail-visible'

/**
 * jsdom applies no stylesheet, so the media query that hides the rail below 1120px does not run
 * here and no width these tests could set would change the answer. What they pin is the rule the
 * function actually implements: it asks the element what its `display` is, whatever put it there.
 * The query itself is measured, in `scripts/measure-explore-row.mjs`, at every width the shell
 * supports.
 */
afterEach(() => {
  document.body.innerHTML = ''
})

describe('railOnScreen', () => {
  it('says yes for a rail that is drawn', () => {
    document.body.innerHTML = '<aside class="rail"></aside>'

    expect(railOnScreen()).toBe(true)
  })

  it('says no for a rail the stylesheet has turned off', () => {
    document.body.innerHTML = '<aside class="rail" style="display: none"></aside>'

    expect(railOnScreen()).toBe(false)
  })

  // The number is in App.svelte's media query and nowhere else, which is only true while this
  // reads `display` rather than a width. A test that set a width instead would be the copy.
  it('reads display rather than the window width', () => {
    document.body.innerHTML = '<aside class="rail" style="display: none"></aside>'
    const rail = document.querySelector('.rail') as HTMLElement

    rail.style.display = 'flex'

    expect(railOnScreen()).toBe(true)
  })

  // A caller is asking whether it has somewhere to put a chart. No column is not somewhere.
  it('says no when there is no rail at all', () => {
    expect(railOnScreen()).toBe(false)
  })
})

/**
 * When the chart panel is in the document at all, which is a rule and not a measurement, so it
 * is pinned here in full. Ten views and two answers each.
 */
describe('railWanted', () => {
  const VIEWS = [
    'home',
    'browse',
    'library',
    'setlists',
    'assets',
    'stats',
    'tools',
    'duplicates',
    'metadata',
    'settings'
  ]

  // The placeholder column this replaced was drawn on every view from the first frame. Nothing
  // selected is nothing to show, on every view there is.
  it.each(VIEWS)('says no on %s while nothing is selected', (view) => {
    expect(railWanted(view, false)).toBe(false)
  })

  it.each(['home', 'browse', 'library', 'setlists', 'tools', 'duplicates'])(
    'says yes on %s once a chart is selected',
    (view) => {
      expect(railWanted(view, true)).toBe(true)
    }
  )

  // Settings, Insights, Metadata and Asset Studio, by their view ids. Whatever is selected: the
  // selection is kept, and the panel is back when the user returns to a view that draws it.
  it.each(['settings', 'stats', 'metadata', 'assets'])(
    'says no on %s whatever is selected, because that view never draws the panel',
    (view) => {
      expect(railWanted(view, true)).toBe(false)
    }
  )

  // Four and only four. A fifth view added to the set would take the panel off a list, and
  // the loop above would go on passing because it only asks about the four it names.
  it('names exactly four views, so a fifth cannot join them quietly', () => {
    expect([...PANELLESS_VIEWS].sort()).toEqual(['assets', 'metadata', 'settings', 'stats'])
  })
})
