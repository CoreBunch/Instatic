/** Settings: how the site sends email, who it is from, and what its news and automations keep to. */
import { useId, useState, type ReactNode } from 'react'
import { canChangeMailDelivery } from '@admin/access'
import { useCurrentAdminUser } from '@admin/sessionContext'
import { useLeaveGuard } from '@admin/lib/routing'
import { useConfirmAction } from '@admin/shared/dialogs/ConfirmDeleteDialog'
import { StepUpCancelledMessage, useStepUp } from '@admin/shared/StepUp'
import { WorkspaceSection } from '@admin/shared/SettingsWorkspace/WorkspaceSection'
import ws from '@admin/shared/SettingsWorkspace/SettingsWorkspace.module.css'
import { Alert } from '@ui/components/Alert'
import { Button } from '@ui/components/Button'
import { Input, Textarea } from '@ui/components/Input'
import { Select } from '@ui/components/Select'
import { Switch } from '@ui/components/Switch'
import { pushToast } from '@ui/components/Toast'
import { ArrowRightIcon } from 'pixel-art-icons/icons/arrow-right'
import { mailSenderProblem, type CampaignOverview, type CampaignSettings, type MailDefaults, type MailOverview, type MailSender } from '@core/mail'
import { saveCmsCampaignSettings, saveCmsMailDefaults } from '@core/persistence'
import { getErrorMessage } from '@core/utils/errorMessage'
import { formatHour } from '../campaigns/labels'
import campaign from '../campaigns/Campaigns.module.css'
import { connectorEndpoint } from '../connectorCatalog'
import { reseedForm } from '../reseedForm'
import { SettingsStatus } from './SettingsStatus'
import styles from '../EmailPage.module.css'

const HOURS = Array.from({ length: 24 }, (_, hour) => ({ value: String(hour), label: formatHour(hour) }))

/** What is saved in two places is one form here. */
interface Form {
  defaults: MailDefaults
  settings: CampaignSettings
}

function timeZones(current: string): string[] {
  const zones = new Set(['UTC', current, Intl.DateTimeFormat().resolvedOptions().timeZone, ...Intl.supportedValuesOf('timeZone')])
  return [...zones].sort()
}

const same = (one: object, other: object) => JSON.stringify(one) === JSON.stringify(other)

const trimSender = <T extends MailSender>(sender: T): T => ({
  ...sender,
  fromAddress: sender.fromAddress.trim(),
  fromName: sender.fromName.trim(),
  replyTo: sender.replyTo.trim(),
})

export function SettingsTab({ overview, campaigns, error, onChanged, onNavigateToConnectors }: {
  overview: MailOverview | null
  campaigns: CampaignOverview | null
  error: string | null
  onChanged: () => void
  onNavigateToConnectors: () => void
}) {
  if (overview && campaigns) {
    return <SettingsForm overview={overview} campaigns={campaigns} onChanged={onChanged} onNavigateToConnectors={onNavigateToConnectors} />
  }
  return (
    <WorkspaceSection title="Settings">
      {error ? <Alert tone="danger">{error}</Alert> : <div className={ws.emptyState}>Loading…</div>}
    </WorkspaceSection>
  )
}

function SettingsForm({ overview, campaigns, onChanged, onNavigateToConnectors }: {
  overview: MailOverview
  campaigns: CampaignOverview
  onChanged: () => void
  onNavigateToConnectors: () => void
}) {
  // The connector and the site's own sender carry reset links: the owner's alone.
  const locked = !canChangeMailDelivery(useCurrentAdminUser())
  const { runStepUp } = useStepUp()
  const confirmAction = useConfirmAction()
  const id = useId()
  const { defaults } = overview
  const { settings } = campaigns
  const [form, setForm] = useState<Form>({ defaults, settings })
  const [seeded, setSeeded] = useState<Form>({ defaults, settings })
  if (defaults !== seeded.defaults || settings !== seeded.settings) {
    setSeeded({ defaults, settings })
    setForm({
      defaults: reseedForm(form.defaults, seeded.defaults, defaults),
      settings: {
        ...reseedForm(form.settings, seeded.settings, settings),
        sender: reseedForm(form.settings.sender, seeded.settings.sender, settings.sender),
      },
    })
  }
  const [saving, setSaving] = useState(false)
  const dirty = !same(form, { defaults, settings })
  useLeaveGuard(dirty, (leave) => confirmAction({ title: 'Leave without saving?', description: 'Your changes to the email settings are lost.', confirmLabel: 'Leave', commit: leave }))
  const invalid = mailSenderProblem(form.defaults) ?? mailSenderProblem(form.settings.sender)
  const quiet = form.settings.quietFrom !== form.settings.quietTo

  const setDefaults = (patch: Partial<MailDefaults>) => setForm((current) => ({ ...current, defaults: { ...current.defaults, ...patch } }))
  const set = (patch: Partial<CampaignSettings>) => setForm((current) => ({ ...current, settings: { ...current.settings, ...patch } }))

  async function handleSave(event: React.FormEvent) {
    event.preventDefault()
    const sent: Form = {
      defaults: trimSender(form.defaults),
      settings: { ...form.settings, sender: trimSender(form.settings.sender), postalAddress: form.settings.postalAddress.trim() },
    }
    setForm(sent)
    setSaving(true)
    try {
      await runStepUp(async () => {
        if (!same(sent.defaults, defaults)) await saveCmsMailDefaults(sent.defaults)
        if (!same(sent.settings, settings)) await saveCmsCampaignSettings(sent.settings)
      })
      pushToast({ kind: 'success', title: 'Email settings saved' })
    } catch (err) {
      if (err instanceof Error && err.message === StepUpCancelledMessage) return
      console.error('[SettingsTab] save failed:', err)
      pushToast({ kind: 'error', title: 'Could not save the settings', body: getErrorMessage(err, 'Unknown error') })
    } finally {
      setSaving(false)
      // Also after a failure: one of the two may have been saved.
      onChanged()
    }
  }

  return (
    <WorkspaceSection title="Settings">
      {locked && (
        <Alert tone="info" role="status">
          Only the owner can change the connector and the sender of transactional emails, because password reset links are sent with them.
        </Alert>
      )}
      <div className={styles.defaultsLayout}>
        <form className={styles.defaultsForm} aria-label="Email settings" onSubmit={(event) => void handleSave(event)}>
          <div className={ws.providerSetupField}>
            <label htmlFor={`${id}-connector`}>Send through</label>
            <div>
              {overview.connectors.length === 0 ? (
                <div className={campaign.inline}>
                  <Button id={`${id}-connector`} type="button" variant="secondary" size="md" disabled={locked} onClick={onNavigateToConnectors}>
                    <span>Add a connector</span>
                    <ArrowRightIcon size={13} aria-hidden="true" />
                  </Button>
                </div>
              ) : (
                <Select id={`${id}-connector`} disabled={locked} value={form.defaults.defaultConnectorId ?? ''} onChange={(event) => setDefaults({ defaultConnectorId: event.currentTarget.value || null })}>
                  <option value="">No connector (email is not sent)</option>
                  {overview.connectors.map((connector) => (
                    <option key={connector.id} value={connector.id}>
                      {connector.label} ({connectorEndpoint(connector)})
                    </option>
                  ))}
                </Select>
              )}
              <p>Every email the site sends goes through this connector.</p>
            </div>
          </div>

          <SenderFields title="Transactional emails" sender={form.defaults} disabled={locked} onChange={setDefaults}>
            <p>Sign-in links, password resets and the other emails under Templates.</p>
          </SenderFields>

          <SenderFields
            title="Broadcasts and automations"
            sender={form.settings.sender}
            inherited={form.defaults}
            onChange={(patch) => set({ sender: { ...form.settings.sender, ...patch } })}
          >
            <p>What you leave empty here is taken from the sender above.</p>
          </SenderFields>

          <div className={ws.providerSetupField}>
            <label htmlFor={`${id}-postal`}>Postal address</label>
            <div>
              <Textarea id={`${id}-postal`} rows={2} maxLength={300} value={form.settings.postalAddress} placeholder="Company, street, city, country" onChange={(event) => set({ postalAddress: event.currentTarget.value })} />
              <p>Printed at the bottom of news and offers, as the law asks in most countries.</p>
            </div>
          </div>

          <div className={ws.providerSetupField}>
            <label htmlFor={`${id}-zone`}>Time zone</label>
            <div><Select id={`${id}-zone`} value={form.settings.timeZone} options={timeZones(form.settings.timeZone).map((zone) => ({ value: zone, label: zone.replaceAll('_', ' ') }))} onChange={(event) => set({ timeZone: event.currentTarget.value })} /></div>
          </div>

          <div className={ws.providerSetupField}>
            <label htmlFor={`${id}-quiet`}>Quiet hours</label>
            <div>
              <div className={campaign.inline}>
                <Switch id={`${id}-quiet`} checked={quiet} onCheckedChange={(on) => set({ quietFrom: on ? 22 : 0, quietTo: on ? 7 : 0 })} />
                {quiet && (
                  <>
                    <Select aria-label="Quiet from" fieldSize="sm" className={campaign.hourSelect} value={String(form.settings.quietFrom)} options={HOURS} onChange={(event) => set({ quietFrom: Number(event.currentTarget.value) })} />
                    <span>to</span>
                    <Select aria-label="Quiet until" fieldSize="sm" className={campaign.hourSelect} value={String(form.settings.quietTo)} options={HOURS} onChange={(event) => set({ quietTo: Number(event.currentTarget.value) })} />
                  </>
                )}
              </div>
              <p>Automations and smart broadcasts wait until these hours are over.</p>
            </div>
          </div>

          <div className={ws.providerSetupField}>
            <label htmlFor={`${id}-clicks`}>Count clicks</label>
            <div>
              <div className={campaign.inline}><Switch id={`${id}-clicks`} checked={form.settings.trackClicks} onCheckedChange={(on) => set({ trackClicks: on })} /></div>
              <p>Links pass through your own site, which notes who followed them.</p>
            </div>
          </div>

          <div className={styles.defaultsActions}>
            {invalid && <span role="alert" className={styles.warning}>{invalid}</span>}
            <Button type="submit" variant="primary" size="md" disabled={!dirty || invalid !== null} busy={saving}>Save</Button>
          </div>
        </form>
        <SettingsStatus overview={overview} campaigns={campaigns} />
      </div>
    </WorkspaceSection>
  )
}

/** A heading and the sender of the emails under it. `inherited` fills in for what is empty. */
function SenderFields({ title, sender, inherited, disabled, onChange, children }: {
  title: string
  sender: MailSender
  inherited?: MailSender
  disabled?: boolean
  onChange: (patch: Partial<MailSender>) => void
  children: ReactNode
}) {
  const id = useId()
  return (
    <div role="group" aria-labelledby={`${id}-title`} className={styles.formGroup}>
      <div className={styles.formHeading}>
        <h2 id={`${id}-title`}>{title}</h2>
        {children}
      </div>
      <div className={ws.providerSetupField}>
        <label htmlFor={`${id}-name`}>Sender name</label>
        <div><Input id={`${id}-name`} disabled={disabled} value={sender.fromName} maxLength={120} onChange={(event) => onChange({ fromName: event.currentTarget.value })} placeholder={inherited?.fromName || 'My Website'} /></div>
      </div>
      <div className={ws.providerSetupField}>
        <label htmlFor={`${id}-address`}>Sender address</label>
        <div>
          <Input id={`${id}-address`} disabled={disabled} type="email" value={sender.fromAddress} onChange={(event) => onChange({ fromAddress: event.currentTarget.value })} placeholder={inherited?.fromAddress || 'hello@example.com'} autoComplete="off" />
          {!inherited && <p>The connector’s provider must be allowed to send as it.</p>}
        </div>
      </div>
      <div className={ws.providerSetupField}>
        <label htmlFor={`${id}-reply`}>Reply-to</label>
        <div>
          <Input id={`${id}-reply`} disabled={disabled} type="email" value={sender.replyTo} onChange={(event) => onChange({ replyTo: event.currentTarget.value })} placeholder={inherited?.replyTo || 'The sender address'} autoComplete="off" />
        </div>
      </div>
    </div>
  )
}
