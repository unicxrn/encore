import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/svelte'
import DiffPips from './DiffPips.svelte'

// jsdom applies no CSS and computes no layout, so nothing here can say what any of this looks
// like. What it can say is which elements exist, what a chip's text is, how many pips carry the
// lit class, and what the one accessible name on the group claims. The look is measured in a
// real engine by scripts/measure-explore-row.mjs and scripts/measure-home.mjs instead.
const pips = (): Element[] => Array.from(document.querySelectorAll('.pip'))
const lit = (): Element[] => Array.from(document.querySelectorAll('.pip.on'))
const chip = (): HTMLElement | null => document.querySelector('.part.chip')
/** A chip as it reads: the letter, and the rating where there is one. */
const reads = (): string | null => chip()?.textContent?.replace(/\s+/g, ' ').trim() ?? null

// The default form, which is what Explore draws: a chip for a part the chart has, and nothing at
// all for one it does not.
describe('DiffPips', () => {
  describe('the three states a chart can be in for one instrument', () => {
    it('draws nothing at all for a part the chart does not have', () => {
      // It drew a letter and a dash, and on most charts that was four dashes beside one reading.
      // No element, so nothing is read out either: a list of what a chart has does not need an
      // entry for each thing it has not.
      render(DiffPips, { instrument: 'bass', label: 'Bass', instruments: ['guitar'], tier: -1 })
      expect(document.querySelector('.part')).toBeNull()
      expect(screen.queryByRole('img')).toBeNull()
    })

    it('draws the letter alone for a part that is charted but unrated', () => {
      // The case this component exists to keep separate from the one above. Nothing here would
      // tell a drummer the chart has no drums when it has drums nobody rated.
      render(DiffPips, { instrument: 'drums', label: 'Drums', instruments: ['drums'], tier: -1 })
      expect(screen.getByLabelText('Drums: charted, no difficulty rating')).toBeTruthy()
      expect(reads()).toBe('D')
      expect(chip()?.classList.contains('unrated')).toBe(true)
      expect(chip()?.querySelector('.tier')).toBeNull()
    })

    it('draws the letter and the rating for a rated part', () => {
      render(DiffPips, { instrument: 'guitar', label: 'Guitar', instruments: ['guitar'], tier: 4 })
      expect(screen.getByLabelText('Guitar: difficulty 4 of 6')).toBeTruthy()
      expect(reads()).toBe('G 4')
      expect(chip()?.classList.contains('unrated')).toBe(false)
    })

    it('keeps the letter and the number out of the accessibility tree, which has the name', () => {
      // One fact, read once: role="img" with the sentence as its name, and the two marks inside
      // it hidden, so a screen reader does not say "G 4" after saying what that means.
      render(DiffPips, { instrument: 'guitar', label: 'Guitar', instruments: ['guitar'], tier: 4 })
      expect(chip()?.getAttribute('role')).toBe('img')
      expect(chip()?.getAttribute('title')).toBe('Guitar: difficulty 4 of 6')
      expect(
        [...(chip()?.children ?? [])].every((el) => el.getAttribute('aria-hidden') === 'true')
      ).toBe(true)
    })
  })

  it('draws a tier of zero as a rated part, never as an absent or an unrated one', () => {
    // Zero is a number a charter wrote; -1 is the sentinel for "no such part". A component
    // that renders them alike reports a charted instrument as missing, and one that drew zero
    // as the letter alone would report a rated part as unrated.
    render(DiffPips, { instrument: 'keys', label: 'Keys', instruments: ['keys'], tier: 0 })
    expect(screen.getByLabelText('Keys: difficulty 0 of 6')).toBeTruthy()
    expect(reads()).toBe('K 0')
    expect(chip()?.classList.contains('unrated')).toBe(false)
  })

  it('draws a tier past the top of the scale as the number it is, and names it', () => {
    // Live data carries these: one chart in the 100-chart sample rates its guitar 20. Six bars
    // could only fill up; a number has no ceiling to hit, so nothing here assumes one.
    render(DiffPips, { instrument: 'guitar', label: 'Guitar', instruments: ['guitar'], tier: 20 })
    expect(screen.getByLabelText('Guitar: difficulty 20, past the top of the scale')).toBeTruthy()
    expect(reads()).toBe('G 20')
    expect(pips()).toHaveLength(0)
  })

  it('takes its colour from the instrument mapping rather than a second copy of one', () => {
    render(DiffPips, {
      instrument: 'bassghl',
      label: 'Bass (GHL)',
      instruments: ['bassghl'],
      tier: 3
    })
    // A six-fret bass is bass: instrumentColorVar maps the controller variant to the part it
    // plays, and this component reads that rather than keeping its own table.
    const part = document.querySelector('.part') as HTMLElement
    expect(part.getAttribute('style')).toContain('--inst-bass')
  })

  it('draws an instrument it has never heard of uncoloured rather than as another one', () => {
    render(DiffPips, {
      instrument: 'theremin',
      label: 'Theremin',
      instruments: ['theremin'],
      tier: 2
    })
    const part = document.querySelector('.part') as HTMLElement
    // No inline custom property at all, so the stylesheet's neutral fallback stands.
    expect(part.getAttribute('style')).toBeNull()
  })

  it('shows the rating when the note data was never read', () => {
    // An empty instruments list is what a row carries when nobody has scanned the chart. It
    // means "we have not looked", so the rating is still the best thing there is to show.
    render(DiffPips, { instrument: 'guitar', label: 'Guitar', instruments: [], tier: 5 })
    expect(reads()).toBe('G 5')
  })

  it('claims nothing for a part with no rating when the note data was never read', () => {
    // The other side of the case above, and the one a chip has to get right. `partState` calls
    // this "unrated" because it cannot tell it from "absent", and the icon form has a slot to
    // fill either way. A chip drawn here would say the chart has a bass part on no evidence at
    // all, and on a chart nobody scanned it would say so for every instrument at once.
    render(DiffPips, { instrument: 'bass', label: 'Bass', instruments: [], tier: -1 })
    expect(document.querySelector('.part')).toBeNull()
  })
})

// The icon form, which Library's rows and Home's ask for, and the promise that the chip above
// changed nothing about it. Both of those lists are rebuilt later; until they are, this is what
// they draw, and it is the same three states in the same slots it has always been. jsdom still
// applies no CSS, so what these pin is which elements exist and what the one accessible name
// says, never how any of it looks.
describe('DiffPips as an instrument icon', () => {
  const ring = (): Element | null => document.querySelector('.part .ring')

  it('draws a chip and no ring unless the icon form is asked for', () => {
    // Every rule the icon form has is scoped to the class this test asserts is absent, and every
    // rule the chip has to the class it asserts is there, so neither can reach the other.
    render(DiffPips, { instrument: 'guitar', label: 'Guitar', instruments: ['guitar'], tier: 3 })
    const group = document.querySelector('.part') as HTMLElement
    expect(group.classList.contains('iconic')).toBe(false)
    expect(group.classList.contains('chip')).toBe(true)
    expect(ring()).toBeNull()
    expect(pips()).toHaveLength(0)
    expect(document.querySelector('.letter')?.textContent).toBe('G')
  })

  it('holds a slot for a part the chart lacks, which is the thing the chip does not do', () => {
    // Library and Home draw a fixed set of instruments in a fixed track, so an absent part keeps
    // its place and the column lines up down the list. The same input that draws no chip at all.
    render(DiffPips, {
      instrument: 'bass',
      label: 'Bass',
      instruments: ['guitar'],
      tier: -1,
      icon: true
    })
    expect(document.querySelectorAll('.part.iconic.absent')).toHaveLength(1)
    expect(document.querySelector('.part.chip')).toBeNull()
    expect(ring()).toBeTruthy()
  })

  it('holds a slot for a part nobody scanned and nobody rated, as it always has', () => {
    // Unchanged for the two lists that still draw this form: six unlit pips under a lit ring,
    // which is what an empty instruments list and no rating have drawn since the ring existed.
    render(DiffPips, { instrument: 'bass', label: 'Bass', instruments: [], tier: -1, icon: true })
    expect(screen.getByLabelText('Bass: charted, no difficulty rating')).toBeTruthy()
    expect(pips()).toHaveLength(6)
    expect(lit()).toHaveLength(0)
  })

  it('swaps the letter for a glyph in a ring when it is', () => {
    render(DiffPips, {
      instrument: 'guitar',
      label: 'Guitar',
      instruments: ['guitar'],
      tier: 3,
      icon: true
    })
    expect(ring()).toBeTruthy()
    expect(ring()?.querySelector('svg path')?.getAttribute('d')).toBeTruthy()
    // Not both: two marks for one instrument is the row saying the same thing twice.
    expect(document.querySelector('.letter')).toBeNull()
  })

  it('keeps the three states apart, with the ring carrying whether the part is there at all', () => {
    // Absent: a dash under an unlit ring. The prototype draws absent and unrated alike; this
    // does not, because they are different claims and the component exists to keep them apart.
    const absent = render(DiffPips, {
      instrument: 'bass',
      label: 'Bass',
      instruments: ['guitar'],
      tier: -1,
      icon: true
    })
    expect(screen.getByLabelText('Bass: not charted')).toBeTruthy()
    expect(document.querySelector('.part')?.classList.contains('absent')).toBe(true)
    expect(document.querySelectorAll('.dash')).toHaveLength(1)
    expect(pips()).toHaveLength(0)
    absent.unmount()

    // Unrated: the ring is lit, because the chart has drums; the pips are all dark, because
    // nobody said how hard they are.
    const unrated = render(DiffPips, {
      instrument: 'drums',
      label: 'Drums',
      instruments: ['drums'],
      tier: -1,
      icon: true
    })
    expect(screen.getByLabelText('Drums: charted, no difficulty rating')).toBeTruthy()
    expect(document.querySelector('.part')?.classList.contains('absent')).toBe(false)
    expect(pips()).toHaveLength(6)
    expect(lit()).toHaveLength(0)
    unrated.unmount()

    render(DiffPips, {
      instrument: 'keys',
      label: 'Keys',
      instruments: ['keys'],
      tier: 2,
      icon: true
    })
    expect(screen.getByLabelText('Keys: difficulty 2 of 6')).toBeTruthy()
    expect(lit()).toHaveLength(2)
  })

  it('still saturates at six and still names the rating that ran past it', () => {
    // 73 is not a number anybody has seen: the highest in 100 charts read from api.enchor.us on
    // 2026-09-16, asked for the ones rated above 6, was 20. It is here because song.ini's rating
    // is a free integer and nothing in the format bounds it, so the test has to be about the
    // absence of a ceiling rather than about the highest value observed so far. The scale is a
    // frame, and the icon form is a second drawing of the same fact, not a second rule about it.
    render(DiffPips, {
      instrument: 'guitar',
      label: 'Guitar',
      instruments: ['guitar'],
      tier: 73,
      icon: true
    })
    expect(screen.getByLabelText('Guitar: difficulty 73, past the top of the scale')).toBeTruthy()
    expect(pips()).toHaveLength(6)
    expect(lit()).toHaveLength(6)
  })

  it('draws a six-fret bass as a bass, in the glyph as well as the colour', () => {
    render(DiffPips, {
      instrument: 'bassghl',
      label: 'Bass (GHL)',
      instruments: ['bassghl'],
      tier: 3,
      icon: true
    })
    const drawn = ring()?.querySelector('svg path')?.getAttribute('d')
    const group = document.querySelector('.part') as HTMLElement
    group.remove()

    render(DiffPips, {
      instrument: 'bass',
      label: 'Bass',
      instruments: ['bass'],
      tier: 3,
      icon: true
    })
    // One table, in `instrumentColorVar`, decides both the hue and the drawing. A controller
    // variant that took a different glyph would be a second table disagreeing with the first.
    expect(ring()?.querySelector('svg path')?.getAttribute('d')).toBe(drawn)
  })

  it('keeps the letter for an instrument it has no glyph for, rather than inventing one', () => {
    render(DiffPips, {
      instrument: 'theremin',
      label: 'Theremin',
      instruments: ['theremin'],
      tier: 2,
      icon: true
    })
    expect(ring()).toBeNull()
    expect(document.querySelector('.letter')?.textContent).toBe('T')
  })
})

/**
 * How wide one group of the ring form draws, which is the number every track it sits in is
 * counted in.
 *
 * `.part` declares `flex-shrink: 0`, which is the point of it: the width of this thing is the
 * information it carries, so it does not negotiate. That makes a track one pixel short a group
 * painted over whatever is beside it and not a group squeezed, and jsdom cannot see either.
 *
 * No grid track is checked against it here any more. Home's list was the last row to give the
 * rings a fixed `grid-template-columns` entry, and Home draws no difficulty now. Library draws
 * three rings in a table cell, and Library.svelte.test.ts does that arithmetic against the cell.
 */
describe('one group of rings is as wide as its pips', () => {
  const source = (name: string): string => readFileSync(join(__dirname, name), 'utf8')
  const pips = source('DiffPips.svelte')

  /** One number from a `prop: 12px` declaration, the first one in the given block. */
  const px = (text: string, block: string, prop: string): number => {
    const body = new RegExp(`${block}\\s*\\{([^}]*)\\}`).exec(text)
    if (!body) throw new Error(`no ${block} rule`)
    const found = new RegExp(`${prop}:\\s*([\\d.]+)px`).exec(body[1])
    if (!found) throw new Error(`no ${prop} in ${block}`)
    return Number(found[1])
  }

  // Six, the same constant the component declares and for the reason its own comment gives:
  // Clone Hero's scale runs 0 to 6.
  const SLOTS = Number(/const PIPS = (\d+)/.exec(pips)?.[1])
  const pipWidth = px(pips, '\\.iconic \\.pip', 'width')
  const pipGap = px(pips, '\\.pips', 'gap')
  /** What one group comes to: six 4px dots with 2px between them, which is 34px. */
  const group = SLOTS * pipWidth + (SLOTS - 1) * pipGap

  it('draws six 4px pips to a group, which is what the tracks are counted in', () => {
    expect(SLOTS).toBe(6)
    expect(group).toBe(34)
  })
})
