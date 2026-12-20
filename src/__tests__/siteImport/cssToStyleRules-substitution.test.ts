/**
 * Substitution-declaration fidelity (`var()` / `env()` values).
 *
 * CSS engines disagree about what their CSSOM exposes for declarations whose
 * value contains a substitution function: Chromium enumerates the shorthand's
 * longhands with EMPTY values (the text survives only in cssText), while
 * happy-dom destroys the declaration entirely (each longhand reports the bare
 * `var(...)` text; `1px solid` is gone from cssText too).
 *
 * `@core/css-substitution` removes the divergence at the source: every
 * substitution declaration is encoded as a marker custom property BEFORE the
 * engine parse (all engines preserve custom properties verbatim) and decoded
 * after. These tests run through the REAL engine (happy-dom here, Chromium in
 * production) and assert byte-faithful output.
 */

import { describe, it, expect } from 'bun:test'
import { cssToStyleRules } from '@core/siteImport'
import {
  encodeSubstitutionDeclarations,
  encodeSubstitutionDeclarationList,
  decodeSubstitutionProperty,
  SUBSTITUTION_PROP_MARKER,
} from '@core/css-substitution'

describe('cssToStyleRules — substitution declarations survive verbatim', () => {
  it('preserves centered section padding and constrained wrappers using min/max', () => {
    const { rules, warnings } = cssToStyleRules(`
      .inner-page-wrap section { padding: 70px max(24px, calc((100% - 1120px)/2)); }
      .wrapper { width: min(100% - 48px, 1160px); }
      @media (max-width: 620px) {
        .inner-page-wrap section { padding: 54px 20px; }
        .wrapper { width: min(100% - 28px, 1220px); }
      }
    `)
    const section = rules.find((rule) => rule.selector === '.inner-page-wrap section')!
    expect(section.styles.padding).toBeUndefined()
    expect(section.styles).toMatchObject({
      paddingTop: '70px',
      paddingRight: 'max(24px, calc((100% - 1120px)/2))',
      paddingBottom: '70px',
      paddingLeft: 'max(24px, calc((100% - 1120px)/2))',
    })
    expect(rules.find((rule) => rule.selector === '.wrapper')!.styles.width)
      .toBe('min(100% - 48px, 1160px)')
    expect(Object.values(section.contextStyles ?? {})[0]).toMatchObject({
      paddingTop: '54px', paddingRight: '20px', paddingBottom: '54px', paddingLeft: '20px',
    })
    const wrapper = rules.find((rule) => rule.selector === '.wrapper')!
    expect(Object.values(wrapper.contextStyles ?? {})[0]).toMatchObject({
      width: 'min(100% - 28px, 1220px)',
    })
    expect(warnings).toHaveLength(0)
  })

  it('preserves clamp declarations used for fluid typography and spacing', () => {
    const { rules, warnings } = cssToStyleRules(`
      section { padding: clamp(4rem, 8vw, 9rem) 0; }
      .section-header { margin-bottom: clamp(3rem, 5vw, 5rem); }
      .track-card { padding: clamp(2rem, 4vw, 3.5rem); }
      h2 { font-size: clamp(2.5rem, 5vw, 5rem); }
    `)

    const bySel = Object.fromEntries(rules.map((r) => [r.selector, r.styles]))
    expect(bySel.section.padding).toBeUndefined()
    expect(bySel.section).toMatchObject({
      paddingTop: 'clamp(4rem, 8vw, 9rem)',
      paddingRight: '0',
      paddingBottom: 'clamp(4rem, 8vw, 9rem)',
      paddingLeft: '0',
    })
    expect(bySel['.section-header'].marginBottom).toBe('clamp(3rem, 5vw, 5rem)')
    expect(bySel['.track-card'].padding).toBeUndefined()
    expect(bySel['.track-card']).toMatchObject({
      paddingTop: 'clamp(2rem, 4vw, 3.5rem)',
      paddingRight: 'clamp(2rem, 4vw, 3.5rem)',
      paddingBottom: 'clamp(2rem, 4vw, 3.5rem)',
      paddingLeft: 'clamp(2rem, 4vw, 3.5rem)',
    })
    expect(bySel.h2.fontSize).toBe('clamp(2.5rem, 5vw, 5rem)')
    expect(warnings).toHaveLength(0)
  })

  it('expands editor-modeled shorthand+var declarations into canonical longhands without mangling', () => {
    const { rules, warnings } = cssToStyleRules(`
      .plan { padding: 40px; border-left: 1px solid var(--rule); }
      .plans { border: 1px solid var(--rule); }
      html, body { background: var(--bg); }
      .btn { transition: background 140ms var(--easing); gap: var(--g); }
    `)

    const bySel = Object.fromEntries(rules.map((r) => [r.selector, r.styles]))
    expect(bySel['.plan'].borderLeft).toBeUndefined()
    expect(bySel['.plan']).toMatchObject({
      borderLeftWidth: '1px',
      borderLeftStyle: 'solid',
      borderLeftColor: 'var(--rule)',
    })
    // The non-var shorthand still expands through the engine as usual.
    expect(bySel['.plan'].paddingTop).toBe('40px')
    expect(bySel['.plans'].border).toBeUndefined()
    expect(bySel['.plans']).toMatchObject({
      borderTopWidth: '1px',
      borderTopStyle: 'solid',
      borderTopColor: 'var(--rule)',
      borderRightWidth: '1px',
      borderRightStyle: 'solid',
      borderRightColor: 'var(--rule)',
      borderBottomWidth: '1px',
      borderBottomStyle: 'solid',
      borderBottomColor: 'var(--rule)',
      borderLeftWidth: '1px',
      borderLeftStyle: 'solid',
      borderLeftColor: 'var(--rule)',
    })
    expect(bySel['html, body'].background).toBe('var(--bg)')
    expect(bySel['.btn'].transition).toBe('background 140ms var(--easing)')
    expect(bySel['.btn'].gap).toBe('var(--g)')
    expect(warnings).toHaveLength(0)

    // No engine-mangled longhand artifacts (`borderLeftWidth: var(--rule)`).
    for (const styles of Object.values(bySel)) {
      for (const [prop, value] of Object.entries(styles)) {
        if (prop.endsWith('Width') || prop.endsWith('Style')) {
          expect(String(value)).not.toContain('var(')
        }
      }
    }
  })

  it('preserves longhand var() declarations and authored custom properties', () => {
    const { rules } = cssToStyleRules(`.x { color: var(--ink); --own: 12px; }`)
    expect(rules[0].styles.color).toBe('var(--ink)')
    expect(rules[0].styles['--own']).toBe('12px')
  })

  it('preserves priority on an encoded substitution declaration', () => {
    const { rules } = cssToStyleRules(`.x { color: var(--ink) !important; }`)
    expect(rules[0].styles.color).toBe('var(--ink)')
    expect(rules[0].stylePriorities).toEqual({ color: 'important' })
  })

  it('preserves var() declarations inside @media overrides', () => {
    const { rules } = cssToStyleRules(`
      .plan { color: red; }
      @media (max-width: 700px) { .plan { border-top: 1px solid var(--rule) } }
    `)
    const plan = rules.find((r) => r.selector === '.plan')!
    const contexts = Object.values(plan.contextStyles ?? {})
    expect(contexts).toHaveLength(1)
    expect(contexts[0]).toMatchObject({
      borderTopWidth: '1px',
      borderTopStyle: 'solid',
      borderTopColor: 'var(--rule)',
    })
    expect((contexts[0] as Record<string, unknown>).borderTop).toBeUndefined()
  })

  it('expands border, spacing, and border-width/style/color shorthands with var() and preserves cascade/priority (#861)', () => {
    const { rules, warnings } = cssToStyleRules(`
      .demo { border: 1px solid var(--border-primary); border-radius: 0; }
      .spaced { padding: 0 var(--space-s); margin: var(--space-m) auto var(--space-l); }
      .sides { border-width: 1px var(--bw); border-style: solid dashed; border-color: var(--c1) var(--c2) var(--c3); }
      .reordered { border-right: var(--rule, rgba(0, 0, 0, 0.1)) dashed clamp(1px, 0.2vw, 3px) !important; }
      .override { border: 1px solid var(--border-primary); border-top-color: var(--accent); }
      .ambiguous { border: var(--whole-border); }
    `)

    const bySel = Object.fromEntries(rules.map((r) => [r.selector, r]))
    expect(bySel['.demo'].styles.border).toBeUndefined()
    expect(bySel['.demo'].styles).toMatchObject({
      borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'var(--border-primary)',
      borderRightWidth: '1px', borderRightStyle: 'solid', borderRightColor: 'var(--border-primary)',
      borderBottomWidth: '1px', borderBottomStyle: 'solid', borderBottomColor: 'var(--border-primary)',
      borderLeftWidth: '1px', borderLeftStyle: 'solid', borderLeftColor: 'var(--border-primary)',
    })

    expect(bySel['.spaced'].styles.padding).toBeUndefined()
    expect(bySel['.spaced'].styles.margin).toBeUndefined()
    expect(bySel['.spaced'].styles).toMatchObject({
      paddingTop: '0', paddingRight: 'var(--space-s)', paddingBottom: '0', paddingLeft: 'var(--space-s)',
      marginTop: 'var(--space-m)', marginRight: 'auto', marginBottom: 'var(--space-l)', marginLeft: 'auto',
    })

    expect(bySel['.sides'].styles.borderWidth).toBeUndefined()
    expect(bySel['.sides'].styles.borderColor).toBeUndefined()
    expect(bySel['.sides'].styles).toMatchObject({
      borderTopWidth: '1px', borderRightWidth: 'var(--bw)', borderBottomWidth: '1px', borderLeftWidth: 'var(--bw)',
      borderTopColor: 'var(--c1)', borderRightColor: 'var(--c2)', borderBottomColor: 'var(--c3)', borderLeftColor: 'var(--c2)',
    })

    expect(bySel['.reordered'].styles).toMatchObject({
      borderRightWidth: 'clamp(1px, 0.2vw, 3px)',
      borderRightStyle: 'dashed',
      borderRightColor: 'var(--rule, rgba(0, 0, 0, 0.1))',
    })
    expect(bySel['.reordered'].stylePriorities).toEqual({
      borderRightWidth: 'important',
      borderRightStyle: 'important',
      borderRightColor: 'important',
    })

    // Subsequent longhand in the same rule overrides the expanded shorthand.
    expect(bySel['.override'].styles.borderTopColor).toBe('var(--accent)')
    expect(bySel['.override'].styles.borderRightColor).toBe('var(--border-primary)')

    // Single unclassifiable var() shorthand stays verbatim rather than guessing.
    expect(bySel['.ambiguous'].styles.border).toBe('var(--whole-border)')
    expect(bySel['.ambiguous'].styles.borderTopWidth).toBeUndefined()
    expect(warnings).toHaveLength(0)
  })

  it('blocks a security-denied property even when its value uses var()', () => {
    const { rules, warnings } = cssToStyleRules(`.x { behavior: var(--evil); }`)
    expect(rules[0]?.styles?.behavior).toBeUndefined()
    expect(warnings.some((w) => w.kind === 'blocked-property' && w.property === 'behavior')).toBe(true)
  })

  it('keeps @keyframes raw CSS free of encode markers', () => {
    const { rules } = cssToStyleRules(`
      @keyframes pulse { from { opacity: var(--lo); } to { opacity: 1; } }
      .x { animation: pulse 1s var(--easing) infinite; }
    `)
    const keyframes = rules.find((r) => typeof r.rawCss === 'string')
    expect(keyframes).toBeDefined()
    expect(keyframes!.rawCss).not.toContain(SUBSTITUTION_PROP_MARKER)
    expect(rules.find((r) => r.selector === '.x')?.styles.animation).toBe('pulse 1s var(--easing) infinite')
  })
})

describe('encodeSubstitutionDeclarations', () => {
  it('rewrites only substitution declarations, byte-preserving everything else', () => {
    const css = `/* c */ .a:hover { color: red; border: 1px solid var(--x); }`
    expect(encodeSubstitutionDeclarations(css)).toBe(
      `/* c */ .a:hover { color: red; ${SUBSTITUTION_PROP_MARKER}border: 1px solid var(--x); }`,
    )
  })

  it('does not re-encode custom properties or split values on nested separators', () => {
    const css = `.a { --token: var(--x); content: "a;b{c}"; background: url("x;y.png") var(--bg); }`
    const encoded = encodeSubstitutionDeclarations(css)
    expect(encoded).toContain(`--token: var(--x)`)
    expect(encoded).toContain(`content: "a;b{c}"`)
    expect(encoded).toContain(`${SUBSTITUTION_PROP_MARKER}background: url("x;y.png") var(--bg)`)
  })

  it('leaves @keyframes and @font-face blocks untouched, including vendor prefixes', () => {
    const css = [
      `@keyframes spin { to { transform: rotate(var(--turn)); } }`,
      `@-webkit-keyframes spin { to { transform: rotate(var(--turn)); } }`,
      `@font-face { font-family: X; src: local(var(--nope)); }`,
      `@media (min-width: 700px) { .x { gap: var(--g); } }`,
    ].join('\n')
    const encoded = encodeSubstitutionDeclarations(css)
    expect(encoded.split(SUBSTITUTION_PROP_MARKER)).toHaveLength(2) // only the @media declaration
    expect(encoded).toContain(`${SUBSTITUTION_PROP_MARKER}gap: var(--g)`)
    expect(encoded).toContain('transform: rotate(var(--turn))')
  })

  it('round-trips through decodeSubstitutionProperty', () => {
    expect(decodeSubstitutionProperty(`${SUBSTITUTION_PROP_MARKER}border-left`)).toBe('border-left')
    expect(decodeSubstitutionProperty('--own-prop')).toBeNull()
    expect(decodeSubstitutionProperty('border-left')).toBeNull()
  })
})

describe('encodeSubstitutionDeclarationList — style attributes', () => {
  it('encodes substitution declarations in a bare declaration list', () => {
    expect(encodeSubstitutionDeclarationList('color: red; border: 1px solid var(--x)')).toBe(
      `color: red; ${SUBSTITUTION_PROP_MARKER}border: 1px solid var(--x)`,
    )
  })
})
