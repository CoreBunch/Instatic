/** Settings: how the site sends email, who it is from, and what its news and automations keep to. */
import { useId, useState } from 'react'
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
import { MAIL_ADDRESS_PATTERN, type CampaignOverview, type CampaignSettings, type MailDefaults, type MailOverview } from '@core/mail'
import { saveCmsCampaignSettings, saveCmsMailDefaults } from '@core/persistence'
import { getErrorMessage } from '@core/utils/errorMessage'
import { formatHour } from '../campaigns/labels'
import campaign from '../campaigns/Campaigns.module.css'
import { connectorEndpoint } from '../connectorCatalog'
import { reseedForm } from '../reseedForm'
import { SettingsStatus } from './SettingsStatus'
import styles from '../EmailPage.module.css'

const ADDRESS_RE = new RegExp(MAIL_ADDRESS_PATTERN)
const HOURS = Array.from({ length: 24 }, (_, hour) => ({ value: String(hour), label: formatHour(hour) }))

/** What is saved in two places is one form here. */
type Form = MailDefaults & CampaignSettings

function timeZones(current: string): string[] {
  const zones = new Set(['UTC', current, Intl.DateTimeFormat().resolvedOptions().timeZone, ...Intl.supportedValuesOf('timeZone')])
  return [...zones].sort()
}

/** The first thing stopping a save, or null. */
function problem(form: Form): string | null {
  if (form.fromAddress !== '' && !ADDRESS_RE.test(form.fromAddress)) return 'The sender address is not a valid email address.'
  if (form.replyTo !== '' && !ADDRESS_RE.test(form.replyTo)) return 'The reply-to address is not a valid email address.'
  return null
}

const differs = <T extends object>(form: T, saved: T) => (Object.keys(saved) as Array<keyof T>).some((key) => form[key] !== saved[key])

/** The part of the form that `saved` is about. */
function partOf<T extends object>(form: T, saved: T): T {
  const part = { ...saved }
  for (const key of Object.keys(saved) as Array<keyof T>) part[key] = form[key]
  return part
}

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
  const { runStepUp } = useStepUp()
  const confirmAction = useConfirmAction()
  const id = useId()
  const { defaults } = overview
  const { settings } = campaigns
  const [form, setForm] = useState<Form>({ ...defaults, ...settings })
  const [seeded, setSeeded] = useState({ defaults, settings })
  if (defaults !== seeded.defaults || settings !== seeded.settings) {
    setSeeded({ defaults, settings })
    setForm(reseedForm(form, { ...seeded.defaults, ...seeded.settings }, { ...defaults, ...settings }))
  }
  const [saving, setSaving] = useState(false)
  const dirty = differs<Form>(form, { ...defaults, ...settings })
  useLeaveGuard(dirty, (leave) => confirmAction({ title: 'Leave without saving?', description: 'Your changes to the email settings are lost.', confirmLabel: 'Leave', commit: leave }))
  const invalid = problem(form)
  const quiet = form.quietFrom !== form.quietTo

  function set<K extends keyof Form>(key: K, value: Form[K]) {
    setForm((current) => ({ ...current, [key]: value }))
  }

  async function handleSave(event: React.FormEvent) {
    event.preventDefault()
    const sent: Form = {
      ...form,
      fromAddress: form.fromAddress.trim(), fromName: form.fromName.trim(), replyTo: form.replyTo.trim(), postalAddress: form.postalAddress.trim(),
    }
    setForm(sent)
    setSaving(true)
    try {
      await runStepUp(async () => {
        if (differs<MailDefaults>(sent, defaults)) await saveCmsMailDefaults(partOf<MailDefaults>(sent, defaults))
        if (differs<CampaignSettings>(sent, settings)) await saveCmsCampaignSettings(partOf<CampaignSettings>(sent, settings))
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
      <div className={styles.defaultsLayout}>
        <form className={styles.defaultsForm} aria-label="Email settings" onSubmit={(event) => void handleSave(event)}>
          <div className={ws.providerSetupField}>
            <label htmlFor={`${id}-connector`}>Send through</label>
            <div>
              {overview.connectors.length === 0 ? (
                <div className={campaign.inline}>
                  <Button id={`${id}-connector`} type="button" variant="secondary" size="md" onClick={onNavigateToConnectors}>
                    <span>Add a connector</span>
                    <ArrowRightIcon size={13} aria-hidden="true" />
                  </Button>
                </div>
              ) : (
                <Select id={`${id}-connector`} value={form.defaultConnectorId ?? ''} onChange={(event) => set('defaultConnectorId', event.currentTarget.value || null)}>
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

          <div className={ws.providerSetupField}>
            <label htmlFor={`${id}-name`}>Sender name<span>Optional</span></label>
            <div>
              <Input id={`${id}-name`} value={form.fromName} onChange={(event) => set('fromName', event.currentTarget.value)} placeholder="My Website" />
              <p>Shown before the address in the recipient’s inbox.</p>
            </div>
          </div>

          <div className={ws.providerSetupField}>
            <label htmlFor={`${id}-address`}>Sender address</label>
            <div>
              <Input id={`${id}-address`} type="email" value={form.fromAddress} onChange={(event) => set('fromAddress', event.currentTarget.value)} placeholder="hello@example.com" autoComplete="off" />
              <p>The connector’s provider must be allowed to send as it.</p>
            </div>
          </div>

          <div className={ws.providerSetupField}>
            <label htmlFor={`${id}-reply`}>Reply-to<span>Optional</span></label>
            <div>
              <Input id={`${id}-reply`} type="email" value={form.replyTo} onChange={(event) => set('replyTo', event.currentTarget.value)} placeholder="support@example.com" autoComplete="off" />
              <p>Where replies go, when that is not the sender address.</p>
            </div>
          </div>

          <h2 className={styles.formTitle}>Broadcasts and automations</h2>

          <div className={ws.providerSetupField}>
            <label htmlFor={`${id}-postal`}>Postal address</label>
            <div>
              <Textarea id={`${id}-postal`} rows={2} maxLength={300} value={form.postalAddress} placeholder="Company, street, city, country" onChange={(event) => set('postalAddress', event.currentTarget.value)} />
              <p>Printed at the bottom of news and offers, as the law asks in most countries.</p>
            </div>
          </div>

          <div className={ws.providerSetupField}>
            <label htmlFor={`${id}-zone`}>Time zone</label>
            <div><Select id={`${id}-zone`} value={form.timeZone} options={timeZones(form.timeZone).map((zone) => ({ value: zone, label: zone.replaceAll('_', ' ') }))} onChange={(event) => set('timeZone', event.currentTarget.value)} /></div>
          </div>

          <div className={ws.providerSetupField}>
            <label htmlFor={`${id}-quiet`}>Quiet hours</label>
            <div>
              <div className={campaign.inline}>
                <Switch id={`${id}-quiet`} checked={quiet} onCheckedChange={(on) => setForm((current) => ({ ...current, quietFrom: on ? 22 : 0, quietTo: on ? 7 : 0 }))} />
                {quiet && (
                  <>
                    <Select aria-label="Quiet from" fieldSize="sm" className={campaign.hourSelect} value={String(form.quietFrom)} options={HOURS} onChange={(event) => set('quietFrom', Number(event.currentTarget.value))} />
                    <span>to</span>
                    <Select aria-label="Quiet until" fieldSize="sm" className={campaign.hourSelect} value={String(form.quietTo)} options={HOURS} onChange={(event) => set('quietTo', Number(event.currentTarget.value))} />
                  </>
                )}
              </div>
              <p>Automations and smart broadcasts wait until these hours are over.</p>
            </div>
          </div>

          <div className={ws.providerSetupField}>
            <label htmlFor={`${id}-clicks`}>Count clicks</label>
            <div>
              <div className={campaign.inline}><Switch id={`${id}-clicks`} checked={form.trackClicks} onCheckedChange={(on) => set('trackClicks', on)} /></div>
              <p>Links pass through your own site, which notes who followed them.</p>
            </div>
          </div>

          <div className={ws.providerSetupField}>
            <label htmlFor={`${id}-unasked`}>Members never asked</label>
            <div>
              <div className={campaign.inline}><Switch id={`${id}-unasked`} checked={form.includeUnasked} onCheckedChange={(on) => set('includeUnasked', on)} /></div>
              <p>Send news to members who never said whether they want it.</p>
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
