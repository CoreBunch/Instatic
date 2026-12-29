/**
 * Hydrated read queries for data rows.
 *
 *   listDataRows          — non-deleted rows in a table, optionally restricted
 *                           to rows owned by the calling user
 *   getDataRow            — a single hydrated row (the canonical re-read every
 *                           mutation funnels through)
 *   getDataRowMany        — many hydrated rows by id, one IN-list query
 *   getDataRowBySlug      — a single row by its denormalized slug
 *   countDataRows         — non-deleted row count for a table
 *   listDataAuthorOptions — active users for the author picker
 *
 * Every id in and out is LOGICAL; the branch comes from `scope` and is
 * folded into the physical ids the SQL binds (see `@core/branches`).
 */
import { logicalIdOf, physicalId } from '@core/branches'
import type { DbClient } from '../../../db/client'
import type { BranchScope } from '../../../branches/scope'
import type { DataRow } from '@core/data/schemas'
import { selectHydratedDataRows, isOwnedByUser, placeholder } from './mapper'

interface ListDataRowsVisibility {
  /**
   * When set, only rows whose effective owner is this user id are returned.
   * Ownership: author overrides; when no author is assigned the creator is
   * the effective owner.
   */
  ownerUserId?: string | null
}

interface DataAuthorRow {
  id: string
  email: string
  display_name: string | null
  role_slug: string | null
  role_name: string | null
}

export async function listDataRows(
  db: DbClient,
  scope: BranchScope,
  tableId: string,
  visibility: ListDataRowsVisibility = {},
): Promise<DataRow[]> {
  const dataRows = await selectHydratedDataRows(db, scope, {
    where: `data_rows.table_id = ${placeholder(db.dialect, 1)} and data_rows.deleted_at is null`,
    params: [physicalId(scope.branchId, tableId)],
    tail: 'order by data_rows.updated_at desc, data_rows.created_at desc',
  })
  if (visibility.ownerUserId) {
    const ownerUserId = visibility.ownerUserId
    return dataRows.filter((row) => isOwnedByUser(row, ownerUserId))
  }
  return dataRows
}

interface DataRowIdSlug {
  id: string
  slug: string
}

/**
 * Lightweight (id, slug) projection of a table's non-deleted rows. The
 * transactional site-document save needs exactly this — the replace-mode reap
 * diff and the cross-row slug-uniqueness check — so it must not pay the
 * hydrated SELECT's full `cells_json` parse per row per save.
 */
export async function listDataRowIdSlugs(
  db: DbClient,
  scope: BranchScope,
  tableId: string,
): Promise<DataRowIdSlug[]> {
  const { rows } = await db<DataRowIdSlug>`
    select logical_id as id, slug from data_rows
    where table_id = ${physicalId(scope.branchId, tableId)}
      and branch_id = ${scope.branchId}
      and deleted_at is null
  `
  return rows
}

/**
 * Ids of a table's SOFT-DELETED rows. The roster reconcile needs them to tell
 * "create a new row" apart from "revive a reaped row whose id the client
 * re-submitted" (undo of a delete) — a plain insert on the latter would hit
 * the soft-deleted row's primary key.
 */
export async function listSoftDeletedDataRowIds(
  db: DbClient,
  scope: BranchScope,
  tableId: string,
): Promise<string[]> {
  const { rows } = await db<{ id: string }>`
    select logical_id as id from data_rows
    where table_id = ${physicalId(scope.branchId, tableId)}
      and branch_id = ${scope.branchId}
      and deleted_at is not null
  `
  return rows.map((r) => r.id)
}

export interface DataRowSeq {
  id: string
  seq: number
}

/**
 * Lean (id, seq) projection for a set of row ids in one table — the
 * transactional save's conflict check. Deliberately NO `deleted_at` filter:
 * a remote soft-delete stamps the row's seq, and a stale client editing that
 * row must see it as a conflict, not as absence. Runs INSIDE the save
 * transaction (after `allocateSiteSeq` — the counter-row lock serializes
 * concurrent saves, so the read is exact).
 */
export async function listDataRowSeqs(
  db: DbClient,
  scope: BranchScope,
  tableId: string,
  rowIds: ReadonlyArray<string>,
): Promise<DataRowSeq[]> {
  if (rowIds.length === 0) return []
  const placeholders = rowIds.map((_, i) => placeholder(db.dialect, i + 2)).join(', ')
  const { rows } = await db.unsafe<DataRowSeq>(
    `select logical_id as id, seq from data_rows
     where table_id = ${placeholder(db.dialect, 1)} and id in (${placeholders})
       and branch_id = ${placeholder(db.dialect, rowIds.length + 2)}`,
    [
      physicalId(scope.branchId, tableId),
      ...rowIds.map((rowId) => physicalId(scope.branchId, rowId)),
      scope.branchId,
    ],
  )
  return rows.map((r) => ({ id: r.id, seq: Number(r.seq) }))
}

export interface ChangedDataRowRef {
  id: string
  tableId: string
  seq: number
  deleted: boolean
}

/**
 * Lean refs of every row in the given tables whose seq is PAST the client's
 * cursor — the reconnect delta of the live-sync channel. Soft-deleted rows
 * included (a deletion the client missed must surface as a `rows-deleted`
 * hint, not as silence). O(delta) via `data_rows_table_seq_idx`.
 */
export async function listChangedDataRowRefsSince(
  db: DbClient,
  scope: BranchScope,
  tableIds: ReadonlyArray<string>,
  cursor: number,
): Promise<ChangedDataRowRef[]> {
  if (tableIds.length === 0) return []
  const placeholders = tableIds.map((_, i) => placeholder(db.dialect, i + 2)).join(', ')
  const { rows } = await db.unsafe<{ id: string; table_id: string; seq: number; deleted_at: string | null }>(
    `select logical_id as id, table_id, seq, deleted_at from data_rows
     where seq > ${placeholder(db.dialect, 1)} and table_id in (${placeholders})
       and branch_id = ${placeholder(db.dialect, tableIds.length + 2)}
     order by seq asc`,
    [cursor, ...tableIds.map((tableId) => physicalId(scope.branchId, tableId)), scope.branchId],
  )
  return rows.map((row) => ({
    id: row.id,
    tableId: logicalIdOf(scope.branchId, row.table_id),
    seq: Number(row.seq),
    deleted: row.deleted_at !== null,
  }))
}

export async function getDataRow(
  db: DbClient,
  scope: BranchScope,
  rowId: string,
): Promise<DataRow | null> {
  const rows = await selectHydratedDataRows(db, scope, {
    where: `data_rows.id = ${placeholder(db.dialect, 1)} and data_rows.deleted_at is null`,
    params: [physicalId(scope.branchId, rowId)],
    tail: 'limit 1',
  })
  return rows[0] ?? null
}

/**
 * Read many non-deleted hydrated rows by id in ONE IN-list query. Rows come
 * back in no particular order — callers index them by id; an id absent from
 * the result is missing or soft-deleted. Used by the bulk plugin-content
 * handlers to validate/diff a batch without one round-trip per row.
 */
export async function getDataRowMany(
  db: DbClient,
  scope: BranchScope,
  rowIds: ReadonlyArray<string>,
): Promise<DataRow[]> {
  if (rowIds.length === 0) return []
  const placeholders = rowIds.map((_, i) => placeholder(db.dialect, i + 1)).join(', ')
  return selectHydratedDataRows(db, scope, {
    where: `data_rows.id in (${placeholders}) and data_rows.deleted_at is null`,
    params: rowIds.map((rowId) => physicalId(scope.branchId, rowId)),
  })
}

export interface StoredRowPlace {
  id: string
  tableId: string
  system: boolean
  /** Served to visitors: published, and not in the trash. */
  live: boolean
  authorUserId: string | null
  createdByUserId: string | null
}

/**
 * Which table each of these row ids currently sits in, who owns it and
 * whether it is live, soft-deleted rows and soft-deleted tables included. An import upsert
 * conflicts on the row id whatever the row's state, so the import access
 * check asks with the same reach. Ids with no row are absent from the result.
 */
export async function listStoredRowPlaces(
  db: DbClient,
  scope: BranchScope,
  rowIds: ReadonlyArray<string>,
): Promise<StoredRowPlace[]> {
  const found: StoredRowPlace[] = []
  const CHUNK = 500
  for (let start = 0; start < rowIds.length; start += CHUNK) {
    const chunk = rowIds.slice(start, start + CHUNK)
    const placeholders = chunk.map((_, i) => placeholder(db.dialect, i + 1)).join(', ')
    const { rows } = await db.unsafe<{
      id: string
      table_id: string
      status: string
      deleted_at: string | null
      system: boolean | number
      author_user_id: string | null
      created_by_user_id: string | null
    }>(
      `select data_rows.logical_id as id, data_tables.logical_id as table_id, data_tables.system as system,
              data_rows.status as status, data_rows.deleted_at as deleted_at,
              data_rows.author_user_id as author_user_id, data_rows.created_by_user_id as created_by_user_id
       from data_rows join data_tables on data_tables.id = data_rows.table_id
       where data_rows.id in (${placeholders})`,
      chunk.map((rowId) => physicalId(scope.branchId, rowId)),
    )
    for (const row of rows) {
      found.push({
        id: row.id,
        tableId: row.table_id,
        system: Boolean(row.system),
        live: row.status === 'published' && row.deleted_at === null,
        authorUserId: row.author_user_id,
        createdByUserId: row.created_by_user_id,
      })
    }
  }
  return found
}

/**
 * Read a non-deleted row in a table by its denormalized slug. Plain ANSI
 * SQL — the `data_rows_table_slug_active_idx` index covers this query
 * (the `where slug <> ''` partial guard does not exclude the lookup here
 * because we pass an explicit slug).
 */
export async function getDataRowBySlug(
  db: DbClient,
  scope: BranchScope,
  tableId: string,
  slug: string,
): Promise<DataRow | null> {
  const { rows } = await db<{ id: string }>`
    select logical_id as id from data_rows
    where table_id = ${physicalId(scope.branchId, tableId)}
      and branch_id = ${scope.branchId}
      and slug = ${slug}
      and deleted_at is null
    limit 1
  `
  return rows[0] ? getDataRow(db, scope, rows[0].id) : null
}

/**
 * The first of `slug-2`, `slug-3`, … that no live row in the table uses.
 * Call it once `slug` itself is known to be taken.
 */
export async function nextFreeDataRowSlug(
  db: DbClient,
  scope: BranchScope,
  tableId: string,
  slug: string,
): Promise<string> {
  const prefix = `${slug}-`
  const { rows } = await db<{ slug: string }>`
    select slug from data_rows
    where table_id = ${physicalId(scope.branchId, tableId)}
      and branch_id = ${scope.branchId}
      and deleted_at is null
      and substr(slug, 1, ${prefix.length}) = ${prefix}
  `
  const taken = new Set(rows.map((row) => row.slug))
  let suffix = 2
  while (taken.has(`${prefix}${suffix}`)) suffix += 1
  return `${prefix}${suffix}`
}

/** Count non-deleted rows in a table — one indexed COUNT. */
export async function countDataRows(db: DbClient, scope: BranchScope, tableId: string): Promise<number> {
  const { rows } = await db<{ count: number | string }>`
    select count(*) as count
    from data_rows
    where table_id = ${physicalId(scope.branchId, tableId)}
      and branch_id = ${scope.branchId}
      and deleted_at is null
  `
  return Number(rows[0]?.count ?? 0)
}

export async function listDataAuthorOptions(
  db: DbClient,
): Promise<Array<{ id: string; email: string; displayName: string; roleSlug: string | null; roleName: string | null }>> {
  const { rows } = await db<DataAuthorRow>`
    select users.id,
           users.email,
           users.display_name,
           roles.slug as role_slug,
           roles.name as role_name
    from users
    join roles on roles.id = users.role_id
    where users.deleted_at is null
      and users.status = ${'active'}
    order by users.display_name asc, users.email asc
  `
  return rows.map((row) => ({
    id: row.id,
    email: row.email,
    displayName: row.display_name ?? row.email ?? row.id,
    roleSlug: row.role_slug,
    roleName: row.role_name,
  }))
}
