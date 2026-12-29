/** What a design can start from, each shown as the email it makes: the owner's own designs, then the ready-made ones. */
import { useState } from 'react'
import { nanoid } from 'nanoid'
import { useAsyncResource } from '@admin/lib/useAsyncResource'
import { useConfirmDelete } from '@admin/shared/dialogs/ConfirmDeleteDialog'
import { mailStarters, type MailDesign, type MailDesignPurpose, type RenderedMailContent } from '@core/mail'
import { deleteCmsMailDesign, listCmsMailDesigns, type CmsSavedMailDesign } from '@core/persistence'
import { getErrorMessage } from '@core/utils/errorMessage'
import { Alert } from '@ui/components/Alert'
import { Button } from '@ui/components/Button'
import { pushToast } from '@ui/components/Toast'
import { TrashSolidIcon } from 'pixel-art-icons/icons/trash-solid'
import { MailFrame } from './MailFrame'
import styles from './MailContentEditor.module.css'

interface StarterPickerProps {
  purpose: MailDesignPurpose
  /** What the email says as text, which a design can start from. */
  body: string
  render: (design: MailDesign) => RenderedMailContent
  onPick: (design: MailDesign) => void
}

export function StarterPicker({ purpose, body, render, onPick }: StarterPickerProps) {
  const [starters] = useState(() => mailStarters(purpose, body, nanoid))
  const saved = useAsyncResource((signal) => listCmsMailDesigns(signal), [], { fallbackError: 'Could not load your designs.' })
  const confirmDelete = useConfirmDelete()
  // An account email and a broadcast end differently, so each has its own.
  const own = (saved.data ?? []).filter((design) => design.purpose === purpose)

  async function handleDelete(design: CmsSavedMailDesign) {
    try {
      await deleteCmsMailDesign(design.id)
      saved.refresh()
    } catch (err) {
      console.error('[StarterPicker] delete failed:', err)
      pushToast({ kind: 'error', title: 'Could not delete the design', body: getErrorMessage(err, 'Unknown error') })
    }
  }

  return (
    <>
      {saved.error && <Alert tone="danger">{saved.error}</Alert>}
      {own.length > 0 && (
        <section className={styles.starterGroup} aria-label="Your designs">
          <h3>Your designs</h3>
          <div className={styles.starters}>
            {own.map((design) => (
              <div key={design.id} className={styles.savedStarter}>
                <Starter name={design.name} html={render(design.design).html} onPick={() => onPick(design.design)} />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  iconOnly
                  aria-label={`Delete ${design.name}`}
                  tooltip="Delete"
                  className={styles.deleteStarter}
                  onClick={() => confirmDelete({
                    title: `Delete “${design.name}”?`,
                    description: 'Emails that started from it stay as they are.',
                    alwaysConfirm: true,
                    commit: () => void handleDelete(design),
                  })}
                >
                  <TrashSolidIcon size={13} aria-hidden="true" />
                </Button>
              </div>
            ))}
          </div>
        </section>
      )}
      <section className={styles.starterGroup} aria-label="Starting points">
        {own.length > 0 && <h3>Starting points</h3>}
        <div className={styles.starters}>
          {starters.map((starter) => (
            <Starter key={starter.id} name={starter.name} description={starter.description} html={render(starter.design).html} onPick={() => onPick(starter.design)} />
          ))}
        </div>
      </section>
    </>
  )
}

function Starter({ name, description, html, onPick }: { name: string; description?: string; html: string; onPick: () => void }) {
  return (
    <Button type="button" variant="ghost" className={styles.starter} onClick={onPick}>
      <span className={styles.starterSheet} aria-hidden="true">
        <MailFrame title={name} html={html} decorative />
      </span>
      <span className={styles.starterText}>
        <strong>{name}</strong>
        {description && <span>{description}</span>}
      </span>
    </Button>
  )
}
