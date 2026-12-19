/**
 * Inviting an admin user.
 *
 *   POST /admin/api/cms/users/invite — invite an address to a role
 *
 * Mounted in the users route table, so `users.manage` is already checked.
 * The same step-up and role ceiling as creating a user apply. The page the
 * link opens is served by `userInvitationAccept.ts`.
 */
import { isValidEmail } from '@core/utils/email'
import { Type } from '@core/utils/typeboxHelpers'
import { rejectsRoleAssignment, requireStepUp } from '../../auth/authz'
import { createSessionToken, hashPassword } from '../../auth/tokens'
import { USER_INVITATION_MAIL_KEY, userInvitationAvailability, userInvitationLink } from '../../auth/userInvitations'
import type { DbClient } from '../../db/client'
import { badRequest, jsonResponse, readValidatedBody } from '../../http'
import { queueTemplateMail } from '../../mail/delivery'
import { mailLinkOrigin } from '../../mail/linkOrigin'
import { MailNotConfiguredError } from '../../mail/send'
import { createAuditEvent } from '../../repositories/audit'
import { createUserInvitationToken, storeUserInvitation } from '../../repositories/userInvitations'
import type { AuthUser } from '../../repositories/users'
import type { RouteParams } from './routeTable'
import { mutationErrorResponse, requestAuditContext } from './shared'

export const UserInviteBodySchema = Type.Object({
  email: Type.String({ maxLength: 320 }),
  roleId: Type.String({ maxLength: 200 }),
  delivery: Type.Union([Type.Literal('email'), Type.Literal('link')]),
}, { additionalProperties: false })

const EMAIL_NOT_AVAILABLE = 'This site cannot email invitations right now. Create an invitation link instead.'

export async function handleInviteUser(req: Request, db: DbClient, _params: RouteParams, actor: AuthUser): Promise<Response> {
  const stepUp = await requireStepUp(req, db, actor)
  if (stepUp) return stepUp
  const body = await readValidatedBody(req, UserInviteBodySchema)
  if (!body || !isValidEmail(body.email.trim())) return badRequest('Enter a valid email address')
  const roleError = await rejectsRoleAssignment(db, actor, body.roleId)
  if (roleError) return roleError
  const origin = mailLinkOrigin(req)
  if (!origin) return jsonResponse({ error: 'Set PUBLIC_ORIGIN on the server to create invitation links.' }, { status: 409 })

  const email = body.email.trim()
  const { roleId, delivery } = body
  if (delivery === 'email' && !(await userInvitationAvailability(db, req)).email) {
    return jsonResponse({ error: EMAIL_NOT_AVAILABLE }, { status: 409 })
  }

  const { token, tokenHash, expiresAt } = await createUserInvitationToken()
  const link = userInvitationLink(origin, token)
  // Sign-in always verifies a password hash, also for a suspended account,
  // so the pending row holds the hash of a password nobody knows.
  const passwordHash = await hashPassword(createSessionToken())
  async function issue(tx: DbClient) {
    const id = await storeUserInvitation(tx, { email, roleId, tokenHash, passwordHash, expiresAt })
    await createAuditEvent(tx, {
      actorUserId: actor.id, action: 'user.invite', targetType: 'user', targetId: id,
      metadata: { roleId, delivery }, ...requestAuditContext(req),
    })
  }
  try {
    if (delivery === 'link') {
      await db.transaction(issue)
      return jsonResponse({ link }, { status: 201, headers: { 'cache-control': 'no-store' } })
    }
    // The invitation and its email are stored in one transaction: a pending
    // user never exists without the email that carries their link.
    const outcome = await queueTemplateMail(db, {
      key: USER_INVITATION_MAIL_KEY, to: email, variables: { link }, deliverBefore: expiresAt.getTime(),
    }, { onQueued: issue })
    if (outcome !== 'queued') return jsonResponse({ error: EMAIL_NOT_AVAILABLE }, { status: 409 })
    return jsonResponse({ queued: true }, { status: 201 })
  } catch (err) {
    if (err instanceof MailNotConfiguredError) return jsonResponse({ error: EMAIL_NOT_AVAILABLE }, { status: 409 })
    return mutationErrorResponse(err)
  }
}
