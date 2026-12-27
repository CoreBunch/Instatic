/**
 * Automations (`mail_automations`): emails that go to each member when
 * something is true of them, one step after another.
 *
 * A member goes through an automation once (`mail_automation_runs`, one row
 * per member). The run says which step they are at and when that step is due;
 * `advanceRun` does the step and enters the next. Everything is read from the
 * database, so a restart loses nothing and doing a step twice changes nothing.
 */
import { nanoid } from 'nanoid'
import { Type } from '@sinclair/typebox'
import {
  AudienceSchema,
  AutomationStepSchema,
  AutomationTriggerSchema,
  EVERYONE,
  EXCLUSION_LABELS,
  type Audience,
  type Automation,
  type AutomationCreate,
  type AutomationPurpose,
  type AutomationStep,
  changesMemberTags,
  type AutomationSummary,
  type AutomationTrigger,
  type CampaignSettings,
  type MailContent,
} from '@core/mail'
import { getErrorMessage } from '@core/utils/errorMessage'
import { isoDate, isoDateOrNull, nowIso } from '@core/utils/isoDate'
import type { DbClient } from '../../db/client'
import { isJsonColumnReadable, readJsonColumn } from '../../db/jsonColumn'
import { sqlParameters } from '../../members/sqlParameters'
import { listAutomationEntrants, memberExclusion, memberMatchesAudience, runsHoldingTag } from '../../members/audience'
import { dropMemberTag, giveMemberTag } from '../../members/repository'
import { readStoredContent } from './content'
import { campaignStepStats, forgetCampaignStats, listCampaignStats, findStepDelivery, NO_STATS, planDeliveries, recallDeliveries, skipPendingDeliveries } from './deliveries'
import { letOthersRun } from './letOthersRun'
import type { TimingPlanner } from './planner'

/** Where a tag an automation gave comes from, on the member's page. */
const AUTOMATION_TAG_SOURCE = 'automation'
/** A step taken on by a worker that died is due again after this long. */
const CLAIM_MS = 5 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
/** A member waiting for their email is moved on when it is settled (`settleDelivery`). This is how often that is checked all the same. */
const LOOK_AGAIN_MS = 24 * HOUR_MS
export const UNREADABLE_AUTOMATION = 'Its steps, trigger or members were saved by a newer version of Instatic and cannot be read here. Update, or make a new automation.'

type StoredStep = Exclude<AutomationStep, { type: 'email' }> | (Extract<AutomationStep, { type: 'email' }> & { content: MailContent })

export interface StoredAutomation {
  id: string
  name: string
  status: 'draft' | 'active' | 'paused'
  trigger: AutomationTrigger
  audience: Audience
  steps: StoredStep[]
  exitTag: string | null
  includeExisting: boolean
  purpose: AutomationPurpose
  revision: number
  activatedAt: string | null
  lastError: string | null
  updatedAt: string
  /** What is stored could not be read, and `steps`, `trigger` or `audience` stand in for it. It must not run. */
  unreadable: boolean
}

interface AutomationRow {
  id: string
  name: string
  status: string
  trigger_json: unknown
  audience_json: unknown
  steps_json: unknown
  exit_tag: string | null
  include_existing: boolean | number
  purpose: string
  revision: number
  activated_at: Date | string | null
  last_error: string | null
  updated_at: Date | string
}

const COLUMNS = `id, name, status, trigger_json, audience_json, steps_json, exit_tag, include_existing, purpose, revision, activated_at, last_error, updated_at`

const StepsSchema = Type.Array(AutomationStepSchema)

function toAutomation(row: AutomationRow): StoredAutomation {
  const steps = readJsonColumn(StepsSchema, row.steps_json, [])
  const unreadable =
    !isJsonColumnReadable(StepsSchema, row.steps_json) ||
    !isJsonColumnReadable(AutomationTriggerSchema, row.trigger_json) ||
    !isJsonColumnReadable(AudienceSchema, row.audience_json)
  return {
    id: row.id,
    name: row.name,
    status: row.status === 'active' ? 'active' : row.status === 'paused' ? 'paused' : 'draft',
    trigger: readJsonColumn(AutomationTriggerSchema, row.trigger_json, { on: 'joined' }),
    audience: readJsonColumn(AudienceSchema, row.audience_json, EVERYONE),
    steps: steps.map((step) => (step.type === 'email' ? { ...step, content: readStoredContent(step.content) } : step)),
    exitTag: row.exit_tag,
    includeExisting: Boolean(row.include_existing),
    purpose: row.purpose === 'service' ? 'service' : 'marketing',
    revision: Number(row.revision),
    activatedAt: isoDateOrNull(row.activated_at),
    lastError: unreadable ? UNREADABLE_AUTOMATION : row.last_error,
    updatedAt: isoDate(row.updated_at),
    unreadable,
  }
}

export async function getAutomation(db: DbClient, id: string): Promise<StoredAutomation | null> {
  const { rows } = await db.unsafe<AutomationRow>(
    `select ${COLUMNS} from mail_automations where id = ${db.dialect === 'postgres' ? '$1' : '?'}`,
    [id],
  )
  return rows[0] ? toAutomation(rows[0]) : null
}

async function listStored(db: DbClient): Promise<StoredAutomation[]> {
  const { rows } = await db.unsafe<AutomationRow>(`select ${COLUMNS} from mail_automations order by updated_at desc, id`)
  return rows.map(toAutomation)
}

const NO_MEMBERS = { active: 0, finished: 0, left: 0 }

async function countRuns(db: DbClient): Promise<Map<string, typeof NO_MEMBERS>> {
  const { rows } = await db<{ automation_id: string; status: string; total: number }>`
    select automation_id, status, count(*) as total from mail_automation_runs group by automation_id, status
  `
  const counts = new Map<string, typeof NO_MEMBERS>()
  for (const row of rows) {
    const members = counts.get(row.automation_id) ?? { ...NO_MEMBERS }
    if (row.status === 'active' || row.status === 'finished' || row.status === 'left') members[row.status] = Number(row.total)
    counts.set(row.automation_id, members)
  }
  return counts
}

export async function listAutomations(db: DbClient): Promise<AutomationSummary[]> {
  const [automations, members, stats] = [await listStored(db), await countRuns(db), await listCampaignStats(db)]
  return automations.map((automation) => ({
    id: automation.id,
    name: automation.name,
    status: automation.status,
    trigger: automation.trigger,
    emails: automation.steps.filter((step) => step.type === 'email').length,
    changesTags: changesMemberTags(automation.steps),
    members: members.get(automation.id) ?? NO_MEMBERS,
    stats: stats.get(automation.id) ?? NO_STATS,
    lastError: automation.lastError,
    updatedAt: automation.updatedAt,
  }))
}

/** An automation with where its members are. */
export async function describeAutomation(db: DbClient, id: string): Promise<Automation | null> {
  const automation = await getAutomation(db, id)
  if (!automation) return null
  const stats = await campaignStepStats(db, id)
  const { rows } = await db<{ step_id: string | null; total: number }>`
    select step_id, count(*) as total from mail_automation_runs where automation_id = ${id} and status = 'active' group by step_id
  `
  const here = new Map(rows.map((row) => [row.step_id, Number(row.total)]))
  const { activatedAt: _activatedAt, unreadable: _unreadable, ...shown } = automation
  return {
    ...shown,
    members: (await countRuns(db)).get(id) ?? NO_MEMBERS,
    stepStats: Object.fromEntries(
      automation.steps.map((step) => [step.id, { here: here.get(step.id) ?? 0, stats: stats.get(step.id) ?? NO_STATS }]),
    ),
  }
}

export async function createAutomation(db: DbClient, input: AutomationCreate, actorUserId: string): Promise<string> {
  const id = nanoid()
  const now = nowIso()
  await db`
    insert into mail_automations (
      id, name, trigger_json, audience_json, steps_json, exit_tag, include_existing, purpose, created_by_user_id, created_at, updated_at
    ) values (
      ${id}, ${input.name.trim() || 'Untitled automation'}, ${input.trigger}, ${input.audience}, ${input.steps}, ${input.exitTag},
      ${input.includeExisting}, ${input.purpose}, ${actorUserId}, ${now}, ${now}
    )
  `
  return id
}

/** A trigger's fields in one order, whatever order a client sent them in. */
const triggerKey = (trigger: AutomationTrigger) => JSON.stringify(Object.entries(trigger).sort(([a], [b]) => a.localeCompare(b)))

/**
 * Save an automation, also while it runs: members get the wording and steps
 * of the moment they reach them. A member waiting at a step that was removed
 * goes on to the next one that is still there. False when somebody else saved
 * it since `revision`, or switched it on or off since `before` was read: what
 * a save needs (a complete automation, a fresh sign-in) depends on that.
 *
 * Another trigger makes it a new start: who counts as new is decided again.
 */
export async function saveAutomation(db: DbClient, before: StoredAutomation, input: AutomationCreate & { revision: number }): Promise<boolean> {
  const { id } = before
  const kept = new Set(input.steps.map((step) => step.id))
  const now = nowIso()
  const sameTrigger = triggerKey(input.trigger) === triggerKey(before.trigger)
  const activatedAt = sameTrigger ? before.activatedAt : before.status === 'active' ? now : null
  return db.transaction(async (tx) => {
    const { rowCount } = await tx`
      update mail_automations
         set name = ${input.name.trim() || 'Untitled automation'}, trigger_json = ${input.trigger}, audience_json = ${input.audience},
             steps_json = ${input.steps}, exit_tag = ${input.exitTag}, include_existing = ${input.includeExisting},
             purpose = ${input.purpose}, activated_at = ${activatedAt}, revision = revision + 1, updated_at = ${now}
       where id = ${id} and revision = ${input.revision} and status = ${before.status}
    `
    if (rowCount === 0) return false
    const params = sqlParameters(tx)
    const removed: string[] = []
    for (const [index, step] of before.steps.entries()) {
      if (kept.has(step.id)) continue
      removed.push(step.id)
      const nextId = before.steps.slice(index + 1).find((candidate) => kept.has(candidate.id))?.id
      const next = input.steps.find((candidate) => candidate.id === nextId)
      await tx`
        update mail_automation_runs set step_id = ${next?.id ?? null}, next_at = ${new Date(dueAt(next, Date.now())).toISOString()}
         where automation_id = ${id} and step_id = ${step.id} and status = 'active'
      `
    }
    if (removed.length > 0) {
      // One statement for all of them: it takes the steps' totals in a fixed order, so it cannot block another save or a member's deletion.
      await tx.unsafe(
        `update mail_deliveries set status = 'skipped', reason = 'the step was removed'
          where automation_id = ${params.add(id)} and step_id in (${removed.map((step) => params.add(step)).join(', ')}) and status = 'pending'`,
        params.values,
      )
    }
    return true
  })
}

/** Switch on. The first time decides who counts as new; resuming after a pause keeps that. */
export async function activateAutomation(db: DbClient, id: string, revision: number): Promise<boolean> {
  const now = nowIso()
  const { rowCount } = await db`
    update mail_automations set status = 'active', activated_at = coalesce(activated_at, ${now}), last_error = null, updated_at = ${now}
     where id = ${id} and status <> 'active' and revision = ${revision}
  `
  return rowCount > 0
}

/** Nothing is sent and nobody moves until it is switched on again. Members keep their place. `reason` is given when the site did it by itself. */
export async function pauseAutomation(db: DbClient, id: string, reason: string | null = null): Promise<boolean> {
  const { rowCount } = await db`update mail_automations set status = 'paused', last_error = ${reason}, updated_at = ${nowIso()} where id = ${id} and status = 'active'`
  if (rowCount > 0) await recallDeliveries(db, { column: 'automation_id', id })
  return rowCount > 0
}

export async function deleteAutomation(db: DbClient, id: string): Promise<boolean> {
  await recallDeliveries(db, { column: 'automation_id', id })
  return db.transaction(async (tx) => {
    const { rowCount } = await tx`delete from mail_automations where id = ${id} and status <> 'active'`
    // The links of its emails, kept under `<automation>:<step>`.
    if (rowCount === 0) return false
    await tx`delete from mail_links where substr(owner_key, 1, ${id.length + 1}) = ${`${id}:`}`
    await forgetCampaignStats(tx, id)
    return true
  })
}

export async function isRunLeft(db: DbClient, automationId: string, memberId: string): Promise<boolean> {
  const { rows } = await db`
    select id from mail_automation_runs where automation_id = ${automationId} and member_id = ${memberId} and status = 'left'
  `
  return rows.length > 0
}

// ─── Running ───────────────────────────────────────────────────────────────

interface Run {
  id: string
  memberId: string
  stepId: string | null
  nextAt: string
}

/** When a step is due for someone who gets to it at `from`. */
function dueAt(step: AutomationStep | undefined, from: number): number {
  return step?.type === 'wait' ? from + step.amount * (step.unit === 'days' ? 24 : 1) * HOUR_MS : from
}

async function enrol(db: DbClient, automation: StoredAutomation, settings: CampaignSettings, now: number): Promise<void> {
  // Without the moment it was switched on, nobody can be told from new.
  if (!automation.includeExisting && automation.activatedAt === null) return
  const entrants = await listAutomationEntrants(
    db,
    {
      ...automation,
      since: automation.includeExisting ? null : automation.activatedAt,
      eligibility: { purpose: automation.purpose, includeUnasked: settings.includeUnasked },
    },
    200,
    now,
  )
  const first = automation.steps[0]
  for (const memberId of entrants) {
    const at = new Date(now).toISOString()
    await db`
      insert into mail_automation_runs (id, automation_id, member_id, step_id, next_at, created_at, updated_at)
      values (${nanoid()}, ${automation.id}, ${memberId}, ${first?.id ?? null}, ${new Date(dueAt(first, now)).toISOString()}, ${at}, ${at})
      on conflict (automation_id, member_id) do nothing
    `
  }
}

async function leave(db: DbClient, automation: StoredAutomation, run: { id: string; memberId: string }, reason: string): Promise<void> {
  await db`
    update mail_automation_runs set status = 'left', exit_reason = ${reason}, updated_at = ${nowIso()} where id = ${run.id} and status = 'active'
  `
  await skipPendingDeliveries(db, { column: 'automation_id', id: automation.id }, reason, run.memberId)
}

/**
 * Do the step a member is at and move them on to the next. Both the start and
 * the end of it count only while the automation is the one this turn read: if
 * the owner paused or changed it meanwhile, the member stays where the save
 * put them and the step is looked at again. Doing one twice does nothing new.
 *
 * A member stays at an email until it has gone out or was given up on, however
 * long that takes: what follows counts from there, and cannot take it back.
 */
async function advanceRun(
  db: DbClient,
  automation: StoredAutomation,
  run: Run,
  settings: CampaignSettings,
  planner: TimingPlanner,
  now: number,
): Promise<void> {
  const claimedUntil = new Date(now + CLAIM_MS).toISOString()
  const claimed = await db`
    update mail_automation_runs set next_at = ${claimedUntil}, updated_at = ${nowIso()}
     where id = ${run.id} and status = 'active' and next_at = ${run.nextAt}
       and exists (select 1 from mail_automations a where a.id = ${automation.id} and a.status = 'active' and a.revision = ${automation.revision})
  `
  if (claimed.rowCount === 0) return
  const excluded = await memberExclusion(db, run.memberId, { purpose: automation.purpose, includeUnasked: settings.includeUnasked })
  if (excluded) return leave(db, automation, run, excluded === 'deleted' ? 'deleted' : EXCLUSION_LABELS[excluded])

  const index = automation.steps.findIndex((step) => step.id === run.stepId)
  const step = automation.steps[index]
  if (step?.type === 'email') {
    const lookAgain = (at: number) => db`
      update mail_automation_runs set next_at = ${new Date(at + LOOK_AGAIN_MS).toISOString()} where id = ${run.id} and status = 'active' and next_at = ${claimedUntil}
    `
    const email = await findStepDelivery(db, { automationId: automation.id, stepId: step.id, memberId: run.memberId })
    if (email?.status === 'pending' || email?.status === 'queued') return void (await lookAgain(now))
    if (!email) {
      const planned = await planner.plan(run.memberId, step.timing === 'smart' ? { mode: 'smart', from: now, windowHours: 24 } : { mode: 'soon', from: now })
      await planDeliveries(db, [{ automationId: automation.id, stepId: step.id, memberId: run.memberId, sendAt: planned.at, tier: planned.tier }])
      return void (await lookAgain(planned.at))
    }
  } else if (step?.type === 'tag') {
    if (step.op === 'add') await giveMemberTag(db, run.memberId, step.tag, AUTOMATION_TAG_SOURCE)
    else await dropMemberTag(db, run.memberId, step.tag)
  } else if (step?.type === 'check' && !(await memberMatchesAudience(db, run.memberId, step.audience, now))) {
    return leave(db, automation, run, 'did not match a condition')
  }

  const next = index < 0 ? undefined : automation.steps[index + 1]
  if (!next) {
    await db`
      update mail_automation_runs set status = 'finished', step_id = null, updated_at = ${nowIso()}
       where id = ${run.id} and status = 'active' and next_at = ${claimedUntil}
         and exists (select 1 from mail_automations a where a.id = ${automation.id} and a.revision = ${automation.revision})
    `
    return
  }
  await db`
    update mail_automation_runs set step_id = ${next.id}, next_at = ${new Date(dueAt(next, now)).toISOString()}, updated_at = ${nowIso()}
     where id = ${run.id} and status = 'active' and next_at = ${claimedUntil}
       and exists (select 1 from mail_automations a where a.id = ${automation.id} and a.revision = ${automation.revision})
  `
}

/** Take new members in, let out those who are done, and move everyone whose step is due. */
export async function runAutomations(db: DbClient, settings: CampaignSettings, planner: TimingPlanner, now: number): Promise<void> {
  for (const automation of await listStored(db)) {
    if (automation.status !== 'active') continue
    if (automation.unreadable) {
      await pauseAutomation(db, automation.id, UNREADABLE_AUTOMATION)
      continue
    }
    try {
      if (automation.exitTag !== null) {
        for (const run of await runsHoldingTag(db, automation.id, automation.exitTag)) await leave(db, automation, run, `given the tag ${automation.exitTag}`)
      }
      await enrol(db, automation, settings, now)
      // Several rounds, so steps that take no time follow each other at once.
      for (let round = 0; round <= automation.steps.length; round += 1) {
        const { rows } = await db<{ id: string; member_id: string; step_id: string | null; next_at: Date | string }>`
          select id, member_id, step_id, next_at from mail_automation_runs
           where automation_id = ${automation.id} and status = 'active' and next_at <= ${new Date(now).toISOString()}
           order by next_at, id limit 200
        `
        if (rows.length === 0) break
        for (const row of rows) {
          await advanceRun(db, automation, { id: row.id, memberId: row.member_id, stepId: row.step_id, nextAt: isoDate(row.next_at) }, settings, planner, now)
          await letOthersRun()
        }
      }
    } catch (err) {
      // One automation in trouble does not hold up the others.
      console.error(`[mail] automation ${automation.id} could not run:`, getErrorMessage(err, 'unknown error'))
    }
  }
}
