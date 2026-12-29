import { readFileSync } from 'node:fs'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { THEMES, WINDOW_GROUND, type Theme } from '../../../shared/settings-defaults'
import { FIXED_DARK } from './highway'

/**
 * What these can and cannot check.
 *
 * The type scale is a claim about how the app LOOKS, and nothing in this suite can see that:
 * the renderer tests run in jsdom, which applies no stylesheet and computes no layout, so
 * `getComputedStyle(el).fontSize` here answers with jsdom's defaults rather than the app's.
 * Every statement about legibility, row height and reflow in this change rests on measurements
 * taken against the running Electron app with `getBoundingClientRect`, not on these tests.
 *
 * What IS pinnable is the discipline that makes the scale a system rather than a suggestion:
 * that the tokens exist, that they are documented, and that no component has gone back to
 * hardcoding a size. That is what these assert. They are cheap and they catch the realistic
 * regression: a new component landing with `font-size: 11px` because that is what the file
 * next to it used to say.
 */

const TOKENS_PATH = join(__dirname, 'tokens.css')
const tokens = readFileSync(TOKENS_PATH, 'utf8')

const COMPONENTS_DIR = join(__dirname, 'components')
/** Every stylesheet-bearing renderer source: the components plus the app shell. */
const sourceFiles = [
  ...readdirSync(COMPONENTS_DIR)
    .filter((f) => f.endsWith('.svelte'))
    .map((f) => join(COMPONENTS_DIR, f)),
  join(__dirname, '..', 'App.svelte')
]

/** The scale, smallest to largest. Order matters: the test below pins it as ascending. */
const SIZE_STEPS = [
  '--fs-caption',
  '--fs-secondary',
  '--fs-body',
  '--fs-emphasis',
  '--fs-heading',
  '--fs-display',
  '--fs-hero'
] as const

const LEADING_STEPS = ['--lh-flat', '--lh-tight', '--lh-snug', '--lh-prose', '--lh-display']
const TRACKING_STEPS = ['--ls-caps', '--ls-tight', '--ls-tighter']

/** `--fs-body: 14px;` -> 14. Throws rather than returning NaN, so a rename fails loudly. */
function pxValue(name: string): number {
  const m = new RegExp(`${name}:\\s*(\\d+(?:\\.\\d+)?)px\\s*;`).exec(tokens)
  if (!m) throw new Error(`no \`${name}\` px token in tokens.css`)
  return Number(m[1])
}

describe('type scale tokens', () => {
  it('defines every step of the scale', () => {
    for (const step of [...SIZE_STEPS, ...LEADING_STEPS, ...TRACKING_STEPS]) {
      expect(tokens, `missing ${step}`).toMatch(new RegExp(`${step}:\\s*[^;]+;`))
    }
  })

  it('is strictly ascending, so the step names order the same way the sizes do', () => {
    const sizes = SIZE_STEPS.map(pxValue)
    expect(sizes).toEqual([...sizes].sort((a, b) => a - b))
    expect(new Set(sizes).size, 'two steps share a size').toBe(sizes.length)
  })

  /**
   * The floor is the whole point of the change: 74 declarations sat at 10px, which is a caption
   * size, and they were carrying song metadata, the status bar and the sidebar. 12px is the
   * smallest text the app is allowed to set.
   */
  it('puts the floor at 12px and the body at 14px', () => {
    expect(pxValue('--fs-caption')).toBe(12)
    expect(pxValue('--fs-body')).toBe(14)
  })

  it('sets `body` from the scale rather than a literal', () => {
    // Two rules in this file have a selector line of exactly `body`: the `html,\nbody` pair
    // that sets height, and the real one. Picked by content rather than by position, so
    // reordering the file does not silently point this at the wrong rule.
    const body = [...tokens.matchAll(/^body\s*\{([^}]*)\}/gm)]
      .map((m) => m[1])
      .find((rule) => rule.includes('font-family'))
    if (body === undefined) throw new Error('no `body {…}` rule setting font-family in tokens.css')
    expect(body).toMatch(/font-size:\s*var\(--fs-body\)\s*;/)
    expect(body).toMatch(/line-height:\s*var\(--lh-[a-z]+\)\s*;/)
  })

  /**
   * A token nobody can tell apart from its neighbour gets picked by coin flip. tokens.css
   * carries its reasoning in comments for colour already; this keeps type to the same bar by
   * requiring each size step to be commented where it is declared.
   */
  it('says what each size step is for, on the line that declares it', () => {
    for (const step of SIZE_STEPS) {
      // Horizontal whitespace only, and no `s` flag: the comment has to be on the declaration's
      // own line. Allowing `\s*` here lets the match run past the newline and find the next
      // SECTION comment instead, which passes for every token whatever it says. Verified by
      // deleting a step's comment and watching the looser version stay green.
      const documented = new RegExp(`${step}:[^;\\n]+;[^\\S\\n]*/\\*[^\\n]*\\*/`)
      expect(
        tokens,
        `\`${step}\` is declared without a comment on its line saying what it is for`
      ).toMatch(documented)
    }
  })
})

describe('components use the scale', () => {
  /**
   * The regression this exists for: someone adds a component, copies a rule out of the file
   * beside it, and `font-size: 11px` is back, followed by 11.5px when it looks a shade large.
   * That is exactly how the 216 declarations this replaced accumulated.
   */
  it('never hardcodes a font-size', () => {
    const offenders: string[] = []
    for (const file of sourceFiles) {
      for (const [i, line] of readFileSync(file, 'utf8').split('\n').entries()) {
        if (/font-size:\s*[\d.]+(px|rem|em|pt)/.test(line)) {
          offenders.push(`${file.split('/').pop()}:${i + 1}${line.trim()}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  /**
   * Leading was the other half of why the small text read badly: before this change every
   * element in the app computed `line-height: normal`, and the handful of explicit ones were
   * ad-hoc decimals (1.4, 1.45, 1.5, 1.55, 1.6, 1.7) with nothing distinguishing them.
   */
  it('never hardcodes a line-height', () => {
    const offenders: string[] = []
    for (const file of sourceFiles) {
      for (const [i, line] of readFileSync(file, 'utf8').split('\n').entries()) {
        if (/line-height:\s*[\d.]+\s*;/.test(line)) {
          offenders.push(`${file.split('/').pop()}:${i + 1}${line.trim()}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  /**
   * Tracking has two deliberate survivors, and they are allowed BY NAME rather than by a
   * blanket exemption: the Sidebar wordmark at 0.14em and Home's lone mono status word at
   * 0.1em. Both carry a comment where they are declared. Anything else reaching for a raw
   * `em` value should be using --ls-caps.
   */
  it('keeps raw letter-spacing to the two documented exceptions', () => {
    const found: string[] = []
    for (const file of sourceFiles) {
      const name = file.split('/').pop()
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        const m = /letter-spacing:\s*(-?[\d.]+em)\s*;/.exec(line)
        if (m) found.push(`${name} ${m[1]}`)
      }
    }
    expect(found.sort()).toEqual(['Home.svelte 0.1em', 'Sidebar.svelte 0.14em'])
  })

  /**
   * Archivo ships 400/500/600/700 here and JetBrains Mono 400/500. See the @fontsource imports
   * in main.ts. A weight outside that set is not a bolder rendering, it is the nearest loaded
   * face: `font-weight: 800` was live on Home's hero and measured pixel-identical to 700.
   */
  it('only asks for weights the bundled faces actually ship', () => {
    const loaded = new Set(['400', '500', '600', '700', 'inherit', 'normal', 'bold'])
    const offenders: string[] = []
    for (const file of sourceFiles) {
      for (const [i, line] of readFileSync(file, 'utf8').split('\n').entries()) {
        const m = /font-weight:\s*([a-z0-9]+)\s*;/.exec(line)
        if (m && !loaded.has(m[1])) offenders.push(`${file.split('/').pop()}:${i + 1} ${m[1]}`)
      }
    }
    expect(offenders).toEqual([])
  })
})

/**
 * The colour scale, and the one rule that keeps it a single system.
 *
 * jsdom applies no stylesheet, so nothing here can see a colour on screen. What it can see is the
 * text of tokens.css, and the two regressions worth pinning are both textual: a step of the scale
 * going missing, and one of the names the components still read drifting away from the step it is
 * supposed to be. The second is the reason this redesign extends the old names rather than
 * renaming them: an alias written as `var(--ground-3)` cannot hold a value of its own, and one
 * written as `#161326` can, and will, the first time someone edits one end of the pair.
 */
const GROUND_STEPS = [
  '--ground-0',
  '--ground-1',
  '--ground-2',
  '--ground-3',
  '--ground-4',
  '--ground-5'
]
const COLOUR_TOKENS = [
  ...GROUND_STEPS,
  '--border-1',
  '--border-2',
  '--text-1',
  '--text-2',
  '--text-3',
  '--accent',
  '--accent-hi',
  '--accent-tint',
  '--accent-dim',
  '--inst-guitar',
  '--inst-bass',
  '--inst-drums',
  '--inst-keys',
  '--inst-vocals',
  // Rhythm is a part and had no hue. It is here rather than the four GHL keys because those are
  // not parts: see instrumentColorVar in matrix.ts, which is where that mapping is pinned.
  '--inst-rhythm',
  '--success',
  '--warning',
  '--danger'
]
/** The names that predate the scale. Each one has to resolve THROUGH the scale, not beside it. */
const ALIASES = [
  '--bg',
  '--surface-1',
  '--surface-2',
  '--hairline',
  '--accent-text',
  '--focus-ring'
]
const ELEVATION_STEPS = ['--elev-1', '--elev-2', '--elev-3', '--elev-4']
const RADIUS_STEPS = ['--radius-sm', '--radius', '--radius-lg']

describe('colour and elevation tokens', () => {
  it('defines every step of every scale', () => {
    for (const token of [...COLOUR_TOKENS, ...ELEVATION_STEPS, ...RADIUS_STEPS]) {
      expect(tokens, `missing ${token}`).toMatch(new RegExp(`${token}:\\s*[^;]+;`))
    }
  })

  it('declares each colour step as a literal, so the scale has exactly one source', () => {
    for (const token of COLOUR_TOKENS) {
      expect(tokens, `${token} is not a hex literal`).toMatch(
        new RegExp(`${token}:\\s*#[0-9a-f]{6}\\s*;`)
      )
    }
  })

  it('keeps the legacy names as aliases into the scale rather than as second values', () => {
    for (const token of ALIASES) {
      const m = new RegExp(`\\n\\s*${token}:\\s*([^;]+);`).exec(tokens)
      if (m === null) throw new Error(`no \`${token}\` in tokens.css`)
      expect(m[1].trim(), `${token} holds a value of its own instead of aliasing a step`).toMatch(
        /^var\(--[a-z0-9-]+\)$/
      )
    }
  })

  /**
   * The regression this exists for was live when it was written: Detail.svelte read
   * `var(--border-1)` and `var(--danger)`, and tokens.css defined neither. One of them had a
   * fallback and quietly rendered the wrong colour; the other had none, so `border: 1px solid
   * var(--border-1)` was invalid at computed-value time and the border was simply never painted.
   * Both looked like working CSS in the file and in review.
   *
   * Three component properties are not from this file and are named here rather than waved
   * through by a looser pattern. PlayerBar sets `--p` per element with Svelte's `style:--p`, as
   * the scrub position the progress fill scales by. DiffPips sets `--pip` the same way, to
   * whichever instrument colour `instrumentColorVar` names for the part it is drawing: the
   * colours are steps in this file, and `--pip` is the one-element handle that points at one of
   * them. Highway sets `--hw-strike-blur`, the blur of the strike line's shadow, which is a
   * length in the lane's own units and so a number its geometry works out rather than a value
   * anyone chose. All three are data on one element rather than tokens, which is why they are
   * exceptions and not steps in tokens.css. Anything else a component reads has to come from here.
   */
  it('defines every custom property the components read', () => {
    const perElement = new Set(['--p', '--pip', '--hw-strike-blur'])
    const declared = new Set([...tokens.matchAll(/(--[a-z0-9-]+):/g)].map((m) => m[1]))
    const missing = new Set<string>()
    for (const file of sourceFiles) {
      const source = readFileSync(file, 'utf8')
      for (const m of source.matchAll(/var\(\s*(--[a-z0-9-]+)/g)) {
        if (!declared.has(m[1]) && !perElement.has(m[1]))
          missing.add(`${file.split('/').pop()} ${m[1]}`)
      }
    }
    expect([...missing]).toEqual([])
  })

  /**
   * Depth comes from the scale, not from a number somebody liked.
   *
   * The six literals this replaced were `0 12px 32px rgba(0,0,0,.5)` once and
   * `0 18px 50px rgba(0,0,0,.5)` five times, which is not two decisions; it is one decision
   * copied five times and a second one made in isolation. The realistic regression is the next
   * floating thing landing with a sixth copy pasted from the file next to it, so what is pinned
   * is that no component spells a shadow out at all.
   */
  it('leaves no component spelling out a box-shadow of its own', () => {
    const literals: string[] = []
    for (const file of sourceFiles) {
      for (const m of readFileSync(file, 'utf8').matchAll(/box-shadow:\s*([^;]+);/g)) {
        if (!/^var\(--elev-[1-4]\)$/.test(m[1].trim()))
          literals.push(`${file.split('/').pop()} ${m[1].trim()}`)
      }
    }
    expect(literals).toEqual([])
  })
})

/**
 * The three themes.
 *
 * Still nothing here can see a colour. What it can do is arithmetic on the text of tokens.css,
 * and for a theme that is most of what there is to get wrong: whether text is legible on a
 * ground is a ratio between two hex values, and both are in the file. So where the type scale's
 * tests pin a discipline, these pin numbers, and they recompute every figure the file prints in
 * its own comments so that a table cannot go on saying 4.77 over a value that has moved.
 *
 * What they cannot say is that a theme looks right, that a surface nobody listed is drawn in
 * the palette at all, or that two colours which are far apart by formula are told apart by a
 * person. Those rest on screenshots of the running app, in every theme, which is where the
 * Rail's highway badge was found drawing dark text on a black screen.
 */

/** tokens.css with its comments taken out, so a declaration quoted in prose is not parsed as one. */
const css = tokens.replace(/\/\*[\s\S]*?\*\//g, '')

function declarations(body: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of body.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim()
  return out
}

/** The block both `:root` and `.fixed-dark` share: Violet, and every colour step there is. */
const baseBlock = (() => {
  const m = /:root,\s*\.fixed-dark\s*\{([^}]*)\}/.exec(css)
  if (m === null) throw new Error('no `:root, .fixed-dark {…}` block in tokens.css')
  return declarations(m[1])
})()

/** `:root[data-theme='x'] {…}` for each x, as the overrides it declares. */
const themeBlocks: Record<string, Record<string, string>> = Object.fromEntries(
  [...css.matchAll(/:root\[data-theme='([a-z]+)'\]\s*\{([^}]*)\}/g)].map((m) => [
    m[1],
    declarations(m[2])
  ])
)

/** What a root in `theme` computes: Violet's block with that theme's overrides on top. */
const paletteOf = (theme: Theme): Record<string, string> => ({
  ...baseBlock,
  ...(themeBlocks[theme] ?? {})
})

/** WCAG 2.1 relative luminance of `#rrggbb`. */
function luminance(hex: string): number {
  if (!/^#[0-9a-f]{6}$/.test(hex)) throw new Error(`${hex} is not a six digit hex colour`)
  const n = Number.parseInt(hex.slice(1), 16)
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG 2.1 contrast ratio between two hex colours, which is symmetric. */
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** CIELAB under D65, for the one question WCAG does not ask: are two colours told apart. */
function lab(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16)
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116)
  const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047)
  const y = f(0.2126 * r + 0.7152 * g + 0.0722 * b)
  const z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883)
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
}

/** CIEDE2000. Checked against the published pair below before anything is asked of it. */
function deltaE(
  a: string | [number, number, number],
  b: string | [number, number, number]
): number {
  const [L1, a1, b1] = typeof a === 'string' ? lab(a) : a
  const [L2, a2, b2] = typeof b === 'string' ? lab(b) : b
  const rad = Math.PI / 180
  const cBar = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2
  const g = 0.5 * (1 - Math.sqrt(cBar ** 7 / (cBar ** 7 + 25 ** 7)))
  const a1p = (1 + g) * a1
  const a2p = (1 + g) * a2
  const c1 = Math.hypot(a1p, b1)
  const c2 = Math.hypot(a2p, b2)
  const hue = (y: number, x: number): number => {
    const d = Math.atan2(y, x) / rad
    return d < 0 ? d + 360 : d
  }
  const h1 = hue(b1, a1p)
  const h2 = hue(b2, a2p)
  let dh = h2 - h1
  if (c1 * c2 === 0) dh = 0
  else if (dh > 180) dh -= 360
  else if (dh < -180) dh += 360
  const dH = 2 * Math.sqrt(c1 * c2) * Math.sin((dh / 2) * rad)
  let hBar = h1 + h2
  if (c1 * c2 !== 0) {
    if (Math.abs(h1 - h2) > 180) hBar = hBar < 360 ? hBar + 360 : hBar - 360
    hBar /= 2
  }
  const lBar = (L1 + L2) / 2
  const cBarP = (c1 + c2) / 2
  const t =
    1 -
    0.17 * Math.cos((hBar - 30) * rad) +
    0.24 * Math.cos(2 * hBar * rad) +
    0.32 * Math.cos((3 * hBar + 6) * rad) -
    0.2 * Math.cos((4 * hBar - 63) * rad)
  const sl = 1 + (0.015 * (lBar - 50) ** 2) / Math.sqrt(20 + (lBar - 50) ** 2)
  const sc = 1 + 0.045 * cBarP
  const sh = 1 + 0.015 * cBarP * t
  const rc = 2 * Math.sqrt(cBarP ** 7 / (cBarP ** 7 + 25 ** 7))
  const rt = -Math.sin(60 * Math.exp(-(((hBar - 275) / 25) ** 2)) * rad) * rc
  const [dl, dc, dhh] = [(L2 - L1) / sl, (c2 - c1) / sc, dH / sh]
  return Math.sqrt(dl ** 2 + dc ** 2 + dhh ** 2 + rt * dc * dhh)
}

/** The steps a theme may override, and the only ones: everything else is the same in all three. */
const THEMED_WASHES = ['--border-hover', '--row-rule', '--row-tint', '--scrim']
/** Declared once, in the shared block, and never by a theme. */
const UNTHEMED = ['--on-accent', '--shade', '--accent-grad']
const INSTRUMENTS = [
  '--inst-guitar',
  '--inst-bass',
  '--inst-drums',
  '--inst-keys',
  '--inst-vocals',
  '--inst-rhythm'
]
const SEMANTIC = ['--success', '--warning', '--danger']
const ALL_THEMES: readonly Theme[] = THEMES

describe('themes: the blocks', () => {
  /**
   * The Settings view offers whatever `THEMES` lists and the applier writes the name on the root.
   * A name with no block behind it is a button that draws Violet and says something else.
   *
   * Mutation: renaming the Light block's selector to `data-theme='lite'` fails this.
   */
  it('has a block for every theme the settings offer, and no other', () => {
    expect(Object.keys(themeBlocks).sort()).toEqual(THEMES.filter((t) => t !== 'violet').sort())
  })

  it('declares Violet on the root and on .fixed-dark in one block, not two', () => {
    // One block and two selectors. A second copy of the palette for the class is a second
    // palette the first time somebody edits one of them.
    expect(css.match(/\.fixed-dark\s*\{/g)).toHaveLength(2)
    expect(css).toMatch(/:root,\s*\.fixed-dark\s*\{/)
    expect(css).toMatch(/\.fixed-dark\s*\{\s*color:\s*var\(--text-1\);\s*\}/)
    for (const token of COLOUR_TOKENS) expect(baseBlock[token], token).toMatch(/^#[0-9a-f]{6}$/)
  })

  /**
   * Violet is the palette the app has always had and 0.5 does not repaint it. Pinned value by
   * value, because the realistic accident is tuning a step for Light in the wrong block.
   *
   * Mutation: changing --text-3 in the first block to #6e6789 fails this, and separately fails
   * the contrast floor below, which is the fourth time that value would have been tried.
   */
  it('leaves Violet exactly as it was', () => {
    expect(Object.fromEntries(COLOUR_TOKENS.map((t) => [t, baseBlock[t]]))).toEqual({
      '--ground-0': '#070610',
      '--ground-1': '#0a0914',
      '--ground-2': '#0f0d1b',
      '--ground-3': '#161326',
      '--ground-4': '#1e1930',
      '--ground-5': '#2a2340',
      '--border-1': '#221c36',
      '--border-2': '#322a4c',
      '--text-1': '#f4f1fb',
      '--text-2': '#a9a1c2',
      '--text-3': '#948dab',
      '--accent': '#8b5cf6',
      '--accent-hi': '#a78bfa',
      '--accent-tint': '#cdbefe',
      '--accent-dim': '#1d1440',
      '--inst-guitar': '#ff5a5a',
      '--inst-bass': '#4b8dff',
      '--inst-drums': '#ffc53d',
      '--inst-keys': '#c76bff',
      '--inst-vocals': '#2dd4bf',
      '--inst-rhythm': '#6ed651',
      '--success': '#34d399',
      '--warning': '#fbbf24',
      '--danger': '#f87171'
    })
    // The four washes are the literals the components used to spell out, at the same strengths.
    expect(baseBlock['--border-hover']).toBe('rgba(255, 255, 255, 0.2)')
    expect(baseBlock['--row-rule']).toBe('rgba(255, 255, 255, 0.035)')
    expect(baseBlock['--row-tint']).toBe('rgba(255, 255, 255, 0.015)')
    expect(baseBlock['--scrim']).toBe('rgba(0, 0, 0, 0.55)')
    expect(baseBlock['--on-accent']).toBe('#ffffff')
    expect(baseBlock['--shade']).toBe('#000000')
  })

  /**
   * A theme overrides steps and never names. The aliases resolve through the scale on the root
   * that declares them, so a theme that restated `--bg` would be holding a second value for it;
   * and the three unthemed steps are the same in every theme by definition.
   *
   * Mutation: adding `--bg: #ffffff;` to the Light block fails this.
   */
  it('lets a theme override colour steps, washes and shadows, and nothing else', () => {
    const allowed = new Set([...COLOUR_TOKENS, ...THEMED_WASHES, ...ELEVATION_STEPS])
    for (const [theme, block] of Object.entries(themeBlocks)) {
      const strays = Object.keys(block).filter((token) => !allowed.has(token))
      expect(strays, `${theme} declares something a theme may not`).toEqual([])
      for (const token of [...ALIASES, ...UNTHEMED])
        expect(block[token], `${theme} restates ${token}`).toBeUndefined()
      for (const token of COLOUR_TOKENS)
        if (token in block) expect(block[token], `${theme} ${token}`).toMatch(/^#[0-9a-f]{6}$/)
    }
  })

  /**
   * Light has to turn over everything that assumed a dark ground, and the step that gets missed
   * is the one added later. Every colour in the shared block that is not one of the three
   * unthemed steps must have a Light value, so a new step with only a dark one fails here
   * instead of drawing white on white in a view nobody opened in Light.
   *
   * Mutation: deleting `--row-rule` from the Light block fails this.
   */
  it('gives Light a value for every step that is a colour', () => {
    const colours = Object.entries(baseBlock)
      .filter(
        ([token, value]) => /#[0-9a-f]{3,8}\b|rgba?\(/.test(value) && !UNTHEMED.includes(token)
      )
      .map(([token]) => token)
    // Guards the filter itself: it has to be finding the steps, the washes and the shadows.
    expect(colours).toEqual(
      expect.arrayContaining([...COLOUR_TOKENS, ...THEMED_WASHES, ...ELEVATION_STEPS])
    )
    expect(colours.filter((token) => !(token in themeBlocks.light))).toEqual([])
  })

  /**
   * Midnight is Violet with the cast taken out of the neutrals and is otherwise Violet: the
   * accent, the instruments and the semantic three are inherited so they cannot drift.
   */
  it('lets Midnight restate the neutrals and inherit every colour that carries meaning', () => {
    expect(Object.keys(themeBlocks.midnight).sort()).toEqual(
      [...GROUND_STEPS, '--border-1', '--border-2', '--text-1', '--text-2', '--text-3'].sort()
    )
    // Neutral means neutral: no channel more than a few counts from the others.
    for (const [token, hex] of Object.entries(themeBlocks.midnight)) {
      const n = Number.parseInt(hex.slice(1), 16)
      const channels = [(n >> 16) & 255, (n >> 8) & 255, n & 255]
      expect(Math.max(...channels) - Math.min(...channels), token).toBeLessThanOrEqual(10)
    }
  })
})

describe('themes: the window behind the page', () => {
  /**
   * `WINDOW_GROUND` is what main fills a window with before the renderer has drawn, and it is a
   * copy of --ground-1 that lives outside this file because main cannot read a stylesheet. The
   * copy in main today is Violet's, written as a literal with a comment asking that it be kept
   * in step by hand. This is the step being kept.
   *
   * Mutation: moving Light's --ground-1 without moving its entry here fails this.
   */
  it.each(ALL_THEMES)("%s: is that theme's --ground-1", (theme) => {
    expect(WINDOW_GROUND[theme]).toBe(paletteOf(theme)['--ground-1'])
  })

  it('has an entry for every theme and no other', () => {
    expect(Object.keys(WINDOW_GROUND).sort()).toEqual([...THEMES].sort())
  })
})

describe('themes: the scale keeps its order', () => {
  /**
   * Every rule that says "one step up from what I am on" depends on the six grounds being in
   * order of distance from the window. On a dark ground further is lighter; on Light it is
   * darker, with step 0 going the other way as the recessed step always has.
   *
   * Mutation: giving Light's --ground-4 the value #ffffff (a white control on a tinted card,
   * the familiar arrangement) fails this.
   */
  it.each(ALL_THEMES)(
    '%s: the grounds run one way from the window, and step 0 the other',
    (theme) => {
      const p = paletteOf(theme)
      const lum = GROUND_STEPS.map((g) => luminance(p[g]))
      const away = Math.sign(lum[5] - lum[1])
      expect(away).not.toBe(0)
      for (let i = 1; i < 5; i++)
        expect(Math.sign(lum[i + 1] - lum[i]), `${GROUND_STEPS[i]} to ${GROUND_STEPS[i + 1]}`).toBe(
          away
        )
      expect(Math.sign(lum[0] - lum[1]), 'the recessed step').toBe(-away)
    }
  )

  it.each(ALL_THEMES)(
    '%s: both borders are further from the window than the window is',
    (theme) => {
      const p = paletteOf(theme)
      const away = Math.sign(luminance(p['--ground-5']) - luminance(p['--ground-1']))
      // --border-1 has to show on steps 0 to 4 and --border-2 on all six, which on an ordered
      // scale means past --ground-4 and past --ground-5 respectively.
      expect(Math.sign(luminance(p['--border-1']) - luminance(p['--ground-4']))).toBe(away)
      expect(Math.sign(luminance(p['--border-2']) - luminance(p['--ground-5']))).toBe(away)
    }
  )
})

describe('themes: contrast, computed', () => {
  it('computes the ratios WCAG publishes', () => {
    // Black on white is 21 by definition, and #767676 is the well known grey that just clears AA.
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5)
    expect(contrast('#767676', '#ffffff')).toBeGreaterThanOrEqual(4.5)
    expect(contrast('#777777', '#ffffff')).toBeLessThan(4.5)
  })

  /**
   * AA for text under 18px is 4.5:1 and this is every colour the app sets small text in, on
   * every ground it could be set on, in every theme. --text-3 is the row with the history: it
   * has been set too dark three times, and each time it looked like a palette decision.
   *
   * Mutation: #6e6789 for Violet's --text-3, the value the redesign specified, fails all six
   * of Violet's grounds here. The same value for Light's passes four and fails --ground-4 and
   * --ground-5, which is how a value comes to look fine: it is fine on the window.
   */
  it.each(ALL_THEMES)('%s: every text colour clears 4.5:1 on every ground', (theme) => {
    const p = paletteOf(theme)
    const under: string[] = []
    for (const ink of ['--text-1', '--text-2', '--text-3', '--accent-hi', '--accent-tint'])
      for (const ground of GROUND_STEPS) {
        const ratio = contrast(p[ink], p[ground])
        if (ratio < 4.5) under.push(`${ink} on ${ground} is ${ratio.toFixed(2)}`)
      }
    expect(under).toEqual([])
  })

  /**
   * The instruments and the semantic three are held to the text floor and not the 3:1 a glyph
   * gets, because each is drawn as text somewhere: the letter in a difficulty ring, a failed
   * repair's message. Yellow on white is the one everybody expects to fail.
   *
   * Mutation: Violet's #ffc53d for Light's --inst-drums fails all six grounds, at 1.58 on white.
   */
  it.each(ALL_THEMES)(
    '%s: every instrument and semantic colour clears 4.5:1 on every ground',
    (theme) => {
      const p = paletteOf(theme)
      const under: string[] = []
      for (const ink of [...INSTRUMENTS, ...SEMANTIC])
        for (const ground of GROUND_STEPS) {
          const ratio = contrast(p[ink], p[ground])
          if (ratio < 4.5) under.push(`${ink} on ${ground} is ${ratio.toFixed(2)}`)
        }
      expect(under).toEqual([])
    }
  )

  it.each(ALL_THEMES)(
    '%s: the accent clears 3:1 on every ground, as a glyph and a border',
    (theme) => {
      const p = paletteOf(theme)
      for (const ground of GROUND_STEPS)
        expect(contrast(p['--accent'], p[ground]), ground).toBeGreaterThanOrEqual(3)
    }
  )

  /**
   * The pairs that are not a colour on a ground. White on both ends of the gradient is every
   * primary button and the hero. The window ground on the accent and on its hover step is the
   * Play button's glyph. --ground-0 on --warning is the count pill in the sidebar. The last two
   * are the inks a selected row carries on --accent-dim.
   */
  it.each(ALL_THEMES)('%s: ink on a fill is legible on that fill', (theme) => {
    const p = paletteOf(theme)
    const stops = [...p['--accent-grad'].matchAll(/#[0-9a-f]{6}/g)].map((m) => m[0])
    expect(stops).toHaveLength(2)
    for (const stop of stops)
      expect(contrast(p['--on-accent'], stop), stop).toBeGreaterThanOrEqual(4.5)
    expect(contrast(p['--ground-1'], p['--accent'])).toBeGreaterThanOrEqual(3)
    expect(contrast(p['--ground-1'], p['--accent-hi'])).toBeGreaterThanOrEqual(3)
    expect(contrast(p['--ground-0'], p['--warning'])).toBeGreaterThanOrEqual(4.5)
    expect(contrast(p['--text-1'], p['--accent-dim'])).toBeGreaterThanOrEqual(4.5)
    expect(contrast(p['--accent-tint'], p['--accent-dim'])).toBeGreaterThanOrEqual(4.5)
  })

  /**
   * The one pair under its floor, written down so that it is a known number and not a surprise.
   * The Advanced count pill in Explore sets 12px text in --on-accent on --accent. That is
   * 4.23:1 on Violet and Midnight, which predates the themes, and 5.70:1 on Light, whose accent
   * is a step darker. If the first two ever clear 4.5 this fails, and the note in tokens.css
   * that calls it a defect should go with it.
   */
  it('records white on the accent as it is: under AA on the two dark themes, over it on Light', () => {
    expect(contrast('#ffffff', paletteOf('violet')['--accent'])).toBeCloseTo(4.23, 2)
    expect(contrast('#ffffff', paletteOf('midnight')['--accent'])).toBeCloseTo(4.23, 2)
    expect(contrast('#ffffff', paletteOf('light')['--accent'])).toBeCloseTo(5.7, 2)
  })
})

describe('themes: the instruments are told apart', () => {
  it('computes the colour difference the CIEDE2000 paper publishes', () => {
    // Pair 1 of Sharma, Wu and Dalal's test data, given in Lab. An implementation with the hue
    // rotation term wrong gets this pair wrong first.
    expect(deltaE([50, 2.6772, -79.7751], [50, 0, -82.7485])).toBeCloseTo(2.0425, 3)
    expect(deltaE('#ff0000', '#ff0000')).toBe(0)
  })

  /**
   * Contrast says each colour can be read. This says the six can be told from one another,
   * which is their whole job and the thing a light theme puts at risk: six colours all pushed
   * dark enough to read on white are six colours pushed towards each other.
   *
   * The floor is Violet's own nearest pair, 23.2 between vocals and rhythm, less a margin. A
   * difference of 20 is a different colour by any reading of the scale; 10 is a shade.
   *
   * Mutation: #8a5200 for Light's --inst-drums and #9c3d00 for its --inst-guitar, an oranger
   * drums beside a browner guitar. Both clear 4.8:1 on every ground, so the contrast tests above
   * pass, and they are 11.3 apart, so this fails.
   */
  it.each(ALL_THEMES)('%s: no two instrument colours are closer than 20', (theme) => {
    const p = paletteOf(theme)
    const close: string[] = []
    for (let i = 0; i < INSTRUMENTS.length; i++)
      for (let j = i + 1; j < INSTRUMENTS.length; j++) {
        const d = deltaE(p[INSTRUMENTS[i]], p[INSTRUMENTS[j]])
        if (d < 20) close.push(`${INSTRUMENTS[i]} and ${INSTRUMENTS[j]} are ${d.toFixed(1)} apart`)
      }
    expect(close).toEqual([])
  })

  it.each(ALL_THEMES)('%s: the semantic three are further apart than that', (theme) => {
    const p = paletteOf(theme)
    for (const [a, b] of [
      ['--success', '--warning'],
      ['--warning', '--danger'],
      ['--success', '--danger']
    ])
      expect(deltaE(p[a], p[b]), `${a} and ${b}`).toBeGreaterThanOrEqual(20)
  })
})

describe('themes: the tables in the file are the file', () => {
  /**
   * tokens.css prints a contrast table per theme in its comments, and a table in a comment is
   * believed. Every figure in every table is recomputed here from the values in the same file,
   * so the first edit to a step that does not update its row fails, and names the row.
   *
   * Mutation: changing one figure in the Light table by a hundredth fails this.
   */
  it.each(ALL_THEMES)(
    '%s: every figure under "measured" is what the values work out to',
    (theme) => {
      const p = paletteOf(theme)
      const start = tokens.indexOf(`measured: ${theme}\n`)
      expect(start, `no "measured: ${theme}" table in tokens.css`).toBeGreaterThan(-1)
      const rest = tokens.slice(start + `measured: ${theme}\n`.length)
      const end = rest.search(/measured: |\*\//)
      const lines = rest.slice(0, end).split('\n')

      expect(lines[0].trim().split(/\s+/)).toEqual(GROUND_STEPS)

      const rows = lines
        .map((line) => /^\s*(--[a-z0-9-]+)((?:\s+\d+\.\d\d){6})\s*$/.exec(line))
        .filter((m) => m !== null)
      expect(rows.map((m) => m[1])).toEqual([
        '--text-1',
        '--text-2',
        '--text-3',
        '--accent-hi',
        '--accent-tint',
        '--accent',
        ...INSTRUMENTS,
        ...SEMANTIC
      ])
      for (const m of rows) {
        const printed = m[2].trim().split(/\s+/)
        const computed = GROUND_STEPS.map((g) => contrast(p[m[1]], p[g]).toFixed(2))
        expect(printed, `${theme} ${m[1]}`).toEqual(computed)
      }

      const stops = [...p['--accent-grad'].matchAll(/#[0-9a-f]{6}/g)].map((s) => s[0])
      const named: Record<string, string> = { ...p, '--grad-from': stops[0], '--grad-to': stops[1] }
      const pairs = lines
        .map((line) => /^\s*(--[a-z0-9-]+) on (--[a-z0-9-]+)\s+(\d+\.\d\d)\s*$/.exec(line))
        .filter((m) => m !== null)
      expect(pairs).toHaveLength(8)
      for (const m of pairs)
        expect(m[3], `${theme} ${m[1]} on ${m[2]}`).toBe(
          contrast(named[m[1]], named[m[2]]).toFixed(2)
        )
    }
  )
})

describe('themes: shadows', () => {
  /** The strongest layer of a shadow: the largest alpha among its `rgba()`s. */
  const strength = (shadow: string): number =>
    Math.max(...[...shadow.matchAll(/rgba\([^)]*,\s*([\d.]+)\)/g)].map((m) => Number(m[1])))

  /**
   * Violet's four are black at 40 to 75 percent, which a dark ground needs and a light one
   * cannot take. Decided per theme: Light restates all four, weaker at every step, and tinted
   * with its own ink where Violet's are black. Midnight is a dark ground and inherits Violet's.
   *
   * Mutation: deleting Light's --elev-3 leaves a popover on a white window casting the dark
   * theme's 62% black, and fails this (and the completeness test above).
   */
  it('gives Light its own four, each weaker than the dark one, and none of them black', () => {
    for (const step of ELEVATION_STEPS) {
      expect(themeBlocks.midnight[step], `midnight ${step}`).toBeUndefined()
      const light = themeBlocks.light[step]
      expect(light, `light ${step}`).toBeDefined()
      expect(strength(light), step).toBeLessThan(strength(baseBlock[step]) / 2)
      expect(light, step).not.toMatch(/rgba\(0,\s*0,\s*0/)
    }
    // Still a scale: each step casts more than the one below it.
    const cast = ELEVATION_STEPS.map((step) => strength(themeBlocks.light[step]))
    expect(cast).toEqual([...cast].sort((a, b) => a - b))
  })
})

describe('themes: nothing escapes the tokens', () => {
  /**
   * A colour written into a component is a colour no theme can reach. Before the themes there
   * were 97 of them in 22 files, every one white or black at some strength, and on a light
   * ground every one would have been wrong without anything reporting it.
   *
   * What is left is listed here by file and by value, with the reason, and anything not listed
   * fails. The list is a ceiling and not a census: a file that drops one of its entries still
   * passes, so moving the last four onto tokens needs no edit here.
   */
  const SANCTIONED: Record<string, { why: string; values: string[] }> = {
    'Highway.svelte': {
      why: 'the note highway, which is not themed: black, and four marks mirrored in lane-skin.ts',
      values: [
        '#000000',
        'rgba(255, 255, 255, 0.006)',
        'rgba(255, 255, 255, 0.018)',
        'rgba(255, 255, 255, 0.05)',
        'rgba(0, 0, 0, 0.5)'
      ]
    },
    'highway.ts': {
      why: 'the five fret colours, which name buttons on a controller and not steps in the scale',
      values: ['#4ade80', '#f87171', '#facc15', '#60a5fa', '#fb923c']
    },
    'lane-skin.ts': {
      why: "the playing lane's copies of the marks in Highway.svelte, and the six-fret whites",
      values: [
        '#ffffff',
        'rgba(255, 255, 255, 0.006)',
        'rgba(255, 255, 255, 0.018)',
        'rgba(255, 255, 255, 0.05)',
        'rgba(0, 0, 0, 0.5)'
      ]
    },
    'Sidebar.svelte': {
      why: 'the Encore mark, drawn on the accent tile in the colours the icon files use',
      values: ['rgba(255, 255, 255, 0.5)', '#35c759', '#ff453a', '#ffd60a', '#0a84ff', '#ff9f0a']
    },
    // The four below are not sanctioned, they are owed. Each has a token waiting for it and is
    // in a file that was being rebuilt when the themes landed.
    'Rail.svelte': {
      why: 'OWED: the highway badge wants --ground-0 mixed, the knob and the button --on-accent',
      values: ['rgba(7, 6, 16, 0.75)', '#fff']
    },
    'App.svelte': {
      why: 'OWED: the search field focus border wants --border-hover',
      values: ['rgba(255, 255, 255, 0.2)']
    }
  }

  /**
   * Source with its comments taken out: CSS and JS block comments, HTML comments, and lines that
   * are nothing but a `//` comment. A `//` after code on the same line is left in, because a URL
   * has one too, so a colour named in a trailing comment is reported. That errs the loud way.
   */
  const uncommented = (source: string): string =>
    source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/^\s*\/\/.*$/gm, '')

  /**
   * Every hex, `rgb()` and `hsl()` literal in `source`.
   *
   * Two things that look like one and are not. A fragment reference (`href="#add"`, `url(#glow)`)
   * is an address, and Svelte's `{#if}` only escapes because `i` is not a hex digit. And a colour
   * function with a `${}` in it is being computed from something, which is the opposite of a
   * literal: `fade()` in lane-skin.ts builds one from a token it has just read.
   */
  const literals = (source: string): string[] =>
    [
      ...uncommented(source).matchAll(
        /(?<!href="|url\()#[0-9a-fA-F]{3,8}\b|(?:rgb|hsl)a?\([^)]*\)/g
      )
    ]
      .map((m) => m[0])
      .filter((literal) => !literal.includes('${'))

  /** Components and the shell, plus every non-test module beside them that could hold a colour. */
  const swept = [
    ...sourceFiles,
    ...['', 'preview', 'stores', 'background', 'api'].flatMap((dir) =>
      readdirSync(join(__dirname, dir))
        .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
        .map((f) => join(__dirname, dir, f))
    )
  ]

  it('can see a literal, and can tell one from a block opener and from a comment', () => {
    expect(literals('a { color: #fff; border: 1px solid rgba(0, 0, 0, 0.5) }')).toEqual([
      '#fff',
      'rgba(0, 0, 0, 0.5)'
    ])
    expect(literals('{#each rows as row}{#if row.bad}<a href="#add">x</a>{/if}{/each}')).toEqual([])
    expect(literals('<rect fill="url(#fade)" /> const c = `rgba(${r}, ${g}, ${b}, 0.5)`')).toEqual(
      []
    )
    expect(literals('/* was #5c5c66 */ a { color: var(--text-3) }\n  // then #8a8a99\n')).toEqual(
      []
    )
  })

  it('sweeps the files that hold the app', () => {
    const names = swept.map((f) => f.split('/').pop())
    expect(names).toEqual(expect.arrayContaining(['App.svelte', 'Browse.svelte', 'lane-skin.ts']))
    expect(swept.length).toBeGreaterThan(60)
  })

  /**
   * Mutation: putting `color: #fff` back on any primary button fails this with the file and the
   * value.
   */
  it('finds no colour literal outside the ones listed above', () => {
    const strays: string[] = []
    for (const file of swept) {
      const name = file.split('/').pop() ?? file
      const allowed = new Set(SANCTIONED[name]?.values ?? [])
      for (const literal of literals(readFileSync(file, 'utf8')))
        if (!allowed.has(literal)) strays.push(`${name} ${literal}`)
    }
    expect(strays).toEqual([])
  })

  it('lists nothing for a file that does not exist', () => {
    const names = new Set(swept.map((f) => f.split('/').pop()))
    expect(Object.keys(SANCTIONED).filter((name) => !names.has(name))).toEqual([])
  })
})

describe('themes: the surfaces that stay dark', () => {
  /**
   * The note highway is drawn by a renderer that clears to black and paints its floor from
   * Violet's steps, and Home's hero is the accent gradient with white type on it. Neither
   * follows the theme, and what keeps the tokens inside them Violet's is one class in the
   * markup. jsdom cannot show that the class works; it can show that it is there, which is the
   * part a refactor removes.
   *
   * Mutation: taking `fixed-dark` off the hero fails this, and in the app turns the hero's
   * primary button into a dark slab whose hover hides its own label on a Light window.
   */
  it('marks the highway, the chart page screen and the hero as fixed-dark', () => {
    expect(FIXED_DARK).toBe('fixed-dark')
    const read = (name: string): string => readFileSync(join(COMPONENTS_DIR, name), 'utf8')
    expect(read('Highway.svelte')).toMatch(/<svg\s+class="highway fixed-dark \{state\}"/)
    expect(read('PreviewPane.svelte')).toMatch(/<div class="screen fixed-dark">/)
    expect(read('Home.svelte')).toMatch(/<section class="hero fixed-dark"/)
  })
})
