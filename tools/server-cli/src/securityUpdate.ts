import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { domainName } from './domains'
import { managedDirectory, protectedText } from './host'
import { checkSpace } from './storage'
import { boundedBytes } from './privateInput'
import { releaseName, verifyReleaseSignature } from './release'
import { checkUpdate, rejectedUpdate, StableVersion, update, type UpdateDatabase } from './update'

const Advisory = Type.Object(
  {
    kind: Type.Literal('instatic-security-v1'),
    issuedAt: Type.Integer({ minimum: 1 }),
    expiresAt: Type.Integer({ minimum: 1 }),
    affected: Type.Array(StableVersion, { maxItems: 256, uniqueItems: true }),
    version: StableVersion,
    checksumsSha256: Type.String({ pattern: '^[a-f0-9]{64}$' }),
  },
  { additionalProperties: false }
)

export function releaseOrigin(input: string) {
  const url = URL.parse(input)
  if (!url || url.protocol !== 'https:' || url.origin !== input || domainName(url.hostname) !== url.hostname)
    throw new Error('Expected only the HTTPS origin of a trusted release mirror')
  return url.origin
}

export function securityLine(version: string) {
  if (!Value.Check(StableVersion, version)) throw new Error('Security updates require a stable release')
  return version.slice(0, version.lastIndexOf('.'))
}

export function advisory(
  data: Buffer,
  signature: Buffer,
  publicKey: string,
  current: string,
  now = Date.now()
) {
  verifyReleaseSignature(data, signature, publicKey)
  const entry: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data))
  if (
    !Value.Check(Advisory, entry) ||
    entry.issuedAt > now ||
    entry.expiresAt <= now ||
    entry.expiresAt - entry.issuedAt > 7 * 86400000 ||
    securityLine(current) !== securityLine(entry.version)
  )
    throw new Error('Invalid, expired or incompatible security advisory')
  for (const from of entry.affected) {
    if (securityLine(from) !== securityLine(current)) throw new Error('Mismatched security update line')
    checkUpdate({ id: 'security', from, to: entry.version, phase: 'prepare' }, 'security')
  }
  return entry.affected.includes(current) ? entry : null
}

async function download(url: string, limit: number) {
  const response = await fetch(url, {
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.timeout(60000),
    headers: { 'accept-encoding': 'identity' },
  })
  if (response.status !== 200 || !response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw new Error('Release mirror failed to return a required file')
  }
  return boundedBytes(response.body, limit)
}

export async function applySecurityUpdate(
  id: string,
  current: string,
  origin: string,
  database?: UpdateDatabase
) {
  const base = releaseOrigin(origin) + '/'
  const name = 'instatic-security-' + securityLine(current) + '.json'
  const key = protectedText('/etc/instatic/release.pub', 0o644)
  const data = await download(base + name, 65536)
  const signature = await download(base + name + '.sig', 64)
  const entry = advisory(data, signature, key, current)
  if (!entry) return { id, version: current, updated: false }
  const version = entry.version
  if (rejectedUpdate(id) === version)
    throw new Error(
      'Version ' + version + ' did not start on this site. Run instatic update yourself, or wait for the next release.'
    )
  const list = 'instatic-server-' + version + '-checksums.txt'
  const arch = releaseName(version, process.arch) + '.tar.gz'
  const sum = await download(base + list, 65536)
  if (createHash('sha256').update(sum).digest('hex') !== entry.checksumsSha256)
    throw new Error('Release does not match signed security advisory')
  const sig = await download(base + list + '.sig', 64)
  verifyReleaseSignature(sum, sig, key)
  const parent = '/var/lib/instatic/updates'
  managedDirectory(parent, 0o700)
  const dir = mkdtempSync(join(parent, 'security-'))
  try {
    const save = (file: string, bytes: Buffer) =>
      writeFileSync(join(dir, file), bytes, { flag: 'wx', mode: 0o600 })
    save(list, sum)
    save(list + '.sig', sig)
    const archive = await download(base + arch, 512 * 1024 * 1024)
    checkSpace(dir, archive.length)
    save(arch, archive)
    if (Date.now() >= entry.expiresAt) throw new Error('Security advisory expired during download')
    const result = await update(id, version, dir, database)
    return { ...result, updated: true }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
