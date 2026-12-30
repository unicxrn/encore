/**
 * The player bar, read back out of a real engine: every control's box, whether it is refused,
 * and what it says.
 *
 * Shared by the two harnesses that measure the bar. `measure-player-bar.mjs` reads it in the
 * built app, in the states a user can reach by pressing things. `measure-queue.mjs` reads it
 * with a queue loaded, which nothing in the app can start yet, by mounting the same component
 * beside the same controller. One reader, so the two tables are the same table.
 */

/**
 * The bar, as layout has it.
 *
 * Every control is read the same way: its box, whether it is refused, and what it says. `cut`
 * is worked out here rather than by eye, from the boxes: against the row's own content box, and
 * against the control drawn next to it.
 */
export const BAR_SHAPE = `(() => {
  const bar = document.querySelector('.playerbar')
  const row = bar.querySelector('.row')
  const box = (el) => {
    if (!el) return null
    const b = el.getBoundingClientRect()
    return {
      left: Math.round(b.left * 10) / 10,
      right: Math.round(b.right * 10) / 10,
      top: Math.round(b.top * 10) / 10,
      bottom: Math.round(b.bottom * 10) / 10,
      width: Math.round(b.width),
      height: Math.round(b.height)
    }
  }
  // A box that declares an ellipsis and ran out of room. Rounded away at 1px, which is subpixel
  // text metrics rather than a clipped name.
  const clippedBy = (el) => (el ? Math.max(0, Math.round(el.scrollWidth - el.clientWidth)) : 0)
  const shown = (el) => el !== null && getComputedStyle(el).display !== 'none'

  const title = bar.querySelector('.now .title')
  const artist = bar.querySelector('.now .artist')
  const trackEl = bar.querySelector('.now .track-name')

  // Every control in the order it is drawn, so "next to" below means what it means on screen.
  const named = [
    ['cover', '.now .art'],
    ['name', '.now .meta'],
    ['previous', '.transport button[aria-label="Previous"]'],
    ['play', '.transport button.play'],
    ['next', '.transport button[aria-label="Next"]'],
    ['repeat', '.transport button.repeat'],
    ['elapsed', '.transport .time:not(.total)'],
    ['seek', '.transport .seek'],
    ['length', '.transport .time.total'],
    ['queue', '.right .chip[aria-expanded]'],
    ['lane', '.right .chip[aria-pressed]'],
    ['volume glyph', '.right .vol-glyph'],
    ['volume', '.right .vol'],
    ['downloads', '.right .dl'],
    ['scan', '.right .scan']
  ]
  const controls = []
  for (const [name, selector] of named) {
    const el = bar.querySelector(selector)
    if (!shown(el)) continue
    controls.push({
      name,
      ...box(el),
      refused: el.getAttribute('aria-disabled') === 'true',
      label: el.getAttribute('aria-label'),
      says: el.getAttribute('title'),
      text: el.matches('button, .time') ? el.textContent.trim().replace(/\\s+/g, ' ') : null,
      // Only the controls that carry a word. The round ones reach past their own circle on
      // purpose, an invisible box that makes a 30px button a 44px target, and that reach is
      // what scrollWidth would report as overflow.
      clipped: el.matches('.chip, .dl') ? clippedBy(el) : 0
    })
  }

  const cs = getComputedStyle(row)
  const inner = row.getBoundingClientRect()
  const edge = {
    left: inner.left + parseFloat(cs.paddingLeft),
    right: inner.right - parseFloat(cs.paddingRight)
  }
  const cut = []
  for (const [i, c] of controls.entries()) {
    if (c.left < edge.left - 0.5) cut.push(c.name + ' runs ' + Math.round(edge.left - c.left) + 'px off the left of the row')
    if (c.right > edge.right + 0.5) cut.push(c.name + ' runs ' + Math.round(c.right - edge.right) + 'px off the right of the row')
    if (c.top < inner.top - 0.5 || c.bottom > inner.bottom + 0.5) cut.push(c.name + ' is taller than the row')
    if (c.clipped > 1) cut.push(c.name + ' clips its own label by ' + c.clipped + 'px')
    const after = controls[i + 1]
    if (after && after.left < c.right - 0.5) cut.push(c.name + ' overlaps ' + after.name + ' by ' + Math.round(c.right - after.left) + 'px')
  }

  const knobEl = bar.querySelector('.seek .knob')
  const trackBar = bar.querySelector('.seek .track')
  const knob = knobEl && trackBar ? { at: box(knobEl), on: box(trackBar) } : null
  const word = bar.querySelector('.right .chip .word')

  return {
    bar: box(bar),
    row: box(row),
    rowInner: Math.round(edge.right - edge.left),
    groups: {
      now: box(bar.querySelector('.now')),
      transport: box(bar.querySelector('.transport')),
      right: box(bar.querySelector('.right'))
    },
    title: title
      ? { ...box(title), says: title.textContent.trim(), wants: title.scrollWidth, clipped: clippedBy(title) }
      : null,
    artist: artist ? { ...box(artist), says: artist.textContent.trim(), clipped: clippedBy(artist) } : null,
    track: trackEl ? { ...box(trackEl), says: trackEl.textContent.trim(), clipped: clippedBy(trackEl) } : null,
    controls,
    cut,
    words: word ? shown(word) : null,
    knob,
    barSideways: Math.round(row.scrollWidth - row.clientWidth),
    docSideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    panel:
      document.querySelector('.app > .rail') === null
        ? 'absent'
        : getComputedStyle(document.querySelector('.app > .rail')).display
  }
})()`

export function reportBar(label, shape) {
  const verdict = (ok, bad) => (ok ? 'ok' : bad)
  console.log(`  ${label}`)
  console.log(
    `    bar           ${shape.bar.width}px wide, ${shape.bar.height}px tall  ${verdict(shape.bar.height === 70, 'HEIGHT MOVED')}`
  )
  console.log(
    `    groups        name ${shape.groups.now.width}px, transport ${shape.groups.transport.width}px, right ${shape.groups.right.width}px, in ${shape.rowInner}px of row`
  )
  if (shape.title) {
    const t = shape.title
    console.log(
      `    title         ${t.width}px box for a ${t.wants}px name: ${t.clipped > 0 ? `ends in an ellipsis ${t.clipped}px short` : 'shown whole'}  "${t.says}"`
    )
  }
  if (shape.artist && shape.track) {
    console.log(
      `    second line   artist ${shape.artist.width}px${shape.artist.clipped > 0 ? ` (${shape.artist.clipped}px short)` : ''}, track ${shape.track.width}px "${shape.track.says}"${shape.track.clipped > 0 ? ` CLIPPED BY ${shape.track.clipped}px` : ''}`
    )
  }
  const seek = shape.controls.find((c) => c.name === 'seek')
  console.log(
    `    seek          ${seek ? `${seek.width}px` : 'NOT DRAWN'}, Queue and Lane as ${shape.words ? 'words' : 'glyphs'}`
  )
  if (shape.knob) {
    // The knob is a box the width of the track, slid along by the position, and the handle is
    // drawn on its LEFT edge. So that edge is the position, and it is the edge that has to be
    // on the track: the rest of the box runs off the end as it is meant to.
    const { at, on } = shape.knob
    const along = at.left - on.left
    const off = along < -0.5 || along > on.width + 0.5
    console.log(
      `    knob          handle ${Math.round(along)}px along a ${on.width}px track  ${off ? 'OFF THE TRACK' : 'ok'}`
    )
  }
  console.log(
    `    cut           ${shape.cut.length === 0 ? `nothing, across ${shape.controls.length} controls` : shape.cut.join('; ').toUpperCase()}`
  )
  console.log(
    `    sideways      row ${shape.barSideways}px, document ${shape.docSideways}px  ${verdict(shape.barSideways === 0 && shape.docSideways === 0, 'SCROLLS')}`
  )
  for (const c of shape.controls) {
    if (!c.label && c.says === null) continue
    console.log(
      `    says          ${(c.label ?? c.name).padEnd(15)} ${String(c.width).padStart(3)}px  ${c.refused ? 'refused' : 'live   '}  ${c.says ?? ''}`
    )
  }
  return shape.cut.length === 0 && shape.bar.height === 70 && shape.barSideways === 0
}
