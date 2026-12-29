/**
 * Queued delivery: how every email nobody is waiting on leaves the server.
 *
 * `queueTemplateMail` (`accept.ts`) stores an email and returns at once. A
 * worker in each server process drains the queue: it hands each email to the site's
 * connector, and when the provider is unreachable or busy it tries again
 * with growing pauses, until the email's deadline. The activity log follows
 * each email from `queued` to `sent` or `failed`.
 *
 * Guarantees and their edges:
 *
 *  - **At least once.** A row is deleted after the provider accepts the
 *    email. A worker that dies between those two steps leaves a claimed row,
 *    which is released after two minutes and sent again.
 *  - **No lock between workers.** Each row is claimed with one conditional
 *    update (`queue.ts`), so several server instances drain side by side and
 *    none takes an email another has. Speed and a provider's "slow down"
 *    are per process: each instance keeps to the connector's speed by
 *    itself and learns of a throttle from its own refused request.
 *  - **Several on their way at once.** Emails are claimed one after another,
 *    at the connector's speed (`speed.ts`), and handed over side by side. A
 *    pass begins with a single email and opens up when one got through, so a
 *    wrong key costs one refused login, not fifty.
 *  - **Never after its deadline.** Every email has a `deliverBefore`: the
 *    expiry of the link it carries, or a day. Past it the email is failed,
 *    not sent: a sign-in link that arrives after it stopped working is worse
 *    than none.
 *  - **A broken connector trips a breaker, it does not retry everything.**
 *    When the provider refuses the account itself (a wrong key or
 *    password), queued email is held and the connector shows the error.
 *    Every two minutes one email is let through as a probe; the first that
 *    gets through, or a new secret, or a test send that works, resumes
 *    delivery. No one has to remember to switch it back on.
 *  - **An accepted email is not sent twice by a failed record.** The row is
 *    marked accepted before the outcome is recorded; a marked row is never
 *    handed to a provider again.
 *  - **Core mail first, new mail before retries.** See `claimNextDueMail`.
 */
import { announceOutcome } from './outcomes'
import type { DbClient } from '../db/client'
import { getErrorMessage } from '@core/utils/errorMessage'
import { CAMPAIGN_MAIL_SOURCE, hasMailSentSince, markMailSent, updateMailProgress } from './activity'
import { connectorPauseReason, getMailConnector, pauseConnectorDelivery, takeConnectorProbe } from './connectors'
import { findMemberById } from '../members/repository'
import { campaignContext, campaignRetryAt, pauseForRefusedSender, returnUndeliverable, type CampaignContext } from './campaigns/compose'
import { returnDelivery } from './campaigns/deliveries'
import { getMailDefaults } from './defaults'
import { settleCampaign } from './discard'
import { prepareCampaign, prepareTemplate, type Attempt, type Returned, type Waiting } from './prepare'
import { remember } from './remember'
import { closeSmtpConnections } from './smtpDriver'
import { __resetMailSpeedForTesting, connectorPace, slowConnectorDown } from './speed'
import {
  backOffQueuedMail,
  claimExpiredMail,
  claimNextDueMail,
  claimProbeMail,
  hasDueMail,
  markQueuedMailSuspect,
  DELIVERY_MARGIN_MS,
  holdQueuedMail,
  listAcceptedMail,
  markQueuedMailAccepted,
  QueuedMailUnreadableError,
  readQueuedVariables,
  releaseStaleMailClaims,
  removeQueuedMail,
  rescheduleQueuedMail,
  type QueuedMail,
} from './queue'
import {
  carryThroughConnector,
  MailNotConfiguredError,
  readyToSend,
  type SendDeps,
} from './send'

/** How often an idle worker looks for due retries, expired email and a lifted pause. */
const TICK_INTERVAL_MS = 15_000
/** For how long a pass keeps to a speed before it looks whether the owner changed it. */
const PACE_TTL_MS = 2000
/** Campaign emails handed out before the campaigns are asked for more. */
const REFILL_AFTER = 100
/** After a provider says "slow down", this process sends nothing for this long. */
const SLOW_DOWN_PAUSE_MS = 60_000
/** How long an email with no deadline of its own may wait to be delivered. */
export const MAIL_DELIVERY_WINDOW_MS = 24 * 60 * 60 * 1000
/** The wait before each retry; the last entry repeats. About 22 hours in all. */
const RETRY_DELAYS_MS = [30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000, 3_600_000, 2 * 3_600_000, 4 * 3_600_000, 6 * 3_600_000, 8 * 3_600_000]
/** Each wait is moved by up to this share either way, so retries do not arrive in step. */
const RETRY_JITTER = 0.2

/** The wait before retry number `attempts`, with jitter. `random` is in [0, 1). */
export function mailRetryDelayMs(attempts: number, random: number = Math.random()): number {
  const base = RETRY_DELAYS_MS[Math.min(Math.max(attempts, 1), RETRY_DELAYS_MS.length) - 1]
  return Math.round(base * (1 + (random * 2 - 1) * RETRY_JITTER))
}

interface DrainDeps extends Pick<SendDeps, 'carrier'> {
  now?: () => number
  random?: () => number
  /** The time between two emails, in place of the connector's own speed. Tests pass 0. */
  paceMs?: number
}

/**
 * Until when this process leaves a throttling provider alone. Deliberately
 * not shared between instances: each backs off on its own 429 or 421, and
 * the only cost of not knowing about another's is one refused request.
 */
let pausedUntil = 0
/** Set by `stopMailQueue`: the drain in progress finishes the emails on their way and returns. */
let stopping = false

/**
 * How long before the delivery margin the last try is due. The worker looks
 * every `TICK_INTERVAL_MS`, so the try must stay claimable for longer than
 * one interval whatever the phase of the tick: two intervals, one to be
 * found in and one of headroom for a drain that is busy with a slow send.
 */
const LAST_TRY_LEAD_MS = 2 * TICK_INTERVAL_MS

/** The last moment a try of `mail` is still of use. */
const lastChanceOf = (mail: QueuedMail) => mail.deliverBefore - DELIVERY_MARGIN_MS - LAST_TRY_LEAD_MS

/** How many emails one probe of a paused connector may try. */
const PROBE_CANDIDATES = 3

/** The provider judged this email, its own sender or its recipient, plainly: not the account, and not ambiguously. */
function refusedForItsOwnReasons(attempt: Attempt): boolean {
  return !attempt.sent && !attempt.outcome?.suspect && (attempt.retry === 'never' || attempt.outcome?.ownSender === true)
}

/** Try one queued email once. */
async function attemptQueuedMail(db: DbClient, mail: QueuedMail, deps: DrainDeps, context: CampaignContext): Promise<Attempt | Returned | Waiting> {
  let variables: Record<string, string>
  try {
    variables = await readQueuedVariables(mail)
  } catch (err) {
    // Only a failed decryption means the values, and the links in them, are
    // gone for good. Anything else may pass.
    if (err instanceof QueuedMailUnreadableError) {
      return { sent: false, message: err.message, retry: 'never', reason: 'unreadable' }
    }
    throw err
  }
  if (mail.memberId !== null) {
    // Accepted for a member who has since been suspended or deleted: they
    // are not written to any more, whatever was queued for them.
    const member = await findMemberById(db, mail.memberId)
    if (!member || member.status !== 'active') {
      return {
        sent: false,
        message: 'The member this email was for has been suspended or deleted.',
        retry: 'never',
        reason: 'recipient_unavailable',
      }
    }
  }
  const defaults = await getMailDefaults(db)
  if (!readyToSend(defaults)) {
    return { sent: false, message: new MailNotConfiguredError().message, retry: 'connector', reason: 'expired' }
  }
  const prepared =
    mail.source === CAMPAIGN_MAIL_SOURCE
      ? await prepareCampaign(db, mail, context, (deps.now ?? Date.now)(), lastChanceOf(mail))
      : await prepareTemplate(db, mail, variables)
  if (!('mail' in prepared)) return prepared
  const outcome = await carryThroughConnector(
    db,
    defaults.defaultConnectorId,
    defaults,
    prepared.mail,
    deps.carrier,
    (deps.now ?? Date.now)(),
    !mail.suspect,
  )
  if (outcome.ok) return { sent: true, outcome, note: prepared.mail.note }
  return {
    sent: false,
    message: outcome.message,
    retry: outcome.retry,
    // A refusal that is not final only ever ends the email by running out its time.
    reason: outcome.retry === 'never' ? 'recipient_rejected' : 'expired',
    connectorId: defaults.defaultConnectorId,
    outcome,
  }
}

/** What the drain does after an attempt was settled. */
type AfterAttempt = 'continue' | 'stop'

/** Record what an attempt came to and take the email out of the queue, or put it back. */
async function settleQueuedMail(
  db: DbClient,
  mail: QueuedMail,
  attempt: Attempt | Returned | Waiting,
  deps: DrainDeps,
): Promise<AfterAttempt> {
  if ('returnTo' in attempt) {
    await returnDelivery(db, { id: mail.id, outboxId: mail.outboxId, reference: attempt.returnTo })
    return 'continue'
  }
  if ('waitUntil' in attempt) {
    const nextAttemptAt = new Date(attempt.waitUntil).toISOString()
    await rescheduleQueuedMail(db, mail.id, { attempts: mail.attempts, nextAttemptAt, error: mail.lastError })
    await updateMailProgress(db, mail.outboxId, { status: 'queued', attempts: mail.attempts, nextAttemptAt })
    return 'continue'
  }
  const now = (deps.now ?? Date.now)()
  if (attempt.sent) {
    // First, and on its own: from here on this row is never sent again,
    // whatever becomes of the two writes below.
    await markQueuedMailAccepted(db, mail.id)
    await settleCampaign(db, mail, { status: 'sent', providerMessageId: attempt.outcome.providerMessageId })
    await updateMailProgress(db, mail.outboxId, {
      status: 'sent',
      attempts: mail.attempts + 1,
      connector: attempt.outcome.connector,
      providerMessageId: attempt.outcome.providerMessageId,
      durationMs: attempt.outcome.durationMs,
      // Not an error: what the owner should know about this email (see `SiteMail.note`).
      error: attempt.note,
    })
    if (await removeQueuedMail(db, mail)) announceOutcome(db, mail, 'sent', null)
    return 'continue'
  }
  const seen = { connector: attempt.outcome?.connector, error: attempt.message, durationMs: attempt.outcome?.durationMs }
  if (attempt.outcome?.suspect) await markQueuedMailSuspect(db, mail.id, now)

  // An address only this email uses must never hold up the site's other email.
  const ownSender = attempt.outcome?.ownSender === true
  if (ownSender && mail.source === CAMPAIGN_MAIL_SOURCE && mail.reference) {
    await pauseForRefusedSender(db, { id: mail.id, outboxId: mail.outboxId, reference: mail.reference }, attempt.message)
    return 'continue'
  }
  if (attempt.retry === 'connector' && !ownSender) {
    // Not this email's failure, so no attempt is counted against it and it
    // is due the moment delivery resumes. The activity log shows the reason
    // now, not after a day of silent retries.
    const held = await holdQueuedMail(db, mail.id, attempt.message)
    await updateMailProgress(
      db,
      mail.outboxId,
      held
        ? { ...seen, status: 'queued', attempts: mail.attempts }
        : { ...seen, status: 'failed', attempts: mail.attempts, error: REMOVED_WHILE_SENDING },
    )
    if (attempt.connectorId) await pauseConnectorDelivery(db, attempt.connectorId, now)
    console.error('[mail] delivery is paused: the connector refuses the account or is not set up')
    return 'stop'
  }

  const attempts = mail.attempts + 1
  if (attempt.retry === 'slow-down') {
    // Several on their way at once may all be told so: that is one refusal, not many.
    if (now >= pausedUntil && attempt.connectorId) slowConnectorDown(attempt.connectorId, now)
    pausedUntil = now + SLOW_DOWN_PAUSE_MS
  }
  const delay = mailRetryDelayMs(attempts, (deps.random ?? Math.random)())
  if (attempt.retry === 'never') {
    await updateMailProgress(db, mail.outboxId, { ...seen, attempts, status: 'failed' })
    // Not wanted any more is not a failure.
    const status = attempt.reason === 'recipient_unavailable' ? 'skipped' : 'failed'
    await settleCampaign(db, mail, { status, reason: attempt.message })
    const removed = await removeQueuedMail(db, mail)
    console.error(`[mail] gave up on a "${mail.kind}" email after ${attempts} attempt(s)`)
    if (removed) announceOutcome(db, mail, 'failed', attempt.reason)
    return 'continue'
  }
  // A wait that would run past the last chance is cut short to it, so the
  // email gets its last try; only when that moment has itself passed is the
  // email given up on.
  const lastChance = lastChanceOf(mail)
  if (lastChance <= now) {
    await failExpiredMail(db, mail, { attempts, lastError: attempt.message, connector: seen.connector })
    return 'continue'
  }
  const wanted = mail.source === CAMPAIGN_MAIL_SOURCE && mail.reference ? await campaignRetryAt(db, mail.reference, now + delay) : now + delay
  const nextAttemptAt = new Date(Math.min(wanted, lastChance)).toISOString()
  // The queue first: a row that was removed meanwhile (its sender uninstalled,
  // its member deleted) must not leave the log saying "waiting" for ever.
  const put = await rescheduleQueuedMail(db, mail.id, { attempts, nextAttemptAt, error: attempt.message })
  await updateMailProgress(
    db,
    mail.outboxId,
    put
      ? { ...seen, attempts, status: 'queued', nextAttemptAt }
      : { ...seen, attempts, status: 'failed', error: REMOVED_WHILE_SENDING },
  )
  return attempt.retry === 'slow-down' ? 'stop' : 'continue'
}

const REMOVED_WHILE_SENDING = 'Removed from the queue while it was being sent.'

/** The activity-log sentence of an email that ran out of time. */
export function expiredMailMessage(lastError: string | null): string {
  const reason = 'Not sent: the time in which this email was of use ran out before it could be delivered.'
  return lastError ? `${reason} Last error: ${lastError}` : reason
}

async function failExpiredMail(
  db: DbClient,
  mail: QueuedMail,
  seen: { attempts: number; lastError: string | null; connector?: { id: string; label: string } },
): Promise<void> {
  if (mail.source === CAMPAIGN_MAIL_SOURCE && mail.reference) {
    const queuedAt = new Date(mail.deliverBefore - MAIL_DELIVERY_WINDOW_MS).toISOString()
    const defaults = await getMailDefaults(db)
    const returned = await returnUndeliverable(
      db,
      { id: mail.id, outboxId: mail.outboxId, reference: mail.reference },
      {
        connectorDown: !readyToSend(defaults) || (await connectorPauseReason(db, defaults.defaultConnectorId)) !== null,
        attempts: seen.attempts,
        sentMeanwhile: await hasMailSentSince(db, queuedAt),
        lastError: seen.lastError,
      },
    )
    if (returned) return
  }
  await updateMailProgress(db, mail.outboxId, {
    status: 'failed',
    attempts: seen.attempts,
    connector: seen.connector,
    error: expiredMailMessage(seen.lastError),
  })
  await settleCampaign(db, mail, { status: 'failed', reason: expiredMailMessage(seen.lastError) })
  const removed = await removeQueuedMail(db, mail)
  console.error(`[mail] a "${mail.kind}" email expired before it could be delivered`)
  if (removed) announceOutcome(db, mail, 'failed', 'expired')
}

/** Fail, without sending, every email whose deadline has passed. */
async function expireOverdueMail(db: DbClient, now: number): Promise<void> {
  for (;;) {
    const mail = await claimExpiredMail(db, now)
    if (!mail) return
    await failExpiredMail(db, mail, { attempts: mail.attempts, lastError: mail.lastError })
  }
}

/**
 * Emails a provider accepted whose acceptance could not be written to the
 * database at all. They are not sent again by this process; the bookkeeping
 * is finished the next time the row comes up.
 */
const acceptedUnrecorded = new Set<string>()
/** How often in a row the outcome of an attempt could not be recorded, per email. */
const unrecordedAttempts = new Map<string, number>()

/** Finish the bookkeeping of an email that was accepted but not recorded. */
async function finishAcceptedMail(db: DbClient, mail: QueuedMail): Promise<void> {
  try {
    await markMailSent(db, mail.outboxId, mail.attempts + 1)
    await settleCampaign(db, mail, { status: 'sent', providerMessageId: null })
    // The sender hears of it now: the pass that sent it never got this far.
    if (await removeQueuedMail(db, mail)) announceOutcome(db, mail, 'sent', null)
    acceptedUnrecorded.delete(mail.id)
    unrecordedAttempts.delete(mail.id)
  } catch (err) {
    // Still not recordable. The row stays marked, so it is not sent, and
    // the rest of the queue is not held up by it.
    console.error('[mail] an accepted email could not be recorded yet:', getErrorMessage(err, 'unknown error'))
  }
}

/** What has to be looked at now and then, whether or not anything can be sent. */
async function tidyQueue(db: DbClient, now: number): Promise<void> {
  await releaseStaleMailClaims(db, now)
  for (const mail of await listAcceptedMail(db)) await finishAcceptedMail(db, mail)
  // Expired email is failed even while nothing can be sent.
  await expireOverdueMail(db, now)
}

/** What became of one claimed email. */
interface Delivered {
  /** The provider has it. */
  accepted: boolean
  /** Whether the pass goes on. */
  next: AfterAttempt
  /** Nothing was learned about the connector from it. */
  neutral: boolean
}

/** Try one claimed email and record what came of it. Never throws. */
async function deliverQueuedMail(db: DbClient, mail: QueuedMail, deps: DrainDeps, context: CampaignContext): Promise<Delivered> {
  let accepted = acceptedUnrecorded.has(mail.id)
  try {
    if (accepted) {
      // The provider already has this one: record it, do not send it.
      await markQueuedMailAccepted(db, mail.id)
      await finishAcceptedMail(db, mail)
      return { accepted: false, next: 'continue', neutral: true }
    }
    let attempt: Attempt | Returned | Waiting
    try {
      attempt = await attemptQueuedMail(db, mail, deps, context)
    } catch (err) {
      // Not a delivery answer (the database, a bug): leave the email for a later try.
      attempt = { sent: false, message: getErrorMessage(err, 'Delivery failed'), retry: 'later', reason: 'expired' }
    }
    accepted = 'sent' in attempt && attempt.sent
    const next = await settleQueuedMail(db, mail, attempt, deps)
    unrecordedAttempts.delete(mail.id)
    return { accepted, next, neutral: !('sent' in attempt) || refusedForItsOwnReasons(attempt) }
  } catch (err) {
    // The outcome could not be recorded. If the provider took the email,
    // this process must not send it again; either way the row is put back
    // with a growing wait rather than tried again on every pass. Then
    // stop: whatever broke will break the next email too.
    console.error('[mail] an attempt could not be recorded:', getErrorMessage(err, 'unknown error'))
    if (accepted) acceptedUnrecorded.add(mail.id)
    const failures = (unrecordedAttempts.get(mail.id) ?? 0) + 1
    unrecordedAttempts.set(mail.id, failures)
    const retryAt = new Date((deps.now ?? Date.now)() + mailRetryDelayMs(failures, (deps.random ?? Math.random)())).toISOString()
    await backOffQueuedMail(db, mail.id, retryAt).catch(() => {
      // The database is unreachable; the stale-claim sweep frees the row later.
    })
    return { accepted, next: 'stop', neutral: false }
  }
}

/**
 * Try a paused connector with an email or a few, one after another. True when
 * one got through: the connector works again (`noteConnectorUse` lifted the
 * pause). An email refused for its recipient's own reasons says nothing about
 * the connector, so the next candidate gets the turn; any other answer leaves
 * it paused until the next turn.
 */
async function probeConnector(db: DbClient, deps: DrainDeps, context: CampaignContext): Promise<boolean> {
  const clock = deps.now ?? Date.now
  const probed: string[] = []
  while (probed.length < PROBE_CANDIDATES && !stopping && clock() >= pausedUntil) {
    const mail = await claimProbeMail(db, clock(), probed)
    if (!mail) return false
    const { accepted, next, neutral } = await deliverQueuedMail(db, mail, deps, context)
    if (accepted) return next === 'continue'
    if (!neutral || next === 'stop') return false
    probed.push(mail.id)
  }
  return false
}

/** When this process may hand over its next email, by the real clock. */
let nextSendAt = 0

/** Wait for this process's next turn to send, `intervalMs` after the last one. */
async function takeTurn(intervalMs: number): Promise<void> {
  if (intervalMs <= 0) return
  const now = Date.now()
  // A turn that came a little late is made up for, so that the speed holds; more than one never is.
  const at = Math.max(nextSendAt, now - intervalMs)
  nextSendAt = at + intervalMs
  if (at > now) await new Promise((resolve) => setTimeout(resolve, at - now))
}

/** Told when more campaign email fits in the queue. */
let onRoomForCampaigns: (() => void) | null = null

/** The campaigns hand their email over a little at a time, and are asked here for more. */
export function setCampaignRefill(refill: (() => void) | null): void {
  onRoomForCampaigns = refill
}

/**
 * Send everything that is due, several emails at once, then return. Several
 * drains, in one process or in several, may run at once. Exported for tests;
 * production code calls `startMailQueue` and `wakeMailQueue`.
 */
export async function drainMailQueue(db: DbClient, deps: DrainDeps = {}): Promise<void> {
  const clock = deps.now ?? Date.now
  const context = campaignContext(db)
  await tidyQueue(db, clock())
  let tidiedAt = clock()

  // Until an email got through, one at a time.
  let proven = false
  // A paused connector lets an email through now and then, as a probe. The
  // turn is only taken when there is something to probe with.
  const defaults = await getMailDefaults(db)
  if (readyToSend(defaults) && (await connectorPauseReason(db, defaults.defaultConnectorId)) !== null) {
    if (!(await hasDueMail(db, clock()))) return
    const gate = await takeConnectorProbe(db, defaults.defaultConnectorId, clock())
    if (gate === 'held') return
    if (gate === 'probe') {
      proven = await probeConnector(db, deps, context)
      if (!proven) return
    }
  }

  const pace = remember(async () => {
    const { defaultConnectorId } = await getMailDefaults(db)
    const connector = defaultConnectorId === null ? null : await getMailConnector(db, defaultConnectorId)
    return connector ? connectorPace(connector, clock()) : { intervalMs: 0, inFlight: 1 }
  }, PACE_TTL_MS)
  const onTheirWay = new Set<Promise<void>>()
  let going = true
  let campaignMail = 0
  const askForMore = () => {
    campaignMail = 0
    onRoomForCampaigns?.()
  }
  const send = (mail: QueuedMail) => {
    const sending = deliverQueuedMail(db, mail, deps, context).then(({ accepted, next }) => {
      if (accepted) proven = true
      if (next === 'stop') going = false
      onTheirWay.delete(sending)
    })
    onTheirWay.add(sending)
  }
  try {
    while (going && !stopping && clock() >= pausedUntil) {
      const { intervalMs, inFlight } = await pace()
      if (onTheirWay.size >= (proven ? inFlight : 1)) {
        await Promise.race(onTheirWay)
        continue
      }
      await takeTurn(deps.paceMs ?? intervalMs)
      // A pass may go on for hours while a broadcast leaves.
      if (clock() - tidiedAt >= TICK_INTERVAL_MS) {
        await tidyQueue(db, clock())
        tidiedAt = clock()
      }
      // What was learned while waiting counts for this email already.
      if (!going || stopping || clock() < pausedUntil) break
      const news = arrival.promise
      const mail = await claimNextDueMail(db, clock())
      if (mail) {
        send(mail)
        if (mail.source === CAMPAIGN_MAIL_SOURCE && ++campaignMail >= REFILL_AFTER) askForMore()
        continue
      }
      if (campaignMail > 0) askForMore()
      if (onTheirWay.size === 0) break
      // Nothing is due now, but a sign-in link may be before the slowest of these is done.
      await Promise.race([...onTheirWay, news])
    }
  } finally {
    await Promise.all(onTheirWay)
  }
}

/** Settled, and replaced, whenever something may have become due. */
let arrival = Promise.withResolvers<void>()

let boundDb: DbClient | null = null
let tickTimer: ReturnType<typeof setInterval> | null = null
let draining: Promise<void> | null = null
let wakeAgain = false

function runDrain(): void {
  if (!boundDb || stopping) return
  if (draining) {
    // A drain waiting for its last emails looks again now; one that is past
    // the row that was just added goes round once more.
    wakeAgain = true
    arrival.resolve()
    arrival = Promise.withResolvers<void>()
    return
  }
  const db = boundDb
  draining = drainMailQueue(db)
    .catch((err: unknown) => {
      console.error('[mail] queue drain failed:', getErrorMessage(err, 'unknown error'))
    })
    .finally(() => {
      draining = null
      if (wakeAgain) {
        wakeAgain = false
        runDrain()
      }
    })
}

/** Start the worker. Idempotent: a second call re-points it at `db`. */
export function startMailQueue(db: DbClient): void {
  boundDb = db
  stopping = false
  if (tickTimer !== null) return
  tickTimer = setInterval(runDrain, TICK_INTERVAL_MS)
  // Whatever a previous process left behind goes out now.
  runDrain()
}

/** Send what was just queued, or what a repaired connector can now take, without waiting for the next tick. */
export function wakeMailQueue(): void {
  runDrain()
}

/**
 * Stop the worker and wait for the emails in hand, so a shutdown never cuts
 * a hand-over in half. What is still queued goes out after the restart.
 */
export async function stopMailQueue(): Promise<void> {
  stopping = true
  if (tickTimer !== null) {
    clearInterval(tickTimer)
    tickTimer = null
  }
  await draining
  closeSmtpConnections()
  boundDb = null
}

/** Test seam: forget a provider's "slow down" between tests. */
export function __resetMailQueuePauseForTesting(): void {
  pausedUntil = 0
  nextSendAt = 0
  stopping = false
  __resetMailSpeedForTesting()
  acceptedUnrecorded.clear()
  unrecordedAttempts.clear()
}
