/**
 * Broadcasts (`mail_broadcasts`): one email to many members, once.
 *
 *   draft → scheduled → sending → sent
 *             ↑ back to draft   ↕ paused → cancelled
 *
 * Only a draft can be edited, so what a member receives is exactly what was
 * reviewed. Every change of status is one conditional update: two people, or
 * two servers, cannot both make it.
 */
import { nanoid } from 'nanoid'
import {
  AudienceSchema,
  BroadcastTimingSchema,
  EVERYONE,
  type Audience,
  type Broadcast,
  type BroadcastStatus,
  type BroadcastSummary,
  type BroadcastTiming,
  type CampaignPurpose,
  type MailContent,
} from '@core/mail'
import { isoDate, isoDateOrNull, nowIso } from '@core/utils/isoDate'
import type { DbClient } from '../../db/client'
import { isJsonColumnReadable, readJsonColumn } from '../../db/jsonColumn'
import { readStoredContent } from './content'
import { broadcastStats, forgetCampaignStats, listCampaignStats, NO_STATS, recallDeliveries, skipPendingDeliveries } from './deliveries'

interface BroadcastRow {
  id: string
  name: string
  status: string
  content_json: unknown
  audience_json: unknown
  timing_json: unknown
  purpose: string
  revision: number
  send_at: Date | string | null
  started_at: Date | string | null
  finished_at: Date | string | null
  last_error: string | null
  updated_at: Date | string
}

const COLUMNS = `id, name, status, content_json, audience_json, timing_json, purpose, revision, send_at, started_at, finished_at, last_error, updated_at`
const STATUSES: readonly BroadcastStatus[] = ['draft', 'scheduled', 'sending', 'paused', 'sent', 'cancelled']
/** "Send now" waits this long, so that it can still be taken back. */
export const SEND_NOW_DELAY_MS = 10_000

export const UNREADABLE_BROADCAST = 'Its members or timing were saved by a newer version of Instatic and cannot be read here. Update, or make a new broadcast.'

export type StoredBroadcast = Omit<Broadcast, 'stats'> & {
  content: MailContent
  /** What is stored could not be read, and `audience` or `timing` stand in for it. It must not be sent. */
  unreadable: boolean
}

function toBroadcast(row: BroadcastRow): StoredBroadcast {
  const unreadable = !isJsonColumnReadable(AudienceSchema, row.audience_json) || !isJsonColumnReadable(BroadcastTimingSchema, row.timing_json)
  const content = readStoredContent(row.content_json)
  return {
    id: row.id,
    name: row.name,
    subject: content.subject,
    format: content.format,
    status: STATUSES.find((status) => status === row.status) ?? 'draft',
    timing: readJsonColumn(BroadcastTimingSchema, row.timing_json, { mode: 'now' }),
    sendAt: isoDateOrNull(row.send_at),
    startedAt: isoDateOrNull(row.started_at),
    finishedAt: isoDateOrNull(row.finished_at),
    lastError: unreadable ? UNREADABLE_BROADCAST : row.last_error,
    updatedAt: isoDate(row.updated_at),
    content,
    audience: readJsonColumn(AudienceSchema, row.audience_json, EVERYONE),
    purpose: row.purpose === 'service' ? 'service' : 'marketing',
    revision: Number(row.revision),
    unreadable,
  }
}

export async function listBroadcasts(db: DbClient): Promise<BroadcastSummary[]> {
  const { rows } = await db.unsafe<BroadcastRow>(`select ${COLUMNS} from mail_broadcasts order by updated_at desc, id`)
  const stats = await listCampaignStats(db)
  return rows.map((row) => {
    const { content: _content, audience: _audience, purpose: _purpose, revision: _revision, unreadable: _unreadable, ...summary } = toBroadcast(row)
    return { ...summary, stats: stats.get(row.id) ?? NO_STATS }
  })
}

/** A broadcast without its totals. */
export async function readBroadcast(db: DbClient, id: string): Promise<StoredBroadcast | null> {
  const { rows } = await db.unsafe<BroadcastRow>(
    `select ${COLUMNS} from mail_broadcasts where id = ${db.dialect === 'postgres' ? '$1' : '?'}`,
    [id],
  )
  return rows[0] ? toBroadcast(rows[0]) : null
}

export async function getBroadcast(db: DbClient, id: string): Promise<(StoredBroadcast & { stats: Broadcast['stats'] }) | null> {
  const broadcast = await readBroadcast(db, id)
  if (!broadcast) return null
  return { ...broadcast, stats: await broadcastStats(db, id) }
}

export async function createBroadcast(
  db: DbClient,
  input: { name: string; content: MailContent; audience: Audience; purpose?: CampaignPurpose; timing?: BroadcastTiming },
  actorUserId: string,
): Promise<string> {
  const id = nanoid()
  const now = nowIso()
  await db`
    insert into mail_broadcasts (id, name, content_json, audience_json, timing_json, purpose, created_by_user_id, created_at, updated_at)
    values (${id}, ${input.name.trim() || 'Untitled broadcast'}, ${input.content}, ${input.audience}, ${input.timing ?? { mode: 'now' }}, ${input.purpose ?? 'marketing'}, ${actorUserId}, ${now}, ${now})
  `
  return id
}

/** Save a draft. False when it is no longer one, or was saved by someone else since `revision`. */
export async function saveBroadcast(
  db: DbClient,
  id: string,
  input: { name: string; content: MailContent; audience: Audience; purpose: CampaignPurpose; timing: BroadcastTiming; revision: number },
): Promise<boolean> {
  const { rowCount } = await db`
    update mail_broadcasts
       set name = ${input.name.trim() || 'Untitled broadcast'}, content_json = ${input.content}, audience_json = ${input.audience},
           timing_json = ${input.timing}, purpose = ${input.purpose}, revision = revision + 1, updated_at = ${nowIso()}
     where id = ${id} and status = 'draft' and revision = ${input.revision}
  `
  return rowCount > 0
}

async function move(
  db: DbClient,
  id: string,
  from: 'sending' | 'sending or paused',
  to: BroadcastStatus,
  lastError: string | null = null,
): Promise<boolean> {
  const [first, second] = from === 'sending or paused' ? ['sending', 'paused'] : [from, from]
  const { rowCount } = await db`
    update mail_broadcasts set status = ${to}, last_error = ${lastError}, updated_at = ${nowIso()}
     where id = ${id} and status in (${first}, ${second})
  `
  return rowCount > 0
}

/** When a broadcast starts: at the chosen time, or in a moment. */
export function broadcastStart(timing: BroadcastTiming, now: number): number {
  const at = timing.mode === 'now' ? null : timing.at
  return at === null ? now + SEND_NOW_DELAY_MS : Date.parse(at)
}

/** Schedule the draft that was reviewed: `revision` is the one the owner had on screen. */
export async function scheduleBroadcast(db: DbClient, id: string, revision: number, sendAt: number): Promise<boolean> {
  const { rowCount } = await db`
    update mail_broadcasts
       set status = 'scheduled', send_at = ${new Date(sendAt).toISOString()}, last_error = null, updated_at = ${nowIso()}
     where id = ${id} and status = 'draft' and revision = ${revision}
  `
  return rowCount > 0
}

export async function unscheduleBroadcast(db: DbClient, id: string): Promise<boolean> {
  const { rowCount } = await db`
    update mail_broadcasts set status = 'draft', send_at = null, updated_at = ${nowIso()} where id = ${id} and status = 'scheduled'
  `
  return rowCount > 0
}

/** Stop sending for now. `reason` is given when the site did it by itself. */
export async function pauseBroadcast(db: DbClient, id: string, reason: string | null = null): Promise<boolean> {
  if (!(await move(db, id, 'sending', 'paused', reason))) return false
  await recallDeliveries(db, { column: 'broadcast_id', id })
  return true
}

/** Go on. What came back before counts no more: the owner has seen it and decided. */
export async function resumeBroadcast(db: DbClient, id: string): Promise<boolean> {
  const now = nowIso()
  const { rowCount } = await db`
    update mail_broadcasts set status = 'sending', last_error = null, resumed_at = ${now}, updated_at = ${now} where id = ${id} and status = 'paused'
  `
  return rowCount > 0
}

/** End it for good. Whoever has not been written to will not be. */
export async function stopBroadcast(db: DbClient, id: string): Promise<boolean> {
  if (!(await move(db, id, 'sending or paused', 'cancelled'))) return false
  await recallDeliveries(db, { column: 'broadcast_id', id })
  await skipPendingDeliveries(db, { column: 'broadcast_id', id }, 'the broadcast was stopped')
  await db`update mail_broadcasts set finished_at = ${nowIso()} where id = ${id}`
  return true
}

/** What still chooses its members by what they did with this broadcast, by name. Without it they would mean something else. */
export async function broadcastUsedBy(db: DbClient, id: string): Promise<string | null> {
  const { rows: broadcasts } = await db<{ name: string; audience_json: unknown }>`
    select name, audience_json from mail_broadcasts where id <> ${id} and status not in ('sent', 'cancelled')
  `
  const { rows: automations } = await db<{ name: string; audience_json: unknown; steps_json: unknown }>`
    select name, audience_json, steps_json from mail_automations
  `
  const uses = (stored: unknown) => (typeof stored === 'string' ? stored : JSON.stringify(stored)).includes(JSON.stringify(id))
  return broadcasts.find((row) => uses(row.audience_json))?.name
    ?? automations.find((row) => uses(row.audience_json) || uses(row.steps_json))?.name
    ?? null
}

/** Delete a broadcast that is not on its way, with its report. */
export async function deleteBroadcast(db: DbClient, id: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const { rowCount } = await tx`delete from mail_broadcasts where id = ${id} and status in ('draft', 'sent', 'cancelled')`
    if (rowCount === 0) return false
    await tx`delete from mail_links where owner_key = ${id}`
    await forgetCampaignStats(tx, id)
    return true
  })
}
