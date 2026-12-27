/**
 * The campaign clock. Every fifteen seconds, and whenever something was just
 * scheduled, each server process:
 *
 *   1. starts the broadcasts whose time has come,
 *   2. works out who they go to and when each email leaves,
 *   3. moves members through the automations,
 *   4. hands what is due to the mail queue, a little at a time (and again
 *      whenever the queue has room),
 *   5. pauses a broadcast that bounces or is reported too much, and closes
 *      the ones that are done.
 *
 * Any number of processes may do this at once: each step is one conditional
 * update or an insert that a unique index makes harmless to repeat. The
 * queue, not this file, does the sending, with its retries and its pause for
 * a broken connector.
 */
import { blockersFor, CAMPAIGN_BLOCKER_SENTENCES, type CampaignSettings, type MailDefaults } from '@core/mail'
import { getErrorMessage } from '@core/utils/errorMessage'
import { isoDate, nowIso } from '@core/utils/isoDate'
import type { DbClient } from '../../db/client'
import { listAudience } from '../../members/audience'
import { pruneMemberActivity } from '../../members/activityHours'
import { CAMPAIGN_MAIL_SOURCE, pruneMailLog, recordMail } from '../activity'
import { getMailDefaults } from '../defaults'
import { MAIL_DELIVERY_WINDOW_MS, setCampaignRefill, wakeMailQueue } from '../delivery'
import { encryptQueuedVariables, enqueueMail } from '../queue'
import { captureAllowed, readyToSend } from '../send'
import { pauseAutomation, runAutomations } from './automations'
import { pauseBroadcast, readBroadcast, UNREADABLE_BROADCAST } from './broadcasts'
import { campaignContext, prepareCampaignMail, type CampaignContext } from './compose'
import {
  broadcastStats,
  claimDelivery,
  countReturns,
  hasUnfinishedDeliveries,
  listDueDeliveries,
  planDeliveries,
  settleDelivery,
  skipPendingDeliveries,
  type DeliveryRecord,
} from './deliveries'
import { letOthersRun } from './letOthersRun'
import { applyHeldReports, pruneHeldReports } from './reports'
import { createTimingPlanner, type TimingPlanner } from './planner'
import { campaignBlockers, campaignLinkOrigin, getCampaignSettings, quietHoursOf } from './settings'
import { isQuiet } from './smartTiming'

const TICK_INTERVAL_MS = 15_000
const DAY_MS = 24 * 60 * 60 * 1000
/** Working out each member's own hour takes longer, and nothing else runs meanwhile. */
const SMART_AUDIENCE_PAGE = 100
const AUDIENCE_PAGE = 500
/**
 * Campaign emails in the mail queue at once. The queue asks for more as they
 * leave (`setCampaignRefill`), so this is a few seconds' worth, not a limit
 * on the speed. A short line is one that can be paused.
 */
const QUEUE_AHEAD = 300
/** Emails waiting for a later moment before nothing new is added: by then the trouble is not with single addresses. */
const WAITING_AT_MOST = 2000

/** From this many sent on, a broadcast is judged by what comes back. */
const JUDGE_FROM = 100
const MAX_BOUNCED = 0.08
const MAX_COMPLAINED = 0.005

async function startDueBroadcasts(db: DbClient, now: number): Promise<void> {
  await db`
    update mail_broadcasts set status = 'sending', started_at = ${new Date(now).toISOString()}, updated_at = ${nowIso()}
     where status = 'scheduled' and send_at <= ${new Date(now).toISOString()}
  `
}

/**
 * Write down everyone a broadcast goes to. If this stops half way (the server
 * stops, or the owner pauses), the next turn does it over, and nobody is
 * added twice.
 */
async function prepareBroadcast(db: DbClient, id: string, planner: TimingPlanner, now: number): Promise<void> {
  const broadcast = await readBroadcast(db, id)
  if (!broadcast) return
  if (broadcast.unreadable) return void (await pauseBroadcast(db, id, UNREADABLE_BROADCAST))
  const settings = await getCampaignSettings(db)
  const from = Math.max(now, Date.parse(broadcast.sendAt ?? '') || 0)
  const pageSize = broadcast.timing.mode === 'smart' ? SMART_AUDIENCE_PAGE : AUDIENCE_PAGE
  let after = ''
  for (;;) {
    const members = await listAudience(
      db,
      broadcast.audience,
      { purpose: broadcast.purpose, includeUnasked: settings.includeUnasked },
      { after, limit: pageSize, now },
    )
    const times =
      broadcast.timing.mode === 'smart'
        ? await planner.planAll(members, { mode: 'smart', from, windowHours: broadcast.timing.windowHours })
        : null
    await planDeliveries(
      db,
      members.map((member) => {
        const planned = times?.get(member.id)
        return { broadcastId: id, memberId: member.id, sendAt: planned?.at ?? from, tier: planned?.tier ?? 'fixed' }
      }),
    )
    const status = (await readBroadcast(db, id))?.status
    if (status !== 'sending') {
      // Stopped while this page was being written: it goes the way of the pages before it.
      if (status === 'cancelled') await skipPendingDeliveries(db, { column: 'broadcast_id', id }, 'the broadcast was stopped')
      // Another server process prepared it as well, and was done first.
      if (status === 'sent') await skipPendingDeliveries(db, { column: 'broadcast_id', id }, 'the broadcast had already gone out')
      return
    }
    if (members.length < pageSize) break
    if (stopping) return
    after = members[members.length - 1].id
    await letOthersRun()
  }
  await db`update mail_broadcasts set prepared_at = ${nowIso()} where id = ${id}`
}

/** Something a broadcast cannot go without went missing while it was being sent: stop, and say what. True when no marketing email can go. */
async function pauseBlockedBroadcasts(db: DbClient): Promise<boolean> {
  const missing = await campaignBlockers(db, await campaignLinkOrigin(db))
  if (missing.length === 0) return false
  const { rows } = await db<{ id: string }>`select id from mail_broadcasts where status = 'sending'`
  for (const { id } of rows) {
    const broadcast = await readBroadcast(db, id)
    const [blocker] = broadcast ? blockersFor(missing, broadcast.purpose, [broadcast.content]) : []
    if (blocker) await pauseBroadcast(db, id, CAMPAIGN_BLOCKER_SENTENCES[blocker])
  }
  return true
}

/** How many more campaign emails the queue takes. Those waiting for another try, or for the quiet hours to end, are counted apart, so that they do not hold up the rest. */
async function roomInQueue(db: DbClient, now: number): Promise<number> {
  const due = new Date(Math.max(now, Date.now())).toISOString()
  const { rows } = await db<{ fresh: number; later: number }>`
    select count(case when attempts = 0 and next_attempt_at <= ${due} then 1 end) as fresh,
           count(case when attempts > 0 or next_attempt_at > ${due} then 1 end) as later
      from mail_queue where source = ${CAMPAIGN_MAIL_SOURCE}
  `
  return Math.min(QUEUE_AHEAD - Number(rows[0]?.fresh ?? 0), WAITING_AT_MOST - Number(rows[0]?.later ?? 0))
}

/** Hand one due delivery to the mail queue, or settle it when its member does not get it. */
async function feedDelivery(db: DbClient, delivery: DeliveryRecord, context: CampaignContext, defaults: MailDefaults, ready: boolean, now: number): Promise<void> {
  const prepared = await prepareCampaignMail(db, delivery.id, defaults, context)
  if ('skip' in prepared) return settleDelivery(db, delivery.id, { status: 'skipped', reason: prepared.skip })
  if ('wait' in prepared) {
    if (prepared.why === null) return
    if (delivery.broadcastId !== null) await pauseBroadcast(db, delivery.broadcastId, prepared.why)
    if (delivery.automationId !== null) await pauseAutomation(db, delivery.automationId, prepared.why)
    return
  }
  const { kind, to, subject, text } = prepared.mail
  const log = { kind, to, subject, source: CAMPAIGN_MAIL_SOURCE, sourceLabel: (await context.source(delivery))?.name }
  if (!ready) {
    // A development server without a connector: the email goes to the activity log, with its text, instead of out.
    if (!(await claimDelivery(db, delivery))) return
    await recordMail(db, { ...log, status: 'captured', body: text })
    return settleDelivery(db, delivery.id, { status: 'sent', providerMessageId: null })
  }
  const payload = await encryptQueuedVariables({})
  await db.transaction(async (tx) => {
    if (!(await claimDelivery(tx, delivery))) return
    const outboxId = await recordMail(tx, { ...log, status: 'queued' })
    await enqueueMail(tx, {
      outboxId, kind, to, payload,
      deliverBefore: now + MAIL_DELIVERY_WINDOW_MS,
      source: CAMPAIGN_MAIL_SOURCE,
      reference: delivery.id,
      memberId: delivery.memberId,
    })
  })
}

async function feedQueue(db: DbClient, now: number, waiting: { marketing: boolean; quiet: boolean }, env: Record<string, string | undefined>): Promise<void> {
  const defaults = await getMailDefaults(db)
  const ready = readyToSend(defaults)
  if (!ready && !captureAllowed(env)) return
  const room = await roomInQueue(db, now)
  if (room <= 0) return
  const due = await listDueDeliveries(db, now, room, waiting)
  if (due.length === 0) return
  const context = campaignContext(db)
  for (const delivery of due) {
    if (stopping) break
    try {
      await feedDelivery(db, delivery, context, defaults, ready, now)
    } catch (err) {
      // It keeps its place and is tried again; the ones after it go on.
      console.error(`[mail] campaign email ${delivery.id} could not be queued:`, getErrorMessage(err, 'unknown error'))
    }
    await letOthersRun()
  }
  await pruneMailLog(db, CAMPAIGN_MAIL_SOURCE)
  if (ready) wakeMailQueue()
}

/** The queue is being filled at this moment. */
let feeding: Promise<void> | null = null

/** Fill the mail queue up with what is due. Asked while it is being filled, there is nothing to add. */
function feedCampaigns(db: DbClient, now: number, settings: CampaignSettings, env: Record<string, string | undefined>): Promise<void> {
  feeding ??= (async () => {
    const waiting = { marketing: await pauseBlockedBroadcasts(db), quiet: isQuiet(now, quietHoursOf(settings)) }
    await feedQueue(db, now, waiting, env)
  })().finally(() => {
    feeding = null
  })
  return feeding
}

/** Close the broadcasts that are done, and pause one that too many addresses refuse or report. */
async function closeBroadcasts(db: DbClient): Promise<void> {
  const { rows } = await db<{ id: string; resumed_at: Date | string | null }>`
    select id, resumed_at from mail_broadcasts where status = 'sending' and prepared_at is not null
  `
  for (const { id, resumed_at } of rows) {
    const stats = await broadcastStats(db, id)
    if (stats.waiting === 0 && !(await hasUnfinishedDeliveries(db, id))) {
      await db`update mail_broadcasts set status = 'sent', finished_at = ${nowIso()}, updated_at = ${nowIso()} where id = ${id} and status = 'sending'`
      continue
    }
    if (stats.bounced + stats.complained === 0) continue
    const { sent, bounced, complained } = await countReturns(db, id, isoDate(resumed_at ?? new Date(0)))
    if (sent < JUDGE_FROM) continue
    if (bounced / sent > MAX_BOUNCED) {
      await pauseBroadcast(db, id, `${bounced} of ${sent} addresses bounced. Check where these members came from before you go on.`)
    } else if (complained / sent > MAX_COMPLAINED) {
      await pauseBroadcast(db, id, `${complained} of ${sent} members reported it as spam.`)
    }
  }
}

/** The server is shutting down: finish the page, not the list. */
let stopping = false
let prunedAt = 0

/** One turn of the clock. Exported for tests; production code calls `startCampaigns` and `wakeCampaigns`. */
export async function runCampaigns(db: DbClient, now: number = Date.now(), env: Record<string, string | undefined> = process.env): Promise<void> {
  const settings = await getCampaignSettings(db)
  const planner = createTimingPlanner(db, settings, now)
  await startDueBroadcasts(db, now)
  const { rows } = await db<{ id: string }>`select id from mail_broadcasts where status = 'sending' and prepared_at is null`
  for (const { id } of rows) {
    try {
      await prepareBroadcast(db, id, planner, now)
    } catch (err) {
      // One broadcast in trouble does not hold up the others.
      console.error(`[mail] broadcast ${id} could not be prepared:`, getErrorMessage(err, 'unknown error'))
    }
  }
  await runAutomations(db, settings, planner, now)
  await feedCampaigns(db, now, settings, env)
  await applyHeldReports(db)
  await closeBroadcasts(db)
  if (now - prunedAt > DAY_MS) {
    prunedAt = now
    await pruneMemberActivity(db, now)
    await pruneHeldReports(db, now)
  }
}

let boundDb: DbClient | null = null
let timer: ReturnType<typeof setInterval> | null = null
const wakeTimers = new Set<ReturnType<typeof setTimeout>>()
let running: Promise<void> | null = null

function tick(): void {
  if (!boundDb || running) return
  running = runCampaigns(boundDb)
    .catch((err: unknown) => console.error('[mail] campaigns could not run:', getErrorMessage(err, 'unknown error')))
    .finally(() => {
      running = null
    })
}

/** The mail queue has room again: hand it the next emails without waiting for the clock. */
function refill(): void {
  const db = boundDb
  if (!db || feeding) return
  void getCampaignSettings(db)
    .then((settings) => feedCampaigns(db, Date.now(), settings, process.env))
    .catch((err: unknown) => console.error('[mail] campaign email could not be queued:', getErrorMessage(err, 'unknown error')))
}

export function startCampaigns(db: DbClient): void {
  stopping = false
  boundDb = db
  setCampaignRefill(refill)
  timer ??= setInterval(tick, TICK_INTERVAL_MS)
  tick()
}

/** Look again in `delayMs`, rather than at the next tick. */
export function wakeCampaigns(delayMs = 0): void {
  if (!boundDb) return
  const wake = setTimeout(() => {
    wakeTimers.delete(wake)
    tick()
  }, delayMs)
  wakeTimers.add(wake)
}

export async function stopCampaigns(): Promise<void> {
  if (timer !== null) clearInterval(timer)
  timer = null
  for (const wake of wakeTimers) clearTimeout(wake)
  wakeTimers.clear()
  boundDb = null
  stopping = true
  setCampaignRefill(null)
  await running
  await feeding
}
