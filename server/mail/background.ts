/**
 * Queue an email without making the request wait for it.
 *
 * The caller has already decided its response, so rendering the template and
 * writing to the queue add nothing to what, or how fast, the requester is
 * told. That matters where the response must not show whether an address has
 * an account. For the same reason the email is queued after its token is
 * committed, in its own transaction: if queueing fails the person can ask
 * again, and the failure is logged.
 *
 * The mail queue sends straight away and retries a temporary failure, but
 * never past `deliverBefore`: a link that arrives after it expired is worse
 * than none.
 *
 * An email that could not even be queued is not only a log line: the
 * activity log gets a failed entry, so the owner can see that someone was
 * left without their email.
 */
import type { DbClient } from '../db/client'
import { getErrorMessage } from '@core/utils/errorMessage'
import { recordMail } from './activity'
import { queueTemplateMail } from './delivery'

interface BackgroundMailInput {
  key: string
  to: string
  variables: Record<string, string>
  /** The moment the email stops being worth delivering (its link expires). */
  deliverBefore?: number
  /** Prefix of the log line when queueing fails, e.g. `[members] reset`. */
  logLabel: string
}

const pending = new Set<Promise<void>>()

export function queueMailInBackground(db: DbClient, input: BackgroundMailInput): void {
  const task = queueTemplateMail(db, {
    key: input.key,
    to: input.to,
    variables: input.variables,
    deliverBefore: input.deliverBefore,
  })
    .then(() => undefined)
    .catch(async (err: unknown) => {
      const reason = getErrorMessage(err, 'unknown error')
      console.error(`${input.logLabel} email was not queued:`, reason)
      await recordMail(db, {
        kind: input.key,
        to: input.to,
        subject: '(not queued)',
        status: 'failed',
        attempts: 0,
        error: `Not queued, so never sent: ${reason}`,
      }).catch((logErr: unknown) => {
        console.error(`${input.logLabel} the failure could not be logged either:`, getErrorMessage(logErr, 'unknown error'))
      })
    })
    .finally(() => {
      pending.delete(task)
    })
  pending.add(task)
}

/**
 * Keep work that runs after a response from being lost on shutdown: the
 * flush below waits for it. The task must handle its own failure.
 */
export function trackBackgroundTask(task: Promise<void>): void {
  pending.add(task)
  void task.finally(() => {
    pending.delete(task)
  })
}

/**
 * Wait until every email handed over so far is in the queue. The server
 * calls this on shutdown, so a restart never drops an email between a
 * request and the queue; tests call it before they look.
 */
export async function flushBackgroundMail(): Promise<void> {
  // A tracked task may hand over an email of its own, so wait until nothing is left.
  while (pending.size > 0) await Promise.all([...pending])
}
