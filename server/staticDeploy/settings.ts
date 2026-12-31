import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { StaticDeploySettingsSchema, type StaticDeploySettings, type StaticDeployConfig } from '@core/staticDeploy'
import { safeParseJson } from '@core/utils/jsonValidate'
import { Type } from '@core/utils/typeboxHelpers'
import { decryptSecret, encryptSecret } from '../secrets/encryption'
import { loadMasterKey } from '../secrets/masterKey'
import { safeRelativePath } from './paths'

export class DeployRequestError extends Error {
  readonly status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

export function defaultSettings(origin = 'http://localhost:3001'): StaticDeploySettings {
  return {
    automatic: false, poll_seconds: 3, settle_seconds: 6, public_origin: origin,
    provide_robots: true, robots_rules: 'User-agent: *\nAllow: /',
    provide_sitemap: true, provide_favicon: true,
    remote_enabled: false, protocol: 'ftps', host: '', port: 0, username: '',
    password: '', remote_root: '', passive: true, known_hosts: '', ssh_key: '',
    allow_insecure_ftp: false, delete_managed: false,
  }
}

export function maskSettings(settings: StaticDeploySettings): StaticDeployConfig['settings'] {
  return {
    ...settings,
    password: settings.password ? '***' : '',
    ssh_key: settings.ssh_key ? '***' : '',
  }
}

function validateTarget(settings: StaticDeploySettings) {
  const { host, username, protocol, password, remote_root: root } = settings
  if (!/^[a-z0-9][a-z0-9.-]*$/i.test(host) || !username.trim() || /[\r\n\0]/.test(username + password)) {
    throw new DeployRequestError('Enter a hostname without a scheme and a valid username and password.')
  }
  try {
    safeRelativePath(root.slice(1))
  } catch {
    throw new DeployRequestError('Enter a dedicated absolute remote directory, e.g. /html.')
  }
  if (!root.startsWith('/')) throw new DeployRequestError('The remote directory must be absolute.')
  if (protocol === 'ftp' && !settings.allow_insecure_ftp) {
    throw new DeployRequestError('Plain FTP requires explicit consent to send credentials unencrypted.')
  }
  if (protocol === 'sftp' && !settings.known_hosts.trim()) {
    throw new DeployRequestError('Enter a verified known_hosts entry for SFTP.')
  }
  if (!password && !(protocol === 'sftp' && settings.ssh_key.trim())) {
    throw new DeployRequestError('Enter a transfer password or SSH private key.')
  }
}

function validateSettings(settings: StaticDeploySettings) {
  const origin = settings.public_origin
  if (!/^https?:\/\/[^\s/?#@\\]+\/?$/i.test(origin) || !URL.canParse(origin) || new URL(origin).port === '0') {
    throw new DeployRequestError('Enter an HTTP or HTTPS public origin without a path.')
  }
  if (settings.remote_enabled) validateTarget(settings)
}

const destination = ['protocol', 'host', 'port', 'username', 'remote_root', 'known_hosts'] as const

export function resolveDraft(
  draft: StaticDeploySettings,
  current: StaticDeploySettings,
  testing: boolean,
): StaticDeploySettings {
  const next = { ...draft }
  for (const key of ['password', 'ssh_key'] as const) {
    if (next[key] !== '***') continue
    if (!current[key] || destination.some((field) => current[field] !== next[field])) {
      throw new DeployRequestError('Re-enter or clear saved credentials after changing the destination.')
    }
    next[key] = current[key]
  }
  if (testing) validateTarget(next)
  else {
    validateSettings(next)
    next.public_origin = new URL(next.public_origin).origin
  }
  return next
}

export async function writePrivateJson(dir: string, name: string, data: unknown) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const temp = join(dir, crypto.randomUUID() + '.tmp')
  try {
    await writeFile(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 })
    await rename(temp, join(dir, name))
  } finally {
    await rm(temp, { force: true })
  }
}

// Keep credentials bound to their destination by sealing the complete
// configuration. Local-only exports can run without a production master key.
const StoredSchema = Type.Object({
  revision: Type.String(),
  data: Type.Union([
    Type.Object({ iv: Type.String(), ciphertext: Type.String() }, { additionalProperties: false }),
    StaticDeploySettingsSchema,
  ]),
}, { additionalProperties: false })

export async function saveSettings(dir: string, settings: StaticDeploySettings) {
  const revision = crypto.randomUUID()
  if (settings.password || settings.ssh_key) {
    const { iv, ciphertext } = await encryptSecret(await loadMasterKey(), JSON.stringify(settings))
    await writePrivateJson(dir, 'settings.json', {
      revision,
      data: { iv: Buffer.from(iv).toString('base64'), ciphertext: Buffer.from(ciphertext).toString('base64') },
    })
  } else {
    await writePrivateJson(dir, 'settings.json', { revision, data: settings })
  }
  return revision
}

export async function loadSettings(dir: string, origin: string) {
  let raw: string
  try {
    raw = await readFile(join(dir, 'settings.json'), 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { revision: 'initial', settings: defaultSettings(origin) }
    }
    throw error
  }
  const stored = safeParseJson(raw, StoredSchema)
  if (!stored.ok) throw new Error('Invalid static deployment configuration')
  const { revision, data } = stored.value
  let settings: StaticDeploySettings
  if ('ciphertext' in data) {
    const json = await decryptSecret(await loadMasterKey(), {
      ciphertext: Buffer.from(data.ciphertext, 'base64'), iv: Buffer.from(data.iv, 'base64'),
    })
    const parsed = safeParseJson(json, StaticDeploySettingsSchema)
    if (!parsed.ok) throw new Error('Invalid encrypted deployment configuration')
    settings = parsed.value
  } else {
    if (data.password || data.ssh_key) throw new Error('Unexpected plaintext credentials')
    settings = data
  }
  validateSettings(settings)
  return { revision, settings }
}
