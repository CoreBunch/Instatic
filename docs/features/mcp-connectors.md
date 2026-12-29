# MCP connections

MCP connections let external AI clients operate an Instatic instance through the [Model Context Protocol](https://modelcontextprotocol.io). Instatic is the MCP server: clients list its capability-filtered tools, run headless reads, relay editing tools to the connection owner's open workspace, and explicitly publish completed drafts.

In the AI workspace, **API** configures the model providers Instatic calls. **MCP** manages external clients that connect to Instatic.

**MCP is not a headless editing API.** A client can list and read content, upload media, and publish with no browser involved, but every tool that edits a page, a style, or a content document runs in the connection owner's open Site editor or Content workspace. An agent left to edit a site unattended will fail on its first edit until the owner opens that workspace in a browser, signed in as themselves. Both setup panels on the MCP tab say so (`OpenWorkspaceNote` in `src/admin/pages/ai/tabs/McpTab.tsx`), each browser tool's description repeats it, and the error a client gets with no workspace open names the workspace to open. See "Tool execution model" for why.

The wire server uses the stable split `@modelcontextprotocol/server` v2 package. That dependency remains allowed only under `server/ai/mcp/`; provider drivers continue to use their direct REST implementations.

## Connection modes

The UI exposes two credential lifecycles instead of a cosmetic local/remote switch:

| Mode | Intended client | Authentication | Lifecycle |
|---|---|---|---|
| Hosted OAuth | Claude custom connectors and other remote MCP clients | OAuth authorization code with S256 PKCE | The client discovers the authorization server, dynamically registers, and sends the user to Instatic for consent. Access tokens last up to one hour; refresh tokens rotate; the grant expires after 90 days. |
| Personal access token | Claude Code, Codex, Cursor, local bridges, and clients that accept an explicit header | `Authorization: Bearer imcp_pat_…` | Created after step-up authentication, shown once, scoped to selected capabilities, configurable expiry, independently revocable. |

Both modes resolve to the same persistent connection grant and the same `toolAllowedForCapabilities` gate. OAuth does not create a wider tool path.

Every MCP request re-reads the connection owner's account in `server/ai/mcp/auth.ts`. The owner must be active, not deleted, and still hold `ai.chat`. Effective tool permissions are the intersection of the stored connection grant and the owner's current role capabilities. Role changes cannot preserve removed permissions or expand the connection beyond its original grant.

Suspended or deleted accounts also cannot exchange pending authorization codes or rotate refresh tokens (`server/ai/mcp/oauth/store.ts`); the token endpoint returns `invalid_grant`. Account suspension is an access block, not permanent credential revocation: reactivating the account permits otherwise valid credentials again. Revoke/disconnect the connection when permanent invalidation is required. Requests already authorized before suspension are not cancelled.

The MCP endpoint is always:

```text
https://<your-host>/_instatic/mcp
```

Hosted clients run in their provider's infrastructure. They cannot reach `localhost`, a private LAN address, or an HTTP-only deployment. The MCP tab detects this and warns until Instatic's canonical public origin is HTTPS.

## Wire protocol

The endpoint uses the official v2 `createMcpHandler` Web-standard entry and serves stable MCP `2026-07-28`. That revision is stateless at the protocol layer:

- clients probe capabilities with `server/discover`; there is no modern `initialize` / `notifications/initialized` handshake;
- every request carries `MCP-Protocol-Version: 2026-07-28`, the required `Mcp-Method` routing header, and `Mcp-Name` when the operation addresses a named tool/resource/prompt;
- the request's `params._meta` carries the protocol version, client identity, and client capabilities;
- the endpoint never creates or returns `Mcp-Session-Id` for modern requests.

The same handler keeps the SDK's `legacy: 'stateless'` fallback enabled. Clients speaking a 2025-era revision may still send an `initialize` request and then make independent authenticated POSTs, but no protocol session is created. This compatibility path can be removed when supported clients have all migrated.

Every request is bearer-authenticated before the SDK dispatches it. Browser-originated requests are also checked against Instatic's configured public-origin policy before authentication or dispatch; requests without `Origin` remain valid for native and server-to-server MCP clients.

See the official [TypeScript SDK v2 migration guide](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/migration/support-2026-07-28.md), [stable MCP 2026-07-28 specification](https://modelcontextprotocol.io/specification/2026-07-28), and [release changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog) for the wire revision.

## Hosted OAuth flow

Instatic implements the MCP authorization-server surface directly:

| Endpoint | Purpose |
|---|---|
| `/.well-known/oauth-protected-resource` | RFC 9728 protected-resource metadata for the MCP resource. |
| `/.well-known/oauth-protected-resource/_instatic/mcp` | Path-aware protected-resource discovery alias. |
| `/.well-known/oauth-authorization-server` | Authorization-server metadata. |
| `/_instatic/oauth/register` | Dynamic client registration for public clients. |
| `/admin/ai/oauth/authorize` | Signed-in consent screen. The client details and permission groups scroll above a persistent footer with the selection count, bulk toggle, and authorization decisions. |
| `/_instatic/oauth/token` | Form-encoded authorization-code and refresh-token exchange. |

The issuer, the `resource` value, and every URL in these documents come from the configured public origin (`PUBLIC_ORIGIN`, auto-detected from `RENDER_EXTERNAL_URL` / `RAILWAY_PUBLIC_DOMAIN` on Render and Railway), never from the inbound `Host` header. Remote OAuth connectors therefore require `PUBLIC_ORIGIN`. Without it, both discovery endpoints answer `503` with `{ "error": "MCP OAuth needs PUBLIC_ORIGIN to be configured for this deployment." }`, the token endpoint answers `503` with `temporarily_unavailable`, the `401` challenge on `/_instatic/mcp` carries `scope="mcp"` but no `resource_metadata`, and OAuth access tokens do not authenticate. Personal access tokens keep working. Requests addressed to a loopback host (`localhost`, `127.0.0.1`, `::1`) are exempt and use their own origin so local development keeps working; the server warns at boot when no public origin is configured.

The authorization sequence is:

```text
Hosted MCP client
  → reads protected-resource and authorization-server metadata
  → dynamically registers its exact callback URI
  → opens /admin/ai/oauth/authorize with resource + state + S256 challenge
  → user signs in, reviews the client, selects capabilities, and completes step-up
  → Instatic redirects a one-time code to the registered callback
  → client exchanges code + verifier for opaque access and refresh tokens
  → client calls /_instatic/mcp with the access token
```

Security properties:

- Public clients only: no generated client secret is required or stored.
- Redirect URIs are registered exactly. HTTPS is required except for HTTP loopback callbacks used by native clients. On a loopback IP literal (`127.0.0.1`, `[::1]`) the port is ignored when a request is matched to the registered callback (RFC 8252 §7.3), since a native app listens on whatever port it is given; host, path and query must still match, and `localhost` gets no such exception.
- Authorization codes expire after five minutes, are stored only as SHA-256 hashes, and can be consumed once.
- S256 PKCE, exact client id, callback, and MCP `resource` binding are checked during exchange. A code works once. Presenting it again before it expires revokes the connection it created, with every token already issued from it; the request only has to name the code's client id, which is public, so the five-minute lifetime is what bounds this. An expired code presented again is refused with `invalid_grant` and changes nothing.
- OAuth access tokens are opaque, stored only as hashes, bound to the exact MCP resource, and expire after at most one hour.
- Refresh tokens rotate on every use. Reuse of a rotated token revokes the connection and all of its tokens.
- OAuth grants expire after 90 days. Disconnecting the connection immediately invalidates its access and refresh tokens.
- The consent API requires `ai.providers.manage`; approval also requires a fresh step-up window. The approver cannot delegate a capability they do not hold.
- Dynamic-registration client names are self-declared. The consent screen surfaces the exact callback and tells the approver to verify that they initiated the request and recognize the address.
- The client-supplied `state` value is round-tripped on success and denial. Redirects are generated only from the callback already registered for that client.

### Claude Desktop / Claude custom connector

1. Deploy Instatic at a public HTTPS origin and set `PUBLIC_ORIGIN` to it (auto-detected on Render and Railway). The OAuth issuer is built only from this value.
2. In Instatic, open **AI → MCP** and copy the **Remote MCP URL**.
3. In Claude, open **Settings → Connectors**, add a custom connector, choose a name, and paste the URL.
4. Leave **OAuth Client ID** and **OAuth Client Secret** empty. Claude can dynamically register as a public PKCE client.
5. Choose **Connect**. The browser returns to Instatic, where the user selects capabilities and approves the connection.

The resulting OAuth connection appears automatically under **Authorized connections**. No Instatic token is copied into Claude.

## Personal access tokens

In **AI → MCP**, choose **Create access token**, name the device/client, choose an expiry and capabilities, then complete step-up. The plaintext `imcp_pat_…` token is returned once; only its SHA-256 hash is stored.

Claude Code example:

```sh
claude mcp add instatic --transport http http://localhost:3000/_instatic/mcp \
  --header "Authorization: Bearer imcp_pat_…"
```

Claude Desktop can also reach a local server through a local stdio bridge. The UI generates a ready-to-copy `mcp-remote` configuration that keeps the token in an environment variable instead of embedding it in the command arguments.

Personal tokens are deliberately not the hosted-connector setup path. The hosted Claude connector form does not provide a general custom-header field, and a cloud-hosted connector cannot reach a local-only endpoint.

## Architecture

```text
MCP client
  │ Streamable HTTP + OAuth/PAT bearer
  ▼
server/router.ts
  ├─ OAuth metadata / registration / token endpoints
  └─ /_instatic/mcp
       ▼
server/ai/mcp/auth.ts
  bearer → OAuth access token or personal token → connection capability set
       ▼
server/ai/mcp/server.ts + registry.ts
  capability-filtered MCP tools
       ▼
executeAiTool(...) / live editor bridge
  ├─ repositories and publisher for headless tools
  └─ connection owner's open Site or Content workspace for browser tools
```

### Module layout

The OAuth protocol itself is not MCP's own. `server/oauth/` holds what every authorization server in this process shares, and MCP is one realm on top of it:

| Shared module | Responsibility |
|---|---|
| `server/oauth/protocol.ts` | Where an issuer origin may come from (configured public origin, loopback fallback, otherwise none), PKCE validation, which redirect URIs may be registered, matching a request to them, safe callback generation. |
| `server/oauth/secrets.ts` | Opaque token generation, one-way hashing, the PKCE challenge. |
| `server/oauth/grants.ts` | Code exchange and refresh rotation with reuse detection, written against a `GrantStore` a realm supplies. It names no table. |
| `server/oauth/dpop.ts` | Proof of possession (DPoP, RFC 9449): verifies a proof and returns the key's thumbprint. A realm whose grants can be bound to a key passes `dpopEndpoint` to the token endpoint, returns `keyThumbprint` from its store, and implements the store's two optional methods: `keyShownAtExchange` (bind an unbound grant to the key proven at the code exchange) and `revokeGrantTokens` (which enables the 60-second retry of a refresh whose answer was lost, for bound grants only). MCP does none of this: its grants are never bound, and reuse of a rotated refresh token always revokes the connection. See [`members.md`](members.md) → "Device keys". |
| `server/oauth/tokenEndpoint.ts` | The token endpoint for public clients: parsing, the two grants, protocol-shaped errors, rate limiting. |

The MCP files under `server/ai/mcp/`:

| Module | Responsibility |
|---|---|
| `paths.ts` | Canonical MCP, OAuth, metadata, and consent paths. |
| `oauth/protocol.ts` | The MCP issuer, resource and endpoint URLs, the 503 issuer-unavailable response, supported scopes, and the remote-endpoint check. |
| `oauth/schemas.ts` | TypeBox schemas for dynamic registration and form/query parsing. |
| `oauth/handler.ts` | Public metadata, dynamic registration, and token endpoints with protocol-shaped errors and rate limits. |
| `oauth/store.ts` | Registered clients, hashed one-time codes, resource-bound access lookup, and `mcpOAuthRealm`: this server's token prefixes, lifetimes, scopes and rows, handed to the shared grant logic. |
| `handlers/oauthAuthorization.ts` | Admin-session consent read/decision API, capability floor, and step-up gate. |
| `handlers/management.ts` | Connection overview, personal-token creation, and revoke/disconnect. |
| `connectors/store.ts` | Persistent connection grant and the token-free `toConnectionView` projection. |
| `connectors/token.ts` | Personal access token generation. |
| `auth.ts` | Resolves OAuth access tokens or personal tokens to `{ connectorId, userId, capabilities }`; returns a discovery-aware 401 otherwise. |
| `contentAuthorization.ts` | Every relayed content tool has a rule here (a document rule or a collection rule); a tool without one is refused. Before a tool is relayed to the browser, resolves the target row or table through `server/auth/dataAccess.ts` with the connection's own identity and capabilities (table family plus own-vs-any ownership), so the owner's admin cookie cannot widen the delegated grant. A status change to `published` or `scheduled` needs the publish right on the entry; back to `draft` or `unpublished` needs the edit right, as on the HTTP routes. |
| `siteAuthorization.ts` | The same for relayed site tools: every one is listed, and an unlisted one is refused. Where the tool's `requiredCapabilities` cover all it can do, nothing more is checked. Where it depends on the input, the input is held to the categories of a save (`server/writePolicy/`), against the draft of the branch the workspace has open: a `<style>` block or a class the site does not have yet needs `site.style.edit`, each node prop needs the capability of its category, a prop or class change on a node inside a component needs `site.structure.edit`, new text in an existing code file needs `site.style.edit`, and a new or changed package needs `runtime.dependencies`. |
| `transports/http.ts` | Authenticated, Origin-validated `createMcpHandler` entry for MCP 2026-07-28 plus the stateless 2025 fallback. |
| `server.ts` / `registry.ts` | Low-level SDK server, TypeBox input schemas, catalog deduplication, and capability filtering. |
| `editorBridge.ts` | Per-user, per-scope live workspace bridge. Tool requests are delivered **serially** (the next is pushed only once the previous settles, matching the editor's one-at-a-time execution), so each call's 90s timeout measures the editor's actual work, not time queued behind slower calls. After 60 seconds of inactivity the server asks the owning tab to renew its 120-second lease. The reply keeps the same stream and branch registered. Pending tools keep the lease alive. An unresponsive owner eventually releases the workspace even when a proxy hides its disconnect. `pingEditorBridge` is the **liveness probe** behind `get_context`: it asks for that same renewal now and waits 2.5 s for the reply, so an idle tab that does not answer reads as `unresponsive` instead of staying "connected" until the lease runs out. A tab with a relayed tool outstanding is not probed (the serial stream could not deliver the question until the tool settles); it reads as `busy`. |
| `tools/publishTool.ts` | Explicit canonical full-site publish with MCP audit metadata. |
| `tools/uploadMediaTool.ts` | Server-resolved image upload (`media_upload`) — inline base64 or SSRF-guarded `sourceUrl` download, through the shared media pipeline. |

The first ready tab owns its user's Site or Content bridge until the workspace closes or loses its connection. Other tabs receive an empty 204 and retry after 15 seconds or when they become visible. Opening or focusing another tab leaves both in-flight and subsequent calls on the owner. Once it disconnects, the first waiting tab to retry takes over.

## Tool execution model

MCP exposes the full deduplicated tool catalog, filtered by the connection's capabilities.

Server-resolved tools work without an editor open. They include content reads, `get_context`, `site_list_documents`, `site_read_styles`, `site_list_breakpoints`, `media_upload`, and explicit `site_publish`. Publishing requires `ai.tools.write` plus `pages.publish`, runs the canonical full-site pipeline, swaps the static slot atomically, and records the connection id in the publish audit event. `get_context` names pages and templates only for a caller who may see pages (`site.read`, `pages.edit` or system-table read).

`media_upload` is the one server-resolved write that mutates outside the live editor draft: it adds an image to the Media library through the same `acceptUploadedMedia` core the HTTP route uses (magic-byte sniffing, SVG sanitisation, storage dispatch, responsive variants). Bytes arrive inline (base64) or via an https `sourceUrl` the host downloads under the plugin network layer's SSRF blocklist — https-only, DNS-resolved, per-redirect-hop re-validation, size-capped. It requires `ai.tools.write` plus `media.write`.

Browser tools run against the connection owner's live workspace. Site structure, HTML/CSS, page lifecycle, design-token, content mutation, code-asset, and live-DOM tools route to the matching open Site or Content workspace. If that workspace is not open, the tool returns a scope-specific error while headless tools remain available. `tools/list` states that requirement in each browser tool's description, so a client learns the precondition when it picks the tool rather than from a failed call.

The workspace services relayed tools one at a time, in order. Each tool (plus its persistence step) is bounded by a 60 s client-side deadline (`useMcpWorkspaceBridge`), under the relay's 90 s per-call timeout (`server/ai/runtime/transport.ts`): a tool whose promise never settles returns an error naming it and the loop moves on, instead of blocking every later request until the tab reloads. `get_context` reports `siteConnected` / `contentConnected` from the liveness probe above: true when that tab answered just now, or when it is listed under `busy` because an earlier relayed tool is still running there and later calls queue behind it. Workspaces that opened a bridge but did not answer are listed under `unresponsive`, which means "reload that tab", not "retry". `get_context` itself never waits on a running tool.

There is intentionally no headless page-tree mutation path. The open editor store is the single source of truth for draft edits; a second DB mutation path would desynchronize node state and overwrite the live document. Relayed edits need no post-tool save step: store mutations stream to the collab relay the moment they land, and every headless read (plus `site_publish`) flushes the relay server-side before it touches the DB — so a following read or publish always observes the edit. There is no client-side save flush, and no window in which the MCP caller can see stale data.

A call with an input key the tool does not have is an error (`isError`), not a write with the key dropped: the message names the key and lists the valid ones, and the tool does not run. This covers argument names, nested objects such as `seo`, node props on `site_update_node_props`, and field ids on the content field tools. See [agent.md → Tools](agent.md#tools).

Writes remain drafts. Clients should finish and verify an edit sequence, then call `site_publish` once only when deployment was requested.

## Data model

`ai_mcp_connectors` remains the persistent owner/capability grant (migrations `018` and `019`):

| Column | Notes |
|---|---|
| `id`, `user_id`, `label` | Connection identity and owner. |
| `auth_mode` | `bearer` for personal access tokens, `oauth` for hosted grants. |
| `token_hash` | Personal-token hash; `NULL` for OAuth connections. |
| `capabilities_json` | Granted capability subset. |
| `created_at`, `last_used_at`, `revoked_at`, `expires_at` | Shared lifecycle. |
| `type` | Legacy storage discriminator retained in the existing live schema; it is no longer exposed as a product choice or wire field. |

Migration `021_mcp_oauth` adds, in both dialects:

- `ai_mcp_oauth_clients`: dynamically registered public clients and exact callback lists;
- `ai_mcp_oauth_codes`: hashed, short-lived, one-time PKCE authorization codes;
- `ai_mcp_oauth_tokens`: hashed access/refresh tokens with kind, client, scope, resource, expiry, and revocation state.

The wire-safe `McpConnectionView` never includes a token or hash. Personal-token creation is the only response that contains a plaintext personal token. OAuth codes and tokens stay on the protocol endpoints and never appear in list/read APIs.

Create and manual revoke actions retain the existing `ai.mcp_connector.created` and `ai.mcp_connector.revoked` audit events, with the authentication mode included in create metadata.

## Capability enforcement

- Management and consent require `ai.providers.manage`.
- Token creation and OAuth approval additionally require `ai.chat` and step-up authentication. A manager without AI access can still list/revoke connections or deny OAuth consent, but cannot create credentials that would fail the MCP authentication gate.
- Mutating tools require `ai.tools.write`.
- Page-tree edits require the matching site/page edit capabilities.
- Full-site deployment additionally requires `pages.publish`.
- Own-vs-any content permissions are checked again against the target row before browser relay.
- Site tools that can make several kinds of change have their input checked against the connection's grant before browser relay.
- The approver can grant only capabilities they hold.

## Tests

- `server/ai/mcp/oauth/protocol.test.ts` covers issuer trust: the configured public origin wins over the `Host` header, loopback requests fall back to their own origin, and any other request has no issuer.
- `server/oauth/dpop.test.ts` covers proofs: both key types, the RFC 7638 thumbprint, replay, clock window, wrong address or method, forged or malformed proofs, and small-order Ed25519 keys.
- `server/oauth/protocol.test.ts` covers the shared rules: which redirect URIs may be registered, the loopback port exception and its limits, PKCE shapes, and opaque tokens.
- `server/ai/mcp/oauth/handler.test.ts` covers discovery metadata, the 503 answer without a configured public origin, public dynamic registration, and callback policy.
- `server/ai/mcp/oauth/store.test.ts` covers PKCE exchange, exact binding, one-time codes, code replay before and after expiry, access lookup, refresh rotation/reuse (including that the realm never binds a key and has no refresh retry), and revocation.
- `server/oauth/grants.test.ts` covers the shared grant logic against an in-memory `GrantStore`: code exchange, code replay before and after expiry, refresh rotation, and refresh reuse.
- `server/ai/mcp/auth.test.ts` covers personal and OAuth bearer resolution plus the protected-resource challenge with and without a trustworthy issuer.
- `server/ai/mcp/accountAccess.test.ts` exercises real MCP tool calls and OAuth token endpoints before and after suspension/deletion, permission reduction, and loss of AI access; it also verifies active-account refresh rotation.
- `src/__tests__/ai/mcpOAuthAuthorizationHandler.test.ts` covers signed-in consent, capability selection, exact callback redirects, denial, and privilege floors.
- `src/__tests__/ai/mcpConnectorsHandler.test.ts` covers connection listing, personal-token creation, step-up, revoke, and privilege floors.
- `server/ai/mcp/e2e.test.ts`, `transports/http.test.ts`, and `publishTool.test.ts` cover the real MCP request flow and publish path.
- `src/__tests__/architecture/ai-mcp-connectors-never-leak.test.ts` gates the token-free connection projection.
