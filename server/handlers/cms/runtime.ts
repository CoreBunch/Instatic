/**
 * Editor-side runtime endpoints — dependency resolution and live preview.
 *
 *   POST /admin/api/cms/runtime/dependencies/resolve — resolve a
 *        `package.json`-shaped payload into a `dependencyLock` object
 *        (gated by `runtime.dependencies`). Used when the editor wants to
 *        re-pin a site's npm dependencies.
 *
 *   POST /admin/api/cms/runtime/preview — build a single-page preview
 *        document (HTML + assets + diagnostics) for a given draft site
 *        (gated by `site.read`). Used by the visual builder's preview
 *        iframe. Read-floor capability is correct here: anyone who can
 *        open the site editor can preview the draft they posted.
 *
 *   POST /admin/api/cms/runtime/validate — compile every enabled draft
 *        script and return file/line diagnostics without publishing.
 *
 *        Both build the posted draft, so both go through the confined
 *        bundler (`buildConfinement.ts`), and a caller without
 *        `runtime.dependencies` builds against the site's saved dependency
 *        lock rather than the posted one.
 *
 *   GET  /admin/api/cms/runtime/canvas-stylesheets — the stylesheets that
 *        plugins add to published pages, resolved to CSS text for the
 *        editing canvas (gated by `site.read`, like the preview: anyone who
 *        can open the site editor sees the page the way visitors do).
 *
 * The preview and validate endpoints accept the draft site in the request body rather than
 * loading the persisted draft — preview must reflect unsaved edits.
 */
import type { DbClient } from '../../db/client'
import { requireCapability, userHasCapability } from '../../auth/authz'
import type { AuthUser } from '../../repositories/users'
import { getDraftSite } from '../../repositories/site'
import { resolveSiteDependencyLock } from '../../publish/runtime/dependencyResolver'
import { ensureRuntimeDependencyCache } from '../../publish/runtime/dependencyCache'
import { buildRuntimePackageImportmap } from '../../publish/runtime/packageImportmap'
import { buildRuntimePreviewDocument } from '../../publish/runtime/previewRuntime'
import { buildSiteRuntimeScripts } from '../../publish/runtime/bundleScripts'
import { collectCanvasPluginStylesheets } from '../../publish/canvasStylesheets'
import { validateSite, validatePages, validateVisualComponents, SiteValidationError } from '@core/persistence/validate'
import { isSafePackageName } from '@core/site-dependencies/packageNames'
import type { SitePackageJson } from '@core/site-dependencies/manifest'
import { normalizeSiteRuntimeConfig } from '@core/site-runtime'
import type { TemplateRenderDataContext } from '@core/templates/dynamicBindings'
import { registry } from '@core/module-engine'
import {
  parseVisualComponent,
  flattenVCToVirtualPage,
  parseVirtualVCPageId,
} from '@core/visualComponents'
import type { Page, SiteDocument, SiteShell } from '@core/page-tree'
import { badRequest, jsonResponse, methodNotAllowed, readValidatedBody } from '../../http'
import { Type } from '@core/utils/typeboxHelpers'
import { getErrorMessage } from '@core/utils/errorMessage'
import type { BranchScope } from '../../branches/scope'
import { draftLoopRowsFor } from '../../publish/loopPrefetch'
import type { CmsHandlerOptions } from './shared'

function runtimeDependencyMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const dependencies: Record<string, string> = {}
  for (const [rawName, rawVersion] of Object.entries(raw as Record<string, unknown>)) {
    const name = rawName.trim()
    const version = typeof rawVersion === 'string' ? rawVersion.trim() : ''
    if (!name || !version || !isSafePackageName(name)) continue
    dependencies[name] = version
  }
  return dependencies
}

/**
 * Resolve the page to render in the runtime preview.
 *
 * The pageId comes from the editor's canvas selector, which can be either a
 * real page (`site.pages`) or a synthetic virtual page for a Visual Component
 * being edited in VC canvas mode. The latter are encoded with the
 * `vc-virtual:<vcId>` prefix and synthesized on demand from
 * `site.visualComponents` so the publisher can render the VC tree through the
 * normal page pipeline.
 */
function resolvePreviewPage(site: SiteDocument, pageId: string): Page | null {
  const realPage = site.pages.find((candidate) => candidate.id === pageId)
  if (realPage) return realPage

  const vcId = parseVirtualVCPageId(pageId)
  if (vcId === null) return null

  const vc = site.visualComponents.find((candidate) => candidate.id === vcId)
  if (!vc) return null

  return flattenVCToVirtualPage(vc)
}

function runtimeRequestPackageJson(raw: unknown): SitePackageJson {
  const manifest = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {}
  return {
    dependencies: runtimeDependencyMap(manifest.dependencies),
    devDependencies: runtimeDependencyMap(manifest.devDependencies),
  }
}

function runtimeRequestSite(raw: Record<string, unknown>): SiteDocument {
  const shell: SiteShell = validateSite(raw)
  const rawPages = Array.isArray(raw.pages) ? raw.pages : []
  const rawVCs = Array.isArray(raw.visualComponents) ? raw.visualComponents : []
  const parsedVCs = rawVCs.flatMap((value) => {
    const visualComponent = parseVisualComponent(value)
    return visualComponent ? [visualComponent] : []
  })
  const visualComponents = validateVisualComponents(parsedVCs)
  const pages = validatePages(shell, rawPages, visualComponents, {
    storedVcIds: new Set(parsedVCs.map((visualComponent) => visualComponent.id)),
  })
  // Saved layouts are editor-only; script compilation never reads them.
  return { ...shell, pages, visualComponents, layouts: [] }
}

export const RuntimeDependencyBodySchema = Type.Object({ packageJson: Type.Unknown() })

export const RuntimeValidationBodySchema = Type.Object({
  site: Type.Record(Type.String(), Type.Unknown()),
})

export const RuntimePreviewBodySchema = Type.Object({
  pageId: Type.String(),
  breakpointId: Type.Optional(Type.String()),
  // templateContext is a complex TemplateRenderDataContext — unknown here, cast below
  templateContext: Type.Optional(Type.Unknown()),
  site: Type.Record(Type.String(), Type.Unknown()),
})

/**
 * The posted draft with the dependency lock this caller may build against.
 *
 * Building a draft installs its locked packages on the server. Choosing what
 * gets installed is what `runtime.dependencies` grants, so a caller without it
 * builds against the lock already saved for the site, whatever lock the
 * request carried. Their canvas still shows the site's real packages.
 */
async function withPermittedDependencyLock(
  site: SiteDocument,
  user: AuthUser,
  db: DbClient,
  scope: BranchScope,
): Promise<SiteDocument> {
  if (userHasCapability(user, 'runtime.dependencies')) return site
  const saved = await getDraftSite(db, scope)
  return {
    ...site,
    runtime: {
      ...normalizeSiteRuntimeConfig(site.runtime),
      dependencyLock: normalizeSiteRuntimeConfig(saved?.runtime).dependencyLock,
    },
  }
}

async function runtimeDependencyCache(site: SiteDocument) {
  const runtime = normalizeSiteRuntimeConfig(site.runtime)
  return Object.keys(runtime.dependencyLock.packages).length > 0
    ? await ensureRuntimeDependencyCache(runtime.dependencyLock)
    : undefined
}

export async function handleRuntimeRoutes(
  req: Request,
  db: DbClient,
  scope: BranchScope,
  options: CmsHandlerOptions = {},
): Promise<Response | null> {
  const url = new URL(req.url)

  if (url.pathname === '/admin/api/cms/runtime/canvas-stylesheets') {
    const user = await requireCapability(req, db, 'site.read')
    if (user instanceof Response) return user
    if (req.method !== 'GET') return methodNotAllowed()
    return jsonResponse({
      stylesheets: await collectCanvasPluginStylesheets(db, options.uploadsDir),
    })
  }

  if (url.pathname === '/admin/api/cms/runtime/dependencies/resolve') {
    const user = await requireCapability(req, db, 'runtime.dependencies')
    if (user instanceof Response) return user
    if (req.method !== 'POST') return methodNotAllowed()

    const body = await readValidatedBody(req, RuntimeDependencyBodySchema)
    if (!body) return badRequest('Invalid request body')
    try {
      const packageJson = runtimeRequestPackageJson(body.packageJson)
      const dependencyLock = await resolveSiteDependencyLock(packageJson)
      // Run the install + importmap build inline so the editor's iframe
      // sandbox has a usable map as soon as the user clicks "Resolve".
      // The cache is content-addressed by lock hash, so repeated resolves
      // of the same lock fast-path on the sentinel-file check inside
      // `ensureRuntimeDependencyCache` — no real-world cost.
      let packageImportmap: Awaited<ReturnType<typeof buildRuntimePackageImportmap>> = null
      if (Object.keys(dependencyLock.packages).length > 0) {
        try {
          const cache = await ensureRuntimeDependencyCache(dependencyLock)
          packageImportmap = await buildRuntimePackageImportmap(dependencyLock, cache)
        } catch (err) {
          // Lock resolution succeeded but install / importmap build did
          // not. Surface a warning in the log; the editor still gets the
          // lock so the dep list updates, but iframe previews will defer
          // until the user retries. Failing the whole request here would
          // block the dependency-panel UI on a recoverable error.
          console.warn('[runtime/dependencies/resolve] importmap build skipped:', err)
        }
      }
      return jsonResponse({
        dependencyLock,
        ...(packageImportmap
          ? {
              packageImportmap: {
                imports: packageImportmap.importmap.imports,
                lockHash: packageImportmap.lockHash,
              },
            }
          : {}),
      })
    } catch (err) {
      return badRequest(getErrorMessage(err, 'Runtime dependency resolution failed'))
    }
  }

  if (url.pathname === '/admin/api/cms/runtime/validate') {
    const user = await requireCapability(req, db, 'site.read')
    if (user instanceof Response) return user
    if (req.method !== 'POST') return methodNotAllowed()

    const body = await readValidatedBody(req, RuntimeValidationBodySchema)
    if (!body) return badRequest('Invalid request body')

    try {
      const site = await withPermittedDependencyLock(runtimeRequestSite(body.site), user, db, scope)
      const build = await buildSiteRuntimeScripts({
        site,
        target: 'publish',
        assetBasePath: '/_instatic/runtime-validation/',
        dependencyCache: await runtimeDependencyCache(site),
        scriptSelection: 'all-enabled',
      })
      return jsonResponse({ diagnostics: build.diagnostics })
    } catch (err) {
      if (err instanceof SiteValidationError) return badRequest(err.message)
      return badRequest(getErrorMessage(err, 'Runtime script validation failed'))
    }
  }

  if (url.pathname === '/admin/api/cms/runtime/preview') {
    // Preview is a render — the right gate is the read floor for the site
    // editor, not page-metadata edit. A Designer holding `site.style.edit`
    // (and therefore `site.read`) needs to use the preview iframe even
    // though they don't have `pages.edit`. See A4 in the capabilities
    // review.
    const user = await requireCapability(req, db, 'site.read')
    if (user instanceof Response) return user
    if (req.method !== 'POST') return methodNotAllowed()

    const body = await readValidatedBody(req, RuntimePreviewBodySchema)
    if (!body) return badRequest('Invalid request body')
    const pageId = body.pageId.trim()
    const breakpointId = body.breakpointId?.trim() || undefined
    // TemplateRenderDataContext has deep-nested types that can't be modelled in
    // TypeBox without mirroring the full interface — pass through as-is.
    const templateContext = body.templateContext as TemplateRenderDataContext | undefined
    if (!pageId) return badRequest('Missing pageId')

    try {
      const site = await withPermittedDependencyLock(runtimeRequestSite(body.site), user, db, scope)
      const page = resolvePreviewPage(site, pageId)
      if (!page) return jsonResponse({ error: 'Page not found' }, { status: 404 })

      const preview = await buildRuntimePreviewDocument({
        site,
        page,
        registry,
        assetBasePath: '/_instatic/preview/runtime/',
        dependencyCache: await runtimeDependencyCache(site),
        breakpointId,
        templateContext,
        db,
        // Loops on the canvas read the rows of the branch being edited. The
        // page comes from the request and can bind any table, so the rows
        // follow what this caller may open: published on main, drafts off it.
        loopRows: await draftLoopRowsFor(db, scope, user),
      })

      return jsonResponse({
        html: preview.html,
        assets: preview.files.map((file) => ({
          path: file.path,
          publicPath: file.publicPath,
          content: file.content,
          contentType: file.contentType,
        })),
        runtimeAssets: preview.runtimeAssets,
        diagnostics: preview.diagnostics,
      })
    } catch (err) {
      if (err instanceof SiteValidationError) return badRequest(err.message)
      return badRequest(getErrorMessage(err, 'Runtime preview build failed'))
    }
  }

  return null
}
