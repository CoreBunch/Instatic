/**
 * Branch preview rendering — the public site as a branch's DRAFT would show
 * it, for visitors carrying a valid preview cookie.
 *
 * Mirrors the editor's own runtime preview rather than the publish path: the
 * page (or entry template) is composed from the branch's draft rows, loops
 * read the branch, runtime scripts are bundled on demand and served from
 * memory, CSS is inlined, and no publish hook fires. Nothing here touches
 * the published snapshots, the render caches, or the disk slots — a preview
 * is a render, never a publish.
 *
 * Rendered documents are `no-store` and `noindex`. Reviewers get a branch
 * banner. CLI visitor checks apply signed-out access rules.
 */
import '../../src/modules/base'
import '@core/loops/sources'
import { createHash } from 'node:crypto'
import { registry } from '@core/module-engine'
import { escapeHtml } from '@core/html-sanitize'
import { publishPage, type DocumentMetaOverride, type PublishedRuntimePackageImportmap } from '@core/publisher'
import {
  buildPageFrame,
  buildRouteFrame,
  composeTemplateChain,
  isTemplatePage,
  normalizeRouteBase,
  resolveTemplateChain,
  type TemplateRenderDataContext,
} from '@core/templates'
import { closedContentFor, decideAccess, draftAccessIndex, pageRouteRules, rowRouteRules } from './accessGate'
import { jsonResponse } from '../http'
import { sourceRequestFor, type LoopRequestScope } from './loopSourceRequest'
import { normalizeSiteRuntimeConfig } from '@core/site-runtime'
import { readEntrySeoOverride, readFeaturedMediaCell } from '@core/data/cells'
import type { DataRow, DataTable, PublishedDataRow } from '@core/data/schemas'
import type { Page, SiteDocument } from '@core/page-tree'
import { canonicalJson } from '@core/utils/canonicalJson'
import type { DbClient } from '../db/client'
import type { BranchScope } from '../branches/scope'
import { BRANCH_PREVIEW_EXIT_PATH } from '../branches/previewLinks'
import { getBranch } from '../repositories/branches'
import { getDataRowBySlug, listDataTables } from '../repositories/data'
import { getDraftSiteDocument } from '../repositories/publish'
import { buildPublishedSiteModuleJsMap, resolveModuleScripts } from './moduleJsBundle'
import { applyPublishedHtmlPipeline } from './publishedHtmlPipeline'
import { draftLoopRowsFor, prefetchLoopData, publishedDataRowToEntryItem } from './loopPrefetch'
import { loadReadableTable, seesOnlyOwnRows, type DataPrincipal } from '../auth/dataAccess'
import { LOOP_RUNTIME_VERSION } from './loopRuntime'
import { prefetchMediaAssets } from './mediaPrefetch'
import { contentRouteFromPath, publicSlugFromPath } from './publicRouter'
import { buildSiteRuntimeScripts } from './runtime/bundleScripts'
import { ensureRuntimeDependencyCache } from './runtime/dependencyCache'
import { buildRuntimePackageImportmap, serializeImportmapForCsp } from './runtime/packageImportmap'
import { hasPreviewBuild, previewAssetBasePath, rememberPreviewBuild } from './branchPreviewAssets'

interface ResolvedPreview {
  merged: Page
  /** The page whose scripts run — the routed page, or the entry template. */
  scriptPage: Page
  entryTableId?: string
  templateContext: TemplateRenderDataContext
  /** An entry's SEO title and description; they reach the head only. */
  documentMeta?: DocumentMetaOverride
}

/**
 * A draft row in the shape the entry-template renderer expects. Draft rows
 * have no published version: the version number is 0 and the publish
 * timestamps fall back to the row's own.
 */
async function draftRowAsPublished(db: DbClient, row: DataRow, table: DataTable): Promise<PublishedDataRow> {
  const featuredMediaId = readFeaturedMediaCell(row.cells)
  let featuredMediaPath: string | null = null
  if (featuredMediaId) {
    const { rows } = await db<{ public_path: string }>`
      select public_path from media_assets where id = ${featuredMediaId} limit 1
    `
    featuredMediaPath = rows[0]?.public_path ?? null
  }
  const publisher = row.publishedBy ?? row.updatedBy
  return {
    id: row.id,
    rowId: row.id,
    tableId: table.id,
    tableSlug: table.slug,
    tableKind: table.kind,
    tableRouteBase: table.routeBase,
    versionNumber: 0,
    cells: row.cells,
    slug: row.slug,
    featuredMediaId,
    featuredMediaPath,
    authorUserId: row.authorUserId,
    authorName: row.author?.displayName ?? null,
    authorRoleSlug: row.author?.roleSlug ?? null,
    authorRoleName: row.author?.roleName ?? null,
    publishedByUserId: publisher?.id ?? null,
    publishedByName: publisher?.displayName ?? null,
    publishedByRoleSlug: publisher?.roleSlug ?? null,
    publishedByRoleName: publisher?.roleName ?? null,
    publishedAt: row.publishedAt ?? row.updatedAt,
    createdAt: row.createdAt,
  }
}

async function resolvePreview(
  db: DbClient,
  scope: BranchScope,
  site: SiteDocument,
  url: URL,
  draftTables?: DataTable[],
): Promise<ResolvedPreview | null> {
  const slug = publicSlugFromPath(url.pathname)
  const page = site.pages.find((candidate) => candidate.slug === slug && !isTemplatePage(candidate))
  if (page) {
    const chain = resolveTemplateChain(site, { kind: 'page' })
    return {
      merged: composeTemplateChain(chain, { kind: 'page', page }),
      scriptPage: page,
      // `{page.*}` names the served page, not the layout the tree is keyed by.
      templateContext: { entryStack: [], page: buildPageFrame(page), route: buildRouteFrame(url.toString()) },
    }
  }

  const route = contentRouteFromPath(url.pathname)
  if (!route) return null
  const routeBase = normalizeRouteBase(route.tableRouteBase)
  const tables = draftTables ?? await listDataTables(db, scope)
  const table = tables.find((candidate) => normalizeRouteBase(candidate.routeBase) === routeBase)
  if (!table) return null
  const row = await getDataRowBySlug(db, scope, table.id, route.rowSlug)
  if (!row) return null

  const chain = resolveTemplateChain(site, { kind: 'entry', tableSlug: table.slug })
  if (chain.length === 0) return null
  const merged = composeTemplateChain(chain, { kind: 'entry' })
  if (typeof row.cells.title === 'string') merged.title = row.cells.title
  const published = await draftRowAsPublished(db, row, table)
  return {
    merged,
    entryTableId: table.id,
    scriptPage: chain[chain.length - 1] ?? merged,
    templateContext: {
      entryStack: [await publishedDataRowToEntryItem(db, published, table.fields)],
      route: buildRouteFrame(url.toString()),
    },
    documentMeta: readEntrySeoOverride(row.cells),
  }
}

/**
 * Bundle the page's runtime scripts, reusing a build whose inputs are
 * unchanged. The build id hashes everything the bundle is made from: the
 * site runtime config, the page, the dependency lock and manifest, and the
 * source of every script file (any of them can be imported by an entry
 * script). Editing a script on the branch mints a new build on the next
 * view; editing a stylesheet or a doc does not.
 */
export async function buildPreviewRuntime(site: SiteDocument, page: Page) {
  const runtime = normalizeSiteRuntimeConfig(site.runtime)
  const dependencyCache = Object.keys(runtime.dependencyLock.packages).length > 0
    ? await ensureRuntimeDependencyCache(runtime.dependencyLock)
    : undefined
  const scriptSources = site.files
    .filter((file) => file.type === 'script')
    .map((file) => ({ id: file.id, path: file.path, content: file.content ?? null }))
  const buildId = createHash('sha256')
    .update(canonicalJson({
      runtime: site.runtime,
      page,
      lock: dependencyCache?.hash ?? null,
      packageJson: site.packageJson ?? null,
      scriptSources,
    }))
    .digest('hex')
    .slice(0, 24)
  const assetBasePath = previewAssetBasePath(buildId)
  const build = await buildSiteRuntimeScripts({
    site,
    page,
    target: 'publish',
    assetBasePath,
    dependencyCache,
  })
  if (!hasPreviewBuild(buildId)) rememberPreviewBuild(buildId, build.files)

  let runtimePackageImportmap: PublishedRuntimePackageImportmap | undefined
  if (dependencyCache) {
    const built = await buildRuntimePackageImportmap(runtime.dependencyLock, dependencyCache)
    if (built) {
      const serialized = await serializeImportmapForCsp(built.importmap)
      runtimePackageImportmap = { body: serialized.body, sha256: serialized.sha256 }
    }
  }
  return { runtimeAssets: build.runtimeAssets, runtimePackageImportmap }
}

function previewBanner(branchName: string): string {
  return (
    `<div id="instatic-branch-preview" role="status" ` +
    `style="position:fixed;left:0;right:0;bottom:0;z-index:2147483647;display:flex;align-items:center;` +
    `justify-content:center;gap:12px;padding:10px 16px;background:#111;color:#fff;` +
    `font:600 13px/1.4 system-ui,sans-serif">` +
    `<span>Previewing branch <strong>${escapeHtml(branchName)}</strong> — not live</span>` +
    `<a href="${BRANCH_PREVIEW_EXIT_PATH}" style="color:#9ecbff">Exit preview</a>` +
    `</div>`
  )
}

/**
 * Render `url` from the branch's draft, or null when the branch has nothing
 * at that path (the dispatcher then serves the 404 page).
 */
export async function renderBranchPreview(
  db: DbClient,
  branchId: string,
  url: URL,
  audience: 'reviewer' | 'signed-out' = 'reviewer',
  /** The signed-in admin the render is for; absent for a preview link, which shows the whole draft. */
  reader?: DataPrincipal,
): Promise<Response | null> {
  const scope: BranchScope = { branchId }
  const [branch, site] = await Promise.all([getBranch(db, branchId), getDraftSiteDocument(db, scope)])
  if (!branch || !site) return null
  const tables = audience === 'signed-out' ? await listDataTables(db, scope) : undefined
  const resolved = await resolvePreview(db, scope, site, url, tables)
  if (!resolved) return null

  const { merged, scriptPage, templateContext, documentMeta } = resolved
  let closed
  if (tables) {
    const index = await draftAccessIndex(db, site.pages, tables)
    const rules = resolved.entryTableId ? rowRouteRules(index, resolved.entryTableId, url.pathname)
      : pageRouteRules(index, scriptPage, url.pathname)
    const decision = await decideAccess(rules)
    if (decision === 'hide') return null
    if (decision !== 'allow') return jsonResponse({ error: 'Member sign-in required for this branch route' }, { status: 403 })
    closed = closedContentFor(index, null)
  }
  // Draft rows, of the entry and of every table the loops bind, follow what
  // the reader may open. The entry is a draft row of this branch, so its own
  // table decides, as it does for the row's data route.
  if (reader && resolved.entryTableId) {
    const entryTable = await loadReadableTable(db, scope, resolved.entryTableId, reader)
    if (!entryTable || seesOnlyOwnRows(reader)) return null
  }
  const readerRows = reader ? await draftLoopRowsFor(db, scope, reader) : undefined
  const { runtimeAssets, runtimePackageImportmap } = await buildPreviewRuntime(site, scriptPage)
  // A preview is one uncached render with the request in hand, so
  // request-dependent nodes resolve inline instead of becoming holes that
  // the hole endpoint would hydrate from main's published data.
  const segments = url.pathname.split('/').filter(Boolean)
  // No visitor in the scope: a preview is for a signed-in admin, so a
  // per-visitor source is told nobody is signed in to the site.
  const requestScope: LoopRequestScope = {
    base: {
      query: Object.fromEntries(url.searchParams),
      path: url.pathname,
      slug: segments.length > 0 ? decodeURIComponent(segments[segments.length - 1]!) : null,
    },
  }
  const loopData = await prefetchLoopData(merged, site, db, url, {
    branchId,
    ...readerRows,
    // The members-only pages of the branch's draft and of the published site both stay out.
    closed: closed && readerRows?.closed
      ? { tableIds: closed.tableIds, pageSlugs: new Set([...closed.pageSlugs, ...readerRows.closed.pageSlugs]) }
      : (closed ?? readerRows?.closed),
    requestFor: (source) => sourceRequestFor(source, requestScope),
  })
  const mediaAssets = await prefetchMediaAssets(merged, site, registry, db, { templateContext, loopData })
  const rendered = publishPage(merged, site, registry, {
    templateContext: audience === 'signed-out' ? { ...templateContext, member: null } : templateContext,
    ...(documentMeta ? { documentMeta } : {}),
    runtimeAssets,
    runtimePackageImportmap,
    loopData,
    mediaAssets,
    dynamicNodes: 'inline',
    loopRuntimeVersion: LOOP_RUNTIME_VERSION,
  })
  // The same pipeline as a published page (plugin frontend assets, form
  // tokens, module scripts), so a form or a plugin's client script works on
  // the preview too. Marked as a preview: plugin `publish.html` filters are
  // not handed unpublished work. The banner goes in last.
  const moduleJsMap = buildPublishedSiteModuleJsMap(site, registry)
  const finalHtml = await applyPublishedHtmlPipeline(
    {
      html: rendered.html,
      pageId: merged.id,
      slug: merged.slug,
      path: url.pathname,
      siteId: site.id,
      moduleScripts: resolveModuleScripts(rendered.jsModuleIds, moduleJsMap),
    },
    db,
    'preview',
  )
  const banner = audience === 'reviewer' ? previewBanner(branch.name) : ''
  // A function replacement: a `$` in the branch name must not be read as a
  // replacement pattern.
  const html = finalHtml.includes('</body>')
    ? finalHtml.replace('</body>', () => `${banner}</body>`)
    : `${finalHtml}${banner}`

  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex',
    },
  })
}
