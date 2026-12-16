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
 * Tokens (`user_password_resets`) follow the member tokens: 32 random bytes,
 * only their SHA-256 stored, single use, one hour. Asking again withdraws the
 * earlier link, and using one withdraws every other link of that account.
 */
import type { DbClient } from '../db/client'
import { registerMailTemplate } from '@core/mail'
import { queueMailInBackground } from '../mail/background'
import { getMailDefaults } from '../mail/defaults'
import { mailLinkOrigin } from '../mail/linkOrigin'
import { mailDeliveryMode } from '../mail/send'
import { createSessionToken, hashSessionToken } from './tokens'

export const PASSWORD_RESET_LIFETIME_MS = 60 * 60 * 1000

/** The admin page a reset link opens. */
export const PASSWORD_RESET_PATH = '/admin/reset-password'

export const PASSWORD_RESET_MAIL_KEY = 'admin.password_reset'

registerMailTemplate({
  key: PASSWORD_RESET_MAIL_KEY,
  label: 'Reset admin password',
  description: 'Sent when someone asks for a password reset on the admin sign-in page.',
  group: 'Admin',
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

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{20,100}$/

/** Issue a reset token for a user, withdrawing their earlier unused ones. */
export async function issuePasswordResetToken(db: DbClient, userId: string, now = Date.now()): Promise<string> {
  const token = createSessionToken()
  const idHash = await hashSessionToken(token)
  const createdAt = new Date(now).toISOString()
  const expiresAt = new Date(now + PASSWORD_RESET_LIFETIME_MS).toISOString()
  await db.transaction(async (tx) => {
    await tx`update user_password_resets set used_at = ${createdAt} where user_id = ${userId} and used_at is null`
    await tx`
      insert into user_password_resets (id_hash, user_id, created_at, expires_at)
      values (${idHash}, ${userId}, ${createdAt}, ${expiresAt})
    `
  })
  return token
}

/**
 * Use up a token. Returns the user it belonged to, or null when it is
 * unknown, expired or already used. One conditional UPDATE: of two requests
 * racing on the same token, exactly one finds `used_at is null`.
 */
export async function consumePasswordResetToken(db: DbClient, token: string, now = Date.now()): Promise<string | null> {
  if (!TOKEN_SHAPE.test(token)) return null
  const idHash = await hashSessionToken(token)
  const current = new Date(now).toISOString()
  const { rows } = await db<{ user_id: string }>`
    update user_password_resets set used_at = ${current}
     where id_hash = ${idHash} and used_at is null and expires_at > ${current}
    returning user_id
  `
  return rows[0]?.user_id ?? null
}

/** Is this token still usable? Read-only: for the page a link opens. */
export async function passwordResetTokenIsLive(db: DbClient, token: string, now = Date.now()): Promise<boolean> {
  if (!TOKEN_SHAPE.test(token)) return false
  const idHash = await hashSessionToken(token)
  const { rows } = await db<{ id_hash: string }>`
    select id_hash from user_password_resets
     where id_hash = ${idHash} and used_at is null and expires_at > ${new Date(now).toISOString()}
  `
  return rows.length > 0
}

/** Withdraw every unused reset link of a user. */
export async function withdrawPasswordResetTokens(db: DbClient, userId: string, now = Date.now()): Promise<void> {
  await db`
    update user_password_resets set used_at = ${new Date(now).toISOString()}
     where user_id = ${userId} and used_at is null
  `
}

/** Email the link, without making the request wait (see `mail/background.ts`). */
export function queuePasswordResetMail(db: DbClient, origin: string, to: string, token: string): void {
  const url = new URL(PASSWORD_RESET_PATH, origin)
  url.searchParams.set('token', token)
  queueMailInBackground(db, {
    key: PASSWORD_RESET_MAIL_KEY,
    to,
    variables: { link: url.toString(), 'user.email': to },
    deliverBefore: Date.now() + PASSWORD_RESET_LIFETIME_MS,
    logLabel: '[auth] password reset',
  })
}
