import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StaticDeployForm } from '@admin/pages/staticDeploy/StaticDeployPage'
import { StepUpProvider } from '@admin/shared/StepUp'
import { ConfirmDeleteProvider } from '@admin/shared/dialogs/ConfirmDeleteDialog'
import type { StaticDeployConfig } from '@core/staticDeploy'

const config: StaticDeployConfig = {
  revision: 'original', previewUrl: null,
  settings: {
    publicOrigin: 'https://example.com', automatic: false, pollSeconds: 3, settleSeconds: 6,
    provideRobots: true, robotsRules: 'User-agent: *', provideSitemap: true, provideFavicon: true,
    remoteEnabled: true, deleteManaged: true, protocol: 'ftps', host: 'ftp.example.com',
    port: 0, remoteRoot: '/html', username: 'operator', password: '***', passive: true,
    allowInsecureFtp: false, knownHosts: '', sshKey: '',
  },
}

const fetchBefore = globalThis.fetch
afterEach(() => {
  cleanup()
  globalThis.fetch = fetchBefore
})

async function setup(initial = config, requireStepUp = false) {
  const calls: Array<{ path: string; method: string; body: unknown }> = []
  const status = { state: 'idle', time: 0, message: 'No exports yet', warnings: [], files: 0, optional: {} }
  globalThis.fetch = async (input, init) => {
    const path = String(input)
    if (!path.includes('/static-deploy/')) return fetchBefore(input, init)
    const method = init?.method ?? 'GET'
    if (method !== 'GET') calls.push({ path, method, body: JSON.parse(String(init?.body)) })
    if (path.endsWith('/settings')) return Response.json({ ...config, revision: 'updated' })
    if (path.endsWith('/test')) return requireStepUp
      ? Response.json({ error: 'step_up_required' }, { status: 403 })
      : Response.json({ ok: true })
    return Response.json(status)
  }
  render(<StepUpProvider><ConfirmDeleteProvider><StaticDeployForm initial={initial} /></ConfirmDeleteProvider></StepUpProvider>)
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
    fireEvent.click(screen.getByRole('button', { name: 'Clear password on save' }))
    fireEvent.click(save)
    await waitFor(() => expect(calls[2]).toMatchObject({
      body: { settings: { password: '' }, revision: 'updated' },
    }))
  })

  it('can cancel a step-up challenge when testing the unsaved draft', async () => {
    const calls = await setup(config, true)
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }))
    const dialog = await screen.findByTestId('step-up-dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByTestId('step-up-dialog')).toBeNull())
    expect(calls.map(call => call.path)).toEqual(['/admin/api/cms/static-deploy/test'])
  })

  it('preserves passwords beginning with the reserved mask and hides private keys on blur', async () => {
    const calls = await setup({ ...config, settings: { ...config.settings, protocol: 'sftp' } })
    const password = screen.getByLabelText<HTMLInputElement>('Password or key passphrase')
    const key = screen.getByLabelText<HTMLTextAreaElement>('SSH private key')
    const test = screen.getByRole<HTMLButtonElement>('button', { name: 'Test connection' })
    fireEvent.change(password, { target: { value: '***' } })
    expect(test.disabled).toBe(true)
    expect(password.value).toBe('***')
    fireEvent.change(password, { target: { value: '***passphrase' } })
    fireEvent.change(key, { target: { value: 'test key' } })
    fireEvent.blur(key)
    expect(key.value).toBe('')
    expect(screen.getByText('New key entered. Paste again to replace.')).toBeDefined()
    fireEvent.click(test)
    await waitFor(() => expect(calls[0]).toMatchObject({
      body: { settings: { password: '***passphrase', sshKey: 'test key' } },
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
