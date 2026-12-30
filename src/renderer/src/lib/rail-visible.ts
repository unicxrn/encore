/**
 * The views that never draw the chart panel, whatever is selected.
 *
 * Settings, Insights, Metadata and Asset Studio. None of the first three lists charts to pick
 * from, and each wants the width: Settings is a form, Insights is a page of figures, and Metadata
 * is an editor with a table of its own. A panel beside them would be 374px spent on a chart the
 * screen is not about.
 *
 * Asset Studio does list charts, and has an inspector of its own for the one that is open. The
 * panel beside both left its list 191px at a 1121px window, with the batch button hanging 51px
 * out of the pane (scripts/measure-assets.mjs, LEG=panel), and showed a second chart beside the
 * one being worked on. The ids are the view ids (`stats` is Insights), spelled here as strings because this
 * file is read by a test project that cannot compile the component the id type lives in.
 */
export const PANELLESS_VIEWS: ReadonlySet<string> = new Set([
  'settings',
  'stats',
  'metadata',
  'assets'
])

/**
 * Whether the chart panel belongs in the document at all: a chart is selected, and the view is
 * one that draws it.
 *
 * This is the whole rule, and App renders the panel from it and from nothing else. It says
 * nothing about the window's width, which is the stylesheet's to decide: a panel this says yes
 * to is still `display: none` below the shell's breakpoint, and `railOnScreen` is what reads
 * that.
 */
export function railWanted(view: string, hasChart: boolean): boolean {
  return hasChart && !PANELLESS_VIEWS.has(view)
}

/**
 * Whether the chart panel is on screen right now.
 *
 * Explore's rows fill the panel instead of navigating, which is only an answer while the panel
 * can be seen. Below the shell's breakpoint the column is `display: none`, and a click that
 * filled a hidden column would look like a click that did nothing.
 *
 * The panel is only in the document while a chart is selected, so a caller deciding where a
 * chart should go has to select it first and ask second; App's `selectChart` does exactly that.
 *
 * The breakpoint is not repeated here. It is written once, in App.svelte's media query, and this
 * reads the answer off the rail's own computed `display`, the same way `releaseIfHidden` in
 * Rail.svelte hands the preview viewport back when the window narrows. A later change to the
 * number needs no matching edit in this file or in that one.
 *
 * No panel in the document counts as hidden, which is the honest answer: a caller asking this
 * is asking whether it has somewhere to put a chart, and a column that is not rendered is not it.
 */
export function railOnScreen(doc: Document = document): boolean {
  const rail = doc.querySelector('.rail')
  const view = doc.defaultView
  if (rail === null || view === null) return false
  return view.getComputedStyle(rail).display !== 'none'
}
