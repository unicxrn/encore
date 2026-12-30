import { writable } from 'svelte/store'

/**
 * The query typed into the title bar's search field, which is the only search field there is.
 *
 * App writes it and routes to the Explore view; Browse hands it to the search store from an
 * effect, on mount and on every change. Explore used to draw a box of its own that wrote here
 * too. It does not any more, so this has one field writing it and a few places that set it for
 * the user: a chart page's artist link, Home's, and the search store itself, which empties it
 * when advanced filters or a handed-over set take the list over.
 */
export const globalQuery = writable('')
