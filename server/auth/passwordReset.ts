/**
 * Password reset by email for admin accounts.
 *
 * Someone who cannot sign in asks for a link on the sign-in page; the link
 * goes to the account's address and opens `/admin/reset-password`, where a
 * new password is set.
 *
 * It only exists when the site can really deliver the email: a connector and
 * a sender address are set up (capturing mail in development does not count,
 * a captured email never reaches the person locked out), and there is an
 * origin the link can be trusted to use.
 *
 * The tokens live in `server/repositories/passwordResets.ts`.
 */
import type { DbClient } from '../db/client'
import { ADMIN_MAIL_GROUP, registerMailTemplate } from '@core/mail'
import { queueMailInBackground, trackBackgroundTask } from '../mail/background'
import { getMailDefaults } from '../mail/defaults'
import { mailLinkOrigin } from '../mail/linkOrigin'
import { mailDeliveryMode } from '../mail/send'
import { createAuditEvent } from '../repositories/audit'
import { issuePasswordResetToken, PASSWORD_RESET_LIFETIME_MS } from '../repositories/passwordResets'

/** The admin page a reset link opens. */
export const PASSWORD_RESET_PATH = '/admin/reset-password'

export const PASSWORD_RESET_MAIL_KEY = 'admin.password_reset'

registerMailTemplate({
  key: PASSWORD_RESET_MAIL_KEY,
  label: 'Reset admin password',
  description: 'Sent when someone asks for a password reset on the admin sign-in page.',
  group: ADMIN_MAIL_GROUP,
  variables: [
    {
      name: 'link',
      label: 'The link this email delivers',
      sample: 'https://example.com/admin/reset-password?token=sample',
      kind: 'link',
    },
    { name: 'user.email', label: 'The account’s email address', sample: 'ada@example.com' },
  ],
  defaultSubject: 'Reset your password for {site.name}',
  defaultBody:
    'Someone asked to reset the password of your admin account at **{site.name}**.\n\n' +
    '[Choose a new password]({link})\n\n' +
    'This link works once and expires in 1 hour. ' +
    'If the link does not open, paste this address into your browser:\n\n{link}\n\n' +
    'If you did not ask for this, you can ignore this email. Your password stays as it is.',
})

/** Can this server email a reset link that will reach the person asking? */
export async function passwordResetAvailable(db: DbClient, req: Request): Promise<boolean> {
  if (!mailLinkOrigin(req)) return false
  return mailDeliveryMode(await getMailDefaults(db)) === 'send'
}

interface ResetRequester {
  ipAddress: string | null
  userAgent: string | null
}

/**
 * Issue a link for an account and email it, after the response. The request
 * does not wait for any of this, so answering for an address that has an
 * account takes no longer than answering for one that has none.
 */
export function startPasswordReset(
  db: DbClient,
  origin: string,
  user: { id: string; email: string },
  requester: ResetRequester,
): void {
  trackBackgroundTask(
    (async () => {
      const token = await issuePasswordResetToken(db, user.id)
      const url = new URL(PASSWORD_RESET_PATH, origin)
      url.searchParams.set('token', token)
      queueMailInBackground(db, {
        key: PASSWORD_RESET_MAIL_KEY,
        to: user.email,
        variables: { link: url.toString(), 'user.email': user.email },
        deliverBefore: Date.now() + PASSWORD_RESET_LIFETIME_MS,
        logLabel: '[auth] password reset',
      })
      await createAuditEvent(db, {
        actorUserId: null,
        action: 'password.reset.request',
        targetType: 'user',
        targetId: user.id,
        metadata: { email: user.email },
        ...requester,
      })
    })().catch((err: unknown) => {
      console.error('[auth] password reset could not be started:', err)
    }),
  )
}
