/**
 * User management endpoints (gated by `users.manage`).
 *
 *   GET    /admin/api/cms/users      — list every user with their role
 *   POST   /admin/api/cms/users      — create a user (rejects role=owner)
 *   POST   /admin/api/cms/users/invite — invite a user by email or link
 *   PATCH  /admin/api/cms/users/:id  — update fields, change password, change role
 *   DELETE /admin/api/cms/users/:id  — soft delete a user
 *
 * Owner-account guards live here too: this is where we refuse to let an
 * actor strip the last active owner of the role, suspend them, or delete
 * them — and where we refuse to assign the owner role to a new user.
 *
 * `handleUsersRoutes` is the dispatcher; one function below per URL pattern
 * owns its own method-routing, body-parsing, and audit emission.
 */
import type { DbClient } from '../../db/client'
import { handleInviteUser } from './userInvitations'
import { userInvitationAvailability } from '../../auth/userInvitations'
import { hashPassword } from '../../auth/tokens'
import {
  capabilitiesUserCannotGrant,
  getSessionHash,
  requireCapability,
  requireStepUp,
  rejectsRoleAssignment,
} from '../../auth/authz'
import type { AuthUser } from '../../repositories/users'
import { createAuditEvent } from '../../repositories/audit'
import { revokeAllOtherSessions } from '../../repositories/sessions'
import {
  countActiveOwners,
  createUser,
  findUserById,
  listUsers,
  softDeleteUser,
  updateUser,
} from '../../repositories/users'
import type { UserStatus } from '../../types'
import { Type } from '@core/utils/typeboxHelpers'
import { MIN_PASSWORD_LENGTH, PASSWORD_TOO_SHORT_MESSAGE } from '@core/utils/passwordPolicy'
import { badRequest, jsonResponse, readValidatedBody } from '../../http'
import {
  CMS_API_PREFIX,
  UserStatusSchema,
  mutationErrorResponse,
  requestAuditContext,
} from './shared'
import { runRouteTable, type Route, type RouteParams } from './routeTable'

export const UserCreateBodySchema = Type.Object({
  email: Type.String(),
  displayName: Type.Optional(Type.String()),
  password: Type.String(),
  roleId: Type.String(),
  status: Type.Optional(UserStatusSchema),
})

export const UserPatchBodySchema = Type.Partial(Type.Object({
  email: Type.String(),
  displayName: Type.String(),
  password: Type.String(),
  roleId: Type.String(),
  status: UserStatusSchema,
}))

// ---------------------------------------------------------------------------
// Owner-guard helpers
// ---------------------------------------------------------------------------

async function rejectsLastOwnerRemoval(
  db: DbClient,
  userId: string,
  next: { roleId?: string; status?: UserStatus; delete?: boolean },
): Promise<boolean> {
  const current = await findUserById(db, userId)
  if (!current) return false
  if (current.role.slug !== 'owner' || current.status !== 'active') return false
  const removesOwnerRole = next.delete || next.roleId !== undefined && next.roleId !== 'owner'
  const deactivatesOwner = next.status !== undefined && next.status !== 'active'
  return (removesOwnerRole || deactivatesOwner) && await countActiveOwners(db) <= 1
}

const USER_NOT_FOUND_BODY = { error: 'User not found' }

function userNotFound(): Response {
  return jsonResponse(USER_NOT_FOUND_BODY, { status: 404 })
}

function rejectsShortPassword(password: string | undefined): Response | null {
  if (password === undefined) return null
  return password.length >= MIN_PASSWORD_LENGTH
    ? null
    : badRequest(PASSWORD_TOO_SHORT_MESSAGE)
}

// ---------------------------------------------------------------------------
// Per-route handlers
// ---------------------------------------------------------------------------

async function handleListUsers(req: Request, db: DbClient): Promise<Response> {
  const query = new URL(req.url).searchParams
  const [directory, invitations] = await Promise.all([
    listUsers(db, query.get('q') ?? '', Number(query.get('offset'))),
    userInvitationAvailability(db, req),
  ])
  // The directory offers "Invite user" only in the ways that can work here.
  return jsonResponse({ ...directory, invitations })
}

async function handleCreateUser(
  req: Request,
  db: DbClient,
  _params: RouteParams,
  actor: AuthUser,
): Promise<Response> {
  const stepUp = await requireStepUp(req, db, actor)
  if (stepUp) return stepUp

  const body = await readValidatedBody(req, UserCreateBodySchema)
  if (!body) return badRequest('Invalid user payload')
  // Sign-in trims what was typed, so the stored password is trimmed the same way.
  const password = body.password?.trim()
  const passwordError = rejectsShortPassword(password)
  if (passwordError) return passwordError
  const roleCapabilityError = await rejectsRoleAssignment(db, actor, body.roleId)
  if (roleCapabilityError) return roleCapabilityError

  try {
    const user = await createUser(db, {
      email: body.email,
      displayName: body.displayName ?? body.email,
      passwordHash: await hashPassword(password),
      roleId: body.roleId,
      status: body.status,
    })
    await createAuditEvent(db, {
      actorUserId: actor.id,
      action: 'user.create',
      targetType: 'user',
      targetId: user.id,
      metadata: { roleId: body.roleId },
      ...requestAuditContext(req),
    })
    return jsonResponse({ user }, { status: 201 })
  } catch (err) {
    return mutationErrorResponse(err)
  }
}

async function handleUserPatch(
  req: Request,
  db: DbClient,
  params: RouteParams,
  actor: AuthUser,
): Promise<Response> {
  const userId = params.id
  const stepUp = await requireStepUp(req, db, actor)
  if (stepUp) return stepUp

  const body = await readValidatedBody(req, UserPatchBodySchema)
  if (!body) return badRequest('Invalid user payload')

  // Sign-in trims what was typed, so the stored password is trimmed the same way.
  const password = body.password?.trim()
  const passwordError = rejectsShortPassword(password)
  if (passwordError) return passwordError

  const currentUser = await findUserById(db, userId)
  if (!currentUser) return userNotFound()

  // The Owner row is identity-anchored: only the Owner themself can mutate
  // it. Without this guard, any actor with `users.manage` (e.g. admin) could
  // overwrite the Owner's password_hash / email and seize the Owner identity.
  if (currentUser.role.slug === 'owner' && actor.id !== currentUser.id) {
    return jsonResponse({ error: 'Only the owner can modify the owner account' }, { status: 403 })
  }

  // Managing a login must respect the same grant ceiling as assigning its role.
  if ((body.email !== undefined || body.password !== undefined) &&
      capabilitiesUserCannotGrant(actor, currentUser.capabilities).length) {
    return jsonResponse({ error: 'Cannot change login credentials for a more privileged account' }, { status: 403 })
  }

  if (body.roleId !== undefined) {
    const roleCapabilityError = await rejectsRoleAssignment(db, actor, body.roleId)
    if (roleCapabilityError) return roleCapabilityError
  }

  if (
    body.roleId !== undefined &&
    userId === actor.id &&
    currentUser.role.slug === 'owner' &&
    body.roleId !== currentUser.role.id
  ) {
    return jsonResponse({ error: 'Owner cannot change their own role' }, { status: 409 })
  }

  if (
    body.status !== undefined &&
    (await rejectsLastOwnerRemoval(db, userId, { status: body.status }))
  ) {
    return jsonResponse({ error: 'Cannot suspend the last active owner' }, { status: 409 })
  }

  if (
    body.roleId !== undefined &&
    (await rejectsLastOwnerRemoval(db, userId, { roleId: body.roleId }))
  ) {
    return jsonResponse({ error: 'Cannot remove the last active owner' }, { status: 409 })
  }

  try {
    const user = await updateUser(db, userId, {
      email: body.email,
      displayName: body.displayName,
      passwordHash: password ? await hashPassword(password) : undefined,
      roleId: body.roleId,
      status: body.status,
    })
    if (!user) return userNotFound()
    const revokedSessions = body.password !== undefined
      ? await revokeAllOtherSessions(
        db,
        userId,
        userId === actor.id ? await getSessionHash(req) : null,
      )
      : 0

    const action = body.password !== undefined
      ? 'password.change'
      : body.status === 'suspended'
        ? 'user.suspend'
        : 'user.update'
    await createAuditEvent(db, {
      actorUserId: actor.id,
      action,
      targetType: 'user',
      targetId: user.id,
      metadata: {
        passwordChanged: body.password !== undefined,
        roleId: body.roleId ?? user.role.id,
        status: body.status ?? user.status,
        revokedSessions,
      },
      ...requestAuditContext(req),
    })

    if (body.roleId !== undefined) {
      await createAuditEvent(db, {
        actorUserId: actor.id,
        action: 'role.assign',
        targetType: 'user',
        targetId: user.id,
        metadata: { roleId: body.roleId },
        ...requestAuditContext(req),
      })
    }
    return jsonResponse({ user })
  } catch (err) {
    return mutationErrorResponse(err)
  }
}

async function handleUserDelete(
  req: Request,
  db: DbClient,
  params: RouteParams,
  actor: AuthUser,
): Promise<Response> {
  const userId = params.id
  // Step-up gate — deleting another user is one of the highest-blast-radius
  // actions in the admin. Capability check (`users.manage`) already ran;
  // this enforces a fresh password re-entry on top.
  const stepUp = await requireStepUp(req, db, actor)
  if (stepUp) return stepUp

  const target = await findUserById(db, userId)
  if (!target) return userNotFound()

  // Symmetric to the PATCH guard: only the Owner themself can delete the
  // Owner account. `rejectsLastOwnerRemoval` only blocks deleting the
  // *last* owner, so if multi-owner is ever introduced the takeover
  // surface would re-open without this row-level check.
  if (target.role.slug === 'owner' && actor.id !== target.id) {
    return jsonResponse({ error: 'Only the owner can delete the owner account' }, { status: 403 })
  }

  if (await rejectsLastOwnerRemoval(db, userId, { delete: true })) {
    return jsonResponse({ error: 'Cannot delete the last active owner' }, { status: 409 })
  }

  const deleted = await softDeleteUser(db, userId)
  if (!deleted) return userNotFound()

  await createAuditEvent(db, {
    actorUserId: actor.id,
    action: 'user.delete',
    targetType: 'user',
    targetId: userId,
    metadata: {},
    ...requestAuditContext(req),
  })
  return jsonResponse({ ok: true })
}

// ---------------------------------------------------------------------------
// Route table + dispatcher
// ---------------------------------------------------------------------------

// Every user route shares the `users.manage` capability gate, so the dispatcher
// runs it ONCE up front and threads the resolved actor to each handler as the
// route table's extra context.
const USERS_PATH = `${CMS_API_PREFIX}/users`
const USER_ITEM_PATTERN = /^\/admin\/api\/cms\/users\/([^/]+)$/

export const USERS_ROUTES: readonly Route<[AuthUser]>[] = [
  { method: 'GET', pattern: USERS_PATH, handler: handleListUsers },
  { method: 'POST', pattern: USERS_PATH, handler: handleCreateUser },
  { method: 'POST', pattern: `${USERS_PATH}/invite`, handler: handleInviteUser },
  {
    method: 'PATCH',
    pattern: new RegExp(`^${USERS_PATH}/(?<id>[^/]+)$`),
    handler: handleUserPatch,
  },
  {
    method: 'DELETE',
    pattern: new RegExp(`^${USERS_PATH}/(?<id>[^/]+)$`),
    handler: handleUserDelete,
  },
]

export async function handleUsersRoutes(req: Request, db: DbClient): Promise<Response | null> {
  const { pathname } = new URL(req.url)

  // Cheap prefix gate: only pay for the `users.manage` capability lookup on
  // paths this group actually owns. Anything else falls through immediately.
  if (pathname !== USERS_PATH && !USER_ITEM_PATTERN.test(pathname)) {
    return null
  }

  const actor = await requireCapability(req, db, 'users.manage')
  if (actor instanceof Response) return actor

  return runRouteTable(req, db, USERS_ROUTES, actor)
}
