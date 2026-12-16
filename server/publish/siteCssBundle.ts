/**
 * Site CSS bundle — server-side builder.
 *
 * Builds the three external CSS files served at `/_instatic/css/<filename>` for
 * every published page. See `src/core/publisher/siteCssBundle.ts` for the type
 * definitions and the cache strategy rationale (hashed filenames + immutable
 * cache headers).
 *
 * This file lives under `server/cms/` because it depends on `node:crypto` for
 * content hashing — that import is unavailable in the editor's app build, so
 * the implementation is server-only.
 *
 * Two entry points, two cost profiles:
 *
 * - `buildSiteCssBundle` rebuilds all four files from scratch. The `framework`
 *   file requires walking EVERY page's node tree (`collectSiteModuleAssets` in
 *   `siteModuleAssets.ts`) to harvest module CSS — work that scales with
 *   whole-site size, not the rendered page. Callers that pass draft / arbitrary sites at the live
 *   publish version (preview, AI render, the CSS-route fallback) use this:
 *   memoising across them would cross-contaminate unpublished content.
 *
 * - `buildPublishedSiteCssBundle` is the hot path for the published-snapshot
 *   renderer (`publicRenderer.ts`). There the site content is fixed for a
 *   given publish version, so the three page-invariant files (reset /
 *   framework / style) are memoised by `publishVersion` and reused across
 *   every render at that version — the expensive all-pages walk runs once per
 *   publish, not once per request. Only `userStyles` (page-scoped) is rebuilt
 *   per call. The memo is invalidated automatically by `bumpPublishVersion()`.
 */

import { createHash } from 'node:crypto'
import type { Page, SiteDocument } from '@core/page-tree'
import type { IModuleRegistry } from '@core/module-engine'
import {
  PUBLISHER_RESET_CSS,
  collectClassCSS,
  collectSiteStyleBackgroundImagePaths,
  buildSiteFrameworkCss,
  collectUserStylesheetCss,
} from '@core/publisher'
import type {
  CssBundleFile,
  ResponsiveCssOptions,
  SiteCssBundle,
  SiteCssBundleId,
} from '@core/publisher'
import { collectSiteModuleAssets } from './siteModuleAssets'
import { getPublishVersion, registerVersionedCacheReset } from './publishState'

/**
 * The three page-invariant bundle files: they depend only on `site` + registry,
 * never on the page being rendered. `userStyles` is excluded — it is page-scoped.
 */
type PageInvariantBundles = Pick<SiteCssBundle, 'reset' | 'framework' | 'style'>

/**
 * Build the four site CSS files from a `SiteDocument`.
 *
 * `reset`, `framework`, and `style` are page-invariant — they depend only on
 * the site + registry. `userStyles` is page-scoped: each stylesheet's
 * `SiteStyleRuntimeConfig` decides whether it targets `page`, and `priority`
 * orders the cascade. Passing different pages therefore yields different
 * `userStyles` content (and hash); omitting `page` includes every enabled
 * stylesheet (authoring/export view).
 *
 * Determinism + content-hashed filenames mean two calls with the same inputs
 * always return identical filenames. This rebuilds all four files every call;
 * the published-render hot path uses `buildPublishedSiteCssBundle` instead,
 * which memoises the page-invariant trio by publish version + site object.
 */
export function buildSiteCssBundle(
  site: SiteDocument,
  registry: IModuleRegistry,
  page?: Page,
  options: ResponsiveCssOptions = {},
): SiteCssBundle {
  return {
    ...computePageInvariantBundles(site, registry, options),
    userStyles: makeBundleFile('userStyles', collectUserStylesheetCss(site, page)),
  }
}

/**
 * Published-render variant of `buildSiteCssBundle`. Memoises the three
 * page-invariant files (reset / framework / style) by `publishVersion`, so
 * the O(all-pages) module-CSS walk runs once per publish version instead of
 * once per render. Only `userStyles` is rebuilt per call (it is page-scoped).
 *
 * Memo key = publish version ALONE. The published site content is fixed for a
 * given version: `publishDraftSite` is the only snapshot writer and it bumps
 * the version right after committing, and incremental row publishes never
 * write the site document (they bump too, which just re-primes the memo with
 * identical content). The publish-time bake renders the NEXT version's content
 * before the bump, so it passes `nextPublishVersion` explicitly — its entries
 * can never collide with pre-publish renders at the old version.
 *
 * Safe ONLY for published-snapshot content. Callers that pass draft /
 * arbitrary sites (preview, AI render) must use `buildSiteCssBundle` —
 * sharing a render-path cache across them would serve stale CSS.
 */
export function buildPublishedSiteCssBundle(
  site: SiteDocument,
  registry: IModuleRegistry,
  page?: Page,
  publishVersion: number = getPublishVersion(),
  options: ResponsiveCssOptions = {},
): SiteCssBundle {
  return {
    ...memoizedPageInvariantBundles(site, registry, publishVersion, options),
    userStyles: makeBundleFile('userStyles', collectUserStylesheetCss(site, page)),
  }
}

/**
 * Cascade layers for the CMS's own baseline CSS, lowest priority first.
 *
 * Unlayered CSS beats every cascade layer, regardless of specificity or source
 * order. Emitting `reset` and `framework` unlayered therefore made them
 * outrank any imported stylesheet that uses `@layer` — which is every Tailwind
 * v4 build, whose entire output is wrapped in `@layer theme/base/utilities/…`.
 * A site imported through the Site Import wizard rendered with the CMS's own
 * tokens (`--primary`, font stack, layout defaults) silently overriding the
 * imported design, while the imported CSS shipped intact but inert.
 *
 * Naming these layers puts the baseline below imported CSS. Order within the
 * document follows first appearance, and `reset` is the first stylesheet on
 * the page, so the declaration below fixes the order for both.
 *
 * Deliberately NOT layered: `style` (author-authored class CSS from the
 * Styles panel + import). Those are explicit authoring decisions and stay
 * unlayered so they keep winning over both the baseline and imported sheets.
 */
const BASELINE_LAYERS = { reset: 'instatic-reset', framework: 'instatic-framework' } as const

/** `@layer a, b;` — fixes relative order before either layer is populated. */
const BASELINE_LAYER_ORDER = `@layer ${BASELINE_LAYERS.reset}, ${BASELINE_LAYERS.framework};`

/**
 * Wrap a CSS body in a named cascade layer. Empty bodies still emit the block
 * so the layer is registered in the document's layer order either way.
 */
function inCascadeLayer(layer: string, css: string): string {
  return `@layer ${layer} {\n${css}\n}`
}

/** Build the three page-invariant bundle files from scratch. */
function computePageInvariantBundles(
  site: SiteDocument,
  registry: IModuleRegistry,
  options: ResponsiveCssOptions,
): PageInvariantBundles {
  return {
    reset: makeBundleFile(
      'reset',
      `${BASELINE_LAYER_ORDER}\n${inCascadeLayer(BASELINE_LAYERS.reset, PUBLISHER_RESET_CSS)}`,
    ),
    framework: makeBundleFile(
      'framework',
      inCascadeLayer(BASELINE_LAYERS.framework, buildFrameworkCss(site, registry)),
    ),
    style: makeBundleFile('style', collectClassCSS(site, registry, options)),
  }
}

// Page-invariant bundle memo, keyed by publish version. A bump invalidates it
// (the next read sees a new version → recompute), so a content change can never
// serve stale framework/style CSS. Registered with the shared test-reset hook.
//
// Deliberately NOT keyed on the site object: every consumer loads the snapshot
// fresh (DB JSON parse per query), so an identity key would never hit — that
// was exactly the bug that made every Layer B miss re-walk the whole site.
let pageInvariantCache: { version: number; mediaSignature: string; bundles: PageInvariantBundles } | null = null
registerVersionedCacheReset(() => {
  pageInvariantCache = null
})

/**
 * Return the page-invariant bundles for `version`, computing them once and
 * reusing the cached files on later renders of the same publish version.
 */
function memoizedPageInvariantBundles(
  site: SiteDocument,
  registry: IModuleRegistry,
  version: number,
  options: ResponsiveCssOptions,
): PageInvariantBundles {
  const mediaSignature = styleMediaSignature(site, options)
  if (pageInvariantCache && pageInvariantCache.version === version && pageInvariantCache.mediaSignature === mediaSignature) {
    return pageInvariantCache.bundles
  }
  const bundles = computePageInvariantBundles(site, registry, options)
  pageInvariantCache = { version, mediaSignature, bundles }
  return bundles
}

function styleMediaSignature(site: SiteDocument, options: ResponsiveCssOptions): string {
  if (!options.mediaAssets || options.mediaAssets.size === 0) return ''
  const paths = collectSiteStyleBackgroundImagePaths(site)
  if (paths.size === 0) return ''

  const parts: string[] = []
  for (const path of [...paths].sort()) {
    const media = options.mediaAssets.get(path)
    if (!media || media.variants.length === 0) continue
    parts.push(`${path}=${media.variants.map((v) => `${v.width}:${v.path}`).join('|')}`)
  }
  return parts.join(';')
}

/**
 * Build the `framework.css` body: site-wide platform CSS plus any plugin
 * module CSS used anywhere on the site.
 */
function buildFrameworkCss(site: SiteDocument, registry: IModuleRegistry): string {
  const frameworkCss = buildSiteFrameworkCss(site)
  const moduleCss = Array.from(collectSiteModuleAssets(site, registry).cssMap.values()).join('\n')
  return [frameworkCss, moduleCss].filter(Boolean).join('\n')
}

/**
 * Wrap a CSS body in a `CssBundleFile`. The hash is content-derived so
 * filenames are stable across servers, processes, and process restarts —
 * good for CDN cache reuse.
 *
 * 12-hex-char SHA-256 prefix = 48 bits of entropy ≈ 2.8e14 distinct values.
 * Collision-free for any realistic CMS site count.
 */
function makeBundleFile(
  bundle: SiteCssBundleId,
  content: string,
): CssBundleFile {
  const hash = createHash('sha256').update(content).digest('hex').slice(0, 12)
  return {
    bundle,
    filename: `${bundle}-${hash}.css`,
    hash,
    content,
  }
}
