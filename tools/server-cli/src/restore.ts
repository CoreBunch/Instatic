import {
  admitDestination,
  environmentHash,
  prepareCopy,
  resolveDestination,
  targetApproval,
  verifySwitch,
} from './postgresCutover'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, lstatSync, renameSync, rmSync, unlinkSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { Type, type Static } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { handleBackup } from './backupCommands'
import { revokeSiteDevices } from './deviceCommands'
import { dumpPath } from './postgresBackup'
import { privatePath } from './backup'
import { SiteId } from './contract'
import { createOnce, managedDirectory, protectedText, replace, run, syncDirectory } from './host'
import { siteState, waitForSite } from './install'
import { siteFingerprint } from './installationReceipt'
import { installedService, requireStartable } from './lifecycle'
import { isolatedBoot } from './rehearse'
import { paths, environmentValue, siteEnvironment, requireIdle } from './service'

import { pendingUpdate, StableVersion, switchRelease } from './update'

const digest = Type.String({ pattern: '^[a-f0-9]{64}$' })
const base = {
  id: SiteId,
  version: Type.String({ maxLength: 64 }),
  exportId: digest,
  previous: digest,
  replacement: digest,
  postgres: Type.Optional(Type.Object({ prior: digest, next: digest }, { additionalProperties: false })),
  staging: Type.String({ pattern: '^restore-[a-zA-Z0-9]{6,32}$' }),
}
const closed = { additionalProperties: false }
const RecordSchema = Type.Union([
  Type.Object({ ...base, phase: Type.Literal('prepare') }, closed),
  Type.Object(
    { ...base, phase: Type.Literal('recover'), version: StableVersion, from: StableVersion, archive: digest },
    closed
  ),
  Type.Object({ ...base, phase: Type.Literal('activate'), recoveryExport: digest }, closed),
])
type Record = Static<typeof RecordSchema>
export function lastRestore(id: string) {
  const record: unknown = JSON.parse(protectedText(join(paths(id).configDir, 'last-restore.json')))
  if (!Value.Check(RecordSchema, record) || record.phase === 'prepare' || record.id !== id)
    throw new Error('Review the last completed restore')
  return record
}
const exists = (p: string) => !!lstatSync(p, { throwIfNoEntry: false })
const ctl = (...args: string[]) => run('/usr/bin/systemctl', args)

export function confirmation(id: string, version: string, identity: string, exportId: string) {
  paths(id)
  if (!Value.Check(digest, identity) || !Value.Check(digest, exportId))
    throw new Error('Expected full site and export identifiers')
  return createHash('sha256')
    .update(JSON.stringify(['replace', id, version, identity, exportId]))
    .digest('hex')
}

function files(id: string) {
  const site = paths(id)
  return {
    ...site,
    env: join(site.configDir, 'site.env'),
    hold: join(site.configDir, 'restore-hold'),
    journal: join(site.configDir, 'restore.json'),
  }
}

export function restoreStep(incoming: boolean, live: boolean, prior: boolean) {
  if (incoming && live && !prior) return 'preserve'
  if (incoming && !live && prior) return 'install'
  if (!incoming && live && prior) return 'complete'
  throw new Error('Unexpected restore directories. Keep the site offline and inspect both copies.')
}

// No directory is ever copied over a live tree. Resume only from the three
// possible directory layouts of a same-filesystem, forward-only replacement.
function activate(record: Exclude<Record, { phase: 'prepare' }>, work: string, uid: number) {
  const { id, previous, replacement } = record
  const { dataDir, env, configDir } = files(id)
  const incoming = join(work, dataDir)
  const prior = join(work, 'prior')
  const nextEnv = protectedText(join(work, 'replacement.env'))
  const current = siteFingerprint(protectedText(env))
  if (siteFingerprint(nextEnv) !== replacement || (current !== previous && current !== replacement))
    throw new Error('Recovery identity mismatch')
  const step = () => restoreStep(exists(incoming), exists(dataDir), exists(prior))
  for (const path of [incoming, dataDir, prior]) {
    if (!exists(path)) continue
    const stat = lstatSync(path)
    if (!stat.isDirectory() || stat.uid !== uid || stat.mode & 0o077)
      throw new Error('Unexpected site storage')
  }
  if (step() === 'preserve') {
    renameSync(dataDir, prior)
    syncDirectory(work)
    syncDirectory(dirname(dataDir))
  }
  if (step() === 'install') {
    renameSync(incoming, dataDir)
    syncDirectory(dirname(incoming))
    syncDirectory(dirname(dataDir))
  }
  if (step() !== 'complete') throw new Error('Incomplete replacement')
  if (current !== replacement) replace(env, nextEnv, 0o600)
  // A challenge issued for the replaced site cannot authorize this one.
  const challenge = join(configDir, 'domain.json')
  if (exists(challenge)) unlinkSync(challenge)
  syncDirectory(configDir)
}

export async function resumeRestore(id: string) {
  const { configDir, journal, hold, unit, env } = files(id)
  if (!exists(configDir)) throw new Error('Site is not installed')
  managedDirectory(configDir, 0o700)
  if (!exists(journal)) throw new Error('There is no pending recovery for this site')
  const record: unknown = JSON.parse(protectedText(journal))
  if (!Value.Check(RecordSchema, record) || record.id !== id) throw new Error('Invalid recovery record')
  const recovery = record.phase === 'recover'
  let site = installedService(id, recovery ? { from: record.from, to: record.version } : undefined)
  if (site.sqlite === !!record.postgres || (!recovery && record.version !== site.version))
    throw new Error('Unexpected recovery site')
  const work = join('/var/lib/instatic/restores', id, record.staging)
  privatePath(work, true)
  // The approval is durable before the hold. A crash after releasing the
  // hold is distinguishable by the replacement identity and matching pins.
  if (recovery && !exists(hold) && siteFingerprint(protectedText(env)) === record.previous) {
    createOnce(hold, unit)
    syncDirectory(configDir)
  }
  const held = exists(hold)
  if (held && protectedText(hold) !== unit) throw new Error('Unexpected recovery hold')
  const forward = record.phase !== 'prepare'
  if (record.postgres && forward) await verifySwitch(id, work, protectedText(env), record.postgres, held)
  if (forward && held) {
    if (recovery) ctl('stop', unit)
    if (site.field('ActiveState') !== 'inactive') throw new Error('Review site state before continuing')
    activate(record, work, site.uid)
    if (recovery) {
      switchRelease(site, record.from, record.version, record.archive)
      site = installedService(id)
    }
  }
  if (site.version !== record.version) throw new Error('Incomplete recovery release switch')
  if (siteFingerprint(protectedText(env)) !== (forward ? record.replacement : record.previous))
    throw new Error('Recovery identity mismatch')
  requireStartable(site)
  if (held) {
    unlinkSync(hold)
    syncDirectory(configDir)
  }
  if (site.field('ActiveState') !== 'active') {
    ctl('reset-failed', unit)
    ctl('start', unit)
  }
  const health = await waitForSite(id)
  if (health.version !== site.version || (forward && health.needsSetup))
    throw new Error('Recovery health check failed. Preserve both copies for inspection.')
  if (forward) {
    // The old identity already fails authorization. Retire its SSH access
    // before acknowledging success, including on an interrupted resume.
    revokeSiteDevices(id, record.replacement)
    replace(join(configDir, 'last-restore.json'), JSON.stringify(record), 0o600)
  }
  if (recovery) {
    const update = join(configDir, 'update.json')
    if (exists(update)) unlinkSync(update)
    syncDirectory(configDir)
  }
  unlinkSync(journal)
  syncDirectory(configDir)
  return {
    id,
    version: site.version,
    restored: forward,
    ...(forward
      ? {
          exportId: record.exportId,
          ...(recovery ? { from: record.from } : { recoveryExport: record.recoveryExport }),
          retained: join(work, 'prior'),
        }
      : {}),
  }
}

/** Under the host lock. Only SQLite boots during review. PostgreSQL admission
 * is read-only until approval. Activation repeats verification in both cases. */
export async function restore(id: string, exportId: string, approval?: string, databaseFile?: string) {
  requireIdle(id)
  return prepareRestore(id, exportId, approval, databaseFile)
}

export async function recoverUpdate(id: string, approval?: string, databaseFile?: string) {
  const change = pendingUpdate(id)
  if (change.phase !== 'switch' || exists(join(paths(id).configDir, 'update-hold')))
    throw new Error('Finish the interrupted release switch with update-resume first')
  const archive = protectedText(join('/opt/instatic/releases', change.from, '.archive'))
  return prepareRestore(id, change.exportId, approval, databaseFile, {
    from: change.to,
    version: change.from,
    archive,
  })
}

async function prepareRestore(
  id: string,
  exportId: string,
  approval?: string,
  databaseFile?: string,
  recovery?: { from: string; version: string; archive: string }
) {
  const site = installedService(id)
  const { uid, field } = site
  const version = recovery?.version ?? site.version
  const { configDir, dataDir, user, env, journal, hold, unit } = files(id)
  const url = resolveDestination(site.sqlite, databaseFile)
  if (recovery ? site.version !== recovery.from : field('ActiveState') !== 'active')
    throw new Error('Unexpected site or release')
  if (!recovery) requireStartable(site)
  if (exists('/run/instatic.admin/backup-' + id + '.restart'))
    throw new Error('Finish the interrupted backup first')
  const old = protectedText(env)
  const previous = siteFingerprint(old)
  const target = confirmation(id, version, previous, exportId)
  const baseApproval = recovery
    ? createHash('sha256')
        .update(JSON.stringify(['recover-update', target, recovery]))
        .digest('hex')
    : target
  const confirm = url ? targetApproval(baseApproval, old, url) : baseApproval
  if (approval !== undefined && approval !== confirm)
    throw new Error('Review this site and export before replacing data')
  if (url) await admitDestination(id, old, url)
  const health = recovery ? null : await siteState(id)
  if (health && health.version !== version) throw new Error('Unexpected running release')
  const staged = await handleBackup(['backup', 'import', id, exportId])
  if (!('directory' in staged) || !('time' in staged) || !('id' in staged) || staged.id !== exportId)
    throw new Error('Expected a verified export')
  const work = staged.directory
  let retained = false
  try {
    if (staged.version !== version || staged.database !== (url ? 'postgres' : 'sqlite'))
      throw new Error('Use an export from this exact release and database kind')
    const source = protectedText(join(work, configDir, 'site.env'))
    const secretKey = environmentValue(source, 'INSTATIC_SECRET_KEY')
    const origin = environmentValue(old, 'PUBLIC_ORIGIN')
    if (
      secretKey !== environmentValue(old, 'INSTATIC_SECRET_KEY') &&
      (!health?.needsSetup || !health.empty || origin)
    )
      throw new Error('Use a fresh private destination for a different encryption key')
    const incoming = join(work, dataDir)
    const pending = join(incoming, 'manager/pending.json')
    if (!url && (exists(pending) || (await isolatedBoot(id, version, work)) || exists(pending)))
      throw new Error('Expected a claimed site with invalidated login sessions')
    if (approval === undefined)
      return {
        id,
        version,
        exportId,
        origin,
        sourceTime: staged.time,
        ...(recovery && { from: recovery.from }),
        confirm,
      }
    if (secretKey !== environmentValue(old, 'INSTATIC_SECRET_KEY') && !(await siteState(id)).empty)
      throw new Error('The receiving site is no longer empty')
    if (lstatSync(dataDir).dev !== lstatSync(incoming).dev)
      throw new Error('Recovery requires storage on the same filesystem')
    const dump = join(work, dumpPath(id))
    if (url && (!('databaseDump' in staged) || staged.databaseDump !== dump))
      throw new Error('Expected PostgreSQL archive')
    const next = url
      ? await prepareCopy(id, version, old, source, dump, url, true)
      : siteEnvironment({
          id,
          secretKey,
          publicOrigin: origin || undefined,
          managerToken: randomBytes(32).toString('base64url'),
        })
    // Resume needs the replacement database and protected environment files.
    // Keep the encrypted recovery point, never a redundant plaintext dump.
    if (url) unlinkSync(dump)
    if (protectedText(env) !== old) throw new Error('Site configuration changed')
    const replacement = siteFingerprint(next)
    createOnce(join(work, 'replacement.env'), next)
    createOnce(join(work, 'prior.env'), old)
    run('/usr/bin/chown', ['-R', '--no-dereference', uid + ':' + user, incoming])
    chmodSync(incoming, 0o700)
    const prepare = {
      id,
      version,
      exportId,
      previous,
      replacement,
      staging: basename(work),
      ...(url && { postgres: { prior: environmentHash(old), next: environmentHash(next) } }),
      phase: 'prepare',
    } as const
    if (!Value.Check(RecordSchema, prepare)) throw new Error('Invalid recovery staging path')
    run('/usr/bin/sync', ['-f', work])
    if (recovery) {
      // The failed site may no longer boot or admit a backup. Preserve its
      // complete stopped tree and original environment by rename in activate().
      const decision = { ...prepare, ...recovery, phase: 'recover' }
      if (!Value.Check(RecordSchema, decision)) throw new Error('Invalid recovery decision')
      createOnce(journal, JSON.stringify(decision))
      retained = true
      syncDirectory(configDir)
      return await resumeRestore(id)
    }
    createOnce(journal, JSON.stringify(prepare))
    retained = true
    syncDirectory(configDir)
    try {
      createOnce(hold, unit)
      syncDirectory(configDir)
      ctl('stop', unit)
      if (field('ActiveState') !== 'inactive') throw new Error('Expected stopped site')
      const copy = await handleBackup(['backup', 'create', id], undefined, 'protect')
      if (!('exportId' in copy) || copy.version !== version || copy.database !== staged.database)
        throw new Error('Missing pre-restore export')
      const decision = { ...prepare, phase: 'activate', recoveryExport: copy.exportId }
      if (!Value.Check(RecordSchema, decision)) throw new Error('Invalid recovery decision')
      replace(journal, JSON.stringify(decision), 0o600)
    } catch (error) {
      retained = (await resumeRestore(id)).restored
      throw error
    }
    syncDirectory(configDir)
    return await resumeRestore(id)
  } finally {
    if (!retained) rmSync(work, { recursive: true, force: true })
  }
}
