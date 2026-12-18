import { expect, test } from 'bun:test'
import { createCapabilityTestHarness } from '../helpers/capabilityHarness'
import { createDataTable, createDataRow, getDataRow } from '../../../server/repositories/data'
import { insertRowAttachments, getRowAttachment, listRowAttachments } from '../../../server/repositories/rowAttachments'
import { forkBranch } from '../../../server/branches/fork'
import { collectBranchEntities } from '../../../server/branches/entities'
import { pgMigrations } from '../../../server/db/migrations-pg'
import { sqliteMigrations } from '../../../server/db/migrations-sqlite'
import { MAIN_SCOPE } from '../../../server/branches/scope'
import { parseSiteBundleArchive } from '@core/persistence/cmsTransfer'
import type { DbClient } from '../../../server/db/client'
import { handleExportRoute } from '../../../server/handlers/cms/export'

test('ZIP export cannot bypass private attachment table permissions', async () => {
  const h = await createCapabilityTestHarness()
  try {
    const owner = await h.setupOwner()
    const table = await createDataTable(h.db, MAIN_SCOPE, {
      name: 'Private submissions', slug: 'private-submissions', singularLabel: 'Submission', pluralLabel: 'Submissions', fields: [],
    })
    const row = await createDataRow(h.db, MAIN_SCOPE, { tableId: table.id, cells: {}, slug: '' })
    const bytes = new TextEncoder().encode('Private submission contents')
    await h.db.transaction((tx) => insertRowAttachments(tx, MAIN_SCOPE, row.id, [{
      id: 'private-file', name: 'document', filename: 'private.txt', mimeType: 'text/plain', sizeBytes: bytes.length, bytes,
    }]))
    const restricted = await h.createRoleUser({
      name: 'System exporter', slug: 'system-exporter',
      capabilities: ['data.export', 'content.edit.any', 'data.system.tables.read'],
    })
    const path = `/admin/api/cms/data/rows/${row.id}/attachments/private-file`
    expect((await h.cms(path, { cookie: restricted.cookie })).status).toBe(404)
    for (const request of [
      { method: 'GET' },
      { method: 'POST', json: { tables: [{ tableId: table.id, rowIds: [row.id] }], includeSite: false } },
    ]) {
      const response = await h.cms('/admin/api/cms/export', { ...request, cookie: restricted.cookie })
      expect(response.status).toBe(200)
      const bundle = parseSiteBundleArchive(new Uint8Array(await response.arrayBuffer()))!
      expect(bundle.attachments).toEqual([])
      expect(bundle.rows.some((entry) => entry.id === row.id)).toBe(false)
    }
    const allowed = await h.cms('/admin/api/cms/export', { cookie: owner })
    const bundle = parseSiteBundleArchive(new Uint8Array(await allowed.arrayBuffer()))!
    expect(bundle.attachments?.[0].bytesBase64).toBe(Buffer.from(bytes).toString('base64'))
  } finally {
    await h.cleanup()
  }
})

test('private files follow table read: a table reader gets them, a caller without the table gets none', async () => {
  const h = await createCapabilityTestHarness()
  try {
    await h.setupOwner()
    const reader = await h.createRoleUser({
      name: 'Export with table read', slug: 'export-table-read', capabilities: ['data.export', 'data.custom.tables.read'],
    })
    const outsider = await h.createRoleUser({
      name: 'Export without the table', slug: 'export-no-table', capabilities: ['data.export', 'content.edit.any'],
    })
    const table = await createDataTable(h.db, MAIN_SCOPE, {
      name: 'Submissions', slug: 'submissions', singularLabel: 'Submission', pluralLabel: 'Submissions', fields: [],
    })
    const row = await createDataRow(h.db, MAIN_SCOPE, { tableId: table.id, cells: {}, slug: '' })
    const bytes = new TextEncoder().encode('Private')
    await h.db.transaction((tx) => insertRowAttachments(tx, MAIN_SCOPE, row.id, [{
      id: 'private-file', name: 'document', filename: 'private.txt', mimeType: 'text/plain', sizeBytes: bytes.length, bytes,
    }]))
    const exported = async (cookie: string) => {
      const response = await h.cms('/admin/api/cms/export', { cookie })
      expect(response.status).toBe(200)
      return parseSiteBundleArchive(new Uint8Array(await response.arrayBuffer()))!
    }

    // Reading the table opens its rows, and a row's private files with it.
    expect((await h.cms(`/admin/api/cms/data/rows/${row.id}/attachments`, { cookie: reader.cookie })).status).toBe(200)
    const readerBundle = await exported(reader.cookie)
    expect(readerBundle.rows.map((entry) => entry.id)).toEqual([row.id])
    expect(readerBundle.attachments?.map((entry) => entry.id)).toEqual(['private-file'])

    // A content right without the table family opens neither.
    expect((await h.cms(`/admin/api/cms/data/rows/${row.id}/attachments`, { cookie: outsider.cookie })).status).not.toBe(200)
    const outsiderBundle = await exported(outsider.cookie)
    expect(outsiderBundle.rows).toEqual([])
    expect(outsiderBundle.attachments).toEqual([])
  } finally {
    await h.cleanup()
  }
})

test('forged restores cannot change immutable bytes, reassign files, or link an ID without its bytes', async () => {
  const h = await createCapabilityTestHarness()
  try {
    const owner = await h.setupOwner()
    const table = await createDataTable(h.db, MAIN_SCOPE, {
      name: 'Submissions', slug: 'submissions', singularLabel: 'Submission', pluralLabel: 'Submissions',
      fields: [{ id: 'message', label: 'Message', type: 'text' }],
    })
    const row = await createDataRow(h.db, MAIN_SCOPE, { tableId: table.id, cells: { message: 'Original' }, slug: '' })
    const other = await createDataRow(h.db, MAIN_SCOPE, { tableId: table.id, cells: { message: 'Other' }, slug: '' })
    const bytes = new TextEncoder().encode('Private')
    const metadata = { id: 'private-file', name: 'document', filename: 'private.txt', mimeType: 'text/plain', sizeBytes: bytes.length }
    await h.db.transaction((tx) => insertRowAttachments(tx, MAIN_SCOPE, row.id, [{ ...metadata, bytes }]))
    await forkBranch(h.db, { id: 'review', name: 'Review', fromBranchId: 'main', createdByUserId: null })
    for (const attachment of [
      { ...metadata, rowId: row.id, bytesBase64: Buffer.from('Changed').toString('base64') },
      { ...metadata, rowId: other.id, bytesBase64: Buffer.from(bytes).toString('base64') },
      { ...metadata, rowId: row.id },
    ]) {
      const response = await h.cms('/admin/api/cms/import?strategy=merge-overwrite', {
        method: 'POST', cookie: owner,
        json: { schemaVersion: 1, exportedAt: new Date().toISOString(), tables: [table], rows: [{ ...row, cells: { message: 'Changed' } }, other], attachments: [attachment] },
      })
      expect(response.status, await response.clone().text()).toBe(400)
      expect((await getDataRow(h.db, MAIN_SCOPE, row.id))?.cells).toEqual({ message: 'Original' })
      expect((await getRowAttachment(h.db, MAIN_SCOPE, row.id, metadata.id))?.bytes).toEqual(bytes)
      expect((await getRowAttachment(h.db, { branchId: 'review' }, row.id, metadata.id))?.bytes).toEqual(bytes)
      expect(await listRowAttachments(h.db, MAIN_SCOPE, other.id)).toEqual([])
    }
  } finally {
    await h.cleanup()
  }
})

test('archive size estimates do not load private binaries and match the download size', async () => {
  const h = await createCapabilityTestHarness()
  try {
    const owner = await h.setupOwner()
    const table = await createDataTable(h.db, MAIN_SCOPE, {
      name: 'Submissions', slug: 'submissions', singularLabel: 'Submission', pluralLabel: 'Submissions', fields: [],
    })
    const row = await createDataRow(h.db, MAIN_SCOPE, { tableId: table.id, cells: {}, slug: '' })
    const bytes = new TextEncoder().encode('Private')
    await h.db.transaction((tx) => insertRowAttachments(tx, MAIN_SCOPE, row.id, [{
      id: 'private-file', name: 'document', filename: 'private.txt', mimeType: 'text/plain', sizeBytes: bytes.length, bytes,
    }]))
    let binaryReads = 0
    function trackReads(db: DbClient): DbClient {
      return new Proxy(db, {
        apply(query, receiver, args) {
          if (String(args[0]).includes('content_bytes')) binaryReads++
          return Reflect.apply(query, receiver, args)
        },
        get(target, property) {
          if (property === 'transaction') return <T>(fn: (tx: DbClient) => Promise<T>) => target.transaction((tx) => fn(trackReads(tx)))
          return Reflect.get(target, property)
        },
      })
    }
    const request = new Request('http://localhost/admin/api/cms/export/estimate')
    request.headers.set('cookie', owner)
    const estimate = await handleExportRoute(request, trackReads(h.db), MAIN_SCOPE)
    expect(estimate?.status).toBe(200)
    expect(binaryReads).toBe(0)
    const download = await h.cms('/admin/api/cms/export', { cookie: owner })
    const archive = new Uint8Array(await download.arrayBuffer())
    expect((await estimate!.json()).bytes).toBe(archive.length)
    expect(parseSiteBundleArchive(archive)?.attachments?.[0].bytesBase64).toBe(Buffer.from(bytes).toString('base64'))
  } finally {
    await h.cleanup()
  }
})

test('branch compare reads attachment links once, not once per row', async () => {
  const h = await createCapabilityTestHarness()
  try {
    await h.setupOwner()
    const table = await createDataTable(h.db, MAIN_SCOPE, {
      name: 'Submissions', slug: 'submissions', singularLabel: 'Submission', pluralLabel: 'Submissions', fields: [],
    })
    const rows = []
    for (let index = 0; index < 4; index += 1) rows.push(await createDataRow(h.db, MAIN_SCOPE, { tableId: table.id, cells: {}, slug: '' }))
    const bytes = new TextEncoder().encode('Private')
    await h.db.transaction((tx) => insertRowAttachments(tx, MAIN_SCOPE, rows[2].id, [{
      id: 'linked-file', name: 'document', filename: 'private.txt', mimeType: 'text/plain', sizeBytes: bytes.length, bytes,
    }]))
    let linkReads = 0
    const counting: DbClient = new Proxy(h.db, {
      apply(query, receiver, args) {
        if (String(args[0]).includes('data_row_attachments')) linkReads += 1
        return Reflect.apply(query, receiver, args)
      },
    })
    const entities = await collectBranchEntities(counting, MAIN_SCOPE)
    expect(linkReads).toBe(1)
    const linked = [...entities.values()].filter((entity) => entity.kind === 'row' && (entity.content as { attachmentIds?: string[] }).attachmentIds)
    expect(linked.map((entity) => entity.logicalId)).toEqual([rows[2].id])
    expect((linked[0].content as { attachmentIds?: string[] }).attachmentIds).toEqual(['linked-file'])
  } finally {
    await h.cleanup()
  }
})

test('the attachments migration is safe on a database that already has its tables', async () => {
  // An install that ran this change under its earlier migration id already
  // holds the tables and the trigger; the renumbered migration must not fail on them.
  const h = await createCapabilityTestHarness()
  try {
    const migrations = h.db.dialect === 'postgres' ? pgMigrations : sqliteMigrations
    const migration = migrations.find((entry) => entry.id === '050_private_row_attachments')!
    await h.db.unsafe(migration.sql)
    const table = await createDataTable(h.db, MAIN_SCOPE, {
      name: 'Submissions', slug: 'submissions', singularLabel: 'Submission', pluralLabel: 'Submissions', fields: [],
    })
    const row = await createDataRow(h.db, MAIN_SCOPE, { tableId: table.id, cells: {}, slug: '' })
    const bytes = new TextEncoder().encode('Private')
    await h.db.transaction((tx) => insertRowAttachments(tx, MAIN_SCOPE, row.id, [{
      id: 'kept-file', name: 'document', filename: 'private.txt', mimeType: 'text/plain', sizeBytes: bytes.length, bytes,
    }]))
    await h.db`delete from data_rows where id = ${row.id}`
    expect((await h.db`select id from data_attachments`).rows).toHaveLength(0)
  } finally {
    await h.cleanup()
  }
})
