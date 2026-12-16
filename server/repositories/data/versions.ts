/**
 * Version history for `data_row_versions`.
 *
 * Every new version of a data row — whether written by the per-row publish
 * path (`data/publish.ts`) or the whole-site publish pipeline
 * (`repositories/publish.ts`) — allocates its `version_number` through
 * `nextDataRowVersionNumber` so the "next = max(existing) + 1" invariant has
 * one home.
 *
 * A row publish stores the row's full cells in the version. A site publish
 * stores a page's small cells (title, slug, template, head settings) in the
 * version and its page tree in `page_trees`, keyed by content hash: a site
 * publish writes a version for every page, so an unchanged page shares one
 * stored tree across all its versions. Page versions written before
 * `page_trees` existed reach their tree through the site snapshot they
 * reference until `backfillVersionPageTrees` copies it out; a version whose
 * snapshot went before that cannot be restored.
 */

import type { DbClient } from '../../db/client'
import { contentHash } from '../../branches/contentHash'
import { isoDate } from '@core/utils/isoDate'
import { canonicalJson } from '@core/utils/canonicalJson'
import { pageToCells } from '@core/data/pageFromRow'
import type { DataRowVersionSummary } from '@core/data/schemas'
import { parsePage, PageTreeSchema, type Page, type PageTree } from '@core/page-tree'
import { safeParseValue } from '@core/utils/typeboxHelpers'

const PAGES_TABLE_ID = 'pages'

/**
 * Next `version_number` for a row: `max(existing) + 1`, or `1` when the row has
 * no versions yet. Dialect-naive ANSI SQL — `coalesce` + `max`, no Postgres-isms.
 */
export async function nextDataRowVersionNumber(db: DbClient, rowId: string): Promise<number> {
  const { rows } = await db<{ next_version: number }>`
    select coalesce(max(version_number), 0) + 1 as next_version
    from data_row_versions
    where row_id = ${rowId}
  `
  return Number(rows[0]?.next_version ?? 1)
}

/** Store a published page tree once, keyed by its content hash. Returns the hash. */
export async function storePageTree(db: DbClient, tree: PageTree): Promise<string> {
  const hash = contentHash(tree)
  await db`
    insert into page_trees (hash, tree_json)
    values (${hash}, ${tree})
    on conflict (hash) do nothing
  `
  return hash
}

/** A tree read back from `page_trees`, checked against the shape it was stored in. */
export function parseStoredPageTree(value: unknown): PageTree {
  const parsed = safeParseValue(PageTreeSchema, value)
  if (!parsed.ok) {
    const detail = parsed.errors.map((issue) => `${issue.path}: ${issue.message}`).join('; ')
    throw new Error(`[versions] stored page tree is malformed: ${detail}`)
  }
  return parsed.value
}

interface DataRowVersionSummaryRow {
  id: string
  row_id: string
  version_number: number
  slug: string
  published_at: string | Date
  published_by_user_id: string | null
  published_by_name: string | null
  published_by_email: string | null
  page_tree_hash: string | null
  site_snapshot_id: string | null
  page_cells_json: Record<string, unknown> | null
}

/**
 * What a page version would restore, or null when it cannot be compared:
 * a version without a stored tree only reaches its content through a whole
 * site snapshot.
 */
function pageVersionContentKey(row: DataRowVersionSummaryRow): string | null {
  if (!row.page_tree_hash) return null
  return `${row.page_tree_hash}:${canonicalJson(row.page_cells_json ?? {})}`
}

/**
 * The published versions of a row worth offering, newest first. Versions are
 * recorded by publishes on main, so `rowId` is the row's logical id — which is
 * also its physical id there.
 *
 * A site publish writes a version for every page, changed or not. For pages,
 * a version that would restore exactly what the version before it restores
 * is left out, so the list shows when each change was first published rather
 * than every republish.
 */
export async function listDataRowVersions(
  db: DbClient,
  rowId: string,
  tableId: string,
): Promise<DataRowVersionSummary[]> {
  const isPage = tableId === PAGES_TABLE_ID
  const { rows } = await db<DataRowVersionSummaryRow>`
    select data_row_versions.id,
           data_row_versions.row_id,
           data_row_versions.version_number,
           data_row_versions.slug,
           data_row_versions.published_at,
           data_row_versions.published_by_user_id,
           data_row_versions.page_tree_hash,
           data_row_versions.site_snapshot_id,
           case when data_row_versions.page_tree_hash is null then null
                else data_row_versions.cells_json end as page_cells_json,
           users.display_name as published_by_name,
           users.email as published_by_email
    from data_row_versions
    left join users on users.id = data_row_versions.published_by_user_id
    where data_row_versions.row_id = ${rowId}
    order by data_row_versions.version_number asc
  `
  const summaries: DataRowVersionSummary[] = []
  let previousKey: string | null = null
  for (const row of rows) {
    const key = isPage ? pageVersionContentKey(row) : null
    const repeatsPrevious = key !== null && key === previousKey
    previousKey = key
    if (repeatsPrevious) continue
    summaries.push({
      id: row.id,
      rowId: row.row_id,
      versionNumber: Number(row.version_number),
      slug: row.slug,
      publishedAt: isoDate(row.published_at),
      publishedByUserId: row.published_by_user_id,
      publishedByName: row.published_by_name || row.published_by_email || null,
      restorable: !isPage || row.page_tree_hash !== null || row.site_snapshot_id !== null,
    })
  }
  return summaries.reverse()
}

export interface DataRowVersionContent {
  id: string
  rowId: string
  versionNumber: number
  /** The cells the version restores, or null when its content is no longer stored. */
  cells: Record<string, unknown> | null
  slug: string
}

/** The raw `pages` array of a site snapshot; empty when the snapshot is gone or has none. */
async function snapshotPages(db: DbClient, snapshotId: string): Promise<unknown[]> {
  const { rows } = await db<{ site_json: { pages?: unknown } }>`
    select site_json from site_snapshots where id = ${snapshotId}
  `
  const pages = rows[0]?.site_json.pages
  return Array.isArray(pages) ? pages : []
}

/** The page with id `rowId` among a snapshot's raw pages, parsed, or null when it is not there. */
function pageInSnapshot(pages: unknown[], rowId: string): Page | null {
  const index = pages.findIndex((page: unknown) =>
    typeof page === 'object' && page !== null && 'id' in page && page.id === rowId)
  return index < 0 ? null : parsePage(pages[index], index)
}

/** A published page's cells without its tree: what a page version keeps in `cells_json`. */
export function versionCellsOf(page: Page): Record<string, unknown> {
  const cells: Record<string, unknown> = pageToCells(page)
  delete cells.body
  return cells
}

/**
 * Copy the tree out of the site snapshot for every page version written
 * before `page_trees` existed, and give it the page's full small cells.
 * Runs before a site publish, because the publish prunes the snapshots no
 * active version references and those versions would otherwise lose their
 * content for good. After the first run it finds nothing to do.
 */
export async function backfillVersionPageTrees(db: DbClient): Promise<void> {
  const { rows: snapshots } = await db<{ site_snapshot_id: string }>`
    select distinct site_snapshot_id
    from data_row_versions
    where page_tree_hash is null
      and site_snapshot_id is not null
  `
  for (const { site_snapshot_id: snapshotId } of snapshots) {
    await db.transaction(async (tx) => {
      const { rows: versions } = await tx<{ id: string; row_id: string; cells_json: Record<string, unknown> }>`
        select id, row_id, cells_json
        from data_row_versions
        where site_snapshot_id = ${snapshotId}
          and page_tree_hash is null
      `
      const pages = await snapshotPages(tx, snapshotId)
      for (const version of versions) {
        let page: Page | null
        try {
          page = pageInSnapshot(pages, version.row_id)
        } catch (err) {
          // A page the parser rejects stays as it is: its snapshot fallback
          // still applies until the snapshot is pruned.
          console.warn('[versions] could not read a page from its site snapshot:', version.id, err)
          continue
        }
        if (!page) continue
        const hash = await storePageTree(tx, { nodes: page.nodes, rootNodeId: page.rootNodeId })
        await tx`
          update data_row_versions
          set page_tree_hash = ${hash},
              cells_json = ${{ ...version.cells_json, ...versionCellsOf(page) }}
          where id = ${version.id}
        `
      }
    })
  }
}

/** One version's stored content, or null when the id is unknown or belongs to another row. */
export async function getDataRowVersion(
  db: DbClient,
  rowId: string,
  tableId: string,
  versionId: string,
): Promise<DataRowVersionContent | null> {
  const { rows } = await db<{
    id: string
    row_id: string
    version_number: number
    cells_json: Record<string, unknown>
    slug: string
    site_snapshot_id: string | null
    tree_json: unknown
  }>`
    select data_row_versions.id,
           data_row_versions.row_id,
           data_row_versions.version_number,
           data_row_versions.cells_json,
           data_row_versions.slug,
           data_row_versions.site_snapshot_id,
           page_trees.tree_json
    from data_row_versions
    left join page_trees on page_trees.hash = data_row_versions.page_tree_hash
    where data_row_versions.id = ${versionId}
      and data_row_versions.row_id = ${rowId}
    limit 1
  `
  const row = rows[0]
  if (!row) return null
  return {
    id: row.id,
    rowId: row.row_id,
    versionNumber: Number(row.version_number),
    cells: await versionCells(db, tableId, row),
    slug: row.slug,
  }
}

async function versionCells(
  db: DbClient,
  tableId: string,
  row: { row_id: string; cells_json: Record<string, unknown>; site_snapshot_id: string | null; tree_json: unknown },
): Promise<Record<string, unknown> | null> {
  if (tableId !== PAGES_TABLE_ID) return row.cells_json
  if (row.tree_json !== null && row.tree_json !== undefined) {
    return { ...row.cells_json, body: parseStoredPageTree(row.tree_json) }
  }
  if (row.site_snapshot_id) {
    const page = pageInSnapshot(await snapshotPages(db, row.site_snapshot_id), row.row_id)
    return page ? { ...row.cells_json, ...pageToCells(page) } : null
  }
  return null
}
