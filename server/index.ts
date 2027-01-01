import { privateSiteRequest } from './privateSite'
import { timingSafeEqual } from 'node:crypto'
import { RequestBodyTooLargeError } from './http'
import { settleUnreadUpload } from './unreadUpload'
import { createDbClient } from './db'
import { runMigrations } from './db/runMigrations'
import { syncSystemRoles } from './repositories/roles'
import { readServerConfig } from './config'
import { configureNpmRegistryUrl } from './registry/config'
import { DEV_ORIGIN_ALLOWLIST, configurePublicOrigins, configureTrustedProxyCidrs, stampPrivateSite, stampSocketIp, stampUnixSocketIp } from './auth/security'
import { applySecurityHeaders } from './securityHeaders'
import { startConversationPurgeTick } from './ai/boot'
import { unsupportedBunWarning } from './bunVersion'
import { drainRequests } from './shutdown'
import { MANAGER_RESTART_EXIT_CODE, MANAGER_TOKEN_MIN_LENGTH } from './manager/config'
import { applyPendingRestore } from './manager/pending'
import { isSameOrInside } from './manager/fsUtil'

// Before anything that could fail for a version-related reason, say which
// Bun this is when it is not one a release was tested on. Boot continues.
const bunWarning = unsupportedBunWarning(Bun.version)
if (bunWarning) console.warn(bunWarning)

// Only Server's disposable root can supply this layout. A release that
// predates this command receives an unwritable decoy database and socket.
if (Bun.argv[2] === '--prepare-sqlite-copy') {
  try {
    if (Bun.argv.length !== 3 || process.cwd() !== '/site' ||
        process.env.DATABASE_URL !== 'sqlite:/offline-only.db' ||
        process.env.INSTATIC_SOCKET !== '/offline-only.sock') throw new Error('Expected isolated copy')
    const { prepareSqliteCopy } = await import('./manager/database')
    prepareSqliteCopy(process.cwd())
    process.stdout.write('instatic-sqlite-ready-v1\n')
    process.exit(0)
  } catch {
    console.error('[server] SQLite copy preparation failed')
    process.exit(1)
  }
}

// A private, one-shot migration has no listener, plugin runtime or delivery workers.
if (Bun.argv[2] === '--prepare-postgres-copy') {
  try {
    if (Bun.argv.length !== 3 || process.stdin.isTTY) throw new Error('Expected private input')
    const { preparePostgresCopy } = await import('./manager/preparePostgresCopy')
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of process.stdin) {
      size += chunk.length
      if (size > 16384) throw new Error('Invalid recovery input')
      chunks.push(chunk)
    }
    await preparePostgresCopy(Buffer.concat(chunks).toString('utf8'))
    process.stdout.write('instatic-postgres-ready-v1\n')
    process.exit(0)
  } catch {
    // Driver errors may include the private connection string.
    console.error('[server] PostgreSQL copy preparation failed')
    process.exit(1)
  }
}

await import('./richtextSanitizer')
const { handleServerRequest } = await import('./router')
const { activateInstalledServerPlugins } = await import('./plugins/runtime')
const { startMailQueue, stopMailQueue } = await import('./mail/delivery')
const { startCampaigns, stopCampaigns } = await import('./mail/campaigns/scheduler')
const { flushBackgroundMail } = await import('./mail/background')
const { mediaStorageRegistry } = await import('@core/plugins/mediaStorageRegistry')
const { createCollabRelay } = await import('./collab/relay')
const { SITE_SOCKET_PATH, createCollabSocketLayer, handleCollabSocketUpgrade } =
  await import('./collab/socket')

const config = readServerConfig()
configureTrustedProxyCidrs(config.trustedProxyCidrs)
configurePublicOrigins(config.publicOrigins)
// The MCP OAuth issuer is built only from a configured public origin (never
// the inbound Host header), so without one remote OAuth connectors cannot
// discover this server. Loopback development is exempt; see mcpIssuer().
if (config.publicOrigins.length === 0) {
  console.warn('[server] PUBLIC_ORIGIN is not set; MCP OAuth connectors work only from loopback until it is configured. Personal access tokens still work.')
}
configureNpmRegistryUrl(config.npmRegistryUrl)
if (isSameOrInside(config.uploadsDir, config.runtimeCacheDir)) {
  console.warn('[server] RUNTIME_CACHE_DIR is inside UPLOADS_DIR, which is served publicly and copied by site transfers. Move it outside.')
}
if (config.manager.tokenRejected) {
  console.warn(`[server] INSTATIC_MANAGER_TOKEN is shorter than ${MANAGER_TOKEN_MIN_LENGTH} characters; the Manager API stays disabled.`)
}
// A restore staged by the Manager API (snapshot restore or a full transfer)
// takes effect here, before the database is opened. A failure never aborts
// boot: the reason is recorded for the manager (`/info.restoreError`), the
// marker stays for the next start to retry, and the server comes up so it
// can be repaired instead of looping under a restart-always supervisor.
const restore = await applyPendingRestore({
  managerDir: config.manager.dir,
  databaseUrl: config.databaseUrl,
  uploadsDir: config.uploadsDir,
})
if (restore.status === 'applied') console.log(`[server] applied staged ${restore.kind} restore`)
if (restore.status === 'discarded') console.warn(`[server] discarded a staged restore: ${restore.reason}`)
if (restore.status === 'failed') console.error(`[server] applying a staged restore FAILED and will be retried on the next start: ${restore.reason}`)
const { db, migrations } = createDbClient(config.databaseUrl)
await runMigrations(db, migrations)
// System role sync runs after migrations on every boot — the Owner row's
// capabilities are force-reset to `CORE_CAPABILITIES` so existing
// installations don't strand owners on a stale grant list when new
// capabilities are added in code. See `syncSystemRoles` for the policy.
await syncSystemRoles(db)
// Wire the built-in local-disk media adapter BEFORE plugins activate —
// plugin adapters register through the same registry but local-disk is
// always the fallback for unset roles. See `mediaStorageRegistry.ts`.
mediaStorageRegistry.configureLocalDisk({ uploadsDir: config.uploadsDir })
await activateInstalledServerPlugins(db, config.uploadsDir)
// Outgoing email: start the queue worker, which first sends whatever a
// previous process accepted but had not delivered.
startMailQueue(db)
startCampaigns(db)
// An owner's edit of an email template that can no longer be sent as written
// (the built-in wording is sent in its place) is named once at start.
void import('./mail/templates')
  .then(({ listUnusableTemplateEdits }) => listUnusableTemplateEdits(db))
  .then((edits) => {
    for (const edit of edits) {
      console.warn(`[mail] your wording of the "${edit.key}" template is not used: ${edit.problem}`)
    }
  })
  .catch((err: unknown) => console.error('[mail] could not check the edited templates:', err))
// AI runtime: start the nightly conversation-purge tick. Operators add
// their own provider credentials via /admin/ai/providers on first install.
startConversationPurgeTick(db)
// Real-time co-editing: the relay owns live Y documents, their persistence,
// and the reset protocol for out-of-relay writes. The socket layer speaks
// the multiplexed y-protocols wire (see server/collab/socket.ts).
const collabRelay = createCollabRelay(db)
const collabSocket = createCollabSocketLayer(collabRelay, db)

/**
 * Build the CORS response headers for an incoming request.
 *
 * Returns headers ONLY when the request's `Origin` is on the dev allowlist
 * (the production admin shell is same-origin behind Caddy, so no ACAO is
 * needed). Anything else gets an empty header set — the browser then blocks
 * cross-origin reads naturally instead of us "allow"-ing a wrong value.
 *
 * Echoing an unrelated allowlist entry with `Access-Control-Allow-Credentials: true`
 * (the previous behaviour) was harmless in practice — browsers reject the
 * response when ACAO doesn't match the requesting Origin — but it was the
 * same shape as classic broken-CORS bugs and made misconfigured
 * `VITE_ALLOWED_ORIGIN` values silently open the API up.
 */
function corsHeaders(origin: string | null): Record<string, string> {
  if (!origin || !DEV_ORIGIN_ALLOWLIST.includes(origin)) return {}
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    // The response body varies by Origin (we either include ACAO or don't),
    // so caches must key on Origin to avoid serving a permissive response to
    // a non-allowlisted origin.
    'Vary': 'Origin',
  }
}

/** Build the reply for one request; `undefined` hands it to the WebSocket handlers. */
async function respond(req: Request, server: Bun.Server<unknown>, privateSite: boolean): Promise<Response | undefined> {
  const origin = req.headers.get('origin')
  const cors = corsHeaders(origin)
  const pathname = new URL(req.url).pathname

  // Only an explicitly trusted Unix proxy may supply a single client IP.
  // TCP attribution always starts with the actual peer.
  if (config.socket) stampUnixSocketIp(req, !privateSite && config.trustUnixProxy)
  else stampSocketIp(req, server.requestIP(req)?.address ?? null)
  if (privateSite) stampPrivateSite(req)

  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return applySecurityHeaders(
      new Response(null, { status: 204, headers: cors }),
      pathname,
    )
  }

  // Supervisor shutdown: on platforms without POSIX signals (Windows, where
  // Bun never receives SIGTERM) a supervising process stops the server
  // through this token-gated endpoint instead. Only exists when the
  // supervisor set INSTATIC_SHUTDOWN_TOKEN at spawn; 404s otherwise so it
  // is invisible on normal deployments.
  if (!privateSite && pathname === '/_instatic/shutdown' && req.method === 'POST') {
    const provided = req.headers.get('x-instatic-shutdown-token')
    if (config.shutdownToken && shutdownTokenMatches(provided, config.shutdownToken)) {
      setTimeout(() => void shutdown('shutdown endpoint'), 50)
      return applySecurityHeaders(
        new Response(JSON.stringify({ ok: true }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        }),
        pathname,
      )
    }
    return applySecurityHeaders(new Response('Not Found', { status: 404 }), pathname)
  }

  // Real-time co-editing socket — a WebSocket upgrade is a different
  // protocol lifecycle from the request/response router, so it dispatches
  // here at the `Bun.serve` boundary (the only place `server.upgrade` is
  // available). Returning `undefined` hands the connection to the
  // `websocket` handlers below.
  if (pathname === SITE_SOCKET_PATH) {
    const rejection = await handleCollabSocketUpgrade(req, db, server)
    if (rejection === null) return undefined
    return applySecurityHeaders(rejection, pathname)
  }

  try {
    const res = await handleServerRequest(req, {
      db,
      staticDir: config.staticDir,
      uploadsDir: config.uploadsDir,
      databaseUrl: config.databaseUrl,
      collabRelay,
      manager: privateSite ? undefined : {
        config: config.manager,
        knownMigrationIds: migrations.map((migration) => migration.id),
        // Deferred so the 202 response is flushed before the process exits.
        requestRestart: () => {
          setTimeout(() => void shutdown('manager restart', MANAGER_RESTART_EXIT_CODE), 50)
        },
      },
    })
    for (const [k, v] of Object.entries(cors)) {
      res.headers.set(k, v)
    }
    return applySecurityHeaders(res, pathname)
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) {
      return applySecurityHeaders(new Response(JSON.stringify({ error: 'Request body too large' }), {
        status: 413,
        headers: { 'Content-Type': 'application/json', ...cors },
      }), pathname)
    }
    // Never echo `err.message` to the client — inner handlers already return
    // structured error bodies for the failure modes they expect; anything
    // that escapes to here is an unexpected crash whose message can leak
    // SQL fragments, absolute paths, spawn() arguments, etc. Log fully,
    // respond generically.
    console.error('[server] Unhandled request error:', err)
    return applySecurityHeaders(
      new Response(JSON.stringify({ error: 'Internal server error' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json', ...cors },
      }),
      pathname,
    )
  }
}

function listen(socket: string | null, privateSite = false) {
  return Bun.serve({
    // Long-running agent streams can pause for more than Bun's default ten
    // seconds. Unix listeners support the timeout at the request level.
    ...(socket ? { unix: socket } : { port: config.port, hostname: config.host, idleTimeout: 0 }),
    // Site Import accepts archives up to 1 GiB. Bun's default 128 MiB limit
    // otherwise rejects media-heavy bundles before the streaming importer runs.
    maxRequestBodySize: 1024 * 1024 * 1024,

    async fetch(req: Request, server: Bun.Server<unknown>) {
      if (config.socket) server.timeout(req, 0)
      if (privateSite && !privateSiteRequest(req)) return new Response(null, { status: 404 })
      const res = await respond(req, server, privateSite)
      // A reply must not overtake an upload still on its way in: see
      // `discardRequestBody`.
      if (res) await settleUnreadUpload(req, db)
      return res
    },

    websocket: collabSocket.handlers,

    error(err: Error) {
      console.error('[server] Unhandled error:', err)
      return new Response('Internal Server Error', { status: 500 })
    },
  })
}

const server = listen(config.socket)
const privateSite = config.socket && process.env.INSTATIC_SITE_TUNNEL === '1' && !config.publicOrigins.length
  ? listen(config.socket + '.site', true)
  : null

// Graceful shutdown: the relay persists on an 800 ms debounce, so a redeploy
// (SIGTERM) or Ctrl-C (SIGINT) mid-window would drop the un-persisted edits
// the old transactional save made durable on ack. Flush every dirty doc
// before exiting. Idempotent + guarded so a double signal can't double-run.
let shuttingDown = false
async function shutdown(signal: string, exitCode = 0): Promise<void> {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`[server] ${signal} received — finishing open requests and flushing collab docs before exit`)
  // Start no more emails. The one being sent gets all the time there is, or it
  // could go out again after the restart.
  const mailStopped = Promise.all([stopCampaigns(), stopMailQueue()]).catch((err: unknown) => {
    console.error('[server] stopping email on shutdown failed:', err)
  })
  // Save right away as well. A supervisor with little patience could end the
  // process before the open requests are done.
  await Promise.all([
    drainRequests([server, ...(privateSite ? [privateSite] : [])]),
    collabRelay.flushAll().catch((err: unknown) => {
      console.error('[server] early collab flush on shutdown failed:', err)
    }),
    flushBackgroundMail(),
  ])
  try {
    await collabRelay.destroy() // final-persists every live doc, detaches sources
  } catch (err) {
    console.error('[server] collab flush on shutdown failed:', err)
  }
  // Emails a request handed over a moment ago wait in the queue for the restart.
  await flushBackgroundMail()
  await mailStopped
  process.exit(exitCode)
}
process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('SIGINT', () => void shutdown('SIGINT'))

function shutdownTokenMatches(provided: string | null, expected: string): boolean {
  if (!provided) return false
  const providedBytes = Buffer.from(provided)
  const expectedBytes = Buffer.from(expected)
  return providedBytes.length === expectedBytes.length && timingSafeEqual(providedBytes, expectedBytes)
}

console.log(`[server] Listening on ${config.socket ?? `http://${config.host}:${config.port}`}`)
