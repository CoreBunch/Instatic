/**
 * Accepting an email for delivery: checked, logged and stored for the worker
 * (`delivery.ts`), so that whoever asked for it does not wait for a provider.
 */
import { getMailTemplateDefinition } from '@core/mail'
import type { DbClient } from '../db/client'
import { CORE_MAIL_SOURCE, recordMail } from './activity'
import { connectorPauseReason } from './connectors'
import { getMailDefaults } from './defaults'
import { MAIL_DELIVERY_WINDOW_MS, wakeMailQueue } from './delivery'
import { reserveBacklogSlot, reserveRecipientSlot } from './limits'
import { encryptQueuedVariables, enqueueMail, type QueueTemplateMailInput } from './queue'
import {
  assertSendable,
  buildTemplateMail,
  captureAllowed,
  MailNotConfiguredError,
  MailTemplateDisabledError,
  readyToSend,
  type SendDeps,
} from './send'

/**
 * Accept an email for delivery. Resolves `queued` once it is safely stored,
 * `captured` on a development server with no connector, or `disabled` when
 * the owner has turned off this template. Throws
 * `MailNotConfiguredError` in production when email is not set up, and
 * `MailDeliveryError` for a recipient or subject that could add headers:
 * both are known before anything is queued.
 */
export async function queueTemplateMail(
  db: DbClient,
  input: QueueTemplateMailInput,
  deps: Pick<SendDeps, 'env'> & {
    /** Commit together with real delivery. Capture is unavailable because it exposes the body in Activity. */
    onQueued?: (tx: DbClient) => Promise<void>
  } = {},
): Promise<'queued' | 'captured' | 'disabled'> {
  // Rendering now proves the template exists and gives the log its subject.
  // The email is rendered again when it is sent, with the wording of then.
  let mail
  try {
    mail = await buildTemplateMail(db, input)
  } catch (err) {
    if (err instanceof MailTemplateDisabledError) return 'disabled'
    throw err
  }
  assertSendable(mail)
  const log = {
    kind: mail.kind,
    to: mail.to,
    subject: subjectForLog(input, mail.subject),
    source: input.source,
    sourceLabel: input.sourceLabel,
  }
  // A plugin's email takes its places in that plugin's limits inside the
  // transaction that accepts it, so a refusal or a failure gives them back.
  const limited = input.source !== undefined && input.source !== CORE_MAIL_SOURCE ? input.source : null
  // Counted under the name the sender used. A member and an address are
  // separate counts even when they are the same inbox: a shared count would
  // tell the sender which address a member has.
  const recipient = input.memberId !== undefined ? { member: input.memberId } : { address: input.to }
  const defaults = await getMailDefaults(db)
  if (!readyToSend(defaults)) {
    if (deps.onQueued || !captureAllowed(deps.env ?? process.env)) throw new MailNotConfiguredError()
    await db.transaction(async (tx) => {
      if (input.acceptOnce && !(await input.acceptOnce(tx))) return
      if (limited) await reserveRecipientSlot(tx, limited, recipient)
      await recordMail(tx, { ...log, status: 'captured', body: mail.text, error: mail.note })
    })
    return 'captured'
  }
  // An email accepted while delivery is paused says so from the start,
  // rather than looking as if it were about to leave.
  const paused = await connectorPauseReason(db, defaults.defaultConnectorId)
  const waitingFor = paused === null ? undefined : pausedMailMessage(paused)
  // Encrypted before the transaction opens: see `encryptQueuedVariables`.
  const payload = await encryptQueuedVariables(input.variables)
  const deliverBefore = input.deliverBefore ?? Date.now() + MAIL_DELIVERY_WINDOW_MS
  // One transaction: the log never shows a waiting email the queue does not hold.
  await db.transaction(async (tx) => {
    if (input.acceptOnce && !(await input.acceptOnce(tx))) return
    if (limited) {
      await reserveRecipientSlot(tx, limited, recipient)
      await reserveBacklogSlot(tx, limited)
    }
    await deps.onQueued?.(tx)
    const outboxId = await recordMail(tx, { ...log, status: 'queued', error: waitingFor })
    await enqueueMail(tx, {
      outboxId,
      kind: input.key,
      to: input.to,
      payload,
      deliverBefore,
      source: input.source,
      reference: input.reference,
      memberId: input.memberId,
      installId: input.installId,
    })
  })
  wakeMailQueue()
  return 'queued'
}

/**
 * The subject as the activity log keeps it. A customised subject may carry
 * the email's link, and a core template's link is a single-use credential
 * (invitation, password reset): the log must never hold it.
 */
function subjectForLog(input: QueueTemplateMailInput, subject: string): string {
  // A plugin's template never receives such a link: its subject is logged as sent.
  if (input.source !== undefined && input.source !== CORE_MAIL_SOURCE) return subject
  let logged = subject
  for (const variable of getMailTemplateDefinition(input.key)?.variables ?? []) {
    const value = input.variables[variable.name]
    if (variable.kind === 'link' && value) logged = logged.replaceAll(value, '[link]')
  }
  return logged
}

/** What the activity log says of an email accepted while its connector is paused. */
function pausedMailMessage(reason: string): string {
  return `Waiting: the connector is paused. ${reason}`
}
