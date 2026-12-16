import { describe, expect, it } from 'bun:test'
import {
  createCanvasClassCssMemo,
  generateAmbientPlaceholderSuppressionCSS,
  generateCanvasClassCSS,
  generateForcedStateCSS,
} from '@site/canvas/canvasClassCss'
import {
  buildCoreFrameworkSettings,
  generateFrameworkColorUtilityClasses,
  generateFrameworkUtilityClasses,
} from '@core/framework'
import { classKindSelector, type StyleRule } from '@core/page-tree'
import { PUBLISHER_LAYERED_RESET_CSS, treeShakeStyleRulesBySignature, type RenderResolvedMedia } from '@core/publisher'
import { generateFrameworkColorUtilityClasses } from '@core/framework'

const layerColors = {
  tokens: [
    {
      id: 'primary-token',
      category: 'Brand',
      slug: 'primary',
      lightValue: 'hsla(238, 100%, 62%, 1)',
      darkValue: 'hsla(238, 100%, 42%, 1)',
      darkModeEnabled: false,
      generateUtilities: { text: true, background: false, border: false, fill: false },
      generateTransparent: false,
      generateShades: { enabled: false, count: 0 },
      generateTints: { enabled: false, count: 0 },
      order: 0,
      createdAt: 1,
      updatedAt: 1,
    },
  ],
}

function makeClass(
  id: string,
  styles: StyleRule['styles'],
  contextStyles: StyleRule['contextStyles'] = {},
): StyleRule {
  return {
    id,
    name: id,
    kind: 'class',
    selector: classKindSelector(id),
    order: 0,
    styles,
    contextStyles,
    createdAt: 0,
    updatedAt: 0,
  }
}

function resolvedMedia(path = '/uploads/hero.png'): RenderResolvedMedia {
  return {
    publicPath: path,
    mimeType: 'image/png',
    width: 2400,
    height: 1200,
    altText: '',
    blurHash: null,
    variants: [
      { width: 320, height: 160, format: 'webp', path: '/uploads/hero-w320.webp', sizeBytes: 12_000 },
      { width: 1024, height: 512, format: 'webp', path: '/uploads/hero-w1024.webp', sizeBytes: 82_000 },
      { width: 2048, height: 1024, format: 'webp', path: '/uploads/hero-w2048.webp', sizeBytes: 190_000 },
    ],
    posterPath: null,
  }
}

function makeAmbient(
  id: string,
  selector: string,
  styles: StyleRule['styles'],
  contextStyles: StyleRule['contextStyles'] = {},
): StyleRule {
  return {
    id,
    name: selector,
    kind: 'ambient',
    selector,
    order: 0,
    styles,
    contextStyles,
    createdAt: 0,
    updatedAt: 0,
  }
}

describe('generateCanvasClassCSS', () => {
  it('prepends the unscoped publisher reset so the iframe cascade matches the published page', () => {
    const css = generateCanvasClassCSS({}, [])

    // Each canvas breakpoint frame is its own iframe — the reset lives inside
    // the iframe document and never touches editor chrome. We emit the
    // SAME unscoped reset the publisher ships, so the cascade is identical
    // between canvas preview and live site.
    expect(css).toContain(':where(*, *::before, *::after) { box-sizing: border-box; }')
    expect(css).toContain(':where(*) { margin: 0; padding: 0; }')
    expect(css).toContain('font-family: system-ui')
    // No `[data-breakpoint-id]` prefix on the reset itself — it's unscoped.
    expect(css).not.toMatch(/\[data-breakpoint-id\][^{]*\{[^}]*box-sizing/)
  })

  it('uses :where()-style low-specificity body baseline so user CSS wins', () => {
    // The published `<body>` rule is `:where(body) { line-height; font-family }`
    // — specificity 0,0,0 so any user rule like `body { color: red }` wins.
    // The canvas now mirrors that exactly (was previously a concrete
    // `[data-breakpoint-id] { color: #000 }` rule which beat user CSS at
    // specificity 0,1,0; not needed anymore because the iframe has its own
    // body and the editor's globals.css can't cascade in).
    const css = generateCanvasClassCSS({}, [])
    expect(css).toContain(':where(body)')
    // Body color isn't pinned — UA default applies until user CSS overrides.
    expect(css).not.toMatch(/\[data-breakpoint-id\][^{]*\{[^}]*color:\s*#000/)
  })

  /**
   * Cascade layers. Everything this builder returns is wrapped in
   * `@layer user-authored` by ClassStyleInjector, and imported stylesheets land
   * in that same layer via UserStylesheetInjector. Rules sitting DIRECTLY in
   * `user-authored` outrank rules in its nested sublayers, so an unlayered
   * reset here beat every rule of an imported Tailwind sheet (whose output is
   * entirely layered, nested one level deeper once wrapped). The canvas then
   * previewed CMS defaults — `:where(body) { font-family: system-ui }` winning
   * over the site's own font — while the published page rendered correctly.
   */
  it('declares the baseline layer order before populating either layer', () => {
    const css = generateCanvasClassCSS({}, [])
    const order = css.indexOf('@layer instatic-reset, instatic-framework;')
    expect(order).toBe(0)
    expect(order).toBeLessThan(css.indexOf('@layer instatic-reset {'))
  })

  it('wraps the publisher reset inside the reset layer', () => {
    const css = generateCanvasClassCSS({}, [])
    const layerStart = css.indexOf('@layer instatic-reset {')
    expect(layerStart).toBeGreaterThan(-1)
    // The reset's rules must sit inside the layer block, not beside it.
    expect(css.indexOf(':where(body)')).toBeGreaterThan(layerStart)
  })

  it('leaves author class CSS unlayered so it still wins', () => {
    const css = generateCanvasClassCSS({ hero: makeClass('hero', { color: 'red' }) }, [])
    const ruleAt = css.search(/\.hero\b/)
    expect(ruleAt).toBeGreaterThan(-1)
    // Nothing re-opens a baseline layer after the class rules begin.
    expect(css.slice(ruleAt)).not.toContain('@layer instatic-')
  })

  it('starts with the same layered reset a published page ships', () => {
    // One definition for both surfaces: if they drift, the preview lies.
    expect(generateCanvasClassCSS({}, []).startsWith(PUBLISHER_LAYERED_RESET_CSS)).toBe(true)
  })

  it('layers framework tokens but not the utility classes an author applies', () => {
    const utilities = generateFrameworkColorUtilityClasses(layerColors)
    const css = generateCanvasClassCSS(utilities, [], [], layerColors)
    const layerStart = css.indexOf('@layer instatic-framework {')
    const layerEnd = css.indexOf('\n}\n', layerStart)
    expect(layerStart).toBeGreaterThan(-1)
    expect(css.slice(layerStart, layerEnd)).toContain('--primary:')
    const utilityAt = css.indexOf('.text-primary')
    expect(utilityAt).toBeGreaterThan(layerEnd)
    expect(css.slice(layerEnd)).not.toContain('@layer')
  })

  it('uses the viewport context media query for canvas breakpoint styles', () => {
    const css = generateCanvasClassCSS(
      {
        title: makeClass('title', { fontSize: '64px' }, {
          mobile: { fontSize: '36px' },
        }),
      },
      [{ id: 'mobile', width: 375, mediaQuery: '(min-width: 375px)' }],
    )

    expect(css).toContain('.title')
    expect(css).toContain('font-size: 64px')
    expect(css).toContain('@media (min-width: 375px)')
    expect(css).toContain('font-size: 36px')
    expect(css).not.toContain('[data-breakpoint-id="mobile"] .title')
  })

  it('rewrites class background images to optimized image-set candidates in the canvas CSS', () => {
    const css = generateCanvasClassCSS(
      {
        hero: makeClass('hero', { backgroundImage: "url('/uploads/hero.png')", backgroundSize: 'cover' }),
      },
      [],
      [],
      null,
      null,
      null,
      null,
      null,
      {
        mediaAssets: new Map([['/uploads/hero.png', resolvedMedia()]]),
        mediaSignature: 'hero',
      },
    )

    expect(css).toContain('background-image: url("/uploads/hero-w2048.webp");')
    expect(css).toContain('background-image: image-set(')
    expect(css).toContain('url("/uploads/hero-w1024.webp") 1x')
    expect(css).not.toContain('/uploads/hero.png')
  })

  it('uses the same declaration priorities as published CSS', () => {
    const rule = makeClass('notice', { color: 'red' })
    rule.stylePriorities = { color: 'important' }
    expect(generateCanvasClassCSS({ notice: rule }, [])).toContain(
      'color: red !important;',
    )
  })

  it('emits sanitized raw @keyframes rules, matching the published output', () => {
    // Regression: the canvas used to skip `rawCss` rules entirely, so
    // imported keyframe animations published fine but never played in the
    // editor preview. The canvas now routes through the publisher's
    // `generateClassCSS`, which emits them through the same safety gate.
    const pulse: StyleRule = {
      id: 'pulse',
      name: '@keyframes pulse',
      kind: 'ambient',
      selector: '@keyframes pulse',
      order: 0,
      styles: {},
      contextStyles: {},
      rawCss: '@keyframes pulse {\n  0% {\n    opacity: 0;\n  }\n  100% {\n    opacity: 1;\n  }\n}',
      createdAt: 0,
      updatedAt: 0,
    }

    const css = generateCanvasClassCSS({ pulse }, [])
    expect(css).toContain('@keyframes pulse')
    expect(css).toContain('opacity: 0')
  })

  it('drops unsupported raw CSS, matching the published output', () => {
    const bad: StyleRule = {
      id: 'bad',
      name: 'bad',
      kind: 'ambient',
      selector: '.bad',
      order: 0,
      styles: {},
      contextStyles: {},
      rawCss: '@media screen { .bad { color: red; } }',
      createdAt: 0,
      updatedAt: 0,
    }

    expect(generateCanvasClassCSS({ bad }, [])).not.toContain('.bad')
  })

  it('includes framework color variables for editor preview', () => {
    const colors = {
      tokens: [
        {
          id: 'primary-token',
          category: '',
          slug: 'primary',
          lightValue: 'hsla(238, 100%, 62%, 1)',
          darkValue: 'hsla(238, 100%, 42%, 1)',
          darkModeEnabled: true,
          generateUtilities: {
            text: true,
            background: false,
            border: false,
            fill: false,
          },
          generateTransparent: false,
          generateShades: { enabled: false, count: 0 },
          generateTints: { enabled: false, count: 0 },
          order: 0,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    }

    const css = generateCanvasClassCSS(
      generateFrameworkColorUtilityClasses(colors),
      [],
      [],
      colors,
    )

    expect(css).toContain(':root.theme-alt')
    expect(css).not.toContain('theme-dark')
    expect(css).toContain('--primary: hsla(238, 100%, 62%, 1);')
    expect(css).toContain('.text-primary')
    expect(css).toContain('color: var(--primary);')
  })
})

// The canvas has no framework.css, so the framework utilities a page uses must
// reach the canvas stylesheet through the class registry (#807, #564).
describe('framework utility classes on the canvas', () => {
  const framework = buildCoreFrameworkSettings({ includeUtilities: true })
  const frameworkClasses = generateFrameworkUtilityClasses(framework)
  const utility = (name: string): StyleRule => {
    const rule = Object.values(frameworkClasses).find((candidate) => candidate.name === name)
    if (!rule) throw new Error(`Core Framework has no ${name} utility`)
    return rule
  }
  /** The canvas path: the injector's tree-shake, then the canvas generator. */
  const canvasCss = (styleRules: Record<string, StyleRule>, usedIds: string[]) =>
    generateCanvasClassCSS(
      treeShakeStyleRulesBySignature(styleRules, [...usedIds].sort().join('\0')),
      [],
      [],
      framework.colors,
      framework.typography,
      framework.spacing,
      framework.preferences,
    )

  it('draws a framework utility class assigned on the page', () => {
    const css = canvasCss(frameworkClasses, [utility('gap-m').id])

    expect(css).toContain('--space-m:')
    expect(css).toMatch(/\.gap-m \{\s*gap: var\(--space-m\);/)
  })

  it('leaves out the framework utilities nothing uses', () => {
    const css = canvasCss(frameworkClasses, [utility('gap-m').id])

    expect(css).not.toContain('.gap-l ')
    expect(css).not.toContain('.padding-m ')
  })

  it('emits framework utilities before authored classes, as framework.css comes before style.css', () => {
    // Same `order` as the utility and first in the registry: only the block
    // order can put the utility first.
    const card = makeClass('card', { gap: '0' })
    const gapM = utility('gap-m')
    const css = canvasCss({ card, [gapM.id]: gapM }, [card.id, gapM.id])

    expect(css.indexOf('.gap-m ')).toBeGreaterThan(-1)
    expect(css.indexOf('.gap-m ')).toBeLessThan(css.indexOf('.card '))
  })
})

describe('generateAmbientPlaceholderSuppressionCSS', () => {
  it('suppresses empty-container chrome for a matching ambient descendant selector', () => {
    const css = generateAmbientPlaceholderSuppressionCSS({
      dots: makeAmbient('dots', '.dots i', {
        width: '12px',
        height: '12px',
        backgroundColor: 'red',
      }),
    })

    expect(css).toBe(
      ':is(.dots i) > [data-canvas-module-placeholder] { display: none; }',
    )
  })

  it('keeps comma-separated selectors scoped before appending the placeholder child', () => {
    const css = generateAmbientPlaceholderSuppressionCSS({
      dots: makeAmbient('dots', '.dots i, .status-dot', { width: '12px' }),
    })

    expect(css).toContain(
      ':is(.dots i, .status-dot) > [data-canvas-module-placeholder]',
    )
    expect(css).not.toContain('.dots i, .status-dot >')
  })

  it('matches :empty against the authored element rather than its canvas-only child', () => {
    const css = generateAmbientPlaceholderSuppressionCSS({
      empty: makeAmbient('empty', '.dots i:empty', { width: '12px' }),
    })

    expect(css).toContain(
      '.dots i:has(> [data-canvas-module-placeholder]:only-child)',
    )
  })

  it('ignores ambient entries that do not emit selector declarations', () => {
    const rawRule = makeAmbient('keyframes', '@keyframes pulse', {})
    rawRule.rawCss = '@keyframes pulse { from { opacity: 0; } }'

    expect(generateAmbientPlaceholderSuppressionCSS({
      empty: makeAmbient('empty', '.empty', {}),
      raw: rawRule,
    })).toBe('')
  })

  it('suppresses for context-only authored styling', () => {
    const css = generateAmbientPlaceholderSuppressionCSS({
      responsive: makeAmbient('responsive', '.dots i', {}, {
        mobile: { width: '8px' },
      }),
    })

    expect(css).toContain(':is(.dots i)')
  })

  // Same resilience contract the shared serializer already honours
  // (`bagToDeclarations` in @core/publisher/classCss): a corrupt or legacy
  // rule can carry a non-object `styles`/`contextStyles` bag, and
  // `Object.keys(null)` throws. This runs BEFORE that serializer, so an
  // unguarded read here blanks the whole canvas on one bad rule.
  it('treats a malformed style bag as unauthored instead of throwing', () => {
    const nullStyles = makeAmbient('nullStyles', '.a', null as never)
    const nullContexts = makeAmbient('nullContexts', '.b', {}, null as never)
    const nullContextBag = makeAmbient('nullContextBag', '.c', {}, {
      mobile: null as never,
    })

    expect(generateAmbientPlaceholderSuppressionCSS({ nullStyles })).toBe('')
    expect(generateAmbientPlaceholderSuppressionCSS({ nullContexts })).toBe('')
    expect(generateAmbientPlaceholderSuppressionCSS({ nullContextBag })).toBe('')
  })

  it('one malformed ambient rule does not stop the rest suppressing', () => {
    // A packageJson-shaped object wrongly stored under a style-rule key.
    const corrupt = {
      id: 'corrupt',
      name: 'corrupt',
      kind: 'ambient',
      selector: '.corrupt',
      order: 0,
      dependencies: {},
      createdAt: 0,
      updatedAt: 0,
    } as unknown as StyleRule

    const css = generateAmbientPlaceholderSuppressionCSS({
      corrupt,
      dots: makeAmbient('dots', '.dots i', { width: '12px' }),
    })

    expect(css).toContain(':is(.dots i)')
    expect(css).not.toContain('.corrupt')
  })
})

describe('createCanvasClassCssMemo', () => {
  const classes = { title: makeClass('title', { fontSize: '64px' }) }
  const breakpoints = [{ id: 'mobile', width: 375, mediaQuery: '(min-width: 375px)' }]
  const conditions: never[] = []

  function countingMemo() {
    let calls = 0
    const memo = createCanvasClassCssMemo((...args) => {
      calls++
      return `generated-${calls}-${Object.keys(args[0]).length}`
    })
    return { memo, calls: () => calls }
  }

  it('generates once per identity-equal input set — frames 2..N hit the cache', () => {
    const { memo, calls } = countingMemo()

    // 3 breakpoint-frame injectors re-running with the SAME store snapshot.
    const first = memo(classes, breakpoints, conditions, null, null, null, null, null)
    const second = memo(classes, breakpoints, conditions, null, null, null, null, null)
    const third = memo(classes, breakpoints, conditions, null, null, null, null, null)

    expect(calls()).toBe(1)
    expect(second).toBe(first)
    expect(third).toBe(first)
  })

  it('regenerates when any input identity changes', () => {
    const { memo, calls } = countingMemo()
    memo(classes, breakpoints, conditions, null, null, null, null, null)

    // Same content, new identity — a store commit always mints new refs.
    memo({ ...classes }, breakpoints, conditions, null, null, null, null, null)
    expect(calls()).toBe(2)

    memo({ ...classes }, [...breakpoints], conditions, null, null, null, null, null)
    expect(calls()).toBe(3)
  })

  it('regenerates when the responsive background media signature changes', () => {
    const { memo, calls } = countingMemo()
    const mediaAssets = new Map([['/uploads/hero.png', resolvedMedia()]])

    memo(classes, breakpoints, conditions, null, null, null, null, null, {
      mediaAssets,
      mediaSignature: 'a',
    })
    memo(classes, breakpoints, conditions, null, null, null, null, null, {
      mediaAssets,
      mediaSignature: 'a',
    })
    expect(calls()).toBe(1)

    memo(classes, breakpoints, conditions, null, null, null, null, null, {
      mediaAssets,
      mediaSignature: 'b',
    })
    expect(calls()).toBe(2)
  })

  it('the exported generator produces identical CSS for cached and fresh inputs', () => {
    const cached = generateCanvasClassCSS(classes, breakpoints)
    expect(generateCanvasClassCSS(classes, breakpoints)).toBe(cached)
    // Fresh identities regenerate, but the output text is byte-identical.
    expect(generateCanvasClassCSS({ ...classes }, [...breakpoints])).toBe(cached)
  })
})

describe('generateForcedStateCSS', () => {
  const hoverRule = (
    styles: StyleRule['styles'],
    contextStyles: StyleRule['contextStyles'] = {},
  ): StyleRule => ({
    id: 'hover',
    name: '.btn:hover',
    kind: 'ambient',
    selector: '.btn:hover',
    order: 0,
    styles,
    contextStyles,
    createdAt: 0,
    updatedAt: 0,
  })

  it('paints base declarations onto the node with a doubled attribute selector', () => {
    const css = generateForcedStateCSS('node-1', hoverRule({ color: 'red', fontWeight: '700' }), [])
    expect(css).toContain('[data-node-id="node-1"][data-node-id="node-1"]')
    expect(css).toContain('color: red')
    expect(css).toContain('font-weight: 700')
  })

  it('keeps important declarations in forced-state previews', () => {
    const rule = hoverRule({ color: 'red' }, { mobile: { color: 'blue' } })
    rule.stylePriorities = { color: 'important' }
    rule.contextStylePriorities = { mobile: { color: 'important' } }
    const css = generateForcedStateCSS(
      'node-1',
      rule,
      [{ id: 'mobile', width: 375 }],
    )
    expect(css).toContain('color: red !important;')
    expect(css).toContain('color: blue !important;')
  })

  it('emits per-breakpoint overrides under the breakpoint media query, node-scoped', () => {
    const css = generateForcedStateCSS(
      'node-1',
      hoverRule({ color: 'red' }, { mobile: { color: 'blue' } }),
      [{ id: 'mobile', width: 375, mediaQuery: '(min-width: 375px)' }],
    )
    // Base hover preview.
    expect(css).toContain('color: red')
    // Breakpoint override wrapped in the real media query, still node-scoped — so
    // only the matching-width frame previews it, like the published page.
    expect(css).toContain('@media (min-width: 375px)')
    expect(css).toContain('color: blue')
    expect(css).toMatch(/@media[^{]*\{\s*\[data-node-id="node-1"\]\[data-node-id="node-1"\]/)
  })

  it('overlays an in-flight edit into the context it targets', () => {
    const css = generateForcedStateCSS(
      'node-1',
      hoverRule({ color: 'red' }, { mobile: { color: 'blue' } }),
      [{ id: 'mobile', width: 375, mediaQuery: '(min-width: 375px)' }],
      [],
      { contextId: 'mobile', styles: { color: 'green' } },
    )
    // Base unchanged; the mobile override reflects the in-flight green.
    expect(css).toContain('color: red')
    expect(css).toContain('color: green')
    expect(css).not.toContain('color: blue')
  })

  it('returns an empty string when there are no declarations', () => {
    expect(generateForcedStateCSS('node-1', hoverRule({}), [])).toBe('')
  })

  it('escapes quotes in the node id', () => {
    const css = generateForcedStateCSS('a"b', hoverRule({ color: 'red' }), [])
    expect(css).toContain('[data-node-id="a\\"b"]')
  })
})
