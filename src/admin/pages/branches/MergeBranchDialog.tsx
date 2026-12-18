import { useRef } from 'react'
import type { MergeChange } from '@core/branches'
import { Button } from '@ui/components/Button'
import { Dialog } from '@ui/components/Dialog'
import { TagPill } from '@ui/components/TagPill'
import { ArrowRightIcon } from 'pixel-art-icons/icons/arrow-right'
import { GitBranchSolidIcon } from 'pixel-art-icons/icons/git-branch-solid'
import { GitMergeSolidIcon } from 'pixel-art-icons/icons/git-merge-solid'
import { GlobeSolidIcon } from 'pixel-art-icons/icons/globe-solid'
import { TrashSolidIcon } from 'pixel-art-icons/icons/trash-solid'
import { UndoIcon } from 'pixel-art-icons/icons/undo'
import { ACTION_TONE, ACTION_WORD, changeKindLabel } from './reviewFormat'
import styles from './MergeBranchDialog.module.css'

interface MergeBranchDialogProps {
  branchName: string
  changes: readonly MergeChange[]
  deleteAfter: boolean
  onCancel: () => void
  onConfirm: () => void
}

export function MergeBranchDialog({ branchName, changes, deleteAfter, onCancel, onConfirm }: MergeBranchDialogProps) {
  const confirmRef = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const count = changes.length
  const preview = changes.slice(0, 3)
  const remaining = count - preview.length

  return (
    <Dialog
      open
      title={`Merge ${count} change${count === 1 ? '' : 's'}?`}
      onClose={onCancel}
      tone={deleteAfter ? 'danger' : 'neutral'}
      initialFocusRef={deleteAfter ? cancelRef : confirmRef}
      bodyClassName={styles.body}
      footerClassName={styles.footer}
      footer={(
        <>
          <Button ref={cancelRef} variant="secondary" size="sm" type="button" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            ref={confirmRef}
            variant={deleteAfter ? 'destructive' : 'primary'}
            size="sm"
            type="button"
            onClick={onConfirm}
          >
            <GitMergeSolidIcon size={14} aria-hidden="true" />
            {deleteAfter ? 'Merge and delete branch' : 'Merge into main'}
          </Button>
        </>
      )}
    >
      <div className={styles.route} role="group" aria-label={`From ${branchName} into main’s draft`}>
        <span className={styles.source}>
          <GitBranchSolidIcon size={18} aria-hidden="true" />
          <bdi>{branchName}</bdi>
        </span>
        <span className={styles.direction} aria-hidden="true"><ArrowRightIcon size={16} /></span>
        <span className={styles.target}>
          <GitMergeSolidIcon size={18} aria-hidden="true" />
          main <span className={styles.draft}>Draft</span>
        </span>
      </div>
      <ul className={styles.changes}>
        {preview.map(change => (
          <li className={styles.change} key={change.key}>
            <span className={styles.name}>{change.label}</span>
            <span className={styles.kind}>{changeKindLabel(change)}</span>
            <TagPill label={ACTION_WORD[change.action]} tone={ACTION_TONE[change.action]} size="xs" />
          </li>
        ))}
        {remaining > 0 && <li className={styles.more}>And {remaining} more {remaining === 1 ? 'change' : 'changes'}</li>}
      </ul>
      <div className={styles.notes}>
        <p><GlobeSolidIcon size={16} aria-hidden="true" />Publish separately to update your live site.</p>
        {deleteAfter ? (
          <p className={styles.warning}>
            <TrashSolidIcon size={16} aria-hidden="true" />
            This deletes the source branch. You can’t undo this merge.
          </p>
        ) : (
          <p><UndoIcon size={16} aria-hidden="true" />You can undo the merge until main changes again.</p>
        )}
      </div>
    </Dialog>
  )
}
