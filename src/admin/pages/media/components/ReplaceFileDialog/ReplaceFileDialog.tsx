/**
 * ReplaceFileDialog — confirm + upload UI for swapping an asset's binary.
 *
 * Explains that the public URL stays the same (so every existing reference
 * picks up the new file), then lets the user pick a replacement of the same
 * type via `<FileUpload>`. The URL ends in the file's extension, so the
 * server refuses a different type; the dialog says so before the upload.
 * Submitting calls back into the workspace which runs the multipart POST to
 * /replace.
 */
import { useState, type ChangeEvent } from 'react'
import { Button } from '@ui/components/Button'
import { Dialog } from '@ui/components/Dialog'
import { FileUpload } from '@ui/components/FileUpload'
import { UploadIcon } from 'pixel-art-icons/icons/upload'
import type { CmsMediaAsset } from '@core/persistence/cmsMedia'
import { formatBytes } from '@core/utils/formatBytes'
import styles from './ReplaceFileDialog.module.css'
import { getErrorMessage } from '@core/utils/errorMessage'

interface ReplaceFileDialogProps {
  asset: CmsMediaAsset
  open: boolean
  onClose: () => void
  onReplace: (file: File) => Promise<unknown>
}

// ---------------------------------------------------------------------------
// Module-level helper (extracted so the React Compiler can compile the
// component body — try/finally inside an async function prevents compilation).
// ---------------------------------------------------------------------------

async function confirmReplace(
  picked: File,
  onReplace: (file: File) => Promise<unknown>,
  setPicked: (file: File | null) => void,
  onClose: () => void,
  setError: (msg: string | null) => void,
  setBusy: (v: boolean) => void,
): Promise<void> {
  setBusy(true)
  setError(null)
  try {
    await onReplace(picked)
    setPicked(null)
    onClose()
  } catch (err) {
    setError(getErrorMessage(err, 'Replace failed'))
  } finally {
    setBusy(false)
  }
}

export function ReplaceFileDialog({ asset, open, onClose, onReplace }: ReplaceFileDialogProps) {
  const [picked, setPicked] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function handlePick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null
    event.target.value = ''
    setPicked(file)
    setError(null)
  }

  // Browsers leave `type` empty for formats they don't know (some fonts);
  // the server checks those.
  const wrongType = picked !== null && picked.type !== '' && picked.type !== asset.mimeType

  async function handleConfirm() {
    if (!picked || wrongType) return
    await confirmReplace(picked, onReplace, setPicked, onClose, setError, setBusy)
  }

  function handleClose() {
    if (busy) return
    setPicked(null)
    setError(null)
    onClose()
  }

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title="Replace file"
      eyebrow="Media"
      size="md"
      footer={(
        <>
          <Button variant="ghost" onClick={handleClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => void handleConfirm()}
            disabled={!picked || wrongType || busy}
          >
            {busy ? 'Replacing…' : 'Replace file'}
          </Button>
        </>
      )}
    >
      <p className={styles.body}>
        The new file keeps this asset's public URL, so every page and content entry
        that uses it shows the new file straight away. It must be the same file type
        as the current one. The previous file is removed.
      </p>

      <dl className={styles.current}>
        <dt>Current file</dt>
        <dd>{asset.filename} · {formatBytes(asset.sizeBytes)} · {asset.mimeType}</dd>
      </dl>

      <div className={styles.picker}>
        <FileUpload
          accept={asset.mimeType}
          onChange={handlePick}
          buttonProps={{
            variant: 'secondary',
            size: 'sm',
            'aria-label': 'Choose replacement file',
          }}
        >
          <UploadIcon size={13} />
          <span>{picked ? 'Choose different file' : 'Choose replacement…'}</span>
        </FileUpload>

        {picked && (
          <p className={styles.picked} role="status">
            New file: <strong>{picked.name}</strong> · {formatBytes(picked.size)}
          </p>
        )}
        {wrongType && (
          <p className={styles.error} role="alert">
            This file is {picked?.type}. Choose one of type {asset.mimeType}, or upload
            it as a new asset instead.
          </p>
        )}
      </div>

      {error && (
        <p className={styles.error} role="alert">{error}</p>
      )}
    </Dialog>
  )
}
