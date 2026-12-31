import type { Migration } from './runMigrations'

/**
 * SQLite dialect — single consolidated baseline. Mirrors `migrations-pg.ts`
 * step-for-step (see that file's header for the consolidation rationale).
 *
 * Dialect translations applied throughout:
 *   jsonb            → text         (stored as JSON strings; the SQLite
 *                                     adapter auto-parses any `_json` column
 *                                     on read and stringifies on write)
 *   timestamptz      → text         (ISO 8601 strings)
 *   bytea            → blob
 *   bigint           → integer      (SQLite integers are 64-bit)
 *   boolean          → integer      (1 / 0; repos use Boolean(row.enabled))
 *   default now()    → default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
 *   '{}'::jsonb      → '{}'         (no PG cast syntax)
 *   distinct on (…)  → window-function subquery (see repository code; the
 *                                     baseline does not need this form)
 *   pg_constraint    → not used     (SQLite FKs are declared inline; the
 *                                     baseline orders CREATE TABLEs so no
 *                                     cycle requires the PG-style guarded
 *                                     ALTER TABLE)
 *
 * Migration IDs and order are identical to `migrations-pg.ts` — enforced by
 * `src/__tests__/architecture/migration-parity.test.ts`.
 *
 * Pages and Visual Components are stored in data_tables / data_rows — the
 * same unified store as posts. The legacy "pages" and "page_versions" tables
 * have been removed from this baseline.
 */
/**
 * Every `*_at` text column that existed when migration 030 shipped. Rows
 * stamped by SQL `current_timestamp` hold `YYYY-MM-DD HH:MM:SS`, which sorts
 * before the ISO 8601 `T` form written from JS and compares wrongly against a
 * bound ISO cutoff (`published_at >= ${sinceIso}` misses the whole boundary
 * day). 030 rewrites those values in place so every timestamp column holds one
 * shape. Checked against the live schema by
 * `src/__tests__/db/iso-timestamp-migration.test.ts`.
 */
export const ISO_TIMESTAMP_COLUMNS_030: ReadonlyArray<readonly [table: string, columns: readonly string[]]> = [
  ['active_media_storage_adapter', ['elected_at']],
  ['active_media_variant_delegate', ['elected_at']],
  ['ai_conversations', ['created_at', 'updated_at', 'deleted_at']],
  ['ai_defaults', ['updated_at']],
  ['ai_mcp_connectors', ['created_at', 'last_used_at', 'revoked_at', 'expires_at']],
  ['ai_mcp_oauth_clients', ['created_at']],
  ['ai_mcp_oauth_codes', ['created_at', 'expires_at', 'consumed_at']],
  ['ai_mcp_oauth_tokens', ['created_at', 'expires_at', 'revoked_at']],
  ['ai_messages', ['created_at']],
  ['ai_model_pricing', ['refreshed_at']],
  ['ai_provider_credentials', ['created_at', 'updated_at', 'last_used_at']],
  ['audit_events', ['created_at']],
  ['collab_documents', ['updated_at']],
  ['data_row_redirects', ['created_at']],
  ['data_row_versions', ['published_at', 'created_at']],
  ['data_rows', ['created_at', 'updated_at', 'published_at', 'scheduled_publish_at', 'deleted_at']],
  ['data_tables', ['created_at', 'updated_at', 'deleted_at']],
  ['installed_plugins', ['installed_at', 'updated_at']],
  ['login_attempts', ['attempted_at']],
  ['media_assets', ['deleted_at', 'replaced_at', 'created_at']],
  ['media_folders', ['created_at']],
  ['media_smart_folders', ['created_at']],
  ['media_usage_refs', ['computed_at']],
  ['plugin_crash_events', ['occurred_at']],
  ['plugin_media_sources', ['created_at', 'updated_at']],
  ['plugin_records', ['created_at', 'updated_at']],
  ['plugin_schedule_runs', ['started_at', 'finished_at']],
  ['plugin_schedules', ['last_run_at', 'last_finished_at', 'next_run_at', 'claimed_at', 'created_at', 'updated_at']],
  ['plugin_secrets', ['created_at', 'updated_at']],
  ['published_runtime_assets', ['created_at']],
  ['roles', ['created_at', 'updated_at']],
  ['schema_migrations', ['applied_at']],
  ['sessions', ['created_at', 'last_seen_at', 'expires_at', 'revoked_at', 'mfa_passed_at', 'step_up_expires_at']],
  ['site', ['created_at', 'updated_at']],
  ['site_branch_merge_requests', ['resolved_at', 'created_at', 'updated_at']],
  ['site_branch_merges', ['undone_at', 'created_at']],
  ['site_branch_previews', ['expires_at', 'created_at', 'revoked_at']],
  ['site_branch_review_comments', ['created_at']],
  ['site_branches', ['created_at', 'updated_at']],
  ['site_snapshots', ['created_at']],
  ['user_preferences', ['updated_at']],
  ['users', ['last_login_at', 'password_updated_at', 'mfa_enabled_at', 'created_at', 'updated_at', 'deleted_at']],
]

function isoTimestampRewrite030(): string {
  return ISO_TIMESTAMP_COLUMNS_030.flatMap(([table, columns]) =>
    columns.map(
      (column) =>
        `update ${table} set ${column} = strftime('%Y-%m-%dT%H:%M:%fZ', ${column}) where ${column} like '____-__-__ __:__:__%';`,
    ),
  ).join('\n')
}

export const sqliteMigrations: Migration[] = [
  {
    id: '001_baseline',
    sql: `
      -- ─── Roles + Users ─────────────────────────────────────────────────────

      create table if not exists roles (
        id text primary key,
        slug text not null unique,
        name text not null,
        description text not null default '',
        is_system integer not null default 0,
        capabilities_json text not null default '[]',
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      -- Built-in roles seed. Owner AND Admin rows are force-resynced from
      -- code on every server boot (see syncSystemRoles in
      -- server/repositories/roles.ts), so adding new capabilities to code
      -- automatically propagates to both without a migration. The seeded
      -- capability lists below are the initial snapshot — the boot-time
      -- sync immediately overrides them with whatever the SYSTEM_ROLES
      -- arrays in server/auth/capabilities.ts declare. Client and Member
      -- are inserted on first boot only; subsequent edits via the admin
      -- UI are preserved.
      insert into roles (id, slug, name, description, is_system, capabilities_json)
      values
        ('owner', 'owner', 'Owner', 'Permanent installation owner with full system access.', 1, '["dashboard.read","site.read","site.structure.edit","site.content.edit","site.style.edit","pages.edit","pages.publish","content.create","content.edit.own","content.edit.any","content.publish.own","content.publish.any","content.manage","media.read","media.write","media.replace","media.delete","runtime.dependencies","storage.elect","storage.migrate","plugins.read","plugins.configure","plugins.install","plugins.lifecycle","users.manage","roles.manage","audit.read","data.custom.tables.read","data.custom.tables.manage","data.system.tables.read","data.system.tables.manage","data.rows.move","data.export","data.import","ai.chat","ai.tools.write","ai.providers.manage","ai.audit.read"]'),
        ('admin', 'admin', 'Admin', 'Full admin access (cannot manage roles).', 1, '["dashboard.read","site.read","site.structure.edit","site.content.edit","site.style.edit","pages.edit","pages.publish","content.create","content.edit.own","content.edit.any","content.publish.own","content.publish.any","content.manage","media.read","media.write","media.replace","media.delete","runtime.dependencies","storage.elect","storage.migrate","plugins.read","plugins.configure","plugins.install","plugins.lifecycle","users.manage","audit.read","data.custom.tables.read","data.custom.tables.manage","data.system.tables.read","data.system.tables.manage","data.rows.move","data.export","data.import","ai.chat","ai.tools.write","ai.providers.manage","ai.audit.read"]'),
        ('client', 'client', 'Client', 'Can edit page copy (text, images, links) but not structure or styles.', 1, '["dashboard.read","site.read","site.content.edit","media.read","data.custom.tables.read"]'),
        ('member', 'member', 'Member', 'Public-facing member account — no admin access by default.', 1, '[]')
      on conflict (id) do update
        set slug = excluded.slug,
            name = excluded.name,
            description = excluded.description,
            is_system = excluded.is_system,
            capabilities_json = excluded.capabilities_json,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');

      -- avatar_media_id is added via ALTER at the bottom (after media_assets
      -- exists) to mirror the PG dialect, which needs the deferred FK.
      create table if not exists users (
        id text primary key,
        email text not null,
        email_normalized text not null,
        display_name text not null,
        password_hash text not null,
        status text not null default 'active',
        role_id text not null references roles(id) on delete restrict,
        last_login_at text,
        failed_login_count integer not null default 0,
        locked_until text,
        password_updated_at text,
        mfa_enabled integer not null default 0,
        mfa_enabled_at text,
        mfa_totp_secret_ciphertext blob,
        mfa_totp_secret_iv blob,
        mfa_totp_secret_key_fingerprint text,
        mfa_recovery_code_hashes_json text not null default '[]',
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        deleted_at text,
        constraint users_status_check check (status in ('active', 'suspended'))
      );

      create unique index if not exists users_email_normalized_active_idx
        on users (email_normalized)
        where deleted_at is null;

      create unique index if not exists users_single_active_owner_idx
        on users (role_id)
        where role_id = 'owner' and status = 'active' and deleted_at is null;

      -- ─── Site ──────────────────────────────────────────────────────────────

      create table if not exists site (
        id text primary key default 'default',
        name text not null,
        settings_json text not null default '{}',
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      -- ─── Sessions + Audit ──────────────────────────────────────────────────

      create table if not exists sessions (
        id_hash text primary key,
        user_id text not null references users(id) on delete cascade,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        last_seen_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        expires_at text not null,
        revoked_at text,
        ip_address text,
        user_agent text,
        device_label text not null default '',
        mfa_passed_at text,
        step_up_expires_at text
      );

      create index if not exists sessions_user_idx
        on sessions (user_id, last_seen_at desc);

      create index if not exists sessions_user_active_idx
        on sessions (user_id, expires_at)
        where revoked_at is null;

      -- ─── User Preferences ─────────────────────────────────────────────────
      -- Mirror of the PG user_preferences table — see migrations-pg.ts for
      -- the full rationale. value_json is text here (parsed by the SQLite
      -- adapter on read thanks to the _json suffix); updated_at is an ISO
      -- string filled by the ISO-8601 strftime default. The composite primary key gives
      -- us (user_id, key) uniqueness AND the user_id-prefix lookup index in
      -- one declaration.
      create table if not exists user_preferences (
        user_id    text not null references users(id) on delete cascade,
        key        text not null,
        value_json text not null,
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        primary key (user_id, key)
      );

      create table if not exists audit_events (
        id text primary key,
        actor_user_id text references users(id) on delete set null,
        action text not null,
        target_type text,
        target_id text,
        metadata_json text not null default '{}',
        ip_address text,
        user_agent text,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      create index if not exists audit_events_created_idx
        on audit_events (created_at desc);

      -- Login-attempts audit. user_agent is captured so the Account →
      -- Sign-in history tab can derive a friendly "Browser on Platform"
      -- label per row.
      create table if not exists login_attempts (
        id text primary key,
        attempted_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        email_norm text,
        ip_address text,
        user_agent text,
        user_id text references users(id) on delete set null,
        result text not null
          constraint login_attempts_result_check
          check (result in ('success', 'bad_password', 'no_user', 'account_disabled', 'locked', 'rate_limited', 'mfa_failed'))
      );

      create index if not exists login_attempts_ip_idx
        on login_attempts (ip_address, attempted_at desc);

      create index if not exists login_attempts_email_idx
        on login_attempts (email_norm, attempted_at desc)
        where email_norm is not null;

      -- ─── Data tables (unified content schema) ─────────────────────────────
      --
      -- Pages and Visual Components are stored here alongside posts. The
      -- legacy "pages" and "page_versions" tables have been removed; all
      -- content now lives in data_rows keyed by table_id.

      create table if not exists data_tables (
        id text primary key,
        name text not null,
        slug text not null,
        kind text not null default 'data',
        route_base text not null default '',
        singular_label text not null,
        plural_label text not null,
        primary_field_id text not null default 'title',
        fields_json text not null default '[]',
        system integer not null default 0,
        created_by_user_id text references users(id) on delete set null,
        updated_by_user_id text references users(id) on delete set null,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        deleted_at text,
        constraint data_tables_kind_check check (kind in ('postType', 'data', 'page', 'component'))
      );

      create unique index if not exists data_tables_slug_active_idx
        on data_tables (slug)
        where deleted_at is null;

      -- ─── System table seeds ────────────────────────────────────────────────
      --
      -- Three system tables are seeded at boot. They are protected from rename
      -- and delete (system = 1). Users can add custom fields to them.

      insert into data_tables (id, name, slug, kind, route_base, singular_label, plural_label, primary_field_id, system, fields_json)
      values ('posts', 'Posts', 'posts', 'postType', '/posts', 'Post', 'Posts', 'title', 1,
        '[{"type":"text","id":"title","label":"Title","required":true,"builtIn":true},{"type":"text","id":"slug","label":"Slug","required":true,"builtIn":true},{"type":"richText","id":"body","label":"Body","format":"markdown","builtIn":true},{"type":"media","id":"featuredMedia","label":"Featured media","mediaKind":"image","builtIn":true},{"type":"text","id":"seoTitle","label":"SEO title","builtIn":true},{"type":"longText","id":"seoDescription","label":"SEO description","builtIn":true}]')
      on conflict (id) do update
        set name = excluded.name,
            slug = excluded.slug,
            kind = excluded.kind,
            route_base = excluded.route_base,
            singular_label = excluded.singular_label,
            plural_label = excluded.plural_label,
            primary_field_id = excluded.primary_field_id,
            system = excluded.system,
            fields_json = excluded.fields_json,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            deleted_at = null;

      insert into data_tables (id, name, slug, kind, route_base, singular_label, plural_label, primary_field_id, system, fields_json)
      values ('pages', 'Pages', 'pages', 'page', '', 'Page', 'Pages', 'title', 1,
        '[{"type":"text","id":"title","label":"Title","required":true,"builtIn":true},{"type":"text","id":"slug","label":"Slug","required":true,"builtIn":true},{"type":"pageTree","id":"body","label":"Body","required":true,"builtIn":true},{"type":"text","id":"seoTitle","label":"SEO title","builtIn":true},{"type":"longText","id":"seoDescription","label":"SEO description","builtIn":true},{"type":"boolean","id":"templateEnabled","label":"Template","builtIn":true},{"type":"longText","id":"templateTarget","label":"Template target","builtIn":true},{"type":"number","id":"templatePriority","label":"Template priority","integer":true,"builtIn":true}]')
      on conflict (id) do update
        set name = excluded.name,
            slug = excluded.slug,
            kind = excluded.kind,
            route_base = excluded.route_base,
            singular_label = excluded.singular_label,
            plural_label = excluded.plural_label,
            primary_field_id = excluded.primary_field_id,
            system = excluded.system,
            fields_json = excluded.fields_json,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            deleted_at = null;

      insert into data_tables (id, name, slug, kind, route_base, singular_label, plural_label, primary_field_id, system, fields_json)
      values ('components', 'Components', 'components', 'component', '', 'Component', 'Components', 'name', 1,
        '[{"type":"text","id":"name","label":"Name","required":true,"builtIn":true},{"type":"text","id":"slug","label":"Slug","required":true,"builtIn":true},{"type":"pageTree","id":"body","label":"Body","required":true,"builtIn":true},{"type":"fieldSchema","id":"params","label":"Params","builtIn":true},{"type":"longText","id":"classIds","label":"Classes","builtIn":true}]')
      on conflict (id) do update
        set name = excluded.name,
            slug = excluded.slug,
            kind = excluded.kind,
            route_base = excluded.route_base,
            singular_label = excluded.singular_label,
            plural_label = excluded.plural_label,
            primary_field_id = excluded.primary_field_id,
            system = excluded.system,
            fields_json = excluded.fields_json,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            deleted_at = null;

      -- SQLite tolerates forward FK references when both tables are
      -- created in the same script, so data_rows.active_version_id can
      -- declare its FK inline (unlike the PG dialect which adds it after).
      create table if not exists data_rows (
        id text primary key,
        table_id text not null references data_tables(id) on delete restrict,
        cells_json text not null default '{}',
        slug text not null default '',
        status text not null default 'draft',
        active_version_id text references data_row_versions(id) on delete set null,
        author_user_id text references users(id) on delete set null,
        created_by_user_id text references users(id) on delete set null,
        updated_by_user_id text references users(id) on delete set null,
        published_by_user_id text references users(id) on delete set null,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        published_at text,
        deleted_at text,
        constraint data_rows_status_check check (status in ('draft', 'published', 'unpublished'))
      );

      create unique index if not exists data_rows_table_slug_active_idx
        on data_rows (table_id, slug)
        where deleted_at is null and slug <> '';

      create index if not exists data_rows_table_idx
        on data_rows (table_id, updated_at desc)
        where deleted_at is null;

      create index if not exists data_rows_table_status_idx
        on data_rows (table_id, status, updated_at desc)
        where deleted_at is null;

      create index if not exists data_rows_table_author_idx
        on data_rows (table_id, author_user_id, updated_at desc)
        where deleted_at is null;

      create table if not exists data_row_versions (
        id text primary key,
        row_id text not null references data_rows(id) on delete cascade,
        version_number integer not null,
        cells_json text not null default '{}',
        slug text not null default '',
        published_by_user_id text references users(id) on delete set null,
        published_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        unique (row_id, version_number)
      );

      create index if not exists data_row_versions_row_latest_idx
        on data_row_versions (row_id, version_number desc);

      create table if not exists data_row_redirects (
        id text primary key,
        table_id text not null references data_tables(id) on delete cascade,
        from_route_base text not null,
        from_slug text not null,
        target_row_id text not null references data_rows(id) on delete cascade,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      create unique index if not exists data_row_redirects_source_idx
        on data_row_redirects (from_route_base, from_slug);

      create index if not exists data_row_redirects_target_idx
        on data_row_redirects (target_row_id, created_at desc);

      -- ─── Plugins ──────────────────────────────────────────────────────────

      create table if not exists installed_plugins (
        id text primary key,
        name text not null,
        version text not null,
        enabled integer not null default 1,
        granted_permissions_json text not null default '[]',
        manifest_json text not null,
        lifecycle_status text not null default 'installed',
        last_error text,
        settings_json text not null default '{}',
        installed_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      create index if not exists installed_plugins_enabled_idx
        on installed_plugins (enabled, installed_at desc);

      create table if not exists plugin_records (
        id text primary key,
        plugin_id text not null references installed_plugins(id) on delete cascade,
        resource_id text not null,
        data_json text not null,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      create index if not exists plugin_records_resource_idx
        on plugin_records (plugin_id, resource_id, created_at desc);

      create table if not exists plugin_crash_events (
        id text primary key,
        plugin_id text not null,
        occurred_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        reason text not null,
        stack text
      );

      create index if not exists plugin_crash_events_plugin_idx
        on plugin_crash_events (plugin_id, occurred_at desc);

      -- ─── Media ────────────────────────────────────────────────────────────

      create table if not exists media_assets (
        id text primary key,
        filename text not null,
        mime_type text not null,
        size_bytes integer not null,
        storage_path text not null,
        public_path text not null unique,
        uploaded_by_user_id text references users(id) on delete set null,
        alt_text text not null default '',
        caption text not null default '',
        title text not null default '',
        tags_json text not null default '[]',
        width integer,
        height integer,
        duration_ms integer,
        dominant_color text,
        blur_hash text,
        variants_json text not null default '[]',
        poster_path text,
        deleted_at text,
        replaced_at text,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      create index if not exists media_assets_deleted_idx
        on media_assets (deleted_at);

      create table if not exists media_folders (
        id text primary key,
        parent_id text references media_folders(id) on delete cascade,
        name text not null,
        slug text not null,
        sort_order integer not null default 0,
        created_by_user_id text references users(id) on delete set null,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      create unique index if not exists media_folders_parent_slug_idx
        on media_folders (coalesce(parent_id, ''), slug);

      create table if not exists media_asset_folders (
        asset_id text not null references media_assets(id) on delete cascade,
        folder_id text not null references media_folders(id) on delete cascade,
        primary key (asset_id, folder_id)
      );

      create index if not exists media_asset_folders_folder_idx
        on media_asset_folders (folder_id);

      create table if not exists media_smart_folders (
        id text primary key,
        name text not null,
        query_json text not null,
        created_by_user_id text references users(id) on delete set null,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      create table if not exists media_usage_refs (
        asset_id text not null references media_assets(id) on delete cascade,
        ref_kind text not null,
        ref_id text not null,
        ref_path text not null default '',
        computed_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        primary key (asset_id, ref_kind, ref_id, ref_path)
      );

      create index if not exists media_usage_refs_asset_idx
        on media_usage_refs (asset_id);

      create table if not exists published_runtime_assets (
        id text primary key,
        data_row_version_id text not null references data_row_versions(id) on delete cascade,
        asset_path text not null,
        public_path text not null unique,
        content_type text not null,
        content_bytes blob not null,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      create index if not exists published_runtime_assets_data_row_version_idx
        on published_runtime_assets (data_row_version_id);

      -- ─── Cross-FK fixups ──────────────────────────────────────────────────
      --
      -- users.avatar_media_id → media_assets. SQLite ≤ 3.37 lacks
      -- ADD COLUMN IF NOT EXISTS; the migration tracker guarantees this
      -- block runs exactly once, so the bare ALTER is safe.

      alter table users
        add column avatar_media_id text references media_assets(id) on delete set null;
    `,
  },
  {
    id: '002_plugin_schedules',
    sql: `
      -- ─── Plugin scheduled jobs ────────────────────────────────────────────
      --
      -- SQLite mirror of the Postgres schema with dialect-translated types
      -- (text instead of jsonb / timestamptz, integer instead of boolean —
      -- the adapter handles JSON encode/decode for the *_json column-suffix
      -- convention enforced by the db-json-column architecture gate).

      create table if not exists plugin_schedules (
        plugin_id text not null references installed_plugins(id) on delete cascade,
        schedule_id text not null,
        cadence_json text not null,
        overlap text not null default 'skip',
        max_duration_ms integer not null default 5000,
        enabled integer not null default 1,
        paused integer not null default 0,
        consecutive_failures integer not null default 0,
        last_run_at text,
        last_finished_at text,
        last_status text,
        last_error text,
        last_duration_ms integer,
        next_run_at text not null,
        running_token text,
        lock_until text,
        claimed_at text,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        primary key (plugin_id, schedule_id)
      );

      create index if not exists plugin_schedules_due_idx
        on plugin_schedules (enabled, paused, next_run_at);

      create table if not exists plugin_schedule_runs (
        id text primary key,
        plugin_id text not null,
        schedule_id text not null,
        started_at text not null,
        finished_at text,
        status text not null,
        error text,
        duration_ms integer,
        triggered_by text not null default 'tick'
      );

      create index if not exists plugin_schedule_runs_lookup_idx
        on plugin_schedule_runs (plugin_id, schedule_id, started_at desc);
    `,
  },
  {
    id: '003_published_site_snapshots',
    sql: `
      -- One published SiteDocument per publish, shared by every page version
      -- created in that publish. Page versions reference it via
      -- site_snapshot_id instead of each carrying a full copy of the site —
      -- publishing N pages stores the site document once, not N times.
      -- SQLite mirror of the Postgres migration.
      --
      -- content_hash is the SHA-256 of the canonical-JSON serialisation of
      -- site_json, stamped at publish time so the publish-status check can
      -- compare draft vs published without parsing any snapshot.
      --
      -- importmap_body is the pre-serialised runtime package importmap (exact
      -- bytes the CSP hash was computed over) — TEXT, never re-encoded.
      create table if not exists site_snapshots (
        id text primary key,
        site_json text not null,
        content_hash text not null,
        importmap_body text,
        importmap_sha256 text,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      alter table data_row_versions add column site_snapshot_id text references site_snapshots(id) on delete set null;

      -- Per-page runtime script manifest (page-scoped, unlike the shared site
      -- document), parsed automatically via the *_json naming convention.
      alter table data_row_versions add column runtime_assets_json text;

      -- Published row-route lookup (route_base + version slug): without these
      -- two indexes the planner enumerates every published row of the table
      -- and PK-probes its active version per visitor request.
      create index if not exists data_row_versions_slug_idx
        on data_row_versions (slug);

      create index if not exists data_rows_active_version_idx
        on data_rows (active_version_id);
    `,
  },
  {
    id: '004_media_storage_adapters',
    sql: `
      -- ─── Media storage adapter election (per-role) ────────────────────────
      --
      -- SQLite mirror of the Postgres migration. See migrations-pg.ts for
      -- the full design rationale.

      create table if not exists active_media_storage_adapter (
        role text primary key,
        adapter_id text not null default '',
        elected_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        elected_by_user_id text references users(id) on delete set null
      );

      -- Per-asset adapter pinning. SQLite < 3.37 lacks ADD COLUMN IF NOT
      -- EXISTS; the migration tracker guarantees this block runs exactly
      -- once, so the bare ALTER is safe (mirrors the avatar_media_id
      -- pattern in the baseline migration).
      alter table media_assets add column storage_adapter_id text not null default '';

      -- 'externally_hosted' is stored as integer 1/0; repository code reads
      -- it via Boolean(row.externally_hosted) — same convention as the
      -- rest of the SQLite schema (see CLAUDE.md "Database dialect rules").
      alter table media_assets add column externally_hosted integer not null default 0;
    `,
  },
  {
    id: '005_media_variant_delegate',
    sql: `
      -- ─── Variant delegate election (singleton) ────────────────────────────
      --
      -- SQLite mirror of the Postgres migration. See migrations-pg.ts for
      -- the full design rationale. JSON columns end in '_json' so the
      -- SQLite adapter auto-parses on read and stringifies on write (see
      -- CLAUDE.md "Database dialect rules").

      create table if not exists active_media_variant_delegate (
        singleton integer primary key default 1 check (singleton = 1),
        delegate_id text not null,
        variant_url_template text not null,
        widths_json text not null,
        formats_json text not null,
        elected_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        elected_by_user_id text references users(id) on delete set null
      );
    `,
  },
  {
    id: '006_data_rows_scheduled_publish',
    sql: `
      -- ─── Scheduled publish — SQLite mirror of migrations-pg.ts 006.
      --
      -- We can't ALTER TABLE DROP CONSTRAINT in SQLite, so the only way to
      -- relax the data_rows status check (to allow 'scheduled') AND add
      -- the new scheduled_publish_at column on an existing DB is the
      -- standard table-rebuild dance:
      --
      --   1. defer FK enforcement to the end of the transaction so we
      --      can drop+recreate data_rows without temporarily orphaning
      --      data_row_versions.row_id references
      --   2. CREATE a new data_rows with the desired final schema
      --   3. INSERT existing rows into the new table (scheduled_publish_at
      --      defaults to NULL — we don't list the column so the SELECT
      --      works whether the old table has it or not)
      --   4. DROP old, RENAME new → old's place
      --   5. Re-create every index that used to live on data_rows
      --
      -- On COMMIT the deferred FK check passes because the new table
      -- contains the same row ids as the old one. Foreign keys are
      -- always re-enabled at COMMIT by SQLite itself — the pragma is
      -- transaction-scoped.
      --
      -- Safe to run on a fresh install too: the table already has the
      -- new schema from the rewritten baseline (migration 001), so the
      -- rebuild produces a structurally identical table. No data loss
      -- either way.

      pragma defer_foreign_keys = on;

      create table data_rows__migr006 (
        id text primary key,
        table_id text not null references data_tables(id) on delete restrict,
        cells_json text not null default '{}',
        slug text not null default '',
        status text not null default 'draft',
        active_version_id text references data_row_versions(id) on delete set null,
        author_user_id text references users(id) on delete set null,
        created_by_user_id text references users(id) on delete set null,
        updated_by_user_id text references users(id) on delete set null,
        published_by_user_id text references users(id) on delete set null,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        published_at text,
        scheduled_publish_at text,
        deleted_at text,
        constraint data_rows_status_check check (status in ('draft', 'published', 'unpublished', 'scheduled'))
      );

      insert into data_rows__migr006 (
        id, table_id, cells_json, slug, status, active_version_id,
        author_user_id, created_by_user_id, updated_by_user_id, published_by_user_id,
        created_at, updated_at, published_at, deleted_at
      )
      select
        id, table_id, cells_json, slug, status, active_version_id,
        author_user_id, created_by_user_id, updated_by_user_id, published_by_user_id,
        created_at, updated_at, published_at, deleted_at
      from data_rows;

      drop table data_rows;
      alter table data_rows__migr006 rename to data_rows;

      create unique index if not exists data_rows_table_slug_active_idx
        on data_rows (table_id, slug)
        where deleted_at is null and slug <> '';

      create index if not exists data_rows_table_idx
        on data_rows (table_id, updated_at desc)
        where deleted_at is null;

      create index if not exists data_rows_table_status_idx
        on data_rows (table_id, status, updated_at desc)
        where deleted_at is null;

      create index if not exists data_rows_table_author_idx
        on data_rows (table_id, author_user_id, updated_at desc)
        where deleted_at is null;

      create index if not exists data_rows_scheduled_publish_idx
        on data_rows (scheduled_publish_at)
        where status = 'scheduled' and deleted_at is null;

      -- Re-create the published-route join index from migration 003 — the
      -- drop+rename rebuild above takes every data_rows index with it, so
      -- ALL of them must be re-created here.
      create index if not exists data_rows_active_version_idx
        on data_rows (active_version_id);
    `,
  },
  {
    id: '007_ai_runtime',
    sql: `
      -- ─── AI runtime: providers, credentials, defaults, conversations ──────
      --
      -- Phase 1 of docs/plans/2026-05-26-ai-runtime-rewrite.md.
      --
      -- Dialect translations from the PG version:
      --   bytea            → blob
      --   timestamptz      → text   (ISO 8601)
      --   default now()    → default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      --   bigint           → integer  (SQLite ints are 64-bit)
      --   numeric(10, 6)   → real
      --
      -- Constraint check on auth-mode column shape is identical (SQLite
      -- supports CHECK constraints inline the same way PG does).

      create table if not exists ai_provider_credentials (
        id text primary key,
        user_id text not null references users(id) on delete cascade,
        provider_id text not null,
        auth_mode text not null,
        display_label text not null,
        ciphertext blob,
        iv blob,
        base_url text,
        key_fingerprint text,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        last_used_at text,
        -- provider_id is validated at the application boundary by the TypeBox
        -- ProviderId union (server/ai/handlers/credentials.ts). A DB enum that
        -- duplicates that list would force a destructive migration on every new
        -- provider, so it lives at the boundary, not here.
        constraint ai_creds_authmode_check
          check (auth_mode in ('apiKey', 'baseUrl')),
        constraint ai_creds_apikey_shape_check
          check (
            (auth_mode = 'apiKey'  and ciphertext is not null and iv is not null and base_url is null) or
            (auth_mode = 'baseUrl' and base_url is not null)
          )
      );

      create unique index if not exists ai_creds_user_label_idx
        on ai_provider_credentials (user_id, provider_id, display_label);

      create table if not exists ai_defaults (
        scope text primary key,
        credential_id text not null references ai_provider_credentials(id) on delete restrict,
        model_id text not null,
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_by text references users(id) on delete set null,
        constraint ai_defaults_scope_check
          check (scope in ('site', 'content', 'data', 'plugin'))
      );

      create table if not exists ai_conversations (
        id text primary key,
        user_id text not null references users(id) on delete cascade,
        scope text not null,
        title text not null,
        credential_id text references ai_provider_credentials(id) on delete set null,
        model_id text not null,
        prompt_tokens_total integer not null default 0,
        completion_tokens_total integer not null default 0,
        cost_usd_total real not null default 0,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        deleted_at text,
        constraint ai_conv_scope_check
          check (scope in ('site', 'content', 'data', 'plugin'))
      );

      create index if not exists ai_conv_user_scope_idx
        on ai_conversations (user_id, scope, updated_at desc)
        where deleted_at is null;

      create index if not exists ai_conv_deleted_idx
        on ai_conversations (deleted_at)
        where deleted_at is not null;

      create table if not exists ai_messages (
        id text primary key,
        conversation_id text not null references ai_conversations(id) on delete cascade,
        position integer not null,
        role text not null,
        content_json text not null,
        tool_call_id text,
        tool_name text,
        prompt_tokens integer not null default 0,
        completion_tokens integer not null default 0,
        cost_usd real not null default 0,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        constraint ai_msg_role_check
          check (role in ('user', 'assistant', 'tool'))
      );

      create unique index if not exists ai_msg_conv_position_idx
        on ai_messages (conversation_id, position);
    `,
  },
  {
    id: '008_ai_drop_ambient_credentials',
    sql: `
      -- Credentials whose auth_mode is no longer supported are pruned so the
      -- credentials list endpoint can parse the wire shape (the client now
      -- expects only 'apiKey' or 'baseUrl').
      delete from ai_provider_credentials
      where auth_mode = 'ambient';
    `,
  },
  {
    id: '009_ai_cache_tokens',
    sql: `
      -- Anthropic prompt-cache visibility. See PG migration 009 for the
      -- rationale. SQLite splits the ALTERs into separate statements (no
      -- multi-column ALTER syntax) but the schema is the same.
      alter table ai_messages add column cache_read_tokens integer not null default 0;
      alter table ai_messages add column cache_creation_tokens integer not null default 0;
      alter table ai_conversations add column cache_read_tokens_total integer not null default 0;
      alter table ai_conversations add column cache_creation_tokens_total integer not null default 0;
    `,
  },
  {
    id: '010_data_rows_plugin_actor',
    sql: `
      -- ─── Plugin actor attribution ─────────────────────────────────────────
      --
      -- See PG migration 010 for the rationale. SQLite has no
      -- "add column if not exists" — but the table only exists in fresh
      -- installs (which already include the column via baseline diff in
      -- future revs) or in upgraded installs that run this migration
      -- exactly once, gated by schema_migrations. Plain ALTER suffices.
      alter table data_rows add column plugin_actor_id text;
    `,
  },
  {
    id: '011_user_step_up_policy',
    sql: `
      -- ─── Per-user step-up policy ─────────────────────────────────────────
      --
      -- Account -> Security can disable step-up for sensitive actions or
      -- choose how long a successful password re-entry stays fresh.
      alter table users
        add column step_up_auth_mode text not null default 'required'
          check (step_up_auth_mode in ('required', 'disabled'));
      alter table users
        add column step_up_window_minutes integer not null default 15
          check (step_up_window_minutes in (5, 15, 30, 60));
    `,
  },
  {
    id: '012_ai_drop_provider_check',
    sql: `
      -- ─── Drop the provider_id enum constraint — SQLite mirror of PG 012 ───
      --
      -- provider_id is validated at the application boundary by the TypeBox
      -- ProviderId union (server/ai/handlers/credentials.ts). The original
      -- DB-level enum check duplicated that list, so adding a provider
      -- (e.g. OpenRouter) on an existing DB silently failed the insert with a
      -- CHECK violation surfaced as a generic 500.
      --
      -- SQLite can't ALTER TABLE DROP CONSTRAINT, so we rebuild the table
      -- without the provider check (same dance as migration 006): defer FK
      -- enforcement so ai_defaults / ai_conversations references survive the
      -- drop+recreate, copy rows across, swap, then re-create the index.
      -- Safe on a fresh install too — migration 007 already builds the table
      -- without the provider check, so this produces an identical table.

      pragma defer_foreign_keys = on;

      create table ai_provider_credentials__migr012 (
        id text primary key,
        user_id text not null references users(id) on delete cascade,
        provider_id text not null,
        auth_mode text not null,
        display_label text not null,
        ciphertext blob,
        iv blob,
        base_url text,
        key_fingerprint text,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        last_used_at text,
        constraint ai_creds_authmode_check
          check (auth_mode in ('apiKey', 'baseUrl')),
        constraint ai_creds_apikey_shape_check
          check (
            (auth_mode = 'apiKey'  and ciphertext is not null and iv is not null and base_url is null) or
            (auth_mode = 'baseUrl' and base_url is not null)
          )
      );

      insert into ai_provider_credentials__migr012 (
        id, user_id, provider_id, auth_mode, display_label,
        ciphertext, iv, base_url, key_fingerprint,
        created_at, updated_at, last_used_at
      )
      select
        id, user_id, provider_id, auth_mode, display_label,
        ciphertext, iv, base_url, key_fingerprint,
        created_at, updated_at, last_used_at
      from ai_provider_credentials;

      drop table ai_provider_credentials;
      alter table ai_provider_credentials__migr012 rename to ai_provider_credentials;

      create unique index if not exists ai_creds_user_label_idx
        on ai_provider_credentials (user_id, provider_id, display_label);
    `,
  },
  {
    id: '013_ai_model_pricing',
    sql: `
      -- ─── Live model-pricing cache — SQLite mirror of PG 013 ──────────────
      --
      -- Per-million-token prices for (provider, model) pairs, mirrored from
      -- OpenRouter's public catalogue (the only source that publishes list
      -- prices for Anthropic + OpenAI models). There is no hand-maintained
      -- price table any more: the runtime refreshes this cache from OpenRouter
      -- and prices each turn from it. Rows are keyed by a normalised
      -- pricing_key (see server/ai/pricing/openrouterCatalogue.ts) so a native
      -- provider model id (dated/dotted) resolves to the OpenRouter slug.
      --
      -- The context_window column is added by migration 015 (kept separate so
      -- it applies on databases that already ran this one).
      -- refreshed_at is for inspection only; freshness is governed by the
      -- in-memory TTL in server/ai/pricing/index.ts.
      create table if not exists ai_model_pricing (
        pricing_key text primary key,
        input_per_mtok real not null,
        output_per_mtok real not null,
        cache_read_per_mtok real,
        cache_write_per_mtok real,
        refreshed_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
    `,
  },
  {
    id: '014_ai_conversation_context_tokens',
    sql: `
      -- ─── Current-context snapshot — SQLite mirror of PG 014 ──────────────
      --
      -- The provider-normalised total input tokens the model processed on the
      -- LATEST turn (see server/ai/contextTokens.ts). Overwritten each turn —
      -- it is a snapshot of "how full the context is now", NOT a running total.
      -- Lets the composer's context meter survive a conversation reload.
      alter table ai_conversations
        add column context_tokens integer not null default 0;
    `,
  },
  {
    id: '015_ai_pricing_context_window',
    sql: `
      -- ─── Model context window — SQLite mirror of PG 015 ──────────────────
      --
      -- Added separately from the 013 table create so it lands on databases
      -- that already ran 013. The model's max total tokens, mirrored from
      -- OpenRouter's catalogue (null when unpublished). Feeds the model
      -- picker's inline context badge and the composer context meter.
      alter table ai_model_pricing
        add column context_window integer;
    `,
  },
  {
    id: '016_plugin_secrets',
    sql: `
      -- ─── Encrypted plugin secret settings — SQLite mirror of PG 016 ──────
      --
      -- Plugin settings declared \`secret: true\` (third-party API keys etc.)
      -- are encrypted at rest with the same AES-256-GCM master key used for
      -- AI provider credentials (server/secrets/). They live in their own
      -- table instead of installed_plugins.settings_json so the plaintext
      -- can never ride a settings read onto a browser-bound payload.
      --
      -- key_fingerprint mirrors ai_provider_credentials: it records which
      -- master key encrypted the row so a key rotation is detected and
      -- surfaced as "re-enter this secret" instead of a decrypt failure.
      --
      -- Dialect translations from the PG version:
      --   bytea            → blob
      --   timestamptz      → text   (ISO 8601)
      --   default now()    → default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      create table if not exists plugin_secrets (
        plugin_id text not null references installed_plugins(id) on delete cascade,
        setting_id text not null,
        ciphertext blob not null,
        iv blob not null,
        key_fingerprint text not null,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        primary key (plugin_id, setting_id)
      );
    `,
  },
  {
    id: '017_layouts_system_table',
    // FK enforcement must be off for this rebuild: data_rows.table_id is
    // ON DELETE RESTRICT, which fires immediately even under
    // defer_foreign_keys, so the populated parent can't be dropped. See the
    // runner's `Migration.disableForeignKeys` doc for the full story; the
    // runner verifies `pragma foreign_key_check` before re-enabling
    // enforcement.
    disableForeignKeys: true,
    sql: `
      -- ─── Saved layouts: fourth system table — SQLite mirror of PG 017 ────
      --
      -- Adds 'layout' to the data_tables.kind enum and seeds the locked
      -- 'layouts' system table (snapshot rows live in data_rows like every
      -- other collection).
      --
      -- SQLite can't ALTER a CHECK constraint, so the kind enum is widened by
      -- rebuilding data_tables (same dance as migration 012): copy rows into
      -- a widened twin, drop the original, rename the twin into place, then
      -- re-create the index. Runs with foreign_keys OFF (see
      -- disableForeignKeys above) because data_rows.table_id RESTRICTs the
      -- drop; data_rows itself is never touched, and the runner integrity-
      -- checks before re-enabling enforcement. Safe on a fresh install too —
      -- the rebuild reproduces the baseline table plus the widened check.

      create table data_tables__migr017 (
        id text primary key,
        name text not null,
        slug text not null,
        kind text not null default 'data',
        route_base text not null default '',
        singular_label text not null,
        plural_label text not null,
        primary_field_id text not null default 'title',
        fields_json text not null default '[]',
        system integer not null default 0,
        created_by_user_id text references users(id) on delete set null,
        updated_by_user_id text references users(id) on delete set null,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        deleted_at text,
        constraint data_tables_kind_check check (kind in ('postType', 'data', 'page', 'component', 'layout'))
      );

      insert into data_tables__migr017 (
        id, name, slug, kind, route_base, singular_label, plural_label,
        primary_field_id, fields_json, system,
        created_by_user_id, updated_by_user_id, created_at, updated_at, deleted_at
      )
      select
        id, name, slug, kind, route_base, singular_label, plural_label,
        primary_field_id, fields_json, system,
        created_by_user_id, updated_by_user_id, created_at, updated_at, deleted_at
      from data_tables;

      drop table data_tables;
      alter table data_tables__migr017 rename to data_tables;

      create unique index if not exists data_tables_slug_active_idx
        on data_tables (slug)
        where deleted_at is null;

      insert into data_tables (id, name, slug, kind, route_base, singular_label, plural_label, primary_field_id, system, fields_json)
      values ('layouts', 'Layouts', 'layouts', 'layout', '', 'Layout', 'Layouts', 'name', 1,
        '[{"type":"text","id":"name","label":"Name","required":true,"builtIn":true},{"type":"text","id":"slug","label":"Slug","required":true,"builtIn":true},{"type":"pageTree","id":"body","label":"Body","required":true,"builtIn":true},{"type":"longText","id":"classes","label":"Classes","builtIn":true}]')
      on conflict (id) do update
        set name = excluded.name,
            slug = excluded.slug,
            kind = excluded.kind,
            route_base = excluded.route_base,
            singular_label = excluded.singular_label,
            plural_label = excluded.plural_label,
            primary_field_id = excluded.primary_field_id,
            system = excluded.system,
            fields_json = excluded.fields_json,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            deleted_at = null;
    `,
  },
  {
    id: '018_ai_mcp_connectors',
    sql: `
      create table if not exists ai_mcp_connectors (
        id text primary key,
        user_id text not null references users(id) on delete cascade,
        label text not null,
        type text not null,
        auth_mode text not null default 'bearer',
        token_hash text,
        capabilities_json text not null default '[]',
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        last_used_at text,
        revoked_at text,
        constraint ai_mcp_connectors_type_check check (type in ('local', 'remote')),
        constraint ai_mcp_connectors_auth_mode_check check (auth_mode in ('bearer', 'oauth'))
      );

      create index if not exists ai_mcp_connectors_user_idx
        on ai_mcp_connectors (user_id);
      create unique index if not exists ai_mcp_connectors_token_hash_idx
        on ai_mcp_connectors (token_hash)
        where token_hash is not null;
    `,
  },
  {
    id: '019_mcp_connector_token_expiry',
    sql: `
      alter table ai_mcp_connectors add column expires_at text;
    `,
  },
  {
    // Multi-admin sync substrate: every row written or soft-deleted by the
    // transactional site-document save is stamped with a site-global,
    // monotonically increasing sequence number. One column serves conflict
    // detection (stored seq > client base seq), O(delta) reconnect
    // reconciliation (rows where seq > cursor), and event ordering.
    // `site_sync_state` is the single-row counter (dialect-neutral: a plain
    // row bumped with `set seq = seq + 1 returning seq` inside the save
    // transaction — SQLite has no sequence objects).
    id: '020_site_sync_sequence',
    sql: `
      alter table data_rows add column seq integer not null default 0;

      create index if not exists data_rows_table_seq_idx
        on data_rows (table_id, seq);

      alter table site add column seq integer not null default 0;

      create table if not exists site_sync_state (
        id integer primary key check (id = 1),
        seq integer not null default 0
      );

      insert into site_sync_state (id, seq) values (1, 0);
    `,
  },
  {
    // OAuth 2.1 authorization-code + PKCE support for hosted MCP clients.
    // Connector rows remain the user/capability grant; these tables hold the
    // dynamically registered public client, one-time authorization codes, and
    // opaque access/refresh credentials for that grant.
    id: '021_mcp_oauth',
    sql: `
      create table if not exists ai_mcp_oauth_clients (
        client_id text primary key,
        client_name text not null,
        redirect_uris_json text not null,
        client_id_issued_at integer not null,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      create table if not exists ai_mcp_oauth_codes (
        code_hash text primary key,
        connector_id text not null references ai_mcp_connectors(id) on delete cascade,
        client_id text not null references ai_mcp_oauth_clients(client_id) on delete cascade,
        redirect_uri text not null,
        code_challenge text not null,
        scope text not null,
        resource text not null,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        expires_at text not null,
        consumed_at text
      );

      create index if not exists ai_mcp_oauth_codes_connector_idx
        on ai_mcp_oauth_codes (connector_id);

      create table if not exists ai_mcp_oauth_tokens (
        id text primary key,
        connector_id text not null references ai_mcp_connectors(id) on delete cascade,
        client_id text not null references ai_mcp_oauth_clients(client_id) on delete cascade,
        kind text not null,
        token_hash text not null unique,
        scope text not null,
        resource text not null,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        expires_at text not null,
        revoked_at text,
        constraint ai_mcp_oauth_tokens_kind_check check (kind in ('access', 'refresh'))
      );

      create index if not exists ai_mcp_oauth_tokens_connector_idx
        on ai_mcp_oauth_tokens (connector_id);
    `,
  },
  {
    // Real-time co-editing (Yjs): one CRDT state blob per collab document
    // (site shell, page, component, layout — doc_id is '<kind>:<rowId>').
    // The blob is the live-editing source of truth; derived JSON keeps
    // flowing into data_rows/site for the publisher and non-editor reads.
    // `seq` counts persists (future delta APIs / diagnostics).
    id: '022_collab_documents',
    sql: `
      create table if not exists collab_documents (
        doc_id text primary key,
        state_blob blob not null,
        seq integer not null default 0,
        updated_at text not null default current_timestamp
      );
    `,
  },
  {
    // Per-doc CRDT lineage id. A reset deletes the blob and the doc reseeds at
    // the fixed SEED_CLIENT_ID, so the new lineage reuses the old one's struct
    // coordinates and a client that missed the reset would hand back structs
    // from a dead lineage at live coordinates. Rows written by 022 carry '' and
    // have a generation minted on their next open (see relay.openDoc).
    id: '023_collab_document_generation',
    sql: `
      alter table collab_documents add column generation text not null default '';
    `,
  },
  {
    // `display_name` is rendered on PUBLIC pages through author bindings, and
    // setup used to default it to the account's email address — so every
    // install created before this has an address sitting in a public field.
    // Clear it only where it is exactly the address; a name somebody actually
    // chose is left alone. Admin surfaces already fall back to the email for
    // their own display, so an empty value costs nothing there.
    id: '024_clear_email_display_names',
    sql: `
      update users set display_name = ''
       where trim(lower(display_name)) = trim(lower(email));
    `,
  },
  {
    // `roles.manage` is an installation-Owner power, not a delegable grant.
    // Older builds allowed it to be persisted on custom/non-Owner roles.
    id: '025_remove_non_owner_role_management',
    sql: `
      update roles
         set capabilities_json = (
               select coalesce(json_group_array(value), '[]')
                 from json_each(roles.capabilities_json)
                where value <> 'roles.manage'
             ),
             updated_at = current_timestamp
       where id <> 'owner'
         and exists (
               select 1
                 from json_each(roles.capabilities_json)
                where value = 'roles.manage'
             );
    `,
  },
  {
    // Stable provenance for plugin-managed media. The mapping lets an
    // integration converge on one media asset instead of creating a duplicate
    // on every sync, and keeps replacements on the same asset id.
    id: '026_plugin_media_sources',
    sql: `
      create table if not exists plugin_media_sources (
        plugin_id text not null references installed_plugins(id) on delete cascade,
        source_key text not null,
        asset_id text not null references media_assets(id) on delete cascade,
        source_version text,
        content_hash text not null,
        created_at text not null default current_timestamp,
        updated_at text not null default current_timestamp,
        primary key (plugin_id, source_key),
        unique (asset_id)
      );

      create index if not exists plugin_media_sources_asset_idx
        on plugin_media_sources (asset_id);
    `,
  },
  {
    // Site branches. Every content row keeps its LOGICAL id on every branch;
    // the physical primary key stays `id` and is `<branch>:<logical>` off
    // main (see src/core/branches/ids.ts). Existing rows all belong to
    // `main`, where physical == logical, so nothing moves. Collab doc ids
    // gain a branch segment. Nothing is dropped except the table-slug
    // uniqueness index, which is recreated per branch.
    id: '027_site_branches',
    sql: `
      create table if not exists site_branches (
        id text primary key,
        name text not null,
        base_branch_id text,
        created_by_user_id text references users(id) on delete set null,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      insert into site_branches (id, name, base_branch_id)
      values ('main', 'main', null)
      on conflict (id) do nothing;

      alter table site add column branch_id text not null default 'main';
      alter table site add column logical_id text generated always as (
        case when branch_id = 'main' then id else substr(id, length(branch_id) + 2) end
      ) virtual;

      create unique index if not exists site_branch_idx
        on site (branch_id);

      alter table data_tables add column branch_id text not null default 'main';
      alter table data_tables add column logical_id text generated always as (
        case when branch_id = 'main' then id else substr(id, length(branch_id) + 2) end
      ) virtual;

      create index if not exists data_tables_branch_idx
        on data_tables (branch_id);

      drop index if exists data_tables_slug_active_idx;

      create unique index if not exists data_tables_branch_slug_active_idx
        on data_tables (branch_id, slug)
        where deleted_at is null;

      alter table data_rows add column branch_id text not null default 'main';
      alter table data_rows add column logical_id text generated always as (
        case when branch_id = 'main' then id else substr(id, length(branch_id) + 2) end
      ) virtual;

      create index if not exists data_rows_branch_idx
        on data_rows (branch_id);

      update collab_documents
         set doc_id = 'site:main'
       where doc_id = 'site:default';

      update collab_documents
         set doc_id = 'page:main:' || substr(doc_id, 6)
       where doc_id like 'page:%'
         and doc_id not like 'page:main:%';

      update collab_documents
         set doc_id = 'component:main:' || substr(doc_id, 11)
       where doc_id like 'component:%'
         and doc_id not like 'component:main:%';

      update collab_documents
         set doc_id = 'layout:main:' || substr(doc_id, 8)
       where doc_id like 'layout:%'
         and doc_id not like 'layout:main:%';

      create table if not exists site_branch_bases (
        branch_id text not null references site_branches(id) on delete cascade,
        kind text not null,
        logical_id text not null,
        content_hash text not null,
        content_json text not null default '{}',
        primary key (branch_id, kind, logical_id)
      );

      create table if not exists site_branch_previews (
        id text primary key,
        branch_id text not null references site_branches(id) on delete cascade,
        token_hash text not null,
        expires_at text,
        created_by_user_id text references users(id) on delete set null,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        revoked_at text
      );

      create unique index if not exists site_branch_previews_token_idx
        on site_branch_previews (token_hash);

      create index if not exists site_branch_previews_branch_idx
        on site_branch_previews (branch_id);

      -- Branch powers are Owner/Admin by default: create forks a branch and
      -- reaches the branches you forked; manage reaches every branch and
      -- merges. The boot-time role sync re-applies both; the migration
      -- records them for the seed snapshot.
      update roles
         set capabilities_json = json_insert(capabilities_json, '$[#]', 'site.branches.create'),
             updated_at = current_timestamp
       where id in ('owner', 'admin')
         and not exists (
               select 1
                 from json_each(roles.capabilities_json)
                where value = 'site.branches.create'
             );

      update roles
         set capabilities_json = json_insert(capabilities_json, '$[#]', 'site.branches.manage'),
             updated_at = current_timestamp
       where id in ('owner', 'admin')
         and not exists (
               select 1
                 from json_each(roles.capabilities_json)
                where value = 'site.branches.manage'
             );
    `,
  },
  {
    id: '028_site_branch_reviews',
    sql: `
      create table if not exists site_branch_merge_requests (
        id text primary key,
        branch_id text not null references site_branches(id) on delete cascade,
        requested_by_user_id text references users(id) on delete set null,
        note text not null default '',
        content_hash text not null default '',
        status text not null default 'open',
        resolved_by_user_id text references users(id) on delete set null,
        resolved_at text,
        resolution_note text not null default '',
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      create index if not exists site_branch_merge_requests_branch_idx
        on site_branch_merge_requests (branch_id, status, created_at desc);

      create unique index if not exists site_branch_merge_requests_open_idx
        on site_branch_merge_requests (branch_id)
        where status = 'open';

      create table if not exists site_branch_review_comments (
        id text primary key,
        branch_id text not null references site_branches(id) on delete cascade,
        request_id text references site_branch_merge_requests(id) on delete set null,
        entity_key text not null default '',
        author_user_id text references users(id) on delete set null,
        body text not null,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      create index if not exists site_branch_review_comments_branch_idx
        on site_branch_review_comments (branch_id, created_at);
    `,
  },
  {
    id: '029_site_branch_merges',
    sql: `
      create table if not exists site_branch_merges (
        id text primary key,
        branch_id text not null references site_branches(id) on delete cascade,
        direction text not null,
        applied_by_user_id text references users(id) on delete set null,
        change_count integer not null default 0,
        entries_json text not null default '[]',
        undone_at text,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      create index if not exists site_branch_merges_branch_idx
        on site_branch_merges (branch_id, created_at desc);
    `,
  },
  {
    // Repositories now bind ISO 8601 timestamps from JS (`nowIso()`) instead
    // of stamping with SQL `current_timestamp`, which on SQLite wrote
    // `YYYY-MM-DD HH:MM:SS`. Convert the rows written before that change so a
    // column never mixes the two shapes: the space form sorts before the `T`
    // form and compares wrongly against bound ISO cutoffs.
    id: '030_iso_timestamps',
    sql: isoTimestampRewrite030(),
  },
  {
    // Which plugin created this table via `cms.content.tables.create` (null
    // for user/import-created tables). The plugin host's `@own-created`
    // contentAccess marker resolves against this column, so a plugin keeps
    // access to tables it created at runtime — durable across restarts and
    // admin-side slug renames. Nullable, no default: purely additive.
    id: '031_data_tables_created_by_plugin',
    sql: `
      alter table data_tables add column created_by_plugin_id text;
    `,
  },
  {
    // Outgoing mail. `mail_connectors` are the accounts the server can send
    // through (SMTP, Amazon SES); each secret is encrypted with the master
    // key. `mail_settings` is one row: which connector sends, and as whom.
    // `mail_templates` holds only the templates an owner has edited; the
    // defaults live in code. `mail_outbox` is the delivery log; `body_text`
    // is filled only in development, where mail is captured instead of
    // sent, because bodies carry live sign-in and reset links.
    id: '032_mail',
    sql: `
      create table if not exists mail_connectors (
        id text primary key,
        kind text not null,
        label text not null,
        config_json text not null default '{}',
        secret_ciphertext blob,
        secret_iv blob,
        key_fingerprint text,
        last_used_at text,
        last_error text,
        created_by_user_id text references users(id) on delete set null,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      create table if not exists mail_settings (
        id text primary key,
        default_connector_id text references mail_connectors(id) on delete set null,
        from_address text not null default '',
        from_name text not null default '',
        reply_to text not null default '',
        updated_by_user_id text references users(id) on delete set null,
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      create table if not exists mail_templates (
        template_key text primary key,
        subject text not null,
        body_markdown text not null,
        updated_by_user_id text references users(id) on delete set null,
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      create table if not exists mail_outbox (
        id text primary key,
        kind text not null,
        to_address text not null,
        subject text not null,
        status text not null,
        connector_id text,
        connector_label text,
        error text,
        body_text text,
        provider_message_id text,
        duration_ms integer,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      create index if not exists mail_outbox_created_idx
        on mail_outbox (created_at desc);

      update roles
         set capabilities_json = json_insert(capabilities_json, '$[#]', 'mail.manage'),
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       where id in ('owner', 'admin')
         and not exists (
               select 1
                 from json_each(roles.capabilities_json)
                where value = 'mail.manage'
             );
    `,
  },
  {
    // Site members: people who sign up and log in on the published site,
    // kept fully apart from admin `users`. Sessions and tokens store only
    // hashes. `member_tags` is keyed (member, tag, source) so a tag granted
    // by a plugin and the same tag granted by hand are separate rows.
    // `member_settings` is one installation-wide row, deliberately outside
    // the branched, exported site document. `data_tables.access_json` holds
    // a table's access rule for its entry routes (null = anyone).
    id: '033_members',
    sql: `
      create table if not exists members (
        id text primary key,
        email text not null,
        email_normalized text not null,
        password_hash text,
        status text not null default 'active',
        email_verified_at text,
        profile_json text not null default '{}',
        last_login_at text,
        deleted_at text,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      create unique index if not exists members_email_active_idx
        on members (email_normalized) where deleted_at is null;

      create table if not exists member_sessions (
        id_hash text primary key,
        member_id text not null references members(id) on delete cascade,
        ip_address text,
        user_agent text,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        last_seen_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        expires_at text not null,
        revoked_at text
      );

      create index if not exists member_sessions_member_idx
        on member_sessions (member_id);

      create table if not exists member_tokens (
        id_hash text primary key,
        member_id text not null references members(id) on delete cascade,
        kind text not null,
        payload_json text not null default '{}',
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        expires_at text not null,
        used_at text
      );

      create index if not exists member_tokens_member_kind_idx
        on member_tokens (member_id, kind);

      create table if not exists member_tags (
        member_id text not null references members(id) on delete cascade,
        tag text not null,
        source text not null,
        expires_at text,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        primary key (member_id, tag, source)
      );

      create index if not exists member_tags_tag_idx
        on member_tags (tag);

      create table if not exists member_events (
        id text primary key,
        member_id text references members(id) on delete set null,
        kind text not null,
        ip_address text,
        user_agent text,
        metadata_json text not null default '{}',
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      create index if not exists member_events_member_idx
        on member_events (member_id, created_at desc);

      create table if not exists member_settings (
        id text primary key,
        signup_mode text not null default 'closed',
        profile_fields_json text not null default '[]',
        pages_json text not null default '{}',
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      alter table data_tables add column access_json text;

      -- The capability-less admin role was called "Member", which now reads
      -- as a site member. Relabel it, unless an owner already renamed it.
      update roles
         set name = 'No access',
             description = 'An admin account that can sign in but do nothing. Not a site member: those sign in on the published site.'
       where id = 'member'
         and name = 'Member'
         and description = 'Public-facing member account — no admin access by default.';

      update roles
         set capabilities_json = json_insert(capabilities_json, '$[#]', 'members.read'),
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       where id in ('owner', 'admin')
         and not exists (
               select 1
                 from json_each(roles.capabilities_json)
                where value = 'members.read'
             );

      update roles
         set capabilities_json = json_insert(capabilities_json, '$[#]', 'members.manage'),
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       where id in ('owner', 'admin')
         and not exists (
               select 1
                 from json_each(roles.capabilities_json)
                where value = 'members.manage'
             );
    `,
  },
  {
    // Outgoing email waits here until a connector takes it. A row holds the
    // template key and the values to fill it with, encrypted, because the
    // values carry live sign-in links; it is deleted once the email is sent
    // or given up on. `lane` 0 is the core's own mail, which always goes
    // before a plugin's. `deliver_before` is the moment after which sending
    // would be pointless (the link in it has expired). `mail_outbox` gains
    // the attempt count and the time of the next try, so the activity log
    // can say a message is waiting. `mail_connectors.delivery_paused_at` is
    // set while a connector refuses the account itself (a wrong key or
    // password): queued email is then held, and one email at a time is let
    // through as a probe, until one gets through. `accepted_at` marks a row
    // whose email the provider has taken: such a row is never sent again,
    // even if recording the outcome and deleting the row failed.
    id: '034_mail_queue',
    sql: `
      create table if not exists mail_queue (
        id text primary key,
        outbox_id text not null,
        kind text not null,
        to_address text not null,
        source text not null default 'core',
        reference text,
        lane integer not null default 0,
        payload_ciphertext blob not null,
        payload_iv blob not null,
        attempts integer not null default 0,
        next_attempt_at text not null,
        deliver_before text not null,
        claimed_at text,
        accepted_at text,
        suspect_at text,
        last_error text,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      create index if not exists mail_queue_due_idx
        on mail_queue (lane, next_attempt_at);

      create index if not exists mail_queue_source_idx
        on mail_queue (source);

      alter table mail_outbox add column attempts integer not null default 0;
      alter table mail_outbox add column next_attempt_at text;
      alter table mail_outbox add column source text not null default 'core';

      alter table mail_connectors add column delivery_paused_at text;
    `,
  },
  {
    // Email a plugin asks for. `mail_counters` holds the two limits as rows
    // that are raised by one conditional UPDATE, so no two concurrent sends,
    // on one server or several, can both take the last place: `to:<address>`
    // counts a plugin's emails to one recipient in one clock hour (`bucket`),
    // and `backlog` counts how many of a plugin's emails are waiting.
    // `mail_queue.member_id` remembers that the sender named a site member
    // rather than an address, so the outcome can be reported without ever
    // handing the member's address back. `mail_outbox.source_label` is the
    // sending plugin's name at the time, so the log still says who sent an
    // email after that plugin is gone. `installed_plugins.install_id` is a
    // random id given to an install when it first sends email, stamped on
    // each email it queues (`mail_queue.install_id`): what became of an email
    // is told only to the install that queued it, never to a later install of
    // the same plugin id.
    id: '035_plugin_mail',
    sql: `
      create table if not exists mail_counters (
        source text not null,
        scope text not null,
        bucket text not null default '',
        count integer not null default 0,
        primary key (source, scope, bucket)
      );

      alter table mail_queue add column member_id text;

      alter table mail_outbox add column source_label text;

      alter table installed_plugins add column install_id text;

      alter table mail_queue add column install_id text;
    `,
  },
  {
    // Postgres only: record data bound as a JSON string was stored as a
    // string scalar no filter could see; its twin unwraps those rows. SQLite
    // stores JSON as text either way, so there is nothing to repair here.
    id: '036_plugin_records_json_repair',
    sql: `
      select 1;
    `,
  },
  {
    // Plugin storage: an optional unique key per record (derived from the
    // resource's declared uniqueField) and a version counter for conditional
    // updates. Schema only. NULL keys are distinct in a unique index on both
    // dialects, so existing rows and resources without a uniqueField are
    // unaffected.
    id: '037_plugin_record_keys',
    sql: `
      alter table plugin_records add column unique_key text;

      alter table plugin_records add column version integer not null default 0;

      create unique index if not exists plugin_records_unique_key_idx
        on plugin_records (plugin_id, resource_id, unique_key);
    `,
  },
  {
    // Sign-in for apps: a site member approves an app (Instatic Desktop, a
    // premium plugin) and the app gets tokens that say who the member is.
    // Separate from the MCP OAuth tables on purpose: those belong to admin
    // users, and a member token must never be usable as an admin token.
    id: '038_member_apps',
    sql: `
      create table if not exists member_apps (
        id text primary key,
        name text not null,
        redirect_uris_json text not null default '[]',
        scopes_json text not null default '[]',
        created_by_user_id text references users(id) on delete set null,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        deleted_at text
      );

      -- An authorization request waiting for the member's answer on the
      -- owner's approval page. Short-lived; answered at most once, and only
      -- from the browser that opened it (browser_hash is that browser's
      -- marker cookie, hashed).
      create table if not exists member_app_requests (
        id_hash text primary key,
        app_id text not null references member_apps(id) on delete cascade,
        browser_hash text not null,
        redirect_uri text not null,
        code_challenge text not null,
        scope text not null,
        resource text not null,
        state text,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        expires_at text not null,
        decided_at text
      );

      -- One approval of one app by one member. Every code and token hangs
      -- off it, so revoking the grant ends them all.
      create table if not exists member_app_grants (
        id text primary key,
        member_id text not null references members(id) on delete cascade,
        app_id text not null references member_apps(id) on delete cascade,
        scope text not null,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        last_used_at text,
        expires_at text not null,
        revoked_at text
      );

      create index if not exists member_app_grants_member_idx
        on member_app_grants (member_id);

      create table if not exists member_app_codes (
        code_hash text primary key,
        grant_id text not null references member_app_grants(id) on delete cascade,
        app_id text not null references member_apps(id) on delete cascade,
        redirect_uri text not null,
        code_challenge text not null,
        scope text not null,
        resource text not null,
        expires_at text not null,
        consumed_at text
      );

      create table if not exists member_app_tokens (
        id text primary key,
        grant_id text not null references member_app_grants(id) on delete cascade,
        app_id text not null references member_apps(id) on delete cascade,
        kind text not null,
        token_hash text not null unique,
        scope text not null,
        resource text not null,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        expires_at text not null,
        revoked_at text
      );

      create index if not exists member_app_tokens_grant_idx
        on member_app_tokens (grant_id);
    `,
  },
  {
    id: '039_member_app_devices',
    sql: `
      -- The device an app runs on: the thumbprint of a key the app keeps and
      -- proves it holds on every refresh, and the name the app gave it.
      alter table member_app_requests add column device_jkt text;
      alter table member_app_requests add column device_name text;
      alter table member_app_grants add column device_jkt text;
      alter table member_app_grants add column device_name text;
    `,
  },
  {
    // Site Import reuses media the library already holds instead of
    // uploading a second copy on every re-import. The hash is the SHA-256 of
    // the bytes the server received for the upload (before SVG sanitising),
    // so the importer can compare it with the file it is about to send.
    // Rows uploaded before this migration have none and are never matched.
    id: '040_media_content_hash',
    sql: `
      alter table media_assets add column content_hash text;

      create index if not exists media_assets_content_hash_idx
        on media_assets (content_hash);
    `,
  },
  {
    id: '041_service_accounts',
    sql: `
      create table service_accounts (
        id text primary key references users(id),
        owner_id text not null references users(id),
        label text not null,
        capabilities_json text not null,
        expires_at text not null,
        revoked_at text,
        token_hash text unique,
        code_hash text unique,
        code_challenge text,
        code_expires_at text
      );
      create index service_accounts_owner_idx on service_accounts(owner_id);
    `,
  },
  {
    id: '042_service_account_step_up',
    sql: `
      alter table service_accounts add column pending_step_up_expires_at text;
      alter table service_accounts add column token_step_up_expires_at text;
    `,
  },
  {
    id: '043_service_account_activity',
    sql: `
      create table service_account_activity (
        id text primary key,
        account_id text not null references service_accounts(id) on delete cascade,
        title text not null,
        scope text,
        http_status integer not null,
        occurred_at text not null
      );
      create index service_account_activity_account_idx on service_account_activity(account_id, occurred_at desc, id);
    `,
  },
  {
    id: '044_service_account_capability_arrays',
    sql: `
      select 1; -- SQLite already stores these grants as JSON arrays.
    `,
  },
  {
    id: '045_member_app_pairing',
    sql: `
      create table if not exists member_app_pairs (
        request_hash text primary key references member_app_requests(id_hash) on delete cascade,
        device_hash text unique not null,
        display_code text not null,
        email_hash text,
        email_member_id text references members(id) on delete cascade,
        email_address text,
        decision text
      );
    `,
  },
  {
    id: '046_disabled_mail_templates',
    sql: `
      create table disabled_mail_templates (
        template_key text primary key
      );
    `,
  },
  {
    // Each full publish prunes the site snapshots no active page version
    // references. Deleting one sets `site_snapshot_id` to null on the older
    // version rows that pointed at it (`on delete set null`); without this
    // index every deleted snapshot scanned the whole versions table.
    id: '047_data_row_versions_site_snapshot_idx',
    sql: `
      create index if not exists data_row_versions_site_snapshot_idx
        on data_row_versions (site_snapshot_id);
    `,
  },
  {
    id: '048_page_trees',
    sql: `
      create table if not exists page_trees (
        hash text primary key,
        tree_json text not null,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      alter table data_row_versions add column page_tree_hash text references page_trees(hash);
    `,
  },
  {
    id: '049_user_password_resets',
    sql: `
      create table if not exists user_password_resets (
        id_hash text primary key,
        user_id text not null references users(id) on delete cascade,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        expires_at text not null,
        used_at text
      );

      create index if not exists user_password_resets_user_idx
        on user_password_resets (user_id);
    `,
  },
  {
    // Private files submitted with a row (form uploads). The bytes live in
    // `data_attachments`, owned by a logical row; `data_row_attachments`
    // links them to each branch copy of that row. The trigger removes the
    // bytes once the last copy of the owning row is gone.
    id: '050_private_row_attachments',
    sql: `
      create table if not exists data_attachments (
        id text primary key,
        owner_row_id text not null,
        name text not null,
        filename text not null,
        mime_type text not null,
        size_bytes integer not null,
        content_bytes blob not null
      );
      create index if not exists data_attachments_owner_idx on data_attachments (owner_row_id);
      create table if not exists data_row_attachments (
        row_id text not null references data_rows(id) on delete cascade,
        attachment_id text not null references data_attachments(id),
        primary key (row_id, attachment_id)
      );
      create index if not exists data_row_attachments_file_idx on data_row_attachments (attachment_id);

      create trigger if not exists delete_owned_attachments after delete on data_rows
      begin
        delete from data_attachments where owner_row_id = old.logical_id
          and not exists (select 1 from data_rows where logical_id = old.logical_id);
      end;
    `,
  },
  {
    id: '051_admin_user_invitations',
    sql: `
      alter table users add column invitation_hash text;
      alter table users add column invitation_expires_at text;
      create unique index if not exists users_invitation_hash_idx
        on users (invitation_hash) where invitation_hash is not null;
    `,
  },
  {
    // Which form upload storage warning the owner was last emailed, so a
    // warning is sent once per crossing and not again after a restart.
    id: '052_form_upload_storage_alert',
    sql: `
      create table if not exists form_upload_storage_alert (
        id text primary key,
        level text not null,
        updated_at text not null
      );
    `,
  },
  {
    // `if not exists`: sites that ran a pre-release build of this feature
    // already have the table under an older migration id.
    id: '053_plugin_member_sign_in_requests',
    sql: `
      create table if not exists plugin_member_sign_in_requests (
        plugin_id text not null references installed_plugins(id) on delete cascade,
        member_id text not null references members(id) on delete cascade,
        reference text not null,
        primary key (plugin_id, member_id, reference)
      );
    `,
  },
  {
    // Broadcasts and automations: email a site sends to its members.
    //
    // `mail_templates` gains the canvas design an owner may build instead of
    // writing Markdown (`format` = 'text' | 'design'). `campaigns_json` holds
    // what only this kind of email needs: the postal address, its own sender,
    // quiet hours, the site's time zone.
    //
    // `mail_deliveries` is one row per member per email, and is what makes a
    // send survive a restart without mailing anyone twice: the two partial
    // unique indexes allow one row per member for a broadcast, and one for
    // each email step of an automation. A row's `send_at` is the member's own
    // time when the timing is smart.
    //
    // `mail_preferences` is a member's answer about receiving such email, with
    // where and in what words they gave it. No row means they were never
    // asked. `mail_suppressions` holds addresses that bounced for good or
    // complained, as a hash, so it outlives the member. `member_activity_hours`
    // is at most one row per member per clock hour and is pruned: it is what
    // smart timing learns from.
    id: '054_email_broadcasts',
    sql: `
      alter table mail_templates add column format text not null default 'text';
      alter table mail_templates add column preheader text not null default '';
      alter table mail_templates add column design_json text;

      alter table mail_settings add column campaigns_json text;

      create table if not exists mail_broadcasts (
        id text primary key,
        name text not null,
        status text not null default 'draft',
        content_json text not null,
        audience_json text not null,
        timing_json text not null,
        revision integer not null default 1,
        send_at text,
        started_at text,
        prepared_at text,
        resumed_at text,
        finished_at text,
        last_error text,
        created_by_user_id text references users(id) on delete set null,
        created_at text not null,
        updated_at text not null
      );

      create index if not exists mail_broadcasts_status_idx
        on mail_broadcasts (status, send_at);

      create table if not exists mail_automations (
        id text primary key,
        name text not null,
        status text not null default 'draft',
        trigger_json text not null,
        audience_json text not null,
        steps_json text not null,
        exit_tag text,
        purpose text not null default 'marketing',
        include_existing integer not null default 0,
        revision integer not null default 1,
        activated_at text,
        last_error text,
        created_by_user_id text references users(id) on delete set null,
        created_at text not null,
        updated_at text not null
      );

      create table if not exists mail_automation_runs (
        id text primary key,
        automation_id text not null references mail_automations(id) on delete cascade,
        member_id text not null references members(id) on delete cascade,
        status text not null default 'active',
        step_id text,
        next_at text not null,
        exit_reason text,
        created_at text not null,
        updated_at text not null
      );

      create unique index if not exists mail_automation_runs_member_idx
        on mail_automation_runs (automation_id, member_id);
      create index if not exists mail_automation_runs_due_idx
        on mail_automation_runs (status, next_at);

      create table if not exists mail_deliveries (
        id text primary key,
        broadcast_id text references mail_broadcasts(id) on delete cascade,
        automation_id text references mail_automations(id) on delete cascade,
        step_id text,
        member_id text not null references members(id) on delete cascade,
        status text not null default 'pending',
        reason text,
        tier text not null default 'fixed',
        send_at text not null,
        sent_at text,
        clicked_at text,
        bounced_at text,
        complained_at text,
        unsubscribed_at text,
        returned_at text,
        provider_message_id text,
        address_hash text,
        created_at text not null
      );

      create unique index if not exists mail_deliveries_broadcast_member_idx
        on mail_deliveries (broadcast_id, member_id) where broadcast_id is not null;
      create unique index if not exists mail_deliveries_step_member_idx
        on mail_deliveries (automation_id, step_id, member_id) where automation_id is not null;
      create index if not exists mail_deliveries_due_idx
        on mail_deliveries (status, send_at);
      create index if not exists mail_deliveries_member_idx
        on mail_deliveries (member_id, sent_at);
      create index if not exists mail_deliveries_provider_idx
        on mail_deliveries (provider_message_id) where provider_message_id is not null;

      create table if not exists mail_designs (
        id text primary key,
        name text not null,
        purpose text not null,
        design_json text not null,
        created_by_user_id text references users(id) on delete set null,
        created_at text not null
      );

      create table if not exists mail_links (
        id text primary key,
        owner_key text not null,
        url text not null,
        created_at text not null
      );

      create unique index if not exists mail_links_owner_url_idx
        on mail_links (owner_key, url);

      create table if not exists mail_link_clicks (
        link_id text not null references mail_links(id) on delete cascade,
        delivery_id text not null references mail_deliveries(id) on delete cascade,
        clicked_at text not null,
        primary key (link_id, delivery_id)
      );

      create index if not exists mail_link_clicks_delivery_idx
        on mail_link_clicks (delivery_id);

      create table if not exists mail_preferences (
        member_id text primary key references members(id) on delete cascade,
        status text not null,
        source text not null,
        wording text,
        changed_at text not null
      );

      create table if not exists mail_suppressions (
        address_hash text primary key,
        member_id text references members(id) on delete set null,
        reason text not null,
        created_at text not null
      );

      create index if not exists mail_suppressions_member_idx
        on mail_suppressions (member_id);

      create table if not exists member_activity_hours (
        member_id text not null references members(id) on delete cascade,
        hour_at text not null,
        weight real not null default 1,
        primary key (member_id, hour_at)
      );

      create index if not exists member_activity_hours_at_idx
        on member_activity_hours (hour_at);

      -- Sign-ins already on record: smart timing knows something from the first day.
      insert or ignore into member_activity_hours (member_id, hour_at, weight)
      select distinct member_id, strftime('%Y-%m-%dT%H:00:00.000Z', created_at), 1
        from member_events
       where kind in ('login', 'verified') and member_id in (select id from members where deleted_at is null);
    `,
  },
  {
    // Totals per campaign and step, and emails per hour, kept by triggers so
    // that no way of changing a delivery can leave them wrong. Also: how fast
    // each connector may send, and provider reports that came before the
    // email they are about was on record.
    id: '055_email_sending_scale',
    sql: `
      alter table mail_connectors add column emails_per_second integer;

      create index if not exists mail_outbox_source_idx
        on mail_outbox (source, created_at, id);

      create table if not exists mail_delivery_totals (
        campaign_id text not null,
        step_id text not null default '',
        recipients integer not null default 0,
        waiting integer not null default 0,
        sent integer not null default 0,
        failed integer not null default 0,
        skipped integer not null default 0,
        clicked integer not null default 0,
        bounced integer not null default 0,
        complained integer not null default 0,
        unsubscribed integer not null default 0,
        problems integer not null default 0,
        primary key (campaign_id, step_id)
      );

      create table if not exists mail_delivery_hours (
        sent_hour text not null,
        clicked_hour text not null default '',
        broadcasts integer not null default 0,
        automations integer not null default 0,
        primary key (sent_hour, clicked_hour)
      );

      create table if not exists mail_provider_reports (
        connector_id text not null,
        provider_message_id text not null,
        what text not null,
        received_at text not null,
        primary key (connector_id, provider_message_id, what)
      );

      create index if not exists mail_provider_reports_message_idx
        on mail_provider_reports (provider_message_id);
      create index if not exists mail_provider_reports_received_idx
        on mail_provider_reports (received_at);

      insert into mail_delivery_totals (campaign_id, step_id, recipients, waiting, sent, failed, skipped, clicked, bounced, complained, unsubscribed, problems)
      select coalesce(broadcast_id, automation_id), coalesce(step_id, ''),
             count(*),
             sum(case when status in ('pending', 'queued') then 1 else 0 end),
             sum(case when status = 'sent' then 1 else 0 end),
             sum(case when status = 'failed' then 1 else 0 end),
             sum(case when status = 'skipped' then 1 else 0 end),
             sum(case when clicked_at is not null then 1 else 0 end),
             sum(case when bounced_at is not null then 1 else 0 end),
             sum(case when complained_at is not null then 1 else 0 end),
             sum(case when unsubscribed_at is not null then 1 else 0 end),
             sum(case when (status in ('failed', 'skipped') or bounced_at is not null or complained_at is not null) then 1 else 0 end)
        from mail_deliveries group by 1, 2;
      insert into mail_delivery_hours (sent_hour, clicked_hour, broadcasts, automations)
      select substr(sent_at, 1, 13), coalesce(substr(clicked_at, 1, 13), ''),
             sum(case when broadcast_id is null then 0 else 1 end), sum(case when broadcast_id is null then 1 else 0 end)
        from mail_deliveries where status = 'sent' and sent_at is not null group by 1, 2;

      create trigger if not exists mail_deliveries_added after insert on mail_deliveries
      begin
        insert into mail_delivery_totals (campaign_id, step_id)
        select coalesce(new.broadcast_id, new.automation_id), coalesce(new.step_id, '')
         where not exists (select 1 from mail_delivery_totals where campaign_id = coalesce(new.broadcast_id, new.automation_id) and step_id = coalesce(new.step_id, ''));
        insert into mail_delivery_hours (sent_hour, clicked_hour)
        select substr(new.sent_at, 1, 13), coalesce(substr(new.clicked_at, 1, 13), '')
         where new.status = 'sent' and new.sent_at is not null
           and not exists (select 1 from mail_delivery_hours where sent_hour = substr(new.sent_at, 1, 13) and clicked_hour = coalesce(substr(new.clicked_at, 1, 13), ''));
        update mail_delivery_totals
           set recipients = recipients + 1,
               waiting = waiting + (new.status in ('pending', 'queued')),
               sent = sent + (new.status = 'sent'),
               failed = failed + (new.status = 'failed'),
               skipped = skipped + (new.status = 'skipped'),
               clicked = clicked + (new.clicked_at is not null),
               bounced = bounced + (new.bounced_at is not null),
               complained = complained + (new.complained_at is not null),
               unsubscribed = unsubscribed + (new.unsubscribed_at is not null),
               problems = problems + ((new.status in ('failed', 'skipped') or new.bounced_at is not null or new.complained_at is not null))
         where campaign_id = coalesce(new.broadcast_id, new.automation_id) and step_id = coalesce(new.step_id, '');
        update mail_delivery_hours
           set broadcasts = broadcasts + (new.broadcast_id is not null), automations = automations + (new.broadcast_id is null)
         where new.status = 'sent' and sent_hour = substr(new.sent_at, 1, 13) and clicked_hour = coalesce(substr(new.clicked_at, 1, 13), '');
      end;

      create trigger if not exists mail_deliveries_removed after delete on mail_deliveries
      begin
        update mail_delivery_totals
           set recipients = recipients - 1,
               waiting = waiting - (old.status in ('pending', 'queued')),
               sent = sent - (old.status = 'sent'),
               failed = failed - (old.status = 'failed'),
               skipped = skipped - (old.status = 'skipped'),
               clicked = clicked - (old.clicked_at is not null),
               bounced = bounced - (old.bounced_at is not null),
               complained = complained - (old.complained_at is not null),
               unsubscribed = unsubscribed - (old.unsubscribed_at is not null),
               problems = problems - ((old.status in ('failed', 'skipped') or old.bounced_at is not null or old.complained_at is not null))
         where campaign_id = coalesce(old.broadcast_id, old.automation_id) and step_id = coalesce(old.step_id, '');
        update mail_delivery_hours
           set broadcasts = broadcasts - (old.broadcast_id is not null), automations = automations - (old.broadcast_id is null)
         where old.status = 'sent' and sent_hour = substr(old.sent_at, 1, 13) and clicked_hour = coalesce(substr(old.clicked_at, 1, 13), '');
      end;

      create trigger if not exists mail_deliveries_changed
        after update of status, sent_at, clicked_at, bounced_at, complained_at, unsubscribed_at on mail_deliveries
      begin
        update mail_delivery_totals
           set recipients = recipients - 1,
               waiting = waiting - (old.status in ('pending', 'queued')),
               sent = sent - (old.status = 'sent'),
               failed = failed - (old.status = 'failed'),
               skipped = skipped - (old.status = 'skipped'),
               clicked = clicked - (old.clicked_at is not null),
               bounced = bounced - (old.bounced_at is not null),
               complained = complained - (old.complained_at is not null),
               unsubscribed = unsubscribed - (old.unsubscribed_at is not null),
               problems = problems - ((old.status in ('failed', 'skipped') or old.bounced_at is not null or old.complained_at is not null))
         where campaign_id = coalesce(old.broadcast_id, old.automation_id) and step_id = coalesce(old.step_id, '');
        update mail_delivery_hours
           set broadcasts = broadcasts - (old.broadcast_id is not null), automations = automations - (old.broadcast_id is null)
         where old.status = 'sent' and sent_hour = substr(old.sent_at, 1, 13) and clicked_hour = coalesce(substr(old.clicked_at, 1, 13), '');
        insert into mail_delivery_totals (campaign_id, step_id)
        select coalesce(new.broadcast_id, new.automation_id), coalesce(new.step_id, '')
         where not exists (select 1 from mail_delivery_totals where campaign_id = coalesce(new.broadcast_id, new.automation_id) and step_id = coalesce(new.step_id, ''));
        insert into mail_delivery_hours (sent_hour, clicked_hour)
        select substr(new.sent_at, 1, 13), coalesce(substr(new.clicked_at, 1, 13), '')
         where new.status = 'sent' and new.sent_at is not null
           and not exists (select 1 from mail_delivery_hours where sent_hour = substr(new.sent_at, 1, 13) and clicked_hour = coalesce(substr(new.clicked_at, 1, 13), ''));
        update mail_delivery_totals
           set recipients = recipients + 1,
               waiting = waiting + (new.status in ('pending', 'queued')),
               sent = sent + (new.status = 'sent'),
               failed = failed + (new.status = 'failed'),
               skipped = skipped + (new.status = 'skipped'),
               clicked = clicked + (new.clicked_at is not null),
               bounced = bounced + (new.bounced_at is not null),
               complained = complained + (new.complained_at is not null),
               unsubscribed = unsubscribed + (new.unsubscribed_at is not null),
               problems = problems + ((new.status in ('failed', 'skipped') or new.bounced_at is not null or new.complained_at is not null))
         where campaign_id = coalesce(new.broadcast_id, new.automation_id) and step_id = coalesce(new.step_id, '');
        update mail_delivery_hours
           set broadcasts = broadcasts + (new.broadcast_id is not null), automations = automations + (new.broadcast_id is null)
         where new.status = 'sent' and sent_hour = substr(new.sent_at, 1, 13) and clicked_hour = coalesce(substr(new.clicked_at, 1, 13), '');
      end;
    `,
  },
  {
    // A broadcast can go to every member (`service`), not only to those who
    // agreed to receive news.
    id: '056_broadcast_purpose',
    sql: `
      alter table mail_broadcasts add column purpose text not null default 'marketing';
    `,
  },
  {
    // An email the site sends by itself can have a sender of its own. Empty
    // means the site's. Broadcasts and automations keep theirs in their JSON.
    id: '057_template_sender',
    sql: `
      alter table mail_templates add column from_address text not null default '';
      alter table mail_templates add column from_name text not null default '';
      alter table mail_templates add column reply_to text not null default '';
    `,
  },
  {
    // Match the built-in grants on installations that run migrations before
    // startup role sync. Plugin configuration alone grants no deploy access.
    id: '058_static_deploy_capability',
    sql: `
      update roles
         set capabilities_json = json_insert(capabilities_json, '$[#]', 'deploy.manage'),
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       where id in ('owner', 'admin')
         and not exists (
               select 1
                 from json_each(roles.capabilities_json)
                where value = 'deploy.manage'
             );
    `,
  },
]
