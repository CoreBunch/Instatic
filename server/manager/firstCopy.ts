import { Database } from 'bun:sqlite'
import { lstat, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { safeParseJson } from '@core/utils/jsonValidate'
import { Type, type Static } from '@core/utils/typeboxHelpers'
import type { DbClient } from '../db/client'
import { ownedTables } from './postgresBridge'
import { FirstCopyOperation } from './schema'

export const CopyReceipt = Type.Object({
  operation: FirstCopyOperation,
  id: Type.String({ pattern: '^tr_[a-f0-9]{24}$' }),
})

export async function appliedCopy(dir: string) {
  try {
    const receipt = safeParseJson(await readFile(join(dir, 'first-copy.json'), 'utf8'), CopyReceipt)
    if (!receipt.ok) throw receipt.error
    return receipt.value
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
    throw error
  }
}

export async function recordCopy(dir: string, receipt: Static<typeof CopyReceipt>) {
  const file = join(dir, 'first-copy.json')
  await writeFile(file + '.tmp', JSON.stringify(receipt), { mode: 0o600 })
  await rename(file + '.tmp', file)
}

/** A first copy must never publish an unclaimed site. */
export function claimedSource(file: string) {
  const db = new Database(file, { readonly: true })
  try {
    return !!db.query(`select 1 from site where branch_id = 'main' and id = 'default' and exists (
      select 1 from users where role_id = 'owner' and status = 'active' and deleted_at is null
    ) limit 1`).get()
  } finally {
    db.close()
  }
}

// Setup may be incomplete on a populated database. Inspect every CMS table,
// including deleted rows. Only the migration seeds may already be present.
const seeds = new Map([
  ['roles', "is_system and id in ('owner', 'admin', 'member', 'client')"],
  ['data_tables', "system and branch_id = 'main' and id in ('pages', 'posts', 'layouts', 'components') and deleted_at is null"],
  ['site_sync_state', 'id = 1 and seq = 0'],
  ['site_branches', "id = 'main' and name = 'main' and base_branch_id is null and created_by_user_id is null"],
])

async function occupancyQuery() {
  // Names come from a pristine in-memory migration run, never the live schema.
  const checks = (await ownedTables()).filter(name => name !== 'schema_migrations').map(name => {
    const seed = seeds.get(name)
    return `select 1 from "${name}"${seed ? ' where not (' + seed + ')' : ''}`
  })
  return checks.join(' union all ') + ' limit 1'
}

let occupancy: Promise<string> | undefined

export async function emptyTarget(db: DbClient, uploads: string): Promise<boolean> {
  // Media listings skip symlinks and unreadable files. A first copy must fail
  // closed even if an entry would have been omitted from such a listing.
  try {
    if (!(await lstat(uploads)).isDirectory() || (await readdir(uploads)).length) return false
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) return false
  }
  occupancy ??= occupancyQuery()
  return (await db.unsafe(await occupancy)).rows.length === 0
}
