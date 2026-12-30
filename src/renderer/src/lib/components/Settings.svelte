<script lang="ts">
  import { onMount } from 'svelte'
  import { settings, patchSettings } from '../stores/settings'
  import { openTour } from '../stores/tour'
  import { assetJobs } from '../stores/assets'
  import {
    appUpdate,
    checkAppUpdate,
    downloadAppUpdate,
    installAppUpdate,
    refreshAppUpdate
  } from '../stores/app-update'
  import { openOfferedWhatsNew, openWhatsNew } from '../stores/whats-new'
  import { encore } from '../stores/bridge'
  import { formatBytes } from '../../../../shared/format'
  import { APP_VERSION } from '../../../../shared/constants'
  import { resolveChartFolderName } from '../../../../shared/naming'
  import { describeScoreFolder, type ScoreFolderReport } from '../../../../shared/score-folder'
  import {
    GAME_PATH_KEY,
    describeGameExecutable,
    type GameExecutableReport,
    type GameId
  } from '../../../../shared/game-launch'
  import { ALL_GAMES } from '../stores/games'
  import {
    EXPLORE_LAYOUTS,
    INTERFACE_SIZES,
    THEMES,
    type ExploreLayout,
    type InterfaceSize,
    type Theme
  } from '../../../../shared/settings-defaults'
  import { exploreLayoutOf, themeOf } from '../appearance'
  import Icon from './Icon.svelte'

  interface SidecarStatus {
    installed: boolean
    version: string | null
    path: string
  }

  /** What a value field draws before main has answered. Neither a state nor a verdict. */
  const NONE = '—'

  // ── the section list ───────────────────────────────────────────────────────
  /**
   * The six sections, in the order the list and the page both draw them.
   *
   * Named for what somebody came here to do, not for the subsystem that owns the value. The two
   * video tools sit under Downloads because fetching and converting a video background is part
   * of downloading, and the score folder sits under Game because it is Clone Hero's own folder.
   */
  const SECTIONS = [
    { id: 'library', name: 'Library' },
    { id: 'downloads', name: 'Downloads' },
    { id: 'game', name: 'Game' },
    { id: 'appearance', name: 'Appearance' },
    { id: 'updates', name: 'Updates' },
    { id: 'advanced', name: 'Advanced' }
  ] as const
  type SectionId = (typeof SECTIONS)[number]['id']

  let scroller = $state<HTMLElement | null>(null)
  let active = $state<SectionId>('library')

  /**
   * The section a press on the list asked for, and where the page came to rest for it.
   *
   * The last sections are shorter than the pane, so the page runs out of scroll before their
   * heading reaches the top and a rule reading the scroll position alone would light the section
   * above the one that was pressed. A press therefore decides the lit row itself, and holds it
   * for as long as the page stays where that press left it. The first scroll away from there
   * hands the row back to the position.
   *
   * A position and not a timer or a scrollend event: the jump is immediate, so the resting place
   * is known in the same task that asked for it, and nothing here can be early or late.
   */
  let pinnedAt: number | null = null

  // How far above the pane's top edge a heading may still be while its section counts as the
  // one being read. Without it a section lights only once its heading has scrolled out of view.
  const SPY_LEAD = 24

  const sectionEl = (id: SectionId): HTMLElement | null =>
    scroller?.querySelector<HTMLElement>(`[data-section="${id}"]`) ?? null

  function sectionInView(): SectionId {
    if (!scroller) return active
    const top = scroller.scrollTop
    // The end of the page belongs to the last section however short it is. Only once the page
    // has moved at all: a pane tall enough to show everything is at its end before any scroll.
    if (top > 0 && top + scroller.clientHeight >= scroller.scrollHeight - 1) {
      return SECTIONS[SECTIONS.length - 1].id
    }
    let current: SectionId = SECTIONS[0].id
    for (const { id } of SECTIONS) {
      const el = sectionEl(id)
      if (el && el.offsetTop - SPY_LEAD <= top) current = id
    }
    return current
  }

  function onScroll(): void {
    if (!scroller) return
    if (pinnedAt !== null && Math.abs(scroller.scrollTop - pinnedAt) <= 1) return
    pinnedAt = null
    active = sectionInView()
  }

  function goTo(id: SectionId): void {
    const el = sectionEl(id)
    if (scroller && el) {
      scroller.scrollTop = el.offsetTop
      // Read back, because the pane clamps: the last section asks for more scroll than exists.
      pinnedAt = scroller.scrollTop
      // The heading takes focus so the next Tab lands inside the section that was asked for and
      // not on the row after the one that was pressed. The scroll is already done.
      el.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true })
    }
    active = id
  }

  // ── paths as values ────────────────────────────────────────────────────────
  /**
   * The user's home directory, read off a path main built from its own profile.
   *
   * The renderer is not told where home is. The sidecar path is: it is Electron's userData
   * directory with a file name on the end, and userData sits under the home directory on every
   * platform Encore ships for. So the leading `/home/name`, `/Users/name` or `C:\Users\name` of
   * that path is the home directory, and a library path is shortened only when it starts with
   * exactly that. A path under somebody else's home is left whole, which a rule matching any
   * `/home/name` would get wrong.
   *
   * Null when the sidecar path has no such shape, which is what a userData moved somewhere else
   * looks like. Every path is then drawn in full: longer, and still true.
   */
  function homeOf(anchor: unknown): string | null {
    if (typeof anchor !== 'string') return null
    const m = /^(?:\/home\/[^/]+|\/Users\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)/.exec(anchor)
    return m ? m[0] : null
  }

  function shortPath(path: string, home: string | null): string {
    if (home === null) return path
    if (path === home) return '~'
    const sep = home.includes('\\') ? '\\' : '/'
    return path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path
  }

  /**
   * A path cut after each separator, one piece per folder.
   *
   * A long path wraps instead of being cut short, and the place to wrap it is between folders.
   * The engine does not offer that on its own: it breaks at the space inside "Clone Hero" sooner
   * than at the slash after it, will not break between a slash and a digit, and never breaks
   * after a backslash. So each piece is drawn as a box of its own, which the line may break
   * around and not inside. Only a single folder name longer than the whole field is broken
   * inside, because the alternative is to push the page sideways. The pieces add no character,
   * so what is selected and copied is the path.
   */
  const pathPieces = (path: string): string[] => path.split(/(?<=[\\/])/)

  // ── folder management ──────────────────────────────────────────────────────
  const addFolder = async (): Promise<void> => {
    const path = await encore().pickFolder()
    if (!path) return
    const folders = [...$settings.libraryFolders]
    if (folders.some((f) => f.path === path)) return
    folders.push({ path, isDefault: folders.length === 0 })
    await patchSettings({ libraryFolders: folders })
  }

  /**
   * The folder whose Remove has been pressed once, or null.
   *
   * Removing a folder deletes nothing on disk, and it is still the setting with the widest
   * reach: every chart under the folder leaves the catalog on the next scan, and Encore refuses
   * to write to any of them from then on. That used to be a standing paragraph under the list.
   * It is said here instead, when Remove is pressed and before anything is written, which is the
   * only moment anybody needs it.
   */
  let removing = $state<string | null>(null)

  const removeFolder = async (path: string): Promise<void> => {
    if (removing !== path) {
      removing = path
      return
    }
    removing = null
    let folders = $settings.libraryFolders.filter((f) => f.path !== path)
    if (folders.length && !folders.some((f) => f.isDefault)) {
      folders = folders.map((f, i) => ({ ...f, isDefault: i === 0 }))
    }
    await patchSettings({ libraryFolders: folders })
  }

  /** Where downloads go once `path` is removed, when removing it moves them. Null otherwise. */
  function downloadsMoveTo(path: string): string | null {
    const leaving = $settings.libraryFolders.find((f) => f.path === path)
    if (!leaving?.isDefault) return null
    return $settings.libraryFolders.find((f) => f.path !== path)?.path ?? null
  }

  const setDefault = async (path: string): Promise<void> => {
    await patchSettings({
      libraryFolders: $settings.libraryFolders.map((f) => ({ ...f, isDefault: f.path === path }))
    })
  }

  // ── Clone Hero's score folder ──────────────────────────────────────────────
  /**
   * Where Encore reads Clone Hero's score files, and the user's own answer when the search is
   * wrong.
   *
   * Only the Linux location has ever been seen; Windows and macOS follow Unity's convention and
   * nobody has confirmed them, and a portable install or a game on a second drive is in neither
   * place. So the folder Encore is reading is on screen in every state, beside what it found
   * there: a user can see where Encore is looking before deciding whether to point it somewhere
   * else.
   *
   * A chosen folder is checked before it is stored, and a folder with no score files in it is
   * refused with what was looked for and what was there. Storing it and saying nothing is the
   * failure this whole setting exists to prevent, and it would look exactly like the bug it is
   * meant to fix.
   */
  let scoreFolder = $state<ScoreFolderReport | null>(null)
  let scoreFolderError = $state<string | null>(null)

  /**
   * How many plays the score files hold, or null when that is not known.
   *
   * The lifetime channel's totals, asked for with an empty list of charts so that it answers
   * with the totals and no rows. Null covers a bridge without the channel and an answer without
   * the figure, and the row then says Found without a count, which is still true.
   */
  let scorePlays = $state<number | null>(null)

  // Asks about the folder in use, whether that is the user's or the search's. Main answers from
  // the watcher, so this is where Encore is reading, not where it would read if restarted.
  async function loadScoreFolder(): Promise<void> {
    scoreFolder = await encore().scoreFolderReport('')
  }

  async function loadScorePlays(): Promise<void> {
    try {
      const answer = await encore().playLifetime([])
      const plays: unknown = answer?.totals?.lifetimePlays
      scorePlays = typeof plays === 'number' ? plays : null
    } catch {
      scorePlays = null
    }
  }

  const chooseScoreFolder = async (): Promise<void> => {
    const path = await encore().pickFolder()
    if (!path) return
    const report = await encore().scoreFolderReport(path)
    if (!report.usable) {
      // Refused, not stored. The message names the four files and what the folder held instead.
      scoreFolderError = describeScoreFolder(report)
      return
    }
    scoreFolderError = null
    // The count belongs to the folder being left. Main reads the new one after the setting is
    // stored and says so with a play event, which is what fills this in again.
    scorePlays = null
    await patchSettings({ scoreFolder: path })
    await loadScoreFolder()
  }

  const clearScoreFolder = async (): Promise<void> => {
    scoreFolderError = null
    scorePlays = null
    await patchSettings({ scoreFolder: '' })
    await loadScoreFolder()
  }

  /**
   * The state of the folder in a few words. What was looked for and what was found instead is
   * the refusal's to say, at the moment a folder is refused.
   */
  const scoreState = $derived.by(() => {
    if (scoreFolder === null) return NONE
    if (scoreFolder.folder === null) return 'No known location'
    if (!scoreFolder.exists) return 'Folder not found'
    if (!scoreFolder.usable) {
      return scoreFolder.quarantined.length > 0 ? 'No readable score files' : 'No score files'
    }
    if (scorePlays === null) return 'Found'
    return `Found · ${scorePlays.toLocaleString()} ${scorePlays === 1 ? 'play' : 'plays'}`
  })

  // ── the games themselves ───────────────────────────────────────────────────
  /**
   * The programs the launch controls start: Clone Hero and YARG, one row each.
   *
   * There is no probe behind these, which is what makes them different from every other path in
   * this view. Encore knows where the songs are because the user named a folder it scans, and it
   * knows where the score files are because the game writes them to a fixed place per platform.
   * An executable is wherever its owner installed it: Steam, an extracted zip, an AppImage in a
   * downloads folder, a folder the YARC Launcher named after an identifier. So the only honest
   * starting state is empty, and the only way out of it is for the user to say.
   *
   * A chosen path is checked before it is stored, on the same terms the score folder is and for
   * the same reason: an AppImage with no execute bit, or a folder picked instead of the program
   * inside it, would be stored happily and then turn Launch into a button that never works.
   *
   * One of everything per game, keyed by the game, and one set of functions that take it. The
   * two rows are the same row, and a second copy of this block for YARG would be free to drift
   * from the first in exactly the place that matters, which is the refusal.
   */
  let gameExe = $state<Record<GameId, GameExecutableReport | null>>({ cloneHero: null, yarg: null })
  let gameExeError = $state<Record<GameId, string | null>>({ cloneHero: null, yarg: null })

  // Asks about whatever is stored, so the row describes where Encore would actually look rather
  // than what was true when the path was chosen.
  async function loadGameExe(game: GameId): Promise<void> {
    gameExe[game] = await encore().gameExecutable('', game)
  }

  const chooseGameExe = async (game: GameId): Promise<void> => {
    const path = await encore().pickExecutable()
    if (!path) return
    const report = await encore().gameExecutable(path, game)
    if (!report.usable) {
      // Refused, not stored. The message says what was wrong with the path that was picked.
      gameExeError[game] = describeGameExecutable(report)
      return
    }
    gameExeError[game] = null
    await patchSettings({ [GAME_PATH_KEY[game]]: path })
    await loadGameExe(game)
  }

  const clearGameExe = async (game: GameId): Promise<void> => {
    gameExeError[game] = null
    await patchSettings({ [GAME_PATH_KEY[game]]: '' })
    await loadGameExe(game)
  }

  /**
   * What is wrong with a stored path, when something is: the file was moved, or lost its
   * execute bit, since it was chosen. Null while it is usable, unset, or not yet known.
   *
   * Skipped while a refusal is showing. That is about the path just picked, this is about the
   * one still stored, and two messages under one row would not say which is which.
   */
  const gameExeProblem = (game: GameId): string | null => {
    const report = gameExe[game]
    return report !== null &&
      report.supported &&
      report.path !== '' &&
      !report.usable &&
      !gameExeError[game]
      ? describeGameExecutable(report)
      : null
  }

  // ── the folder a download lands in ─────────────────────────────────────────
  /**
   * The template as it is being typed, which feeds the example and nothing else.
   *
   * The stored value is still written on `change`, exactly as it was before the example existed.
   * Moving the write to `input` would put a row on disk on every keystroke and would store the
   * half-typed template of anyone who walked away mid-edit. Null means nothing has been typed
   * this visit, so the example reads what is stored.
   */
  let templateDraft = $state<string | null>(null)

  const folderNameExample = $derived(
    resolveChartFolderName(templateDraft ?? $settings.chartFolderName, {
      artist: 'Rush',
      name: 'YYZ',
      charter: 'Harmonix'
    })
  )

  // The queue appends `.sng` itself when that is the download format (downloads/download.ts), so
  // an example that stopped at the folder name would name something the user will not find.
  const downloadExample = $derived(
    $settings.downloadFormat === 'sng' ? `${folderNameExample}.sng` : folderNameExample
  )

  // ── appearance ─────────────────────────────────────────────────────────────
  /**
   * What each choice is called on its button.
   *
   * Keyed by the stored value, so adding a fourth theme to the list without naming it here does
   * not compile. The words are the design's, and they are names and not descriptions: what
   * Midnight looks like is answered by pressing it, which costs nothing and can be pressed back.
   */
  const THEME_NAMES: Record<Theme, string> = {
    violet: 'Violet',
    midnight: 'Midnight',
    light: 'Light'
  }
  const SIZE_NAMES: Record<InterfaceSize, string> = {
    compact: 'Compact',
    default: 'Default',
    large: 'Large'
  }
  const LAYOUT_NAMES: Record<ExploreLayout, string> = { list: 'List', grid: 'Grid' }

  // Read through the same two functions the applier reads through, so the button that is lit is
  // the theme that is drawn even for a record that predates the field.
  const theme = $derived(themeOf($settings))
  const exploreLayout = $derived(exploreLayoutOf($settings))
  const interfaceSize = $derived<InterfaceSize>(
    INTERFACE_SIZES.includes($settings.interfaceSize) ? $settings.interfaceSize : 'default'
  )

  // ── sidecar tools ──────────────────────────────────────────────────────────
  let ytdlpStatus = $state<SidecarStatus | null>(null)
  let ffmpegStatus = $state<SidecarStatus | null>(null)

  async function loadSidecarStatus(): Promise<void> {
    const [yt, ff] = await Promise.all([
      encore().sidecarStatus('ytdlp'),
      encore().sidecarStatus('ffmpeg')
    ])
    ytdlpStatus = yt as SidecarStatus
    ffmpegStatus = ff as SidecarStatus
  }

  const home = $derived(homeOf(ytdlpStatus?.path))

  // Derived: is either sidecar job currently running?
  const ytdlpJob = $derived($assetJobs.get('sidecar:ytdlp'))
  const ytdlpRunning = $derived(ytdlpJob?.status === 'running')
  const ytdlpPercent = $derived(ytdlpJob?.percent ?? null)
  const ffmpegJob = $derived($assetJobs.get('sidecar:ffmpeg'))
  const ffmpegRunning = $derived(ffmpegJob?.status === 'running')
  const ffmpegPercent = $derived(ffmpegJob?.percent ?? null)

  /**
   * A tool's state in a few words. Four of them, not two: a binary that is on disk but did not
   * answer the version probe (it exited non-zero, printed nothing, or ran past the probe's
   * timeout and was killed) is installed and has no version, and calling that Not installed
   * would put the one thing it certainly is not beside an Update button that only appears
   * because it is installed.
   */
  function toolState(
    status: SidecarStatus | null,
    running: boolean,
    percent: number | null
  ): string {
    if (running) return percent !== null ? `Installing · ${percent}%` : 'Installing…'
    if (status === null) return NONE
    if (!status.installed) return 'Not installed'
    return status.version ? status.version : 'Version unknown'
  }

  // Refresh status display after a sidecar job completes. Only refresh when a
  // running job was observed during this mount. A stale 'done' entry left in
  // the store from a previous visit would otherwise trigger a redundant fetch.
  let sawYtdlpRunning = false
  $effect(() => {
    if (ytdlpJob?.status === 'running') {
      sawYtdlpRunning = true
    } else if (ytdlpJob?.status === 'done' && sawYtdlpRunning) {
      sawYtdlpRunning = false
      void loadSidecarStatus()
    }
  })
  let sawFfmpegRunning = false
  $effect(() => {
    if (ffmpegJob?.status === 'running') {
      sawFfmpegRunning = true
    } else if (ffmpegJob?.status === 'done' && sawFfmpegRunning) {
      sawFfmpegRunning = false
      void loadSidecarStatus()
    }
  })

  // Both errors surface here rather than in a console nobody reads: an install that fails its
  // pinned-hash check is exactly the case where silence is worst.
  let toolError = $state<string | null>(null)

  async function runSidecarJob(job: Promise<void>): Promise<void> {
    toolError = null
    try {
      await job
    } catch (err) {
      toolError = err instanceof Error ? err.message : String(err)
    }
    await loadSidecarStatus()
  }

  const installYtdlp = (): Promise<void> => runSidecarJob(encore().sidecarInstall('ytdlp'))
  const updateYtdlp = (): Promise<void> => runSidecarJob(encore().sidecarUpdate('ytdlp'))
  const installFfmpeg = (): Promise<void> => runSidecarJob(encore().sidecarInstall('ffmpeg'))
  const updateFfmpeg = (): Promise<void> => runSidecarJob(encore().sidecarUpdate('ffmpeg'))

  // ── Encore's own updates ───────────────────────────────────────────────────
  /**
   * The row that says whether a newer Encore exists, and the controls that act on it.
   *
   * `status` is main's, not this component's. The check runs once at startup, from main, and its
   * answer survives navigating away and back, so mounting reads it rather than starting a second
   * one. A check the user asks for is the only thing here that touches the network.
   */
  const status = $derived($appUpdate)
  const updateState = $derived($appUpdate?.state ?? { kind: 'idle' as const })
  const updateBusy = $derived(updateState.kind === 'checking' || updateState.kind === 'downloading')

  /**
   * The update's state in a few words, in the same field the two tools use for theirs.
   *
   * Every state has a line, including the one before main has answered, which draws the same
   * placeholder the tool rows do. That state is neither up to date nor out of date, and a view
   * opened in the first moment of a session is genuinely in it.
   *
   * Ready says what applies it. Nothing has changed on disk that the user can see yet, and a
   * line reading only that the update is ready would leave them waiting for it to happen.
   */
  const updateStatusLine = $derived.by(() => {
    if (status === null) return NONE
    const running = status.currentVersion === '' ? '' : `${status.currentVersion} · `
    switch (updateState.kind) {
      case 'checking':
        return 'Checking…'
      case 'current':
        return `${running}up to date`
      case 'available':
        return `${updateState.version} available`
      case 'downloading':
        return updateState.percent !== null
          ? `Downloading · ${updateState.percent}%`
          : 'Downloading…'
      case 'ready':
        return `${updateState.version} ready · restart to install`
      case 'error':
        return `${running}check failed`
      default:
        return status.currentVersion === '' ? NONE : status.currentVersion
    }
  })

  const updateError = $derived(updateState.kind === 'error' ? updateState.message : null)

  // ── undo history ───────────────────────────────────────────────────────────
  /**
   * How much disk the undo store is using, and the one control that reclaims it.
   *
   * Every issue fix copies aside what it replaces so it can be undone, and those copies are kept
   * until the user says otherwise, with no expiry, no rotation and no "last N". That is only an
   * honest default if the cost is visible and the user can act on it, which is what this row
   * is. The measured worst case on a real library is about half a gigabyte to make every
   * repairable chart reversible, so the usual answer to seeing this number will be to leave it
   * alone.
   *
   * Undoing a specific repair lives in Health, beside the repairs. This is the housekeeping
   * half: what it costs, and how to stop paying it.
   */
  let backupCount = $state(0)
  let backupBytes = $state(0)
  let clearArmed = $state(false)
  let clearing = $state(false)

  async function loadBackups(): Promise<void> {
    try {
      const { backups, totalBytes } = await encore().backupsList()
      backupCount = backups.length
      backupBytes = totalBytes
    } catch {
      // Left at zero, which draws the "nothing to clear" state. A failed listing must not put a
      // Clear button in front of a user over a store whose contents are unknown.
      backupCount = 0
      backupBytes = 0
    }
  }

  /**
   * Two presses, not a dialog.
   *
   * Clearing is the only thing in Encore that makes an already-completed repair permanent, and it
   * cannot itself be undone. The second press is on a button that has changed its own label to say
   * what it will do, beside a line saying what that costs, which is the smallest confirmation
   * that still stops a mis-click.
   */
  async function clearBackups(): Promise<void> {
    if (!clearArmed) {
      clearArmed = true
      return
    }
    clearing = true
    try {
      await encore().backupsClear()
    } finally {
      clearing = false
      clearArmed = false
      await loadBackups()
    }
  }

  onMount(() => {
    void loadSidecarStatus()
    void loadBackups()
    void loadScoreFolder()
    void loadScorePlays()
    for (const game of ALL_GAMES) void loadGameExe(game.id)
    // A read of what main already concluded, not a second check, and not the only caller of it:
    // App subscribes at launch and reads once there, which is what makes the launch prompt a
    // launch prompt. Asking GitHub again on every visit to this view would spend a request to be
    // told the same thing.
    void refreshAppUpdate()
    // Main sends this after it has read a newly chosen score folder, and after every play it
    // watches, so the count beside Found follows both without this view polling for either.
    try {
      return encore().onPlayRecorded(() => void loadScorePlays())
    } catch {
      // A bridge without the event. The count is then whatever it was when the view opened.
      return undefined
    }
  })
</script>

<!-- A path, in the recessed field every value here is drawn in: home as `~`, one piece per
     folder so it wraps between folders, and the whole path on hover for when it was shortened.
     No whitespace between the pieces, because any would be drawn as a space inside the path. -->
{#snippet pathValue(full: string)}
  <span class="value path" title={full}
    >{#each pathPieces(shortPath(full, home)) as piece, i (i)}<span class="piece">{piece}</span
      >{/each}</span
  >
{/snippet}

<!--
  A list of sections down the left and plain rows on the right: a name, at most one line under
  it, and the control at the end of the row.

  What is not on the page is the reasoning. Why a folder with no score files is refused, why
  Encore does not look for the game, what removing a folder costs: each of those is said by the
  control it belongs to, at the moment it applies, as a refusal or a confirmation. Standing text
  under every setting made the page a manual, and a manual is not read by somebody who came to
  change one thing.
-->
<div class="settings selectable">
  <div class="frame">
    <div class="side">
      <h1>Settings</h1>
      <!-- Buttons and not links: there is no address to go to, and the window hands any link it
           is asked to open to the system browser. Each is named with "settings" on the end
           because the sidebar already has a Library and a Downloads, and two controls with one
           name are one too many for anybody finding them by name. -->
      <nav class="sections" aria-label="Settings sections">
        {#each SECTIONS as section (section.id)}
          <button
            type="button"
            class="section-link"
            aria-label="{section.name} settings"
            aria-current={active === section.id ? 'true' : undefined}
            onclick={() => goTo(section.id)}
          >
            {section.name}
          </button>
        {/each}
      </nav>
    </div>

    <!-- The page scrolls here and not in the shell's pane, so the list beside it stays where
         it is without being pinned, and the scroll position this reads is its own. -->
    <div class="content" bind:this={scroller} onscroll={onScroll}>
      <div class="column">
        <!-- Every section is labelled by its own visible heading. A <section> with no
             accessible name is not a landmark, so without these the page is one flat list of
             controls. The heading can take focus, and only from the list beside it. -->
        <section class="group" data-section="library" aria-labelledby="settings-library">
          <h2 id="settings-library" tabindex="-1">Library</h2>

          <div class="row">
            <div class="row-text">
              <span class="row-label">Song folders</span>
              <p class="hint">
                {#if $settings.libraryFolders.length === 0}
                  Add your Clone Hero Songs folder. Scans and downloads need one.
                {:else}
                  Encore scans these. Downloads go to the marked one.
                {/if}
              </p>
            </div>
            <div class="row-end">
              <button type="button" class="btn" onclick={() => void addFolder()}>
                <Icon name="plus" size={14} />Add folder
              </button>
            </div>
          </div>

          {#if $settings.libraryFolders.length > 0}
            <!-- The radios already share a `name`, which makes them one group to the browser but
                 leaves the group itself unnamed to a screen reader, which would announce "radio
                 button, 1 of 3" with no idea what is being chosen. -->
            <div class="folders" role="radiogroup" aria-label="Default download folder">
              {#each $settings.libraryFolders as folder (folder.path)}
                {@const armed = removing === folder.path}
                {@const next = armed ? downloadsMoveTo(folder.path) : null}
                <div class="folder">
                  <!-- A real radio drawn as a mark. The path is in its name because it is the
                       only thing that tells one of these from the next. -->
                  <label class="mark">
                    <input
                      type="radio"
                      name="default"
                      checked={folder.isDefault}
                      onchange={() => void setDefault(folder.path)}
                      aria-label="Download to {folder.path}"
                    />
                    <span>{folder.isDefault ? 'Downloads here' : 'Download here'}</span>
                  </label>
                  <span class="path-cell">{@render pathValue(folder.path)}</span>
                  {#if armed}
                    <button type="button" class="btn ghost" onclick={() => (removing = null)}>
                      Cancel
                    </button>
                  {/if}
                  <!-- One button for both presses, so the second lands where the first did and
                       a keyboard user is not left on a control that has gone. -->
                  <button
                    type="button"
                    class="btn ghost destructive"
                    class:armed
                    aria-label={armed ? `Remove folder ${folder.path}` : `Remove ${folder.path}`}
                    aria-describedby={armed ? 'remove-folder-warning' : undefined}
                    onclick={() => void removeFolder(folder.path)}
                  >
                    {armed ? 'Remove folder' : 'Remove'}
                  </button>
                </div>
                {#if armed}
                  <p class="warning" id="remove-folder-warning" role="status">
                    The files stay on disk. Encore stops scanning this folder and will not write to
                    the charts in it.
                    {#if next !== null}
                      Downloads go to {shortPath(next, home)} instead.
                    {:else if $settings.libraryFolders.length === 1}
                      Scans and downloads need a folder.
                    {/if}
                  </p>
                {/if}
              {/each}
            </div>
          {/if}
        </section>

        <section class="group" data-section="downloads" aria-labelledby="settings-downloads">
          <h2 id="settings-downloads" tabindex="-1">Downloads</h2>

          <div class="row">
            <div class="row-text">
              <label class="row-label" for="download-concurrency">Parallel downloads</label>
              <p class="hint">Applies after a restart.</p>
            </div>
            <div class="row-end">
              <input
                id="download-concurrency"
                class="field count"
                type="number"
                min="1"
                max="8"
                value={$settings.downloadConcurrency}
                onchange={(e) => {
                  const v = Math.min(8, Math.max(1, Number(e.currentTarget.value) || 1))
                  e.currentTarget.value = String(v)
                  void patchSettings({ downloadConcurrency: v })
                }}
              />
            </div>
          </div>

          <div class="row">
            <div class="row-text">
              <label class="row-label" for="chart-folder-name">Folder name template</label>
              <p class="hint">Fills in {'{artist}'}, {'{name}'} and {'{charter}'}.</p>
            </div>
            <!-- The template is the most opaque control in this view: it is written in a syntax,
                 and what it produces is a name on disk nobody sees until a download has finished.
                 The field under it is that name, on the settings the queue would run with. -->
            <div class="row-end stacked">
              <input
                id="chart-folder-name"
                type="text"
                class="field wide"
                value={$settings.chartFolderName}
                oninput={(e) => (templateDraft = e.currentTarget.value)}
                onchange={(e) => {
                  templateDraft = e.currentTarget.value
                  void patchSettings({ chartFolderName: e.currentTarget.value })
                }}
              />
              <p class="example">
                <span class="example-key">Example</span>
                <span class="value">{downloadExample}</span>
              </p>
            </div>
          </div>

          <!-- The two rows are identical in structure and their buttons read Install or Update
               on both, so the tool's name is the only thing that tells them apart; it labels the
               row and the buttons borrow it. -->
          <div class="row" role="group" aria-labelledby="tool-ytdlp">
            <div class="row-text">
              <span class="row-label" id="tool-ytdlp">yt-dlp</span>
              <p class="hint">Downloads video backgrounds.</p>
            </div>
            <div class="row-end">
              <span class="value">{toolState(ytdlpStatus, ytdlpRunning, ytdlpPercent)}</span>
              <!-- In-flight guard: the button stays where it was and cannot be pressed while the
                   job runs, which is what prevents a second install racing the first. -->
              {#if ytdlpStatus?.installed}
                <button
                  type="button"
                  class="btn"
                  disabled={ytdlpRunning}
                  aria-label={ytdlpRunning ? 'Installing yt-dlp' : 'Update yt-dlp'}
                  onclick={() => void updateYtdlp()}
                >
                  Update
                </button>
              {:else}
                <button
                  type="button"
                  class="btn"
                  disabled={ytdlpRunning}
                  aria-label={ytdlpRunning ? 'Installing yt-dlp' : 'Install yt-dlp'}
                  onclick={() => void installYtdlp()}
                >
                  Install
                </button>
              {/if}
            </div>
          </div>

          <div class="row" role="group" aria-labelledby="tool-ffmpeg">
            <div class="row-text">
              <span class="row-label" id="tool-ffmpeg">ffmpeg</span>
              <p class="hint">Converts video for Clone Hero on Linux.</p>
            </div>
            <!-- Health offers this install too, beside the charts that need it, which is where
                 most people will meet it. It is here as well because a user who wants their
                 tools set up before anything goes wrong should not have to break something
                 first. -->
            <div class="row-end">
              <span class="value">{toolState(ffmpegStatus, ffmpegRunning, ffmpegPercent)}</span>
              {#if ffmpegStatus?.installed}
                <button
                  type="button"
                  class="btn"
                  disabled={ffmpegRunning}
                  aria-label={ffmpegRunning ? 'Installing ffmpeg' : 'Update ffmpeg'}
                  onclick={() => void updateFfmpeg()}
                >
                  Update
                </button>
              {:else}
                <button
                  type="button"
                  class="btn"
                  disabled={ffmpegRunning}
                  aria-label={ffmpegRunning ? 'Installing ffmpeg' : 'Install ffmpeg'}
                  onclick={() => void installFfmpeg()}
                >
                  Install
                </button>
              {/if}
            </div>
            <!-- An install that fails its pinned-hash check is exactly the case where silence is
                 worst, and this line is the only report of it. role="alert" so it interrupts
                 rather than waiting to be found. -->
            {#if toolError}
              <p class="problem" role="alert">{toolError}</p>
            {/if}
          </div>
        </section>

        <section class="group" data-section="game" aria-labelledby="settings-game">
          <h2 id="settings-game" tabindex="-1">Game</h2>

          <!-- One row per game, and the same row: its name, where its program is, and the
               controls to choose or forget it. Both rows say Change and Forget it, so the game's
               name labels the row and the buttons are found inside it, the way the two tool rows
               above are told apart. -->
          {#each ALL_GAMES as game (game.id)}
            {@const report = gameExe[game.id]}
            {@const problem = gameExeProblem(game.id)}
            <div class="row" role="group" aria-labelledby="game-{game.id}">
              <div class="row-text">
                <span class="row-label" id="game-{game.id}">{game.name}</span>
                <!-- macOS is out on purpose (main/game/executable.ts). The row says so and
                     offers no control: a Choose button that refused every file anybody picked
                     would be worse than no button. -->
                <p class="hint">
                  {#if report !== null && !report.supported}
                    Encore does not launch {game.name} on {report.platform === 'darwin'
                      ? 'macOS'
                      : report.platform}.
                  {:else}
                    Used by {game.launchLabel}.
                  {/if}
                </p>
              </div>
              {#if report === null}
                <div class="row-end"><span class="value">{NONE}</span></div>
              {:else if report.supported}
                <div class="row-end">
                  {#if report.path === ''}
                    <span class="value">Not chosen</span>
                    <button
                      type="button"
                      class="btn"
                      aria-label="Choose {game.name}"
                      onclick={() => void chooseGameExe(game.id)}
                    >
                      Choose
                    </button>
                  {:else}
                    {@render pathValue(report.path)}
                    <button
                      type="button"
                      class="btn"
                      aria-label="Change {game.name}"
                      onclick={() => void chooseGameExe(game.id)}
                    >
                      Change
                    </button>
                  {/if}
                  {#if $settings[GAME_PATH_KEY[game.id]]}
                    <button
                      type="button"
                      class="btn ghost"
                      onclick={() => void clearGameExe(game.id)}
                    >
                      Forget it
                    </button>
                  {/if}
                </div>
              {/if}
              {#if gameExeError[game.id]}
                <!-- The refusal. Nothing was stored, and this says what was wrong with the path. -->
                <p class="problem" role="alert">{gameExeError[game.id]}</p>
              {/if}
              {#if problem}
                <p class="problem">{problem}</p>
              {/if}
            </div>
          {/each}

          <div class="row">
            <div class="row-text">
              <span class="row-label">Scores</span>
              <p class="hint">Read only. Shows plays from before Encore.</p>
            </div>
            <div class="row-end">
              <!-- One field for both halves of the answer: what was found, and where. -->
              <span class="value score">
                <span class="state">{scoreState}</span>
                {#if scoreFolder?.folder}
                  {@render pathValue(scoreFolder.folder)}
                {/if}
              </span>
              {#if scoreFolder !== null}
                <button
                  type="button"
                  class="btn"
                  aria-label={scoreFolder.usable ? 'Change score folder' : 'Choose score folder'}
                  onclick={() => void chooseScoreFolder()}
                >
                  {scoreFolder.usable ? 'Change' : 'Choose'}
                </button>
              {/if}
              {#if $settings.scoreFolder}
                <button type="button" class="btn ghost" onclick={() => void clearScoreFolder()}>
                  Use Encore's search
                </button>
              {/if}
            </div>
            {#if scoreFolderError}
              <!-- The refusal. Nothing was stored, and this says what was looked for and what
                   was in the folder instead. -->
              <p class="problem" role="alert">{scoreFolderError}</p>
            {/if}
          </div>
        </section>

        <!-- Three choices, each one of a few, so each is a row of buttons with all its answers
             on screen and not a menu that hides two of them. Real radios underneath: one tab
             stop per group, arrow keys within it, and a screen reader is told how many there are
             and which is chosen, none of which a row of `<button>`s gives without rebuilding it
             by hand.

             No line under any of the three, on purpose. Pressing one draws it, immediately and
             reversibly, which is a better description than a sentence. -->
        <section class="group" data-section="appearance" aria-labelledby="settings-appearance">
          <h2 id="settings-appearance" tabindex="-1">Appearance</h2>

          <div class="row">
            <div class="row-text">
              <span class="row-label" id="appearance-theme">Theme</span>
            </div>
            <div class="row-end">
              <div class="seg" role="radiogroup" aria-labelledby="appearance-theme">
                {#each THEMES as value (value)}
                  <label class="seg-opt">
                    <input
                      type="radio"
                      name="appearance-theme"
                      {value}
                      checked={theme === value}
                      onchange={() => void patchSettings({ theme: value })}
                    />
                    <span>{THEME_NAMES[value]}</span>
                  </label>
                {/each}
              </div>
            </div>
          </div>

          <div class="row">
            <div class="row-text">
              <span class="row-label" id="appearance-size">Interface size</span>
            </div>
            <div class="row-end">
              <div class="seg" role="radiogroup" aria-labelledby="appearance-size">
                {#each INTERFACE_SIZES as value (value)}
                  <label class="seg-opt">
                    <input
                      type="radio"
                      name="appearance-size"
                      {value}
                      checked={interfaceSize === value}
                      onchange={() => void patchSettings({ interfaceSize: value })}
                    />
                    <span>{SIZE_NAMES[value]}</span>
                  </label>
                {/each}
              </div>
            </div>
          </div>

          <div class="row">
            <div class="row-text">
              <span class="row-label" id="appearance-explore">Open Explore as</span>
            </div>
            <div class="row-end">
              <div class="seg" role="radiogroup" aria-labelledby="appearance-explore">
                {#each EXPLORE_LAYOUTS as value (value)}
                  <label class="seg-opt">
                    <input
                      type="radio"
                      name="appearance-explore"
                      {value}
                      checked={exploreLayout === value}
                      onchange={() => void patchSettings({ exploreLayout: value })}
                    />
                    <span>{LAYOUT_NAMES[value]}</span>
                  </label>
                {/each}
              </div>
            </div>
          </div>
        </section>

        <section class="group" data-section="updates" aria-labelledby="settings-updates">
          <h2 id="settings-updates" tabindex="-1">Updates</h2>

          <div class="row" role="group" aria-labelledby="tool-encore">
            <div class="row-text">
              <span class="row-label" id="tool-encore">Encore</span>
              <!-- Main's own sentence about this package, on every target. On Windows and the
                   AppImage it sets the expectation that a restart is involved; on the deb it
                   warns about the password prompt before the button is pressed; on a snap it is
                   the whole answer, and the reason there is no button beside it. -->
              {#if status !== null}
                <p class="hint">{status.note}</p>
              {/if}
            </div>
            <div class="row-end">
              <span class="value">{updateStatusLine}</span>
              {#if status !== null && status.canApply}
                {#if updateState.kind === 'available'}
                  <!-- Before Download, and in that order on purpose: reading what is in a release
                       is the step that comes first, and a user who has to press Download to find
                       out what they are getting has not been given a choice. -->
                  <button
                    type="button"
                    class="btn ghost"
                    aria-label="What is new in Encore {updateState.version}"
                    onclick={() => openOfferedWhatsNew(updateState.version)}
                  >
                    What's new
                  </button>
                  <button
                    type="button"
                    class="btn"
                    aria-label="Download Encore {updateState.version}"
                    onclick={() => void downloadAppUpdate()}
                  >
                    Download
                  </button>
                {:else if updateState.kind === 'ready'}
                  <!-- The label names what pressing it does. "Install" would imply it happens
                       where the user is standing. -->
                  <button
                    type="button"
                    class="btn"
                    aria-label="Restart Encore to finish the update"
                    onclick={() => void installAppUpdate()}
                  >
                    Restart
                  </button>
                {:else if updateBusy}
                  <!-- In-flight guard, matching the tool rows: pressing again during a check
                       would join the same request, and during a download would be refused, so
                       the button cannot be pressed. Its name says which of the two is running. -->
                  <button
                    type="button"
                    class="btn"
                    disabled
                    aria-label={updateState.kind === 'downloading'
                      ? `Downloading Encore ${updateState.version}`
                      : 'Checking for an Encore update'}
                  >
                    {updateState.kind === 'downloading' ? 'Download' : 'Check'}
                  </button>
                {:else}
                  <button
                    type="button"
                    class="btn"
                    aria-label="Check for an Encore update"
                    onclick={() => void checkAppUpdate()}
                  >
                    Check
                  </button>
                {/if}
              {/if}
            </div>
            <!-- Same treatment as a failed tool install: the one report of it, and it
                 interrupts. -->
            {#if updateError}
              <p class="problem" role="alert">{updateError}</p>
            {/if}
          </div>

          <!-- The changelog is bundled with the build, so it describes the version named on the
               button and needs no network. -->
          <div class="row">
            <div class="row-text">
              <span class="row-label">Release notes</span>
            </div>
            <div class="row-end">
              <button type="button" class="btn" onclick={() => openWhatsNew()}>
                What's new in Encore {APP_VERSION}
              </button>
            </div>
          </div>
        </section>

        <section class="group" data-section="advanced" aria-labelledby="settings-advanced">
          <h2 id="settings-advanced" tabindex="-1">Advanced</h2>

          <div class="row">
            <div class="row-text">
              <span class="row-label">Undo history</span>
              <p class="hint">Originals kept so a fix can be undone in Health.</p>
            </div>
            <div class="row-end">
              <span class="value">
                {#if backupCount === 0 && backupBytes === 0}
                  Nothing to undo
                {:else}
                  {backupCount} undoable · {formatBytes(backupBytes)}
                {/if}
              </span>
              <!-- Offered on the SIZE, not the count. A backup interrupted between its files and
                   its manifest is not undoable and is not listed, and the ones most likely to be
                   interrupted are the large ones, so a store can hold a gigabyte with nothing to
                   undo, and a button keyed on the count would leave no way to reclaim it. -->
              {#if backupCount > 0 || backupBytes > 0}
                {#if clearArmed && !clearing}
                  <button type="button" class="btn ghost" onclick={() => (clearArmed = false)}>
                    Cancel
                  </button>
                {/if}
                <button
                  type="button"
                  class="btn destructive"
                  class:armed={clearArmed}
                  disabled={clearing}
                  aria-describedby={clearArmed ? 'clear-undo-warning' : undefined}
                  onclick={() => void clearBackups()}
                >
                  {#if clearing}
                    Clearing…
                  {:else if clearArmed}
                    Delete them permanently
                  {:else}
                    Clear
                  {/if}
                </button>
              {/if}
            </div>
            {#if clearArmed}
              <p class="warning" id="clear-undo-warning" role="status">
                This cannot be undone. Every fix made so far becomes permanent.
              </p>
            {/if}
          </div>

          <!-- The same walkthrough first run offered. Its name is spelled out for a screen
               reader because "Show" beside five other buttons says nothing on its own. -->
          <div class="row">
            <div class="row-text">
              <span class="row-label">Welcome tour</span>
              <p class="hint">The walkthrough from first run.</p>
            </div>
            <div class="row-end">
              <button
                type="button"
                class="btn"
                aria-label="Show the welcome tour again"
                onclick={openTour}
              >
                Show
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  </div>
</div>

<style>
  /* The view fills the pane and scrolls inside itself. It is its own container so the layout
     below answers to the width this view was given, which is the window less the sidebar, and
     not to the window: the same rule then holds at every interface size. */
  .settings {
    height: 100%;
    container: settings / inline-size;
  }
  .frame {
    display: flex;
    gap: 28px;
    height: 100%;
    padding: 22px 0 0 24px;
  }
  .side {
    flex: 0 0 160px;
    display: flex;
    flex-direction: column;
  }
  h1 {
    margin-bottom: 12px;
    font-size: var(--fs-heading);
    font-weight: 700;
    letter-spacing: var(--ls-tight);
    line-height: var(--lh-display);
  }
  .sections {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .section-link {
    display: flex;
    align-items: center;
    height: 32px;
    padding: 0 10px;
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-2);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    font-weight: 500;
    text-align: left;
    white-space: nowrap;
    cursor: pointer;
    transition:
      color var(--t-fast) var(--ease),
      background var(--t-fast) var(--ease);
  }
  .section-link:hover {
    color: var(--text-1);
  }
  /* Where you are: the row is lifted and its weight goes up, so the state does not rest on a
     change of colour alone. */
  .section-link[aria-current] {
    background: var(--ground-4);
    color: var(--text-1);
    font-weight: 600;
  }
  /* The right padding is here and not on the frame, so the scrollbar sits at the pane's edge
     and not 24px in from it. `position` makes this the box a section's offsetTop is measured
     from, which is what the section list reads. */
  .content {
    position: relative;
    flex: 1 1 0;
    min-width: 0;
    min-height: 0;
    overflow-y: auto;
    padding: 0 24px 26px 0;
  }
  /* A measure, not the pane's width: a row 1400px across puts a label and its control at
     opposite ends of the screen. */
  .column {
    max-width: 760px;
  }
  /* Below this the list would take a quarter of the view from the rows, so it lies across the
     top instead and the rows get the whole width. 860px is the view at a 1072px window, so the
     list is down the side from there up and across the top at the 960px minimum. */
  @container settings (max-width: 859px) {
    .frame {
      flex-direction: column;
      gap: 0;
    }
    .side {
      flex: 0 0 auto;
      flex-direction: row;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px 14px;
      margin-right: 24px;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--border-1);
    }
    h1 {
      margin-bottom: 0;
    }
    .sections {
      flex-direction: row;
      flex-wrap: wrap;
    }
    .content {
      padding-top: 16px;
    }
  }

  .group + .group {
    margin-top: 26px;
  }
  h2 {
    margin-bottom: 2px;
    font-size: var(--fs-emphasis);
    font-weight: 700;
    line-height: var(--lh-tight);
    color: var(--text-1);
  }
  /* A row: its name and at most one line on the left, its control at the end, and the control
     dropping to a line of its own when the pair no longer fits. */
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px 16px;
    padding: 14px 0;
    border-bottom: 1px solid var(--border-1);
  }
  /* 260px is the least a name is given while its control is beside it, so the line under a
     name is written to fit in 260px and stays one line at every width. The update row's line is
     main's own sentence about the package, and is the one that can run to a second. */
  .row-text {
    flex: 1 1 260px;
    min-width: 0;
  }
  .row-label {
    display: block;
    font-size: var(--fs-body);
    font-weight: 600;
    line-height: var(--lh-snug);
    color: var(--text-1);
  }
  .hint {
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-3);
  }
  /* Shrinks before it overflows: on a line of its own this is as wide as the row and no wider,
     and the value inside it wraps to fit. */
  .row-end {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: 8px;
    min-width: 0;
    max-width: 100%;
    margin-left: auto;
  }
  .row-end.stacked {
    flex: 0 1 320px;
    flex-direction: column;
    align-items: stretch;
    flex-wrap: nowrap;
    gap: 6px;
  }
  /* A value: something Encore is reporting, not something to type into. Recessed, on the
     scale's own recessed step, so it is told from an input by its surface. It wraps, anywhere
     if it must, because the longest thing it holds is a path and a path cut short names a
     different folder. */
  .value {
    min-width: 0;
    padding: 6px 10px;
    background: var(--ground-0);
    border: 1px solid var(--border-1);
    border-radius: var(--radius-sm);
    color: var(--text-2);
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    overflow-wrap: anywhere;
  }
  /* One folder of a path. A box of its own, so a line breaks between folders, and `pre-wrap`
     so a name with two spaces in it is drawn with two. */
  .piece {
    display: inline-block;
    max-width: 100%;
    white-space: pre-wrap;
  }
  /* What was found and where, in one field: the state in the stronger ink, and under it the
     path it is about. Stacked and not side by side, because side by side the field is wider
     than the row has beside a name and the whole control drops to a line of its own. The path
     is a value inside a value, so it gives up its own box. */
  .value.score {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .value.score .state {
    color: var(--text-1);
    white-space: nowrap;
  }
  .value.score .path {
    padding: 0;
    border: 0;
    background: transparent;
  }
  /* The folder list. The marks share a column so the paths start on one edge, as the design
     draws them. */
  .folders {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px 0 14px;
    border-bottom: 1px solid var(--border-1);
  }
  .folder {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .path-cell {
    display: flex;
    flex: 1;
    min-width: 0;
  }
  .mark {
    position: relative;
    display: flex;
    flex: 0 0 auto;
    min-width: 118px;
    cursor: pointer;
  }
  /* The radio stays in the document and focusable, and is drawn by the span beside it. Sized
     to the whole mark and not to nothing: a 0px input is one a screen reader's touch
     exploration cannot land on. */
  .mark input,
  .seg-opt input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0;
    border: 0;
    opacity: 0;
    cursor: pointer;
  }
  .mark span {
    padding: 4px 8px;
    border: 1px solid var(--border-1);
    border-radius: 999px;
    color: var(--text-3);
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    line-height: var(--lh-tight);
    white-space: nowrap;
    transition:
      color var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .mark:hover span {
    color: var(--text-1);
    border-color: var(--border-2);
  }
  .mark input:checked + span {
    border-color: transparent;
    background: var(--accent-dim);
    color: var(--accent-tint);
  }
  /* The input is invisible, so the app's ring would be drawn on nothing. It moves to the span
     that is the control on screen, in the same colour and at the same offset as everywhere. */
  .mark input:focus-visible + span,
  .seg-opt input:focus-visible + span {
    outline: 2px solid var(--focus-ring);
    outline-offset: 2px;
  }
  .btn {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    flex-shrink: 0;
    min-height: 28px;
    padding: 0 10px;
    background: var(--ground-4);
    border: 1px solid var(--border-2);
    border-radius: var(--radius-sm);
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    font-weight: 600;
    line-height: var(--lh-tight);
    white-space: nowrap;
    cursor: pointer;
    transition:
      color var(--t-fast) var(--ease),
      background var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .btn:hover:not(:disabled) {
    background: var(--ground-5);
  }
  .btn:disabled {
    opacity: 0.45;
    cursor: default;
  }
  /* The quiet one: an action beside a value that is read far more often than it is acted on. */
  .btn.ghost {
    background: transparent;
    border-color: transparent;
    color: var(--text-2);
  }
  .btn.ghost:hover:not(:disabled) {
    background: var(--ground-4);
    color: var(--text-1);
  }
  /* Destructive actions never take the accent, and take red only on hover and once armed: a
     list of three permanently red buttons reads as three warnings. Armed is the press that
     actually removes or deletes, so there the colour stays. */
  .btn.destructive:hover:not(:disabled),
  .btn.destructive.armed {
    color: var(--danger);
    border-color: var(--danger);
  }
  /* Inputs are one surface up from the page and carry the stronger border, so a field to type
     in is not mistaken for a value being reported. */
  .field {
    min-width: 0;
    height: 30px;
    padding: 0 9px;
    background: var(--ground-3);
    border: 1px solid var(--border-2);
    border-radius: var(--radius-sm);
    color: var(--text-1);
    font-family: var(--font-mono);
    font-size: var(--fs-secondary);
    transition: border-color var(--t-fast) var(--ease);
  }
  .field:focus {
    border-color: var(--accent);
  }
  .field.count {
    width: 60px;
  }
  .example {
    display: flex;
    align-items: baseline;
    gap: 8px;
  }
  .example-key {
    flex-shrink: 0;
    font-size: var(--fs-caption);
    color: var(--text-3);
  }
  .example .value {
    flex: 1;
  }
  /* A segmented control: one well holding every answer, with the chosen one lifted out of it.
     The well is --ground-0 and the lifted segment is --ground-5, the two ends of the scale, so
     the chosen segment is told from the rest by its surface in every theme and not only by the
     colour of its label. */
  .seg {
    display: flex;
    gap: 2px;
    padding: 3px;
    background: var(--ground-0);
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
  }
  .seg-opt {
    position: relative;
    display: flex;
    cursor: pointer;
  }
  .seg-opt span {
    display: flex;
    align-items: center;
    height: 26px;
    padding: 0 10px;
    border-radius: var(--radius-sm);
    color: var(--text-3);
    font-size: var(--fs-caption);
    font-weight: 600;
    white-space: nowrap;
    transition:
      color var(--t-fast) var(--ease),
      background var(--t-fast) var(--ease);
  }
  .seg-opt:hover span {
    color: var(--text-1);
  }
  .seg-opt input:checked + span {
    background: var(--ground-5);
    color: var(--text-1);
  }
  /* What a control says when it refuses, and what a destructive one says before its second
     press. Each takes the row's whole width under the control it belongs to, and each is marked
     by a rule down its edge and not by coloured text, which would have to clear contrast on
     every ground in every theme. */
  .problem,
  .warning {
    flex: 1 1 100%;
    padding-left: 10px;
    border-left: 2px solid var(--danger);
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-1);
    overflow-wrap: anywhere;
  }
  .warning {
    border-left-color: var(--warning);
  }
  .folders .warning {
    margin: 2px 0 6px;
  }
</style>
