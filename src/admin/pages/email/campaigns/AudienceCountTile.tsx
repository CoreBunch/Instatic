/** How many members an email goes to, and why the others are left out. */
import type { ReactNode } from 'react'
import { Button } from '@ui/components/Button'
import { StackedBar } from '@ui/components/charts'
import { EXCLUSION_LABELS, type AudienceCount } from '@core/mail'
import { plural } from './labels'
import styles from './Campaigns.module.css'

export function AudienceCountTile({ count, counting, error, retry, action }: {
  count: AudienceCount | null
  counting: boolean
  error: string | null
  /** Count again, when it was the counting that failed. */
  retry?: () => void
  /** What can be done about those left out. */
  action?: ReactNode
}) {
  const left = count ? count.matched - count.eligible : 0
  return (
    <section className={styles.countTile} aria-live="polite" aria-busy={counting} data-stale={counting || undefined}>
      {error ? (
        <>
          <p className={styles.hint}>{error}</p>
          {retry && <Button type="button" variant="secondary" size="sm" onClick={retry}>Try again</Button>}
        </>
      ) : !count ? (
        <p className={styles.hint}>Counting…</p>
      ) : (
        <>
          <p className={styles.bigNumber}>
            <strong>{count.eligible.toLocaleString()}</strong>
            <span>{left > 0 ? `of ${count.matched.toLocaleString()} who match will get it` : count.eligible === 1 ? 'member will get it' : 'members will get it'}</span>
          </p>
          {left > 0 && (
            <>
              <StackedBar
                total={count.matched}
                segments={[{ label: 'Will get it', value: count.eligible, color: 'var(--accent-1)' }]}
                formatValue={(value, total) => `${value.toLocaleString()} of ${total.toLocaleString()}`}
              />
              <dl className={styles.exclusions}>
                <dt>Left out</dt>
                {count.excluded.filter((entry) => entry.count > 0).map((entry) => (
                  <dd key={entry.reason}>
                    <span>{EXCLUSION_LABELS[entry.reason]}</span>
                    <b>{entry.count.toLocaleString()}</b>
                  </dd>
                ))}
              </dl>
              {action}
            </>
          )}
          {left === 0 && count.matched > 0 && <p className={styles.hint}>Nobody is left out: {plural(count.matched, 'member')} matched.</p>}
          {count.matched === 0 && <p className={styles.hint}>No member meets these conditions right now.</p>}
        </>
      )}
    </section>
  )
}
