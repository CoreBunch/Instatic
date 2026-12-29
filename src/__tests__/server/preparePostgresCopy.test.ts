import { expect, test } from 'bun:test'
import { INSTATIC_VERSION } from '@core/version'
import { createDbClient } from '../../../server/db'
import { runMigrations } from '../../../server/db/runMigrations'
import { preparePostgresCopy } from '../../../server/manager/preparePostgresCopy'

const url = process.env.INSTATIC_TEST_EMPTY_COPY_URL
const request = {
  site: 'studio',
  reservation: 'a'.repeat(64),
  databaseUrl: url,
  version: INSTATIC_VERSION,
  revokeSessions: true,
}

test('copy preparation refuses malformed input and a wrong release before opening any database', async () => {
  for (const raw of ['{}', 'null', JSON.stringify({ ...request, databaseUrl: 'sqlite:/tmp/site.db' }),
    JSON.stringify({ ...request, databaseUrl: 'postgres://localhost/example', version: 'invalid' })]) {
    await expect(preparePostgresCopy(raw)).rejects.toThrow('Invalid recovery')
  }
})

test.skipIf(!url)('only a reserved PostgreSQL copy with an owner can become ready, once', async () => {
  if (!url) throw new Error('Provide an empty disposable PostgreSQL database')
  const target = new URL(url)
  if (target.hostname !== '127.0.0.1' || target.pathname !== '/empty_copy' || target.search)
    throw new Error('Only a local disposable empty_copy database is allowed')
  const { db, migrations } = createDbClient(url)
  try {
    await db.unsafe('create table instatic_server_site (site_id text, installation text, initialized boolean)')
    await db`insert into instatic_server_site values ('studio', ${request.reservation}, false)`
    const raw = JSON.stringify(request)
    await expect(preparePostgresCopy(JSON.stringify({ ...request, site: 'other' }))).rejects.toThrow('reserved')
    await expect(preparePostgresCopy(JSON.stringify({ ...request, reservation: 'b'.repeat(64) }))).rejects.toThrow('reserved')
    expect((await db`select to_regclass('public.users') as existing`).rows[0]?.existing).toBeNull()
    await runMigrations(db, migrations)
    await expect(preparePostgresCopy(raw)).rejects.toThrow('active owner')
    await db`insert into users (id,email,email_normalized,display_name,password_hash,role_id)
      values ('u','owner@example.test','owner@example.test','Owner','!','owner')`
    await db`insert into sessions (id_hash,user_id,expires_at) values ('s','u',current_timestamp)`
    await db`insert into members (id,email,email_normalized) values ('m','m@example.test','m@example.test')`
    await db`insert into member_sessions (id_hash,member_id,expires_at) values ('ms','m',current_timestamp)`
    await db`insert into member_tokens (id_hash,member_id,kind,expires_at) values ('mt','m','magic',current_timestamp)`
    await db`insert into user_password_resets (id_hash,user_id,expires_at) values ('r','u',current_timestamp)`
    await db`insert into users (id,email,email_normalized,display_name,password_hash,role_id,status,invitation_hash,invitation_expires_at)
      values ('i','i@example.test','i@example.test','','!','admin','suspended','ih','2999-01-01T00:00:00.000Z')`
    await db`insert into mail_automations (id,name,status,trigger_json,audience_json,steps_json,created_at,updated_at)
      values ('a','Welcome','active','{}','{}','[]',current_timestamp,current_timestamp)`
    await preparePostgresCopy(raw)
    expect((await db`select id from users where invitation_hash = 'ih' and invitation_expires_at < current_timestamp`).rows).toHaveLength(1)
    expect((await db`select status from mail_automations`).rows).toEqual([{ status: 'paused' }])
    expect((await db`select * from sessions`).rows).toHaveLength(0)
    expect((await db`select * from member_sessions`).rows).toHaveLength(0)
    expect((await db`select * from member_tokens`).rows).toHaveLength(0)
    expect((await db`select * from user_password_resets`).rows).toHaveLength(0)
    expect((await db`select * from members`).rows).toHaveLength(1)
    await expect(preparePostgresCopy(raw)).rejects.toThrow('reserved')
  } finally {
    await db.close()
  }
}, 30000)
