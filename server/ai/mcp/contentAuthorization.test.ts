import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { createCapabilityTestHarness, type CapabilityTestHarness } from '../../../src/__tests__/helpers/capabilityHarness'
import { createDataRow } from '../../repositories/data'
import { authorizeMcpContentTool } from './contentAuthorization'
import { contentWriteTools } from '../tools/content/writeTools'
import { MAIN_SCOPE } from '../../branches/scope'

describe('MCP content row authorization', () => {
  let harness: CapabilityTestHarness
  let ownerId: string
  let foreignUserId: string

  beforeEach(async () => {
    harness = await createCapabilityTestHarness()
    await harness.setupOwner()
    const foreign = await harness.createRoleUser({
      name: 'Foreign Author',
      slug: 'foreign-author',
      capabilities: ['content.create', 'content.edit.own', 'content.publish.own'],
    })
    const { rows: users } = await harness.db<{ id: string; email: string }>`
      select id, email from users
    `
    ownerId = users.find((user) => user.email !== foreign.email)?.id ?? ''
    foreignUserId = users.find((user) => user.email === foreign.email)?.id ?? ''
    if (!ownerId || !foreignUserId) throw new Error('test users were not seeded')
  })

  afterEach(async () => {
    await harness.cleanup()
  })

  it('holds pages to the site capabilities on top of the content ones', async () => {
    await createDataRow(harness.db, MAIN_SCOPE, { id: 'page-1', tableId: 'pages', cells: { title: 'Page' }, slug: 'page' }, ownerId)
    const content = ['content.create', 'content.edit.any', 'content.publish.any', 'data.system.tables.read'] as const
    const run = (tool: string, input: unknown, extra: readonly ('site.structure.edit' | 'pages.publish')[] = []) =>
      authorizeMcpContentTool(harness.db, ownerId, [...content, ...extra], tool, input, MAIN_SCOPE)
    const cases = [
      ['content_create_document', { tableId: 'pages' }, 'site.structure.edit'],
      ['content_delete_document', { documentId: 'page-1' }, 'site.structure.edit'],
      ['content_set_document_fields', { documentId: 'page-1', fields: { title: 'X' } }, 'site.structure.edit'],
      ['content_set_document_status', { documentId: 'page-1', status: 'published' }, 'pages.publish'],
    ] as const
    for (const [tool, input, needed] of cases) {
      await expect(run(tool, input)).rejects.toThrow('not permitted')
      await run(tool, input, [needed])
    }
  })

  it('does not let an own-only connector borrow its owner browser\'s any-row authority', async () => {
    const foreignRow = await createDataRow(harness.db, MAIN_SCOPE, {
      id: 'foreign-document',
      tableId: 'posts',
      cells: { title: 'Foreign document' },
      slug: 'foreign-document',
    }, foreignUserId)

    await expect(authorizeMcpContentTool(
      harness.db,
      ownerId,
      ['content.edit.own', 'data.system.tables.read'],
      'content_set_document_fields',
      { documentId: foreignRow.id, fields: { title: 'Not allowed' } },
      MAIN_SCOPE,
    )).rejects.toThrow('not permitted')

    await expect(authorizeMcpContentTool(
      harness.db,
      ownerId,
      ['content.publish.own', 'data.system.tables.read'],
      'content_set_document_status',
      { documentId: foreignRow.id, status: 'published' },
      MAIN_SCOPE,
    )).rejects.toThrow('not permitted')

    // Without the system-table read cap the row is not even visible to the
    // connector, matching GET /data/rows/:id, so the answer is not found
    // rather than a hint that the row exists.
    await expect(authorizeMcpContentTool(
      harness.db,
      ownerId,
      ['content.edit.any'],
      'content_set_document_fields',
      { documentId: foreignRow.id, fields: { title: 'Not visible' } },
      MAIN_SCOPE,
    )).rejects.toThrow('not found')
  })

  it('allows own-row grants for owned documents and any-row grants for foreign documents', async () => {
    const ownRow = await createDataRow(harness.db, MAIN_SCOPE, {
      id: 'owned-document',
      tableId: 'posts',
      cells: { title: 'Owned document' },
      slug: 'owned-document',
    }, ownerId)
    const foreignRow = await createDataRow(harness.db, MAIN_SCOPE, {
      id: 'any-document',
      tableId: 'posts',
      cells: { title: 'Any document' },
      slug: 'any-document',
    }, foreignUserId)

    await expect(authorizeMcpContentTool(
      harness.db,
      ownerId,
      ['content.edit.own', 'data.system.tables.read'],
      'content_set_document_field',
      { documentId: ownRow.id, fieldId: 'title', value: 'Allowed' },
      MAIN_SCOPE,
    )).resolves.toBeUndefined()

    await expect(authorizeMcpContentTool(
      harness.db,
      ownerId,
      ['content.edit.any', 'data.system.tables.read'],
      'content_delete_document',
      { documentId: foreignRow.id },
      MAIN_SCOPE,
    )).resolves.toBeUndefined()

    await expect(authorizeMcpContentTool(
      harness.db,
      ownerId,
      ['content.publish.any', 'data.system.tables.read'],
      'content_set_document_status',
      { documentId: foreignRow.id, status: 'published' },
      MAIN_SCOPE,
    )).resolves.toBeUndefined()
  })

  it('needs the edit right to take an entry down, and the publish right to put it live', async () => {
    const row = await createDataRow(harness.db, MAIN_SCOPE, {
      id: 'live-document', tableId: 'posts', cells: { title: 'Live' }, slug: 'live-document',
    }, foreignUserId)
    const run = (status: string, capability: 'content.publish.any' | 'content.edit.any') => authorizeMcpContentTool(
      harness.db, ownerId, [capability, 'data.system.tables.read'],
      'content_set_document_status', { documentId: row.id, status }, MAIN_SCOPE,
    )
    for (const status of ['draft', 'unpublished']) {
      await expect(run(status, 'content.publish.any')).rejects.toThrow('not permitted')
      await run(status, 'content.edit.any')
    }
    for (const status of ['published', 'scheduled']) {
      await expect(run(status, 'content.edit.any')).rejects.toThrow('not permitted')
      await run(status, 'content.publish.any')
    }
  })

  it('applies the table-family check to every relayed content tool', async () => {
    const post = await createDataRow(harness.db, MAIN_SCOPE, {
      id: 'system-post',
      tableId: 'posts',
      cells: { title: 'System post' },
      slug: 'system-post',
    }, foreignUserId)
    const customOnly = ['content.create', 'content.edit.any', 'content.publish.any', 'data.custom.tables.read'] as const
    const withSystem = [...customOnly, 'data.system.tables.read'] as const
    const calls: Array<[tool: string, input: Record<string, unknown>]> = [
      ['content_create_document', { tableId: 'posts' }],
      ['content_set_active_collection', { tableId: 'posts' }],
      ['content_set_active_document', { documentId: post.id }],
      ['content_delete_document', { documentId: post.id }],
      ['content_set_document_field', { documentId: post.id, fieldId: 'title', value: 'x' }],
      ['content_set_document_fields', { documentId: post.id, fields: { title: 'x' } }],
      ['content_set_document_author', { documentId: post.id, userId: ownerId }],
      ['content_set_document_status', { documentId: post.id, status: 'published' }],
    ]

    // The relayed write tools in the registry and the cases above are the same set.
    expect(contentWriteTools.filter((tool) => tool.execution === 'browser').map((tool) => tool.name).sort())
      .toEqual(calls.map(([tool]) => tool).sort())

    for (const [tool, input] of calls) {
      await expect(authorizeMcpContentTool(harness.db, ownerId, customOnly, tool, input, MAIN_SCOPE))
        .rejects.toThrow('not found')
      await authorizeMcpContentTool(harness.db, ownerId, withSystem, tool, input, MAIN_SCOPE)
    }
  })

  it('refuses a relayed tool it has no rule for', async () => {
    await expect(authorizeMcpContentTool(
      harness.db,
      ownerId,
      ['content.manage', 'data.system.tables.read', 'data.custom.tables.read'],
      'content_some_future_tool',
      { documentId: 'anything' },
      MAIN_SCOPE,
    )).rejects.toThrow('no relay authorization rule')
  })
})
