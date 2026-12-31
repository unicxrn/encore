export const IPC = {
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  catalogQuery: 'catalog:query',
  catalogCount: 'catalog:count',
  catalogScan: 'catalog:scan',
  // Stops a running library scan. Unlike the issue scan there is no promise on the renderer's
  // side to reject (catalog:scan resolves once the scan has STARTED), so the cancel is announced
  // on ev:scan-progress instead, as a terminal `canceled` event carrying the percent reached.
  // Rows already written stay written; see LibraryScanCanceled in catalog/scanner.ts.
  catalogScanCancel: 'catalog:scan-cancel',
  catalogRescanCharts: 'catalog:rescan-charts',
  catalogExistsByMeta: 'catalog:exists-by-meta',
  catalogOwnsSongs: 'catalog:owns-songs',
  // The distinct artists, genres, charters and years the catalog holds, for the Installed view's
  // filter pickers. Read on mount and again after a scan, never per keystroke.
  catalogFacets: 'catalog:facets',
  catalogGroups: 'catalog:groups',
  // Sorting song folders into Artist / Song: what would move, moving it, and putting it back.
  tidyPlan: 'tidy:plan',
  tidyRun: 'tidy:run',
  tidyUndo: 'tidy:undo',
  tidyStop: 'tidy:stop',
  // What the library holds more than one copy of, grouped in SQL. Read from the catalog, not
  // from disk, so unlike the issue scan there is nothing to start and nothing to cancel: it is
  // one query and it answers immediately. It reports what is duplicated and where each copy is,
  // including what each copy holds around the notes, which is what a user needs before removing
  // one of two charts the checksum calls identical.
  catalogDuplicates: 'catalog:duplicates',
  // What the library is made of: how many charts and charters, how much music, and the counts
  // by genre, charter, decade, length and intensity. One statement over the catalog, so like the
  // duplicate report there is nothing to start and nothing to cancel. Takes how many genres and
  // charters to name before the rest are summed; shared/library-stats.ts is the exact shape.
  catalogComposition: 'catalog:composition',
  // How much disk the library takes and how much of that is video. Summed from sizes stored on
  // the rows, never from a walk of the library, with one exception: a row that has never been
  // measured is measured before this answers, which is what the first ask after upgrading from
  // a build without the columns pays for. It resolves with the complete figure, so a caller
  // draws a waiting state for that one ask instead of a number that grows.
  catalogStorage: 'catalog:storage',
  // The charts the user hearted, and the one write that changes that. Keyed by what the chart is
  // rather than by a path (see shared/favourites.ts), which is what lets one favourite cover a
  // chart on Chorus and the same chart once it has been downloaded. Both answer with the whole
  // list: it is a few short strings per chart, the renderer holds it as a set so the rail can draw
  // the heart without a round trip per chart, and handing the list back from the write is what
  // stops the renderer having to guess what main stored.
  favouritesList: 'favourites:list',
  favouritesSet: 'favourites:set',
  // The setlists the user built, and the five writes that change them. Entries are
  // keyed by the chart through the same functions a favourite is, so a setlist and a heart can
  // never disagree about which chart they mean.
  //
  // Every one of the six answers with the whole list, entries included, for the reason the
  // favourites pair does: it is a name and a few short strings per chart on a list a person is
  // meant to read, and handing it back is what stops the renderer guessing what main stored.
  setlistsList: 'setlists:list',
  setlistsCreate: 'setlists:create',
  setlistsRename: 'setlists:rename',
  setlistsDelete: 'setlists:delete',
  setlistsSetEntry: 'setlists:set-entry',
  setlistsMoveEntry: 'setlists:move-entry',
  // The catalog rows behind one setlist's entries, in the setlist's own order, null where the
  // library holds nothing under those names. Separate from the list above because it is the only
  // part that depends on what is currently on disk: the list is the user's, this is the library's
  // answer about it, and it is asked once when a setlist is opened rather than per launch.
  setlistsCharts: 'setlists:charts',
  // Which games are on this computer to send a setlist to, and the send itself. See
  // main/game/setlist-files.ts for the file each game reads.
  setlistsGames: 'setlists:games',
  setlistsSend: 'setlists:send',
  downloadAdd: 'download:add',
  downloadCancel: 'download:cancel',
  downloadRetry: 'download:retry',
  downloadList: 'download:list',
  downloadClearFinished: 'download:clear-finished',
  chartReadFiles: 'chart:read-files',
  // Opens the system file manager on a chart, with the chart itself selected. The one thing the
  // duplicates report offers to do about a duplicate: show the user both copies so they can
  // decide on their own filesystem. Refused for a path outside the configured library folders.
  chartReveal: 'chart:reveal',
  // Moves one chart to the operating system's Trash, then forgets its catalog row, in that
  // order. Refused for a path outside the configured library folders, on the same check
  // chart:reveal makes. There is no permanent delete behind this and no second channel that
  // unlinks: a trash that fails leaves the chart and its row untouched and says so.
  chartRemove: 'chart:remove',
  chartLyricLines: 'chart:lyric-lines',
  // The six song.ini fields the metadata editor offers, read raw rather than through scan-chart:
  // an unset album reads as `Unknown Album` once scan-chart has been over it, and writing that
  // back would put those words in the user's file. The answer also carries the seven gameplay
  // keys the chart sets, which the editor SHOWS and refuses to edit, and a sentence when the
  // chart cannot be edited at all.
  chartReadMetadata: 'chart:read-metadata',
  // The one channel in Encore that writes what a user typed into a chart they own. Refused for a
  // path outside the configured library folders, for a key outside `EDITABLE_INI_KEYS`, and for
  // any of the seven `getChartHash` mixes in. The write goes through the same per-chart lock,
  // temp file and verification every asset write does, and main re-scans the chart afterwards and
  // rejects unless both multiplayer identities are byte-identical and every field reads back as
  // asked. Resolves with what changed and the chart's re-indexed catalog row.
  chartWriteMetadata: 'chart:write-metadata',
  windowControl: 'window:control',
  dialogPickFolder: 'dialog:pick-folder',
  // Picking the program a game is started by. A separate dialog from dialog:pick-folder
  // because it opens on a file rather than a directory, and because the filter it offers depends
  // on the platform, which is main's to decide and not the renderer's to name.
  dialogPickExecutable: 'dialog:pick-executable',
  // What Encore makes of one path: is there anything there, is it a file, and is it a file this
  // platform could start. The check Settings makes BEFORE storing a path, on the same terms as
  // play:score-folder: a stored path that cannot run would fail silently for as long as the user
  // left it there. An empty path in the request means "report on whatever is stored", which is
  // how the setting's own row describes itself without a second channel. The request names the
  // game, Clone Hero or YARG, and an absent one is Clone Hero. Reads metadata, never contents,
  // and writes nothing.
  gameExecutable: 'game:executable',
  // Start Clone Hero or YARG. The payload names which and carries no path: the path is the
  // stored setting for that game, not something the renderer names, and a payload holding
  // anything else is refused. It is re-checked in main before anything is spawned, because a
  // program can be uninstalled after it was chosen. Resolves once the operating system has
  // accepted the process, and rejects with a sentence the UI can show when it has not.
  gameLaunch: 'game:launch',
  sidecarStatus: 'sidecar:status',
  sidecarInstall: 'sidecar:install',
  sidecarUpdate: 'sidecar:update',
  videoSearch: 'video:search',
  videoDownload: 'video:download',
  videoCancel: 'video:cancel',
  artSearch: 'art:search',
  artDownload: 'art:download',
  lyricsSearch: 'lyrics:search',
  lyricsInject: 'lyrics:inject',
  assetWriteBackground: 'asset:write-background',
  assetCompleteCharts: 'asset:complete',
  assetBatchCancel: 'asset:cancel',
  libraryDetect: 'library:detect',
  issuesScan: 'issues:scan',
  // Stops a running scan. The scan's own invoke then rejects. It never resolves with the rows it
  // had reached, because a partial report is indistinguishable from a complete one on screen.
  issuesScanCancel: 'issues:scan-cancel',
  issuesLast: 'issues:last',
  // Fix actions. issuesFixable is asked once, before rows are rendered: it says which codes have
  // an action and, for one that cannot run, why, so the Issues tab can offer the ffmpeg install
  // rather than a button that fails 70 seconds into an encode.
  issuesFix: 'issues:fix',
  issuesFixable: 'issues:fixable',
  issuesFixCancel: 'issues:fix-cancel',
  // Undo. Every fix copies aside what it replaces (issues/backup-store.ts); these are the three
  // things a user can do with that afterwards: see what is undoable, undo one, or take the disk
  // space back. `backupsRestore` resolves with the chart's fresh rows, exactly as `issuesFix`
  // does, so the Issues tab can update that chart's section without a 3.4 s library re-scan.
  backupsList: 'backups:list',
  backupsRestore: 'backups:restore',
  backupsClear: 'backups:clear',
  saveTextFile: 'dialog:save-text',
  // Clone Hero's own play data, accumulated by watching the file the game rewrites after every
  // song. `playStatus` is the gate every consumer asks first: for most users there is no Clone
  // Hero install on this machine and the honest answer is "nothing to show", which is a state to
  // draw rather than an error (see shared/play.ts). `playSummaries` is the per-chart read a
  // Library row or detail panel makes, batched because the caller is a whole page of rows.
  // `playStats` is the one-call aggregate a stats view needs, and `playInsights` is the rest of
  // what the Stats tab draws: the history by day, how much of the library has been played, the
  // charters behind it, and the last few plays. Split from `playStats` because it also reads
  // `charts`, which a caller after a total should not pay for.
  playStatus: 'play:status',
  playSummaries: 'play:summaries',
  playStats: 'play:stats',
  playInsights: 'play:insights',
  // Songs to aim for, out of the scores of both games. See main/play/goals.ts.
  playGoals: 'play:goals',
  // Clone Hero's OWN score files, which is a different source from the four above and covers a
  // different span of time: they hold a lifetime play count and a best score per chart, from
  // before Encore existed, and no dates at all. One channel answers with all three things a
  // screen needs at once, because they are read from the same tables in the same moment and a
  // caller splitting them across calls would have to explain why its total disagreed with its
  // rows. Lifetime numbers and observed ones are separately named in the payload: the lifetime
  // count already includes every play Encore watched, so adding them double counts.
  playLifetime: 'play:lifetime',
  // What a folder holds of Clone Hero's score files, so the setting that overrides the probe can
  // say what it found before anything is stored. An empty folder in the request means "report on
  // wherever you are reading now", which is how the probe's own answer reaches Settings without a
  // second channel. Reads names, never contents, and writes nothing.
  playScoreFolder: 'play:score-folder',
  // Asks Chorus whether it holds a different version of the given charts (all of them when the
  // list is empty). Never runs on its own: each request costs API budget against a 50-per-minute
  // limit, so it is always something the user asked for. updatesLast replays the session's
  // answers so a Library row can show a badge without re-checking.
  updatesCheck: 'updates:check',
  updatesLast: 'updates:last',
  updatesCancel: 'updates:cancel',
  // Updating Encore itself, which is a different thing from the three above: those ask Chorus
  // about chart versions. These four are the app's own GitHub releases, and they are deliberately
  // three separate steps rather than one. A check reports and stops, a download is the second
  // press, and the restart that applies it is the third. `appUpdateStatus` replays where that got
  // to, so a panel opened after the startup check shows its answer without asking GitHub again.
  appUpdateStatus: 'app-update:status',
  appUpdateCheck: 'app-update:check',
  appUpdateDownload: 'app-update:download',
  appUpdateInstall: 'app-update:install',
  // main -> renderer events
  evDownloadUpdate: 'ev:download-update',
  evScanProgress: 'ev:scan-progress',
  evAssetProgress: 'ev:asset-progress',
  evUpdateProgress: 'ev:update-progress',
  // Every app-update state change, including the ones nothing invoked: the startup check's
  // result, and the download progress that arrives between the invoke and its resolution.
  evAppUpdate: 'ev:app-update',
  // A play was just recorded. Carries nothing: the recipient re-reads whichever of the three
  // reads above it is drawing, and a payload would be a fourth shape of the same data to keep in
  // step. Fires only for a play that was NEW, never for the re-reads of an unchanged file that
  // make up almost every filesystem event the play watcher sees.
  evPlayRecorded: 'ev:play-recorded',
  // Chart import: something dropped on the window or picked from a dialog, landed in the default
  // library folder. One importer in main runs one batch at a time; everything about it reaches
  // the renderer as a whole snapshot on ev:import-update, the way the download queue does.
  //
  // `importAdd` is the drop. It is only ever invoked by the preload, with paths the preload read
  // off dropped File objects itself (webUtils.getPathForFile), so the renderer has no way to name
  // a path that was not dragged onto the window. Main checks every one again regardless.
  // `importPick` opens a system dialog in main and queues the answer there, so a picked path
  // never crosses to the renderer at all; it takes which dialog, files or a folder, because no
  // platform but macOS has one that offers both. `importKeepBoth` names a finished source by the
  // id main gave it, for the same reason: it re-imports a path main already holds.
  importAdd: 'import:add',
  importPick: 'import:pick',
  importKeepBoth: 'import:keep-both',
  importCancel: 'import:cancel',
  importList: 'import:list',
  importClearFinished: 'import:clear-finished',
  // The import snapshot after every change: each source, where it has got to, and what became of
  // each chart in it. Throttled in main while a pack is going through; a change of status is
  // sent at once.
  evImportUpdate: 'ev:import-update',
  // The library's health, answered from the report main keeps in the catalog. These four are
  // the cheap reads: the report itself can be 24,000 rows, and `issues:last` is still the one
  // call that copies all of it. `healthSummary` is the counts by severity a badge or a tile
  // draws, with when the library was last checked and against how many charts.
  // `healthBreakdown` is the same findings counted by group and by code, for the page that
  // lists them. `healthMarks` is what each chart on one page of rows carries, asked once per
  // page. `healthRows` is the findings a page at a time, narrowed by severity, group, code,
  // repairability or chart, with the total and the chart count for the whole narrowing.
  // shared/health.ts has every shape.
  healthSummary: 'health:summary',
  healthBreakdown: 'health:breakdown',
  healthMarks: 'health:marks',
  healthRows: 'health:rows',
  // The full check, for a screen that wants the counts and not the rows: it reads every chart,
  // replaces the report, and resolves with the new summary. The same check as `issues:scan`,
  // which resolves with every finding. Both are stopped by `issues:scan-cancel`, which also
  // stops the check main runs by itself after a library scan, and both reject when stopped.
  healthCheck: 'health:check',
  // The library-wide check against Chorus, which is a different thing from `updates:check`
  // above: that one asks about the charts it is given and holds the answers for the session,
  // this one covers the library, runs by itself at most once a day, and stores what it learns.
  // `updatesLibraryStatus` is the read: when it last ran, how much of the library has an answer,
  // how many charts are outdated, and the run in flight. `updatesLibraryCheck` starts a run the
  // user asked for and resolves with the status it ended on; it does not reject, since a run
  // that was stopped or rate-limited is a state to draw. `updatesOutdated` lists the outdated
  // charts with what is on offer for each, and `updatesMarks` answers for one page of rows.
  // `updatesApply` queues one of the offers, in place of the chart or beside it. `updatesIgnore`
  // stops listing what is on offer for one chart, and `updatesUnignore` lists them all again.
  // shared/updates.ts has every shape.
  updatesLibraryStatus: 'updates:library-status',
  updatesLibraryCheck: 'updates:library-check',
  updatesLibraryCancel: 'updates:library-cancel',
  updatesOutdated: 'updates:outdated',
  updatesMarks: 'updates:marks',
  updatesApply: 'updates:apply',
  updatesIgnore: 'updates:ignore',
  updatesUnignore: 'updates:unignore',
  // Every change to the issue check or to the stored report: a check starting, its progress at
  // most once per percent, its end, and a repair or a removal changing what is stored. Carries
  // the check running now (or null) and whether the report itself changed, which is the signal
  // to read `healthSummary` again.
  evTidy: 'ev:tidy',
  evHealth: 'ev:health',
  // The library-wide update check's status, whenever it moves. The payload is the same object
  // `updatesLibraryStatus` answers with, so a store that holds one needs no second read.
  evUpdatesLibrary: 'ev:updates-library'
} as const
