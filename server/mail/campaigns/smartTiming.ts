/**
 * Smart timing: which hour of the day a member is most likely to be on the
 * site, learned from the hours they were there before.
 *
 * It is a histogram, not a prediction. Each recorded hour counts for its hour
 * of the day, less the older it is (half every 45 days), and is spread a
 * little over the hours beside it. A member's own pattern is mixed with the
 * whole site's until there is enough of it, so someone who came twice gets
 * the site's busiest hour and a regular gets their own. A member nobody knows
 * anything about gets the hour they signed up at as a hint, and on a site
 * with no pattern yet everyone gets the time the owner chose.
 *
 * Hours are UTC throughout. Someone who reads the site at eight in the
 * morning in Tokyo does so at the same UTC hour every day, so their time zone
 * never has to be known.
 */
import type { TimingTier } from '@core/mail'
import type { ActivityHour } from '../../members/activityHours'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const HALF_LIFE_MS = 45 * DAY_MS
/** A member's own pattern weighs as much as the site's from this much activity on. */
const SITE_WEIGHT = 5
/** From this many different days on, a member's hour is called their own. */
const PERSONAL_DAYS = 5
/** Below this much activity on the whole site there is no pattern to speak of. */
const SITE_MINIMUM = 30
/** Signing up is a visit too, but a one-off: it counts for half. */
const JOINED_WEIGHT = 0.5

type HourHistogram = readonly number[]

/** Activity by hour of the day (0–23, UTC), recent hours counting for more. */
function histogram(hours: readonly ActivityHour[], now: number): { byHour: number[]; total: number } {
  const byHour = new Array<number>(24).fill(0)
  let total = 0
  for (const { at, weight } of hours) {
    const value = weight * 0.5 ** (Math.max(0, now - at) / HALF_LIFE_MS)
    byHour[new Date(at).getUTCHours()] += value
    total += value
  }
  // A quarter spills into each neighbour: someone who comes "around nine" is there at eight and ten.
  return { byHour: byHour.map((value, hour) => value * 0.5 + (byHour[(hour + 23) % 24] + byHour[(hour + 1) % 24]) * 0.25), total }
}

export interface SitePattern {
  /** Shares of the day, adding up to one. Null when too little is known. */
  shares: HourHistogram | null
}

export function sitePattern(hours: readonly ActivityHour[], now: number): SitePattern {
  const { byHour, total } = histogram(hours, now)
  return { shares: total >= SITE_MINIMUM ? byHour.map((value) => value / total) : null }
}

/** How good each hour of the day is for one member, and where that comes from. Null when nothing is known. */
export function memberPattern(
  member: { createdAt: number; hours: readonly ActivityHour[] },
  site: SitePattern,
  now: number,
): { scores: HourHistogram; tier: Exclude<TimingTier, 'fixed'> } | null {
  const own = histogram([...member.hours, { at: member.createdAt, weight: JOINED_WEIGHT }], now)
  const days = new Set(member.hours.map((hour) => Math.floor(hour.at / DAY_MS))).size
  const personal = days >= PERSONAL_DAYS
  if (!personal && !site.shares) return null
  const shares = site.shares ?? new Array<number>(24).fill(1 / 24)
  const scores = own.byHour.map((value, hour) => (value + SITE_WEIGHT * shares[hour]) / (own.total + SITE_WEIGHT))
  return { scores, tier: personal ? 'personal' : 'site' }
}

export interface QuietHours {
  /** Hours of the day in `timeZone`. Equal means none. */
  from: number
  to: number
  timeZone: string
}

const formatters = new Map<string, Intl.DateTimeFormat>()
/** Every offset is a multiple of a quarter hour, so one answer holds for the quarter. Planning a large broadcast asks for the same few a million times. */
const QUARTER_MS = 15 * 60 * 1000
const knownHours = new Map<string, number>()
function hourIn(timeZone: string, at: number): number {
  const key = `${timeZone} ${Math.floor(at / QUARTER_MS)}`
  let hour = knownHours.get(key)
  if (hour === undefined) {
    if (knownHours.size > 5000) knownHours.clear()
    knownHours.set(key, (hour = readHour(timeZone, at)))
  }
  return hour
}

function readHour(timeZone: string, at: number): number {
  let formatter = formatters.get(timeZone)
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' })
    } catch (_err) {
      // A zone this server does not know: UTC is still a rule everyone can check.
      formatter = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', hour: '2-digit', hourCycle: 'h23' })
    }
    formatters.set(timeZone, formatter)
  }
  return Number(formatter.format(at))
}

export function isQuiet(at: number, quiet: QuietHours): boolean {
  if (quiet.from === quiet.to) return false
  const hour = hourIn(quiet.timeZone, at)
  return quiet.from < quiet.to ? hour >= quiet.from && hour < quiet.to : hour >= quiet.from || hour < quiet.to
}

/** The first moment from `at` on that is not in the quiet hours. */
export function afterQuietHours(at: number, quiet: QuietHours): number {
  let moment = at
  for (let step = 0; step < 30 && isQuiet(moment, quiet); step += 1) moment = (Math.floor(moment / HOUR_MS) + 1) * HOUR_MS
  return moment
}

/** A steady number in [0, 1) out of an id: the same member always lands on the same minute. */
function spread(id: string): number {
  let hash = 2166136261
  for (let index = 0; index < id.length; index += 1) hash = Math.imul(hash ^ id.charCodeAt(index), 16777619)
  return (hash >>> 0) / 2 ** 32
}

/**
 * When to write to one member: their best hour between `from` and `windowMs`
 * later that is not quiet, a little spread out within the hour so that a
 * thousand emails do not leave in the same second.
 */
export function smartSendTime(
  memberId: string,
  pattern: { scores: HourHistogram; tier: Exclude<TimingTier, 'fixed'> } | null,
  window: { from: number; windowMs: number; quiet: QuietHours },
): { at: number; tier: TimingTier } {
  if (!pattern) return { at: afterQuietHours(window.from, window.quiet), tier: 'fixed' }
  let best: { at: number; score: number } | null = null
  const end = window.from + window.windowMs
  for (let hour = Math.floor(window.from / HOUR_MS) * HOUR_MS; hour < end; hour += HOUR_MS) {
    // Spread over the first half hour, which leaves the queue time to carry it within the hour.
    const at = Math.max(window.from, hour + Math.floor(spread(memberId) * 30 * 60 * 1000))
    if (at >= end || at >= hour + HOUR_MS || isQuiet(at, window.quiet)) continue
    const score = pattern.scores[new Date(hour).getUTCHours()]
    if (!best || score > best.score + 1e-9) best = { at, score }
  }
  return best ? { at: best.at, tier: pattern.tier } : { at: afterQuietHours(window.from, window.quiet), tier: 'fixed' }
}
