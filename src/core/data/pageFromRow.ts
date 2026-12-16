/**
 * Bidirectional adapter between `Page` (in-memory type) and `DataRow` / `DataRowCells`
 * (the unified storage layer).
 *
 * Pages are stored in `data_rows` where `table_id = 'pages'`. The `pages`
 * system table fields map to Page fields as follows:
 *
 *   cells.title              → page.title
 *   cells.slug (= row.slug)  → page.slug (denormalized on data_rows.slug)
 *   cells.body               → { nodes, rootNodeId } (pageTree field)
 *   cells.templateEnabled    → page.template.enabled
 *   cells.templateTarget     → page.template.target (stored as JSON object)
 *   cells.templatePriority   → page.template.priority
 *   cells.access             → page.access (absent = public)
 *   cells.seo                → page.seo (absent = no page-level head settings)
 *
 * Ownership is mapped between DataRow user-id columns and Page optional fields:
 *   row.authorUserId        → page.ownerUserId
 *   row.createdByUserId     → page.createdByUserId
 *   row.updatedByUserId     → page.updatedByUserId
 */

import type { Page, PageNode, PageTemplateConfig } from '@core/page-tree'
import { parsePageNode, parsePageSeo, parsePageTemplate, reindexNodeParents } from '@core/page-tree'
import type { DataRow, DataRowCells } from '@core/data/schemas'
import { parseAccessRule } from '@core/members'

// ---------------------------------------------------------------------------
// DataRow → Page
// ---------------------------------------------------------------------------

/**
 * Reconstruct a `Page` from a `DataRow` (table_id = 'pages').
 *
 * The conversion is best-effort: missing or malformed cells fall back to safe
 * defaults (empty title, empty nodes, etc.) so a corrupt row doesn't prevent
 * loading the rest of the site. Structural validation (slug syntax, rootNodeId
 * presence) is enforced by `validatePages` in `@core/persistence/validate`.
 */
export function pageFromRow(row: DataRow): Page {
  const cells = row.cells

  // body field: NodeTree<PageNode>  { nodes: {...}, rootNodeId: '...' }
  const nodes: Record<string, PageNode> = {}
  let rootNodeId = ''
  const body = cells.body
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const b = body as Record<string, unknown>
    if (b.nodes && typeof b.nodes === 'object' && !Array.isArray(b.nodes)) {
      // Rows can be written outside the editor (the data API, an import), so
      // every node goes through the tolerant parser: missing maps become
      // empty, a node without an id or module is dropped, and the collab
      // seeder never meets a shape it cannot build.
      for (const [id, raw] of Object.entries(b.nodes as Record<string, unknown>)) {
        const node = parseNode(id, raw)
        if (node) nodes[id] = node
      }
    }
    if (typeof b.rootNodeId === 'string') {
      rootNodeId = b.rootNodeId
    }
  }

  // As in parsePage, derive parent links from children after parsing the full tree.
  reindexNodeParents(nodes)

  const title = typeof cells.title === 'string' ? cells.title : ''

  // Template reconstruction
  const template = readTemplateFromCells(cells)
  const access = parseAccessRule(cells.access)
  const seo = parsePageSeo(cells.seo)

  return {
    id: row.id,
    slug: row.slug,
    title,
    nodes,
    rootNodeId,
    ...(template !== null ? { template } : {}),
    ...(access.level !== 'public' ? { access } : {}),
    ...(seo ? { seo } : {}),
    ownerUserId: row.authorUserId ?? null,
    createdByUserId: row.createdByUserId ?? null,
    updatedByUserId: row.updatedByUserId ?? null,
  }
}

function parseNode(id: string, raw: unknown): PageNode | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  try {
    return parsePageNode({ id, ...(raw as Record<string, unknown>) }, `nodes.${id}`)
  } catch {
    // A node the parser cannot make sense of is dropped, not crashed on:
    // validatePages reports the structural problem where it can be fixed.
    return null
  }
}

function readTemplateFromCells(cells: DataRowCells): PageTemplateConfig | null {
  if (cells.templateEnabled !== true) return null
  return parsePageTemplate({
    enabled: true,
    target: cells.templateTarget,
    priority: cells.templatePriority,
  })
}

// ---------------------------------------------------------------------------
// Page → DataRowCells
// ---------------------------------------------------------------------------

/**
 * Convert a `Page` to the `DataRowCells` shape for storage in `data_rows`.
 *
 * The `slug` field is returned in cells AND should also be passed as the
 * `slug` parameter to `createDataRow` / `saveDataRowDraft` (the denormalized
 * column on `data_rows`).
 */
export function pageToCells(page: Page): DataRowCells {
  const cells: DataRowCells = {
    title: page.title,
    slug: page.slug,
    body: {
      nodes: page.nodes,
      rootNodeId: page.rootNodeId,
    },
  }

  if (page.template) {
    cells.templateEnabled = true
    cells.templateTarget = page.template.target
    cells.templatePriority = page.template.priority
  }
  if (page.access && page.access.level !== 'public') cells.access = page.access
  // Normalised on the way out too: the editor store and the agent tool are
  // not the only writers of a Page, and the cell must only hold a valid value.
  const seo = parsePageSeo(page.seo)
  if (seo) cells.seo = seo

  return cells
}

/** Every cell `pageToCells` can write. Any other cell on a page row is a field the Page does not own. */
const PAGE_CELL_KEYS = ['title', 'slug', 'body', 'templateEnabled', 'templateTarget', 'templatePriority', 'access', 'seo'] as const

/**
 * Replace the cells a `Page` owns with `pageCells` (from `pageToCells`), and
 * keep every other cell — custom fields on the pages table — as it is. A
 * page cell missing from `pageCells` is removed, so a page that was not a
 * template then is not left with a stale template setting.
 */
export function replacePageCells(cells: DataRowCells, pageCells: DataRowCells): DataRowCells {
  const next: DataRowCells = { ...cells }
  for (const key of PAGE_CELL_KEYS) delete next[key]
  return { ...next, ...pageCells }
}
