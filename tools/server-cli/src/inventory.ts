import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { readlinkSync } from 'node:fs'
import { join } from 'node:path'
import { SiteId } from './contract'
import { domainName } from './domains'
import { protectedText, replace, syncDirectory } from './host'
import { displayLabel, siteLabels } from './siteLabel'
import { removalRecord } from './removal'
import { checkData, probeSite } from './install'
import { installedService } from './lifecycle'
import { environmentValue, paths, requireIdle } from './service'

const State = Type.Union([
  Type.Literal('active'),
  Type.Literal('inactive'),
  Type.Literal('failed'),
  Type.Literal('activating'),
  Type.Literal('deactivating'),
  Type.Literal('reloading'),
])
const Request = Type.Union([
  Type.Tuple([Type.Literal('sites'), Type.Literal('list')]),
  Type.Tuple([Type.Literal('sites'), Type.Literal('inspect'), SiteId]),
  Type.Tuple([Type.Literal('sites'), Type.Literal('rename'), SiteId, Type.String()]),
])

function describe(id: string, label: string) {
  try {
    const record = removalRecord(id)
    if (record)
      return {
        id,
        label,
        state: record.complete ? 'removed' : 'removing',
        version: record.version,
        database: null,
        publicOrigin: null,
      }
    requireIdle(id)
    const { site, version, uid, sqlite, field } = installedService(id)
    const state = field('ActiveState')
    if (
      !Value.Check(State, state) ||
      readlinkSync(site.release) !== '/opt/instatic/releases/' + version ||
      !checkData(id, uid, sqlite).initialized
    )
      throw new Error('Incomplete installation')
    const env = protectedText(join(site.configDir, 'site.env'))
    const origin = environmentValue(env, 'PUBLIC_ORIGIN')
    if (origin && origin !== 'https://' + domainName(new URL(origin).hostname))
      throw new Error('Unexpected public origin')
    return {
      id,
      label,
      state,
      version,
      database: sqlite ? 'sqlite' : 'postgres',
      publicOrigin: origin || null,
    }
  } catch {
    // Invalid metadata or unavailable systemd must never leak raw host errors.
    return { id, label, state: 'unavailable', version: null, database: null, publicOrigin: null }
  }
}

/** Host administrators only. The caller holds the exclusive host lock. */
export async function inventory(args: string[]) {
  if (!Value.Check(Request, args))
    throw new Error('Expected sites list, sites inspect SITE or sites rename SITE LABEL')
  const [, action, id, label] = args
  const change = action === 'rename' ? { id, label: displayLabel(label) } : undefined
  const labels = siteLabels(change)
  if (action === 'list') return { sites: Array.from(labels, ([site, name]) => describe(site, name)) }
  const name = labels.get(id)
  if (!name) throw new Error('Unknown site ID')
  const site = describe(id, name)
  if (change) {
    requireIdle(change.id)
    if (site.state === 'unavailable') throw new Error('Check the installed site before renaming it')
    const { configDir } = paths(change.id)
    replace(join(configDir, 'display-label'), JSON.stringify(change), 0o600)
    syncDirectory(configDir)
    return change
  }
  if (site.state !== 'active') return { ...site, healthy: null, needsSetup: null }
  try {
    const status = await probeSite(site.id)
    if (status.version === site.version) return { ...site, healthy: true, needsSetup: status.needsSetup }
  } catch {
    // A site may have gone offline since systemd reported its state.
  }
  return { ...site, healthy: false, needsSetup: null }
}
