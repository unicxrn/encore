import { derived, get, writable, type Readable, type Writable } from 'svelte/store'
import {
  createPreview,
  type ChartMap,
  type PreviewHandle,
  type PreviewProgress,
  type PreviewSource
} from '../preview/player'
import { patchSettings, settings } from './settings'

export interface NowPlaying {
  title: string
  artist: string
  artUrl: string | null
  /**
   * The track the open preview loaded, in the words a reader uses: "Expert Guitar".
   *
   * Carried rather than derived from `instrument` and `difficulty` below, because those are the
   * keys the chart format uses ('guitarghl', 'expert') and turning them into words means owning
   * the label list a second time. The surface that opened the preview already has that list, and
   * both of them build this string from it, so the player bar names the track in the same words
   * the rail's badge and the pane's selects do.
   */
  track: string
}

export interface PreviewRequest extends NowPlaying {
  source: PreviewSource
  instrument: string
  difficulty: string
  /** Highway note animations; omitted leaves the player's own default. */
  animations?: boolean
}

/** Metadata of the preview currently owned by the controller (null when idle). */
export const nowPlaying: Writable<NowPlaying | null> = writable(null)
/** Raw player state string ('idle' | 'loading' | 'ready' | 'playing' | 'paused' | …). */
export const playerState: Writable<string> = writable('idle')
/** Progress with percent in 0-100 (see PreviewHandle.onProgress), null when idle. */
export const progress: Writable<PreviewProgress | null> = writable(null)
/** Last error message from the active preview, cleared on close/state recovery. */
export const playerError: Writable<string | null> = writable(null)
/** Section markers and note density of the loaded chart, for the seek bar. */
export const chartMap: Writable<ChartMap | null> = writable(null)
/**
 * The volume the player is actually at, 0-100.
 *
 * Not the same thing as `settings.previewVolume`: the preview element's own
 * keyboard shortcuts (↑/↓/M) change the volume without going through the app,
 * and only this store follows them. Sliders should show this while a preview is
 * open and fall back to the setting when none is.
 */
export const playerVolume: Writable<number | null> = writable(null)
/**
 * Whether a surface has a viewport registered: the chart panel once it has been asked to play,
 * or the chart page's pane for as long as it is on screen.
 *
 * It was what the player bar read to decide whether to cede its transport, and the bar no longer
 * cedes: it is the one transport that is on every screen, so it drives whatever is loaded
 * wherever that is drawn. What is left is the plain fact, which is what the tests of the
 * hand-back wait on: this goes false exactly when a surface gives the preview up. False while
 * the player bar's own lane is the one playing, because that lane is not a surface.
 */
export const viewportMounted: Writable<boolean> = writable(false)
/**
 * The surface element previews are currently appended into, or null when none is registered.
 *
 * `viewportMounted` cannot answer the question this one exists for. The app has two surfaces a
 * highway can live on, the chart panel and the chart page's preview pane, and when the pane
 * registers over the panel's viewport the flag above stays true through the whole hand-over:
 * nothing in it distinguishes "still mine" from "someone else took it". A surface that needs to
 * know whether it is still the live one compares this against its own element.
 *
 * Null while the queue is playing in the player bar's lane too. Starting a queue entry takes
 * the preview from whichever surface had it, exactly as one surface takes it from another, and a
 * surface finds that out the same way: this stops being its element.
 */
export const viewportOwner: Writable<HTMLElement | null> = writable(null)
/**
 * Where the loaded preview is drawn: on a surface, in the player bar's own lane, or nowhere.
 *
 * The bar reads this to decide whether its Lane toggle has anything to show. A preview on a
 * surface is already on screen there and cannot be in two places, because the player element
 * disposes itself the moment it is moved.
 */
export const previewHost: Writable<'surface' | 'bar' | null> = writable(null)
/**
 * The instrument of the chart that is loaded or on its way, as the chart format's own key, or
 * null when that is not known.
 *
 * For the bar's lane, which draws a still highway while a queue entry loads and has no selects
 * to read the instrument off the way a surface does. Three different lanes can arrive, and the
 * one that waits should be the one that comes.
 */
export const previewInstrument: Writable<string | null> = writable(null)
/**
 * Whether what is playing starts again when it runs out.
 *
 * One switch, and what it repeats is whatever there is to repeat. A lone preview, or a queue of
 * one, is that chart again. A queue of several is the queue: its last chart is followed by its
 * first, and Next and Previous wrap round the ends the same way. There is deliberately no
 * "repeat one" inside a longer queue. That would be a third state on a control with room for
 * two, and the way to hear one chart again is the Previous button, which restarts it.
 *
 * A mode rather than track state, so `closePreview` leaves it alone: it says how the transport
 * should behave, and the chart under it changes every time the rail is pointed somewhere new.
 * Not in settings either. `previewVolume` is stored because the volume you left is the volume
 * you want back next week; looping is a decision about the chart in front of you this minute.
 */
export const playerRepeat: Writable<boolean> = writable(false)

/**
 * One chart in the queue: enough to name it in a list, and the way to open it when its turn
 * comes.
 *
 * `request` is called at that moment and not before. For a chart in the library it reads the
 * chart's files off disk, which for a .sng with a video in it is tens of megabytes, so a queue
 * of a thousand charts costs a thousand small objects and one read at a time. It is called again
 * every time the entry is opened, so a chart that was repaired on disk since it last failed
 * gets a fresh try.
 *
 * `id` says which chart this is, and is what a failure is remembered against. It need not be
 * unique in a list: the same chart queued twice is two entries that fail or play alike.
 */
export interface QueueEntry {
  id: string
  title: string
  artist: string
  artUrl: string | null
  /**
   * The instrument `request` will ask for, where that can be said without reading anything.
   * It is what the bar's lane draws while the entry loads; left out, the lane waits as five
   * frets until the request says otherwise.
   */
  instrument?: string
  request(): Promise<PreviewRequest>
}

export interface QueueState {
  entries: readonly QueueEntry[]
  /** The entry the queue is on, or -1 for an empty queue. */
  index: number
  /**
   * Whether that entry is the preview that is loaded, in the player bar's lane.
   *
   * False for a queue that is waiting: it was interrupted by a preview played by hand from the
   * chart panel or the chart page, or it stopped on an entry that would not load. A waiting
   * queue keeps its place and nothing plays from it until the bar is asked to.
   */
  active: boolean
  /** How far through its entry a waiting queue was when it was interrupted, 0 to 100. */
  resumeAt: number
  /** Why an entry would not load, by entry id. Cleared for an entry the moment it plays. */
  failed: ReadonlyMap<string, string>
}

const EMPTY_QUEUE: QueueState = {
  entries: [],
  index: -1,
  active: false,
  resumeAt: 0,
  failed: new Map()
}

/** The play queue. Written only by this module; everything else reads it. */
export const queue: Writable<QueueState> = writable(EMPTY_QUEUE)

/**
 * The entry a step from the current one lands on, or null when there is none.
 *
 * The one place the ends of the list are decided, read by the transport, by the bar that has to
 * say whether Next can act, and by the end of a chart. A queue of one has no neighbour in
 * either direction whatever repeat says: the chart after the only chart is not a different
 * chart, and a Next that restarted the same one would be a second Previous.
 */
export function queueNeighbour(state: QueueState, step: 1 | -1, repeat: boolean): number | null {
  const count = state.entries.length
  if (count <= 1 || state.index < 0) return null
  const next = state.index + step
  if (next >= 0 && next < count) return next
  if (!repeat) return null
  return step === 1 ? 0 : count - 1
}

/** Where Next and Previous would go from here, for the controls that have to say so. */
export const queueNeighbours: Readable<{ next: number | null; previous: number | null }> = derived(
  [queue, playerRepeat],
  ([$queue, $repeat]) => ({
    next: queueNeighbour($queue, 1, $repeat),
    previous: queueNeighbour($queue, -1, $repeat)
  })
)

/**
 * How far into a chart Previous stops meaning "the one before" and starts meaning "this one
 * again". Three seconds is what every player a user has met does, so it is what a hand expects.
 */
const RESTART_AFTER_MS = 3000

let handle: PreviewHandle | null = null
let unsubs: (() => void)[] = []
let container: HTMLElement | null = null
/** The player bar's own lane, which is where the queue plays. See `registerLane`. */
let lane: HTMLElement | null = null
// Bumped by every open/close so a slow in-flight open can detect it was superseded.
let openToken = 0

/**
 * Registers the DOM container the preview element is appended into.
 *
 * Playback is VIEW-BOUND: `<chart-preview-player>` disposes itself in
 * disconnectedCallback, so its element cannot be moved between parents or
 * survive its viewport unmounting. The controller therefore closes the active
 * preview when the registering viewport unregisters, so navigating away stops
 * playback. This is a documented consequence of the component, not a bug.
 *
 * Registering also flushes any still-open preview up front: Svelte may mount a
 * replacement viewport BEFORE destroying the old one, and in that order the old
 * unregister no-ops on its container guard. Closing here means a stale handle
 * (whose element the DOM already disposed on disconnect) can never survive into
 * the new viewport, regardless of lifecycle ordering.
 */
export function registerViewport(el: HTMLElement): () => void {
  closePreview()
  container = el
  viewportMounted.set(true)
  viewportOwner.set(el)
  return () => {
    // The guard covers the flag too: when the replacement pane registered first, its viewport
    // is the live one, and this must not report it as having given the preview up.
    if (container !== el) return
    closePreview()
    container = null
    viewportMounted.set(false)
    viewportOwner.set(null)
  }
}

/**
 * Registers the player bar's own lane, which is where the queue plays.
 *
 * The answer to what plays the queue when the chart panel is closed or the user is on Settings.
 * Playback is view-bound, so advancing to the next chart needs an element in the document to
 * put it in, and every surface that has one comes and goes with the screen. The bar does not: it
 * is mounted once, outside the view chain, for the life of the window. So it holds a viewport of
 * its own for the queue alone, and a queue that plays there is not interrupted by anything the
 * user navigates to.
 *
 * Separate from `registerViewport` because it is not a surface. Registering it closes nothing,
 * a surface registering does not unregister it, and it is never `viewportOwner`: the two
 * surfaces compete for one slot and this is not in the competition.
 */
export function registerLane(el: HTMLElement): () => void {
  lane = el
  return () => {
    if (lane !== el) return
    // Only what was playing here. A surface's preview is in the surface's element and is not
    // this one's to close.
    if (get(queue).active) closePreview()
    lane = null
  }
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function showError(message: string): void {
  playerError.set(message)
  playerState.set('error')
}

/**
 * Creates the player, puts it in `target` and plays `req`: the part of an open that a surface's
 * preview and a queue entry share.
 *
 * They differ in what happens at the two ends of it, which is what the two callbacks are. A
 * surface's preview that fails says so and stays; a queue entry that fails is stepped over. A
 * surface's preview that ends repeats or stops; a queue entry that ends is followed by the next.
 */
async function start(
  req: PreviewRequest,
  target: HTMLElement,
  token: number,
  hooks: {
    seekPercent?: number
    onState?: (state: string) => void
    onEnded: (h: PreviewHandle) => void
    onFailed: (message: string) => void
  }
): Promise<void> {
  const h = await createPreview()
  if (token !== openToken) {
    // Superseded (or closed) while the player module was loading.
    h.dispose()
    return
  }
  handle = h
  unsubs.push(
    h.onState((state) => {
      playerState.set(state)
      if (state !== 'error') playerError.set(null)
      hooks.onState?.(state)
      // The end of a chart is handled here, on the handle, not in a component: the bar is not
      // the only surface with a transport, and what follows a chart must follow it whichever of
      // them is on screen. `unsubs` is torn down by `closePreview`, so a preview handed back
      // when the rail hides cannot keep looping behind a column that is gone.
      if (state === 'ended') hooks.onEnded(h)
    }),
    h.onError((message) => hooks.onFailed(message)),
    h.onProgress((p) => progress.set(p)),
    h.onVolume((v) => playerVolume.set(v))
  )
  // The container is an empty element Svelte never renders into; appending the
  // player's custom element there is outside Svelte's managed DOM.
  target.appendChild(h.element)

  const volume = get(settings).previewVolume
  playerVolume.set(volume)
  try {
    const map = await h.load({
      source: req.source,
      instrument: req.instrument,
      difficulty: req.difficulty,
      volume,
      // The player takes 0 to 1 here; everything in the app is 0 to 100.
      ...(hooks.seekPercent ? { seekPercent: hooks.seekPercent / 100 } : {}),
      ...(req.animations === undefined ? {} : { animations: req.animations })
    })
    if (token !== openToken) return
    chartMap.set(map)
    await h.play()
  } catch (err) {
    if (token !== openToken) return
    hooks.onFailed(messageOf(err))
  }
}

/** Opens a preview, replacing any existing one. Requires a registered viewport. */
export async function openPreview(req: PreviewRequest): Promise<void> {
  if (!container) throw new Error('Cannot open a preview: no viewport is registered')
  closePreview()
  const token = ++openToken

  nowPlaying.set({
    title: req.title,
    artist: req.artist,
    artUrl: req.artUrl,
    track: req.track
  })
  playerState.set('loading')
  previewHost.set('surface')
  previewInstrument.set(req.instrument)

  await start(req, container, token, {
    onEnded: (h) => {
      if (get(playerRepeat)) play(h)
    },
    onFailed: showError
  })
}

/**
 * Opens the queue's entry at `index` in the player bar's lane.
 *
 * Takes the preview from whichever surface had it, the way one surface takes it from another:
 * the surface is unregistered, its `viewportOwner` goes null, and it finds out by that. Without
 * this a surface would go on believing the chart in the bar was its own, and its Play button
 * would pause a chart it is not showing.
 *
 * `step` is which way the queue was travelling, so a chart that will not load is stepped over
 * in that direction, and `tried` counts the entries stepped over in a row, so a queue in which
 * nothing loads stops after one pass instead of going round for ever under repeat.
 */
async function openEntry(
  index: number,
  opts: { seekPercent?: number; step?: 1 | -1; tried?: number } = {}
): Promise<void> {
  const target = lane
  const entry = get(queue).entries[index]
  if (!target || !entry) return
  const step = opts.step ?? 1
  const tried = opts.tried ?? 0

  release()
  if (container) {
    container = null
    viewportMounted.set(false)
    viewportOwner.set(null)
  }
  const token = ++openToken
  queue.update((q) => ({ ...q, index, active: true, resumeAt: 0 }))
  // The track is not known until the entry has been asked what it would load, which for a
  // library chart is after its files are read. The name is, so the bar says that at once.
  nowPlaying.set({ title: entry.title, artist: entry.artist, artUrl: entry.artUrl, track: '' })
  playerState.set('loading')
  previewHost.set('bar')
  previewInstrument.set(entry.instrument ?? null)

  const failed = (message: string): void => {
    if (token !== openToken) return
    skipFailed(index, message, step, tried)
  }

  try {
    const req = await entry.request()
    if (token !== openToken) return
    nowPlaying.update((now) => (now ? { ...now, track: req.track } : now))
    previewInstrument.set(req.instrument)
    await start(req, target, token, {
      seekPercent: opts.seekPercent,
      onState: (state) => {
        // It plays, so whatever stopped it loading last time has stopped being true.
        if (state === 'playing') forgetFailure(entry.id)
      },
      onEnded: entryEnded,
      onFailed: failed
    })
  } catch (err) {
    failed(messageOf(err))
  }
}

function forgetFailure(id: string): void {
  queue.update((q) => {
    if (!q.failed.has(id)) return q
    const failed = new Map(q.failed)
    failed.delete(id)
    return { ...q, failed }
  })
}

/**
 * A queue entry would not load: say so against the entry, and go on to the next one.
 *
 * Skip, and say so, rather than stop or skip silently. Stopping turns one broken chart in a
 * list of two hundred into a queue that needs a person every time it meets one. Skipping
 * without a word leaves the user wondering where a chart went. So the reason is kept against
 * the entry, where the queue list shows it, and the queue moves on in the direction it was
 * already going.
 *
 * It stops in two cases, both with nothing playing and the queue waiting on the entry that
 * failed: when there is nowhere further to go that way, and when every entry has now been
 * tried in a row and none would load.
 */
function skipFailed(index: number, message: string, step: 1 | -1, tried: number): void {
  const q = get(queue)
  const entry = q.entries[index]
  if (!entry) return
  const failed = new Map(q.failed).set(entry.id, message)
  const next =
    tried + 1 >= q.entries.length ? null : queueNeighbour({ ...q, index }, step, get(playerRepeat))
  if (next === null) {
    release()
    queue.set({ ...q, index, active: false, resumeAt: 0, failed })
    return
  }
  queue.set({ ...q, failed })
  void openEntry(next, { step, tried: tried + 1 })
}

/**
 * The queue's chart ran out: the next one, or the same one again, or nothing.
 *
 * Nothing at the end of the list with repeat off. The last chart stays loaded and ended, so
 * Play starts it again and the bar goes on naming it; a queue that emptied the bar when it
 * finished would lose the user their place for having listened to the end.
 *
 * The next entry is opened on a microtask and not from inside the player's own event. Opening
 * disposes the element that is in the middle of telling us it ended.
 */
function entryEnded(h: PreviewHandle): void {
  const repeat = get(playerRepeat)
  const next = queueNeighbour(get(queue), 1, repeat)
  if (next === null) {
    if (repeat) play(h)
    return
  }
  const token = openToken
  queueMicrotask(() => {
    if (token === openToken) void openEntry(next)
  })
}

/**
 * Plays `entries` as the queue, starting at `start`. The entry point for "play these".
 *
 * Replaces whatever queue there was, and whatever was playing, wherever it was playing: asking
 * for a list is asking for that list now. `start` is clamped into the list, so a caller that
 * passes the index of the row that was clicked cannot start nothing by being off by one.
 *
 * An empty list is refused and changes nothing, and that is what false means: "play these"
 * with nothing in it is not a request to stop, and a view whose filter matched no charts should
 * not silence a queue the user was listening to.
 */
export async function playQueue(entries: readonly QueueEntry[], start = 0): Promise<boolean> {
  if (entries.length === 0) return false
  if (!lane) throw new Error("Cannot play a queue: the player bar's lane is not registered")
  const index = Math.min(entries.length - 1, Math.max(0, Math.trunc(start) || 0))
  queue.set({ entries: [...entries], index, active: false, resumeAt: 0, failed: new Map() })
  await openEntry(index)
  return true
}

/**
 * Plays the queue's entry at `index`, for the queue list. A position with no entry at it is
 * ignored, which `openEntry` does for every caller: there is nothing there to open.
 */
export function playQueueEntry(index: number): void {
  void openEntry(index)
}

/**
 * Empties the queue. Stops what is playing only if the queue was what was playing: a preview
 * the user started by hand on a surface is not part of the queue and outlives it.
 */
export function clearQueue(): void {
  if (get(queue).active) release()
  queue.set(EMPTY_QUEUE)
}

/**
 * The next chart in the queue. A no-op when there is none, which the bar says in advance by
 * disabling the control (see `queueNeighbours`).
 *
 * The same step whether the queue is playing or waiting: from a queue that a hand-played
 * preview interrupted, Next is the entry after the one that was interrupted, and it takes the
 * preview back to the bar.
 */
export function skipNext(): void {
  const next = queueNeighbour(get(queue), 1, get(playerRepeat))
  if (next !== null) void openEntry(next, { step: 1 })
}

/**
 * Previous, which is two things on every player and is both of them here.
 *
 * More than three seconds into a chart it starts that chart again; inside three seconds it goes
 * to the one before. With nothing before it, which is a lone preview, a queue of one and the
 * first entry of a queue that does not repeat, it always starts the chart again, so the control
 * is never drawn live with nothing to do while something is loaded.
 *
 * From a waiting queue it goes back to the queue. If a preview played by hand is what is
 * loaded, that is the entry the queue was on, from its start. If nothing is loaded, it is that
 * entry again when it had already got somewhere, and the one before it when it had not.
 */
export function skipPrevious(): void {
  const q = get(queue)
  const before = queueNeighbour(q, -1, get(playerRepeat))
  if (q.entries.length > 0 && !q.active) {
    if (handle !== null || q.resumeAt > 0 || before === null) void openEntry(q.index)
    else void openEntry(before, { step: -1 })
    return
  }
  const into = get(progress)?.currentMs ?? 0
  if (!q.active || before === null || into > RESTART_AFTER_MS) {
    restart()
    return
  }
  void openEntry(before, { step: -1 })
}

/** Takes the loaded chart back to its start, playing on if it was playing or had ended. */
function restart(): void {
  const h = handle
  if (!h) return
  const state = get(playerState)
  progress.update((p) => (p ? { ...p, percent: 0, currentMs: 0 } : p))
  // The player restarts an ended chart itself when asked to play. Anywhere else a seek leaves
  // it paused, so a chart that was playing has to be told to carry on.
  if (state === 'ended') play(h)
  else if (state === 'playing')
    void h.seek(0).then(
      () => h.play(),
      () => {}
    )
  else void h.seek(0).catch(() => {})
}

/** Plays `h`, reporting a refusal the way every other transport call here does. */
function play(h: PreviewHandle): void {
  void h.play().catch((err: unknown) => {
    playerError.set(err instanceof Error ? err.message : String(err))
    playerState.set('error')
  })
}

/**
 * Plays or pauses what is loaded. With nothing loaded and a queue waiting, it picks the queue
 * back up where it was interrupted, which is what the bar's Play means in that state.
 */
export function togglePlay(): void {
  const h = handle
  if (!h) {
    const q = get(queue)
    // `active` with no handle is an entry still loading: it is already on its way.
    if (q.entries.length > 0 && !q.active) void openEntry(q.index, { seekPercent: q.resumeAt })
    return
  }
  const action = get(playerState) === 'playing' ? h.pause() : h.play()
  void action.catch((err: unknown) => {
    playerError.set(err instanceof Error ? err.message : String(err))
    playerState.set('error')
  })
}

/** Seeks the active preview; `percent` is 0-100. */
export function seekTo(percent: number): void {
  const h = handle
  if (!h) return
  const clamped = Math.min(100, Math.max(0, percent))
  // Optimistic update so the scrubber tracks the click immediately; the next
  // player-progress event overwrites it with the real position.
  progress.update((p) =>
    p ? { ...p, percent: clamped, currentMs: (clamped / 100) * p.totalMs } : p
  )
  void h.seek(clamped).catch(() => {})
}

/**
 * Turns repeat on or off.
 *
 * Turning it on after a chart has already ended starts it again at once. The alternative is a
 * control that lights up and does nothing until the next chart, which is the state the button
 * was pressed to leave. For a queue that ran out on its last chart, "it" is the queue: the first
 * chart starts, which is what repeat would have done had it been on a moment earlier.
 */
export function toggleRepeat(): void {
  const on = !get(playerRepeat)
  playerRepeat.set(on)
  if (!on || !handle || get(playerState) !== 'ended') return
  if (get(queue).active) entryEnded(handle)
  else play(handle)
}

/** Toggles the preview's fullscreen mode; no-op when nothing is playing. */
export function toggleFullscreen(): void {
  handle?.toggleFullscreen()
}

/** Sets the preview volume (0-100); persists to settings unless `persist` is false. */
export function setPlayerVolume(volume: number, opts: { persist?: boolean } = {}): void {
  if (handle) {
    handle.setVolume(volume)
    // Synchronously, rather than waiting for the attribute observer: that only
    // fires when the attribute's value actually changes, and it is async.
    playerVolume.set(volume)
  }
  if (opts.persist === false) return
  void patchSettings({ previewVolume: volume })
}

/**
 * Disposes the active preview and resets every store to the idle state.
 *
 * `playerRepeat` is deliberately not among them: it is a transport mode, not a fact about the
 * chart that just went away, and every navigation runs through here.
 *
 * The queue is not among them either. If its entry was what was loaded, the queue is left
 * waiting on that entry with its position kept, which is what happens when a surface takes the
 * preview to play something by hand: the queue is interrupted, not thrown away, and the bar can
 * pick it up again. Nothing resumes it on its own. A queue that started playing again the
 * moment the chart panel was closed would be sound from nowhere, after the user had just asked
 * for quiet.
 */
export function closePreview(): void {
  const q = get(queue)
  if (q.active) {
    const at = get(playerState) === 'ended' ? 0 : (get(progress)?.percent ?? 0)
    queue.set({ ...q, active: false, resumeAt: at })
  }
  release()
}

/** Disposes the handle and resets the stores that describe it. The queue is left as it is. */
function release(): void {
  openToken++
  for (const unsub of unsubs) unsub()
  unsubs = []
  handle?.dispose()
  handle = null
  nowPlaying.set(null)
  playerState.set('idle')
  progress.set(null)
  playerError.set(null)
  chartMap.set(null)
  playerVolume.set(null)
  previewHost.set(null)
  previewInstrument.set(null)
}
