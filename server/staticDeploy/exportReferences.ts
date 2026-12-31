import { LLMS_DOCUMENT_PATH } from '@core/files/llmsDocument'
import { canonicalRenderQuery } from '../publish/loopPrefetch'
import { ExportError, safeRelativePath } from './paths'
import type { ReferenceKind } from './scan'

const ASSET = /^\/(?:_instatic\/(?:css|assets|module-js|runtime\/cache)|uploads)\//
const EXTENSION = /\.(?:css|m?js|json|map|webmanifest|ico|jpe?g|png|gif|webp|avif|svg|bmp|tiff?|woff2?|ttf|otf|eot|pdf|txt|xml|mp4|webm|ogv|mp3|ogg|wav|m4a|aac|wasm|vtt|glb|gltf|bin|ktx2)$/i

function assetFile(path: string) {
  if (
    (!ASSET.test(path) && !['/robots.txt', '/sitemap.xml', '/favicon.ico', '/' + LLMS_DOCUMENT_PATH].includes(path))
    || /^\/uploads\/published\//i.test(path)
    || (/^\/uploads\/plugins\//i.test(path) && !/^\/uploads\/plugins\/[^/]+\/[^/]+\/(?:frontend|assets)\//.test(path))
    || !EXTENSION.test(path)
  ) throw new ExportError(`Unsupported local resource or missing published page: ${path}`)
  return safeRelativePath(path.slice(1))
}

interface Reference {
  rel: string
  target: string
  kind: ReferenceKind
}

/**
 * Resolve relative dependencies at the *destination* origin. Only the local
 * path and query may reach the source. Keep their published spelling because
 * the runtime package router uses literal paths (including scoped @names).
 */
export function siteReferences(
  source: string, destination: string, pages: ReadonlyMap<string, string>, extras: readonly string[],
) {
  const queue: Reference[] = []
  function collectFrom(base: string) {
    const baseUrl = destination + base
    const context = new URL(baseUrl).pathname
    return (value: string, kind: ReferenceKind = 'asset') => {
      value = value.trim()
      if (!value || value.startsWith('#')) return
      const url = URL.parse(value, baseUrl)
      if (!url) throw new ExportError(`Invalid reference in ${context}`)
      if (url.origin === source && source !== destination) {
        throw new ExportError(`Absolute link to the private CMS in ${context}. Use a root-relative or public URL.`)
      }
      if (url.origin !== destination || !['https:', 'http:'].includes(url.protocol)) return
      if (url.username || url.password) throw new ExportError(`Credentials in a URL in ${context}`)
      let path: string
      try {
        path = decodeURIComponent(url.pathname)
      } catch (error) {
        throw new ExportError(`Invalid URL encoding in ${context}`, { cause: error })
      }
      if (/%2f|%5c/i.test(url.pathname)) throw new ExportError(`Encoded path separator in ${context}`)
      if (kind === 'link' && pages.has(path.replace(/\/$/, '') || '/')) {
        if (canonicalRenderQuery(url.searchParams)) throw new ExportError(`Server-side pagination in ${context}`)
        return
      }
      if (extras.includes(path)) return
      if (queue.length >= 100_000) throw new ExportError('Static export exceeds 100,000 references.')
      queue.push({ rel: assetFile(path), target: url.pathname + url.search, kind })
    }
  }
  return { queue, collectFrom }
}
