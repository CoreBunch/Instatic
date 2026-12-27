/** Making a queued email ready to hand over, with the wording and the recipients of this moment. */
import { getMailTemplateDefinition, type MailDefaults } from '@core/mail'
import { pluginMailTemplateDefinitions } from '@core/plugins/manifestMail'
import { getErrorMessage } from '@core/utils/errorMessage'
import type { DbClient } from '../db/client'
import { getInstalledPlugin } from '../repositories/plugins'
import { CORE_MAIL_SOURCE } from './activity'
import { campaignRetryAt, prepareCampaignMail, type CampaignContext } from './campaigns/compose'
import type { MailFailureReason } from './outcomes'
import type { QueuedMail } from './queue'
import {
  assertSendable,
  buildTemplateMail,
  MailTemplateDisabledError,
  MailTemplateInvalidError,
  MailVariableMissingError,
  type CarryOutcome,
  type SiteMail,
} from './send'
import type { MailRetry } from './smtpDriver'

export type Attempt =
  | { sent: true; outcome: Extract<CarryOutcome, { ok: true }>; note?: string }
  | {
      sent: false
      /** The sentence for the activity log. */
      message: string
      retry: MailRetry
      /** What the sender is told when this attempt is the email's last. */
      reason: MailFailureReason
      /** The connector to pause, when the failure was a connector's. */
      connectorId?: string
      outcome?: Extract<CarryOutcome, { ok: false }>
    }

/** An email ready to hand over and who it is from, or why there is none. */
type Prepared = { mail: SiteMail; sender: MailDefaults } | Extract<Attempt, { sent: false }>

/** Its campaign was paused while it was in line: it goes back to the campaign and leaves with the rest. */
export type Returned = { returnTo: string }

/** It was held until now, and now are the quiet hours. */
export type Waiting = { waitUntil: number }

/** Whether the plugin that queued `mail` is installed and its manifest still has the template. */
async function senderStillDeclares(db: DbClient, mail: QueuedMail): Promise<boolean> {
  const sender = await getInstalledPlugin(db, mail.source)
  if (!sender) return false
  // A manifest that cannot be read just now says nothing about the template.
  if (sender.kind !== 'ok') return true
  return pluginMailTemplateDefinitions(sender.plugin.manifest).some((definition) => definition.key === mail.kind)
}

/** Render a queued template email with the wording of now. */
export async function prepareTemplate(
  db: DbClient,
  mail: QueuedMail,
  variables: Record<string, string>,
  sender: MailDefaults,
): Promise<Prepared> {
  if (!getMailTemplateDefinition(mail.kind)) {
    // A plugin's templates are in the catalogue only while it is enabled. If
    // the plugin is still installed and still declares this template (it is
    // disabled, being upgraded or restarting), the email waits for it. The
    // template is gone for good only when the plugin is, or when an upgrade
    // dropped it.
    if (mail.source !== CORE_MAIL_SOURCE && (await senderStillDeclares(db, mail))) {
      return {
        sent: false,
        message: 'Waiting: the plugin that sends this email is not active.',
        retry: 'later',
        reason: 'expired',
      }
    }
    return {
      sent: false,
      message: 'The template of this email no longer exists: its plugin was removed or no longer declares it.',
      retry: 'never',
      reason: 'template_removed',
    }
  }
  let rendered
  try {
    rendered = await buildTemplateMail(db, { key: mail.kind, to: mail.to, variables }, 'deliver')
    assertSendable(rendered)
  } catch (err) {
    if (err instanceof MailTemplateDisabledError) {
      return { sent: false, message: err.message, retry: 'never', reason: 'template_disabled' }
    }
    // The template no longer renders a sendable message. Another try would
    // end the same way, and nothing is sent with a variable left in it.
    return {
      sent: false,
      message: getErrorMessage(err, 'The email could not be prepared.'),
      retry: 'never',
      reason:
        err instanceof MailTemplateInvalidError || err instanceof MailVariableMissingError
          ? 'template_invalid'
          : 'template_removed',
    }
  }
  return { mail: rendered, sender }
}

/** Render a broadcast's or an automation's email for its member, who may have changed their mind since. */
export async function prepareCampaign(
  db: DbClient,
  mail: QueuedMail,
  defaults: MailDefaults,
  context: CampaignContext,
  now: number,
  lastChance: number,
): Promise<Prepared | Returned | Waiting> {
  const prepared = mail.reference === null ? { skip: 'gone' } : await prepareCampaignMail(db, mail.reference, defaults, context)
  if ('wait' in prepared) return { returnTo: mail.reference! }
  if (!('skip' in prepared)) {
    const waitUntil = await campaignRetryAt(db, mail.reference!, now)
    // Not past its last moment: that would end it unsent.
    return waitUntil > now && waitUntil <= lastChance ? { waitUntil } : prepared
  }
  return { sent: false, message: `Not sent: ${prepared.skip}.`, retry: 'never', reason: 'recipient_unavailable' }
}
