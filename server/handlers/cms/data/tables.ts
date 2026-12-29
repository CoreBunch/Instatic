/**
 * Data-table endpoints.
 *
 *   GET    /admin/api/cms/data/tables              — list tables
 *   POST   /admin/api/cms/data/tables              — create a table (`content.manage`)
 *   GET    /admin/api/cms/data/tables/:id          — read one table (any data access)
 *   PATCH  /admin/api/cms/data/tables/:id          — partial update (`content.manage`)
 *   DELETE /admin/api/cms/data/tables/:id          — soft delete (`content.manage`)
 *
 *   GET    /admin/api/cms/data/tables/:id/rows          — list rows in a table
 *   POST   /admin/api/cms/data/tables/:id/rows          — create a draft row
 *   GET    /admin/api/cms/data/tables/:id/access        — who may open the table's entries
 *   PUT    /admin/api/cms/data/tables/:id/access        — change it (step-up, takes effect at once)
 *   GET    /admin/api/cms/data/tables/:id/loop-preview  — published rows as LoopItems (editor canvas)
 *
 * The `/tables/:id/rows` and `/loop-preview` routes live here (not in rows.ts)
 * because the URL is rooted under `/tables/...` and the handlers reuse the
 * table-fetch context. `rows.ts` owns every other row-keyed URL.
 *
 * `handleDataTableRoutes` is the dispatcher; one function below per URL
 * pattern owns its own method-routing, body-parsing, and audit emission.
 */
import type { DbClient } from '../../../db/client'
import type { AuthUser } from '../../../repositories/users'
import type { DataTable } from '@core/data/schemas'
import { createAuditEvent } from '../../../repositories/audit'
import {
  applyContentEntryCellsFilter,
  emitContentEntryCreated,
} from '../../../publish/contentEvents'
import {
  createDataTable,
  getDataTable,
  listDataTablesWithCounts,
  softDeleteDataTable,
  updateDataTable,
  appendDataTableFields,
  createDataRow,
  getDataRowBySlug,
  nextFreeDataRowSlug,
  listDataRows,
} from '../../../repositories/data'
import { normalizeDataTableFields } from '@core/data/fields'
import { settleRowSlug } from '@core/data/cells'
import { slugFromTitle } from '@core/utils/slug'
import { fetchPublishedDataRowItems } from '@core/loops/sources/dataRows'
import { parseCellFilter } from '@core/loops/cellFilter'
import { badRequest, jsonResponse, methodNotAllowed, readValidatedBody } from '../../../http'
import { CMS_API_PREFIX, requestAuditContext } from '../shared'
import {
  TableCreateBodySchema,
  TableAccessBodySchema,
  TablePatchBodySchema,
  RowCreateBodySchema,
  type TablePatchBody,
} from './schemas'
import {
  forbidden,
  requireCustomTablesManager,
  requireDataAccess,
  requireDataCreator,
  requireDataTablesRead,
} from './access'
import {
  canManageTable,
  mayRestructure,
  canReadTable,
  canSeeTableSchema,
  seesOnlyOwnRows,
  loadReadableTable,
  rowVisibilityFor,
} from '../../../auth/dataAccess'
import {
  assertSystemTableUpdateAllowed,
  protectedBuiltInCreateCellKey,
} from '@core/data/systemTableGuard'
import { requireStepUp, userHasCapability } from '../../../auth/authz'
import { newPageStructuralCells } from '../../../writePolicy/pageStructuralCells'
import { isMainScope, MAIN_SCOPE, type BranchScope } from '../../../branches/scope'
import { isGrantableMemberTag, PUBLIC_ACCESS } from '@core/members'
import { getTableAccess } from '../../../repositories/data/tableAccess'
import { routeVisibilityChanged, setTableAccess } from '../../../publish/tableAccess'
import { physicalId } from '@core/branches'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildTablePatch(
  body: TablePatchBody,
  actorUserId: string,
): Parameters<typeof updateDataTable>[3] | { error: string } {
  const update: Parameters<typeof updateDataTable>[3] = {}

  if (body.name !== undefined) {
    if (!body.name.trim()) return { error: 'Table name is required' }
    update.name = body.name.trim()
  }
  if (body.slug !== undefined) {
    const slug = slugFromTitle(body.slug.trim())
    if (!slug) return { error: 'Table slug is required' }
    update.slug = slug
  }
  if (body.routeBase !== undefined) {
    update.routeBase = body.routeBase
  }
  if (body.singularLabel !== undefined) {
    if (!body.singularLabel.trim()) return { error: 'Singular label is required' }
    update.singularLabel = body.singularLabel.trim()
  }
  if (body.pluralLabel !== undefined) {
    if (!body.pluralLabel.trim()) return { error: 'Plural label is required' }
    update.pluralLabel = body.pluralLabel.trim()
  }
  if (body.primaryFieldId !== undefined) {
    if (!body.primaryFieldId.trim()) return { error: 'Primary field id is required' }
    update.primaryFieldId = body.primaryFieldId.trim()
  }
  if (body.fields !== undefined) {
    update.fields = normalizeDataTableFields(body.fields)
  }

  if (Object.keys(update).length === 0) return { error: 'Table update is required' }
  update.updatedByUserId = actorUserId
  return update
}

type TableAuditAction =
  | 'data.table.create'
  | 'data.table.update'
  | 'data.table.delete'
  | 'data.table.access'

async function recordTableAuditEvent(
  db: DbClient,
  user: AuthUser,
  req: Request,
  action: TableAuditAction,
  table: DataTable,
): Promise<void> {
  await createAuditEvent(db, {
    actorUserId: user.id,
    action,
    targetType: 'data_table',
    targetId: table.id,
    metadata: { slug: table.slug },
    ...requestAuditContext(req),
  })
}

// ---------------------------------------------------------------------------
// Per-route handlers
// ---------------------------------------------------------------------------

/**
 * The tables list endpoint is read by two distinct audiences:
 *   - Data workspace UI — gated by any data-table read cap (schema browser),
 *     then filtered per family via `canReadTable`.
 *   - Loop / template pickers in the site editor — gated by any `content.*`
 *     access cap because the picker only needs to know what tables exist
 *     to choose a loop source.
 *
 * Either cap family is sufficient to ENTER — the per-table rows are then
 * filtered by `canReadTable` (so a custom-only persona never sees the system
 * tables), while content-row callers (loop picker) keep seeing the full list.
 * Mutations stay strict (`data.custom.tables.manage` — creation is always a
 * custom table).
 */

async function handleTablesCollection(
  req: Request,
  db: DbClient,
  scope: BranchScope,
): Promise<Response> {
  // GET = schema-level read (Data workspace floor; `content.*` callers also
  // accepted because the loop picker calls this and needs to know what tables
  // exist). POST = create a CUSTOM table (`data.custom.tables.manage` + step-up
  // — creating a table changes the public route surface of the site).
  const user = req.method === 'GET'
    ? await requireDataAccess(req, db)
    : await requireCustomTablesManager(req, db)
  if (user instanceof Response) return user

  if (req.method === 'POST') {
    const stepUp = await requireStepUp(req, db, user)
    if (stepUp) return stepUp
  }

  if (req.method === 'GET') {
    const url = new URL(req.url)
    const query = url.searchParams.get('query')?.trim().toLowerCase() ?? ''
    const limitParam = url.searchParams.get('limit')
    const limit = limitParam ? Math.min(Math.max(parseInt(limitParam, 10) || 25, 1), 100) : null

    let tables = await listDataTablesWithCounts(db, scope)

    // Per-family visibility: a custom-only persona (e.g. "client") never sees
    // the system tables. Content-row callers (loop/template pickers) keep the
    // full list so they can choose any table as a loop source.
    tables = tables.filter((t) => canSeeTableSchema(user, t))

    if (query) {
      tables = tables.filter(
        (t) =>
          t.name.toLowerCase().includes(query) ||
          t.slug.toLowerCase().includes(query),
      )
    }

    if (limit !== null) {
      tables = tables.slice(0, limit)
    }

    return jsonResponse({ tables })
  }

  if (req.method === 'POST') {
    const body = await readValidatedBody(req, TableCreateBodySchema)
    if (!body) return badRequest('Invalid table payload')

    const name = body.name.trim()
    if (!name) return badRequest('Table name is required')

    const singularLabel = body.singularLabel?.trim() || name.replace(/s$/i, '') || name
    const pluralLabel = body.pluralLabel?.trim() || name
    const slug = slugFromTitle(body.slug?.trim() || pluralLabel)

    const table = await createDataTable(db, scope, {
      name,
      slug,
      kind: body.kind === 'postType' ? 'postType' : 'data',
      routeBase: body.routeBase,
      singularLabel,
      pluralLabel,
      primaryFieldId: body.primaryFieldId?.trim() || undefined,
      fields: normalizeDataTableFields(body.fields),
      createdByUserId: user.id,
      updatedByUserId: user.id,
    })
    await recordTableAuditEvent(db, user, req, 'data.table.create', table)
    return jsonResponse({ table }, { status: 201 })
  }

  return methodNotAllowed()
}

async function handleTableItem(
  req: Request,
  db: DbClient,
  scope: BranchScope,
  tableId: string,
  uploadsDir: string | undefined,
): Promise<Response> {
  // GET = schema read (Data workspace OR loop pickers in site editor).
  if (req.method === 'GET') {
    const user = await requireDataAccess(req, db)
    if (user instanceof Response) return user
    const table = await getDataTable(db, scope, tableId)
    if (!table) return jsonResponse({ error: 'Table not found' }, { status: 404 })
    // A custom-only persona must not read a system table by id. Content-row
    // callers (loop pickers) may still resolve any table.
    if (!canSeeTableSchema(user, table)) {
      return jsonResponse({ error: 'Table not found' }, { status: 404 })
    }
    return jsonResponse({ table })
  }

  // PATCH/DELETE = schema mutation. Resolve the table first so the manage gate
  // is kind-aware (system vs custom). Step-up gated — schema/route changes
  // affect the public URL surface.
  const user = await requireDataTablesRead(req, db)
  if (user instanceof Response) return user
  const table = await getDataTable(db, scope, tableId)
  if (!table) return jsonResponse({ error: 'Table not found' }, { status: 404 })
  if (!canManageTable(user, table)) return forbidden()
  const stepUp = await requireStepUp(req, db, user)
  if (stepUp) return stepUp

  if (req.method === 'PATCH') {
    const body = await readValidatedBody(req, TablePatchBodySchema)
    if (!body) return badRequest('Invalid table payload')

    if (body.appendFields !== undefined) {
      if (Object.keys(body).length !== 1) {
        return badRequest('Provide only the fields to append')
      }
      const fields = normalizeDataTableFields(body.appendFields)
      if (table.system && fields.some(field => field.builtIn)) {
        return badRequest('System tables cannot add built-in fields')
      }
      const updated = await appendDataTableFields(db, scope, tableId, fields, user.id)
      if (!updated) return jsonResponse({ error: 'Table not found' }, { status: 404 })
      await recordTableAuditEvent(db, user, req, 'data.table.update', updated)
      return jsonResponse({ table: updated })
    }

    const update = buildTablePatch(body, user.id)
    if ('error' in update) return badRequest(update.error)

    // System tables: identity + built-in fields are frozen for everyone.
    const frozenError = assertSystemTableUpdateAllowed(table, update)
    if (frozenError) return badRequest(frozenError)

    const updated = await updateDataTable(db, scope, tableId, update)
    if (!updated) return jsonResponse({ error: 'Table not found' }, { status: 404 })
    // Where the table's entries are served, and under which name its rule is
    // indexed, just changed: nothing cached for the old shape may be served.
    if (isMainScope(scope) && (updated.routeBase !== table.routeBase || updated.slug !== table.slug)) {
      await routeVisibilityChanged(uploadsDir)
    }
    await recordTableAuditEvent(db, user, req, 'data.table.update', updated)
    return jsonResponse({ table: updated })
  }

  if (req.method === 'DELETE') {
    const deleted = await softDeleteDataTable(db, scope, tableId, user.id)
    if (!deleted) return jsonResponse({ error: 'Table cannot be deleted' }, { status: 409 })
    if (isMainScope(scope)) await routeVisibilityChanged(uploadsDir)
    await recordTableAuditEvent(db, user, req, 'data.table.delete', deleted)
    return jsonResponse({ table: deleted })
  }

  return methodNotAllowed()
}

/**
 * Who may open a table's entry routes on the published site. Unlike the rest
 * of a table this is a live setting of the main site, not branch content: it
 * is read and written on main whatever branch the editor is on, and a change
 * applies from the next request (`setTableAccess`).
 */
async function handleTableAccess(
  req: Request,
  db: DbClient,
  tableId: string,
  uploadsDir: string | undefined,
): Promise<Response> {
  const user = await requireDataTablesRead(req, db)
  if (user instanceof Response) return user
  const table = await getDataTable(db, MAIN_SCOPE, tableId)
  if (!table || !canReadTable(user, table)) return jsonResponse({ error: 'Table not found' }, { status: 404 })

  if (req.method === 'GET') {
    return jsonResponse({ access: (await getTableAccess(db, tableId)) ?? PUBLIC_ACCESS })
  }
  if (req.method !== 'PUT') return methodNotAllowed()

  if (!canManageTable(user, table)) return forbidden()
  const stepUp = await requireStepUp(req, db, user)
  if (stepUp) return stepUp
  const body = await readValidatedBody(req, TableAccessBodySchema)
  if (!body) return badRequest('Invalid access rule')
  if (body.access.level === 'tags' && !body.access.tags.every(isGrantableMemberTag)) {
    return badRequest('A tag in the rule cannot be granted to a member')
  }
  if (!(await setTableAccess(db, tableId, body.access, uploadsDir))) {
    return jsonResponse({ error: 'Table not found' }, { status: 404 })
  }
  await recordTableAuditEvent(db, user, req, 'data.table.access', table)
  return jsonResponse({ access: body.access })
}

async function handleTableRows(
  req: Request,
  db: DbClient,
  scope: BranchScope,
  tableId: string,
): Promise<Response> {
  const user = req.method === 'POST'
    ? await requireDataCreator(req, db)
    : await requireDataAccess(req, db)
  if (user instanceof Response) return user

  // A broad content.* capability satisfies the floor above, but listing a
  // table's rows or creating one in it still needs that table family's read
  // capability (GHSA-x69h for the read; the create needs it just the same).
  const table = await loadReadableTable(db, scope, tableId, user)
  if (!table) return jsonResponse({ error: 'Table not found' }, { status: 404 })

  if (req.method === 'GET') {
    return jsonResponse({ rows: await listDataRows(db, scope, tableId, rowVisibilityFor(user)) })
  }

  if (req.method === 'POST') {
    if (!mayRestructure(user, table)) return forbidden()
    const body = await readValidatedBody(req, RowCreateBodySchema)
    if (!body) return badRequest('Invalid row payload')

    // Editor-managed built-in values can't be set through the Data grid.
    if (body.cells) {
      const locked = protectedBuiltInCreateCellKey(table, body.cells)
      if (locked) {
        return badRequest(`The "${locked}" field is managed by the editor and can't be set here.`)
      }
    }

    // Run the `content.entry.cells` filter pipeline before persistence so
    // plugins can validate / normalize / auto-fill cells — the same shared
    // helper the plugin `cms.content.*` surface applies.
    let cells = await applyContentEntryCellsFilter(body.cells ?? {}, {
      scope,
      table,
      entryId: 'new',
      actor: { kind: 'user', userId: user.id },
    })
    // Head settings on a new page need the same right as changing them later.
    // The slug is normalised once and stored as that one value in both the
    // `slug` column and the `slug` cell.
    const settled = settleRowSlug(
      table,
      newPageStructuralCells(tableId, cells, userHasCapability(user, 'site.structure.edit')),
    )
    cells = settled.cells
    let slug = settled.slug

    // A slug collision is an ordinary, recoverable authoring conflict, but the
    // unique index raises a driver error that would otherwise surface as an
    // opaque 500 — leaving the caller (often a script or an MCP connector) to
    // guess whether it hit a bug or a duplicate. Name it instead.
    if (slug) {
      const clash = await getDataRowBySlug(db, scope, tableId, slug)
      if (clash && body.allocateSlug) {
        // The caller asked for a new row, not for this exact slug: the list it
        // derived the slug from can be stale or still loading, so the free
        // name is picked here, against the table itself.
        slug = await nextFreeDataRowSlug(db, scope, tableId, slug)
        cells = { ...cells, slug }
      } else if (clash) {
        return jsonResponse(
          { error: `A row with slug "${slug}" already exists in this table.`, conflictRowId: clash.id },
          { status: 409 },
        )
      }
    }

    const row = await createDataRow(db, scope, { tableId, cells, slug }, user.id)
    await emitContentEntryCreated(db, scope, row.id, { kind: 'user', userId: user.id })
    await createAuditEvent(db, {
      actorUserId: user.id,
      action: 'data.row.create',
      targetType: 'data_row',
      targetId: row.id,
      metadata: { tableId, slug: row.slug },
      ...requestAuditContext(req),
    })
    return jsonResponse({ row }, { status: 201 })
  }

  return methodNotAllowed()
}

// Editor canvas preview: real published rows projected as LoopItems via the
// same code path the publisher uses (`fetchPublishedDataRowItems`). The
// canvas hook `useLoopPreviewItems` falls back to synthetic preview items
// when this returns an empty list, so the loop body stays visible even when
// no rows are published yet.
async function handleTableLoopPreview(
  req: Request,
  db: DbClient,
  scope: BranchScope,
  tableId: string,
): Promise<Response> {
  if (req.method !== 'GET') return methodNotAllowed()

  const user = await requireDataAccess(req, db)
  if (user instanceof Response) return user

  // The preview returns whole rows, so it rides the row routes' rules: the
  // table family must be open to the caller, and where the rows are not the
  // published ones (a `data` table, or drafts on a branch) the caller must be
  // allowed to see every row, not just its own. The canvas falls back to
  // sample items when this answers 404.
  const table = await loadReadableTable(db, scope, tableId, user)
  const showsUnpublishedRows = table?.kind === 'data' || !isMainScope(scope)
  if (!table || (showsUnpublishedRows && seesOnlyOwnRows(user))) {
    return jsonResponse({ error: 'Table not found' }, { status: 404 })
  }

  const url = new URL(req.url)
  const orderBy = url.searchParams.get('orderBy') ?? 'publishedAt'
  const direction = url.searchParams.get('direction') === 'asc' ? 'asc' : 'desc'
  const rawLimit = Number.parseInt(url.searchParams.get('limit') ?? '6', 10)
  const limit = Math.min(Math.max(Number.isFinite(rawLimit) ? rawLimit : 6, 1), 50)
  const rawOffset = Number.parseInt(url.searchParams.get('offset') ?? '0', 10)
  const offset = Math.max(Number.isFinite(rawOffset) ? rawOffset : 0, 0)

  // The canvas preview must apply the loop's cell condition too, or the
  // editor shows rows the published page will not.
  const cellFilter = parseCellFilter({
    cellField: url.searchParams.get('cellField') ?? '',
    cellOperator: url.searchParams.get('cellOperator') ?? '',
    cellValue: url.searchParams.get('cellValue') ?? '',
  })

  const result = await fetchPublishedDataRowItems(db, {
    // The loop source binds PHYSICAL table ids; on a branch the rows are
    // drafts (publishing is main-only).
    tableId: physicalId(scope.branchId, tableId),
    drafts: !isMainScope(scope),
    orderBy,
    direction,
    limit,
    offset,
    cellFilter,
  })
  return jsonResponse(result)
}

// ---------------------------------------------------------------------------
// Route patterns
// ---------------------------------------------------------------------------

const TABLE_ITEM_PATTERN = /^\/admin\/api\/cms\/data\/tables\/([^/]+)$/
const TABLE_ACCESS_PATTERN = /^\/admin\/api\/cms\/data\/tables\/([^/]+)\/access$/
const TABLE_ROWS_PATTERN = /^\/admin\/api\/cms\/data\/tables\/([^/]+)\/rows$/
const TABLE_LOOP_PREVIEW_PATTERN = /^\/admin\/api\/cms\/data\/tables\/([^/]+)\/loop-preview$/

// ---------------------------------------------------------------------------
// Dispatcher
// ---------------------------------------------------------------------------

export async function handleDataTableRoutes(
  req: Request,
  db: DbClient,
  scope: BranchScope,
  options: { uploadsDir?: string } = {},
): Promise<Response | null> {
  const { pathname } = new URL(req.url)

  if (pathname === `${CMS_API_PREFIX}/data/tables`) {
    return handleTablesCollection(req, db, scope)
  }

  // Sub-routes must match before the bare `/tables/:id` so that pattern
  // doesn't swallow `:id/rows` or `:id/loop-preview` (regex `[^/]+`
  // matches the whole tail).
  const loopPreviewMatch = pathname.match(TABLE_LOOP_PREVIEW_PATTERN)
  if (loopPreviewMatch) {
    return handleTableLoopPreview(req, db, scope, decodeURIComponent(loopPreviewMatch[1]))
  }

  const accessMatch = pathname.match(TABLE_ACCESS_PATTERN)
  if (accessMatch) {
    return handleTableAccess(req, db, decodeURIComponent(accessMatch[1]), options.uploadsDir)
  }

  const rowsMatch = pathname.match(TABLE_ROWS_PATTERN)
  if (rowsMatch) {
    return handleTableRows(req, db, scope, decodeURIComponent(rowsMatch[1]))
  }

  const itemMatch = pathname.match(TABLE_ITEM_PATTERN)
  if (itemMatch) {
    return handleTableItem(req, db, scope, decodeURIComponent(itemMatch[1]), options.uploadsDir)
  }

  return null
}
