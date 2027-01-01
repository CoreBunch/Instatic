# Deployment

This index maps supported deployment targets to the files, variables, and persistence rules they need.

Instatic is one Bun server packaged by the root `Dockerfile`. The server reads runtime configuration from `server/config.ts`: `PORT`, `DATABASE_URL`, `UPLOADS_DIR`, `STATIC_DIR`, `PUBLIC_ORIGIN`, and `TRUSTED_PROXY_CIDRS`. Reversible server secrets, including AI provider credentials, plugin secret settings, and MFA TOTP seeds, are encrypted with `INSTATIC_SECRET_KEY` when configured. Database migrations run automatically on boot in `server/index.ts`.

---

## TL;DR

| Target | Use when | Database | Persistent storage | Docs |
|---|---|---|---|---|
| Railway SQLite template | Fastest managed install for a single site | SQLite file | One Railway app volume mounted at `/app/storage` | [railway.md](railway.md) |
| Railway Postgres template | Managed install for teams or horizontal scale later | Railway Postgres | App volume for uploads, Postgres service volume for DB | [railway.md](railway.md) |
| Render SQLite template | Managed Docker install outside Railway | SQLite file | One Render disk mounted at `/app/storage` | [render.md](render.md) |
| Render Postgres template | Managed Postgres install outside Railway | Render Postgres | Render disk for uploads, Render Postgres storage for DB | [render.md](render.md) |
| VPS Docker Compose | Self-hosted server, full control | SQLite or bundled Postgres | Docker named volumes | [vps.md](vps.md) |
| Coolify | Self-hosted PaaS with managed TLS and deploys | SQLite or bundled Postgres | Docker named volumes | [coolify.md](coolify.md) |
| Generic Docker host | Any platform that runs the Dockerfile/image | SQLite or external Postgres | A mounted directory/volume for DB/uploads | [docker-image.md](docker-image.md) |
| VPS HTTPS | Public domain on a VPS | Unchanged | Caddy cert volume plus app volumes | [tls-caddy.md](tls-caddy.md) |

Back up both the database and uploaded media. See [backup-restore.md](backup-restore.md).

## Runtime Contract

Every deployment target configures the same process:

```txt
PORT          HTTP port the Bun server listens on
INSTATIC_SOCKET  optional absolute Unix socket path. Replaces HOST and PORT.
INSTATIC_TRUST_UNIX_PROXY  optional, 0 by default. Set to 1 only for a trusted proxy on INSTATIC_SOCKET.
DATABASE_URL  sqlite:/path/to/cms.db, file:/path/to/cms.db, postgres://..., or postgresql://...
UPLOADS_DIR   directory for media, plugin packs, fonts, and published disk artefacts
STATIC_DIR    built admin SPA directory; /app/dist in the Docker image
INSTATIC_SECRET_KEY  base64 32-byte key for encrypted server secrets
INSTATIC_MANAGER_TOKEN  optional; enables the Manager API for a supervising manager (32+ characters)
INSTATIC_MANAGER_DIR    optional; Manager API working directory (default: manager/ beside the SQLite file)
PUBLIC_ORIGIN        comma-separated public origin(s) the CSRF check trusts and the MCP OAuth issuer is built from; auto-detected from RENDER_EXTERNAL_URL / RAILWAY_PUBLIC_DOMAIN on those platforms; without it MCP OAuth discovery answers 503 (loopback development excepted)
TRUSTED_PROXY_CIDRS  optional; trusts proxy socket peers for forwarded client-IP attribution only (audit logs, rate-limit keys) — NOT used for CSRF
RUNTIME_CACHE_DIR    optional; where runtime npm packages are installed (default: runtime-cache/ beside the SQLite file, or beside UPLOADS_DIR for Postgres)
INSTATIC_FORM_UPLOAD_STORAGE_MB  optional; megabytes of form uploads the database may hold in total (default 1024); 0 turns form uploads off
NPM_REGISTRY_URL     optional; registry for the Dependencies panel, the dependency resolver and runtime installs (default https://registry.npmjs.org); set it for a private registry or corporate mirror
```

When using a Unix socket, create its parent directory before startup. Give only
the site user access during first-owner setup. Grant the reverse proxy access
only after setup and configure `PUBLIC_ORIGIN` for the public URL. Use a
private runtime directory per instance and remove stale sockets on service
shutdown. Requests through a socket have no TCP peer address, so without
`PUBLIC_ORIGIN` this listener sends no emails that carry a link.

For per-client audit logs and rate limits on a Unix listener, restrict socket
access to the site, its supervisor and the trusted reverse proxy. Configure
the proxy to **replace** incoming `X-Forwarded-For` with its immediate client's
IP (Caddy's `header_up X-Forwarded-For {remote_host}`), then set
`INSTATIC_TRUST_UNIX_PROXY=1`. Every process with access to that socket can
assert a client IP. The CMS accepts one bare IPv4 or IPv6 address. Missing
or invalid headers and lists leave the client IP unknown. This setting has no
effect on origin checks. Enabling it on a TCP listener prevents startup.

On `SIGTERM` the server stops accepting connections and saves open editor
documents and queued email, while open requests get up to five seconds to
finish. Streams of open admin tabs end at once and reconnect. Then it exits.

A reverse proxy can hide a restart from page views by retrying a refused
connection. Let it retry only refused connections, never a request that already
reached the site. Form submissions and uploads can still fail. The
[Server CLI](../../tools/server-cli/README.md) configures all of this for the
sites it manages.

Generate `INSTATIC_SECRET_KEY` with `bun run scripts/generate-secret-key.ts` before adding Anthropic, OpenAI, or OpenRouter credentials or enabling TOTP MFA in production. Without it, the admin can load but saving reversible secrets fails because there is no stable encryption key.

The Docker image sets:

```txt
PORT=3001
STATIC_DIR=/app/dist
UPLOADS_DIR=/app/uploads
```

Managed platforms often override `PORT`. That is fine; the server uses `process.env.PORT`. When a managed platform terminates HTTPS before forwarding HTTP to the container, the CSRF origin check derives the site's public origin from `PUBLIC_ORIGIN` — auto-detected from `RENDER_EXTERNAL_URL` / `RAILWAY_PUBLIC_DOMAIN` on Render and Railway, so one-click deploys need no manual value. Set `PUBLIC_ORIGIN` explicitly (a comma-separated list) when adding a custom domain. `TRUSTED_PROXY_CIDRS` is independent of CSRF and only attributes the real client IP for audit logs and rate-limit keys.

### Manager API (optional)

Setting `INSTATIC_MANAGER_TOKEN` enables the token-gated
[Manager API](../features/manager-api.md), which Instatic Desktop uses to push
a site to the server, pull it back, and manage database snapshots. The token
is equivalent to owning the instance: generate a long random value and treat
it like a password. Leave it unset and the API does not exist.

Its working directory holds snapshots (full copies of the database), so it
must be on persistent storage and must not be inside `UPLOADS_DIR`, which is
served publicly. The default, `manager/` beside the SQLite file, satisfies
both wherever the database itself is persistent. A restore makes the server
exit with code 75 to be restarted; any restart-on-failure policy handles
that.

### Locked out of the admin

When no owner can sign in and the site cannot email a reset link, set a new
password for an owner account from the server:

```sh
docker compose -f compose.prod.yml run --rm --no-deps app bun run user:reset-password owner@example.com
```

It prints a new random password once. See
[Recovery without email](../features/auth-and-access.md#recovery-without-email)
for what it changes and the `--clear-mfa` option.

## Image Availability

Release bundles plus the published GHCR image are the default portable install path:

```sh
INSTATIC_IMAGE=ghcr.io/corebunch/instatic:latest docker compose -f compose.prod.yml -f compose.sqlite.yml up -d
```

Pin a semver tag for predictable upgrades:

```sh
INSTATIC_IMAGE=ghcr.io/corebunch/instatic:1.1.1 docker compose -f compose.prod.yml -f compose.sqlite.yml up -d
```

Source builds remain supported for contributors and release-candidate testing:

```sh
docker compose -f compose.prod.yml -f compose.sqlite.yml -f compose.build.yml up -d --build
```

The maintainer release target is `ghcr.io/corebunch/instatic`, documented in [release-workflow.md](release-workflow.md).

## Database Choice

The database engine is selected only by `DATABASE_URL`:

| URL shape | Engine |
|---|---|
| `sqlite:/path/to/cms.db` | SQLite |
| `file:/path/to/cms.db` | SQLite |
| `/path/to/cms.db` | SQLite |
| `postgres://...` | Postgres |
| `postgresql://...` | Postgres |

SQLite is the default for single-site installs. Postgres is for multiple simultaneous admin writers, more than one app container, or operators who already want managed Postgres.

## Persistence Rules

`UPLOADS_DIR` is required for durable media regardless of the database engine. It stores:

- uploaded media originals and variants
- uploaded fonts
- plugin packages and module packs
- published static artefacts under `published/current`

SQLite installs also need the SQLite database file on persistent storage. On platforms with only one app volume, put both the SQLite file and uploads under the same mounted root.

Runtime npm packages (Site → Dependencies) are installed into `RUNTIME_CACHE_DIR` and published pages load them from there. The default is `runtime-cache/` beside the SQLite file, or beside `UPLOADS_DIR` for Postgres, so every layout in these docs keeps it on the volume that already exists and no template needs a new value. It must not be inside `UPLOADS_DIR`. It needs no backup: when the directory is missing, the server reinstalls a published site's packages from the registry on the first request for them. Details: [Dependencies](../features/dependencies.md) → "The install cache".

## Docs Inventory

| File | Role |
|---|---|
| [railway.md](railway.md) | Railway templates for SQLite and Postgres |
| [render.md](render.md) | Render Blueprint templates for SQLite and Postgres |
| [vps.md](vps.md) | Docker Compose on a VPS, both SQLite and Postgres |
| [coolify.md](coolify.md) | Coolify Compose templates for SQLite and Postgres |
| [docker-image.md](docker-image.md) | Generic Docker image contract and `docker run` examples |
| [tls-caddy.md](tls-caddy.md) | Caddy TLS overlay for VPS Compose installs |
| [backup-restore.md](backup-restore.md) | Database and uploads backup/restore |
| [upgrading.md](upgrading.md) | Moving an install to a newer release, per install type |
| [release-workflow.md](release-workflow.md) | Maintainer image publishing workflow |

## Related

- `server/config.ts` — runtime env parsing
- `server/db/index.ts` — database URL detection
- `server/index.ts` — migrations, media storage, and server boot
- `Dockerfile` — production image contract
- `compose.prod.yml`, `compose.sqlite.yml`, `compose.tls.yml`, `compose.build.yml` — VPS Compose files
- `docker-compose.coolify.yml`, `docker-compose.coolify.sqlite.yml` — Coolify Compose templates
- `docs/deployment/render/sqlite/render.yaml`, `docs/deployment/render/postgres/render.yaml` — Render Blueprint templates
