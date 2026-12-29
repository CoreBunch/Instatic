# Instatic Server CLI

Manage one or more Instatic sites on a Linux server without Docker or a Pro account. The CLI runs on the server. Each site has its own systemd service and CMS admin.

## Check a host

Use Ubuntu 24.04 LTS or Debian 13 on x64 or ARM64 with systemd. To inspect a machine from a trusted source checkout with Bun, run these commands from the repository root.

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

Run `instatic --help` for domain setup, backups, restore, upgrades and device pairing. Use `instatic sites list` for inventory and `instatic health SITE` for a live check.

## Development

Run `bun test` from this directory so socket tests use Bun’s native HTTP APIs. From the repository root, `bun scripts/build-cli-artifacts.ts` creates unsigned Linux binaries, the installer and their checksum list in `.tmp/server-artifacts/`. See the [release workflow](../../docs/deployment/release-workflow.md#linux-cli-and-release-signing) for signing and verification.
