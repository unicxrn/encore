import { describe, expect, it } from 'vitest'
import { dayPart } from './day-part'

/** A local time on a known day: 2 January 2026 was a Friday. */
const at = (day: number, hour: number): Date => new Date(2026, 0, day, hour, 30)

describe('dayPart', () => {
  it('names the part of the day by the local hour', () => {
    expect(dayPart(at(2, 5))).toBe('Friday morning')
    expect(dayPart(at(2, 11))).toBe('Friday morning')
    expect(dayPart(at(2, 12))).toBe('Friday afternoon')
    expect(dayPart(at(2, 16))).toBe('Friday afternoon')
    expect(dayPart(at(2, 17))).toBe('Friday evening')
    expect(dayPart(at(2, 20))).toBe('Friday evening')
    expect(dayPart(at(2, 21))).toBe('Friday night')
    expect(dayPart(at(2, 23))).toBe('Friday night')
  })

  it('gives the small hours to the night before', () => {
    expect(dayPart(at(3, 0))).toBe('Friday night')
    expect(dayPart(at(3, 4))).toBe('Friday night')
    expect(dayPart(at(3, 5))).toBe('Saturday morning')
  })

  it('wraps the week: the small hours of a Sunday are Saturday night', () => {
    // 4 January 2026 was a Sunday.
    expect(dayPart(at(4, 2))).toBe('Saturday night')
  })
})
