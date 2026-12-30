/**
 * A chart a harness can really play: something in every lane of all three instrument types, a
 * song.ini, and silence for audio.
 *
 * Shared because three harnesses need one. `measure-lane-skin.mjs` draws it to compare the
 * playing lane with the still one, `measure-player-bar.mjs` hands it to the built app so the
 * bar has a preview that actually loads, and `measure-queue.mjs` plays it in a queue. Kept out
 * of `harness-lib.mjs`, which is for the two things every harness needs; this is for the ones
 * that open a preview.
 *
 * The positions matter to the readers. At 120 beats a minute and 192 ticks a beat, tick 192 is
 * half a second: tick 1920 is the bar where every lane fires at once, five seconds in, and tick
 * 2304 is an open note or a kick at six seconds, which is the widest thing a lane can show.
 */

/**
 * A chart with something in every lane: singles walking up the frets, a three-note chord, a
 * sustain and a run of eighths, so the question of whether the package's notes read over this lane
 * is asked of notes that overlap, sustain and sit side by side rather than of one green circle.
 */
export const CHART = `[Song]
{
  Name = "Lane"
  Resolution = 192
}
[SyncTrack]
{
  0 = TS 4
  0 = B 120000
}
[Events]
{
}
[ExpertSingle]
{
  192 = N 0 0
  288 = N 1 0
  384 = N 2 0
  480 = N 3 0
  576 = N 4 0
  768 = N 0 0
  768 = N 2 0
  768 = N 4 0
  960 = N 1 192
  1152 = N 3 0
  1248 = N 2 0
  1344 = N 1 0
  1440 = N 0 0
  1920 = N 0 0
  1920 = N 1 0
  1920 = N 2 0
  1920 = N 3 0
  1920 = N 4 0
  2304 = N 7 0
}
[ExpertDrums]
{
  192 = N 0 0
  288 = N 1 0
  384 = N 2 0
  480 = N 3 0
  576 = N 4 0
  768 = N 1 0
  768 = N 3 0
  1920 = N 1 0
  1920 = N 2 0
  1920 = N 3 0
  1920 = N 4 0
  2304 = N 0 0
}
[ExpertGHLGuitar]
{
  192 = N 0 0
  288 = N 1 0
  384 = N 2 0
  480 = N 3 0
  576 = N 4 0
  672 = N 5 0
  1920 = N 0 0
  1920 = N 1 0
  1920 = N 2 0
  1920 = N 3 0
  1920 = N 4 0
  1920 = N 5 0
  2304 = N 7 0
}
`
export const SONG_INI = `[song]
name = Lane
artist = Harness
charter = Harness
album = None
genre = None
year = 2026
diff_guitar = 4
song_length = 10000
`

/**
 * Three seconds of silence, because scan-chart calls a folder with no audio in it unplayable and
 * `prepareChartData` refuses to parse one. Nothing here plays it.
 */
export function silentWav(seconds = 3, rate = 8000) {
  const samples = seconds * rate
  const b = Buffer.alloc(44 + samples * 2)
  b.write('RIFF', 0)
  b.writeUInt32LE(36 + samples * 2, 4)
  b.write('WAVE', 8)
  b.write('fmt ', 12)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(rate, 24)
  b.writeUInt32LE(rate * 2, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(samples * 2, 40)
  return b
}
