import { expect, test } from 'bun:test'
import { rehearsalEnvironment, rehearsalPlan, rehearse } from '../src/rehearse'
import { siteEnvironment } from '../src/service'

const nonce = 'a'.repeat(24)
const version = '1.0.0'
const config = {
  id: 'alpha',
  managerToken: 'b'.repeat(43),
  secretKey: Buffer.alloc(32, 255).toString('base64'),
  publicOrigin: 'https://garden.example.org',
}

test('rehearsal rejects invalid identity, selectors and release paths before touching a host', async () => {
  const snapshot = '4'.repeat(64)
  await expect(rehearse('../foreign', snapshot)).rejects.toThrow('site ID')
  for (const invalid of ['latest', 'A'.repeat(64), snapshot.slice(1), snapshot + '\n', '../' + snapshot])
    await expect(rehearse('alpha', invalid)).rejects.toThrow('full local snapshot')
  for (const invalid of ['../other', 'latest', '1.0.0\nExecStart=x', '/tmp/file']) {
    await expect(rehearse('alpha', snapshot, invalid)).rejects.toThrow('explicit release')
    expect(() => rehearsalPlan(nonce, invalid, 257)).toThrow('explicit release')
  }
  expect(() => rehearsalPlan('../other', version, 257)).toThrow('rehearsal ID')
})

test('only the CMS key is preserved and every rehearsal gets a new Manager credential', () => {
  const plan = rehearsalPlan(nonce, version, 257)
  const input = siteEnvironment(config) + 'HOST=0.0.0.0\nCUSTOM=secret\n'
  const first = rehearsalEnvironment(input, plan.socket)
  const second = rehearsalEnvironment(input, plan.socket)
  expect(first.token).not.toEqual(second.token)
  expect(first.text).toContain('INSTATIC_SECRET_KEY=' + config.secretKey)
  expect(first.text).toContain('INSTATIC_MANAGER_TOKEN=' + first.token)
  expect(first.text).toContain('DATABASE_URL=sqlite:/site/site.db')
  expect(first.text).toContain('UPLOADS_DIR=/site/uploads')
  expect(first.text).toContain('INSTATIC_SOCKET=' + plan.socket)
  expect(first.text).toContain('PUBLIC_ORIGIN=\n')
  for (const unsafe of [
    config.managerToken,
    config.publicOrigin,
    'HOST=',
    'CUSTOM=',
    '/var/lib/instatic/sites/',
    'PORT=',
  ])
    expect(first.text).not.toContain(unsafe)
  expect(() => rehearsalEnvironment(input, '/run/instatic-alpha/cms.sock')).toThrow()
  expect(() => rehearsalEnvironment('INSTATIC_SECRET_KEY=bad', plan.socket)).toThrow()
})

test('only the disposable namespace and private socket are writable during rehearsal', () => {
  const plan = rehearsalPlan(nonce, version, 257)
  expect(plan.args).toContain('--property=BindLogSockets=no')
  expect(rehearsalPlan(nonce, version, 255).args).not.toContain('--property=BindLogSockets=no')
  expect(() => rehearsalPlan(nonce, version, NaN)).toThrow('Unsupported systemd')
  const name = 'instatic.check.' + nonce
  expect(plan.unit).toBe(name + '.service')
  expect(plan.socket).toBe('/run/' + name + '/cms.sock')
  const args = plan.args.join('\n')
  for (const expected of [
    'DynamicUser=yes',
    'RootDirectory=' + plan.jail,
    'ReadWritePaths=+/site',
    'PrivateNetwork=yes',
    'PrivateIPC=yes',
    'PrivateDevices=yes',
    'ProtectSystem=strict',
    'ProtectHome=yes',
    'RestrictNamespaces=yes',
    'RestrictAddressFamilies=AF_UNIX',
    'SystemCallFilter=~connect',
    'NoNewPrivileges=yes',
    'RuntimeDirectoryMode=0700',
    'UMask=0077',
    'StandardOutput=null',
    'StandardError=null',
    'RuntimeMaxSec=120s',
    'EnvironmentFile=' + plan.conf,
  ])
    expect(plan.args).toContain('--property=' + expected)
  expect(args).toContain('/opt/instatic/releases/1.0.0:/cms')
  expect(args).toContain('test ! -S /run/systemd/journal/socket')
  expect(args).toContain('DATABASE_URL=sqlite:/offline-only.db INSTATIC_SOCKET=/offline-only.sock /cms/instatic-server --prepare-sqlite-copy')
  expect(args).toContain('test "$result" = instatic-sqlite-ready-v1; exec /cms/instatic-server')
  for (const forbidden of [
    '/etc/instatic',
    '/var/lib/instatic/sites',
    '/opt/instatic/sites',
    config.managerToken,
    config.secretKey,
  ])
    expect(args).not.toContain(forbidden)
  expect(rehearsalPlan('b'.repeat(24), version, 257).socket).not.toEqual(plan.socket)
})
