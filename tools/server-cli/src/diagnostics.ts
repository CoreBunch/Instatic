import { backupSchedule } from './backupCommands'
import { installedService, lifecycle } from './lifecycle'
import { rejectedUpdate } from './update'
import { policyCommand } from './updatePolicy'

async function policy(id: string) {
  try {
    const current = await policyCommand(['update-policy', id])
    if ('mode' in current && current.mode === 'manual') return 'manual'
    if ('enabled' in current && current.enabled && !rejectedUpdate(id)) return 'security'
  } catch {
    // Surface changed pins, identity, a rejected update and unexpected timer states for root review.
  }
  return 'review'
}

export async function diagnostics(id: string) {
  const { version, sqlite, field } = installedService(id)
  const state = field('ActiveState')
  const service = ['active', 'inactive', 'failed'].includes(state) ? state : 'transition'
  const logs = await lifecycle(['logs', id])
  if (!('events' in logs)) throw new Error('Expected sanitized log metadata')
  return {
    id,
    version,
    service,
    database: sqlite ? 'sqlite' : 'postgres',
    policy: await policy(id),
    backup: backupSchedule(id, !sqlite),
    events: logs.events,
  }
}
