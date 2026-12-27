/**
 * What a member said about receiving broadcasts (`mail_preferences`), and the
 * addresses nobody may be written to at (`mail_suppressions`).
 *
 * No preference row means the member was never asked: having an account is
 * not agreeing to a newsletter. A suppressed address (it bounced for good, or
 * its owner reported spam) is kept as a hash, so it still counts after the
 * member is deleted and signs up again. Its `member_id` is whoever holds the
 * address now, kept up to date by `followMailAddress`, so that a list of
 * members can be checked in SQL.
 */
import type { DbClient } from '../db/client'
import { isoDate, nowIso } from '@core/utils/isoDate'
import { sha256Hex } from '@core/utils/sha256'
import { normalizeMemberEmail } from './emailAddress'

export type MailPreferenceStatus = 'subscribed' | 'unsubscribed'
export type SuppressionReason = 'bounced' | 'complained'

export interface MailPreference {
  status: MailPreferenceStatus
  source: string
  changedAt: string
}

/**
 * Record a member's answer. `source` says where it was given (`signup`,
 * `form`, `email`, `one_click`, `admin`), `wording` what they agreed to.
 * Repeating an answer changes nothing, so the first time stays on record, except
 * that a member's own answer takes the place of the same one given for them by
 * an administrator. True when the member's status changed.
 */
export async function setMailPreference(
  db: DbClient,
  input: { memberId: string; status: MailPreferenceStatus; source: string; wording?: string | null },
): Promise<boolean> {
  const { rowCount } = await db`
    insert into mail_preferences (member_id, status, source, wording, changed_at)
    values (${input.memberId}, ${input.status}, ${input.source}, ${input.wording?.slice(0, 500) ?? null}, ${nowIso()})
    on conflict (member_id) do update set
      status = excluded.status, source = excluded.source, wording = excluded.wording, changed_at = excluded.changed_at
      where mail_preferences.status <> excluded.status
  `
  if (rowCount > 0) return true
  if (input.source !== 'admin') {
    // Agreeing themselves counts from now. A "no" keeps its time: a link in an email must not pass for what gave it.
    const at = nowIso()
    await db`
      update mail_preferences
      set source = ${input.source}, wording = ${input.wording?.slice(0, 500) ?? null},
          changed_at = case when status = 'subscribed' then ${at} else changed_at end
      where member_id = ${input.memberId} and status = ${input.status} and source = 'admin'
    `
  }
  return false
}

/**
 * Subscribe a member on an administrator's word. False when the member
 * unsubscribed themselves, which only they can take back. One statement, so a
 * "no" that arrives meanwhile stands.
 */
export async function subscribeMemberAsAdmin(db: DbClient, memberId: string): Promise<boolean> {
  const { rowCount } = await db`
    insert into mail_preferences (member_id, status, source, changed_at)
    values (${memberId}, 'subscribed', 'admin', ${nowIso()})
    on conflict (member_id) do update set status = excluded.status, wording = null, changed_at = excluded.changed_at
      where mail_preferences.status = 'unsubscribed' and mail_preferences.source = 'admin'
  `
  return rowCount > 0
}

export async function getMailPreference(db: DbClient, memberId: string): Promise<MailPreference | null> {
  const { rows } = await db<{ status: string; source: string; changed_at: Date | string }>`
    select status, source, changed_at from mail_preferences where member_id = ${memberId}
  `
  const row = rows[0]
  if (!row) return null
  return { status: row.status === 'subscribed' ? 'subscribed' : 'unsubscribed', source: row.source, changedAt: isoDate(row.changed_at) }
}

export async function mailAddressHash(email: string): Promise<string> {
  return sha256Hex(`mail:${normalizeMemberEmail(email)}`)
}

/**
 * Never write to an address again. `sentTo` is the hash of the address the
 * report is about: `member` may have moved to another one since, and is then
 * not affected.
 */
export async function suppressMailAddress(
  db: DbClient,
  sentTo: string,
  member: { id: string; email: string } | null,
  reason: SuppressionReason,
): Promise<void> {
  const holder = member && (await mailAddressHash(member.email)) === sentTo ? member.id : null
  await db`
    insert into mail_suppressions (address_hash, member_id, reason, created_at)
    values (${sentTo}, ${holder}, ${reason}, ${nowIso()})
    on conflict (address_hash) do update set reason = excluded.reason, member_id = coalesce(excluded.member_id, mail_suppressions.member_id)
  `
}

/** A member has this address from now on: what is known about it counts for them, and what was known about their old one does not. */
export async function followMailAddress(tx: DbClient, memberId: string, email: string): Promise<void> {
  const hash = await mailAddressHash(email)
  await tx`update mail_suppressions set member_id = null where member_id = ${memberId} and address_hash <> ${hash}`
  await tx`update mail_suppressions set member_id = ${memberId} where address_hash = ${hash}`
}

export async function isMailSuppressed(db: DbClient, email: string): Promise<boolean> {
  const { rows } = await db`select reason from mail_suppressions where address_hash = ${await mailAddressHash(email)}`
  return rows.length > 0
}

/** The owner knows the address works again. */
export async function liftMailSuppression(db: DbClient, email: string): Promise<void> {
  await db`delete from mail_suppressions where address_hash = ${await mailAddressHash(email)}`
}
