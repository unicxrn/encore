const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/**
 * The time of day as somebody would say it: "Friday night", "Sunday morning".
 *
 * The first words on Home, beside the title. Read off the machine's own clock through the local
 * getters, since the evening in question is the one the user is sitting in.
 *
 * The small hours belong to the night before. At one in the morning on a Saturday nobody thinks
 * it is Saturday night; they are still in Friday's.
 */
export function dayPart(date: Date): string {
  const hour = date.getHours()
  if (hour < 5) return `${DAYS[(date.getDay() + 6) % 7]} night`
  const part = hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : hour < 21 ? 'evening' : 'night'
  return `${DAYS[date.getDay()]} ${part}`
}
