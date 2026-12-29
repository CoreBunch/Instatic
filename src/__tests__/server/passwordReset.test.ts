/**
 * Password reset by email for admin accounts: availability, the request that
 * never says whether an address has an account, and the single-use link.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { createCapabilityTestHarness, readJson, type CapabilityTestHarness } from '../helpers/capabilityHarness'
import { passwordResetPerIpRateLimit, passwordResetRateLimit } from '../../../server/auth/rateLimit'
import { PASSWORD_RESET_MAIL_KEY } from '../../../server/auth/passwordReset'
import { PASSWORD_RESET_LIFETIME_MS, issuePasswordResetToken } from '../../../server/repositories/passwordResets'
import { updateUser } from '../../../server/repositories/users'
import { configurePublicOrigins, resetPublicOrigins, stampSocketIp } from '../../../server/auth/security'
import { handleCmsRequest } from '../../../server/handlers/cms'
import { flushBackgroundMail } from '../../../server/mail/background'
import { createMailConnector } from '../../../server/mail/connectors'
import { saveMailDefaults } from '../../../server/mail/defaults'
import { drainMailQueue } from '../../../server/mail/delivery'
import { listAuditEvents } from '../../../server/repositories/audit'

const OLD_PASSWORD = 'long-enough-password'
const NEW_PASSWORD = 'a-brand-new-password'
const IP = '203.0.113.77'

describe('admin password reset by email', () => {
  let h: CapabilityTestHarness
  let ownerId: string
  let ownerEmail: string

  beforeEach(async () => {
    h = await createCapabilityTestHarness()
    await h.setupOwner()
    const { rows } = await h.db<{ id: string; email: string }>`select id, email from users limit 1`
    ownerId = rows[0].id
    ownerEmail = rows[0].email
    configurePublicOrigins(['https://cms.example.com'])
    passwordResetPerIpRateLimit.reset(IP)
    passwordResetRateLimit.reset(ownerEmail)
    passwordResetRateLimit.reset('nobody@example.com')
  })

  afterEach(async () => {
    await flushBackgroundMail()
    resetPublicOrigins()
    await h.cleanup()
  })

  async function setUpEmail(): Promise<void> {
    const connector = await createMailConnector(
      h.db,
      { kind: 'smtp', label: 'Relay', config: { host: 'smtp.example.com', port: 587, username: 'mailer' }, secret: 'secret' },
      ownerId,
    )
    await saveMailDefaults(
      h.db,
      { defaultConnectorId: connector.id, fromAddress: 'hello@example.com', fromName: 'Example', replyTo: '' },
      ownerId,
    )
  }

  function post(path: string, json: unknown): Promise<Response> {
    const req = new Request(`http://localhost/admin/api/cms/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(json),
    })
    stampSocketIp(req, IP)
    return handleCmsRequest(req, h.db)
  }

  /** Deliver what is queued and return the reset emails, with the token in each link. */
  async function deliveredResets(): Promise<Array<{ to: string; link: string; token: string }>> {
    await flushBackgroundMail()
    const sent: Array<{ to: string; link: string; token: string }> = []
    const later = Date.now() + 5_000
    await drainMailQueue(h.db, {
      now: () => later,
      random: () => 0.5,
      paceMs: 0,
      carrier: async (_connector, _sender, mail) => {
        const link = mail.text.match(/https:\/\/\S+token=[A-Za-z0-9_-]+/)?.[0] ?? ''
        sent.push({ to: mail.to, link, token: link.split('token=')[1] ?? '' })
        return null
      },
    })
    return sent
  }

  async function status(): Promise<{ passwordResetAvailable: boolean }> {
    return readJson(await h.cms('/admin/api/cms/setup/status'))
  }

  async function canSignIn(password: string): Promise<boolean> {
    const res = await post('login', { email: ownerEmail, password })
    return res.status === 200
  }

  it('is not offered until outgoing email is set up', async () => {
    expect((await status()).passwordResetAvailable).toBe(false)
    const refused = await post('password-reset/request', { email: ownerEmail })
    expect(refused.status).toBe(409)

    await setUpEmail()
    expect((await status()).passwordResetAvailable).toBe(true)
  })

  it('is not offered without an address the link can be trusted to use', async () => {
    await setUpEmail()
    resetPublicOrigins()
    const req = new Request('http://cms.example.com/admin/api/cms/setup/status')
    stampSocketIp(req, IP)
    const body = await readJson<{ passwordResetAvailable: boolean }>(await handleCmsRequest(req, h.db))
    expect(body.passwordResetAvailable).toBe(false)
  })

  it('emails a link built from the configured origin and lets it set a new password once', async () => {
    await setUpEmail()
    expect((await post('password-reset/request', { email: ownerEmail.toUpperCase() })).status).toBe(200)

    const [mail] = await deliveredResets()
    expect(mail.to).toBe(ownerEmail)
    expect(mail.link.startsWith('https://cms.example.com/admin/reset-password?token=')).toBe(true)
    expect(await readJson<{ valid: boolean }>(await post('password-reset/check', { token: mail.token }))).toEqual({ valid: true })

    const { rows: before } = await h.db<{ n: number }>`select count(*) as n from sessions where revoked_at is null`
    expect(Number(before[0].n)).toBeGreaterThan(0)

    expect((await post('password-reset/confirm', { token: mail.token, password: NEW_PASSWORD })).status).toBe(200)
    const { rows: after } = await h.db<{ n: number }>`select count(*) as n from sessions where revoked_at is null`
    expect(Number(after[0].n)).toBe(0)
    expect(await canSignIn(OLD_PASSWORD)).toBe(false)
    expect(await canSignIn(NEW_PASSWORD)).toBe(true)

    // The link is spent.
    expect(await readJson<{ valid: boolean }>(await post('password-reset/check', { token: mail.token }))).toEqual({ valid: false })
    expect((await post('password-reset/confirm', { token: mail.token, password: 'yet-another-password' })).status).toBe(400)

    await flushBackgroundMail()
    const actions = (await listAuditEvents(h.db)).map((event) => event.action)
    expect(actions).toContain('password.reset.request')
    expect(actions).toContain('password.reset')
  })

  it('answers the same for an unknown address and sends nothing', async () => {
    await setUpEmail()
    const known = await post('password-reset/request', { email: ownerEmail })
    const unknown = await post('password-reset/request', { email: 'nobody@example.com' })
    expect(unknown.status).toBe(known.status)
    expect(await unknown.text()).toBe(await known.text())
    expect((await deliveredResets()).map((mail) => mail.to)).toEqual([ownerEmail])
  })

  it('sends nothing to a suspended account', async () => {
    await setUpEmail()
    await h.db`update users set status = ${'suspended'} where id = ${ownerId}`
    expect((await post('password-reset/request', { email: ownerEmail })).status).toBe(200)
    expect(await deliveredResets()).toEqual([])
  })

  it('keeps an earlier link usable when another is requested, and ends them all once one is used', async () => {
    const first = await issuePasswordResetToken(h.db, ownerId)
    const second = await issuePasswordResetToken(h.db, ownerId)
    expect(await readJson<{ valid: boolean }>(await post('password-reset/check', { token: first }))).toEqual({ valid: true })
    expect((await post('password-reset/confirm', { token: second, password: NEW_PASSWORD })).status).toBe(200)
    expect(await readJson<{ valid: boolean }>(await post('password-reset/check', { token: first }))).toEqual({ valid: false })
  })

  it('ends a link when the account changes its email, password or standing', async () => {
    const live = async (token: string) =>
      (await readJson<{ valid: boolean }>(await post('password-reset/check', { token }))).valid

    const beforeEmail = await issuePasswordResetToken(h.db, ownerId)
    await updateUser(h.db, ownerId, { email: 'moved@example.com' })
    expect(await live(beforeEmail)).toBe(false)

    const beforeSuspend = await issuePasswordResetToken(h.db, ownerId)
    await updateUser(h.db, ownerId, { status: 'suspended' })
    expect(await live(beforeSuspend)).toBe(false)

    await updateUser(h.db, ownerId, { status: 'active' })
    const beforeRename = await issuePasswordResetToken(h.db, ownerId)
    await updateUser(h.db, ownerId, { displayName: 'Ada' })
    expect(await live(beforeRename)).toBe(true)
  })

  it('counts requests per address across IPs', async () => {
    await setUpEmail()
    for (const ip of ['198.51.100.1', '198.51.100.2', '198.51.100.3']) {
      const req = new Request('http://localhost/admin/api/cms/password-reset/request', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: ownerEmail }),
      })
      stampSocketIp(req, ip)
      expect((await handleCmsRequest(req, h.db)).status).toBe(200)
    }
    expect((await post('password-reset/request', { email: ownerEmail })).status).toBe(429)
  })

  it('refuses an expired link and a password that is too short, without spending the link', async () => {
    const expired = await issuePasswordResetToken(h.db, ownerId, Date.now() - PASSWORD_RESET_LIFETIME_MS - 1000)
    expect((await post('password-reset/confirm', { token: expired, password: NEW_PASSWORD })).status).toBe(400)

    const live = await issuePasswordResetToken(h.db, ownerId)
    expect((await post('password-reset/confirm', { token: live, password: 'short' })).status).toBe(400)
    expect((await post('password-reset/confirm', { token: live, password: NEW_PASSWORD })).status).toBe(200)
  })

  it('signs in with a new password that was typed with spaces around it', async () => {
    const token = await issuePasswordResetToken(h.db, ownerId)
    expect((await post('password-reset/confirm', { token, password: `  ${NEW_PASSWORD} ` })).status).toBe(200)
    expect(await canSignIn(`  ${NEW_PASSWORD} `)).toBe(true)
    expect(await canSignIn(NEW_PASSWORD)).toBe(true)
  })

  it('refuses a new password that is only long enough because of spaces', async () => {
    const token = await issuePasswordResetToken(h.db, ownerId)
    expect((await post('password-reset/confirm', { token, password: `short${' '.repeat(20)}` })).status).toBe(400)
    expect((await post('password-reset/confirm', { token, password: NEW_PASSWORD })).status).toBe(200)
  })

  it('clears a sign-in lockout when the password is reset', async () => {
    await h.db`update users set failed_login_count = 9, locked_until = ${new Date(Date.now() + 3_600_000).toISOString()} where id = ${ownerId}`
    const token = await issuePasswordResetToken(h.db, ownerId)
    expect((await post('password-reset/confirm', { token, password: NEW_PASSWORD })).status).toBe(200)
    expect(await canSignIn(NEW_PASSWORD)).toBe(true)
  })

  it('limits how many links one address can ask for', async () => {
    await setUpEmail()
    for (let i = 0; i < 3; i++) {
      expect((await post('password-reset/request', { email: ownerEmail })).status).toBe(200)
    }
    const blocked = await post('password-reset/request', { email: ownerEmail })
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('retry-after')).not.toBeNull()
  })

  it('registers the email as a template the owner can reword', async () => {
    const { getMailTemplateDefinition } = await import('@core/mail')
    expect(getMailTemplateDefinition(PASSWORD_RESET_MAIL_KEY)?.group).toBe('Admin')
  })
})
