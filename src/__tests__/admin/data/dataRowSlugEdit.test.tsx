/**
 * Data workspace row inspector: editing a system-table row's Slug must reach
 * the server, and opening or editing a row must not spin a render loop
 * (issue #427).
 *
 * Renders the real DataPage with the real workspace and draft hooks; only
 * `fetch` is mocked, so a dropped edit shows up as a missing PATCH. Tests run
 * without the React Compiler, like DataPage itself (the compiler skips it),
 * so its callbacks get a new identity on every render here too.
 */
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test'
import React, { type ReactNode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from '@admin/lib/routing'
import { AdminSessionProvider } from '@admin/session'
import { StepUpProvider } from '@admin/shared/StepUp'
import { DataPage } from '@admin/pages/data/DataPage'
import { useEditorStore } from '@site/store/store'
import { useWorkspaceLayout } from '@admin/state/workspaceLayout'
import { makeSite } from '../../fixtures'
import { CORE_CAPABILITIES } from '@core/capabilities'
import type { CmsCurrentUser } from '@core/persistence'
import type { DataRow, DataTable } from '@core/data/schemas'
import { slugFromTitle } from '@core/utils/slug'

const originalFetch = globalThis.fetch
const now = '2026-06-10T10:00:00.000Z'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function adminUser(): CmsCurrentUser {
  return {
    id: 'data-admin',
    email: 'admin@example.com',
    displayName: 'Admin',
    status: 'active',
    role: {
      id: 'owner',
      slug: 'owner',
      name: 'Owner',
      description: '',
      isSystem: true,
      capabilities: [...CORE_CAPABILITIES],
    },
    capabilities: [...CORE_CAPABILITIES],
    lastLoginAt: null,
    failedLoginCount: 0,
    lockedUntil: null,
    passwordUpdatedAt: null,
    mfaEnabled: false,
    mfaEnabledAt: null,
    mfaRecoveryCodesRemaining: 0,
    stepUpAuthMode: 'required',
    stepUpWindowMinutes: 15,
    avatarMediaId: null,
    avatarUrl: null,
    gravatarHash: '',
    createdAt: now,
    updatedAt: now,
  }
}

const pagesTable: DataTable & { rowCount: number } = {
  id: 'pages',
  name: 'Pages',
  slug: 'pages',
  kind: 'page',
  routeBase: '',
  singularLabel: 'Page',
  pluralLabel: 'Pages',
  primaryFieldId: 'title',
  fields: [
    { type: 'text', id: 'title', label: 'Title', required: true, builtIn: true },
    { type: 'text', id: 'slug', label: 'Slug', required: true, builtIn: true },
  ],
  system: true,
  rowCount: 1,
  createdByUserId: null,
  updatedByUserId: null,
  createdAt: now,
  updatedAt: now,
}

function pageRow(cells: DataRow['cells']): DataRow {
  return {
    id: 'row-about',
    tableId: 'pages',
    cells,
    slug: String(cells.slug),
    status: 'draft',
    authorUserId: null,
    createdByUserId: null,
    updatedByUserId: null,
    publishedByUserId: null,
    author: null,
    createdBy: null,
    updatedBy: null,
    publishedBy: null,
    createdAt: now,
    updatedAt: now,
    publishedAt: null,
    scheduledPublishAt: null,
    deletedAt: null,
  }
}

function Providers({ children }: { children: ReactNode }) {
  return (
    <MemoryRouter initialEntries={['/admin/data']}>
      <AdminSessionProvider user={adminUser()}>
        <StepUpProvider>{children}</StepUpProvider>
      </AdminSessionProvider>
    </MemoryRouter>
  )
}

function setupEditorShell(): void {
  const site = makeSite({ name: 'Data Shell Site' })
  useEditorStore.setState({
    site,
    activePageId: site.pages[0].id,
    selectedNodeId: null,
    selectedNodeIds: [],
    hoveredNodeId: null,
    activeBreakpointId: 'desktop',
    propertiesPanel: { collapsed: false, x: 0, y: 0, width: 360 },
    leftSidebarWidth: 320,
  } as Parameters<typeof useEditorStore.setState>[0])
  useWorkspaceLayout.setState({
    leftSidebarWidth: 320,
    rightPanel: { collapsed: false, width: 360 },
    dataSidebarCollapsed: false,
  })
}

describe('Data workspace row inspector: slug edit', () => {
  let patches: Array<{ url: string; body: { cells: Record<string, unknown> } }> = []
  let storedRow: DataRow
  let errorSpy: ReturnType<typeof spyOn<Console, 'error'>>

  beforeEach(() => {
    localStorage.clear()
    window.history.replaceState({}, '', '/')
    setupEditorShell()
    patches = []
    storedRow = pageRow({ title: 'About', slug: 'about' })
    // A render loop inside `act` never settles, so the run would hang instead
    // of failing. Throwing on React's loop warning turns it into a failure.
    errorSpy = spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      if (String(args[0]).includes('Maximum update depth')) {
        throw new Error('Render loop in the Data workspace: Maximum update depth exceeded')
      }
    })

    globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'

      if (url === '/admin/api/cms/data/tables' && method === 'GET') {
        return json({ tables: [pagesTable] })
      }
      if (url.startsWith('/admin/api/cms/data/tables/pages/rows') && method === 'GET') {
        return json({ rows: [storedRow] })
      }
      if (url === '/admin/api/cms/data/rows/row-about' && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as { cells: Record<string, unknown> }
        patches.push({ url, body })
        storedRow = { ...pageRow(body.cells), updatedAt: '2026-06-10T10:05:00.000Z' }
        return json({ row: storedRow })
      }
      if (url.includes('/attachments')) return json({ attachments: [] })
      if (url === '/admin/api/cms/branches') return json({ branches: [] })
      if (url.endsWith('/admin/api/cms/plugins')) return json({ plugins: [], adminPages: [] })
      if (url.endsWith('/admin/api/cms/site')) return json({ site: null }, 404)
      if (url.endsWith('/admin/api/cms/publish/status')) return json({ ok: false }, 404)

      return json({ error: `Unhandled ${method} ${url}` }, 500)
    }) as typeof fetch
  })

  afterEach(() => {
    cleanup()
    errorSpy.mockRestore()
    globalThis.fetch = originalFetch
  })

  async function openAboutRow(): Promise<HTMLInputElement> {
    render(
      <Providers>
        <DataPage />
      </Providers>,
    )
    // The skeleton grid is replaced once rows load, so look the cell up fresh.
    const titleCell = await waitFor(() => within(screen.getByRole('grid')).getByText('About'))
    fireEvent.click(titleCell)
    const inspector = await screen.findByTestId('data-inspector-panel')
    return await within(inspector).findByLabelText('Slug') as HTMLInputElement
  }

  it('opens a row without a render loop', async () => {
    const slugInput = await openAboutRow()

    expect(slugInput.value).toBe('about')
    expect(patches).toEqual([])
  })

  it('sends the edited slug to the server when the field loses focus', async () => {
    const slugInput = await openAboutRow()
    expect(slugInput.value).toBe('about')

    fireEvent.change(slugInput, { target: { value: 'about-us' } })
    fireEvent.blur(slugInput)

    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0].body.cells).toEqual({ title: 'About', slug: 'about-us' })

    // The saved row flows back into the workspace; the field keeps the new slug.
    await waitFor(() => expect(screen.queryByText('Saving…')).toBeNull())
    const inspector = screen.getByTestId('data-inspector-panel')
    expect((within(inspector).getByLabelText('Slug') as HTMLInputElement).value).toBe('about-us')
  })

  it('saves the edited slug after the debounce when the field keeps focus', async () => {
    const slugInput = await openAboutRow()

    fireEvent.change(slugInput, { target: { value: 'company' } })

    await waitFor(() => expect(patches).toHaveLength(1), { timeout: 3000 })
    expect(patches[0].body.cells.slug).toBe('company')
  })

  /** Answer a PATCH the way the server does: one normalised slug, in the column and the cell. */
  function normaliseSlugOnSave(): void {
    const baseFetch = globalThis.fetch
    globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== 'PATCH') return baseFetch(input, init)
      const body = JSON.parse(String(init.body)) as { cells: Record<string, unknown> }
      patches.push({ url: String(input), body })
      storedRow = pageRow({ ...body.cells, slug: slugFromTitle(String(body.cells.slug)) })
      return json({ row: storedRow })
    }) as typeof fetch
  }

  it('shows the slug the server stored once the field loses focus', async () => {
    const slugInput = await openAboutRow()
    normaliseSlugOnSave()

    fireEvent.change(slugInput, { target: { value: 'Bad Slug!!' } })
    fireEvent.blur(slugInput)

    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0].body.cells.slug).toBe('Bad Slug!!')
    const inspector = screen.getByTestId('data-inspector-panel')
    await waitFor(() =>
      expect((within(inspector).getByLabelText('Slug') as HTMLInputElement).value).toBe('bad-slug'),
    )
    expect(within(screen.getByRole('grid')).queryByText(/Bad Slug!!/)).toBeNull()
  })

  it('leaves the text alone while the field keeps focus, then shows the stored slug on blur', async () => {
    const slugInput = await openAboutRow()
    normaliseSlugOnSave()

    fireEvent.change(slugInput, { target: { value: 'Bad Slug!!' } })
    await waitFor(() => expect(patches).toHaveLength(1), { timeout: 3000 })
    await waitFor(() => expect(screen.queryByText('Saving…')).toBeNull())
    const inspector = screen.getByTestId('data-inspector-panel')
    expect((within(inspector).getByLabelText('Slug') as HTMLInputElement).value).toBe('Bad Slug!!')

    fireEvent.blur(within(inspector).getByLabelText('Slug'))
    await waitFor(() =>
      expect((within(inspector).getByLabelText('Slug') as HTMLInputElement).value).toBe('bad-slug'),
    )
    expect(patches).toHaveLength(1)
  })

  it('surfaces a rejected slug save next to the form instead of dropping it silently', async () => {
    const slugInput = await openAboutRow()
    const baseFetch = globalThis.fetch
    globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH') return json({ error: 'Slug "index" is already in use' }, 409)
      return baseFetch(input, init)
    }) as typeof fetch

    fireEvent.change(slugInput, { target: { value: 'index' } })
    fireEvent.blur(slugInput)

    const inspector = screen.getByTestId('data-inspector-panel')
    const alert = await within(inspector).findByRole('alert')
    expect(alert.textContent).toContain('already in use')
  })
})
