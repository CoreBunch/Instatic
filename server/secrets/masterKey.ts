/**
 * Master encryption key bootstrap for reversible server secrets.
 *
 * The master key is a 32-byte (256-bit) AES key used by `encryption.ts` to
 * encrypt secrets that must be recovered later, such as AI provider API keys
 * and MFA TOTP seeds. It is loaded once at boot and cached for the lifetime of
 * the process.
 *
 * Source priority:
 *
 *   1. `INSTATIC_SECRET_KEY` environment variable (base64).
 *      Production deployments MUST set this. If unset in production
 *      (`NODE_ENV=production`), boot fails loudly with instructions.
 *
 *   2. `.tmp/secret.key` file in the working directory.
 *      Dev / non-production fallback. Auto-created on first boot so a fresh
 *      `bun run dev` works without manual setup. The file is intentionally
 *      under `.tmp/` (already git-ignored).
 *
 * Key rotation: replace the env var or `.tmp/secret.key` file and restart.
 * Existing encrypted rows whose key fingerprint no longer matches will require
 * re-entry or re-enrollment.
 */

import { createHmac } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const REQUIRED_KEY_BYTES = 32
const DEV_KEY_PATH = '.tmp/secret.key'
const ENV_VAR_NAME = 'INSTATIC_SECRET_KEY'

let cachedKey: CryptoKey | null = null
let cachedFingerprint: string | null = null

export class MasterKeyConfigurationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'MasterKeyConfigurationError'
  }
}

export async function loadMasterKey(): Promise<CryptoKey> {
  if (cachedKey) return cachedKey
  const rawBytes = readMasterKeyBytes()
  const key = await crypto.subtle.importKey(
    'raw',
    rawBytes as BufferSource,
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt'],
  )
  // Both at once: a caller that finds the key must find its fingerprint too.
  const fingerprint = await computeMasterKeyFingerprint(rawBytes)
  cachedKey = key
  cachedFingerprint = fingerprint
  return key
}

export async function getMasterKeyFingerprint(): Promise<string> {
  if (!cachedFingerprint) {
    await loadMasterKey()
  }
  if (!cachedFingerprint) {
    throw new Error('[secrets/masterKey] Fingerprint unavailable after loadMasterKey().')
  }
  return cachedFingerprint
}

const derivedKeys = new Map<string, Buffer>()

/**
 * A key of its own for one purpose, derived from the master key, for
 * signing things that leave the server (a link in an email). Knowing one
 * derived key says nothing about the master key or another purpose's.
 */
export function deriveSigningKey(purpose: string): Buffer {
  const known = derivedKeys.get(purpose)
  if (known) return known
  const key = createHmac('sha256', readMasterKeyBytes()).update(`instatic:${purpose}`).digest()
  derivedKeys.set(purpose, key)
  return key
}

export function __resetMasterKeyCacheForTesting(): void {
  cachedKey = null
  cachedFingerprint = null
  derivedKeys.clear()
}

function readMasterKeyBytes(): Uint8Array {
  const envValue = process.env[ENV_VAR_NAME]
  if (envValue && envValue.trim()) {
    return parseAndValidateBase64(envValue.trim(), `env var ${ENV_VAR_NAME}`)
  }

  if (process.env.NODE_ENV === 'production') {
    throw new MasterKeyConfigurationError(
      `[secrets/masterKey] ${ENV_VAR_NAME} is required in production. ` +
      'Generate one with: bun run scripts/generate-secret-key.ts',
    )
  }

  return readOrCreateDevKey(DEV_KEY_PATH)
}

function readOrCreateDevKey(path: string): Uint8Array {
  if (existsSync(path)) {
    const raw = readFileSync(path, 'utf8').trim()
    return parseAndValidateBase64(raw, `file ${path}`)
  }
  const fresh = crypto.getRandomValues(new Uint8Array(REQUIRED_KEY_BYTES))
  const dir = dirname(path)
  if (dir && !existsSync(dir)) mkdirSync(dir, { recursive: true })
  const base64 = bytesToBase64(fresh)
  writeFileSync(path, base64 + '\n', 'utf8')
  try {
    chmodSync(path, 0o600)
  } catch {
    // chmod is best-effort on non-POSIX filesystems.
  }
  console.warn(
    `[secrets/masterKey] Generated a new dev master key at ${path}. ` +
    `Set ${ENV_VAR_NAME} for production.`,
  )
  return fresh
}

function parseAndValidateBase64(value: string, source: string): Uint8Array {
  let bytes: Uint8Array
  try {
    bytes = base64ToBytes(value)
  } catch (err) {
    throw new MasterKeyConfigurationError(
      `[secrets/masterKey] ${source} is not valid base64. ` +
      'Generate a new key with: bun run scripts/generate-secret-key.ts',
      { cause: err },
    )
  }
  if (bytes.length !== REQUIRED_KEY_BYTES) {
    throw new MasterKeyConfigurationError(
      `[secrets/masterKey] ${source} decoded to ${bytes.length} bytes; ` +
      `must be exactly ${REQUIRED_KEY_BYTES}. ` +
      'Generate a new key with: bun run scripts/generate-secret-key.ts',
    )
  }
  return bytes
}

async function computeMasterKeyFingerprint(keyBytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', keyBytes as BufferSource)
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
  return hex.slice(0, 16)
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!)
  return btoa(binary)
}
