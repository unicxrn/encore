import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '../shared/ipc-contract'
import type {
  CatalogFacets,
  CatalogFilter,
  ChartRecord,
  DownloadRequest,
  QueuedDownload,
  Settings
} from '../shared/schemas'
import type { ChartRemoval } from '../shared/chart-removal'
import type { Favourite } from '../shared/favourites'
import type { CatalogGroups, GroupKind } from '../shared/catalog-groups'
import type { Part } from '../shared/levels'
import type { TidyPlan, TidyResult } from '../shared/tidy'
import type { PlayGoals } from '../shared/goals'
import { readableRefusal } from '../shared/ipc-error'
import type { Setlist } from '../shared/setlists'
import type { SetlistGame, SetlistGames, SetlistSent } from '../shared/setlist-send'
import type { DuplicateReport } from '../shared/duplicates'
import type { LibraryComposition, LibraryStorage } from '../shared/library-stats'
import type { AlbumArtResult } from '../main/assets/art'
import type { LibraryCandidate } from '../main/catalog/detect-library'
import type { ChartIssueRow } from '../main/catalog/issues'
import type { FixBackup } from '../main/issues/backup-store'
import type { FixableCode } from '../main/issues/fix'
import type {
  ChartMetadataRead,
  ChartMetadataSaved,
  ChartMetadataWriteRequest
} from '../main/metadata/edit'
import type { LyricsSearchResult } from '../main/assets/lyrics'
import type { LyricLinesResult } from '../main/catalog/lyric-lines'
import type { SidecarName, SidecarStatus } from '../main/sidecars/manager'
import type { VideoSearchResult } from '../main/sidecars/ytdlp'
import type {
  ChartVerdict,
  OutdatedChart,
  UpdateCheckSummary,
  UpdateLibraryStatus,
  UpdateMark,
  UpdateApplyRequest
} from '../shared/updates'
import type {
  HealthBreakdown,
  HealthMark,
  HealthRowsPage,
  HealthRowsRequest,
  HealthSummary
} from '../shared/health'
import type { AppUpdateStatus } from '../shared/app-update'
import type {
  ChartPlaySummary,
  LifetimeScores,
  PlayDataStatus,
  PlayInsights,
  PlayStats
} from '../shared/play'
import type { ScoreFolderReport } from '../shared/score-folder'
import type { GameExecutableReport, GameId } from '../shared/game-launch'
import { webUtils } from 'electron'
import { IMPORT_MAX_PATHS, type ImportPickKind, type ImportSnapshot } from '../shared/import'

type Unsubscribe = () => void

const subscribe =
  (channel: string) =>
  (callback: (data: unknown) => void): Unsubscribe => {
    const listener = (_e: unknown, data: unknown): void => callback(data)
    ipcRenderer.on(channel, listener)
    return () => {
      ipcRenderer.removeListener(channel, listener)
    }
  }

/**
 * Ask main, and pass its refusals on in its own words.
 *
 * Electron wraps an error thrown in main as `Error invoking remote method 'setlists:create':
 * Error: You already have a setlist called x.` The sentence at the end was written for the user
 * and every screen prints the message it is handed, so what Electron adds is taken off here,
 * once.
 */
const call = async <T>(channel: string, ...args: unknown[]): Promise<T> => {
  try {
    return (await ipcRenderer.invoke(channel, ...args)) as T
  } catch (err) {
    throw new Error(readableRefusal(err instanceof Error ? err.message : String(err)))
  }
}

const api = {
  /**
   * Which operating system this is, as Node reports it: 'linux', 'win32', 'darwin'.
   *
   * A value rather than a channel, and read here rather than in the renderer, for three reasons.
   * `navigator.platform` is deprecated and the renderer's own comment on it says so
   * (lib/shortcuts.ts); there it picks a key cap glyph and being wrong costs a wrong symbol,
   * whereas the Issues view uses this to decide whether a chart is faulty, and being wrong there
   * either calls a working chart broken or stays quiet about a broken one. `process.platform` is
   * what every platform-dependent decision in main already reads (catalog/detect-library.ts,
   * play/location.ts, app-update/target.ts), and the preload runs in the same process with the
   * same Node, so it is the same answer without a round trip. And it cannot change while the
   * process runs, so an async channel would buy nothing and would leave the first render, which
   * is when the issue list is drawn, with no platform at all.
   */
  platform: process.platform,
  settingsGet: (): Promise<Settings> => call(IPC.settingsGet),
  settingsSet: (s: Settings): Promise<void> => call(IPC.settingsSet, s),
  catalogQuery: (f: Partial<CatalogFilter>): Promise<ChartRecord[]> => call(IPC.catalogQuery, f),
  catalogCount: (f: Partial<CatalogFilter>): Promise<number> => call(IPC.catalogCount, f),
  catalogScan: (): Promise<void> => call(IPC.catalogScan),
  // Stops the running library scan. Resolves once main has fired the abort, not once the scan has
  // unwound. Charts already open finish first. Unlike issuesScanCancel there is no scan promise
  // to reject, because catalogScan resolved back when the scan STARTED; watch onScanProgress for
  // the terminal `canceled` event instead. Charts scanned before the cancel keep their rows, so
  // the catalog is left partial, never wrong: running the scan again fills in the rest.
  catalogScanCancel: (): Promise<void> => call(IPC.catalogScanCancel),
  // Re-index the named charts now and hand back their fresh rows, instead of waiting on the
  // library watcher's debounced full scan. Asset writes go through this so the state a user is
  // looking at stops being a guess about how long a rescan takes. Rows for paths the catalog
  // does not know are omitted, so results are matched to the input by path, not by index.
  rescanCharts: (paths: string[]): Promise<ChartRecord[]> => call(IPC.catalogRescanCharts, paths),
  /** Whether the library has each song, whoever charted it. */
  ownsSongs: (songs: { name: string; artist: string }[]): Promise<boolean[]> =>
    call(IPC.catalogOwnsSongs, songs),
  existsByMeta: (keys: { name: string; artist: string; charter: string }[]): Promise<boolean[]> =>
    call(IPC.catalogExistsByMeta, keys),
  // The distinct artists, genres, charters and years the catalog holds, so the Installed view's
  // pickers can only offer a value some chart actually has. Describes the whole catalog, not the
  // current filter: narrowing the lists as filters are applied would take options away the moment
  // they were used.
  catalogFacets: (): Promise<CatalogFacets> => call(IPC.catalogFacets),
  tidyPlan: (keepFolders: boolean): Promise<TidyPlan> => call(IPC.tidyPlan, keepFolders),
  tidyRun: (id: number): Promise<TidyResult> => call(IPC.tidyRun, id),
  tidyUndo: (): Promise<TidyResult> => call(IPC.tidyUndo),
  tidyStop: (): Promise<void> => call(IPC.tidyStop),
  onTidy: subscribe(IPC.evTidy),
  catalogGroups: (request: {
    by: GroupKind
    part?: Part
    filter: Partial<CatalogFilter>
  }): Promise<CatalogGroups> => call(IPC.catalogGroups, request),
  // Every chart the user hearted. Read once on mount and kept as a set, because the rail asks
  // about whatever chart is in front of it on every navigation and a call per chart would be a
  // round trip to answer a question the renderer already has the data for.
  favouritesList: (): Promise<Favourite[]> => call(IPC.favouritesList),
  // Heart a chart or un-heart it, answering with the list as it now stands. The three fields are
  // the chart's own, raw: main strips the markup and decides what is stored, so two screens
  // hearting the same chart cannot write two rows. See shared/favourites.ts.
  favouritesSet: (req: {
    name?: string | null
    artist?: string | null
    charter?: string | null
    favourite: boolean
  }): Promise<Favourite[]> => call(IPC.favouritesSet, req),
  // The setlists the user built, entries included. Read once on mount and kept, because the rail
  // asks which setlists hold whatever chart is in front of it on every navigation and the sidebar
  // draws how many there are on every render.
  setlistsList: (): Promise<Setlist[]> => call(IPC.setlistsList),
  // The five writes. Each answers with the whole list, so the renderer never reconstructs what
  // main stored. Names arrive as the user typed them: main collapses the whitespace and decides
  // whether the name is one it will keep.
  setlistsCreate: (req: { name: string }): Promise<Setlist[]> => call(IPC.setlistsCreate, req),
  setlistsRename: (req: { id: string; name: string }): Promise<Setlist[]> =>
    call(IPC.setlistsRename, req),
  setlistsDelete: (req: { id: string }): Promise<Setlist[]> => call(IPC.setlistsDelete, req),
  // The chart's own three fields, raw, exactly as favouritesSet takes them and for the same
  // reason: main strips the markup and decides what is stored, so two screens adding the same
  // chart cannot write two rows. See shared/setlists.ts.
  setlistsSetEntry: (req: {
    id: string
    name?: string | null
    artist?: string | null
    charter?: string | null
    member: boolean
  }): Promise<Setlist[]> => call(IPC.setlistsSetEntry, req),
  setlistsMoveEntry: (req: {
    id: string
    name?: string | null
    artist?: string | null
    charter?: string | null
    delta: -1 | 1
  }): Promise<Setlist[]> => call(IPC.setlistsMoveEntry, req),
  // The library's row per entry, in the setlist's order, null where it holds none. Asked when a
  // setlist is opened rather than per launch, because it is the only part of a setlist that
  // depends on what is currently on disk.
  setlistsCharts: (req: { id: string }): Promise<(ChartRecord | null)[]> =>
    call(IPC.setlistsCharts, req),
  setlistsGames: (): Promise<SetlistGames> => call(IPC.setlistsGames),
  setlistsSend: (req: { id: string; game: SetlistGame }): Promise<SetlistSent> =>
    call(IPC.setlistsSend, req),
  // What the library holds more than one copy of, in three separate relationships: the same
  // chart file installed twice, several versions of one charter's chart, and the same song by
  // different charters. The third is not a fault and is labelled so. Read straight out of the
  // catalog, so it answers in a few tens of milliseconds on a library of any size and needs no
  // scan first; charts the scanner has not reached are simply not in it.
  catalogDuplicates: (): Promise<DuplicateReport> => call(IPC.catalogDuplicates),
  // What the library is made of: totals, and counts by genre, charter, decade, length and
  // intensity, all computed in SQL in one statement. `top` is how many genres and charters are
  // named before the rest are summed, and defaults to five. Ask on mount and after a scan,
  // never per keystroke: it reads every row.
  catalogComposition: (request: { top?: number } = {}): Promise<LibraryComposition> =>
    call(IPC.catalogComposition, request),
  // How big the library is and how much of it is video. Usually one SUM over stored sizes. The
  // first ask after upgrading measures every chart that has never been measured before it
  // resolves, which takes seconds on a large library, so draw a waiting state and not a zero.
  catalogStorage: (): Promise<LibraryStorage> => call(IPC.catalogStorage),
  downloadAdd: (r: DownloadRequest): Promise<void> => call(IPC.downloadAdd, r),
  downloadCancel: (md5: string): Promise<void> => call(IPC.downloadCancel, md5),
  downloadRetry: (md5: string): Promise<void> => call(IPC.downloadRetry, md5),
  downloadList: (): Promise<QueuedDownload[]> => call(IPC.downloadList),
  clearFinished: (): Promise<void> => call(IPC.downloadClearFinished),
  windowControl: (action: 'minimize' | 'maximize' | 'close'): Promise<void> =>
    call(IPC.windowControl, action),
  pickFolder: (): Promise<string | null> => call(IPC.dialogPickFolder),
  // A file dialog, for the program a game is started by. Separate from pickFolder because it
  // opens on a file and because the filter it offers depends on the platform. Returns the chosen
  // path, or null if the dialog was cancelled. Choosing a path does not store it: pass it to
  // gameExecutable first, which is what refuses one that could not run.
  pickExecutable: (): Promise<string | null> => call(IPC.dialogPickExecutable),
  // What Encore makes of one path: whether anything is there, whether it is a file, and whether
  // it is one this platform could start. Call it with a path the user has just picked to find out
  // whether it is any use before storing it, or with '' to be told about the stored one.
  // `game` says whose path it is, 'cloneHero' or 'yarg', and is Clone Hero when left out.
  // `describeGameExecutable` in shared/game-launch.ts turns the answer into the sentence to show.
  gameExecutable: (path: string, game: GameId = 'cloneHero'): Promise<GameExecutableReport> =>
    call(IPC.gameExecutable, { path, game }),
  // Starts Clone Hero or YARG from its stored path and lets go of it: the game outlives Encore,
  // and quitting Encore does not take it with it. Resolves once the operating system has accepted
  // the process, and rejects with a sentence to show when the path cannot be run or the spawn
  // failed. Takes the game and no path, deliberately: the setting is what it runs. Clone Hero
  // when called with nothing, which is what the call meant before there were two.
  gameLaunch: (game: GameId = 'cloneHero'): Promise<void> => call(IPC.gameLaunch, { game }),
  // Structured clone copies the file buffers across the IPC boundary, which is fine at
  // chart scale (tens of MB worst case).
  chartReadFiles: (req: {
    path: string
    chartType: 'folder' | 'sng'
  }): Promise<{ fileName: string; data: Uint8Array }[]> => call(IPC.chartReadFiles, req),
  // Opens the system file manager with this chart selected. Changes nothing on disk. Rejects
  // for a path outside the configured library folders.
  chartReveal: (path: string): Promise<void> => call(IPC.chartReveal, path),
  // Moves the chart to the system Trash and forgets its catalog row. Resolves with what
  // happened; rejects when the trash failed, in which case nothing changed. Rejects for a path
  // outside the configured library folders.
  chartRemove: (path: string): Promise<ChartRemoval> => call(IPC.chartRemove, path),
  chartLyricLines: (req: {
    path: string
    chartType: 'folder' | 'sng'
  }): Promise<LyricLinesResult> => call(IPC.chartLyricLines, req),
  // The six editable song.ini fields as the chart really holds them, the seven gameplay keys the
  // editor shows and will not edit, and a sentence when this chart cannot be edited at all.
  // Reads, never writes.
  chartReadMetadata: (req: {
    path: string
    chartType: 'folder' | 'sng'
  }): Promise<ChartMetadataRead> => call(IPC.chartReadMetadata, req),
  // Writes what the user typed into the chart, through the one write path, and resolves only
  // after main has re-scanned it and proved both multiplayer identities are unchanged and every
  // field reads back as asked. `fields` carries only what changed; a key not in it is a line the
  // ini editor never looks at. Rejects with a sentence to show.
  chartWriteMetadata: (req: ChartMetadataWriteRequest): Promise<ChartMetadataSaved> =>
    call(IPC.chartWriteMetadata, req),
  sidecarStatus: (name: SidecarName): Promise<SidecarStatus> => call(IPC.sidecarStatus, name),
  sidecarInstall: (name: SidecarName): Promise<void> => call(IPC.sidecarInstall, name),
  sidecarUpdate: (name: SidecarName): Promise<void> => call(IPC.sidecarUpdate, name),
  videoSearch: (query: string): Promise<VideoSearchResult[]> => call(IPC.videoSearch, query),
  // Progress arrives on onAssetProgress (jobId `video:<chartPath>`); the invoke itself only
  // resolves at the end of the job, and rejects with an abort message when videoCancel stops it.
  // chartType comes off the catalog row, as it does for artDownload: for a .sng the download
  // is staged next to the archive and repacked in, so the job stays 'running' through the
  // repack and only reports 'done' once the archive has been replaced.
  videoDownload: (req: {
    chartPath: string
    chartType: 'folder' | 'sng'
    videoId: string
  }): Promise<void> => call(IPC.videoDownload, req),
  // Stops the download running on that chart, keyed by chart path because that is all the two
  // calls share. Resolves once main has fired the abort, not once the download has unwound.
  // The download's own promise is where that lands.
  videoCancel: (chartPath: string): Promise<void> => call(IPC.videoCancel, chartPath),
  artSearch: (term: string): Promise<AlbumArtResult[]> => call(IPC.artSearch, term),
  // chartType comes straight off the chart's catalog row and picks the writer in main
  // (sibling file for a folder chart, archive repack for a .sng).
  artDownload: (req: {
    chartPath: string
    chartType: 'folder' | 'sng'
    url: string
  }): Promise<string> => call(IPC.artDownload, req),
  lyricsSearch: (req: { artist: string; track: string }): Promise<LyricsSearchResult[]> =>
    call(IPC.lyricsSearch, req),
  // .chart charts only. A .mid is rejected by main with a clear message, whether it sits in a
  // folder or inside a .sng. chartType comes off the catalog row, as it does for artDownload.
  lyricsInject: (req: {
    chartPath: string
    chartType: 'folder' | 'sng'
    syncedLyrics: string
  }): Promise<void> => call(IPC.lyricsInject, req),
  // Generated background PNG bytes produced by the renderer canvas are sent
  // to main for guarded writing into the chart.
  writeBackground: (req: {
    chartPath: string
    chartType: 'folder' | 'sng'
    data: Uint8Array
  }): Promise<void> => call(IPC.assetWriteBackground, req),
  // Batch "Complete missing": fills video/art/lyrics for up to 100 charts
  // sequentially in main. Progress arrives on onAssetProgress (jobId
  // 'asset-batch'); the invoke resolves as soon as the batch is queued and
  // rejects when a batch is already running.
  assetCompleteCharts: (paths: string[]): Promise<void> => call(IPC.assetCompleteCharts, paths),
  assetBatchCancel: (): Promise<void> => call(IPC.assetBatchCancel),
  // Looks for a Clone Hero install the user already has, so a first run can offer their existing
  // songs folder by path instead of asking them to find it. Returns [] when there is nothing to
  // offer, including on platforms whose Clone Hero location has not been established.
  // A returned candidate may have chartCount 0: the folder is there but holds no charts.
  libraryDetect: (): Promise<LibraryCandidate[]> => call(IPC.libraryDetect),
  // Issue scanning: scans all configured library folders; progress arrives on
  // onAssetProgress. issuesLast returns the stored report, null until a check has finished.
  issuesScan: (): Promise<ChartIssueRow[]> => call(IPC.issuesScan),
  // Stops the running scan. Resolves once main has fired the abort, not once the scan has
  // unwound. The scan's own promise is where that lands, and it REJECTS rather than resolving
  // with the rows it had reached. Treat that rejection as the cancel you asked for, not as a
  // failure; `issuesLast` still holds the previous complete report.
  issuesScanCancel: (): Promise<void> => call(IPC.issuesScanCancel),
  issuesLast: (): Promise<ChartIssueRow[] | null> => call(IPC.issuesLast),
  // Repairs one issue row and resolves with THAT CHART's fresh rows. The library-wide report is
  // not re-run. Every fix re-scans the chart afterwards and refuses to report success if the
  // Clone Hero chart hash moved, so a resolved promise means the chart is still playable with
  // everyone who has the original. Progress arrives on onAssetProgress under jobId
  // `fix:<chartPath>`; a video conversion takes 35-70 s, so expect to show it.
  issuesFix: (row: ChartIssueRow): Promise<ChartIssueRow[]> => call(IPC.issuesFix, row),
  // Which issue codes Encore can repair, and for one it currently cannot, why, so a row can
  // offer the ffmpeg install instead of a button that fails. Ask once, before rendering rows.
  issuesFixable: (): Promise<FixableCode[]> => call(IPC.issuesFixable),
  // Stops the fix running on that chart. Resolves once main has fired the abort, not once the
  // fix has unwound. The fix's own promise is where that lands.
  issuesFixCancel: (chartPath: string): Promise<void> => call(IPC.issuesFixCancel, chartPath),
  // What can still be undone, and what the undo history costs on disk. Every fix copies aside
  // what it replaces, so this is one entry per repair that has not yet been undone or cleared.
  // Newest first. `totalBytes` is what Settings shows beside the button that clears the lot.
  backupsList: (): Promise<{ backups: FixBackup[]; totalBytes: number }> => call(IPC.backupsList),
  // Puts one repair's original back and resolves with that chart's fresh rows, exactly as
  // issuesFix does. It REJECTS rather than restoring when the chart has changed since the repair
  // That is the designed answer, not a failure to work around: writing the original over a file
  // something else has since replaced would be a second irreversible loss. Progress arrives on
  // onAssetProgress under jobId `undo:<id>`.
  backupsRestore: (id: string): Promise<{ chartPath: string; rows: ChartIssueRow[] }> =>
    call(IPC.backupsRestore, id),
  // Deletes every backup. After this nothing that has been repaired can be undone, which is why
  // the UI asks first.
  backupsClear: (): Promise<void> => call(IPC.backupsClear),
  // Shows a system save-file dialog pre-filled with defaultName, then writes
  // content to the chosen path. Returns the path on success or null if canceled.
  saveTextFile: (req: { defaultName: string; content: string }): Promise<string | null> =>
    call(IPC.saveTextFile, req),
  // Asks Chorus whether it holds a different version of these charts; [] means the whole
  // library. This is never automatic, because each chart can cost a request against a
  // 50-per-minute limit, so it belongs behind something the user pressed. Progress arrives on
  // onUpdateProgress; the promise resolves with the finished verdicts.
  updatesCheck: (paths: string[] = []): Promise<UpdateCheckSummary> =>
    call(IPC.updatesCheck, { paths }),
  // The verdicts gathered so far this session, so a Library badge costs nothing. Not persisted:
  // it describes a remote index that moves, and a badge restored from disk could point at an
  // offer that no longer exists.
  updatesLast: (): Promise<ChartVerdict[]> => call(IPC.updatesLast),
  // Stops the running sweep. The sweep's own promise rejects with the abort.
  updatesCancel: (): Promise<void> => call(IPC.updatesCancel),
  // Updating Encore itself, which is not what the three calls above do: those ask Chorus about
  // chart versions. `appUpdateStatus` is a read of what main already knows and costs no network,
  // so a panel can mount on it and see the startup check's answer.
  appUpdateStatus: (): Promise<AppUpdateStatus> => call(IPC.appUpdateStatus),
  // Asks GitHub. Resolves with the finished status rather than rejecting, because a failed check
  // is one of the states the row draws. On a snap, or a build run from source, it resolves
  // straight back with the status saying why, without a request.
  appUpdateCheck: (): Promise<AppUpdateStatus> => call(IPC.appUpdateCheck),
  // Downloads the release the last check found; resolves once it is staged on disk, with
  // progress arriving on onAppUpdate meanwhile. Refused, by resolving unchanged, unless a check
  // found something to download.
  appUpdateDownload: (): Promise<AppUpdateStatus> => call(IPC.appUpdateDownload),
  // Quits Encore and applies the staged update. Resolves with false when nothing is staged; when
  // something is, the app is closing and the promise has nowhere to resolve to. On the deb this
  // is the point the system asks for a password.
  appUpdateInstall: (): Promise<boolean> => call(IPC.appUpdateInstall),
  // Clone Hero's own play data. `playStatus` is the gate: ask it before drawing anything, since
  // `available: false` is the ordinary answer for a user with no Clone Hero on this machine and
  // is a state to render rather than an error.
  playStatus: (): Promise<PlayDataStatus> => call(IPC.playStatus),
  // Summaries for the charts named by Clone Hero checksum (`cloneHeroChecksum` on ChartRecord).
  // A checksum with no play is omitted from the result rather than returned as zeroes, so the
  // result can be shorter than the input and is matched up by checksum.
  playSummaries: (checksums: string[]): Promise<ChartPlaySummary[]> =>
    call(IPC.playSummaries, checksums),
  // Every aggregate a stats view needs, in one call.
  playStats: (): Promise<PlayStats> => call(IPC.playStats),
  // The rest of what the Stats tab draws: the history by day, how much of the library has a play
  // on record, the charters behind those plays, and the last few plays. Behind the same gate as
  // the other three, and the only one that also reads the catalog.
  playInsights: (): Promise<PlayInsights> => call(IPC.playInsights),
  playGoals: (): Promise<PlayGoals> => call(IPC.playGoals),
  // What Clone Hero's own score files hold: a lifetime play count and a best score per chart,
  // from before Encore was installed, plus the totals. A different source from the four above and
  // a different span of time, so it carries its own status rather than sitting behind playStatus.
  //
  // Pass checksums to narrow the per-chart rows to a page; omit them for every chart the files
  // know of. `totals` covers everything either way. Nothing here has a date, and `lifetimePlays`
  // already includes the plays the four calls above report: the two are never added.
  playLifetime: (checksums?: string[]): Promise<LifetimeScores> =>
    call(IPC.playLifetime, checksums === undefined ? {} : { checksums }),
  // What a folder holds of Clone Hero's score files, by name. Call it with a folder the user has
  // just picked to find out whether it is any use before storing it, or with '' to be told where
  // Encore is reading now. It lists names; it opens nothing and writes nothing.
  scoreFolderReport: (folder: string): Promise<ScoreFolderReport> =>
    call(IPC.playScoreFolder, { folder }),
  onDownloadUpdate: subscribe(IPC.evDownloadUpdate),
  onScanProgress: subscribe(IPC.evScanProgress),
  onAssetProgress: subscribe(IPC.evAssetProgress),
  onUpdateProgress: subscribe(IPC.evUpdateProgress),
  onAppUpdate: subscribe(IPC.evAppUpdate),
  // Fires when a NEW play is recorded, and when an import of the score files writes something.
  // Never for the repeated reads of an unchanged file, which is almost every read either watcher
  // makes. Carries no payload: re-read whichever of the calls above you are drawing.
  onPlayRecorded: subscribe(IPC.evPlayRecorded),
  // Import what was dropped on the window. Takes the File objects off the drop itself and not
  // paths, and that is the point of it: `webUtils.getPathForFile` is the supported way to learn
  // where a dropped file is (the `path` property a File used to carry was removed in Electron
  // 32), it only works here in the preload, and doing the lookup here means the page never holds
  // a path and cannot name one that was not dragged in. A File with nothing on disk behind it,
  // which is what dragging an image out of a web page gives, has no path and is left out.
  //
  // Resolves with how many items were queued, so 0 means nothing dropped was a file on this
  // computer. It does not wait for the import; watch onImportUpdate. Main checks every path
  // again before reading it.
  importDropped: (files: readonly File[]): Promise<number> => {
    const paths: string[] = []
    for (const file of files) {
      let path = ''
      try {
        path = webUtils.getPathForFile(file)
      } catch {
        // Not a File at all. Whatever handed it over, it names nothing to import.
      }
      if (path !== '') paths.push(path)
    }
    if (paths.length === 0) return Promise.resolve(0)
    return call(IPC.importAdd, { paths: paths.slice(0, IMPORT_MAX_PATHS) })
  },
  // Opens a system dialog and imports what is chosen: 'files' for .zip and .sng, 'folder' for a
  // chart folder or a folder of them. Two dialogs because only macOS has one that offers both.
  // Resolves with how many items were queued, 0 when the dialog was dismissed. The chosen paths
  // stay in main.
  importPick: (kind: ImportPickKind = 'files'): Promise<number> => call(IPC.importPick, kind),
  // Imports a finished source again and this time lands the charts that were skipped as a
  // different version of one already in the library, beside the one that is there. `id` is the
  // source's own from the snapshot. False when it names nothing that was skipped that way.
  importKeepBoth: (id: number): Promise<boolean> => call(IPC.importKeepBoth, id),
  // Stops the running import and drops what is queued behind it. Charts that had already landed
  // stay in the library.
  importCancel: (): Promise<void> => call(IPC.importCancel),
  importList: (): Promise<ImportSnapshot> => call(IPC.importList),
  importClearFinished: (): Promise<void> => call(IPC.importClearFinished),
  onImportUpdate: subscribe(IPC.evImportUpdate),
  // The library's health as counts: how many charts are broken, repairable or noted, by
  // severity, with when the library was last checked, against how many charts, and the check
  // running now. One small object however large the report is, so this is what a badge or a
  // tile reads. Null `checkedAt` means no check has ever finished.
  healthSummary: (): Promise<HealthSummary> => call(IPC.healthSummary),
  // The same findings counted by group and by code, for a page that lists the library's
  // problems by kind. Costs more than the summary on a large library, so ask for it where it
  // is drawn and not at launch.
  healthBreakdown: (): Promise<HealthBreakdown> => call(IPC.healthBreakdown),
  // What each of these charts carries: its counts, the worst severity among them and up to
  // three findings to name. Call it once per page of rows, never per row; at most 250 paths.
  // A chart nobody has checked is left out of the answer, which is not the same as a clean
  // one: a clean chart has a mark whose `worst` is null.
  healthMarks: (paths: string[]): Promise<HealthMark[]> => call(IPC.healthMarks, { paths }),
  // One page of findings, worst first, each with its grade, the action that repairs it and the
  // chart's catalog row. Every field of the request narrows; `limit: 0` answers with the two
  // counts and no rows, which is how a card gets its number. A row's first four fields are what
  // `issuesFix` takes.
  healthRows: (req: Partial<HealthRowsRequest> = {}): Promise<HealthRowsPage> =>
    call(IPC.healthRows, req),
  // Read every chart and replace the report, resolving with the new summary. The check
  // `issuesScan` runs, without its 24,000 rows. Progress arrives on onHealth, and on
  // onAssetProgress under jobId 'issue-scan' as it always has. Stopped by `issuesScanCancel`,
  // and then it REJECTS, as `issuesScan` does: treat that as the cancel you asked for.
  healthCheck: (): Promise<HealthSummary> => call(IPC.healthCheck),
  // Where the library-wide check against Chorus stands: when it last ran and how it ended, how
  // many charts have an answer, how many are outdated, how many are due, and the run in flight.
  // Costs no request.
  updatesLibraryStatus: (): Promise<UpdateLibraryStatus> => call(IPC.updatesLibraryStatus),
  // Run the check now. Resolves with the status the run ended on and never rejects: read
  // `lastOutcome`. Without `full` it asks only about charts that are due, which after a first
  // run is a handful; with it, about every chart again. A first run of a large library is
  // minutes to hours of paced requests, so show `running` from onUpdatesLibrary meanwhile.
  updatesLibraryCheck: (full = false): Promise<UpdateLibraryStatus> =>
    call(IPC.updatesLibraryCheck, { full }),
  // Stops the running check. What it had learned is kept, and the rest is still due.
  updatesLibraryCancel: (): Promise<void> => call(IPC.updatesLibraryCancel),
  // Every chart Chorus no longer serves the notes of, with the uploads on offer for each. An
  // offer carries the request `downloadAdd` takes and says whether its destination is already
  // taken, in which case that download is refused until the old copy has been moved or removed.
  // Nothing here downloads, removes or replaces anything.
  updatesOutdated: (): Promise<OutdatedChart[]> => call(IPC.updatesOutdated),
  // The stored verdict for each of these charts, once per page of rows; at most 250 paths. A
  // chart that has not been checked against the notes it holds now is left out.
  updatesMarks: (paths: string[]): Promise<UpdateMark[]> => call(IPC.updatesMarks, { paths }),
  /** Queue one version on offer for a chart, in its place or beside it. Rejects a stale offer. */
  updatesApply: (req: UpdateApplyRequest): Promise<void> => call(IPC.updatesApply, req),
  /** Stop listing what is on offer for one chart. */
  updatesIgnore: (path: string): Promise<UpdateLibraryStatus> => call(IPC.updatesIgnore, { path }),
  /** List every ignored version again. */
  updatesUnignore: (): Promise<UpdateLibraryStatus> => call(IPC.updatesUnignore),
  // Fires when the issue check starts, moves or ends, and when the stored report changes. The
  // payload is `{ check, changed }`: the check running now or null, and whether to read
  // `healthSummary` again. See shared/health.ts.
  onHealth: subscribe(IPC.evHealth),
  // Fires with the whole status whenever the library-wide update check moves.
  onUpdatesLibrary: subscribe(IPC.evUpdatesLibrary)
}

export type EncoreApi = typeof api

contextBridge.exposeInMainWorld('encore', api)
