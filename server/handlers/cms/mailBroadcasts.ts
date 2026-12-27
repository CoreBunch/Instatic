/** `/admin/api/cms/mail/broadcasts`: the routes are listed in `mailCampaigns.ts`. */
import {
  audienceProblem,
  blockersFor,
  BroadcastCreateSchema,
  BroadcastInputSchema,
  CAMPAIGN_BLOCKER_SENTENCES,
  EMPTY_MAIL_CONTENT,
  EVERYONE,
} from '@core/mail'
import type { DbClient } from '../../db/client'
import { badRequest, jsonResponse, readValidatedBody } from '../../http'
import {
  broadcastStart,
  broadcastUsedBy,
  createBroadcast,
  deleteBroadcast,
  getBroadcast,
  listBroadcasts,
  pauseBroadcast,
  readBroadcast,
  resumeBroadcast,
  saveBroadcast,
  scheduleBroadcast,
  SEND_NOW_DELAY_MS,
  stopBroadcast,
  unscheduleBroadcast,
  UNREADABLE_BROADCAST,
  type StoredBroadcast,
} from '../../mail/campaigns/broadcasts'
import { contentProblem } from '../../mail/campaigns/compose'
import { broadcastReport, DELIVERY_FILTERS, type DeliveryFilter } from '../../mail/campaigns/deliveries'
import { wakeCampaigns } from '../../mail/campaigns/scheduler'
import { campaignBlockers, getCampaignSettings, rememberLinkOrigin } from '../../mail/campaigns/settings'
import { getMailConnector } from '../../mail/connectors'
import { getMailDefaults } from '../../mail/defaults'
import { countAudience } from '../../members/audience'
import type { AuthUser } from '../../repositories/users'
import { gate, readMailContent } from './mail'
import { type Route, type RouteParams } from './routeTable'
import { PREFIX, notFound, conflict, refused, linkOrigin, audit, RevisionSchema, copyName } from './mailCampaignsShared'

async function broadcastResponse(db: DbClient, id: string, status = 200): Promise<Response> {
  const stored = await getBroadcast(db, id)
  if (!stored) return notFound('Broadcast')
  const { unreadable: _unreadable, ...broadcast } = stored
  return jsonResponse({ broadcast }, { status })
}

async function handleListBroadcasts(req: Request, db: DbClient): Promise<Response> {
  const user = await gate(req, db, false)
  if (user instanceof Response) return user
  return jsonResponse({ broadcasts: await listBroadcasts(db) })
}

async function handleCreateBroadcast(req: Request, db: DbClient): Promise<Response> {
  const user = await gate(req, db, false)
  if (user instanceof Response) return user
  const input = await readValidatedBody(req, BroadcastCreateSchema)
  if (!input) return badRequest('Invalid broadcast')
  const content = input.content ? readMailContent(input.content) : EMPTY_MAIL_CONTENT
  if (content instanceof Response) return content
  return broadcastResponse(db, await createBroadcast(db, { name: input.name, content, audience: input.audience ?? EVERYONE, purpose: input.purpose }, user.id), 201)
}

async function handleGetBroadcast(req: Request, db: DbClient, params: RouteParams): Promise<Response> {
  const user = await gate(req, db, false)
  return user instanceof Response ? user : broadcastResponse(db, params.id)
}

async function handleSaveBroadcast(req: Request, db: DbClient, params: RouteParams): Promise<Response> {
  const user = await gate(req, db, false)
  if (user instanceof Response) return user
  const input = await readValidatedBody(req, BroadcastInputSchema)
  if (!input) return badRequest('Invalid broadcast')
  const content = readMailContent(input.content)
  if (content instanceof Response) return content
  // The form shows stand-ins: saving them would replace what its owner chose.
  if ((await readBroadcast(db, params.id))?.unreadable) return refused(UNREADABLE_BROADCAST)
  if (!(await saveBroadcast(db, params.id, { ...input, content }))) {
    const now = await getBroadcast(db, params.id)
    if (!now) return notFound('Broadcast')
    return conflict(now.status === 'draft' ? 'This broadcast was changed somewhere else. Reload to see the latest version.' : 'This broadcast is no longer a draft.')
  }
  return broadcastResponse(db, params.id)
}

async function handleDeleteBroadcast(req: Request, db: DbClient, params: RouteParams): Promise<Response> {
  const user = await gate(req, db, false)
  if (user instanceof Response) return user
  const broadcast = await getBroadcast(db, params.id)
  if (!broadcast) return notFound('Broadcast')
  const usedBy = await broadcastUsedBy(db, params.id)
  if (usedBy !== null) return conflict(`“${usedBy}” chooses its members by what they did with this broadcast. Change that first.`)
  if (!(await deleteBroadcast(db, params.id))) return conflict('Stop this broadcast before you delete it.')
  await audit(req, db, user, 'mail.broadcast.delete', params.id, broadcast.name)
  return jsonResponse({ broadcasts: await listBroadcasts(db) })
}

async function handleReport(req: Request, db: DbClient, params: RouteParams): Promise<Response> {
  const user = await gate(req, db, false)
  if (user instanceof Response) return user
  if (!(await getBroadcast(db, params.id))) return notFound('Broadcast')
  const query = new URL(req.url).searchParams
  const wanted = query.get('show') ?? 'all'
  const filter: DeliveryFilter = wanted in DELIVERY_FILTERS ? (wanted as DeliveryFilter) : 'all'
  const offset = Math.max(0, Math.trunc(Number(query.get('offset')) || 0))
  const defaults = await getMailDefaults(db)
  const connector = defaults.defaultConnectorId === null ? null : await getMailConnector(db, defaults.defaultConnectorId)
  return jsonResponse({
    report: { ...(await broadcastReport(db, params.id, filter, offset)), providerReports: connector !== null && connector.kind !== 'smtp' },
  })
}

const BROADCAST_CHANGED = 'This broadcast was changed somewhere else. Review it again.'

async function scheduleReviewed(req: Request, db: DbClient, user: AuthUser, broadcast: StoredBroadcast): Promise<Response | null> {
  const input = await readValidatedBody(req, RevisionSchema)
  if (!input) return badRequest('Invalid request')
  // What is checked here must be what goes out.
  if (input.revision !== broadcast.revision) return conflict(BROADCAST_CHANGED)
  const origin = await linkOrigin(req, db)
  const [blocker] = blockersFor(await campaignBlockers(db, origin), broadcast.purpose, [broadcast.content])
  if (blocker || !origin) return refused(CAMPAIGN_BLOCKER_SENTENCES[blocker ?? 'public_address'])
  const problem = audienceProblem(broadcast.audience) ?? (await contentProblem(db, broadcast.content, broadcast.purpose, origin))
  if (problem) return refused(problem)
  const now = Date.now()
  const sendAt = broadcastStart(broadcast.timing, now)
  if (sendAt < now) return refused('The chosen time has passed. Pick a later one.')
  const { includeUnasked } = await getCampaignSettings(db)
  const { eligible } = await countAudience(db, broadcast.audience, { purpose: broadcast.purpose, includeUnasked }, now)
  // A broadcast for later may be waiting for its members; one that leaves now has none to wait for.
  if (eligible === 0 && sendAt - now <= SEND_NOW_DELAY_MS) return refused('Nobody would receive this broadcast. Change who it is for.')
  await rememberLinkOrigin(db, origin, user.id)
  if (!(await scheduleBroadcast(db, broadcast.id, input.revision, sendAt))) return conflict(BROADCAST_CHANGED)
  await audit(req, db, user, 'mail.broadcast.schedule', broadcast.id, broadcast.name)
  if (sendAt - now <= SEND_NOW_DELAY_MS) wakeCampaigns(sendAt - now + 100)
  return null
}

async function handleBroadcastAction(req: Request, db: DbClient, params: RouteParams): Promise<Response> {
  const user = await gate(req, db, params.action === 'schedule' || params.action === 'resume')
  if (user instanceof Response) return user
  const broadcast = await getBroadcast(db, params.id)
  if (!broadcast) return notFound('Broadcast')
  const { id, name, content, audience, purpose } = broadcast
  if (broadcast.unreadable && ['schedule', 'resume', 'duplicate'].includes(params.action)) return refused(UNREADABLE_BROADCAST)
  const changed = conflict('This broadcast has moved on. Reload to see where it is.')
  switch (params.action) {
    case 'schedule': {
      const problem = await scheduleReviewed(req, db, user, broadcast)
      if (problem) return problem
      break
    }
    case 'unschedule':
      if (!(await unscheduleBroadcast(db, id))) return conflict('Sending has already started. You can pause or stop it.')
      break
    case 'pause':
      if (!(await pauseBroadcast(db, id))) return changed
      await audit(req, db, user, 'mail.broadcast.pause', id, name)
      break
    case 'resume': {
      const [blocker] = blockersFor(await campaignBlockers(db, await linkOrigin(req, db)), purpose, [content])
      if (blocker) return refused(CAMPAIGN_BLOCKER_SENTENCES[blocker])
      if (!(await resumeBroadcast(db, id))) return changed
      await audit(req, db, user, 'mail.broadcast.resume', id, name)
      wakeCampaigns()
      break
    }
    case 'stop':
      if (!(await stopBroadcast(db, id))) return changed
      await audit(req, db, user, 'mail.broadcast.stop', id, name)
      break
    case 'duplicate':
      return broadcastResponse(db, await createBroadcast(db, { name: copyName(name), content, audience, purpose }, user.id), 201)
    case 'follow-up':
      return broadcastResponse(
        db,
        await createBroadcast(
          db,
          {
            name: copyName(name, 'follow-up'),
            content,
            purpose,
            audience: {
              match: 'all',
              conditions: [{ field: 'broadcast', op: 'notClicked', broadcastId: id }],
            },
          },
          user.id,
        ),
        201,
      )
    default:
      return notFound('Action')
  }
  return broadcastResponse(db, id)
}

const BROADCAST = new RegExp(`^${PREFIX}/broadcasts/(?<id>[^/]+)$`)
const BROADCAST_REPORT = new RegExp(`^${PREFIX}/broadcasts/(?<id>[^/]+)/report$`)
const BROADCAST_ACTION = new RegExp(`^${PREFIX}/broadcasts/(?<id>[^/]+)/(?<action>[a-z-]+)$`)

export const MAIL_BROADCAST_ROUTES: Route<[]>[] = [
  { method: 'GET', pattern: `${PREFIX}/broadcasts`, handler: handleListBroadcasts },
  { method: 'POST', pattern: `${PREFIX}/broadcasts`, handler: handleCreateBroadcast },
  { method: 'GET', pattern: BROADCAST, handler: handleGetBroadcast },
  { method: 'PUT', pattern: BROADCAST, handler: handleSaveBroadcast },
  { method: 'DELETE', pattern: BROADCAST, handler: handleDeleteBroadcast },
  { method: 'GET', pattern: BROADCAST_REPORT, handler: handleReport },
  { method: 'POST', pattern: BROADCAST_ACTION, handler: handleBroadcastAction },
]
