/**
 * A chart, as something the play queue can open.
 *
 * The controller's queue is a list of `QueueEntry`, which knows nothing about charts: a name to
 * show and a way to get a preview request when its turn comes. This is where a chart becomes one,
 * for either kind of chart the app has, and `playCharts` at the foot of the file is the call a
 * view makes to play a list.
 *
 * The chart panel and the chart page each work the same things out for the one chart they show,
 * from the selects a user has set. A queue has no selects, so the pick is made here by rule, and
 * the rule is written to land where the panel lands when it first opens on that chart.
 */

import { fallbackChartName, stripRichText } from '../../../../shared/format'
import { artUrl } from '../../../../shared/art'
import { albumArtUrl, chartDownloadUrl } from '../api/enchor'
import type { ChartTarget } from '../components/Home.svelte'
import { diffMatrix, type DiffKey } from '../matrix'
import { encore } from '../stores/bridge'
import { playQueue, type PreviewRequest, type QueueEntry } from '../stores/preview-controller'
import type { PreviewSource } from './player'

/** Which track of a chart to play. Either half may be left out, and either may be unavailable. */
export interface TrackWish {
  instrument?: string
  difficulty?: string
}

export interface TrackPick {
  instrument: string
  difficulty: string
  /** The track in words, "Expert Guitar", which is what the player bar's second line prints. */
  label: string
}

/** Hardest first, which is the order a pick falls back through. */
const DIFFICULTIES: readonly { value: string; word: string; key: DiffKey }[] = [
  { value: 'expert', word: 'Expert', key: 'X' },
  { value: 'hard', word: 'Hard', key: 'H' },
  { value: 'medium', word: 'Medium', key: 'M' },
  { value: 'easy', word: 'Easy', key: 'E' }
]

/**
 * The track a queue plays for `target`.
 *
 * The instrument that was asked for if the chart has it, and otherwise the first one the chart
 * lists. That is guitar on any chart with a guitar track, because `diffMatrix` lists a chart's
 * instruments in one fixed order and guitar is at the head of it. The difficulty that was asked
 * for if that instrument has it, then the hardest it does have. So a queue started from a list filtered to Expert Drums plays Expert Drums on every
 * chart that has it and something playable on the ones that do not, instead of refusing them.
 *
 * A chart whose note counts were never read has no list to pick from. It gets the wish, or
 * Expert Guitar, on the same reasoning the panel's select uses: the chart may well hold a guitar
 * track nothing recorded, and trying it is better than refusing to. If it does not, the open
 * fails and the queue says so and moves on.
 */
export function pickTrack(target: ChartTarget, wish: TrackWish = {}): TrackPick {
  const counts =
    target.kind === 'remote' ? target.chart.notesData?.noteCounts : target.record.noteCounts
  const rows = diffMatrix(counts)
  const row = rows.find((r) => r.instrument === wish.instrument) ?? rows[0]
  const word = (value: string): string => DIFFICULTIES.find((d) => d.value === value)?.word ?? value

  if (row === undefined) {
    const instrument = wish.instrument ?? 'guitar'
    const difficulty = wish.difficulty ?? 'expert'
    // No matrix means no label list either, so an instrument other than guitar is named by
    // its key. That is a wish for a chart nothing has read, which is as much as can be said.
    return {
      instrument,
      difficulty,
      label: `${word(difficulty)} ${instrument === 'guitar' ? 'Guitar' : instrument}`
    }
  }
  const offered = DIFFICULTIES.filter((d) => row.diffs[d.key])
  const difficulty =
    offered.find((d) => d.value === wish.difficulty) ?? offered[0] ?? DIFFICULTIES[0]
  return {
    instrument: row.instrument,
    difficulty: difficulty.value,
    label: `${difficulty.word} ${row.label}`
  }
}

async function sourceOf(target: ChartTarget): Promise<PreviewSource> {
  if (target.kind === 'remote') {
    return {
      kind: 'url',
      url: chartDownloadUrl(target.chart.md5, target.chart.hasVideoBackground)
    }
  }
  const files = await encore().chartReadFiles({
    path: target.record.path,
    chartType: target.record.chartType
  })
  return { kind: 'files', files }
}

/**
 * `target` as a queue entry.
 *
 * The name and the cover are worked out now, because the queue list shows them for charts whose
 * turn has not come. The source is not: `request` runs when the entry is opened, so a chart in
 * the library is read off disk then and not while the list is being built.
 *
 * Named the way the chart panel names the same chart, markup stripped and a chart with no name
 * of its own under its folder's, so the bar says one thing whichever of them started it.
 */
export function chartQueueEntry(target: ChartTarget, wish: TrackWish = {}): QueueEntry {
  const remote = target.kind === 'remote'
  const title = remote
    ? stripRichText(target.chart.name)
    : stripRichText(target.record.name) || fallbackChartName(target.record.path)
  const artist = stripRichText(remote ? target.chart.artist : target.record.artist)
  const cover = remote
    ? target.chart.albumArtMd5
      ? albumArtUrl(target.chart.albumArtMd5)
      : null
    : artUrl(target.record.albumArtMd5)
  // Worked out now, from what the catalog or the search result already says. Nothing is read
  // for it, and the bar's lane wants the instrument before the files are.
  const pick = pickTrack(target, wish)

  return {
    // The two kinds cannot collide: an md5 has no slash in it and a path on disk starts with
    // one, or with a drive letter.
    id: remote ? `chorus:${target.chart.md5}` : `library:${target.record.path}`,
    title,
    artist,
    artUrl: cover,
    instrument: pick.instrument,
    async request(): Promise<PreviewRequest> {
      return {
        title,
        artist,
        artUrl: cover,
        track: pick.label,
        source: await sourceOf(target),
        instrument: pick.instrument,
        difficulty: pick.difficulty
      }
    }
  }
}

/**
 * Plays `targets` as the queue, starting at `start`. This is the call a view makes.
 *
 *     playCharts(rows, rows.indexOf(clicked))                       a row in a list
 *     playCharts(rows)                                               "Play all"
 *     playCharts(rows, 0, { instrument: 'drums', difficulty: 'hard' })   under a filter
 *
 * `targets` is the list in the order the view shows it, and `start` the position of the chart
 * to begin with, so Next and Previous walk the list the user was looking at. It replaces
 * whatever queue there was. Resolves false, having changed nothing, for an empty list.
 *
 * It plays in the player bar's own lane, so it needs no chart panel and is not stopped by
 * closing one or by changing screen. See `registerLane` in the controller.
 */
export function playCharts(
  targets: readonly ChartTarget[],
  start = 0,
  wish: TrackWish = {}
): Promise<boolean> {
  return playQueue(
    targets.map((target) => chartQueueEntry(target, wish)),
    start
  )
}
