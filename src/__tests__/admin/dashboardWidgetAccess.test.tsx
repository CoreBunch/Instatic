/**
 * Two rules that keep a dashboard tile from loading forever:
 *   - a tile whose data the viewer cannot read is not offered at all, and
 *   - a tile whose read fails says so and offers Retry.
 */
import { afterEach, expect, test } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { CmsCurrentUser } from '@core/persistence'
import { canSeeDashboardWidget } from '@admin/pages/dashboard/widgets'
import { PluginsWidget } from '@admin/pages/dashboard/widgets/PluginsWidget'

const originalFetch = globalThis.fetch

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})

function userWith(capabilities: string[]): CmsCurrentUser {
  return { capabilities } as unknown as CmsCurrentUser
}

test('a viewer without the capability is not shown the widget', () => {
  const client = userWith(['dashboard.read', 'media.read', 'site.read'])
  expect(canSeeDashboardWidget(client, 'media')).toBe(true)
  expect(canSeeDashboardWidget(client, 'pages')).toBe(true)
  expect(canSeeDashboardWidget(client, 'activity')).toBe(false)
  expect(canSeeDashboardWidget(client, 'plugins')).toBe(false)
  expect(canSeeDashboardWidget(client, 'storage')).toBe(false)
})

test('a widget from a plugin has no core capability gate', () => {
  expect(canSeeDashboardWidget(userWith(['dashboard.read']), 'acme.analytics.visitors')).toBe(true)
})

test('a failed read leaves the loading state and recovers on Retry', async () => {
  globalThis.fetch = async () => Response.json({ error: 'Forbidden' }, { status: 403 })
  const { container } = render(<PluginsWidget span={4} editing={false} />)

  expect((await screen.findByRole('status')).textContent).toBe('Couldn’t load plugins.')
  expect(container.querySelector('[data-widget="plugins"]')?.getAttribute('aria-busy')).not.toBe('true')

  globalThis.fetch = async () => Response.json({ total: 0, active: 0, disabled: 0, errored: 0, rows: [] })
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText('No plugins installed yet.')).toBeTruthy()
})
