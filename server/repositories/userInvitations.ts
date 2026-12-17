/**
 * Invitation tokens for admin users.
 *
 * An invitation is a suspended `users` row that carries the hash of its
 * token and an expiry (`invitation_hash`, `invitation_expires_at`). Like the
 * password reset tokens: 32 random bytes, only their SHA-256 stored, single
 * use. Inviting the same address again for the same role replaces the token,
 * so the earlier link stops working. Any edit of the row (`updateUser`) and
 * deleting it withdraw the invitation.
 */
import { nanoid } from 'nanoid'
import { nowIso } from '@core/utils/isoDate'
import { createSessionToken, hashSessionToken } from '../auth/tokens'
import type { DbClient } from '../db/client'
import { UserMutationError } from './users'

export const USER_INVITATION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{20,100}$/

export interface NewUserInvitationToken {
  token: string
  tokenHash: string
  expiresAt: Date
}

export async function createUserInvitationToken(now = Date.now()): Promise<NewUserInvitationToken> {
  const token = createSessionToken()
  return { token, tokenHash: await hashSessionToken(token), expiresAt: new Date(now + USER_INVITATION_LIFETIME_MS) }
}

/**
 * Store an invitation and return the invited user's id. Reissues only an
 * outstanding invitation for the same role: an account that has been
 * activated, edited or suspended by hand is never overwritten.
 */
export async function storeUserInvitation(db: DbClient, input: {
  email: string
  roleId: string
  passwordHash: string
  tokenHash: string
  expiresAt: Date
}): Promise<string> {
  const now = nowIso()
  const expiresAt = input.expiresAt.toISOString()
  const { rows } = await db<{ id: string }>`
    insert into users (id, email, email_normalized, display_name, role_id, status, password_hash,
                       invitation_hash, invitation_expires_at)
    values (${nanoid()}, ${input.email}, ${input.email.toLowerCase()}, '', ${input.roleId}, 'suspended',
            ${input.passwordHash}, ${input.tokenHash}, ${expiresAt})
    on conflict (email_normalized) where deleted_at is null do update
    set invitation_hash = excluded.invitation_hash, invitation_expires_at = excluded.invitation_expires_at,
        updated_at = ${now}
    where users.invitation_hash is not null and users.status = 'suspended' and users.role_id = excluded.role_id
    returning id
  `
  if (!rows[0]) throw new UserMutationError('This address already has an account or an invitation for a different role.', 409)
  return rows[0].id
}

/** Is this token still usable? Read-only: for the page a link opens. */
export async function userInvitationIsLive(db: DbClient, token: string): Promise<boolean> {
  if (!TOKEN_SHAPE.test(token)) return false
  const tokenHash = await hashSessionToken(token)
  const { rows } = await db<{ id: string }>`
    select id from users
     where invitation_hash = ${tokenHash} and invitation_expires_at > ${nowIso()}
       and status = 'suspended' and deleted_at is null
  `
  return rows.length > 0
}

/** Is this account an invitation that has not been accepted yet (live or expired)? */
export async function userHasPendingInvitation(db: DbClient, userId: string): Promise<boolean> {
  const { rows } = await db<{ id: string }>`
    select id from users where id = ${userId} and invitation_hash is not null and deleted_at is null
  `
  return rows.length > 0
}

/**
 * Use up a token: set the chosen password and activate the account. Returns
 * the user, or null when the token is unknown, expired, used or withdrawn.
 * One conditional UPDATE: of two requests racing on the same token, exactly
 * one finds the hash still there.
 */
export async function acceptUserInvitation(
  db: DbClient,
  token: string,
  passwordHash: string,
): Promise<{ id: string; email: string } | null> {
  if (!TOKEN_SHAPE.test(token)) return null
  const tokenHash = await hashSessionToken(token)
  const now = nowIso()
  const { rows } = await db<{ id: string; email: string }>`
    update users set password_hash = ${passwordHash}, password_updated_at = ${now}, updated_at = ${now},
      invitation_hash = null, invitation_expires_at = null, status = 'active', failed_login_count = 0, locked_until = null
    where invitation_hash = ${tokenHash} and invitation_expires_at > ${now} and status = 'suspended' and deleted_at is null
    returning id, email
  `
  return rows[0] ?? null
}
