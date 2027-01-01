import { stripRichText } from './format'

/** A name with everything but its letters and digits gone, so "blink 182" is "blink-182". */
export const looseName = (name: string): string =>
  stripRichText(name)
    .toLowerCase()
    .replace(/^the\s+/, '')
    .replace(/[^\p{L}\p{N}]/gu, '')

/**
 * What a title says about the chart and not about the song: "(RB3 version)", "[2x bass]",
 * "(feat. Poppy)". A live take or somebody's cover is left alone, since that is another song to
 * listen to.
 */
const ABOUT_THE_CHART =
  /[([][^)\]]*\b(?:versions?|remaster(?:ed)?|2x|double bass|bass pedal|feat|ft|rb\d?|gh\w*)\b[^)\]]*[)\]]|\s(?:feat|ft)\.\s.*$/giu

const looseTitle = (name: string): string => {
  const plain = stripRichText(name)
  return looseName(plain.replace(ABOUT_THE_CHART, ' ')) || looseName(plain)
}

/**
 * Which song this is, whoever charted it.
 *
 * For picking something new to play, where two charters' versions of one song are one song. It is
 * not a chart's identity: that has the charter in it, and is in chart-key.ts.
 */
export const songKey = (song: { artist: string; name: string }): string =>
  `${looseName(song.artist)}|${looseTitle(song.name)}`
