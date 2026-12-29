import { SQL } from 'bun'
import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { SiteId } from './contract'
import { normalizePostgresUrl } from './postgresBackup'

const Identity = Type.String({ pattern: '^[a-f0-9]{64}$' })
const Catalog = Type.Tuple([
  Type.Object({
    marker: Type.Boolean(),
    owned: Type.Boolean(),
    occupied: Type.Boolean(),
    migrations: Type.Boolean(),
    cms: Type.Boolean(),
  }),
])
const Binding = Type.Tuple([
  Type.Object({
    site_id: SiteId,
    installation: Identity,
    initialized: Type.Boolean(),
  }),
])
type Phase = 'reserve' | 'verify' | 'complete' | 'ready'
type Intent = { phase: 'empty' } | { phase: Phase; id: string; identity: string }

// A unit, directory or migration table is never proof of ownership. Only
// a matching reservation can resume after the first migration has begun.
export function databaseDecision(intent: Intent, catalog: unknown, binding: unknown) {
  if (!Value.Check(Catalog, catalog)) throw new Error('Invalid catalog')
  const { marker, owned, occupied, migrations, cms } = catalog[0]
  if (intent.phase === 'empty') {
    if (marker || occupied) throw new Error('Database occupied')
    return 'empty'
  }
  if (!Value.Check(SiteId, intent.id) || !Value.Check(Identity, intent.identity))
    throw new Error('Missing local identity')
  if (!marker) {
    if (intent.phase !== 'reserve' || occupied) throw new Error('Missing reservation')
    return 'reserve'
  }
  if (
    !owned ||
    !Value.Check(Binding, binding) ||
    binding[0].site_id !== intent.id ||
    binding[0].installation !== intent.identity
  )
    throw new Error('Database identity differs')
  if (intent.phase === 'ready' && !binding[0].initialized) throw new Error('Unfinished PostgreSQL copy')
  if (
    (occupied && !migrations) ||
    ((binding[0].initialized || intent.phase === 'complete') && (!migrations || !cms))
  )
    throw new Error('Missing CMS schema')
  return intent.phase === 'complete' && !binding[0].initialized ? 'complete' : 'verified'
}

async function admission(url: string, intent: Intent) {
  try {
    const db = new SQL(url, { max: 1, connectionTimeout: 5 })
    try {
      await db.begin(async (tx) => {
        await tx`set local statement_timeout = '8s'`
        // information_schema hides relations invisible to the supplied login.
        const catalog: unknown = await tx`
          select pg_catalog.to_regclass('public.instatic_server_site') is not null as marker,
          exists (
            select 1 from pg_catalog.pg_class c
            where c.oid = pg_catalog.to_regclass('public.instatic_server_site')
              and current_schema() = 'public' and current_user = session_user
              and c.relkind = 'r' and c.relpersistence = 'p'
              and c.relowner = (select oid from pg_catalog.pg_roles where rolname = current_user)
          ) as owned,
          exists (
            select 1 from pg_catalog.pg_class c
            join pg_catalog.pg_namespace n on n.oid = c.relnamespace
            where n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
              and not (n.nspname = 'public' and c.relname = 'instatic_server_site')
          ) as occupied,
          pg_catalog.to_regclass('public.schema_migrations') is not null as migrations,
          pg_catalog.to_regclass('public.site') is not null
            and pg_catalog.to_regclass('public.users') is not null as cms`
        const binding: unknown =
          intent.phase !== 'empty' && Value.Check(Catalog, catalog) && catalog[0].owned
            ? await tx`select site_id, installation, initialized from public.instatic_server_site limit 2`
            : null
        const action = databaseDecision(intent, catalog, binding)
        if (action === 'reserve' && intent.phase === 'reserve') {
          // A separate table survives CMS table replacement, including an
          // initial SQLite import. Never overwrite or adopt an existing table.
          await tx`create table public.instatic_server_site (
            site_id text not null, installation text not null, initialized boolean not null
          )`
          await tx`insert into public.instatic_server_site values (${intent.id}, ${intent.identity}, false)`
        } else if (action === 'complete') {
          await tx`update public.instatic_server_site set initialized = true`
        }
      })
    } finally {
      await db.close()
    }
  } catch {
    // Connection errors can contain the URL. Keep them out of the system journal.
    if (intent.phase === 'empty')
      throw new Error('Expected an accessible empty PostgreSQL database dedicated to this site.')
    throw new Error('Cannot verify the PostgreSQL installation. Check the original database and backups.')
  }
}

export function assertEmptyDatabase(url: string) {
  return admission(url, { phase: 'empty' })
}

export function postgresIdentity(id: string, url: string, identity: string, phase: Phase) {
  return admission(normalizePostgresUrl(url), { id, identity, phase })
}

// systemd runs this as the site user on every boot. No administrator lock,
// root-owned files, credential arguments or database writes.
export async function postgresGuard(id: string) {
  await postgresIdentity(id, process.env.DATABASE_URL ?? '', process.env.INSTATIC_POSTGRES_ID ?? '', 'verify')
  return { id, verified: true }
}
