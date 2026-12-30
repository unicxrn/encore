import { describe, expect, it } from 'vitest'
import type { HealthBreakdown, HealthRow, HealthSummary } from '../../../shared/health'
import { fixForRow, type FixActionCode } from '../../../shared/issue-fixes'
import type { UpdateLibraryStatus, UpdateOffer } from '../../../shared/updates'
import {
  actionOfCode,
  actionTitle,
  agoLabel,
  chartEntries,
  CODES_OF_ACTION,
  countOf,
  groupBlocks,
  healthFace,
  offerLine,
  offerRoom,
  playableShare,
  repairGroups,
  sameFinding,
  updateOutcomeLine,
  updateRunLine
} from './health-page'

const summary = (fields: Partial<HealthSummary> = {}): HealthSummary => ({
  checkedAt: 1_000,
  checkedKind: 'full',
  chartsChecked: 200,
  chartsWithFindings: 0,
  brokenCharts: 0,
  attentionCharts: 0,
  bySeverity: {
    blocking: { charts: 0, findings: 0 },
    portability: { charts: 0, findings: 0 },
    quality: { charts: 0, findings: 0 }
  },
  fixable: { charts: 0, findings: 0 },
  running: null,
  ...fields
})

describe('which face the page shows', () => {
  it('tells a library nobody has checked from one with nothing wrong', () => {
    expect(healthFace(summary({ checkedAt: null, chartsChecked: 0 }), null)).toBe('never')
    expect(healthFace(summary(), null)).toBe('clean')
  })

  it('is reading until main answers and failed when it could not', () => {
    expect(healthFace(null, null)).toBe('reading')
    expect(healthFace(null, 'locked')).toBe('failed')
    // A failed re-read leaves the last summary standing, and the page keeps drawing it.
    expect(healthFace(summary(), 'locked')).toBe('clean')
  })

  it('calls a checked library with no charts empty, not clean', () => {
    expect(healthFace(summary({ chartsChecked: 0 }), null)).toBe('empty')
  })

  it('is settled when findings remain and none of them asks for anything', () => {
    expect(healthFace(summary({ chartsWithFindings: 180 }), null)).toBe('settled')
    expect(healthFace(summary({ chartsWithFindings: 180, attentionCharts: 1 }), null)).toBe(
      'findings'
    )
  })
})

describe('the share in the ring', () => {
  it('has no number before a check, or for no charts', () => {
    expect(playableShare(summary({ checkedAt: null }))).toBeNull()
    expect(playableShare(summary({ chartsChecked: 0 }))).toBeNull()
  })

  it('rounds down, so one broken chart in thousands is never a hundred', () => {
    expect(playableShare(summary())).toBe(100)
    expect(playableShare(summary({ chartsChecked: 5000, brokenCharts: 1 }))).toBe(99)
    expect(playableShare(summary({ chartsChecked: 12, brokenCharts: 6 }))).toBe(50)
  })

  it('stays inside 0 to 100 on a summary whose counts disagree', () => {
    expect(playableShare(summary({ chartsChecked: 3, brokenCharts: 9 }))).toBe(0)
  })
})

describe('how long ago', () => {
  const NOW = Date.UTC(2026, 11, 30, 12)
  const MIN = 60_000
  it.each([
    [10_000, 'just now'],
    [5 * MIN, '5 min ago'],
    [59 * MIN, '59 min ago'],
    [3 * 60 * MIN, '3 h ago'],
    [30 * 60 * MIN, 'yesterday'],
    [3 * 24 * 60 * MIN, '3 days ago']
  ])('%i ms is %s', (age, said) => {
    expect(agoLabel(NOW - age, NOW)).toBe(said)
  })

  it('gives a date once it is a week old, and never a negative age', () => {
    expect(agoLabel(NOW - 30 * 24 * 60 * MIN, NOW)).toMatch(/2026/)
    expect(agoLabel(NOW + 5_000, NOW)).toBe('just now')
  })
})

describe('counting in words', () => {
  it('agrees in number and groups thousands', () => {
    expect(countOf(1, 'chart')).toBe('1 chart')
    expect(countOf(0, 'chart')).toBe('0 charts')
    expect(countOf(24151, 'finding')).toBe(`${(24151).toLocaleString()} findings`)
    expect(countOf(2, 'spare copy', 'spare copies')).toBe('2 spare copies')
  })
})

const breakdown: HealthBreakdown = {
  byGroup: [
    { group: 'missing', severity: 'blocking', charts: 2, findings: 2 },
    { group: 'metadata', severity: 'blocking', charts: 3, findings: 4 },
    { group: 'metadata', severity: 'quality', charts: 9, findings: 14 }
  ],
  byCode: [
    {
      code: 'invalidIni',
      group: 'metadata',
      severity: 'blocking',
      charts: 2,
      findings: 2,
      fixable: 1
    },
    { code: 'noAudio', group: 'missing', severity: 'blocking', charts: 2, findings: 2, fixable: 0 },
    {
      code: 'multipleIniFiles',
      group: 'metadata',
      severity: 'blocking',
      charts: 2,
      findings: 2,
      fixable: 2
    },
    {
      code: 'extraValue',
      group: 'metadata',
      severity: 'quality',
      charts: 4,
      findings: 5,
      fixable: 5
    },
    {
      code: 'missingValue',
      group: 'metadata',
      severity: 'quality',
      charts: 6,
      findings: 9,
      fixable: 0
    },
    {
      code: 'badVideo',
      group: 'portability',
      severity: 'portability',
      charts: 1,
      findings: 1,
      fixable: 1
    }
  ]
}

describe('the index of one severity', () => {
  it('lists its groups in the order the labels define, with only its own codes', () => {
    const blocks = groupBlocks(breakdown, 'blocking', 'linux')
    expect(blocks.map((block) => block.id)).toEqual(['missing', 'metadata'])
    expect(blocks[1].codes.map((line) => line.code)).toEqual(['invalidIni', 'multipleIniFiles'])
    expect(blocks[0].codes[0].label).toBe('No audio')
  })

  it("takes a group's chart count from main, which is not the sum of its codes", () => {
    // Two codes on two charts each, three charts between them: only main can know that.
    const [, metadata] = groupBlocks(breakdown, 'blocking', 'linux')
    expect(metadata.charts).toBe(3)
    expect(metadata.findings).toBe(4)
  })

  it('still draws a group main did not count, from its codes', () => {
    const blocks = groupBlocks({ ...breakdown, byGroup: [] }, 'blocking', 'linux')
    expect(blocks[1].charts).toBe(2)
    expect(blocks[1].findings).toBe(4)
  })

  it('is empty for a severity with no findings', () => {
    expect(groupBlocks({ byGroup: [], byCode: [] }, 'quality', 'linux')).toEqual([])
  })
})

describe('the repairs', () => {
  it('names every action by the title its own fix carries', () => {
    for (const action of Object.keys(CODES_OF_ACTION) as FixActionCode[]) {
      expect(actionTitle(action)).not.toBe(action)
      expect(actionTitle(action).length).toBeGreaterThan(10)
    }
  })

  it('maps each code to the action that really repairs a row of it', () => {
    const rows = [
      { kind: 'folder', code: 'badVideo', description: '"video.mp4" will not work on Linux.' },
      {
        kind: 'metadata',
        code: 'extraValue',
        description: 'Metadata contains "diff_bass", but bass is not charted.'
      },
      { kind: 'folder', code: 'albumArtSize', description: 'Album art is 300x300.' },
      { kind: 'folder', code: 'invalidIni', description: '"desktop.ini" is not named "song.ini".' },
      {
        kind: 'folder',
        code: 'multipleIniFiles',
        description: 'This chart has multiple .ini files.'
      }
    ]
    for (const row of rows) {
      const fix = fixForRow(row)
      expect(fix, row.code).not.toBeNull()
      expect(actionOfCode(row.code)).toBe(fix!.actionCode)
      expect(CODES_OF_ACTION[fix!.actionCode]).toContain(row.code)
    }
    expect(actionOfCode('noAudio')).toBeNull()
  })

  it('groups the repairable findings by action, counting only what can be repaired', () => {
    const groups = repairGroups(breakdown)
    expect(groups.map((group) => group.action)).toEqual(['extraValue', 'invalidIni', 'badVideo'])
    const ini = groups.find((group) => group.action === 'invalidIni')!
    expect(ini.codes).toEqual(['invalidIni', 'multipleIniFiles'])
    // One of the two invalidIni findings names no file Encore will delete.
    expect(ini.findings).toBe(3)
    expect(groups.find((group) => group.action === 'extraValue')!.findings).toBe(5)
  })

  it('puts a conversion last and marks it, and only when nothing in it is broken here', () => {
    const groups = repairGroups(breakdown)
    expect(groups.at(-1)).toMatchObject({ action: 'badVideo', conversion: true })
    expect(groups.filter((group) => group.conversion)).toHaveLength(1)

    const onLinux = repairGroups({
      byGroup: [],
      byCode: [
        {
          code: 'badVideo',
          group: 'other',
          severity: 'blocking',
          charts: 1,
          findings: 1,
          fixable: 1
        }
      ]
    })
    expect(onLinux[0].conversion).toBe(false)
  })

  it('offers nothing for codes with nothing repairable', () => {
    expect(
      repairGroups({
        byGroup: [],
        byCode: [
          {
            code: 'invalidIni',
            group: 'metadata',
            severity: 'blocking',
            charts: 2,
            findings: 2,
            fixable: 0
          }
        ]
      })
    ).toEqual([])
  })
})

const row = (chartPath: string, code: string, description = ''): HealthRow => ({
  chartPath,
  kind: 'chart',
  code,
  description,
  severity: 'quality',
  group: 'chart',
  fixable: null,
  chart: null
})

describe('folding rows into charts', () => {
  it('draws a chart once per code, keeping every finding under it', () => {
    const entries = chartEntries([
      row('/a', 'badSustainGap', 'one'),
      row('/a', 'badSustainGap', 'one'),
      row('/a', 'badSustainGap', 'two'),
      row('/b', 'badSustainGap'),
      row('/b', 'noSections')
    ])
    expect(entries.map((entry) => [entry.chartPath, entry.code, entry.rows.length])).toEqual([
      ['/a', 'badSustainGap', 3],
      ['/b', 'badSustainGap', 1],
      ['/b', 'noSections', 1]
    ])
  })

  it('folds only neighbours, so a page boundary cannot merge two different charts', () => {
    const entries = chartEntries([row('/a', 'x'), row('/b', 'x'), row('/a', 'x')])
    expect(entries).toHaveLength(3)
  })

  it('matches a finding on the four fields main looks it up by', () => {
    const a = { chartPath: '/a', kind: 'chart', code: 'x', description: 'd' }
    expect(sameFinding(a, { ...a })).toBe(true)
    expect(sameFinding(a, { ...a, description: 'e' })).toBe(false)
    expect(sameFinding(a, { ...a, chartPath: '/b' })).toBe(false)
    expect(sameFinding(a, { ...a, kind: 'folder' })).toBe(false)
    expect(sameFinding(a, { ...a, code: 'y' })).toBe(false)
  })
})

const status = (fields: Partial<UpdateLibraryStatus> = {}): UpdateLibraryStatus => ({
  lastRunAt: 1_000,
  lastOutcome: 'complete',
  lastCompleteAt: 1_000,
  checkable: 100,
  checked: 100,
  outdated: 0,
  due: 0,
  running: null,
  nextAutoAt: null,
  ...fields
})

describe('how the last update check ended', () => {
  it('says nothing about a run that finished, or one still going', () => {
    expect(updateOutcomeLine(status())).toBeNull()
    expect(
      updateOutcomeLine(
        status({
          lastOutcome: 'failed',
          running: {
            phase: 'sweep',
            requests: 0,
            chartsDone: 0,
            chartsTotal: 5,
            waitingUntil: null
          }
        })
      )
    ).toBeNull()
  })

  it('says a check has never run, and that one will', () => {
    expect(updateOutcomeLine(status({ lastRunAt: null, lastOutcome: null }))).toBe(
      'Not checked yet. A check runs by itself once a day.'
    )
  })

  it.each([
    [
      'budget',
      'Stopped at the daily request budget. 40 charts still to ask. It carries on tomorrow.'
    ],
    ['canceled', 'Stopped. 40 charts still to ask.'],
    ['rate-limited', 'Chorus is limiting requests. 40 charts still to ask.'],
    ['failed', 'Could not reach Chorus. 40 charts still to ask.']
  ] as const)('names a run that ended %s, and what is left', (lastOutcome, said) => {
    expect(updateOutcomeLine(status({ lastOutcome, due: 40 }))).toBe(said)
  })

  it('describes a run by its phase, and a wait by when it ends', () => {
    const running = {
      phase: 'sweep',
      requests: 3,
      chartsDone: 30,
      chartsTotal: 1200,
      waitingUntil: null
    } as const
    expect(updateRunLine(status())).toBeNull()
    expect(updateRunLine(status({ running }))).toBe(
      `Asking Chorus about 30 of ${(1200).toLocaleString()}`
    )
    expect(updateRunLine(status({ running: { ...running, phase: 'delta' } }))).toBe(
      'Reading what changed on Chorus'
    )
    expect(
      updateRunLine(status({ running: { ...running, waitingUntil: 1_800_000_000_000 } }))
    ).toMatch(/^Waiting for the rate limit until \S+/)
  })
})

const offer = (fields: Partial<UpdateOffer>): UpdateOffer =>
  ({
    remote: {},
    download: {},
    destination: '/library/New.sng',
    destinationTaken: false,
    destinationIsThisChart: false,
    ...fields
  }) as UpdateOffer

describe('where an update would go', () => {
  it('is free only when there is a destination and nothing is at it', () => {
    expect(offerRoom(offer({}))).toBe('free')
    expect(offerRoom(offer({ destinationTaken: true }))).toBe('taken-other')
    expect(offerRoom(offer({ destinationTaken: true, destinationIsThisChart: true }))).toBe(
      'taken-self'
    )
    expect(offerRoom(offer({ destination: null }))).toBe('nowhere')
    // No destination wins over whatever else the offer claims about it.
    expect(offerRoom(offer({ destination: null, destinationTaken: true }))).toBe('nowhere')
    // "This chart" without "taken" is not a reason to refuse: nothing is in the way.
    expect(offerRoom(offer({ destinationIsThisChart: true }))).toBe('free')
  })

  it('promises the old copy stays only where that is what happens', () => {
    expect(offerLine(offer({}))).toBe(
      'Saves to /library/New.sng. The copy you have stays where it is.'
    )
    for (const taken of [
      offer({ destinationTaken: true }),
      offer({ destinationTaken: true, destinationIsThisChart: true }),
      offer({ destination: null })
    ]) {
      expect(offerLine(taken)).not.toMatch(/Saves to|stays where it is/)
    }
    expect(offerLine(offer({ destinationTaken: true, destinationIsThisChart: true }))).toMatch(
      /^The copy you have is at \/library\/New\.sng, and a download never writes over a chart\./
    )
    expect(offerLine(offer({ destinationTaken: true }))).toMatch(/^Another chart is at /)
  })

  it('never says a download replaces, overwrites or removes anything', () => {
    for (const each of [
      offer({}),
      offer({ destinationTaken: true }),
      offer({ destinationTaken: true, destinationIsThisChart: true }),
      offer({ destination: null })
    ]) {
      expect(offerLine(each)).not.toMatch(/replac|will be removed|deleted/i)
    }
  })
})
