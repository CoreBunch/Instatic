/**
 * An HTML `<link rel="stylesheet">` that points outside the archive (#847).
 * A Google Fonts link becomes the same self-hosted install request an
 * `@import` of that URL produces; any other external stylesheet cannot be
 * imported, so the plan says so instead of dropping it silently.
 */
import { describe, it, expect } from 'bun:test'
import '@modules/base'
import { buildImportPlan } from '@core/siteImport'
import type { FileMap } from '@core/siteImport'
import { makeEmptySiteDocument } from './mockSite'

const encoder = new TextEncoder()

function pageWithHead(head: string): FileMap {
  return {
    files: {
      'index.html': {
        bytes: encoder.encode(`<!doctype html><html><head><title>Home</title>${head}</head><body><p>Hi</p></body></html>`),
        mimeType: 'text/html',
      },
    },
  } as FileMap
}

function plan(head: string) {
  return buildImportPlan({ fileMap: pageWithHead(head), currentSite: makeEmptySiteDocument() })
}

describe('external stylesheet links in an imported page', () => {
  it('turns a Google Fonts link into a font install request', () => {
    const result = plan(
      '<link rel="preconnect" href="https://fonts.googleapis.com">' +
      '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Poppins:wght@300;400;700&display=swap">',
    )
    expect(result.googleFonts).toHaveLength(1)
    expect(result.googleFonts[0].family).toBe('Poppins')
    expect(result.googleFonts[0].variants).toEqual(['300', '400', '700'])
    expect(result.googleFonts[0].requestedByConvertedCss).toBe(true)
    expect(result.warnings.filter((w) => w.kind === 'external-stylesheet')).toEqual([])
  })

  it('reports any other external stylesheet as skipped', () => {
    const result = plan('<link rel="stylesheet" href="https://cdn.example.com/theme.css">')
    const skipped = result.warnings.filter((w) => w.kind === 'external-stylesheet')
    expect(skipped).toHaveLength(1)
    expect(skipped[0].path).toBe('https://cdn.example.com/theme.css')
    expect(skipped[0].source).toBe('index.html')
  })

  it('reports a Google Fonts link it cannot read as skipped', () => {
    const result = plan('<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Not+A+Real+Family+Xyz">')
    expect(result.googleFonts).toEqual([])
    expect(result.warnings.filter((w) => w.kind === 'external-stylesheet')).toHaveLength(1)
  })
})
