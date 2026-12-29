/**
 * Authorization for browser-relayed MCP content tools.
 *
 * The browser executes a relayed tool with the connector owner's admin cookie,
 * which may be more powerful than the deliberately narrowed connector token.
 * The generic tool gate checks the connector's capability names; this module
 * completes that check with the shared access rules (table family plus
 * own-vs-any ownership) before the request reaches the browser, so the cookie
 * cannot widen the delegated authority. Same rules as the HTTP data routes
 * and the server-side read tools: one decision, three callers.
 *
 * Every relayed content tool has a rule here. A tool without one is refused,
 * so a new tool cannot reach the browser unchecked.
 */
import type { CoreCapability } from '@core/capabilities'
import type { DbClient } from '../../db/client'
import type { BranchScope } from '../../branches/scope'
import {
  canEditDataRow,
  canPublishDataRow,
  canReadDataRow,
  canRestructureDataRow,
  canRetractDataRow,
  loadReadableTable,
  mayRestructure,
  resolveRowAccess,
  type DataPrincipal,
  type RowCheck,
} from '../../auth/dataAccess'

type ContentToolRule =
  /** Acts on one document: the row check that operation needs. */
  | { on: 'document'; check: RowCheck }
  /** Acts on one document, and the check depends on the status it is given. */
  | { on: 'status' }
  /** Acts on one collection: the principal must be able to open that table, and to add rows if it `creates` one. */
  | { on: 'collection'; creates?: true }

const CONTENT_TOOL_RULES: ReadonlyMap<string, ContentToolRule> = new Map<string, ContentToolRule>([
  ['content_create_document', { on: 'collection', creates: true }],
  ['content_set_active_collection', { on: 'collection' }],
  ['content_set_active_document', { on: 'document', check: canReadDataRow }],
  ['content_delete_document', { on: 'document', check: canRestructureDataRow }],
  ['content_set_document_field', { on: 'document', check: canRestructureDataRow }],
  ['content_set_document_fields', { on: 'document', check: canRestructureDataRow }],
  ['content_set_document_author', { on: 'document', check: canEditDataRow }],
  ['content_set_document_status', { on: 'status' }],
])

/** Putting an entry live needs the publish right; taking it back to draft or unpublishing it is an edit, as on the HTTP routes. */
function statusCheck(input: unknown): RowCheck {
  const status = inputString(input, 'status')
  return status === 'published' || status === 'scheduled' ? canPublishDataRow : canRetractDataRow
}

function inputString(input: unknown, key: 'documentId' | 'tableId' | 'status'): string {
  const value = input !== null && typeof input === 'object' ? (input as Record<string, unknown>)[key] : undefined
  if (typeof value !== 'string') throw new Error(`Validated content tool input is missing ${key}.`)
  return value
}

export async function authorizeMcpContentTool(
  db: DbClient,
  userId: string,
  capabilities: readonly CoreCapability[],
  toolName: string,
  input: unknown,
  /** The branch the connected workspace has open: the tool acts there. */
  scope: BranchScope,
): Promise<void> {
  const rule = CONTENT_TOOL_RULES.get(toolName)
  if (!rule) throw new Error(`Tool ${toolName} has no relay authorization rule.`)
  const principal: DataPrincipal = { id: userId, capabilities }

  if (rule.on === 'collection') {
    const tableId = inputString(input, 'tableId')
    const table = await loadReadableTable(db, scope, tableId, principal)
    if (!table) throw new Error(`Collection ${tableId} not found.`)
    if (rule.creates && !mayRestructure(principal, table)) {
      throw new Error(`Tool ${toolName} is not permitted for collection ${tableId}.`)
    }
    return
  }

  const documentId = inputString(input, 'documentId')
  const access = await resolveRowAccess(db, scope, documentId, principal, rule.on === 'status' ? statusCheck(input) : rule.check)
  if (access.kind === 'not-found') throw new Error(`Document ${documentId} not found.`)
  if (access.kind === 'forbidden') {
    throw new Error(`Tool ${toolName} is not permitted for document ${documentId}.`)
  }
}
