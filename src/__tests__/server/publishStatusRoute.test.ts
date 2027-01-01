import { afterEach, beforeEach, expect, it } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import '@modules/base'
import { MAIN_SCOPE } from '../../../server/branches/scope'
import { registerPublishFlush } from '../../../server/publish/publishFlush'
import { publishDraftSite } from '../../../server/publish/publishSite'
import { listDataRows } from '../../../server/repositories/data'
import { createCapabilityTestHarness, readJson, type CapabilityTestHarness } from '../helpers/capabilityHarness'

let h: CapabilityTestHarness
let uploadsDir = ''
let unregister = () => {}

beforeEach(async () => {
  uploadsDir = await mkdtemp(join(tmpdir(), 'publish-status-'))
  h = await createCapabilityTestHarness({ uploadsDir })
})

afterEach(async () => {
  unregister()
  await h.cleanup()
  await rm(uploadsDir, { recursive: true, force: true })
})

async function draftMatches(cookie: string): Promise<boolean> {
  const res = await h.cms('/admin/api/cms/publish/status', { method: 'GET', cookie })
  expect(res.status).toBe(200)
  return (await readJson<{ draftMatchesPublished: boolean }>(res)).draftMatchesPublished
}

it('counts an edit that the relay has not saved to the rows yet', async () => {
  const cookie = await h.setupOwner()
  const [home] = await listDataRows(h.db, MAIN_SCOPE, 'pages')
  await publishDraftSite(h.db, home!.createdByUserId!, uploadsDir)
  expect(await draftMatches(cookie)).toBe(true)

  unregister = registerPublishFlush(async () => {
    const cells = { ...home!.cells, title: 'Edited a moment ago' }
    await h.db`update data_rows set cells_json = ${cells} where id = ${home!.id}`
  })
  expect(await draftMatches(cookie)).toBe(false)
})
