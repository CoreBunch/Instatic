/**
 * How fast this process hands email to a connector: the speed its owner set,
 * and less for a while after the provider asked to slow down.
 *
 * In memory and per process: each server process keeps to the connector's
 * speed on its own, and learns of a throttle from its own refused request.
 */
import type { MailConnector } from '@core/mail'

/** The least a connector is slowed down to. Also the longest a shutdown waits for a turn: two seconds. */
const LEAST_PER_SECOND = 0.5
/** How much of the set speed is given back per minute without a refusal. */
const REGAINED_PER_MINUTE = 0.1
/** Emails on their way at once, however fast a connector may be. */
const IN_FLIGHT_AT_MOST = 50
/** Connections to one SMTP server. Many allow no more than a handful per account. */
export const SMTP_CONNECTIONS = 5

const slowed = new Map<string, { share: number; at: number }>()

function shareOf(connectorId: string, now: number): number {
  const last = slowed.get(connectorId)
  if (!last) return 1
  const share = last.share + (Math.max(0, now - last.at) / 60_000) * REGAINED_PER_MINUTE
  if (share < 1) return share
  slowed.delete(connectorId)
  return 1
}

/** The provider asked for less: half the present speed, and slowly back up from there. */
export function slowConnectorDown(connectorId: string, now: number): void {
  slowed.set(connectorId, { share: shareOf(connectorId, now) / 2, at: now })
}

/** The time between two emails, and how many may be on their way at once. */
export function connectorPace(
  connector: Pick<MailConnector, 'id' | 'kind' | 'emailsPerSecond'>,
  now: number,
): { intervalMs: number; inFlight: number } {
  const perSecond = Math.max(LEAST_PER_SECOND, connector.emailsPerSecond * shareOf(connector.id, now))
  // Room for answers that take two seconds before the speed suffers.
  const inFlight = Math.max(1, Math.min(Math.ceil(perSecond * 2), IN_FLIGHT_AT_MOST))
  return { intervalMs: 1000 / perSecond, inFlight: connector.kind === 'smtp' ? Math.min(inFlight, SMTP_CONNECTIONS) : inFlight }
}

export function __resetMailSpeedForTesting(): void {
  slowed.clear()
}
