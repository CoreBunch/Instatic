import { useId, type ReactNode } from 'react'
import { Button } from '@ui/components/Button'
import { ArrowLeftIcon } from 'pixel-art-icons/icons/arrow-left'
import styles from './WorkspaceSection.module.css'

export function WorkspaceSection({ title, onBack, actions, children }: {
  title: string
  /** One item of the section is open: leads back to the list of them. */
  onBack?: () => void
  actions?: ReactNode
  children: ReactNode
}) {
  const headingId = useId()
  return (
    <section className={styles.section} aria-labelledby={headingId}>
      <header className={styles.sectionHeader}>
        <div className={styles.sectionTitle}>
          {onBack && (
            <Button type="button" variant="secondary" size="md" iconOnly aria-label={`Back to ${title.toLowerCase()}`} tooltip={`All ${title.toLowerCase()}`} onClick={onBack}>
              <ArrowLeftIcon size={16} aria-hidden="true" />
            </Button>
          )}
          <h1 id={headingId}>{title}</h1>
        </div>
        {actions}
      </header>
      {children}
    </section>
  )
}
