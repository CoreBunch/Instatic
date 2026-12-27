/** Beside the settings: whether email is going out, and what comes back about it. */
import { Alert } from '@ui/components/Alert'
import { Button } from '@ui/components/Button'
import { pushToast } from '@ui/components/Toast'
import { Copy2SolidIcon } from 'pixel-art-icons/icons/copy-2-solid'
import type { CampaignOverview, MailOverview } from '@core/mail'
import { plural } from '../campaigns/labels'
import campaign from '../campaigns/Campaigns.module.css'
import styles from '../EmailPage.module.css'

const MODE_COPY: Record<MailOverview['mode'], { title: string; body: string }> = {
  send: {
    title: 'Sending is on',
    body: 'Outgoing email uses the saved connector and sender address.',
  },
  capture: {
    title: 'Development mode: emails are captured, not sent',
    body: 'Until a connector and a sender address are set, this development server writes each email to Activity so you can read it and follow its links.',
  },
  off: {
    title: 'Email is not set up',
    body: 'Until a connector and a sender address are set, the site cannot send confirmations, password resets or sign-in links.',
  },
}

export function SettingsStatus({ overview, campaigns }: { overview: MailOverview; campaigns: CampaignOverview }) {
  const mode = MODE_COPY[overview.mode]
  const { eventsUrl } = campaigns

  async function copyEventsUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url)
      pushToast({ kind: 'success', title: 'Address copied' })
    } catch (err) {
      console.error('[SettingsStatus] copy failed:', err)
      pushToast({ kind: 'error', title: 'Could not copy the address', body: 'Select it and copy it yourself.' })
    }
  }

  return (
    <aside className={styles.deliveryStatus} aria-label="Delivery status">
      <div className={styles.modeTile} data-mode={overview.mode} role="status">
        <span className={styles.modeDot} aria-hidden="true" />
        <div>
          <p className={styles.modeTitle}>{mode.title}</p>
          <p className={styles.modeBody}>{mode.body}</p>
        </div>
      </div>

      {!overview.publicOrigin && (
        <Alert tone="warning" role="status">
          <strong>The site’s public address is not set.</strong> Links in emails are built from the{' '}
          <code>PUBLIC_ORIGIN</code> setting on the server. Set it to the address visitors use (for example{' '}
          <code>https://example.com</code>) so those links point at your site.
        </Alert>
      )}

      {campaigns.connectorKind !== null && (
        <div className={campaign.tile}>
          <h2>Bounces and complaints</h2>
          {eventsUrl ? (
            <>
              <p className={campaign.hint}>Add this address as a webhook at your email service. Members whose email bounces, or who report it as spam, are then not written to again, which protects your reputation as a sender.</p>
              <code className={campaign.eventsUrl}>{eventsUrl}</code>
              <Button type="button" variant="secondary" size="sm" onClick={() => void copyEventsUrl(eventsUrl)}>
                <Copy2SolidIcon size={13} aria-hidden="true" />
                <span>Copy address</span>
              </Button>
            </>
          ) : campaigns.connectorKind === 'smtp' ? (
            <p className={campaign.hint}>SMTP does not report which emails bounced or were marked as spam. For larger lists, use a connector for an email service such as Postmark, Resend or Amazon SES.</p>
          ) : (
            <p className={campaign.hint}>The address your email service reports them to needs the site’s public address.</p>
          )}
          {campaigns.consent.suppressed > 0 && <p className={campaign.hint}>{plural(campaigns.consent.suppressed, 'member')} cannot be written to after a bounce or a complaint.</p>}
        </div>
      )}
    </aside>
  )
}
