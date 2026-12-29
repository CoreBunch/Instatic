import { SQL } from 'bun'
import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { join } from 'node:path'
import { managedDirectory, protectedText } from './host'
import { inspectHost } from './inspect'
import { checkPostgresUrl } from './postgresBackup'
import { environmentValue, paths } from './service'

function target(raw: string) {
  checkPostgresUrl(raw)
  const url = new URL(raw)
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(host)
  return {
    endpoint: (local ? 'localhost' : host) + ':' + (url.port || '5432'),
    role: decodeURIComponent(url.username),
    database: decodeURIComponent(url.pathname.slice(1)),
  }
}

// Compare logical endpoints, including common loopback aliases. Never connect
// with another site's credentials or assume names are global across providers.
export function provisionScope(url: string, siblings: readonly string[]) {
  const { endpoint, role, database } = target(url)
  const peers = []
  for (const raw of siblings) {
    const peer = target(raw)
    if (peer.endpoint !== endpoint) continue
    if (peer.role === role || peer.database === database)
      throw new Error('Use a distinct PostgreSQL login and database for each site on this server.')
    peers.push({ role: peer.role, database: peer.database })
  }
  return { role, database, peers }
}

const Accepted = Type.Tuple([Type.Object({ accepted: Type.Literal(true) })])

/** Read-only admission with the proposed login. Recheck grants on install retries. */
export async function verifyPostgresAccess(url: string, siblings: readonly string[]) {
  const { role, database, peers } = provisionScope(url, siblings)
  try {
    const db = new SQL(url, { max: 1, connectionTimeout: 5 })
    try {
      // The CMS creates its own tables, indexes and triggers. Database or
      // cluster administration is unnecessary. Include indirect membership
      // even with NOINHERIT, since a role can still be selectable explicitly.
      const admission: unknown = await db`
        select current_user = session_user and current_user = ${role}
          and current_database() = ${database} and current_schema() = 'public'
          and pg_catalog.has_schema_privilege('public', 'USAGE')
          and pg_catalog.has_schema_privilege('public', 'CREATE')
          and not exists (
            select 1 from pg_catalog.pg_roles r
            where pg_catalog.pg_has_role(r.oid, 'MEMBER') and (
              r.rolsuper or r.rolcreaterole or r.rolcreatedb or r.rolreplication or r.rolbypassrls
              or (r.rolcanlogin and r.rolname <> current_user)
              or (r.rolname ~ '^pg_' and r.rolname <> 'pg_database_owner')
            )
          ) as accepted`
      if (!Value.Check(Accepted, admission)) throw new Error('Invalid site login or schema')
      for (const peer of peers) {
        const isolation: unknown = await db`
          select not exists (
            select 1 from pg_catalog.pg_roles r where
              (pg_catalog.pg_has_role(r.oid, 'MEMBER')
               and pg_catalog.has_database_privilege(r.oid, ${peer.database}::name, 'CONNECT'))
              or (pg_catalog.pg_has_role(${peer.role}::name, r.oid, 'MEMBER')
               and pg_catalog.has_database_privilege(r.oid, current_database(), 'CONNECT'))
          ) as accepted`
        if (!Value.Check(Accepted, isolation)) throw new Error('Shared site access')
      }
    } finally {
      await db.close()
    }
  } catch {
    // Server errors and connection diagnostics can include private details.
    throw new Error(
      'Check PostgreSQL access. Use a dedicated non-administrator login with CREATE and USAGE on public and no CONNECT between sites.'
    )
  }
}

/** Called under the host installation lock before publishing any site configuration. */
export async function assertPostgresProvision(id: string, url: string, previous?: string) {
  const ids = inspectHost().sites
  if (!ids) throw new Error('Cannot verify installed PostgreSQL sites')
  const siblings: string[] = previous ? [previous] : []
  for (const other of ids) {
    if (other === id) continue
    const site = paths(other)
    managedDirectory(site.configDir, 0o700)
    const raw = environmentValue(protectedText(join(site.configDir, 'site.env')), 'DATABASE_URL')
    if (raw !== 'sqlite:' + site.dataDir + '/site.db') siblings.push(raw)
  }
  await verifyPostgresAccess(url, siblings)
}
