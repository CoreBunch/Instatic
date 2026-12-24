/** A member's own yes or no to broadcasts: on the sign-up form, and on the page an email links to. */
import type { DbClient } from '../db/client'
import { findDelivery, markDelivery } from '../mail/campaigns/deliveries'
import { readUnsubscribeToken } from '../mail/campaigns/tokens'
import { memberLimits } from './limits'
import { getMailPreference, setMailPreference } from './mailPreferences'
import { fail, limited, type MemberActionContext, type MemberOutcome } from './outcome'
import { findMemberById, recordMemberEvent } from './repository'
import type { SignedInMember } from './sessions'

/** Field of a sign-up form: ticked, the new member agrees to receive broadcasts. Its value may be the wording they agreed to. */
export const EMAIL_CONSENT_FIELD = 'email_updates'
const PLAIN_YES = new Set(['on', 'true', '1', 'yes'])
/** What a hidden field, a radio button or a JSON client sends for "no". */
const PLAIN_NO = new Set(['', 'off', 'false', '0', 'no', 'null', 'undefined'])

export function readEmailConsent(value: string | undefined): { wording: string | null } | undefined {
  const given = value?.trim() ?? ''
  if (PLAIN_NO.has(given.toLowerCase())) return undefined
  return { wording: PLAIN_YES.has(given.toLowerCase()) ? null : given.slice(0, 500) }
}

/**
 * Whether the member's "no" in force was given through this very email: only
 * that one can be taken back with its link. Who once unsubscribed by an old
 * email and later said no elsewhere stays unsubscribed.
 */
async function isAnswerOfLink(db: DbClient, memberId: string, deliveryId: string): Promise<boolean> {
  const unsubscribedAt = (await findDelivery(db, deliveryId))?.unsubscribedAt
  const preference = await getMailPreference(db, memberId)
  if (!unsubscribedAt || preference?.status !== 'unsubscribed' || preference.source === 'admin') return false
  return Math.abs(Date.parse(unsubscribedAt) - Date.parse(preference.changedAt)) < 60_000
}

/**
 * Say yes or no to broadcasts. The member is whoever the token of an emailed
 * link names, or else whoever is signed in. A link can say no, and take that
 * back; it cannot say yes for a member who said no some other way, because an
 * email may have been passed on to somebody else.
 */
export async function changeMailPreference(
  ctx: MemberActionContext,
  current: SignedInMember | null,
  input: { token: string; subscribe: boolean; ip: string },
): Promise<MemberOutcome> {
  const perIp = memberLimits.tokenPerIp.consume(input.ip)
  if (!perIp.ok) return limited(perIp.retryAfterMs)
  const link = input.token === '' ? null : readUnsubscribeToken(input.token)
  if (input.token !== '' && !link) return fail('invalid_token')
  const memberId = link?.memberId ?? current?.member.id
  if (!memberId) return fail('not_signed_in')
  if (!(await findMemberById(ctx.db, memberId))) return fail('invalid_token')
  // Pressed twice, or never unsubscribed.
  if (input.subscribe && (await getMailPreference(ctx.db, memberId))?.status === 'subscribed') return { ok: true, code: 'updated' }
  if (link && input.subscribe && current?.member.id !== memberId && !(await isAnswerOfLink(ctx.db, memberId, link.deliveryId))) {
    return fail('not_signed_in')
  }
  const status = input.subscribe ? 'subscribed' : 'unsubscribed'
  const changed = await setMailPreference(ctx.db, { memberId, status, source: 'form' })
  if (changed) await recordMemberEvent(ctx.db, memberId, `email_${status}`, ctx)
  if (link && !input.subscribe) await markDelivery(ctx.db, link.deliveryId, 'unsubscribed_at', changed)
  return { ok: true, code: 'updated' }
}
