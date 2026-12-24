/**
 * The last thirty days of campaigns, day by day in the site's time zone:
 * what the charts above the lists of broadcasts and automations draw.
 *
 * Emails and clicks count the same emails, those sent in these days, so the
 * two can be divided. A click is on the day it was made.
 */
import { CAMPAIGN_HISTORY_DAYS, type CampaignHistory, type CampaignHistoryDay } from '@core/mail'
import type { DbClient } from '../../db/client'
import { sqlParameters } from '../../members/sqlParameters'

const DAY = 24 * 60 * 60 * 1000
/** An email leaves later than planned when its broadcast was paused. This far back the planned time is searched, by index. */
const LATE = 45 * DAY

type Counts = Omit<CampaignHistoryDay, 'date'>
const NONE: Counts = { subscribed: 0, broadcastsSent: 0, broadcastsClicked: 0, automationsSent: 0, automationsClicked: 0, automationsStarted: 0 }

export async function campaignHistory(db: DbClient, timeZone: string, now: number): Promise<CampaignHistory> {
  const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
  const dayOf = (at: number) => dayFormat.format(at)
  // From noon, so that a day of 23 or 25 hours is neither skipped nor counted twice.
  const [year, month, day] = dayOf(now).split('-').map(Number)
  const noon = Date.UTC(year, month - 1, day, 12)
  const days = new Map<string, Counts>()
  for (let back = CAMPAIGN_HISTORY_DAYS - 1; back >= 0; back--) days.set(new Date(noon - back * DAY).toISOString().slice(0, 10), { ...NONE })

  // One day more than is drawn: the first day starts earlier in UTC in some time zones.
  const sinceAt = now - (CAMPAIGN_HISTORY_DAYS + 1) * DAY
  const since = new Date(sinceAt).toISOString()
  const firstDay = [...days.keys()][0]
  const add = (hour: string, key: keyof Counts, count: number) => {
    const counts = days.get(dayOf(Date.parse(`${hour}:00:00.000Z`)))
    if (counts) counts[key] += count
  }
  const hourOf = (column: string) => (db.dialect === 'postgres' ? `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24')` : `substr(${column}, 1, 13)`)

  const emailParams = sqlParameters(db)
  const { rows: emails } = await db.unsafe<{ broadcast: number; sent_hour: string; clicked_hour: string | null; count: number }>(
    `select case when broadcast_id is null then 0 else 1 end as broadcast, ${hourOf('sent_at')} as sent_hour, ${hourOf('clicked_at')} as clicked_hour, count(*) as count
       from mail_deliveries where status = 'sent' and send_at >= ${emailParams.add(new Date(sinceAt - LATE).toISOString())} and sent_at >= ${emailParams.add(since)}
      group by 1, 2, 3`,
    emailParams.values,
  )
  for (const row of emails) {
    if (dayOf(Date.parse(`${row.sent_hour}:00:00.000Z`)) < firstDay) continue
    const broadcast = Number(row.broadcast) === 1
    add(row.sent_hour, broadcast ? 'broadcastsSent' : 'automationsSent', Number(row.count))
    if (row.clicked_hour) add(row.clicked_hour, broadcast ? 'broadcastsClicked' : 'automationsClicked', Number(row.count))
  }

  const answerParams = sqlParameters(db)
  const { rows: answers } = await db.unsafe<{ hour: string; count: number }>(
    `select ${hourOf('changed_at')} as hour, count(*) as count from mail_preferences where status = 'subscribed' and changed_at >= ${answerParams.add(since)} group by 1`,
    answerParams.values,
  )
  for (const row of answers) add(row.hour, 'subscribed', Number(row.count))

  const runParams = sqlParameters(db)
  const { rows: runs } = await db.unsafe<{ hour: string; count: number }>(
    `select ${hourOf('created_at')} as hour, count(*) as count from mail_automation_runs where created_at >= ${runParams.add(since)} group by 1`,
    runParams.values,
  )
  for (const row of runs) add(row.hour, 'automationsStarted', Number(row.count))

  return [...days].map(([date, counts]) => ({ date, ...counts }))
}
