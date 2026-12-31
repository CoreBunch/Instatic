import { nanoid } from 'nanoid'
import type { DbClient } from '../db/client'
import { Type, type Static } from '@core/utils/typeboxHelpers'
import { compiledCheck, compiledDecode } from '@core/utils/typeboxCompiler'

const AuditActionSchema = Type.Union([
  Type.Literal('login.success'),
  Type.Literal('login.failure'),
  Type.Literal('login.locked'),
  Type.Literal('login.unlocked'),
  Type.Literal('login.rate_limited'),
  Type.Literal('logout'),
  Type.Literal('user.create'),
  Type.Literal('user.invite'),
  Type.Literal('user.invite.accept'),
  Type.Literal('user.update'),
  Type.Literal('user.delete'),
  Type.Literal('user.suspend'),
  Type.Literal('password.change'),
  Type.Literal('password.reset.request'),
  Type.Literal('password.reset'),
  // Set by an operator with `bun run user:reset-password`; there is no actor.
  Type.Literal('password.reset.offline'),
  Type.Literal('role.create'),
  Type.Literal('role.update'),
  Type.Literal('role.delete'),
  Type.Literal('role.assign'),
  Type.Literal('data.table.create'),
  Type.Literal('data.table.update'),
  Type.Literal('data.table.delete'),
  Type.Literal('data.table.access'),
  Type.Literal('data.row.create'),
  Type.Literal('data.row.update'),
  Type.Literal('data.row.delete'),
  Type.Literal('data.row.publish'),
  Type.Literal('data.row.schedule'),
  Type.Literal('data.row.schedule.cancel'),
  Type.Literal('data.row.publishedAt'),
  Type.Literal('data.row.status'),
  Type.Literal('data.row.move'),
  Type.Literal('data.author.assign'),
  Type.Literal('publish'),
  // Branches — see `docs/features/branches.md`.
  Type.Literal('branch.create'),
  Type.Literal('branch.rename'),
  Type.Literal('branch.delete'),
  Type.Literal('branch.merge'),
  Type.Literal('branch.update'),
  Type.Literal('branch.merge.undo'),
  Type.Literal('branch.update.undo'),
  Type.Literal('branch.preview.share'),
  Type.Literal('branch.preview.revoke'),
  Type.Literal('branch.review.request'),
  Type.Literal('branch.review.withdraw'),
  Type.Literal('branch.review.decline'),
  Type.Literal('branch.review.comment'),
  Type.Literal('version.restore'),
  Type.Literal('plugin.install'),
  Type.Literal('plugin.update'),
  Type.Literal('plugin.enable'),
  Type.Literal('plugin.disable'),
  Type.Literal('plugin.delete'),
  Type.Literal('plugin.pack.install'),
  Type.Literal('staticDeploy.settings'),
  Type.Literal('staticDeploy.run'),
  Type.Literal('plugin.settings.update'),
  Type.Literal('mail.connector.create'),
  Type.Literal('mail.connector.delete'),
  Type.Literal('mail.connector.secret'),
  Type.Literal('mail.connector.speed'),
  Type.Literal('mail.defaults.update'),
  Type.Literal('mail.template.update'),
  Type.Literal('mail.template.reset'),
  Type.Literal('mail.campaigns.settings'),
  Type.Literal('mail.campaigns.test'),
  Type.Literal('mail.campaigns.subscribe'),
  Type.Literal('mail.broadcast.schedule'),
  Type.Literal('mail.broadcast.pause'),
  Type.Literal('mail.broadcast.resume'),
  Type.Literal('mail.broadcast.stop'),
  Type.Literal('mail.broadcast.delete'),
  Type.Literal('mail.automation.activate'),
  Type.Literal('mail.automation.pause'),
  Type.Literal('mail.automation.delete'),
  // Site members — see docs/features/members.md.
  Type.Literal('member.invite'),
  // A plugin gave an address an account (`api.cms.members.ensure`); metadata names the plugin.
  Type.Literal('member.create'),
  Type.Literal('member.suspend'),
  Type.Literal('member.unsuspend'),
  Type.Literal('member.signout'),
  Type.Literal('member.email.start'),
  Type.Literal('member.email.stop'),
  Type.Literal('member.email.allow'),
  // An administrator downloaded a member's data (GET /members/:id/export).
  Type.Literal('member.export'),
  Type.Literal('member.delete'),
  Type.Literal('member.tag.grant'),
  Type.Literal('member.tag.revoke'),
  Type.Literal('member.settings.update'),
  Type.Literal('member.app.create'),
  Type.Literal('member.app.delete'),
  Type.Literal('member.app.disconnect'),
  // AI runtime — see `docs/plans/2026-05-26-ai-runtime-rewrite.md` § Audit.
  Type.Literal('ai.credential.created'),
  Type.Literal('ai.credential.updated'),
  Type.Literal('ai.credential.deleted'),
  Type.Literal('ai.credential.tested'),
  Type.Literal('ai.default.updated'),
  Type.Literal('ai.default.cleared'),
  Type.Literal('ai.chat.started'),
  Type.Literal('ai.chat.completed'),
  Type.Literal('ai.chat.failed'),
  Type.Literal('service_account.created'),
  Type.Literal('service_account.authorized'),
  Type.Literal('service_account.renewed'),
  Type.Literal('service_account.revoked'),
  Type.Literal('ai.mcp_connector.created'),
  Type.Literal('ai.mcp_connector.revoked'),
])

const AuditMetadataSchema = Type.Record(
  Type.String(),
  Type.Union([Type.String(), Type.Number(), Type.Boolean(), Type.Null(), Type.Array(Type.String())]),
)

export type AuditAction = Static<typeof AuditActionSchema>
type AuditMetadata = Static<typeof AuditMetadataSchema>

interface AuditEventRow {
  id: string
  actor_user_id: string | null
  action: AuditAction
  target_type: string | null
  target_id: string | null
  metadata_json: unknown
  ip_address: string | null
  user_agent: string | null
  created_at: Date | string
}

interface AuditUserLabelRow {
  id: string
  email: string
  display_name: string
}

interface AuditRoleLabelRow {
  id: string
  name: string
}

interface AuditEventLabels {
  actorLabel: string | null
  targetLabel: string | null
  metadataLabels: Record<string, string>
}

interface AuditEvent {
  id: string
  actorUserId: string | null
  action: AuditAction
  targetType: string | null
  targetId: string | null
  metadata: AuditMetadata
  actorLabel: string | null
  targetLabel: string | null
  metadataLabels: Record<string, string>
  ipAddress: string | null
  userAgent: string | null
  createdAt: string
}

function normalizeMetadata(value: unknown): AuditMetadata {
  return compiledCheck(AuditMetadataSchema, value) ? compiledDecode(AuditMetadataSchema, value) : {}
}

function userAuditLabel(row: AuditUserLabelRow): string {
  return row.display_name.trim() || row.email || row.id
}

function metadataString(metadata: AuditMetadata, key: string): string | null {
  const value = metadata[key]
  return typeof value === 'string' && value.trim() ? value : null
}

function rowToAuditEvent(row: AuditEventRow, metadata: AuditMetadata, labels: AuditEventLabels): AuditEvent {
  return {
    id: row.id,
    actorUserId: row.actor_user_id,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    metadata,
    actorLabel: labels.actorLabel,
    targetLabel: labels.targetLabel,
    metadataLabels: labels.metadataLabels,
    ipAddress: row.ip_address,
    userAgent: row.user_agent,
    createdAt: new Date(row.created_at).toISOString(),
  }
}

async function auditLabelMaps(db: DbClient): Promise<{
  usersById: Map<string, string>
  rolesById: Map<string, string>
}> {
  const [usersResult, rolesResult] = await Promise.all([
    db<AuditUserLabelRow>`select id, email, display_name from users`,
    db<AuditRoleLabelRow>`select id, name from roles`,
  ])

  const usersById = new Map<string, string>()
  for (const row of usersResult.rows) {
    usersById.set(row.id, userAuditLabel(row))
  }

  const rolesById = new Map<string, string>()
  for (const row of rolesResult.rows) {
    rolesById.set(row.id, row.name)
  }

  return { usersById, rolesById }
}

function labelsForAuditEvent(
  row: AuditEventRow,
  metadata: AuditMetadata,
  maps: { usersById: Map<string, string>; rolesById: Map<string, string> },
): AuditEventLabels {
  const metadataLabels: Record<string, string> = {}
  const roleId = metadataString(metadata, 'roleId')
  if (roleId) {
    const roleLabel = maps.rolesById.get(roleId)
    if (roleLabel) metadataLabels.roleId = roleLabel
  }

  const actorLabel = row.actor_user_id ? maps.usersById.get(row.actor_user_id) ?? null : null
  const targetLabel = row.target_type === 'user' && row.target_id
    ? maps.usersById.get(row.target_id) ?? null
    : row.target_type === 'role' && row.target_id
      ? maps.rolesById.get(row.target_id) ?? metadataString(metadata, 'name') ?? metadataString(metadata, 'slug')
      : null

  return { actorLabel, targetLabel, metadataLabels }
}

export async function createAuditEvent(
  db: DbClient,
  input: {
    actorUserId: string | null
    action: AuditAction
    targetType?: string | null
    targetId?: string | null
    metadata?: AuditMetadata
    ipAddress?: string | null
    userAgent?: string | null
  },
): Promise<void> {
  await db`
    insert into audit_events (id, actor_user_id, action, target_type, target_id, metadata_json, ip_address, user_agent)
    values (
      ${nanoid()},
      ${input.actorUserId},
      ${input.action},
      ${input.targetType ?? null},
      ${input.targetId ?? null},
      ${input.metadata ?? {}},
      ${input.ipAddress ?? null},
      ${input.userAgent ?? null}
    )
  `
}

export async function listAuditEvents(db: DbClient, limit = 100): Promise<AuditEvent[]> {
  const { rows } = await db<AuditEventRow>`
    select id, actor_user_id, action, target_type, target_id, metadata_json, ip_address, user_agent, created_at
    from audit_events
    order by created_at desc
    limit ${limit}
  `
  const maps = await auditLabelMaps(db)
  return rows.map((row) => {
    const metadata = normalizeMetadata(row.metadata_json)
    return rowToAuditEvent(row, metadata, labelsForAuditEvent(row, metadata, maps))
  })
}
