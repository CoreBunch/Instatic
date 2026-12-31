import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { StaticDeployDraftSchema, type StaticDeploySettings, type StaticDeployConfig } from '@core/staticDeploy'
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
    automatic: false, pollSeconds: 3, settleSeconds: 6, publicOrigin: origin,
    provideRobots: true, robotsRules: 'User-agent: *\nAllow: /',
    provideSitemap: true, provideFavicon: true,
    remoteEnabled: false, protocol: 'ftps', host: '', port: 0, username: '',
    password: '', remoteRoot: '', passive: true, knownHosts: '', sshKey: '',
    allowInsecureFtp: false, deleteManaged: false,
  }
}

export function maskSettings(settings: StaticDeploySettings): StaticDeployConfig['settings'] {
  return {
    ...settings,
    password: settings.password ? '***' : '',
    sshKey: settings.sshKey ? '***' : '',
  }
}

export function validateTarget(settings: StaticDeploySettings) {
  const { host, username, protocol, password, remoteRoot: root } = settings
  if (!/^[a-z0-9][a-z0-9.-]*$/i.test(host) || !username.trim() || /[\r\n\0]/.test(username + password)) {
    throw new DeployRequestError('Enter a hostname without a scheme and a valid username and password.')
  }
  try {
    safeRelativePath(root.slice(1))
  } catch (_error) {
    // Use a field-specific message instead of the file export error.
    throw new DeployRequestError('Enter a dedicated absolute remote directory, e.g. /html.')
  }
  if (!root.startsWith('/')) throw new DeployRequestError('The remote directory must be absolute.')
  if (protocol !== 'sftp' && settings.sshKey) {
    throw new DeployRequestError('Clear the SSH private key before using FTP or FTPS.')
  }
  if (protocol === 'ftp' && !settings.allowInsecureFtp) {
    throw new DeployRequestError('Plain FTP requires explicit consent to send credentials unencrypted.')
  }
  if (protocol === 'sftp' && !settings.knownHosts.trim()) {
    throw new DeployRequestError('Enter a verified known_hosts entry for SFTP.')
  }
  if (!password && !(protocol === 'sftp' && settings.sshKey.trim())) {
    throw new DeployRequestError('Enter a transfer password or SSH private key.')
  }
}

function validateSettings(settings: StaticDeploySettings) {
  const origin = settings.publicOrigin
  if (!/^https?:\/\/[^\s/?#@\\]+\/?$/i.test(origin) || !URL.canParse(origin) || new URL(origin).port === '0') {
    throw new DeployRequestError('Enter an HTTP or HTTPS public origin without a path.')
  }
  if (settings.remoteEnabled) validateTarget(settings)
}

const destination = ['protocol', 'host', 'port', 'username', 'remoteRoot', 'knownHosts'] as const

export function resolveDraft(
  draft: StaticDeploySettings,
  current: StaticDeploySettings,
  testing: boolean,
): StaticDeploySettings {
  // The password field is also an SSH key passphrase. Reusing the mask
  // after removing the key would send that passphrase as a login password.
  if (draft.password === '***' && draft.sshKey !== '***' && (current.sshKey || draft.sshKey)) {
    throw new DeployRequestError('Re-enter or clear the password when changing the SSH private key.')
  }
  if (draft.knownHosts.includes('PRIVATE KEY-----')) {
    throw new DeployRequestError('Enter only public server keys in the known_hosts field.')
  }
  const next = { ...draft }
  for (const key of ['password', 'sshKey'] as const) {
    if (next[key] !== '***') continue
    if (!current[key] || destination.some((field) => current[field] !== next[field])) {
      throw new DeployRequestError('Re-enter or clear saved credentials after changing the destination.')
    }
    next[key] = current[key]
  }
  if (testing) validateTarget(next)
  else {
    validateSettings(next)
    next.publicOrigin = new URL(next.publicOrigin).origin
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
const StoredSchema = Type.Union([
  Type.Object({ iv: Type.String(), ciphertext: Type.String() }, { additionalProperties: false }),
  StaticDeployDraftSchema,
])

export async function saveSettings(dir: string, settings: StaticDeploySettings) {
  const revision = crypto.randomUUID()
  const draft = { revision, settings }
  if (settings.password || settings.sshKey) {
    const { iv, ciphertext } = await encryptSecret(await loadMasterKey(), JSON.stringify(draft))
    await writePrivateJson(dir, 'settings.json', {
      iv: Buffer.from(iv).toString('base64'), ciphertext: Buffer.from(ciphertext).toString('base64'),
    })
  } else {
    await writePrivateJson(dir, 'settings.json', draft)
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
  const data = stored.value
  if ('ciphertext' in data) {
    const json = await decryptSecret(await loadMasterKey(), {
      ciphertext: Buffer.from(data.ciphertext, 'base64'), iv: Buffer.from(data.iv, 'base64'),
    })
    const parsed = safeParseJson(json, StaticDeployDraftSchema)
    if (!parsed.ok) throw new Error('Invalid encrypted deployment configuration')
    validateSettings(parsed.value.settings)
    return parsed.value
  }
  if (data.settings.password || data.settings.sshKey) throw new Error('Unexpected plaintext credentials')
  validateSettings(data.settings)
  return data
}
