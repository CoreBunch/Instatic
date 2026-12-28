/**
 * The addresses in a campaign's emails. Each carries what it needs and a
 * signature, so nothing has to be stored before an email is opened and an
 * unsubscribe link works for as long as the email exists.
 *
 * They only say which email and which member. An unsubscribe link lets
 * whoever holds it stop that member's broadcasts and take that back, and
 * nothing else: it signs nobody in and shows no address.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { deriveSigningKey } from '../../secrets/masterKey'

export const PUBLIC_MAIL_PREFIX = '/_instatic/email/'

/** Longer addresses are cut off or refused on the way, by mail clients and proxies. */
const MAX_TOKEN_LENGTH = 6000

function sign(purpose: string, value: string): string {
  return createHmac('sha256', deriveSigningKey(`mail-${purpose}`)).update(value).digest('base64url').slice(0, 32)
}

function verify(purpose: string, value: string, signature: string): boolean {
  const expected = Buffer.from(sign(purpose, value))
  const given = Buffer.from(signature)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

/** Split `value.signature` and check it. Null for anything this server did not sign. */
function open(purpose: string, token: string): string | null {
  const at = token.lastIndexOf('.')
  if (at <= 0 || token.length > MAX_TOKEN_LENGTH) return null
  const value = token.slice(0, at)
  return verify(purpose, value, token.slice(at + 1)) ? value : null
}

export interface UnsubscribeToken {
  memberId: string
  deliveryId: string
}

export function unsubscribeToken({ memberId, deliveryId }: UnsubscribeToken): string {
  const value = `${memberId}.${deliveryId}`
  return `${value}.${sign('unsubscribe', value)}`
}

export function readUnsubscribeToken(token: string): UnsubscribeToken | null {
  const [memberId, deliveryId, ...rest] = open('unsubscribe', token)?.split('.') ?? []
  return memberId && deliveryId && rest.length === 0 ? { memberId, deliveryId } : null
}

/** The address one-click unsubscribing posts to, and the visible links open. */
export function unsubscribeUrl(origin: string, token: UnsubscribeToken): string {
  return `${origin}${PUBLIC_MAIL_PREFIX}unsubscribe/${unsubscribeToken(token)}`
}

/** A counted link. The destination is part of what is signed, so this can never be made to lead anywhere else. One too long for that is left as it is. */
export function clickUrl(origin: string, deliveryId: string, url: string): string {
  const value = `${deliveryId}.${Buffer.from(url, 'utf8').toString('base64url')}`
  const token = `${value}.${sign('click', value)}`
  return token.length > MAX_TOKEN_LENGTH ? url : `${origin}${PUBLIC_MAIL_PREFIX}click/${token}`
}

export function readClickToken(token: string): { deliveryId: string; url: string } | null {
  const [deliveryId, encoded, ...rest] = open('click', token)?.split('.') ?? []
  if (!deliveryId || !encoded || rest.length > 0) return null
  return { deliveryId, url: Buffer.from(encoded, 'base64url').toString('utf8') }
}

/** Where a connector's provider reports to. The secret in it is what proves the report is the provider's. */
export function providerEventsPath(connectorId: string): string {
  return `${PUBLIC_MAIL_PREFIX}events/${connectorId}/${sign('events', connectorId)}`
}

export function isProviderEventsSecret(connectorId: string, secret: string): boolean {
  return verify('events', connectorId, secret)
}
