/** Puts members who were never asked on the list. */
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
          description: 'They will receive your news and offers from now on. No confirmation email is sent. Running automations start for them like for any subscriber.',
          confirmLabel: 'Subscribe',
          commit: () => void subscribe(),
        })}
      >
        {`Subscribe the ${members} never asked`}
      </Button>
      {!allowed && <p className={styles.hint}>Only someone who can manage members can do this.</p>}
    </div>
  )
}
