import { join, resolve } from 'node:path'
import { readStaticDeployConfig } from './staticDeploy/config'
import { instanceStateDir } from './instanceDir'
import { parseNpmRegistryUrl } from './registry/config'
import { readManagerConfig, type ManagerConfig } from './manager/config'

interface ServerConfig {
  /** Private Unix listener in a supervisor-owned runtime directory. Replaces TCP. */
  socket: string | null
  /** The only public-facing peer on the private socket overwrites X-Forwarded-For. */
  trustUnixProxy: boolean
  port: number
  /** Bind address. Defaults to 0.0.0.0; set 127.0.0.1 to keep a local instance off the LAN. */
  host: string
  /**
   * When set, enables the token-gated `POST /_instatic/shutdown` endpoint so
   * a supervising process can stop the server gracefully on platforms
   * without POSIX signals (Windows). Null disables the endpoint.
   */
  shutdownToken: string | null
  databaseUrl: string
  uploadsDir: string
  staticDir: string
  trustedProxyCidrs: string[]
  publicOrigins: string[]
  /** Registry every package read and install goes to; see `server/registry/config.ts`. */
  npmRegistryUrl: string
  /** Manager API token + working directory; see `server/manager/config.ts`. */
  manager: ManagerConfig
  staticDeploy: ReturnType<typeof readStaticDeployConfig>
  /** Where runtime npm packages are installed; see `readRuntimeCacheDir`. */
  runtimeCacheDir: string
}

const DEFAULT_UPLOADS_DIR = './uploads'
const DEFAULT_DATABASE_URL = 'sqlite:./.tmp/dev.db'

/**
 * Root of the runtime npm package cache (`server/publish/runtime/dependencyCache.ts`).
 *
 * Published pages load their packages from this directory on every visit, so
 * the default is `runtime-cache/` in the instance state directory: beside the
 * SQLite database, or beside the uploads directory for Postgres. It is not the
 * OS temp folder, which the OS empties and a recreated container loses.
 * `RUNTIME_CACHE_DIR` overrides it; keep an override outside `UPLOADS_DIR`.
 */
export function readRuntimeCacheDir(
  env: Record<string, string | undefined> = process.env,
): string {
  const override = env.RUNTIME_CACHE_DIR?.trim()
  if (override) return resolve(override)
  return join(
    instanceStateDir(env.UPLOADS_DIR ?? DEFAULT_UPLOADS_DIR, env.DATABASE_URL ?? DEFAULT_DATABASE_URL),
    'runtime-cache',
  )
}

function readCsvList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
}

/**
 * Normalize a raw origin string to a canonical `scheme://host[:port]` form.
 *
 * Parsing goes through the `URL` constructor (no regex, no `as`): the scheme
 * and host are lowercased, an explicit non-default port is preserved, and any
 * path / query / fragment / trailing slash is stripped. Returns `null` for
 * anything the `URL` constructor rejects or that has no usable host.
 *
 * Exported so `server/auth/security.ts` normalizes inbound Origin headers the
 * exact same way it normalized the configured origins — the CSRF comparison is
 * a string equality of two normalized values, so the two paths must agree.
 */
export function normalizeOrigin(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const url = new URL(trimmed)
    if (!url.hostname) return null
    const scheme = url.protocol.replace(':', '').toLowerCase()
    const host = url.hostname.toLowerCase()
    const port = url.port ? `:${url.port}` : ''
    return `${scheme}://${host}${port}`
  } catch {
    return null
  }
}

function normalizeOrigins(raw: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of raw) {
    const normalized = normalizeOrigin(entry)
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized)
      out.push(normalized)
    }
  }
  return out
}

/**
 * The set of public origins the CSRF check derives `expectedOrigin` from.
 *
 * Precedence:
 *   1. `PUBLIC_ORIGIN` — comma-separated list (platform domain + custom domain
 *      can coexist). Invalid entries are dropped; a list that survives
 *      normalization with at least one entry wins outright.
 *   2. Platform auto-detection — `RENDER_EXTERNAL_URL` (full URL) and/or
 *      `https://${RAILWAY_PUBLIC_DOMAIN}` (host only). Both are included when
 *      both env vars are present, keeping one-click deploys config-free.
 *      Reached when `PUBLIC_ORIGIN` is unset *or* every entry in it is
 *      unparseable, so a malformed value degrades to auto-detection rather
 *      than suppressing it.
 *   3. `[]` — no public origin configured; the CSRF check falls back to the
 *      inbound `Host` header.
 */
export function resolvePublicOrigins(env: Record<string, string | undefined>): string[] {
  // Normalize before the precedence test, not after: gating on the raw CSV
  // length lets an all-invalid PUBLIC_ORIGIN return [] while still claiming
  // precedence, which suppresses platform auto-detection entirely.
  const explicit = normalizeOrigins(readCsvList(env.PUBLIC_ORIGIN))
  if (explicit.length > 0) {
    return explicit
  }

  const derived: string[] = []
  if (env.RENDER_EXTERNAL_URL) derived.push(env.RENDER_EXTERNAL_URL)
  if (env.RAILWAY_PUBLIC_DOMAIN) derived.push(`https://${env.RAILWAY_PUBLIC_DOMAIN}`)
  return normalizeOrigins(derived)
}

export function readServerConfig(
  env: Record<string, string | undefined> = process.env,
): ServerConfig {
  const uploadsDir = env.UPLOADS_DIR ?? DEFAULT_UPLOADS_DIR
  const databaseUrl = env.DATABASE_URL ?? DEFAULT_DATABASE_URL
  const socket = env.INSTATIC_SOCKET
  if (socket !== undefined && (!socket.startsWith('/') || socket.endsWith('/') || socket.includes('\0') || Buffer.byteLength(socket) > 103)) {
    throw new Error('INSTATIC_SOCKET must be an absolute Unix socket file path of at most 103 bytes')
  }
  const trustUnixProxy = env.INSTATIC_TRUST_UNIX_PROXY ?? '0'
  if (trustUnixProxy !== '0' && trustUnixProxy !== '1') {
    throw new Error('INSTATIC_TRUST_UNIX_PROXY must be 0 or 1')
  }
  if (trustUnixProxy === '1' && !socket) {
    throw new Error('INSTATIC_TRUST_UNIX_PROXY=1 requires INSTATIC_SOCKET')
  }
  return {
    socket: socket ?? null,
    trustUnixProxy: trustUnixProxy === '1',
    port: Number(env.PORT ?? 3001),
    host: env.HOST ?? '0.0.0.0',
    shutdownToken: env.INSTATIC_SHUTDOWN_TOKEN ?? null,
    databaseUrl,
    uploadsDir,
    staticDir: env.STATIC_DIR ?? './dist',
    trustedProxyCidrs: readCsvList(env.TRUSTED_PROXY_CIDRS),
    publicOrigins: resolvePublicOrigins(env),
    npmRegistryUrl: parseNpmRegistryUrl(env.NPM_REGISTRY_URL),
    staticDeploy: readStaticDeployConfig(env, uploadsDir, databaseUrl),
    manager: readManagerConfig(env, uploadsDir, databaseUrl),
    runtimeCacheDir: readRuntimeCacheDir(env),
  }
}
