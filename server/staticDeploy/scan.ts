import { safeParseJson } from '@core/utils/jsonValidate'
import { Type } from '@core/utils/typeboxHelpers'
import { ExportError } from './paths'

export type ReferenceKind = 'asset' | 'icon' | 'link'
type Collect = (value: string, kind?: ReferenceKind) => void

const CSS_URL = /url\((?:\s*"([^"]*)"\s*|\s*'([^']*)'\s*|([^)]*))\)|@import\s+(?:"([^"]+)"|'([^']+)')/gi

export function scanCss(text: string, collect: Collect) {
  for (const match of text.matchAll(CSS_URL)) {
    const url = match.slice(1).find(part => part !== undefined)
    if (url) collect(url.trim())
  }
}

const js = new Bun.Transpiler({ loader: 'js' })

export function scanScript(text: string, collect: Collect, prefixes: ReadonlyMap<string, string>) {
  if (/\/(?:admin\/|_instatic\/(?:hole|loop|plugins\/|form|member|mcp|mail))/.test(text)) {
    throw new ExportError('A script requires the Instatic server at runtime.')
  }
  let imports
  try {
    imports = js.scanImports(text)
  } catch (error) {
    throw new ExportError('Could not inspect JavaScript dependencies.', { cause: error })
  }
  for (const { path } of imports) {
    if (/^(?:\.{1,2}\/|\/|https?:)/i.test(path)) {
      collect(path)
      continue
    }
    // Exact bare entries are collected with the import map. For a subpath
    // follow only the imported file, never the entire installed package.
    const name = path.match(/^(?:@[^/]+\/)?[^/]+\//)?.[0]
    const root = name && prefixes.get(name)
    if (root) collect(root + path.slice(name.length))
  }
}

const mapping = Type.Record(Type.String(), Type.String())
const ImportMapSchema = Type.Object({
  imports: Type.Optional(mapping),
  scopes: Type.Optional(Type.Record(Type.String(), mapping)),
})

function scanImportMap(text: string, collect: Collect, prefixes: Map<string, string>) {
  const parsed = safeParseJson(text, ImportMapSchema)
  if (!parsed.ok) throw new ExportError('Invalid import map')
  for (const entries of [parsed.value.imports ?? {}, ...Object.values(parsed.value.scopes ?? {})]) {
    for (const [name, url] of Object.entries(entries)) {
      if (!url.endsWith('/')) {
        collect(url)
        continue
      }
      // packageImportmap.ts pairs each entry point with a package prefix
      // under the site's single dependency-lock hash.
      const pkg = url.match(/^\/_instatic\/runtime\/cache\/[a-f0-9]{24}\/((?:@[\w.-]+\/)?[\w.-]+\/)$/)?.[1]
      if (name !== pkg || (prefixes.has(name) && prefixes.get(name) !== url)) {
        throw new ExportError('Unsupported or ambiguous import map directory prefix.')
      }
      prefixes.set(name, url)
    }
  }
}

/** Collect references without executing scripts or loading subresources. */
export function scanPage(document: Document, route: string, collect: Collect, prefixes: Map<string, string>) {
  const dynamic = document.querySelector('instatic-hole, form, base, iframe, object, embed, [data-instatic-loop-endpoint]')
  if (dynamic) throw new ExportError(`${route} contains an unsupported <${dynamic.localName}> element.`)

  let noindex = false
  for (const element of document.querySelectorAll('*')) {
    const attr = (name: string) => element.getAttribute(name) ?? ''
    const tag = element.localName
    for (const name of ['src', 'poster', 'data-src', 'data-poster']) {
      if (attr(name)) collect(attr(name))
    }
    for (const name of ['srcset', 'data-srcset', 'imagesrcset']) {
      // URLs may contain commas (especially data:). Descriptors end at the next comma.
      for (const item of attr(name).matchAll(/(?:^|,)\s*([^\s,]+(?:,[^\s,]+)*)(?:\s+[^,]*)?/g)) collect(item[1])
    }
    if (attr('style')) scanCss(attr('style'), collect)
    if (tag === 'style') scanCss(element.textContent, collect)
    if (tag === 'a' || tag === 'area') collect(attr('href'), 'link')
    if (tag === 'image' || tag === 'use') collect(attr('href') || attr('xlink:href'))
    if (tag === 'link') {
      const rel = attr('rel').toLowerCase().split(/\s+/)
      if (rel.some(v => ['stylesheet', 'preload', 'modulepreload', 'manifest'].includes(v))) collect(attr('href'))
      else if (rel.some(v => ['icon', 'shortcut', 'apple-touch-icon', 'mask-icon'].includes(v))) collect(attr('href'), 'icon')
    }
    if (tag === 'meta') {
      const name = (attr('property') || attr('name')).trim().toLowerCase()
      if (['og:image', 'og:image:url', 'twitter:image'].includes(name)) collect(attr('content'))
      if (['robots', 'googlebot', 'bingbot'].includes(name) && /\b(noindex|none)\b/i.test(attr('content'))) noindex = true
    }
    if (tag === 'script' && !attr('src')) {
      const type = attr('type').trim().toLowerCase()
      if (type === 'importmap') scanImportMap(element.textContent, collect, prefixes)
      else if (!type || type === 'module' || type.includes('javascript')) scanScript(element.textContent, collect, prefixes)
    }
  }
  return { noindex }
}
