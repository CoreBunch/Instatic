/**
 * Publish repository — data access for published site snapshots.
 *
 * Pages are stored in `data_rows` (table_id = 'pages'). A full publish
 * stores the published `SiteDocument` ONCE in `site_snapshots` (with a
 * content hash and the pre-serialised runtime importmap); each published
 * page version is a row in `data_row_versions` that references it via
 * `site_snapshot_id` and carries its page-scoped `runtime_assets_json`, the
 * page's small cells, and `page_tree_hash` — the page's tree, stored once per
 * distinct content in `page_trees` so version history can restore it.
 * Readers reassemble the `PublishedPageSnapshot` shape from the join, so
 * publishing N pages stores the site document once instead of N times.
 *
 * This module is data access ONLY. The full-publish orchestration (runtime
 * builds, rendering, Layer A baking, slot swap, cache bump) lives in
 * `server/publish/publishSite.ts` and calls down into this repository.
 *
 * Public API:
 *   getDraftSiteDocument      — assemble the draft SiteDocument from rows
 *   persistSitePublish        — transactional write of one publish
 *   getPublishedPageBySlug    — look up a published page snapshot by slug
 *   getPublishedPageSnapshotById — same, by page row id
 *   getLatestPublishedSiteSnapshot — first published page snapshot (for 404s etc.)
 *   getDraftPublishStatus     — compare draft vs published state for the UI
 */
import { contentHash } from '../branches/contentHash'
import type { DataRow } from '@core/data/schemas'
import type { Page, SiteDocument } from '@core/page-tree'
import type { PublishedPageRuntimeAssets } from '@core/site-runtime'
import type { PublishedRuntimePackageImportmap } from '@core/publisher'
import type { DbClient } from '../db/client'
import { MAIN_SCOPE, type BranchScope } from '../branches/scope'
import type { BuiltRuntimeAssetFile } from '../publish/runtime/bundleScripts'
import { getDraftSite } from './site'
import { backfillVersionPageTrees, listDataRows, storePageTree, versionCellsOf } from './data'
import { pageFromRow } from '../../src/core/data/pageFromRow'
import { visualComponentFromRow } from '../../src/core/data/componentFromRow'
import { validateVisualComponents } from '../../src/core/persistence/validate'
import { savePublishedRuntimeAssets } from './runtimeAsset'
import { nowIso } from '@core/utils/isoDate'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PublishedPageSnapshot {
  cmsSnapshotVersion: 1
  /** id of the `data_rows` row for this page (was `pageId` in the old schema). */
  pageRowId: string
  site: SiteDocument
  runtimeAssets?: PublishedPageRuntimeAssets
  /**
   * Pre-serialised importmap mapping bare specifiers like `three` to URLs
   * served from the host's runtime dependency cache. Stored verbatim in the
   * snapshot so re-renders use the same bytes the CSP hash was computed
   * over. Omitted when the site has no locked runtime dependencies.
   */
  runtimePackageImportmap?: PublishedRuntimePackageImportmap
}

interface DraftPublishStatus {
  hasPublishedVersion: boolean
  draftMatchesPublished: boolean
  draftPages: number
  publishedPages: number
  lastPublishedAt?: string
}

interface PublishStatusRow {
  row_id: string
  content_hash: string
  published_at: string | Date
}

/** Shared SELECT shape for the snapshot getters below. */
interface SnapshotQueryRow {
  row_id: string
  site_json: SiteDocument
  runtime_assets_json: PublishedPageRuntimeAssets | null
  importmap_body: string | null
  importmap_sha256: string | null
}

/** One page's version write within `persistSitePublish`. */
export interface PublishedPageVersionWrite {
  /** The page as published. Its tree goes to `page_trees`, the rest into the version's cells. */
  page: Page
  versionId: string
  versionNumber: number
  runtimeAssets: PublishedPageRuntimeAssets | null
  runtimeFiles: BuiltRuntimeAssetFile[]
}

export interface PersistSitePublishInput {
  siteSnapshotId: string
  /** The published site document — stored ONCE, referenced by every page version. */
  site: SiteDocument
  serializedImportmap: { body: string; sha256: string } | null
  pages: PublishedPageVersionWrite[]
  publishedByUserId: string | null
  /** On a page-only publish, other rows retain their draft/status metadata. */
  editedPageId?: string
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------


/**
 * `listDataRows` is intentionally recency-ordered for authoring surfaces, but
 * that order is not a stable site-document order: a full publish updates every
 * page's `updated_at`, which can reshuffle an otherwise unchanged collection.
 * Creation order is immutable, with id as the deterministic tie-breaker.
 */
function orderSiteDocumentRows(rows: readonly DataRow[]): DataRow[] {
  return rows.toSorted((a, b) =>
    a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
  )
}

/** Reassemble the `PublishedPageSnapshot` shape from the getter join. */
function snapshotFromQueryRow(row: SnapshotQueryRow): PublishedPageSnapshot {
  return {
    cmsSnapshotVersion: 1,
    pageRowId: row.row_id,
    site: row.site_json,
    ...(row.runtime_assets_json && row.runtime_assets_json.scripts.length > 0
      ? { runtimeAssets: row.runtime_assets_json }
      : {}),
    ...(row.importmap_body && row.importmap_sha256
      ? { runtimePackageImportmap: { body: row.importmap_body, sha256: row.importmap_sha256 } }
      : {}),
  }
}

// ---------------------------------------------------------------------------
// Public functions
// ---------------------------------------------------------------------------

/**
 * Assemble a branch's current draft `SiteDocument` from its site shell plus
 * the `pages` and `components` data rows. Returns `null` when no draft site
 * exists yet. Saved layouts are editor-only; publishing ignores them.
 */
export async function getDraftSiteDocument(
  db: DbClient,
  scope: BranchScope,
): Promise<SiteDocument | null> {
  const shell = await getDraftSite(db, scope)
  if (!shell) return null

  const [pageRows, vcRows] = await Promise.all([
    listDataRows(db, scope, 'pages'),
    listDataRows(db, scope, 'components'),
  ])
  const visualComponents = validateVisualComponents(
    orderSiteDocumentRows(vcRows)
      .flatMap((r) => { const vc = visualComponentFromRow(r); return vc ? [vc] : [] })
  )
  return {
    ...shell,
    pages: orderSiteDocumentRows(pageRows).map(pageFromRow),
    visualComponents,
    layouts: [],
  }
}

/** A page-only publish needs an existing frozen shell, even when that page is scheduled. */
export class PagePublishError extends Error {
  readonly pageId: string

  constructor(pageId: string, message: string) {
    super(message)
    this.name = 'PagePublishError'
    this.pageId = pageId
  }
}

/** Replace just the selected page; shared resources and all other pages stay published. */
export async function getPagePublishDocument(db: DbClient, row: DataRow): Promise<SiteDocument> {
  const { rows } = await db<{ site_json: SiteDocument }>`
    select site_snapshots.site_json
    from data_rows
    join data_row_versions on data_row_versions.id = data_rows.active_version_id
    join site_snapshots on site_snapshots.id = data_row_versions.site_snapshot_id
    where data_rows.table_id = 'pages'
      and data_rows.deleted_at is null
      and (data_rows.status = 'published' or data_rows.id = ${row.id})
    order by data_rows.created_at asc
    limit 1
  `
  const site = rows[0]?.site_json
  if (!site) throw new PagePublishError(row.id, 'Publish the site first before publishing an individual page.')
  const pageRows = await listDataRows(db, MAIN_SCOPE, 'pages')
  const publicIds = new Set(pageRows.filter((page) => page.status === 'published').map((page) => page.id))
  const page = pageFromRow(row)
  const pages = site.pages.filter((other) => other.id === row.id || publicIds.has(other.id))
  if (pages.some((other) => other.id !== row.id && other.slug === page.slug)) {
    throw new PagePublishError(row.id, `The published route "${page.slug}" belongs to another page. Publish the site to apply both route changes together.`)
  }
  for (const node of Object.values(page.nodes)) {
    if (node.moduleId === 'base.visual-component-ref' && !site.visualComponents.some((vc) => vc.id === node.props.componentId)) {
      throw new PagePublishError(row.id, 'This page uses an unpublished component. Publish the site first.')
    }
  }
  return {
    ...site,
    pages: pages.some((other) => other.id === row.id)
      ? pages.map((other) => other.id === row.id ? page : other)
      : [...pages, page],
  }
}

/**
 * Draft-vs-published comparison for the Publish control. Publishing only
 * exists on `main`, so this always reads the main draft.
 */
export async function getDraftPublishStatus(db: DbClient): Promise<DraftPublishStatus> {
  const draftSite = await getDraftSiteDocument(db, MAIN_SCOPE)
  if (!draftSite) {
    return {
      hasPublishedVersion: false,
      draftMatchesPublished: false,
      draftPages: 0,
      publishedPages: 0,
    }
  }

  // Only the per-publish content hash is fetched — never the stored site
  // document. Comparing the draft's hash against each row's stamped hash is
  // observationally identical to comparing canonical JSON strings, but costs
  // one draft serialisation instead of one per published page.
  const { rows: publishedRows } = await db<PublishStatusRow>`
    select data_rows.id as row_id,
           site_snapshots.content_hash,
           data_row_versions.published_at
    from data_rows
    join data_row_versions on data_row_versions.id = data_rows.active_version_id
    join site_snapshots on site_snapshots.id = data_row_versions.site_snapshot_id
    where data_rows.table_id = 'pages'
      and data_rows.status = 'published'
      and data_rows.deleted_at is null
    order by data_rows.created_at asc
  `

  const draftSiteHash = contentHash(draftSite)
  const draftPageIds = new Set(draftSite.pages.map((page) => page.id))
  const draftMatchesPublished =
    publishedRows.length === draftSite.pages.length &&
    publishedRows.every((row) =>
      draftPageIds.has(row.row_id) &&
      row.content_hash === draftSiteHash
    )
  const lastPublishedAt = publishedRows
    .map((row) => new Date(row.published_at).getTime())
    .filter(Number.isFinite)
    .sort((a, b) => b - a)[0]

  return {
    hasPublishedVersion: publishedRows.length > 0,
    draftMatchesPublished,
    draftPages: draftSite.pages.length,
    publishedPages: publishedRows.length,
    ...(lastPublishedAt ? { lastPublishedAt: new Date(lastPublishedAt).toISOString() } : {}),
  }
}

/**
 * Drop every site snapshot no page row's active version points at. Readers
 * only ever reach a snapshot through `data_rows.active_version_id`, and
 * version history reads `data_row_versions` alone, so a superseded snapshot
 * is dead weight: a full copy of the site per publish, never deleted. Older
 * version rows keep their history; `on delete set null` clears their
 * `site_snapshot_id`. The snapshot just written is kept even when no page
 * landed on it (every page reaped mid-publish).
 */
async function pruneUnreferencedSiteSnapshots(tx: DbClient, keepSnapshotId: string): Promise<void> {
  await tx`
    delete from site_snapshots
    where id <> ${keepSnapshotId}
      and id not in (
        select data_row_versions.site_snapshot_id
        from data_rows
        join data_row_versions on data_row_versions.id = data_rows.active_version_id
        where data_row_versions.site_snapshot_id is not null
      )
  `
}

/**
 * Transactional write of one full publish: the site snapshot row plus one
 * `data_row_versions` row (and its runtime asset files) per page, flipping
 * each page row to `published`. DB writes only — every expensive non-DB
 * build (runtime bundling, rendering) happens in the orchestrator BEFORE
 * this is called, so the SQLite adapter's serialized transaction chain is
 * held for milliseconds, not seconds.
 */
export async function persistSitePublish(
  db: DbClient,
  input: PersistSitePublishInput,
): Promise<void> {
  // Outside the publish transaction: on the first publish after upgrading it
  // copies every older version's tree, which must not hold the write chain.
  await backfillVersionPageTrees(db)
  await db.transaction(async (tx) => {
    // The site document is stored ONCE per publish; every page version row
    // references it. The content hash powers the publish-status check without
    // ever re-fetching the document.
    await tx`
      insert into site_snapshots (id, site_json, content_hash, importmap_body, importmap_sha256)
      values (
        ${input.siteSnapshotId},
        ${input.site},
        ${contentHash(input.site)},
        ${input.serializedImportmap?.body ?? null},
        ${input.serializedImportmap?.sha256 ?? null}
      )
    `

    for (const write of input.pages) {
      const pageId = write.page.id
      const refreshOnly = input.editedPageId !== undefined && input.editedPageId !== pageId
      const { rows: previousRows } = await tx<{
        active_version_id: string | null
        published_by_user_id: string | null
        published_at: string | Date | null
      }>`
        select active_version_id, published_by_user_id, published_at
        from data_rows where id = ${pageId}
      `
      const previous = previousRows[0]
      const previousVersionId = previous?.active_version_id ?? null
      const publisherUserId = refreshOnly ? previous?.published_by_user_id ?? null : input.publishedByUserId
      const publishedAt = refreshOnly ? previous?.published_at ?? nowIso() : nowIso()
      // The tree is stored once per distinct content; the version keeps the
      // page's small cells (title, slug, template, access, head settings).
      const cells = versionCellsOf(write.page)
      const pageTreeHash = await storePageTree(tx, { nodes: write.page.nodes, rootNodeId: write.page.rootNodeId })
      await tx`
        insert into data_row_versions
          (id, row_id, version_number, cells_json, slug, site_snapshot_id, page_tree_hash, runtime_assets_json, published_by_user_id, published_at)
        values (
          ${write.versionId},
          ${pageId},
          ${write.versionNumber},
          ${cells},
          ${write.page.slug},
          ${input.siteSnapshotId},
          ${pageTreeHash},
          ${write.runtimeAssets},
          ${publisherUserId},
          ${publishedAt}
        )
      `
      await savePublishedRuntimeAssets(tx, write.versionId, write.runtimeFiles)
      const now = nowIso()
      const { rowCount } = refreshOnly
        ? await tx`update data_rows set active_version_id = ${write.versionId}
            where id = ${pageId} and deleted_at is null`
        : await tx`
        update data_rows
        set active_version_id = ${write.versionId},
            status = 'published',
            published_by_user_id = ${input.publishedByUserId},
            published_at = ${now},
            updated_by_user_id = ${input.publishedByUserId},
            updated_at = ${now}
        where id = ${pageId}
          and deleted_at is null
      `
      // The page was read before the transaction opened; if a concurrent save
      // reaped it in between, don't leave an orphan version pointing at it.
      if (rowCount === 0) {
        await tx`delete from data_row_versions where id = ${write.versionId}`
        continue
      }
      await pruneSupersededRuntimeAssets(tx, pageId, write.versionId, previousVersionId)
    }
    await pruneUnreferencedSiteSnapshots(tx, input.siteSnapshotId)
  })
}

/**
 * Drop the stored runtime assets of a page's versions older than the one just
 * superseded. Every full publish stores each page's bundled runtime files
 * again under a fresh version path, and nothing re-activates an old version,
 * so without this the table grew by the whole site's bundles on every publish
 * (hundreds of MB a day on a busy site). The previous version's assets are
 * kept so visitors still holding its HTML can load its scripts — the same
 * window the disk's two-slot swap covers. The version rows themselves stay.
 */
async function pruneSupersededRuntimeAssets(
  tx: DbClient,
  pageId: string,
  activeVersionId: string,
  previousVersionId: string | null,
): Promise<void> {
  await tx`
    delete from published_runtime_assets
    where data_row_version_id in (
      select id from data_row_versions
      where row_id = ${pageId}
        and id <> ${activeVersionId}
        and id <> ${previousVersionId ?? ''}
    )
  `
}

/**
 * Slug and stored access value of every published page that carries one.
 * The caller parses the value; this only finds the rows. The value is the
 * rule the page had when its live version was published (`persistSitePublish`
 * writes it into the version's cells).
 */
export async function listPublishedPageAccess(
  db: DbClient,
): Promise<Array<{ slug: string; access: unknown }>> {
  const { rows } = await db<{ slug: string; cells_json: unknown }>`
    select data_row_versions.slug, data_row_versions.cells_json
      from data_rows
      join data_row_versions on data_row_versions.id = data_rows.active_version_id
     where data_rows.table_id = 'pages'
       and data_rows.status = 'published'
       and data_rows.deleted_at is null
  `
  const out: Array<{ slug: string; access: unknown }> = []
  for (const row of rows) {
    const cells = row.cells_json
    if (cells && typeof cells === 'object' && 'access' in cells) out.push({ slug: row.slug, access: cells.access })
  }
  return out
}

export interface PageAddressRow {
  id: string
  /** The draft's slug. */
  slug: string
  /** The slug of the live version, or null while the page is not published. */
  publishedSlug: string | null
  /** The draft's cells, unparsed. */
  cells: unknown
}

/**
 * Every page of the main site with its draft slug and, when it is published,
 * the slug it is live at. The two differ after a rename that has not been
 * published yet.
 */
export async function listPageAddresses(db: DbClient): Promise<PageAddressRow[]> {
  const { rows } = await db<{ id: string; slug: string; status: string; cells_json: unknown; published_slug: string | null }>`
    select data_rows.id, data_rows.slug, data_rows.status, data_rows.cells_json,
           data_row_versions.slug as published_slug
      from data_rows
      left join data_row_versions on data_row_versions.id = data_rows.active_version_id
     where data_rows.table_id = 'pages'
       and data_rows.deleted_at is null
     order by data_rows.slug
  `
  return rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    publishedSlug: row.status === 'published' ? row.published_slug : null,
    cells: row.cells_json,
  }))
}

export async function getPublishedPageBySlug(
  db: DbClient,
  slug: string,
): Promise<PublishedPageSnapshot | null> {
  const { rows } = await db<SnapshotQueryRow>`
    select data_rows.id as row_id,
           site_snapshots.site_json,
           data_row_versions.runtime_assets_json,
           site_snapshots.importmap_body,
           site_snapshots.importmap_sha256
    from data_rows
    join data_row_versions on data_row_versions.id = data_rows.active_version_id
    join site_snapshots on site_snapshots.id = data_row_versions.site_snapshot_id
    where data_rows.table_id = 'pages'
      and data_row_versions.slug = ${slug}
      and data_rows.status = 'published'
      and data_rows.deleted_at is null
    limit 1
  `
  return rows[0] ? snapshotFromQueryRow(rows[0]) : null
}

export async function getPublishedPageSnapshotById(
  db: DbClient,
  pageId: string,
): Promise<PublishedPageSnapshot | null> {
  const { rows } = await db<SnapshotQueryRow>`
    select data_rows.id as row_id,
           site_snapshots.site_json,
           data_row_versions.runtime_assets_json,
           site_snapshots.importmap_body,
           site_snapshots.importmap_sha256
    from data_rows
    join data_row_versions on data_row_versions.id = data_rows.active_version_id
    join site_snapshots on site_snapshots.id = data_row_versions.site_snapshot_id
    where data_rows.id = ${pageId}
      and data_rows.table_id = 'pages'
      and data_rows.status = 'published'
      and data_rows.deleted_at is null
    limit 1
  `
  return rows[0] ? snapshotFromQueryRow(rows[0]) : null
}

/** A live publish's snapshot id and the importmap it baked. */
export interface LivePublishedImportmap {
  snapshotId: string
  importmapBody: string
}

/**
 * The importmap of every publish that is live right now (some published row's
 * active version references its snapshot), newest first. The importmap is the
 * only place runtime package URLs are published, so this is the full set of
 * `/_instatic/runtime/cache/<hash>/` entries a visitor can legitimately ask for.
 */
export async function listLivePublishedImportmaps(db: DbClient): Promise<LivePublishedImportmap[]> {
  const { rows } = await db<{ id: string; importmap_body: string }>`
    select site_snapshots.id, site_snapshots.importmap_body
    from site_snapshots
    where site_snapshots.importmap_body is not null
      and exists (
        select 1
        from data_row_versions
        join data_rows on data_rows.active_version_id = data_row_versions.id
        where data_row_versions.site_snapshot_id = site_snapshots.id
          and data_rows.status = 'published'
          and data_rows.deleted_at is null
      )
    order by site_snapshots.created_at desc
  `
  return rows.map((row) => ({ snapshotId: row.id, importmapBody: row.importmap_body }))
}

/** The site document a snapshot froze, or null when the snapshot is gone. */
export async function getSiteSnapshotDocument(
  db: DbClient,
  snapshotId: string,
): Promise<SiteDocument | null> {
  const { rows } = await db<{ site_json: SiteDocument }>`
    select site_json from site_snapshots where id = ${snapshotId} limit 1
  `
  return rows[0]?.site_json ?? null
}

/**
 * Any published page's snapshot, used purely as a carrier for `site_json` —
 * routes that are not themselves pages (entry routes, the 404) need the site
 * document to resolve their template chain.
 *
 * It deliberately does NOT carry runtime assets. Those are per-page, and the
 * arbitrary page this returns (the first created, per the `order by`) is
 * almost never the page that renders the request. Letting its
 * `runtime_assets_json` ride along meant every entry route on a site served
 * one unrelated page's scripts, with the scope predicate never consulted.
 * Callers needing a manifest resolve the page that actually renders and take
 * its own — see `server/publish/entryTemplateSnapshot.ts`.
 */
export async function getLatestPublishedSiteSnapshot(
  db: DbClient,
): Promise<PublishedPageSnapshot | null> {
  const { rows } = await db<SnapshotQueryRow>`
    select data_rows.id as row_id,
           site_snapshots.site_json,
           site_snapshots.importmap_body,
           site_snapshots.importmap_sha256
    from data_rows
    join data_row_versions on data_row_versions.id = data_rows.active_version_id
    join site_snapshots on site_snapshots.id = data_row_versions.site_snapshot_id
    where data_rows.table_id = 'pages'
      and data_rows.status = 'published'
      and data_rows.deleted_at is null
    order by data_rows.created_at asc
    limit 1
  `
  const row = rows[0]
  return row ? snapshotFromQueryRow({ ...row, runtime_assets_json: null }) : null
}
