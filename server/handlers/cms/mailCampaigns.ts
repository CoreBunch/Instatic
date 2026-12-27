/**
 * Broadcasts and automations API (all gated by `mail.manage`), under
 * `/admin/api/cms/mail`:
 *
 *   GET    campaigns                       settings, what is missing, consent totals, tags
 *   GET    campaigns/history               the last thirty days, day by day
 *   PUT    campaigns/settings              (step-up)
 *   POST   campaigns/audience              who an audience is, and who is left out and why
 *   POST   campaigns/subscribe             subscribe the members of an audience who were never asked (step-up)
 *   POST   campaigns/test                  send one email with sample values (step-up, except to oneself)
 *   GET    broadcasts                      every broadcast with its totals
 *   POST   broadcasts                      a new draft
 *   GET    broadcasts/:id
 *   PUT    broadcasts/:id                  save a draft; 409 when it changed meanwhile
 *   DELETE broadcasts/:id
 *   GET    broadcasts/:id/report           deliveries, links, hours
 *   POST   broadcasts/:id/<action>         schedule (step-up), unschedule, pause, resume (step-up), stop, duplicate, follow-up
 *   GET    automations, POST automations
 *   GET    automations/:id, PUT, DELETE
 *   POST   automations/:id/<action>        activate (step-up), pause, duplicate
 *   GET    designs, POST designs           designs saved to start other emails from
 *   DELETE designs/:id
 *
 * Whatever starts sending to members asks for step-up: a hijacked session
 * must not be able to write to everyone.
 *
 * A member tag can open restricted pages, so an automation that changes tags
 * also needs `members.manage`, like changing one by hand. So does subscribing
 * members.
 */
import { Type } from '@sinclair/typebox'
import {
  audienceProblem,
  AudienceSchema,
  CAMPAIGN_BLOCKER_SENTENCES,
  CampaignPurposeSchema,
  CampaignSettingsSchema,
  EMPTY_MAIL_CONTENT,
  EVERYONE,
  MailContentTestSchema,
  SavedMailDesignInputSchema,
  SubscribeAudienceSchema,
  type AudienceCount,
  type CampaignOverview,
} from '@core/mail'
import { requireStepUp, userHasCapability } from '../../auth/authz'
import { RateLimiter } from '../../auth/rateLimit'
import type { DbClient } from '../../db/client'
import { badRequest, jsonResponse, readValidatedBody } from '../../http'
import { CONNECTOR_TEST_KIND } from '../../mail/activity'
import { renderForMember } from '../../mail/campaigns/compose'
import { campaignHistory } from '../../mail/campaigns/history'
import { createTimingPlanner } from '../../mail/campaigns/planner'
import { campaignBlockers, campaignSender, getCampaignSettings, saveCampaignSettings } from '../../mail/campaigns/settings'
import { providerEventsPath } from '../../mail/campaigns/tokens'
import { getMailConnector } from '../../mail/connectors'
import { getMailDefaults } from '../../mail/defaults'
import { deleteMailDesign, listMailDesigns, MAX_SAVED_DESIGNS, saveMailDesign } from '../../mail/designs'
import { sendSiteMail } from '../../mail/send'
import { readMailSiteStyles } from '../../mail/siteStyles'
import { siteMailVariables } from '../../mail/templates'
import { countActiveTags, countAudience, countConsent, listAudience, subscribeUnasked } from '../../members/audience'
import { getMemberPagePaths } from '../../members/pages'
import { getMemberSettings } from '../../members/repository'
import { deliveryFailure, gate, readMailContent } from './mail'
import { runRouteTable, type Route, type RouteParams } from './routeTable'
import { PREFIX, notFound, conflict, refused, linkOrigin, audit } from './mailCampaignsShared'
import { MAIL_BROADCAST_ROUTES } from './mailBroadcasts'
import { MAIL_AUTOMATION_ROUTES } from './mailAutomations'

// ─── Overview, settings, audience ──────────────────────────────────────────

async function readOverview(req: Request, db: DbClient): Promise<CampaignOverview> {
  const defaults = await getMailDefaults(db)
  const connector = defaults.defaultConnectorId === null ? null : await getMailConnector(db, defaults.defaultConnectorId)
  const origin = await linkOrigin(req, db)
  const settings = await getCampaignSettings(db)
  const { fromAddress, fromName } = campaignSender(settings, defaults)
  const { eligible } = await countAudience(db, EVERYONE, { purpose: 'marketing', includeUnasked: settings.includeUnasked }, Date.now())
  return {
    settings,
    sender: { fromAddress, fromName },
    reach: eligible,
    blockers: await campaignBlockers(db, origin),
    consent: await countConsent(db),
    profileFields: (await getMemberSettings(db)).profileFields.map(({ id, label, type }) => ({ id, label, checkbox: type === 'checkbox' })),
    tags: await countActiveTags(db),
    eventsUrl: connector && connector.kind !== 'smtp' && origin ? `${origin}${providerEventsPath(connector.id)}` : null,
    connectorKind: connector?.kind ?? null,
    preferencesPath: (await getMemberPagePaths(db)).emailPreferences ?? null,
    origin,
    siteName: (await siteMailVariables(db))['site.name'],
  }
}

async function handleOverview(req: Request, db: DbClient): Promise<Response> {
  const user = await gate(req, db, false)
  if (user instanceof Response) return user
  return jsonResponse({ overview: await readOverview(req, db) })
}

async function handleHistory(req: Request, db: DbClient): Promise<Response> {
  const user = await gate(req, db, false)
  if (user instanceof Response) return user
  const { timeZone } = await getCampaignSettings(db)
  return jsonResponse({ history: await campaignHistory(db, timeZone, Date.now()) })
}

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value })
    return true
  } catch (_err) {
    // The constructor throws for a zone it does not know.
    return false
  }
}

async function handleSaveSettings(req: Request, db: DbClient): Promise<Response> {
  const user = await gate(req, db, true)
  if (user instanceof Response) return user
  const input = await readValidatedBody(req, CampaignSettingsSchema)
  if (!input || !isTimeZone(input.timeZone)) return badRequest('Invalid broadcast settings')
  await saveCampaignSettings(db, input, user.id)
  await audit(req, db, user, 'mail.campaigns.settings', undefined)
  return jsonResponse({ overview: await readOverview(req, db) })
}

export const AudienceRequestSchema = Type.Object(
  {
    audience: AudienceSchema,
    purpose: CampaignPurposeSchema,
    /** Also work out when each would be sent, for smart timing. */
    smart: Type.Optional(Type.Object({ at: Type.Union([Type.String(), Type.Null()]), windowHours: Type.Integer({ minimum: 6, maximum: 48 }) })),
  },
  { additionalProperties: false },
)

/** How many members the preview of smart timing works out. More would say the same and hold up the server. */
const TIMING_SAMPLE = 1000

async function handleAudience(req: Request, db: DbClient): Promise<Response> {
  const user = await gate(req, db, false)
  if (user instanceof Response) return user
  const input = await readValidatedBody(req, AudienceRequestSchema)
  if (!input) return badRequest('Invalid audience')
  const settings = await getCampaignSettings(db)
  const eligibility = { purpose: input.purpose, includeUnasked: settings.includeUnasked }
  const now = Date.now()
  const counted = await countAudience(db, input.audience, eligibility, now)
  const timing: AudienceCount['timing'] = { personal: 0, site: 0, fixed: 0 }
  if (input.smart) {
    const planner = createTimingPlanner(db, settings, now)
    const from = Math.max(now, input.smart.at ? Date.parse(input.smart.at) || 0 : 0)
    // Ids are random, so the first of them speak for the rest.
    const sample = await listAudience(db, input.audience, eligibility, { after: '', limit: TIMING_SAMPLE, now })
    const planned = await planner.planAll(sample, { mode: 'smart', from, windowHours: input.smart.windowHours })
    const share = { personal: 0, site: 0, fixed: 0 }
    for (const { tier } of planned.values()) share[tier] += 1
    const scale = sample.length < TIMING_SAMPLE ? 1 : counted.eligible / sample.length
    timing.personal = Math.round(share.personal * scale)
    timing.site = Math.round(share.site * scale)
    timing.fixed = Math.max(0, counted.eligible - timing.personal - timing.site)
  } else timing.fixed = counted.eligible
  return jsonResponse({ count: { ...counted, timing } })
}

async function handleSubscribe(req: Request, db: DbClient): Promise<Response> {
  const user = await gate(req, db, true)
  if (user instanceof Response) return user
  if (!userHasCapability(user, 'members.manage')) return jsonResponse({ error: 'Only someone who can manage members can subscribe them.' }, { status: 403 })
  const input = await readValidatedBody(req, SubscribeAudienceSchema)
  if (!input || audienceProblem(input.audience)) return badRequest('Invalid audience')
  const subscribed = await subscribeUnasked(db, input.audience, Date.now())
  if (subscribed > 0) await audit(req, db, user, 'mail.campaigns.subscribe', undefined, String(subscribed))
  return jsonResponse({ subscribed })
}

/**
 * A test goes out with any wording, so it is not a way to send in bulk, and to
 * anyone but the user who asks it needs step-up: a hijacked session must not
 * be able to write to strangers in the site's name.
 */
const testSends = new RateLimiter({ limit: 20, windowMs: 10 * 60 * 1000 })

async function handleTest(req: Request, db: DbClient): Promise<Response> {
  const user = await gate(req, db, false)
  if (user instanceof Response) return user
  const input = await readValidatedBody(req, MailContentTestSchema)
  if (!input) return badRequest('Enter a valid email address')
  const content = readMailContent(input.content)
  if (content instanceof Response) return content
  const denied = input.to.trim().toLowerCase() === user.email.trim().toLowerCase() ? null : await requireStepUp(req, db, user)
  if (denied) return denied
  if (!testSends.consume(user.id).ok) return jsonResponse({ error: 'Too many test emails. Try again in a few minutes.' }, { status: 429 })
  const origin = await linkOrigin(req, db)
  if (!origin) return refused(CAMPAIGN_BLOCKER_SENTENCES.public_address)
  // `service`: a draft can be tried before the footer is in place.
  const rendered = await renderForMember(db, { content, purpose: 'service', member: null, deliveryId: null, origin })
  const problem = rendered.issues.find((issue) => issue.level === 'error')
  if (problem) return refused(problem.message)
  try {
    const sender = campaignSender(await getCampaignSettings(db), await getMailDefaults(db))
    const status = await sendSiteMail(
      db,
      { kind: CONNECTOR_TEST_KIND, to: input.to, subject: `[Test] ${rendered.subject}`, text: rendered.text, html: rendered.html },
      { sender },
    )
    await audit(req, db, user, 'mail.campaigns.test', undefined, input.to)
    return jsonResponse({ status })
  } catch (err) {
    return deliveryFailure(err)
  }
}

// ─── Saved designs ─────────────────────────────────────────────────────────

async function handleSiteStyles(req: Request, db: DbClient): Promise<Response> {
  const user = await gate(req, db, false)
  if (user instanceof Response) return user
  return jsonResponse(await readMailSiteStyles(db))
}

async function handleListDesigns(req: Request, db: DbClient): Promise<Response> {
  const user = await gate(req, db, false)
  return user instanceof Response ? user : jsonResponse({ designs: await listMailDesigns(db) })
}

async function handleSaveDesign(req: Request, db: DbClient): Promise<Response> {
  const user = await gate(req, db, false)
  if (user instanceof Response) return user
  const input = await readValidatedBody(req, SavedMailDesignInputSchema)
  if (!input || input.name.trim() === '') return badRequest('Give the design a name')
  const content = readMailContent({ ...EMPTY_MAIL_CONTENT, design: input.design })
  if (content instanceof Response) return content
  if (content.design === null) return badRequest('Invalid design')
  if (!(await saveMailDesign(db, { ...input, design: content.design }, user.id))) return conflict(`You can keep ${MAX_SAVED_DESIGNS} designs. Delete one first.`)
  return jsonResponse({ designs: await listMailDesigns(db) }, { status: 201 })
}

async function handleDeleteDesign(req: Request, db: DbClient, params: RouteParams): Promise<Response> {
  const user = await gate(req, db, false)
  if (user instanceof Response) return user
  if (!(await deleteMailDesign(db, params.id))) return notFound('Design')
  return jsonResponse({ designs: await listMailDesigns(db) })
}

const DESIGN = new RegExp(`^${PREFIX}/designs/(?<id>[^/]+)$`)

export const MAIL_CAMPAIGN_ROUTES: Route<[]>[] = [
  { method: 'GET', pattern: `${PREFIX}/campaigns`, handler: handleOverview },
  { method: 'GET', pattern: `${PREFIX}/campaigns/history`, handler: handleHistory },
  { method: 'PUT', pattern: `${PREFIX}/campaigns/settings`, handler: handleSaveSettings },
  { method: 'POST', pattern: `${PREFIX}/campaigns/audience`, handler: handleAudience },
  { method: 'POST', pattern: `${PREFIX}/campaigns/subscribe`, handler: handleSubscribe },
  { method: 'POST', pattern: `${PREFIX}/campaigns/test`, handler: handleTest },
  ...MAIL_BROADCAST_ROUTES,
  ...MAIL_AUTOMATION_ROUTES,
  { method: 'GET', pattern: `${PREFIX}/designs`, handler: handleListDesigns },
  { method: 'GET', pattern: `${PREFIX}/site-styles`, handler: handleSiteStyles },
  { method: 'POST', pattern: `${PREFIX}/designs`, handler: handleSaveDesign },
  { method: 'DELETE', pattern: DESIGN, handler: handleDeleteDesign },
]

export function handleMailCampaignRoutes(req: Request, db: DbClient): Promise<Response | null> {
  return runRouteTable(req, db, MAIL_CAMPAIGN_ROUTES)
}
