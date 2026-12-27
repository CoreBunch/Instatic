/**
 * Which members a broadcast or an automation is for. The only place that
 * turns an audience into SQL: counting it, listing it for sending and
 * checking one member against it all use the same condition.
 */
import type { DbClient } from '../db/client'
import { jsonBooleanLiteral, jsonFieldTyped } from '../db/jsonExtract'
import type { Audience, AudienceCondition, AutomationTrigger, CampaignPurpose, ExclusionReason } from '@core/mail'
import { EXCLUSION_REASONS } from '@core/mail'
import { isoDate, nowIso } from '@core/utils/isoDate'
import { sqlParameters, type SqlParameters } from './sqlParameters'

const DAY_MS = 24 * 60 * 60 * 1000

/** What decides, apart from the audience, who may be written to. */
interface MailEligibility {
  /** `service` email is about the site or the member's own account and needs no consent. */
  purpose: CampaignPurpose
  includeUnasked: boolean
}

/** A profile field as trimmed text with its ASCII letters folded, the same on both databases. A checkbox reads as `yes` or `no`. */
function profileText(key: string, db: DbClient): string {
  const ticked = jsonFieldTyped('profile_json', key, db.dialect, 'boolean').sql
  const text = jsonFieldTyped('profile_json', key, db.dialect, 'text').sql
  return `coalesce(case when ${ticked} = ${jsonBooleanLiteral(true, db.dialect)} then 'yes' when ${ticked} = ${jsonBooleanLiteral(false, db.dialect)} then 'no' else lower(trim(${text})) end, '')`
}

const foldAscii = (value: string) => value.replace(/[A-Z]/g, (letter) => letter.toLowerCase())

/**
 * The databases fold only ASCII letters, so `česko` and `Česko` stay
 * different to them. The ways a value is usually written are all looked for:
 * as typed, in small letters, in capitals, and with a capital in front.
 */
function foldedSpellings(typed: string): string[] {
  const value = typed.trim()
  const small = value.toLowerCase()
  const titled = small.replace(/(^|[\s-])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase())
  return [...new Set([value, small, value.toUpperCase(), titled].map(foldAscii))]
}

function conditionSql(condition: AudienceCondition, params: SqlParameters, db: DbClient, now: number): string {
  const daysAgo = (days: number) => new Date(now - days * DAY_MS).toISOString()
  switch (condition.field) {
    case 'tag': {
      const tag = params.add(condition.tag)
      const at = params.add(new Date(now).toISOString())
      return `${condition.op === 'has' ? '' : 'not '}exists (select 1 from member_tags t
        where t.member_id = m.id and t.tag = ${tag} and (t.expires_at is null or t.expires_at > ${at}))`
    }
    case 'joined':
      return `m.created_at ${condition.op === 'within' ? '>=' : '<'} ${params.add(daysAgo(condition.days))}`
    case 'active': {
      const since = daysAgo(condition.days)
      const seen = `(coalesce(m.last_login_at, m.created_at) >= ${params.add(since)}
        or exists (select 1 from member_activity_hours a where a.member_id = m.id and a.hour_at >= ${params.add(since)}))`
      return condition.op === 'within' ? seen : `not ${seen}`
    }
    case 'profile': {
      const read = profileText(condition.key, db)
      const spellings = foldedSpellings(condition.value)
      const isOneOf = () => `${read} in (${spellings.map((value) => params.add(value)).join(', ')})`
      switch (condition.op) {
        case 'empty': return `${read} = ''`
        case 'notEmpty': return `${read} <> ''`
        case 'is': return isOneOf()
        case 'isNot': return `not ${isOneOf()}`
        case 'contains':
          // Nothing to look for finds nobody, rather than everybody.
          if (condition.value.trim() === '') return '1 = 0'
          // `%` and `_` mean something in LIKE; what is typed here is plain text.
          return `(${spellings.map((value) => `${read} like ${params.add(`%${value.replace(/[%_\\]/g, '\\$&')}%`)} escape '\\'`).join(' or ')})`
      }
      break
    }
    case 'broadcast': {
      // "Did not click" is about those who had something to click.
      const did = { received: 'd.sent_at is not null', notReceived: 'd.sent_at is not null', clicked: 'd.clicked_at is not null', notClicked: 'd.sent_at is not null and d.clicked_at is null' }[condition.op]
      return `${condition.op === 'notReceived' ? 'not ' : ''}exists (select 1 from mail_deliveries d
        where d.member_id = m.id and d.broadcast_id = ${params.add(condition.broadcastId)} and ${did})`
    }
  }
  throw new Error('unknown audience condition')
}

function audienceSql(audience: Audience, params: SqlParameters, db: DbClient, now: number): string {
  if (audience.conditions.length === 0) return '1 = 1'
  const parts = audience.conditions.map((condition) => `(${conditionSql(condition, params, db, now)})`)
  return `(${parts.join(audience.match === 'all' ? ' and ' : ' or ')})`
}

/** The reason a member is left out, as a SQL expression that is null for one who is not. */
function exclusionSql(eligibility: MailEligibility): string {
  const marketing = eligibility.purpose === 'marketing'
  const cases = [
    `when m.status <> 'active' then 'suspended'`,
    `when m.email_verified_at is null then 'unverified'`,
    `when m.id in (select s.member_id from mail_suppressions s where s.member_id is not null) then 'suppressed'`,
    ...(marketing ? [`when p.status = 'unsubscribed' then 'unsubscribed'`] : []),
    ...(marketing && !eligibility.includeUnasked ? [`when p.status is null then 'not_asked'`] : []),
  ]
  return `case ${cases.join(' ')} else null end`
}

const FROM = 'from members m left join mail_preferences p on p.member_id = m.id'

export async function countAudience(
  db: DbClient,
  audience: Audience,
  eligibility: MailEligibility,
  now: number,
): Promise<{ matched: number; eligible: number; excluded: Array<{ reason: ExclusionReason; count: number }> }> {
  const params = sqlParameters(db)
  const where = audienceSql(audience, params, db, now)
  const { rows } = await db.unsafe<{ reason: string | null; total: number }>(
    `select q.reason as reason, count(*) as total
       from (select ${exclusionSql(eligibility)} as reason ${FROM} where m.deleted_at is null and ${where}) q
      group by q.reason`,
    params.values,
  )
  const totals = new Map(rows.map((row) => [row.reason, Number(row.total)]))
  const excluded = EXCLUSION_REASONS.flatMap((reason) => {
    const count = totals.get(reason) ?? 0
    return count > 0 ? [{ reason, count }] : []
  })
  return { matched: [...totals.values()].reduce((sum, count) => sum + count, 0), eligible: totals.get(null) ?? 0, excluded }
}

export interface AudienceMember {
  id: string
  createdAt: number
}

/**
 * Subscribe the members of an audience who were never asked, because an
 * administrator says that they agreed. Exactly those `countAudience` reports
 * as `not_asked`: whoever said no stays unsubscribed.
 */
export async function subscribeUnasked(db: DbClient, audience: Audience, now: number): Promise<number> {
  const params = sqlParameters(db)
  const at = params.add(nowIso())
  const where = audienceSql(audience, params, db, now)
  const { rows } = await db.unsafe(
    `insert into mail_preferences (member_id, status, source, changed_at)
     select m.id, 'subscribed', 'admin', ${at} ${FROM}
      where m.deleted_at is null and ${where} and ${exclusionSql({ purpose: 'marketing', includeUnasked: false })} = 'not_asked'
     on conflict (member_id) do nothing
     returning member_id`,
    params.values,
  )
  return rows.length
}

/** One page of the members who will be written to, in id order. Pass the last id to get the next page. */
export async function listAudience(
  db: DbClient,
  audience: Audience,
  eligibility: MailEligibility,
  page: { after: string; limit: number; now: number },
): Promise<AudienceMember[]> {
  const params = sqlParameters(db)
  const where = audienceSql(audience, params, db, page.now)
  const { rows } = await db.unsafe<{ id: string; created_at: Date | string }>(
    `select m.id, m.created_at ${FROM}
      where m.deleted_at is null and ${where} and ${exclusionSql(eligibility)} is null and m.id > ${params.add(page.after)}
      order by m.id limit ${params.add(page.limit)}`,
    params.values,
  )
  return rows.map((row) => ({ id: row.id, createdAt: Date.parse(isoDate(row.created_at)) }))
}

/** Whether one member matches an audience right now, whatever they said about email. */
export async function memberMatchesAudience(db: DbClient, memberId: string, audience: Audience, now: number): Promise<boolean> {
  const params = sqlParameters(db)
  const where = audienceSql(audience, params, db, now)
  const { rows } = await db.unsafe(
    `select m.id from members m where m.deleted_at is null and ${where} and m.id = ${params.add(memberId)}`,
    params.values,
  )
  return rows.length > 0
}

/** Why a member may not be written to right now, or null when they may. */
export async function memberExclusion(
  db: DbClient,
  memberId: string,
  eligibility: MailEligibility,
): Promise<ExclusionReason | 'deleted' | null> {
  const params = sqlParameters(db)
  const { rows } = await db.unsafe<{ reason: string | null }>(
    `select ${exclusionSql(eligibility)} as reason ${FROM} where m.deleted_at is null and m.id = ${params.add(memberId)}`,
    params.values,
  )
  if (rows.length === 0) return 'deleted'
  return EXCLUSION_REASONS.find((reason) => reason === rows[0].reason) ?? null
}

/**
 * Members an automation takes in now: the trigger holds for them, they match
 * its conditions, and they have not been through it. `since` is when it was
 * switched on; null also takes in everyone the trigger already held for.
 */
export async function listAutomationEntrants(
  db: DbClient,
  automation: { id: string; trigger: AutomationTrigger; audience: Audience; exitTag: string | null; since: string | null; eligibility: MailEligibility },
  limit: number,
  now: number,
): Promise<string[]> {
  const params = sqlParameters(db)
  const since = automation.since
  const where: string[] = ['m.deleted_at is null']
  const { trigger } = automation
  switch (trigger.on) {
    case 'joined':
      // Joining is done when the address is confirmed, which may be a while after the form was sent.
      where.push('m.email_verified_at is not null')
      if (since) where.push(`m.email_verified_at >= ${params.add(since)}`)
      break
    case 'subscribed':
      // Agreeing is something the member does: an administrator who puts a whole list on record sets nothing off.
      where.push(`p.status = 'subscribed' and p.source <> 'admin'`)
      if (since) where.push(`p.changed_at >= ${params.add(since)}`)
      break
    case 'tagged': {
      const tag = params.add(trigger.tag)
      const at = params.add(nowIso())
      where.push(`exists (select 1 from member_tags t where t.member_id = m.id and t.tag = ${tag}
        and (t.expires_at is null or t.expires_at > ${at})${since ? ` and t.created_at >= ${params.add(since)}` : ''})`)
      break
    }
    case 'inactive':
      where.push(conditionSql({ field: 'active', op: 'notWithin', days: trigger.days }, params, db, now))
      // Only those who went quiet since: whoever had been away that long already is not new.
      if (since) where.push(conditionSql({ field: 'active', op: 'within', days: trigger.days }, params, db, Date.parse(since)))
      break
  }
  where.push(audienceSql(automation.audience, params, db, now))
  if (automation.exitTag !== null) where.push(conditionSql({ field: 'tag', op: 'hasNot', tag: automation.exitTag }, params, db, now))
  where.push(`${exclusionSql(automation.eligibility)} is null`)
  where.push(`not exists (select 1 from mail_automation_runs r where r.automation_id = ${params.add(automation.id)} and r.member_id = m.id)`)
  const { rows } = await db.unsafe<{ id: string }>(
    `select m.id ${FROM} where ${where.join(' and ')} order by m.id limit ${params.add(limit)}`,
    params.values,
  )
  return rows.map((row) => row.id)
}

/** The current addresses of these members. A deleted member has none. */
export async function memberAddresses(db: DbClient, memberIds: readonly string[]): Promise<Map<string, string>> {
  if (memberIds.length === 0) return new Map()
  const params = sqlParameters(db)
  const { rows } = await db.unsafe<{ id: string; email: string }>(
    `select id, email from members where deleted_at is null and id in (${memberIds.map((id) => params.add(id)).join(', ')})`,
    params.values,
  )
  return new Map(rows.map((row) => [row.id, row.email]))
}

/** Members by their answer about receiving email. Deleted members do not count. */
export async function countConsent(db: DbClient): Promise<{ subscribed: number; unsubscribed: number; unasked: number; suppressed: number }> {
  const { rows } = await db<{ status: string | null; total: number }>`
    select p.status as status, count(*) as total
      from members m left join mail_preferences p on p.member_id = m.id
     where m.deleted_at is null
     group by p.status
  `
  const { rows: suppressed } = await db<{ total: number }>`
    select count(distinct s.member_id) as total from mail_suppressions s join members m on m.id = s.member_id where m.deleted_at is null
  `
  const of = (status: string | null) => Number(rows.find((row) => row.status === status)?.total ?? 0)
  return { subscribed: of('subscribed'), unsubscribed: of('unsubscribed'), unasked: of(null), suppressed: Number(suppressed[0]?.total ?? 0) }
}

/** Every tag members hold now, with how many hold it, most first. */
export async function countActiveTags(db: DbClient): Promise<Array<{ tag: string; count: number }>> {
  const { rows } = await db<{ tag: string; total: number }>`
    select t.tag as tag, count(distinct t.member_id) as total
      from member_tags t join members m on m.id = t.member_id
     where m.deleted_at is null and (t.expires_at is null or t.expires_at > ${nowIso()})
     group by t.tag order by total desc, tag
  `
  return rows.map((row) => ({ tag: row.tag, count: Number(row.total) }))
}

export async function memberJoinedAt(db: DbClient, memberId: string): Promise<number | null> {
  const { rows } = await db<{ created_at: Date | string }>`select created_at from members where id = ${memberId} and deleted_at is null`
  return rows[0] ? Date.parse(isoDate(rows[0].created_at)) : null
}

export async function memberHoldsTag(db: DbClient, memberId: string, tag: string): Promise<boolean> {
  return memberMatchesAudience(db, memberId, { match: 'all', conditions: [{ field: 'tag', op: 'has', tag }] }, Date.now())
}

/** Members on their way through an automation who hold `tag` now. */
export async function runsHoldingTag(db: DbClient, automationId: string, tag: string): Promise<Array<{ id: string; memberId: string }>> {
  const { rows } = await db<{ id: string; member_id: string }>`
    select r.id, r.member_id from mail_automation_runs r
     where r.automation_id = ${automationId} and r.status = 'active'
       and exists (select 1 from member_tags t
                    where t.member_id = r.member_id and t.tag = ${tag} and (t.expires_at is null or t.expires_at > ${nowIso()}))
  `
  return rows.map((row) => ({ id: row.id, memberId: row.member_id }))
}
