import { nanoid } from 'nanoid'
import type { FormUploadStorage } from '@core/data/attachments'
import type { PublishedFormSnapshot } from '@core/forms'
import type { DbClient } from '../db/client'
import { totalAttachmentBytes, type StoredRowAttachment } from '../repositories/rowAttachments'
import { validateAttachmentBytes, FormAttachmentError } from '../media/attachmentValidation'

const DEFAULT_UPLOAD_STORAGE_MB = 1024

/** A form upload that would take stored attachments past the storage limit. */
export class FormUploadStorageFullError extends Error {}

/**
 * How many bytes of form uploads the database may hold. Uploads come from
 * anonymous visitors and live in the database, so the total is capped: a full
 * store refuses new files instead of filling the disk. `INSTATIC_FORM_UPLOAD_STORAGE_MB`
 * changes the default of 1 GiB; `0` turns form uploads off.
 */
export function formUploadStorageLimitBytes(): number {
  const raw = process.env.INSTATIC_FORM_UPLOAD_STORAGE_MB
  const megabytes = raw === undefined || raw.trim() === '' ? DEFAULT_UPLOAD_STORAGE_MB : Number(raw)
  if (!Number.isFinite(megabytes) || megabytes < 0) return DEFAULT_UPLOAD_STORAGE_MB * 1024 * 1024
  return Math.floor(megabytes * 1024 * 1024)
}

/** Bytes of form uploads stored and allowed, for the notice staff see when the store fills up. */
export async function formUploadStorageUsage(db: DbClient): Promise<FormUploadStorage> {
  const limitBytes = formUploadStorageLimitBytes()
  return { usedBytes: await totalAttachmentBytes(db), limitBytes, uploadsEnabled: limitBytes > 0 }
}

/** Refuse `attachments` when storing them would pass the storage limit. Run inside the insert's transaction. */
export async function assertUploadStorageHasRoom(db: DbClient, attachments: readonly StoredRowAttachment[]): Promise<void> {
  if (!attachments.length) return
  const incoming = attachments.reduce((sum, file) => sum + file.sizeBytes, 0)
  if (await totalAttachmentBytes(db) + incoming > formUploadStorageLimitBytes()) throw new FormUploadStorageFullError()
}

export async function prepareFormAttachments(snapshot: PublishedFormSnapshot, files: Map<string, File[]>, values: Record<string, unknown>): Promise<StoredRowAttachment[]> {
  const attachments: StoredRowAttachment[] = []
  const controls = snapshot.controls.filter((control) => control.inputType === 'file')
  for (const name of files.keys()) {
    if (!controls.some((control) => (control.name ?? control.fieldId) === name)) {
      throw new FormAttachmentError('Unknown file input.')
    }
  }
  for (const control of controls) {
    const name = control.name ?? control.fieldId
    if (name.length > 200) throw new FormAttachmentError('File input names must be 200 characters or fewer.')
    if (snapshot.controls.filter((candidate) => (candidate.name ?? candidate.fieldId) === name).length !== 1) {
      throw new FormAttachmentError('File inputs must have unique names.')
    }
    if (Object.hasOwn(values, name)) throw new FormAttachmentError('Choose a file to upload; filenames and file IDs are not accepted.')
    const submitted = files.get(name) ?? []
    if (control.required && !submitted.length) throw new FormAttachmentError('A required attachment is missing.')
    if (!control.multiple && submitted.length > 1) throw new FormAttachmentError('Choose only one file for this input.')
    for (const file of submitted) {
      const filename = Array.from(file.name.split(/[\\/]/).at(-1) ?? '').filter((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127).join('').trim().slice(0, 255)
      const bytes = new Uint8Array(await file.arrayBuffer())
      const mimeType = validateAttachmentBytes(bytes, filename)
      attachments.push({ id: nanoid(), name, filename, mimeType, sizeBytes: bytes.length, bytes })
    }
  }
  return attachments
}
