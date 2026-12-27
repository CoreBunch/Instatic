/**
 * Taking email out of the queue without sending it: an uninstalled plugin's,
 * a deleted member's, or a template the owner has turned off.
 */
import type { DbClient } from '../db/client'
import { CAMPAIGN_MAIL_SOURCE, isPluginMailSource, updateMailProgress } from './activity'
import { inTotalsOrder, settleDelivery } from './campaigns/deliveries'
import { releaseBacklogSlot } from './limits'
import { announceOutcome, type MailFailureReason } from './outcomes'
import { listQueuedMailBy, type QueuedMail } from './queue'
import { MailTemplateDisabledError } from './send'

/** A campaign's email also has a line in that campaign's own report. */
export async function settleCampaign(
  db: DbClient,
  mail: QueuedMail,
  outcome: { status: 'sent'; providerMessageId: string | null } | { status: 'failed' | 'skipped'; reason: string },
): Promise<void> {
  if (mail.source === CAMPAIGN_MAIL_SOURCE && mail.reference !== null) await settleDelivery(db, mail.reference, outcome)
}

/**
 * Take every queued email matching `column = value` out of the queue and log
 * it as failed with `error`: an uninstalled plugin's email, or a deleted
 * member's. One transaction, so the queue, the backlog counts and the log
 * agree. An email a worker has claimed (it is being handed over at this
 * moment) is left to that worker: it is logged as what really became of it,
 * and if it comes back for another try that try ends it, because its
 * template or its member is gone.
 */
export async function discardQueuedMail(
  db: DbClient,
  column: 'source' | 'member_id',
  value: string,
  error: string,
  reason: MailFailureReason | null,
): Promise<void> {
  const discarded = await db.transaction((tx) => removeWaitingMail(tx, column, value, error))
  if (reason !== null) for (const mail of discarded) announceOutcome(db, mail, 'failed', reason)
}

export async function setMailTemplateSending(db: DbClient, key: string, enabled: boolean): Promise<void> {
  if (enabled) {
    await db`delete from disabled_mail_templates where template_key = ${key}`
    return
  }
  const removed = await db.transaction(async (tx) => {
    await tx`insert into disabled_mail_templates (template_key) values (${key}) on conflict (template_key) do nothing`
    return removeWaitingMail(tx, 'kind', key, new MailTemplateDisabledError().message)
  })
  for (const mail of removed) announceOutcome(db, mail, 'failed', 'template_disabled')
}

async function removeWaitingMail(
  tx: DbClient,
  column: 'source' | 'member_id' | 'kind',
  value: string,
  error: string,
): Promise<QueuedMail[]> {
  const removed: QueuedMail[] = []
  for (const mail of await listQueuedMailBy(tx, column, value)) {
    const gone = await tx`delete from mail_queue where id = ${mail.id} and accepted_at is null and claimed_at is null`
    if (gone.rowCount === 0) continue
    if (isPluginMailSource(mail.source)) await releaseBacklogSlot(tx, mail.source)
    await updateMailProgress(tx, mail.outboxId, { status: 'failed', attempts: mail.attempts, error })
    removed.push(mail)
  }
  const deliveries = removed.flatMap((mail) => (mail.source === CAMPAIGN_MAIL_SOURCE && mail.reference !== null ? [mail.reference] : []))
  for (const id of await inTotalsOrder(tx, deliveries)) await settleDelivery(tx, id, { status: 'failed', reason: error })
  return removed
}

/** A deleted member is not written to: what was queued for them is dropped. */
export async function discardQueuedMailForMember(db: DbClient, memberId: string): Promise<void> {
  await discardQueuedMail(
    db,
    'member_id',
    memberId,
    'The member this email was for was deleted before it was sent.',
    'recipient_unavailable',
  )
}
