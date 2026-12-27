/** Puts members who were never asked on the list, because the admin knows that they agreed. */
import { useState } from 'react'
import { hasCapability } from '@admin/access'
import { useCurrentAdminUser } from '@admin/sessionContext'
import { useConfirmAction } from '@admin/shared/dialogs/ConfirmDeleteDialog'
import { StepUpCancelledMessage, useStepUp } from '@admin/shared/StepUp'
import type { Audience } from '@core/mail'
import { subscribeCmsAudience } from '@core/persistence'
import { getErrorMessage } from '@core/utils/errorMessage'
import { Button } from '@ui/components/Button'
import { pushToast } from '@ui/components/Toast'
import { plural } from './labels'
import styles from './Campaigns.module.css'

export function SubscribeMembersButton({ count, audience, onDone }: {
  /** How many of the audience were never asked. */
  count: number
  audience: Audience
  onDone: () => void
}) {
  const confirmAction = useConfirmAction()
  const allowed = hasCapability(useCurrentAdminUser(), 'members.manage')
  const { runStepUp } = useStepUp()
  const [busy, setBusy] = useState(false)
  if (count === 0) return null
  const members = plural(count, 'member')

  async function subscribe() {
    setBusy(true)
    try {
      const subscribed = await runStepUp(() => subscribeCmsAudience(audience))
      pushToast({ kind: 'success', title: `${plural(subscribed, 'member')} subscribed` })
      onDone()
    } catch (err) {
      if (err instanceof Error && err.message === StepUpCancelledMessage) return
      console.error('[SubscribeMembersButton] subscribe failed:', err)
      pushToast({ kind: 'error', title: 'The members were not subscribed', body: getErrorMessage(err, 'Unknown error') })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.subscribe}>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={!allowed}
        busy={busy}
        onClick={() => confirmAction({
          title: `Subscribe ${members}?`,
          description: 'Do this only if they agreed to receive news from you in some other way, such as at checkout or on your old site. Members who unsubscribed stay unsubscribed. Running automations with news and offers can start for them too, except those that wait for a member to agree.',
          confirmLabel: 'They agreed, subscribe them',
          commit: () => void subscribe(),
        })}
      >
        {`Subscribe the ${members} never asked`}
      </Button>
      <p className={styles.hint}>{allowed ? 'If they agreed in some other way.' : 'Only someone who can manage members can do this.'}</p>
    </div>
  )
}
