/**
 * When members are on the site: at most one row per member per clock hour
 * (`member_activity_hours`), kept for half a year. This is all smart timing
 * learns from. It holds no page, no address and no device.
 */
import type { DbClient } from '../db/client'
import { isoDate } from '@core/utils/isoDate'
import { sqlParameters } from './sqlParameters'

const HOUR_MS = 60 * 60 * 1000
const ACTIVITY_WINDOW_MS = 180 * 24 * HOUR_MS

export interface ActivityHour {
  /** Milliseconds since the epoch, on the hour. */
  at: number
  weight: number
}

/** Note that a member is here now. A second visit in the same hour changes nothing. */
export async function recordMemberActivity(db: DbClient, memberId: string, now: number): Promise<void> {
  const hour = new Date(Math.floor(now / HOUR_MS) * HOUR_MS).toISOString()
  await db`
    insert into member_activity_hours (member_id, hour_at, weight) values (${memberId}, ${hour}, 1)
    on conflict (member_id, hour_at) do nothing
  `
}

export async function pruneMemberActivity(db: DbClient, now: number): Promise<void> {
  await db`delete from member_activity_hours where hour_at < ${new Date(now - ACTIVITY_WINDOW_MS).toISOString()}`
}

/** The recorded hours of each of these members, by member id. */
export async function activityOfMembers(db: DbClient, memberIds: readonly string[], now: number): Promise<Map<string, ActivityHour[]>> {
  const byMember = new Map<string, ActivityHour[]>()
  if (memberIds.length === 0) return byMember
  const params = sqlParameters(db)
  const since = params.add(new Date(now - ACTIVITY_WINDOW_MS).toISOString())
  const { rows } = await db.unsafe<{ member_id: string; hour_at: Date | string; weight: number }>(
    `select member_id, hour_at, weight from member_activity_hours
      where hour_at >= ${since} and member_id in (${memberIds.map((id) => params.add(id)).join(', ')})`,
    params.values,
  )
  for (const row of rows) {
    const hours = byMember.get(row.member_id) ?? []
    hours.push({ at: Date.parse(isoDate(row.hour_at)), weight: Number(row.weight) })
    byMember.set(row.member_id, hours)
  }
  return byMember
}

/** Every member's activity together, one entry per clock hour. */
export async function activityOfSite(db: DbClient, now: number): Promise<ActivityHour[]> {
  const { rows } = await db<{ hour_at: Date | string; weight: number }>`
    select hour_at, sum(weight) as weight from member_activity_hours
     where hour_at >= ${new Date(now - ACTIVITY_WINDOW_MS).toISOString()}
     group by hour_at
  `
  return rows.map((row) => ({ at: Date.parse(isoDate(row.hour_at)), weight: Number(row.weight) }))
}
