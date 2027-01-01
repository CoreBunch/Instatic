/**
 * Sandboxed Preview — Authenticated Assets & Link Navigation Tests (#933)
 *
 * Verifies that PreviewOverlay keeps `<iframe sandbox="">` (opaque origin, no
 * scripts) while:
 *   1. Fetching same-origin images, srcset candidates, local @font-face fonts,
 *      inline CSS background images, and same-origin stylesheets using the
 *      authenticated editor session (`credentials: 'same-origin'`) and inlining
 *      them as `data:` URIs / inline `<style>` blocks so private sites render
 *      faithfully inside the opaque-origin sandbox.
 *   2. Rejecting HTML login-redirect responses so an unauthenticated/expired
 *      redirect is never embedded as an image or font.
 *   3. Leaving cross-origin public URLs untouched.
 *   4. Rewriting non-fragment `<a href>` links to an explicit zero-script
 *      unsupported-navigation notice while preserving in-page `#anchor` links.
 */

import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import React from 'react'
import { render, screen, cleanup } from '@testing-library/react'
import { PreviewOverlay } from '@site/preview/PreviewOverlay'
import { useEditorStore } from '@site/store/store'
import { makeSite } from './helpers'

function resetStore() {
  useEditorStore.setState({
    site: null,
    activePageId: null,
    selectedNodeId: null,
    selectedNodeIds: [],
    hoveredNodeId: null,
    isSettingsOpen: false,
    activeSection: 'pages',
    previewOpen: false,
    hasUnsavedChanges: false,
    _historyPast: [],
    _historyFuture: [],
    canUndo: false,
    canRedo: false,
  } as Parameters<typeof useEditorStore.setState>[0])
}

function openPreviewWithSite() {
  const page = {
    id: 'page-1',
    slug: 'index',
    title: 'Private Staging Home',
    rootNodeId: 'root',
    nodes: {
      root: {
        id: 'root',
        moduleId: 'base.body',
        props: {},
        children: [],
        breakpointOverrides: {},
        locked: false,
        hidden: false,
      },
    },
  }
  const site = makeSite({ name: 'Private Site', pages: [page] })
  useEditorStore.setState({
    site,
    activePageId: 'page-1',
    previewOpen: true,
  } as Parameters<typeof useEditorStore.setState>[0])
}

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const WOFF2_BYTES = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01, 0x00, 0x00])
const PNG_BASE64 = btoa(String.fromCharCode(...PNG_BYTES))
const WOFF2_BASE64 = btoa(String.fromCharCode(...WOFF2_BYTES))

const originalFetch = globalThis.fetch
const fetchCalls: Array<{ url: string; credentials?: RequestCredentials }> = []
let runtimePreviewHtml = ''
let assetResponder: (url: string, init?: RequestInit) => Response

beforeEach(() => {
  resetStore()
  fetchCalls.length = 0
  runtimePreviewHtml = ''
  assetResponder = () => new Response('Not found', { status: 404 })

  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url
    fetchCalls.push({ url, credentials: init?.credentials })

    if (url === '/admin/api/cms/runtime/preview') {
      return new Response(JSON.stringify({
        html: runtimePreviewHtml,
        assets: [],
        runtimeAssets: { scripts: [] },
        diagnostics: [],
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return assetResponder(url, init)
  }
})

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})

describe('PreviewOverlay — authenticated assets and link handling in sandboxed iframe (#933)', () => {
  it('inlines authenticated same-origin images, srcset, and @font-face fonts while keeping sandbox=""', async () => {
    runtimePreviewHtml = [
      '<!DOCTYPE html>',
      '<html>',
      '<head>',
      '  <title>Private Site</title>',
      '  <style>',
      "    @font-face { font-family: 'Brand'; src: url('/uploads/fonts/brand.woff2') format('woff2'); }",
      "    .hero { background-image: url('/uploads/hero.png'); }",
      '  </style>',
      '</head>',
      '<body>',
      '  <img src="/uploads/hero.png" srcset="/uploads/hero.png 1x, /uploads/hero-2x.png 2x" alt="Hero">',
      '  <div style="background-image: url(\'/uploads/hero.png\')"></div>',
      '  <img src="https://cdn.example.com/public.png" alt="Public CDN">',
      '</body>',
      '</html>',
    ].join('\n')

    assetResponder = (url) => {
      if (url.endsWith('/uploads/hero.png') || url.endsWith('/uploads/hero-2x.png')) {
        return new Response(PNG_BYTES, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        })
      }
      if (url.endsWith('/uploads/fonts/brand.woff2')) {
        return new Response(WOFF2_BYTES, {
          status: 200,
          headers: { 'content-type': 'font/woff2' },
        })
      }
      return new Response('Not found', { status: 404 })
    }

    openPreviewWithSite()
    render(<PreviewOverlay />)

    const iframe = await screen.findByTestId('preview-iframe')
    expect(iframe.getAttribute('sandbox')).toBe('')

    const srcdoc = iframe.getAttribute('srcdoc') ?? ''
    const expectedPngDataUrl = `data:image/png;base64,${PNG_BASE64}`
    const expectedWoff2DataUrl = `data:font/woff2;base64,${WOFF2_BASE64}`

    // Images, srcset, inline style, and @font-face font URLs are inlined as data: URIs
    expect(srcdoc).toContain(expectedPngDataUrl)
    expect(srcdoc).toContain(expectedWoff2DataUrl)
    expect(srcdoc).not.toContain('src="/uploads/hero.png"')
    expect(srcdoc).not.toContain("url('/uploads/fonts/brand.woff2')")

    // Cross-origin public assets are untouched and never fetched by the editor
    expect(srcdoc).toContain('https://cdn.example.com/public.png')
    expect(fetchCalls.some((c) => c.url.includes('cdn.example.com'))).toBe(false)

    // Same-origin assets were fetched with same-origin credentials and deduplicated
    const heroFetches = fetchCalls.filter((c) => c.url.endsWith('/uploads/hero.png'))
    expect(heroFetches).toHaveLength(1)
    expect(heroFetches[0]?.credentials).toBe('same-origin')

    const fontFetches = fetchCalls.filter((c) => c.url.endsWith('/uploads/fonts/brand.woff2'))
    expect(fontFetches).toHaveLength(1)
    expect(fontFetches[0]?.credentials).toBe('same-origin')
  })

  it('inlines same-origin linked stylesheets and their relative font/image URLs', async () => {
    runtimePreviewHtml = [
      '<!DOCTYPE html>',
      '<html>',
      '<head>',
      '  <title>Private Site</title>',
      '  <link rel="stylesheet" href="/assets/theme.css">',
      '</head>',
      '<body><p>Styled</p></body>',
      '</html>',
    ].join('\n')

    assetResponder = (url) => {
      if (url.endsWith('/assets/theme.css')) {
        return new Response(
          "@font-face { font-family: 'ThemeFont'; src: url('../uploads/fonts/brand.woff2') format('woff2'); }",
          { status: 200, headers: { 'content-type': 'text/css' } },
        )
      }
      if (url.endsWith('/uploads/fonts/brand.woff2')) {
        return new Response(WOFF2_BYTES, {
          status: 200,
          headers: { 'content-type': 'font/woff2' },
        })
      }
      return new Response('Not found', { status: 404 })
    }

    openPreviewWithSite()
    render(<PreviewOverlay />)

    const iframe = await screen.findByTestId('preview-iframe')
    const srcdoc = iframe.getAttribute('srcdoc') ?? ''

    expect(srcdoc).not.toContain('<link rel="stylesheet" href="/assets/theme.css"')
    expect(srcdoc).toContain(`data:font/woff2;base64,${WOFF2_BASE64}`)
  })

  it('does not inline HTML login-redirect responses as images or fonts', async () => {
    runtimePreviewHtml = [
      '<!DOCTYPE html>',
      '<html>',
      '<head><title>Private Site</title></head>',
      '<body><img src="/uploads/private.png" alt="Private"></body>',
      '</html>',
    ].join('\n')

    assetResponder = () =>
      new Response('<!DOCTYPE html><html><body>Login required</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })

    openPreviewWithSite()
    render(<PreviewOverlay />)

    const iframe = await screen.findByTestId('preview-iframe')
    const srcdoc = iframe.getAttribute('srcdoc') ?? ''

    expect(srcdoc).not.toContain('data:text/html')
    expect(srcdoc).toContain('/uploads/private.png')
  })

  it('rewrites internal links to an explicit zero-script unsupported-navigation notice while preserving in-page anchors', async () => {
    runtimePreviewHtml = [
      '<!DOCTYPE html>',
      '<html>',
      '<head><title>Private Site</title></head>',
      '<body>',
      '  <a href="/about" target="_blank">About Us</a>',
      '  <a href="#details">Jump to details</a>',
      '  <section id="details">Details</section>',
      '</body>',
      '</html>',
    ].join('\n')

    openPreviewWithSite()
    render(<PreviewOverlay />)

    const iframe = await screen.findByTestId('preview-iframe')
    const srcdoc = iframe.getAttribute('srcdoc') ?? ''

    // Internal link no longer navigates away to a blocked login page
    expect(srcdoc).toContain('href="#instatic-preview-nav-notice"')
    expect(srcdoc).toContain('data-preview-href="/about"')
    expect(srcdoc).not.toContain(' href="/about"')
    expect(srcdoc).not.toContain('target="_blank"')

    // Zero-script CSS :target notice is present in the document
    expect(srcdoc).toContain('id="instatic-preview-nav-notice"')
    expect(srcdoc).toContain('Link navigation is unavailable in Preview')
    expect(srcdoc).not.toContain('<script')

    // In-page anchor link is preserved
    expect(srcdoc).toContain('href="#details"')
  })
})
