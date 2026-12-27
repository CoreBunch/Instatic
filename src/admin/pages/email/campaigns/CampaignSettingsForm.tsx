/** How the site writes to members: what every such email carries, and when none goes out. */
import { useId, useState } from 'react'
import { useLeaveGuard } from '@admin/lib/routing'
import { useConfirmAction } from '@admin/shared/dialogs/ConfirmDeleteDialog'
import { StepUpCancelledMessage, useStepUp } from '@admin/shared/StepUp'
import ws from '@admin/shared/SettingsWorkspace/SettingsWorkspace.module.css'
import { Alert } from '@ui/components/Alert'
import { Button } from '@ui/components/Button'
import { Input, Textarea } from '@ui/components/Input'
import { Select } from '@ui/components/Select'
import { Switch } from '@ui/components/Switch'
import { pushToast } from '@ui/components/Toast'
import { Copy2SolidIcon } from 'pixel-art-icons/icons/copy-2-solid'
import { EVERYONE, MAIL_ADDRESS_PATTERN, type CampaignOverview, type CampaignSettings } from '@core/mail'
import { saveCmsCampaignSettings } from '@core/persistence'
import { getErrorMessage } from '@core/utils/errorMessage'
import page from '../EmailPage.module.css'
import { reseedForm } from '../reseedForm'
import { formatHour, plural } from './labels'
import { SubscribeMembersButton } from './SubscribeMembersButton'
import { unaskedIn, useAudienceCount } from './useAudienceCount'
import styles from './Campaigns.module.css'

const ADDRESS_RE = new RegExp(MAIL_ADDRESS_PATTERN)
const HOURS = Array.from({ length: 24 }, (_, hour) => ({ value: String(hour), label: formatHour(hour) }))

function timeZones(current: string): string[] {
  const zones = new Set(['UTC', current, Intl.DateTimeFormat().resolvedOptions().timeZone, ...Intl.supportedValuesOf('timeZone')])
  return [...zones].sort()
}

export function CampaignSettingsForm({ overview, onSaved }: { overview: CampaignOverview; onSaved: () => void }) {
  const { runStepUp } = useStepUp()
  const confirmAction = useConfirmAction()
  const id = useId()
  const [form, setForm] = useState(overview.settings)
  const [seededFrom, setSeededFrom] = useState(overview.settings)
  if (overview.settings !== seededFrom) {
    setSeededFrom(overview.settings)
    setForm(reseedForm(form, seededFrom, overview.settings))
  }
  const [saving, setSaving] = useState(false)
  // Not everyone who was never asked could be written to: a suspended member could not.
  const { count, refresh: recount } = useAudienceCount(EVERYONE, 'marketing')
  const saved = overview.settings
  const dirty = (Object.keys(saved) as Array<keyof CampaignSettings>).some((key) => form[key] !== saved[key])
  useLeaveGuard(dirty, (leave) => confirmAction({ title: 'Leave without saving?', description: 'Your changes to the email settings are lost.', confirmLabel: 'Leave', commit: leave }))
  const invalid = form.fromAddress !== '' && !ADDRESS_RE.test(form.fromAddress)
    ? 'The sender address is not a valid email address.'
    : form.replyTo !== '' && !ADDRESS_RE.test(form.replyTo) ? 'The reply-to address is not a valid email address.' : null
  const quiet = form.quietFrom !== form.quietTo

  function set<K extends keyof CampaignSettings>(key: K, value: CampaignSettings[K]) {
    setForm((current) => ({ ...current, [key]: value }))
  }

  async function handleSave(event: React.FormEvent) {
    event.preventDefault()
    const sent = { ...form, postalAddress: form.postalAddress.trim(), fromAddress: form.fromAddress.trim(), fromName: form.fromName.trim(), replyTo: form.replyTo.trim() }
    setForm(sent)
    setSaving(true)
    try {
      await runStepUp(() => saveCmsCampaignSettings(sent))
      onSaved()
      pushToast({ kind: 'success', title: 'Settings for emails to members saved' })
    } catch (err) {
      if (err instanceof Error && err.message === StepUpCancelledMessage) return
      console.error('[CampaignSettingsForm] save failed:', err)
      pushToast({ kind: 'error', title: 'Could not save the settings', body: getErrorMessage(err, 'Unknown error') })
    } finally {
      setSaving(false)
    }
  }

  async function copyEventsUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url)
      pushToast({ kind: 'success', title: 'Address copied' })
    } catch (err) {
      console.error('[CampaignSettingsForm] copy failed:', err)
      pushToast({ kind: 'error', title: 'Could not copy the address', body: 'Select it and copy it yourself.' })
    }
  }

  return (
    <div className={page.defaultsLayout}>
      <form className={page.defaultsForm} onSubmit={(event) => void handleSave(event)}>
        <h2 className={page.formTitle}>Emails to members</h2>
        <p className={styles.hint}>For broadcasts, and automations with news and offers.</p>

        <div className={ws.providerSetupField}>
          <label htmlFor={`${id}-postal`}>Postal address</label>
          <div>
            <Textarea id={`${id}-postal`} rows={2} maxLength={300} value={form.postalAddress} placeholder="Company, street, city, country" onChange={(event) => set('postalAddress', event.currentTarget.value)} />
            <p>Printed at the bottom of news and offers. The law asks for it in most countries, so none are sent without it.</p>
          </div>
        </div>

        <div className={ws.providerSetupField}>
          <label htmlFor={`${id}-name`}>Sender<span>Optional</span></label>
          <div>
            <div className={styles.pair}>
              <Input id={`${id}-name`} aria-label="Sender name" value={form.fromName} placeholder="Name" onChange={(event) => set('fromName', event.currentTarget.value)} />
              <Input type="email" aria-label="Sender address" autoComplete="off" value={form.fromAddress} placeholder="news@example.com" onChange={(event) => set('fromAddress', event.currentTarget.value)} />
            </div>
            <p>When it should differ from the sender above. A separate address keeps complaints about news away from your password resets.</p>
          </div>
        </div>

        <div className={ws.providerSetupField}>
          <label htmlFor={`${id}-reply`}>Reply-to<span>Optional</span></label>
          <div><Input id={`${id}-reply`} type="email" autoComplete="off" value={form.replyTo} placeholder="hello@example.com" onChange={(event) => set('replyTo', event.currentTarget.value)} /></div>
        </div>

        <div className={ws.providerSetupField}>
          <label htmlFor={`${id}-zone`}>Time zone</label>
          <div><Select id={`${id}-zone`} value={form.timeZone} options={timeZones(form.timeZone).map((zone) => ({ value: zone, label: zone.replaceAll('_', ' ') }))} onChange={(event) => set('timeZone', event.currentTarget.value)} /></div>
        </div>

        <div className={ws.providerSetupField}>
          <label htmlFor={`${id}-quiet`}>Quiet hours</label>
          <div>
            <div className={styles.inline}>
              <Switch id={`${id}-quiet`} checked={quiet} onCheckedChange={(on) => setForm((current) => ({ ...current, quietFrom: on ? 22 : 0, quietTo: on ? 7 : 0 }))} />
              {quiet && (
                <>
                  <Select aria-label="Quiet from" fieldSize="sm" className={styles.hourSelect} value={String(form.quietFrom)} options={HOURS} onChange={(event) => set('quietFrom', Number(event.currentTarget.value))} />
                  <span>to</span>
                  <Select aria-label="Quiet until" fieldSize="sm" className={styles.hourSelect} value={String(form.quietTo)} options={HOURS} onChange={(event) => set('quietTo', Number(event.currentTarget.value))} />
                </>
              )}
            </div>
            <p>Automations and smart broadcasts wait until these hours are over. A broadcast sent right away or at a set time goes out regardless.</p>
          </div>
        </div>

        <div className={ws.providerSetupField}>
          <label htmlFor={`${id}-clicks`}>Count clicks</label>
          <div>
            <Switch className={styles.switch} id={`${id}-clicks`} checked={form.trackClicks} onCheckedChange={(on) => set('trackClicks', on)} />
            <p>Links pass through your own site, which notes who followed them. Opens are not counted: mail apps report them wrongly.</p>
          </div>
        </div>

        <div className={ws.providerSetupField}>
          <label htmlFor={`${id}-unasked`}>Members never asked</label>
          <div>
            <Switch className={styles.switch} id={`${id}-unasked`} checked={form.includeUnasked} onCheckedChange={(on) => set('includeUnasked', on)} />
            <p>
              These members never said whether they want email from you. Switch this on to send news to them too, now and in the future. Only do so if they agreed in some other way.
            </p>
            {!saved.includeUnasked && <SubscribeMembersButton count={count ? unaskedIn(count) : 0} audience={EVERYONE} onDone={() => { recount(); onSaved() }} />}
          </div>
        </div>

        <div className={page.defaultsActions}>
          {invalid && <span role="alert" className={page.warning}>{invalid}</span>}
          <Button type="submit" variant="primary" size="md" disabled={!dirty || invalid !== null} busy={saving}>Save</Button>
        </div>
      </form>

      <aside className={page.deliveryStatus} aria-label="Bounces and complaints">
        <div className={styles.tile}>
          <h2>Bounces and complaints</h2>
          {overview.eventsUrl ? (
            <>
              <p className={styles.hint}>Add this address as a webhook at your email service, for bounces and spam complaints. Those members are then never written to again, which protects your reputation as a sender.</p>
              <code className={styles.eventsUrl}>{overview.eventsUrl}</code>
              <Button type="button" variant="secondary" size="sm" onClick={() => void copyEventsUrl(overview.eventsUrl ?? '')}>
                <Copy2SolidIcon size={13} aria-hidden="true" />
                <span>Copy address</span>
              </Button>
            </>
          ) : (
            <p className={styles.hint}>
              {overview.connectorKind === 'smtp'
                ? 'SMTP does not report which emails bounced or were marked as spam. For larger lists, use a connector for an email service such as Postmark, Resend or Amazon SES.'
                : 'Choose a connector above first.'}
            </p>
          )}
        </div>
        {overview.consent.suppressed > 0 && <Alert tone="info">{plural(overview.consent.suppressed, 'member')} cannot be written to after a bounce or a complaint.</Alert>}
      </aside>
    </div>
  )
}
