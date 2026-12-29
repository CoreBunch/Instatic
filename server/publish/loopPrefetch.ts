/**
 * Server-side loop pre-fetch.
 *
 * Walks a page tree, finds every `base.loop` node, dispatches to the
 * registered LoopEntitySource's `fetch()`, and returns a map keyed by
 * loop nodeId → fetched items + pagination metadata. The publisher's
 * loop interceptor then reads from this map without performing any I/O.
 *
 * Pre-fetching all loop data up front means the renderer stays a pure
 * synchronous walk and CSS dedup keeps working unchanged.
 */

import type { Page, PageNode, SiteDocument } from '@core/page-tree'
import type {
  ClosedContent,
  LoopFetchResult,
  LoopItem,
  PrefetchedLoopEntitySource,
  SourceFetchContext,
  SourceRequestContext,
} from '@core/loops/types'
import { loopSourceRegistry } from '@core/loops/registry'
import { firstImagePathFromMarkdown } from '@core/markdown/renderMarkdown'
import { normalizeRouteBase } from '@core/templates/templateMatching'
import { publicDataUserFromParts } from '@core/data/publicDataUser'
import type { DataField, DataRowCells, DataTable, PublishedDataRow } from '@core/data/schemas'
import { collectMediaIds, resolveLoopDirection, resolveMediaIdsToPaths, resolvedMediaOverlay, type LoopDirection } from '@core/loops'
import type { DbClient } from '../db/client'
import { canReadTable, canSeeEveryDraftRow, seesOnlyOwnRows, type DataPrincipal } from '../auth/dataAccess'
import { isMainScope, MAIN_SCOPE, type BranchScope } from '../branches/scope'
import { listDataTables } from '../repositories/data/tables'
import { closedContentFor, getAccessIndex } from './accessGate'
import { getPublishVersion } from './publishState'
import { getLatestPublishedSiteSnapshot } from '../repositories/publish'
import { resolveTemplateChain } from '@core/templates'
import { walkRenderTree } from './renderTreeWalk'

/**
 * Resolved loop data for a single loop node on a page.
 *
 * `pageNumber` is 1-indexed. `hasMore` enables the infinite-loading
 * sentinel; `totalItems` powers the future numeric paginator block.
 */
interface ResolvedLoopData extends LoopFetchResult {
  pageNumber: number
  hasMore: boolean
}

type LoopDataMap = Map<string, ResolvedLoopData>

/**
 * Seed the publisher's entry stack with one frame representing the row being
 * viewed (entry routes, branch previews, draft previews).
 *
 * The table's media fields are resolved to public paths exactly like the
 * `data.rows` loop source does, so `{currentEntry.<mediaField>}` renders the
 * same URL on an entry route as inside a loop — not the raw media id.
 */
export async function publishedDataRowToEntryItem(
  db: DbClient,
  row: PublishedDataRow,
  fields: readonly DataField[],
): Promise<LoopItem> {
  const mediaPathMap = await resolveMediaIdsToPaths(db, collectMediaIds([{ cells_json: row.cells }], fields))
  return publishedDataRowToLoopItem(row, resolvedMediaOverlay(row.cells as DataRowCells, fields, mediaPathMap))
}

/**
 * Project a published data row into a LoopItem.
 *
 * `cells` are spread first so all table-defined fields are available in
 * bindings by their field id, then `mediaOverlay` replaces media ids with
 * resolved paths. System fields (id, tableId, author, etc.) are overlaid
 * after so they can never be shadowed by a user-defined cell.
 */
function publishedDataRowToLoopItem(row: PublishedDataRow, mediaOverlay: DataRowCells): LoopItem {
  const tableRouteBase = normalizeRouteBase(row.tableRouteBase || `/${row.tableSlug}`)
  const permalink = `${tableRouteBase === '/' ? '' : tableRouteBase}/${row.slug}`

  // For post-type rows the `body` cell holds markdown — extract the first
  // inline image to populate the `firstImage` aliases.
  const bodyValue = row.cells['body']
  const firstImagePath = typeof bodyValue === 'string'
    ? firstImagePathFromMarkdown(bodyValue)
    : null

  const author = publicDataUserFromParts(row.authorName, row.authorRoleSlug, row.authorRoleName)
  const publishedBy = publicDataUserFromParts(
    row.publishedByName,
    row.publishedByRoleSlug,
    row.publishedByRoleName,
  )

  return {
    id: row.rowId,
    fields: {
      // Cells — primary data, spread first so bindings can reference any
      // user-defined field by its fieldId.
      ...row.cells,
      ...mediaOverlay,
      // System identity (overlay after cells so these are never shadowed)
      id: row.rowId,
      rowId: row.rowId,
      versionId: row.id,
      versionNumber: row.versionNumber,
      tableId: row.tableId,
      tableSlug: row.tableSlug,
      // People. `author` and `publishedBy` are the DISPLAY NAME, not the
      // reference object — a binding lands in public HTML, and a non-scalar
      // there used to be JSON-stringified, publishing display name, role slug
      // and role name together. Every people key here is now a leaf.
      author: author?.displayName ?? null,
      authorName: author?.displayName ?? null,
      authorRoleSlug: author?.roleSlug ?? null,
      authorRoleName: author?.roleName ?? null,
      publishedBy: publishedBy?.displayName ?? null,
      publishedByName: publishedBy?.displayName ?? null,
      publishedByRoleSlug: publishedBy?.roleSlug ?? null,
      publishedByRoleName: publishedBy?.roleName ?? null,
      // Media aliases — denormalized from the row for resolved paths
      featuredMediaId: row.featuredMediaId,
      featuredMedia: row.featuredMediaPath,
      featuredMediaPath: row.featuredMediaPath,
      featuredMediaUrl: row.featuredMediaPath,
      firstImage: firstImagePath,
      firstImagePath,
      firstImageUrl: firstImagePath,
      // Dates / routing
      slug: row.slug,
      publishedAt: row.publishedAt,
      createdAt: row.createdAt,
      permalink,
    },
  }
}

/**
 * Recursively collect all `base.loop` nodes reachable from `rootNodeId`.
 * Walks via `node.children` (flat-map traversal — same as the publisher).
 *
 * `rootNodeId` defaults to the page root. The Layer C hole endpoint passes
 * the hole's own node id so only loops INSIDE the rendered subtree are
 * fetched — never loops elsewhere on the page (which would hit external
 * APIs needlessly and aren't part of the fragment).
 */
export function collectLoopNodes(
  page: Page,
  site: SiteDocument,
  rootNodeId: string = page.rootNodeId,
): PageNode[] {
  const result: PageNode[] = []
  const seen = new Set<string>()
  // Descend into referenced VC definition trees so a base.loop inside a VC body
  // is fetched too (ISS-022); a VC referenced twice yields one entry per id.
  walkRenderTree(page.nodes, rootNodeId, site, (node) => {
    if (node.moduleId === 'base.loop' && !seen.has(node.id)) {
      seen.add(node.id)
      result.push(node as PageNode)
    }
  })
  return result
}

/**
 * Read a loop node's properties as a strongly-typed shape. Every field
 * has a sensible default so a node missing properties (e.g. just-inserted)
 * still resolves to "no data" instead of crashing the render.
 */
interface LoopProps {
  sourceId: string
  filters: Record<string, unknown>
  orderBy: string
  /** The author's pick, or `undefined`: resolve with `resolveLoopDirection`. */
  direction: LoopDirection | undefined
  limit: number
  offset: number
  pagination: 'none' | 'infinite'
  pageSize: number
}

export function readLoopProps(node: PageNode): LoopProps {
  const props = node.props
  return {
    sourceId: typeof props.sourceId === 'string' ? props.sourceId : '',
    filters:
      props.filters && typeof props.filters === 'object' && !Array.isArray(props.filters)
        ? (props.filters as Record<string, unknown>)
        : {},
    orderBy: typeof props.orderBy === 'string' ? props.orderBy : '',
    direction: props.direction === 'asc' || props.direction === 'desc' ? props.direction : undefined,
    limit: typeof props.limit === 'number' && props.limit > 0 ? Math.floor(props.limit) : 10,
    offset: typeof props.offset === 'number' && props.offset >= 0 ? Math.floor(props.offset) : 0,
    pagination: props.pagination === 'infinite' ? 'infinite' : 'none',
    pageSize:
      typeof props.pageSize === 'number' && props.pageSize > 0 ? Math.floor(props.pageSize) : 10,
  }
}

/**
 * URL query parameter prefix for per-loop pagination state, e.g.
 * `?loop_<nodeId>_page=2`. Multiple loops on a single page each get their
 * own param so they paginate independently.
 */
function loopPageQueryKey(loopNodeId: string): string {
  return `loop_${loopNodeId}_page`
}

/** True for a `loop_<nodeId>_page` pagination param. */
function isLoopPageQueryKey(key: string): boolean {
  return /^loop_.+_page$/.test(key)
}

/**
 * Canonical render-cache query: keep ONLY the loop pagination params the
 * renderer consumes, sorted, and re-serialised (with a leading `?`, or `''`
 * when none remain). Arbitrary junk params (`?utm=…`, `?x=1`) therefore
 * collapse onto a single cache key, and a query that canonicalises to empty is
 * eligible for the Layer A disk fast-path — eliminating the attacker-controlled
 * key-space explosion against the shared LRU (ISS-032).
 */
export function canonicalRenderQuery(searchParams: URLSearchParams): string {
  const kept: Array<[string, string]> = []
  for (const [key, value] of searchParams) {
    if (isLoopPageQueryKey(key)) kept.push([key, value])
  }
  if (kept.length === 0) return ''
  kept.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])))
  return `?${new URLSearchParams(kept).toString()}`
}

function readPageNumber(url: URL | undefined, loopNodeId: string): number {
  if (!url) return 1
  const raw = url.searchParams.get(loopPageQueryKey(loopNodeId))
  if (!raw) return 1
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1
}

/**
 * Resolve one loop node by dispatching to its registered source and
 * applying the requested page slice.
 *
 * - `pagination: 'none'` → fetch up to `limit`, single page, never `hasMore`.
 * - `pagination: 'infinite'` → fetch `pageSize` items at `offset + (page-1)*pageSize`,
 *   `hasMore` reflects whether more rows remain.
 *
 * Errors from a source are swallowed and the loop renders empty — one
 * misconfigured loop must not crash the whole page.
 */
async function resolveOneLoop(
  node: PageNode,
  source: PrefetchedLoopEntitySource,
  ctx: {
    db: DbClient
    site: SiteDocument
    url?: URL
    requestFor?: (source: PrefetchedLoopEntitySource) => Promise<SourceRequestContext>
    branchId?: string
    drafts?: boolean
    closed?: ClosedContent
    openTableIds?: ReadonlySet<string>
    publicTableIds?: ReadonlySet<string>
  },
): Promise<ResolvedLoopData> {
  const props = readLoopProps(node)
  const pageNumber = props.pagination === 'infinite' ? readPageNumber(ctx.url, node.id) : 1

  let limit = props.limit
  let offset = props.offset
  if (props.pagination === 'infinite') {
    limit = props.pageSize
    offset = props.offset + (pageNumber - 1) * props.pageSize
  }

  // Built for this source alone: a shared source and a per-visitor one in
  // the same render are told different things (`loopSourceRequest.ts`).
  const request = ctx.requestFor ? await ctx.requestFor(source) : undefined

  const fetchCtx: SourceFetchContext = {
    db: ctx.db,
    site: ctx.site,
    filters: props.filters,
    orderBy: props.orderBy || (source.orderByOptions[0]?.id ?? ''),
    direction: resolveLoopDirection(props.direction, source),
    limit,
    offset,
    // Request context — present only for a request-time render (a Layer C
    // hole, a preview). Built-in publish-time sources ignore it.
    request,
    branchId: ctx.branchId,
    drafts: ctx.drafts,
    closed: ctx.closed,
    openTableIds: ctx.openTableIds,
    publicTableIds: ctx.publicTableIds,
  }

  try {
    const result = await source.fetch(fetchCtx)
    const consumed = offset + result.items.length
    return {
      items: result.items,
      totalItems: result.totalItems,
      pageNumber,
      hasMore: props.pagination === 'infinite' && consumed < result.totalItems,
    }
  } catch (err) {
    console.error(`[loopPrefetch] source "${source.id}" failed for node "${node.id}":`, err)
    return { items: [], totalItems: 0, pageNumber, hasMore: false }
  }
}

/**
 * Pre-fetch all loop data for a page in parallel. Returned map is keyed
 * by loop node id; the publisher's renderer reads from it during the
 * synchronous walk.
 *
 * `url` is optional — when present, per-loop `?loop_<id>_page` query
 * params drive infinite-loading slices. When absent (e.g. SSR for
 * editor preview) every loop renders page 1.
 */
/** What `draftLoopRowsFor` decides, as options for `prefetchLoopData`. */
export interface ReaderLoopRows {
  branchId: string
  drafts: boolean
  openTableIds?: ReadonlySet<string>
  publicTableIds?: ReadonlySet<string>
  closed?: ClosedContent
}

/**
 * Which rows an admin render may feed its loops for one signed-in reader. A
 * page's loops can bind any table, so the render shows that reader what the
 * Data workspace would, plus what any visitor can open:
 *
 *   - a reader reads the rendered branch, drafts included, from the tables
 *     it can open;
 *   - one held to its own rows (`seesOnlyOwnRows`) reads what is published, which lives on main, from the
 *     tables it can open. A `data` table has no published rows, so it stays
 *     shut for this reader;
 *   - published rows a visitor can reach by their own address (pages, and
 *     entries of a post type the published site has an entry template for)
 *     go to every reader as they would to a visitor, except from a table or
 *     page the site limits to members.
 *
 * The tables are listed as what is open, from the branch the rows come from,
 * so a trashed table or one that exists on another branch only stays shut.
 * Main's own drafts are read only where the render compares drafts
 * (`mainDrafts`, the merge review); elsewhere main shows what is published.
 */
export async function draftLoopRowsFor(
  db: DbClient,
  scope: BranchScope,
  reader: DataPrincipal,
  mainDrafts = false,
): Promise<ReaderLoopRows> {
  const everyRow = !seesOnlyOwnRows(reader)
  const readScope = everyRow ? scope : MAIN_SCOPE
  const drafts = everyRow && (mainDrafts || !isMainScope(scope))
  if (canSeeEveryDraftRow(reader)) return { branchId: readScope.branchId, drafts }

  const mainTables = await listDataTables(db, MAIN_SCOPE)
  const readTables = isMainScope(readScope) ? mainTables : await listDataTables(db, readScope)
  const open = readTables.filter((table) => canReadTable(reader, table) && (everyRow || table.kind !== 'data'))
  const membersOnly = closedContentFor(await getAccessIndex(db, getPublishVersion()), null)
  // Public means a visitor can reach it on the published site: a page, or
  // an entry of a post type the published site has an entry template for.
  const published = await getLatestPublishedSiteSnapshot(db)
  const reachable = (table: DataTable): boolean => published !== null && (table.kind === 'page'
    || (table.kind === 'postType' && resolveTemplateChain(published.site, { kind: 'entry', tableSlug: table.slug }).length > 0))
  const visitorTables = mainTables.filter((table) => reachable(table) && !membersOnly.tableIds.has(table.id))
  return {
    branchId: readScope.branchId,
    drafts,
    openTableIds: new Set(open.map((table) => table.id)),
    publicTableIds: new Set(visitorTables.map((table) => table.id)),
    // Pages read as a visitor leave out the pages limited to members.
    ...(canReadTable(reader, { system: true }) ? {} : { closed: { tableIds: new Set<string>(), pageSlugs: membersOnly.pageSlugs } }),
  }
}

export async function prefetchLoopData(
  page: Page,
  site: SiteDocument,
  db: DbClient,
  url?: URL,
  options?: {
    /** The request each source is given, for request-time renders (Layer C holes, previews). */
    requestFor?: (source: PrefetchedLoopEntitySource) => Promise<SourceRequestContext>
    /** Limit the walk to a subtree (the hole node id). Defaults to page root. */
    rootNodeId?: string
    /** Branch whose rows loops read; absent means main (publishing, public routes). */
    branchId?: string
    drafts?: boolean
    /** What the visitor may not open; set on every public render. */
    closed?: ClosedContent
    /** The only tables a signed-in reader's render may read; see `draftLoopRowsFor`. */
    openTableIds?: ReadonlySet<string>
    publicTableIds?: ReadonlySet<string>
  },
): Promise<LoopDataMap> {
  const nodes = collectLoopNodes(page, site, options?.rootNodeId)
  if (nodes.length === 0) return new Map()

  const entries: Array<[string, ResolvedLoopData]> = await Promise.all(
    nodes.map(async (node) => {
      const props = readLoopProps(node)
      const source = props.sourceId ? loopSourceRegistry.get(props.sourceId) : undefined
      if (!source || source.kind === 'contextual' || source.kind === 'remote') {
        return [
          node.id,
          { items: [], totalItems: 0, pageNumber: 1, hasMore: false },
        ] as [string, ResolvedLoopData]
      }
      const data = await resolveOneLoop(node, source, {
        db,
        site,
        url,
        requestFor: options?.requestFor,
        branchId: options?.branchId,
        drafts: options?.drafts,
        closed: options?.closed,
        openTableIds: options?.openTableIds,
        publicTableIds: options?.publicTableIds,
      })
      return [node.id, data] as [string, ResolvedLoopData]
    }),
  )

  return new Map(entries)
}
