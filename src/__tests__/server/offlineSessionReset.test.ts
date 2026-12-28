import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
        expect(rows).toEqual(table === 'service_accounts'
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
