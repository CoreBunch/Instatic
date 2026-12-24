/**
 * The addresses in a campaign's emails, `/_instatic/email/*`. All of them are
 * for machines or lead straight on; there is no page here.
 *
 *   POST unsubscribe/<token>   one-click unsubscribing (RFC 8058), sent by the mail client
 *   GET  unsubscribe/<token>   on to the page the owner chose for email preferences.
 *                              Changes nothing: scanners open every link in an email.
 *   GET  click/<token>         counts the click, then on to the link's address
 *   POST events/<connector>/<secret>   bounces and complaints from the provider
 */
import { getErrorMessage } from '@core/utils/errorMessage'
import type { DbClient } from '../../db/client'
import { jsonResponse, readTextBodyWithLimit, RequestBodyTooLargeError } from '../../http'
import { recordMemberActivity } from '../../members/activityHours'
import { setMailPreference, suppressMailAddress } from '../../members/mailPreferences'
import { getMemberPagePaths } from '../../members/pages'
import { findMemberById, recordMemberEvent } from '../../members/repository'
import { getMailConnector } from '../connectors'
import { findDeliveryByProviderId, markDelivery, recordClick } from './deliveries'
import { readProviderEvents, snsConfirmationUrl } from './providerEvents'
import { isProviderEventsSecret, PUBLIC_MAIL_PREFIX, readClickToken, readUnsubscribeToken } from './tokens'

const NO_STORE = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }
const MAX_EVENT_BYTES = 512 * 1024

const notFound = () => jsonResponse({ error: 'Not found' }, { status: 404, headers: NO_STORE })
const redirect = (location: string) => new Response(null, { status: 302, headers: { ...NO_STORE, location } })

/** Stop a member's broadcasts, and leave a line about it on their page. False when they were stopped already. */
async function unsubscribe(req: Request, db: DbClient, memberId: string, source: 'one_click' | 'provider'): Promise<boolean> {
  if (!(await setMailPreference(db, { memberId, status: 'unsubscribed', source }))) return false
  // Mail clients and providers post this, not the member: their address says nothing about the member.
  await recordMemberEvent(db, memberId, 'email_unsubscribed', { ipAddress: null, userAgent: req.headers.get('user-agent') })
  return true
}

async function handleUnsubscribe(req: Request, db: DbClient, token: string): Promise<Response> {
  const read = readUnsubscribeToken(token)
  if (!read) return notFound()
  if (req.method === 'POST') {
    if (!(await findMemberById(db, read.memberId))) return notFound()
    const changed = await unsubscribe(req, db, read.memberId, 'one_click')
    await markDelivery(db, read.deliveryId, 'unsubscribed_at', changed)
    return jsonResponse({ ok: true }, { headers: NO_STORE })
  }
  const page = (await getMemberPagePaths(db)).emailPreferences
  if (!page) return notFound()
  return redirect(`${page}${page.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`)
}

async function handleClick(req: Request, db: DbClient, token: string): Promise<Response> {
  const click = readClickToken(token)
  if (!click || !/^https?:\/\//i.test(click.url)) return notFound()
  if (req.method === 'GET') {
    try {
      const delivery = await recordClick(db, click.deliveryId, click.url)
      if (delivery && (await findMemberById(db, delivery.memberId))) await recordMemberActivity(db, delivery.memberId, Date.now())
    } catch (err) {
      // A click that is not counted must not keep the reader from the page.
      console.error('[mail] a click could not be recorded:', getErrorMessage(err, 'unknown error'))
    }
  }
  return redirect(click.url)
}

async function handleEvents(req: Request, db: DbClient, connectorId: string, secret: string): Promise<Response> {
  if (!isProviderEventsSecret(connectorId, secret)) return notFound()
  const connector = await getMailConnector(db, connectorId)
  if (!connector) return notFound()
  let text: string
  try {
    text = await readTextBodyWithLimit(req, MAX_EVENT_BYTES)
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) return jsonResponse({ error: 'Request too large' }, { status: 413, headers: NO_STORE })
    throw err
  }
  const confirm = connector.kind === 'ses' ? snsConfirmationUrl(text) : null
  if (confirm) {
    await fetch(confirm, { signal: AbortSignal.timeout(10_000), redirect: 'error' })
    return jsonResponse({ ok: true }, { headers: NO_STORE })
  }
  for (const event of readProviderEvents(connector.kind, text)) {
    const delivery = await findDeliveryByProviderId(db, event.providerMessageId)
    // The site's other email (sign-in links and the like) is reported here too, and is none of a campaign's business.
    if (!delivery) continue
    await markDelivery(db, delivery.id, `${event.what}_at`)
    const member = await findMemberById(db, delivery.memberId)
    // The address the email went to, which need not be the member's address of today, nor belong to a member any more.
    if (event.what !== 'unsubscribed' && delivery.addressHash) await suppressMailAddress(db, delivery.addressHash, member, event.what)
    if (member && event.what !== 'bounced') await unsubscribe(req, db, member.id, 'provider')
  }
  return jsonResponse({ ok: true }, { headers: NO_STORE })
}

export async function handlePublicMailRequest(req: Request, db: DbClient, url: URL): Promise<Response> {
  const [action, first, second, ...rest] = url.pathname.slice(PUBLIC_MAIL_PREFIX.length).split('/')
  const reads = req.method === 'GET' || req.method === 'HEAD'
  if (!first || rest.length > 0) return notFound()
  if (action === 'unsubscribe' && !second && (reads || req.method === 'POST')) return handleUnsubscribe(req, db, first)
  if (action === 'click' && !second && reads) return handleClick(req, db, first)
  if (action === 'events' && second && req.method === 'POST') return handleEvents(req, db, first, second)
  return notFound()
}
