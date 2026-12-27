/** `/admin/api/cms/mail/automations`: the routes are listed in `mailCampaigns.ts`. */
import {
  audienceProblem,
  blockersFor,
  AutomationCreateSchema,
  AutomationInputSchema,
  CAMPAIGN_BLOCKER_SENTENCES,
  changesMemberTags,
  TAG_STEPS_NEED_MEMBERS,
  type AutomationCreate,
  type AutomationStep,
} from '@core/mail'
import { isGrantableMemberTag } from '@core/members'
import { requireStepUp, userHasCapability } from '../../auth/authz'
import type { DbClient } from '../../db/client'
import { badRequest, jsonResponse, readValidatedBody } from '../../http'
import {
  activateAutomation,
  createAutomation,
  deleteAutomation,
  describeAutomation,
  getAutomation,
  listAutomations,
  pauseAutomation,
  saveAutomation,
  type StoredAutomation,
  UNREADABLE_AUTOMATION,
} from '../../mail/campaigns/automations'
import { contentProblem } from '../../mail/campaigns/compose'
import { wakeCampaigns } from '../../mail/campaigns/scheduler'
import { campaignBlockers, rememberLinkOrigin } from '../../mail/campaigns/settings'
import type { AuthUser } from '../../repositories/users'
import { gate, readMailContent } from './mail'
import { type Route, type RouteParams } from './routeTable'
import { PREFIX, notFound, conflict, refused, linkOrigin, audit, RevisionSchema, copyName } from './mailCampaignsShared'

const AUTOMATION_CHANGED = 'This automation was changed somewhere else. Reload to see the latest version.'

async function automationResponse(db: DbClient, id: string, status = 200): Promise<Response> {
  const automation = await describeAutomation(db, id)
  return automation ? jsonResponse({ automation }, { status }) : notFound('Automation')
}

/** Check the design of every email in it. */
function readSteps(steps: readonly AutomationStep[]): StoredAutomation['steps'] | Response {
  const read: StoredAutomation['steps'] = []
  const seen = new Set<string>()
  for (const step of steps) {
    if (seen.has(step.id)) return badRequest('Two steps have the same id')
    seen.add(step.id)
    if (step.type === 'tag' && !isGrantableMemberTag(step.tag)) return badRequest('A tag in this automation cannot be given to a member')
    if (step.type !== 'email') {
      read.push(step)
      continue
    }
    const content = readMailContent(step.content)
    if (content instanceof Response) return content
    read.push({ ...step, content })
  }
  return read
}

/** Refuses someone who may not change member tags an automation that would do it for them. */
function tagStepsDenied(user: AuthUser, ...versions: ReadonlyArray<readonly { type: AutomationStep['type'] }[]>): Response | null {
  if (userHasCapability(user, 'members.manage') || !versions.some(changesMemberTags)) return null
  return jsonResponse({ error: TAG_STEPS_NEED_MEMBERS }, { status: 403 })
}

/** Why an automation cannot run as it is, or null. */
async function automationProblem(
  db: DbClient,
  automation: Pick<AutomationCreate, 'purpose' | 'audience'> & { steps: StoredAutomation['steps'] },
  origin: string | null,
): Promise<string | null> {
  if (automation.steps.length === 0) return 'Add at least one step.'
  const unfinished = audienceProblem(automation.audience)
  if (unfinished) return unfinished
  const emails = automation.steps.flatMap((step) => (step.type === 'email' ? [step.content] : []))
  const [blocker] = blockersFor(await campaignBlockers(db, origin), automation.purpose, emails)
  if (blocker || !origin) return CAMPAIGN_BLOCKER_SENTENCES[blocker ?? 'public_address']
  let email = 0
  for (const step of automation.steps) {
    if (step.type === 'check') {
      const problem = audienceProblem(step.audience)
      if (problem) return problem
    }
    if (step.type !== 'email') continue
    email += 1
    const problem = await contentProblem(db, step.content, automation.purpose, origin)
    if (problem) return `Email ${email}: ${problem}`
  }
  return null
}

async function handleListAutomations(req: Request, db: DbClient): Promise<Response> {
  const user = await gate(req, db, false)
  if (user instanceof Response) return user
  return jsonResponse({ automations: await listAutomations(db) })
}

async function handleCreateAutomation(req: Request, db: DbClient): Promise<Response> {
  const user = await gate(req, db, false)
  if (user instanceof Response) return user
  const input = await readValidatedBody(req, AutomationCreateSchema)
  if (!input) return badRequest('Invalid automation')
  const steps = readSteps(input.steps)
  if (steps instanceof Response) return steps
  const refusal = tagStepsDenied(user, steps)
  if (refusal) return refusal
  return automationResponse(db, await createAutomation(db, { ...input, steps }, user.id), 201)
}

async function handleGetAutomation(req: Request, db: DbClient, params: RouteParams): Promise<Response> {
  const user = await gate(req, db, false)
  return user instanceof Response ? user : automationResponse(db, params.id)
}

async function handleSaveAutomation(req: Request, db: DbClient, params: RouteParams): Promise<Response> {
  const user = await gate(req, db, false)
  if (user instanceof Response) return user
  const before = await getAutomation(db, params.id)
  if (!before) return notFound('Automation')
  // The form shows stand-ins: saving them would replace what its owner chose.
  if (before.unreadable) return refused(UNREADABLE_AUTOMATION)
  // What a running automation sends changes with the save, so it is guarded like switching it on.
  const denied = before.status === 'active' ? await requireStepUp(req, db, user) : null
  if (denied) return denied
  const input = await readValidatedBody(req, AutomationInputSchema)
  if (!input) return badRequest('Invalid automation')
  const steps = readSteps(input.steps)
  if (steps instanceof Response) return steps
  const refusal = tagStepsDenied(user, before.steps, steps)
  if (refusal) return refusal
  if (before.status === 'active') {
    const problem = await automationProblem(db, { ...input, steps }, await linkOrigin(req, db))
    if (problem) return refused(`Not saved, because this automation is running. ${problem}`)
  }
  if (!(await saveAutomation(db, before, { ...input, steps }))) {
    return conflict(AUTOMATION_CHANGED)
  }
  return automationResponse(db, params.id)
}

async function handleDeleteAutomation(req: Request, db: DbClient, params: RouteParams): Promise<Response> {
  const user = await gate(req, db, false)
  if (user instanceof Response) return user
  const automation = await getAutomation(db, params.id)
  if (!automation) return notFound('Automation')
  if (automation.status === 'active' || !(await deleteAutomation(db, params.id))) return conflict('Pause this automation before you delete it.')
  await audit(req, db, user, 'mail.automation.delete', params.id, automation.name)
  return jsonResponse({ automations: await listAutomations(db) })
}

async function handleAutomationAction(req: Request, db: DbClient, params: RouteParams): Promise<Response> {
  const user = await gate(req, db, params.action === 'activate')
  if (user instanceof Response) return user
  const automation = await getAutomation(db, params.id)
  if (!automation) return notFound('Automation')
  const refusal = params.action === 'pause' ? null : tagStepsDenied(user, automation.steps)
  if (refusal) return refusal
  if (automation.unreadable && params.action !== 'pause') return refused(UNREADABLE_AUTOMATION)
  if (params.action === 'activate') {
    const input = await readValidatedBody(req, RevisionSchema)
    if (!input) return badRequest('Invalid request')
    // What was checked above and below must be what is switched on.
    if (input.revision !== automation.revision) return conflict(AUTOMATION_CHANGED)
    const origin = await linkOrigin(req, db)
    const problem = await automationProblem(db, automation, origin)
    if (problem) return refused(problem)
    await rememberLinkOrigin(db, origin, user.id)
    if (!(await activateAutomation(db, automation.id, input.revision))) return conflict(AUTOMATION_CHANGED)
    await audit(req, db, user, 'mail.automation.activate', automation.id, automation.name)
    wakeCampaigns()
  } else if (params.action === 'pause') {
    if (!(await pauseAutomation(db, automation.id))) return conflict('This automation is not running.')
    await audit(req, db, user, 'mail.automation.pause', automation.id, automation.name)
  } else if (params.action === 'duplicate') {
    const { name, trigger, audience, steps, exitTag, includeExisting, purpose } = automation
    return automationResponse(db, await createAutomation(db, { name: copyName(name), trigger, audience, steps, exitTag, includeExisting, purpose }, user.id), 201)
  } else return notFound('Action')
  return automationResponse(db, automation.id)
}

const AUTOMATION = new RegExp(`^${PREFIX}/automations/(?<id>[^/]+)$`)
const AUTOMATION_ACTION = new RegExp(`^${PREFIX}/automations/(?<id>[^/]+)/(?<action>[a-z-]+)$`)

export const MAIL_AUTOMATION_ROUTES: Route<[]>[] = [
  { method: 'GET', pattern: `${PREFIX}/automations`, handler: handleListAutomations },
  { method: 'POST', pattern: `${PREFIX}/automations`, handler: handleCreateAutomation },
  { method: 'GET', pattern: AUTOMATION, handler: handleGetAutomation },
  { method: 'PUT', pattern: AUTOMATION, handler: handleSaveAutomation },
  { method: 'DELETE', pattern: AUTOMATION, handler: handleDeleteAutomation },
  { method: 'POST', pattern: AUTOMATION_ACTION, handler: handleAutomationAction },
]
