import { safeParseJson } from '@core/utils/jsonValidate'
import { Type } from '@core/utils/typeboxHelpers'
import { INSTATIC_VERSION } from '@core/version'
import { createDbClient, type DbClient } from '../db'
import { runMigrations } from '../db/runMigrations'
import { syncSystemRoles } from '../repositories/roles'
import { holdCampaigns } from '../mail/campaigns/copies'
import { countActiveOwners } from '../repositories/users'
import { sessionRevocations } from './database'

const Copy = Type.Object({
  databaseUrl: Type.String({ pattern: '^postgres(ql)?://', maxLength: 8192 }),
  site: Type.String({ pattern: '^[a-z][a-z0-9-]{0,22}$' }),
  reservation: Type.String({ pattern: '^[a-f0-9]{64}$' }),
  version: Type.Literal(INSTATIC_VERSION),
  revokeSessions: Type.Boolean(),
}, { additionalProperties: false })

// Maintenance only. The dedicated login and the fresh, uninitialized reservation
// are supplied by the operator's local installer. Never use the running site's URL.
export async function preparePostgresCopy(raw: string): Promise<void> {
  const request = safeParseJson(raw, Copy)
  if (!request.ok) throw new Error('Invalid recovery request')
  const { databaseUrl, site, reservation, revokeSessions } = request.value
  if (databaseUrl.endsWith('.db')) throw new Error('Expected PostgreSQL')
  const { db, migrations } = createDbClient(databaseUrl)
  async function check(tx: DbClient) {
    const { rows } = await tx`select site_id, installation, initialized from public.instatic_server_site limit 2`
    if (rows.length !== 1 || rows[0]?.site_id !== site || rows[0]?.installation !== reservation || rows[0]?.initialized !== false) {
      throw new Error('Expected the reserved PostgreSQL copy')
    }
  }
  try {
    await check(db)
    await runMigrations(db, migrations)
    await syncSystemRoles(db)
    await db.transaction(async (tx) => {
      await check(tx)
      if (await countActiveOwners(tx) < 1) throw new Error('Expected an active owner')
      if (revokeSessions) {
        for (const statement of Object.values(sessionRevocations)) await tx.unsafe(statement)
      }
      for (const statement of Object.values(holdCampaigns)) await tx.unsafe(statement)
      const result = await tx`update public.instatic_server_site set initialized = true
        where site_id = ${site} and installation = ${reservation} and initialized = false`
      if (result.rowCount !== 1) throw new Error('Lost reservation')
    })
  } finally {
    await db.close()
  }
}
