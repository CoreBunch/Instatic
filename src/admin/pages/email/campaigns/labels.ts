/** Campaign data in words: the same sentence wherever the same thing is shown. */
import type {
  Audience,
  AudienceCondition,
  AutomationStatus,
  AutomationTrigger,
  BroadcastStatus,
  BroadcastSummary,
  BroadcastTiming,
  CampaignPurpose,
  CampaignStats,
  DeliveryStatus,
} from '@core/mail'

export type Tone = 'success' | 'warning' | 'danger' | 'neutral' | 'info'

export interface StatusLabel {
  label: string
  tone: Tone
}

const BROADCAST_STATUS: Record<BroadcastStatus, StatusLabel> = {
  draft: { label: 'Draft', tone: 'neutral' },
  scheduled: { label: 'Scheduled', tone: 'info' },
  sending: { label: 'Sending', tone: 'info' },
  paused: { label: 'Paused', tone: 'warning' },
  sent: { label: 'Sent', tone: 'success' },
  cancelled: { label: 'Stopped', tone: 'neutral' },
}

const AUTOMATION_STATUS: Record<AutomationStatus, StatusLabel> = {
  draft: { label: 'Draft', tone: 'neutral' },
  active: { label: 'On', tone: 'success' },
  paused: { label: 'Paused', tone: 'warning' },
}

/** Paused by its owner is a choice; paused by itself is a problem to look at. */
const needsLook = <S extends string>(item: { status: S; lastError: string | null }, label: StatusLabel): StatusLabel =>
  item.status === 'paused' && item.lastError !== null ? { ...label, tone: 'danger' } : label

export const broadcastStatus = (item: { status: BroadcastStatus; lastError: string | null }) => needsLook(item, BROADCAST_STATUS[item.status])
export const automationStatus = (item: { status: AutomationStatus; lastError: string | null }) => needsLook(item, AUTOMATION_STATUS[item.status])

export const DELIVERY_STATUS: Record<DeliveryStatus, StatusLabel> = {
  pending: { label: 'Waiting', tone: 'neutral' },
  queued: { label: 'Being sent', tone: 'neutral' },
  sent: { label: 'Sent', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  skipped: { label: 'Not sent', tone: 'warning' },
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`
}

/** A share of the emails sent, or a dash when none were. */
export const share = (part: number, stats: CampaignStats): string => percent(part, stats.sent)

export function percent(part: number, whole: number): string {
  if (whole === 0) return '–'
  const value = (part / whole) * 100
  return `${value > 0 && value < 10 ? value.toFixed(1) : Math.round(value)}%`
}

export function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
}

/** A full hour of the day, written the way every other time here is. */
export function formatHour(hour: number): string {
  return new Date(2000, 0, 1, hour).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

/** `startedAt` is when it really started, once it has. */
export function timingSentence(timing: BroadcastTiming, startedAt: string | null = null): string {
  if (timing.mode === 'now') return 'Right away'
  if (timing.mode === 'at') return formatWhen(timing.at)
  const from = startedAt ?? timing.at
  return from
    ? `Smart, over ${timing.windowHours} hours from ${formatWhen(from)}`
    : `Smart, over the ${timing.windowHours} hours after you send it`
}

/** When a broadcast went or will go. */
export function broadcastWhen(broadcast: BroadcastSummary): string {
  if (broadcast.finishedAt) return formatWhen(broadcast.finishedAt)
  if (broadcast.status === 'draft') return `Edited ${formatWhen(broadcast.updatedAt)}`
  const start = broadcast.startedAt ?? broadcast.sendAt
  return start ? formatWhen(start) : ''
}

export interface AudienceNames {
  profile: ReadonlyArray<{ id: string; label: string; checkbox: boolean }>
  broadcasts: ReadonlyArray<{ id: string; name: string }>
}

function conditionPhrase(condition: AudienceCondition, names: AudienceNames): string {
  switch (condition.field) {
    case 'tag':
      return `${condition.op === 'has' ? 'has' : 'does not have'} the tag “${condition.tag}”`
    case 'joined':
      return condition.op === 'within' ? `joined in the last ${plural(condition.days, 'day')}` : `joined more than ${plural(condition.days, 'day')} ago`
    case 'active':
      return `${condition.op === 'within' ? 'signed in' : 'has not signed in'} during the last ${plural(condition.days, 'day')}`
    case 'profile': {
      const field = names.profile.find((candidate) => candidate.id === condition.key)
      const label = field?.label ?? condition.key
      if (field?.checkbox) return `${label} is ${condition.op === 'isNot' ? 'not ' : ''}ticked`
      if (condition.op === 'empty') return `${label} is empty`
      if (condition.op === 'notEmpty') return `${label} is filled in`
      return `${label} ${condition.op === 'is' ? 'is' : condition.op === 'isNot' ? 'is not' : 'contains'} “${condition.value}”`
    }
    case 'broadcast': {
      const name = names.broadcasts.find((broadcast) => broadcast.id === condition.broadcastId)?.name ?? 'a deleted broadcast'
      const verb = { received: 'received', notReceived: 'did not receive', clicked: 'clicked in', notClicked: 'received but did not click in' }[condition.op]
      return `${verb} “${name}”`
    }
  }
}

/** Who a broadcast with no conditions is for. */
export const broadcastEveryone = (purpose: CampaignPurpose) =>
  purpose === 'marketing' ? 'Everyone who agreed to receive email from you' : 'Every member with a confirmed address'

/** Whom a broadcast may reach at all, before its conditions. */
export const purposeSentence = (purpose: CampaignPurpose) =>
  purpose === 'marketing' ? 'Subscribers' : 'All members, also those who unsubscribed or were never asked'

export function audienceSentence(audience: Audience, names: AudienceNames, everyone = 'Everyone'): string {
  if (audience.conditions.length === 0) return everyone
  const phrases = audience.conditions.map((condition) => conditionPhrase(condition, names))
  const text = phrases.join(audience.match === 'all' ? ' and ' : ' or ')
  return text[0].toUpperCase() + text.slice(1)
}

export function triggerSentence(trigger: AutomationTrigger): string {
  switch (trigger.on) {
    case 'joined': return 'A member joins'
    case 'subscribed': return 'A member agrees to receive email'
    case 'tagged': return trigger.tag ? `A member gets the tag “${trigger.tag}”` : 'A member gets a tag'
    case 'inactive': return `A member has not signed in for ${plural(trigger.days, 'day')}`
  }
}
