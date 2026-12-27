/** A member's own yes or no to broadcasts: on the sign-up form, and on the page an email links to. */
import { markDelivery } from '../mail/campaigns/deliveries'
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
 * Say yes or no to broadcasts. The member is whoever the token of an emailed
 * link names, or else whoever is signed in.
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
  const status = input.subscribe ? 'subscribed' : 'unsubscribed'
  const changed = await setMailPreference(ctx.db, { memberId, status, source: 'form' })
  if (changed) await recordMemberEvent(ctx.db, memberId, `email_${status}`, ctx)
  if (link && !input.subscribe) await markDelivery(ctx.db, link.deliveryId, 'unsubscribed_at', changed)
  return { ok: true, code: 'updated' }
}
