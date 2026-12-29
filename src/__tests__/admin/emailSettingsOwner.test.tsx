import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'
import { AdminSessionProvider } from '@admin/session'
import { SettingsTab } from '@admin/pages/email/tabs/SettingsTab'
import { ConfirmDeleteProvider } from '@admin/shared/dialogs/ConfirmDeleteDialog'
import { StepUpProvider } from '@admin/shared/StepUp'
import { DEFAULT_CAMPAIGN_SETTINGS, type CampaignOverview, type MailOverview } from '@core/mail'
import type { CmsCurrentUser } from '@core/persistence'

const NOBODY = { fromAddress: '', fromName: '', replyTo: '' }
const OVERVIEW: MailOverview = {
  mode: 'send', publicOrigin: 'https://example.com', privateHostsAllowed: false,
  connectors: [{ id: 'c1', kind: 'resend', label: 'Resend', config: {}, hasSecret: true, secretNeedsReentry: false, deliveryPaused: false, emailsPerSecond: 5, lastUsedAt: null, lastError: null, createdAt: '2026-01-01T00:00:00.000Z' }],
  defaults: { ...NOBODY, defaultConnectorId: 'c1', fromAddress: 'site@example.com' },
}
const CAMPAIGNS: CampaignOverview = {
  settings: DEFAULT_CAMPAIGN_SETTINGS, blockers: [], sender: NOBODY, reach: 0,
  consent: { subscribed: 0, unsubscribed: 0, unasked: 0, suppressed: 0 },
  profileFields: [], tags: [], eventsUrl: null, connectorKind: 'resend', preferencesPath: null, origin: null, siteName: 'Site',
}

function user(slug: string): CmsCurrentUser {
  return {
    id: slug, email: `${slug}@example.com`, displayName: slug, status: 'active',
    role: { id: slug, slug, name: slug, description: '', isSystem: true, capabilities: ['mail.manage'] },
    capabilities: ['mail.manage'],
    lastLoginAt: null, failedLoginCount: 0, lockedUntil: null, passwordUpdatedAt: null,
    mfaEnabled: false, mfaEnabledAt: null, mfaRecoveryCodesRemaining: 0, stepUpAuthMode: 'required', stepUpWindowMinutes: 15,
    avatarMediaId: null, avatarUrl: null, gravatarHash: '', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

/** The sender addresses in order (the site's, then the one of broadcasts), after the connector. */
function locked(slug: string): boolean[] {
  render(
    <AdminSessionProvider user={user(slug)}>
      <StepUpProvider>
        <ConfirmDeleteProvider>
          <SettingsTab overview={OVERVIEW} campaigns={CAMPAIGNS} error={null} onChanged={() => {}} onNavigateToConnectors={() => {}} />
        </ConfirmDeleteProvider>
      </StepUpProvider>
    </AdminSessionProvider>,
  )
  const [site, broadcasts] = screen.getAllByLabelText('Sender address')
  return [screen.getByLabelText('Send through'), site, broadcasts].map((field) => (field as HTMLInputElement).disabled)
}

describe('email settings', () => {
  afterEach(cleanup)

  it('leave everything to the owner', () => {
    expect(locked('owner')).toEqual([false, false, false])
    expect(screen.queryByText(/Only the owner can change/)).toBeNull()
  })

  it('leave an admin the sender of broadcasts, and say why the rest is locked', () => {
    expect(locked('admin')).toEqual([true, true, false])
    expect(screen.queryByText(/Only the owner can change the connector/)).not.toBeNull()
  })
})
