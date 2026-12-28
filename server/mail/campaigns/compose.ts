/**
 * Turns one delivery into the finished email for its member: their values,
 * their own unsubscribe link, counted links and the headers a broadcast must
 * carry. Rendered when it is handed over, so a member who unsubscribed a
 * minute ago is not written to.
 */
import {
  CAMPAIGN_BLOCKER_SENTENCES,
  campaignMailVariables,
  EXCLUSION_LABELS,
  MailValueJoinedError,
  renderMailContent,
  resolveMailSender,
  type CampaignPurpose,
  type CampaignSettings,
  type MailContent,
  type MailPictures,
  type MailTemplateVariable,
  type RenderedMailContent,
} from '@core/mail'
import type { DbClient } from '../../db/client'
import { memberExclusion, memberHoldsTag } from '../../members/audience'
import { mailAddressHash } from '../../members/mailPreferences'
import { findMemberById, getMemberSettings, type MemberRecord } from '../../members/repository'
import { CAMPAIGN_MAIL_KINDS } from '../activity'
import { loadMailPictures } from '../pictures'
import { remember } from '../remember'
import type { SiteMail } from '../send'
import { siteMailVariables } from '../templates'
import { getAutomation, isRunLeft, pauseAutomation } from './automations'
import { pauseBroadcast, readBroadcast } from './broadcasts'
import { findDelivery, noteDeliveryAddress, returnDelivery, takeSecondChance, type DeliveryRecord } from './deliveries'
import { campaignLinkOrigin, getCampaignSettings, quietHoursOf } from './settings'
import { afterQuietHours } from './smartTiming'
import { clickUrl, unsubscribeUrl } from './tokens'

/** What a delivery sends, and on what terms. */
interface DeliverySource {
  kind: string
  name: string
  purpose: CampaignPurpose
  content: MailContent
  /** Whoever holds this tag has left the automation. */
  exitTag: string | null
}

async function readDeliverySource(db: DbClient, delivery: DeliveryRecord): Promise<DeliverySource | null> {
  if (delivery.broadcastId !== null) {
    const broadcast = await readBroadcast(db, delivery.broadcastId)
    return broadcast && {
      kind: CAMPAIGN_MAIL_KINDS.broadcast,
      name: broadcast.name,
      purpose: broadcast.purpose,
      content: broadcast.content,
      exitTag: null,
    }
  }
  const automation = delivery.automationId === null ? null : await getAutomation(db, delivery.automationId)
  const step = automation?.steps.find((candidate) => candidate.id === delivery.stepId)
  if (!automation || step?.type !== 'email') return null
  return {
    kind: CAMPAIGN_MAIL_KINDS.automation,
    name: automation.name,
    purpose: automation.purpose,
    content: step.content,
    exitTag: automation.exitTag,
  }
}

/** Whether a campaign's email goes out: `paused` ones keep their place, one that `ended` is not sent any more. */
async function readCampaignState(db: DbClient, delivery: DeliveryRecord): Promise<'running' | 'paused' | 'ended'> {
  if (delivery.broadcastId !== null) {
    const { rows } = await db<{ status: string }>`select status from mail_broadcasts where id = ${delivery.broadcastId}`
    return rows[0]?.status === 'sending' ? 'running' : rows[0]?.status === 'paused' ? 'paused' : 'ended'
  }
  const { rows } = await db<{ status: string }>`select status from mail_automations where id = ${delivery.automationId}`
  return rows[0]?.status === 'active' ? 'running' : 'paused'
}

/**
 * What the emails of a run have in common, read once and used for all of
 * them. Whether the campaign is still running, and whether a member may be
 * written to, are never in here: both are asked for each email, as it leaves.
 */
export interface CampaignContext {
  /** The source of a delivery, or null when its campaign or step is gone. */
  source(delivery: DeliveryRecord): Promise<DeliverySource | null>
  settings(): Promise<CampaignSettings>
  /** Where the links in the emails lead, or null when that is not known. */
  origin(): Promise<string | null>
  variables(): Promise<MailTemplateVariable[]>
  site(): Promise<Record<string, string>>
  pictures(content: MailContent): Promise<MailPictures>
}

/** For how long a change of settings or wording may go unnoticed by a run. */
const CONTEXT_TTL_MS = 2000

export function campaignContext(db: DbClient): CampaignContext {
  const sources = new Map<string, () => Promise<DeliverySource | null>>()
  // A source that is read again has a design of its own, whose pictures are then looked up again.
  const pictures = new WeakMap<MailContent, Promise<MailPictures>>()
  return {
    source: (delivery) => {
      const key = delivery.broadcastId ?? `${delivery.automationId}:${delivery.stepId}`
      let read = sources.get(key)
      if (!read) sources.set(key, (read = remember(() => readDeliverySource(db, delivery), CONTEXT_TTL_MS)))
      return read()
    },
    settings: remember(() => getCampaignSettings(db), CONTEXT_TTL_MS),
    origin: remember(() => campaignLinkOrigin(db), CONTEXT_TTL_MS),
    variables: remember(async () => campaignMailVariables((await getMemberSettings(db)).profileFields), CONTEXT_TTL_MS),
    site: remember(() => siteMailVariables(db), CONTEXT_TTL_MS),
    pictures: (content) => {
      let read = pictures.get(content)
      if (!read) pictures.set(content, (read = loadMailPictures(db, content)))
      return read
    },
  }
}

/** The values of one member's email. */
function memberValues(member: MemberRecord): Record<string, string> {
  const profile = Object.fromEntries(
    Object.entries(member.profile).map(([key, value]) => [`member.${key}`, value === true ? 'Yes' : value === false ? 'No' : value]),
  )
  const name = (profile['member.name'] ?? '').trim()
  return { ...profile, 'member.name': name, 'member.firstName': name.split(/\s+/)[0] ?? '', 'member.email': member.email }
}

/** Render an email the way `member` gets it. Without a delivery (a preview, a test) links are not counted. */
export async function renderForMember(
  db: DbClient,
  input: { content: MailContent; purpose: CampaignPurpose; member: MemberRecord | null; deliveryId: string | null; origin: string },
  context: CampaignContext = campaignContext(db),
): Promise<RenderedMailContent> {
  const { member, deliveryId, origin } = input
  const settings = await context.settings()
  const variables = await context.variables()
  const link = member && deliveryId ? unsubscribeUrl(origin, { memberId: member.id, deliveryId }) : origin
  const samples = Object.fromEntries(variables.map((variable) => [variable.name, variable.sample]))
  // Every variable has a value, so a field the member left empty is empty rather than an error.
  const blanks = Object.fromEntries(variables.map((variable) => [variable.name, '']))
  return renderMailContent(input.content, {
    variables,
    values: {
      ...(member ? { ...blanks, ...memberValues(member) } : samples),
      ...(await context.site()),
      'site.url': origin,
      'postal.address': settings.postalAddress,
      'unsubscribe.link': link,
      'preferences.link': link,
    },
    pictures: await context.pictures(input.content),
    marketing: input.purpose === 'marketing',
    ...(deliveryId && settings.trackClicks ? { track: (address: string) => clickUrl(origin, deliveryId, address) } : {}),
  })
}

/** Why an email cannot be sent to anyone as it is written, or null. */
export async function contentProblem(db: DbClient, content: MailContent, purpose: CampaignPurpose, origin: string): Promise<string | null> {
  const rendered = await tryRender(db, { content, purpose, member: null, deliveryId: null, origin }, campaignContext(db))
  return 'problem' in rendered ? rendered.problem : null
}

/** Render, or say in a sentence why these values make no email that can be sent. */
async function tryRender(
  db: DbClient,
  input: Parameters<typeof renderForMember>[1],
  context: CampaignContext,
): Promise<RenderedMailContent | { problem: string }> {
  try {
    const rendered = await renderForMember(db, input, context)
    const error = rendered.issues.find((issue) => issue.level === 'error')
    return error ? { problem: error.message } : rendered
  } catch (err) {
    if (err instanceof MailValueJoinedError) return { problem: err.message }
    throw err
  }
}

/** When a campaign email that could leave at `at` may go: not in the quiet hours, unless its owner chose the time. */
export async function campaignRetryAt(db: DbClient, deliveryId: string, at: number): Promise<number> {
  const delivery = await findDelivery(db, deliveryId)
  const broadcast = delivery?.broadcastId ? await readBroadcast(db, delivery.broadcastId) : null
  if (broadcast && broadcast.timing.mode !== 'smart') return at
  return afterQuietHours(at, quietHoursOf(await getCampaignSettings(db)))
}

/** Pause the campaign an email belongs to, by the site itself. `reason` is for the owner. */
async function pauseCampaignOf(db: DbClient, delivery: DeliveryRecord | null, reason: string): Promise<void> {
  if (delivery?.broadcastId) await pauseBroadcast(db, delivery.broadcastId, reason)
  if (delivery?.automationId) await pauseAutomation(db, delivery.automationId, reason)
}

/** The provider refused the campaign's own sender: none of its emails can leave, while the site's other email can. This one goes back in its place. */
export async function pauseForRefusedSender(db: DbClient, mail: { id: string; outboxId: string; reference: string }, message: string): Promise<void> {
  const delivery = await findDelivery(db, mail.reference)
  await returnDelivery(db, mail)
  await pauseCampaignOf(db, delivery, message)
}

/**
 * Give a campaign email whose time ran out its place back, if it was not its
 * own fault: the connector is down, it never got its turn, or nothing at all
 * went out in its time. The last is a guess, since the one address may be the
 * only one written to, so it is made once per email. False when the email has
 * failed. While nothing can be sent the campaign is paused, with `lastError`.
 */
export async function returnUndeliverable(
  db: DbClient,
  mail: { id: string; outboxId: string; reference: string },
  seen: { connectorDown: boolean; attempts: number; sentMeanwhile: boolean; lastError: string | null },
): Promise<boolean> {
  const wentQuiet = !seen.sentMeanwhile
  if (!seen.connectorDown && seen.attempts > 0 && !(wentQuiet && (await takeSecondChance(db, mail.reference)))) return false
  const delivery = await findDelivery(db, mail.reference)
  await returnDelivery(db, mail)
  if (!seen.connectorDown && !wentQuiet) return true
  const reason = `Nothing could be sent for a day. ${seen.lastError ? `Last error: ${seen.lastError}` : 'Check the connector.'}`
  await pauseCampaignOf(db, delivery, reason)
  return true
}

export type PreparedCampaignMail =
  | { mail: SiteMail }
  /** This member does not get it, and why. */
  | { skip: string }
  /** Nobody can be sent it until the owner has done something: it keeps its place. `why` is for the owner, null when they paused it. */
  | { wait: true; why: string | null }

/** The email of a delivery, ready to hand over, or why there is none. */
export async function prepareCampaignMail(
  db: DbClient,
  deliveryId: string,
  context: CampaignContext,
): Promise<PreparedCampaignMail> {
  const delivery = await findDelivery(db, deliveryId)
  const source = delivery && (await context.source(delivery))
  if (!delivery || !source) return { skip: 'it was removed from its campaign' }
  const state = await readCampaignState(db, delivery)
  if (state === 'ended') return { skip: 'the broadcast was stopped' }
  if (state === 'paused') return { wait: true, why: null }
  if (delivery.automationId !== null) {
    const left = await isRunLeft(db, delivery.automationId, delivery.memberId)
    if (left || (source.exitTag !== null && (await memberHoldsTag(db, delivery.memberId, source.exitTag)))) return { skip: 'the member left the automation' }
  }
  const excluded = await memberExclusion(db, delivery.memberId, source.purpose)
  if (excluded) return { skip: excluded === 'deleted' ? 'the member was deleted' : EXCLUSION_LABELS[excluded] }
  const member = await findMemberById(db, delivery.memberId)
  if (!member) return { skip: 'the member was deleted' }
  const origin = await context.origin()
  if (!origin) return { wait: true, why: CAMPAIGN_BLOCKER_SENTENCES.public_address }

  const rendered = await tryRender(db, { content: source.content, purpose: source.purpose, member, deliveryId, origin }, context)
  if ('problem' in rendered) {
    // Something wrong for everyone (a profile field that is gone) is the owner's to put right.
    // Something only this member's own values bring about must not hold up the others.
    const why = await contentProblem(db, source.content, source.purpose, origin)
    return why === null ? { skip: rendered.problem } : { wait: true, why }
  }
  await noteDeliveryAddress(db, deliveryId, await mailAddressHash(member.email))
  return {
    mail: {
      kind: source.kind,
      sender: resolveMailSender((await context.settings()).sender, source.content),
      to: member.email,
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html,
      // To a list, whatever it is about: Postmark wants every such email in this stream.
      ...(source.purpose === 'marketing' || delivery.broadcastId !== null ? { stream: 'broadcast' as const } : {}),
      ...(source.purpose === 'marketing'
        ? {
            headers: {
              'List-Unsubscribe': `<${unsubscribeUrl(origin, { memberId: member.id, deliveryId })}>`,
              'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
            },
          }
        : {}),
    },
  }
}
