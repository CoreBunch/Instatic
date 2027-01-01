import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { checkTree, listBackups, privatePath, stageRestore } from './backup'
import { managedDirectory, protectedText, run } from './host'
import { validateRelease } from './install'
import { releaseName } from './release'
import { environmentValue, paths } from './service'

const SnapshotId = Type.String({ pattern: '^[a-f0-9]{64}$' })
const Info = Type.Object({
  apiVersion: Type.Literal(1),
  needsSetup: Type.Boolean(),
  version: Type.String(),
  pendingRestore: Type.Literal(false),
  restoreError: Type.Null(),
  transfer: Type.Null(),
})
const exists = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })

export function trustedVersion(id: string, requested?: string) {
  const { configDir, release } = paths(id)
  if (requested === undefined) {
    if (!exists(configDir) || !exists(release)) throw new Error('Expected an installed site')
    managedDirectory(configDir, 0o700)
    managedDirectory(dirname(release), 0o755, true)
  }
  const version = requested ?? protectedText(join(configDir, 'install-complete'))
  releaseName(version, process.arch)
  const target = '/opt/instatic/releases/' + version
  if (requested === undefined && readlinkSync(release) !== target)
    throw new Error('Unexpected installed release')
  if (!exists(target)) throw new Error('Stage the signed release first')
  managedDirectory(target, 0o755, true)
  if (!Value.Check(SnapshotId, protectedText(join(target, '.archive'))))
    throw new Error('Missing trusted release marker')
  validateRelease(target, version, process.arch)
  return version
}

// Generate every path and argument from a private random ID and a validated
// release pin. No paths, commands or host environment from the snapshot survive.
export function rehearsalPlan(nonce: string, version: string, systemd: number) {
  if (!/^[a-f0-9]{24}$/.test(nonce)) throw new Error('Invalid rehearsal ID')
  if (!Number.isSafeInteger(systemd) || systemd < 255) throw new Error('Unsupported systemd release')
  releaseName(version, process.arch)
  const name = 'instatic.check.' + nonce
  const root = '/var/lib/instatic/' + name
  const jail = join(root, 'root')
  const unit = name + '.service'
  const runtime = '/run/' + name
  const conf = join(root, 'check.env')
  const properties = [
    'DynamicUser=yes',
    'User=it-' + nonce,
    'RuntimeDirectory=' + name,
    'RuntimeDirectoryMode=0700',
    'RootDirectory=' + jail,
    'EnvironmentFile=' + conf,
    'BindReadOnlyPaths=/usr/lib -/usr/lib64 /usr/bin/dash /usr/bin/sleep /opt/instatic/releases/' +
      version +
      ':/cms',
    'ReadWritePaths=+/site',
    'ProtectSystem=strict',
    'ProtectHome=yes',
    'PrivateDevices=yes',
    // Since systemd 257, MountAPIVFS also exposes the host journal sockets
    // in the private root unless the unit explicitly turns that off.
    ...(systemd >= 257 ? ['BindLogSockets=no'] : []),
    'PrivateNetwork=yes',
    'PrivateIPC=yes',
    'PrivateTmp=yes',
    'ProtectProc=invisible',
    'MountAPIVFS=yes',
    'NoNewPrivileges=yes',
    'RestrictNamespaces=yes',
    'RestrictAddressFamilies=AF_UNIX',
    'SystemCallFilter=~connect',
    'SystemCallErrorNumber=EPERM',
    'UMask=0077',
    'StandardInput=null',
    'StandardOutput=null',
    'StandardError=null',
    'LimitCORE=0',
    'TasksMax=256',
    'MemoryMax=1G',
    'CPUQuota=100%',
    // The live site keeps serving visitors beside this copy.
    'Nice=10',
    'CPUWeight=20',
    'OOMScoreAdjust=500',
    'RuntimeMaxSec=120s',
    'TimeoutStopSec=15s',
  ]
  const args = [
    '--quiet',
    '--collect',
    '--unit=' + unit,
    '--service-type=exec',
    ...properties.map((property) => '--property=' + property),
    '/usr/bin/dash',
    '-ec',
    // The dynamic UID exists only after systemd starts this process. Do not
    // open the copy until the host has handed its ownership to that identity.
    'test ! -S /dev/log; test ! -S /run/systemd/journal/socket; test ! -S /run/dbus/system_bus_socket; ' +
      'while [ ! -f /ready ]; do /usr/bin/sleep 0.1; done; cd /site; ' +
      'result=$(DATABASE_URL=sqlite:/offline-only.db INSTATIC_SOCKET=/offline-only.sock /cms/instatic-server --prepare-sqlite-copy); ' +
      'test "$result" = instatic-sqlite-ready-v1; exec /cms/instatic-server',
  ]
  return { root, jail, unit, runtime, conf, socket: join(runtime, 'cms.sock'), args }
}

type Plan = ReturnType<typeof rehearsalPlan>

export function rehearsalEnvironment(env: string, socket: string) {
  const secret = environmentValue(env, 'INSTATIC_SECRET_KEY')
  if (
    !/^[a-zA-Z0-9+/]{43}=$/.test(secret) ||
    !/^\/run\/instatic\.check\.[a-f0-9]{24}\/cms\.sock$/.test(socket)
  )
    throw new Error('Invalid rehearsal configuration')
  const token = randomBytes(32).toString('base64url')
  const text = [
    'NODE_ENV=production',
    'DATABASE_URL=sqlite:/site/site.db',
    'STATIC_DIR=/cms/dist',
    'UPLOADS_DIR=/site/uploads',
    'RUNTIME_CACHE_DIR=/site/runtime-cache',
    'INSTATIC_MANAGER_DIR=/site/manager',
    'INSTATIC_MANAGER_TOKEN=' + token,
    'INSTATIC_SECRET_KEY=' + secret,
    'INSTATIC_SOCKET=' + socket,
    'PUBLIC_ORIGIN=',
    'TMPDIR=/site',
    '',
  ].join('\n')
  return { text, token }
}

async function probe(socket: string, token: string, version: string) {
  const request = (path: string, bearer?: string) =>
    fetch('http://localhost' + path, {
      unix: socket,
      redirect: 'error',
      signal: AbortSignal.timeout(2000),
      headers: bearer ? { authorization: 'Bearer ' + bearer } : {},
    })
  const manager = '/_instatic/manager/v1/info'
  const deadline = Date.now() + 45000
  while (Date.now() < deadline) {
    try {
      const result = await request(manager, token)
      const info: unknown = await result.json()
      if (!result.ok || !Value.Check(Info, info) || info.version !== version) break
      const unauthorized = await request(manager)
      if (![401, 403, 404].includes(unauthorized.status)) break
      for (const path of ['/health', '/admin/']) {
        const response = await request(path)
        await response.body?.cancel()
        if (!response.ok) throw new Error('Unhealthy restored CMS')
      }
      return info.needsSetup
    } catch {
      // The private listener might not be bound while SQLite migrations run.
      await Bun.sleep(300)
    }
  }
  throw new Error('Isolated CMS health, Manager or version check failed')
}

async function launch(plan: Plan, token: string, version: string) {
  run('/usr/bin/systemd-run', plan.args)
  try {
    const identity = lstatSync(plan.runtime)
    if (
      !identity.isDirectory() ||
      identity.mode & 0o077 ||
      identity.uid < 61184 ||
      identity.uid > 65519 ||
      identity.uid !== identity.gid
    )
      throw new Error('Expected a private dynamic service identity')
    run('/usr/bin/chown', [
      '-R',
      '--no-dereference',
      identity.uid + ':' + identity.gid,
      join(plan.jail, 'site'),
    ])
    writeFileSync(join(plan.jail, 'ready'), '', { flag: 'wx', mode: 0o600 })
    return await probe(plan.socket, token, version)
  } finally {
    if (run('/usr/bin/systemctl', ['show', '--property=LoadState', '--value', plan.unit]) !== 'not-found')
      run('/usr/bin/systemctl', ['stop', plan.unit])
  }
}

/** Run under the administrator lock. Never read or start the live database. */
export async function rehearse(id: string, snapshotId: string, requestedVersion?: string) {
  const start = performance.now()
  paths(id)
  if (!Value.Check(SnapshotId, snapshotId)) throw new Error('Expected a full local snapshot ID')
  const version = trustedVersion(id, requestedVersion)
  const options = {
    id,
    repository: '/var/backups/instatic/' + id,
    passwordFile: '/etc/instatic/backup-keys/' + id,
  }
  const snapshot = listBackups(options).find((item) => item.id === snapshotId)
  if (!snapshot || snapshot.database !== 'sqlite')
    throw new Error('Expected a verified local SQLite snapshot')
  const parent = '/var/lib/instatic/restores/' + id
  managedDirectory(parent, 0o700)
  const staged = stageRestore(options, snapshotId, parent)
  try {
    const needsSetup = await isolatedBoot(id, version, staged.directory)
    return {
      id,
      snapshotId,
      sourceVersion: snapshot.version,
      version,
      healthy: true,
      needsSetup,
      durationMs: Math.round(performance.now() - start),
    }
  } finally {
    rmSync(staged.directory, { recursive: true, force: true })
  }
}

/** A rehearsal cut off by a power loss leaves its whole copy of a site behind. */
function discardInterrupted(parent: string) {
  for (const name of readdirSync(parent)) {
    if (!/^instatic\.check\.[a-f0-9]{24}$/.test(name)) continue
    const unit = name + '.service'
    if (run('/usr/bin/systemctl', ['show', '--property=LoadState', '--value', unit]) !== 'not-found')
      run('/usr/bin/systemctl', ['stop', unit])
    rmSync(join(parent, name), { recursive: true, force: true })
  }
}

/** Call only on a validated private staging tree, never live data. */
export async function isolatedBoot(id: string, version: string, directory: string) {
  const { configDir, dataDir } = paths(id)
  if (
    !/^restore-[a-zA-Z0-9]+$/.test(basename(directory)) ||
    dirname(directory) !== '/var/lib/instatic/restores/' + id
  )
    throw new Error('Expected private recovery staging')
  privatePath(directory, true)
  const data = join(directory, dataDir)
  const env = protectedText(join(directory, configDir, 'site.env'))
  if (!lstatSync(data).isDirectory()) throw new Error('Expected staged data')
  checkTree(data)
  trustedVersion(id, version)
  const systemd = /^systemd (\d+)/.exec(run('/usr/bin/systemctl', ['--version']))
  const plan = rehearsalPlan(randomBytes(12).toString('hex'), version, Number(systemd?.[1]))
  managedDirectory(dirname(plan.root))
  discardInterrupted(dirname(plan.root))
  if (exists(plan.runtime)) throw new Error('Unexpected rehearsal runtime')
  mkdirSync(plan.root, { mode: 0o700 })
  try {
    const { text, token } = rehearsalEnvironment(env, plan.socket)
    writeFileSync(plan.conf, text, { mode: 0o600, flag: 'wx' })
    mkdirSync(plan.jail)
    chmodSync(plan.jail, 0o755)
    symlinkSync('usr/lib', join(plan.jail, 'lib'))
    symlinkSync('usr/lib64', join(plan.jail, 'lib64'))
    renameSync(data, join(plan.jail, 'site'))
    const needsSetup = await launch(plan, token, version)
    checkTree(join(plan.jail, 'site'))
    renameSync(join(plan.jail, 'site'), data)
    return needsSetup
  } finally {
    rmSync(plan.root, { recursive: true, force: true })
  }
}
