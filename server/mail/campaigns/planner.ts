/**
 * Decides when each member's email leaves: right away, held for the quiet
 * hours, or at the hour they are usually on the site (`smartTiming.ts`).
 */
import type { CampaignSettings, TimingTier } from '@core/mail'
import type { DbClient } from '../../db/client'
import { activityOfMembers, activityOfSite } from '../../members/activityHours'
import { memberJoinedAt } from '../../members/audience'
import { quietHoursOf } from './settings'
import { afterQuietHours, memberPattern, sitePattern, smartSendTime, type SitePattern } from './smartTiming'

export type PlannedTiming = { mode: 'soon'; from: number } | { mode: 'smart'; from: number; windowHours: number }

export interface TimingPlanner {
  plan(memberId: string, timing: PlannedTiming): Promise<{ at: number; tier: TimingTier }>
  /** The same for many members at once. */
  planAll(
    members: ReadonlyArray<{ id: string; createdAt: number }>,
    timing: Extract<PlannedTiming, { mode: 'smart' }>,
  ): Promise<Map<string, { at: number; tier: TimingTier }>>
}

/** Adding up a large site's activity takes a second, and the answer hardly changes within the hour. */
const SITE_PATTERN_MS = 60 * 60 * 1000
const sitePatterns = new WeakMap<DbClient, { readAt: number; pattern: SitePattern }>()

async function readSitePattern(db: DbClient, now: number): Promise<SitePattern> {
  const known = sitePatterns.get(db)
  if (known && Math.abs(now - known.readAt) < SITE_PATTERN_MS) return known.pattern
  const pattern = sitePattern(await activityOfSite(db, now), now)
  sitePatterns.set(db, { readAt: now, pattern })
  return pattern
}

export function createTimingPlanner(db: DbClient, settings: CampaignSettings, now: number): TimingPlanner {
  const quiet = quietHoursOf(settings)
  const planner: TimingPlanner = {
    async planAll(members, timing) {
      const pattern = await readSitePattern(db, now)
      const hours = await activityOfMembers(db, members.map((member) => member.id), now)
      return new Map(
        members.map((member) => [
          member.id,
          smartSendTime(member.id, memberPattern({ createdAt: member.createdAt, hours: hours.get(member.id) ?? [] }, pattern, now), {
            from: timing.from,
            windowMs: timing.windowHours * 60 * 60 * 1000,
            quiet,
          }),
        ]),
      )
    },
    async plan(memberId, timing) {
      const soon = { at: afterQuietHours(timing.from, quiet), tier: 'fixed' as const }
      if (timing.mode === 'soon') return soon
      const createdAt = await memberJoinedAt(db, memberId)
      if (createdAt === null) return soon
      return (await planner.planAll([{ id: memberId, createdAt }], timing)).get(memberId) ?? soon
    },
  }
  return planner
}
