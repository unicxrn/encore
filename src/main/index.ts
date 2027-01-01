import { app, shell, BrowserWindow, ipcMain, dialog } from 'electron'
import { autoUpdater } from 'electron-updater'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { ENCORE_TMP_DIR, ENCHOR_FILES_URL } from '../shared/constants'
import { IPC } from '../shared/ipc-contract'
import { resolveChartFolderName } from '../shared/naming'
import { chartKey } from '../shared/chart-key'
import { favouriteKey, isFavouritable } from '../shared/favourites'
import {
  canJoinASetlist,
  isValidSetlistName,
  setlistEntryKey,
  setlistName,
  SETLIST_NAME_MAX
} from '../shared/setlists'
import type { ChartRecord, DownloadInput, VersionTarget } from '../shared/schemas'
import { isUnderLibrary } from './assets/library-guard'
import { sweepOrphanArt } from './catalog/art-cache'
import { readChartFiles } from './catalog/chart-files'
import { readLyricLines } from './catalog/lyric-lines'
import { readChartMetadata, writeChartMetadata } from './metadata/edit'
import { detectChartLibraries } from './catalog/detect-library'
import { openCatalog, type CatalogDb } from './catalog/db'
import { findDuplicates } from './catalog/duplicates'
import { libraryComposition } from './catalog/composition'
import { libraryStorage } from './catalog/storage'
import { withCopySizes } from './catalog/chart-size'
import { removableCopies } from './catalog/removable-copies'
import { removeChart } from './catalog/remove-chart'
import { listFavourites, setFavourite } from './catalog/favourites'
import { rekeyChartLists } from './catalog/rekey'
import {
  createSetlist,
  deleteSetlist,
  listSetlists,
  moveSetlistEntry,
  renameSetlist,
  setSetlistEntry
} from './catalog/setlists'
import { availableGames, gameFolders, sendSetlist, type GameFolders } from './game/setlist-files'
import {
  catalogGroups,
  chartFacets,
  chartsByMeta,
  chartsExistByMeta,
  countCharts,
  getChartByPath,
  queryCharts,
  songsOwned
} from './catalog/queries'
import { ScanRunner } from './catalog/scan-runner'
import { cancelLibraryScan, scanChart, scanLibrary, type ScanSummary } from './catalog/scanner'
import { HealthRunner } from './catalog/health-runner'
import { LibraryWatcher } from './catalog/watcher'
import type { ScoreFolderSource } from '../shared/score-folder'
import {
  inspectScoreFolder,
  resolveScoreDataPaths,
  scoreFolderOverride,
  scoreStatsCandidates,
  scoreStatsPath
} from './play/location'
import { chartPlaySummaries, countPlays, playInsights, playStats, recordPlay } from './play/store'
import {
  chartLifetimes,
  countScoreCharts,
  importScoreBests,
  lifetimeTotals
} from './play/score-store'
import { ScoreFileWatcher } from './play/score-watcher'
import { TidyRunner } from './library/tidy-runner'
import { playGoals } from './play/goals'
import { PlayWatcher } from './play/watcher'
import { YargScoreWatcher } from './play/yarg-import'
import { runDownload } from './downloads/download'
import { DownloadManager } from './downloads/manager'
import { sweepTmpDir } from './downloads/sweep'
import { ART_CACHE_VERSION, encodeAlbumArt, encodeSquareAlbumArt } from './art-encode'
import { registerArtProtocol, registerArtScheme } from './art-protocol'
import { convertToWebm } from './ffmpeg/convert'
import { GAME_PATH_KEY } from '../shared/game-launch'
import { inspectGameExecutable } from './game/executable'
import { launchConfiguredGame } from './game/launch'
import { locateFfmpeg, type FfmpegLocation } from './ffmpeg/locate'
import { backupMover, backupStoreBytes, clearBackups, listBackups } from './issues/backup-store'
import { cancelFix, fixableCodes, runFix, type VideoConverter } from './issues/fix'
import { restoreBackup } from './issues/restore'
import { registerIpc } from './ipc'
import { AppUpdateService } from './app-update/service'
import { detectUpdateTarget } from './app-update/target'
import { UpdateService } from './updates/service'
import { LibraryUpdateCheck } from './updates/library'
import { applyVersion, recordVersion } from './updates/apply'
import {
  forgetIgnoredOffers,
  ignoreOffers,
  outdatedCharts,
  storedOffer,
  updateMarks,
  writeVerdicts
} from './updates/library-store'
import { loadSettings, saveSettings } from './settings'
import { windowAppearance } from './window-appearance'
import type { JobProgress } from './shared-types'
import { downloadArt, searchAlbumArt } from './assets/art'
import { writeBackground } from './assets/background'
import { AssetJobQueue } from './assets/batch'
import { injectLyrics, searchLyrics } from './assets/lyrics'
import { defaultSidecarSources, SidecarManager } from './sidecars/manager'
import {
  cancelChartVideoDownload,
  downloadVideo,
  downloadVideoForChart,
  searchVideos
} from './sidecars/ytdlp'
import { IMPORT_FILE_EXTENSIONS } from '../shared/import'
import { chartImportHandlers } from './import/handlers'

/**
 * Why a located ffmpeg cannot be used, in words the Issues tab can show, or null when it can.
 *
 * The two reasons need different sentences because they need different actions from the user:
 * nothing installed is answered by the managed download, while an ffmpeg that runs but lacks
 * libvpx/libvorbis is a system build that will not be fixed by installing it again, so Encore's
 * own copy has to be used instead. Telling a user with a working ffmpeg on PATH that ffmpeg is
 * "not installed" would send them looking in the wrong place.
 *
 * Neither sentence names a tab any more. The Issues tab prints these beside an Install button, so
 * "install it from Settings → Tools" would be directing the user away from the answer they are
 * already looking at.
 */
function ffmpegUnavailableReason(location: FfmpegLocation): string | null {
  if (location.ok) return null
  return location.reason === 'missing-encoders'
    ? 'The ffmpeg on this system cannot encode VP8 or Vorbis, which Clone Hero needs. Encore can install its own copy, which can.'
    : 'Converting a video needs ffmpeg, which is not installed. Encore can download and verify its own copy.'
}

/** Where Chorus serves an upload, without its video when Settings says not to fetch those. */
function chartFileUrl(
  upload: { md5: string; hasVideoBackground: boolean },
  withVideo: boolean
): string {
  const variant = upload.hasVideoBackground && !withVideo ? '_novideo' : ''
  return `${ENCHOR_FILES_URL}/${upload.md5}${variant}.sng`
}

/**
 * Best-effort cleanup of download staging dirs left by a previous session.
 * Fresh .part files are kept so interrupted downloads resume across restarts.
 */
function sweepStaleTmpDirs(libraryFolders: { path: string }[]): void {
  for (const folder of libraryFolders) {
    sweepTmpDir(join(folder.path, ENCORE_TMP_DIR))
  }
}

/**
 * The `package-type` marker electron-builder writes into a packaged app's resources directory,
 * or null when there is none.
 *
 * Only its FpmTarget writes it, and only for the formats that target produces, so an AppImage and
 * a snap both come back null. This is the same file electron-updater reads to decide between
 * AppImageUpdater and DebUpdater; reading it here is what lets Settings say which of the two will
 * run before anything is downloaded.
 *
 * Never throws. A missing file is the normal answer for two of the four targets Encore builds,
 * and an unreadable one has to mean the same thing as a missing one: not deb.
 */
function readPackageTypeMarker(): string | null {
  try {
    return readFileSync(join(process.resourcesPath, 'package-type'), 'utf8').trim()
  } catch {
    return null
  }
}

/** How long after launch the issue report is brought up to date: long enough to miss first paint. */
const HEALTH_AT_LAUNCH_MS = 5_000

/**
 * How long after launch the daily Chorus check may first start, and how often a window left
 * open asks whether a day has passed. A minute, so it never competes with the launch itself or
 * with the first thing the user does; an hour, because the rule it serves is counted in days.
 */
const UPDATE_CHECK_AT_LAUNCH_MS = 60_000
const UPDATE_CHECK_POLL_MS = 60 * 60 * 1000

function createWindow(): void {
  // Read before the window exists, because three of the four things it decides are constructor
  // arguments. loadSettings answers with the defaults when there is no file, so a first run gets
  // the window Encore has always opened.
  const appearance = windowAppearance(loadSettings(join(app.getPath('userData'), 'settings.json')))
  const mainWindow = new BrowserWindow({
    width: Math.max(1280, appearance.minWidth),
    height: Math.max(800, appearance.minHeight),
    minWidth: appearance.minWidth,
    minHeight: appearance.minHeight,
    show: false,
    frame: false,
    // The theme's window ground, which is --ground-1, and it has to come from main: this is what
    // Chromium paints before the renderer's first frame, before any stylesheet exists. Kept equal
    // to the token through WINDOW_GROUND so the window does not flash another colour on the way
    // up, a dark one under Light least of all.
    backgroundColor: appearance.backgroundColor,
    autoHideMenuBar: true,
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      zoomFactor: appearance.zoomFactor
    }
  })

  // Chromium remembers a zoom level per origin, so a Ctrl+plus from an earlier session would
  // otherwise outlive the setting that is supposed to own the size.
  mainWindow.webContents.on('did-finish-load', () => {
    mainWindow.webContents.setZoomFactor(appearance.zoomFactor)
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // HMR for renderer base on electron-vite cli.
  // Load the remote URL for development or the local html file for production.
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

/**
 * Where cached album art lives: written by the scanner, read by the encore-art protocol.
 *
 * One expression in one place. If the writer and the reader disagreed about the path, that would
 * present as covers that scan without error and then never appear anywhere in the UI.
 *
 * Versioned by the encode settings: nothing re-encodes a cover that is already cached, so
 * without that segment a change to ART_MAX_EDGE or ART_JPEG_QUALITY would leave every
 * already-scanned user on the old rendition, with no in-app way to refresh it.
 */
function artCacheDir(): string {
  return join(app.getPath('userData'), 'art', ART_CACHE_VERSION)
}

/**
 * Where the originals an issue fix replaces are kept, so a fix can be undone.
 *
 * Alongside the art cache and for the same reason: it is derived data about the user's library
 * that belongs to this installation, not to the library folder, and putting it inside the library
 * would put it in front of the scanner, the watcher and every backup tool the user points at their
 * charts.
 *
 * Deliberately NOT versioned the way `artCacheDir` is. A version segment there is what lets a
 * changed encoder re-render every cover; here it would strand the user's undo history in a
 * directory nothing lists and nothing sweeps. The manifest is validated on read instead
 * (`listBackups`), so a shape this build does not understand is skipped rather than orphaned.
 */
function fixBackupDir(): string {
  return join(app.getPath('userData'), 'fix-backups')
}

/**
 * Delete cached covers that no catalog row references any more.
 *
 * Runs after a scan because that is the only moment `keep` is authoritative: a chart deleted
 * from disk holds its cover in the cache until the scan that drops its row.
 *
 * Skipped when the scan found no charts at all. An unmounted library root walks to nothing,
 * scanLibrary then deletes every row under it, and `keep` would come back empty. Sweeping on
 * that would clear the whole cache because a drive was not plugged in. Nothing is lost
 * permanently either way (a rescan re-encodes every cover), but the re-encode is minutes of
 * work on a large library. The guard's own cost: a library that genuinely drops to zero charts
 * keeps its cached covers, and nothing else reclaims them. The partial case is not covered:
 * with two roots configured and one unmounted, that root's covers still go and come back on
 * its next scan.
 *
 * Never throws: the scan itself succeeded, and a failure to reclaim disk space must not be
 * reported to the renderer as a failed scan.
 */
function sweepArtCache(db: CatalogDb, artDir: string, summary: ScanSummary): void {
  if (summary.found === 0) return
  try {
    const rows = db
      .prepare('SELECT DISTINCT albumArtMd5 FROM charts WHERE albumArtMd5 IS NOT NULL')
      .all() as { albumArtMd5: string }[]
    sweepOrphanArt(artDir, new Set(rows.map((r) => r.albumArtMd5)))
  } catch (err) {
    console.error('Album art sweep failed:', err)
  }
}

/**
 * A setlist name as it will be stored, or a refusal the user can read.
 *
 * Collapsing before measuring is the whole of it: a name pasted with a trailing run of spaces is
 * a name the user meant, and refusing it for a length it does not have once written down would be
 * the app arguing with its own display. The boundary schema caps the raw string at twice this so
 * nothing unbounded reaches here; this is the rule a person is actually held to.
 */
function requireSetlistName(raw: string): string {
  const name = setlistName(raw)
  if (!isValidSetlistName(name)) {
    throw new Error(
      name.length === 0
        ? 'A setlist needs a name.'
        : `A setlist name can be at most ${SETLIST_NAME_MAX} characters.`
    )
  }
  return name
}

/**
 * The three fields an entry names a chart by, normalised, or a refusal.
 *
 * Refused for exactly the case the heart refuses and with the same way out, because it is the same
 * problem: a chart with no name of its own is drawn from its folder name, which is a display
 * fallback rather than an identity, and an entry holding onto one would move when the folder was
 * renamed. See shared/setlists.ts.
 */
function requireSetlistEntry(req: {
  name?: string | null
  artist?: string | null
  charter?: string | null
}): ReturnType<typeof setlistEntryKey> {
  const key = setlistEntryKey(req)
  if (!canJoinASetlist(key)) {
    throw new Error('A chart with no name of its own cannot go in a setlist.')
  }
  return key
}

function wireIpc(): {
  db: CatalogDb
  watcher: LibraryWatcher
  tidy: TidyRunner
  plays: PlayWatcher
  yargScores: YargScoreWatcher
  scoreFiles: ScoreFileWatcher
  appUpdates: AppUpdateService
  health: HealthRunner
  libraryUpdates: LibraryUpdateCheck
} {
  const settingsPath = join(app.getPath('userData'), 'settings.json')
  const db = openCatalog(join(app.getPath('userData'), 'catalog.db'))
  const artDir = artCacheDir()
  sweepStaleTmpDirs(loadSettings(settingsPath).libraryFolders)

  const send = (channel: string, data: unknown): void => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(channel, data)
  }

  // The issue report and the check that keeps it. Built before the scan runner because a scan
  // that settles hands its summary here; see `HealthRunner` for what it then reads and skips.
  // Roots are read when a check starts, as every other reader of the library folders does, and
  // the full check's progress rides on evAssetProgress under `issue-scan`, where the Issues view
  // has always looked for it.
  const health = new HealthRunner({
    db,
    roots: () => loadSettings(settingsPath).libraryFolders.map((f) => f.path),
    platform: process.platform,
    onEvent: (event) => send(IPC.evHealth, event),
    onScanProgress: (p: JobProgress) => send(IPC.evAssetProgress, p)
  })

  // Never two scans at once, and never a lost one: a start arriving mid-scan queues a single
  // follow-up, so a download landing mid-scan still shows up without a manual rescan. A cancel
  // drops that queue. The rules, and why, are in catalog/scan-runner.ts, which is also where
  // they are tested (this function cannot be imported outside Electron).
  const scanner = new ScanRunner({
    run: () => {
      const folders = loadSettings(settingsPath).libraryFolders.map((f) => f.path)
      return (
        scanLibrary(db, folders, (p) => send(IPC.evScanProgress, p), {
          dir: artDir,
          encode: encodeAlbumArt
        })
          // Skipped on a cancel, which rejects instead of resolving: the sweep decides what to
          // delete from "no row references it", and a scan stopped partway has not finished
          // saying which rows there are.
          .then((summary) => {
            sweepArtCache(db, artDir, summary)
            // Unawaited: the scan is finished and its runner must be free to start the next
            // one. The check reads only what this scan touched, and never rejects.
            void health.afterScan(summary)
            // A song that has just arrived may already have been played in YARG.
            void yargScores.refresh()
          })
      )
    },
    abort: () => cancelLibraryScan(),
    // A rejection before the per-chart loop would otherwise leave the renderer without a terminal
    // event (scan UI stuck at "discovering"). A cancel never lands here, because scanLibrary has
    // already sent its own terminal `canceled` event and ScanRunner filters it out.
    onError: (err: unknown) => {
      const progress: JobProgress = {
        jobId: 'scan',
        kind: 'scan',
        phase: 'error',
        percent: null,
        message: err instanceof Error ? err.message : String(err),
        status: 'error'
      }
      send(IPC.evScanProgress, progress)
    }
  })
  const runScan = (): void => scanner.start()

  // Concurrency is read once at startup; restart the app to apply a changed setting.
  const manager = new DownloadManager({
    concurrency: loadSettings(settingsPath).downloadConcurrency,
    runner: (input, onProgress, signal) => {
      const { version } = input
      if (version !== undefined) return takeVersion({ ...input, version }, onProgress, signal)
      const settings = loadSettings(settingsPath)
      const dest = settings.libraryFolders.find((f) => f.isDefault) ?? settings.libraryFolders[0]
      if (!dest) return Promise.reject(new Error('No library folder configured'))
      return runDownload(
        {
          url: input.url,
          folderName: input.folderName,
          format: settings.downloadFormat,
          destDir: dest.path,
          // Same volume as the library: renameSync stays atomic, no EXDEV.
          tmpDir: join(dest.path, ENCORE_TMP_DIR),
          tmpKey: input.md5,
          signal
        },
        onProgress
      )
    }
  })
  manager.onUpdate((items) => send(IPC.evDownloadUpdate, items))

  /**
   * The names downloads in flight will land on. A download decides its destination when it
   * starts and renames over it when it finishes, so anything else that took the same name in
   * between would be replaced without a word.
   */
  const namesInFlight = (exceptMd5?: string): string[] => {
    const format = loadSettings(settingsPath).downloadFormat
    return manager
      .list()
      .filter((item) => item.status === 'queued' || item.status === 'running')
      .filter((item) => item.md5 !== exceptMd5)
      .map((item) => {
        const shape = item.version?.chartType ?? format
        return `${item.folderName}${shape === 'sng' ? '.sng' : ''}`
      })
  }

  /**
   * Take a version of a chart from Chorus and bring everything that describes the chart along.
   *
   * What follows the move must not undo its success: by then the chart is on disk and verified,
   * and the watcher's scan will index it whatever happens here.
   */
  const takeVersion = async (
    input: DownloadInput & { version: VersionTarget },
    onProgress: (p: JobProgress) => void,
    signal: AbortSignal
  ): Promise<string> => {
    const before = getChartByPath(db, input.version.path)
    const landed = await applyVersion(
      input,
      {
        libraryFolders: loadSettings(settingsPath).libraryFolders,
        trash: (target) => shell.trashItem(target),
        reserved: new Set(namesInFlight(input.md5).map((name) => name.toLowerCase()))
      },
      onProgress,
      signal
    )
    try {
      const art = { dir: artDir, encode: encodeAlbumArt }
      const verdict = await recordVersion(db, input.version, before, landed, art, Date.now())
      if (verdict !== null) updateService.record(verdict)
      // What the report says about this path is about the copy in the Trash.
      if (input.version.how === 'replace') health.forgetChart(input.version.path)
    } catch (err) {
      console.error(`Indexing the new version at ${landed} failed:`, err)
    }
    send(IPC.evUpdatesLibrary, libraryUpdates.status())
    return landed
  }

  const watcher = new LibraryWatcher({ onChange: runScan })

  // One for the life of the app: it reads each manifest once.
  const moveBackups = backupMover(fixBackupDir())
  const tidy = new TidyRunner({
    deps: () => ({ db, libraryFolders: loadSettings(settingsPath).libraryFolders, moveBackups }),
    scanner,
    watcher,
    busy: () => {
      if (manager.list().some((item) => item.status === 'queued' || item.status === 'running')) {
        return 'Encore is still downloading songs. Try again when it is done.'
      }
      if (health.summary().running !== null) {
        return 'Encore is still checking the library. Try again when it is done.'
      }
      return null
    },
    onProgress: (progress) => send(IPC.evTidy, progress)
  })

  /**
   * Clone Hero's play data, watched wherever this platform keeps it.
   *
   * The path is resolved once at startup rather than per read: the user does not move their
   * Clone Hero install while Encore is open, and re-probing on every status call would put a
   * disk hit behind a call the UI makes on mount. `homedir()` and `process.platform` enter here
   * and nowhere else, the same arrangement detectChartLibraries uses, so the resolver stays
   * testable across platforms this machine is not.
   *
   * Nothing about this can fail loudly. A machine with no Clone Hero, which is most of them,
   * resolves a path that does not exist, watches nothing, and reports `available: false`. That
   * is a state the UI draws, not an error anyone has to see.
   */
  const plays = new PlayWatcher({
    path: scoreStatsPath(homedir(), process.platform, existsSync, app.getPath('documents')),
    record: (play) => recordPlay(db, play),
    onPlay: () => send(IPC.evPlayRecorded, undefined)
  })

  // Asked again on every call: a game installed while Encore is open is then found without a
  // restart, and it costs a handful of existence checks.
  const findGameFolders = (): GameFolders =>
    gameFolders(
      scoreStatsCandidates(homedir(), process.platform, app.getPath('documents')),
      homedir(),
      process.platform
    )

  const yargScores = new YargScoreWatcher({
    db,
    builds: () => findGameFolders().yarg,
    onImport: () => send(IPC.evPlayRecorded, undefined)
  })

  /**
   * Clone Hero's own score files, in Unity's data directory rather than the game's own.
   *
   * A second watcher rather than another job for the one above, because the two files live
   * somewhere else entirely (play/location.ts), say something else, and land in their own tables.
   * The import runs once here at startup, which is the only moment a play made while Encore was
   * closed can be picked up, and again whenever the game rewrites either file.
   *
   * It reuses evPlayRecorded rather than adding an event of its own. The event carries no payload
   * and means "the play data on screen is out of date, read it again", which is exactly what a
   * fresh import makes true; a second event would be a second thing every consumer has to
   * subscribe to in order to learn the same thing.
   */
  const scoreFiles = new ScoreFileWatcher({
    paths: resolveScoreDataPaths(
      loadSettings(settingsPath).scoreFolder,
      homedir(),
      process.platform,
      existsSync
    ),
    importCharts: (charts) => importScoreBests(db, charts),
    onImport: () => send(IPC.evPlayRecorded, undefined)
  })

  /**
   * Whether the folder above came from the user or from the probe.
   *
   * Kept here rather than read from settings on every status call, which is a call a whole page
   * of chart rows can make: the only thing that changes it is the settings handler below, and it
   * changes it there.
   */
  let scoreFolderSource: ScoreFolderSource =
    scoreFolderOverride(loadSettings(settingsPath).scoreFolder) === null ? 'probe' : 'override'

  // Named because two things need it: the sidecar manager installs into it, and locateFfmpeg
  // looks in it for the managed copy after PATH has been tried.
  const sidecarDir = join(app.getPath('userData'), 'sidecars')
  const sidecarManager = new SidecarManager({
    dir: sidecarDir,
    sources: defaultSidecarSources()
  })

  /**
   * The fix framework's video capability, wired to the real encoder.
   *
   * `issues/fix.ts` has never heard of ffmpeg; this is the only place the two meet. Located on
   * every call rather than once at startup: `locateFfmpeg` caches its own answer for the life of
   * the process and is invalidated after a managed install, so asking again is what lets a
   * just-installed ffmpeg be used without a restart.
   */
  const videoConverter: VideoConverter = {
    unavailableReason: async () => ffmpegUnavailableReason(await locateFfmpeg({ sidecarDir })),
    convert: async ({ input, output, signal, onProgress }) => {
      const located = await locateFfmpeg({ sidecarDir })
      if (!located.ok) throw new Error(ffmpegUnavailableReason(located) ?? 'ffmpeg is unavailable')
      await convertToWebm({ ffmpegPath: located.path, input, output, signal, onProgress })
    }
  }

  // Video features need the yt-dlp sidecar; a clear error lets the UI point
  // the user at Settings → Tools instead of surfacing a spawn ENOENT.
  const requireYtdlp = async (): Promise<string> => {
    const status = await sidecarManager.status('ytdlp')
    if (!status.installed) {
      throw new Error('yt-dlp is not installed. Install it in Settings, under Tools.')
    }
    return status.path
  }

  // Lyrics injection targets the chart FILE, but the catalog path (what the
  // renderer and the batch hold) is the chart FOLDER, so resolve notes.chart
  // inside it, preferring .chart. Explicit file paths (.chart/.mid) pass
  // through so injectLyrics can raise its own clear not-supported errors.
  //
  // A .sng needs no resolving: its catalog path IS the file injectLyrics opens, and it finds the
  // chart entry inside the archive itself. Decided by chartType rather than by the suffix, so
  // this agrees with the scanner instead of forming a second opinion.
  const resolveLyricsTarget = (chartPath: string, chartType: 'folder' | 'sng'): string => {
    if (chartType === 'sng') return chartPath
    if (/\.(chart|mid)$/i.test(chartPath)) return chartPath
    const files = readdirSync(chartPath)
    const notes =
      files.find((f) => /^notes\.chart$/i.test(f)) ?? files.find((f) => /^notes\.mid$/i.test(f))
    if (!notes) throw new Error('No notes.chart file found in the chart folder')
    return join(chartPath, notes)
  }

  // Batch "Complete missing" queue: video + art + lyrics only. Background
  // generation happens in the renderer (OffscreenCanvas), so it cannot run in
  // this main-process batch. It stays a per-chart UI action (UI chaining
  // after a batch is backlog).
  const assetQueue = new AssetJobQueue(
    {
      getChart: (path) => getChartByPath(db, path),
      searchVideos: async (query) => searchVideos(await requireYtdlp(), query),
      downloadVideo: async (chartPath, chartType, videoId, onProgress, signal) =>
        downloadVideo(
          await requireYtdlp(),
          videoId,
          chartPath,
          chartType,
          onProgress,
          signal,
          loadSettings(settingsPath).libraryFolders
        ),
      searchArt: (term) => searchAlbumArt(term),
      // The batch's writes keep what they replace exactly as the per-chart ones do, in the same
      // store the repairs use: a hundred covers replaced from iTunes is a hundred undos.
      downloadArt: (url, chartPath, chartType) =>
        downloadArt(
          url,
          chartPath,
          chartType,
          loadSettings(settingsPath).libraryFolders,
          fixBackupDir()
        ),
      searchLyrics: (artist, track) => searchLyrics(artist, track),
      injectLyrics: async (chartPath, chartType, lrc) =>
        injectLyrics(
          resolveLyricsTarget(chartPath, chartType),
          chartType,
          lrc,
          loadSettings(settingsPath).libraryFolders,
          fixBackupDir()
        ),
      ytdlpInstalled: async () => (await sidecarManager.status('ytdlp')).installed
    },
    (p: JobProgress) => send(IPC.evAssetProgress, p)
  )

  // Rows are read per sweep rather than captured here, so a scan that ran since the last check
  // is reflected. An empty `paths` is the whole library; anything else is the named charts, which
  // is how the Detail page checks one without spending the library's request budget.
  const updateService = new UpdateService({
    listCharts: (paths) =>
      paths.length === 0
        ? queryCharts(db, { search: '', offset: 0, limit: 500 })
        : paths.map((p) => getChartByPath(db, p)).filter((r): r is ChartRecord => r !== null),
    onProgress: (done, total) =>
      send(IPC.evUpdateProgress, {
        jobId: 'updates',
        kind: 'scan',
        phase: 'check',
        percent: total === 0 ? 100 : Math.round((done / total) * 100),
        message: `${done} of ${total}`,
        status: done === total ? 'done' : 'running'
      })
  })

  /**
   * Updating Encore itself.
   *
   * `autoUpdater` is a getter that constructs the right subclass on first access, so it is
   * touched here rather than at import time: the choice reads `process.resourcesPath` and the
   * app's own version, neither of which is settled before `whenReady`.
   *
   * Nothing about it is automatic despite the name. The service turns `autoDownload` and
   * `autoInstallOnAppQuit` off in its constructor, so a check reports and stops. The target is
   * probed once, here, because none of its inputs can change while the process runs.
   */
  const appUpdates = new AppUpdateService({
    updater: autoUpdater,
    target: detectUpdateTarget({
      platform: process.platform,
      packaged: app.isPackaged,
      env: process.env,
      readPackageType: readPackageTypeMarker
    }),
    currentVersion: app.getVersion(),
    onState: (status) => send(IPC.evAppUpdate, status),
    // The download's promise carries its outcome, but the percent between the two, and any error
    // electron-updater emits without rejecting, arrive only on its emitter.
    subscribe: ({ onProgress, onError }) => {
      autoUpdater.on('download-progress', (p) => onProgress(p.percent))
      autoUpdater.on('error', (err) => onError(err))
    }
  })

  // The library-wide check against Chorus. It starts nothing here: bootstrap decides when an
  // automatic run may be asked for, and `check` itself refuses one inside a day of the last.
  const libraryUpdates = new LibraryUpdateCheck({
    db,
    onStatus: (status) => send(IPC.evUpdatesLibrary, status)
  })

  /**
   * Put the rows a repair, or its undo, ended on into the stored report.
   *
   * Never throws. By the time this runs the repair has been made, verified against both of the
   * chart's identities and reported by the framework as done; a failure to file its findings
   * must not turn that into a rejection, which would tell the user the repair did not happen.
   * The chart is read again by the check after the next scan either way.
   */
  const recordRepair = (
    chartPath: string,
    rows: Parameters<HealthRunner['recordChart']>[1]
  ): void => {
    try {
      health.recordChart(chartPath, rows)
    } catch (err) {
      console.error(`Recording the repair of ${chartPath} in the health report failed:`, err)
    }
  }

  registerIpc(ipcMain, {
    getSettings: () => loadSettings(settingsPath),
    setSettings: (s) => {
      const prev = loadSettings(settingsPath)
      saveSettings(settingsPath, s)
      // The window owns two things the renderer cannot change for itself: its zoom, which is the
      // interface size, and the colour Chromium paints behind a frame that is not ready.
      if (s.interfaceSize !== prev.interfaceSize || s.theme !== prev.theme) {
        const appearance = windowAppearance(s)
        for (const win of BrowserWindow.getAllWindows()) {
          win.setMinimumSize(appearance.minWidth, appearance.minHeight)
          win.setBackgroundColor(appearance.backgroundColor)
          win.webContents.setZoomFactor(appearance.zoomFactor)
        }
      }
      // Restart the watcher if the library folders changed.
      const prevPaths = prev.libraryFolders.map((f) => f.path).sort()
      const nextPaths = s.libraryFolders.map((f) => f.path).sort()
      const foldersChanged =
        prevPaths.length !== nextPaths.length || prevPaths.some((p, i) => p !== nextPaths[i])
      if (foldersChanged) {
        watcher.start(s.libraryFolders.map((f) => f.path)).catch((err: unknown) => {
          console.error('LibraryWatcher restart failed:', err)
        })
      }
      // Same treatment for the score folder, and for a sharper reason: this setting exists for
      // users the probe cannot help, and telling them to restart before they find out whether
      // the folder they just picked worked would put the silence back.
      if (s.scoreFolder !== prev.scoreFolder) {
        scoreFolderSource = scoreFolderOverride(s.scoreFolder) === null ? 'probe' : 'override'
        scoreFiles
          .retarget(resolveScoreDataPaths(s.scoreFolder, homedir(), process.platform, existsSync))
          .then(() => send(IPC.evPlayRecorded, undefined))
          .catch((err: unknown) => {
            console.error('ScoreFileWatcher retarget failed:', err)
          })
      }
    },
    queryCharts: (f) => queryCharts(db, f),
    countCharts: (f) => countCharts(db, f),
    chartsExistByMeta: (keys) => chartsExistByMeta(db, keys),
    songsOwned: (songs) => songsOwned(db, songs),
    chartFacets: () => chartFacets(db),
    tidyPlan: (keepFolders) => tidy.plan(keepFolders),
    tidyRun: (id) => tidy.run(id),
    tidyUndo: () => tidy.undo(),
    tidyStop: () => tidy.stop(),
    catalogGroups: (request) => catalogGroups(db, request),
    listFavourites: () => listFavourites(db),
    // Normalised here rather than in the renderer, so the row stored is the same row whichever
    // screen the heart was pressed on: Explore hands over the raw `song.ini` text a chart from
    // Chorus carries, Installed hands over the catalog's copy of it, and `favouriteKey` is the one
    // place that decides what those two have in common. A key that names no chart is refused
    // rather than stored: see `isFavouritable`.
    setFavourite: (req) => {
      const key = favouriteKey(req)
      if (!isFavouritable(key)) {
        throw new Error('A chart with no name of its own cannot be favourited.')
      }
      return setFavourite(db, key, req.favourite)
    },
    listSetlists: () => listSetlists(db),
    // Normalised and checked here, for the same reason the heart's key is: this is the one place
    // that decides what gets stored, so a name typed with a stray double space and the same name
    // typed cleanly cannot become two setlists. The length is checked AFTER collapsing, which is
    // why the boundary schema's cap is looser than this one.
    createSetlist: (req) => createSetlist(db, requireSetlistName(req.name)),
    renameSetlist: (req) => renameSetlist(db, req.id, requireSetlistName(req.name)),
    deleteSetlist: (req) => deleteSetlist(db, req.id),
    // The entry key goes through the same function a favourite's does, so a chart put in a setlist
    // from Explore and the same chart put in one from Installed are one row. A chart that names
    // nothing is refused rather than stored, exactly as the heart refuses it.
    setSetlistEntry: (req) => setSetlistEntry(db, req.id, requireSetlistEntry(req), req.member),
    moveSetlistEntry: (req) => moveSetlistEntry(db, req.id, requireSetlistEntry(req), req.delta),
    // The join happens here rather than in the renderer because it is a query over the catalog,
    // and because the setlist's own order is what the answer has to be aligned to.
    setlistCharts: (req) => {
      const list = listSetlists(db).find((l) => l.id === req.id)
      return list === undefined ? [] : chartsByMeta(db, list.entries)
    },
    setlistGames: () => availableGames(findGameFolders()),
    sendSetlist: async (req) => {
      const list = listSetlists(db).find((l) => l.id === req.id)
      if (list === undefined) throw new Error('That setlist no longer exists.')
      return sendSetlist(db, findGameFolders(), req.game, list, chartsByMeta(db, list.entries))
    },
    // Rows that are no real copy are taken out and sizes added on top of the query rather than inside it: the report
    // itself never touches the filesystem. See removable-copies.ts and chart-size.ts.
    duplicateCharts: () => {
      const { libraryFolders } = loadSettings(settingsPath)
      return withCopySizes(
        removableCopies(findDuplicates(db), (path) => isUnderLibrary(path, libraryFolders))
      )
    },
    libraryComposition: (req) => libraryComposition(db, req.top),
    libraryStorage: () => libraryStorage(db),
    // The library containment check is the same one the writers make, for a call that writes
    // nothing: the path arrives from the renderer, and `shell.showItemInFolder` hands it
    // straight to the desktop. `showItemInFolder` selects the chart inside its parent folder,
    // which is the useful view for both chart shapes: a folder chart's own folder, and a .sng
    // sitting among its neighbours.
    revealChart: (path) => {
      if (!isUnderLibrary(path, loadSettings(settingsPath).libraryFolders)) {
        throw new Error(`Refusing to open a path outside the library folders: ${path}`)
      }
      shell.showItemInFolder(path)
    },
    // Settings are re-read per call, exactly as revealChart does, so a library folder removed in
    // Settings a moment ago cannot still authorise a removal inside it.
    //
    // `shell.trashItem` is the whole disposal path. Electron's own failure modes reach the
    // renderer as a rejection: it throws on a filesystem with no trash, on a file it cannot
    // move, and on Linux when the desktop portal it needs is not there. All three leave the
    // chart on disk, which is why the row is not touched until this resolves.
    removeChart: async (path) => {
      const removal = await removeChart(db, path, loadSettings(settingsPath).libraryFolders, {
        trash: (target) => shell.trashItem(target)
      })
      // The chart is in the Trash by now. A failure here leaves a stale row on one page until
      // the next check, and must not be reported as a removal that did not happen.
      try {
        health.forgetChart(path)
      } catch (err) {
        console.error(`Dropping the health report of ${path} failed:`, err)
      }
      return removal
    },
    startScan: () => runScan(),
    cancelScan: () => scanner.cancel(),
    // Targeted re-index after an asset write. The alternative, waiting for the watcher's
    // debounce and then walking the whole library, is what the renderer used to guess a
    // delay for, and a guess that lands early shows the user "MISSING" on the asset they just
    // added. Going back through the scanner rather than patching flags in the renderer keeps
    // one definition of what hasVideo/hasAlbumArt/hasBackground/hasLyrics mean, and re-caches
    // the cover so a newly added album.png also gets a thumbnail.
    //
    // Failures are isolated per chart: a chart that no longer parses keeps whatever row it had,
    // exactly as it would in a full scan, and must not cost the other charts their refresh.
    rescanCharts: async (paths) => {
      const updated: ChartRecord[] = []
      for (const path of paths) {
        const row = getChartByPath(db, path)
        if (!row) continue
        try {
          await scanChart(
            db,
            { path, type: row.chartType },
            { dir: artDir, encode: encodeAlbumArt }
          )
        } catch (err) {
          console.error(`Rescan of ${path} failed:`, err)
        }
        updated.push(getChartByPath(db, path) ?? row)
      }
      return updated
    },
    addDownload: (r) => {
      const settings = loadSettings(settingsPath)
      return manager.add({
        md5: r.md5,
        url: chartFileUrl(r, settings.downloadVideos),
        folderName: resolveChartFolderName(settings.chartFolderName, r.meta)
      })
    },
    cancelDownload: (md5) => manager.cancel(md5),
    retryDownload: (md5) => manager.retry(md5),
    listDownloads: () => manager.list(),
    clearFinishedDownloads: () => manager.clearFinished(),
    readChartFiles: (path, chartType) => readChartFiles(path, chartType),
    readLyricLines: (path, chartType) => readLyricLines(path, chartType),
    readChartMetadata: (path, chartType) => readChartMetadata(path, chartType),
    // The metadata editor's save. libraryFolders are read at call time, matching every other
    // writer, so a folder removed in Settings stops being writable without a restart.
    //
    // The re-index is here rather than in the writer because it is the catalog's business and the
    // writer has never heard of the database. It goes through `scanChart`, the same path
    // `rescanCharts` uses, so one definition of what a row means survives: a hand-patched row
    // would be Encore's second opinion about a file it has just been told to re-read.
    // A chart with no row is not an error. The library scan has simply not reached it, and the
    // edit really did happen; `record: null` says so rather than inventing a row.
    writeChartMetadata: async (req) => {
      const written = await writeChartMetadata(
        req.path,
        req.fields,
        loadSettings(settingsPath).libraryFolders
      )
      const existing = getChartByPath(db, req.path)
      // No row means the library scan has not reached this chart, so there is no before and after
      // for `rekeyChartLists` to compare and nothing in the catalog a list could be matched
      // against either. The edit really did happen; `record: null` says so rather than inventing
      // a row, and the next scan brings both into step.
      if (existing === undefined || existing === null) {
        return { ...written, record: null, listMove: null }
      }
      const before = chartKey(existing)
      let reindexed = true
      try {
        await scanChart(
          db,
          { path: req.path, type: existing.chartType },
          {
            dir: artDir,
            encode: encodeAlbumArt
          }
        )
      } catch (err) {
        // The write succeeded and was verified; only the re-index failed. Reporting an error here
        // would tell the user their edit did not happen, which is the one thing that is not true.
        // The row is stale until the next scan, and the watcher will get to it.
        reindexed = false
        console.error(`Re-index of ${req.path} after a metadata edit failed:`, err)
      }
      const record = getChartByPath(db, req.path) ?? existing
      // Only against a row that was actually rewritten. `rekeyChartLists` asks the catalog whether
      // anything still answers to the old details, and against a stale row the edited chart would
      // answer that about itself: every rename would read as a second copy and the heart would be
      // copied instead of moved. A stale row still says the old names, so the favourite and the
      // entries still match it, and the next scan is where this gets picked up.
      const listMove = reindexed ? rekeyChartLists(db, before, chartKey(record)) : null
      return { ...written, record, listMove }
    },
    pickFolder: async (sender) => {
      const win =
        BrowserWindow.fromWebContents(sender as Electron.WebContents) ??
        BrowserWindow.getFocusedWindow()
      const result = win
        ? await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
        : await dialog.showOpenDialog({ properties: ['openDirectory'] })
      return result.canceled ? null : (result.filePaths[0] ?? null)
    },
    // A file dialog rather than a directory one, with the filter the platform calls for. Windows
    // starts a program by its `.exe`, so that is the only thing worth offering; on Linux the game
    // is an AppImage or a binary with no extension at all, and a filter there would hide the file
    // the user came to pick. The dialog attaches to the calling window, as pickFolder's does.
    pickExecutable: async (sender) => {
      const win =
        BrowserWindow.fromWebContents(sender as Electron.WebContents) ??
        BrowserWindow.getFocusedWindow()
      const options: Electron.OpenDialogOptions = {
        properties: ['openFile'],
        ...(process.platform === 'win32'
          ? { filters: [{ name: 'Programs', extensions: ['exe'] }] }
          : {})
      }
      const result = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)
      return result.canceled ? null : (result.filePaths[0] ?? null)
    },
    // The one place `process.platform` reaches the game rules, in the same arrangement
    // detectChartLibraries and the score-file locator use: the module takes the platform as a
    // parameter so its tests can cover the ones this machine is not. An empty path means "the
    // stored one" for the game asked about, which is what each Settings row asks on mount.
    gameExecutableReport: ({ path, game }) =>
      inspectGameExecutable(
        game,
        path.trim() === '' ? loadSettings(settingsPath)[GAME_PATH_KEY[game]] : path,
        process.platform
      ),
    // Settings are re-read per call, for the reason revealChart re-reads its folders: the path
    // that matters is the one stored now. The inspection, the refusal and the spawn are all in
    // launchConfiguredGame, which is the same code for both games and has the tests.
    launchGame: (game) => launchConfiguredGame(game, loadSettings(settingsPath), process.platform),
    windowControl: (action, sender) => {
      const win =
        BrowserWindow.fromWebContents(sender as Electron.WebContents) ??
        BrowserWindow.getFocusedWindow()
      if (!win) return
      if (action === 'minimize') win.minimize()
      else if (action === 'maximize') {
        if (win.isMaximized()) win.unmaximize()
        else win.maximize()
      } else win.close()
    },
    sidecarStatus: (name) => sidecarManager.status(name),
    sidecarInstall: (name) =>
      sidecarManager.install(name, (p: JobProgress) => send(IPC.evAssetProgress, p)),
    sidecarUpdate: (name) =>
      sidecarManager.update(name, (p: JobProgress) => send(IPC.evAssetProgress, p)),
    searchVideos: async (query) => {
      return searchVideos(await requireYtdlp(), query)
    },
    // downloadVideoForChart rather than downloadVideo: it files an AbortController under the
    // chart path so the cancel below has something to abort. The batch queue keeps supplying its
    // own signal (see its dep above), and its downloads are not the video button's to cancel.
    downloadVideo: async ({ chartPath, chartType, videoId }) => {
      const binPath = await requireYtdlp()
      return downloadVideoForChart(
        binPath,
        videoId,
        chartPath,
        chartType,
        (p: JobProgress) => send(IPC.evAssetProgress, p),
        loadSettings(settingsPath).libraryFolders
      )
    },
    cancelVideoDownload: (chartPath) => cancelChartVideoDownload(chartPath),
    searchAlbumArt: (term) => searchAlbumArt(term),
    // Every one of the three asset writers below keeps what it replaces in the repairs' store
    // (`fixBackupDir`), so the Issues tab can undo it. See assets/undoable-write.ts.
    downloadArt: ({ chartPath, chartType, url }) =>
      downloadArt(
        url,
        chartPath,
        chartType,
        loadSettings(settingsPath).libraryFolders,
        fixBackupDir()
      ),
    searchLyrics: ({ artist, track }) => searchLyrics(artist, track),
    // libraryFolders are read at call time so a settings change applies
    // without a restart (matches the art/video writers).
    // resolveLyricsTarget: the renderer sends the catalog (folder) path, but
    // injection needs the notes.chart file inside it.
    injectLyrics: async ({ chartPath, chartType, syncedLyrics }) =>
      injectLyrics(
        resolveLyricsTarget(chartPath, chartType),
        chartType,
        syncedLyrics,
        loadSettings(settingsPath).libraryFolders,
        fixBackupDir()
      ),
    // Renderer-generated background PNG bytes go through the same guarded writers as every
    // other asset. Awaited, not fire-and-forget: for a .sng this is a full repack, and
    // dropping the promise would resolve the renderer's invoke before the archive was rewritten,
    // reporting "BACKGROUND SAVED" over a write that could still fail.
    writeBackground: ({ chartPath, chartType, data }) =>
      writeBackground(
        chartPath,
        chartType,
        data,
        loadSettings(settingsPath).libraryFolders,
        fixBackupDir()
      ),
    assetCompleteCharts: (paths) => assetQueue.start(paths),
    assetBatchCancel: () => assetQueue.cancel(),
    // Issue scan: roots are resolved from settings at call time; progress
    // is forwarded over evAssetProgress (same channel as other asset jobs).
    scanIssues: () => health.full(),
    // Stops whichever check is reading the library: this one, or the one that follows a scan.
    cancelIssueScan: () => health.cancel(),
    // The one place the real home directory and platform enter the probe; detectChartLibraries
    // takes both as parameters so its tests can cover platforms this machine is not.
    // app.getPath('documents') goes through the Windows known-folder API, so a Documents folder
    // that OneDrive has redirected still resolves to where Clone Hero actually put the songs.
    detectLibraries: () =>
      detectChartLibraries(homedir(), process.platform, existsSync, app.getPath('documents')),
    // From the catalog now, so it answers after a restart. Null until a check has finished.
    lastIssues: () => health.report(),
    // Update checking. Rows come from the catalog at call time so a rescan since the last sweep
    // is picked up, and an empty `paths` means the whole library, the same "no payload means
    // everything" shape the issue scan uses.
    // What Chorus answered is stored as well as returned, because the chart page offers to take
    // a version and `applyUpdate` only takes one the store holds. `unknown` is not stored: it is
    // also what a lookup that failed comes back as.
    checkUpdates: async (paths) => {
      const summary = await updateService.check(paths)
      writeVerdicts(
        db,
        summary.verdicts.filter((v) => v.kind !== 'unknown'),
        Date.now()
      )
      send(IPC.evUpdatesLibrary, libraryUpdates.status())
      return summary
    },
    lastUpdates: () => updateService.lastResults(),
    cancelUpdateCheck: () => updateService.cancel(),
    // One fix, on one chart. The invariant lives in applyFix: the chart is re-scanned afterwards
    // and this rejects rather than reporting success if the Clone Hero chart hash moved.
    // Progress reuses evAssetProgress rather than a second channel, so the renderer's existing
    // asset-progress plumbing carries it; the jobId is keyed by chart so two fixes cannot be
    // confused for one.
    fixIssue: async (row) => {
      const jobId = `fix:${row.chartPath}`
      const report = (
        phase: string,
        percent: number | null,
        status: JobProgress['status'] = 'running',
        message: string | null = null
      ): void =>
        send(IPC.evAssetProgress, { jobId, kind: 'asset', phase, percent, message, status })
      report('starting', null)
      try {
        const rows = await runFix(row, {
          libraryFolders: loadSettings(settingsPath).libraryFolders,
          // Every repair keeps what it replaces, so none of them is irreversible. See
          // issues/backup-store.ts; the undo itself is issues/restore.ts.
          backupDir: fixBackupDir(),
          video: videoConverter,
          image: encodeSquareAlbumArt,
          onProgress: (p) => report(p.phase, p.percent)
        })
        recordRepair(row.chartPath, rows)
        report('complete', 100, 'done')
        return rows
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        // A cancel is not a failure, and the UI shows the two differently. The conversion path
        // is the only thing here that can be cancelled, and it says so in its message.
        const canceled = /cancell?ed/i.test(message)
        report('failed', null, canceled ? 'canceled' : 'error', message)
        throw err
      }
    },
    fixableIssueCodes: () =>
      fixableCodes({
        libraryFolders: loadSettings(settingsPath).libraryFolders,
        // Never read by an `availability` check, since none of them backs anything up, but the
        // field is required so a call site cannot silently mean "no undo" by omission.
        backupDir: fixBackupDir(),
        video: videoConverter,
        image: encodeSquareAlbumArt
      }),
    cancelIssueFix: (chartPath) => cancelFix(chartPath),
    listFixBackups: () => {
      const dir = fixBackupDir()
      return { backups: listBackups(dir), totalBytes: backupStoreBytes(dir) }
    },
    // Progress rides on evAssetProgress under a jobId keyed by the backup, exactly as a fix's does
    // under one keyed by chart, so the renderer's existing plumbing carries it and the undo button
    // says which of the three phases it is in rather than "Undoing…" for the length of a repack.
    // The terminal event matters as much as the running ones: without it a finished job would sit
    // in the renderer's store as permanently 'running'.
    // libraryFolders are read at call time, matching every other writer.
    restoreFixBackup: async (id) => {
      const jobId = `undo:${id}`
      const report = (
        phase: string,
        status: JobProgress['status'] = 'running',
        message: string | null = null
      ): void =>
        send(IPC.evAssetProgress, { jobId, kind: 'asset', phase, percent: null, message, status })
      try {
        const { backup, rows } = await restoreBackup(
          {
            storeDir: fixBackupDir(),
            libraryFolders: loadSettings(settingsPath).libraryFolders,
            onProgress: (p) => report(p.phase)
          },
          id
        )
        recordRepair(backup.chartPath, rows)
        report('complete', 'done')
        return { chartPath: backup.chartPath, rows }
      } catch (err) {
        // A refusal ("this chart has changed since the repair") arrives here as an error and is
        // the designed answer rather than a fault, but the renderer shows it against the entry
        // either way. This event exists to clear the job, not to carry the message.
        report('failed', 'error', err instanceof Error ? err.message : String(err))
        throw err
      }
    },
    clearFixBackups: () => clearBackups(fixBackupDir()),
    // Encore's own releases. Every one of these is answered on any target: on a snap or a build
    // run from source the status carries the reason instead of an offer, and the check is a
    // no-op rather than a request that goes nowhere.
    appUpdateStatus: () => appUpdates.status(),
    appUpdateCheck: () => appUpdates.check(),
    appUpdateDownload: () => appUpdates.download(),
    appUpdateInstall: () => appUpdates.install(),
    // Clone Hero's play data. The status merges what the watcher knows (where it is looking, and
    // what its last read found) with what the table holds, because "available" has to mean
    // "there is something to show" rather than "a file exists": a scorestats.json holding one
    // play we already recorded reads fine and still leaves nothing new to draw.
    playStatus: () => {
      const playCount = countPlays(db)
      return {
        available: playCount > 0,
        reason: plays.reason,
        path: plays.watchedPath,
        playCount
      }
    },
    playSummaries: (checksums) => chartPlaySummaries(db, checksums),
    playStats: () => playStats(db),
    playInsights: () => playInsights(db),
    playGoals: () => playGoals(db),
    // The lifetime read, gated the same way and for the same reason: `available` has to mean
    // "there is something to show", so it is a count of imported charts and not the existence of
    // a file. A Clone Hero that has never recorded a score has both files and nothing in them.
    playLifetime: ({ checksums }) => ({
      status: {
        available: countScoreCharts(db) > 0,
        reason: scoreFiles.reason,
        scoreDataPath: scoreFiles.watchedPaths?.scoreData ?? null,
        scoresExtPath: scoreFiles.watchedPaths?.scoresExt ?? null,
        lastImportAt: scoreFiles.lastImportAt,
        usedBackup: scoreFiles.usedBackup,
        pairRefused: scoreFiles.pairRefused,
        folderSource: scoreFolderSource
      },
      totals: lifetimeTotals(db),
      charts: chartLifetimes(db, checksums)
    }),
    // An empty folder means the one being watched, which is how Settings shows the probe's own
    // answer. Both cases are a listing of names and nothing else: Encore never opens a file here
    // and never writes into the folder, whoever chose it.
    scoreFolderReport: ({ folder }) =>
      inspectScoreFolder(scoreFolderOverride(folder) ?? scoreFiles.watchedFolder),
    // saveTextFile: the user explicitly chose the destination path via the
    // system dialog, so we write there directly. There is no library containment
    // guard here: this is the intentional user-chosen exception to the write policy.
    saveTextFile: async ({ defaultName, content }, sender) => {
      const win =
        BrowserWindow.fromWebContents(sender as Electron.WebContents) ??
        BrowserWindow.getFocusedWindow()
      const result = win
        ? await dialog.showSaveDialog(win, { defaultPath: defaultName })
        : await dialog.showSaveDialog({ defaultPath: defaultName })
      if (result.canceled || !result.filePath) return null
      // No library guard: user chose this path explicitly via the system dialog.
      writeFileSync(result.filePath, content, 'utf8')
      return result.filePath
    },
    // Chart import. Everything it needs from here arrives in this one call, and the importer it
    // builds is the only one: see import/handlers.ts.
    //
    // It takes the catalog and the same art cache options a scan does because it indexes each
    // chart it lands with `scanChart`, the function a library scan runs per chart, so an imported
    // chart is in the catalog without a walk of the library. The watcher still sees the new
    // folders and rescans two seconds later, exactly as it does after a download; every chart is
    // already current by then, and that rescan's terminal event is what the views redraw on.
    ...chartImportHandlers({
      db,
      archiveWorker: join(__dirname, 'archive-worker.js'),
      // Read per batch, like every writer's library folders.
      settings: () => loadSettings(settingsPath),
      art: { dir: artDir, encode: encodeAlbumArt },
      onUpdate: (snapshot) => send(IPC.evImportUpdate, snapshot),
      reservedNames: () => namesInFlight(),
      // Two dialogs, because only macOS has one that offers files and folders together. Both
      // allow several at once, and both attach to the calling window as pickFolder's does.
      showPicker: async (kind, sender) => {
        const win =
          BrowserWindow.fromWebContents(sender as Electron.WebContents) ??
          BrowserWindow.getFocusedWindow()
        const options: Electron.OpenDialogOptions =
          kind === 'folder'
            ? { properties: ['openDirectory', 'multiSelections'] }
            : {
                properties: ['openFile', 'multiSelections'],
                filters: [{ name: 'Charts', extensions: [...IMPORT_FILE_EXTENSIONS] }]
              }
        const result = win
          ? await dialog.showOpenDialog(win, options)
          : await dialog.showOpenDialog(options)
        return result.canceled ? [] : result.filePaths
      }
    }),
    healthSummary: () => health.summary(),
    healthBreakdown: () => health.breakdown(),
    healthMarks: (paths) => health.marks(paths),
    healthRows: (req) => health.rows(req),
    // The same full check `scanIssues` runs. The rows it resolves with are dropped here, in
    // main, which is the point of the channel: its caller draws counts.
    checkHealth: async () => {
      await health.full()
      return health.summary()
    },
    updateLibraryStatus: () => libraryUpdates.status(),
    checkLibraryUpdates: ({ full }) => libraryUpdates.check({ auto: false, full }),
    cancelLibraryUpdateCheck: () => libraryUpdates.cancel(),
    outdatedCharts: () => outdatedCharts(db),
    updateMarks: (paths) => updateMarks(db, paths),
    applyUpdate: ({ path, md5, how }) => {
      const offer = storedOffer(db, path, md5)
      if (offer === null) {
        throw new Error('That version is no longer on offer for this chart. Check again.')
      }
      const { local, remote } = offer
      const settings = loadSettings(settingsPath)
      const { name, artist, charter } = remote
      manager.addAgain({
        md5: remote.md5,
        url: chartFileUrl(remote, settings.downloadVideos),
        folderName: resolveChartFolderName(settings.chartFolderName, { name, artist, charter }),
        version: {
          path: local.path,
          chartType: local.chartType,
          how,
          localHash: local.chartHash,
          remoteHash: remote.chartHash
        }
      })
    },
    ignoreUpdate: (path) => {
      ignoreOffers(db, path, Date.now())
      return libraryUpdates.status()
    },
    unignoreUpdates: () => {
      forgetIgnoredOffers(db)
      return libraryUpdates.status()
    }
  })

  return { db, watcher, plays, yargScores, scoreFiles, appUpdates, health, libraryUpdates, tidy }
}

function bootstrap(): void {
  // A second instance would fight this one over the same catalog db and
  // .encore-tmp staging files; focus the existing window instead.
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.focus()
  })

  // This method will be called when Electron has finished
  // initialization and is ready to create browser windows.
  // Some APIs can only be used after this event occurs.
  app.whenReady().then(() => {
    // Set app user model id for windows
    electronApp.setAppUserModelId('com.electron')

    // Default open or close DevTools by F12 in development
    // and ignore CommandOrControl + R in production.
    // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
    app.on('browser-window-created', (_, window) => {
      optimizer.watchWindowShortcuts(window)
    })

    // Before createWindow(): a window that loads while encore-art is unhandled gets hard
    // failures for the covers on its first paint, and nothing retries them.
    registerArtProtocol(artCacheDir())

    const { db, watcher, plays, yargScores, scoreFiles, appUpdates, health, libraryUpdates, tidy } =
      wireIpc()
    // Start the library watcher with the current folder paths.
    const initialFolders = loadSettings(
      join(app.getPath('userData'), 'settings.json')
    ).libraryFolders.map((f) => f.path)
    watcher.start(initialFolders).catch((err: unknown) => {
      console.error('LibraryWatcher start failed:', err)
    })
    // Unawaited, and with no error path to speak of, unlike the library watcher above. `start`
    // reads the score file once and then watches its directory, and it resolves rather than
    // rejecting on every case it can meet: no Clone Hero installed, no score yet, a platform
    // whose location is unknown. The catch is only for the watcher itself throwing, which would
    // otherwise be an unhandled rejection in main.
    void plays.start().catch((err: unknown) => {
      console.error('PlayWatcher start failed:', err)
    })
    // Unawaited for the same reasons, and with one of its own: its first act is to import the
    // score files, which is a read of a few kilobytes and a diff, and nothing on screen is
    // waiting for it. Every case it can meet resolves rather than rejecting.
    void scoreFiles.start().catch((err: unknown) => {
      console.error('ScoreFileWatcher start failed:', err)
    })
    void yargScores.start().catch((err: unknown) => {
      console.error('YargScoreWatcher start failed:', err)
    })
    // Close on clean exit so WAL checkpoints back into the main db file.
    app.on('will-quit', () => {
      clearTimeout(healthAtLaunch)
      clearTimeout(firstUpdateCheck)
      clearInterval(updateCheckTimer)
      // Both stop reading and asking at once. What each had stored stays stored, which is what
      // makes stopping them here safe: the next launch picks up the charts they did not reach.
      health.cancel()
      libraryUpdates.cancel()
      // The song being moved is finished or put back, and none is started after it.
      tidy.stop()
      // Before the database closes, so an import between two songs does not write into it after.
      void yargScores.stop()
      db.close()
      void watcher.stop()
      void plays.stop()
      void scoreFiles.stop()
    })

    createWindow()

    // Startup check, deliberately after the window and deliberately unawaited. It is one HTTPS
    // request to GitHub, and nothing on screen depends on its answer: the Settings panel reads
    // the result from `appUpdateStatus` whenever it is opened, and the state arrives on
    // evAppUpdate if a window is already listening. `check()` resolves rather than rejecting on
    // every failure it knows about, so a machine that is offline at launch, or behind a captive
    // portal, ends the check in the `error` state nobody is looking at, and the window came up
    // at the same moment it always does. The `catch` is for the case the service itself throws,
    // which would otherwise be an unhandled rejection in the main process.
    void appUpdates.check().catch((err: unknown) => {
      console.error('Update check failed:', err)
    })

    // Bring the issue report up to date with the catalog, once the window has had its first
    // few seconds to itself. On an ordinary launch this is one pass over the catalog that finds
    // nothing due, 2.5 ms measured over 5,000 charts.
    // The launch it exists for is the first one after upgrading to a build that keeps a
    // report: the catalog is full, nothing has been read for issues, and without this the
    // health marks would stay blank until something happened to start a scan. That one launch
    // reads the whole library in the background, at about the cost of the scan that indexed it.
    const healthAtLaunch = setTimeout(() => void health.incremental(), HEALTH_AT_LAUNCH_MS)

    // The library-wide check against Chorus, by itself, at most once a day. `check` enforces
    // the day; the hourly timer is only there for a window left open past it.
    //
    // Packaged builds only. A build run from source, the smoke walk and the measurement
    // harnesses all open a real catalog and would otherwise each send a third party a few
    // hundred requests nobody asked for. The channel that runs it on request works everywhere.
    const askChorus = (): void => {
      if (!app.isPackaged) return
      void libraryUpdates.check({ auto: true }).catch((err: unknown) => {
        console.error('Library update check failed:', err)
      })
    }
    const firstUpdateCheck = setTimeout(askChorus, UPDATE_CHECK_AT_LAUNCH_MS)
    const updateCheckTimer = setInterval(askChorus, UPDATE_CHECK_POLL_MS)

    app.on('activate', function () {
      // On macOS it's common to re-create a window in the app when the
      // dock icon is clicked and there are no other windows open.
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  // Quit when all windows are closed, except on macOS. There, it's common
  // for applications and their menu bar to stay active until the user quits
  // explicitly with Cmd + Q.
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })
}

// Top level, not inside a ready handler: registerSchemesAsPrivileged is only honoured while the
// app is still starting up, so this is deliberately the earliest point in the process.
registerArtScheme()

if (app.requestSingleInstanceLock()) {
  bootstrap()
} else {
  app.quit()
}
