/**
 * What a provider reports back about an email: it bounced for good, its
 * reader called it spam, or unsubscribed at the provider. Each provider posts
 * its own JSON; this turns them into one shape. Anything else they report
 * (delivered, opened, a temporary failure) is ignored.
 */
import { Type, type Static, type TSchema } from '@sinclair/typebox'
import type { MailConnectorKind } from '@core/mail'
import { safeParseValue } from '@core/utils/typeboxHelpers'

export interface ProviderEvent {
  providerMessageId: string
  what: 'bounced' | 'complained' | 'unsubscribed'
}

const Text = Type.Optional(Type.String())

function read<T extends TSchema>(schema: T, value: unknown): Static<T> | null {
  const parsed = safeParseValue(schema, value)
  return parsed.ok ? parsed.value : null
}

const ResendSchema = Type.Object({
  type: Type.String(),
  data: Type.Object({ email_id: Type.String(), bounce: Type.Optional(Type.Object({ type: Text })) }),
})
const PostmarkSchema = Type.Object({ RecordType: Type.String(), MessageID: Type.String(), Type: Text, SuppressSending: Type.Optional(Type.Boolean()), SuppressionReason: Text })
const MailgunSchema = Type.Object({
  'event-data': Type.Object({
    event: Type.String(),
    severity: Text,
    message: Type.Object({ headers: Type.Object({ 'message-id': Type.String() }) }),
  }),
})
const BrevoSchema = Type.Object({ event: Type.String(), 'message-id': Type.String() })
const SesSchema = Type.Object({
  notificationType: Text,
  eventType: Text,
  bounce: Type.Optional(Type.Object({ bounceType: Text })),
  mail: Type.Object({ messageId: Type.String() }),
})
const SnsSchema = Type.Object({ Type: Type.String(), Message: Text, SubscribeURL: Text })

type What = ProviderEvent['what'] | null

function resend(body: unknown): [string, What] | null {
  const event = read(ResendSchema, body)
  if (!event) return null
  const bounced = (event.type === 'email.bounced' && event.data.bounce?.type !== 'Transient') || event.type === 'email.suppressed'
  return [event.data.email_id, bounced ? 'bounced' : event.type === 'email.complained' ? 'complained' : null]
}

function postmark(body: unknown): [string, What] | null {
  const event = read(PostmarkSchema, body)
  if (!event) return null
  const what: What =
    event.RecordType === 'Bounce' && (event.Type === 'HardBounce' || event.Type === 'BadEmailAddress') ? 'bounced'
    : event.RecordType === 'SpamComplaint' ? 'complained'
    : event.RecordType === 'SubscriptionChange' && event.SuppressSending === true
      // Postmark also stops writing to an address by itself. That is not its owner saying no.
      ? event.SuppressionReason === 'HardBounce' ? 'bounced' : event.SuppressionReason === 'SpamComplaint' ? 'complained' : 'unsubscribed'
    : null
  return [event.MessageID, what]
}

function mailgun(body: unknown): [string, What] | null {
  const event = read(MailgunSchema, body)?.['event-data']
  if (!event) return null
  const what: What =
    event.event === 'failed' && event.severity === 'permanent' ? 'bounced'
    : event.event === 'complained' ? 'complained'
    : event.event === 'unsubscribed' ? 'unsubscribed'
    : null
  return [event.message.headers['message-id'], what]
}

const BREVO: Record<string, What> = {
  hard_bounce: 'bounced', invalid_email: 'bounced', blocked: 'bounced', spam: 'complained', complaint: 'complained', unsubscribed: 'unsubscribed',
}

function brevo(body: unknown): [string, What] | null {
  const event = read(BrevoSchema, body)
  return event && [event['message-id'], BREVO[event.event] ?? null]
}

function ses(body: unknown): [string, What] | null {
  const event = read(SesSchema, body)
  if (!event) return null
  const type = event.notificationType ?? event.eventType
  return [event.mail.messageId, type === 'Bounce' && event.bounce?.bounceType === 'Permanent' ? 'bounced' : type === 'Complaint' ? 'complained' : null]
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (_err) {
    // Not JSON is not an event.
    return null
  }
}

/**
 * Amazon reports through SNS, which first asks for its subscription to be
 * confirmed by opening an address. Returns that address, and only when it is
 * really Amazon's: this server opens it.
 */
export function snsConfirmationUrl(text: string): string | null {
  const message = read(SnsSchema, parseJson(text))
  if (message?.Type !== 'SubscriptionConfirmation' || !message.SubscribeURL) return null
  try {
    const url = new URL(message.SubscribeURL)
    return url.protocol === 'https:' && url.port === '' && url.username === '' && /^sns\.[a-z0-9-]+\.amazonaws\.com$/.test(url.hostname) ? url.toString() : null
  } catch (_err) {
    // Not an address at all.
    return null
  }
}

export function readProviderEvents(kind: MailConnectorKind, text: string): ProviderEvent[] {
  const body = parseJson(text)
  const entries = Array.isArray(body) ? body.slice(0, 500) : [body]
  return entries.flatMap((entry) => {
    let found: [string, What] | null = null
    switch (kind) {
      case 'resend': found = resend(entry); break
      case 'postmark': found = postmark(entry); break
      case 'mailgun': found = mailgun(entry); break
      case 'brevo': found = brevo(entry); break
      case 'ses': found = ses(parseJson(read(SnsSchema, entry)?.Message ?? '')); break
      case 'smtp': return []
    }
    // Some providers wrap the id in angle brackets here and not when they accept the email.
    return found?.[1] ? [{ providerMessageId: found[0].replace(/^<|>$/g, ''), what: found[1] }] : []
  })
}
