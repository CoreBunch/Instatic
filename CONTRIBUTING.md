# Contributing To Instatic

Thanks for helping improve Instatic. The project is self-hosted and has live installations, so contributions should favor clean architecture inside the codebase while keeping what users and plugin authors rely on stable.

## Start Here

1. Read [README.md](README.md) for product context and local setup.
2. Read [docs/README.md](docs/README.md) for the documentation map.
3. Read [docs/architecture.md](docs/architecture.md) before changing cross-cutting code.
4. For deployment changes, read [docs/deployment/README.md](docs/deployment/README.md).

## Local Development

Use Bun for all project commands:

```sh
bun install
bun run dev
```

The default local database is SQLite at `.tmp/dev.db`. Postgres mode is selected by setting `DATABASE_URL`.

`bun run dev` runs `bun install --frozen-lockfile` before starting the servers, so after a `git pull` it is the only command you need.

It uses ports 3001 (server) and 5173 (editor). When those are taken, for example by a stack from another worktree, it takes the next free ones and prints the editor URL to open. Each stack gets its own sign-in, so stacks on different ports do not sign each other out. A second `bun run dev` on a database another stack is already using is refused, because the two would overwrite each other's edits. Set `PORT` or `VITE_PORT` to pin a port; a pinned port that is busy stops the script.

Useful checks:

```sh
bun run build
bun test
bun run lint
```

For Docker changes:

```sh
docker build -t instatic:local .
docker compose -f compose.prod.yml -f compose.sqlite.yml -f compose.build.yml config
```

## Pull Requests

- Keep PRs focused on one problem.
- Include tests for behavior changes.
- Update docs in the same PR when behavior, configuration, public APIs, or deployment instructions change.
- Use TypeBox at untyped boundaries.
- Use existing UI primitives in `src/ui/components/` for admin UI controls.
- Do not add provider SDKs, `zod`, Tailwind, `react-router-dom`, or third-party icon packages.

## Project Conventions

Internal code carries no compatibility promise. Do not add deprecation shims or backwards-compatibility wrappers for old internal APIs. If a shape is wrong, update the source of truth and all callers in the same change.

Three things are promises to people outside the codebase and must not break within a major version: the database schema (additive migrations only), the parts of the plugin SDK marked stable, and stored content.

Important rules live in:

- [docs/reference/typebox-patterns.md](docs/reference/typebox-patterns.md)
- [docs/reference/database-dialects.md](docs/reference/database-dialects.md)
- [docs/reference/page-tree.md](docs/reference/page-tree.md)
- [docs/reference/react-compiler.md](docs/reference/react-compiler.md)
- [docs/reference/ui-primitives.md](docs/reference/ui-primitives.md)

## Reporting Security Issues

Do not report vulnerabilities in public issues. Follow [SECURITY.md](SECURITY.md).
