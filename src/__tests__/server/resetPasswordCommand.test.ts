/**
 * Offline account recovery (`bun run user:reset-password`): what it changes,
 * whom it refuses, and how the command itself behaves as a process.
 */
import { describe, expect, it } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseRecoveryArgs, recoverAccount } from '../../../server/auth/resetPasswordCommand'
import { hashPassword, verifyPassword } from '../../../server/auth/tokens'
import { createDbClient, type DbClient } from '../../../server/db'
import { runMigrations } from '../../../server/db/runMigrations'
import { listAuditEvents } from '../../../server/repositories/audit'
import { issuePasswordResetToken, passwordResetTokenIsLive } from '../../../server/repositories/passwordResets'
import { syncSystemRoles } from '../../../server/repositories/roles'
import { createUserInvitationToken, storeUserInvitation } from '../../../server/repositories/userInvitations'
import { createUser, softDeleteUser, updateUser } from '../../../server/repositories/users'
import { createCapabilityTestHarness } from '../helpers/capabilityHarness'

const OLD_PASSWORD = 'long-enough-password'

async function storedUser(db: DbClient, email: string) {
  const { rows } = await db<{
    id: string
    password_hash: string
    status: string
    failed_login_count: number
    locked_until: string | null
    password_updated_at: string | null
    mfa_enabled: boolean | number
    mfa_totp_secret_ciphertext: string | null
    mfa_recovery_code_hashes_json: unknown
  }>`
    select id, password_hash, status, failed_login_count, locked_until, password_updated_at,
           mfa_enabled, mfa_totp_secret_ciphertext, mfa_recovery_code_hashes_json
    from users where email_normalized = ${email.toLowerCase()} and deleted_at is null
  `
  return rows[0]
}

async function turnOnMfa(db: DbClient, userId: string): Promise<void> {
  await db`
    update users set mfa_enabled = ${true}, mfa_totp_secret_ciphertext = ${'ciphertext'},
      mfa_totp_secret_iv = ${'iv'}, mfa_recovery_code_hashes_json = ${['hash-one']}
    where id = ${userId}
  `
}

it('takes one email and the --clear-mfa flag, and never a password', () => {
  expect(parseRecoveryArgs(['owner@example.com'])).toEqual({ email: 'owner@example.com', clearMfa: false })
  expect(parseRecoveryArgs(['--clear-mfa', 'owner@example.com'])).toEqual({ email: 'owner@example.com', clearMfa: true })
  for (const args of [[], ['--clear-mfa'], ['not-an-email'], ['owner@example.com', 'a-password-on-the-command-line'],
    ['owner@example.com', '--password=abc'], ['owner@example.com', '--unsuspend']]) {
    expect(() => parseRecoveryArgs(args)).toThrow()
  }
})

describe('recoverAccount', () => {
  it('sets a new password with every side effect of a reset and records it', async () => {
    const h = await createCapabilityTestHarness()
    try {
      const cookie = await h.setupOwner()
      const { rows: [owner] } = await h.db<{ id: string; email: string }>`select id, email from users limit 1`
      const link = await issuePasswordResetToken(h.db, owner.id)
      await h.db`update users set failed_login_count = ${7}, locked_until = ${'2999-01-01T00:00:00.000Z'},
        password_updated_at = ${null} where id = ${owner.id}`
      await turnOnMfa(h.db, owner.id)
      expect((await h.cms('/admin/api/cms/me', { cookie })).status).toBe(200)

      // Found whatever the capitalisation typed.
      const outcome = await recoverAccount(h.db, { email: owner.email.toUpperCase(), clearMfa: false })

      expect(outcome.email).toBe(owner.email)
      expect(outcome.password.length).toBeGreaterThanOrEqual(24)
      expect(outcome.revokedSessions).toBeGreaterThan(0)
      expect(outcome).toMatchObject({ suspended: false, mfaCleared: false, mfaStillRequired: true })

      const stored = await storedUser(h.db, owner.email)
      expect(await verifyPassword(outcome.password, stored.password_hash)).toBe(true)
      expect(await verifyPassword(OLD_PASSWORD, stored.password_hash)).toBe(false)
      expect(Number(stored.failed_login_count)).toBe(0)
      expect(stored.locked_until).toBeNull()
      expect(stored.password_updated_at).not.toBeNull()
      // MFA is only touched when asked.
      expect(Boolean(stored.mfa_enabled)).toBe(true)
      expect(stored.mfa_totp_secret_ciphertext).toBe('ciphertext')

      expect((await h.cms('/admin/api/cms/me', { cookie })).status).toBe(401)
      expect(await passwordResetTokenIsLive(h.db, link)).toBe(false)

      const event = (await listAuditEvents(h.db)).find((entry) => entry.action === 'password.reset.offline')
      expect(event).toMatchObject({ actorUserId: null, targetType: 'user', targetId: owner.id })
      expect(event?.metadata).toMatchObject({ email: owner.email, mfaCleared: false })
      // The password and its hash stay out of the audit log.
      expect(JSON.stringify(event)).not.toContain(outcome.password)
      expect(JSON.stringify(event)).not.toContain(stored.password_hash)

      // Each run gives a different password.
      const again = await recoverAccount(h.db, { email: owner.email, clearMfa: false })
      expect(again.password).not.toBe(outcome.password)
    } finally {
      await h.cleanup()
    }
  })

  it('turns two-factor sign-in off only with --clear-mfa, and says so in the audit log', async () => {
    const h = await createCapabilityTestHarness()
    try {
      await h.setupOwner()
      const { rows: [owner] } = await h.db<{ id: string; email: string }>`select id, email from users limit 1`
      await turnOnMfa(h.db, owner.id)

      const outcome = await recoverAccount(h.db, { email: owner.email, clearMfa: true })
      expect(outcome).toMatchObject({ mfaCleared: true, mfaStillRequired: false })
      const stored = await storedUser(h.db, owner.email)
      expect(Boolean(stored.mfa_enabled)).toBe(false)
      expect(stored.mfa_totp_secret_ciphertext).toBeNull()
      expect(stored.mfa_recovery_code_hashes_json).toEqual([])
      const event = (await listAuditEvents(h.db)).find((entry) => entry.action === 'password.reset.offline')
      expect(event?.metadata).toMatchObject({ mfaCleared: true })

      // Nothing to clear on an account without it: the flag is not recorded as used.
      const second = await recoverAccount(h.db, { email: owner.email, clearMfa: true })
      expect(second).toMatchObject({ mfaCleared: false, mfaStillRequired: false })
    } finally {
      await h.cleanup()
    }
  })

  it('sets the password of a suspended account and leaves it suspended', async () => {
    const h = await createCapabilityTestHarness()
    try {
      await h.setupOwner()
      const { rows: [owner] } = await h.db<{ id: string; email: string }>`select id, email from users limit 1`
      await updateUser(h.db, owner.id, { status: 'suspended' })

      const outcome = await recoverAccount(h.db, { email: owner.email, clearMfa: false })
      expect(outcome.suspended).toBe(true)
      const stored = await storedUser(h.db, owner.email)
      expect(stored.status).toBe('suspended')
      expect(await verifyPassword(outcome.password, stored.password_hash)).toBe(true)
    } finally {
      await h.cleanup()
    }
  })

  it('recovers owner accounts only: any other role is refused and left as it was', async () => {
    const h = await createCapabilityTestHarness()
    try {
      await h.setupOwner()
      const passwordHash = await hashPassword(OLD_PASSWORD)
      const writerRole = await h.createRole({ name: 'Writer', slug: 'writer', capabilities: [] })
      for (const [email, roleId] of [['writer@example.com', writerRole], ['admin@example.com', 'admin']] as const) {
        await createUser(h.db, { email, displayName: email, passwordHash, roleId })
        await expect(recoverAccount(h.db, { email, clearMfa: true })).rejects.toThrow('is not an owner')
        expect((await storedUser(h.db, email)).password_hash).toBe(passwordHash)
      }
      const actions = (await listAuditEvents(h.db)).map((entry) => entry.action)
      expect(actions).not.toContain('password.reset.offline')
    } finally {
      await h.cleanup()
    }
  })

  it('refuses an unknown address, a deleted account and a pending invitation, changing nothing', async () => {
    const h = await createCapabilityTestHarness()
    try {
      await h.setupOwner()
      const roleId = await h.createRole({ name: 'Writer', slug: 'writer', capabilities: [] })
      const passwordHash = await hashPassword(OLD_PASSWORD)

      await expect(recoverAccount(h.db, { email: 'nobody@example.com', clearMfa: false })).rejects.toThrow('No account')

      const gone = await createUser(h.db, { email: 'gone@example.com', displayName: 'Gone', passwordHash, roleId })
      await softDeleteUser(h.db, gone.id)
      await expect(recoverAccount(h.db, { email: 'gone@example.com', clearMfa: false })).rejects.toThrow('No account')

      const invitation = await createUserInvitationToken()
      const invitedId = await storeUserInvitation(h.db, {
        email: 'invited@example.com', roleId, passwordHash, tokenHash: invitation.tokenHash, expiresAt: invitation.expiresAt,
      })
      await expect(recoverAccount(h.db, { email: 'invited@example.com', clearMfa: true })).rejects.toThrow('invitation')
      const { rows: [invited] } = await h.db<{ password_hash: string; invitation_hash: string | null }>`
        select password_hash, invitation_hash from users where id = ${invitedId}
      `
      expect(invited).toEqual({ password_hash: passwordHash, invitation_hash: invitation.tokenHash })

      const actions = (await listAuditEvents(h.db)).map((entry) => entry.action)
      expect(actions).not.toContain('password.reset.offline')
    } finally {
      await h.cleanup()
    }
  })
})

describe('user:reset-password command', () => {
  const entry = join(import.meta.dir, '../../../server/auth/resetPasswordCommand.ts')
  const OWNER = 'owner@example.com'

  async function run(args: string[], databaseUrl: string | undefined) {
    const env: Record<string, string | undefined> = { ...process.env, DATABASE_URL: databaseUrl }
    if (databaseUrl === undefined) delete env['DATABASE_URL']
    const proc = Bun.spawn(['bun', 'run', entry, ...args], { env, cwd: dirname(entry), stderr: 'pipe', stdout: 'pipe' })
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    return { code: await proc.exited, stdout, stderr }
  }

  async function withSite(fn: (url: string, file: string) => Promise<void>): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), 'reset-password-'))
    const file = join(dir, 'site.db')
    try {
      const { db, migrations } = createDbClient(`sqlite:${file}`)
      await runMigrations(db, migrations)
      await syncSystemRoles(db)
      await createUser(db, {
        email: OWNER, displayName: 'Owner', passwordHash: await hashPassword(OLD_PASSWORD), roleId: 'owner', allowOwnerRole: true,
      })
      await db.close()
      await fn(`sqlite:${file}`, file)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  it('prints the new password alone on stdout and stores only its hash', async () => {
    await withSite(async (url) => {
      const result = await run([OWNER], url)
      expect(result.code).toBe(0)
      const password = result.stdout.trim()
      expect(result.stdout).toBe(`${password}\n`)
      expect(password).toMatch(/^[A-Za-z0-9_-]{24}$/)
      expect(result.stderr).toContain(`Password reset for ${OWNER}.`)
      expect(result.stderr).toContain('shown only this once')
      expect(result.stderr).not.toContain(password)

      const { db } = createDbClient(url)
      const stored = await storedUser(db, OWNER)
      await db.close()
      expect(await verifyPassword(password, stored.password_hash)).toBe(true)
      expect(result.stdout + result.stderr).not.toContain(stored.password_hash)
    })
  })

  it('says when two-factor sign-in or a suspension still stands in the way', async () => {
    await withSite(async (url) => {
      const { db } = createDbClient(url)
      const owner = await storedUser(db, OWNER)
      await turnOnMfa(db, owner.id)
      await db`update users set status = ${'suspended'} where id = ${owner.id}`
      await db.close()

      const kept = await run([OWNER], url)
      expect(kept.code).toBe(0)
      expect(kept.stderr).toContain('Two-factor sign-in is still on')
      expect(kept.stderr).toContain('--clear-mfa')
      expect(kept.stderr).toContain('stays suspended')

      const cleared = await run([OWNER, '--clear-mfa'], url)
      expect(cleared.code).toBe(0)
      expect(cleared.stderr).toContain('Two-factor sign-in was turned off')
      expect(cleared.stderr).not.toContain('still on')
    })
  })

  it('exits 1 with a reason and no password for an account it cannot recover', async () => {
    await withSite(async (url) => {
      const unknown = await run(['nobody@example.com'], url)
      expect(unknown.code).toBe(1)
      expect(unknown.stdout).toBe('')
      expect(unknown.stderr).toContain('No account with the email nobody@example.com')

      const withPassword = await run([OWNER, 'typed-on-the-command-line'], url)
      expect(withPassword.code).toBe(1)
      expect(withPassword.stdout).toBe('')
      expect(withPassword.stderr).toContain('Usage: bun run user:reset-password <email>')

      const { db } = createDbClient(url)
      const stored = await storedUser(db, OWNER)
      await db.close()
      expect(await verifyPassword(OLD_PASSWORD, stored.password_hash)).toBe(true)
    })
  })

  it('refuses to run without an email, without a database, or against a missing SQLite file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'reset-password-'))
    const missing = join(dir, 'typo.db')
    try {
      expect((await run([], `sqlite:${missing}`)).code).toBe(1)
      const noDatabase = await run([OWNER], undefined)
      expect(noDatabase.code).toBe(1)
      expect(noDatabase.stderr).toContain('DATABASE_URL is required')
      const result = await run([OWNER], `sqlite:${missing}`)
      expect(result.code).toBe(1)
      expect(result.stderr).toContain('No SQLite database')
      expect(existsSync(missing)).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

it('is reachable only from the command line: nothing in the server imports it', () => {
  const serverRoot = join(import.meta.dir, '../../../server')
  const importers = readdirSync(serverRoot, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !file.endsWith('resetPasswordCommand.ts'))
    .filter((file) => readFileSync(join(serverRoot, file), 'utf8').includes('resetPasswordCommand'))
  expect(importers).toEqual([])
})
