/**
 * What providers report about emails they took: bounces, complaints and
 * unsubscribes.
 *
 * A report can arrive before the email it is about is on record as sent (a
 * test address bounces at once, and several emails leave side by side). One
 * that fits no email yet is held for a day and looked at again on every turn
 * of the campaign clock. The site's other email (sign-in links and the like)
 * is reported here too; those reports never fit and are dropped after the day.
 */
import type { DbClient } from '../../db/client'
import { nowIso } from '@core/utils/isoDate'
import { setMailPreference, suppressMailAddress } from '../../members/mailPreferences'
import { findMemberById, recordMemberEvent } from '../../members/repository'
import { findDeliveryByProviderId, markDelivery } from './deliveries'
import type { ProviderEvent } from './providerEvents'

const HELD_FOR_MS = 24 * 60 * 60 * 1000
/** Looked at in one turn. */
const APPLY_AT_ONCE = 500

/** Stop a member's broadcasts, and leave a line about it on their page. False when they were stopped already. */
export async function unsubscribeMember(
  db: DbClient,
  memberId: string,
  source: 'one_click' | 'provider',
  userAgent: string | null,
): Promise<boolean> {
  if (!(await setMailPreference(db, { memberId, status: 'unsubscribed', source }))) return false
  // Mail clients and providers post this, not the member: their address says nothing about the member.
  await recordMemberEvent(db, memberId, 'email_unsubscribed', { ipAddress: null, userAgent })
  return true
}

/** Act on a report. False when no campaign's email is known by that id. */
async function applyReport(db: DbClient, event: ProviderEvent): Promise<boolean> {
  const delivery = await findDeliveryByProviderId(db, event.providerMessageId)
  if (!delivery) return false
  await markDelivery(db, delivery.id, `${event.what}_at`)
  const member = await findMemberById(db, delivery.memberId)
  // The address the email went to, which need not be the member's address of today, nor belong to a member any more.
  if (event.what !== 'unsubscribed' && delivery.addressHash) await suppressMailAddress(db, delivery.addressHash, member, event.what)
  if (member && event.what !== 'bounced') await unsubscribeMember(db, member.id, 'provider', null)
  return true
}

/** A report from a provider: act on it, or hold it until its email is on record. */
export async function receiveReport(db: DbClient, connectorId: string, event: ProviderEvent): Promise<void> {
  if (await applyReport(db, event)) return
  await db`
    insert into mail_provider_reports (connector_id, provider_message_id, what, received_at)
    values (${connectorId}, ${event.providerMessageId}, ${event.what}, ${nowIso()})
    on conflict (connector_id, provider_message_id, what) do nothing
  `
}

/** Act on the held reports whose email is on record by now. */
export async function applyHeldReports(db: DbClient): Promise<void> {
  const { rows } = await db<{ provider_message_id: string; what: ProviderEvent['what'] }>`
    select r.provider_message_id, r.what from mail_provider_reports r
      join mail_deliveries d on d.provider_message_id = r.provider_message_id
     order by r.received_at limit ${APPLY_AT_ONCE}
  `
  for (const { provider_message_id: providerMessageId, what } of rows) {
    await applyReport(db, { providerMessageId, what })
    await db`delete from mail_provider_reports where provider_message_id = ${providerMessageId} and what = ${what}`
  }
}

/** Drop the reports that fit no email. */
export async function pruneHeldReports(db: DbClient, now: number): Promise<void> {
  await db`delete from mail_provider_reports where received_at < ${new Date(now - HELD_FOR_MS).toISOString()}`
}
