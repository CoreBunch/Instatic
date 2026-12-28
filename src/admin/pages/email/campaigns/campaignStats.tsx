/** The numbers above the lists of broadcasts and automations, drawn from the last thirty days. */
import { Bars, StackedBar } from '@ui/components/charts'
import { CAMPAIGN_HISTORY_DAYS, type AutomationSummary, type CampaignHistory, type CampaignHistoryDay, type CampaignOverview } from '@core/mail'
import { percent, plural } from './labels'
import { StatTiles, type StatTile } from './StatTiles'

const PERIOD = `Last ${CAMPAIGN_HISTORY_DAYS} days`
const CHART_HEIGHT = 44
type Series = Exclude<keyof CampaignHistoryDay, 'date'>

const totalOf = (history: CampaignHistory, key: Series) => history.reduce((sum, day) => sum + day[key], 0)

function dayLabel(date: string): string {
  const [year, month, day] = date.split('-').map(Number)
  return new Date(year, month - 1, day).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

/** One bar per day. */
function days(history: CampaignHistory, key: Series, tint: string, one: string, many?: string) {
  return (
    <Bars
      data={history.map((day) => day[key])}
      labels={history.map((day) => `${dayLabel(day.date)}: ${plural(day[key], one, many)}`)}
      accentIndexes={history.flatMap((day, index) => (day[key] > 0 ? [index] : []))}
      tint={tint}
      height={CHART_HEIGHT}
    />
  )
}

function sentAndClicked(history: CampaignHistory, sentKey: Series, clickedKey: Series): StatTile[] {
  const sent = totalOf(history, sentKey)
  const clicked = totalOf(history, clickedKey)
  return [
    { label: 'Emails sent', value: sent.toLocaleString(), hint: PERIOD, chart: days(history, sentKey, 'var(--accent-3)', 'email') },
    { label: 'Clicked', value: percent(clicked, sent), hint: sent > 0 ? `${plural(clicked, 'click')} on those emails` : 'Of the emails sent', chart: days(history, clickedKey, 'var(--accent-4)', 'click') },
  ]
}

export function BroadcastStats({ overview, history }: { overview: CampaignOverview; history: CampaignHistory }) {
  const { consent } = overview
  const joined = totalOf(history, 'subscribed')
  return (
    <StatTiles
      label="Your members and broadcasts"
      tiles={[
        {
          label: 'Receive email', value: overview.reach.toLocaleString(),
          hint: joined > 0 ? `${joined.toLocaleString()} said yes in the last ${CAMPAIGN_HISTORY_DAYS} days` : 'Can be written to right now',
          chart: days(history, 'subscribed', 'var(--accent-1)', 'said yes', 'said yes'),
        },
        {
          label: 'All members', value: (consent.subscribed + consent.unasked + consent.unsubscribed).toLocaleString(),
          hint: consent.suppressed > 0 ? `${plural(consent.suppressed, 'address', 'addresses')} bounced or marked you as spam` : 'By what they said about email',
          chart: (
            <StackedBar
              total={Math.max(1, consent.subscribed + consent.unasked + consent.unsubscribed)}
              formatValue={(value) => value.toLocaleString()}
              segments={[
                { label: 'Yes', value: consent.subscribed, color: 'var(--accent-1)' },
                { label: 'Not asked', value: consent.unasked, color: 'var(--text-subtle)' },
                { label: 'No', value: consent.unsubscribed, color: 'var(--accent-4)' },
              ]}
            />
          ),
        },
        ...sentAndClicked(history, 'broadcastsSent', 'broadcastsClicked'),
      ]}
    />
  )
}

export function AutomationStats({ automations, history }: { automations: readonly AutomationSummary[]; history: CampaignHistory }) {
  const members = { active: 0, finished: 0, left: 0 }
  for (const item of automations) {
    members.active += item.members.active
    members.finished += item.members.finished
    members.left += item.members.left
  }
  const all = members.active + members.finished + members.left
  return (
    <StatTiles
      label="Your automations"
      tiles={[
        { label: 'Started', value: totalOf(history, 'automationsStarted').toLocaleString(), hint: PERIOD, chart: days(history, 'automationsStarted', 'var(--accent-7)', 'member') },
        {
          label: 'In one now', value: members.active.toLocaleString(), hint: `${plural(all, 'start')} so far`,
          chart: (
            <StackedBar
              total={Math.max(1, all)}
              formatValue={(value) => value.toLocaleString()}
              segments={[
                { label: 'In it', value: members.active, color: 'var(--accent-7)' },
                { label: 'Finished', value: members.finished, color: 'var(--accent-1)' },
                { label: 'Left early', value: members.left, color: 'var(--text-subtle)' },
              ]}
            />
          ),
        },
        ...sentAndClicked(history, 'automationsSent', 'automationsClicked'),
      ]}
    />
  )
}
