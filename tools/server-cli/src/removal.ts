import { createHash } from 'node:crypto'
import { lstatSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { backupSchedule, handleBackup } from './backupCommands'
import { requireNoTransfer } from './backup'
import { SiteId } from './contract'
import { DeviceId } from './device'
import { Challenge } from './domains'
import { revokeSiteDevices } from './deviceCommands'
import { createOnce, protectedText, replace, run, syncDirectory } from './host'
import { siteFingerprint } from './installationReceipt'
import { installedService, requireStartable } from './lifecycle'
import { environmentValue, paths, requireIdle } from './service'
import { waitForSite } from './install'
import { assertPostgresProvision } from './postgresProvision'
import { policyCommand } from './updatePolicy'

const hash = Type.String({ pattern: '^[a-f0-9]{64}$' })
const Removal = Type.Object(
  {
    id: SiteId,
    version: Type.String({ maxLength: 64 }),
    confirm: hash,
    exportId: hash,
    complete: Type.Boolean(),
    device: Type.Optional(DeviceId),
  },
  { additionalProperties: false }
)
const exists = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })
const ctl = (...args: string[]) => run('/usr/bin/systemctl', args)

export function removalRecord(id: string) {
  const file = join(paths(id).configDir, 'removed.json')
  if (!exists(file)) return null
  const raw: unknown = JSON.parse(protectedText(file))
  if (!Value.Check(Removal, raw) || raw.id !== id) throw new Error('Review the removal record')
  return raw
}

// Run only as host administrator, under exclusive(). Keep the ID, files,
// login and pins reserved. Removal never drops a database or prunes backups.
export async function removal(args: string[], device?: string) {
  const [, action, id, flag, approval] = args
  const check = action === 'remove-check' && args.length === 3
  const removing = action === 'remove' && flag === '--keep-data' && args.length === 5
  const reactivating = action === 'reactivate' && flag === '--export' && args.length === 5
  if (!id || !(check || removing || reactivating)) throw new Error('Specify an exact site and removal action')
  const installed = installedService(id)
  const {
    version,
    field,
    sqlite,
    site: { unit, configDir },
  } = installed
  const record = removalRecord(id)
  if (record && device && device !== record.device) throw new Error('Different removal initiator')
  if (!record) requireIdle(id)
  requireStartable(installed)
  const env = protectedText(join(configDir, 'site.env'))
  if (environmentValue(env, 'PUBLIC_ORIGIN')) throw new Error('Detach the domain first')
  const pending = join(configDir, 'domain.json')
  if (exists(pending)) {
    const challenge: unknown = JSON.parse(protectedText(pending))
    if (!Value.Check(Challenge, challenge) || challenge.id !== id)
      throw new Error('Review pending domain verification')
  }
  if (exists('/run/instatic.admin/backup-' + id + '.restart'))
    throw new Error('Complete the interrupted backup first')
  const policy = await policyCommand(['update-policy', id])
  if (!('mode' in policy) || policy.mode !== 'manual')
    throw new Error('Set the update policy to manual first')
  const file = join(configDir, 'removed.json')
  const last = join(configDir, 'last-removal.json')
  const previous = exists(last) ? protectedText(last) : null
  const confirm = createHash('sha256')
    .update(JSON.stringify(['remove', id, version, siteFingerprint(env), previous]))
    .digest('hex')
  const timer = 'instatic-backup@' + id + '.timer'
  const schedule = backupSchedule(id, !sqlite)
  if (!schedule.keepDays || (!record && !schedule.daily))
    throw new Error('Check the managed daily backup timer first')
  if (record && (record.version !== version || record.confirm !== confirm))
    throw new Error('Removal identity changed')
  if (reactivating) {
    if (!record?.complete || approval !== record.exportId)
      throw new Error('Specify the retained site and its exact removal export')
    if (!sqlite) await assertPostgresProvision(id, environmentValue(env, 'DATABASE_URL'))
    ctl('enable', unit, timer)
    renameSync(file, last)
    syncDirectory(configDir)
    ctl('start', unit)
    const result = await waitForSite(id)
    if (result.version !== version) throw new Error('Review the restarted service')
    ctl('start', timer)
    return { id, version, active: true }
  }
  if (check)
    return {
      id,
      version,
      database: sqlite ? 'sqlite' : 'postgres',
      keepData: true,
      confirm,
      exportId: record?.exportId ?? null,
    }
  if (approval !== confirm) throw new Error('Review the site before removing it from service')
  const result = (exportId: string) => ({ id, version, confirm, exportId, complete: true })
  if (record?.complete) return result(record.exportId)
  let retained = record
  if (!record) {
    requireNoTransfer(installed.site.dataDir)
    await handleBackup(['backup', 'verify', id])
    const state = field('ActiveState')
    if (state !== 'active' && state !== 'inactive') throw new Error('Check the service before removal')
    // Keep autostart, the timer and every grant intact until a fresh, verified
    // export exists. An interrupted preparation can also be started normally.
    try {
      if (state === 'active') ctl('stop', unit)
      const copy = await handleBackup(['backup', 'create', id], undefined, 'protect')
      if (
        !('exportId' in copy) ||
        copy.version !== version ||
        copy.database !== (sqlite ? 'sqlite' : 'postgres')
      )
        throw new Error('Unconfirmed recovery export')
      retained = { id, version, confirm, exportId: copy.exportId, complete: false, ...(device && { device }) }
      createOnce(file, JSON.stringify(retained))
      syncDirectory(configDir)
    } finally {
      if (state === 'active' && !exists(file)) {
        ctl('start', unit)
        await waitForSite(id)
      }
    }
  }
  if (!retained) throw new Error('Missing removal record')
  // The systemd condition and requireIdle now prevent new writes even on reboot.
  ctl('disable', '--now', timer, unit)
  if (field('ActiveState') !== 'inactive') throw new Error('Expected a stopped service')
  revokeSiteDevices(id)
  if (exists(pending)) {
    const archived = join(configDir, 'domain-' + confirm + '.removed')
    if (exists(archived)) throw new Error('Review archived domain verification')
    renameSync(pending, archived)
    syncDirectory(configDir)
  }
  const completed = { ...retained, complete: true }
  replace(file, JSON.stringify(completed), 0o600)
  syncDirectory(configDir)
  return result(completed.exportId)
}
