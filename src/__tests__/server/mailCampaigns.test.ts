import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { DEFAULT_MEMBER_SETTINGS } from '@core/members'
import { DEFAULT_CAMPAIGN_SETTINGS, EMPTY_MAIL_CONTENT, mailStarters, parseMailDesign, type AutomationCreate } from '@core/mail'
import { createCapabilityTestHarness, readJson, type CapabilityTestHarness } from '../helpers/capabilityHarness'
import { MAIN_SCOPE } from '../../../server/branches/scope'
import { getDraftSite, saveDraftSite } from '../../../server/repositories/site'
import { publishMemberPages } from '../helpers/memberPages'
import { createMailConnector } from '../../../server/mail/connectors'
import { saveMailDefaults } from '../../../server/mail/defaults'
import { __resetMailQueuePauseForTesting, drainMailQueue, setCampaignRefill } from '../../../server/mail/delivery'
import { getAutomation, saveAutomation } from '../../../server/mail/campaigns/automations'
import { holdCampaigns } from '../../../server/mail/campaigns/copies'
import { campaignHistory } from '../../../server/mail/campaigns/history'
import { campaignContext, campaignRetryAt, prepareCampaignMail, renderForMember } from '../../../server/mail/campaigns/compose'
import { readProviderEvents } from '../../../server/mail/campaigns/providerEvents'
import { runCampaigns } from '../../../server/mail/campaigns/scheduler'
import { saveCampaignSettings } from '../../../server/mail/campaigns/settings'
import { providerEventsPath } from '../../../server/mail/campaigns/tokens'
import { handlePublicMailRequest } from '../../../server/mail/campaigns/publicHandler'
import { handleMemberRequest } from '../../../server/members/handlers'
import { setMailPreference } from '../../../server/members/mailPreferences'
import { exportMemberData } from '../../../server/members/service'
import { anonymizeMember, createMember, findMemberById, giveMemberTag, saveMemberSettings, setMemberEmail, setMemberProfile } from '../../../server/members/repository'
import { listMailActivity } from '../../../server/mail/activity'
import { MailDeliveryError, type OutgoingMail } from '../../../server/mail/smtpDriver'

// Test JSON is asserted on, not trusted.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type CmsJson = any
const ORIGIN = 'http://localhost'
/** With no public origin configured, only this machine gets links. */
const LOCAL = '127.0.0.1'
const DAY = 24 * 60 * 60 * 1000
const TEXT = { format: 'text', subject: 'News for {member.firstName|you}', preheader: 'Hello', body: 'Hi {member.name|there}, [read it](https://example.com/post).', design: null, fromAddress: '', fromName: '', replyTo: '' } as const
const ALL = { match: 'all', conditions: [] } as const

describe('broadcasts and automations', () => {
  let h: CapabilityTestHarness
  let cookie: string
  let userId: string
  let connectorId: string
  let sent: OutgoingMail[]
  let now: number

  beforeEach(async () => {
    h = await createCapabilityTestHarness()
    cookie = await h.setupOwner()
    userId = (await h.db<{ id: string }>`select id from users limit 1`).rows[0]!.id
    const connector = await createMailConnector(h.db, { kind: 'resend', label: 'Resend', config: {}, secret: 'key-value-1234' }, userId)
    connectorId = connector.id
    await saveMailDefaults(h.db, { defaultConnectorId: connector.id, fromAddress: 'site@example.com', fromName: 'Site', replyTo: '' }, userId)
    const pages = await publishMemberPages(h.db, { emailPreferences: '/email' })
    await saveMemberSettings(h.db, { ...DEFAULT_MEMBER_SETTINGS, pages })
    await saveCampaignSettings(h.db, { ...DEFAULT_CAMPAIGN_SETTINGS, postalAddress: '1 Main St', quietFrom: 0, quietTo: 0 }, userId)
    sent = []
    now = Date.now() + 60_000
    __resetMailQueuePauseForTesting()
  })
  // Whatever a test did to its emails, the totals kept by the triggers match them.
  afterEach(async () => {
    try {
      await expectTotalsToMatch()
    } finally {
      await h.cleanup()
    }
  })

  async function expectTotalsToMatch(): Promise<void> {
    const iso = (value: CmsJson) => (value === null ? null : new Date(value).toISOString())
    const totals: Record<string, number[]> = {}
    const hours: Record<string, number[]> = {}
    const add = (into: Record<string, number[]>, key: string, flags: boolean[]) => {
      into[key] = flags.map((flag, at) => (into[key]?.[at] ?? 0) + Number(flag))
    }
    for (const row of (await h.db<CmsJson>`select * from mail_deliveries`).rows) {
      const back = row.bounced_at !== null || row.complained_at !== null
      add(totals, `${row.broadcast_id ?? row.automation_id}/${row.step_id ?? ''}`, [
        true, ['pending', 'queued'].includes(row.status), row.status === 'sent', row.status === 'failed', row.status === 'skipped',
        row.clicked_at !== null, row.bounced_at !== null, row.complained_at !== null, row.unsubscribed_at !== null,
        ['failed', 'skipped'].includes(row.status) || back,
      ])
      if (row.status === 'sent') {
        add(hours, `${iso(row.sent_at)!.slice(0, 13)}/${iso(row.clicked_at)?.slice(0, 13) ?? ''}`, [row.broadcast_id !== null, row.broadcast_id === null])
      }
    }
    const kept = (rows: CmsJson[], key: (row: CmsJson) => string, names: string[]) =>
      Object.fromEntries(rows.map((row) => [key(row), names.map((name) => Number(row[name]))]).filter(([, values]) => (values as number[]).some(Boolean)))
    expect(kept((await h.db`select * from mail_delivery_totals`).rows, (row) => `${row.campaign_id}/${row.step_id}`, [
      'recipients', 'waiting', 'sent', 'failed', 'skipped', 'clicked', 'bounced', 'complained', 'unsubscribed', 'problems',
    ])).toEqual(totals)
    expect(kept((await h.db`select * from mail_delivery_hours`).rows, (row) => `${row.sent_hour}/${row.clicked_hour}`, ['broadcasts', 'automations'])).toEqual(hours)
  }

  async function member(name: string, consent: 'subscribed' | 'unsubscribed' | null = 'subscribed'): Promise<string> {
    const created = await createMember(h.db, { email: `${name.toLowerCase()}@example.com`, passwordHash: null, profile: { name }, verified: true })
    if (consent) await setMailPreference(h.db, { memberId: created!.id, status: consent, source: 'admin' })
    return created!.id
  }
  async function api(method: string, path: string, body?: object, status?: number): Promise<CmsJson> {
    const res = await h.cms(`/admin/api/cms/mail/${path}`, { method, cookie, peer: LOCAL, ...(body ? { json: body } : {}) })
    const json = await readJson<CmsJson>(res)
    if (status !== undefined) expect([res.status, json]).toEqual([status, expect.anything()])
    return json
  }
  async function draft(input: object = {}): Promise<{ id: string; revision: number }> {
    const { broadcast } = await api('POST', 'broadcasts', { name: 'News', content: TEXT, ...input }, 201)
    return broadcast
  }
  async function turn(at = now): Promise<void> {
    await runCampaigns(h.db, at)
    await drainMailQueue(h.db, {
      now: () => Math.max(at, Date.now() + 1000),
      paceMs: 0,
      carrier: async (_connector, _sender, mail) => {
        sent.push(mail)
        return `provider-${mail.to}`
      },
    })
    await runCampaigns(h.db, at)
  }
  const pub = (method: string, address: string, body?: string) => {
    const url = new URL(address, ORIGIN)
    return handlePublicMailRequest(new Request(url, { method, ...(body ? { body } : {}) }), h.db, url)
  }

  it('sends a broadcast once to everyone who agreed, and says who was left out', async () => {
    await member('Ada')
    await member('Bob', 'unsubscribed')
    await member('Cy', null)
    const { count } = await api('POST', 'campaigns/audience', { audience: ALL, purpose: 'marketing' }, 200)
    expect(count).toMatchObject({ matched: 3, eligible: 1, excluded: [{ reason: 'unsubscribed', count: 1 }, { reason: 'not_asked', count: 1 }] })

    const broadcast = await draft()
    await api('POST', `broadcasts/${broadcast.id}/schedule`, { revision: broadcast.revision }, 200)
    await turn()
    await turn()
    expect(sent.map((mail) => mail.to)).toEqual(['ada@example.com'])
    const [mail] = sent
    expect(mail!.subject).toBe('News for Ada')
    expect(mail!.stream).toBe('broadcast')
    expect(mail!.headers!['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click')
    expect(mail!.text).toContain('1 Main St')
    expect(mail!.text).toContain('https://example.com/post')
    const after = (await api('GET', `broadcasts/${broadcast.id}`)).broadcast
    expect([after.status, after.stats.sent, after.stats.waiting]).toEqual(['sent', 1, 0])
    expect((await listMailActivity(h.db)).entries[0]).toMatchObject({ kindLabel: 'Broadcast', status: 'sent', sentBy: 'News' })
  })

  it('draws the last thirty days in the time zone of the site, with clicks only on the emails it counts', async () => {
    const at = Date.parse('2026-03-31T10:00:00.000Z')
    const [ada, bob, cy] = [await member('Ada'), await member('Bob'), await member('Cy', 'unsubscribed')]
    const { id } = await draft()
    const deliver = (memberId: string, sentAt: string, clickedAt: string | null) => h.db`
      insert into mail_deliveries (id, broadcast_id, member_id, status, send_at, sent_at, clicked_at, created_at)
      values (${`d-${memberId}`}, ${id}, ${memberId}, 'sent', ${sentAt}, ${sentAt}, ${clickedAt}, ${sentAt})`
    // Late on the 29th in UTC is the 30th in Prague, whose clocks changed that night.
    await deliver(ada, '2026-03-29T22:30:00.000Z', '2026-03-31T08:00:00.000Z')
    await deliver(bob, '2026-03-02T12:00:00.000Z', null)
    // Sent before the first day: neither it nor its click belongs here.
    await deliver(cy, '2026-02-20T12:00:00.000Z', '2026-03-20T12:00:00.000Z')
    await h.db`update mail_preferences set changed_at = ${'2026-03-15T12:00:00.000Z'} where member_id in (${ada}, ${cy})`
    await h.db`update mail_preferences set changed_at = ${'2025-01-01T12:00:00.000Z'} where member_id = ${bob}`

    const history = await campaignHistory(h.db, 'Europe/Prague', at)
    expect([history.length, new Set(history.map(({ date }) => date)).size, history[0]!.date, history[29]!.date]).toEqual([30, 30, '2026-03-02', '2026-03-31'])
    const on = (key: 'broadcastsSent' | 'broadcastsClicked' | 'subscribed') => history.filter((day) => day[key] > 0).map((day) => [day.date, day[key]])
    expect(on('broadcastsSent')).toEqual([['2026-03-02', 1], ['2026-03-30', 1]])
    expect(on('broadcastsClicked')).toEqual([['2026-03-31', 1]])
    expect(on('subscribed')).toEqual([['2026-03-15', 1]])
    expect((await api('GET', 'campaigns/history', undefined, 200)).history).toHaveLength(30)
  })

  it('counts a click, unsubscribes with one click and leaves the member out from then on', async () => {
    const ada = await member('Ada')
    const first = await draft()
    await api('POST', `broadcasts/${first.id}/schedule`, { revision: first.revision }, 200)
    await turn()
    const click = /href="([^"]*\/_instatic\/email\/click\/[^"]*)"/.exec(sent[0]!.html!)![1]!
    const followed = await pub('GET', click)
    expect([followed.status, followed.headers.get('location')]).toEqual([302, 'https://example.com/post'])
    expect((await pub('GET', click.replace(/.$/, (last) => (last === 'A' ? 'B' : 'A')))).status).toBe(404)

    const unsubscribe = sent[0]!.headers!['List-Unsubscribe']!.slice(1, -1)
    const opened = await pub('GET', unsubscribe)
    expect(opened.headers.get('location')).toStartWith('/email?token=')
    const status = async () => (await h.db<{ status: string }>`select status from mail_preferences where member_id = ${ada}`).rows[0]!.status
    expect(await status()).toBe('subscribed')
    expect((await pub('POST', unsubscribe, 'List-Unsubscribe=One-Click')).status).toBe(200)
    expect(await status()).toBe('unsubscribed')
    const { stats } = (await api('GET', `broadcasts/${first.id}`)).broadcast
    expect([stats.clicked, stats.unsubscribed]).toEqual([1, 1])
    const { report } = await api('GET', `broadcasts/${first.id}/report?show=clicked`, undefined, 200)
    expect([report.matching, report.links]).toEqual([1, [{ url: 'https://example.com/post', members: 1 }]])

    // The same link on the owner's page: the form there takes it back.
    const token = new URL(opened.headers.get('location')!, ORIGIN).searchParams.get('token')!
    const url = new URL('/_instatic/members/email/subscribe', ORIGIN)
    const req = new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) })
    // Set after construction: the test DOM's Request drops `origin`.
    req.headers.set('origin', ORIGIN)
    const res = await handleMemberRequest(req, h.db, url)
    expect(res.status).toBe(200)
    expect(await status()).toBe('subscribed')
  })

  it('refuses to send without what a broadcast needs, and says which', async () => {
    await member('Ada')
    const broadcast = await draft()
    await saveCampaignSettings(h.db, DEFAULT_CAMPAIGN_SETTINGS, userId)
    expect((await api('POST', `broadcasts/${broadcast.id}/schedule`, { revision: 1 }, 422)).error).toContain('postal address')
    await saveCampaignSettings(h.db, { ...DEFAULT_CAMPAIGN_SETTINGS, postalAddress: 'x' }, userId)
    const broken = await draft({ content: { ...TEXT, body: 'Hello {nobody}' } })
    expect((await api('POST', `broadcasts/${broken.id}/schedule`, { revision: 1 }, 422)).error).toContain('{nobody}')
    const empty = await draft({ audience: { match: 'all', conditions: [{ field: 'tag', op: 'has', tag: 'vip' }] } })
    expect((await api('POST', `broadcasts/${empty.id}/schedule`, { revision: 1 }, 422)).error).toContain('Nobody')
  })

  it('sends a broadcast about the site to every member, whatever they said about news', async () => {
    await member('Ada')
    await member('Bob', 'unsubscribed')
    await member('Cy', null)
    const suspended = await member('Dan')
    await h.db`update members set status = 'suspended' where id = ${suspended}`
    // Neither a postal address nor a page to unsubscribe on is needed.
    await saveCampaignSettings(h.db, { ...DEFAULT_CAMPAIGN_SETTINGS, quietFrom: 0, quietTo: 0 }, userId)
    await publishMemberPages(h.db, {})
    await saveMemberSettings(h.db, DEFAULT_MEMBER_SETTINGS)
    const news = await draft()
    expect((await api('POST', `broadcasts/${news.id}/schedule`, { revision: 1 }, 422)).error).toContain('postal address')
    const terms = await draft({ purpose: 'service' })
    await api('POST', `broadcasts/${terms.id}/schedule`, { revision: 1 }, 200)
    await turn()
    await turn()
    expect(sent.map((mail) => mail.to).sort()).toEqual(['ada@example.com', 'bob@example.com', 'cy@example.com'])
    expect([sent[0]!.stream, sent[0]!.headers?.['List-Unsubscribe'], sent[0]!.text!.includes('Unsubscribe')]).toEqual(['broadcast', undefined, false])
    const { broadcast: copy } = await api('POST', `broadcasts/${terms.id}/duplicate`, undefined, 201)
    expect(copy.purpose).toBe('service')
    // What was written in the other form is not sent, so it asks for nothing.
    const parked = await draft({ purpose: 'service', content: { ...TEXT, design: mailStarters('broadcast', '', () => crypto.randomUUID()).find((starter) => starter.id === 'newsletter')!.design } })
    await api('POST', `broadcasts/${parked.id}/schedule`, { revision: 1 }, 200)
    // One that offers a way out needs the page it leads to.
    const linked = await draft({ purpose: 'service', content: { ...TEXT, body: 'Terms. [Unsubscribe]({unsubscribe.link})' } })
    expect((await api('POST', `broadcasts/${linked.id}/schedule`, { revision: 1 }, 422)).error).toContain('page')
  })

  it('subscribes members who were never asked, and nobody who said no', async () => {
    const ada = await member('Ada', null)
    const bob = await member('Bob', null)
    const cy = await member('Cy', 'unsubscribed')
    await giveMemberTag(h.db, ada, 'vip', 'admin')
    await giveMemberTag(h.db, cy, 'vip', 'admin')
    const welcome = (await api('POST', 'automations', { ...automation(), trigger: { on: 'subscribed' } }, 201)).automation
    await api('POST', `automations/${welcome.id}/activate`, { revision: welcome.revision }, 200)
    const vip = { match: 'all', conditions: [{ field: 'tag', op: 'has', tag: 'vip' }] }

    const editor = await h.createRoleUser({ name: 'Newsletter', slug: 'newsletter', capabilities: ['mail.manage'] })
    expect((await h.cms('/admin/api/cms/mail/campaigns/subscribe', { method: 'POST', cookie: await h.stepUp(editor.cookie), json: { audience: vip } })).status).toBe(403)
    await api('POST', 'campaigns/subscribe', { audience: { match: 'all', conditions: [{ field: 'tag', op: 'has', tag: '' }] } }, 400)

    expect(await api('POST', 'campaigns/subscribe', { audience: vip }, 200)).toEqual({ subscribed: 1 })
    expect(await api('POST', 'campaigns/subscribe', { audience: vip }, 200)).toEqual({ subscribed: 0 })
    const { rows } = await h.db<{ member_id: string; status: string; source: string }>`select member_id, status, source from mail_preferences`
    expect(Object.fromEntries(rows.map((row) => [row.member_id, row.status]))).toEqual({ [ada]: 'subscribed', [cy]: 'unsubscribed' })
    // Nor without confirming who is asking.
    const manager = await h.createRoleUser({ name: 'Manager', slug: 'manager', capabilities: ['mail.manage', 'members.manage'] })
    expect((await h.cms('/admin/api/cms/mail/campaigns/subscribe', { method: 'POST', cookie: manager.cookie, json: { audience: vip } })).status).toBe(401)
    // Subscribed is subscribed, whoever did it: what waits for new subscribers starts.
    await turn()
    expect(sent.map((mail) => mail.to)).toEqual(['ada@example.com'])
    expect(await setMailPreference(h.db, { memberId: bob, status: 'subscribed', source: 'form' })).toBe(true)
    await turn()
    expect(sent.map((mail) => mail.to)).toEqual(['ada@example.com', 'bob@example.com'])
  })

  it('subscribes and unsubscribes one member by hand, whatever they said before', async () => {
    const change = (id: string, action: string) => h.cms(`/admin/api/cms/members/${id}/${action}`, { method: 'POST', cookie })
    const ada = await member('Ada', null)
    for (const [action, reach] of [['start-emails', 1], ['stop-emails', 0], ['start-emails', 1]] as const) {
      expect((await change(ada, action)).status).toBe(200)
      expect(await eligible()).toBe(reach)
    }
    await setMailPreference(h.db, { memberId: ada, status: 'unsubscribed', source: 'one_click' })
    expect((await change(ada, 'start-emails')).status).toBe(200)
    expect(await eligible()).toBe(1)
  })

  it('pauses with what is left, resumes, and never sends twice', async () => {
    for (const name of ['Ada', 'Bob', 'Cy']) await member(name)
    const broadcast = await draft()
    await api('POST', `broadcasts/${broadcast.id}/schedule`, { revision: 1 }, 200)
    await runCampaigns(h.db, now)
    expect((await h.db`select id from mail_queue`).rows).toHaveLength(3)
    await api('POST', `broadcasts/${broadcast.id}/pause`, undefined, 200)
    expect((await h.db`select id from mail_queue`).rows).toHaveLength(0)
    await turn()
    expect(sent).toHaveLength(0)
    await api('POST', `broadcasts/${broadcast.id}/resume`, undefined, 200)
    await turn()
    expect(sent.map((mail) => mail.to).sort()).toEqual(['ada@example.com', 'bob@example.com', 'cy@example.com'])
  })

  it('sends nothing from a copy of the site until its owner says so there', async () => {
    await member('Ada')
    const [sending, scheduled, unsent] = [await draft(), await draft(), await draft()]
    await api('POST', `broadcasts/${sending.id}/schedule`, { revision: 1 }, 200)
    await runCampaigns(h.db, now)
    await api('POST', `broadcasts/${scheduled.id}/schedule`, { revision: 1 }, 200)
    const { automation: welcome } = await api('POST', 'automations', { ...automation(), includeExisting: true }, 201)
    await api('POST', `automations/${welcome.id}/activate`, { revision: welcome.revision }, 200)
    expect((await h.db`select id from mail_queue`).rows).toHaveLength(1)

    // Twice: a snapshot is held when it is taken, and again when it is pushed.
    for (const statement of [...Object.values(holdCampaigns), ...Object.values(holdCampaigns)]) await h.db.unsafe(statement)
    await turn(now + DAY)
    expect(sent).toHaveLength(0)
    const broadcast = async (id: string) => (await api('GET', `broadcasts/${id}`)).broadcast
    expect([(await broadcast(sending.id)).status, (await broadcast(scheduled.id)).status]).toEqual(['paused', 'draft'])
    expect((await broadcast(sending.id)).lastError).toContain('twice')
    expect((await broadcast(scheduled.id)).lastError).toContain('schedule this again')
    expect((await broadcast(unsent.id)).lastError).toBeNull()
    const held = await getAutomation(h.db, welcome.id)
    expect([held?.status, held?.lastError]).toEqual(['paused', expect.stringContaining('twice')])

    await api('POST', `broadcasts/${sending.id}/resume`, undefined, 200)
    await turn(now + DAY)
    expect(sent.map((mail) => mail.to)).toEqual(['ada@example.com'])
  })

  it('targets tags, profile fields and what members did with an earlier broadcast', async () => {
    const ada = await member('Ada')
    const bob = await member('Bob')
    await giveMemberTag(h.db, ada, 'vip', 'admin')
    const eligible = async (...conditions: object[]) =>
      (await api('POST', 'campaigns/audience', { audience: { match: 'all', conditions }, purpose: 'marketing' }, 200)).count.eligible
    expect(await eligible({ field: 'tag', op: 'has', tag: 'vip' })).toBe(1)
    expect(await eligible({ field: 'tag', op: 'hasNot', tag: 'vip' })).toBe(1)
    expect(await eligible({ field: 'profile', op: 'is', key: 'name', value: 'ada' })).toBe(1)
    expect(await eligible({ field: 'profile', op: 'contains', key: 'name', value: 'D' })).toBe(1)
    // What is typed is plain text, and nothing typed finds nobody.
    expect(await eligible({ field: 'profile', op: 'contains', key: 'name', value: '%' })).toBe(0)
    expect(await eligible({ field: 'profile', op: 'contains', key: 'name', value: ' ' })).toBe(0)
    expect(await eligible({ field: 'joined', op: 'within', days: 7 })).toBe(2)
    expect(await eligible({ field: 'active', op: 'notWithin', days: 7 })).toBe(0)
    const broadcast = await draft()
    await api('POST', `broadcasts/${broadcast.id}/schedule`, { revision: 1 }, 200)
    await turn()
    await h.db`update mail_deliveries set clicked_at = ${new Date().toISOString()} where member_id = ${bob}`
    const { broadcast: followUp } = await api('POST', `broadcasts/${broadcast.id}/follow-up`, undefined, 201)
    expect(await eligible(...followUp.audience.conditions)).toBe(1)
  })

  it('stops writing to an address that bounced, even for a member who agreed', async () => {
    await member('Ada')
    const broadcast = await draft()
    await api('POST', `broadcasts/${broadcast.id}/schedule`, { revision: 1 }, 200)
    await turn()
    const event = JSON.stringify({ type: 'email.bounced', data: { email_id: 'provider-ada@example.com', bounce: { type: 'Permanent' } } })
    expect((await pub('POST', `${providerEventsPath(connectorId)}x`, event)).status).toBe(404)
    expect((await pub('POST', providerEventsPath(connectorId), event)).status).toBe(200)
    const { count } = await api('POST', 'campaigns/audience', { audience: ALL, purpose: 'marketing' })
    expect(count).toMatchObject({ eligible: 0, excluded: [{ reason: 'suppressed', count: 1 }] })
  })

  it('keeps a bounce that is reported before the email is on record', async () => {
    await member('Ada')
    const broadcast = await draft()
    await api('POST', `broadcasts/${broadcast.id}/schedule`, { revision: 1 }, 200)
    const event = JSON.stringify({ type: 'email.bounced', data: { email_id: 'provider-ada@example.com', bounce: { type: 'Permanent' } } })
    expect((await pub('POST', providerEventsPath(connectorId), event)).status).toBe(200)
    expect((await pub('POST', providerEventsPath(connectorId), event)).status).toBe(200)
    await turn()
    expect((await api('GET', `broadcasts/${broadcast.id}`)).broadcast.stats).toMatchObject({ sent: 1, bounced: 1 })
    expect(await eligible()).toBe(0)
    expect((await h.db`select what from mail_provider_reports`).rows).toEqual([])
  })

  it('sends a broadcast its owner timed while emails held for the morning fill the queue', async () => {
    await member('Ada')
    const later = new Date(now + 8 * 60 * 60 * 1000).toISOString()
    for (let at = 0; at < 310; at += 1) {
      await h.db`
        insert into mail_queue (id, outbox_id, kind, to_address, source, lane, payload_ciphertext, payload_iv, attempts, next_attempt_at, deliver_before)
        values (${`q${at}`}, ${`o${at}`}, 'broadcast', 'x@example.com', 'campaign', 2, ${new Uint8Array([1])}, ${new Uint8Array([1])}, 0, ${later}, ${new Date(now + DAY).toISOString()})
      `
    }
    await send()
    await turn()
    expect(sent.map((mail) => mail.to)).toEqual(['ada@example.com'])
  })

  it('notices at once that a broadcast was stopped, whatever a run remembers', async () => {
    await member('Ada')
    await member('Bob')
    const id = await send()
    await run()
    const context = campaignContext(h.db)
    const { rows } = await h.db<{ id: string }>`select id from mail_deliveries order by id`
    expect(await prepareCampaignMail(h.db, rows[0]!.id, context)).toHaveProperty('mail')
    await h.db`update mail_broadcasts set status = 'cancelled' where id = ${id}`
    expect(await prepareCampaignMail(h.db, rows[1]!.id, context)).toEqual({ skip: 'the broadcast was stopped' })
  })

  it('asks for more campaign email as the queue empties, and for none when nothing left', async () => {
    for (let at = 0; at < 120; at += 1) await member(`M${at}`)
    let asked = 0
    setCampaignRefill(() => { asked += 1 })
    try {
      const broadcast = await draft()
      await api('POST', `broadcasts/${broadcast.id}/schedule`, { revision: 1 }, 200)
      await turn()
      // After a hundred, and when the queue had nothing left.
      expect([sent.length, asked]).toEqual([120, 2])
      await turn()
      expect(asked).toBe(2)
    } finally {
      setCampaignRefill(null)
    }
  })

  it('walks a new member through an automation, once, and lets them out on a tag', async () => {
    const automation: AutomationCreate = {
      name: 'Welcome',
      trigger: { on: 'joined' },
      audience: { match: 'all', conditions: [] },
      steps: [
        { id: 's1', type: 'email', timing: 'now', content: { ...TEXT, subject: 'Welcome' } },
        { id: 's2', type: 'wait', amount: 2, unit: 'days' },
        { id: 's3', type: 'tag', op: 'add', tag: 'onboarded' },
        { id: 's4', type: 'email', timing: 'now', content: { ...TEXT, subject: 'Two days in' } },
      ],
      exitTag: 'customer',
      includeExisting: false,
      purpose: 'service',
    }
    await member('Old', null)
    await Bun.sleep(5)
    const created = (await api('POST', 'automations', automation, 201)).automation
    await api('POST', `automations/${created.id}/activate`, { revision: created.revision }, 200)
    await member('Ada', null)
    const cy = await member('Cy', null)
    await turn()
    await turn()
    // A service email needs no consent, and whoever joined before is left alone.
    expect(sent.map((mail) => `${mail.to} ${mail.subject}`).sort()).toEqual(['ada@example.com Welcome', 'cy@example.com Welcome'])
    expect(sent[0]!.headers).toBeUndefined()
    const midway = (await api('GET', `automations/${created.id}`)).automation
    expect([midway.members.active, midway.stepStats.s2.here, midway.stepStats.s1.stats.sent]).toEqual([2, 2, 2])

    await giveMemberTag(h.db, cy, 'customer', 'admin')
    await turn(now + DAY)
    await turn(now + 2 * DAY + 1000)
    expect(sent.slice(2).map((mail) => `${mail.to} ${mail.subject}`)).toEqual(['ada@example.com Two days in'])
    const done = (await api('GET', `automations/${created.id}`)).automation
    expect(done.members).toEqual({ active: 0, finished: 1, left: 1 })
  })

  const run = (at = now) => runCampaigns(h.db, at)
  const send = async (input: object = {}) => {
    const broadcast = await draft(input)
    await api('POST', `broadcasts/${broadcast.id}/schedule`, { revision: broadcast.revision }, 200)
    return broadcast.id
  }
  const read = async (id: string) => (await api('GET', `broadcasts/${id}`, undefined, 200)).broadcast
  const eligible = async (...conditions: object[]) =>
    (await api('POST', 'campaigns/audience', { audience: { match: 'all', conditions }, purpose: 'marketing' }, 200)).count.eligible

  it('leaves out a member whose own name breaks a link, and carries on with the others', async () => {
    const odd = await member('Odd')
    await setMemberProfile(h.db, odd, { name: '> <' })
    await member('Ada')
    const id = await send({ content: { ...TEXT, body: 'Hi {member.name}, [change what you get]({preferences.link}) any time, {member.name}.' } })
    await turn()
    expect(sent.map((mail) => mail.to)).toEqual(['ada@example.com'])
    expect(await read(id)).toMatchObject({ status: 'sent', stats: { sent: 1, skipped: 1 } })
  })

  it('goes on while many emails wait for another try', async () => {
    await member('Ada')
    const later = new Date(now + DAY).toISOString()
    for (let at = 0; at < 310; at += 1) {
      await h.db`
        insert into mail_queue (id, outbox_id, kind, to_address, source, lane, payload_ciphertext, payload_iv, attempts, next_attempt_at, deliver_before)
        values (${`q${at}`}, ${`o${at}`}, 'broadcast', 'x@example.com', 'campaign', 2, ${new Uint8Array([1])}, ${new Uint8Array([1])}, 3, ${later}, ${later})
      `
    }
    await send()
    await turn()
    expect(sent.map((mail) => mail.to)).toEqual(['ada@example.com'])
  })

  it('pauses when too many addresses bounce, and once told to go on it does', async () => {
    for (let at = 0; at < 310; at += 1) await member(`M${at}`)
    const id = await send()
    await run()
    await drainMailQueue(h.db, { now: () => Date.now() + 1000, paceMs: 0, carrier: async (_c, _s, mail) => `provider-${mail.to}` })
    await h.db`update mail_deliveries set bounced_at = ${new Date().toISOString()} where status = 'sent'`
    await run()
    expect(await read(id)).toMatchObject({ status: 'paused', stats: { sent: 300, waiting: 10 } })
    expect((await read(id)).lastError).toContain('300 of 300 addresses bounced')
    await Bun.sleep(5)
    await api('POST', `broadcasts/${id}/resume`, undefined, 200)
    await turn()
    expect(await read(id)).toMatchObject({ status: 'sent', stats: { sent: 310 } })
  })

  it('puts an email in the queue back when its broadcast was paused under it', async () => {
    await member('Ada')
    const id = await send()
    await run()
    // As when another process feeds the queue at the moment of the pause: the row was not there to be recalled.
    await h.db`update mail_broadcasts set status = 'paused' where id = ${id}`
    await turn()
    expect(sent).toEqual([])
    expect((await h.db`select id from mail_queue`).rows).toEqual([])
    expect((await read(id)).stats).toMatchObject({ waiting: 1, skipped: 0 })
    await api('POST', `broadcasts/${id}/resume`, undefined, 200)
    await turn()
    expect(sent).toHaveLength(1)
  })

  it('pauses, and says why, when something every email needs is gone', async () => {
    await member('Ada')
    const id = await send()
    const broken = { ...TEXT, body: 'For {member.company}' }
    await h.db`update mail_broadcasts set content_json = ${broken} where id = ${id}`
    await turn()
    expect(await read(id)).toMatchObject({ status: 'paused', stats: { waiting: 1 }, lastError: '{member.company} is not a variable of this email.' })
  })

  it('compares profile fields the way they are read, with accents and checkboxes', async () => {
    const ada = await member('Ada')
    const bob = await member('Bob')
    await setMemberProfile(h.db, ada, { name: 'Ada', country: 'Česko', vip: true })
    await setMemberProfile(h.db, bob, { name: 'Bob', country: 'Norge', vip: false })
    for (const value of ['Česko', 'česko', 'ČESKO']) {
      expect([value, await eligible({ field: 'profile', key: 'country', op: 'is', value })]).toEqual([value, 1])
      expect([value, await eligible({ field: 'profile', key: 'country', op: 'isNot', value })]).toEqual([value, 1])
    }
    expect(await eligible({ field: 'profile', key: 'vip', op: 'is', value: 'yes' })).toBe(1)
    expect(await eligible({ field: 'profile', key: 'vip', op: 'isNot', value: 'yes' })).toBe(1)
  })

  it('keeps a broadcast that another one chooses its members by', async () => {
    await member('Ada')
    const id = await send()
    await turn()
    const follow = await draft({ name: 'Reminder', audience: { match: 'all', conditions: [{ field: 'broadcast', op: 'notClicked', broadcastId: id }] } })
    expect((await api('DELETE', `broadcasts/${id}`, undefined, 409)).error).toContain('“Reminder”')
    await api('DELETE', `broadcasts/${follow.id}`, undefined, 200)
    await api('DELETE', `broadcasts/${id}`, undefined, 200)
  })

  it('remembers a bounced address, not the member who had it', async () => {
    const ada = await member('Ada')
    await send()
    await turn()
    await setMemberEmail(h.db, ada, 'new@example.com')
    // The report about the old address arrives after the member moved on.
    const event = JSON.stringify({ type: 'email.bounced', data: { email_id: 'provider-ada@example.com', bounce: { type: 'Permanent' } } })
    await pub('POST', providerEventsPath(connectorId), event)
    expect(await eligible()).toBe(1)
    await setMemberEmail(h.db, ada, 'ada@example.com')
    expect(await eligible()).toBe(0)
    await anonymizeMember(h.db, ada)
    await member('Ada')
    expect(await eligible()).toBe(0)
    await member('Bob')
    expect(await eligible()).toBe(1)
  })

  const senders = async (carrier?: (from: string) => void, at = now) => {
    const seen: string[] = []
    await runCampaigns(h.db, at)
    await drainMailQueue(h.db, {
      now: () => Math.max(at, Date.now() + 1000),
      paceMs: 0,
      carrier: async (_connector, sender, mail) => {
        carrier?.(sender.fromAddress)
        seen.push(`${sender.fromHeader} / ${sender.replyTo}`)
        return `provider-${mail.to}`
      },
    })
    await runCampaigns(h.db, at)
    return seen
  }
  const newsSender = { fromAddress: 'news@example.com', fromName: '', replyTo: 'desk@example.com' }

  it('sends from the email itself, else from the broadcast sender, else from the site', async () => {
    await member('Ada')
    await send()
    expect(await senders()).toEqual([expect.stringMatching(/^"?Site"? <site@example\.com> \/ $/)])
    await saveCampaignSettings(h.db, { ...DEFAULT_CAMPAIGN_SETTINGS, postalAddress: 'x', quietFrom: 0, quietTo: 0, sender: newsSender }, userId)
    await send()
    expect(await senders()).toEqual([expect.stringMatching(/^"?Site"? <news@example\.com> \/ desk@example\.com$/)])
    await send({ content: { ...TEXT, fromAddress: 'ada@example.com', fromName: 'Ada' } })
    expect(await senders()).toEqual([expect.stringMatching(/^"?Ada"? <ada@example\.com> \/ desk@example\.com$/)])
  })

  it('keeps an unfinished sender address in a draft, and does not send with it', async () => {
    await member('Ada')
    const { id, revision } = await draft({ content: { ...TEXT, fromAddress: 'news@' } })
    expect((await api('POST', `broadcasts/${id}/schedule`, { revision }, 422)).error).toContain('sender address is not a valid')
  })

  it('pauses only the broadcast whose own sender the provider refuses', async () => {
    await member('Ada')
    const id = await send({ content: { ...TEXT, fromAddress: 'typo@example.org' } })
    const refuse = (from: string) => {
      if (from === 'typo@example.org') throw new MailDeliveryError('Resend has not verified this domain.', { retry: 'connector' })
    }
    expect(await senders(refuse)).toEqual([])
    const { broadcast } = await api('GET', `broadcasts/${id}`)
    expect(broadcast).toMatchObject({ status: 'paused', stats: { waiting: 1, failed: 0 } })
    expect(broadcast.lastError).toContain('typo@example.org')
    // The site's other email goes on.
    expect((await h.db`select delivery_paused_at from mail_connectors`).rows[0]).toEqual({ delivery_paused_at: null })
    await send()
    expect(await senders(refuse)).toHaveLength(1)
  })

  it('lets a member subscribe again through any email they were sent', async () => {
    const ada = await member('Ada')
    await send()
    await turn()
    const link = sent[0]!.headers!['List-Unsubscribe']!.slice(1, -1)
    await setMailPreference(h.db, { memberId: ada, status: 'unsubscribed', source: 'admin' })
    const url = new URL('/_instatic/members/email/subscribe', ORIGIN)
    const req = new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: link.split('/').pop() }) })
    req.headers.set('origin', ORIGIN)
    expect((await handleMemberRequest(req, h.db, url)).status).toBe(200)
    expect(await eligible()).toBe(1)
  })

  const automation = (patch: Partial<AutomationCreate> = {}): AutomationCreate => ({
    name: 'Series', trigger: { on: 'joined' }, audience: { match: 'all', conditions: [] }, exitTag: null, includeExisting: true, purpose: 'service',
    steps: [{ id: 'a', type: 'email', timing: 'now', content: { ...TEXT, subject: 'One' } }], ...patch,
  })
  const start = async (input: AutomationCreate) => {
    const { id, revision } = (await api('POST', 'automations', input, 201)).automation
    await api('POST', `automations/${id}/activate`, { revision }, 200)
    return { id, revision }
  }

  it('serves the next wait in full when the steps before it are removed', async () => {
    await member('Ada')
    const steps: AutomationCreate['steps'] = [
      { id: 'w1', type: 'wait', amount: 1, unit: 'days' },
      { id: 'a', type: 'email', timing: 'now', content: { ...TEXT, subject: 'One' } },
      { id: 'w2', type: 'wait', amount: 3, unit: 'days' },
      { id: 'b', type: 'email', timing: 'now', content: { ...TEXT, subject: 'Two' } },
    ]
    const { id, revision } = await start(automation({ steps }))
    await turn()
    await api('PUT', `automations/${id}`, { ...automation({ steps: steps.slice(2) }), revision }, 200)
    await turn(now + 2 * DAY)
    expect(sent).toEqual([])
    await turn(now + 3 * DAY + 1000)
    expect(sent.map((mail) => mail.subject)).toEqual(['Two'])
  })

  it('decides again who is new when the trigger changes', async () => {
    const { id, revision } = await start(automation({ trigger: { on: 'tagged', tag: 'pro' }, includeExisting: false }))
    await member('Ada')
    await Bun.sleep(5)
    await api('POST', `automations/${id}/pause`, undefined, 200)
    const saved = (await api('PUT', `automations/${id}`, { ...automation({ includeExisting: false }), revision }, 200)).automation
    await api('POST', `automations/${id}/activate`, { revision: saved.revision }, 200)
    await Bun.sleep(5)
    await member('Bob')
    await turn()
    expect(sent.map((mail) => mail.to)).toEqual(['bob@example.com'])
  })

  it('sends nothing by itself in the quiet hours, and not to a member who left while it waited', async () => {
    const hour = (offset: number) => (new Date(now).getUTCHours() + offset) % 24
    await saveCampaignSettings(h.db, { ...DEFAULT_CAMPAIGN_SETTINGS, postalAddress: 'x', timeZone: 'UTC', quietFrom: hour(0), quietTo: hour(2) }, userId)
    const ada = await member('Ada')
    await member('Bob')
    await start(automation({ exitTag: 'customer' }))
    await turn()
    // Overdue, as after a pause or a restart: still not in the quiet hours.
    await h.db`update mail_deliveries set send_at = ${new Date(now - DAY).toISOString()}`
    await turn()
    expect(sent).toEqual([])
    await giveMemberTag(h.db, ada, 'customer', 'admin')
    await turn(now + 3 * 60 * 60 * 1000)
    expect(sent.map((mail) => mail.to)).toEqual(['bob@example.com'])
  })

  it('keeps the place of everyone when the connection was down for a day, and says so', async () => {
    await member('Ada')
    const broadcast = await draft()
    await api('POST', `broadcasts/${broadcast.id}/schedule`, { revision: 1 }, 200)
    await runCampaigns(h.db, now)
    await drainMailQueue(h.db, { now: () => now + DAY + 60_000, paceMs: 0, carrier: async () => { throw new Error('not reached') } })
    const { broadcast: held } = await api('GET', `broadcasts/${broadcast.id}`)
    expect([held.status, held.stats.waiting, held.stats.failed]).toEqual(['paused', 1, 0])
    expect(held.lastError).toContain('Nothing could be sent for a day')
    await api('POST', `broadcasts/${broadcast.id}/resume`, undefined, 200)
    await turn(now + DAY + 120_000)
    expect(sent.map((mail) => mail.to)).toEqual(['ada@example.com'])
  })

  it('gives up on one address after its second day, and does not stop the rest for it', async () => {
    await member('Ada')
    const { id } = await draft()
    await api('POST', `broadcasts/${id}/schedule`, { revision: 1 }, 200)
    await runCampaigns(h.db, now)
    const expire = (at: number) => drainMailQueue(h.db, { now: () => at, paceMs: 0, carrier: async () => { throw new Error('not reached') } })
    const tried = () => h.db`update mail_queue set attempts = 5, last_error = 'mailbox full'`
    await tried()
    await expire(now + DAY + 60_000)
    expect((await api('GET', `broadcasts/${id}`)).broadcast.status).toBe('paused')
    await api('POST', `broadcasts/${id}/resume`, undefined, 200)
    await runCampaigns(h.db, now + DAY + 120_000)
    await tried()
    await expire(now + 3 * DAY)
    expect((await api('GET', `broadcasts/${id}`)).broadcast.stats).toMatchObject({ failed: 1, waiting: 0 })
  })

  it('keeps the place of those an outage interrupted, though others got theirs', async () => {
    for (const name of ['Ada', 'Bob']) await member(name)
    const { id } = await draft()
    await api('POST', `broadcasts/${id}/schedule`, { revision: 1 }, 200)
    await runCampaigns(h.db, now)
    await h.db`update mail_queue set next_attempt_at = ${new Date(now + DAY).toISOString()} where id = (select min(id) from mail_queue)`
    await turn()
    expect(sent).toHaveLength(1)
    await h.db`update mail_connectors set delivery_paused_at = ${new Date(now).toISOString()}, last_error = 'key revoked'`
    await drainMailQueue(h.db, { now: () => now + DAY + 60_000, paceMs: 0, carrier: async () => { throw new Error('not reached') } })
    expect((await api('GET', `broadcasts/${id}`)).broadcast).toMatchObject({ status: 'paused', stats: { sent: 1, waiting: 1, failed: 0 } })
  })

  it('does not send what a paused connector held in the quiet hours', async () => {
    await member('Ada')
    await start(automation())
    await runCampaigns(h.db, now)
    expect((await h.db`select id from mail_queue`).rows).toHaveLength(1)
    const hour = new Date(now).getUTCHours()
    await saveCampaignSettings(h.db, { ...DEFAULT_CAMPAIGN_SETTINGS, postalAddress: 'x', timeZone: 'UTC', quietFrom: hour, quietTo: (hour + 2) % 24 }, userId)
    await turn()
    expect(sent).toEqual([])
    await turn(now + 3 * 60 * 60 * 1000)
    expect(sent.map((mail) => mail.to)).toEqual(['ada@example.com'])
  })

  it('tries again after the quiet hours, unless the owner chose the time', async () => {
    await member('Ada')
    const hour = new Date(now).getUTCHours()
    await saveCampaignSettings(h.db, { ...DEFAULT_CAMPAIGN_SETTINGS, postalAddress: 'x', timeZone: 'UTC', quietFrom: hour, quietTo: (hour + 2) % 24 }, userId)
    const broadcast = await draft()
    await api('POST', `broadcasts/${broadcast.id}/schedule`, { revision: 1 }, 200)
    await runCampaigns(h.db, now)
    const id = (await h.db<{ id: string }>`select id from mail_deliveries`).rows[0]!.id
    expect(await campaignRetryAt(h.db, id, now)).toBe(now)
    await h.db`update mail_broadcasts set timing_json = ${{ mode: 'smart', at: null, windowHours: 24 }}`
    expect(new Date(await campaignRetryAt(h.db, id, now)).getUTCHours()).toBe((hour + 2) % 24)
  })

  it('lets only someone who manages members save, copy or switch on an automation that changes tags', async () => {
    const editor = await h.createRoleUser({ name: 'Newsletter', slug: 'newsletter', capabilities: ['mail.manage'] })
    const confirmed = await h.stepUp(editor.cookie)
    const as = async (path: string, method: string, json?: object) => (await h.cms(`/admin/api/cms/mail/${path}`, { method, cookie: confirmed, peer: LOCAL, ...(json ? { json } : {}) })).status
    const tagged: AutomationCreate = { ...automation(), steps: [{ id: 't', type: 'tag', op: 'add', tag: 'vip' }] }
    const { id, revision } = (await api('POST', 'automations', tagged, 201)).automation
    expect(await as('automations', 'POST', tagged)).toBe(403)
    expect(await as(`automations/${id}`, 'PUT', { ...automation(), revision })).toBe(403)
    expect(await as(`automations/${id}/activate`, 'POST', { revision })).toBe(403)
    expect(await as(`automations/${id}/duplicate`, 'POST')).toBe(403)
    const plain = (await api('POST', 'automations', automation(), 201)).automation
    expect(await as(`automations/${plain.id}`, 'PUT', { ...tagged, revision: plain.revision })).toBe(403)
    expect(await as(`automations/${plain.id}`, 'PUT', { ...automation(), revision: plain.revision })).toBe(200)
    // Stopping one is always allowed.
    await api('POST', `automations/${id}/activate`, { revision }, 200)
    expect(await as(`automations/${id}/pause`, 'POST')).toBe(200)
    await api('POST', 'automations', { ...tagged, steps: [{ id: 't', type: 'tag', op: 'add', tag: 'instatic:x' }] }, 400)
  })

  it('switches on, and sends, only the version it checked', async () => {
    const broadcast = await draft()
    await api('POST', `broadcasts/${broadcast.id}/schedule`, { revision: broadcast.revision + 1 }, 409)
    const { id, revision } = (await api('POST', 'automations', automation(), 201)).automation
    await api('POST', `automations/${id}/activate`, { revision: revision + 1 }, 409)
  })

  it('sends a test to its author freely, and to anyone else only after step-up', async () => {
    const editor = await h.createRoleUser({ name: 'Newsletter', slug: 'newsletter', capabilities: ['mail.manage'] })
    const email = (await h.db<{ email: string }>`select email from users where id <> ${userId}`).rows[0]!.email
    const test = async (to: string, as = editor.cookie) => (await h.cms('/admin/api/cms/mail/campaigns/test', { method: 'POST', cookie: as, json: { to, content: TEXT } })).status
    expect(await test('stranger@example.com')).toBe(401)
    expect(await test(email.toUpperCase())).not.toBe(401)
    expect(await test('stranger@example.com', await h.stepUp(editor.cookie))).not.toBe(401)
  })

  it('does not take a change of address for joining', async () => {
    const old = await member('Old')
    await h.db`update members set email_verified_at = ${'2020-01-01T00:00:00.000Z'} where id = ${old}`
    await start(automation({ includeExisting: false }))
    await setMemberEmail(h.db, old, 'new@example.com')
    await turn()
    expect(sent).toEqual([])
  })

  const One = { id: 'a', type: 'email', timing: 'now', content: { ...TEXT, subject: 'One' } } as const
  const Two = { id: 'b', type: 'email', timing: 'now', content: { ...TEXT, subject: 'Two' } } as const
  const vip = { match: 'all', conditions: [{ field: 'tag', op: 'has', tag: 'vip' }] } as const
  const subjects = () => sent.map((mail) => mail.subject)

  it('sends an email before the check or the tag after it can let the member out', async () => {
    await member('Ada')
    await start(automation({ steps: [One, { id: 'c', type: 'check', audience: { match: 'all', conditions: [...vip.conditions] } }, Two] }))
    await start(automation({ steps: [One, { id: 't', type: 'tag', op: 'add', tag: 'done' }, Two], exitTag: 'done' }))
    for (const at of [now, now, now + DAY, now + 2 * DAY]) await turn(at)
    expect(subjects()).toEqual(['One', 'One'])
    expect((await h.db`select status, exit_reason from mail_automation_runs order by exit_reason`).rows).toEqual([
      { status: 'left', exit_reason: 'did not match a condition' }, { status: 'left', exit_reason: 'given the tag done' },
    ])
  })

  it('keeps the wait between two emails when it was paused before the first went out', async () => {
    await member('Ada')
    const { id, revision } = await start(automation({ steps: [One, { id: 'w', type: 'wait', amount: 3, unit: 'days' }, Two] }))
    await run()
    await api('POST', `automations/${id}/pause`, undefined, 200)
    await api('POST', `automations/${id}/activate`, { revision }, 200)
    now += 5 * DAY
    await turn()
    await turn()
    expect(subjects()).toEqual(['One'])
    await turn(now + 3 * DAY + 1000)
    expect(subjects()).toEqual(['One', 'Two'])
  })

  it('stops, rather than writes to everyone, when it cannot read whom it is for', async () => {
    await giveMemberTag(h.db, await member('Ada'), 'vip', 'admin')
    await member('Bob')
    const id = await send({ audience: vip })
    await h.db`update mail_broadcasts set audience_json = ${{ match: 'all', conditions: [{ field: 'country', op: 'is', value: 'CZ' }] }}`
    const series = await start(automation({ steps: [{ id: 'w', type: 'wait', amount: 1, unit: 'days' }, Two] }))
    await run()
    await h.db`update mail_automations set steps_json = ${JSON.stringify([{ id: 'w', type: 'new' }])}`
    await turn(now + 2 * DAY)
    expect(sent).toEqual([])
    expect(await read(id)).toMatchObject({ status: 'paused', lastError: expect.stringContaining('cannot be read') })
    await api('POST', `broadcasts/${id}/resume`, undefined, 422)
    await api('POST', `automations/${series.id}/activate`, { revision: series.revision }, 422)
    await api('PUT', `automations/${series.id}`, { ...automation(), revision: series.revision }, 422)
    // Opening a draft and saving it does not make it one for everyone.
    const unsent = await draft()
    await h.db`update mail_broadcasts set timing_json = ${{ mode: 'someday' }} where id = ${unsent.id}`
    const { name, content, audience, purpose, timing, revision } = await read(unsent.id)
    await api('PUT', `broadcasts/${unsent.id}`, { name, content, audience, purpose, timing, revision }, 422)
    expect((await h.db`select status, step_id from mail_automation_runs`).rows).toEqual([{ status: 'active', step_id: 'w' }, { status: 'active', step_id: 'w' }])
  })

  it('gives a member what it knows about their email, and keeps no trace of the address once they are deleted', async () => {
    const ada = await member('Ada')
    const broadcast = await draft()
    await api('POST', `broadcasts/${broadcast.id}/schedule`, { revision: 1 }, 200)
    await turn()
    const record = (await findMemberById(h.db, ada))!
    expect(await exportMemberData(h.db, record)).toMatchObject({ emailSuppressed: false, emailsReceived: [{ name: 'News', clickedAt: null }] })
    await anonymizeMember(h.db, ada)
    expect((await h.db`select status, address_hash from mail_deliveries`).rows).toEqual([{ status: 'sent', address_hash: null }])
  })

  it('copies an automation as a draft of its own', async () => {
    const { id } = await start(automation())
    const { automation: copy } = await api('POST', `automations/${id}/duplicate`, undefined, 201)
    expect([copy.id === id, copy.name, copy.status, copy.steps.length]).toEqual([false, 'Series (copy)', 'draft', 1])
  })

  it('does not save over an automation that was switched on meanwhile', async () => {
    const { id, revision } = (await api('POST', 'automations', automation({ includeExisting: false }), 201)).automation
    const before = (await getAutomation(h.db, id))!
    await api('POST', `automations/${id}/activate`, { revision }, 200)
    const { steps } = before
    expect(await saveAutomation(h.db, before, { ...automation({ includeExisting: false }), steps, revision })).toBe(false)
    expect((await getAutomation(h.db, id))!.activatedAt).not.toBeNull()
  })

  it('hands the builder the classes of the site that stand on their own, with what they refer to', async () => {
    const site = (await getDraftSite(h.db, MAIN_SCOPE))!
    const rule = (id: string, selector: string, order: number, styles: Record<string, unknown>, kind: 'class' | 'ambient' = 'class') =>
      ({ id, name: id, kind, selector, order, styles, contextStyles: {}, createdAt: 0, updatedAt: 0 })
    const rules = [
      rule('cta', '.cta', 2, { color: 'var(--brand)' }), rule('lead', '.lead', 1, { fontSize: '2rem' }),
      rule('hover', '.cta:hover', 3, { color: 'red' }), rule('root', ':root', 0, { '--brand': '#123456' }, 'ambient'),
    ]
    await saveDraftSite(h.db, MAIN_SCOPE, { ...site, styleRules: Object.fromEntries(rules.map((item) => [item.id, item])) })
    const styles = await api('GET', 'site-styles', undefined, 200)
    expect(styles.classes.map((item: CmsJson) => item.id)).toEqual(['lead', 'cta'])
    expect(styles.css).toContain('--brand: #123456')
    expect(styles.contexts.length).toBe(site.breakpoints.length)
  })

  it('keeps designs to start other emails from', async () => {
    let ids = 0
    const { design } = mailStarters('broadcast', '', () => `n${(ids += 1)}`)[0]!
    const { designs } = await api('POST', 'designs', { name: ' Monthly ', purpose: 'broadcast', design }, 201)
    expect(designs).toEqual([{ id: expect.any(String), name: 'Monthly', purpose: 'broadcast', createdAt: expect.any(String), design: expect.anything() }])
    expect(parseMailDesign(designs[0].design)).toEqual(design)
    await api('POST', 'designs', { name: 'Broken', purpose: 'broadcast', design: { ...design, tree: { rootNodeId: 'gone', nodes: {} } } }, 400)
    expect((await api('DELETE', `designs/${designs[0].id}`, undefined, 200)).designs).toEqual([])
    await api('DELETE', `designs/${designs[0].id}`, undefined, 404)
  })

  it('describes the pictures of a design as the media library does', async () => {
    await h.db`
      insert into media_assets (id, filename, mime_type, size_bytes, storage_path, public_path, storage_adapter_id, externally_hosted, alt_text, width, height, uploaded_by_user_id)
      values ('hut', 'hut.png', 'image/png', 100, 'hut.png', '/uploads/hut.png', '', ${false}, 'A hut in the snow', 300, 200, ${userId})`
    let ids = 0
    const { design } = mailStarters('broadcast', '', () => `n${(ids += 1)}`)[0]!
    const section = design.tree.nodes[design.tree.nodes[design.tree.rootNodeId]!.children[0]!]!
    for (const [id, src] of [['known', '/uploads/hut.png'], ['gone', '/uploads/gone.png']] as const) {
      design.tree.nodes[id] = { id, moduleId: 'base.image', props: { src }, breakpointOverrides: {}, children: [], classIds: [], parentId: section.id }
      section.children.push(id)
    }
    const content = { ...EMPTY_MAIL_CONTENT, format: 'design' as const, subject: 'Hut', design }
    const { html, issues } = await renderForMember(h.db, { content, purpose: 'service', member: null, deliveryId: null, origin: 'https://site.test' })
    expect(html).toMatch(/<img src="https:\/\/site\.test\/uploads\/hut\.png" alt="A hut in the snow" width="300"/)
    expect(issues.map(({ level, nodeId }) => [level, nodeId])).toEqual([['warning', 'gone']])
  })

  it('reads why Postmark stopped writing to an address', () => {
    const event = (SuppressionReason: string) =>
      readProviderEvents('postmark', JSON.stringify({ RecordType: 'SubscriptionChange', MessageID: 'm', SuppressSending: true, SuppressionReason })).map(({ what }) => what)
    expect([event('HardBounce'), event('SpamComplaint'), event('ManualSuppression')]).toEqual([['bounced'], ['complained'], ['unsubscribed']])
  })
})
