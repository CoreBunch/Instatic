import { boundedInput } from './privateInput'
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Value } from '@sinclair/typebox/value'
import {
  authorize,
  checkDeviceIdentity,
  DeviceId,
  deviceTarget,
  Grant,
  pairingLifetime,
  publicKey,
} from './device'
import { createOnce, exclusive, managedDirectory, protectedText, run, syncDirectory } from './host'
import { probeSite, managerInfo } from './install'
import { hostIdentity, siteFingerprint } from './installationReceipt'
import { environmentValue, paths, requireIdle } from './service'
import { domainCommand } from './domainCommands'
import { handleBackup } from './backupCommands'
import { deviceInput, openTunnel, relay } from './tunnel'
import { check, Info } from './firstCopyProtocol'
import { editTarget } from './editTarget'
import { diagnostics } from './diagnostics'
import { hostCapacity } from './inspect'

const records = '/etc/instatic/devices'
const cli = '/usr/local/bin/instatic'
const present = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })

function locations(id: string) {
  if (!Value.Check(DeviceId, id)) throw new Error('Expected device ID')
  const user = 'isd-' + id
  const record = join(records, id)
  const home = '/var/lib/instatic/devices/' + id
  const shell = home + '/login'
  return {
    user,
    record,
    home,
    shell,
    grant: record + '/grant',
    active: record + '/active',
    revoked: record + '/revoked',
    keys: home + '/.ssh/authorized_keys',
    policy: '/etc/sudoers.d/instatic-' + id,
    rule: user + ' ALL=(root) NOPASSWD: NOSETENV: ' + cli + ' device ' + id + '\n',
    login:
      '#!/bin/sh\nset -eu\n[ "$#" = 2 ] && [ "$1" = -c ] && [ "$2" = instatic-device ] || exit 1\n' +
      '[ "${SSH_ORIGINAL_COMMAND:-}" = instatic-v1 ] || exit 1\ncd /\n' +
      'exec /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin /usr/bin/sudo -n -- ' +
      cli +
      ' device ' +
      id +
      '\n',
  }
}

function siteIdentity(site: string) {
  const { configDir } = paths(site)
  if (!present(configDir)) throw new Error('Site is not installed')
  managedDirectory(configDir, 0o700)
  protectedText(join(configDir, 'install-complete'))
  return siteFingerprint(protectedText(join(configDir, 'site.env')))
}

function readGrant(id: string) {
  const files = locations(id)
  if (!present(files.record)) throw new Error('Unknown device')
  managedDirectory(records, 0o700)
  managedDirectory(files.record, 0o700)
  const value: unknown = JSON.parse(protectedText(files.grant))
  if (!Value.Check(Grant, value) || value.device !== id) throw new Error('Invalid device record')
  return value
}

function describe(grant: Grant) {
  const files = locations(grant.device)
  const expires = grant.issued + pairingLifetime
  const state = present(files.revoked)
    ? 'revoked'
    : present(files.active)
    ? 'active'
    : Date.now() >= expires
    ? 'expired'
    : 'pending'
  return {
    ...deviceTarget(grant),
    ...(grant.tunnel && { tunnel: true }),
    ...(grant.domains && { domains: true }),
    ...(grant.edits && { edits: true }),
    ...(grant.monitor && { monitor: true }),
    user: files.user,
    fingerprint: publicKey(grant.key).fingerprint,
    state,
    expires,
  }
}

function authorizedKey(key: string) {
  return 'restrict,command="instatic-device" ' + key + '\n'
}

function accountUid(id: string) {
  const { user, home, shell } = locations(id)
  const account = run('/usr/bin/getent', ['passwd', user]).split(':')
  if (
    account[0] !== user ||
    !/^[1-9]\d*$/.test(account[2] ?? '') ||
    account[5] !== home ||
    account[6] !== shell ||
    run('/usr/bin/id', ['-Gn', user]) !== user
  )
    throw new Error('Unexpected device account')
  return Number(account[2])
}

function enroll(site: string, input: string, options: string[]) {
  requireIdle(site)
  const { key } = publicKey(input)
  const identity = siteIdentity(site)
  const id = createHash('sha256').update(key).digest('hex').slice(0, 24)
  const f = locations(id)
  managedDirectory('/usr/local/bin', 0o755, true)
  const stat = lstatSync(cli)
  if (!stat.isFile() || stat.uid !== 0 || stat.mode & 0o6022 || !(stat.mode & 0o100))
    throw new Error('Check installed CLI')
  if (!present('/etc/sudoers.d')) throw new Error('Install sudo before enrollment')
  managedDirectory('/etc/sudoers.d')
  if (present(f.home) || present(f.record) || present(f.policy))
    throw new Error('Use a fresh device key. Check existing grants with instatic pair list.')
  for (const name of ['passwd', 'group'])
    if (Bun.spawnSync(['/usr/bin/getent', name, f.user]).exitCode !== 2)
      throw new Error('Conflicting device account')
  run('/usr/sbin/visudo', ['-cf', '-'], Buffer.from(f.rule))
  managedDirectory(records, 0o700)
  managedDirectory(f.record, 0o700)
  managedDirectory(f.home + '/.ssh', 0o755, true)
  createOnce(f.shell, f.login, 0o755)
  run('/usr/sbin/useradd', [
    '--system',
    '--user-group',
    '--no-create-home',
    '--home-dir',
    f.home,
    '--shell',
    f.shell,
    f.user,
  ])
  const grant: Grant = {
    apiVersion: 1,
    device: id,
    host: hostIdentity(true),
    site,
    identity,
    key,
    uid: accountUid(id),
    issued: Date.now(),
    ...(options.includes('--tunnel') && { tunnel: true }),
    ...(options.includes('--domains') && { domains: true }),
    ...(options.includes('--edits') && { edits: true }),
    ...(options.includes('--monitor') && { monitor: true }),
  }
  if (!Value.Check(Grant, grant)) throw new Error('Invalid host identity')
  createOnce(f.grant, JSON.stringify(grant))
  createOnce(f.policy, f.rule, 0o440)
  run('/usr/sbin/visudo', ['-c'])
  // No usable login until both the binding and the fixed policy are in place.
  createOnce(f.keys, authorizedKey(key), 0o644)
  return describe(grant)
}

function revoke(id: string) {
  const grant = readGrant(id)
  const f = locations(id)
  createOnce(f.revoked, 'revoked')
  for (const [path, content, mode] of [
    [f.keys, authorizedKey(grant.key), 0o644],
    [f.policy, f.rule, 0o440],
  ] as const) {
    if (present(path)) {
      if (protectedText(path, mode) !== content)
        throw new Error('Revoked. Check changed device files manually.')
      unlinkSync(path)
    }
    if (present(dirname(path))) syncDirectory(dirname(path))
  }
  return describe(grant)
}

function grants() {
  if (!present(records)) return []
  managedDirectory(records, 0o700)
  return readdirSync(records)
    .filter((id) => Value.Check(DeviceId, id) && present(locations(id).grant))
    .map(readGrant)
}

export function revokeSiteDevices(site: string, keepIdentity?: string) {
  for (const grant of grants()) {
    if (grant.site === site && grant.identity !== keepIdentity) revoke(grant.device)
  }
}

export async function pairing(args: string[]) {
  const [, action, value] = args
  if (action === 'enroll' && value) {
    const options = args.slice(3)
    const allowed = ['--tunnel', '--domains', '--edits', '--monitor'].filter((option) =>
      options.includes(option)
    )
    if (options.length !== allowed.length || options.some((option, index) => option !== allowed[index]))
      throw new Error('Invalid device permissions')
    const raw = await boundedInput()
    return exclusive(async () => enroll(value, raw, options))
  }
  return exclusive(async () => {
    if (action === 'revoke' && value && args.length === 3) return revoke(value)
    if (action === 'list' && args.length === 2) return grants().map(describe)
    throw new Error('Expected pair enroll SITE, list or revoke DEVICE')
  })
}

function grantState(grant: Grant) {
  const f = locations(grant.device)
  if (present(join(paths(grant.site).configDir, 'removed.json'))) throw new Error('Denied')
  return {
    uid: accountUid(grant.device),
    host: hostIdentity(),
    identity: siteIdentity(grant.site),
    active: present(f.active),
    revoked: present(f.revoked),
    now: Date.now(),
  }
}

// Only root may retry revocation or finish the same removal after the grant
// stopped working. Still check every part of the original target.
export function checkRecordedDevice(target: ReturnType<typeof deviceTarget>) {
  checkDeviceIdentity(readGrant(target.device), target, {
    uid: accountUid(target.device),
    host: hostIdentity(),
    identity: siteIdentity(target.site),
  })
}

export function disconnect(target: ReturnType<typeof deviceTarget>) {
  checkRecordedDevice(target)
  revoke(target.device)
  return { id: target.site, device: target.device, revoked: true }
}

// The caller is already root. Bind a new admin connection to the same active
// pairing used for inspection, even if a site ID or host address was reused.
export function checkAdminTarget(target: ReturnType<typeof deviceTarget>) {
  const grant = readGrant(target.device)
  const { apiVersion, device, site, identity, host } = target
  authorize(grant, { apiVersion, device, site, identity, host, action: 'health' }, grantState(grant))
}

function privateSiteAvailable(site: string) {
  const env = protectedText(join(paths(site).configDir, 'site.env'))
  return !environmentValue(env, 'PUBLIC_ORIGIN') && present('/run/instatic-' + site + '/cms.sock.site')
}

export async function deviceCommand(args: string[]) {
  const id = args[1]
  if (!id || args.length !== 2) throw new Error('Denied')
  const f = locations(id)
  if (process.env.SUDO_USER !== f.user) throw new Error('Denied')
  // An idle client never holds the administrator lock.
  const { request, streaming } = await deviceInput()
  const result = await exclusive(async () => {
    const grant = readGrant(id)
    if (String(grant.uid) !== process.env.SUDO_UID) throw new Error('Denied')
    const action = authorize(grant, request, grantState(grant))
    if (streaming !== (action.action === 'tunnel')) throw new Error('Denied')
    switch (action.action) {
      case 'confirm':
        createOnce(f.active, 'active')
        return describe(grant)
      case 'health': {
        const info = check(Info, await managerInfo(grant.site))
        return {
          version: info.version, needsSetup: info.needsSetup,
          databaseBytes: info.database.sizeBytes, uploadsBytes: info.uploads.sizeBytes,
          capacity: hostCapacity(),
          privateSite: !!grant.tunnel && !info.needsSetup && privateSiteAvailable(grant.site),
        }
      }
      case 'backups':
        return handleBackup(['backup', 'list', grant.site])
      case 'tunnel':
        requireIdle(grant.site)
        if (!privateSiteAvailable(grant.site)) throw new Error('Private site unavailable')
        if ((await probeSite(grant.site)).needsSetup) throw new Error('Claim the site first')
        return openTunnel(grant.site)
      case 'edit-target':
        return editTarget(grant)
      case 'diagnostics':
        return diagnostics(grant.site)
      case 'domain-status':
        return domainCommand(['domain', 'status', grant.site])
      case 'domain-prepare':
        return domainCommand(['domain', 'prepare', grant.site, action.hostname])
      case 'domain-check':
      case 'domain-attach':
        return domainCommand(['domain', action.action === 'domain-check' ? 'check' : 'attach', grant.site], {
          hostname: action.hostname,
          value: action.value,
        })
    }
  })
  // The host lock must never cover the lifetime of a browser connection.
  if (streaming && result && 'socket' in result)
    return relay(result.socket, () => !present(f.revoked) && present(f.active))
  return result
}
