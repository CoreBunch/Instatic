import { existsSync, lstatSync, readlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { managedDirectory, protectedText, run, uninterrupted } from './host'
import { environmentValue, paths, serviceUnit } from './service'
import { checkData, installEnvironment, siteIdentity, waitForSite, validateRelease } from './install'
import { releaseName } from './release'
import { eagerProxyAccess, pauseVisitors, proxyAccess } from './proxy'

const Entry = Type.Object({
  __REALTIME_TIMESTAMP: Type.String({ pattern: '^[0-9]{1,17}$' }),
  PRIORITY: Type.String({ pattern: '^[0-7]$' }),
  _PID: Type.Optional(Type.String()),
  _SYSTEMD_UNIT: Type.Optional(Type.String()),
  UNIT: Type.Optional(Type.String()),
})
// Only allowlisted metadata leaves the host. Even the application message and
// identifier fields may contain a URL, a credential or tenant-controlled text.
export function journalSummary(id: string, raw: string) {
  const { unit } = paths(id)
  return raw
    .split('\n')
    .slice(-50)
    .flatMap((line) => {
      if (!line) return []
      const record: unknown = JSON.parse(line)
      if (!Value.Check(Entry, record)) return []
      const manager = record._PID === '1' && record.UNIT === unit
      if (!manager && record._SYSTEMD_UNIT !== unit) return []
      return [
        {
          time: Math.floor(Number(record.__REALTIME_TIMESTAMP) / 1000),
          priority: Number(record.PRIORITY),
          source: manager ? 'systemd' : 'cms',
        },
      ]
    })
}

const ctl = (...args: string[]) => run('/usr/bin/systemctl', args)
export function installedService(id: string, switching?: { from: string; to: string }) {
  const site = paths(id)
  const { configDir, release, unit } = site
  if (!lstatSync(configDir, { throwIfNoEntry: false })) throw new Error('Site is not installed')
  managedDirectory(configDir, 0o700)
  const version = protectedText(join(configDir, 'install-complete'))
  releaseName(version, process.arch)
  const pin = protectedText(join(configDir, 'install-version'))
  if (switching ? ![pin, version].every((v) => v === switching.from || v === switching.to) : pin !== version)
    throw new Error('Incomplete release change')
  const env = protectedText(join(configDir, 'site.env'))
  const url = environmentValue(env, 'DATABASE_URL')
  const sqlite = url === 'sqlite:' + site.dataDir + '/site.db'
  installEnvironment(id, sqlite ? undefined : url, env)
  const file = '/etc/systemd/system/' + unit
  if (protectedText(file, 0o644) !== serviceUnit(id, sqlite ? 'sqlite' : 'postgres'))
    throw new Error('Conflicting site service')
  const field = (name: string) => ctl('show', '--property=' + name, '--value', unit)
  if (field('FragmentPath') !== file || field('NeedDaemonReload') !== 'no')
    throw new Error('Check loaded systemd service before continuing')
  const dropIn = file + '.d/instatic-proxy.conf'
  const proxy = !!environmentValue(env, 'PUBLIC_ORIGIN')
  const rule = proxy && existsSync(dropIn) ? protectedText(dropIn, 0o644) : null
  // Release 1.1.0 replaces the tool without touching the sites.
  if (rule === eagerProxyAccess(id))
    throw new Error('Run the same instatic upgrade-cli command once more to finish the tool upgrade')
  if (field('DropInPaths') !== (proxy ? dropIn : '') || (proxy && rule !== proxyAccess(id)))
    throw new Error('Unexpected site service overrides')
  const uid = siteIdentity(id)
  if (!uid) throw new Error('Missing service account')
  return { id, site, version, uid, sqlite, field, release }
}

export function requireStartable(record: ReturnType<typeof installedService>) {
  const { version, uid, sqlite, release } = record
  if (!checkData(record.id, uid, sqlite).initialized)
    throw new Error('Site data missing. Check backups before starting.')
  managedDirectory(dirname(release), 0o755, true)
  const target = '/opt/instatic/releases/' + version
  if (readlinkSync(release) !== target) throw new Error('Unexpected release target')
  managedDirectory(target, 0o755, true)
  validateRelease(target, version, process.arch)
}

/** A version that kept crashing is "failed", which is stopped as well. */
export function stopSite({ site, field }: ReturnType<typeof installedService>) {
  ctl('stop', site.unit)
  if (field('ActiveState') === 'failed') ctl('reset-failed', site.unit)
  if (field('ActiveState') !== 'inactive') throw new Error('Site did not stop cleanly')
}

export async function lifecycle(args: string[]) {
  const [action, id] = args
  if (!id || args.length !== 2 || !action || !['start', 'stop', 'restart', 'logs'].includes(action))
    throw new Error('Expected start, stop, restart or logs and one site ID')
  const record = installedService(id)
  const {
    site: { unit },
    version,
  } = record
  if (action === 'logs') {
    const raw = run('/usr/bin/journalctl', [
      '--quiet',
      '--no-pager',
      '--unit',
      unit,
      '--lines=50',
      '--output=json',
      '--output-fields=PRIORITY,_PID,_SYSTEMD_UNIT,UNIT',
    ])
    return { id, version, events: journalSummary(id, raw) }
  }
  if (action === 'stop') {
    stopSite(record)
    return { id, version, active: false }
  }
  requireStartable(record)
  // A requested restart after backups and other successful manual starts may
  // otherwise stop a healthy site and then hit its crash-loop burst limit.
  // Reset only this administrator-selected unit after all preflight checks.
  ctl('reset-failed', unit)
  // Only the restart lets the paused visitors in again.
  if (action === 'restart')
    await uninterrupted(async () => {
      try {
        await pauseVisitors(id)
      } finally {
        ctl('restart', unit)
      }
    })
  else ctl('start', unit)
  const result = await waitForSite(id)
  if (result.version !== version) throw new Error('Unexpected running release')
  return { id, ...result, active: true }
}
