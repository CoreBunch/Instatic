# Security Policy

Instatic is self-hosted software. Security reports are taken seriously and handled privately until a fix is released.

## Supported Versions

Security fixes are released in the latest version. All new work, security fixes included, ships there, and older versions do not receive separate fixes, so everyone is encouraged to run the latest release.

Upgrading within a major version is always safe: it keeps your content and settings, and plugins built on the stable SDK, working. Before a new major version ships, we will say how long the previous one keeps receiving security fixes.

How to upgrade each install type: [docs/deployment/upgrading.md](docs/deployment/upgrading.md).

## Reporting A Vulnerability

Use GitHub's private vulnerability reporting for this repository:

```txt
https://github.com/corebunch/instatic/security/advisories/new
```

If private vulnerability reporting is unavailable, open a minimal public issue asking for a private reporting channel. Do not include exploit details, secret material, vulnerable URLs, or proof-of-concept payloads in that public issue.

Helpful reports include:

- affected version, commit, or Docker image tag
- deployment mode, for example SQLite Compose, Postgres Compose, Railway, or Render
- clear reproduction steps
- impact and expected attacker capabilities
- any relevant logs with secrets redacted

## Scope

In scope:

- authentication, authorization, session, MFA, and CSRF issues
- plugin sandbox escapes or permission bypasses
- server-side request forgery or unsafe network access
- path traversal, unsafe upload handling, or published-output injection
- secret leakage from logs, exports, bundles, or admin APIs

Out of scope:

- local developer database contents
- reports requiring full server owner access without a privilege boundary bypass
- denial-of-service reports that only exhaust intentionally limited local resources without a realistic public deployment path

Maintainers will acknowledge valid private reports, triage impact, and coordinate fixes before public disclosure.
