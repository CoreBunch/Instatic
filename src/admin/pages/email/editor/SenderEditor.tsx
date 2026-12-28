/** Who an email is from: the sender it has anyway, or one of its own. */
import { useId, useState } from 'react'
import { useDebouncedValue } from '@admin/lib/useDebouncedValue'
import { mailSenderProblem, resolveMailSender, type MailSender } from '@core/mail'
import { Button } from '@ui/components/Button'
import { Input } from '@ui/components/Input'
import { senderLine } from './senderLine'
import styles from './MailContentEditor.module.css'

export function SenderEditor({ own, inherited, onChange }: {
  /** What this email sets itself; empty parts come from `inherited`. */
  own: MailSender
  inherited: MailSender
  onChange: (own: MailSender) => void
}) {
  const id = useId()
  const [opened, setOpened] = useState(false)
  const open = opened || own.fromAddress !== '' || own.fromName !== '' || own.replyTo !== ''
  // Once the author pauses, not at every keystroke.
  const problem = mailSenderProblem(useDebouncedValue(own, 400))
  const field = (key: keyof MailSender, label: string, placeholder: string, email = true) => (
    <div className={styles.field}>
      <label htmlFor={`${id}-${key}`}>{label}</label>
      <Input
        id={`${id}-${key}`}
        type={email ? 'email' : 'text'}
        autoComplete="off"
        maxLength={email ? 320 : 120}
        value={own[key]}
        placeholder={placeholder}
        onChange={(event) => onChange({ ...own, [key]: event.currentTarget.value })}
      />
    </div>
  )
  return (
    <>
      <div className={styles.field}>
        <span>From</span>
        <div className={styles.fieldRow}>
          <p className={styles.sender}>{senderLine(resolveMailSender(inherited, own))}</p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              setOpened(!open)
              if (open) onChange({ fromAddress: '', fromName: '', replyTo: '' })
            }}
          >
            {open ? 'Use the default sender' : 'Change sender'}
          </Button>
        </div>
      </div>
      {open && (
        <>
          {field('fromName', 'Sender name', inherited.fromName || 'My Website', false)}
          {field('fromAddress', 'Sender address', inherited.fromAddress || 'hello@example.com')}
          {field('replyTo', 'Reply-to', inherited.replyTo || 'The sender address')}
          {problem && <div className={styles.field}><span /><p role="alert" className={styles.problem}>{problem}</p></div>}
        </>
      )}
    </>
  )
}
