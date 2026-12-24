/**
 * `mail_deliveries`: one row per member a broadcast or an automation email is
 * for. It is planned (`pending`), handed to the mail queue (`queued`) and
 * ends `sent`, `failed` or `skipped`. A unique index per broadcast and member,
 * and per automation step and member, is what makes planning safe to repeat:
 * nobody is ever planned twice for the same email.
 */
import { nanoid } from 'nanoid'
import type { BroadcastReport, CampaignStats, Delivery, DeliveryStatus, TimingTier } from '@core/mail'
import { isoDate, isoDateOrNull, nowIso } from '@core/utils/isoDate'
import type { DbClient } from '../../db/client'
import { jsonField } from '../../db/jsonExtract'
import { memberAddresses } from '../../members/audience'
import { sqlParameters } from '../../members/sqlParameters'

export interface DeliveryRecord {
  id: string
  broadcastId: string | null
  automationId: string | null
  stepId: string | null
  memberId: string
  status: DeliveryStatus
  /** The address it went to, as `mail_suppressions` keeps it. */
  addressHash: string | null
  /** When its member said no to email through it. */
  unsubscribedAt: string | null
}

interface DeliveryRow {
  id: string
  broadcast_id: string | null
  automation_id: string | null
  step_id: string | null
  member_id: string
  status: string
  address_hash: string | null
  unsubscribed_at: Date | string | null
}

const STATUSES: readonly DeliveryStatus[] = ['pending', 'queued', 'sent', 'failed', 'skipped']
const TIERS: readonly TimingTier[] = ['fixed', 'personal', 'site']
const readStatus = (value: string): DeliveryStatus => STATUSES.find((status) => status === value) ?? 'failed'

function toRecord(row: DeliveryRow): DeliveryRecord {
  return {
    id: row.id,
    broadcastId: row.broadcast_id,
    automationId: row.automation_id,
    stepId: row.step_id,
    memberId: row.member_id,
    status: readStatus(row.status),
    addressHash: row.address_hash,
    unsubscribedAt: isoDateOrNull(row.unsubscribed_at),
  }
}

export interface PlannedDelivery {
  broadcastId?: string
  automationId?: string
  stepId?: string
  memberId: string
  sendAt: number
  tier: TimingTier
}

export async function planDeliveries(db: DbClient, planned: readonly PlannedDelivery[]): Promise<void> {
  if (planned.length === 0) return
  const now = nowIso()
  await db.transaction(async (tx) => {
    for (const delivery of planned) {
      await tx`
        insert into mail_deliveries (id, broadcast_id, automation_id, step_id, member_id, status, tier, send_at, created_at)
        values (
          ${nanoid()}, ${delivery.broadcastId ?? null}, ${delivery.automationId ?? null}, ${delivery.stepId ?? null},
          ${delivery.memberId}, 'pending', ${delivery.tier}, ${new Date(delivery.sendAt).toISOString()}, ${now}
        )
        on conflict do nothing
      `
    }
  })
}

export async function findDelivery(db: DbClient, id: string): Promise<DeliveryRecord | null> {
  const { rows } = await db<DeliveryRow>`
    select id, broadcast_id, automation_id, step_id, member_id, status, address_hash, unsubscribed_at from mail_deliveries where id = ${id}
  `
  return rows[0] ? toRecord(rows[0]) : null
}

/**
 * Deliveries whose time has come and whose campaign is running, oldest first.
 * What has to wait keeps its place and is not in the way of the others:
 * marketing while something it needs is missing, and in the quiet hours
 * everything but a broadcast whose time the owner chose.
 */
export async function listDueDeliveries(
  db: DbClient,
  now: number,
  limit: number,
  waiting: { marketing: boolean; quiet: boolean },
): Promise<DeliveryRecord[]> {
  const params = sqlParameters(db)
  const due = params.add(new Date(now).toISOString())
  const { rows } = await db.unsafe<DeliveryRow>(
    `select d.id, d.broadcast_id, d.automation_id, d.step_id, d.member_id, d.status, d.address_hash, d.unsubscribed_at
       from mail_deliveries d
       left join mail_broadcasts b on b.id = d.broadcast_id
       left join mail_automations a on a.id = d.automation_id
      where d.status = 'pending' and d.send_at <= ${due}
        and (b.status = 'sending' or a.status = 'active')
        ${waiting.marketing ? `and a.purpose = 'service'` : ''}
        ${waiting.quiet ? `and b.id is not null and ${jsonField('timing_json', 'mode', db.dialect).sql} <> 'smart'` : ''}
      order by d.send_at, d.id
      limit ${params.add(limit)}`,
    params.values,
  )
  return rows.map(toRecord)
}

/** The email of one automation step to one member, once it is planned. */
export async function findStepDelivery(db: DbClient, at: { automationId: string; stepId: string; memberId: string }): Promise<{ status: string } | null> {
  const { rows } = await db<{ status: string }>`
    select status from mail_deliveries where automation_id = ${at.automationId} and step_id = ${at.stepId} and member_id = ${at.memberId}
  `
  return rows[0] ?? null
}

/** Note the address an email is made out to, so that what comes back about it counts for that address. */
export async function noteDeliveryAddress(db: DbClient, id: string, addressHash: string): Promise<void> {
  await db`update mail_deliveries set address_hash = ${addressHash} where id = ${id} and (address_hash is null or address_hash <> ${addressHash})`
}

/** Take a planned delivery on. False when another worker has it, or its campaign was paused this moment. */
export async function claimDelivery(tx: DbClient, delivery: DeliveryRecord): Promise<boolean> {
  const { rowCount } = await tx`
    update mail_deliveries set status = 'queued'
     where id = ${delivery.id} and status = 'pending'
       and (
         exists (select 1 from mail_broadcasts b where b.id = ${delivery.broadcastId ?? ''} and b.status = 'sending')
         or exists (select 1 from mail_automations a where a.id = ${delivery.automationId ?? ''} and a.status = 'active')
       )
  `
  return rowCount > 0
}

/** What became of a delivery. One that was already sent stays sent. */
export async function settleDelivery(
  db: DbClient,
  id: string,
  outcome: { status: 'sent'; providerMessageId: string | null } | { status: 'failed' | 'skipped'; reason: string },
): Promise<void> {
  if (outcome.status === 'sent') {
    await db`
      update mail_deliveries
         set status = 'sent', reason = null, sent_at = coalesce(sent_at, ${nowIso()}),
             provider_message_id = coalesce(${outcome.providerMessageId}, provider_message_id)
       where id = ${id}
    `
  } else {
    await db`
      update mail_deliveries set status = ${outcome.status}, reason = ${outcome.reason} where id = ${id} and status <> 'sent'
    `
  }
  // The member waited at this step of an automation for it.
  await db`
    update mail_automation_runs set next_at = ${nowIso()}
     where status = 'active' and id in (
       select r.id from mail_deliveries d
         join mail_automation_runs r on r.automation_id = d.automation_id and r.member_id = d.member_id and r.step_id = d.step_id
        where d.id = ${id}
     )
  `
}

type Owner = { column: 'broadcast_id' | 'automation_id'; id: string }

/**
 * Take a campaign's emails that have not left out of the mail queue, back to
 * `pending`. One that is being handed over at this moment is let go.
 */
export async function recallDeliveries(db: DbClient, owner: Owner): Promise<void> {
  await db.transaction(async (tx) => {
    const params = sqlParameters(tx)
    const { rows } = await tx.unsafe<{ id: string; outbox_id: string; reference: string }>(
      `select q.id, q.outbox_id, q.reference from mail_queue q join mail_deliveries d on d.id = q.reference
        where q.source = 'campaign' and q.claimed_at is null and q.accepted_at is null and d.${owner.column} = ${params.add(owner.id)}`,
      params.values,
    )
    for (const row of rows) {
      const { rowCount } = await tx`delete from mail_queue where id = ${row.id} and claimed_at is null and accepted_at is null`
      if (rowCount === 0) continue
      await tx`delete from mail_outbox where id = ${row.outbox_id}`
      await tx`update mail_deliveries set status = 'pending' where id = ${row.reference} and status = 'queued'`
    }
  })
}

/** Give up on everything a campaign still had planned, for one member or for all. */
export async function skipPendingDeliveries(db: DbClient, owner: Owner, reason: string, memberId?: string): Promise<void> {
  const params = sqlParameters(db)
  await db.unsafe(
    `update mail_deliveries set status = 'skipped', reason = ${params.add(reason)}
      where status = 'pending' and ${owner.column} = ${params.add(owner.id)}${memberId ? ` and member_id = ${params.add(memberId)}` : ''}`,
    params.values,
  )
}

/** Put one email a worker has in hand back to `pending`: its campaign was paused meanwhile. If it was stopped, nothing comes back for it. */
export async function returnDelivery(db: DbClient, mail: { id: string; outboxId: string; reference: string }): Promise<void> {
  await db.transaction(async (tx) => {
    await tx`delete from mail_queue where id = ${mail.id} and accepted_at is null`
    await tx`delete from mail_outbox where id = ${mail.outboxId}`
    await tx`update mail_deliveries set status = 'pending' where id = ${mail.reference} and status = 'queued'`
    await tx`
      update mail_deliveries set status = 'skipped', reason = 'the broadcast was stopped'
       where id = ${mail.reference} and status = 'pending'
         and exists (select 1 from mail_broadcasts b where b.id = mail_deliveries.broadcast_id and b.status = 'cancelled')
    `
  })
}

/** What came back about a broadcast's emails, of those sent since `since`. */
export async function countReturns(db: DbClient, broadcastId: string, since: string): Promise<{ sent: number; bounced: number; complained: number }> {
  const { rows } = await db<{ sent: number; bounced: number; complained: number }>`
    select count(*) as sent, count(bounced_at) as bounced, count(complained_at) as complained
      from mail_deliveries where broadcast_id = ${broadcastId} and status = 'sent' and sent_at >= ${since}
  `
  return { sent: Number(rows[0]?.sent ?? 0), bounced: Number(rows[0]?.bounced ?? 0), complained: Number(rows[0]?.complained ?? 0) }
}

/** Take the one second chance of an email that was tried for a day in vain. False when it had it. */
export async function takeSecondChance(db: DbClient, id: string): Promise<boolean> {
  const { rowCount } = await db`update mail_deliveries set returned_at = ${nowIso()} where id = ${id} and returned_at is null`
  return rowCount > 0
}

export async function hasUnfinishedDeliveries(db: DbClient, broadcastId: string): Promise<boolean> {
  const { rows } = await db`
    select id from mail_deliveries where broadcast_id = ${broadcastId} and status in ('pending', 'queued') limit 1
  `
  return rows.length > 0
}

export const NO_STATS: CampaignStats = {
  recipients: 0, waiting: 0, sent: 0, failed: 0, skipped: 0, clicked: 0, bounced: 0, complained: 0, unsubscribed: 0, problems: 0,
}

/** Totals per broadcast, automation, or step of one automation. */
export async function campaignStats(
  db: DbClient,
  by: 'broadcast_id' | 'automation_id' | 'step_id',
  only?: Owner,
): Promise<Map<string, CampaignStats>> {
  const params = sqlParameters(db)
  const where = only ? `${only.column} = ${params.add(only.id)}` : `${by} is not null`
  const count = (condition: string) => `sum(case when ${condition} then 1 else 0 end)`
  const { rows } = await db.unsafe<Record<string, string | number>>(
    `select ${by} as owner, count(*) as recipients,
            ${count(`status in ('pending', 'queued')`)} as waiting, ${count(`status = 'sent'`)} as sent,
            ${count(`status = 'failed'`)} as failed, ${count(`status = 'skipped'`)} as skipped,
            ${count('clicked_at is not null')} as clicked, ${count('bounced_at is not null')} as bounced,
            ${count('complained_at is not null')} as complained, ${count('unsubscribed_at is not null')} as unsubscribed,
            ${count(DELIVERY_FILTERS.problems)} as problems
       from mail_deliveries where ${where} group by ${by}`,
    params.values,
  )
  return new Map(
    rows.map((row) => [
      String(row.owner),
      {
        recipients: Number(row.recipients), waiting: Number(row.waiting), sent: Number(row.sent), failed: Number(row.failed),
        skipped: Number(row.skipped), clicked: Number(row.clicked), bounced: Number(row.bounced),
        complained: Number(row.complained), unsubscribed: Number(row.unsubscribed), problems: Number(row.problems),
      },
    ]),
  )
}

// ─── What the recipient did ────────────────────────────────────────────────

/** A longer address still opens and counts as a click, but is not listed by itself: a database cannot keep them all apart. */
const LISTED_LINK_MAX = 2000

/** Note a click. The delivery and the link are each counted once per member. */
export async function recordClick(db: DbClient, deliveryId: string, url: string): Promise<DeliveryRecord | null> {
  const delivery = await findDelivery(db, deliveryId)
  if (!delivery) return null
  const now = nowIso()
  const ownerKey = delivery.broadcastId ?? `${delivery.automationId}:${delivery.stepId}`
  await db.transaction(async (tx) => {
    if (url.length <= LISTED_LINK_MAX) {
      await tx`insert into mail_links (id, owner_key, url, created_at) values (${nanoid()}, ${ownerKey}, ${url}, ${now}) on conflict (owner_key, url) do nothing`
      const { rows } = await tx<{ id: string }>`select id from mail_links where owner_key = ${ownerKey} and url = ${url}`
      if (rows[0]) {
        await tx`insert into mail_link_clicks (link_id, delivery_id, clicked_at) values (${rows[0].id}, ${deliveryId}, ${now}) on conflict (link_id, delivery_id) do nothing`
      }
    }
    await tx`update mail_deliveries set clicked_at = ${now} where id = ${deliveryId} and clicked_at is null`
  })
  return delivery
}

/** The first time is what stays on record, unless `again`: a member who had come back said no once more. */
export async function markDelivery(db: DbClient, id: string, what: 'bounced_at' | 'complained_at' | 'unsubscribed_at', again = false): Promise<void> {
  const params = sqlParameters(db)
  const once = again ? '' : ` and ${what} is null`
  await db.unsafe(`update mail_deliveries set ${what} = ${params.add(nowIso())} where id = ${params.add(id)}${once}`, params.values)
}

export async function findDeliveryByProviderId(db: DbClient, providerMessageId: string): Promise<DeliveryRecord | null> {
  const { rows } = await db<DeliveryRow>`
    select id, broadcast_id, automation_id, step_id, member_id, status, address_hash, unsubscribed_at
      from mail_deliveries where provider_message_id = ${providerMessageId}
  `
  return rows[0] ? toRecord(rows[0]) : null
}

// ─── The report ────────────────────────────────────────────────────────────

export const DELIVERY_FILTERS = {
  all: '1 = 1',
  waiting: `status in ('pending', 'queued')`,
  sent: `status = 'sent'`,
  clicked: 'clicked_at is not null',
  unsubscribed: 'unsubscribed_at is not null',
  problems: `(status in ('failed', 'skipped') or bounced_at is not null or complained_at is not null)`,
} as const
export type DeliveryFilter = keyof typeof DELIVERY_FILTERS
const REPORT_PAGE_SIZE = 50

type ReportRow = DeliveryRow & {
  reason: string | null
  tier: string
  send_at: Date | string
  sent_at: Date | string | null
  clicked_at: Date | string | null
  bounced_at: Date | string | null
  complained_at: Date | string | null
  unsubscribed_at: Date | string | null
}

export async function broadcastReport(
  db: DbClient,
  broadcastId: string,
  filter: DeliveryFilter,
  offset: number,
): Promise<Omit<BroadcastReport, 'providerReports'>> {
  const params = sqlParameters(db)
  const where = `broadcast_id = ${params.add(broadcastId)} and ${DELIVERY_FILTERS[filter]}`
  const { rows: total } = await db.unsafe<{ total: number }>(`select count(*) as total from mail_deliveries where ${where}`, params.values)
  const { rows } = await db.unsafe<ReportRow>(
    `select id, broadcast_id, automation_id, step_id, member_id, status, reason, tier, send_at, sent_at,
            clicked_at, bounced_at, complained_at, unsubscribed_at
       from mail_deliveries where ${where} order by coalesce(sent_at, send_at) desc, id limit ${REPORT_PAGE_SIZE} offset ${params.add(offset)}`,
    params.values,
  )
  const addresses = await memberAddresses(db, rows.map((row) => row.member_id))
  const deliveries: Delivery[] = rows.map((row) => ({
    id: row.id,
    memberId: row.member_id,
    email: addresses.get(row.member_id) ?? 'Deleted member',
    status: readStatus(row.status),
    reason: row.reason,
    tier: TIERS.find((tier) => tier === row.tier) ?? 'fixed',
    sendAt: isoDate(row.send_at),
    sentAt: isoDateOrNull(row.sent_at),
    clickedAt: isoDateOrNull(row.clicked_at),
    bouncedAt: isoDateOrNull(row.bounced_at),
    complainedAt: isoDateOrNull(row.complained_at),
    unsubscribedAt: isoDateOrNull(row.unsubscribed_at),
  }))
  const { rows: links } = await db<{ url: string; members: number }>`
    select l.url as url, count(*) as members
      from mail_links l join mail_link_clicks c on c.link_id = l.id
     where l.owner_key = ${broadcastId} group by l.url order by members desc, l.url limit 50
  `
  const hourParams = sqlParameters(db)
  const at = 'coalesce(sent_at, send_at)'
  const hour = db.dialect === 'postgres' ? `to_char(${at} at time zone 'UTC', 'YYYY-MM-DD"T"HH24')` : `substr(${at}, 1, 13)`
  const { rows: hours } = await db.unsafe<{ hour: string; sent: number; planned: number }>(
    `select ${hour} as hour, sum(case when status = 'sent' then 1 else 0 end) as sent, sum(case when status = 'sent' then 0 else 1 end) as planned
       from mail_deliveries where broadcast_id = ${hourParams.add(broadcastId)} and status in ('pending', 'queued', 'sent')
      group by 1 order by 1`,
    hourParams.values,
  )
  return {
    deliveries,
    matching: Number(total[0]?.total ?? 0),
    links: links.map((link) => ({ url: link.url, members: Number(link.members) })),
    hours: hours.map((row) => ({ at: `${row.hour}:00:00.000Z`, sent: Number(row.sent), planned: Number(row.planned) })),
  }
}

/** Every broadcast and automation email this member was sent and what they did with it, for their own download. */
export async function listMemberDeliveries(db: DbClient, memberId: string): Promise<Array<{ name: string; sentAt: string | null; clickedAt: string | null; unsubscribedAt: string | null }>> {
  const { rows } = await db<{ name: string; sent_at: Date | string | null; clicked_at: Date | string | null; unsubscribed_at: Date | string | null }>`
    select coalesce(b.name, a.name) as name, d.sent_at, d.clicked_at, d.unsubscribed_at
      from mail_deliveries d
      left join mail_broadcasts b on b.id = d.broadcast_id
      left join mail_automations a on a.id = d.automation_id
     where d.member_id = ${memberId} and d.status = 'sent'
     order by d.sent_at, d.id
  `
  return rows.map((row) => ({ name: row.name, sentAt: isoDateOrNull(row.sent_at), clickedAt: isoDateOrNull(row.clicked_at), unsubscribedAt: isoDateOrNull(row.unsubscribed_at) }))
}
