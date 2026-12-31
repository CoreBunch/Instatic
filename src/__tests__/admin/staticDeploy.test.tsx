import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StaticDeployForm } from '@admin/pages/staticDeploy/StaticDeployPage'
import { StepUpProvider } from '@admin/shared/StepUp'
import { ConfirmDeleteProvider } from '@admin/shared/dialogs/ConfirmDeleteDialog'
import type { StaticDeployConfig } from '@core/staticDeploy'

const config: StaticDeployConfig = {
  revision: 'original', previewUrl: null,
  settings: {
    public_origin: 'https://example.com', automatic: false, poll_seconds: 3, settle_seconds: 6,
    provide_robots: true, robots_rules: 'User-agent: *', provide_sitemap: true, provide_favicon: true,
    remote_enabled: true, delete_managed: true, protocol: 'ftps', host: 'ftp.example.com',
    port: 0, remote_root: '/html', username: 'operator', password: '***', passive: true,
    allow_insecure_ftp: false, known_hosts: '', ssh_key: '',
  },
}

const fetchBefore = globalThis.fetch
afterEach(() => {
  cleanup()
  globalThis.fetch = fetchBefore
})

async function setup() {
  const calls: Array<{ path: string; method: string; body: unknown }> = []
  const status = { state: 'idle', time: 0, message: 'No exports yet', warnings: [], files: 0, optional: {} }
  globalThis.fetch = async (input, init) => {
    const path = String(input)
    if (!path.includes('/static-deploy/')) return fetchBefore(input, init)
    const method = init?.method ?? 'GET'
    if (method !== 'GET') calls.push({ path, method, body: JSON.parse(String(init?.body)) })
    if (path.endsWith('/settings')) return Response.json({ ...config, revision: 'updated' })
    if (path.endsWith('/test')) return Response.json({ ok: true })
    return Response.json(status)
  }
  render(<StepUpProvider><ConfirmDeleteProvider><StaticDeployForm initial={config} /></ConfirmDeleteProvider></StepUpProvider>)
  await screen.findByText('No exports yet')
  return calls
}

describe('Static Deploy', () => {
  it('tests the draft without persisting it and clears secret inputs after saving', async () => {
    const calls = await setup()
    const field = screen.getByLabelText<HTMLInputElement>('Password')
    expect(field.value).toBe('')
    fireEvent.change(field, { target: { value: 'replacement' } })
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }))
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save settings' })
    await waitFor(() => expect(save.disabled).toBe(false))
    expect(calls).toEqual([{
      method: 'POST', path: '/admin/api/cms/static-deploy/test',
      body: { settings: { ...config.settings, password: 'replacement' }, revision: 'original' },
    }])
    fireEvent.click(save)
    await waitFor(() => expect(field.value).toBe(''))
    expect(calls[1]).toMatchObject({ method: 'PUT', body: { confirmUpload: false } })
    fireEvent.click(screen.getByRole('button', { name: 'Clear on save' }))
    fireEvent.click(save)
    await waitFor(() => expect(calls[2]).toMatchObject({
      body: { settings: { password: '' }, revision: 'updated' },
    }))
  })

  it('requires confirmation before saving automatic uploads, even for masked credentials', async () => {
    const calls = await setup()
    fireEvent.click(screen.getByRole('switch', { name: 'Automatic export' }))
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Deploy now' }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(calls).toHaveLength(0)
    const dialog = within(screen.getByRole('alertdialog'))
    expect(dialog.getByText(/Previously managed files/)).toBeDefined()
    fireEvent.click(dialog.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(calls).toEqual([{
      method: 'PUT', path: '/admin/api/cms/static-deploy/settings',
      body: { settings: { ...config.settings, automatic: true }, revision: 'original', confirmUpload: true },
    }]))
  })

  it('keeps export local and confirms a forced upload independently', async () => {
    const calls = await setup()
    const deploy = screen.getByRole<HTMLButtonElement>('button', { name: 'Deploy now' })
    fireEvent.click(screen.getByRole('button', { name: 'Export now' }))
    await waitFor(() => expect(deploy.disabled).toBe(false))
    expect(calls[0]).toEqual({
      method: 'POST', path: '/admin/api/cms/static-deploy/run',
      body: { revision: 'original', upload: false, force: false, confirmUpload: false },
    })
    fireEvent.click(screen.getByRole('switch', { name: 'Upload unchanged files too' }))
    fireEvent.click(deploy)
    expect(calls).toHaveLength(1)
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Deploy now' }))
    await waitFor(() => expect(calls[1]).toMatchObject({
      body: { revision: 'original', upload: true, force: true, confirmUpload: true },
    }))
  })
})
