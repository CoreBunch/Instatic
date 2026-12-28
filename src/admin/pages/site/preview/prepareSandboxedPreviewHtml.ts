/**
 * Prepares a runtime-preview HTML document for rendering inside a fully
 * sandboxed `<iframe sandbox="" srcDoc={...}>` on private / session-protected
 * installations.
 *
 * Because `sandbox=""` assigns an opaque origin (`null`), subresource requests
 * made by the iframe omit `SameSite=Lax` / `SameSite=Strict` session cookies.
 * On authenticated staging or private sites, those requests redirect to a login
 * page, leaving uploaded images broken, local `@font-face` fonts falling back
 * to system fonts, and internal links navigating into a frame-refused login
 * page.
 *
 * This helper runs in the authenticated editor context (which holds the user's
 * session) and:
 *   1. Fetches same-origin images, fonts, and stylesheets with
 *      `credentials: 'same-origin'` and embeds them as `data:` URIs / inline
 *      `<style>` blocks — requiring zero network requests from the sandboxed
 *      iframe and zero relaxation of `sandbox=""` or CSP.
 *   2. Rejects HTML responses (e.g. login redirects) so private error/login
 *      pages are never embedded as assets.
 *   3. Rewrites non-fragment `<a href>` links to a same-document CSS `:target`
 *      notice so clicking a link displays an explicit unsupported-navigation
 *      message without enabling scripts.
 */

import { isAbortError } from '@core/http'

const DEFAULT_MAX_ASSET_BYTES = 10 * 1024 * 1024
const DEFAULT_MAX_TOTAL_BYTES = 25 * 1024 * 1024
const PREVIEW_NAV_NOTICE_ID = 'instatic-preview-nav-notice'
const PREVIEW_NAV_DISMISS_ID = 'instatic-preview-nav-dismiss'

const CSS_URL_PATTERN = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)/gi
const SKIP_SCHEME_PATTERN = /^(?:data|blob|about|javascript|mailto|tel):/i
const DOCTYPE_PATTERN = /^\s*<!doctype\s+html>/i

const EXTENSION_MIME_MAP: Readonly<Record<string, string>> = {
  '.avif': 'image/avif',
  '.eot': 'application/vnd.ms-fontobject',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.otf': 'font/otf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

export interface PrepareSandboxedPreviewOptions {
  /** Base origin used to resolve relative URLs and restrict authenticated fetches. */
  origin?: string
  /** Optional custom fetch implementation (defaults to `globalThis.fetch`). */
  fetchFn?: typeof fetch
  /** Cancellation signal forwarded to asset fetches. */
  signal?: AbortSignal
  /** Maximum byte size per inlined asset. */
  maxAssetBytes?: number
  /** Maximum cumulative byte size of all inlined assets for a single preview. */
  maxTotalBytes?: number
}

function defaultOrigin(): string {
  if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
    return window.location.origin
  }
  return 'http://localhost'
}

function resolveSameOriginUrl(rawUrl: string, baseUrl: string, origin: string): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.startsWith('#') || SKIP_SCHEME_PATTERN.test(trimmed)) {
    return null
  }
  try {
    const resolved = new URL(trimmed, baseUrl)
    if (resolved.origin !== origin) return null
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null
    return resolved.href
  } catch {
    return null
  }
}

function parseMimeType(contentType: string | null): string {
  if (!contentType) return ''
  return contentType.split(';', 1)[0]?.trim().toLowerCase() ?? ''
}

function inferMimeFromUrl(url: string): string {
  try {
    const pathname = new URL(url).pathname.toLowerCase()
    const dot = pathname.lastIndexOf('.')
    if (dot >= 0) {
      const ext = pathname.slice(dot)
      const mapped = EXTENSION_MIME_MAP[ext]
      if (mapped) return mapped
    }
  } catch {
    // Fall through to default below.
  }
  return 'application/octet-stream'
}

function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
    const slice = bytes.subarray(offset, offset + CHUNK_SIZE)
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

interface AssetLoader {
  loadDataUrl: (resolvedUrl: string) => Promise<string | null>
  loadStylesheetText: (resolvedUrl: string) => Promise<string | null>
}

function createAssetLoader(options: {
  fetchFn: typeof fetch
  signal?: AbortSignal
  maxAssetBytes: number
  maxTotalBytes: number
}): AssetLoader {
  const dataUrlCache = new Map<string, Promise<string | null>>()
  const cssTextCache = new Map<string, Promise<string | null>>()
  let totalBytes = 0

  const loadDataUrl = (resolvedUrl: string): Promise<string | null> => {
    const existing = dataUrlCache.get(resolvedUrl)
    if (existing) return existing

    const task = (async (): Promise<string | null> => {
      if (options.signal?.aborted) {
        throw new DOMException('The operation was aborted.', 'AbortError')
      }
      let response: Response
      try {
        response = await options.fetchFn(resolvedUrl, {
          credentials: 'same-origin',
          signal: options.signal,
        })
      } catch (err) {
        if (options.signal?.aborted || isAbortError(err)) throw err
        return null
      }
      if (!response.ok) return null

      const mime = parseMimeType(response.headers.get('content-type'))
      if (mime === 'text/html' || mime === 'application/xhtml+xml') {
        return null
      }

      const buffer = await response.arrayBuffer()
      if (buffer.byteLength === 0 || buffer.byteLength > options.maxAssetBytes) {
        return null
      }
      if (totalBytes + buffer.byteLength > options.maxTotalBytes) {
        return null
      }
      totalBytes += buffer.byteLength

      const effectiveMime = mime && mime !== 'application/octet-stream'
        ? mime
        : inferMimeFromUrl(resolvedUrl)
      return `data:${effectiveMime};base64,${bytesToBase64(new Uint8Array(buffer))}`
    })()

    dataUrlCache.set(resolvedUrl, task)
    return task
  }

  const loadStylesheetText = (resolvedUrl: string): Promise<string | null> => {
    const existing = cssTextCache.get(resolvedUrl)
    if (existing) return existing

    const task = (async (): Promise<string | null> => {
      if (options.signal?.aborted) {
        throw new DOMException('The operation was aborted.', 'AbortError')
      }
      let response: Response
      try {
        response = await options.fetchFn(resolvedUrl, {
          credentials: 'same-origin',
          signal: options.signal,
        })
      } catch (err) {
        if (options.signal?.aborted || isAbortError(err)) throw err
        return null
      }
      if (!response.ok) return null

      const mime = parseMimeType(response.headers.get('content-type'))
      if (mime === 'text/html' || mime === 'application/xhtml+xml') {
        return null
      }
      if (mime && mime !== 'text/css' && mime !== 'text/plain') {
        return null
      }

      const text = await response.text()
      const byteLength = new TextEncoder().encode(text).byteLength
      if (byteLength > options.maxAssetBytes || totalBytes + byteLength > options.maxTotalBytes) {
        return null
      }
      totalBytes += byteLength
      return text
    })()

    cssTextCache.set(resolvedUrl, task)
    return task
  }

  return { loadDataUrl, loadStylesheetText }
}

async function rewriteCssUrls(
  cssText: string,
  baseUrl: string,
  origin: string,
  loader: AssetLoader,
  quote: '"' | "'" = '"',
): Promise<{ css: string; changed: boolean }> {
  const matches = [...cssText.matchAll(CSS_URL_PATTERN)]
  if (matches.length === 0) return { css: cssText, changed: false }

  const replacements = new Map<string, string>()
  for (const match of matches) {
    const rawUrl = match[1] ?? match[2] ?? match[3] ?? ''
    const resolved = resolveSameOriginUrl(rawUrl, baseUrl, origin)
    if (!resolved || replacements.has(resolved)) continue
    const dataUrl = await loader.loadDataUrl(resolved)
    if (dataUrl) {
      replacements.set(resolved, dataUrl)
    }
  }

  if (replacements.size === 0) return { css: cssText, changed: false }

  let changed = false
  const rewritten = cssText.replace(CSS_URL_PATTERN, (full, dq?: string, sq?: string, bare?: string) => {
    const rawUrl = dq ?? sq ?? bare ?? ''
    const resolved = resolveSameOriginUrl(rawUrl, baseUrl, origin)
    if (!resolved) return full
    const dataUrl = replacements.get(resolved)
    if (!dataUrl) return full
    changed = true
    return `url(${quote}${dataUrl}${quote})`
  })

  return { css: rewritten, changed }
}

async function rewriteSrcsetValue(
  srcset: string,
  baseUrl: string,
  origin: string,
  loader: AssetLoader,
): Promise<{ srcset: string; changed: boolean }> {
  const entries = srcset.split(',')
  let changed = false
  const rebuilt: string[] = []

  for (const entry of entries) {
    const trimmed = entry.trim()
    if (!trimmed) continue
    const firstSpace = trimmed.search(/\s/)
    const rawUrl = firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace)
    const descriptor = firstSpace === -1 ? '' : trimmed.slice(firstSpace).trim()

    const resolved = resolveSameOriginUrl(rawUrl, baseUrl, origin)
    if (resolved) {
      const dataUrl = await loader.loadDataUrl(resolved)
      if (dataUrl) {
        changed = true
        rebuilt.push(descriptor ? `${dataUrl} ${descriptor}` : dataUrl)
        continue
      }
    }
    rebuilt.push(trimmed)
  }

  return { srcset: rebuilt.join(', '), changed }
}

function rewriteNavigationLinks(doc: Document): boolean {
  let rewroteAnyLink = false
  const anchors = doc.querySelectorAll('a[href]')

  for (const anchor of anchors) {
    const href = anchor.getAttribute('href')?.trim() ?? ''
    if (!href || href.startsWith('#')) continue

    anchor.setAttribute('data-preview-href', href)
    anchor.setAttribute('href', `#${PREVIEW_NAV_NOTICE_ID}`)
    anchor.removeAttribute('target')
    if (!anchor.getAttribute('title')) {
      anchor.setAttribute('title', `Link navigation is unavailable in Preview (${href})`)
    }
    rewroteAnyLink = true
  }

  if (!rewroteAnyLink) return false

  if (!doc.getElementById(PREVIEW_NAV_NOTICE_ID)) {
    const style = doc.createElement('style')
    style.setAttribute('data-instatic-preview-nav-style', '')
    style.textContent = [
      `#${PREVIEW_NAV_DISMISS_ID} { position: fixed; top: 0; left: 0; width: 0; height: 0; overflow: hidden; }`,
      `#${PREVIEW_NAV_NOTICE_ID} {`,
      '  display: none;',
      '  position: fixed;',
      '  top: 16px;',
      '  left: 50%;',
      '  transform: translateX(-50%);',
      '  z-index: 2147483647;',
      '  max-width: min(560px, calc(100vw - 32px));',
      '  padding: 12px 16px;',
      '  gap: 12px;',
      '  align-items: center;',
      '  border-radius: 10px;',
      '  border: 1px solid rgba(255, 255, 255, 0.16);',
      '  background: rgba(17, 24, 39, 0.96);',
      '  color: #f9fafb;',
      '  font: 500 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;',
      '  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.35);',
      '}',
      `#${PREVIEW_NAV_NOTICE_ID}:target { display: flex; }`,
      `#${PREVIEW_NAV_NOTICE_ID} a {`,
      '  color: #93c5fd;',
      '  text-decoration: underline;',
      '  white-space: nowrap;',
      '  flex-shrink: 0;',
      '}',
    ].join('\n')
    doc.head?.appendChild(style)

    const dismissAnchor = doc.createElement('span')
    dismissAnchor.id = PREVIEW_NAV_DISMISS_ID
    dismissAnchor.setAttribute('aria-hidden', 'true')

    const notice = doc.createElement('div')
    notice.id = PREVIEW_NAV_NOTICE_ID
    notice.setAttribute('role', 'status')
    notice.setAttribute('aria-live', 'polite')

    const message = doc.createElement('span')
    message.textContent =
      'Link navigation is unavailable in Preview. Switch pages in the editor or open the live page to follow links.'

    const dismissLink = doc.createElement('a')
    dismissLink.setAttribute('href', `#${PREVIEW_NAV_DISMISS_ID}`)
    dismissLink.textContent = 'Dismiss'

    notice.appendChild(message)
    notice.appendChild(dismissLink)
    doc.body?.appendChild(dismissAnchor)
    doc.body?.appendChild(notice)
  }

  return true
}

export async function prepareSandboxedPreviewHtml(
  html: string,
  options: PrepareSandboxedPreviewOptions = {},
): Promise<string> {
  if (!html || typeof DOMParser === 'undefined') return html

  const origin = options.origin ?? defaultOrigin()
  const baseUrl = `${origin}/`
  const fetchFn = options.fetchFn ?? globalThis.fetch
  const loader = createAssetLoader({
    fetchFn,
    signal: options.signal,
    maxAssetBytes: options.maxAssetBytes ?? DEFAULT_MAX_ASSET_BYTES,
    maxTotalBytes: options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES,
  })

  const doc = new DOMParser().parseFromString(html, 'text/html')
  let mutated = false

  // 1. Inline same-origin linked stylesheets and resolve their relative url(...) assets.
  const stylesheetLinks = [...doc.querySelectorAll('link[href]')]
  for (const link of stylesheetLinks) {
    const rel = (link.getAttribute('rel') ?? '').toLowerCase().split(/\s+/)
    if (!rel.includes('stylesheet')) continue
    const href = link.getAttribute('href') ?? ''
    const resolvedHref = resolveSameOriginUrl(href, baseUrl, origin)
    if (!resolvedHref) continue

    const cssText = await loader.loadStylesheetText(resolvedHref)
    if (cssText === null) continue

    const rewritten = await rewriteCssUrls(cssText, resolvedHref, origin, loader, '"')
    const styleEl = doc.createElement('style')
    styleEl.setAttribute('data-preview-inlined-href', href)
    styleEl.textContent = rewritten.css.replace(/<\/style/gi, '<\\/style')
    link.replaceWith(styleEl)
    mutated = true
  }

  // 2. Rewrite same-origin url(...) inside inline <style> blocks (e.g. @font-face, background-image).
  const styleBlocks = [...doc.querySelectorAll('style')]
  for (const styleEl of styleBlocks) {
    if (styleEl.hasAttribute('data-preview-inlined-href')) continue
    const cssText = styleEl.textContent ?? ''
    if (!cssText.toLowerCase().includes('url(')) continue
    const rewritten = await rewriteCssUrls(cssText, baseUrl, origin, loader, '"')
    if (rewritten.changed) {
      styleEl.textContent = rewritten.css
      mutated = true
    }
  }

  // 3. Rewrite same-origin url(...) inside inline style="..." attributes.
  const styledElements = [...doc.querySelectorAll('[style]')]
  for (const el of styledElements) {
    const styleAttr = el.getAttribute('style') ?? ''
    if (!styleAttr.toLowerCase().includes('url(')) continue
    const rewritten = await rewriteCssUrls(styleAttr, baseUrl, origin, loader, "'")
    if (rewritten.changed) {
      el.setAttribute('style', rewritten.css)
      mutated = true
    }
  }

  // 4. Rewrite same-origin media attributes (img/source src & srcset, video poster, SVG image href).
  const srcElements = [...doc.querySelectorAll('img[src], source[src]')]
  for (const el of srcElements) {
    const resolved = resolveSameOriginUrl(el.getAttribute('src') ?? '', baseUrl, origin)
    if (!resolved) continue
    const dataUrl = await loader.loadDataUrl(resolved)
    if (dataUrl) {
      el.setAttribute('src', dataUrl)
      mutated = true
    }
  }

  const srcsetElements = [...doc.querySelectorAll('img[srcset], source[srcset]')]
  for (const el of srcsetElements) {
    const srcset = el.getAttribute('srcset') ?? ''
    if (!srcset.trim()) continue
    const rewritten = await rewriteSrcsetValue(srcset, baseUrl, origin, loader)
    if (rewritten.changed) {
      el.setAttribute('srcset', rewritten.srcset)
      mutated = true
    }
  }

  const posterElements = [...doc.querySelectorAll('video[poster]')]
  for (const el of posterElements) {
    const resolved = resolveSameOriginUrl(el.getAttribute('poster') ?? '', baseUrl, origin)
    if (!resolved) continue
    const dataUrl = await loader.loadDataUrl(resolved)
    if (dataUrl) {
      el.setAttribute('poster', dataUrl)
      mutated = true
    }
  }

  const svgImages = [...doc.querySelectorAll('image[href], image[xlink\\:href]')]
  for (const el of svgImages) {
    for (const attr of ['href', 'xlink:href']) {
      const raw = el.getAttribute(attr)
      if (!raw) continue
      const resolved = resolveSameOriginUrl(raw, baseUrl, origin)
      if (!resolved) continue
      const dataUrl = await loader.loadDataUrl(resolved)
      if (dataUrl) {
        el.setAttribute(attr, dataUrl)
        mutated = true
      }
    }
  }

  // 5. Rewrite non-fragment links to the zero-script unsupported-navigation notice.
  if (rewriteNavigationLinks(doc)) {
    mutated = true
  }

  if (!mutated) return html

  const hasDoctype = DOCTYPE_PATTERN.test(html)
  return `${hasDoctype ? '<!DOCTYPE html>\n' : ''}${doc.documentElement.outerHTML}`
}
