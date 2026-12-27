/**
 * Broadcasts and automations: email a site sends to its members.
 *
 * The wire shapes shared by the server (`server/mail/campaigns/`) and the
 * admin, and which variables such an email has. How it is written and
 * rendered is `content.ts`.
 */
import { Type, type Static } from '@sinclair/typebox'
import { MEMBER_TAG_PATTERN, type MemberProfileField } from '@core/members'
import { COMMON_MAIL_VARIABLES } from './catalog'
import { MailContentSchema, OneLine, UNSUBSCRIBE_VARIABLE, type MailContent } from './content'
import { MailDesignSchema } from './design'
import { MailAddressSchema, type MailTemplateVariable } from './schemas'

const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) => Type.Union([schema, Type.Null()])
const strict = { additionalProperties: false }
const Id = Type.String({ minLength: 1, maxLength: 64 })

/**
 * `marketing` goes only to members who agreed to receive email. `service` is
 * about the site, or the member's own account, and goes to every member with
 * a confirmed address, whatever they said about news.
 */
export const CampaignPurposeSchema = Type.Union([Type.Literal('marketing'), Type.Literal('service')])
export type CampaignPurpose = Static<typeof CampaignPurposeSchema>

// ─── Audience ──────────────────────────────────────────────────────────────

const Days = Type.Integer({ minimum: 1, maximum: 3650 })
export const AudienceConditionSchema = Type.Union([
  Type.Object({ field: Type.Literal('tag'), op: Type.Union([Type.Literal('has'), Type.Literal('hasNot')]), tag: Type.String({ pattern: MEMBER_TAG_PATTERN }) }, strict),
  Type.Object({ field: Type.Literal('joined'), op: Type.Union([Type.Literal('within'), Type.Literal('before')]), days: Days }, strict),
  Type.Object({ field: Type.Literal('active'), op: Type.Union([Type.Literal('within'), Type.Literal('notWithin')]), days: Days }, strict),
  Type.Object(
    {
      field: Type.Literal('profile'),
      op: Type.Union([Type.Literal('is'), Type.Literal('isNot'), Type.Literal('contains'), Type.Literal('empty'), Type.Literal('notEmpty')]),
      key: Type.String({ pattern: '^[a-z][a-zA-Z0-9_]{0,39}$' }),
      value: Type.String({ maxLength: 200 }),
    },
    strict,
  ),
  Type.Object(
    {
      field: Type.Literal('broadcast'),
      op: Type.Union([Type.Literal('received'), Type.Literal('notReceived'), Type.Literal('clicked'), Type.Literal('notClicked')]),
      broadcastId: Id,
    },
    strict,
  ),
])
export type AudienceCondition = Static<typeof AudienceConditionSchema>

export const AudienceSchema = Type.Object(
  { match: Type.Union([Type.Literal('all'), Type.Literal('any')]), conditions: Type.Array(AudienceConditionSchema, { maxItems: 20 }) },
  strict,
)
export type Audience = Static<typeof AudienceSchema>
export const EVERYONE: Audience = { match: 'all', conditions: [] }

/** Why an audience is not finished: it cannot be counted or sent to yet. */
export function audienceProblem(audience: Audience): string | null {
  for (const condition of audience.conditions) {
    if (condition.field === 'tag' && condition.tag === '') return 'Choose a tag.'
    if (condition.field === 'broadcast' && condition.broadcastId === '') return 'Choose a broadcast.'
    if (condition.field === 'profile' && condition.op !== 'empty' && condition.op !== 'notEmpty' && condition.value.trim() === '') {
      return 'Say what to look for in the profile field.'
    }
  }
  return null
}

/** Why a member who matches an audience is not written to. */
export const EXCLUSION_REASONS = ['unsubscribed', 'not_asked', 'suppressed', 'unverified', 'suspended'] as const
export const ExclusionReasonSchema = Type.Union(EXCLUSION_REASONS.map((reason) => Type.Literal(reason)))
export type ExclusionReason = Static<typeof ExclusionReasonSchema>

export const EXCLUSION_LABELS: Record<ExclusionReason, string> = {
  unsubscribed: 'unsubscribed',
  not_asked: 'never agreed to receive email',
  suppressed: 'address bounced or complained',
  unverified: 'address not confirmed',
  suspended: 'suspended',
}

export const AudienceCountSchema = Type.Object({
  matched: Type.Integer(),
  eligible: Type.Integer(),
  excluded: Type.Array(Type.Object({ reason: ExclusionReasonSchema, count: Type.Integer() })),
  /** How many of the eligible would be sent at a time of their own, by where that time comes from. */
  timing: Type.Object({ personal: Type.Integer(), site: Type.Integer(), fixed: Type.Integer() }),
})
export type AudienceCount = Static<typeof AudienceCountSchema>
export const AudienceCountResponseSchema = Type.Object({ count: AudienceCountSchema })

// ─── Timing ────────────────────────────────────────────────────────────────

const Instant = Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2}(\\.\\d{1,3})?)?Z$' })
export const BroadcastTimingSchema = Type.Union([
  Type.Object({ mode: Type.Literal('now') }, strict),
  Type.Object({ mode: Type.Literal('at'), at: Instant }, strict),
  /** Each member at the hour they are usually on the site, within `windowHours` of the start (`at`, or right away). */
  Type.Object({ mode: Type.Literal('smart'), at: Nullable(Instant), windowHours: Type.Integer({ minimum: 6, maximum: 48 }) }, strict),
])
export type BroadcastTiming = Static<typeof BroadcastTimingSchema>

// ─── Broadcasts ────────────────────────────────────────────────────────────

export const BroadcastStatusSchema = Type.Union([
  Type.Literal('draft'),
  Type.Literal('scheduled'),
  Type.Literal('sending'),
  Type.Literal('paused'),
  Type.Literal('sent'),
  Type.Literal('cancelled'),
])
export type BroadcastStatus = Static<typeof BroadcastStatusSchema>

export const CampaignStatsSchema = Type.Object({
  recipients: Type.Integer(),
  /** Still to go: planned, or handed to the queue. */
  waiting: Type.Integer(),
  sent: Type.Integer(),
  failed: Type.Integer(),
  skipped: Type.Integer(),
  /** Members who clicked, not clicks. */
  clicked: Type.Integer(),
  bounced: Type.Integer(),
  complained: Type.Integer(),
  unsubscribed: Type.Integer(),
  /** Not sent, bounced or marked as spam: what the report lists under Problems. */
  problems: Type.Integer(),
})
export type CampaignStats = Static<typeof CampaignStatsSchema>

export const BroadcastSummarySchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  subject: Type.String(),
  format: Type.Union([Type.Literal('text'), Type.Literal('design')]),
  status: BroadcastStatusSchema,
  timing: BroadcastTimingSchema,
  sendAt: Nullable(Type.String()),
  startedAt: Nullable(Type.String()),
  finishedAt: Nullable(Type.String()),
  /** Why it stopped by itself, when it did. */
  lastError: Nullable(Type.String()),
  stats: CampaignStatsSchema,
  updatedAt: Type.String(),
})
export type BroadcastSummary = Static<typeof BroadcastSummarySchema>

export const BroadcastSchema = Type.Object({
  ...BroadcastSummarySchema.properties,
  content: MailContentSchema,
  audience: AudienceSchema,
  purpose: CampaignPurposeSchema,
  /** Send it back when saving: a save from a stale copy is refused. */
  revision: Type.Integer(),
})
export type Broadcast = Static<typeof BroadcastSchema>

export const BroadcastInputSchema = Type.Object(
  {
    name: OneLine(120),
    content: MailContentSchema,
    audience: AudienceSchema,
    purpose: CampaignPurposeSchema,
    timing: BroadcastTimingSchema,
    revision: Type.Integer({ minimum: 1 }),
  },
  strict,
)
export type BroadcastInput = Static<typeof BroadcastInputSchema>
export const BroadcastCreateSchema = Type.Object(
  { name: OneLine(120), content: Type.Optional(MailContentSchema), audience: Type.Optional(AudienceSchema), purpose: Type.Optional(CampaignPurposeSchema) },
  strict,
)

export const BroadcastsResponseSchema = Type.Object({ broadcasts: Type.Array(BroadcastSummarySchema) })
export const BroadcastResponseSchema = Type.Object({ broadcast: BroadcastSchema })

export const DeliveryStatusSchema = Type.Union([
  Type.Literal('pending'),
  Type.Literal('queued'),
  Type.Literal('sent'),
  Type.Literal('failed'),
  Type.Literal('skipped'),
])
export type DeliveryStatus = Static<typeof DeliveryStatusSchema>
export const TimingTierSchema = Type.Union([Type.Literal('fixed'), Type.Literal('personal'), Type.Literal('site')])
export type TimingTier = Static<typeof TimingTierSchema>

export const DeliverySchema = Type.Object({
  id: Type.String(),
  memberId: Type.String(),
  email: Type.String(),
  status: DeliveryStatusSchema,
  reason: Nullable(Type.String()),
  tier: TimingTierSchema,
  sendAt: Type.String(),
  sentAt: Nullable(Type.String()),
  clickedAt: Nullable(Type.String()),
  bouncedAt: Nullable(Type.String()),
  complainedAt: Nullable(Type.String()),
  unsubscribedAt: Nullable(Type.String()),
})
export type Delivery = Static<typeof DeliverySchema>

export const BroadcastReportSchema = Type.Object({
  deliveries: Type.Array(DeliverySchema),
  /** How many deliveries match the filter. */
  matching: Type.Integer(),
  links: Type.Array(Type.Object({ url: Type.String(), members: Type.Integer() })),
  /** When the emails go out, by the hour, oldest first. */
  hours: Type.Array(Type.Object({ at: Type.String(), planned: Type.Integer(), sent: Type.Integer() })),
  /** False when the connector reports nothing back (SMTP): bounces and complaints are then unknown, not zero. */
  providerReports: Type.Boolean(),
})
export type BroadcastReport = Static<typeof BroadcastReportSchema>
export const BroadcastReportResponseSchema = Type.Object({ report: BroadcastReportSchema })

// ─── Automations ───────────────────────────────────────────────────────────

export const AutomationTriggerSchema = Type.Union([
  Type.Object({ on: Type.Literal('joined') }, strict),
  Type.Object({ on: Type.Literal('subscribed') }, strict),
  Type.Object({ on: Type.Literal('tagged'), tag: Type.String({ pattern: MEMBER_TAG_PATTERN }) }, strict),
  Type.Object({ on: Type.Literal('inactive'), days: Days }, strict),
])
export type AutomationTrigger = Static<typeof AutomationTriggerSchema>

export const AutomationStepSchema = Type.Union([
  Type.Object({ id: Id, type: Type.Literal('wait'), amount: Type.Integer({ minimum: 1, maximum: 365 }), unit: Type.Union([Type.Literal('hours'), Type.Literal('days')]) }, strict),
  Type.Object({ id: Id, type: Type.Literal('email'), content: MailContentSchema, timing: Type.Union([Type.Literal('now'), Type.Literal('smart')]) }, strict),
  Type.Object({ id: Id, type: Type.Literal('tag'), op: Type.Union([Type.Literal('add'), Type.Literal('remove')]), tag: Type.String({ pattern: MEMBER_TAG_PATTERN }) }, strict),
  /** Members who do not match leave here. */
  Type.Object({ id: Id, type: Type.Literal('check'), audience: AudienceSchema }, strict),
])
export type AutomationStep = Static<typeof AutomationStepSchema>

export const AutomationStatusSchema = Type.Union([Type.Literal('draft'), Type.Literal('active'), Type.Literal('paused')])
export type AutomationStatus = Static<typeof AutomationStatusSchema>

const AutomationFields = {
  name: OneLine(120),
  trigger: AutomationTriggerSchema,
  /** Only members who match when the trigger fires enter. */
  audience: AudienceSchema,
  steps: Type.Array(AutomationStepSchema, { maxItems: 40 }),
  /** A member who is given this tag leaves, wherever they are. */
  exitTag: Nullable(Type.String({ pattern: MEMBER_TAG_PATTERN })),
  /** Also take in members the trigger already holds for when it is switched on. */
  includeExisting: Type.Boolean(),
  purpose: CampaignPurposeSchema,
}

export const AutomationInputSchema = Type.Object({ ...AutomationFields, revision: Type.Integer({ minimum: 1 }) }, strict)
export type AutomationInput = Static<typeof AutomationInputSchema>
export const AutomationCreateSchema = Type.Object({ ...AutomationFields }, strict)
export type AutomationCreate = Static<typeof AutomationCreateSchema>

const AutomationCounts = {
  active: Type.Integer(),
  finished: Type.Integer(),
  left: Type.Integer(),
}

/** Its steps give or take away member tags, which only someone who manages members may do. */
export function changesMemberTags(steps: readonly { type: AutomationStep['type'] }[]): boolean {
  return steps.some((step) => step.type === 'tag')
}
export const TAG_STEPS_NEED_MEMBERS = 'This automation changes member tags. Only someone who can manage members can save it, copy it or switch it on.'

export const AutomationSummarySchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  status: AutomationStatusSchema,
  trigger: AutomationTriggerSchema,
  emails: Type.Integer(),
  changesTags: Type.Boolean(),
  members: Type.Object(AutomationCounts),
  stats: CampaignStatsSchema,
  /** Why the site paused it by itself. */
  lastError: Nullable(Type.String()),
  updatedAt: Type.String(),
})
export type AutomationSummary = Static<typeof AutomationSummarySchema>

export const AutomationSchema = Type.Object({
  ...AutomationFields,
  id: Type.String(),
  status: AutomationStatusSchema,
  members: Type.Object(AutomationCounts),
  /** Per step: how many members are waiting at it, and for an email what became of it. */
  stepStats: Type.Record(Type.String(), Type.Object({ here: Type.Integer(), stats: CampaignStatsSchema })),
  revision: Type.Integer(),
  lastError: Nullable(Type.String()),
  updatedAt: Type.String(),
})
export type Automation = Static<typeof AutomationSchema>
export const AutomationsResponseSchema = Type.Object({ automations: Type.Array(AutomationSummarySchema) })
export const AutomationResponseSchema = Type.Object({ automation: AutomationSchema })

// ─── Settings ──────────────────────────────────────────────────────────────

const Hour = Type.Integer({ minimum: 0, maximum: 23 })
export const CampaignSettingsSchema = Type.Object(
  {
    /** Printed in every broadcast, as the law asks in most places. */
    postalAddress: Type.String({ maxLength: 300 }),
    /** Broadcasts' own sender. Empty means the one under Defaults. */
    fromAddress: Type.Union([MailAddressSchema, Type.Literal('')]),
    fromName: OneLine(120),
    replyTo: Type.Union([MailAddressSchema, Type.Literal('')]),
    timeZone: Type.String({ minLength: 1, maxLength: 60 }),
    /** Automations and smart-timed broadcasts send nothing between these hours in the site's time zone. Equal means no quiet hours. */
    quietFrom: Hour,
    quietTo: Hour,
    /** Also write to members who were never asked. For a site that got consent some other way. */
    includeUnasked: Type.Boolean(),
    trackClicks: Type.Boolean(),
  },
  strict,
)
export type CampaignSettings = Static<typeof CampaignSettingsSchema>
export const DEFAULT_CAMPAIGN_SETTINGS: CampaignSettings = {
  postalAddress: '', fromAddress: '', fromName: '', replyTo: '', timeZone: 'UTC', quietFrom: 22, quietTo: 7, includeUnasked: false, trackClicks: true,
}

/** What still stands between the site and sending campaigns, in the order to put it right. */
const CAMPAIGN_BLOCKERS = ['sender', 'public_address', 'postal_address', 'preferences_page'] as const
export const CampaignBlockerSchema = Type.Union(CAMPAIGN_BLOCKERS.map((blocker) => Type.Literal(blocker)))
export type CampaignBlocker = Static<typeof CampaignBlockerSchema>

export const CAMPAIGN_BLOCKER_SENTENCES: Record<CampaignBlocker, string> = {
  sender: 'Email is not set up. Add a connector and a sender address.',
  public_address: 'The site has no public address, so links in emails cannot be built. Set PUBLIC_ORIGIN on the server.',
  postal_address: 'Your postal address is missing. News and offers must carry one.',
  preferences_page: 'There is no published page for unsubscribing. Choose one under Members, Settings.',
}

/** Whether the email, in the form it is sent in, has a link to unsubscribe. */
export function offersUnsubscribe({ subject, preheader, format, body, design }: MailContent): boolean {
  return /\{(unsubscribe|preferences)\.link/.test(JSON.stringify([subject, preheader, format === 'text' ? body : design]))
}

/** The blockers that count for this email. One about the site or an account needs no postal address, and the page to unsubscribe on only if it links there. */
export function blockersFor(blockers: readonly CampaignBlocker[], purpose: CampaignPurpose, contents: readonly MailContent[]): CampaignBlocker[] {
  if (purpose === 'marketing') return [...blockers]
  const linked = contents.some(offersUnsubscribe)
  return blockers.filter((blocker) => blocker === 'sender' || blocker === 'public_address' || (blocker === 'preferences_page' && linked))
}

/** Members who were never asked, and match, agree through the administrator who says so. */
export const SubscribeAudienceSchema = Type.Object({ audience: AudienceSchema }, strict)
export const SubscribeAudienceResponseSchema = Type.Object({ subscribed: Type.Integer() })

export const CampaignOverviewSchema = Type.Object({
  settings: CampaignSettingsSchema,
  blockers: Type.Array(CampaignBlockerSchema),
  /** Who broadcasts come from, with the site's own defaults filled in. */
  sender: Type.Object({ fromAddress: Type.String(), fromName: Type.String() }),
  /** How many members a broadcast to everyone would reach right now. */
  reach: Type.Integer(),
  /** Members by their answer about receiving email. */
  consent: Type.Object({ subscribed: Type.Integer(), unsubscribed: Type.Integer(), unasked: Type.Integer(), suppressed: Type.Integer() }),
  /** `checkbox` ones are compared with `yes`. */
  profileFields: Type.Array(Type.Object({ id: Type.String(), label: Type.String(), checkbox: Type.Boolean() })),
  tags: Type.Array(Type.Object({ tag: Type.String(), count: Type.Integer() })),
  /** Where the default connector's provider should report bounces and complaints. Null when it cannot. */
  eventsUrl: Nullable(Type.String()),
  connectorKind: Nullable(Type.String()),
  preferencesPath: Nullable(Type.String()),
  origin: Nullable(Type.String()),
  siteName: Type.String(),
})
export type CampaignOverview = Static<typeof CampaignOverviewSchema>
export const CampaignOverviewResponseSchema = Type.Object({ overview: CampaignOverviewSchema })

/** How many days the charts above the lists go back, today included. */
export const CAMPAIGN_HISTORY_DAYS = 30

export const CampaignHistoryDaySchema = Type.Object({
  /** `YYYY-MM-DD` in the site's time zone. */
  date: Type.String(),
  /** Members who receive email now and said yes on this day. */
  subscribed: Type.Integer(),
  broadcastsSent: Type.Integer(),
  /** Members who first clicked on this day, in an email sent in these thirty days. */
  broadcastsClicked: Type.Integer(),
  automationsSent: Type.Integer(),
  automationsClicked: Type.Integer(),
  /** Members an automation took in. */
  automationsStarted: Type.Integer(),
})
export type CampaignHistoryDay = Static<typeof CampaignHistoryDaySchema>
export const CampaignHistorySchema = Type.Array(CampaignHistoryDaySchema)
export type CampaignHistory = Static<typeof CampaignHistorySchema>
export const CampaignHistoryResponseSchema = Type.Object({ history: CampaignHistorySchema })

export const MailContentTestSchema = Type.Object({ to: MailAddressSchema, content: MailContentSchema }, strict)

// ─── Variables ─────────────────────────────────────────────────────────────

/** The variables of an email to a member. */
export function campaignMailVariables(profileFields: ReadonlyArray<Pick<MemberProfileField, 'id' | 'label'>>): MailTemplateVariable[] {
  const profile = profileFields.filter((field) => field.id !== 'name' && field.id !== 'email')
  return [
    { name: 'member.name', label: 'Name', sample: 'Ada Lovelace', fallback: 'there' },
    { name: 'member.firstName', label: 'First name', sample: 'Ada', fallback: 'there' },
    { name: 'member.email', label: 'Email address', sample: 'ada@example.com' },
    ...profile.map((field) => ({ name: `member.${field.id}`, label: field.label, sample: field.label })),
    { name: UNSUBSCRIBE_VARIABLE, label: 'Unsubscribe link', sample: 'https://example.com/email?token=sample', kind: 'link' as const },
    { name: 'preferences.link', label: 'Email preferences link', sample: 'https://example.com/email?token=sample', kind: 'link' as const },
    { name: 'postal.address', label: 'Postal address', sample: 'Your postal address' },
    ...COMMON_MAIL_VARIABLES,
  ]
}

// ─── Saved designs ─────────────────────────────────────────────────────────

const DesignPurpose = Type.Union([Type.Literal('broadcast'), Type.Literal('account')])
export const SavedMailDesignInputSchema = Type.Object(
  { name: Type.String({ minLength: 1, maxLength: 120 }), purpose: DesignPurpose, design: MailDesignSchema },
  strict,
)
export type SavedMailDesignInput = Static<typeof SavedMailDesignInputSchema>
export const SavedMailDesignsResponseSchema = Type.Object({
  designs: Type.Array(Type.Object({ id: Type.String(), name: Type.String(), purpose: DesignPurpose, design: MailDesignSchema, createdAt: Type.String() })),
})
