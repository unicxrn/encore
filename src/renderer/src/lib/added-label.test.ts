import { describe, expect, it } from 'vitest'
import { addedLabel, addedTitle } from './added-label'
import { RECENT_DAYS } from './stores/library-filter'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const NOW = Date.UTC(2026, 11, 30, 12, 0, 0)
const ago = (ms: number): string => addedLabel(NOW - ms, NOW)

describe('addedLabel', () => {
  it('says how long ago inside the window Recently added covers', () => {
    expect(ago(20_000)).toBe('just now')
    expect(ago(5 * 60_000)).toBe('5 min ago')
    expect(ago(2 * HOUR + 10 * 60_000)).toBe('2 h ago')
    expect(ago(30 * HOUR)).toBe('yesterday')
    expect(ago(3 * DAY + HOUR)).toBe('3 days ago')
  })

  // The boundary is the tab's own, so a row that reads as an age is a row that tab would list.
  it('switches from an age to a month exactly where the tab stops listing', () => {
    expect(ago(RECENT_DAYS * DAY - 1)).toBe(`${RECENT_DAYS - 1} days ago`)
    expect(ago(RECENT_DAYS * DAY)).not.toMatch(/ago|yesterday/)
  })

  it('names the month and the year past the window', () => {
    const label = addedLabel(Date.UTC(2026, 8, 14, 12), NOW)
    expect(label).toContain('2026')
    expect(label).not.toMatch(/\d{1,2}[/.-]\d{1,2}/)
  })

  // A day is 24 hours, as it is in the filter: 23:00 last night is an hour ago at midnight.
  it('measures a day as a span, not as a calendar date', () => {
    expect(ago(23 * HOUR)).toBe('23 h ago')
    expect(ago(25 * HOUR)).toBe('yesterday')
  })

  it('draws nothing for a chart with no date, and never the words Invalid Date', () => {
    expect(addedLabel(null, NOW)).toBe('')
  })

  it('reads a timestamp ahead of the clock as just now', () => {
    expect(addedLabel(NOW + 5 * HOUR, NOW)).toBe('just now')
  })
})

describe('addedTitle', () => {
  it('gives the whole date for the hover, and says so when there is none', () => {
    expect(addedTitle(NOW)).toMatch(/^Added /)
    expect(addedTitle(NOW)).toContain('2026')
    expect(addedTitle(null)).toMatch(/not worked out/)
  })
})
