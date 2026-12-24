import { describe, expect, it } from 'bun:test'
import { afterQuietHours, isQuiet, memberPattern, sitePattern, smartSendTime } from '../../../server/mail/campaigns/smartTiming'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const NOW = Date.parse('2026-12-10T10:20:00Z')
const NONE = { from: 0, to: 0, timeZone: 'UTC' }
/** One visit a day at this UTC hour for `days` days, starting yesterday. */
const visits = (hour: number, days: number, weight = 1) =>
  Array.from({ length: days }, (_, index) => ({ at: Date.parse('2026-12-09T00:00:00Z') - index * DAY + hour * HOUR, weight }))
const send = (pattern: ReturnType<typeof memberPattern>, quiet = NONE) =>
  smartSendTime('member-1', pattern, { from: NOW, windowMs: DAY, quiet })
const hourOf = (at: number) => new Date(at).getUTCHours()

describe('smart timing', () => {
  const site = sitePattern(visits(18, 40, 5), NOW)

  it('gives a regular their own hour, whatever the site does', () => {
    const result = send(memberPattern({ createdAt: NOW - 90 * DAY, hours: visits(7, 20) }, site, NOW))
    expect([hourOf(result.at), result.tier]).toEqual([7, 'personal'])
    expect(result.at).toBeGreaterThanOrEqual(NOW)
    expect(result.at).toBeLessThan(NOW + DAY)
  })

  it('gives someone who came once the hour the site is busiest', () => {
    const result = send(memberPattern({ createdAt: NOW - 90 * DAY, hours: visits(3, 1) }, site, NOW))
    expect([hourOf(result.at), result.tier]).toEqual([18, 'site'])
  })

  it('uses the chosen time when nothing is known, and says so', () => {
    const quietSite = sitePattern(visits(18, 3), NOW)
    expect(quietSite.shares).toBeNull()
    expect(send(memberPattern({ createdAt: NOW - DAY, hours: [] }, quietSite, NOW))).toEqual({ at: NOW, tier: 'fixed' })
  })

  it('forgets: a habit from last month beats one from half a year ago', () => {
    const old = visits(5, 20).map((hour) => ({ ...hour, at: hour.at - 150 * DAY }))
    expect(hourOf(send(memberPattern({ createdAt: 0, hours: [...old, ...visits(20, 10)] }, site, NOW)).at)).toBe(20)
  })

  it('lands on the same moment every time for the same member', () => {
    const pattern = memberPattern({ createdAt: 0, hours: visits(7, 20) }, site, NOW)
    expect(send(pattern)).toEqual(send(pattern))
  })

  it('never picks a quiet hour, also across midnight and in another zone', () => {
    const quiet = { from: 22, to: 9, timeZone: 'Europe/Prague' }
    const result = send(memberPattern({ createdAt: 0, hours: visits(7, 20) }, site, NOW), quiet)
    expect(isQuiet(result.at, quiet)).toBe(false)
    // 07:00 UTC is 08:00 in Prague, quiet; the hour beside it is the next best.
    expect(hourOf(result.at)).toBe(8)
    expect(afterQuietHours(Date.parse('2026-12-10T22:30:00Z'), quiet)).toBe(Date.parse('2026-12-11T08:00:00Z'))
  })
})
