/**
 * Admin user invitations: who may invite to which role, the single-use link,
 * what the directory offers, and the unauthenticated accept endpoints.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { createCapabilityTestHarness, readJson, type CapabilityTestHarness } from '../helpers/capabilityHarness'
import { userInvitationPerIpRateLimit } from '../../../server/auth/rateLimit'
import { PASSWORD_RESET_MAIL_KEY } from '../../../server/auth/passwordReset'
import { resetPublicOrigins, stampSocketIp } from '../../../server/auth/security'
import { USER_INVITATION_MAIL_KEY, userInvitationAvailability } from '../../../server/auth/userInvitations'
import { handleCmsRequest } from '../../../server/handlers/cms'
import { createMailConnector } from '../../../server/mail/connectors'
import { saveMailDefaults } from '../../../server/mail/defaults'
import { queueTemplateMail } from '../../../server/mail/accept'
import { drainMailQueue } from '../../../server/mail/delivery'
import { setMailTemplateSending } from '../../../server/mail/discard'
import { saveMailTemplate } from '../../../server/mail/templates'
import { listAuditEvents } from '../../../server/repositories/audit'

/** The wording an owner saves for a template, as plain text. */
function textEdit(subject: string, body: string) {
  return { format: 'text' as const, subject, preheader: '', body, design: null, fromAddress: '', fromName: '', replyTo: '' }
}

const IP = '203.0.113.91'

describe('admin user invitations', () => {
  let h: CapabilityTestHarness
  let owner: string
  let ownerId: string
  const email = 'invited@example.com'
  const password = 'a-new-password-for-the-invite'
  /** With no public origin configured, only this machine gets links. */
  const LOCAL = '127.0.0.1'

  beforeEach(async () => {
    h = await createCapabilityTestHarness()
    owner = await h.setupOwner()
    const { rows } = await h.db<{ id: string }>`select id from users where role_id = 'owner'`
    ownerId = rows[0].id
    userInvitationPerIpRateLimit.reset(IP)
  })
  afterEach(async () => {
    resetPublicOrigins()
    await h.cleanup()
  })

  function invite(delivery: 'link' | 'email' = 'link', roleId = 'client', cookie = owner, to = email) {
    return h.cms('/admin/api/cms/users/invite', { method: 'POST', cookie, peer: LOCAL, json: { email: to, delivery, roleId } })
  }
  function tokenOf(link: string): string {
    return new URLSearchParams(new URL(link).hash.slice(1)).get('invite') ?? ''
  }
  function accept(link: string, candidate = password) {
    return h.cms('/admin/api/cms/invitations/accept', { method: 'POST', json: { token: tokenOf(link), password: candidate } })
  }
  async function isLive(link: string): Promise<boolean> {
    const res = await h.cms('/admin/api/cms/invitations/check', { method: 'POST', json: { token: tokenOf(link) } })
    return (await readJson<{ valid: boolean }>(res)).valid
  }
  async function issueLink() {
    const res = await invite()
    expect(res.status).toBe(201)
    expect(res.headers.get('cache-control')).toBe('no-store')
    return (await readJson<{ link: string }>(res)).link
  }
  async function setUpEmail() {
    const connector = await createMailConnector(h.db, {
      kind: 'smtp', label: 'Test relay', config: { host: 'smtp.example.com', port: 587, username: 'mailer' }, secret: 'test-secret',
    }, ownerId)
    await saveMailDefaults(h.db, { defaultConnectorId: connector.id, fromAddress: 'sender@example.com', fromName: '', replyTo: '' }, ownerId)
  }
  async function offered(): Promise<{ link: boolean; email: boolean }> {
    const res = await h.cms('/admin/api/cms/users', { cookie: owner, peer: LOCAL })
    return (await readJson<{ invitations: { link: boolean; email: boolean } }>(res)).invitations
  }

  it('replaces pending links and activates the assigned role exactly once', async () => {
    const old = await issueLink()
    const link = await issueLink()
    expect(await isLive(old)).toBe(false)
    expect(await isLive(link)).toBe(true)
    expect((await accept(old)).status).toBe(400)
    expect((await accept(link, 'short')).status).toBe(400)
    const responses = await Promise.all([accept(link), accept(link)])
    expect(responses.map((r) => r.status).sort()).toEqual([200, 400])
    expect(await isLive(link)).toBe(false)
    const login = await h.cms('/admin/api/cms/login', { method: 'POST', json: { email, password } })
    expect(login.status).toBe(200)
    expect((await invite()).status).toBe(409)
    const { rows } = await h.db`select status, role_id, invitation_hash from users where email = ${email}`
    expect(rows[0]).toEqual({ status: 'active', role_id: 'client', invitation_hash: null })
    const actions = (await listAuditEvents(h.db)).map((event) => event.action)
    expect(actions).toContain('user.invite')
    expect(actions).toContain('user.invite.accept')
  })

  it('stores only a hash of the token', async () => {
    const link = await issueLink()
    const { rows } = await h.db<{ invitation_hash: string }>`select invitation_hash from users where email = ${email}`
    expect(rows[0].invitation_hash).toMatch(/^[a-f0-9]{64}$/)
    expect(rows[0].invitation_hash).not.toBe(tokenOf(link))
  })

  it('rejects expired links, deleted accounts and grants outside the inviter’s authority', async () => {
    const manager = await h.createRoleUser({ name: 'User manager', slug: 'user-manager', capabilities: ['users.manage'] })
    expect((await invite('link', 'admin', await h.stepUp(manager.cookie))).status).toBe(403)
    expect((await invite('link', 'owner')).status).toBe(400)
    expect((await h.db`select id from users where email = ${email}`).rows).toHaveLength(0)
    const expired = await issueLink()
    await h.db`update users set invitation_expires_at = ${new Date(0).toISOString()} where email = ${email}`
    expect(await isLive(expired)).toBe(false)
    expect((await accept(expired)).status).toBe(400)
    const link = await issueLink()
    const { rows } = await h.db<{ id: string }>`select id from users where email = ${email}`
    expect((await h.cms(`/admin/api/cms/users/${rows[0].id}`, { method: 'DELETE', cookie: owner })).status).toBe(200)
    expect((await accept(link)).status).toBe(400)
  })

  it('cannot be used to take over or re-role an account', async () => {
    // A pending admin invitation is not reissued by someone who cannot assign admin.
    const adminLink = await (async () => {
      const res = await invite('link', 'admin')
      return (await readJson<{ link: string }>(res)).link
    })()
    const manager = await h.createRoleUser({ name: 'User manager', slug: 'user-manager', capabilities: ['users.manage'] })
    const managerCookie = await h.stepUp(manager.cookie)
    expect((await invite('link', 'admin', managerCookie)).status).toBe(403)
    // Nor is it swapped to another role under the same address.
    expect((await invite('link', 'client')).status).toBe(409)
    expect(await isLive(adminLink)).toBe(true)

    // An existing account is never touched by an invitation to its address.
    const before = await h.db`select password_hash, status, role_id, invitation_hash from users where email = ${manager.email}`
    expect((await invite('link', 'client', owner, manager.email.toUpperCase())).status).toBe(409)
    const after = await h.db`select password_hash, status, role_id, invitation_hash from users where email = ${manager.email}`
    expect(after.rows[0]).toEqual(before.rows[0])
  })

  it('withdraws the link when the pending user is edited', async () => {
    const link = await issueLink()
    const { rows } = await h.db<{ id: string }>`select id from users where email = ${email}`
    const patched = await h.cms(`/admin/api/cms/users/${rows[0].id}`, { method: 'PATCH', cookie: owner, json: { roleId: 'admin' } })
    expect(patched.status).toBe(200)
    expect(await isLive(link)).toBe(false)
    expect((await accept(link)).status).toBe(400)
  })

  it('needs users.manage and a fresh step-up', async () => {
    const editor = await h.createRoleUser({ name: 'No users', slug: 'no-users', capabilities: ['audit.read'] })
    expect((await invite('link', 'client', await h.stepUp(editor.cookie))).status).toBe(403)
    const manager = await h.createRoleUser({ name: 'User manager', slug: 'user-manager', capabilities: ['users.manage'] })
    // Without a fresh password confirmation the session is asked to step up.
    expect((await invite('link', 'client', manager.cookie)).status).toBe(401)
    expect((await invite('link', 'client', '')).status).toBe(401)
    expect((await h.db`select id from users where email = ${email}`).rows).toHaveLength(0)
  })

  it('limits the unauthenticated endpoints per IP', async () => {
    const link = await issueLink()
    function post(path: string, json: unknown): Promise<Response> {
      const req = new Request(`http://localhost/admin/api/cms/invitations/${path}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json),
      })
      stampSocketIp(req, IP)
      return handleCmsRequest(req, h.db)
    }
    for (let i = 0; i < 20; i += 1) {
      expect((await post('check', { token: 'x'.repeat(43) })).status).toBe(200)
    }
    const blocked = await post('accept', { token: tokenOf(link), password })
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('retry-after')).not.toBeNull()
    expect((await post('check', { token: tokenOf(link) })).status).toBe(429)
    // The refused attempt did not spend the link.
    expect(await isLive(link)).toBe(true)
  })

  it('offers only the kinds of invitation that can work', async () => {
    expect(await offered()).toEqual({ link: true, email: false })
    expect((await invite('email')).status).toBe(409)
    expect((await h.db`select id from users where email = ${email}`).rows).toHaveLength(0)

    await setUpEmail()
    expect(await offered()).toEqual({ link: true, email: true })

    // The owner switched the invitation email off: not offered, and refused.
    await setMailTemplateSending(h.db, USER_INVITATION_MAIL_KEY, false)
    expect(await offered()).toEqual({ link: true, email: false })
    expect((await invite('email')).status).toBe(409)
    expect((await h.db`select id from users where email = ${email}`).rows).toHaveLength(0)
    await setMailTemplateSending(h.db, USER_INVITATION_MAIL_KEY, true)

    // A site that does not know its address cannot make a link of either kind.
    const remote = new Request('http://cms.example.com/admin/api/cms/users')
    stampSocketIp(remote, IP)
    expect(await userInvitationAvailability(h.db, remote)).toEqual({ link: false, email: false })
  })

  it('queues a redeemable invitation only with a configured sender', async () => {
    await setUpEmail()
    await saveMailTemplate(h.db, USER_INVITATION_MAIL_KEY, textEdit('Invitation {link}', '[Accept]({link})'), ownerId)
    const sent = await invite('email')
    expect(sent.status).toBe(201)
    expect(await sent.json()).toEqual({ queued: true })
    const outbox = await h.db`select subject from mail_outbox where kind = ${USER_INVITATION_MAIL_KEY}`
    expect(outbox.rows[0].subject).toBe('Invitation [link]')
    let message = ''
    await drainMailQueue(h.db, { carrier: async (_connector, _sender, mail) => {
      expect(mail.to).toBe(email)
      message = mail.text
      return null
    } })
    const link = message.match(/https?:\/\/[^\s()<>]+#invite=[A-Za-z0-9_-]+/)?.[0]
    expect(link).toBeDefined()
    expect((await accept(link!)).status).toBe(200)
  })

  it('keeps every core link out of the activity log, whatever the subject says', async () => {
    await setUpEmail()
    await saveMailTemplate(h.db, PASSWORD_RESET_MAIL_KEY, textEdit('Reset {link}', '[Reset]({link})'), ownerId)
    const link = 'https://cms.example.com/admin/reset-password?token=secret-token-value'
    await queueTemplateMail(h.db, { key: PASSWORD_RESET_MAIL_KEY, to: email, variables: { link, 'user.email': email } })
    const outbox = await h.db<{ subject: string }>`select subject from mail_outbox where kind = ${PASSWORD_RESET_MAIL_KEY}`
    expect(outbox.rows[0].subject).toBe('Reset [link]')
  })
})
