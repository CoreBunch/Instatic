import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { deviceFields } from './device'
import { DomainHostname } from './domains'
import { domainCommand } from './domainCommands'
import { checkAdminTarget, checkRecordedDevice, disconnect } from './deviceCommands'
import { removal, removalRecord } from './removal'
import { backupSchedule, handleBackup } from './backupCommands'
import { environmentValue, paths, requireIdle } from './service'
import { claimSite, Owner } from './claim'
import { siteState } from './install'
import { protectedText } from './host'
import { installedService, lifecycle } from './lifecycle'
import { policyCommand } from './updatePolicy'
import { restore } from './restore'

const closed = { additionalProperties: false }
const digest = Type.String({ pattern: '^[a-f0-9]{64}$' })
const Request = Type.Union([
  Type.Object({ ...deviceFields, action: Type.Literal('setup-owner'), owner: Owner }, closed),
  Type.Object({ ...deviceFields, action: Type.Literal('domain-detach'), hostname: DomainHostname }, closed),
  Type.Object({ ...deviceFields, action: Type.Literal('remove'), confirm: digest }, closed),
  Type.Object({ ...deviceFields, action: Type.Literal('backup-export'), snapshotId: digest }, closed),
  Type.Object({ ...deviceFields, action: Type.Literal('restore-check'), exportId: digest }, closed),
  Type.Object(
    { ...deviceFields, action: Type.Literal('restore'), exportId: digest, confirm: digest },
    closed
  ),
  Type.Object(
    {
      ...deviceFields,
      action: Type.Union([
        Type.Literal('restart'),
        Type.Literal('disconnect'),
        Type.Literal('remove-check'),
        Type.Literal('backup-create'),
        Type.Literal('update-manual'),
      ]),
    },
    closed
  ),
  Type.Object(
    {
      ...deviceFields,
      action: Type.Literal('backup-schedule'),
      keepDays: Type.Integer({ minimum: 1, maximum: 9999 }),
    },
    closed
  ),
  Type.Object(
    {
      ...deviceFields,
      action: Type.Literal('update-security'),
      origin: Type.String({ maxLength: 300 }),
      once: Type.Boolean(),
    },
    closed
  ),
])

export function adminRequest(raw: string) {
  const request: unknown = JSON.parse(raw)
  if (!Value.Check(Request, request)) throw new Error('Invalid administrator request')
  return request
}

// Invoked as a host administrator under the lock. The restricted device
// login can never dispatch these operations or supply a command line.
export async function administer(raw: string) {
  const request = adminRequest(raw)
  const id = request.site
  if (request.action === 'disconnect') return disconnect(request)
  if (request.action === 'remove' || request.action === 'remove-check') {
    if (removalRecord(id)) checkRecordedDevice(request)
    else checkAdminTarget(request)
    const args = ['sites', request.action, id]
    if (request.action === 'remove') args.push('--keep-data', request.confirm)
    return removal(args, request.device)
  }
  checkAdminTarget(request)
  requireIdle(id)
  switch (request.action) {
    case 'setup-owner': {
      const env = protectedText(paths(id).configDir + '/site.env')
      if (environmentValue(env, 'PUBLIC_ORIGIN')) throw new Error('Expected a private site')
      const state = await siteState(id)
      if (!state.empty || !state.needsSetup) throw new Error('Expected an empty unclaimed site')
      return claimSite(id, request.owner)
    }
    case 'domain-detach':
      await domainCommand(['domain', 'detach', id, request.hostname])
      return { id, hostname: null, detached: true }
    case 'backup-export': {
      const copy = await handleBackup(['backup', 'export', id, request.snapshotId])
      if (!('exportId' in copy)) throw new Error('Expected an encrypted backup export')
      const { exportId, sourceSnapshotId, version, database } = copy
      return { id, exportId, sourceSnapshotId, version, database }
    }
    case 'restore-check':
    case 'restore': {
      // Only a host administrator can supply this file. Never accept a path
      // or database credentials from the remote request.
      const postgres = !installedService(id).sqlite
      const file = postgres ? paths(id).configDir + '/restore.url' : undefined
      if (request.action === 'restore-check')
        return { ...(await restore(id, request.exportId, undefined, file)), postgres }
      const result = await restore(id, request.exportId, request.confirm, file)
      if (
        !('restored' in result) ||
        !result.restored ||
        !('recoveryExport' in result) ||
        !Value.Check(digest, result.recoveryExport)
      )
        throw new Error('Review recovery state')
      return {
        id,
        version: result.version,
        restored: true,
        exportId: request.exportId,
        recoveryExport: result.recoveryExport,
      }
    }
    case 'restart':
      return lifecycle(['restart', id])
    case 'update-manual':
      return policyCommand(['update-policy', id, 'manual'])
    case 'update-security':
      if (request.once === installedService(id).sqlite) throw new Error('Review security update scope')
      return policyCommand(['update-policy', id, 'security', request.origin])
    case 'backup-schedule':
      return handleBackup(['backup', 'schedule', id, String(request.keepDays)])
    case 'backup-create': {
      const current = backupSchedule(id, !installedService(id).sqlite)
      if (!current.keepDays) throw new Error('Set up scheduled backups before creating a copy from Desktop')
      return handleBackup(['backup', 'create', id, String(current.keepDays)])
    }
  }
}
