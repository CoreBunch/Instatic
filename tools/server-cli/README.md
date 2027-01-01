# Instatic Server CLI

Manage one or more Instatic sites on a Linux server without Docker or a Pro account. The CLI runs on the server. Each site has its own systemd service and CMS admin.

## Check a host

Use Ubuntu 24.04 LTS, Ubuntu 26.04 LTS or Debian 13 on x64 or ARM64 with systemd. To inspect a machine from a trusted source checkout with Bun, run these commands from the repository root.

```sh
bun install --frozen-lockfile
bun tools/server-cli/src/cli.ts inspect --json
```

Inspection makes no changes. Resolve reported blockers before installation. If another web server owns ports 80 or 443, review the existing proxy configuration before connecting a domain.

## Install a private site

Choose a [release](https://github.com/CoreBunch/Instatic/releases) containing both signed download sets. Use the same version throughout. Install OpenSSL 3 and the distribution’s `restic` package. Provision the independently authenticated Ed25519 public key at `/etc/instatic/release.pub` as root with mode 0644.

Collect the following files in a private, root-owned directory. Replace `VERSION` with the release number without the leading `v` and `ARCH` with `x64` or `arm64`.

- `instatic-server-VERSION-linux-ARCH.tar.gz`
- `instatic-cli-VERSION-linux-ARCH`
- `instatic-server-VERSION-checksums.txt` and its `.txt.sig` signature
- `instatic-cli-VERSION-checksums.txt` and its `.txt.sig` signature

Run the installer from a trusted checkout of that release. It verifies the CLI before executing it, then the CLI verifies the CMS archive. Run as root from the repository root, substituting your version and absolute download path.

```sh
bash tools/server-cli/install.sh studio VERSION /path/to/downloads
instatic health studio
```

SQLite is the default. For PostgreSQL, supply the absolute path to a root-owned mode 0600 file containing a dedicated empty database URL as a fourth argument. Install compatible PostgreSQL client tools first.

Claim the site before exposing it publicly. Prepare a private JSON file with string fields `siteName`, `email` and `password`. Restrict it to the owner, pass it through standard input and remove it after setup.

```sh
instatic claim studio < /path/to/private-owner.json
instatic health studio
instatic backup create studio
instatic backup list studio
```

Keep the backup key at `/etc/instatic/backup-keys/studio` safe and maintain an independent recovery copy. Backups stored only on the server cannot protect against loss of the host.

### Backups and updates while visitors are on the site

A backup never stops the site. It copies the database in one consistent step, then archives that copy with the uploads. If pages are published while it reads them, it starts again. This holds for the daily backup, `instatic backup create` and the first part of an update.

`instatic update SITE VERSION DIRECTORY` works in two parts for a SQLite site:

1. **While the site is online.** It verifies the signed release, saves and exports a backup, then starts the current and the new version on private copies of that backup. Any failure ends here, and the site never noticed.
2. **The switch.** Caddy keeps new requests waiting, including form submissions and uploads, and open ones get up to three seconds to finish. The site stops, its database files are kept as they are, and the new version starts. Visitors are let in only after it reports the right version. That usually takes a few seconds, and a visitor sees a slower page instead of an error.

If the new version crashes or does not answer within 30 seconds, the tool puts the kept database and the old version back and exits with an error. Nobody has used the new version at that point, so nothing is lost. After an interruption, `instatic update-resume SITE` finishes whichever direction was decided. `instatic update-recover-check SITE` and `update-recover` apply only when visitors have already reached the new version and it then failed. They return to the exported backup.

A restart of the server does not leave a site waiting for you. `instatic.recovery.service` runs on every start when an update, a restore or a domain change was interrupted, and finishes each one in the direction already recorded. It tries again a few times if something is not ready yet, such as a remote database. Read `journalctl -u instatic.recovery` for the outcome.

The connections of open editors close during the switch and reconnect by themselves. Requests that run longer than the limits above, such as a very large upload, are cut off.

Upgrading the tool with `install.sh --upgrade-cli` also brings the web server configuration of existing sites up to date. It changes only files that match an earlier release exactly.

Keep free space for one more copy of the database and a verified copy of the site. A PostgreSQL site is backed up online as well, but an update still stops it while its data moves to the new database.

### System updates while visitors are on the site

A program keeps using the old version of a system library until it restarts. Ubuntu restarts every affected service by itself, all at once, which refuses visitors for a few seconds. `/etc/needrestart/conf.d/instatic.conf` tells it to leave the Instatic services alone.

`instatic.renewal.timer` does it instead, every night between 04:30 and 05:00 in the server's time zone. It restarts only what still runs a replaced file. A second copy of the web server answers on the same ports while the main one restarts, and visitors of a site that restarts wait in the web server for a few seconds. Run `systemctl start instatic.renewal` to apply a fix right away, and read `journalctl -u instatic.renewal` for the outcome. The machine itself still needs a restart after a kernel update.

### Addresses with and without `www`

A site has one public address. Visitors who type the other spelling, `example.com` instead of `www.example.com` or the reverse, are sent there. Point an A record for that name at the server whenever you like. The web server asks for its certificate on the first visit, so that visit takes a few seconds longer. A site that proves ownership of the other name gets it instead.

Run `instatic --help` for domain setup, backups, restore, upgrades and device pairing. Use `instatic sites list` for inventory and `instatic health SITE` for a live check.

## Development

Run `bun test` from this directory so socket tests use Bun’s native HTTP APIs. From the repository root, `bun scripts/build-cli-artifacts.ts` creates unsigned Linux binaries, the installer and their checksum list in `.tmp/server-artifacts/`. See the [release workflow](../../docs/deployment/release-workflow.md#linux-cli-and-release-signing) for signing and verification.
