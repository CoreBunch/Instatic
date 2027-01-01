# Upgrading Instatic

How to move an existing install to a newer release. Pick the section that matches how the install runs.

An upgrade replaces the **code**. Your site lives in two places the upgrade never touches: the database and the uploads folder. Nothing has to be copied into a "new folder" afterwards.

---

## What an upgrade does

- **Database migrations run by themselves.** `server/index.ts` runs every migration the database has not seen yet, before the HTTP server starts. There is no separate migrate command.
- **Migrations only add.** They never drop or rebuild existing tables, so an upgrade keeps the content that is there.
- **Going back means restoring.** Once a newer release has migrated the database, an older release may not understand it. To return to the old release, restore the backup you took before upgrading and start the old version against it.

## Before every upgrade

1. Take a backup of the database **and** the uploads folder: [backup-restore.md](backup-restore.md).
2. Read the release notes for the versions you are skipping: [CHANGELOG.md](../../CHANGELOG.md).

## Where the data lives

| Install | Database | Uploads |
|---|---|---|
| Local clone (`bun run dev`, `bun run start`) | `.tmp/dev.db` in the checkout | `uploads/` in the checkout |
| Direct Bun install | wherever `DATABASE_URL` points | wherever `UPLOADS_DIR` points |
| Docker Compose | named volumes, kept across `up`, `pull` and `down` | named volumes |
| Railway, Render | the volume or disk mounted at `/app/storage`, plus the Postgres service on Postgres templates | the same volume or disk |

`docker compose down -v` deletes the named volumes, and the site with them. Never use `-v` as part of an upgrade.

---

## Local clone

For an install started from a `git clone` with `bun run dev` or `bun run start`.

```sh
git checkout main
git pull
bun run dev
```

`bun run dev` installs dependencies from the lockfile before it starts, so no separate `bun install` is needed. `bun run start` does not: run `bun install --frozen-lockfile` first.

Check `git status` if `git pull` reports nothing new but you expected a release. A checkout left on another branch does not follow `main`.

`.tmp/` and `uploads/` are ignored by git, so `git pull` leaves both alone.

## Docker Compose, published image

SQLite:

```sh
docker compose -f compose.prod.yml -f compose.sqlite.yml pull app
docker compose -f compose.prod.yml -f compose.sqlite.yml up -d
```

Postgres:

```sh
docker compose -f compose.prod.yml pull app
docker compose -f compose.prod.yml up -d
```

With `INSTATIC_IMAGE` pinned to a version tag, change the tag first, then run the same two commands. `:latest` follows every release.

Add `-f compose.tls.yml` to both commands when the install uses the Caddy TLS overlay.

## Docker Compose, built from source

SQLite:

```sh
git pull
docker compose -f compose.prod.yml -f compose.sqlite.yml -f compose.build.yml up -d --build
```

Postgres:

```sh
git pull
docker compose -f compose.prod.yml -f compose.build.yml up -d --build
```

## Direct Bun install

```sh
git pull
bun install --frozen-lockfile
bun run build
# then restart the bun process under your supervisor
```

`bun install` is required: a release can add a server dependency, and without it the server exits on startup with `Cannot find module`. Keep Bun itself inside the range in `engines.bun` of `package.json`; the server logs a warning at boot when it is not.

## Railway

Turn on **Image Auto Updates** for the app service, or redeploy the service by hand to pull the image tag it is set to. Details: [railway.md](railway.md) → Updates.

## Render

The Blueprint runs the published image. Redeploy the web service from the Render dashboard to pull the image tag it is set to. To move a pinned version, change the tag in the service's image setting first.

---

## After the upgrade

- `curl http://localhost:3001/health` (or your public URL) answers.
- The admin opens and your pages are there.
- The server log has no migration error. If it does, the server did not start: restore the backup and report the error.
- Publish the site once. After an upgrade the Site editor can show unpublished changes on a site nobody edited, because the new version builds pages slightly differently. Publishing brings the two back in step. If the button already says Published, use **Publish again** in the menu beside it.
- If a CDN or caching proxy sits in front of the site, clear its cache after that publish. Pages link their stylesheets by a versioned address, and a cached copy of an old page can point at one that is no longer served.

## Related

- [backup-restore.md](backup-restore.md): database and uploads backup and restore
- [vps.md](vps.md): Docker Compose and direct Bun installs
- [docker-image.md](docker-image.md): image tags
- `server/index.ts`: runs migrations at boot
