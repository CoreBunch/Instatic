/**
 * Moving a site in or out does not hand over the parts of it the caller could
 * not open or change on their own: media asks for the media capabilities, the
 * site shell and its published snapshots for `site.read`, and what is live for
 * publishing rights.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { BUNDLE_ARCHIVE_MANIFEST_PATH } from '@core/data/bundleArchive'
import type { CoreCapability } from '@core/capabilities'
import type { SiteBundle } from '@core/data/bundleSchema'
import { applySiteBundle } from '../../../server/handlers/cms/importApply'
import { MAIN_SCOPE } from '../../../server/branches/scope'
import { publishDraftSite } from '../../../server/publish/publishSite'
import { createDataRow, createDataTable, getDataRow, listDataRows } from '../../../server/repositories/data'
import { createCapabilityTestHarness, type CapabilityTestHarness } from '../helpers/capabilityHarness'

const API = '/admin/api/cms'
const TRANSFER: CoreCapability[] = ['data.import', 'data.export', 'data.custom.tables.read', 'data.system.tables.read']
const png = (marker: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, marker])

function asset(id: string, storagePath: string, marker: number) {
  const bytes = png(marker)
  return {
    id, filename: storagePath, mimeType: 'image/png', sizeBytes: bytes.length, altText: '', caption: '', title: '', tags: [],
    width: null, height: null, durationMs: null, dominantColor: null, blurHash: null, storagePath, posterPath: null,
    folderIds: [], bytesBase64: bytes.toString('base64'),
  }
}
const bundleOf = (parts: Record<string, unknown>) =>
  ({ schemaVersion: 1, exportedAt: new Date(0).toISOString(), tables: [], rows: [], ...parts })

describe('media and the site shell in a site transfer', () => {
  let h: CapabilityTestHarness
  let uploadsDir: string
  let owner: string

  beforeEach(async () => {
    uploadsDir = await mkdtemp(join(tmpdir(), 'instatic-transfer-rights-'))
    h = await createCapabilityTestHarness({ uploadsDir })
    owner = await h.setupOwner()
    expect((await importAs(owner, { media: [asset('logo', 'logo.png', 1)] })).status).toBe(200)
  })
  afterEach(async () => {
    await h.cleanup()
    await rm(uploadsDir, { recursive: true, force: true })
  })

  const importAs = (cookie: string, parts: Record<string, unknown>, strategy = 'merge-overwrite') =>
    h.cms(`${API}/import?strategy=${strategy}`, { method: 'POST', cookie, json: bundleOf(parts) })
  const user = async (slug: string, extra: CoreCapability[]) =>
    (await h.createRoleUser({ name: slug, slug, capabilities: [...TRANSFER, ...extra] })).cookie
  const stored = () => readFile(join(uploadsDir, 'logo.png'))

  it('importing media or folders needs media.write', async () => {
    const importer = await user('importer', [])
    for (const parts of [
      { media: [asset('new', 'new.png', 2)] },
      { mediaFolders: [{ id: 'f', parentId: null, name: 'F', slug: 'f', sortOrder: 0 }] },
    ]) {
      const refused = await importAs(importer, parts)
      expect(refused.status).toBe(403)
      expect(await refused.text()).toContain('add media')
    }
    expect((await importAs(importer, {})).status).toBe(200)
    expect((await importAs(await user('uploader', ['media.write']), { media: [asset('new', 'new.png', 2)] })).status).toBe(200)
  })

  it('a replace that empties the files or the folders needs media.delete', async () => {
    const replacer = await h.stepUp(await user('replacer', [
      'media.write', 'media.replace', 'content.manage', 'site.structure.edit', 'data.custom.tables.manage', 'data.system.tables.manage',
    ]))
    const refused = await importAs(replacer, { mediaFolders: [] }, 'replace')
    expect(refused.status).toBe(403)
    expect(await refused.text()).toContain('replace the media library')
    expect((await importAs(replacer, {}, 'replace')).status).toBe(200)
  })

  it('writing over a stored file needs media.replace, whether it is met by id, by path or in the trash', async () => {
    const uploader = await user('uploader', ['media.write'])
    const attempts = [asset('logo', 'logo.png', 9), asset('logo', 'other.png', 9), asset('other', 'logo.png', 9), asset('other', './logo.png', 9)]
    for (const media of attempts) {
      const refused = await importAs(uploader, { media: [media] })
      expect(refused.status).toBe(403)
      expect(await refused.text()).toContain('replace existing media')
    }
    await h.db`update media_assets set deleted_at = ${new Date().toISOString()} where id = 'logo'`
    expect((await importAs(uploader, { media: [attempts[1]] })).status).toBe(403)
    expect(await stored()).toEqual(png(1))

    const replacer = await user('replacer', ['media.write', 'media.replace'])
    expect((await importAs(replacer, { media: [attempts[0]] })).status).toBe(200)
    expect(await stored()).toEqual(png(9))
  })

  it('does not tell whether a file outside the uploads folder exists', async () => {
    const outside = `${uploadsDir}-secret.png`
    await writeFile(outside, 'x')
    try {
      const uploader = await user('uploader', ['media.write'])
      const name = outside.slice(outside.lastIndexOf('/') + 1)
      const there = await importAs(uploader, { media: [asset('x', `../${name}`, 2)] })
      const missing = await importAs(uploader, { media: [asset('x', `../no-${name}`, 2)] })
      expect(there.status).toBe(missing.status)
      expect(there.status).toBeGreaterThanOrEqual(400)
    } finally {
      await rm(outside, { force: true })
    }
  })

  it('an export leaves out media and the site shell the caller cannot open', async () => {
    const exportAs = async (cookie: string) => {
      const res = await h.cms(`${API}/export`, { method: 'POST', cookie, json: { includeMedia: true, includeMediaFolders: true, includeSite: true } })
      expect(res.status).toBe(200)
      const files = unzipSync(new Uint8Array(await res.arrayBuffer()))
      return JSON.parse(strFromU8(files[BUNDLE_ARCHIVE_MANIFEST_PATH]!)) as { site?: unknown; media?: unknown[] }
    }
    const limited = await exportAs(await user('exporter', []))
    expect(limited.site).toBeUndefined()
    expect(limited.media ?? []).toEqual([])
    const allowed = await exportAs(await user('reader', ['site.read', 'media.read']))
    expect(allowed.site).toBeDefined()
    expect(allowed.media).toHaveLength(1)
  })

  it('an overwrite that changes what is live asks for publishing rights and step-up', async () => {
    await createDataRow(h.db, MAIN_SCOPE, { id: 'post', tableId: 'posts', cells: { title: 'Post' }, slug: 'post' }, null)
    await createDataTable(h.db, MAIN_SCOPE, { id: 'news', name: 'News', slug: 'news', kind: 'postType', routeBase: '/news', singularLabel: 'Item', pluralLabel: 'Items' })
    expect((await h.cms(`${API}/data/rows/post/publish`, { method: 'POST', cookie: owner, json: {} })).status).toBe(200)
    const live = (await getDataRow(h.db, MAIN_SCOPE, 'post'))!
    const importer = await user('importer', [])
    const publisher = await user('publisher', ['pages.publish', 'content.publish.any'])
    for (const change of [{ status: 'unpublished' }, { status: 'draft' }, { tableId: 'news' }]) {
      const rows = [{ ...live, ...change }]
      expect((await importAs(importer, { rows })).status).toBe(403)
      expect((await importAs(publisher, { rows })).status).toBe(401)
      // It stays as it is, so there is nothing to ask for.
      expect((await importAs(importer, { rows }, 'merge-add')).status).toBe(200)
    }
    expect(await getDataRow(h.db, MAIN_SCOPE, 'post')).toMatchObject({ status: 'published', tableId: 'posts' })
    // The same check runs again on the rows as they are when the import lands.
    await expect(applySiteBundle(h.db, MAIN_SCOPE, {
      bundle: { ...bundleOf({}), rows: [{ ...live, status: 'draft' }] } as unknown as SiteBundle,
      strategy: 'merge-overwrite', carriesMedia: false, mayChangePageStructure: false,
    })).rejects.toThrow('published in the meantime')
    // Its content alone is what `data.import` is for.
    expect((await importAs(importer, { rows: [{ ...live, cells: { ...live.cells, title: 'New' } }] })).status).toBe(200)
    expect((await importAs(await h.stepUp(publisher), { rows: [{ ...live, tableId: 'news' }] })).status).toBe(200)
    expect((await getDataRow(h.db, MAIN_SCOPE, 'post'))?.tableId).toBe('news')
  })

  it('published site snapshots go only to someone who may read all of the site', async () => {
    const [home] = await listDataRows(h.db, MAIN_SCOPE, 'pages')
    const ownerId = home!.createdByUserId!
    await publishDraftSite(h.db, ownerId, uploadsDir)
    const snapshots = async (cookie: string) => {
      const res = await h.cms(`${API}/export`, { method: 'POST', cookie, json: {} })
      const manifest = JSON.parse(strFromU8(unzipSync(new Uint8Array(await res.arrayBuffer()))[BUNDLE_ARCHIVE_MANIFEST_PATH]!)) as {
        rows: unknown[]; publication: { snapshots: unknown[] }
      }
      return [manifest.rows.length > 0, manifest.publication.snapshots.length]
    }
    expect(await snapshots(await user('reader', ['site.read']))).toEqual([true, 1])
    expect(await snapshots(await user('exporter', []))).toEqual([true, 0])
    const author = await h.createRoleUser({ name: 'author', slug: 'author', capabilities: [...TRANSFER, 'site.read', 'content.edit.own'] })
    await h.db`update data_rows set author_user_id = (select id from users where email = ${author.email}) where id = ${home!.id}`
    expect(await snapshots(author.cookie)).toEqual([true, 0])
  })
})
