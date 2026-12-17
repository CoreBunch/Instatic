/**
 * Reset tokens for admin accounts (`user_password_resets`).
 *
 * Like the member tokens: 32 random bytes, only their SHA-256 stored, single
 * use, valid for one hour. Several links of one account can be live at once,
 * so a request made by someone else cannot cancel the link the owner is
 * about to use; all of them are withdrawn when one is used and whenever the
 * account's email, password or standing changes (see `users.ts`).
 */
import type { DbClient } from '../db/client'
import { createSessionToken, hashSessionToken } from '../auth/tokens'

export const PASSWORD_RESET_LIFETIME_MS = 60 * 60 * 1000

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{20,100}$/

export async function issuePasswordResetToken(db: DbClient, userId: string, now = Date.now()): Promise<string> {
  const token = createSessionToken()
  const idHash = await hashSessionToken(token)
  await db`
    insert into user_password_resets (id_hash, user_id, created_at, expires_at)
    values (${idHash}, ${userId}, ${new Date(now).toISOString()}, ${new Date(now + PASSWORD_RESET_LIFETIME_MS).toISOString()})
  `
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
