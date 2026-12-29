/**
 * Password reset by email, for someone who cannot sign in to the admin.
 *
 *   POST /admin/api/cms/password-reset/request — email a reset link
 *   POST /admin/api/cms/password-reset/check   — is this link still usable?
 *   POST /admin/api/cms/password-reset/confirm — set the new password
 *
 * All three are unauthenticated, so they are rate limited per address and
 * `request` answers the same whether or not the email has an account. The
 * token travels in the request body, never in an API URL. The email lives in
 * `server/auth/passwordReset.ts`, the tokens in
 * `server/repositories/passwordResets.ts`.
 */
import type { DbClient } from '../../db/client'
import { Type } from '@core/utils/typeboxHelpers'
import { MIN_PASSWORD_LENGTH, PASSWORD_TOO_SHORT_MESSAGE } from '@core/utils/passwordPolicy'
import { passwordResetAvailable, startPasswordReset } from '../../auth/passwordReset'
import { passwordResetPerIpRateLimit, passwordResetRateLimit } from '../../auth/rateLimit'
import { clientIp } from '../../auth/security'
import { hashPassword } from '../../auth/tokens'
import { badRequest, jsonResponse, readValidatedBody } from '../../http'
import { mailLinkOrigin } from '../../mail/linkOrigin'
import { createAuditEvent } from '../../repositories/audit'
import {
  consumePasswordResetToken,
  passwordResetTokenIsLive,
  withdrawPasswordResetTokens,
} from '../../repositories/passwordResets'
import { revokeAllOtherSessions } from '../../repositories/sessions'
import { findUserByEmail, resetUserPassword } from '../../repositories/users'
import { runRouteTable, type Route } from './routeTable'
import { CMS_API_PREFIX, rateLimitedResponse, requestAuditContext } from './shared'

const TOO_MANY = 'Too many password reset attempts. Try again later.'
const LINK_NOT_VALID = 'This reset link is no longer valid. Ask for a new one.'

function ipRateLimited(req: Request): Response | null {
  const ip = clientIp(req)
  if (!ip) return null
  const decision = passwordResetPerIpRateLimit.consume(ip)
  return decision.ok ? null : rateLimitedResponse(TOO_MANY, decision.retryAfterMs)
}

const RequestBodySchema = Type.Object({ email: Type.String({ maxLength: 320 }) })

async function handleRequest(req: Request, db: DbClient): Promise<Response> {
  const body = await readValidatedBody(req, RequestBodySchema)
  const email = (body?.email ?? '').trim().toLowerCase()
  if (!email) return badRequest('Enter your email address')

  const origin = mailLinkOrigin(req)
  if (!origin || !(await passwordResetAvailable(db, req))) {
    return jsonResponse({ error: 'Password reset by email is not set up on this site.' }, { status: 409 })
  }

  const ipBlock = ipRateLimited(req)
  if (ipBlock) return ipBlock
  // Counted per address typed, whoever asks and from wherever, so one inbox
  // gets a few emails an hour at most. The limit says nothing about whether
  // the address has an account: it applies to any address.
  const decision = passwordResetRateLimit.consume(email)
  if (!decision.ok) return rateLimitedResponse(TOO_MANY, decision.retryAfterMs)

  // The answer is the same for every address, and so is the work done before
  // it: the link is issued and emailed after the response.
  const user = await findUserByEmail(db, email)
  if (user && user.status === 'active') startPasswordReset(db, origin, user, requestAuditContext(req))
  return jsonResponse({ ok: true })
}

const CheckBodySchema = Type.Object({ token: Type.String({ maxLength: 200 }) })

async function handleCheck(req: Request, db: DbClient): Promise<Response> {
  const ipBlock = ipRateLimited(req)
  if (ipBlock) return ipBlock
  const body = await readValidatedBody(req, CheckBodySchema)
  return jsonResponse({ valid: body ? await passwordResetTokenIsLive(db, body.token) : false })
}

const ConfirmBodySchema = Type.Object({
  token: Type.String({ maxLength: 200 }),
  password: Type.String({ minLength: MIN_PASSWORD_LENGTH, maxLength: 1024 }),
})

async function handleConfirm(req: Request, db: DbClient): Promise<Response> {
  const ipBlock = ipRateLimited(req)
  if (ipBlock) return ipBlock
  const body = await readValidatedBody(req, ConfirmBodySchema)
  if (!body) return badRequest(PASSWORD_TOO_SHORT_MESSAGE)
  // Sign-in trims what was typed, so the stored password is trimmed the same way.
  const password = body.password.trim()
  if (password.length < MIN_PASSWORD_LENGTH) return badRequest(PASSWORD_TOO_SHORT_MESSAGE)

  // Hash first: the token is only spent once the new password is ready.
  const passwordHash = await hashPassword(password)
  const userId = await consumePasswordResetToken(db, body.token)
  if (!userId || !(await resetUserPassword(db, userId, passwordHash))) return badRequest(LINK_NOT_VALID)

  // Whoever was signed in with the old password is signed out everywhere.
  const revokedSessions = await revokeAllOtherSessions(db, userId, null)
  await withdrawPasswordResetTokens(db, userId)
  await createAuditEvent(db, {
    actorUserId: userId,
    action: 'password.reset',
    targetType: 'user',
    targetId: userId,
    metadata: { revokedSessions },
    ...requestAuditContext(req),
  })
  return jsonResponse({ ok: true })
}

const PASSWORD_RESET_ROUTES: readonly Route<[]>[] = [
  { method: 'POST', pattern: `${CMS_API_PREFIX}/password-reset/request`, handler: handleRequest },
  { method: 'POST', pattern: `${CMS_API_PREFIX}/password-reset/check`, handler: handleCheck },
  { method: 'POST', pattern: `${CMS_API_PREFIX}/password-reset/confirm`, handler: handleConfirm },
]

export async function handlePasswordResetRoutes(req: Request, db: DbClient): Promise<Response | null> {
  return runRouteTable(req, db, PASSWORD_RESET_ROUTES)
}
