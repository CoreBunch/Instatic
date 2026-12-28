/** What still stands between the site and sending campaigns, each with the way to put it right. */
import { useNavigate } from '@admin/lib/routing'
import { Alert } from '@ui/components/Alert'
import { Button } from '@ui/components/Button'
import { CAMPAIGN_BLOCKER_SENTENCES, type CampaignBlocker } from '@core/mail'
import styles from './Campaigns.module.css'

export type SetupSection = 'connectors' | 'settings'

export function Blockers({ blockers, onOpen }: { blockers: readonly CampaignBlocker[]; onOpen: (section: SetupSection) => void }) {
  const navigate = useNavigate()
  if (blockers.length === 0) return null
  const fix: Record<CampaignBlocker, { label: string; run: () => void } | null> = {
    sender: { label: 'Set up sending', run: () => onOpen('connectors') },
    public_address: null,
    postal_address: { label: 'Add the address', run: () => onOpen('settings') },
    preferences_page: { label: 'Choose a page', run: () => navigate('/admin/users?member-settings') },
  }
  return (
    <Alert tone="warning" role="status">
      <strong>{blockers.some((blocker) => blocker === 'sender' || blocker === 'public_address') ? 'Before anything can be sent to members' : 'Before news and offers can be sent'}</strong>
      <ul className={styles.blockers}>
        {blockers.map((blocker) => {
          const action = fix[blocker]
          return (
            <li key={blocker}>
              <span>{CAMPAIGN_BLOCKER_SENTENCES[blocker]}</span>
              {action && <Button variant="secondary" size="xs" onClick={action.run}>{action.label}</Button>}
            </li>
          )
        })}
      </ul>
    </Alert>
  )
}
