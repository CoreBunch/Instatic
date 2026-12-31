# Static Deploy

Static Deploy exports the published public site for independent hosting.

The Bun server checks the active publication against anonymous responses from Instatic, stages an export and optionally sends changed files to one hosting directory. The admin workspace, watcher and preview run in the same installation. No plugin ZIP, pairing key, public webhook or separate deploy service is needed.

---

## TL;DR

1. Publish the entire site. Open **Static Deploy** in the top navigation at `/admin/static-deploy`. The workspace requires [`deploy.manage`](../reference/capabilities.md#static-deploy), granted to Owner and Admin by default.
2. Set **Public site origin** to the destination origin, e.g. `https://www.example.org`. Use a site hosted at the domain root. Prefer root-relative links and assets.
3. Save, then choose **Export now**. Check the file count, warnings and **Open local static preview**. This command only updates the local copy. The editable Site dock and Spotlight also open the preview.
4. To upload, enter a dedicated staging destination and choose **Test connection**. It checks login and access to an existing directory using the current draft. It does not save settings, check write access, or modify files. Existing jobs run independently.
5. Turn on **Enable remote uploads**, save and choose **Deploy now**. This makes a fresh export and uploads it. Back up the target first. Files at matching paths, including `.htaccess`, can be overwritten.
6. **Automatic export** and **Enable remote uploads** both default to off. Enabling both can immediately deploy the current published site after a save or a restart. Automatic uploads and manual deployments require confirmation when configured or requested.

## Local preview and Docker

By default the preview starts after a successful export at `http://127.0.0.1:8787/`. It serves only the generated site, including extensionless pages. It has no login. Use it on the computer running Instatic. For a remote server, forward the port over SSH. Set `STATIC_PREVIEW_PORT=0` to disable the listener. Unix socket installations never start a TCP preview.

For Docker, add `-f compose.static-preview.yml` to the same Compose command and project you use for the app. It binds the host port to loopback and sets `STATIC_PREVIEW_HOST=0.0.0.0` **inside** the container. Keep its Docker network private. Set `STATIC_PREVIEW_PORT` to use another port. A SQLite source build from this checkout uses

```sh
docker compose -f compose.prod.yml -f compose.sqlite.yml -f compose.build.yml -f compose.static-preview.yml up -d --build
```

For Postgres, omit `-f compose.sqlite.yml` and configure the database as usual. For an image that already includes Static Deploy, omit `-f compose.build.yml` and `--build`.

When replacing the standalone integration, first stop its deploy service and disable its plugin. Keep the old output, configuration and manifests backed up. Re-enter settings and verified credentials in the native workspace. It starts with an independent file history. Review obsolete files left by the old service separately.

## Hosting and credentials

Use HTTPS or a loopback address for the admin. Set a stable `INSTATIC_SECRET_KEY` in production before saving credentials. Saving settings, testing credentials and starting a job use Instatic's step-up authentication policy. The API masks saved passwords and SSH keys with `***`. Type a replacement or explicitly clear them when changing the host, user, protocol, port, directory or SSH trust entry. Clear or replace the password when changing the SSH private key. A stale revision must be reloaded before saving, testing or deploying.

| Protocol | Default port | Requirements |
| --- | --- | --- |
| Explicit FTPS | 21 | A valid TLS certificate for the configured hostname and encrypted data connections |
| SFTP | 22 | A verified OpenSSH `known_hosts` line and password or SSH private key. Use the password field for an encrypted key's passphrase. For a non-default port, use `[host]:port` in the host entry. |
| FTP | 21 | Explicit consent to send credentials and files in clear text |

Port 0 selects the protocol default. Prefer passive FTP behind NAT. Active FTP requires an inbound data connection from the server. Verify SSH keys through a trusted channel. DNS answers must be public unicast addresses unless the operator lists the exact destination in `STATIC_DEPLOY_PRIVATE_HOSTS` (comma-separated names, no wildcards). Connections are pinned to a resolved address.

Choose a dedicated absolute remote directory such as `/html`, never `/`. SFTP checks every directory component for symlinks. Restrict the hosting account to the intended tree. Each file uploads to a temporary path and then moves into place. The server must support rename-overwrite. The entire site does not switch atomically. Assets go first, HTML next and the homepage last.

A separate SHA-256 manifest per target records each successful operation for retries. **Upload unchanged files too** repairs out-of-band remote changes. By default old assets stay in place and removed managed pages block deployment. **Delete obsolete files** removes only previously managed paths after uploads. If content becomes private, remove the old public copy promptly. A failed transfer can leave a partial update.

## Export and storage

The watcher samples the active slot and file metadata every three seconds by default. After six seconds of stability it exports. Both intervals are configurable. Changes during export invalidate the snapshot. Jobs run one at a time in the server process. Use a single Instatic process per deployment directory.

The exporter checks each baked page against an anonymous GET via Instatic's router. It rejects private cache policies, responses that set cookies or vary by cookie or authorization, redirects, mismatched content, unresolved local links, forms, dynamic holes, embeds and unsupported server dependencies. Only baked routes are included. A baked `llms.txt` must also match its anonymous response. Linked media, CSS dependencies, module imports and supported plugin frontend files are collected recursively. External resources remain external. Dynamically assembled requests can escape discovery, so check navigation and assets before deploying. Limits are 10,000 pages, 100,000 references, 100 MiB per file and 2 GiB total.

Valid CMS files take precedence for the optional sitemap, robots rules and favicon. Fallbacks use indexable published routes, configured rules and a linked convertible icon. Check the status for skipped files. The generated `.htaccess` targets Apache 2.4 with rewrites enabled. Configure extensionless routing and security headers separately on other hosts.

Private state lives under `static-deploy/` beside the SQLite database or beside the uploads directory for Postgres. `STATIC_DEPLOY_ROOT` overrides the parent. Compose uses `/app/data/static-deploy`. Keep it outside uploads and the public asset directory. Back it up separately from content exports.

| Path | Purpose |
| --- | --- |
| `site/` | Latest validated export. Publish only this directory. |
| `previous/` | Previous generation for local swap recovery |
| `settings.json` | Revision and settings, encrypted together when credentials are present |
| `status.json` | Last completed job, file sources, warnings and transfer counts |
| `managed-*.json` | Per-destination synchronization history |

## Security review

Static Deploy uses the same capability registry and authenticated route dispatcher as other admin workspaces. Its audit events record the actor and requested action without credentials. A role with only `plugins.configure` has no deployment access. Grant `deploy.manage` only to people trusted to change the remote site.

| Boundary | Safeguard | Regression coverage |
| --- | --- | --- |
| Admin requests | The CMS checks the request origin. The deployment handler requires the capability for reads and applies the account's step-up policy to all writes, including tests. | `service.test.ts`, `adminCapabilityAccess.test.ts` |
| Saved credentials | TypeBox rejects unexpected fields. The server encrypts the settings and revision together. Changing the destination or replacing the SSH key requires fresh credentials or explicit clearing. | `service.test.ts`, `staticDeploy.test.tsx` |
| Deployment storage | At boot, the server resolves existing path components, including symlinks. It disables Static Deploy if its directory overlaps public files, the database, Manager storage or the runtime cache. | `config.test.ts` |
| Public files | The exporter uses anonymous requests, checks the active published snapshot and refuses unsafe names and symbolic links. Preview serves only the generated site on a separate origin. | `export.test.ts`, `service.test.ts` |
| Remote changes | The transfer checks the exact bytes against the export hash, checks the destination's identity for secure protocols, and uses per-target manifests for deletions. SFTP rejects revoked host keys and creates temporary files exclusively. | `transfer.test.ts`, `transferProtocols.test.ts` |

Keep the state directory writable only by Instatic. A process with write access to the manifests could change which paths are considered managed. FTP and FTPS cannot reliably identify symlinks on the server. Use a restricted hosting account and prefer SFTP. Plain FTP exposes both file contents and credentials to the network. The preview has no authentication and may still contain pages from the last successful export after a failed job.

## Related

- [Publisher](publisher.md) describes the two-slot publication protocol.
- [Backup and restore](../deployment/backup-restore.md) covers instance backups.
- `src/admin/pages/staticDeploy/` and `src/core/staticDeploy.ts` define the UI and shared schemas.
- `server/handlers/cms/staticDeploy.ts` gates settings, connection tests, runs, status and preview redirection.
- `server/staticDeploy/` implements the service, exporter, preview and transports. Run `bun test server/staticDeploy src/__tests__/admin/staticDeploy.test.tsx` for focused checks.
- Adapted from the MIT-licensed [companion](https://github.com/helmut-steiner/instatic-static-deploy-companion) and [plugin](https://github.com/helmut-steiner/instatic-static-deploy-plugin). See [the license notice](../../server/staticDeploy/LICENSE).
