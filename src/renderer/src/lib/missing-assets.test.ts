import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ASSET_KINDS, countMissingAssets } from './missing-assets'

const assetStudio = readFileSync(
  fileURLToPath(new URL('./components/Assets.svelte', import.meta.url)),
  'utf8'
)

/** This project runs under node, where there is no window for the bridge to read. */
const stubBridge = (bridge: Record<string, unknown>): void => {
  vi.stubGlobal('window', { encore: bridge })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

/** Answers `catalog:count` from a table keyed by the kinds asked for, and records each filter. */
function stubCounts(answers: Record<string, unknown>): Record<string, unknown>[] {
  const asked: Record<string, unknown>[] = []
  stubBridge({
    catalogCount: (filter: { missing?: string[] }) => {
      asked.push(filter)
      return Promise.resolve(answers[filter.missing?.join('+') ?? 'all'])
    }
  })
  return asked
}

const ANY = 'albumArt+video+background+lyrics'

describe('the missing asset counts', () => {
  it('counts the kinds Asset Studio manages, and no others', () => {
    // Read out of the view itself: a fifth kind added there has to be counted here, or the
    // figure on Health stops being the length of the list Asset Studio opens on.
    const union = /type MissingKind =([^\n]+)/.exec(assetStudio)
    expect(union).not.toBeNull()
    const kinds = [...union![1].matchAll(/'([A-Za-z]+)'/g)].map((match) => match[1])
    expect(kinds.length).toBeGreaterThan(0)
    expect([...ASSET_KINDS.map((asset) => asset.kind)].sort()).toEqual([...kinds].sort())
  })

  it("asks the question Asset Studio's default scope asks", () => {
    // The view's filter for "needs something", which is the one these counts must agree with.
    expect(assetStudio).toContain("missing: [...ALL_KINDS], missingMode: 'any'")
  })

  it('asks for a count per kind and one for any of them, and for no rows', async () => {
    const asked = stubCounts({
      all: 1204,
      [ANY]: 273,
      albumArt: 4,
      video: 251,
      background: 240,
      lyrics: 120
    })

    expect(await countMissingAssets()).toEqual({
      total: 1204,
      any: 273,
      byKind: { albumArt: 4, video: 251, background: 240, lyrics: 120 }
    })
    expect(asked).toHaveLength(6)
    expect(asked).toContainEqual({
      search: '',
      offset: 0,
      limit: 1,
      missing: ['albumArt', 'video', 'background', 'lyrics'],
      missingMode: 'any'
    })
    for (const filter of asked) expect(filter.limit).toBe(1)
  })

  it.each([undefined, null, '4', -1, 1.5, Number.NaN])(
    'rejects when a count is %s, and returns no figure made of it',
    async (bad) => {
      stubCounts({ all: 10, [ANY]: 3, albumArt: 1, video: bad, background: 1, lyrics: 1 })
      await expect(countMissingAssets()).rejects.toThrow('Missing assets: invalid answer')
    }
  )

  it('rejects when the bridge does', async () => {
    stubBridge({ catalogCount: () => Promise.reject(new Error('catalog closed')) })
    await expect(countMissingAssets()).rejects.toThrow('catalog closed')
  })
})
