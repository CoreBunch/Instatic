import { lstatSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { createOnce, managedDirectory, protectedText, replace, run, syncDirectory } from './host'
import { siteFingerprint } from './installationReceipt'
import { installedService, requireStartable } from './lifecycle'
import { applySecurityUpdate, releaseOrigin, securityLine } from './securityUpdate'
import { paths, requireIdle } from './service'
import { admitDestination, resolveDestination, targetApproval } from './postgresCutover'

const Policy = Type.Object(
  {
    mode: Type.Literal('security'),
    origin: Type.String({ maxLength: 300 }),
    line: Type.String({ maxLength: 64 }),
    identity: Type.String({ pattern: '^[a-f0-9]{64}$' }),
    postgres: Type.Optional(Type.String({ pattern: '^[a-f0-9]{64}$' })),
  },
  { additionalProperties: false }
)
const exists = (p: string) => !!lstatSync(p, { throwIfNoEntry: false })
const ctl = (...args: string[]) => run('/usr/bin/systemctl', args)

export function securityApproval(id: string, version: string, origin: string, current: string, url: string) {
  return targetApproval(JSON.stringify(['security', id, version, origin]), current, url)
}

export function policyUnits(id: string) {
  const { configDir } = paths(id)
  const name = 'instatic-security@' + id
  return new Map([
    [
      name + '.service',
      `[Unit]
Description=Apply signed security updates to Instatic ${id}
ConditionPathExists=${configDir}/security.json

[Service]
Type=oneshot
UMask=0077
PrivateTmp=yes
ProtectHome=yes
NoNewPrivileges=yes
ExecStart=/usr/local/bin/instatic security-check ${id}
`,
    ],
    [
      name + '.timer',
      `[Unit]
Description=Check security updates for Instatic ${id}

[Timer]
OnCalendar=*-*-* 04:15:00
RandomizedDelaySec=30min
Unit=${name}.service

[Install]
WantedBy=timers.target
`,
    ],
  ])
}

function verifyUnits(id: string, install: boolean) {
  const dir = '/etc/systemd/system'
  managedDirectory(dir)
  const files = policyUnits(id)
  for (const [name, text] of files) {
    const path = join(dir, name)
    const field = (property: string) => ctl('show', '--property=' + property, '--value', name)
    const loaded = field('FragmentPath')
    if (
      (exists(path) ? protectedText(path, 0o644) !== text : !install) ||
      (loaded && loaded !== path) ||
      field('DropInPaths') ||
      exists(path + '.d')
    )
      throw new Error('Review conflicting security update unit ' + name)
  }
  if (install) {
    for (const [name, text] of files) createOnce(join(dir, name), text, 0o644)
    ctl('daemon-reload')
  }
}

export async function policyCommand(args: string[]) {
  const [command, id, mode, mirror] = args
  if (!id) throw new Error('Expected a site ID')
  const service = installedService(id)
  const { configDir } = service.site
  const file = join(configDir, 'security.json')
  const timer = 'instatic-security@' + id + '.timer'
  const databaseFile = join(configDir, 'security.url')
  const environment = () => protectedText(join(configDir, 'site.env'))
  const disarm = () => {
    if (exists(file)) {
      protectedText(file)
      unlinkSync(file)
      syncDirectory(configDir)
    }
    if (exists('/etc/systemd/system/' + timer)) {
      verifyUnits(id, false)
      ctl('disable', '--now', timer)
    }
  }
  if (command === 'update-policy' && mode === 'manual' && args.length === 3) {
    disarm()
    return { id, mode }
  }
  if (command === 'update-policy' && mode === 'security' && mirror && args.length === 4) {
    requireIdle(id)
    requireStartable(service)
    const origin = releaseOrigin(mirror)
    const line = securityLine(service.version)
    const current = environment()
    const identity = siteFingerprint(current)
    let postgres
    if (!service.sqlite) {
      const url = resolveDestination(false, databaseFile)!
      await admitDestination(id, current, url)
      postgres = securityApproval(id, service.version, origin, current, url)
    }
    const binary = lstatSync('/usr/local/bin/instatic')
    if (!binary.isFile() || binary.uid !== 0 || binary.mode & 0o6022 || !(binary.mode & 0o100))
      throw new Error('Check installed CLI')
    verifyUnits(id, true)
    verifyUnits(id, false)
    if (exists(file)) protectedText(file)
    replace(file, JSON.stringify({ mode, origin, line, identity, postgres }), 0o600)
    syncDirectory(configDir)
    ctl('enable', '--now', timer)
    return { id, mode, origin, line }
  }
  if (args.length !== 2) throw new Error('Expected update-policy SITE [manual|security HTTPS_ORIGIN]')
  if (!exists(file)) return { id, mode: 'manual' }
  const saved = protectedText(file)
  const record: unknown = JSON.parse(saved)
  if (
    !Value.Check(Policy, record) ||
    record.identity !== siteFingerprint(environment()) ||
    service.sqlite === !!record.postgres ||
    record.line !== securityLine(service.version)
  )
    throw new Error('Review security policy after site or version change')
  const origin = releaseOrigin(record.origin)
  const expected = record.postgres
  const verify = (current: string, url: string) => {
    if (expected !== securityApproval(id, service.version, origin, current, url))
      throw new Error('Review the PostgreSQL destination and authorize a new security update')
  }
  if (expected) verify(environment(), resolveDestination(false, databaseFile)!)
  if (command === 'update-policy')
    return {
      id,
      mode: record.mode,
      line: record.line,
      origin,
      enabled: ctl('is-enabled', timer) === 'enabled' && ctl('is-active', timer) === 'active',
    }
  requireIdle(id)
  verifyUnits(id, false)
  requireStartable(service)
  return applySecurityUpdate(
    id,
    service.version,
    origin,
    expected
      ? {
          file: databaseFile,
          verify,
          consume(current, url) {
            verify(current, url)
            if (
              saved !== protectedText(file) ||
              environment() !== current ||
              resolveDestination(false, databaseFile) !== url
            )
              throw new Error('Security approval changed during download')
            disarm()
          },
        }
      : undefined
  )
}
