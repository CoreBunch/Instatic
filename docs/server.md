# Server

Deep dive on the server-side of Instatic — the Bun process, the router, the handlers, the auth model, the DB adapter, and how a request becomes a response.

The server is a single `Bun.serve` process that boots the DB, runs migrations, activates installed plugins, then accepts HTTP requests and dispatches them through an ordered route table. There are no separate service processes or message queues. The runtime entrypoint is `server/index.ts`; CPU-heavy image variants and plugin server code run in `Bun.Worker`s owned by this process.

---

## TL;DR

- **Entrypoint:** `server/index.ts` (boots DB → migrations → role sync → plugin activation → `Bun.serve`). Its first act is `unsupportedBunWarning(Bun.version)` from `server/bunVersion.ts`: when the runtime is outside `SUPPORTED_BUN_RANGE` (a constant mirroring `engines.bun`, gated by `bunVersion.test.ts`) it logs one `[server]` warning and boots anyway. The dev launchers use the same module's `devStackBunError` and refuse a Bun older than 1.4.1.
- **Router:** `server/router.ts` — ordered route table, first-match wins. Each route is a `tryServeX(req, runtime, url, pathname)` function returning `Response | null`.
- **CMS API:** every `/admin/api/cms/*` request goes through `server/handlers/cms/index.ts`, which runs a CSRF origin check and dispatches to per-resource handler groups.
- **External CLI access:** [Service accounts](features/service-accounts.md) authenticate operational CMS and AI HTTP routes with an expiring capability grant. When adding a route, include its method, path, capability requirements and request schemas in `server/serviceAccounts/catalog/` so external agents can discover and use it. Installed plugins register their route documentation during activation. A membership guide on `cli-context` combines authorized operations with live member settings. `GET canvas/pages` reads several draft pages by ID or slug and returns an editable document with per-page revisions. Canvas inspections use the branch review renderer. Canvas edit batches use the site-document transaction and its permission and revision checks.
- **Admin auth:** session cookie (`SESSION_COOKIE_NAME`) → `findUserBySessionHash` → `requireCapability(req, db, 'site.read')`. Every state-changing handler starts with one of these guards.
- **DB:** one `DbClient` interface (`server/db/client.ts`) — tagged-template callable returning `{ rows, rowCount }`. Two adapters: `postgres.ts` (via `Bun.sql`) and `sqlite.ts` (via `bun:sqlite`). Selected by `DATABASE_URL`.
- **Repositories** (`server/repositories/`) hold all SQL. Handlers never write SQL directly.
- **Mail** (`server/mail/`) is the only code that sends email: connectors (Resend, Postmark, Mailgun, Brevo, Amazon SES, SMTP), one default sender, templates, and a queue with retries (`queueTemplateMail`) that every email goes through except the admin's own tests (`sendSiteMail`). A development server with nothing set up captures mail instead of sending it. See [`features/email.md`](features/email.md).
- **OAuth** (`server/oauth/`) is the protocol shared by every authorization server this process runs: issuer origin, PKCE, redirect URI rules, opaque tokens, code exchange, refresh rotation with reuse detection, proof of possession (DPoP), and the token endpoint. It names no table; a realm supplies its rows through a `GrantStore`. MCP connectors (`server/ai/mcp/oauth/`) and member app sign-in (`server/members/apps/`) are the two realms. See [`docs/features/mcp-connectors.md`](features/mcp-connectors.md).
- **Members** (`server/members/`) is everything about people who sign in on the published site: accounts, sessions, emailed links and the `/_instatic/members/*` endpoints. It shares no code with admin auth beyond hashing, origin checks and the rate limiter. See [`features/members.md`](features/members.md).
- **Registry** (`server/registry/`) is the only code that talks to the npm registry, npm's downloads API and OSV: a TTL-cached client behind `handlers/cms/registry.ts` (browse) and `publish/runtime/dependencyResolver.ts` (install). `NPM_REGISTRY_URL` selects the registry for both. See [`features/dependencies.md`](features/dependencies.md).
- **Write policy** (`server/writePolicy/`) — pure per-capability diff validators (`validateSiteWriteDiff`, `validatePageWriteDiff`) shared by BOTH write transports: the HTTP save handler (`server/handlers/cms/siteDocument.ts`) and the collab relay's CRDT update guard (`server/collab/updateGuard.ts`). No DB, no HTTP — plain data in, verdict out.
- **Private PostgreSQL recovery:** The compiled executable's `--prepare-postgres-copy` command consumes a bounded JSON request on stdin. The native installer supplies the isolated destination URL, site ID, fresh reservation, exact version and session revocation intent. `server/manager/preparePostgresCopy.ts` checks the uninitialized copy before migration and confirms an active owner before marking it ready. The command exits before HTTP, plugins or background delivery start. Normal boot never takes this path.
- **Plugins:** `server/plugins/runtime.ts` activates installed plugins at boot. Server entrypoints run in per-plugin Bun workers that host QuickJS-WASM (`server/plugins/pluginWorker.ts`, `server/plugins/host/workerPool.ts`, `server/plugins/quickjs/vm.ts`); module packs run in `src/core/plugins/quickjs/modulePackVm.ts`, which the browser editor shares.
- **Published pages and content rows** are served by `tryServePublicRoute`, which delegates resolution + render to `server/publish/publicRouter.ts`. A warm Layer B cache entry is served before any DB work; on a miss the live render reads the published `SiteDocument` from `site_snapshots` (stored once per publish, referenced by `data_row_versions.site_snapshot_id`, memoised per publish version). Uploads + admin SPA assets are served from disk by `tryServeUpload` and `tryServeStaticAsset`.

---

## Boot sequence

```text
server/index.ts
    │
    ├─→ readServerConfig()                   ← env vars: PORT, DATABASE_URL, UPLOADS_DIR, STATIC_DIR, PUBLIC_ORIGIN, TRUSTED_PROXY_CIDRS, NPM_REGISTRY_URL, INSTATIC_MANAGER_TOKEN, INSTATIC_MANAGER_DIR
    ├─→ applyPendingRestore(...)             ← server/manager/pending.ts: a restore staged through the Manager API takes effect here, before the DB opens
    ├─→ configureNpmRegistryUrl(...)         ← server/registry/config.ts: one registry for browsing, resolving and bun install
    │
    ├─→ createDbClient(DATABASE_URL)         ← server/db/index.ts
    │     │
    │     ├─ DATABASE_URL=sqlite:... | file:... | *.db  → createSqliteClient
    │     └─ DATABASE_URL=postgres://...  | postgresql://...  → createPostgresClient
    │
    ├─→ runMigrations(db, migrations)        ← server/db/runMigrations.ts
    │     (selects migrations-pg.ts OR migrations-sqlite.ts based on dialect)
    │
    ├─→ syncSystemRoles(db)                  ← force-resets Owner capabilities every boot
    ├─→ mediaStorageRegistry.configureLocalDisk({ uploadsDir })   ← register local-disk media adapter
    ├─→ activateInstalledServerPlugins(db, uploadsDir)            ← run plugin lifecycle: activate
    │
    ├─→ createCollabRelay(db)                ← server/collab/relay.ts: live Y docs,
    │                                           debounced persistence, reset protocol
    ├─→ createCollabSocketLayer(relay, db)   ← server/collab/socket.ts: multiplexed
    │                                           authorized y-protocols wire + awareness
    └─→ Bun.serve({ fetch: req => handleServerRequest(req, runtime),
                    websocket: collabSocket.handlers })
          (the co-editing socket `/admin/api/cms/site-socket` upgrades at this
           boundary — see server/collab/socket.ts; everything else goes
           through the router)
```

Boot is sequential and fail-fast. If migrations fail, the process exits. If a plugin's `activate` throws, the host logs `[plugin:<id>]` and continues — one bad plugin doesn't bring the server down.

---

The HTTP server accepts request bodies up to 1 GiB, matching Site Import's
archive input limit. CMS archive imports stream media entries to disk; their
manifest has a separate 256 MiB limit. JSON bodies retain a 128 MiB default
limit in `readValidatedBody`, enforced while streaming even without a
`Content-Length` header; endpoints can set a smaller limit. Oversized JSON
requests receive HTTP 413.

## Routing

`server/router.ts` exposes one function:

```ts
export async function handleServerRequest(req: Request, runtime: ServerRuntime): Promise<Response>
```

It walks an ordered `routes` array of `RouteHandler` functions. Each handler returns `Response` (it owns the request) or `null` (try the next handler). The first non-null wins. Unknown paths fall through to a `404`.

**`HEAD` is normalised to `GET` before dispatch.** RFC 9110 §9.3.2 defines `HEAD` as identical to `GET` except that the server must not send content, so `handleServerRequest` rewrites the method once and hands the same request to the table. That means:

- Route handlers gate on `GET` only — never write `req.method !== 'GET' && req.method !== 'HEAD'`. The dispatcher already guarantees a `HEAD` arrives as a `GET`.
- Dropping the body is `Bun.serve`'s job. A `HEAD` response ships the headers a `GET` would have produced, `content-length` included, with no content — handlers stay body-agnostic.
- A method a route genuinely doesn't support still gets its `405`; only `HEAD` is folded into `GET`.

Before this normalisation existed, `HEAD` matched no `GET`-gated route and fell through to the terminal JSON `404`, so uptime monitors and link checkers — which probe with `HEAD` by convention — reported healthy published pages as missing ([#306](https://github.com/CoreBunch/Instatic/issues/306)).

### The route table

```ts
const routes: readonly RouteHandler[] = [
  tryServeHealth,                  // /health
  tryServeAi,                      // /admin/api/ai/*         → server/ai/handlers/
  tryServeCmsApi,                  // /admin/api/cms/*        → handlers/cms/index.ts
  tryServeBranchPreviewLink,       // /_instatic/preview/<token> | /exit → publish/publicRoutes.ts
                                   //   sets / clears the branch preview cookie
  tryServeLoopRuntimeAsset,        // /_instatic/assets/loop-runtime.js?v=<contentHash> (fixed CMS asset)
  tryServeLoop,                    // /_instatic/loop/*       → handlers/cms/loop.ts
  tryServeHoleRuntimeAsset,        // /_instatic/hole-runtime.js?v=<contentHash> (fixed CMS asset)
  tryServeHole,                    // /_instatic/hole/*       → handlers/cms/hole.ts
  tryServeModuleJsAsset,           // /_instatic/module-js/<id>.js?v=<contentHash>  → handlers/cms/moduleJs.ts
  tryServePublicForm,              // /_instatic/form/*       → forms/handler.ts
  tryServeRuntimeAsset,            // /_instatic/assets/*     → published runtime assets
  tryServeRuntimePackageNamespace, // /_instatic/runtime/cache/<hash>/<...> → bun install workspace
  tryServeSiteCssNamespace,        // /_instatic/css/*        → hashed CSS bundles
  tryServeMediaRedirect,           // /_instatic/media/<adapterId>/<path> → 302 to signed read URL
  tryServeStaticAsset,             // /assets/* → dist/ (admin app)
  tryServeUpload,                  // /uploads/* → uploadsDir (with nosniff hardening)
  tryServeAdminApp,                // /admin/* → dist/index.html (SPA fallback)
  tryServePublicRoute,             // /<slug> OR /<route-base>/<row-slug>
                                   //   → server/publish/publicRoutes.ts: a live preview
                                   //   cookie renders the branch draft (branchPreview.ts),
                                   //   otherwise publicRouter.ts resolves to page snapshot
                                   //   OR data row + template, live-renders, runs the
                                   //   publish.html pipeline
  trySetupRedirect,                // first-run redirect → /admin/setup
  tryServeNotFoundPage,            // fall-through GET → site's 404 page (notFound
                                   //   template; baked 404.html artefact, else live
                                   //   render) with status 404; null → JSON 404
]
```

Order matters. Two examples:

- `tryServeAi` is matched **before** `tryServeCmsApi` so the AI endpoints (`/admin/api/ai/*`) aren't swallowed by the broader CMS dispatcher (`/admin/api/cms/*`).
- `tryServeUpload` is matched **before** `tryServeAdminApp` because `/uploads/...` is a sub-tree the SPA fallback would otherwise consume.

Adding a new endpoint is a one-line edit to `routes` plus a focused `tryServeX` function.

### Exclusive namespaces

Several handlers own an entire prefix and 404 internally rather than falling through:

- `/_instatic/runtime/cache/*` — never falls through to the public-slug renderer
- `/_instatic/css/*` — never falls through
- `/_instatic/media/*` — never falls through

This prevents an unknown path under a known namespace from accidentally matching a later handler.

### Private site over SSH

On native installations with `INSTATIC_SITE_TUNNEL=1`, a configured Unix socket and no public origin, the CMS listens on an additional `<socket>.site` Unix socket. Desktop reaches it through a paired device. The two listeners share the database, uploads and collaboration relay. Normal site actions have real effects, including external delivery. No new TCP port opens on the server.

The private listener accepts a loopback Host with a port and checks any Origin against that exact address. It discards proxy IP headers, marks its requests with `stampPrivateSite` so emailed links can use that loopback address (`mailLinkOrigin`), and excludes Manager, shutdown and initial setup except the setup status read. Configuring a public origin and restarting the CMS removes this listener.

### Cross-cutting middleware

`Bun.serve.fetch` in `server/index.ts` wraps every request with:

1. **CORS preflight** — `OPTIONS` returns 204 immediately with `corsHeaders(origin)`. ACAO is only set when the request's `Origin` is in `DEV_ORIGIN_ALLOWLIST` (production is same-origin behind Caddy, so no ACAO is needed).
2. **Socket IP stamping** — On TCP, `stampSocketIp(req, ...)` writes the actual peer address onto the request. When that peer matches `TRUSTED_PROXY_CIDRS`, `clientIp(req)` walks `X-Forwarded-For` from right to left to find the nearest untrusted IP. On a Unix listener, `stampUnixSocketIp` discards forwarding chains and only accepts a single address when [Unix proxy trust](deployment/README.md#runtime-contract) is explicitly enabled.
3. **Top-level error catch** — any error that escapes `handleServerRequest` is logged with `console.error('[server] Unhandled request error:', err)` and responded to with a generic `500 Internal server error`. The raw error message is **never** echoed to the client (it can leak SQL fragments, absolute paths, etc.).

`idleTimeout: 0` is set explicitly: the agent endpoint streams NDJSON over Claude's thinking gaps, which can easily exceed Bun's 10s default.

---

## CMS handlers

`/admin/api/cms/*` is handled by `server/handlers/cms/index.ts`. The flow:

1. **CSRF defense in depth.** State-changing methods (`POST/PUT/PATCH/DELETE`) must come from an `Origin` matching a configured public origin (`PUBLIC_ORIGIN`, auto-detected from `RENDER_EXTERNAL_URL` / `RAILWAY_PUBLIC_DOMAIN`), or a dev allowlist entry. With nothing configured the check falls back to the inbound `Host` header. Forwarded headers (`X-Forwarded-Host` / `X-Forwarded-Proto`) are never consulted, so `TRUSTED_PROXY_CIDRS` has no bearing on CSRF. `SameSite=Lax` already covers most CSRF; this catches the same-site-different-subdomain edge.

2. **Branch scope.** `resolveBranchScope(req, db)` (`server/branches/scope.ts`) turns the `X-Instatic-Branch` header into a `BranchScope` — `MAIN_SCOPE` when absent, `400` for a malformed id, `404 { code: 'branch_not_found' }` for an unknown one. Content handlers receive it and pass it to every repository call; see [`features/branches.md`](features/branches.md).

3. **Group dispatch.** The handler walks an ordered chain of route-group handlers, each owning a resource:

```ts
const response =
  (await handleSetupRoutes(req, db))
  ?? (await handleAuthRoutes(req, db))
  ?? (await handleMeRoutes(req, db, options))
  ?? (await handleUserPreferencesRoutes(req, db))
  ?? (await handleUsersRoutes(req, db))
  ?? (await handleRolesRoutes(req, db))
  ?? (await handleAuditRoutes(req, db))
  ?? (await handleBranchesRoutes(req, db, scope, options))
  ?? (await handleSiteRoutes(req, db, scope))
  ?? (await handlePagesRoutes(req, db, scope))
  ?? (await handleComponentsRoutes(req, db, scope))
  ?? (await handleRuntimeRoutes(req, db, scope))
  ?? (await handleRegistryRoutes(req, db))              // npm registry proxy, site.read
  ?? (await handleMediaFolderRoutes(req, db))           // before /media/:id
  ?? (await handleMediaStorageAdminRoutes(req, db, …))  // before /media/:id
  ?? (await handleMediaRoutes(req, db, …))
  ?? (await handlePluginsRoutes(req, db, …))
  ?? (await handleDataRoutes(req, db, scope, options))
  ?? (await handleDashboardRoutes(req, db))
  ?? (await handleFontsRoutes(req, db, …))
  ?? (await handlePublishRoutes(req, db, scope))         // 409 off main
  ?? (await handleExportRoute(req, db, scope, options))
  ?? (await handleImportPreviewRoute(req, db, scope))   // before /import (longer path)
  ?? (await handleImportRoute(req, db, scope, options))
```

Each group module owns its URL matching and returns `Response | null`. The first non-null wins. Order matters — handler order comments in `index.ts` document the load-bearing precedence (e.g. media folder/storage routes must run before `/media/:id` because that pattern would otherwise eat them).

### Route dispatch — `routeTable.ts`

Every handler group uses the shared `runRouteTable` dispatcher from `server/handlers/cms/routeTable.ts` rather than hand-rolling its own `(method, path)` matching. Each group declares a flat `Route[]` table and hands it to `runRouteTable`:

```ts
const PAGES_ROUTES: readonly Route<[]>[] = [
  { method: 'GET', pattern: `${CMS_API_PREFIX}/pages`, handler: handleListPages },
  { method: 'PUT', pattern: `${CMS_API_PREFIX}/pages`, handler: handleUpdatePages },
]

export async function handlePagesRoutes(req: Request, db: DbClient): Promise<Response | null> {
  return runRouteTable(req, db, PAGES_ROUTES)
}
```

`runRouteTable` implements the one correct 404-vs-405 rule in a single place:

- Path matches some route, but no route has the right method → **405 Method Not Allowed**
- No route's pattern matches the path → **`null`**, so the CMS entry point tries the next group and ultimately 404s.

A `HEAD` never reaches this rule as `HEAD` — `handleServerRequest` has already normalised it to `GET` — so a `GET` route answers it and only genuinely unsupported methods get the `405`. Route tables therefore declare `GET` and never a parallel `HEAD` entry.

Parameterised routes use a `RegExp` with **named capture groups** (`(?<id>[^/]+)`). The dispatcher decodes each captured value once via `decodeURIComponent`, so handlers receive already-decoded params and never call `decodeURIComponent` themselves.

Handler groups that need per-request context beyond `(req, db)` (e.g. `CmsHandlerOptions`) pass it as a variadic `...extra` argument through both the route table and the individual handlers:

```ts
// Handler signature — three fixed args, then the typed extra
async function handleInstallFont(
  req: Request,
  db: DbClient,
  _params: RouteParams,
  options: CmsHandlerOptions,
): Promise<Response> { … }

// Route table — typed with the extra tuple
const FONTS_ROUTES: readonly Route<[CmsHandlerOptions]>[] = [
  { method: 'POST', pattern: `${CMS_API_PREFIX}/fonts/install`, handler: handleInstallFont },
]

export async function handleFontsRoutes(
  req: Request,
  db: DbClient,
  options: CmsHandlerOptions,
): Promise<Response | null> {
  return runRouteTable(req, db, FONTS_ROUTES, options)
}
```

### Handler shape

Every per-route handler in `server/handlers/cms/` follows the same skeleton:

```ts
async function handleListPages(req: Request, db: DbClient, _params: RouteParams): Promise<Response> {
  const user = await requireCapability(req, db, 'site.read')
  if (user instanceof Response) return user      // 401 / 403 — return early

  const rows = await listDataRows(db, 'pages')
  return jsonResponse({ rows })
}

async function handleUpdatePages(
  req: Request,
  db: DbClient,
  _params: RouteParams,
): Promise<Response> {
  const user = await requireCapability(req, db, 'site.structure.edit')
  if (user instanceof Response) return user

  const BodySchema = Type.Object({ pages: Type.Array(Type.Unknown()), /* … */ })
  const body = await readValidatedBody(req, BodySchema)
  if (!body) return badRequest('Invalid request body')
  // … mutate via repository, return jsonResponse(…)
}
```

Conventions:

- **Require capability first**, return early on auth failure.
- **Validate body second** via TypeBox.
- **Talk to repositories third.** Handlers don't write SQL.
- **Return `jsonResponse({ … })` or an error envelope last.**
- Path matching and 404/405 discrimination are handled entirely by `runRouteTable` — individual handlers never check `req.method` or `url.pathname`.

---

## HTTP helpers

`server/http.ts` owns the small set of cross-handler helpers:

| Helper                           | Purpose                                                              |
|----------------------------------|----------------------------------------------------------------------|
| `jsonResponse(body, init?)`      | Returns a `Response` with `content-type: application/json`           |
| `readValidatedBody(req, schema)` | Parses the request body and validates it against a TypeBox schema. Returns the typed value on success, `null` on JSON parse failure or schema mismatch. Callers return `badRequest(msg)` on null. |
| `methodNotAllowed()`             | `405` with `{ error: 'Method not allowed' }`                         |
| `badRequest(message)`            | `400` with `{ error: message }`                                      |
| `setCookieHeader(res, value)`    | Appends a `Set-Cookie` header                                        |

`readValidatedBody` is the canonical body parser: it parses JSON and validates the shape against a TypeBox schema in one step, so handlers receive a fully typed value or return `badRequest` immediately.

**A stream without an end listens to `shutdownSignal`.** On `SIGTERM`, `drainRequests` (`server/shutdown.ts`) closes the listeners, aborts that signal and gives open requests up to five seconds to finish. It cannot tell an endless stream from a page that is still loading, so a handler whose response stays open until the client leaves (`server/ai/mcp/editorBridge.ts`, `server/handlers/cms/plugins/events.ts`, `subscriptions/listen` in `server/ai/mcp/transports/http.ts`) must run its cleanup on the signal. Otherwise every restart with an open admin tab takes five seconds longer. Gated by `src/__tests__/server/shutdownDrain.test.ts`.

**A reply never overtakes an upload.** `server/index.ts` passes every reply through `settleUnreadUpload(req, db)` (`server/unreadUpload.ts`), which reads whatever is left of the request body and drops it (`discardRequestBody`) before the reply goes out. A reply sent while the browser is still uploading never reaches it over HTTP/3 behind a reverse proxy (the request stays open with no response), which is every refusal decided before the body was read: not signed in, step-up required, missing capability, too large. HTTP/1.1 and HTTP/2 deliver the early reply, so the fault only shows on installs served over HTTP/3. Handlers need do nothing, with one rule: a handler that takes `req.body.getReader()` itself and stops early releases the lock (`reader.releaseLock()`, or `ZipBodyReader.release()`) instead of cancelling the stream, so the rest can be read. Nothing is buffered. A caller with a live session has the upload read to its end (bounded by `maxRequestBodySize`); anyone else's is read up to `ANONYMOUS_UNREAD_UPLOAD_LIMIT` (64 MiB) and then cancelled, so an anonymous request cannot make the server read a gigabyte. Either way the wait ends when no data arrives for 30 seconds.

### Binary helpers (`server/binary.ts`)

`server/binary.ts` provides two helpers for safely handing `Uint8Array` bytes to `Response` bodies and worker `postMessage` transfers:

| Helper                             | Purpose                                                              |
|------------------------------------|----------------------------------------------------------------------|
| `toArrayBuffer(bytes: Uint8Array)` | Copies the view's logical range into a fresh, exactly-sized `ArrayBuffer`. Required because a `Uint8Array` is only a view — its `.buffer` may be larger (pooled or sliced backing store) and resolves to `ArrayBuffer \| SharedArrayBuffer` which transfer/body slots reject. |
| `binaryResponse(bytes, init?)`     | Convenience wrapper: calls `toArrayBuffer` then wraps the result in a `new Response(...)`. Use for every "serve raw bytes" response in route handlers. |

Use `binaryResponse` whenever a route handler returns binary content (runtime assets, CSS bundles, images). Use `toArrayBuffer` when bytes must cross a worker `postMessage` boundary as a transferable.

**Error envelope.** Every CMS handler error returns `{ error: string }` and is validated client-side by `ErrorEnvelopeSchema` in `src/core/http/apiClient.ts` (re-exported from `responseSchemas.ts`). The canonical client `apiRequest` (and `readEnvelope`) extract the message via `responseErrorMessage(res, fallback)` and throw an `ApiError` carrying the HTTP status.

---

## Auth and capabilities

`server/auth/` owns the entire authentication surface.

| File              | Owns                                                                       |
|-------------------|----------------------------------------------------------------------------|
| `tokens.ts`       | Session cookie name, token hashing                                         |
| `sessions.ts`     | Session lookup, MFA gate, step-up timer                                    |
| `authz.ts`        | `requireAuthenticatedUser`, `requireCapability`, `requireAnyCapability`    |
| `capabilities.ts` | `CoreCapability` enum and per-capability membership rules                  |
| `dataAccess.ts`   | Table-family and row-ownership rules for data rows (`canReadTable`, `canSeeTableSchema`, `loadReadableTable`, `canReadDataRow`, `resolveRowAccess`, `rowVisibilityFor`), shared by the HTTP data handlers, bundle export and import, the AI read tools, and the MCP relay. A floor capability such as `content.create`, `data.export` or `data.rows.move` never says which table family a caller may open; every path that loads a table or row decides that here. Gated by `data-table-family-boundary.test.ts` |
| `lockout.ts`      | Failed-login lockout policy                                                |
| `mfa.ts`          | TOTP enrollment, verification                                              |
| `rateLimit.ts`    | Sliding-window rate limiters (sign-in, MFA, members)                       |
| `security.ts`     | `isStateChangingMethod`, `originAllowed`, `configurePublicOrigins`, `DEV_ORIGIN_ALLOWLIST`, IP stamp |
| `deviceLabel.ts`  | Device-fingerprint label for the sessions panel                            |

### The session flow

```text
Cookie: instatic_admin_session=<token>
    │
    ▼
hashSessionToken(token)
    │
    ▼
findUserBySessionHash(db, hash)
    │
    ├─→ no row              → 401 Unauthorized
    ├─→ row but MFA needed  → 401 { error: 'mfa_required' }
    └─→ row OK              → AuthUser { id, email, capabilities, ... }
```

`findUserBySessionHash` hydrates the `AuthUser` with a single `from sessions …
join users …` SELECT (the column list lives once in `USER_JOINED_COLUMNS`,
shared with the `users` repository). It then touches `sessions.last_seen_at`,
but that write is **debounced** to at most once per session per ~30s via an
in-memory tracker — the idle timeout is 30 days, so up-to-30s staleness is
irrelevant, and the hot per-request write (WAL-serialized on SQLite, a hot-row
lock on Postgres) is gone.

**Resolve the session once per request.** A handler calls exactly one of
`requireAuthenticatedUser` / `requireCapability` / `requireAnyCapability` to get
its `AuthUser`, then reuses that value for any further checks. Additional
capability checks in the same handler use the pure `userHasCapability(user, …)`
predicate rather than calling another guard, and the step-up gate takes the
already-resolved user (see below). No handler should hydrate the session twice.

### The capability gate

```ts
const user = await requireCapability(req, db, 'site.read')
if (user instanceof Response) return user   // 401 or 403 already encoded
// ... user is now AuthUser
```

`requireCapability` and `requireAnyCapability` are the only auth surfaces a handler should call. Capabilities are strings like `site.read`, `site.structure.edit`, `media.write`, `plugins.install`, `users.manage`, etc. Owner accounts get all `CORE_CAPABILITIES` automatically. The full list is in `src/core/capabilities.ts` (`@core/capabilities`); `docs/reference/capabilities.md` catalogs every one.

### Step-up auth

Sensitive actions (delete user, revoke another device, sign out all devices) gate on `requireStepUp(req, db, user, options?)`. It takes the **already-resolved `AuthUser`** — it does NOT re-authenticate — and returns `Response | null`: a 401 `{ error: 'step_up_required' }` when the window is stale, or `null` to proceed. The canonical pattern is therefore:

```ts
const user = await requireCapability(req, db, 'users.manage')
if (user instanceof Response) return user
const stepUp = await requireStepUp(req, db, user)
if (stepUp) return stepUp
// ... re-authenticated, proceed with `user`
```

This is what keeps a capability-gated sensitive write to one session lookup: the capability guard hydrates the session once, and `requireStepUp` only reads `step_up_expires_at` for that session. (Handlers with no preceding capability guard — e.g. the `/me/*` security routes — call `requireAuthenticatedUser` first to obtain `user`.)

Step-up is required by default with a 15-minute window, can be configured per user from Account -> Security, and can be disabled per user. The expiry lives on the session row as `step_up_expires_at` and is refreshed by `POST /admin/api/cms/auth/step-up`.

---

## Repositories

All SQL lives in `server/repositories/`. Each file owns one resource:

| File                       | Owns                                              |
|----------------------------|---------------------------------------------------|
| `audit.ts`                 | Audit log writes and queries                      |
| `collabDocuments.ts`       | Persisted CRDT document blobs (`collab_documents`) — the co-editing relay's durable state |
| `data/`                    | `data_tables` + `data_rows` (the universal store) |
| `fonts.ts`                 | Font assets                                       |
| `loginAttempts.ts`         | Failed-login records for lockout                  |
| `passwordResets.ts`        | Admin password reset tokens                       |
| `media.ts`                 | Media assets                                      |
| `mediaFolders.ts`          | Folder tree for media                             |
| `mediaMigration.ts`        | Migration of media between storage adapters      |
| `mediaStorageAdapters.ts`  | Registered storage backends                       |
| `pluginSchedules.ts`       | Plugin-registered scheduled jobs                  |
| `plugins.ts`               | Installed plugins + lifecycle state               |
| `publish.ts`               | Published-page roster: snapshot getters + the transactional publish write (orchestration lives in `server/publish/publishSite.ts`) |
| `roles.ts`                 | System and custom roles                           |
| `rowWriteEvents.ts`        | In-process out-of-relay write notifications (repositories notify; the collab relay resets affected docs) |
| `runtimeAsset.ts`          | Published runtime assets (JS, CSS, fonts)         |
| `sessions.ts`              | User sessions                                     |
| `setup.ts`                 | Setup wizard state (`isSetup`, first-run owner)   |
| `site.ts`                  | The single site shell row                         |
| `syncSequence.ts`          | Site-global sync sequence counter (multi-admin sync substrate — stamped on every row the site-document save writes or deletes, and on the shell only when its content changed; the save's conflict check compares client base seqs against these inside the transaction) |
| `userPreferences.ts`       | Per-user editor preferences                       |
| `users.ts`                 | Users + auth fields                               |

### Repository rules

1. **Repositories are dialect-naive.** They use ANSI-standard SQL only. The five Postgres-isms (`now()` in DML, `::int`, `::jsonb`, `any($N::...)`, `distinct on`) are banned in any file that imports `DbClient`. Gated by `db-postgres-isms.test.ts`.

2. **JSON columns end in `_json`.** The SQLite adapter auto-parses `*_json` strings on read and auto-stringifies plain objects on write — so repository code does the same `${jsObject}` interpolation regardless of dialect. Gated by `db-json-column-naming.test.ts`. See [docs/reference/database-dialects.md](reference/database-dialects.md).

3. **Repositories return typed rows.** Use `Row` generics on `db<Row>` calls so handlers don't `as Foo` results.

4. **Repositories validate persisted JSON.** Anything read from a `*_json` column passes through a TypeBox schema (e.g. `validateSite` for the site shell). The DB is not a trusted source — a previous migration or external tool may have written garbage.

5. **Transactions.** `db.transaction(async (tx) => { ... })` wraps a callback in a transaction. The callback receives a `DbClient` that scopes its queries to the transaction. Use it whenever a single request mutates multiple rows that must be consistent (e.g. batch upsert of pages).

---

## The `DbClient` interface

`server/db/client.ts`:

```ts
export type Dialect = 'postgres' | 'sqlite'

export interface DbClient {
  <Row = Record<string, unknown>>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<DbResult<Row>>
  unsafe<Row>(sql: string, params?: unknown[]): Promise<DbResult<Row>>
  transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T>
  withDedicatedConnection<T>(fn: (connection: DbClient) => Promise<T>): Promise<T>
  readonly dialect: Dialect
}

export interface DbResult<Row> {
  rows: Row[]
  rowCount: number
}
```

`DbClient` is callable as a tagged template:

```ts
const { rows } = await db<{ id: string }>`select id from users where email = ${email}`
```

Interpolations are bound as parameters in both dialects (`$1, $2, …` on PG; `?` on SQLite). The SQLite adapter additionally converts plain objects and arrays to JSON strings at bind time, so:

```ts
await db`insert into site (id, settings_json) values (${id}, ${settings})`
//                                                             ▲
//                                            JS object becomes JSON in SQLite, JSONB in PG
```

Same code, both engines.

### The two adapters

- **`server/db/postgres.ts`** wraps `Bun.sql` (native Bun Postgres client). `rowCount` is read from `result.count` (Bun's CommandComplete affected-row count) rather than `result.length`, which is always 0 for non-RETURNING writes.
- **`server/db/sqlite.ts`** wraps `bun:sqlite`, with five custom behaviors:
  1. `toBindable(value)` converts JS values (objects, dates, booleans, `Uint8Array`) to SQLite-bindable types.
  2. On read, any column ending in `_json` whose value is a non-empty string is auto-`JSON.parse`d.
  3. On read, any column ending in `_at` holding SQLite's `YYYY-MM-DD HH:MM:SS` stamp is rewritten to ISO 8601 UTC. Repositories bind `nowIso()` rather than stamping with `current_timestamp`, so only three legacy DDL defaults can still write that shape; V8 would otherwise parse it as local time.
  4. On boot, PRAGMAs are set: `journal_mode = WAL`, `foreign_keys = ON`, `synchronous = NORMAL`, `busy_timeout = 5000`.
  5. Transaction serialization: concurrent `db.transaction()` calls are queued via a promise chain so `BEGIN` is never issued while another transaction is open on the single shared connection. This prevents "cannot start a transaction within a transaction" errors when transaction callbacks `await` async work.

Both adapters return the same `DbResult<Row>` shape, so callers never branch on dialect.

### Migrations

`server/db/migrations-pg.ts` and `server/db/migrations-sqlite.ts` hold the per-dialect migration list. Each migration is `{ id, label, statements: string[] }`. The two lists must have **identical IDs in the same order** — gated by `migration-parity.test.ts`. The PG version uses `jsonb`, `timestamptz`, `bigint`, `boolean`, `distinct on`; the SQLite version uses `text`, `text`, `integer`, `integer`, and window-function rewrites.

`server/db/runMigrations.ts` runs the migrations idempotently at boot, tracking applied IDs in a `_migrations` table.

See [docs/reference/database-dialects.md](reference/database-dialects.md) for the full rules.

### HA leader election

`server/db/advisoryLock.ts` owns the shared Postgres advisory-lock primitive used by every recurring tick loop:

```ts
await withSchedulerLeaderLock(db, LOCK_KEY, '[my-scheduler]', async () => {
  // Only one instance runs this body per tick.
})
```

`withSchedulerLeaderLock` issues `pg_try_advisory_lock(lockKey)`, which takes the lock immediately or not at all. If this instance wins, it runs `fn` and releases the lock in a `finally` block. If another instance holds the lock, it returns `undefined` and the body is skipped.

**The lock runs on its own connection.** A session advisory lock belongs to the connection that took it, and only that connection can release it. Both statements therefore go through `db.withDedicatedConnection(...)`, which opens one connection outside the pool for the tick and closes it afterwards. Never issue `pg_try_advisory_lock` / `pg_advisory_unlock` on the pooled client: the unlock can reach another connection, return `false`, and leave the lock held until the server restarts. The body's own queries still use the pool, and no transaction is open around it.

Each running tick costs one extra Postgres connection per scheduler, so leave room for two per instance in `max_connections`.

Failures are visible:

- **Postgres cannot be asked for the lock:** the call rejects, the body does not run, and the tick loop logs `tick failed`. An error never makes an instance the leader.
- **The unlock throws or returns `false`** (the connection was lost mid-tick): logged with the caller's prefix. Closing the connection ends the session, so the lock is freed either way.

Each tick loop passes its own distinct `lockKey` so the plugin scheduler and the publish scheduler don't contend with each other. On SQLite (`db.dialect === 'sqlite'`, single-instance by definition) there is no lock and the body always runs.

The lock is **released between ticks**, so a crashed leader hands off naturally at the next interval. Tested by `server/db/__tests__/advisoryLock.test.ts` (unit, with a fake DbClient), `src/__tests__/server/schedulerLeaderLockPostgres.test.ts` (two pools on a real Postgres, when `INSTATIC_TEST_POSTGRES_URL` is set) and `server/__tests__/schedulers-advisory-lock.test.ts` (integration, against a real SQLite client).

---

## Publishing pipeline

Three-layer model: **static-by-default, dynamic-by-auto-detection**.

- **Layer A — static-to-disk.** **Every** page is baked at publish time. A fully-static page (no dynamic modules, no request-dependent bindings/loop sources, no VC refs to dynamic VCs) bakes a complete document; a page with dynamic nodes bakes its static **shell** with `<instatic-hole>` placeholders (the dynamic nodes are Layer C holes). HTML is written to `uploads/published/current/<route>.html`, and the CSS bundles (`/_instatic/css/…`) and runtime JS (`/_instatic/assets/…`) are baked into the same slot. The visitor router reads all of these directly off disk (`readArtefact` / `readStaticAsset`) — **a published page never touches the DB for HTML, CSS, or JS.** TTFB ≤ 1.5 ms.
- **Layer B — in-memory LRU.** Requests with real loop-pagination query params (`loop_<nodeId>_page`) bypass the disk fast-path and render live, memoised by `(urlPath, canonicalQuery)`. Junk params collapse to the empty canonical query and still hit Layer A. Single-flight. Every publish bumps `publishVersion` so the entire cache evicts lazily. The version is captured at render start — if a publish lands before the factory resolves, the result is returned to the caller but not stored; the next request re-renders against the fresh snapshot.
- **Layer C — server islands ("holes").** When `findDynamicNodeIds(...)` classifies a node as dynamic (module flagged `dynamic: true`, or its bindings/loop source declare `requestDependent: true` / `perVisitor: true`, or it's a VC ref to a dynamic VC), the publisher emits a `<instatic-hole>` placeholder with an optional `staticPlaceholder(props)` skeleton. A ~1.1 KB `IntersectionObserver` runtime fetches `/_instatic/hole/<nodeId>?v=<snapshotHash>&u=<page-url>` lazily as the placeholder enters the viewport, forwarding the originating page path/query into the fragment render. **The hole fragment is the only request that reads the DB for an otherwise-static page.** Shared hole responses are cached via Layer B's LRU; per-visitor holes bypass it with `Cache-Control: no-store`.

Authors don't toggle anything. `src/core/publisher/dynamicDetection.ts:findDynamicNodeIds` is backed by the single walker that powers Layer A's shell-vs-complete bake and Layer C's placeholder emission. The rules live in exactly one file.

```text
                            on publish
                                ↓
            publishDraftSite / publishDataRow
                                │
              ├── write SiteDocument once → site_snapshots
              │     (page versions reference it via site_snapshot_id)
              ├── for each page (complete doc, or static shell with <instatic-hole>):
              │     publishPage + applyPublishedHtmlPipeline
              │     writeArtefact(inactiveSlot, urlPath, html)
              ├── bake every published data-row route into the same slot
              │     (bakeDataRows.ts — entry-template render, same pipeline)
              ├── bake CSS bundles + runtime JS → writeStaticAsset(inactiveSlot)
              ├── swapSlot — atomic symlink rename of uploads/published/current
              └── bumpPublishVersion() — Layer B cache evicts lazily

                          on visitor request
                                ↓
            server/router.ts → tryServePublicRoute
                                ↓
                  renderPublicResolution(db, url, uploadsDir)
                                │
       ┌────────────────────────┼────────────────────────────┐
       ▼                        ▼                            ▼
  Layer A disk           resolvePublicRoute             (page contains holes)
  readArtefact            page / row / redirect          /_instatic/hole/<id>?v=<ver>&u=<url>
  (only if no ?           / not-found                    handled by
  query string)                  │                       server/handlers/cms/hole.ts
       │                  ┌──────┴───────┐                     │
   hit → stream    redirect → 301  page/row → Layer B          ▼
                                          getOrRender         render one node
                                          (LRU + single-      cached in Layer B
                                           flight + version)
```

Server-side publishing helpers live in `server/publish/`:

| File                              | Role                                                                |
|-----------------------------------|---------------------------------------------------------------------|
| `publicRouter.ts`                 | Visitor URL → resolution → Response. Composes Layer A disk-read + Layer B cache. Single entry for every visitor HTML request. |
| `staticArtefact.ts`               | Layer A. Two-slot symlink swap (`current → slot-{a,b}`), atomic per-file `tmp + rename`, slot-aware read/write/purge. |
| `renderCache.ts`                  | Layer B. Bounded LRU keyed by `(urlPath, canonicalQuery)`, entries versioned. Single-flight on cache miss. `bumpPublishVersion()` invalidates lazily; version captured at render start so mid-flight publishes discard without caching stale HTML. |
| `holeRuntime.ts`                  | Layer C client-side runtime (~1.1 KB). Exports `runInstaticHoleRuntime` (TS source), `HOLE_RUNTIME_JS` (IIFE-serialized for browser delivery) and `HOLE_RUNTIME_VERSION` (its content hash, the `?v=` on the runtime's script tag). |
| `loopRuntime.ts`                  | Infinite-loop client runtime. Exports `LOOP_RUNTIME_JS` and `LOOP_RUNTIME_VERSION` (its content hash, the `?v=` on the runtime's script tag). |
| `assetVersion.ts`                 | `assetContentVersion(body)` (the `?v=` content hash) and `serveVersionedScript`, the response rule shared by `/_instatic/module-js/<id>.js`, `/_instatic/hole-runtime.js` and `/_instatic/assets/loop-runtime.js`: `public, max-age=3600` only when `?v=` names the body served, `no-cache` otherwise, with `ETag: "<contentHash>"` on both and `304 Not Modified` when `If-None-Match` names it. `uploadedAssetCacheControl` applies the same rule to a plugin's own frontend files under `/uploads/plugins/`, checking `?v=` against the file on disk. |
| `publishSite.ts`                  | Full-site publish orchestrator (`publishDraftSite`): phase-1 builds, the short `persistSitePublish` transaction, Layer A bake + slot swap, Layer B bump. |
| `publishRow.ts`                   | Per-row publish orchestrator (`publishDataRow`) + `retractDataRowArtefacts`: page rows use the site pipeline with published shared resources and just the selected draft; other rows use an in-place artefact update and Layer B bump. Both also drop the baked pages that loop over the row's table. |
| `loopArtefacts.ts`                | `removeArtefactsLoopingOverTable`: removes from the active slot every baked route whose render tree loops over a table, so listings follow row changes without a site publish. |
| `publicRenderer.ts`               | `renderPublishedSnapshot`, `renderPublishedDataRowTemplate` — snapshot-aware wrappers around `publishPage`. |
| `publishedHtmlPipeline.ts`        | Plugin frontend-asset injection + `publish.html` filter chain. Runs at publish time for every baked page (complete doc or hole shell); also runs in the Layer B factory for query-string / live renders (cached). |
| `siteCssBundle.ts`                | Per-site reset / framework / style CSS bundles (hashed filenames).  |
| `republish.ts`                    | Bulk re-publish (after a settings change touches all pages).        |
| `publishScheduler.ts`             | Scheduled publish jobs.                                             |
| `frontendInjections.ts`           | Plugin-contributed frontend scripts injected into published HTML.   |
| `canvasStylesheets.ts`            | The stylesheet share of that plan, as CSS text for the editor canvas. |
| `mediaPresentation.ts`            | `<picture>` / `<img srcset>` materialization at publish time.       |
| `mediaPrefetch.ts`, `loopPrefetch.ts` | Pre-warm caches needed by published pages.                      |
| `runtime/packageServer.ts`        | Serve per-site `bun install` workspace under `/_instatic/runtime/cache/`. |

Plus the hole endpoint at `server/handlers/cms/hole.ts` — registered in the router BEFORE `tryServePublicRoute` so `/_instatic/hole/*` requests never fall through to slug resolution.

Published pages are HTML plus up to four hashed CSS bundles (`reset`, `framework`, `style`, `userStyles`). The ONLY first-party client script for ordinary static pages is the Layer C hole runtime, and it's injected ONLY on pages that contain at least one `<instatic-hole>`. Fully-static pages ship zero first-party JS from us. Plugins and modules can inject explicit frontend assets through the documented runtime channels.

For the full design including invariants, atomic-publish protocol, and the auto-detection rules, see [docs/features/publisher.md](features/publisher.md).

---

## Plugin runtime

Plugins ship as zip packages with a `plugin.json` manifest. The host:

1. **Installs** the package (unzips into `uploads/plugins/<id>/<version>/`) — `server/plugins/package.ts`.
2. **Validates** the manifest and scans the bundled JS for forbidden sandbox-incompatible patterns — `assertSandboxSafe` in `package.ts` + `parsePluginManifest` in `src/core/plugins/manifest.ts`.
3. **Activates** the plugin at boot or on user action — `server/plugins/runtime.ts`. Activation asks the per-plugin worker pool (`server/plugins/host/workerPool.ts`) to load the server entrypoint into a QuickJS-WASM VM (`server/plugins/pluginWorker.ts`, `server/plugins/quickjs/vm.ts`) and runs its `activate(api)` lifecycle hook.
4. **Routes** plugin-registered HTTP routes through `/admin/api/cms/plugins/<id>/runtime/…` (handled by `handleRuntimeRoutes`).
5. **Brokers** the SDK boundary — `api.cms.routes.*`, `api.cms.storage.*`, `api.cms.hooks.*`, `api.cms.loops.*`, `api.cms.settings.*`, `api.cms.schedule.*`. The SDK shape is defined in `src/core/plugin-sdk/`.

The sandbox has **no host access** — no Node, no Bun, no file system, no env vars, no network unless `network.outbound` permission + `networkAllowedHosts` allowlist is granted.

Sandbox invariants are gated by `src/__tests__/architecture/plugin-sandbox-invariants.test.ts`. Module packs (plugin canvas modules) run in `src/core/plugins/quickjs/modulePackVm.ts`, both here and in the browser editor.

See [docs/features/plugin-system.md](features/plugin-system.md) for the full feature doc.

---

## Static serving

Three static handlers, in order:

| Handler                | Owns                                                                  |
|------------------------|-----------------------------------------------------------------------|
| `tryServeStaticAsset`  | `/assets/*` from `dist/` (Vite-built admin SPA assets)                |
| `tryServeUpload`       | `/uploads/*` from `uploadsDir` with `hardenUploadResponse` (nosniff, attachment for non-inert MIMEs, CORS for plugin bundles) |
| `tryServeAdminApp`     | `/admin/*` — serves the admin shell from `dist/index.html` with path-specific injections (see below) |

`server/static.ts` owns all three. Key behaviors:

- **Range requests** are honored for media (`Range: bytes=...`).
- **Conditional GET** via `If-None-Match` / `If-Modified-Since` is honored.
- **MIME-type allowlist** (`INERT_UPLOAD_MIMES`) — non-allowlisted uploads get `Content-Disposition: attachment` so they can't be top-level navigated and rendered as HTML on the admin origin.
- **Plugin bundles** (`/uploads/plugins/*`) get `Access-Control-Allow-Origin: *` because the editor preview iframe loads them from an opaque origin (`sandbox="allow-scripts"` without `allow-same-origin`).
- **Admin shell path-specific serving** (`serveAdminApp`): the two visitor paths inject different content into the shell HTML to minimize perceived load time:
  - **Unauthenticated** (no session cookie): injects a styled login skeleton into `<div id="root">` and a `BOOT_API_KICKOFF` inline script that fires `setupStatus`, `/me`, and `publicSite` fetches at HTML-parse time. FCP shifts from ~400 ms (React mount) to ~DCL (~50 ms), and `useAdminBoot` finds pre-resolved promises instead of waiting for `useEffect`.
  - **Authenticated**: keeps the existing spinner shell, but injects `BOOT_API_KICKOFF`, an `__instaticAuthed = 1` flag (lets `main.tsx` skip the post-Suspense concurrent re-render delay), and `<link rel="modulepreload">` hints for the authenticated shell chunk (`AuthenticatedAdmin-*.js`). Only the shell chunk is preloaded here; workspace-page pre-warming is handled in `AuthenticatedAdmin` via `requestIdleCallback` after first paint.

---

## Adding a new endpoint

1. **Pick the right layer.**
   - CMS resource (e.g. `/admin/api/cms/feature`) → new handler file such as `server/handlers/cms/<feature>.ts`, register in `server/handlers/cms/index.ts`.
   - Top-level (e.g. `/_instatic/something`) → new `tryServeX` in `server/router.ts`, add to the `routes` array in the right order.

2. **Write the handler.** Require capability → validate body → call repository → return `jsonResponse`. One function per route. Add a `Route` entry to the group's `ROUTES` table; path matching and 404/405 discrimination are handled by `runRouteTable` — do not hand-roll `if (url.pathname !== ...)` or `return methodNotAllowed()` in the handler itself. Parameterised paths use a `RegExp` with named capture groups; the dispatcher decodes each captured value once.

3. **If new SQL is needed,** add the function to the matching `server/repositories/<resource>.ts`. Do not write SQL inside the handler.

4. **If new persisted shape is involved,** add the migration to both `migrations-pg.ts` and `migrations-sqlite.ts` with the same ID. JSON columns end in `_json`. Run `bun test src/__tests__/architecture/migration-parity.test.ts` and `db-json-column-naming.test.ts` to confirm.

5. **If client-side calls the endpoint,** add a TypeBox response schema (in `src/core/persistence/responseSchemas.ts` for CMS endpoints, or alongside the caller) and fetch via the canonical `apiRequest(path, { schema })` from `@core/http`. Persistence-layer functions that inject their own `fetch` validate via `readEnvelope`.

---

## Adding a new repository

1. Create `server/repositories/<resource>.ts`. Export typed functions: `listX`, `getX(id)`, `createX(...)`, `updateX(id, patch)`, `deleteX(id)`.
2. Use ANSI-standard SQL only. No Postgres-isms.
3. JSON columns must end in `_json`. Interpolate plain JS objects via `${obj}` — both adapters handle the conversion.
4. Use `db.transaction(async (tx) => ...)` for multi-row writes that must be atomic.
5. Validate any JSON read from disk with a TypeBox schema before returning it.

---

## Error handling

- **Server logs** use the prefix `console.error('[<module>]', err)` — e.g. `'[router] adapter "<id>" getReadUrl failed:'`, `'[server] Unhandled request error:'`.
- **Domain errors** are typed `Error` subclasses with a `path` (or similar) field — e.g. `SiteValidationError`, `VisualComponentNameError`. Add a typed class when callers need to distinguish causes.
- **Generic `throw new Error(...)`** is fine for "this should never happen" invariants.
- **Never echo raw error messages to the client.** The top-level catch in `server/index.ts` returns a generic 500. Handlers return `{ error: <safe message> }`.
- **When a failure is the author's to fix, catch it before the generic 500.** That catch is deliberately silent, so a failure a person could act on has to be intercepted first. `RuntimeScriptBuildError` (`server/publish/runtime/buildError.ts`) is the worked example: a script importing an undeclared package used to surface as a bare "Internal server error" while the package name and file sat in the server log. It carries the structured `SiteRuntimeDiagnostic[]`, formats them with `path:line:column`, and the publish handler answers `422` with that message. Everything else still falls through to the 500.
- **`catch (err)` → client error string:** use `getErrorMessage(err, 'fallback message')` from `src/core/utils/errorMessage.ts`. The hand-rolled `err instanceof Error ? err.message : 'fallback'` pattern is forbidden because it surfaces a blank string for `new Error('')` — `getErrorMessage` falls back when the message is empty or whitespace-only.

See [docs/reference/typebox-patterns.md](reference/typebox-patterns.md) for boundary validation patterns.

---

## Related

- [docs/architecture.md](architecture.md) — system overview
- [docs/editor.md](editor.md) — what the admin / editor frontends do
- [docs/features/plugin-system.md](features/plugin-system.md) — plugin runtime details
- [docs/reference/database-dialects.md](reference/database-dialects.md) — PG vs SQLite rules
- [docs/reference/typebox-patterns.md](reference/typebox-patterns.md) — boundary validation
- Source-of-truth files:
  - `server/index.ts` — entrypoint and boot
  - `server/router.ts` — request dispatch
  - `server/http.ts` — JSON / error HTTP helpers
  - `server/binary.ts` — binary response helpers (`toArrayBuffer`, `binaryResponse`)
  - `src/core/utils/errorMessage.ts` — `getErrorMessage(err, fallback)` canonical catch-block extractor
  - `server/handlers/cms/index.ts` — CMS dispatcher
  - `server/handlers/cms/routeTable.ts` — shared `runRouteTable` dispatcher (404-vs-405 rule, named param decoding)
  - `server/auth/authz.ts` — `requireCapability` and friends
  - `server/db/client.ts` — `DbClient` interface
  - `server/db/index.ts` — adapter selection
  - `server/db/postgres.ts`, `server/db/sqlite.ts` — adapters
  - `server/db/migrations-pg.ts`, `server/db/migrations-sqlite.ts` — schemas
- Gate tests:
  - `src/__tests__/architecture/db-postgres-isms.test.ts`
  - `src/__tests__/architecture/db-json-column-naming.test.ts`
  - `src/__tests__/architecture/migration-parity.test.ts`
  - `src/__tests__/architecture/cms-handlers-capability-gated.test.ts` — every file under `server/handlers/cms/` calls an auth guard; allowlist entries carry explicit justifications
  - `src/__tests__/architecture/ai-handlers-capability-gated.test.ts`
  - `src/__tests__/architecture/ai-driver-isolation.test.ts`
  - `src/__tests__/architecture/plugin-sandbox-invariants.test.ts`
  - `src/__tests__/server/routeTable.test.ts` — unit coverage of `runRouteTable`: dispatch, named params, 405 vs null, extra context forwarding, real-world patterns (data rows, plugins)
