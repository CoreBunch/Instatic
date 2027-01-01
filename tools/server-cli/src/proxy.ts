import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { Value } from '@sinclair/typebox/value'
import { connect } from 'node:tls'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { environmentValue, paths, serviceUnit } from './service'
import { createOnce, managedDirectory, protectedText, replace, run, syncDirectory } from './host'
import { probeSite, waitForSite } from './install'
import { inspectHost } from './inspect'
import { caddyfile, Challenge, domainName, impatientCaddyfile, proxyAdmin, standbyCaddyfile } from './domains'
import type { installedService } from './lifecycle'
import { domainChange, restoreRoutes, rollbackPlan } from './proxyJournal'

export const proxyUnit = 'instatic.proxy.service'
export const standbyUnit = 'instatic.standby.service'
const unit = proxyUnit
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

const standbyFile = '/run/instatic.standby/Caddyfile'

/** The same web server beside the real one. It never starts with the machine. */
export const standbyService = proxyService
  .replace('HTTPS proxy', 'HTTPS proxy while the main one restarts')
  .replace('RuntimeDirectory=instatic.proxy\nRuntimeDirectoryMode=0700\n', '')
  .replace(file, standbyFile)
  .replace('ExecReload=/usr/local/bin/instatic proxy-reload\n', '')
  .replace(/\n\[Install\][^]*/, '')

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

export const isActive = (name: string) => ctl('show', '--property=ActiveState', '--value', name) === 'active'

const holds = '/var/lib/instatic/hold'

// The gate is a second name for the socket. Requests with a body wait for it.
const opensGate = (id: string) => ` && /usr/bin/ln -sfn cms.sock /run/instatic-${id}/gate.sock`

// Every command runs as the site user. Only the socket directory is shared.
// The socket is created with a private umask. Apply its ACL after each bind,
// but not while an update still checks the version that just started.
export function proxyAccess(id: string) {
  paths(id)
  return `[Service]
Environment=INSTATIC_TRUST_UNIX_PROXY=1
RuntimeDirectoryMode=0710
ExecStartPre=/usr/bin/setfacl -m u:${proxyUser}:--x /run/instatic-${id}
ExecStartPost=/usr/bin/timeout 45 /bin/sh -c 'until test -S /run/instatic-${id}/cms.sock && ! test -e ${holds}/${id}; do sleep 0.1; done; /usr/bin/setfacl -m u:${proxyUser}:rw- /run/instatic-${id}/cms.sock${opensGate(id)}'
`
}

/** The rule written by release 1.1.0, which shared every socket at once. */
export function eagerProxyAccess(id: string) {
  return proxyAccess(id)
    .replace('timeout 45', 'timeout 35')
    .replace(` && ! test -e ${holds}/${id}`, '')
    .replace('done; /usr/bin/setfacl', 'done; exec /usr/bin/setfacl')
    .replace(opensGate(id), '')
}

/**
 * Keep the next version private until admitVisitors. This survives a reboot,
 * like the journal of the update it belongs to, so a version that nobody has
 * used yet can still be rolled back with the exact database.
 */
export function holdVisitors(id: string) {
  managedDirectory(holds, 0o755)
  createOnce(join(holds, id), paths(id).unit, 0o644)
}

export const visitorsHeld = (id: string) => present(join(holds, id))

export function admitVisitors(id: string) {
  if (!visitorsHeld(id)) return
  unlinkSync(join(holds, id))
  // Visitors write from now on. A power loss must not bring the marker back.
  syncDirectory(holds)
}

export function openRequests(table: string, socket: string) {
  // Num RefCount Protocol Flags Type St Inode Path. St 03 is a connected peer.
  return table.split('\n').filter((line) => {
    const fields = line.trim().split(/\s+/)
    return fields[5] === '03' && fields[7] === socket
  }).length
}

/**
 * Stop sending visitors to a site that is about to restart. New requests wait
 * in the web server and the ones already inside get a moment to finish. The gate
 * closes first, so that a request with a body that just passed it still gets in.
 */
export async function pauseVisitors(id: string) {
  const runtime = '/run/instatic-' + id
  if (!present(join(units, paths(id).unit + '.d', 'instatic-proxy.conf')) || !present(runtime)) return
  rmSync(join(runtime, 'gate.sock'), { force: true })
  await Bun.sleep(300)
  run('/usr/bin/setfacl', ['-x', 'u:' + proxyUser, runtime])
  const deadline = Date.now() + 3000
  while (openRequests(readFileSync('/proc/net/unix', 'utf8'), runtime + '/cms.sock') && Date.now() < deadline)
    await Bun.sleep(20)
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
      !isActive(unit)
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
  const active = isActive(unit)
  if (!active) {
    const ports = inspectHost().occupiedPorts
    if (!ports || ports.length)
      throw new Error('Web ports unavailable. Keep the existing web server and use manual integration.')
  } else if (!existsSync(proxyPath)) throw new Error('Existing proxy unit is unmanaged')
  proxyAccount()
  createOnce(proxyPath, proxyService, 0o644)
  if (!active) {
    syncDirectory(units)
    ctl('daemon-reload')
  }
  return active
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

/**
 * Bring the web server files of an existing host up to this release. Runs while
 * the tool itself is replaced, on a quiet host, and can be repeated. Anything
 * other than the exact earlier or current text is left for the administrator.
 */
export function refreshProxy() {
  const hosts = registeredHosts()
  const rules = hosts.flatMap(({ id }) => {
    const path = join(units, paths(id).unit + '.d', 'instatic-proxy.conf')
    const previous = readManaged(path, 0o644)
    const next = proxyAccess(id)
    if (previous === next) return []
    if (previous !== eagerProxyAccess(id)) throw new Error('Unexpected proxy access configuration')
    return [{ path, previous, next }]
  })
  const next = caddyfile(hosts)
  const previous = present(file) ? readManaged(file, 0o644) : null
  if (previous !== null && previous !== next && previous !== impatientCaddyfile(hosts))
    throw new Error('Proxy configuration differs from managed routes')
  if (previous === null && hosts.length) throw new Error('Missing managed proxy configuration')
  if (previous !== null && previous !== next) validateProxy(next)
  // The new rules also work with the earlier routes, but not the reverse. Write
  // them first, so that an interruption at any point leaves every site reachable.
  const writeRules = (version: 'previous' | 'next') => {
    for (const rule of rules) update(rule.path, rule[version], 0o644)
    // Repeat after an interruption between writing a rule and loading it.
    if (hosts.length) ctl('daemon-reload')
  }
  writeRules('next')
  // The rule opens the gate on every start. These sites are already running.
  for (const { id } of hosts) {
    const runtime = '/run/instatic-' + id
    const gate = join(runtime, 'gate.sock')
    if (present(join(runtime, 'cms.sock')) && !present(gate)) symlinkSync('cms.sock', gate)
  }
  if (previous === null) return
  if (previous !== next) update(file, next, 0o644)
  if (!isActive(unit)) return
  try {
    // Also after an interruption between writing the routes and loading them.
    ctl('reload', unit)
  } catch (cause) {
    if (previous === next) throw cause
    reload(previous)
    writeRules('previous')
    throw new Error('The web server refused its new configuration. The earlier one is back.', { cause })
  }
}

// Move connections nobody has picked up yet to the other web server. Without it
// the kernel refuses them when a listener closes.
const migrateConnections = '/proc/sys/net/ipv4/tcp_migrate_req'

/**
 * Restart the web server without refusing a visitor. A second one joins it on
 * the same ports first. If the main one does not come back, the second one keeps
 * serving and the next run tries again.
 */
export async function renewProxy() {
  const config = readManaged(file, 0o644)
  if (config !== caddyfile(registeredHosts())) throw new Error('Proxy configuration differs from managed routes')
  managedProxyAccess(unit, false)
  const standby = standbyCaddyfile(config)
  validateProxy(config, standby)
  managedDirectory(dirname(standbyFile))
  replace(standbyFile, standby, 0o644)
  createOnce(join(units, standbyUnit), standbyService, 0o644)
  ctl('daemon-reload')
  ctl('start', standbyUnit)
  const previous = readFileSync(migrateConnections, 'utf8')
  writeFileSync(migrateConnections, '1')
  try {
    try {
      ctl('restart', unit)
    } catch (cause) {
      // systemd tries again by itself a few times.
      const deadline = Date.now() + 15000
      while (!isActive(unit) && Date.now() < deadline) await Bun.sleep(500)
      if (!isActive(unit))
        throw new Error('The web server did not start again. A second one keeps serving visitors.', { cause })
    }
    ctl('stop', standbyUnit)
  } finally {
    writeFileSync(migrateConnections, previous)
  }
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
  const active = isActive(unit)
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
  // It would keep answering with the routes from before this change.
  if (isActive(standbyUnit)) await renewProxy()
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
