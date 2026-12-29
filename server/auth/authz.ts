import { servicePrincipal } from './servicePrincipal'
import type { DbClient } from '../db/client'
import { SESSION_COOKIE_NAME, hashSessionToken } from './tokens'
import { roleHasCapability, type CoreCapability } from './capabilities'
import { findUserBySessionHash, getSessionStepUpExpiresAt, sessionRequiresMfa } from './sessions'
import { findRoleById } from '../repositories/roles'
import { badRequest, jsonResponse } from '../http'
import type { AuthUser } from '../repositories/users'

/**
 * Step-up auth window — sensitive actions (delete user, revoke another
 * device, sign out all devices, ...) require the user to have re-entered
 * their password inside their configured window. Stored on the session row
 * as `step_up_expires_at`; cleared automatically by elapse, or refreshed by
 * `POST /admin/api/cms/auth/step-up`.
 */
interface RequireStepUpOptions {
  policy?: 'user' | 'always'
}

function readCookie(req: Request, name: string): string {
  const cookie = req.headers.get('cookie') ?? ''
  for (const part of cookie.split(';')) {
    const [rawKey, ...rawValue] = part.trim().split('=')
    if (rawKey === name) return rawValue.join('=')
  }
  return ''
}

/**
 * Hash of the request's session cookie, or `null` when no session cookie is
 * present. Returning `null` (rather than an empty string) keeps "no
 * identifiable session" distinct from a real hash — critical for
 * `revokeAllOtherSessions`, whose `keepSessionHash === null` path revokes
 * EVERY session. An empty-string sentinel would silently collapse into that
 * fallback.
 */
export async function getSessionHash(req: Request): Promise<string | null> {
  const token = readCookie(req, SESSION_COOKIE_NAME)
  return token ? hashSessionToken(token) : null
}

export async function requireAuthenticatedUser(
  req: Request,
  db: DbClient,
): Promise<AuthUser | Response> {
  const actor = servicePrincipal(req)
  if (actor) return actor.user
  const idHash = await getSessionHash(req)
  const user = idHash ? await findUserBySessionHash(db, idHash) : null
  if (!user) {
    if (idHash && await sessionRequiresMfa(db, idHash)) {
      return jsonResponse({ error: 'mfa_required' }, { status: 401 })
    }
    return jsonResponse({ error: 'Unauthorized' }, { status: 401 })
  }
  return user
}

export async function requireCapability(
  req: Request,
  db: DbClient,
  capability: CoreCapability,
): Promise<AuthUser | Response> {
  const user = await requireAuthenticatedUser(req, db)
  if (user instanceof Response) return user
  if (!userHasCapability(user, capability)) {
    return jsonResponse({ error: 'Forbidden' }, { status: 403 })
  }
  return user
}

// Any principal that carries a capability set qualifies: the session user, or the
// connector identity behind an AI tool call (`DataPrincipal`).
export function userHasCapability(
  user: { capabilities: readonly CoreCapability[] },
  capability: CoreCapability,
): boolean {
  return roleHasCapability(user.capabilities, capability)
}

/** Both publishing rights: for an operation that can change any page or entry the public sees. */
export function mayPublishEverything(user: { capabilities: readonly CoreCapability[] }): boolean {
  return userHasCapability(user, 'pages.publish') && userHasCapability(user, 'content.publish.any')
}

export function userHasAnyCapability(
  user: { capabilities: readonly CoreCapability[] },
  capabilities: readonly CoreCapability[],
): boolean {
  return capabilities.some((capability) => userHasCapability(user, capability))
}

/** Return grants a user cannot delegate because they do not hold them. */
export function capabilitiesUserCannotGrant(
  user: Pick<AuthUser, 'capabilities'>,
  capabilities: readonly CoreCapability[],
): CoreCapability[] {
  return capabilities.filter((capability) => !userHasCapability(user, capability))
}

export async function rejectsRoleAssignment(
  db: DbClient,
  actor: AuthUser,
  roleId: string,
): Promise<Response | null> {
  if (roleId === 'owner') return badRequest('Owner role is setup-only')
  const role = await findRoleById(db, roleId)
  if (!role) return jsonResponse({ error: 'Role not found' }, { status: 404 })

  const overreach = capabilitiesUserCannotGrant(actor, role.capabilities)
  return overreach.length > 0
    ? jsonResponse(
      { error: `You cannot assign capabilities you don't hold: ${overreach.join(', ')}` },
      { status: 403 },
    )
    : null
}

export async function requireAnyCapability(
  req: Request,
  db: DbClient,
  capabilities: readonly CoreCapability[],
): Promise<AuthUser | Response> {
  const user = await requireAuthenticatedUser(req, db)
  if (user instanceof Response) return user
  if (!userHasAnyCapability(user, capabilities)) {
    return jsonResponse({ error: 'Forbidden' }, { status: 403 })
  }
  return user
}

/**
 * Step-up gate for an ALREADY-AUTHENTICATED request. Returns `null` when the
 * dispatcher bound a verified service grant or the browser session is fresh,
 * or a 401 response with the structured body `{ error: 'step_up_required' }`
 * so the client can open the StepUp dialog and retry.
 *
 * The caller passes the `AuthUser` it already resolved (via
 * `requireAuthenticatedUser` / `requireCapability`). This guard does NOT
 * re-authenticate — that is the whole point: capability-gated sensitive
 * handlers resolve the session exactly once and hand the user here, instead of
 * paying a second full session lookup (+ `last_seen_at` write) per request.
 *
 * Handler pattern:
 *   const user = await requireCapability(req, db, 'users.manage')
 *   if (user instanceof Response) return user
 *   const stepUp = await requireStepUp(req, db, user)
 *   if (stepUp) return stepUp
 *   // …proceed, knowing the action has been re-authenticated.
 *
 * Exposed in addition to `requireCapability` (rather than baked in) because
 * not every capability-gated action is sensitive — listing users is gated
 * by `users.manage` but doesn't need step-up; deleting one does.
 */
export async function requireStepUp(
  req: Request,
  db: DbClient,
  user: AuthUser,
  options: RequireStepUpOptions = {},
): Promise<Response | null> {
  if ((options.policy ?? 'user') === 'user' && user.stepUpAuthMode === 'disabled') return null
  // Only the dispatcher can bind a verified, unexpired service grant to this Request.
  if (servicePrincipal(req)) return null
  const confirmedUntil = await browserStepUpExpiresAt(req, db)
  if (!confirmedUntil || !(confirmedUntil.getTime() > Date.now())) {
    return jsonResponse({ error: 'step_up_required' }, { status: 401 })
  }
  return null
}

async function browserStepUpExpiresAt(req: Request, db: DbClient): Promise<Date | null> {
  const hash = await getSessionHash(req)
  return hash ? getSessionStepUpExpiresAt(db, hash) : null
}
