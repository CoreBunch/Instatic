/**
 * SQLite operations the Manager API runs outside the server's own `DbClient`:
 * taking a consistent copy of the live database, and inspecting or preparing
 * a staged database file before it replaces the live one.
 *
 * Postgres instances have no file to copy. They reach the same SQLite file
 * format through `postgresBridge.ts`; callers branch on {@link sqlitePathOf}.
 * Staged databases are always SQLite files, whichever engine will run them.
 */
import { Database } from 'bun:sqlite'
import { lstatSync } from 'node:fs'
import { resolve } from 'node:path'
import { isSqliteUrl, parseSqlitePath } from '../db'
import { holdCampaigns } from '../mail/campaigns/copies'
import { memberCredentialRevocations } from '../members/recovery'

/** Absolute path of the live SQLite file, or null for a Postgres instance. */
export function sqlitePathOf(databaseUrl: string): string | null {
  if (!isSqliteUrl(databaseUrl)) return null
  return resolve(parseSqlitePath(databaseUrl))
}

/**
 * Write a consistent, compacted copy of the live database to `dest`.
 * `VACUUM INTO` is SQLite's documented live-safe backup: under WAL it reads a
 * snapshot while the server keeps writing.
 */
export function vacuumInto(dbPath: string, dest: string): void {
  const db = new Database(dbPath)
  try {
    db.exec('PRAGMA busy_timeout = 10000')
    db.query('VACUUM INTO ?').run(dest)
  } finally {
    db.close()
  }
}

export interface StagedDatabaseReport {
  integrityOk: boolean
  migrationIds: string[]
}

/** Integrity-check a staged database file and read the migrations it carries. */
export function inspectStagedDatabase(file: string): StagedDatabaseReport {
  const db = new Database(file)
  try {
    const integrity = db.query<{ integrity_check: string }, []>('PRAGMA integrity_check').all()
    const integrityOk = integrity.length === 1 && integrity[0]?.integrity_check === 'ok'
    const hasTable = db
      .query<{ name: string }, []>("select name from sqlite_master where type = 'table' and name = 'schema_migrations'")
      .all().length > 0
    const migrationIds = hasTable
      ? db.query<{ id: string }, []>('select id from schema_migrations order by id').all().map((row) => row.id)
      : []
    return { integrityOk, migrationIds }
  } finally {
    db.close()
  }
}

// Shared by SQLite Manager snapshots and isolated PostgreSQL recovery. A new
// `*_hash` column belongs here, or among the kept ones in
// `offlineSessionReset.test.ts`, which fails until it is listed.
export const sessionRevocations = {
  sessions: 'delete from sessions',
  user_password_resets: 'delete from user_password_resets',
  ...memberCredentialRevocations,
  ai_mcp_oauth_tokens: 'delete from ai_mcp_oauth_tokens',
  ai_mcp_oauth_codes: 'delete from ai_mcp_oauth_codes',
  site_branch_previews: 'delete from site_branch_previews',
  // Expired rather than cleared: without its hash the row would be an ordinary
  // suspended account, which cannot be invited again.
  users: "update users set invitation_expires_at = '1970-01-01T00:00:00.000Z' where invitation_hash is not null",
  service_accounts: 'update service_accounts set token_hash = null, code_hash = null, code_challenge = null, code_expires_at = null',
}

/**
 * Drop every login credential the server itself issued from a staged
 * database: browser sessions, paired CLI credentials, MCP OAuth codes and
 * tokens, branch preview links and admin invitation links. Credentials
 * minted on the source machine must not become valid on the host the data is
 * pushed to. Connector tokens an operator created on purpose are site
 * configuration and travel with the rest of the data.
 */
export function revokeStagedSessions(file: string): void {
  runOnStaged(file, sessionRevocations)
}

/** Keep a copy from emailing the members the site it was made from still writes to. */
export function holdStagedCampaigns(file: string): void {
  runOnStaged(file, holdCampaigns)
}

/** Run each statement whose table the database has: it may come from an older release. */
function runOnStaged(file: string, statements: Record<string, string>): void {
  const db = new Database(file, { readwrite: true, create: false })
  try {
    db.exec('pragma trusted_schema=off')
    const tables = new Set(
      db.query<{ name: string }, []>("select name from sqlite_master where type = 'table'").all().map((row) => row.name),
    )
    // The users table is older than invitations: a snapshot from before them
    // has none to expire, and no column to name.
    if (!db.query("select 1 from pragma_table_info('users') where name = 'invitation_hash'").get()) tables.delete('users')
    db.transaction(() => {
      for (const [table, statement] of Object.entries(statements)) {
        if (tables.has(table)) db.exec(statement)
      }
    })()
  } finally {
    db.close()
  }
}

/** Before the first isolated boot, reject pending restores that could
 * replace the scrubbed copy during startup. */
export function prepareSqliteCopy(directory: string) {
  const file = resolve(directory, 'site.db')
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size === 0 ||
      lstatSync(resolve(directory, 'manager/pending.json'), { throwIfNoEntry: false })) {
    throw new Error('Expected an isolated SQLite copy')
  }
  revokeStagedSessions(file)
  holdStagedCampaigns(file)
}

/**
 * Fold the write-ahead log of a database nobody has open into its main file.
 * Best effort: a file that cannot be opened is left as it is.
 */
export function checkpointDatabase(file: string): void {
  try {
    const db = new Database(file)
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    } finally {
      db.close()
    }
  } catch {
    // The file is about to be set aside as an undo copy either way.
  }
}
