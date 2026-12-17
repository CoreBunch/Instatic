import { formUploadStorageLevel, type FormUploadStorage } from '@core/data/attachments'
import { formatBytes } from '@core/utils/formatBytes'
import { Alert } from '@ui/components/Alert'

const REMEDY = 'Delete submissions you no longer need, or raise INSTATIC_FORM_UPLOAD_STORAGE_MB on the server.'

/**
 * Tells staff that the store for form uploads is running out, or has run
 * out and visitors' files are being refused. Renders nothing while there is
 * room, and while uploads are switched off on purpose.
 */
export function FormUploadStorageNotice({ storage }: { storage: FormUploadStorage }) {
  const level = formUploadStorageLevel(storage)
  if (level === 'ok') return null
  const used = `${formatBytes(storage.usedBytes)} of ${formatBytes(storage.limitBytes)} used`
  if (level === 'full') {
    return (
      <Alert tone="danger" title="Form upload storage is full">
        Visitors&apos; file uploads are being refused ({used}). {REMEDY}
      </Alert>
    )
  }
  const percent = Math.floor((storage.usedBytes / storage.limitBytes) * 100)
  return (
    <Alert tone="warning" role="status" title={`Form upload storage is ${percent}% full`}>
      {used}. Uploads that no longer fit are refused. {REMEDY}
    </Alert>
  )
}
