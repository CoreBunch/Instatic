import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSqliteClient } from '../../../server/db/sqlite'
import { sqliteMigrations } from '../../../server/db/migrations-sqlite'
import { runMigrations } from '../../../server/db/runMigrations'
import { prepareSqliteCopy, sessionRevocations } from '../../../server/manager/database'

test('offline SQLite preparation invalidates all issued login state before first startup', () => {
  const root = mkdtempSync(join(tmpdir(), 'offline-session-'))
  const file = join(root, 'site.db')
  try {
    expect(() => prepareSqliteCopy(root)).toThrow()
    const source = new Database(file)
    try {
      for (const table of Object.keys(sessionRevocations)) {
        source.exec(`create table ` + table + ` (id integer primary key, token_hash text, code_hash text, code_challenge text, code_expires_at text)`)
        source.exec(`insert into ` + table + ` values (1,'test','test','test','test')`)
      }
    } finally {
      source.close()
    }
    prepareSqliteCopy(root)
    prepareSqliteCopy(root)
    const result = new Database(file, { readonly: true })
    try {
      for (const table of Object.keys(sessionRevocations)) {
        const rows = result.query('select * from ' + table).all()
        // This users table predates invitations, so nothing in it is touched.
        if (table === 'users') expect(rows).toHaveLength(1)
        else expect(rows).toEqual(table === 'service_accounts'
          ? [{ id: 1, token_hash: null, code_hash: null, code_challenge: null, code_expires_at: null }] : [])
      }
    } finally {
      result.close()
    }
    mkdirSync(join(root, 'manager'))
    writeFileSync(join(root, 'manager', 'pending.json'), '{}')
    expect(() => prepareSqliteCopy(root)).toThrow('isolated')
  } finally {
    rmSync(root, { force: true, recursive: true })
  }
})

test('every migrated column that stores a hash is revoked or kept on purpose', async () => {
  const kept = [
    // Connector tokens an operator created are site configuration.
    'ai_mcp_connectors.token_hash',
    // Passwords travel with their accounts.
    'members.password_hash', 'users.password_hash',
    // App sign-ins waiting for an answer: they expire within ten minutes.
    'member_app_pairs.device_hash', 'member_app_pairs.email_hash', 'member_app_pairs.request_hash',
    'member_app_requests.browser_hash', 'member_app_requests.id_hash',
    // Which address an email went to, or must never be written to again.
    'mail_deliveries.address_hash', 'mail_suppressions.address_hash',
    // Fingerprints of content, not credentials.
    'data_row_versions.page_tree_hash', 'media_assets.blur_hash', 'media_assets.content_hash',
    'plugin_media_sources.content_hash', 'site_branch_bases.content_hash',
    'site_branch_merge_requests.content_hash', 'site_snapshots.content_hash',
  ]
  const db = createSqliteClient(':memory:')
  try {
    await runMigrations(db, sqliteMigrations)
    const { rows } = await db.unsafe<{ tbl: string; col: string }>(`
      select t.name as tbl, c.name as col from sqlite_master t join pragma_table_info(t.name) c
      where t.type = 'table' and c.name like '%\\_hash' escape '\\'
    `)
    const columns = rows.map(({ tbl, col }) => `${tbl}.${col}`)
    expect(columns).toEqual(expect.arrayContaining(kept))
    // A table that is only partly kept must name the column it revokes.
    const revoked = (tbl: string, col: string) => {
      const statement = Object.entries(sessionRevocations).find(([table]) => table === tbl)?.[1]
      return statement !== undefined && (statement.startsWith('delete ') || statement.includes(col))
    }
    expect(rows.filter(({ tbl, col }) => !revoked(tbl, col) && !kept.includes(`${tbl}.${col}`))).toEqual([])
  } finally {
    await db.close()
  }
})
