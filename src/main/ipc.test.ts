import { describe, expect, it, vi } from 'vitest'
import type { AppUpdateStatus } from '../shared/app-update'
import { IPC } from '../shared/ipc-contract'
import type { ChartIssueRow } from './catalog/issues'
import { registerIpc, IpcDeps } from './ipc'

function fakeIpc(): {
  handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => void
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
} {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  return {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown): void => {
      handlers.set(channel, fn)
    },
    invoke: async (channel: string, ...args: unknown[]): Promise<unknown> =>
      handlers.get(channel)!({ sender: { id: 1 } }, ...args)
  }
}

const APP_UPDATE_STATUS: AppUpdateStatus = {
  currentVersion: '0.1.0',
  target: 'appimage',
  canApply: true,
  note: 'Encore downloads the new AppImage and replaces this one when you restart.',
  state: { kind: 'idle' }
}

const FAVOURITES = [
  {
    name: 'Everlong',
    artist: 'Foo Fighters',
    charter: 'GuitarHero',
    addedAt: '2026-09-16T00:00:00.000Z'
  }
]

const SENT = { game: 'yarg' as const, name: 'Friday night', songs: 2, left: 0 }
const SETLISTS = [
  {
    id: 'sl-1',
    name: 'Friday night',
    createdAt: '2026-09-16T00:00:00.000Z',
    entries: [
      {
        name: 'Everlong',
        artist: 'Foo Fighters',
        charter: 'GuitarHero',
        addedAt: '2026-09-16T00:00:00.000Z'
      }
    ]
  }
]

const COMPOSITION = {
  chartCount: 0,
  charterCount: 0,
  totalLengthMs: 0,
  chartsWithLength: 0,
  genres: { top: [], otherValues: 0, otherCharts: 0, unknownCharts: 0 },
  charters: { top: [], otherValues: 0, otherCharts: 0, unknownCharts: 0 },
  decades: { known: [], unknownCharts: 0 },
  lengths: { buckets: [], unknownCharts: 0 },
  intensity: []
}

const STORAGE = { chartCount: 3, measuredCharts: 3, totalBytes: 4096, videoBytes: 1024 }

const HEALTH_SUMMARY = {
  checkedAt: 1_798_000_000_000,
  checkedKind: 'incremental',
  chartsChecked: 3,
  chartsWithFindings: 1,
  brokenCharts: 1,
  attentionCharts: 1,
  bySeverity: {
    blocking: { charts: 1, findings: 1 },
    quality: { charts: 0, findings: 0 },
    portability: { charts: 0, findings: 0 }
  },
  fixable: { charts: 0, findings: 0 },
  running: null
}

const HEALTH_BREAKDOWN = {
  byGroup: [{ group: 'missing', severity: 'blocking', charts: 1, findings: 1 }],
  byCode: [
    { code: 'noAudio', group: 'missing', severity: 'blocking', charts: 1, findings: 1, fixable: 0 }
  ]
}

const UPDATE_STATUS = {
  lastRunAt: null,
  lastOutcome: null,
  lastCompleteAt: null,
  checkable: 3,
  checked: 0,
  outdated: 0,
  ignored: 0,
  due: 3,
  running: null,
  nextAutoAt: null
}

const deps = (): IpcDeps => ({
  getSettings: vi.fn().mockReturnValue({ downloadFormat: 'sng' }),
  setSettings: vi.fn(),
  queryCharts: vi.fn().mockReturnValue([]),
  countCharts: vi.fn().mockReturnValue(0),
  songsOwned: vi.fn().mockReturnValue([true]),
  chartsExistByMeta: vi.fn().mockReturnValue([true]),
  listFavourites: vi.fn().mockReturnValue(FAVOURITES),
  setFavourite: vi.fn().mockReturnValue(FAVOURITES),
  listSetlists: vi.fn().mockReturnValue(SETLISTS),
  createSetlist: vi.fn().mockReturnValue(SETLISTS),
  renameSetlist: vi.fn().mockReturnValue(SETLISTS),
  deleteSetlist: vi.fn().mockReturnValue(SETLISTS),
  setSetlistEntry: vi.fn().mockReturnValue(SETLISTS),
  moveSetlistEntry: vi.fn().mockReturnValue(SETLISTS),
  setlistCharts: vi.fn().mockReturnValue([null]),
  setlistGames: vi.fn().mockReturnValue({ cloneHero: true, yarg: false }),
  sendSetlist: vi.fn().mockResolvedValue(SENT),
  tidyPlan: vi.fn().mockReturnValue({ id: 1, moves: [], settled: 0, skipped: [], last: null }),
  tidyRun: vi.fn().mockResolvedValue({ moved: 0, failed: [], stopped: false, last: null }),
  tidyUndo: vi.fn().mockResolvedValue({ moved: 0, failed: [], stopped: false, last: null }),
  tidyStop: vi.fn(),
  catalogGroups: vi.fn().mockReturnValue({ groups: [], ungrouped: 0 }),
  chartFacets: vi.fn().mockReturnValue({ artists: [], genres: [], charters: [], years: [] }),
  duplicateCharts: vi.fn().mockReturnValue({
    identical: [],
    versions: [],
    alternates: [],
    totalCharts: 0,
    unidentifiedCharts: 0
  }),
  libraryComposition: vi.fn().mockReturnValue(COMPOSITION),
  libraryStorage: vi.fn().mockResolvedValue(STORAGE),
  revealChart: vi.fn(),
  removeChart: vi.fn().mockResolvedValue({ path: '/library/Rush - YYZ', outcome: 'trashed' }),
  checkUpdates: vi.fn().mockResolvedValue({ verdicts: [], failed: 0, requests: 0 }),
  lastUpdates: vi.fn().mockReturnValue([]),
  cancelUpdateCheck: vi.fn(),
  startScan: vi.fn(),
  cancelScan: vi.fn(),
  rescanCharts: vi.fn().mockResolvedValue([]),
  addDownload: vi.fn(),
  cancelDownload: vi.fn(),
  retryDownload: vi.fn(),
  listDownloads: vi.fn().mockReturnValue([]),
  clearFinishedDownloads: vi.fn(),
  windowControl: vi.fn(),
  pickFolder: vi.fn().mockResolvedValue('/picked'),
  pickExecutable: vi.fn().mockResolvedValue('/opt/clonehero/Clone Hero'),
  gameExecutableReport: vi.fn().mockReturnValue({
    game: 'cloneHero',
    path: '/opt/clonehero/Clone Hero',
    platform: 'linux',
    supported: true,
    kind: 'file',
    executable: true,
    usable: true
  }),
  launchGame: vi.fn().mockResolvedValue(undefined),
  readChartFiles: vi.fn().mockResolvedValue([{ fileName: 'song.ini', data: new Uint8Array([1]) }]),
  readLyricLines: vi.fn().mockResolvedValue({ lines: [{ ms: 1000, endMs: 2000, text: 'Hello' }] }),
  readChartMetadata: vi.fn().mockResolvedValue({
    chartPath: '/lib/song',
    chartType: 'folder',
    iniName: 'song.ini',
    synthetic: false,
    fields: { name: 'YYZ', artist: 'Rush', album: '', genre: '', year: '', charter: '' },
    gameplay: [{ key: 'pro_drums', value: 'True' }],
    refusal: null
  }),
  writeChartMetadata: vi.fn().mockResolvedValue({
    chartPath: '/lib/song',
    chartType: 'folder',
    changed: ['album'],
    chartHash: 'hash',
    cloneHeroChecksum: 'checksum',
    record: null
  }),
  sidecarStatus: vi.fn().mockResolvedValue({ installed: false, version: null, path: '/s/yt-dlp' }),
  sidecarInstall: vi.fn().mockResolvedValue(undefined),
  sidecarUpdate: vi.fn().mockResolvedValue(undefined),
  searchVideos: vi.fn().mockResolvedValue([
    {
      id: 'dQw4w9WgXcQ',
      title: 'T',
      channel: 'C',
      durationSeconds: 213,
      thumbnailUrl: null
    }
  ]),
  downloadVideo: vi.fn().mockResolvedValue(undefined),
  cancelVideoDownload: vi.fn(),
  searchAlbumArt: vi.fn().mockResolvedValue([
    {
      artist: 'Tool',
      album: 'Lateralus',
      thumbUrl: 'https://a1.mzstatic.com/100x100bb.jpg',
      fullUrl: 'https://a1.mzstatic.com/600x600bb.jpg'
    }
  ]),
  downloadArt: vi.fn().mockResolvedValue('/lib/chart/album.png'),
  searchLyrics: vi.fn().mockResolvedValue([
    {
      id: 1,
      trackName: 'Lateralus',
      artistName: 'Tool',
      synced: true,
      syncedLyrics: '[00:01.00] hi',
      plainLyrics: 'hi'
    }
  ]),
  injectLyrics: vi.fn().mockResolvedValue(undefined),
  writeBackground: vi.fn().mockResolvedValue(undefined),
  assetCompleteCharts: vi.fn(),
  assetBatchCancel: vi.fn(),
  scanIssues: vi.fn().mockResolvedValue([
    {
      chartPath: '/lib/chart',
      kind: 'folder' as const,
      code: 'noAudio',
      description: "This chart doesn't have an audio file."
    } satisfies ChartIssueRow
  ]),
  cancelIssueScan: vi.fn(),
  lastIssues: vi.fn().mockReturnValue(null),
  fixIssue: vi.fn().mockResolvedValue([]),
  fixableIssueCodes: vi
    .fn()
    .mockResolvedValue([{ code: 'badVideo', available: true, reason: null }]),
  cancelIssueFix: vi.fn(),
  listFixBackups: vi.fn().mockReturnValue({ backups: [], totalBytes: 0 }),
  restoreFixBackup: vi.fn().mockResolvedValue({ chartPath: '/lib/chart', rows: [] }),
  clearFixBackups: vi.fn(),
  detectLibraries: vi
    .fn()
    .mockReturnValue([
      { path: '/home/user/.clonehero/Songs', chartCount: 207, countCapped: false }
    ]),
  saveTextFile: vi.fn().mockResolvedValue('/home/user/encore-issues.csv'),
  appUpdateStatus: vi.fn().mockReturnValue(APP_UPDATE_STATUS),
  appUpdateCheck: vi.fn().mockResolvedValue(APP_UPDATE_STATUS),
  appUpdateDownload: vi.fn().mockResolvedValue(APP_UPDATE_STATUS),
  appUpdateInstall: vi.fn().mockReturnValue(false),
  playStatus: vi.fn().mockReturnValue({
    available: true,
    reason: 'ok',
    path: '/home/u/.clonehero/scorestats.json',
    playCount: 3
  }),
  playSummaries: vi.fn().mockReturnValue([
    {
      checksum: 'e54e9a0521444e81bd1fed4f3f3a3201',
      timesPlayed: 2,
      bestScore: 40122,
      bestStars: 2,
      bestAccuracy: 0.52,
      everFc: false,
      lastPlayedAt: '2026-09-10T22:23:37.1089500Z'
    }
  ]),
  playStats: vi.fn().mockReturnValue({
    totalPlays: 3,
    chartsPlayed: 2,
    fcCount: 0,
    pfcCount: 0,
    notesHit: 100,
    totalNotes: 200,
    bestScore: 40122,
    longestStreak: 12,
    firstPlayedAt: '2026-09-01T00:00:00.0000000Z',
    lastPlayedAt: '2026-09-10T22:23:37.1089500Z',
    byInstrument: [{ key: 'Guitar', plays: 3 }],
    byDifficulty: [{ key: 'Expert', plays: 3 }],
    byGame: [{ key: 'cloneHero', plays: 3 }],
    topCharts: []
  }),
  playGoals: vi.fn().mockReturnValue({ goals: [], levelScores: [] }),
  playInsights: vi.fn().mockReturnValue({
    days: [{ day: '2026-09-10', plays: 3 }],
    coverage: { inLibrary: 4, identified: 3, withPlay: 2, playsOffLibrary: 1 },
    topCharters: [{ charter: 'Mech', owned: 2, played: 1, plays: 3 }],
    recent: []
  }),
  playLifetime: vi.fn().mockReturnValue({
    status: {
      available: true,
      reason: 'ok',
      scoreDataPath: '/home/u/.config/unity3d/srylain Inc_/Clone Hero/scoredata.bin',
      scoresExtPath: '/home/u/.config/unity3d/srylain Inc_/Clone Hero/scoresext.bin',
      lastImportAt: '2026-09-12T09:00:00.000Z',
      usedBackup: false,
      pairRefused: false,
      folderSource: 'probe'
    },
    totals: {
      charts: 2,
      lifetimePlays: 9,
      chartsInLibrary: 1,
      chartsNotInLibrary: 1,
      chartsWithUnconfirmedRows: 1,
      bestScore: 80597,
      observedPlays: 3,
      observedCharts: 2
    },
    charts: []
  }),
  scoreFolderReport: vi.fn().mockReturnValue({
    folder: '/home/u/.config/unity3d/srylain Inc_/Clone Hero',
    exists: true,
    lookedFor: ['scoredata.bin', 'scoresext.bin', 'scoredata_backup.bin', 'scoresext_backup.bin'],
    found: ['scoredata.bin', 'scoresext.bin'],
    quarantined: [],
    usable: true
  }),
  importAdd: vi.fn().mockReturnValue(2),
  importPick: vi.fn().mockResolvedValue(1),
  importKeepBoth: vi.fn().mockReturnValue(true),
  importCancel: vi.fn(),
  importList: vi.fn().mockReturnValue({ sources: [], busy: false }),
  importClearFinished: vi.fn(),
  healthSummary: vi.fn().mockReturnValue(HEALTH_SUMMARY),
  healthBreakdown: vi.fn().mockReturnValue(HEALTH_BREAKDOWN),
  healthMarks: vi.fn().mockReturnValue([]),
  healthRows: vi.fn().mockReturnValue({ rows: [], total: 0, charts: 0 }),
  checkHealth: vi.fn().mockResolvedValue(HEALTH_SUMMARY),
  updateLibraryStatus: vi.fn().mockReturnValue(UPDATE_STATUS),
  checkLibraryUpdates: vi.fn().mockResolvedValue(UPDATE_STATUS),
  cancelLibraryUpdateCheck: vi.fn(),
  outdatedCharts: vi.fn().mockReturnValue([]),
  applyUpdate: vi.fn(),
  ignoreUpdate: vi.fn().mockReturnValue(UPDATE_STATUS),
  unignoreUpdates: vi.fn().mockReturnValue(UPDATE_STATUS),
  updateMarks: vi.fn().mockReturnValue([])
})

describe('registerIpc', () => {
  it('routes settings:get to deps', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    expect(await ipc.invoke(IPC.settingsGet)).toEqual({ downloadFormat: 'sng' })
  })

  it('rejects invalid settings payloads at the boundary', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.settingsSet, { downloadConcurrency: 'lots' })).rejects.toThrow()
    expect(d.setSettings).not.toHaveBeenCalled()
  })

  it('validates catalog filters and applies defaults', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.catalogQuery, { search: 'foo' })
    expect(d.queryCharts).toHaveBeenCalledWith({ search: 'foo', offset: 0, limit: 100 })
  })

  it('passes the metadata filters and the sort through to the catalog', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.catalogQuery, {
      search: '',
      artist: 'Rush',
      sort: 'year',
      direction: 'desc'
    })
    expect(d.queryCharts).toHaveBeenCalledWith(
      expect.objectContaining({ artist: 'Rush', sort: 'year', direction: 'desc' })
    )
  })

  it('refuses a sort field the schema does not name', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.catalogQuery, { sort: 'path' })).rejects.toThrow()
    expect(d.queryCharts).not.toHaveBeenCalled()
  })

  it('routes catalog:facets to deps', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    expect(await ipc.invoke(IPC.catalogFacets)).toEqual({
      artists: [],
      genres: [],
      charters: [],
      years: []
    })
    expect(d.chartFacets).toHaveBeenCalledTimes(1)
  })

  it('plans a tidy up only when told what to do with songs in folders', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.tidyPlan, true)
    expect(d.tidyPlan).toHaveBeenCalledWith(true)
    await expect(ipc.invoke(IPC.tidyPlan, 'yes')).rejects.toThrow()
  })

  it('starts a tidy up by the id of its plan and nothing else', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.tidyRun, 3)
    expect(d.tidyRun).toHaveBeenCalledWith(3)
    for (const id of ['3', 0, 1.5, { moves: [] }]) {
      await expect(ipc.invoke(IPC.tidyRun, id)).rejects.toThrow()
    }
    expect(d.tidyRun).toHaveBeenCalledTimes(1)
  })

  it('gathers the library by a known kind and refuses any other', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.catalogGroups, { by: 'level', part: 'drums', filter: { search: 'x' } })
    expect(d.catalogGroups).toHaveBeenCalledWith({
      by: 'level',
      part: 'drums',
      filter: { search: 'x', offset: 0, limit: 100 }
    })
    await expect(ipc.invoke(IPC.catalogGroups, { by: 'path', filter: {} })).rejects.toThrow()
    await expect(
      ipc.invoke(IPC.catalogGroups, { by: 'level', part: 'guitar', filter: { level: 'hard' } })
    ).rejects.toThrow()
  })

  it('routes catalog:duplicates to deps', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    expect(await ipc.invoke(IPC.catalogDuplicates)).toEqual({
      identical: [],
      versions: [],
      alternates: [],
      totalCharts: 0,
      unidentifiedCharts: 0
    })
    expect(d.duplicateCharts).toHaveBeenCalledTimes(1)
  })

  it('routes catalog:composition to deps, naming five when the caller does not say', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    expect(await ipc.invoke(IPC.catalogComposition)).toEqual(COMPOSITION)
    expect(d.libraryComposition).toHaveBeenLastCalledWith({ top: 5 })
    await ipc.invoke(IPC.catalogComposition, {})
    expect(d.libraryComposition).toHaveBeenLastCalledWith({ top: 5 })
    await ipc.invoke(IPC.catalogComposition, { top: 12 })
    expect(d.libraryComposition).toHaveBeenLastCalledWith({ top: 12 })
  })

  it('refuses a composition asked for with a top that names nothing or names everything', async () => {
    // Refused, not clamped: the buckets a screen draws are counted from this number, so a caller
    // that sent 0 or 5000 has a bug and should hear about it.
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    for (const top of [0, -1, 101, 2.5, '5', null]) {
      await expect(ipc.invoke(IPC.catalogComposition, { top })).rejects.toThrow()
    }
    expect(d.libraryComposition).not.toHaveBeenCalled()
  })

  it('routes catalog:storage to deps', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    expect(await ipc.invoke(IPC.catalogStorage)).toEqual(STORAGE)
    expect(d.libraryStorage).toHaveBeenCalledTimes(1)
  })

  it('accepts the added sort and the added window on catalog:query and catalog:count', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.catalogQuery, { sort: 'added', direction: 'desc', addedWithinDays: 7 })
    expect(d.queryCharts).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: 'added', direction: 'desc', addedWithinDays: 7 })
    )
    await ipc.invoke(IPC.catalogCount, { addedWithinDays: 30 })
    expect(d.countCharts).toHaveBeenLastCalledWith(expect.objectContaining({ addedWithinDays: 30 }))
  })

  it('refuses an added window that is not a whole number of days in range', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    for (const addedWithinDays of [0, -3, 1.5, 3651, '7']) {
      await expect(ipc.invoke(IPC.catalogCount, { addedWithinDays })).rejects.toThrow()
    }
    expect(d.countCharts).not.toHaveBeenCalled()
  })

  it('refuses to reveal a chart named by nothing at all', async () => {
    // The containment check itself lives in main/index.ts, where the library folders are. What
    // the boundary can rule out on its own is an empty path, which would otherwise reach
    // `shell.showItemInFolder` as a request to open the file manager on ''.
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.chartReveal, '')).rejects.toThrow()
    expect(d.revealChart).not.toHaveBeenCalled()
    await ipc.invoke(IPC.chartReveal, '/library/Rush - YYZ')
    expect(d.revealChart).toHaveBeenCalledWith('/library/Rush - YYZ')
  })

  it('refuses to remove a chart named by nothing at all', async () => {
    // Same reasoning as the reveal above, and a sharper consequence: the containment check is in
    // main/index.ts, where the library folders are, but an empty path must not reach it at all.
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.chartRemove, '')).rejects.toThrow()
    expect(d.removeChart).not.toHaveBeenCalled()
    await expect(ipc.invoke(IPC.chartRemove, '/library/Rush - YYZ')).resolves.toEqual({
      path: '/library/Rush - YYZ',
      outcome: 'trashed'
    })
    expect(d.removeChart).toHaveBeenCalledWith('/library/Rush - YYZ')
  })

  it('validates download requests', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.downloadAdd, { nope: true })).rejects.toThrow()
    await ipc.invoke(IPC.downloadAdd, {
      md5: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6',
      meta: { name: 'S', artist: 'A', charter: 'C' }
    })
    expect(d.addDownload).toHaveBeenCalledTimes(1)
  })

  it('routes dialog:pick-folder to deps', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    expect(await ipc.invoke(IPC.dialogPickFolder)).toBe('/picked')
    expect(d.pickFolder).toHaveBeenCalledWith(expect.anything())
  })
  it('passes the sender to windowControl', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.windowControl, 'minimize')
    expect(d.windowControl).toHaveBeenCalledWith('minimize', expect.anything())
  })
  it('routes download:clear-finished to deps.clearFinishedDownloads', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.downloadClearFinished)
    expect(d.clearFinishedDownloads).toHaveBeenCalledTimes(1)
  })
  it('routes chart:read-files with a valid payload', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const result = await ipc.invoke(IPC.chartReadFiles, { path: '/lib/song', chartType: 'folder' })
    expect(d.readChartFiles).toHaveBeenCalledWith('/lib/song', 'folder')
    expect(result).toEqual([{ fileName: 'song.ini', data: new Uint8Array([1]) }])
  })
  it('rejects invalid chart:read-files payloads at the boundary', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(
      ipc.invoke(IPC.chartReadFiles, { path: 123, chartType: 'folder' })
    ).rejects.toThrow()
    expect(d.readChartFiles).not.toHaveBeenCalled()
  })
  it('routes chart:lyric-lines with a valid payload', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const result = await ipc.invoke(IPC.chartLyricLines, {
      path: '/lib/song.sng',
      chartType: 'sng'
    })
    expect(d.readLyricLines).toHaveBeenCalledWith('/lib/song.sng', 'sng')
    expect(result).toEqual({ lines: [{ ms: 1000, endMs: 2000, text: 'Hello' }] })
  })
  it('rejects invalid chart:lyric-lines payloads at the boundary', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(
      ipc.invoke(IPC.chartLyricLines, { path: '/lib/song', chartType: 'zip' })
    ).rejects.toThrow()
    expect(d.readLyricLines).not.toHaveBeenCalled()
  })
  it('routes chart:read-metadata with a valid payload', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const result = (await ipc.invoke(IPC.chartReadMetadata, {
      path: '/lib/song',
      chartType: 'folder'
    })) as { fields: Record<string, string> }
    expect(d.readChartMetadata).toHaveBeenCalledWith('/lib/song', 'folder')
    expect(result.fields.artist).toBe('Rush')
  })
  it('routes chart:write-metadata with a valid payload', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const result = (await ipc.invoke(IPC.chartWriteMetadata, {
      path: '/lib/song',
      chartType: 'folder',
      fields: { album: 'Moving Pictures' }
    })) as { changed: string[] }
    expect(d.writeChartMetadata).toHaveBeenCalledWith({
      path: '/lib/song',
      chartType: 'folder',
      fields: { album: 'Moving Pictures' }
    })
    expect(result.changed).toEqual(['album'])
  })
  // The boundary is where a key Clone Hero matches charts by has to stop. `assertKeyIsNotHashed`
  // refuses it again at the writer, but a channel that accepted the name at all would be one
  // handler's mistake away from the filesystem.
  it.each([
    ['a hashed gameplay key', { pro_drums: 'False' }],
    ['a key the editor does not offer', { loading_phrase: 'go' }],
    ['a value longer than any real field', { album: 'x'.repeat(401) }]
  ])('rejects chart:write-metadata carrying %s', async (_label, fields) => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(
      ipc.invoke(IPC.chartWriteMetadata, { path: '/lib/song', chartType: 'folder', fields })
    ).rejects.toThrow()
    expect(d.writeChartMetadata).not.toHaveBeenCalled()
  })
  it('rejects a chart:write-metadata payload naming no chart', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(
      ipc.invoke(IPC.chartWriteMetadata, { path: '', chartType: 'folder', fields: { album: 'a' } })
    ).rejects.toThrow()
    expect(d.writeChartMetadata).not.toHaveBeenCalled()
  })
  it('routes updates:check with an explicit path list', async () => {
    const d = deps()
    const ipc = fakeIpc()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.updatesCheck, { paths: ['/lib/a.sng'] })
    expect(d.checkUpdates).toHaveBeenCalledWith(['/lib/a.sng'])
  })

  // The renderer's "check my whole library" call sends no list, and the whole-library sweep is
  // the expensive one, so it must not be reachable by a malformed payload silently becoming [].
  it('treats an omitted updates:check payload as the whole library', async () => {
    const d = deps()
    const ipc = fakeIpc()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.updatesCheck, undefined)
    expect(d.checkUpdates).toHaveBeenCalledWith([])
  })

  it('rejects a non-string path list at the boundary', async () => {
    const d = deps()
    const ipc = fakeIpc()
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.updatesCheck, { paths: [17] })).rejects.toThrow()
    expect(d.checkUpdates).not.toHaveBeenCalled()
  })

  it('routes updates:last and updates:cancel to deps', async () => {
    const d = deps()
    const ipc = fakeIpc()
    registerIpc(ipc as never, d)
    expect(await ipc.invoke(IPC.updatesLast)).toEqual([])
    await ipc.invoke(IPC.updatesCancel)
    expect(d.cancelUpdateCheck).toHaveBeenCalled()
  })

  it('routes catalog:exists-by-meta to deps.chartsExistByMeta', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const keys = [{ name: 'Everlong', artist: 'Foo Fighters', charter: 'GuitarHero' }]
    expect(await ipc.invoke(IPC.catalogExistsByMeta, keys)).toEqual([true])
    expect(d.chartsExistByMeta).toHaveBeenCalledWith(keys)
  })
  it('rejects an oversized catalog:exists-by-meta array at the boundary', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const oversized = Array.from({ length: 251 }, (_, i) => ({
      name: `Song ${i}`,
      artist: 'Artist',
      charter: 'Charter'
    }))
    await expect(ipc.invoke(IPC.catalogExistsByMeta, oversized)).rejects.toThrow()
    expect(d.chartsExistByMeta).not.toHaveBeenCalled()
  })
  it('rejects malformed catalog:exists-by-meta keys at the boundary', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(
      ipc.invoke(IPC.catalogExistsByMeta, [{ name: 'Song', artist: 'Artist' }])
    ).rejects.toThrow()
    expect(d.chartsExistByMeta).not.toHaveBeenCalled()
  })

  it('routes favourites:list to deps.listFavourites', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    expect(await ipc.invoke(IPC.favouritesList)).toEqual(FAVOURITES)
    expect(d.listFavourites).toHaveBeenCalled()
  })
  it('routes favourites:set to deps.setFavourite and answers with the list', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const req = { name: 'Everlong', artist: 'Foo Fighters', charter: null, favourite: true }
    expect(await ipc.invoke(IPC.favouritesSet, req)).toEqual(FAVOURITES)
    expect(d.setFavourite).toHaveBeenCalledWith(req)
  })
  it('rejects a favourites:set that does not say which way at the boundary', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.favouritesSet, { name: 'Everlong' })).rejects.toThrow()
    expect(d.setFavourite).not.toHaveBeenCalled()
  })
  it('rejects a favourites:set carrying text no chart could have at the boundary', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(
      ipc.invoke(IPC.favouritesSet, { name: 'x'.repeat(401), favourite: true })
    ).rejects.toThrow()
    expect(d.setFavourite).not.toHaveBeenCalled()
  })

  it('routes setlists:list to deps.listSetlists', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    expect(await ipc.invoke(IPC.setlistsList)).toEqual(SETLISTS)
    expect(d.listSetlists).toHaveBeenCalled()
  })
  it('routes each setlist write to its own dep and answers with the list', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const chart = { name: 'Everlong', artist: 'Foo Fighters', charter: null }
    const calls = [
      [IPC.setlistsCreate, { name: 'Friday night' }, d.createSetlist],
      [IPC.setlistsRename, { id: 'sl-1', name: 'Saturday' }, d.renameSetlist],
      [IPC.setlistsDelete, { id: 'sl-1' }, d.deleteSetlist],
      [IPC.setlistsSetEntry, { id: 'sl-1', ...chart, member: true }, d.setSetlistEntry],
      [IPC.setlistsMoveEntry, { id: 'sl-1', ...chart, delta: -1 }, d.moveSetlistEntry]
    ] as const
    for (const [channel, req, dep] of calls) {
      expect(await ipc.invoke(channel, req)).toEqual(SETLISTS)
      expect(dep).toHaveBeenCalledWith(req)
    }
  })
  it('routes setlists:charts to deps.setlistCharts', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    expect(await ipc.invoke(IPC.setlistsCharts, { id: 'sl-1' })).toEqual([null])
    expect(d.setlistCharts).toHaveBeenCalledWith({ id: 'sl-1' })
  })
  it('routes the two channels that put a setlist in a game', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    expect(await ipc.invoke(IPC.setlistsGames)).toEqual({ cloneHero: true, yarg: false })
    expect(await ipc.invoke(IPC.setlistsSend, { id: 'sl-1', game: 'yarg' })).toEqual(SENT)
    expect(d.sendSetlist).toHaveBeenCalledWith({ id: 'sl-1', game: 'yarg' })
    await expect(ipc.invoke(IPC.setlistsSend, { id: 'sl-1', game: 'other' })).rejects.toThrow()
  })
  it('rejects a setlist write that names no setlist at the boundary', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.setlistsDelete, { id: '' })).rejects.toThrow()
    await expect(ipc.invoke(IPC.setlistsRename, { name: 'x' })).rejects.toThrow()
    expect(d.deleteSetlist).not.toHaveBeenCalled()
    expect(d.renameSetlist).not.toHaveBeenCalled()
  })
  it('rejects a setlist entry write that does not say which way at the boundary', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.setlistsSetEntry, { id: 'sl-1', name: 'x' })).rejects.toThrow()
    expect(d.setSetlistEntry).not.toHaveBeenCalled()
  })
  it('rejects a move of anything but one place at the boundary', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const req = { id: 'sl-1', name: 'Everlong', delta: 3 }
    await expect(ipc.invoke(IPC.setlistsMoveEntry, req)).rejects.toThrow()
    expect(d.moveSetlistEntry).not.toHaveBeenCalled()
  })
  it('rejects setlist text no interface could have produced at the boundary', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.setlistsCreate, { name: 'x'.repeat(200) })).rejects.toThrow()
    await expect(
      ipc.invoke(IPC.setlistsSetEntry, { id: 'sl-1', name: 'x'.repeat(401), member: true })
    ).rejects.toThrow()
    expect(d.createSetlist).not.toHaveBeenCalled()
    expect(d.setSetlistEntry).not.toHaveBeenCalled()
  })

  it('routes catalog:rescan-charts to deps and returns the refreshed rows', async () => {
    const ipc = fakeIpc()
    const d = deps()
    const row = { path: '/lib/a.sng', hasAlbumArt: true }
    d.rescanCharts = vi.fn().mockResolvedValue([row])
    registerIpc(ipc as never, d)
    expect(await ipc.invoke(IPC.catalogRescanCharts, ['/lib/a.sng'])).toEqual([row])
    expect(d.rescanCharts).toHaveBeenCalledWith(['/lib/a.sng'])
  })
  it('rejects an empty or oversized catalog:rescan-charts list at the boundary', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.catalogRescanCharts, [])).rejects.toThrow()
    await expect(
      ipc.invoke(
        IPC.catalogRescanCharts,
        Array.from({ length: 101 }, (_, i) => `/lib/${i}`)
      )
    ).rejects.toThrow()
    expect(d.rescanCharts).not.toHaveBeenCalled()
  })

  it('routes sidecar:status for ytdlp to deps.sidecarStatus', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const result = await ipc.invoke(IPC.sidecarStatus, 'ytdlp')
    expect(d.sidecarStatus).toHaveBeenCalledWith('ytdlp')
    expect(result).toEqual({ installed: false, version: null, path: '/s/yt-dlp' })
  })

  it('routes sidecar:status for ffmpeg to deps.sidecarStatus', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.sidecarStatus, 'ffmpeg')
    expect(d.sidecarStatus).toHaveBeenCalledWith('ffmpeg')
  })

  it('routes sidecar:install for ytdlp to deps.sidecarInstall', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.sidecarInstall, 'ytdlp')
    expect(d.sidecarInstall).toHaveBeenCalledWith('ytdlp')
  })

  // ffmpeg install used to be refused here, because nothing could extract its archive. It is
  // routed now; the boundary still exists, and the unknown-name cases below are what prove it.
  it('routes sidecar:install for ffmpeg to deps.sidecarInstall', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.sidecarInstall, 'ffmpeg')
    expect(d.sidecarInstall).toHaveBeenCalledWith('ffmpeg')
  })

  it('rejects sidecar:install with an unknown sidecar name', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.sidecarInstall, 'rm -rf')).rejects.toThrow()
    expect(d.sidecarInstall).not.toHaveBeenCalled()
  })

  it('routes sidecar:update for ytdlp to deps.sidecarUpdate', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.sidecarUpdate, 'ytdlp')
    expect(d.sidecarUpdate).toHaveBeenCalledWith('ytdlp')
  })

  it('routes sidecar:update for ffmpeg to deps.sidecarUpdate', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.sidecarUpdate, 'ffmpeg')
    expect(d.sidecarUpdate).toHaveBeenCalledWith('ffmpeg')
  })

  it('rejects sidecar:update with an unknown sidecar name', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.sidecarUpdate, 'ffmpeg.exe')).rejects.toThrow()
    expect(d.sidecarUpdate).not.toHaveBeenCalled()
  })

  it('routes video:search to deps.searchVideos', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const result = await ipc.invoke(IPC.videoSearch, 'artist song')
    expect(d.searchVideos).toHaveBeenCalledWith('artist song')
    expect(result).toEqual([
      { id: 'dQw4w9WgXcQ', title: 'T', channel: 'C', durationSeconds: 213, thumbnailUrl: null }
    ])
  })

  it('rejects empty and oversized video:search queries at the boundary', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.videoSearch, '')).rejects.toThrow()
    await expect(ipc.invoke(IPC.videoSearch, 'x'.repeat(201))).rejects.toThrow()
    expect(d.searchVideos).not.toHaveBeenCalled()
  })

  it('routes video:download to deps.downloadVideo', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.videoDownload, {
      chartPath: '/lib/chart.sng',
      chartType: 'sng',
      videoId: 'dQw4w9WgXcQ'
    })
    expect(d.downloadVideo).toHaveBeenCalledWith({
      chartPath: '/lib/chart.sng',
      chartType: 'sng',
      videoId: 'dQw4w9WgXcQ'
    })
  })

  it('rejects video:download with a malformed videoId at the boundary', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(
      ipc.invoke(IPC.videoDownload, {
        chartPath: '/lib/chart',
        chartType: 'folder',
        videoId: '"; rm -rf /'
      })
    ).rejects.toThrow()
    await expect(
      ipc.invoke(IPC.videoDownload, {
        chartPath: '/lib/chart',
        chartType: 'folder',
        videoId: 'abc'
      })
    ).rejects.toThrow()
    expect(d.downloadVideo).not.toHaveBeenCalled()
  })

  it('routes video:cancel to deps.cancelVideoDownload', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.videoCancel, '/lib/chart.sng')
    expect(d.cancelVideoDownload).toHaveBeenCalledWith('/lib/chart.sng')
  })

  it('rejects a video:cancel with no chart path at the boundary', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.videoCancel, '')).rejects.toThrow()
    await expect(ipc.invoke(IPC.videoCancel, undefined)).rejects.toThrow()
    expect(d.cancelVideoDownload).not.toHaveBeenCalled()
  })

  it('routes art:search to deps.searchAlbumArt', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const result = await ipc.invoke(IPC.artSearch, 'tool lateralus')
    expect(d.searchAlbumArt).toHaveBeenCalledWith('tool lateralus')
    expect(result).toEqual([
      {
        artist: 'Tool',
        album: 'Lateralus',
        thumbUrl: 'https://a1.mzstatic.com/100x100bb.jpg',
        fullUrl: 'https://a1.mzstatic.com/600x600bb.jpg'
      }
    ])
  })

  it('rejects empty and oversized art:search terms at the boundary', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.artSearch, '')).rejects.toThrow()
    await expect(ipc.invoke(IPC.artSearch, 'x'.repeat(201))).rejects.toThrow()
    expect(d.searchAlbumArt).not.toHaveBeenCalled()
  })

  it('routes art:download to deps.downloadArt', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const result = await ipc.invoke(IPC.artDownload, {
      chartPath: '/lib/chart',
      chartType: 'sng',
      url: 'https://a1.mzstatic.com/600x600bb.jpg'
    })
    expect(d.downloadArt).toHaveBeenCalledWith({
      chartPath: '/lib/chart',
      chartType: 'sng',
      url: 'https://a1.mzstatic.com/600x600bb.jpg'
    })
    expect(result).toBe('/lib/chart/album.png')
  })

  it('rejects art:download with a non-url at the boundary', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(
      ipc.invoke(IPC.artDownload, {
        chartPath: '/lib/chart',
        chartType: 'folder',
        url: 'not-a-url'
      })
    ).rejects.toThrow()
    expect(d.downloadArt).not.toHaveBeenCalled()
    expect(d.downloadVideo).not.toHaveBeenCalled()
  })

  // chartType picks the writer in main, so an unrecognised value must not reach it, because
  // the dispatcher treats anything that is not 'sng' as a folder chart.
  it('rejects a missing or unknown chartType on the asset write channels', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const url = 'https://a1.mzstatic.com/600x600bb.jpg'
    await expect(ipc.invoke(IPC.artDownload, { chartPath: '/lib/chart', url })).rejects.toThrow()
    await expect(
      ipc.invoke(IPC.videoDownload, { chartPath: '/lib/chart', videoId: 'dQw4w9WgXcQ' })
    ).rejects.toThrow()
    await expect(
      ipc.invoke(IPC.videoDownload, {
        chartPath: '/lib/chart',
        chartType: 'zip',
        videoId: 'dQw4w9WgXcQ'
      })
    ).rejects.toThrow()
    await expect(
      ipc.invoke(IPC.artDownload, { chartPath: '/lib/chart', chartType: 'zip', url })
    ).rejects.toThrow()
    await expect(
      ipc.invoke(IPC.assetWriteBackground, { chartPath: '/lib/chart', data: new Uint8Array([1]) })
    ).rejects.toThrow()
    await expect(
      ipc.invoke(IPC.assetWriteBackground, {
        chartPath: '/lib/chart',
        chartType: 'zip',
        data: new Uint8Array([1])
      })
    ).rejects.toThrow()
    const syncedLyrics = '[00:01.00] hi'
    await expect(
      ipc.invoke(IPC.lyricsInject, { chartPath: '/lib/chart', syncedLyrics })
    ).rejects.toThrow()
    await expect(
      ipc.invoke(IPC.lyricsInject, { chartPath: '/lib/chart', chartType: 'zip', syncedLyrics })
    ).rejects.toThrow()
    expect(d.downloadArt).not.toHaveBeenCalled()
    expect(d.downloadVideo).not.toHaveBeenCalled()
    expect(d.writeBackground).not.toHaveBeenCalled()
    expect(d.injectLyrics).not.toHaveBeenCalled()
  })

  it('routes lyrics:search to deps.searchLyrics', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const result = await ipc.invoke(IPC.lyricsSearch, { artist: 'Tool', track: 'Lateralus' })
    expect(d.searchLyrics).toHaveBeenCalledWith({ artist: 'Tool', track: 'Lateralus' })
    expect(result).toEqual([
      {
        id: 1,
        trackName: 'Lateralus',
        artistName: 'Tool',
        synced: true,
        syncedLyrics: '[00:01.00] hi',
        plainLyrics: 'hi'
      }
    ])
  })

  it('rejects lyrics:search with an empty track or oversized fields', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.lyricsSearch, { artist: 'Tool', track: '' })).rejects.toThrow()
    await expect(
      ipc.invoke(IPC.lyricsSearch, { artist: 'x'.repeat(201), track: 'T' })
    ).rejects.toThrow()
    await expect(
      ipc.invoke(IPC.lyricsSearch, { artist: 'Tool', track: 'x'.repeat(201) })
    ).rejects.toThrow()
    expect(d.searchLyrics).not.toHaveBeenCalled()
  })

  it('routes lyrics:inject to deps.injectLyrics', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.lyricsInject, {
      chartPath: '/lib/chart/notes.chart',
      chartType: 'folder',
      syncedLyrics: '[00:01.00] hi'
    })
    expect(d.injectLyrics).toHaveBeenCalledWith({
      chartPath: '/lib/chart/notes.chart',
      chartType: 'folder',
      syncedLyrics: '[00:01.00] hi'
    })
  })

  it('routes a .sng lyrics:inject with its chartType intact', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.lyricsInject, {
      chartPath: '/lib/Artist - Song.sng',
      chartType: 'sng',
      syncedLyrics: '[00:01.00] hi'
    })
    expect(d.injectLyrics).toHaveBeenCalledWith({
      chartPath: '/lib/Artist - Song.sng',
      chartType: 'sng',
      syncedLyrics: '[00:01.00] hi'
    })
  })

  it('rejects lyrics:inject with empty or oversized lyrics at the boundary', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(
      ipc.invoke(IPC.lyricsInject, {
        chartPath: '/lib/chart/notes.chart',
        chartType: 'folder',
        syncedLyrics: ''
      })
    ).rejects.toThrow()
    await expect(
      ipc.invoke(IPC.lyricsInject, {
        chartPath: '/lib/chart/notes.chart',
        chartType: 'folder',
        syncedLyrics: 'x'.repeat(100_001)
      })
    ).rejects.toThrow()
    expect(d.injectLyrics).not.toHaveBeenCalled()
  })

  it('routes asset:write-background to deps.writeBackground', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const data = new Uint8Array([1, 2, 3, 4])
    await ipc.invoke(IPC.assetWriteBackground, {
      chartPath: '/lib/chart',
      chartType: 'sng',
      data
    })
    expect(d.writeBackground).toHaveBeenCalledWith({
      chartPath: '/lib/chart',
      chartType: 'sng',
      data
    })
  })

  it('rejects asset:write-background when data is not a Uint8Array', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(
      ipc.invoke(IPC.assetWriteBackground, {
        chartPath: '/lib/chart',
        chartType: 'folder',
        data: 'not-bytes'
      })
    ).rejects.toThrow(/Uint8Array/)
    await expect(
      ipc.invoke(IPC.assetWriteBackground, {
        chartPath: '/lib/chart',
        chartType: 'folder',
        data: 42
      })
    ).rejects.toThrow()
    expect(d.writeBackground).not.toHaveBeenCalled()
  })

  it('rejects asset:write-background when data exceeds 20 MB', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const oversized = new Uint8Array(20 * 1024 * 1024 + 1)
    await expect(
      ipc.invoke(IPC.assetWriteBackground, {
        chartPath: '/lib/chart',
        chartType: 'folder',
        data: oversized
      })
    ).rejects.toThrow(/20 MB/)
    expect(d.writeBackground).not.toHaveBeenCalled()
  })

  it('routes asset:complete to deps.assetCompleteCharts', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.assetCompleteCharts, ['/lib/a', '/lib/b'])
    expect(d.assetCompleteCharts).toHaveBeenCalledWith(['/lib/a', '/lib/b'])
  })

  it('rejects empty and oversized asset:complete path arrays at the boundary', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.assetCompleteCharts, [])).rejects.toThrow()
    await expect(
      ipc.invoke(
        IPC.assetCompleteCharts,
        Array.from({ length: 101 }, (_, i) => `/lib/${i}`)
      )
    ).rejects.toThrow()
    await expect(ipc.invoke(IPC.assetCompleteCharts, [42])).rejects.toThrow()
    expect(d.assetCompleteCharts).not.toHaveBeenCalled()
  })

  it('routes asset:cancel to deps.assetBatchCancel', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.assetBatchCancel)
    expect(d.assetBatchCancel).toHaveBeenCalledTimes(1)
  })

  it('routes issues:scan to deps.scanIssues and returns the rows', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const result = await ipc.invoke(IPC.issuesScan)
    expect(d.scanIssues).toHaveBeenCalledTimes(1)
    expect(result).toEqual([
      {
        chartPath: '/lib/chart',
        kind: 'folder',
        code: 'noAudio',
        description: "This chart doesn't have an audio file."
      }
    ])
  })

  it('routes catalog:scan-cancel to deps.cancelScan, with no payload to identify', async () => {
    // One library scan exists at a time (ScanRunner serialises them), so there is nothing to
    // name here and therefore no argument to validate.
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.catalogScanCancel)
    expect(d.cancelScan).toHaveBeenCalledTimes(1)
  })

  it('routes issues:scan-cancel to deps.cancelIssueScan, with no payload to identify', async () => {
    // There is only ever one library-wide scan, so unlike issues:fix-cancel there is nothing to
    // name, and therefore no argument to validate.
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.issuesScanCancel)
    expect(d.cancelIssueScan).toHaveBeenCalledTimes(1)
  })

  it('routes issues:last to deps.lastIssues', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const result = await ipc.invoke(IPC.issuesLast)
    expect(d.lastIssues).toHaveBeenCalledTimes(1)
    expect(result).toBeNull()
  })

  it('routes issues:fix to deps.fixIssue with the validated row', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const row = {
      chartPath: '/lib/chart',
      kind: 'folder',
      code: 'badVideo',
      description: '"video.mp4" will not work on Linux and should be converted to .webm.'
    }

    await ipc.invoke(IPC.issuesFix, row)

    expect(d.fixIssue).toHaveBeenCalledWith(row)
  })

  it('rejects an issue row that is not one', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)

    // `kind` outside scan-chart's three issue arrays: an action that switched on it would
    // otherwise be handed a value it has no branch for.
    await expect(
      ipc.invoke(IPC.issuesFix, {
        chartPath: '/lib/chart',
        kind: 'whatever',
        code: 'badVideo',
        description: 'x'
      })
    ).rejects.toThrow()
    await expect(
      ipc.invoke(IPC.issuesFix, {
        chartPath: '',
        kind: 'folder',
        code: 'badVideo',
        description: ''
      })
    ).rejects.toThrow()
    expect(d.fixIssue).not.toHaveBeenCalled()
  })

  it('routes issues:fixable to deps.fixableIssueCodes', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)

    expect(await ipc.invoke(IPC.issuesFixable)).toEqual([
      { code: 'badVideo', available: true, reason: null }
    ])
  })

  it('routes issues:fix-cancel to deps.cancelIssueFix and refuses an empty path', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)

    await ipc.invoke(IPC.issuesFixCancel, '/lib/chart')
    expect(d.cancelIssueFix).toHaveBeenCalledWith('/lib/chart')

    await expect(ipc.invoke(IPC.issuesFixCancel, '')).rejects.toThrow()
    expect(d.cancelIssueFix).toHaveBeenCalledTimes(1)
  })

  it('accepts asset:write-background data exactly at the 20 MB limit', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const atLimit = new Uint8Array(20 * 1024 * 1024)
    await ipc.invoke(IPC.assetWriteBackground, {
      chartPath: '/lib/chart',
      chartType: 'folder',
      data: atLimit
    })
    expect(d.writeBackground).toHaveBeenCalledTimes(1)
  })

  it('routes dialog:save-text to deps.saveTextFile and returns the path', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const result = await ipc.invoke(IPC.saveTextFile, {
      defaultName: 'encore-issues.csv',
      content: 'chartPath,kind,code,description\r\n'
    })
    expect(d.saveTextFile).toHaveBeenCalledWith(
      { defaultName: 'encore-issues.csv', content: 'chartPath,kind,code,description\r\n' },
      expect.anything()
    )
    expect(result).toBe('/home/user/encore-issues.csv')
  })

  it('rejects dialog:save-text when defaultName contains a path separator', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(
      ipc.invoke(IPC.saveTextFile, { defaultName: '../evil.csv', content: '' })
    ).rejects.toThrow()
    await expect(
      ipc.invoke(IPC.saveTextFile, { defaultName: 'sub/evil.csv', content: '' })
    ).rejects.toThrow()
    await expect(
      ipc.invoke(IPC.saveTextFile, { defaultName: 'sub\\evil.csv', content: '' })
    ).rejects.toThrow()
    expect(d.saveTextFile).not.toHaveBeenCalled()
  })

  it('rejects dialog:save-text when defaultName is empty or too long', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.saveTextFile, { defaultName: '', content: '' })).rejects.toThrow()
    await expect(
      ipc.invoke(IPC.saveTextFile, { defaultName: 'x'.repeat(121), content: '' })
    ).rejects.toThrow()
    expect(d.saveTextFile).not.toHaveBeenCalled()
  })

  it('routes library:detect to deps', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    expect(await ipc.invoke(IPC.libraryDetect)).toEqual([
      { path: '/home/user/.clonehero/Songs', chartCount: 207, countCapped: false }
    ])
    expect(d.detectLibraries).toHaveBeenCalledTimes(1)
  })

  it('routes the five play reads to deps', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    expect(await ipc.invoke(IPC.playStatus)).toMatchObject({ available: true, reason: 'ok' })
    expect(await ipc.invoke(IPC.playStats)).toMatchObject({ totalPlays: 3 })
    expect(await ipc.invoke(IPC.playGoals)).toEqual({ goals: [], levelScores: [] })
    expect(await ipc.invoke(IPC.playInsights)).toMatchObject({
      coverage: { inLibrary: 4, identified: 3, withPlay: 2, playsOffLibrary: 1 }
    })
    expect(await ipc.invoke(IPC.playLifetime, {})).toMatchObject({
      totals: { lifetimePlays: 9, observedPlays: 3 }
    })
    await ipc.invoke(IPC.playSummaries, ['e54e9a0521444e81bd1fed4f3f3a3201'])
    expect(d.playSummaries).toHaveBeenCalledWith(['e54e9a0521444e81bd1fed4f3f3a3201'])
  })

  it('validates checksums at the play:lifetime boundary, and allows no payload at all', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const one = 'e54e9a0521444e81bd1fed4f3f3a3201'
    await expect(ipc.invoke(IPC.playLifetime, { checksums: ['nope'] })).rejects.toThrow()
    await expect(ipc.invoke(IPC.playLifetime, { checksums: [one.toUpperCase()] })).rejects.toThrow()
    await expect(
      ipc.invoke(IPC.playLifetime, { checksums: new Array(501).fill(one) })
    ).rejects.toThrow()
    expect(d.playLifetime).not.toHaveBeenCalled()
    // No payload is the "everything" call, and reaches deps with no checksums rather than
    // failing: the renderer has no list to send when it is drawing a summary.
    await ipc.invoke(IPC.playLifetime, undefined)
    expect(d.playLifetime).toHaveBeenCalledWith({})
    await ipc.invoke(IPC.playLifetime, { checksums: [one] })
    expect(d.playLifetime).toHaveBeenCalledWith({ checksums: [one] })
    // An empty list is not the same request, and must stay tellable from an absent one: it asks
    // for the rows of no charts, which is what a page showing nothing wants.
    await ipc.invoke(IPC.playLifetime, { checksums: [] })
    expect(d.playLifetime).toHaveBeenCalledWith({ checksums: [] })
  })

  it('routes play:score-folder, and treats an absent payload as the folder in use', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.playScoreFolder, { folder: '/mnt/games/CloneHero' })
    expect(d.scoreFolderReport).toHaveBeenCalledWith({ folder: '/mnt/games/CloneHero' })
    // No payload, and an empty folder, are the same question: where are you reading now. The
    // renderer asks it on mount, before the user has chosen anything.
    await ipc.invoke(IPC.playScoreFolder, undefined)
    expect(d.scoreFolderReport).toHaveBeenLastCalledWith({ folder: '' })
    // Not a string is not a folder. The payload crosses the boundary from the renderer like any
    // other and is parsed rather than trusted.
    await expect(ipc.invoke(IPC.playScoreFolder, { folder: 42 })).rejects.toThrow()
  })

  it('routes the file picker behind the Clone Hero setting', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    expect(await ipc.invoke(IPC.dialogPickExecutable)).toBe('/opt/clonehero/Clone Hero')
    // The sender, so the dialog attaches to the window that asked, exactly as pickFolder does.
    expect(d.pickExecutable).toHaveBeenCalledWith({ id: 1 })
  })

  it('routes game:executable, and treats an absent payload as the stored path', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    // A payload that names no game is about Clone Hero, which is what it meant before YARG.
    await ipc.invoke(IPC.gameExecutable, { path: '/opt/clonehero/Clone Hero' })
    expect(d.gameExecutableReport).toHaveBeenCalledWith({
      path: '/opt/clonehero/Clone Hero',
      game: 'cloneHero'
    })
    // No payload, and an empty path, are the same question: what do you make of what is stored.
    // The Settings row asks it on mount, before anyone has picked anything.
    await ipc.invoke(IPC.gameExecutable, undefined)
    expect(d.gameExecutableReport).toHaveBeenLastCalledWith({ path: '', game: 'cloneHero' })
    // Not a string is not a path. Parsed rather than trusted, like every other payload here.
    await expect(ipc.invoke(IPC.gameExecutable, { path: 42 })).rejects.toThrow()
  })

  it('routes game:executable for YARG, and refuses a game it has never heard of', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.gameExecutable, { path: '/opt/yarg/YARG', game: 'yarg' })
    expect(d.gameExecutableReport).toHaveBeenCalledWith({ path: '/opt/yarg/YARG', game: 'yarg' })
    // The game picks a field out of the settings record in main, so it is one of the two names
    // or it is nothing: a third would index the record with a key nobody chose.
    await expect(ipc.invoke(IPC.gameExecutable, { path: '', game: 'gamePath' })).rejects.toThrow()
    expect(d.gameExecutableReport).toHaveBeenCalledTimes(1)
  })

  /**
   * The launch takes a game and no path, and that is the security property rather than a
   * convenience.
   *
   * A channel that accepted a path would be a channel for running any program on the machine
   * from the renderer. This one runs a stored setting, which main read from its own file and
   * checked itself, so the most a compromised renderer can name is which of two programs the
   * user already chose.
   */
  it('starts the game it is asked for, and Clone Hero when it is asked for nothing', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.gameLaunch, { game: 'yarg' })
    expect(d.launchGame).toHaveBeenLastCalledWith('yarg')
    await ipc.invoke(IPC.gameLaunch, { game: 'cloneHero' })
    expect(d.launchGame).toHaveBeenLastCalledWith('cloneHero')
    // What the title bar sent before there were two games, and what it still sends until it is
    // taught the second.
    await ipc.invoke(IPC.gameLaunch)
    expect(d.launchGame).toHaveBeenLastCalledWith('cloneHero')
    expect(d.launchGame).toHaveBeenCalledTimes(3)
  })

  /**
   * Mutation: `z.object` in place of `z.strictObject` strips the path and starts YARG, which
   * fails the second expectation; dropping the parse altogether fails all three.
   */
  it('refuses to carry a path from the renderer, in any of the shapes one could arrive in', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.gameLaunch, '/bin/sh')).rejects.toThrow()
    await expect(ipc.invoke(IPC.gameLaunch, { game: 'yarg', path: '/bin/sh' })).rejects.toThrow()
    await expect(ipc.invoke(IPC.gameLaunch, { game: '/bin/sh' })).rejects.toThrow()
    expect(d.launchGame).not.toHaveBeenCalled()
  })

  it('lets a refused launch reach the renderer as a rejection', async () => {
    const ipc = fakeIpc()
    const d = deps()
    d.launchGame = vi.fn().mockRejectedValue(new Error('There is nothing at /opt/gone.'))
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.gameLaunch)).rejects.toThrow('There is nothing at /opt/gone.')
  })

  it('validates checksums at the play:summaries boundary', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    // Not hex, wrong length, wrong type, and not a list at all. Each reaches an IN clause
    // otherwise, and the checksum shape is the one thing the table's key depends on.
    await expect(ipc.invoke(IPC.playSummaries, ['nope'])).rejects.toThrow()
    await expect(
      ipc.invoke(IPC.playSummaries, ['E54E9A0521444E81BD1FED4F3F3A3201'])
    ).rejects.toThrow()
    await expect(ipc.invoke(IPC.playSummaries, [123])).rejects.toThrow()
    await expect(
      ipc.invoke(IPC.playSummaries, 'e54e9a0521444e81bd1fed4f3f3a3201')
    ).rejects.toThrow()
    expect(d.playSummaries).not.toHaveBeenCalled()
    // An empty list is legal: a page with no charts on it asks for nothing.
    await ipc.invoke(IPC.playSummaries, [])
    expect(d.playSummaries).toHaveBeenCalledWith([])
  })

  it('caps how many checksums one play:summaries call may name', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const one = 'e54e9a0521444e81bd1fed4f3f3a3201'
    await ipc.invoke(IPC.playSummaries, new Array(500).fill(one))
    expect(d.playSummaries).toHaveBeenCalledTimes(1)
    await expect(ipc.invoke(IPC.playSummaries, new Array(501).fill(one))).rejects.toThrow()
    expect(d.playSummaries).toHaveBeenCalledTimes(1)
  })

  it('rejects dialog:save-text when content exceeds 10 MB', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const oversized = 'x'.repeat(10_000_001)
    await expect(
      ipc.invoke(IPC.saveTextFile, { defaultName: 'test.csv', content: oversized })
    ).rejects.toThrow()
    expect(d.saveTextFile).not.toHaveBeenCalled()
  })

  it('routes import:add to deps.importAdd with the dropped paths', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const paths = ['/home/u/Downloads/pack.zip', '/home/u/Downloads/A Chart']
    expect(await ipc.invoke(IPC.importAdd, { paths })).toBe(2)
    expect(d.importAdd).toHaveBeenCalledWith({ paths })
  })

  it('refuses an import:add that names nothing, or names something that is not a path', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.importAdd, undefined)).rejects.toThrow()
    await expect(ipc.invoke(IPC.importAdd, { paths: [] })).rejects.toThrow()
    await expect(ipc.invoke(IPC.importAdd, { paths: [''] })).rejects.toThrow()
    await expect(ipc.invoke(IPC.importAdd, { paths: [42] })).rejects.toThrow()
    await expect(ipc.invoke(IPC.importAdd, { paths: '/a/b' })).rejects.toThrow()
    await expect(ipc.invoke(IPC.importAdd, ['/a/b'])).rejects.toThrow()
    expect(d.importAdd).not.toHaveBeenCalled()
  })

  it('carries nothing through import:add but the paths', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    // A drop can only ever do the cautious thing: there is no key that makes it keep both
    // versions or write over anything, and one sent anyway does not reach main.
    await ipc.invoke(IPC.importAdd, { paths: ['/a/b'], keepBoth: true, overwrite: true })
    expect(d.importAdd).toHaveBeenCalledWith({ paths: ['/a/b'] })
  })

  it('caps how many paths, and how long a path, one import:add may name', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.importAdd, { paths: new Array(5000).fill('/a/b') })
    expect(d.importAdd).toHaveBeenCalledTimes(1)
    await expect(
      ipc.invoke(IPC.importAdd, { paths: new Array(5001).fill('/a/b') })
    ).rejects.toThrow()
    await expect(ipc.invoke(IPC.importAdd, { paths: [`/${'a'.repeat(32_767)}`] })).rejects.toThrow()
    expect(d.importAdd).toHaveBeenCalledTimes(1)
  })

  it('routes import:pick with which dialog and the sender, defaulting to files', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    expect(await ipc.invoke(IPC.importPick, 'folder')).toBe(1)
    expect(d.importPick).toHaveBeenLastCalledWith('folder', { id: 1 })
    await ipc.invoke(IPC.importPick)
    expect(d.importPick).toHaveBeenLastCalledWith('files', { id: 1 })
    // Which dialog is a closed choice. A path here would be the renderer naming what to import.
    await expect(ipc.invoke(IPC.importPick, '/etc')).rejects.toThrow()
    expect(d.importPick).toHaveBeenCalledTimes(2)
  })

  it('routes import:keep-both by source id and refuses anything that is not one', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    expect(await ipc.invoke(IPC.importKeepBoth, 7)).toBe(true)
    expect(d.importKeepBoth).toHaveBeenCalledWith(7)
    for (const bad of [0, -1, 1.5, '7', '/home/u/pack.zip', null, undefined]) {
      await expect(ipc.invoke(IPC.importKeepBoth, bad)).rejects.toThrow()
    }
    expect(d.importKeepBoth).toHaveBeenCalledTimes(1)
  })

  it('routes import:cancel, import:list and import:clear-finished', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.importCancel)
    expect(d.importCancel).toHaveBeenCalledTimes(1)
    expect(await ipc.invoke(IPC.importList)).toEqual({ sources: [], busy: false })
    await ipc.invoke(IPC.importClearFinished)
    expect(d.importClearFinished).toHaveBeenCalledTimes(1)
  })

  it('routes health:summary, health:breakdown and health:check to deps, with no payload to name', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    expect(await ipc.invoke(IPC.healthSummary)).toEqual(HEALTH_SUMMARY)
    expect(await ipc.invoke(IPC.healthBreakdown)).toEqual(HEALTH_BREAKDOWN)
    expect(await ipc.invoke(IPC.healthCheck)).toEqual(HEALTH_SUMMARY)
    expect(d.checkHealth).toHaveBeenCalledTimes(1)
  })

  it('routes health:marks with the paths of one page, and caps how many', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.healthMarks, { paths: ['/lib/a', '/lib/b.sng'] })
    expect(d.healthMarks).toHaveBeenCalledWith(['/lib/a', '/lib/b.sng'])
    // A page with no charts on it asks for nothing, and that is legal.
    await ipc.invoke(IPC.healthMarks, { paths: [] })
    expect(d.healthMarks).toHaveBeenLastCalledWith([])
    // 250 is the cap: past it one call is an unbounded IN clause.
    await ipc.invoke(IPC.healthMarks, { paths: new Array(250).fill('/lib/a') })
    expect(d.healthMarks).toHaveBeenCalledTimes(3)
    await expect(
      ipc.invoke(IPC.healthMarks, { paths: new Array(251).fill('/lib/a') })
    ).rejects.toThrow()
    await expect(ipc.invoke(IPC.healthMarks, { paths: [''] })).rejects.toThrow()
    await expect(ipc.invoke(IPC.healthMarks, ['/lib/a'])).rejects.toThrow()
    await expect(ipc.invoke(IPC.healthMarks, undefined)).rejects.toThrow()
    expect(d.healthMarks).toHaveBeenCalledTimes(3)
  })

  it('gives health:rows its defaults, and treats no payload as the first page of everything', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.healthRows, undefined)
    expect(d.healthRows).toHaveBeenLastCalledWith({ offset: 0, limit: 100 })
    await ipc.invoke(IPC.healthRows, {
      severity: 'blocking',
      group: 'missing',
      codes: ['noAudio'],
      fixable: false,
      path: '/lib/a',
      offset: 100,
      limit: 0
    })
    expect(d.healthRows).toHaveBeenLastCalledWith({
      severity: 'blocking',
      group: 'missing',
      codes: ['noAudio'],
      fixable: false,
      path: '/lib/a',
      offset: 100,
      limit: 0
    })
  })

  it('refuses a health:rows request that names a severity or a page it cannot have', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await expect(ipc.invoke(IPC.healthRows, { severity: 'fatal' })).rejects.toThrow()
    await expect(ipc.invoke(IPC.healthRows, { group: 'everything' })).rejects.toThrow()
    await expect(ipc.invoke(IPC.healthRows, { limit: 501 })).rejects.toThrow()
    await expect(ipc.invoke(IPC.healthRows, { offset: -1 })).rejects.toThrow()
    await expect(ipc.invoke(IPC.healthRows, { fixable: 'yes' })).rejects.toThrow()
    expect(d.healthRows).not.toHaveBeenCalled()
  })

  it('routes the library-wide update status, list and cancel to deps', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    expect(await ipc.invoke(IPC.updatesLibraryStatus)).toEqual(UPDATE_STATUS)
    expect(await ipc.invoke(IPC.updatesOutdated)).toEqual([])
    await ipc.invoke(IPC.updatesLibraryCancel)
    expect(d.cancelLibraryUpdateCheck).toHaveBeenCalledTimes(1)
  })

  it('asks only about what is due unless updates:library-check says full', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.updatesLibraryCheck, undefined)
    expect(d.checkLibraryUpdates).toHaveBeenLastCalledWith({ full: false })
    await ipc.invoke(IPC.updatesLibraryCheck, { full: true })
    expect(d.checkLibraryUpdates).toHaveBeenLastCalledWith({ full: true })
    await expect(ipc.invoke(IPC.updatesLibraryCheck, { full: 'yes' })).rejects.toThrow()
    expect(d.checkLibraryUpdates).toHaveBeenCalledTimes(2)
  })

  it('takes a version by chart and upload alone, and refuses anything it cannot name', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    const req = { path: '/lib/a.sng', md5: 'a'.repeat(32), how: 'replace' }
    // A url sent along is dropped: main works out what to fetch from what the check stored.
    await ipc.invoke(IPC.updatesApply, { ...req, url: 'https://elsewhere.example/x.sng' })
    expect(d.applyUpdate).toHaveBeenCalledExactlyOnceWith(req)
    await expect(ipc.invoke(IPC.updatesApply, { ...req, md5: '../../x' })).rejects.toThrow()
    await expect(ipc.invoke(IPC.updatesApply, { ...req, how: 'delete' })).rejects.toThrow()
    await expect(ipc.invoke(IPC.updatesApply, { ...req, path: '' })).rejects.toThrow()
    expect(d.applyUpdate).toHaveBeenCalledTimes(1)
  })

  it('answers both ignore calls with the status they changed', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    expect(await ipc.invoke(IPC.updatesIgnore, { path: '/lib/a.sng' })).toEqual(UPDATE_STATUS)
    expect(d.ignoreUpdate).toHaveBeenCalledExactlyOnceWith('/lib/a.sng')
    await expect(ipc.invoke(IPC.updatesIgnore, {})).rejects.toThrow()
    expect(await ipc.invoke(IPC.updatesUnignore)).toEqual(UPDATE_STATUS)
  })

  it('routes updates:marks with the paths of one page, and caps how many', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc as never, d)
    await ipc.invoke(IPC.updatesMarks, { paths: ['/lib/a.sng'] })
    expect(d.updateMarks).toHaveBeenCalledWith(['/lib/a.sng'])
    await expect(
      ipc.invoke(IPC.updatesMarks, { paths: new Array(251).fill('/lib/a.sng') })
    ).rejects.toThrow()
    await expect(ipc.invoke(IPC.updatesMarks, { paths: [7] })).rejects.toThrow()
    expect(d.updateMarks).toHaveBeenCalledTimes(1)
  })
})
