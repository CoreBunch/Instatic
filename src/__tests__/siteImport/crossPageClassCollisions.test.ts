/**
 * Per-page stylesheets that define the same class name differently.
 *
 * An Astro build gives every route its own scoped stylesheet, so
 * `.hero__heading[data-astro-cid-…]` exists once per page with its own
 * declarations. The one global class registry used to merge these into a
 * single `hero__heading` rule with empty styles and say nothing. Each page's
 * definition is now a Conflicts row, and the default resolution keeps every
 * declaration under a name only that page's elements carry.
 */
import { describe, expect, it } from 'bun:test'
import '@modules/base'
import { applyConflictResolutions, buildImportPlan } from '@core/siteImport'
import type { FileMap, ImportPlan } from '@core/siteImport'
import { makeSite } from '../fixtures'

const enc = new TextEncoder()
const page = (sheets: string[], body: string) =>
  `<!doctype html><html><head>${sheets.map((sheet) => `<link rel="stylesheet" href="${sheet}">`).join('')}</head>`
  + `<body>${body}</body></html>`

function plan(files: Record<string, string>): ImportPlan {
  const fileMap: FileMap = {
    files: Object.fromEntries(
      Object.entries(files).map(([path, text]) => [path, { bytes: enc.encode(text), mimeType: '' }]),
    ),
  }
  return buildImportPlan({ fileMap, currentSite: makeSite() })
}

function withDefaults(p: ImportPlan): ImportPlan {
  return applyConflictResolutions(p, p.conflicts.pages, p.conflicts.rules, p.conflicts.tokens, p.conflicts.crossSheetClasses)
}

function headingClasses(p: ImportPlan, source: string): string[] {
  const pagePlan = p.pages.find((candidate) => candidate.source === source)!
  return Object.values(pagePlan.nodeFragment.nodes).find((node) => node.classIds?.includes('hero__heading'))?.classIds ?? []
}

describe('cross-page class name collisions', () => {
  const ASTRO = {
    'about.html': page(['about.css'], '<h1 class="hero__heading" data-astro-cid-kh7btl4r>About</h1>'),
    'testimonials.html': page(['testimonials.css'], '<h1 class="hero__heading" data-astro-cid-gx536xi6>Testimonials</h1>'),
    'about.css': '.hero__heading[data-astro-cid-kh7btl4r]{font-size:4.25rem;color:#fff}',
    'testimonials.css': '.hero__heading[data-astro-cid-gx536xi6]{font-size:2rem;color:navy}',
  }

  it('lists each page definition as a conflict instead of merging them silently', () => {
    const p = plan(ASTRO)
    expect(p.conflicts.crossSheetClasses.map((c) => [c.kind, c.desiredName, c.sources, c.pageSources, c.defaultResolution])).toEqual([
      ['leak', 'hero__heading', ['about.css'], ['about.html'], { action: 'auto-rename', resolvedName: 'hero__heading-2' }],
      ['leak', 'hero__heading', ['testimonials.css'], ['testimonials.html'], { action: 'auto-rename', resolvedName: 'hero__heading-3' }],
    ])
  })

  it('keeps every declaration by default, each on its own page', () => {
    const resolved = withDefaults(plan(ASTRO))
    expect(resolved.styleRules.map((rule) => [rule.selector, rule.styles])).toEqual([
      ['.hero__heading-2[data-astro-cid-kh7btl4r]', { fontSize: '4.25rem', color: '#fff' }],
      ['.hero__heading-3[data-astro-cid-gx536xi6]', { fontSize: '2rem', color: 'navy' }],
    ])
    expect(headingClasses(resolved, 'about.html')).toEqual(['hero__heading', 'hero__heading-2'])
    expect(headingClasses(resolved, 'testimonials.html')).toEqual(['hero__heading', 'hero__heading-3'])
  })

  it('shares one class, with no conflict, when every page defines it the same way', () => {
    const p = plan({
      'about.html': page(['shared.css'], '<h1 class="hero__heading">About</h1>'),
      'testimonials.html': page(['shared.css'], '<h1 class="hero__heading">Testimonials</h1>'),
      'shared.css': '.hero__heading{font-size:2rem;color:navy}',
    })
    expect(p.conflicts.crossSheetClasses).toEqual([])
    const resolved = withDefaults(p)
    expect(resolved.styleRules.map((rule) => [rule.selector, rule.styles])).toEqual([
      ['.hero__heading', { fontSize: '2rem', color: 'navy' }],
    ])
    expect(headingClasses(resolved, 'about.html')).toEqual(['hero__heading'])
  })
})
