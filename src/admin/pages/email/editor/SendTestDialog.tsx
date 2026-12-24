/** See an email as it will arrive, and send it to yourself first. */
import { useId, useState } from 'react'
import { useCurrentAdminUser } from '@admin/sessionContext'
import { StepUpCancelledMessage, useStepUp } from '@admin/shared/StepUp'
import { MAIL_ADDRESS_PATTERN, type MailActivityStatus, type RenderedMail } from '@core/mail'
import { getErrorMessage } from '@core/utils/errorMessage'
import { Button } from '@ui/components/Button'
import { Dialog } from '@ui/components/Dialog'
import { Input } from '@ui/components/Input'
import { pushToast } from '@ui/components/Toast'
import { SendSolidIcon } from 'pixel-art-icons/icons/send-solid'
import { MailPreview } from './MailPreview'
import styles from './MailContentEditor.module.css'

const ADDRESS_RE = new RegExp(MAIL_ADDRESS_PATTERN)

interface SendTestDialogProps {
  rendered: RenderedMail
  from: string
  send: (to: string) => Promise<MailActivityStatus>
  /** Why no test can be sent right now. */
  blocked?: string | null
  onClose: () => void
}

export function SendTestDialog({ rendered, from, send, blocked = null, onClose }: SendTestDialogProps) {
  const user = useCurrentAdminUser()
  const { runStepUp } = useStepUp()
  const id = useId()
  const [to, setTo] = useState(user?.email ?? '')
  const [busy, setBusy] = useState(false)
  const address = to.trim()

  async function handleSend(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      const status = await runStepUp(() => send(address))
      pushToast(
        status === 'captured'
          ? { kind: 'success', title: 'Test email captured', body: 'Nothing was sent. Read it under Activity.' }
          : { kind: 'success', title: 'Test email sent', body: `Check the inbox of ${address}.` },
      )
      onClose()
    } catch (err) {
      if (err instanceof Error && err.message === StepUpCancelledMessage) return
      console.error('[SendTestDialog] test send failed:', err)
      pushToast({ kind: 'error', title: 'The test email was not sent', body: getErrorMessage(err, 'Unknown error') })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open size="2xl" title="Preview and test" onClose={onClose}>
      <div className={styles.testDialog}>
        <form className={styles.testForm} onSubmit={(event) => void handleSend(event)}>
          <label htmlFor={id}>Send a test to</label>
          <Input id={id} type="email" value={to} onChange={(event) => setTo(event.currentTarget.value)} placeholder="you@example.com" />
          <Button type="submit" variant="primary" size="md" busy={busy} disabled={blocked !== null || !ADDRESS_RE.test(address)} tooltip={blocked ?? undefined}>
            <SendSolidIcon size={14} aria-hidden="true" />
            <span>Send test</span>
          </Button>
        </form>
        <p className={styles.hint}>{blocked ?? 'Sent as shown below, with sample values. Personal links in a test lead nowhere.'}</p>
        <MailPreview rendered={rendered} from={from} />
      </div>
    </Dialog>
  )
}
