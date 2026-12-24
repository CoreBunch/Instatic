/** What the broadcast, automation and campaign settings routes have in common. */
import { Type } from '@sinclair/typebox'
import type { DbClient } from '../../db/client'
import { jsonResponse } from '../../http'
import { campaignLinkOrigin } from '../../mail/campaigns/settings'
import { mailLinkOrigin } from '../../mail/linkOrigin'
import { createAuditEvent, type AuditAction } from '../../repositories/audit'
import type { AuthUser } from '../../repositories/users'
import { CMS_API_PREFIX, requestAuditContext } from './shared'

export const PREFIX = `${CMS_API_PREFIX}/mail`

export const notFound = (what: string) => jsonResponse({ error: `${what} not found` }, { status: 404 })
export const conflict = (message: string) => jsonResponse({ error: message }, { status: 409 })
export const refused = (message: string) => jsonResponse({ error: message }, { status: 422 })

/** The address emails' links can be built from: configured, this request's own on a local machine, or the one noted before. */
export async function linkOrigin(req: Request, db: DbClient): Promise<string | null> {
  return mailLinkOrigin(req) ?? (await campaignLinkOrigin(db))
}

export async function audit(req: Request, db: DbClient, user: AuthUser, action: AuditAction, id: string | undefined, name?: string): Promise<void> {
  await createAuditEvent(db, {
    actorUserId: user.id,
    action,
    targetType: action.startsWith('mail.automation') ? 'mail_automation' : action.startsWith('mail.broadcast') ? 'mail_broadcast' : 'mail',
    ...(id ? { targetId: id } : {}),
    ...(name ? { metadata: { name } } : {}),
    ...requestAuditContext(req),
  })
}

/** The version the owner had on screen. */
export const RevisionSchema = Type.Object({ revision: Type.Integer({ minimum: 1 }) }, { additionalProperties: false })

/** A name that still fits once it says that it is a copy. */
export const copyName = (name: string, what = 'copy') => `${name.slice(0, 120 - what.length - 3)} (${what})`
