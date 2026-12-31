# Release Workflow

This maintainer guide covers publishing Instatic Docker images.

End users do not need this page to deploy Instatic. They follow [railway.md](railway.md), [render.md](render.md), [vps.md](vps.md), or [docker-image.md](docker-image.md). Maintainers use this page to keep `ghcr.io/corebunch/instatic` release tags aligned with source tags and deployment templates.

---

## TL;DR

Release image tags:

```txt
ghcr.io/corebunch/instatic:latest
ghcr.io/corebunch/instatic:<semver>
ghcr.io/corebunch/instatic:<major>.<minor>
ghcr.io/corebunch/instatic:<major>      (from 1.0.0 on)
```

Every tag is a multi-architecture manifest covering `linux/amd64` and `linux/arm64`.

Release flow:

1. Keep `main` releasable.
2. Update deployment docs that intentionally pin the semver image tag.
3. Tag a version, e.g. `v0.0.1`.
4. GitHub Actions builds, tests and lints the CMS and Server CLI. It compiles both products, tests the Linux downloads on x64 and ARM64, then waits for approval in `native-release` to sign both checksum lists.
5. GitHub Actions builds `Dockerfile` once per architecture, each on a native runner, and pushes each build to GHCR by digest (untagged).
6. GitHub Actions merges the two digests into one manifest and tags it with the semver tag, the minor tag, the major tag (from `1.0.0` on), and `latest`. If either architecture fails, no tag moves and no release page is created.
7. GitHub Actions creates the release page from the matching dated section in the tagged `CHANGELOG.md`, appends GitHub’s new contributor credits and comparison link when available, and attaches the signed CMS and CLI downloads when creating the release. The release bundle follows.

## Pre-Tag Template Updates

Before tagging a release, update the package/changelog version and every checked-in deployment surface that intentionally pins the release image:

```txt
package.json
CHANGELOG.md
docs/deployment/README.md
docs/deployment/docker-image.md
docs/deployment/railway.md
```

The checked-in Render Blueprints use `ghcr.io/corebunch/instatic:latest` for new one-click installs. `scripts/build-release-bundle.ts` rewrites the release-bundle copies to the semver image tag automatically.

After the release image is published, copy the two Render Blueprint files into the dedicated template repositories as their root `render.yaml` files when their non-versioned template configuration changes:

```txt
corebunch/instatic-render-sqlite
corebunch/instatic-render-postgres
```

## Tag A Release

```sh
git tag v0.0.1
git push origin v0.0.1
```

The release workflow publishes:

```txt
ghcr.io/corebunch/instatic:0.0.1
ghcr.io/corebunch/instatic:0.0
ghcr.io/corebunch/instatic:latest
```

From `1.0.0` on it also moves the major tag, so `v1.2.3` publishes `:1.2.3`, `:1.2`, `:1`, and `:latest`. Pre-1.0 tags never publish `:0`.

A prerelease tag such as `v1.0.0-rc.1` publishes `:1.0.0-rc.1` only. It does not move `:latest`, the minor tag or the major tag, and its GitHub release is marked as a pre-release, so new installs and anything that follows the latest release stay on the last stable version. It still needs its own dated `CHANGELOG.md` section (`## 1.0.0-rc.1 - <date>`) and the matching `version` in `package.json`.

It also uploads:

```txt
instatic-0.0.1-release-bundle.tar.gz
instatic-server-0.0.1-darwin-arm64.tar.gz
instatic-server-0.0.1-darwin-x64.tar.gz
instatic-server-0.0.1-linux-arm64.tar.gz
instatic-server-0.0.1-linux-x64.tar.gz
instatic-server-0.0.1-windows-x64.tar.gz
instatic-server-0.0.1-checksums.txt
instatic-server-0.0.1-checksums.txt.sig
instatic-cli-0.0.1-linux-arm64
instatic-cli-0.0.1-linux-x64
instatic-cli-0.0.1-install.sh
instatic-cli-0.0.1-checksums.txt
instatic-cli-0.0.1-checksums.txt.sig
instatic-cms-plugin-sdk-0.0.1.tgz
```

`instatic-cms-plugin-sdk-<version>.tgz` is the `@instatic-cms/plugin-sdk` package:
the plugin SDK and the `instatic-plugin` CLI for plugin projects outside this
repo, built by `bun run sdk:pack`. See
[plugin-system.md](../features/plugin-system.md) → "Working outside the
Instatic checkout".

The `Stage Plugin SDK on npm` job sends that same file to npm as a staged
version. A staged version is not installable: a maintainer approves it on
npmjs.com (the package's staged versions, or `npm stage approve <stage-id>`),
which asks for their second factor, and only then does it reach the registry.
The job is off until the repository variable `PUBLISH_PLUGIN_SDK_TO_NPM` is
`true`, and skipped (not failed) while it is off. It uses
[trusted publishing](https://docs.npmjs.com/trusted-publishers): npm accepts
the workflow's OIDC token, so the repository holds no npm token. One-time
setup, in this order:

1. Create the `instatic-cms` organisation on npm (the `instatic` scope
   belongs to someone else), with a second owner.
2. Publish the package once by hand so it exists: download the tarball from a
   release and run `npm publish instatic-cms-plugin-sdk-<version>.tgz --access public`.
   For a prerelease add `--tag next`, so it does not become `latest`.
3. In the package's settings on npm, add a trusted publisher: GitHub Actions,
   repository `CoreBunch/Instatic`, workflow file `release.yml`. Leave
   "Allow npm publish" and "Allow npm dist-tag" off, so the workflow can
   stage a version and nothing more.
4. Set the repository variable `PUBLISH_PLUGIN_SDK_TO_NPM` to `true`.

Once it is on, the job skips a version that is already on npm, stages a
prerelease (`1.2.3-rc.1`) under the `next` dist-tag instead of `latest`, and
fails on anything else that goes wrong: a registry or network error, or a
trusted publisher that is not set up. A failure there does not undo the
release; fix the cause and re-run the job. A version that is staged but not
yet approved does not count as "already on npm", so approve or reject it
before re-running the job.

It uses the npm CLI rather than Bun because trusted and staged publishing are npm
CLI features (`npm stage` needs npm 12). Scaffolded plugins depend on the release asset,
not on npm, until a later change switches them.

The `instatic-server-*` assets are per-platform **runnable server artifacts**: a
`bun build --compile` single-file server binary (Bun runtime, sharp/libvips,
and the QuickJS plugin-sandbox WASM all embedded) plus the built admin `dist/`.
They are built by `bun run release:server-artifacts` (`scripts/build-server-artifact.ts`)
on a macOS arm64 runner, which cross-compiles every target. Tooling that
installs releases should treat a release as artifact-enabled only when these
assets are present. Verify each list’s signature before trusting any SHA-256 digest.
Start the binary with `NODE_ENV=production` and an `INSTATIC_SECRET_KEY`: without them it
runs as a development server, which creates its own key file and, until an email connector
is set, keeps the text of member emails in Email → Activity instead of refusing to send.

### Linux CLI and release signing

The same tag builds the VPS CLI in `tools/server-cli` and the CMS. Both builds
reject a version that differs from `package.json`. The CLI
tests use Bun’s native HTTP and Unix socket support. Run them with
`(cd tools/server-cli && bun test)` separately from the CMS browser tests.
After the CMS build, `bun scripts/build-cli-artifacts.ts <version>` adds both
Linux binaries and the installer to `.tmp/server-artifacts`. Each native runner
checks the installer syntax, the CLI’s embedded version and the read-only
`inspect --json` response alongside the CMS boot test.

Before tagging, restrict the `native-release` environment to `v*.*.*` tags
and require a trusted reviewer. Configure one environment secret,
`SERVER_RELEASE_ED25519_PEM`, with the original unencrypted Ed25519 private
PEM. Keep a recoverable, encrypted offline copy and store its passphrase
separately. Verify the backup against the public key fingerprint before the
first public release. The backup is independent of CI.

Before approving, verify that the tag points to the reviewed commit and
inspect changes to the build, workflow, installer and signer. Only the
signing step receives the secret. It checks the public key fingerprint
against Desktop’s trust root, rehashes the exact set of downloads and
requires both lists to match before producing two detached signatures.
A failed native check or signature blocks image and release publication.
A retry refuses to overwrite a draft or accept missing or changed downloads.

The build, smoke and signing jobs pin every action to a commit SHA and install
Bun without the Actions cache, and every job in `release.yml` pins
`setup-bun` the same way. The Bun version comes from `packageManager` in
`package.json`. To update an action, look up the commit of its new release tag
and change the SHA and the version comment together.

Distribute the verification key independently through a trusted installer or
administrator-managed configuration. Never trust a key supplied by the
archive being verified. Provision the next trusted key and update the
signer’s public fingerprint before rotating the secret. If the key is
compromised, remove trust, pause installs, investigate affected releases
and distribute a replacement via a separate trusted channel.

### Server archive contents

The Windows artifact
self-extracts its libvips DLLs on boot into a per-version temp directory
(Bun embeds files under hashed names, which breaks by-name DLL resolution)
and preloads them bottom-up — `libvips-42.dll`, then `libvips-cpp-*.dll`,
then the sharp `.node` — because the Windows loader resolves by-name imports
from already-loaded modules but never searches a loaded DLL's own directory.
The C++ DLL is loaded via `kernel32.LoadLibraryW` rather than `bun:ffi`'s
`dlopen`: it exports only C++-mangled names, which cannot appear in the C
wrapper `bun:ffi` generates per requested symbol. jsdom and one of its
dependencies resolve their own files at runtime, which works in dev and fails on
boot inside the binary: jsdom reads `default-stylesheet.css` through `__dirname`
and resolves its synchronous-XHR worker with `require.resolve` (a compiled
binary bakes both as the build machine's absolute paths), and css-tree's ESM
build loads its data through `createRequire(import.meta.url)` (which resolves
against `/$bunfs`). `scripts/lib/serverArtifactPlugins.ts` inlines the
stylesheet, drops the worker (the server never issues synchronous XHR), and
routes `css-tree` to its CJS build, whose requires the bundler embeds.
It also replaces the source filename captured by the SFTP client's embedded
WASM loader (`ssh2/lib/protocol/crypto/poly1305.js`) with a `/$bunfs` path.
`scripts/lib/serverArtifactPlugins.test.ts` compiles the production sanitizer
and static deployment transports, checks each binary for the build machine's
`node_modules` path, and boots it with `node_modules` reads denied.

esbuild, which the publisher runs at publish time, spawns a Go binary it
locates relative to `__dirname`. The artifact embeds the target's
binary, extracts it at boot to a per-version temp directory
(`scripts/lib/serverArtifactRuntime.ts`), and points `ESBUILD_BINARY_PATH` at
it. The compile itself fails if the finished binary still contains the build
machine's `node_modules` path.

The build embeds both the plugin worker and the image variant worker. The
release workflow stages the downloads, then boots the Linux x64 and ARM64
archives on separate native Ubuntu 24.04 runners before uploading the server
downloads to the release. Each smoke test uses fresh temporary storage. On
Linux, HTTP requests go through the CMS Unix socket and a loopback bridge
forwards WebSocket connections to that socket. The test verifies the manifest
and running version, creates an owner, checks WebP generation and a plugin
route, publishes pages and opens the admin app. It submits a published form
and reads the stored row, verifies a member through locally captured email,
checks restricted page access before and after logout, and confirms that a
page edit reaches a second editor over WebSockets.

To repeat the smoke test locally on a supported host after building the admin:

```sh
bun run release:server-artifacts
bun scripts/smoke-server-artifact.ts "$(bun -p 'require("./package.json").version')"
```

Release notes should link to:

- [railway.md](railway.md)
- [render.md](render.md)
- [vps.md](vps.md)
- [docker-image.md](docker-image.md)
- [backup-restore.md](backup-restore.md)

## Operator Update Command

Image-based VPS Compose installs update the app container without touching DB/uploads volumes:

```sh
docker compose -f compose.prod.yml pull app
docker compose -f compose.prod.yml up -d
```

SQLite installs include the SQLite override when running commands:

```sh
docker compose -f compose.prod.yml -f compose.sqlite.yml pull app
docker compose -f compose.prod.yml -f compose.sqlite.yml up -d
```

Railway installs should use Docker image source and Railway Image Auto Updates rather than connecting to this GitHub repository as a service source.

Render installs use image-backed Blueprints. Operators upgrade by changing the image tag in their Render service or by redeploying from an updated template repository.

## Source Build Testing

When testing a release candidate before publishing GHCR images, build from a source checkout:

```sh
docker compose -f compose.prod.yml -f compose.build.yml up -d --build
```

Or build and tag an image manually:

```sh
docker build -t ghcr.io/corebunch/instatic:dev .
INSTATIC_IMAGE=ghcr.io/corebunch/instatic:dev docker compose -f compose.prod.yml up -d
```

## GitHub Actions Shape

The release workflow should:

- run tests and build checks
- log in to GitHub Container Registry with `GITHUB_TOKEN`
- build `Dockerfile` for `linux/amd64` and `linux/arm64` on separate native GitHub-hosted runners
- merge the two per-architecture digests into one manifest
- tag that manifest with the semver tag and the minor tag for `v*` tags, plus the major tag from `1.0.0` on
- tag `latest` for tagged releases
- create a release bundle with the Compose files and deployment docs
- include the Render Blueprint templates in the release bundle
- cross-compile the server and CLI on macOS ARM64, exercise both on each Linux architecture and sign both lists before publication

The `image-build` job runs once per architecture on a native GitHub-hosted runner (`ubuntu-latest` and `ubuntu-24.04-arm`) and pushes its image by digest. The `image` job then merges the digests into the published manifest with `docker buildx imagetools create`. Nothing is built under QEMU, which made the original arm64 release gate too slow.

The per-architecture images stay in GHCR as untagged package versions that the tagged manifests point at. Do not delete untagged versions of the `instatic` package: a cleanup of them breaks every multi-architecture tag.

## Image Registry

GHCR (`ghcr.io/corebunch/instatic`) is the only published registry. It is produced directly by the release workflow, is public, and has no aggressive anonymous pull-rate limits — use it in every Compose file, template, and deployment guide. There is no Docker Hub mirror; if one is ever wanted, add a `Mirror To Docker Hub` job plus `DOCKERHUB_USERNAME` / `DOCKERHUB_TOKEN` repository secrets.

## GHCR Visibility

After the first successful tagged release, open the package page for `ghcr.io/corebunch/instatic` in GitHub Packages and set visibility to public.

Verify anonymous pulls work:

```sh
docker logout ghcr.io
docker pull ghcr.io/corebunch/instatic:latest
```

## Related

- [deployment/README.md](README.md) — deployment overview
- [docker-image.md](docker-image.md) — runtime image contract
- [render.md](render.md) — Render Blueprint contract
- `Dockerfile` — image build
- `compose.prod.yml` — production image consumer
- `docs/deployment/render/sqlite/render.yaml`, `docs/deployment/render/postgres/render.yaml` — Render Blueprint templates
