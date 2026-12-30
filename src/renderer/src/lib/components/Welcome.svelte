<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { get } from 'svelte/store'
  import { encore } from '../stores/bridge'
  import type { Encore } from '../stores/bridge'
  import { settings, welcomeDismissed } from '../stores/settings'
  import { startScan } from '../stores/scan'
  import type { ViewId } from './Sidebar.svelte'

  let { onNavigate }: { onNavigate: (id: ViewId) => void } = $props()

  // Taken off the bridge rather than imported from `src/main/catalog/detect-library`: the
  // renderer's tsconfig does not include src/main, and the IPC method's own return type is the
  // contract this view is written against anyway.
  type Candidate = Awaited<ReturnType<Encore['libraryDetect']>>[number]

  /**
   * What a scan costs, in words, before the user starts one.
   *
   * M13 shrank this by an order of magnitude, and the copy that used to stand here went false in
   * both halves. It said the window would not respond while the scan ran, and put that at about a
   * minute for every 300 charts. That figure came from a 37 s scan of the 207-chart reference
   * library; the same scan now measures 3.9-4.2 s, and the main process blocks in slices of a
   * single chart's parse (10 ms median, 173 ms at worst) rather than for the whole run. Five
   * seconds per 200 charts rounds the measured ~19 ms/chart up to ~25 ms, for headroom on a
   * cold page cache and a slower disk than the one it was measured on. The profile, and why no
   * worker thread was added, are in src/main/catalog/scanner.ts.
   *
   * There is still no spinner here, but the reason it was left out (that an animated one would
   * stall mid-turn and read as a crash) no longer applies at four seconds. Whether one is worth
   * adding is now an ordinary UI question, not something a freeze settles.
   */
  const SCAN_WARNING =
    'It takes about five seconds for every 200 charts, and the window stays usable while it runs.'

  // null until the probe answers. The two branches below say opposite things ("here is your
  // library" / "nothing found"), so neither may render on a guess.
  let detected = $state<Candidate[] | null>(null)
  let busy = $state(false)
  // Which folder is being added, so that with several on offer only the button that was pressed
  // says so. Every button is disabled meanwhile; the others keep their own words.
  let adding = $state<string | null>(null)
  let error = $state<string | null>(null)

  /**
   * Everything the probe found, in the order main sent it: Clone Hero's own songs folder first
   * when there is one, then the folders YARG's settings list.
   *
   * Filtered, because the list is read with `.path` and `.source` below and main's answer is not
   * this view's to trust. An entry that is not a candidate is left out and the rest are offered.
   */
  const candidates = $derived(
    (detected ?? []).filter(
      (found): found is Candidate =>
        typeof found === 'object' && found !== null && typeof found.path === 'string'
    )
  )

  /**
   * How Encore came to know about a folder, in the words under its path.
   *
   * Said for every folder and not only YARG's. One is found by looking where Clone Hero puts
   * its songs and the other by reading a list out of YARG's settings, and a path offered with
   * no word about which reads as Encore having searched the disk, which it did not.
   */
  const SOURCE_LABELS: Record<Candidate['source'], string> = {
    cloneHero: "Clone Hero's songs folder",
    yarg: "From YARG's settings"
  }
  // A candidate from a main that does not say is Clone Hero's: that was the only kind there was.
  const sourceLabel = (found: Candidate): string =>
    SOURCE_LABELS[found.source] ?? SOURCE_LABELS.cloneHero

  const countLabel = (found: Candidate): string => {
    // `chartCount` stopped at the cap, so it is a floor. Printing it as an exact total would be
    // a lie about a library that could be any size above it.
    if (found.countCapped) return `${found.chartCount}+ charts`
    if (found.chartCount === 0) return 'No charts in it yet'
    return `${found.chartCount} ${found.chartCount === 1 ? 'chart' : 'charts'}`
  }

  /** Whether any folder on offer has something to scan, which is when the cost is worth saying. */
  const anyCharts = $derived(candidates.some((found) => found.chartCount > 0))

  onMount(() => {
    void (async () => {
      try {
        detected = await encore().libraryDetect()
      } catch {
        // A probe that threw and a probe that found nothing lead to the same place: the user
        // picks the folder by hand. Reporting the failure would only name a step they did not
        // take and cannot repair.
        detected = []
      }
    })()
  })

  async function useFolder(path: string): Promise<void> {
    if (busy) return
    busy = true
    adding = path
    error = null
    const next = { ...get(settings), libraryFolders: [{ path, isDefault: true }] }
    // Flush the disabled button and its "Scanning" label before anything can block. The IPC
    // round-trip below then yields long enough for the frame to paint, so the message is on
    // screen by the time the scan takes the main thread away.
    await tick()
    try {
      // `settingsSet` directly instead of `patchSettings`: writing to the `settings` store is
      // what closes this view (App swaps in Home), and doing that first would replace the
      // warning above with an empty Home for the whole length of the freeze.
      await encore().settingsSet(next)
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
      busy = false
      return
    }
    try {
      await startScan()
    } finally {
      // The folder is saved either way, so the welcome has done its job; a scan that failed is
      // the catalog's problem to report, not a reason to hold the user here.
      settings.set(next)
      busy = false
    }
  }

  async function chooseFolder(): Promise<void> {
    if (busy) return
    const path = await encore().pickFolder()
    if (!path) return
    await useFolder(path)
  }
</script>

<div class="welcome">
  <div class="card">
    <p class="wordmark">ENCORE</p>
    <h1>Point it at your songs.</h1>
    <p class="lede selectable">
      Encore reads the charts you already have, finds the ones you do not, and fills in the art,
      video and lyrics they are missing.
    </p>

    {#if detected !== null}
      <!-- The heading is the one thing that says which of the two branches you
           are looking at, so it names the region rather than being decoration.
           Both branches use the same id because only one of them ever renders. -->
      <section class="offer" aria-labelledby="welcome-offer">
        {#if candidates.length > 0}
          <h2 id="welcome-offer">FOUND ON THIS COMPUTER</h2>
          <!-- One block per folder, each with its own button, because each is a different
               answer to the question this screen asks. The first is drawn as the offer always
               was; the others sit under a rule with a quieter button, so the screen still has
               one obvious thing to press. With several, each button is named by its folder,
               or a screen reader would list the same three words once per folder. -->
          {#each candidates as found, i (i)}
            <div class="found" class:also={i > 0}>
              <p class="path selectable">{found.path}</p>
              <!-- The dot is spaced by its margin and not by spaces beside it: the compiler
                   trims the whitespace off the ends of an element's text. -->
              <p class="count">
                <span>{sourceLabel(found)}</span><span class="dot" aria-hidden="true">·</span><span
                  >{countLabel(found)}</span
                >
              </p>
              {#if i === 0 && anyCharts}
                <p class="warn">
                  {candidates.length === 1
                    ? 'Adding it starts a one-time scan of every chart in the folder.'
                    : 'Adding a folder starts a one-time scan of every chart in it.'}
                  {SCAN_WARNING}
                </p>
              {/if}
              <button
                class={i === 0 ? 'btn-primary' : 'ghost'}
                disabled={busy}
                aria-label={candidates.length > 1 ? `Use ${found.path}` : undefined}
                onclick={() => void useFolder(found.path)}
              >
                {busy && adding === found.path ? 'Scanning…' : 'Use this folder'}
              </button>
            </div>
          {/each}
          {#if candidates.length > 1}
            <p class="more">The others can be added in Settings afterwards.</p>
          {/if}
        {:else}
          <!-- Named for the step the user takes next, not for what the probe failed to find.
               Nothing has gone wrong here: the folder is somewhere this machine does not keep
               it, which is ordinary, and a heading reading NO CLONE HERO FOLDER FOUND made the
               one screen a new user cannot avoid open on a failure. -->
          <h2 id="welcome-offer">CHOOSE YOUR SONGS FOLDER</h2>
          <p class="warn">
            Encore looked where Clone Hero keeps its songs by default and it is not there. Point it
            at yours, which starts a one-time scan of every chart in it. {SCAN_WARNING}
          </p>
          <button class="btn-primary" disabled={busy} onclick={() => void chooseFolder()}>
            {busy ? 'Scanning…' : 'Choose a folder'}
          </button>
        {/if}
        <!-- The user pressed a button and it failed; this line is the whole
             report. role="alert" so it is not left for them to notice. -->
        {#if error}
          <p class="err" role="alert">Encore could not save that folder: {error}</p>
        {/if}
      </section>
    {/if}

    <div class="past">
      <!-- Dismissing before navigating is what keeps Home from throwing this view back up when
           the user clicks it in the sidebar. It lasts the session only; see welcomeDismissed. -->
      <button
        class="ghost"
        onclick={() => {
          welcomeDismissed.set(true)
          onNavigate('browse')
        }}>Explore charts instead</button
      >
      <span class="hint">Browsing needs no folder; downloading one does.</span>
    </div>
  </div>
</div>

<style>
  /* Scrolls, and centres with the card's own margin and not `align-items`. With one folder
     found the card is shorter than any window and the two are the same picture. With four it is
     taller than the smallest window, and a card centred by its container overflows equally off
     both ends, where the top half cannot be scrolled to. An auto margin gives up the centring
     instead of the top. */
  .welcome {
    height: 100%;
    display: flex;
    justify-content: center;
    padding: 24px;
    overflow-y: auto;
  }
  .card {
    width: min(460px, 100%);
    display: flex;
    flex-direction: column;
    gap: 14px;
    margin: auto 0;
  }
  /* The name, set as the app's own micro-caps rather than as a heading: the heading is the thing
     the screen is asking for, and a wordmark competing with it at the same size would make the
     first screen say "Encore" louder than it says what to do. */
  .wordmark {
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    font-weight: 500;
    letter-spacing: var(--ls-caps);
    line-height: var(--lh-tight);
    color: var(--accent-text);
    margin-bottom: -8px;
  }
  h1 {
    font-size: var(--fs-display);
    font-weight: 700;
    line-height: var(--lh-display);
    letter-spacing: var(--ls-tight);
  }
  .lede {
    font-size: var(--fs-body);
    color: var(--text-2);
    line-height: var(--lh-prose);
  }
  /* Same mono micro-caps as Settings' section heads and Home's row heads. */
  h2 {
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    font-weight: 500;
    letter-spacing: var(--ls-caps);
    color: var(--text-3);
    margin-bottom: 10px;
  }
  /* A card on the elevation scale's card step, which is what it is: the one block on this screen
     that is lifted off the window rather than printed on it. The ground scale alone does not
     separate two planes this close together. */
  .offer {
    background: var(--surface-1);
    border: 1px solid var(--hairline);
    border-radius: var(--radius);
    box-shadow: var(--elev-2);
    padding: 14px 16px 16px;
  }
  .path {
    font-family: var(--font-mono);
    font-size: var(--fs-secondary);
    color: var(--text-1);
    overflow-wrap: anywhere;
  }
  .count {
    font-family: var(--font-mono);
    font-size: var(--fs-secondary);
    color: var(--text-3);
    margin-top: 3px;
  }
  /* One character each side, which in this face is exactly the space a typed one would be. */
  .count .dot {
    margin: 0 1ch;
  }
  /* A second or third folder: the same block under a rule, set off from the offer above it. */
  .found.also {
    margin-top: 14px;
    padding-top: 12px;
    border-top: 1px solid var(--hairline);
  }
  .found.also .ghost {
    margin-top: 10px;
  }
  .more {
    font-size: var(--fs-caption);
    color: var(--text-3);
    margin-top: 12px;
  }
  .warn {
    font-size: var(--fs-secondary);
    color: var(--text-2);
    line-height: var(--lh-prose);
    margin-top: 10px;
  }
  .err {
    font-size: var(--fs-secondary);
    color: var(--accent-hi);
    margin-top: 10px;
  }
  .btn-primary {
    margin-top: 12px;
    border: 0;
    border-radius: var(--radius-sm);
    background: var(--accent-grad);
    color: var(--on-accent);
    font-weight: 600;
    font-size: var(--fs-secondary);
    font-family: var(--font-ui);
    padding: 6px 14px;
    cursor: pointer;
    transition: filter var(--t-fast) var(--ease);
  }
  .btn-primary:hover:not(:disabled) {
    filter: brightness(1.12);
  }
  .btn-primary:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .past {
    display: flex;
    align-items: baseline;
    gap: 10px;
    flex-wrap: wrap;
  }
  .ghost {
    background: var(--surface-2);
    border: 1px solid var(--hairline);
    border-radius: var(--radius-sm);
    color: var(--text-2);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    padding: 4px 11px;
    cursor: pointer;
    transition:
      color var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .ghost:hover {
    color: var(--text-1);
    border-color: var(--border-hover);
  }
  .hint {
    font-size: var(--fs-caption);
    color: var(--text-3);
  }
</style>
