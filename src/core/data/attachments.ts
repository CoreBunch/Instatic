import { Type, type Static } from '@core/utils/typeboxHelpers'

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
export const MAX_ATTACHMENTS_PER_ROW = 5
export const MAX_TOTAL_ATTACHMENT_BYTES = 20 * 1024 * 1024

export const RowAttachmentSchema = Type.Object({
  id: Type.String({ minLength: 1 }),
  name: Type.String({ minLength: 1, maxLength: 200 }),
  filename: Type.String({ minLength: 1, maxLength: 255 }),
  mimeType: Type.String({ minLength: 1 }),
  sizeBytes: Type.Integer({ minimum: 1, maximum: MAX_ATTACHMENT_BYTES }),
})
export type RowAttachment = Static<typeof RowAttachmentSchema>

/** How much of the form upload store is taken. Sent with a row's attachment list. */
export const FormUploadStorageSchema = Type.Object({
  usedBytes: Type.Integer({ minimum: 0 }),
  limitBytes: Type.Integer({ minimum: 0 }),
  /** False when the limit is set to 0: forms accept no files at all. */
  uploadsEnabled: Type.Boolean(),
})
export type FormUploadStorage = Static<typeof FormUploadStorageSchema>

/** The share of the store that is taken from which staff are told about it. */
export const FORM_UPLOAD_STORAGE_WARN_RATIO = 0.8

/**
 * `full`: nothing more fits, every upload is refused. `near`: at least 80
 * percent is taken, so larger uploads may already be refused. A store that is
 * switched off has no level: refusing files is what the operator asked for.
 */
export function formUploadStorageLevel(storage: FormUploadStorage): 'ok' | 'near' | 'full' {
  if (!storage.uploadsEnabled) return 'ok'
  if (storage.usedBytes >= storage.limitBytes) return 'full'
  return storage.usedBytes >= storage.limitBytes * FORM_UPLOAD_STORAGE_WARN_RATIO ? 'near' : 'ok'
}
export const BundleAttachmentSchema = Type.Intersect([
  RowAttachmentSchema,
  Type.Object({ rowId: Type.String({ minLength: 1 }), bytesBase64: Type.Optional(Type.String()) }),
])
export type BundleAttachment = Static<typeof BundleAttachmentSchema>
export function attachmentArchivePath(index: number): string {
  return `attachments/${index}`
}

export function attachmentKey(rowId: string, id: string): string {
  return JSON.stringify([rowId, id])
}
