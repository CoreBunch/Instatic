import type { MailSender } from '@core/mail'

/** A sender the way an inbox shows it. */
export function senderLine({ fromName, fromAddress }: MailSender): string {
  if (fromAddress === '') return 'No sender yet'
  return fromName ? `${fromName} <${fromAddress}>` : fromAddress
}
