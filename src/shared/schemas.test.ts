import { describe, expect, it } from 'vitest'
import {
  EXPLORE_LAYOUTS,
  INTERFACE_SCALE,
  INTERFACE_SIZES,
  SETTINGS_DEFAULTS,
  THEMES
} from './settings-defaults'
import {
  SettingsSchema,
  defaultSettings,
  ChartRecordSchema,
  JobProgressSchema,
  CatalogFilterSchema,
  DownloadRequestSchema
} from './schemas'

describe('SettingsSchema', () => {
  it('produces complete defaults from an empty object', () => {
    const s = defaultSettings()
    expect(s.libraryFolders).toEqual([])
    expect(s.downloadFormat).toBe('sng')
    expect(s.downloadConcurrency).toBe(3)
    expect(s.chartFolderName).toBe('{artist} - {name} ({charter})')
    expect(s.previewVolume).toBe(50)
    // False, not absent: the welcome tour reads this to decide whether to open on its own, and a
    // key that is simply missing would have to be special-cased everywhere it is read.
    expect(s.tourSeen).toBe(false)
  })
  it('rejects out-of-range concurrency', () => {
    expect(() => SettingsSchema.parse({ downloadConcurrency: 99 })).toThrow()
    expect(() => SettingsSchema.parse({ downloadConcurrency: 0 })).toThrow()
    expect(() => SettingsSchema.parse({ downloadConcurrency: 3.5 })).toThrow()
  })
  it('returns fresh default instances on each call', () => {
    expect(defaultSettings().libraryFolders).not.toBe(defaultSettings().libraryFolders)
  })
  it('keeps the zod-free literal and the schema defaults in lockstep', () => {
    // defaultSettings() is a plain literal so the renderer can seed its store
    // without importing zod. This is the guard against the two drifting apart.
    expect(SettingsSchema.parse({})).toEqual(defaultSettings())
  })
})

/**
 * The three appearance fields, added in 0.5.
 *
 * Every settings.json on disk when 0.5 is installed predates them, so the first thing they have
 * to do is not be noticed: an old file loads, and it loads looking the way the app looked.
 */
describe('SettingsSchema: appearance', () => {
  /** What 0.4.1 writes, key for key. Nothing after `gamePath` existed. */
  const FROM_0_4_1 = {
    libraryFolders: [{ path: '/home/u/Songs', isDefault: true }],
    downloadFormat: 'folder',
    downloadConcurrency: 5,
    downloadVideos: true,
    chartFolderName: '{artist} - {name}',
    previewVolume: 20,
    tourSeen: true,
    lastSeenVersion: '0.4.1',
    scoreFolder: '',
    gamePath: '/opt/clonehero/clonehero'
  }

  it('opens in Violet, at the default size, with Explore as a list', () => {
    const s = defaultSettings()
    expect(s.theme).toBe('violet')
    expect(s.interfaceSize).toBe('default')
    // List, where Explore opened as a grid until 0.5 and had no setting.
    expect(s.exploreLayout).toBe('list')
  })

  it('names a default that is one of the choices, for each of the three', () => {
    expect(THEMES).toContain(SETTINGS_DEFAULTS.theme)
    expect(INTERFACE_SIZES).toContain(SETTINGS_DEFAULTS.interfaceSize)
    expect(EXPLORE_LAYOUTS).toContain(SETTINGS_DEFAULTS.exploreLayout)
  })

  it('loads a 0.4.1 settings file whole, and gives it the defaults for the fields added since', () => {
    expect(SettingsSchema.parse(FROM_0_4_1)).toEqual({
      ...FROM_0_4_1,
      // Not about appearance, and here because this is the one test that holds a whole 0.4.1
      // file to what 0.5 makes of it: YARG's path is new too, and loads as not chosen.
      yargPath: '',
      theme: 'violet',
      interfaceSize: 'default',
      exploreLayout: 'list',
      playedPart: 'guitar',
      waitingArtists: [],
      savedMixes: []
    })
  })

  it('keeps every value it is given that it knows', () => {
    for (const theme of THEMES) expect(SettingsSchema.parse({ theme }).theme).toBe(theme)
    for (const interfaceSize of INTERFACE_SIZES)
      expect(SettingsSchema.parse({ interfaceSize }).interfaceSize).toBe(interfaceSize)
    for (const exploreLayout of EXPLORE_LAYOUTS)
      expect(SettingsSchema.parse({ exploreLayout }).exploreLayout).toBe(exploreLayout)
  })

  /**
   * The one place this schema falls back instead of refusing, and the reason is `loadSettings`:
   * a file that does not parse is renamed aside and replaced with defaults, library folders and
   * all. A theme this build has never heard of, in a file written by a later Encore, would
   * otherwise cost the user the folders their whole catalog is scoped to.
   *
   * Mutation: taking `.catch()` off `theme` makes the first expectation throw.
   */
  it('reads an appearance value it does not know as the default, and keeps the rest of the file', () => {
    const parsed = SettingsSchema.parse({
      ...FROM_0_4_1,
      theme: 'sepia',
      interfaceSize: 'huge',
      exploreLayout: 7
    })
    expect(parsed.theme).toBe('violet')
    expect(parsed.interfaceSize).toBe('default')
    expect(parsed.exploreLayout).toBe('list')
    const later = SettingsSchema.parse({
      ...FROM_0_4_1,
      playedPart: 'triangle',
      waitingArtists: 'Rush',
      savedMixes: [{ genre: 7 }]
    })
    expect([later.playedPart, later.waitingArtists, later.savedMixes]).toEqual(['guitar', [], []])
    expect(later.libraryFolders).toEqual(FROM_0_4_1.libraryFolders)
    expect(parsed.libraryFolders).toEqual(FROM_0_4_1.libraryFolders)
    expect(parsed.gamePath).toBe(FROM_0_4_1.gamePath)
  })

  it('refuses a YARG path that is not text, as it refuses one for Clone Hero', () => {
    expect(() => SettingsSchema.parse({ ...FROM_0_4_1, yargPath: 7 })).toThrow()
    expect(() => SettingsSchema.parse({ ...FROM_0_4_1, yargPath: null })).toThrow()
    expect(() => SettingsSchema.parse({ ...FROM_0_4_1, gamePath: 7 })).toThrow()
    expect(SettingsSchema.parse({ ...FROM_0_4_1, yargPath: '/opt/yarg/YARG' }).yargPath).toBe(
      '/opt/yarg/YARG'
    )
  })

  it('still refuses a bad value in a field that is not about appearance', () => {
    // The fallback is three fields wide and no wider.
    expect(() => SettingsSchema.parse({ ...FROM_0_4_1, downloadFormat: 'zip' })).toThrow()
  })

  /**
   * The factor main zooms the window by. Default is exactly 1 and not "about 1": the offscreen
   * harnesses in scripts/ read geometry in px at the default size, and any other value would
   * move every number they have ever printed.
   */
  it('scales by a factor for every size, with the default leaving the window alone', () => {
    expect(Object.keys(INTERFACE_SCALE).sort()).toEqual([...INTERFACE_SIZES].sort())
    expect(INTERFACE_SCALE.default).toBe(1)
    expect(INTERFACE_SCALE.compact).toBeLessThan(1)
    expect(INTERFACE_SCALE.large).toBeGreaterThan(1)
  })

  /**
   * The floor Compact was chosen against, restated as arithmetic so a smaller factor has to
   * meet it again: the 12px floor of the type scale must still be 10 real pixels or more.
   */
  it('keeps the smallest text at ten real pixels or more when compact', () => {
    expect(12 * INTERFACE_SCALE.compact).toBeGreaterThanOrEqual(10)
  })
})

describe('ChartRecordSchema', () => {
  it('accepts a minimal record', () => {
    const r = ChartRecordSchema.parse({
      path: '/lib/a',
      chartType: 'folder',
      folderHash: 'abc',
      modifiedTime: 1
    })
    expect(r.name).toBeNull()
    expect(r.hasVideo).toBe(false)
  })
})

describe('JobProgressSchema', () => {
  it('round-trips a progress event', () => {
    const p = JobProgressSchema.parse({
      jobId: 'dl:abc',
      kind: 'download',
      phase: 'fetch',
      percent: 42,
      message: null,
      status: 'running'
    })
    expect(p.percent).toBe(42)
  })
})

describe('CatalogFilterSchema', () => {
  it('produces complete defaults from an empty object', () => {
    expect(CatalogFilterSchema.parse({})).toEqual({ search: '', offset: 0, limit: 100 })
  })
  it('rejects a limit above the maximum', () => {
    expect(() => CatalogFilterSchema.parse({ limit: 501 })).toThrow()
  })
  // Additive: every metadata filter and the sort are optional, so an existing caller that knows
  // nothing about them is unchanged by their arrival.
  it('leaves the metadata filters and the sort out when they are not asked for', () => {
    const parsed = CatalogFilterSchema.parse({ search: 'rush' })
    expect(parsed).toEqual({ search: 'rush', offset: 0, limit: 100 })
  })
  it('carries the metadata filters, the ranges and the sort through', () => {
    expect(
      CatalogFilterSchema.parse({
        artist: 'Rush',
        album: 'Moving',
        genre: 'Rock',
        charter: 'Skyline',
        yearMin: 1980,
        yearMax: 1989,
        lengthMinMs: 120_000,
        lengthMaxMs: 360_000,
        sort: 'length',
        direction: 'desc'
      })
    ).toMatchObject({
      artist: 'Rush',
      album: 'Moving',
      genre: 'Rock',
      charter: 'Skyline',
      yearMin: 1980,
      yearMax: 1989,
      lengthMinMs: 120_000,
      lengthMaxMs: 360_000,
      sort: 'length',
      direction: 'desc'
    })
  })
  // The sort names a column in a closed map inside the query layer; anything else would have to
  // be spliced into an ORDER BY, so it has to be refused at the boundary.
  it('rejects a sort field or direction it does not name', () => {
    expect(() => CatalogFilterSchema.parse({ sort: 'path' })).toThrow()
    expect(() => CatalogFilterSchema.parse({ sort: 'name DESC; DROP TABLE charts' })).toThrow()
    expect(() => CatalogFilterSchema.parse({ direction: 'sideways' })).toThrow()
  })
  it('rejects a negative length bound', () => {
    expect(() => CatalogFilterSchema.parse({ lengthMinMs: -1 })).toThrow()
  })
})

describe('DownloadRequestSchema', () => {
  const md5 = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6'
  it('requires meta to be present', () => {
    expect(() => DownloadRequestSchema.parse({ md5 })).toThrow()
  })
  it('defaults meta fields to null from an empty meta object', () => {
    const r = DownloadRequestSchema.parse({ md5, meta: {} })
    expect(r.meta).toEqual({ name: null, artist: null, charter: null })
    expect(r.hasVideoBackground).toBe(false)
  })
  it('rejects an invalid md5', () => {
    expect(() => DownloadRequestSchema.parse({ md5: 'abc', meta: {} })).toThrow()
  })
})
