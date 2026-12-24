/** Keep a design to start other emails from. */
import { useId, useState } from 'react'
import type { MailDesign, MailDesignPurpose } from '@core/mail'
import { saveCmsMailDesign } from '@core/persistence'
import { getErrorMessage } from '@core/utils/errorMessage'
import { Button } from '@ui/components/Button'
import { Dialog } from '@ui/components/Dialog'
import { Input } from '@ui/components/Input'
import { pushToast } from '@ui/components/Toast'
import styles from './MailContentEditor.module.css'

export function SaveDesignDialog({ design, purpose, suggestedName, onClose }: {
  design: MailDesign
  purpose: MailDesignPurpose
  suggestedName: string
  onClose: () => void
}) {
  const id = useId()
  const [name, setName] = useState(suggestedName.slice(0, 120))
  const [busy, setBusy] = useState(false)

  async function handleSave(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      await saveCmsMailDesign({ name: name.trim(), purpose, design })
      pushToast({ kind: 'success', title: `“${name.trim()}” is saved`, body: 'Choose it under Your designs when you design another email.' })
      onClose()
    } catch (err) {
      console.error('[SaveDesignDialog] save failed:', err)
      pushToast({ kind: 'error', title: 'The design was not saved', body: getErrorMessage(err, 'Unknown error') })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open size="sm" title="Save as starting point" onClose={onClose}>
      <form className={styles.nameForm} onSubmit={(event) => void handleSave(event)}>
        <label htmlFor={id}>Name</label>
        <Input id={id} value={name} maxLength={120} autoFocus onChange={(event) => setName(event.currentTarget.value)} />
        <p className={styles.hint}>A copy is kept. Changing this email later does not change it.</p>
        <Button type="submit" variant="primary" size="md" busy={busy} disabled={name.trim() === ''}>Save design</Button>
      </form>
    </Dialog>
  )
}
