/**
 * What a member action is given and what it answers. Actions know nothing
 * about HTTP: `handlers.ts` turns an outcome into a redirect or JSON.
 */
import type { CurrentMember, MemberErrorCode } from '@core/members'
import type { DbClient } from '../db/client'
import type { MemberEventContext } from './repository'

export interface MemberActionContext extends MemberEventContext {
  db: DbClient
  /** Origin for links in emails, or null when none can be trusted. */
  linkOrigin: string | null
  /** Can an email with a link be delivered at all right now? */
  mailAvailable: boolean
}

type MemberSuccessCode =
  | 'check_email'
  | 'signed_in'
  | 'signed_out'
  | 'updated'
  | 'deleted'
  | 'app_approved'
  | 'app_refused'

export type MemberOutcome =
  | {
      ok: true
      code: MemberSuccessCode
      /** Start this session (set the cookie) or end the current one. */
      session?: { token: string; expiresAt: string } | 'clear'
      /** Remember the browser that signed up (see `signUp`). */
      signupNonce?: string
      member?: CurrentMember
      /**
       * Where a member who just signed in goes when neither the page they came
       * from (`?next=`) nor the form says: the owner's "after signing in" page.
       */
      landing?: string
      /**
       * An app sign-in was answered: the app's own address to send the browser
       * to, already checked against the addresses registered for that app.
       */
      appRedirect?: string
    }
  | { ok: false; code: MemberErrorCode; field?: string; retryAfterMs?: number }

export function fail(code: MemberErrorCode, field?: string): MemberOutcome {
  return field ? { ok: false, code, field } : { ok: false, code }
}

export function limited(retryAfterMs: number): MemberOutcome {
  return { ok: false, code: 'rate_limited', retryAfterMs }
}
