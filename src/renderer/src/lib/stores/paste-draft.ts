import { writable, type Writable } from 'svelte/store'
import type { ReviewRow } from '../setlist-paste'

/**
 * A list being pasted into a setlist, kept while the Setlists view is not on screen.
 *
 * App destroys and recreates its views on every navigation, and the review of a paste carries
 * its own way out: Find on Chorus, on each line the library has nothing for, goes to Explore.
 * Held in the component, a review of three hundred lines would be gone the first time its own
 * link was followed, along with every box the user had unticked. So the view writes what it has
 * here as it is torn down and reads it back as it is made.
 *
 * Memory only. Nothing here is written to disk, and a paste does not outlive the launch.
 */
export interface PasteDraft {
  /** The text in the box. Read and written in place, so it is current at every moment. */
  text: string
  /** The setlist the panel was open on, or null if it was closed. */
  openOn: string | null
  /** The review as it stood, or empty if the panel was not on its review. */
  rows: ReviewRow[]
  /** Lines past the cap that the review said it had not read. */
  unread: number
}

export const noPaste = (): PasteDraft => ({ text: '', openOn: null, rows: [], unread: 0 })

export const pasteDraft: Writable<PasteDraft> = writable(noPaste())
