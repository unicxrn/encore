import type { QueuedDownload } from '../../../shared/schemas'
import type { RemoteChart } from '../../../shared/updates'

/**
 * What the two screens that offer another version of a chart say about it, kept out of the
 * component so each rule can be tested without mounting anything.
 */

const notes = (count: number): string =>
  `${count.toLocaleString()} ${count === 1 ? 'note' : 'notes'}`

/**
 * How a version compares with the copy on disk, in the one figure both sides have.
 *
 * The equal case says more than "the same", because the versions do differ: they are listed
 * only when their hashes disagree. Without the second half a user reads a row offering them the
 * chart they already have.
 */
export function noteDifference(mine: number, theirs: number): string {
  const by = theirs - mine
  if (by === 0) return 'as many notes as yours, but not the same chart'
  return `${notes(Math.abs(by))} ${by > 0 ? 'more' : 'fewer'} than yours`
}

/** The day Chorus gives for an upload, or null when it gives none that reads as a date. */
export function uploadDay(modifiedTime: string | null): string | null {
  const at = modifiedTime === null ? NaN : Date.parse(modifiedTime)
  if (Number.isNaN(at)) return null
  // In UTC, which is what Chorus writes: a local day would differ from its own site's.
  return new Date(at).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC'
  })
}

export function versionFacts(remote: RemoteChart): string {
  const day = uploadDay(remote.modifiedTime)
  return [notes(remote.noteCount), day && `dated ${day}`, remote.hasVideoBackground && 'has video']
    .filter(Boolean)
    .join(' · ')
}

/** What the user is told before their copy goes to the Trash. */
export function replaceCost(
  mineHasVideo: boolean,
  remote: RemoteChart,
  downloadVideos: boolean
): string {
  let video = ''
  if (mineHasVideo && !remote.hasVideoBackground) {
    video = ' Your copy has a video and this one does not.'
  } else if (mineHasVideo && !downloadVideos) {
    video = ' Your copy has a video, and Settings says not to download the one this has.'
  }
  return (
    'Your copy goes to the system Trash, with any art, video or lyrics you added to it.' +
    video +
    ' Clone Hero sees the new version as a different chart: your scores stay with the old one, ' +
    'and to play it online your friends need the new one too.'
  )
}

/** Where a version that was asked for has got to, or null when it is not in the queue. */
export function versionProgress(job: QueuedDownload | undefined): string | null {
  switch (job?.status) {
    case 'queued':
      return 'Queued'
    case 'running':
      if (job.percent === null) return 'Downloading'
      return job.percent >= 100 ? 'Checking it' : `Downloading ${job.percent}%`
    default:
      return null
  }
}
