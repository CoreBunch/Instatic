import { environmentValue } from '../src/service'
import { test, expect } from 'bun:test'
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  chmodSync,
  symlinkSync,
  linkSync,
  lstatSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  checkInstallProgress,
  checkInstallService,
  installEnvironment,
  installSite,
  validateRelease,
} from '../src/install'
import { proxyAccess } from '../src/proxy'

test('refuse releases that would expose private setup over TCP', () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-'))
  const manifest = { name: 'instatic-server', platform: 'linux-arm64', version: '1.0.0' }
  try {
    mkdirSync(join(dir, 'dist'))
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
    const check = () => validateRelease(dir, '1.0.0', 'arm64', true)
    expect(check).toThrow('private socket')
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...manifest, unixSocket: true }))
    expect(check).toThrow()
    writeFileSync(join(dir, 'dist/index.html'), 'admin')
    writeFileSync(join(dir, 'instatic-server'), 'executable')
    expect(check).not.toThrow()
    const verify = () => validateRelease(dir, '1.0.0', 'arm64')
    expect(verify).not.toThrow()
    writeFileSync(join(dir, 'dist/index.html'), 'other')
    expect(verify).toThrow('content changed')
    writeFileSync(join(dir, 'dist/index.html'), 'admin')
    writeFileSync(join(dir, 'instatic-server'), 'executable!')
    expect(verify).toThrow('content changed')
    writeFileSync(join(dir, 'instatic-server'), 'executable')
    expect(verify).not.toThrow()
    expect(() => validateRelease(dir, '1.0.0', 'x64')).toThrow()
    expect(() => validateRelease(dir, '1.0.1', 'arm64')).toThrow()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
test('environment reader returns only the named field without evaluating shell expressions', () => {
  expect(environmentValue('OTHER_A=no\nA=test==\n', 'A')).toBe('test==')
  expect(() => environmentValue('OTHER_A=no', 'A')).toThrow('Missing')
})

test('new sites reject database connections that cannot be backed up before provisioning', () => {
  const remote = 'postgres://cms:example@db.example.org/site'
  expect(environmentValue(installEnvironment('garden', remote), 'DATABASE_URL')).toBe(
    remote + '?sslmode=verify-full'
  )
  for (const url of [
    'postgres://cms:example@db.example.org/site?sslmode=disable',
    'postgres://cms:example@db.example.org/site?service=bad',
    'postgres://cms@db.example.org/site',
  ])
    expect(() => installEnvironment('garden', url)).toThrow(/^Unsupported PostgreSQL connection/)
})

test('only consecutive installation steps are resumable after an interruption', () => {
  for (let mask = 0; mask < 128; mask++) {
    const state = {
      configured: !!(mask & 1),
      account: !!(mask & 2),
      linked: !!(mask & 4),
      unit: !!(mask & 8),
      stateDirectory: !!(mask & 16),
      initialized: !!(mask & 32),
      completed: !!(mask & 64),
    }
    const check = () => checkInstallProgress(state)
    if ([0, 1, 3, 7, 15, 31, 63, 127].includes(mask)) expect(check).not.toThrow()
    else expect(check).toThrow('Unexpected existing site')
  }
})

test('install checks both the exact per-site proxy rule and effective systemd overrides', async () => {
  const file = '/etc/systemd/system/instatic-garden.service'
  const name = 'instatic-proxy.conf'
  const path = file + '.d/' + name
  const rule = proxyAccess('garden')
  const check = (
    phase: 'partial' | 'installed' | 'reloaded',
    published: boolean,
    options: {
      entries?: string[]
      contents?: string
      fields?: Record<string, string>
    } = {}
  ) => {
    const fields: Record<string, string> = {
      LoadState: 'loaded',
      FragmentPath: file,
      NeedDaemonReload: 'no',
      DropInPaths: published ? path : '',
      ...options.fields,
    }
    return checkInstallService(
      'garden',
      phase,
      published,
      options.entries ?? (published ? [name] : []),
      (requested) => {
        expect(requested).toBe(path)
        return options.contents ?? rule
      },
      (key) => fields[key] ?? ''
    )
  }
  for (const phase of ['installed', 'reloaded'] as const) {
    await check(phase, false)
    await check(phase, true)
    for (const entries of [[], ['foreign.conf'], [name, 'foreign.conf']])
      await expect(check(phase, true, { entries })).rejects.toThrow('overrides')
    for (const contents of [proxyAccess('sibling'), rule + 'RestartSec=8s\n'])
      await expect(check(phase, true, { contents })).rejects.toThrow('overrides')
    await expect(check(phase, false, { entries: [name] })).rejects.toThrow('overrides')
    const invalid: Record<string, string>[] = [
      { DropInPaths: '' },
      { DropInPaths: path + ' /run/extra.conf' },
      { NeedDaemonReload: 'yes' },
      { FragmentPath: '/run/another.service' },
      { LoadState: 'not-found' },
    ]
    for (const fields of invalid) await expect(check(phase, true, { fields })).rejects.toThrow('overrides')
    await expect(check(phase, false, { fields: { DropInPaths: path } })).rejects.toThrow('overrides')
    await expect(check(phase, false, { fields: { LoadState: 'not-found' } })).rejects.toThrow('overrides')
  }
  await check('partial', false)
  await check('partial', false, { fields: { LoadState: 'not-found', FragmentPath: '' } })
  await expect(
    check('partial', false, { fields: { LoadState: 'not-found', FragmentPath: '', DropInPaths: path } })
  ).rejects.toThrow('overrides')
  await expect(check('partial', true)).rejects.toThrow('overrides')
  await expect(
    check('partial', false, { entries: ['foreign.conf'], fields: { LoadState: 'not-found' } })
  ).rejects.toThrow('overrides')
  await expect(check('partial', false, { fields: { DropInPaths: '/run/extra.conf' } })).rejects.toThrow(
    'overrides'
  )
})

test('retries preserve secrets, the database and an attached public origin', () => {
  for (const url of [undefined, 'postgres://cms:example@db.example.org/site']) {
    const env = installEnvironment('garden', url)
    expect(installEnvironment('garden', url, env)).toBe(env)
    const withoutTunnel = env.replace('INSTATIC_SITE_TUNNEL=1\n', '')
    expect(installEnvironment('garden', url, withoutTunnel)).toBe(withoutTunnel)
    expect(() => installEnvironment('garden', url, env.replace('SITE_TUNNEL=1', 'SITE_TUNNEL=2'))).toThrow()
    const published = env.replace('PUBLIC_ORIGIN=', 'PUBLIC_ORIGIN=https://garden.example.org')
    expect(installEnvironment('garden', url, published)).toBe(published)
    for (const changed of [
      published + 'PORT=3000\n',
      published + 'PUBLIC_ORIGIN=https://other.example.org\n',
      published.replace('https://', 'http://'),
      published.replace('/run/instatic-garden/', '/run/instatic-other/'),
      published.replace('INSTATIC_SECRET_KEY=', 'OLD_SECRET='),
    ]) {
      expect(() => installEnvironment('garden', url, changed)).toThrow()
    }
    expect(() => installEnvironment('garden', 'postgres://a:secret@db.example.org/other', published)).toThrow(
      /^Existing site configuration or database differs$/
    )
    expect(() => installEnvironment('different', url, published)).toThrow()
  }
})

test('rejects invalid user input before host changes and redacts a misplaced URL', async () => {
  const misplaced = 'postgres://cms:secret@example.invalid/garden'
  await expect(installSite('../other', '1.0.0', '.')).rejects.toThrow('Invalid site ID')
  await expect(installSite('garden', '../other', '.')).rejects.toThrow('explicit release')
  await expect(installSite('garden', '1.0.0', '.', misplaced)).rejects.toThrow(
    /^Supply the PostgreSQL URL in a private root-owned file$/
  )
})

test('preflight refuses linked directories, hard links and unsafe asset permissions', () => {
  const parent = mkdtempSync(join(tmpdir(), 'release-tree-'))
  const root = join(parent, 'release')
  const dist = join(root, 'dist')
  const external = join(parent, 'outside')
  const check = () => validateRelease(root, '1.0.0', 'arm64', true)
  try {
    mkdirSync(root)
    mkdirSync(external)
    writeFileSync(join(external, 'index.html'), 'outside', { mode: 0o600 })
    writeFileSync(
      join(root, 'manifest.json'),
      JSON.stringify({
        name: 'instatic-server',
        platform: 'linux-arm64',
        version: '1.0.0',
        unixSocket: true,
      })
    )
    writeFileSync(join(root, 'instatic-server'), 'server')
    symlinkSync(external, dist)
    expect(check).toThrow('Links')
    rmSync(dist)
    mkdirSync(dist, { mode: 0o700 })
    const index = join(dist, 'index.html')
    linkSync(join(external, 'index.html'), index)
    expect(check).toThrow('Links')
    expect(lstatSync(index).mode & 0o777).toBe(0o600)
    rmSync(index)
    writeFileSync(index, 'admin')
    chmodSync(index, 0o666)
    expect(check).toThrow('Unsafe release')
    chmodSync(index, 0o600)
    expect(check).not.toThrow()
    expect(lstatSync(dist).mode & 0o777).toBe(0o755)
    expect(lstatSync(index).mode & 0o777).toBe(0o644)
  } finally {
    rmSync(parent, { recursive: true, force: true })
  }
})
