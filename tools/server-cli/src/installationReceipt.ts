import { createHash, randomBytes } from 'node:crypto'
import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { createOnce, managedDirectory, protectedText } from './host'
import { paths, environmentValue, requireIdle } from './service'
import { SiteId } from './contract'
import { releaseName } from './release'

const hostFile = '/etc/instatic/host-id'
const Operation = Type.String({ pattern: '^[a-f0-9]{32}$' })
const Identity = Type.String({ pattern: '^[a-f0-9]{64}$' })
export const Receipt = Type.Object(
  {
    site: SiteId,
    version: Type.String({ maxLength: 64 }),
    operation: Operation,
    identity: Identity,
    host: Identity,
  },
  { additionalProperties: false }
)
const exists = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })

export class InstallationConflict extends Error {
  constructor() {
    super(
      'Installation does not match the approved host, site or operation. Check the existing site before continuing.'
    )
  }
}

export function operationId(value: string) {
  if (!Value.Check(Operation, value)) throw new Error('Expected a 32-character installation ID')
  return value
}
export function projectFingerprint(key: string) {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(key) || Buffer.from(key, 'base64').toString('base64') !== key)
    throw new Error('Expected the original project encryption key on private input')
  return createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex')
}

export function assertCopyIntent(site: string, operation: string) {
  requireIdle(site)
  const result = installStatus(site, operation)
  const { configDir } = paths(site)
  const key = environmentValue(protectedText(join(configDir, 'site.env')), 'INSTATIC_SECRET_KEY')
  if (!result.completed || protectedText(join(configDir, 'bootstrap-project')) !== projectFingerprint(key))
    throw new InstallationConflict()
  return result
}
export function hostIdentity(create = false) {
  if (create && !exists(hostFile)) createOnce(hostFile, randomBytes(32).toString('hex'))
  const host = protectedText(hostFile)
  if (!/^[a-f0-9]{64}$/.test(host)) throw new Error('Invalid host identity')
  return host
}

// The Manager token is unique to this installation. Issuing a replacement
// must invalidate both the original receipt and any associated device grants.
export function siteFingerprint(env: string) {
  const token = environmentValue(env, 'INSTATIC_MANAGER_TOKEN')
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('Invalid site identity')
  return createHash('sha256').update(token).digest('hex')
}

export function receipt(site: string, version: string, operation: string, env: string, host: string) {
  paths(site)
  releaseName(version, process.arch)
  return { site, version, operation: operationId(operation), identity: siteFingerprint(env), host }
}

export function installStatus(site: string, operation: string) {
  const { configDir } = paths(site)
  operationId(operation)
  if (!exists(configDir)) throw new InstallationConflict()
  managedDirectory(configDir, 0o700)
  const record = join(configDir, 'bootstrap.json')
  if (!exists(record)) throw new InstallationConflict()
  const version = protectedText(join(configDir, 'install-version'))
  releaseName(version, process.arch)
  const env = protectedText(join(configDir, 'site.env'))
  // The installation receipt is historical. Subsequent in-place upgrades
  // change the active release pin, never the originally approved operation.
  const raw = protectedText(record)
  const original: unknown = JSON.parse(raw)
  if (!Value.Check(Receipt, original)) throw new InstallationConflict()
  const expected = receipt(site, original.version, operation, env, hostIdentity())
  if (raw !== JSON.stringify(expected)) throw new InstallationConflict()
  const done = join(configDir, 'bootstrap-complete')
  const completed = exists(done)
  if (!completed && version !== expected.version) throw new InstallationConflict()
  if (
    completed &&
    (protectedText(done) !== operation || protectedText(join(configDir, 'install-complete')) !== version)
  )
    throw new InstallationConflict()
  return { ...expected, completed }
}

export function checkOperation(
  site: string,
  operation: string | undefined,
  configured: boolean,
  projectKey?: string
) {
  const { configDir } = paths(site)
  if (operation === undefined) {
    if (projectKey !== undefined) throw new InstallationConflict()
    if (configured && exists(join(configDir, 'bootstrap.json'))) throw new InstallationConflict()
    return
  }
  operationId(operation)
  const fingerprint = projectKey === undefined ? undefined : projectFingerprint(projectKey)
  if (configured) {
    installStatus(site, operation)
    const marker = join(configDir, 'bootstrap-project')
    if ((exists(marker) ? protectedText(marker) : undefined) !== fingerprint) throw new InstallationConflict()
    if (
      projectKey !== undefined &&
      environmentValue(protectedText(join(configDir, 'site.env')), 'INSTATIC_SECRET_KEY') !== projectKey
    )
      throw new InstallationConflict()
    return
  }
  // Serialize under the host lock. A retry may never reserve a sibling ID.
  for (const other of readdirSync('/etc/instatic/sites')) {
    const file = join(paths(other).configDir, 'bootstrap.json')
    if (!exists(file)) continue
    const saved: unknown = JSON.parse(protectedText(file))
    if (!Value.Check(Receipt, saved) || saved.site !== other || saved.operation === operation)
      throw new InstallationConflict()
  }
}
