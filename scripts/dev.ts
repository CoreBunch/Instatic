/**
 * One-command dev server.
 *
 * `bun run dev` is the only thing a developer should need.
 *
 * Default behaviour (no DATABASE_URL in the environment): the script uses
 * SQLite at ./.tmp/dev.db — no Docker or any other external services required.
 * The parent directory is created automatically on first run.
 *
 * Postgres mode: set DATABASE_URL=postgres://... to run against a Postgres
 * database. The script will manage a local docker postgres for you:
 *
 *   1. Verifies the docker daemon is reachable.
 *   2. Starts the `postgres` compose service if it isn't running.
 *   3. Stops the `app` compose service if it IS running (it would
 *      otherwise hold port 3001 and block the local cms).
 *   4. Waits until postgres actually accepts connections.
 *
 * Either way, the script then:
 *
 *   - Runs `bun install --frozen-lockfile` so a checkout pulled after a
 *     dependency change does not start a CMS that dies on its first import.
 *   - Refuses to start a second stack on a database another `bun run dev`
 *     is already using (see scripts/lib/devInstanceLock.ts).
 *   - Takes ports 3001 (cms) and 5173 (vite), or the next free ones, so
 *     stacks from several worktrees run side by side. A stack off the
 *     default ports gets its own editor origin allow-listed and its own
 *     cookie names, so it cannot sign another stack out. `PORT` or
 *     `VITE_PORT` set explicitly is used as given, and a busy one stops.
 *   - Spawns the cms (`bun --watch server/index.ts`) and vite
 *     (`bun node_modules/vite/bin/vite.js --host 127.0.0.1`) as children, forwarding their output
 *     and signals so Ctrl+C cleanly kills both.
 */

import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isSqliteUrl } from '../server/db'
import { devStackBunError } from '../server/bunVersion'
import { bunCommand, viteCommand } from './lib/bunCommand'
import { ensureDependencies } from './lib/ensureDependencies'
import { acquireDevLock, databaseIdentity } from './lib/devInstanceLock'
import { findFreePort, isPortFree } from './lib/ports'

const DEFAULT_CMS_PORT = 3001
const DEFAULT_VITE_PORT = 5173
/** `bun run e2e:serve` defaults to this port (scripts/e2e-server.ts); a dev stack never takes it. */
const E2E_DEFAULT_PORT = 3002
const POSTGRES_HOST = '127.0.0.1'
const POSTGRES_PORT = 5433
const DATABASE_URL = process.env.DATABASE_URL ?? 'sqlite:./.tmp/dev.db'

const decoder = new TextDecoder()

function log(msg: string): void {
  console.error(`[dev] ${msg}`)
}

function fail(msg: string): never {
  log(msg)
  process.exit(1)
}

// --- docker helpers -------------------------------------------------------

function dockerInstalled(): boolean {
  const result = Bun.spawnSync(['docker', '--version'], {
    stdout: 'ignore',
    stderr: 'ignore',
  })
  return result.exitCode === 0
}

function dockerDaemonRunning(): boolean {
  const result = Bun.spawnSync(['docker', 'info'], {
    stdout: 'ignore',
    stderr: 'ignore',
  })
  return result.exitCode === 0
}

interface ComposeServiceState {
  state: 'running' | 'exited' | 'paused' | 'created' | 'restarting' | 'dead' | 'absent'
}

/**
 * Reads the state of a compose service. Handles both the NDJSON output
 * from older docker-compose versions and the JSON-array output from newer
 * versions; returns 'absent' when no entry is found.
 */
function getComposeServiceState(service: string): ComposeServiceState['state'] {
  const result = Bun.spawnSync(
    ['docker', 'compose', 'ps', '--all', '--format', 'json', service],
    { stdout: 'pipe', stderr: 'pipe' },
  )
  if (result.exitCode !== 0) return 'absent'

  const stdout = decoder.decode(result.stdout).trim()
  if (!stdout) return 'absent'

  const parseEntry = (raw: unknown): ComposeServiceState['state'] | null => {
    if (!raw || typeof raw !== 'object') return null
    const entry = raw as { Service?: string; State?: string; Name?: string }
    if (entry.Service !== service) return null
    const state = entry.State?.toLowerCase()
    if (
      state === 'running' ||
      state === 'exited' ||
      state === 'paused' ||
      state === 'created' ||
      state === 'restarting' ||
      state === 'dead'
    ) {
      return state
    }
    return null
  }

  // Newer compose: a single JSON array.
  if (stdout.startsWith('[')) {
    try {
      const arr = JSON.parse(stdout) as unknown[]
      for (const entry of arr) {
        const state = parseEntry(entry)
        if (state) return state
      }
    } catch {
      // fall through to NDJSON
    }
  }

  // Older / default compose: one JSON object per line.
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const state = parseEntry(JSON.parse(trimmed))
      if (state) return state
    } catch {
      // ignore unparseable lines
    }
  }

  return 'absent'
}

function runDocker(args: string[], description: string): void {
  log(description)
  const result = Bun.spawnSync(['docker', ...args], {
    stdout: 'inherit',
    stderr: 'inherit',
  })
  if (result.exitCode !== 0) {
    fail(`\`docker ${args.join(' ')}\` exited with code ${result.exitCode}.`)
  }
}

function ensurePostgresRunning(): void {
  const state = getComposeServiceState('postgres')
  switch (state) {
    case 'running':
      log('Docker postgres is already running.')
      return
    case 'exited':
    case 'created':
    case 'paused':
    case 'restarting':
    case 'dead':
      runDocker(
        ['compose', 'start', 'postgres'],
        `Docker postgres is ${state} — starting it...`,
      )
      return
    case 'absent':
      runDocker(
        ['compose', 'up', '-d', 'postgres'],
        'Docker postgres container not found — creating it...',
      )
      return
  }
}

function stopAppContainerIfRunning(): void {
  const state = getComposeServiceState('app')
  if (state === 'running') {
    runDocker(
      ['compose', 'stop', 'app'],
      'Docker `app` container is running — stopping it (it would conflict with the local cms on port 3001)...',
    )
  }
}

async function waitForPostgresReady(timeoutMs = 60_000): Promise<void> {
  log(`Waiting for postgres at ${POSTGRES_HOST}:${POSTGRES_PORT}...`)
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const result = Bun.spawnSync(
      [
        'docker',
        'compose',
        'exec',
        '-T',
        'postgres',
        'pg_isready',
        '-U',
        'instatic',
        '-d',
        'instatic',
      ],
      { stdout: 'ignore', stderr: 'ignore' },
    )
    if (result.exitCode === 0) {
      log('Postgres is accepting connections.')
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  fail(`Postgres did not become ready within ${timeoutMs}ms.`)
}

// --- main -----------------------------------------------------------------

// Refuse before touching anything: on a Bun older than the Vite proxy needs,
// the stack comes up looking healthy and the editor never connects.
const bunError = devStackBunError(Bun.version)
if (bunError) fail(bunError)

if (isSqliteUrl(DATABASE_URL)) {
  const dbPath = DATABASE_URL.replace(/^sqlite:|^file:/, '')
  await mkdir(dirname(dbPath), { recursive: true })
  log(`Using SQLite at ${dbPath} — skipping Postgres docker provisioning`)
} else {
  if (!dockerInstalled()) {
    fail('Docker is not installed. Install Docker Desktop, or set DATABASE_URL to point at your own postgres.')
  }
  if (!dockerDaemonRunning()) {
    fail('Docker daemon is not running. Start Docker Desktop, or set DATABASE_URL to point at your own postgres.')
  }
  ensurePostgresRunning()
  stopAppContainerIfRunning()
  await waitForPostgresReady()
}

await ensureDependencies(log)

/**
 * The port from `envName` when it is set (busy means stop: the developer
 * asked for that port), otherwise the first free one from `fallback` up.
 */
function choosePort(envName: 'PORT' | 'VITE_PORT', fallback: number, reserved: Set<number>): number {
  const requested = process.env[envName]
  if (requested !== undefined) {
    const port = Number(requested)
    if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`${envName}=${requested} is not a port number.`)
    if (!isPortFree(port)) fail(`Port ${port} (${envName}) is already in use. Unset ${envName} to take the next free port.`)
    return port
  }
  return findFreePort(fallback, reserved)
}

const CMS_PORT = choosePort('PORT', DEFAULT_CMS_PORT, new Set([E2E_DEFAULT_PORT]))
const VITE_PORT = choosePort('VITE_PORT', DEFAULT_VITE_PORT, new Set([E2E_DEFAULT_PORT, CMS_PORT]))
const EDITOR_URL = `http://localhost:${VITE_PORT}`
const ON_DEFAULT_PORTS = CMS_PORT === DEFAULT_CMS_PORT && VITE_PORT === DEFAULT_VITE_PORT

const lock = acquireDevLock(databaseIdentity(DATABASE_URL), { pid: process.pid, editorUrl: EDITOR_URL })
if (!lock.ok) {
  fail(
    `Another \`bun run dev\` (pid ${lock.holder.pid}, ${lock.holder.editorUrl}) is already using this database. ` +
      'Two stacks on one database overwrite each other\'s edits. Use that stack, stop it, ' +
      'or start this one from another worktree or with its own DATABASE_URL.',
  )
}
process.on('exit', lock.release)

log('')
if (!ON_DEFAULT_PORTS) log('The default ports are taken, so this stack runs on the next free ones.')
log(`Open the editor at:  ${EDITOR_URL}`)
log(`CMS API runs on:     http://localhost:${CMS_PORT} (you usually don't open this directly)`)
log('')

// Off the default ports this stack needs its editor origin accepted by the
// CMS (the built-in allowlist only knows 5173/5174) and its own cookie names
// (browsers share cookies across ports, so stacks would sign each other out).
const portScopedEnv: Record<string, string> = ON_DEFAULT_PORTS
  ? {}
  : {
      VITE_ALLOWED_ORIGIN: process.env.VITE_ALLOWED_ORIGIN ?? EDITOR_URL,
      INSTATIC_COOKIE_SUFFIX: process.env.INSTATIC_COOKIE_SUFFIX ?? String(CMS_PORT),
    }

// --- spawn cms + vite -----------------------------------------------------

interface DevProcess {
  name: string
  command: string[]
  env?: Record<string, string>
}

const processes: DevProcess[] = [
  {
    name: 'cms',
    command: bunCommand('--watch', 'server/index.ts'),
    env: {
      PORT: String(CMS_PORT),
      DATABASE_URL,
      STATIC_DIR: process.env.STATIC_DIR ?? './dist',
      UPLOADS_DIR: process.env.UPLOADS_DIR ?? './uploads',
      ...portScopedEnv,
    },
  },
  {
    name: 'vite',
    command: viteCommand('--host', '127.0.0.1', '--port', String(VITE_PORT), '--strictPort'),
    // vite.config.ts reads PORT for the proxy target. Inheriting it from the
    // developer's shell happened to work only because CMS_PORT's default
    // matches the config's; pass it explicitly so the two can't drift.
    env: { PORT: String(CMS_PORT) },
  },
]

const children: Bun.Subprocess[] = []
let shuttingDown = false

function stopChildren(signal: NodeJS.Signals = 'SIGTERM'): void {
  for (const child of children) {
    if (child.exitCode === null) child.kill(signal)
  }
}

for (const cfg of processes) {
  const child = Bun.spawn(cfg.command, {
    env: { ...process.env, ...cfg.env },
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  })
  children.push(child)
  void child.exited.then((code) => {
    if (shuttingDown) return
    shuttingDown = true
    stopChildren()
    process.exit(code)
  })
}

process.on('SIGINT', () => {
  shuttingDown = true
  stopChildren('SIGINT')
})

process.on('SIGTERM', () => {
  shuttingDown = true
  stopChildren('SIGTERM')
})
