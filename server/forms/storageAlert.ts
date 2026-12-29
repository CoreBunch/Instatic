/**
 * The email owners get when the store for form uploads is nearly full, and
 * when a visitor's file has been refused for lack of room.
 *
 * Each is sent once per crossing: `form_upload_storage_alert` remembers the
 * last level owners were told about, so neither a busy form nor a restart
 * repeats it. The memory is cleared when an upload is stored while less than
 * 80 percent is taken, which is how freed space (deleted submissions, a
 * raised limit) is noticed.
 *
 * Nothing is sent, and nothing is remembered, while outgoing email is not
 * set up: the first upload after it is set up sends what is due.
 */
import { formUploadStorageLevel } from '@core/data/attachments'
import { registerMailTemplate } from '@core/mail'
import { formatBytes } from '@core/utils/formatBytes'
import { nowIso } from '@core/utils/isoDate'
import type { DbClient } from '../db/client'
import { queueMailInBackground, trackBackgroundTask } from '../mail/background'
import { getMailDefaults } from '../mail/defaults'
import { mailDeliveryMode } from '../mail/send'
import { listActiveOwnerEmails } from '../repositories/users'
import { formUploadStorageUsage } from './attachments'

export const UPLOAD_STORAGE_NEAR_MAIL_KEY = 'forms.upload_storage_near'
export const UPLOAD_STORAGE_FULL_MAIL_KEY = 'forms.upload_storage_full'

const STORAGE_VARIABLES = [
  { name: 'storage.used', label: 'Space taken by form uploads', sample: '870.4 MB' },
  { name: 'storage.limit', label: 'Space form uploads may take', sample: '1.00 GB' },
  { name: 'storage.percent', label: 'Share of the space that is taken', sample: '85' },
]

const REMEDY =
  'To make room, delete submissions you no longer need in the Data workspace, ' +
  'or raise INSTATIC_FORM_UPLOAD_STORAGE_MB on the server.'

registerMailTemplate({
  key: UPLOAD_STORAGE_NEAR_MAIL_KEY,
  label: 'Form upload storage nearly full',
  description: 'Sent to owners when files uploaded through forms take 80 percent of the space they may use.',
  group: 'Forms',
  variables: STORAGE_VARIABLES,
  defaultSubject: 'Form upload storage is {storage.percent}% full on {site.name}',
  defaultBody:
    'Files that visitors upload through forms on **{site.name}** now take ' +
    '{storage.used} of the {storage.limit} they may use.\n\n' +
    'When the space runs out, forms stop accepting files. Submissions without files keep working.\n\n' +
    REMEDY,
})

registerMailTemplate({
  key: UPLOAD_STORAGE_FULL_MAIL_KEY,
  label: 'Form upload storage full',
  description: 'Sent to owners when a visitor’s file is refused because form upload storage has no room for it.',
  group: 'Forms',
  variables: STORAGE_VARIABLES,
  defaultSubject: 'Form uploads are being refused on {site.name}',
  defaultBody:
    'A visitor’s file was just refused on **{site.name}**: form upload storage has no room for it ' +
    '({storage.used} of {storage.limit} used).\n\n' +
    'Submissions with files that do not fit are turned away until there is room. ' +
    'Submissions without files keep working.\n\n' +
    REMEDY,
})

type AlertLevel = 'ok' | 'near' | 'full'
const RANK: Record<AlertLevel, number> = { ok: 0, near: 1, full: 2 }
const ALERT_ROW_ID = 'default'

async function lastAlertedLevel(db: DbClient): Promise<AlertLevel> {
  const { rows } = await db<{ level: string }>`
    select level from form_upload_storage_alert where id = ${ALERT_ROW_ID}
  `
  const level = rows[0]?.level
  return level === 'near' || level === 'full' ? level : 'ok'
}

/**
 * Move the remembered level from `from` to `to`. False when another request
 * moved it first, so two uploads landing together send one email.
 */
async function moveAlertedLevel(db: DbClient, from: AlertLevel, to: AlertLevel): Promise<boolean> {
  const now = nowIso()
  const updated = await db`
    update form_upload_storage_alert set level = ${to}, updated_at = ${now}
    where id = ${ALERT_ROW_ID} and level = ${from}
  `
  if (updated.rowCount > 0) return true
  if (from !== 'ok') return false
  const inserted = await db`
    insert into form_upload_storage_alert (id, level, updated_at)
    values (${ALERT_ROW_ID}, ${to}, ${now})
    on conflict (id) do nothing
  `
  return inserted.rowCount > 0
}

/**
 * Tell owners, at most once per crossing, about the state of form upload
 * storage after a submission with files was `stored` or `refused` for lack of
 * room. Awaited by tests; requests go through `noteFormUploadStorage`.
 */
export async function alertOwnersAboutUploadStorage(db: DbClient, event: 'stored' | 'refused'): Promise<void> {
  const storage = await formUploadStorageUsage(db)
  // Uploads switched off: refusing files is what the operator asked for.
  if (!storage.uploadsEnabled) return
  // The full email says a file was refused, so only a refusal sends it: a
  // stored upload that takes the last byte is still the nearly-full case. A
  // refused file counts as full even if a smaller one would still fit.
  const stored: AlertLevel = formUploadStorageLevel(storage) === 'ok' ? 'ok' : 'near'
  const level: AlertLevel = event === 'refused' ? 'full' : stored
  const alerted = await lastAlertedLevel(db)
  if (level === 'ok') {
    if (alerted !== 'ok') await moveAlertedLevel(db, alerted, 'ok')
    return
  }
  if (RANK[level] <= RANK[alerted]) return
  if (mailDeliveryMode(await getMailDefaults(db)) === 'off') return
  const owners = await listActiveOwnerEmails(db)
  if (!owners.length) return
  if (!(await moveAlertedLevel(db, alerted, level))) return
  const variables = {
    'storage.used': formatBytes(storage.usedBytes),
    'storage.limit': formatBytes(storage.limitBytes),
    'storage.percent': String(Math.min(100, Math.floor((storage.usedBytes / storage.limitBytes) * 100))),
  }
  for (const to of owners) {
    queueMailInBackground(db, {
      key: level === 'full' ? UPLOAD_STORAGE_FULL_MAIL_KEY : UPLOAD_STORAGE_NEAR_MAIL_KEY,
      to,
      variables,
      logLabel: '[forms] upload storage',
    })
  }
}

/** The same, after the response: a visitor never waits for, or sees a failure of, this email. */
export function noteFormUploadStorage(db: DbClient, event: 'stored' | 'refused'): void {
  trackBackgroundTask(
    alertOwnersAboutUploadStorage(db, event).catch((err: unknown) => {
      console.error('[forms] upload storage email could not be prepared:', err)
    }),
  )
}
