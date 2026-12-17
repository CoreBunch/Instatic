/**
 * Accepting an admin invitation, for someone who has no account yet.
 *
 *   POST /admin/api/cms/invitations/check  — is this link still usable?
 *   POST /admin/api/cms/invitations/accept — choose a password, activate
 *
 * Both are unauthenticated, so they are rate limited per address. The token
 * travels in the request body, never in an API URL. Issuing an invitation
 * lives in `userInvitations.ts`, the tokens in
 * `server/repositories/userInvitations.ts`.
 */
import type { DbClient } from '../../db/client'
import { Type } from '@core/utils/typeboxHelpers'
import { MIN_PASSWORD_LENGTH, PASSWORD_TOO_SHORT_MESSAGE } from '@core/utils/passwordPolicy'
import { userInvitationPerIpRateLimit } from '../../auth/rateLimit'
import { clientIp } from '../../auth/security'
import { hashPassword } from '../../auth/tokens'
import { badRequest, jsonResponse, readValidatedBody } from '../../http'
import { createAuditEvent } from '../../repositories/audit'
import { acceptUserInvitation, userInvitationIsLive } from '../../repositories/userInvitations'
import { runRouteTable, type Route } from './routeTable'
import { CMS_API_PREFIX, rateLimitedResponse, requestAuditContext } from './shared'

const TOO_MANY = 'Too many invitation attempts. Try again later.'
const LINK_NOT_VALID = 'This invitation has expired or is no longer valid. Ask for a new invitation.'

function ipRateLimited(req: Request): Response | null {
  const ip = clientIp(req)
  if (!ip) return null
  const decision = userInvitationPerIpRateLimit.consume(ip)
  return decision.ok ? null : rateLimitedResponse(TOO_MANY, decision.retryAfterMs)
}

const CheckBodySchema = Type.Object({ token: Type.String({ maxLength: 200 }) })

async function handleCheck(req: Request, db: DbClient): Promise<Response> {
  const ipBlock = ipRateLimited(req)
  if (ipBlock) return ipBlock
  const body = await readValidatedBody(req, CheckBodySchema)
  return jsonResponse({ valid: body ? await userInvitationIsLive(db, body.token) : false })
}

const AcceptBodySchema = Type.Object({
  token: Type.String({ maxLength: 200 }),
  password: Type.String({ maxLength: 1024 }),
})

async function handleAccept(req: Request, db: DbClient): Promise<Response> {
  const ipBlock = ipRateLimited(req)
  if (ipBlock) return ipBlock
  const body = await readValidatedBody(req, AcceptBodySchema)
  if (!body) return badRequest(LINK_NOT_VALID)
  // Trimmed like the sign-in form trims it, so what was chosen here signs in.
  const password = body.password.trim()
  if (password.length < MIN_PASSWORD_LENGTH) return badRequest(PASSWORD_TOO_SHORT_MESSAGE)
  // Checked before the slow hash, so a dead link costs nothing to refuse.
  if (!(await userInvitationIsLive(db, body.token))) return badRequest(LINK_NOT_VALID)

  // Hash first: the token is only spent once the new password is ready.
  const passwordHash = await hashPassword(password)
  return db.transaction(async (tx) => {
    const user = await acceptUserInvitation(tx, body.token, passwordHash)
    if (!user) return badRequest(LINK_NOT_VALID)
    await createAuditEvent(tx, {
      actorUserId: user.id, action: 'user.invite.accept', targetType: 'user', targetId: user.id,
      metadata: {}, ...requestAuditContext(req),
    })
    return jsonResponse({ email: user.email }, { headers: { 'cache-control': 'no-store' } })
  })
}

const USER_INVITATION_ACCEPT_ROUTES: readonly Route<[]>[] = [
  { method: 'POST', pattern: `${CMS_API_PREFIX}/invitations/check`, handler: handleCheck },
  { method: 'POST', pattern: `${CMS_API_PREFIX}/invitations/accept`, handler: handleAccept },
]

export async function handleUserInvitationAcceptRoutes(req: Request, db: DbClient): Promise<Response | null> {
  return runRouteTable(req, db, USER_INVITATION_ACCEPT_ROUTES)
}
