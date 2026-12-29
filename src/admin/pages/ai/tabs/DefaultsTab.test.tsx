import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ToastProvider } from '@ui/components/Toast'
import { clearModelListCache } from '@admin/ai/api'
import { DefaultsTab } from './DefaultsTab'

const originalFetch = globalThis.fetch

const CREDENTIAL = {
  id: 'cred-or',
  providerId: 'openrouter',
  authMode: 'apiKey',
  displayLabel: 'OpenRouter key',
  baseUrl: null,
  keyFingerprintCurrent: true,
  createdAt: '2026-01-01T00:00:00Z',
  lastUsedAt: null,
}

const MODELS = ['opus', 'sonnet', 'haiku'].map((id) => ({
  id,
  label: id,
  capabilities: { toolCalling: true, visionInput: false, toolResultImages: false, promptCache: false, streaming: true },
}))

type Default = { credentialId: string; modelId: string }

/** In-memory stand-in for the AI defaults endpoints. */
let saved: Record<string, Default>
let writes: Array<{ scope: string; modelId: string }>
let failingScopes: Set<string>

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function installFetch() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input instanceof Request ? input.url : input), 'http://localhost').pathname
    const method = init?.method ?? 'GET'
    if (path === '/admin/api/ai/credentials') return json({ credentials: [CREDENTIAL] })
    if (path === '/admin/api/ai/defaults') return json({ defaults: saved })
    const scope = /^\/admin\/api\/ai\/defaults\/(\w+)$/.exec(path)?.[1]
    if (scope && method === 'PUT') {
      if (failingScopes.has(scope)) return json({ error: 'Model is not available' }, 400)
      const body = JSON.parse(String(init?.body)) as Default
      saved = { ...saved, [scope]: body }
      writes.push({ scope, modelId: body.modelId })
      return json({ ok: true })
    }
    if (scope && method === 'DELETE') {
      saved = Object.fromEntries(Object.entries(saved).filter(([key]) => key !== scope))
      return json({ ok: true })
    }
    return json({ models: MODELS })
  }) as typeof fetch
}

beforeEach(() => {
  saved = {}
  writes = []
  failingScopes = new Set()
  clearModelListCache()
  installFetch()
})

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
  clearModelListCache()
})

function renderTab() {
  return render(
    <>
      <DefaultsTab onNavigateToProviders={() => {}} />
      <ToastProvider />
    </>,
  )
}

function scopeButton(label: string): HTMLElement {
  return screen.getByRole('button', { name: new RegExp(`^${label}`) })
}

async function pick(scopeLabel: string, modelId: string) {
  fireEvent.click(scopeButton(scopeLabel))
  fireEvent.click(await screen.findByRole('button', { name: `Model for ${scopeLabel}` }))
  fireEvent.click(await screen.findByRole('menuitemradio', { name: modelId }))
}

function saveButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: /^Save \d* ?defaults?$/ }) as HTMLButtonElement
}

describe('DefaultsTab', () => {
  it('saves one scope on its own (control)', async () => {
    renderTab()
    await pick('Site editor', 'opus')
    fireEvent.click(saveButton())

    await waitFor(() => expect(writes).toEqual([{ scope: 'site', modelId: 'opus' }]))
    await waitFor(() => expect(scopeButton('Site editor').textContent).toContain('opus'))
  })

  it('keeps a pending choice when the scope is switched and saves every edited scope at once', async () => {
    renderTab()
    await pick('Site editor', 'opus')
    await pick('Content', 'sonnet')
    await pick('Data', 'haiku')
    await pick('Plugins', 'opus')

    // The first scope's choice survived three scope switches.
    fireEvent.click(scopeButton('Site editor'))
    expect((await screen.findByRole('button', { name: 'Model for Site editor' })).textContent).toContain('opus')

    fireEvent.click(saveButton())

    await waitFor(() => expect(writes).toHaveLength(4))
    expect(saved).toEqual({
      site: { credentialId: 'cred-or', modelId: 'opus' },
      content: { credentialId: 'cred-or', modelId: 'sonnet' },
      data: { credentialId: 'cred-or', modelId: 'haiku' },
      plugin: { credentialId: 'cred-or', modelId: 'opus' },
    })
    await waitFor(() => expect(saveButton().disabled).toBe(true))
  })

  it('reports a scope that failed to save and keeps only that choice pending', async () => {
    failingScopes.add('content')
    renderTab()
    await pick('Site editor', 'opus')
    await pick('Content', 'sonnet')
    fireEvent.click(saveButton())

    const toast = await screen.findByRole('alert')
    expect(toast.textContent).toContain('Content')
    expect(toast.textContent).toContain('Model is not available')
    expect(writes).toEqual([{ scope: 'site', modelId: 'opus' }])

    // Retrying sends only the scope that failed.
    failingScopes.clear()
    await waitFor(() => expect(saveButton().disabled).toBe(false))
    fireEvent.click(saveButton())
    await waitFor(() => expect(writes).toEqual([
      { scope: 'site', modelId: 'opus' },
      { scope: 'content', modelId: 'sonnet' },
    ]))
  })
})
