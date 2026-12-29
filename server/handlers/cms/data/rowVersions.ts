/** A row's published versions: listing them, and copying one back into the draft. */
import { replacePageCells } from '@core/data/pageFromRow'
import { rowSlugError, settleRowSlug } from '@core/data/cells'
import type { DbClient } from '../../../db/client'
import type { BranchScope } from '../../../branches/scope'
import { canReadDataRow, canRestructureDataRow } from '../../../auth/dataAccess'
import { createAuditEvent } from '../../../repositories/audit'
import {
  getDataRowBySlug,
  getDataRowVersion,
  getDataTable,
  listDataRowVersions,
  saveDataRowDraft,
} from '../../../repositories/data'
import { applyContentEntryCellsFilter, emitContentEntryUpdated } from '../../../publish/contentEvents'
import { keepPageStructuralCells } from '../../../writePolicy/pageStructuralCells'
import { badRequest, jsonResponse } from '../../../http'
import { requestAuditContext } from '../shared'
import type { RouteParams } from '../routeTable'
import { requireDataAccess, requireDataEditor } from './access'
import { loadRowForAccess, rowNotFound } from './rowAccess'

/**
 * GET /admin/api/cms/data/rows/:id/versions — every published version of
 * the row, newest first. Versions come from publishes on main; the list is
 * the same from any branch because the row's logical id is shared.
 */
export async function handleRowVersionsList(
  req: Request,
  db: DbClient,
  params: RouteParams,
  scope: BranchScope,
): Promise<Response> {
  const user = await requireDataAccess(req, db)
  if (user instanceof Response) return user
  const row = await loadRowForAccess(db, scope, params.id, user, canReadDataRow)
  if (row instanceof Response) return row
  return jsonResponse({ versions: await listDataRowVersions(db, row.id, row.tableId) })
}

/**
 * POST /admin/api/cms/data/rows/:id/versions/:versionId/restore — copy a
 * published version's content back into the row's DRAFT on the request's
 * branch. Nothing is published: the restored draft still goes through
 * publish (on main) or merge (on a branch).
 */
export async function handleRowVersionRestore(
  req: Request,
  db: DbClient,
  params: RouteParams,
  scope: BranchScope,
): Promise<Response> {
  const user = await requireDataEditor(req, db)
  if (user instanceof Response) return user
  const current = await loadRowForAccess(db, scope, params.id, user, canRestructureDataRow)
  if (current instanceof Response) return current
  const version = await getDataRowVersion(db, current.id, current.tableId, params.versionId)
  if (!version) return jsonResponse({ error: 'Version not found' }, { status: 404 })
  if (!version.cells) {
    return jsonResponse(
      { error: `Version ${version.versionNumber} can no longer be restored: its content is no longer stored` },
      { status: 409 },
    )
  }
  const table = await getDataTable(db, scope, current.tableId)
  if (!table) return rowNotFound()

  // The restored cells go through the same pipeline as a draft save: the
  // `content.entry.cells` filter, then the slug derived from the cells —
  // the version's stored slug may since have been taken by another row.
  // A page version holds what the Page owns; custom fields stay as they are now.
  const versionCells = current.tableId === 'pages' ? replacePageCells(current.cells, version.cells) : version.cells
  const restored = await applyContentEntryCellsFilter(versionCells, {
    scope,
    table,
    entryId: current.id,
    actor: { kind: 'user', userId: user.id },
  })
  // Restoring brings back a page's content, never who may open it or its
  // head settings: both stay as they are now, whatever the old version carried.
  const { cells, slug } = settleRowSlug(table, keepPageStructuralCells(current, restored))
  const slugError = slug === current.slug ? null : rowSlugError(table, slug)
  if (slugError) return badRequest(slugError)
  if (slug) {
    const holder = await getDataRowBySlug(db, scope, table.id, slug)
    if (holder && holder.id !== current.id) {
      return jsonResponse(
        { error: `Another ${table.singularLabel.toLowerCase()} now uses the slug "${slug}"; change its slug first` },
        { status: 409 },
      )
    }
  }

  const row = await saveDataRowDraft(db, scope, current.id, { cells, slug }, user.id)
  if (!row) return rowNotFound()
  await emitContentEntryUpdated(
    db,
    scope,
    current.id,
    Object.keys(cells).filter((key) => JSON.stringify(cells[key]) !== JSON.stringify(current.cells[key])),
    { kind: 'user', userId: user.id },
  )
  await createAuditEvent(db, {
    actorUserId: user.id,
    action: 'version.restore',
    targetType: 'data_row',
    targetId: current.id,
    metadata: { versionId: version.id, versionNumber: version.versionNumber, branchId: scope.branchId },
    ...requestAuditContext(req),
  })
  return jsonResponse({ row })
}
