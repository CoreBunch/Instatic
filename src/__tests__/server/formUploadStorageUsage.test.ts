/**
 * Staff are told how full the form upload store is on the endpoint that
 * lists a submission's files, and only together with files they may read.
 */
import { afterEach, expect, test } from 'bun:test'
import { MAIN_SCOPE } from '../../../server/branches/scope'
import { createDataRow, createDataTable } from '../../../server/repositories/data'
import { insertRowAttachments } from '../../../server/repositories/rowAttachments'
import { createCapabilityTestHarness, readJson } from '../helpers/capabilityHarness'

const STORAGE_ENV = 'INSTATIC_FORM_UPLOAD_STORAGE_MB'
const MIB = 1024 * 1024

afterEach(() => {
  delete process.env[STORAGE_ENV]
})

interface Listing {
  attachments: Array<{ id: string }>
  storage?: { usedBytes: number; limitBytes: number; uploadsEnabled: boolean }
}

test('the attachment list of a submission reports form upload storage use', async () => {
  const h = await createCapabilityTestHarness()
  try {
    const owner = await h.setupOwner()
    const table = await createDataTable(h.db, MAIN_SCOPE, {
      name: 'Submissions', slug: 'submissions', singularLabel: 'Submission', pluralLabel: 'Submissions', fields: [],
    })
    const withFiles = await createDataRow(h.db, MAIN_SCOPE, { tableId: table.id, cells: {}, slug: '' })
    const other = await createDataRow(h.db, MAIN_SCOPE, { tableId: table.id, cells: {}, slug: '' })
    const empty = await createDataRow(h.db, MAIN_SCOPE, { tableId: table.id, cells: {}, slug: '' })
    const file = (id: string, size: number) => ({
      id, name: 'document', filename: `${id}.txt`, mimeType: 'text/plain', sizeBytes: size, bytes: new Uint8Array(size).fill(65),
    })
    await h.db.transaction((tx) => insertRowAttachments(tx, MAIN_SCOPE, withFiles.id, [file('a', 300), file('b', 200)]))
    await h.db.transaction((tx) => insertRowAttachments(tx, MAIN_SCOPE, other.id, [file('c', 524)]))
    const list = (rowId: string, cookie?: string) => h.cms(`/admin/api/cms/data/rows/${rowId}/attachments`, { cookie })

    // Use counts every stored file, not only this row's. The default limit is 1 GiB.
    const response = await list(withFiles.id, owner)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    const listing = await readJson<Listing>(response)
    expect(listing.attachments.map((entry) => entry.id)).toEqual(['a', 'b'])
    expect(listing.storage).toEqual({ usedBytes: 1024, limitBytes: 1024 * MIB, uploadsEnabled: true })

    process.env[STORAGE_ENV] = '2'
    expect((await readJson<Listing>(await list(withFiles.id, owner))).storage)
      .toEqual({ usedBytes: 1024, limitBytes: 2 * MIB, uploadsEnabled: true })

    // Uploads switched off: said as such, not as a full store.
    process.env[STORAGE_ENV] = '0'
    expect((await readJson<Listing>(await list(withFiles.id, owner))).storage)
      .toEqual({ usedBytes: 1024, limitBytes: 0, uploadsEnabled: false })
    delete process.env[STORAGE_ENV]

    // A row without files says nothing about storage.
    const none = await readJson<Listing>(await list(empty.id, owner))
    expect(none).toEqual({ attachments: [] })

    // No session, or no right to read the row: no files and no storage figures.
    expect((await list(withFiles.id)).status).toBe(401)
    const outsider = await h.createRoleUser({
      name: 'System reader', slug: 'system-reader', capabilities: ['content.edit.any', 'data.system.tables.read'],
    })
    const refused = await list(withFiles.id, outsider.cookie)
    expect(refused.status).toBe(404)
    expect(await refused.text()).not.toContain('usedBytes')
  } finally {
    await h.cleanup()
  }
})
