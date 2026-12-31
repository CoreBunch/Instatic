import { describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import { pgMigrations } from '../../../server/db/migrations-pg'
import { sqliteMigrations } from '../../../server/db/migrations-sqlite'
import { SYSTEM_ROLES } from '../../../server/auth/capabilities'

describe('CMS migrations', () => {
  it('creates the required CMS tables', () => {
    const sql = pgMigrations.map((m) => m.sql).join('\n')
    expect(sql).toContain('create table if not exists site')
    expect(sql).toContain('create table if not exists users')
    expect(sql).toContain('create table if not exists roles')
    expect(sql).toContain('create table if not exists sessions')
    expect(sql).toContain('create table if not exists audit_events')
    // Unified content store — pages and components live in data_tables/data_rows
    expect(sql).toContain('create table if not exists data_tables')
    expect(sql).toContain('create table if not exists data_rows')
    expect(sql).toContain('create table if not exists data_row_versions')
    expect(sql).toContain('create table if not exists media_assets')
    expect(sql).toContain('create table if not exists published_runtime_assets')
    // Legacy page-specific tables must NOT be present
    expect(sql).not.toContain('create table if not exists pages ')
    expect(sql).not.toContain('create table if not exists page_versions')
  })

  it('stores row content and field definitions as jsonb', () => {
    const sql = pgMigrations.map((m) => m.sql).join('\n')
    // data_rows stores all cell values in cells_json
    expect(sql).toContain('cells_json jsonb not null')
    // data_tables stores field definitions in fields_json
    expect(sql).toContain('fields_json jsonb not null')
  })

  it('stores folder sort order for media folders', () => {
    const sql = pgMigrations.map((m) => m.sql).join('\n')
    expect(sql).toContain('sort_order integer not null default 0')
  })

  it('stores ownership metadata for content, media, and published versions', () => {
    const pgSql = pgMigrations.map((m) => m.sql).join('\n')
    const sqliteSql = sqliteMigrations.map((m) => m.sql).join('\n')

    for (const sql of [pgSql, sqliteSql]) {
      expect(sql).toContain('created_by_user_id text references users(id) on delete set null')
      expect(sql).toContain('updated_by_user_id text references users(id) on delete set null')
      expect(sql).toContain('author_user_id text references users(id) on delete set null')
      expect(sql).toContain('published_by_user_id text references users(id) on delete set null')
      expect(sql).toContain('uploaded_by_user_id text references users(id) on delete set null')
    }

    expect(pgSql).not.toContain('published_by text references users(id)')
    expect(sqliteSql).not.toContain('published_by text references users(id)')
  })

  it('does not keep retired single-admin schema names', () => {
    const sql = pgMigrations.map((m) => m.sql).join('\n')
    expect(sql).not.toContain('admin_users')
    expect(sql).not.toContain('admin_user_id')
    expect(sql).not.toContain('site_singleton')
  })

  it('seeds the expected system roles in both dialects', () => {
    const pgSql = pgMigrations.map((m) => m.sql).join('\n')
    const sqliteSql = sqliteMigrations.map((m) => m.sql).join('\n')
    for (const role of SYSTEM_ROLES) {
      expect(pgSql).toContain(`'${role.slug}'`)
      expect(sqliteSql).toContain(`'${role.slug}'`)
      for (const capability of role.capabilities) {
        expect(pgSql).toContain(capability)
        expect(sqliteSql).toContain(capability)
      }
    }
  })

  it('grants deployment only to Owner and Admin and preserves existing role grants', () => {
    const db = new Database(':memory:')
    try {
      db.exec(`
        create table roles (id text primary key, capabilities_json text not null, updated_at text);
        insert into roles (id, capabilities_json) values
          ('owner', '["roles.manage"]'),
          ('admin', '["plugins.configure","deploy.manage"]'),
          ('custom', '["plugins.configure"]');
      `)
      const migration = sqliteMigrations.find(candidate => candidate.id === '058_static_deploy_capability')
      if (!migration) throw new Error('Missing deployment capability migration')
      db.exec(migration.sql)
      const grants = db.query<{ id: string; capabilities_json: string }, []>(
        'select id, capabilities_json from roles order by id',
      ).all()
      expect(grants).toEqual([
        { id: 'admin', capabilities_json: '["plugins.configure","deploy.manage"]' },
        { id: 'custom', capabilities_json: '["plugins.configure"]' },
        { id: 'owner', capabilities_json: '["roles.manage","deploy.manage"]' },
      ])
    } finally {
      db.close()
    }
  })

  it('removes legacy roles.manage grants only from non-Owner roles', () => {
    const db = new Database(':memory:')
    try {
      db.exec(`
        create table roles (
          id text primary key,
          capabilities_json text not null,
          updated_at text not null default current_timestamp
        );
        insert into roles (id, capabilities_json) values
          ('owner', '["users.manage","roles.manage"]'),
          ('legacy-custom', '["users.manage","roles.manage"]'),
          ('ordinary-custom', '["site.read"]');
      `)
      const migration = sqliteMigrations.find(
        (candidate) => candidate.id === '025_remove_non_owner_role_management',
      )
      expect(migration).toBeDefined()
      db.exec(migration!.sql)

      const rows = db.query<{ id: string; capabilities_json: string }, []>(
        'select id, capabilities_json from roles order by id',
      ).all()
      const capabilities = new Map(
        rows.map((row) => [row.id, JSON.parse(row.capabilities_json) as string[]]),
      )
      expect(capabilities.get('owner')).toEqual(['users.manage', 'roles.manage'])
      expect(capabilities.get('legacy-custom')).toEqual(['users.manage'])
      expect(capabilities.get('ordinary-custom')).toEqual(['site.read'])
    } finally {
      db.close()
    }
  })
})
