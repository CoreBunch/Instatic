import { existsSync, lstatSync, readdirSync, unlinkSync } from 'node:fs'
import { Value } from '@sinclair/typebox/value'
import { connect } from 'node:tls'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { environmentValue, paths, serviceUnit } from './service'
import { createOnce, managedDirectory, protectedText, replace, run, syncDirectory } from './host'
import { probeSite, waitForSite } from './install'
import { inspectHost } from './inspect'
import { caddyfile, Challenge, domainName, proxyAdmin } from './domains'
import type { installedService } from './lifecycle'
import { domainChange, restoreRoutes, rollbackPlan } from './proxyJournal'

const unit = 'instatic.proxy.service'
const file = '/etc/instatic/Caddyfile'
const units = '/etc/systemd/system'
const proxyUser = 'instatic-web'
const ctl = (...args: string[]) => run('/usr/bin/systemctl', args)

export const proxyService = `[Unit]
Description=Instatic HTTPS proxy
After=network.target

[Service]
Type=notify
User=${proxyUser}
Group=${proxyUser}
Environment=HOME=/var/lib/instatic.proxy
StateDirectory=instatic.proxy
StateDirectoryMode=0700
RuntimeDirectory=instatic.proxy
RuntimeDirectoryMode=0700
UMask=0077
ExecStart=/usr/bin/caddy run --config ${file} --adapter caddyfile
ExecReload=/usr/local/bin/instatic proxy-reload
Restart=on-failure
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes

[Install]
WantedBy=multi-user.target
`

// systemd runs this as the proxy user, during the supervisor's exclusive
// transaction. Older Caddy CLIs send an invalid Host over a Unix socket.
// Keep the address private and use the same validated file as ExecStart.
export async function loadCaddyfile(unix: string, config: string) {
  const response = await fetch('http://localhost/load', {
    unix,
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'text/caddyfile' },
    body: config,
    signal: AbortSignal.timeout(30000),
  })
  await response.body?.cancel()
  if (response.status !== 200) throw new Error('Caddy rejected the managed configuration')
}

export async function reloadProxy() {
  await loadCaddyfile(proxyAdmin.slice('unix/'.length), protectedText(file, 0o644))
  return { reloaded: true }
}

// Both commands run as the site user. Only the socket directory is shared.
// The socket is created with a private umask. Apply its ACL after each bind.
export function proxyAccess(id: string) {
  paths(id)
  return `[Service]
Environment=INSTATIC_TRUST_UNIX_PROXY=1
RuntimeDirectoryMode=0710
ExecStartPre=/usr/bin/setfacl -m u:${proxyUser}:--x /run/instatic-${id}
ExecStartPost=/usr/bin/timeout 35 /bin/sh -c 'until test -S /run/instatic-${id}/cms.sock; do sleep 0.1; done; exec /usr/bin/setfacl -m u:${proxyUser}:rw- /run/instatic-${id}/cms.sock'
`
}

const present = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })
const changePath = (id: string) => join(paths(id).configDir, 'domain-change.json')
function update(path: string, value: string | null, mode = 0o600) {
  if (value === null) {
    if (present(path)) unlinkSync(path)
  } else replace(path, value, mode)
  syncDirectory(dirname(path))
}

function readManaged(path: string, mode = 0o600) {
  if (lstatSync(path).nlink !== 1) throw new Error('Unexpected shared file')
  return protectedText(path, mode)
}

function registeredHosts(recovering?: string) {
  const ids = inspectHost().sites
  if (!ids) throw new Error('Cannot read site inventory')
  return ids.flatMap((id) => {
    if (recovering !== id && present(changePath(id)))
      throw new Error('An interrupted domain change requires host administrator recovery')
    const env = protectedText(join(paths(id).configDir, 'site.env'))
    const origin = environmentValue(env, 'PUBLIC_ORIGIN')
    if (!origin) return []
    const hostname = domainName(new URL(origin).hostname)
    if (origin !== 'https://' + hostname) throw new Error('Unsupported site origin')
    return [{ id, hostname }]
  })
}

export async function verifiedDomain(id: string) {
  paths(id)
  const hosts = registeredHosts()
  const hostname = hosts.find((site) => site.id === id)?.hostname ?? null
  if (hostname) {
    if (
      protectedText(file, 0o644) !== caddyfile(hosts) ||
      ctl('show', '--property=ActiveState', '--value', unit) !== 'active'
    )
      throw new Error('Check managed proxy configuration')
    const leafSha256 = await awaitCertificate(hostname, 3000)
    if ((await probeSite(id)).needsSetup) throw new Error('Claim the site privately before publishing')
    return { hostname, leafSha256 }
  }
  return null
}

export async function domainStatus(id: string) {
  return { id, hostname: (await verifiedDomain(id))?.hostname ?? null }
}

function proxyAccount() {
  const entry = Bun.spawnSync(['/usr/bin/getent', 'passwd', proxyUser])
  if (entry.exitCode === 2) {
    run('/usr/sbin/useradd', [
      '--system',
      '--user-group',
      '--no-create-home',
      '--home-dir',
      '/var/lib/instatic.proxy',
      '--shell',
      '/usr/sbin/nologin',
      '--comment',
      'Instatic proxy',
      proxyUser,
    ])
  }
  const fields = run('/usr/bin/getent', ['passwd', proxyUser]).split(':')
  if (
    fields[2] === '0' ||
    fields[4] !== 'Instatic proxy' ||
    fields[5] !== '/var/lib/instatic.proxy' ||
    fields[6] !== '/usr/sbin/nologin' ||
    run('/usr/bin/id', ['-gn', proxyUser]) !== proxyUser
  ) {
    throw new Error('Refusing to adopt an existing proxy account')
  }
}

function ensureProxy() {
  managedDirectory('/etc/instatic', 0o755, true)
  for (const path of ['/usr/bin/setfacl', '/usr/bin/caddy']) {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat?.isFile() || stat.uid !== 0 || stat.mode & 0o022)
      throw new Error('Expected distribution package at ' + path)
  }
  const cli = lstatSync('/usr/local/bin/instatic', { throwIfNoEntry: false })
  if (!cli?.isFile() || cli.uid !== 0 || cli.mode & 0o022 || !(cli.mode & 0o001))
    throw new Error('Install the root-owned Server CLI with proxy execution permission')
  const proxyPath = join(units, unit)
  if (existsSync(proxyPath) && protectedText(proxyPath, 0o644) !== proxyService)
    throw new Error('Conflicting proxy service')
  const active = ctl('show', '--property=ActiveState', '--value', unit)
  if (active !== 'active') {
    const ports = inspectHost().occupiedPorts
    if (!ports || ports.length)
      throw new Error('Web ports unavailable. Keep the existing web server and use manual integration.')
  } else if (!existsSync(proxyPath)) throw new Error('Existing proxy unit is unmanaged')
  proxyAccount()
  createOnce(proxyPath, proxyService, 0o644)
  if (active !== 'active') {
    syncDirectory(units)
    ctl('daemon-reload')
  }
  return active === 'active'
}

// Dial this machine only. SNI and normal CA validation must both succeed.
export async function awaitCertificate(hostname: string, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs
  do {
    const ready = await new Promise<string | null>((resolve) => {
      const socket = connect({
        host: '127.0.0.1',
        port: 443,
        servername: domainName(hostname),
        rejectUnauthorized: true,
      })
      function finish(result: string | null) {
        socket.destroy()
        resolve(result)
      }
      socket.setTimeout(3000, () => finish(null))
      socket.once('error', () => finish(null))
      socket.once('close', () => resolve(null))
      socket.once('secureConnect', () => {
        const leaf = socket.authorized ? socket.getPeerCertificate()?.raw : undefined
        finish(leaf?.length ? createHash('sha256').update(leaf).digest('hex') : null)
      })
    })
    if (ready) return ready
    if (Date.now() < deadline) await Bun.sleep(Math.min(2000, deadline - Date.now()))
  } while (Date.now() < deadline)
  throw new Error(
    'No trusted certificate for this domain. Check A and AAAA records and inbound ports 80 and 443.'
  )
}

function validateProxy(...plans: string[]) {
  const preview = join('/run/instatic.admin', 'Caddyfile')
  for (const plan of new Set(plans)) {
    replace(preview, plan, 0o600)
    run('/usr/bin/caddy', ['validate', '--config', preview, '--adapter', 'caddyfile'])
  }
}

export function detachedRoutes(
  id: string,
  name: string,
  hosts: ReturnType<typeof registeredHosts>,
  current: string
) {
  paths(id)
  if (name !== domainName(name) || !hosts.some((site) => site.id === id && site.hostname === name))
    throw new Error('Specify the exact attached hostname for this site')
  if (current !== caddyfile(hosts)) throw new Error('Proxy configuration differs from managed routes')
  return caddyfile(hosts.filter((site) => site.id !== id))
}

function managedProxyAccess(siteUnit: string, active: boolean) {
  const field = (name: string) => ctl('show', '--property=' + name, '--value', unit)
  const service = join(units, unit)
  if (
    readManaged(service, 0o644) !== proxyService ||
    (active && field('ActiveState') !== 'active') ||
    field('FragmentPath') !== service ||
    field('NeedDaemonReload') !== 'no' ||
    field('DropInPaths') !== ''
  )
    throw new Error('Check the loaded proxy service before changing routes')
  const access = join(units, siteUnit + '.d', 'instatic-proxy.conf')
  for (const dir of [service + '.d', dirname(access)]) {
    if (!present(dir)) continue
    managedDirectory(dir)
    // An interrupted atomic replace may leave a temporary non-.conf file.
    if (
      readdirSync(dir).some(
        (entry) => join(dir, entry) !== access && !/^instatic-proxy\.conf\.[a-f0-9-]{36}$/.test(entry)
      )
    )
      throw new Error('Unexpected service overrides')
  }
  return access
}

function checkAccess(path: string, id: string) {
  if (!present(path)) return false
  if (readManaged(path, 0o644) !== proxyAccess(id)) throw new Error('Unexpected proxy access configuration')
  return true
}

async function applySite(id: string, version: string, access: string, env: string) {
  const site = paths(id)
  const attached = !!environmentValue(env, 'PUBLIC_ORIGIN')
  if (attached !== checkAccess(access, id)) {
    if (attached) managedDirectory(dirname(access))
    update(access, attached ? proxyAccess(id) : null, 0o644)
  }
  update(join(site.configDir, 'site.env'), env)
  ctl('daemon-reload')
  const { installedService, requireStartable } = await import('./lifecycle')
  requireStartable(installedService(id))
  ctl('restart', site.unit)
  const result = await waitForSite(id)
  if (result.needsSetup || result.version !== version) throw new Error('Unexpected site after restart')
  if (!attached) {
    const runtime = '/run/instatic-' + id
    if ([runtime, join(runtime, 'cms.sock')].some((path) => lstatSync(path).mode & 0o077))
      throw new Error('Site socket still shared')
  }
}

function reload(config: string) {
  update(file, config, 0o644)
  ctl('reload', unit)
}

/** Host administrator only, under the exclusive lock. Repeatable even after an interrupted rollback. */
export async function resumeDomain(id: string) {
  const site = paths(id)
  const marker = changePath(id)
  if (!present(marker)) throw new Error('No interrupted domain change')
  managedDirectory(site.configDir, 0o700)
  const version = readManaged(join(site.configDir, 'install-complete'))
  const env = readManaged(join(site.configDir, 'site.env'))
  const database = environmentValue(env, 'DATABASE_URL').startsWith('sqlite:') ? 'sqlite' : 'postgres'
  const service = join(units, site.unit)
  const access = managedProxyAccess(site.unit, false)
  const field = (name: string) => ctl('show', '--property=' + name, '--value', site.unit)
  if (
    version !== readManaged(join(site.configDir, 'install-version')) ||
    readManaged(service, 0o644) !== serviceUnit(id, database) ||
    field('FragmentPath') !== service ||
    !['', access].includes(field('DropInPaths'))
  )
    throw new Error('Check the managed site before domain recovery')
  const plan = rollbackPlan(
    readManaged(marker),
    id,
    version,
    registeredHosts(id),
    env,
    present(file) ? readManaged(file, 0o644) : null,
    checkAccess(access, id)
  )
  validateProxy(plan.isolated, ...(plan.original ? [plan.original] : []))
  const active = ctl('show', '--property=ActiveState', '--value', unit) === 'active'
  await restoreRoutes(plan, {
    isolate(config) {
      if (config === null) {
        ctl('disable', '--now', unit)
        update(file, null)
      } else if (active) reload(config)
      else update(file, config, 0o644)
    },
    restoreSite: (env) => applySite(id, version, access, env),
    async checkSite() {
      const result = await probeSite(id)
      if (result.needsSetup || result.version !== version)
        throw new Error('Expected the claimed installed site')
    },
    publish(config) {
      if (active) reload(config)
      else {
        update(file, config, 0o644)
        ctl('enable', '--now', unit)
      }
    },
  })
  update(marker, null)
  return { id, hostname: plan.previous, recovered: true }
}

async function changeDomain(
  id: string,
  version: string,
  target:
    | { hostname: string; checkCertificate: (host: string) => Promise<unknown> }
    | { hostname: null; pending?: string },
  hosts: ReturnType<typeof registeredHosts>
) {
  const name = target.hostname
  const config = present(file) ? readManaged(file, 0o644) : null
  const site = paths(id)
  const env = readManaged(join(site.configDir, 'site.env'))
  if (!name && !config) throw new Error('Missing managed proxy configuration')
  const plan = domainChange(id, version, hosts, name, env, config)
  const active = name ? ensureProxy() : true
  const access = managedProxyAccess(site.unit, active)
  if (active !== (config !== null) || checkAccess(access, id) !== !!plan.previous)
    throw new Error('Unexpected site or proxy configuration')
  validateProxy(plan.candidate, plan.isolated, plan.final)
  const marker = changePath(id)
  update(marker, plan.journal('routes'))
  try {
    update(file, plan.candidate, 0o644)
    if (active) ctl('reload', unit)
    else ctl('enable', '--now', unit)
    if (target.hostname !== null) await target.checkCertificate(target.hostname)
    update(marker, plan.journal('site'))
    if (name && plan.previous) reload(plan.isolated)
    await applySite(id, version, access, plan.env)
    if (name) reload(plan.final)
    if (target.hostname === null && target.pending) update(target.pending, null)
  } catch (cause) {
    try {
      await resumeDomain(id)
    } catch (rollback) {
      throw new Error(
        'Domain rollback incomplete. Check the managed proxy and run instatic domain resume ' + id,
        { cause: rollback }
      )
    }
    throw new Error(
      'Domain change failed. Prior configuration restored. Check DNS, TLS and the proxy journal.',
      { cause }
    )
  }
  update(marker, null)
}

// Called only after proving control of the exact hostname, under the admin lock.
export async function activateDomain(
  id: string,
  name: string,
  checkCertificate: (host: string) => Promise<unknown> = awaitCertificate
) {
  const hostname = domainName(name)
  const status = await probeSite(id)
  if (status.needsSetup) throw new Error('Claim this site privately before publishing')
  const { installedService, requireStartable } = await import('./lifecycle')
  const record = installedService(id)
  if (record.version !== status.version || record.field('ActiveState') !== 'active')
    throw new Error('Expected the claimed installed site')
  requireStartable(record)
  const hosts = registeredHosts()
  if (hosts.some((site) => site.id === id && site.hostname === hostname)) {
    if (readManaged(file, 0o644) !== caddyfile(hosts))
      throw new Error('Proxy configuration differs from managed routes')
    managedProxyAccess(record.site.unit, true)
    await checkCertificate(hostname)
  } else await changeDomain(id, record.version, { hostname, checkCertificate }, hosts)
  return { id, hostname, certificate: 'verified' }
}

/** Caller holds the host lock and has checked the managed site unit and release. */
export async function detachDomain(record: ReturnType<typeof installedService>, name: string) {
  const { id, site, version, field } = record
  const hosts = registeredHosts()
  detachedRoutes(id, name, hosts, readManaged(file, 0o644))
  if (field('ActiveState') !== 'active') throw new Error('Expected an active site')
  const challenge = join(site.configDir, 'domain.json')
  const pending = lstatSync(challenge, { throwIfNoEntry: false })
  if (pending) {
    let raw: unknown
    try {
      raw = JSON.parse(protectedText(challenge))
    } catch {
      throw new Error('Cannot read the pending domain challenge')
    }
    if (
      pending.nlink !== 1 ||
      !Value.Check(Challenge, raw) ||
      raw.id !== id ||
      raw.hostname !== domainName(raw.hostname) ||
      raw.name !== '_instatic.' + raw.hostname ||
      !raw.value.startsWith('instatic-verification=' + id + ':')
    )
      throw new Error('Unexpected pending domain challenge')
  }
  const status = await probeSite(id)
  if (status.needsSetup || status.version !== version) throw new Error('Expected the claimed installed site')
  await changeDomain(id, version, { hostname: null, pending: pending ? challenge : undefined }, hosts)
  return { id, hostname: null }
}
