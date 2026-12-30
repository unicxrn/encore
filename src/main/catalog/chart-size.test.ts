import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { tmpDir } from '../../../test/helpers/tmp'
import type { DuplicateCopy, DuplicateReport } from '../../shared/duplicates'
import { chartSizeOnDisk, measureFolder, measureSng, withCopySizes } from './chart-size'
import { VIDEO_ON_DISK_RE, VIDEO_RE } from './media-re'

const copy = (path: string): DuplicateCopy => ({
  path,
  chartType: path.endsWith('.sng') ? 'sng' : 'folder',
  name: 'YYZ',
  artist: 'Rush',
  charter: 'Ann',
  album: null,
  songLength: null,
  modifiedTime: 1,
  noteTotal: null,
  cloneHeroChecksum: 'a'.repeat(32),
  hasAlbumArt: false,
  hasVideo: false,
  hasBackground: false,
  hasLyrics: false,
  sizeBytes: null
})

const report = (fields: Partial<DuplicateReport> = {}): DuplicateReport => ({
  identical: [],
  versions: [],
  alternates: [],
  totalCharts: 2,
  unidentifiedCharts: 0,
  ...fields
})

describe('chartSizeOnDisk', () => {
  it('sums a folder chart, subdirectories included', () => {
    const dir = join(tmpDir('size'), 'Rush - YYZ')
    mkdirSync(join(dir, 'extra'), { recursive: true })
    writeFileSync(join(dir, 'song.ini'), 'x'.repeat(40))
    writeFileSync(join(dir, 'notes.chart'), 'y'.repeat(60))
    writeFileSync(join(dir, 'extra', 'album.png'), 'z'.repeat(100))

    expect(chartSizeOnDisk(dir)).toBe(200)
  })

  it('reports a .sng as the size of the one file it is', () => {
    const path = join(tmpDir('size-sng'), 'Rush - YYZ.sng')
    writeFileSync(path, 'a'.repeat(512))

    expect(chartSizeOnDisk(path)).toBe(512)
  })

  it('does not follow a symlink out of the chart', () => {
    // A chart linking to something large elsewhere must not report those bytes as its own: the
    // number exists to be compared between two copies, and one that counted a link's target
    // would call a copy large that occupies nothing.
    const root = tmpDir('size-link')
    const big = join(root, 'elsewhere')
    mkdirSync(big, { recursive: true })
    writeFileSync(join(big, 'video.mp4'), 'v'.repeat(5000))
    const dir = join(root, 'Rush - YYZ')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'song.ini'), 'x'.repeat(10))
    symlinkSync(big, join(dir, 'linked'))

    expect(chartSizeOnDisk(dir)).toBe(10)
  })

  it('answers null for a chart that is not there', () => {
    // Null, never 0. Zero reads as "this copy is empty, take that one", which is a
    // recommendation, and about a path nothing could open it would be an invented one.
    expect(chartSizeOnDisk(join(tmpDir('size-missing'), 'gone'))).toBeNull()
  })
})

describe('withCopySizes', () => {
  it('sizes the copies of one chart, and leaves charts by other people untouched', () => {
    // The cost argument, pinned: the report is two SQL statements, and a stat per chart in the
    // whole library behind it would put a filesystem walk under a query that answers in
    // milliseconds. Two charts by two charters are not weighed against each other by size.
    const sizeOf = vi.fn(() => 1234)
    const before = report({
      identical: [{ checksum: 'a'.repeat(32), copies: [copy('/lib/a'), copy('/lib/b')] }],
      versions: [
        {
          artist: 'Rush',
          name: 'YYZ',
          charter: 'Ann',
          // /lib/a is in the tier above as well, and is measured once for both.
          copies: [copy('/lib/c'), copy('/lib/a')],
          versionCount: 2,
          unknownCount: 0
        }
      ],
      alternates: [
        { artist: 'Rush', name: 'YYZ', charters: [{ charter: 'Bo', copies: [copy('/lib/d')] }] }
      ]
    })

    const after = withCopySizes(before, sizeOf)

    expect(after.identical[0].copies.map((c) => c.sizeBytes)).toEqual([1234, 1234])
    expect(after.versions[0].copies.map((c) => c.sizeBytes)).toEqual([1234, 1234])
    expect(after.alternates[0].charters[0].copies[0].sizeBytes).toBeNull()
    expect(sizeOf.mock.calls).toEqual([['/lib/a'], ['/lib/b'], ['/lib/c']])
  })
})

/**
 * A video by what is on the disk, which is a wider thing than a video Clone Hero will play.
 */
describe('VIDEO_ON_DISK_RE', () => {
  it('matches everything VIDEO_RE matches', () => {
    for (const name of ['video.mp4', 'VIDEO.MP4', 'bg.webm', 'a.b.mkv', 'x.avi', 'clip.mov']) {
      expect(VIDEO_RE.test(name), name).toBe(true)
      expect(VIDEO_ON_DISK_RE.test(name), name).toBe(true)
    }
  })

  it('also matches a video switched off by renaming it', () => {
    // The file the scanner's own notes single out: not a video to the game, and 2.36 GiB of a
    // 207 chart library.
    for (const name of [
      'video.mp4.disabled',
      'video.webm.bak',
      'Video.MKV.off',
      'video.mp4.part'
    ]) {
      expect(VIDEO_RE.test(name), name).toBe(false)
      expect(VIDEO_ON_DISK_RE.test(name), name).toBe(true)
    }
  })

  it('does not match what is not a video', () => {
    for (const name of [
      'notes.chart',
      'song.ogg',
      'album.png',
      'mp4',
      'video',
      'video.mp4.a.b',
      'mp4.txt'
    ]) {
      expect(VIDEO_ON_DISK_RE.test(name), name).toBe(false)
    }
  })
})

describe('measureFolder', () => {
  const chartDir = (files: Record<string, number>): string => {
    const dir = join(tmpDir('measure'), 'Rush - YYZ')
    for (const [name, bytes] of Object.entries(files)) {
      mkdirSync(join(dir, name, '..'), { recursive: true })
      writeFileSync(join(dir, name), 'x'.repeat(bytes))
    }
    return dir
  }

  it('sums every file, and the videos among them', () => {
    const dir = chartDir({ 'notes.chart': 60, 'song.ini': 40, 'song.ogg': 900, 'video.mp4': 5000 })
    expect(measureFolder(dir)).toEqual({ sizeBytes: 6000, videoBytes: 5000 })
  })

  it('counts a video that has been switched off as video', () => {
    const dir = chartDir({ 'notes.chart': 100, 'video.mp4.disabled': 7000 })
    expect(measureFolder(dir)).toEqual({ sizeBytes: 7100, videoBytes: 7000 })
  })

  it('counts every video when a chart keeps more than one', () => {
    const dir = chartDir({ 'notes.chart': 100, 'video.mp4': 3000, 'video.webm': 2000 })
    expect(measureFolder(dir)).toEqual({ sizeBytes: 5100, videoBytes: 5000 })
  })

  it('reports no video for a chart that has none', () => {
    expect(measureFolder(chartDir({ 'notes.chart': 100 }))).toEqual({
      sizeBytes: 100,
      videoBytes: 0
    })
  })

  it('walks subfolders for both numbers', () => {
    const dir = chartDir({ 'notes.chart': 100, 'extras/video.mp4': 400, 'extras/readme.txt': 10 })
    expect(measureFolder(dir)).toEqual({ sizeBytes: 510, videoBytes: 400 })
  })

  it('is the same total the duplicate report prints for the same folder', () => {
    // One definition of a chart's size. Two screens printing two numbers for one chart is the
    // failure this pins against.
    const dir = chartDir({ 'notes.chart': 100, 'video.mp4': 400, 'extras/album.png': 33 })
    expect(measureFolder(dir).sizeBytes).toBe(chartSizeOnDisk(dir))
  })

  it('does not follow a symlink out of the chart, for either number', () => {
    const root = tmpDir('measure-link')
    const elsewhere = join(root, 'elsewhere')
    mkdirSync(elsewhere)
    writeFileSync(join(elsewhere, 'video.mp4'), 'v'.repeat(5000))
    const dir = join(root, 'chart')
    mkdirSync(dir)
    writeFileSync(join(dir, 'notes.chart'), 'x'.repeat(10))
    symlinkSync(join(elsewhere, 'video.mp4'), join(dir, 'video.mp4'))
    expect(measureFolder(dir)).toEqual({ sizeBytes: 10, videoBytes: 0 })
  })

  it('throws for a folder it cannot read, so "could not look" is not stored as "empty"', () => {
    expect(() => measureFolder(join(tmpDir('measure-missing'), 'gone'))).toThrow()
  })
})

describe('measureSng', () => {
  it('is the size of the archive, with its video entries as the video share', () => {
    expect(
      measureSng(10_000, [
        { fileName: 'notes.mid', byteLength: 500 },
        { fileName: 'song.opus', byteLength: 3000 },
        { fileName: 'video.webm', byteLength: 6000 }
      ])
    ).toEqual({ sizeBytes: 10_000, videoBytes: 6000 })
  })

  it('counts a switched-off video packed into an archive too', () => {
    expect(measureSng(900, [{ fileName: 'video.mp4.disabled', byteLength: 800 }])).toEqual({
      sizeBytes: 900,
      videoBytes: 800
    })
  })

  it('reports no video for an archive without one', () => {
    expect(measureSng(900, [{ fileName: 'notes.chart', byteLength: 800 }])).toEqual({
      sizeBytes: 900,
      videoBytes: 0
    })
  })
})
