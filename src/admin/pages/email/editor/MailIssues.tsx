import type { MailDesignIssue } from '@core/mail'
import { WarningDiamondSolidIcon } from 'pixel-art-icons/icons/warning-diamond-solid'
import styles from './MailContentEditor.module.css'

/** What is wrong with an email: what stops it from being sent, and what is only worth a look. */
export function MailIssues({ issues }: { issues: readonly MailDesignIssue[] }) {
  if (issues.length === 0) return null
  // The same hint about ten pictures is one line, not ten.
  const messages = [...new Map(issues.map((issue) => [issue.message, issue])).values()]
  return (
    <div role="status">
    <ul className={styles.issues} aria-label="What to look at">
      {messages.map(({ level, message }) => (
        <li key={message} data-level={level}>
          <WarningDiamondSolidIcon size={14} aria-hidden="true" />
          <span>{message}</span>
        </li>
      ))}
    </ul>
    </div>
  )
}
