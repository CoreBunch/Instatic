import { SQL } from 'bun'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { type BackupOptions, localBackup, privatePath } from './backup'
import { protectedText } from './host'
import { databaseFromFile } from './install'
import { assertEmptyDatabase, postgresIdentity } from './postgresIdentity'
import { normalizePostgresUrl, restorePostgresDump } from './postgresBackup'
import { assertPostgresProvision, provisionScope } from './postgresProvision'
import { environmentValue, siteEnvironment } from './service'
import { trustedVersion } from './rehearse'

export function resolveDestination(sqlite: boolean, file?: string) {
  if (sqlite) {
    if (file !== undefined) throw new Error('Unexpected database file for SQLite')
    return undefined
  }
  if (!file) throw new Error('Provide --postgres-file PATH for an empty database with its own limited login')
  return normalizePostgresUrl(databaseFromFile(file))
}

export function targetApproval(approval: string, current: string, url: string) {
  // No public password digest. Changing either endpoint, login or the reviewed site invalidates approval.
  return createHmac('sha256', environmentValue(current, 'INSTATIC_MANAGER_TOKEN'))
    .update(JSON.stringify([approval, current, url]))
    .digest('hex')
}

export function environmentHash(text: string) {
  return createHash('sha256').update(text).digest('hex')
}

export async function admitDestination(id: string, current: string, url: string) {
  const original = environmentValue(current, 'DATABASE_URL')
  const candidate = provisionScope(url, [original])
  const source = provisionScope(original, [])
  if (candidate.role === source.role) throw new Error('Use a new limited login for the PostgreSQL copy')
  await assertPostgresProvision(id, url, original)
  await assertEmptyDatabase(url)
}

// The dump includes its old Server marker. Only the copy receives a fresh,
// one-use reservation. The source remains independently identifiable.
export async function reserveCopy(options: BackupOptions, source: string, url: string, dump: string) {
  const old = environmentValue(source, 'INSTATIC_POSTGRES_ID')
  const fresh = randomBytes(32).toString('hex')
  await assertEmptyDatabase(url)
  restorePostgresDump(options, url, dump)
  await postgresIdentity(options.id, url, old, 'ready')
  const db = new SQL(url, { max: 1, connectionTimeout: 5 })
  try {
    await db.begin(async (tx) => {
      await tx`set local statement_timeout = '8s'`
      const rows = await tx`update public.instatic_server_site set installation=${fresh}, initialized=false
     where site_id=${options.id} and installation=${old} and initialized=true returning site_id`
      if (rows.length !== 1) throw new Error('Reservation refused')
    })
  } catch {
    throw new Error('Cannot reserve the isolated PostgreSQL copy. Keep the existing database.')
  } finally {
    await db.close()
  }
  return fresh
}

export async function prepareCopy(
  id: string,
  version: string,
  current: string,
  source: string,
  dump: string,
  url: string,
  restore: boolean
) {
  trustedVersion(id, version)
  await admitDestination(id, current, url)
  const reservation = await reserveCopy(localBackup(id), source, url, dump)
  const input = { site: id, version, reservation, databaseUrl: url, revokeSessions: restore }
  // The signed executable's one-shot mode exits before plugins, background workers
  // or listeners. Only the new database URL crosses stdin, never argv or the journal.
  const child = Bun.spawnSync(
    [
      '/usr/bin/systemd-run',
      '--quiet',
      '--wait',
      '--pipe',
      '--collect',
      '--service-type=exec',
      ...[
        'DynamicUser=yes',
        'ProtectSystem=strict',
        'ProtectHome=yes',
        'PrivateDevices=yes',
        'PrivateTmp=yes',
        'PrivateIPC=yes',
        'NoNewPrivileges=yes',
        'RestrictNamespaces=yes',
        'ProtectProc=invisible',
        'SocketBindDeny=any',
        'UMask=0077',
        'LimitCORE=0',
        'TasksMax=256',
        'MemoryMax=1G',
        'RuntimeMaxSec=180s',
      ].map((p) => '--property=' + p),
      join('/opt/instatic/releases', version, 'instatic-server'),
      '--prepare-postgres-copy',
    ],
    {
      stdin: Buffer.from(JSON.stringify(input)),
      stdout: 'pipe',
      stderr: 'ignore',
      env: { PATH: '/usr/bin:/bin', LANG: 'C' },
    }
  )
  if (!child.success || child.stdout.toString().trim() !== 'instatic-postgres-ready-v1')
    throw new Error(
      'PostgreSQL copy migration failed. Preserve the original and retry with another empty database.'
    )
  await postgresIdentity(id, url, reservation, 'ready')
  return siteEnvironment({
    id,
    databaseUrl: url,
    postgresId: reservation,
    publicOrigin: environmentValue(current, 'PUBLIC_ORIGIN') || undefined,
    secretKey: environmentValue(source, 'INSTATIC_SECRET_KEY'),
    managerToken: restore
      ? randomBytes(32).toString('base64url')
      : environmentValue(current, 'INSTATIC_MANAGER_TOKEN'),
  })
}

export async function verifySwitch(
  id: string,
  work: string,
  live: string,
  expected: { prior: string; next: string },
  held: boolean
) {
  privatePath(work, true)
  const prior = protectedText(join(work, 'prior.env'))
  const next = protectedText(join(work, 'replacement.env'))
  if (
    environmentHash(prior) !== expected.prior ||
    environmentHash(next) !== expected.next ||
    (live !== next && (live !== prior || !held))
  )
    throw new Error('Review changed PostgreSQL configuration')
  const url = environmentValue(next, 'DATABASE_URL')
  await assertPostgresProvision(id, url, environmentValue(prior, 'DATABASE_URL'))
  await postgresIdentity(id, url, environmentValue(next, 'INSTATIC_POSTGRES_ID'), 'ready')
  return next
}
