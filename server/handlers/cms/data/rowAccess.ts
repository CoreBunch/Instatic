/** Loading a row for a request, with the answers every row route gives when it may not. */
import type { DataRow } from '@core/data/schemas'
import type { DbClient } from '../../../db/client'
import type { AuthUser } from '../../../repositories/users'
import type { BranchScope } from '../../../branches/scope'
import { resolveRowAccess, type RowCheck } from '../../../auth/dataAccess'
import { jsonResponse } from '../../../http'
import { forbidden } from './access'

const ROW_NOT_FOUND_BODY = { error: 'Data row not found' }

export function rowNotFound(): Response {
  return jsonResponse(ROW_NOT_FOUND_BODY, { status: 404 })
}

/**
 * Load a row and run the caller's access check. Returns a Response on
 * 404 / forbidden so call sites can `if (row instanceof Response) return row`.
 */
// Bind the shared row-access decision to HTTP: an invisible row (missing, or in
// a table family the user cannot see) answers 404 so the id leaks nothing; a
// visible row the operation is not permitted on answers 403.
export async function loadRowForAccess(
  db: DbClient,
  scope: BranchScope,
  rowId: string,
  user: AuthUser,
  check: RowCheck,
): Promise<DataRow | Response> {
  const access = await resolveRowAccess(db, scope, rowId, user, check)
  if (access.kind === 'not-found') return rowNotFound()
  if (access.kind === 'forbidden') return forbidden()
  return access.row
}
