import {
  admitDestination,
  environmentHash,
  prepareCopy,
  resolveDestination,
  verifySwitch,
} from './postgresCutover'
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdtempSync, rmSync, readlinkSync, renameSync, symlinkSync, unlinkSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { Type, type Static } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { handleBackup } from './backupCommands'
import { SiteId } from './contract'
import { createOnce, managedDirectory, protectedText, replace, run, syncDirectory } from './host'
import { checkData, probeSite, stageRelease, validateRelease, waitForSite } from './install'
import { installedService, requireStartable } from './lifecycle'
import { rehearse } from './rehearse'
import { paths, requireIdle } from './service'

export const StableVersion = Type.String({
  pattern: '^(0|[1-9][0-9]*)[.](0|[1-9][0-9]*)[.](0|[1-9][0-9]*)$',
  maxLength: 64,
})
const digest = Type.String({ pattern: '^[0-9a-f]{64}$' })
const base = { id: SiteId, from: StableVersion, to: StableVersion }
const closed = { additionalProperties: false }
const Journal = Type.Union([
  Type.Object({ ...base, phase: Type.Literal('prepare') }, closed),
  Type.Object(
    {
      ...base,
      phase: Type.Literal('switch'),
      snapshot: digest,
      exportId: digest,
      archive: digest,
      postgres: Type.Optional(
        Type.Object(
          { prior: digest, next: digest, staging: Type.String({ pattern: '^restore-[a-zA-Z0-9]{6,32}$' }) },
          closed
        )
      ),
    },
    closed
  ),
])
type Change = Static<typeof Journal>

export function checkUpdate(input: unknown, id: string): Change {
  if (!Value.Check(Journal, input) || input.id !== id)
    throw new Error('Expected an exact stable release and matching site')
  requireNewer(input.from, input.to)
  return input
}

export function requireNewer(from: string, to: string) {
  if (!Value.Check(StableVersion, from) || !Value.Check(StableVersion, to))
    throw new Error('Expected stable release versions')
  const old = from.split('.').map(BigInt)
  const next = to.split('.').map(BigInt)
  const i = old.findIndex((v, i) => v !== next[i])
  if (i < 0 || next[i]! < old[i]!) throw new Error('Update requires a newer release')
}

const exists = (p: string) => !!lstatSync(p, { throwIfNoEntry: false })
const ctl = (...args: string[]) => run('/usr/bin/systemctl', args)

function files(id: string) {
  const site = paths(id)
  return { ...site, journal: join(site.configDir, 'update.json'), hold: join(site.configDir, 'update-hold') }
}

// Both forward upgrades and approved recovery use the same held pin switch.
// Callers must stage and verify the matching data before exposing this release.
export function switchRelease(
  record: ReturnType<typeof installedService>,
  from: string,
  to: string,
  archive: string
) {
  const { configDir, release } = record.site
  const destination = '/opt/instatic/releases/' + to

  if (record.field('ActiveState') !== 'inactive') throw new Error('Expected a stopped site')
  managedDirectory(dirname(release), 0o755, true)
  managedDirectory(destination, 0o755, true)
  if (protectedText(join(destination, '.archive')) !== archive) throw new Error('Update archive changed')
  validateRelease(destination, to, process.arch)
  const current = readlinkSync(release)
  if (current !== destination) {
    if (current !== '/opt/instatic/releases/' + from) throw new Error('Unexpected current release')
    const temporary = release + '.' + randomUUID()
    symlinkSync(destination, temporary)
    renameSync(temporary, release)
  }
  syncDirectory(dirname(release))
  for (const name of ['install-version', 'install-complete']) replace(join(configDir, name), to, 0o600)
  syncDirectory(configDir)
}

// Entered under the administrator lock. A prepare record only permits a return
// to the old, untouched release. Once the switch is durable we only go forward:
// the new CMS could already have migrated data or accepted a request.
async function complete(change: Change) {
  const { id, from, to, phase } = change
  const { configDir, unit, journal, hold } = files(id)
  const record = installedService(id, phase === 'switch' ? change : undefined)
  const version = phase === 'prepare' ? from : to
  if (
    (change.phase === 'switch' && record.sqlite === !!change.postgres) ||
    !checkData(id, record.uid, record.sqlite).initialized
  )
    throw new Error('Review site storage before resuming the update')
  const held = exists(hold)
  if (held && protectedText(hold) !== unit) throw new Error('Unexpected update hold')
  if (change.phase === 'switch' && change.postgres) {
    const work = join('/var/lib/instatic/restores', id, change.postgres.staging)
    const file = join(configDir, 'site.env')
    const live = protectedText(file)
    const next = await verifySwitch(id, work, live, change.postgres, held)
    if (live !== next) {
      if (record.field('ActiveState') !== 'inactive') throw new Error('Expected stopped site')
      replace(file, next, 0o600)
      syncDirectory(configDir)
    }
  }
  if (phase === 'switch' && held) switchRelease(record, from, to, change.archive)
  const ready = installedService(id)
  if (ready.version !== version) throw new Error('Release change incomplete')
  requireStartable(ready)
  if (held) {
    unlinkSync(hold)
    syncDirectory(configDir)
  }
  if (ready.field('ActiveState') !== 'active') {
    ctl('reset-failed', unit)
    ctl('start', unit)
  }
  const health = await waitForSite(id)
  if (health.version !== version || health.needsSetup)
    throw new Error('Site did not return with the expected version and owner')
  // Keep the journal and the independent export after any failed health check.
  if (phase === 'switch') replace(join(configDir, 'last-update.json'), JSON.stringify(change), 0o600)
  unlinkSync(journal)
  syncDirectory(configDir)
  return {
    id,
    version,
    healthy: true,
    ...(phase === 'switch' ? { snapshot: change.snapshot, exportId: change.exportId } : {}),
  }
}

export function pendingUpdate(id: string) {
  const { configDir, journal } = files(id)
  if (!exists(configDir)) throw new Error('Site is not installed')
  managedDirectory(configDir, 0o700)
  if (!exists(journal)) throw new Error('There is no pending update for this site')
  const value: unknown = JSON.parse(protectedText(journal))
  if (exists(join(configDir, 'restore.json')) || exists(join(configDir, 'restore-hold')))
    throw new Error('Pending recovery. Run instatic restore-resume ' + id)
  return checkUpdate(value, id)
}

export async function resumeUpdate(id: string) {
  return complete(pendingUpdate(id))
}

export type UpdateDatabase = {
  file: string
  verify?: (current: string, url: string) => void
  consume?: (current: string, url: string) => void
}

export async function update(id: string, to: string, dir: string, database?: UpdateDatabase) {
  requireIdle(id)
  const record = installedService(id)
  const { version: from, field } = record
  const prepare = checkUpdate({ id, from, to, phase: 'prepare' }, id)
  const { configDir, hold, journal, unit } = files(id)
  const url = resolveDestination(record.sqlite, database?.file)
  const current = protectedText(join(configDir, 'site.env'))
  if (url) database?.verify?.(current, url)
  if (url) await admitDestination(id, current, url)
  requireStartable(record)
  if (exists('/run/instatic.admin/backup-' + id + '.restart'))
    throw new Error('Finish the interrupted backup first')
  const health = await probeSite(id)
  if (field('ActiveState') !== 'active' || health.needsSetup || health.version !== from)
    throw new Error('Update requires a healthy, claimed site')
  const target = stageRelease(to, dir)
  const archive = protectedText(join(target, '.archive'))
  await handleBackup(['backup', 'list', id])
  // Consume a one-use grant durably before any interruption or database write.
  if (url) database?.consume?.(current, url)
  createOnce(journal, JSON.stringify(prepare))
  syncDirectory(configDir)
  try {
    createOnce(hold, unit)
    syncDirectory(configDir)
    ctl('stop', unit)
    if (field('ActiveState') !== 'inactive') throw new Error('Site failed to stop')
    const copy = await handleBackup(['backup', 'create', id], undefined, 'protect')
    if (
      !('sourceSnapshotId' in copy) ||
      copy.version !== from ||
      copy.database !== (url ? 'postgres' : 'sqlite')
    )
      throw new Error('Unconfirmed recovery point')
    const snapshot = copy.sourceSnapshotId
    let postgres
    if (url) {
      const staged = await handleBackup(['backup', 'import', id, copy.exportId])
      if (!('directory' in staged)) throw new Error('Missing PostgreSQL export')
      let next
      try {
        if (
          !('id' in staged) ||
          !('databaseDump' in staged) ||
          typeof staged.databaseDump !== 'string' ||
          staged.id !== copy.exportId ||
          staged.version !== from ||
          staged.database !== 'postgres'
        )
          throw new Error('Missing PostgreSQL export')
        if (protectedText(join(staged.directory, configDir, 'site.env')) !== current)
          throw new Error('Backup configuration changed')
        next = await prepareCopy(id, to, current, current, staged.databaseDump, url, false)
      } finally {
        rmSync(staged.directory, { recursive: true, force: true })
      }
      const work = mkdtempSync(join(dirname(staged.directory), 'restore-'))
      createOnce(join(work, 'prior.env'), current)
      createOnce(join(work, 'replacement.env'), next)
      syncDirectory(work)
      syncDirectory(dirname(work))
      postgres = { prior: environmentHash(current), next: environmentHash(next), staging: basename(work) }
    } else
      for (const version of [from, to]) {
        const probe = await rehearse(id, snapshot, version)
        if (probe.needsSetup || probe.sourceVersion !== from || probe.version !== version)
          throw new Error('Recovery rehearsal failed')
      }
    const change = checkUpdate(
      {
        id,
        from,
        to,
        phase: 'switch',
        snapshot,
        exportId: copy.exportId,
        archive,
        ...(postgres && { postgres }),
      },
      id
    )
    replace(journal, JSON.stringify(change), 0o600)
  } catch (error) {
    // Read the durable decision, including after any error during replacement.
    await resumeUpdate(id)
    throw error
  }
  syncDirectory(configDir)
  return resumeUpdate(id)
}
