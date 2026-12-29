import { afterEach, describe, expect, it } from 'bun:test'
import { handleCmsRequest } from '../../../server/handlers/cms'
import type { DbClient } from '../../../server/db'
import { createTestDb, type TestDb } from '../helpers/createTestDb'
import { MAIN_SCOPE } from '../../../server/branches/scope'
import { createDataRow, updateDataRowStatus } from '../../../server/repositories/data/rows/mutations'
import { getDataRow } from '../../../server/repositories/data/rows/read'
import { listDataRowVersions } from '../../../server/repositories/data'
import { PublishDateStateError, persistDataRowPublish, setDataRowPublishedAt } from '../../../server/repositories/data/publish'
import { scheduleDataRowPublish } from '../../../server/repositories/data/rows/schedule'

/**
 * Publish dates of content entries: a re-publish keeps the entry's date, an
 * editor can pick (and backdate) the date, and the publish endpoint accepts
 * an explicit date. Loops and templates read `data_row_versions.published_at`,
 * so every case checks the active version alongside `data_rows`.
 */

const BACKDATE = '2020-03-14T09:30:00.000Z'
const OTHER_BACKDATE = '2021-11-02T18:00:00.000Z'
const password = 'long-enough-password'

describe('row publish date', () => {
  const cleanupFns: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanupFns.length) await cleanupFns.pop()?.()
  })

  async function makeDb(): Promise<TestDb> {
    const testDb = await createTestDb()
    cleanupFns.push(testDb.cleanup)
    return testDb
  }

  async function seedPost(db: DbClient, slug: string): Promise<string> {
    await db`insert into users (id, email, email_normalized, display_name, password_hash, role_id)
             values (${`u-${slug}`}, ${`${slug}@example.com`}, ${`${slug}@example.com`}, ${'A'}, ${'hash'}, ${'member'})`
    const row = await createDataRow(db, MAIN_SCOPE, { tableId: 'posts', cells: { title: slug }, slug }, `u-${slug}`)
    return row.id
  }

  async function activeVersionPublishedAt(db: DbClient, rowId: string): Promise<string> {
    const versions = await listDataRowVersions(db, rowId)
    const { rows } = await db<{ active_version_id: string }>`
      select active_version_id from data_rows where id = ${rowId}
    `
    const active = versions.find((version) => version.id === rows[0]?.active_version_id)
    if (!active) throw new Error('row has no active version')
    return active.publishedAt
  }

  describe('repository', () => {
    it('stamps now on the first publish and keeps that date on a re-publish', async () => {
      const { db } = await makeDb()
      const rowId = await seedPost(db, 'first')

      const before = Date.now()
      const first = await persistDataRowPublish(db, rowId, null)
      const firstDate = first.row.publishedAt
      expect(firstDate).not.toBeNull()
      expect(Date.parse(firstDate!)).toBeGreaterThanOrEqual(before - 1000)
      expect(first.version.publishedAt).toBe(firstDate!)

      await new Promise((resolve) => setTimeout(resolve, 5))
      const second = await persistDataRowPublish(db, rowId, null)
      expect(second.version.versionNumber).toBe(first.version.versionNumber + 1)
      expect(second.row.publishedAt).toBe(firstDate)
      expect(await activeVersionPublishedAt(db, rowId)).toBe(firstDate!)
    })

    it('publishes under an explicit date, also on a re-publish', async () => {
      const { db } = await makeDb()
      const rowId = await seedPost(db, 'override')

      const first = await persistDataRowPublish(db, rowId, null, BACKDATE)
      expect(first.row.publishedAt).toBe(BACKDATE)
      expect(await activeVersionPublishedAt(db, rowId)).toBe(BACKDATE)

      const second = await persistDataRowPublish(db, rowId, null, OTHER_BACKDATE)
      expect(second.row.publishedAt).toBe(OTHER_BACKDATE)
      expect(await activeVersionPublishedAt(db, rowId)).toBe(OTHER_BACKDATE)

      const third = await persistDataRowPublish(db, rowId, null)
      expect(third.row.publishedAt).toBe(OTHER_BACKDATE)
    })

    it('adopts a date set on a draft at its first publish', async () => {
      const { db } = await makeDb()
      const rowId = await seedPost(db, 'preset')

      const preset = await setDataRowPublishedAt(db, rowId, BACKDATE, null)
      expect(preset?.liveSlug).toBeNull()
      expect(preset?.row.status).toBe('draft')
      expect(preset?.row.publishedAt).toBe(BACKDATE)

      const published = await persistDataRowPublish(db, rowId, null)
      expect(published.row.publishedAt).toBe(BACKDATE)
      expect(await activeVersionPublishedAt(db, rowId)).toBe(BACKDATE)
    })

    it('moves a live entry and its active version to the new date without publishing', async () => {
      const { db } = await makeDb()
      const rowId = await seedPost(db, 'live')
      const first = await persistDataRowPublish(db, rowId, null)

      const result = await setDataRowPublishedAt(db, rowId, BACKDATE, null)
      expect(result?.liveSlug).toBe('live')
      expect(result?.row.publishedAt).toBe(BACKDATE)
      expect(await activeVersionPublishedAt(db, rowId)).toBe(BACKDATE)
      // No new version: the date change is not a publish.
      expect((await listDataRowVersions(db, rowId)).length).toBe(1)
      expect(first.version.versionNumber).toBe(1)
    })

    it('gives an unpublished entry a fresh date when it goes live again', async () => {
      const { db } = await makeDb()
      const rowId = await seedPost(db, 'retracted')
      await persistDataRowPublish(db, rowId, null, BACKDATE)
      await updateDataRowStatus(db, MAIN_SCOPE, rowId, 'unpublished')
      expect((await getDataRow(db, MAIN_SCOPE, rowId))?.publishedAt).toBeNull()

      const republished = await persistDataRowPublish(db, rowId, null)
      expect(republished.row.publishedAt).not.toBe(BACKDATE)
    })

    it('refuses a date on a scheduled entry, whose schedule decides it', async () => {
      const { db } = await makeDb()
      const rowId = await seedPost(db, 'scheduled')
      await scheduleDataRowPublish(db, MAIN_SCOPE, rowId, '2999-01-01T00:00:00.000Z')

      await expect(setDataRowPublishedAt(db, rowId, BACKDATE, null)).rejects.toBeInstanceOf(PublishDateStateError)
      expect((await getDataRow(db, MAIN_SCOPE, rowId))?.publishedAt).toBeNull()
    })

    it('clears a date set on a draft and refuses to clear a live one', async () => {
      const { db } = await makeDb()
      const rowId = await seedPost(db, 'cleared')
      await setDataRowPublishedAt(db, rowId, BACKDATE, null)

      const cleared = await setDataRowPublishedAt(db, rowId, null, null)
      expect(cleared?.row.publishedAt).toBeNull()

      const published = await persistDataRowPublish(db, rowId, null)
      expect(published.row.publishedAt).not.toBe(BACKDATE)
      await expect(setDataRowPublishedAt(db, rowId, null, null)).rejects.toBeInstanceOf(PublishDateStateError)
      expect(await activeVersionPublishedAt(db, rowId)).toBe(published.row.publishedAt!)
    })

    it('returns null for a missing row', async () => {
      const { db } = await makeDb()
      expect(await setDataRowPublishedAt(db, 'missing', BACKDATE, null)).toBeNull()
    })
  })

  describe('HTTP endpoints', () => {
    async function request(
      db: DbClient,
      path: string,
      options: RequestInit & { cookie?: string } = {},
    ): Promise<Response> {
      const headers = new Headers(options.headers)
      if (options.body && !headers.has('content-type')) headers.set('content-type', 'application/json')
      const req = new Request(`http://localhost${path}`, { ...options, headers })
      if (options.cookie) req.headers.set('cookie', options.cookie)
      return handleCmsRequest(req, db)
    }

    async function json(res: Response): Promise<Record<string, unknown>> {
      return res.json() as Promise<Record<string, unknown>>
    }

    async function login(db: DbClient, email: string): Promise<string> {
      const res = await request(db, '/admin/api/cms/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      })
      expect(res.status).toBe(200)
      return (res.headers.get('set-cookie') ?? '').split(';')[0]
    }

    async function setupOwner(db: DbClient): Promise<string> {
      const setup = await request(db, '/admin/api/cms/setup', {
        method: 'POST',
        body: JSON.stringify({ siteName: 'Publish Date', email: 'owner@example.com', password }),
      })
      expect(setup.status).toBe(201)
      const cookie = await login(db, 'owner@example.com')
      const stepUp = await request(db, '/admin/api/cms/auth/step-up', {
        method: 'POST',
        cookie,
        body: JSON.stringify({ password }),
      })
      expect(stepUp.status).toBe(200)
      return (stepUp.headers.get('set-cookie') ?? '').split(';')[0]
    }

    async function createEditorWithoutPublish(db: DbClient, ownerCookie: string): Promise<string> {
      const role = await request(db, '/admin/api/cms/roles', {
        method: 'POST',
        cookie: ownerCookie,
        body: JSON.stringify({
          name: 'Writer',
          slug: 'writer',
          description: '',
          capabilities: ['site.read', 'content.create', 'content.edit.any', 'data.system.tables.read'],
        }),
      })
      expect(role.status).toBe(201)
      const roleId = ((await json(role)).role as { id: string }).id
      const user = await request(db, '/admin/api/cms/users', {
        method: 'POST',
        cookie: ownerCookie,
        body: JSON.stringify({ email: 'writer@example.com', displayName: 'Writer', roleId, password }),
      })
      expect(user.status).toBe(201)
      return login(db, 'writer@example.com')
    }

    async function createPost(db: DbClient, cookie: string, title: string): Promise<string> {
      const res = await request(db, '/admin/api/cms/data/tables/posts/rows', {
        method: 'POST',
        cookie,
        body: JSON.stringify({ cells: { title } }),
      })
      expect(res.status).toBe(201)
      return ((await json(res)).row as { id: string }).id
    }

    it('publishes under a backdated publishedAt and keeps it on a bare re-publish', async () => {
      const { db } = await makeDb()
      const ownerCookie = await setupOwner(db)
      const rowId = await createPost(db, ownerCookie, 'Old post')

      const publish = await request(db, `/admin/api/cms/data/rows/${rowId}/publish`, {
        method: 'POST',
        cookie: ownerCookie,
        body: JSON.stringify({ publishedAt: BACKDATE }),
      })
      expect(publish.status).toBe(200)
      expect(await json(publish)).toMatchObject({
        row: { id: rowId, status: 'published', publishedAt: BACKDATE },
        version: { publishedAt: BACKDATE },
      })

      const republish = await request(db, `/admin/api/cms/data/rows/${rowId}/publish`, {
        method: 'POST',
        cookie: ownerCookie,
      })
      expect(republish.status).toBe(200)
      expect(await json(republish)).toMatchObject({ row: { publishedAt: BACKDATE } })
    })

    it('rejects future, unparseable, and page publish dates', async () => {
      const { db } = await makeDb()
      const ownerCookie = await setupOwner(db)
      const rowId = await createPost(db, ownerCookie, 'Dated post')
      const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()

      const futurePublish = await request(db, `/admin/api/cms/data/rows/${rowId}/publish`, {
        method: 'POST',
        cookie: ownerCookie,
        body: JSON.stringify({ publishedAt: future }),
      })
      expect(futurePublish.status).toBe(400)

      const futureSet = await request(db, `/admin/api/cms/data/rows/${rowId}/published-at`, {
        method: 'PATCH',
        cookie: ownerCookie,
        body: JSON.stringify({ at: future }),
      })
      expect(futureSet.status).toBe(400)

      const garbage = await request(db, `/admin/api/cms/data/rows/${rowId}/published-at`, {
        method: 'PATCH',
        cookie: ownerCookie,
        body: JSON.stringify({ at: 'yesterday-ish' }),
      })
      expect(garbage.status).toBe(400)

      const pages = await request(db, '/admin/api/cms/data/tables/pages/rows', { method: 'GET', cookie: ownerCookie })
      const pageId = ((await json(pages)).rows as Array<{ id: string }>)[0].id
      const pageDate = await request(db, `/admin/api/cms/data/rows/${pageId}/published-at`, {
        method: 'PATCH',
        cookie: ownerCookie,
        body: JSON.stringify({ at: BACKDATE }),
      })
      expect(pageDate.status).toBe(400)
      expect(await json(pageDate)).toEqual({ error: 'Pages do not support a custom publish date' })
    })

    it('sets the date of a draft and of a live entry through PATCH /published-at', async () => {
      const { db } = await makeDb()
      const ownerCookie = await setupOwner(db)
      const rowId = await createPost(db, ownerCookie, 'Migrated post')

      const preset = await request(db, `/admin/api/cms/data/rows/${rowId}/published-at`, {
        method: 'PATCH',
        cookie: ownerCookie,
        body: JSON.stringify({ at: BACKDATE }),
      })
      expect(preset.status).toBe(200)
      expect(await json(preset)).toMatchObject({ row: { status: 'draft', publishedAt: BACKDATE } })

      const publish = await request(db, `/admin/api/cms/data/rows/${rowId}/publish`, {
        method: 'POST',
        cookie: ownerCookie,
      })
      expect(await json(publish)).toMatchObject({ row: { status: 'published', publishedAt: BACKDATE } })

      const move = await request(db, `/admin/api/cms/data/rows/${rowId}/published-at`, {
        method: 'PATCH',
        cookie: ownerCookie,
        body: JSON.stringify({ at: OTHER_BACKDATE }),
      })
      expect(move.status).toBe(200)
      expect(await json(move)).toMatchObject({ row: { status: 'published', publishedAt: OTHER_BACKDATE } })
      expect(await activeVersionPublishedAt(db, rowId)).toBe(OTHER_BACKDATE)
    })

    it('answers 400 for a scheduled entry and for clearing a live one, and clears a draft', async () => {
      const { db } = await makeDb()
      const ownerCookie = await setupOwner(db)
      const patch = (rowId: string, at: string | null) =>
        request(db, `/admin/api/cms/data/rows/${rowId}/published-at`, {
          method: 'PATCH',
          cookie: ownerCookie,
          body: JSON.stringify({ at }),
        })

      const scheduledId = await createPost(db, ownerCookie, 'Scheduled post')
      const schedule = await request(db, `/admin/api/cms/data/rows/${scheduledId}/schedule`, {
        method: 'POST',
        cookie: ownerCookie,
        body: JSON.stringify({ at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() }),
      })
      expect(schedule.status).toBe(200)
      const onScheduled = await patch(scheduledId, BACKDATE)
      expect(onScheduled.status).toBe(400)
      expect(await json(onScheduled)).toEqual({ error: 'A scheduled entry takes its publish date from its schedule' })
      expect((await getDataRow(db, MAIN_SCOPE, scheduledId))?.publishedAt).toBeNull()

      const draftId = await createPost(db, ownerCookie, 'Draft post')
      expect((await patch(draftId, BACKDATE)).status).toBe(200)
      const cleared = await patch(draftId, null)
      expect(cleared.status).toBe(200)
      expect(await json(cleared)).toMatchObject({ row: { status: 'draft', publishedAt: null } })

      const publish = await request(db, `/admin/api/cms/data/rows/${draftId}/publish`, { method: 'POST', cookie: ownerCookie })
      expect(publish.status).toBe(200)
      const clearLive = await patch(draftId, null)
      expect(clearLive.status).toBe(400)
      expect(await json(clearLive)).toEqual({ error: 'A published entry needs a publish date' })
    })

    it('requires a publish capability to change the date', async () => {
      const { db } = await makeDb()
      const ownerCookie = await setupOwner(db)
      const rowId = await createPost(db, ownerCookie, 'Guarded post')
      const writerCookie = await createEditorWithoutPublish(db, ownerCookie)

      const res = await request(db, `/admin/api/cms/data/rows/${rowId}/published-at`, {
        method: 'PATCH',
        cookie: writerCookie,
        body: JSON.stringify({ at: BACKDATE }),
      })
      expect(res.status).toBe(403)
      expect((await getDataRow(db, MAIN_SCOPE, rowId))?.publishedAt).toBeNull()
    })
  })
})
