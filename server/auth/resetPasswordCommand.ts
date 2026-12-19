/**
 * Offline account recovery: `bun run user:reset-password <email> [--clear-mfa]`.
 *
 * For an install that cannot email a reset link and whose owner cannot sign
 * in. It sets a random password, prints it once and leaves everything else
 * to the ordinary sign-in: the owner signs in with it and chooses their own.
 * Owner accounts only: an owner who is back in recovers everyone else from
 * Users, so the command never has to touch another account. There is one owner per site.
 *
 * It runs solely when an operator invokes it on the server; nothing in the
 * server imports the entry point and no HTTP route reaches it. Whoever can
 * run it can already read and write the database, so it grants nothing new.
 * The app may stay running: sessions and passwords are read from the
 * database on every request. Procedure: docs/features/auth-and-access.md →
 * "Recovery without email".
 */
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { isValidEmail } from '@core/utils/email'
import { createDbClient, isSqliteUrl, parseSqlitePath, type DbClient } from '../db'
import { createAuditEvent } from '../repositories/audit'
import { withdrawPasswordResetTokens } from '../repositories/passwordResets'
import { revokeAllOtherSessions } from '../repositories/sessions'
import { userHasPendingInvitation } from '../repositories/userInvitations'
import { disableUserTotpMfa, findUserByEmail, resetUserPassword } from '../repositories/users'
import { hashPassword } from './tokens'

const USAGE = 'Usage: bun run user:reset-password <email> [--clear-mfa]'

interface RecoveryRequest {
  email: string
  clearMfa: boolean
}

export interface RecoveryOutcome {
  email: string
  /** The new password. Shown to the operator once and stored only as a hash. */
  password: string
  revokedSessions: number
  /** The account is suspended and stays suspended: it still cannot sign in. */
  suspended: boolean
  /** Two-factor sign-in was on and has been turned off (`--clear-mfa`). */
  mfaCleared: boolean
  /** Two-factor sign-in is on and was left on. */
  mfaStillRequired: boolean
}

export function parseRecoveryArgs(args: readonly string[]): RecoveryRequest {
  const flags = args.filter((arg) => arg.startsWith('-'))
  const positional = args.filter((arg) => !arg.startsWith('-'))
  const unknown = flags.find((flag) => flag !== '--clear-mfa')
  if (unknown) throw new Error(`Unknown option ${unknown}. ${USAGE}`)
  // A second positional argument is most likely a password someone tried to
  // pass. The command never takes one: it would stay in the shell history.
  if (positional.length !== 1) throw new Error(USAGE)
  const email = positional[0].trim()
  if (!isValidEmail(email)) throw new Error(`Not an email address: ${email}`)
  return { email, clearMfa: flags.length > 0 }
}

/** 24 URL-safe characters carrying 144 random bits. */
function generatePassword(): string {
  return randomBytes(18).toString('base64url')
}

/**
 * Give the account a new random password, with every side effect of a
 * password reset: the sign-in lockout is cleared, all sessions end and
 * pending reset links are withdrawn. Nothing changes unless all of it does.
 */
export async function recoverAccount(db: DbClient, request: RecoveryRequest): Promise<RecoveryOutcome> {
  const password = generatePassword()
  const passwordHash = await hashPassword(password)
  return db.transaction(async (tx) => {
    const user = await findUserByEmail(tx, request.email)
    if (!user) throw new Error(`No account with the email ${request.email}. Deleted accounts cannot be recovered.`)
    if (await userHasPendingInvitation(tx, user.id)) {
      throw new Error(
        `${user.email} has not accepted their invitation yet, so there is no password to reset. ` +
        'Send the invitation again from Users, or delete it.',
      )
    }
    if (user.role.id !== 'owner') {
      throw new Error(
        `${user.email} is not an owner. This command recovers owner accounts only: ` +
        'recover an owner, then reset this password from Users.',
      )
    }
    if (!(await resetUserPassword(tx, user.id, passwordHash, { includeSuspended: true }))) {
      throw new Error(`The password of ${user.email} could not be reset.`)
    }
    const revokedSessions = await revokeAllOtherSessions(tx, user.id, null)
    await withdrawPasswordResetTokens(tx, user.id)
    const mfaCleared = request.clearMfa && user.mfaEnabled
    if (mfaCleared) await disableUserTotpMfa(tx, user.id)
    await createAuditEvent(tx, {
      actorUserId: null,
      action: 'password.reset.offline',
      targetType: 'user',
      targetId: user.id,
      metadata: { email: user.email, revokedSessions, mfaCleared },
    })
    return {
      email: user.email,
      password,
      revokedSessions,
      suspended: user.status === 'suspended',
      mfaCleared,
      mfaStillRequired: user.mfaEnabled && !mfaCleared,
    }
  })
}

function note(message: string): void {
  console.error(`[user:reset-password] ${message}`)
}

async function main(): Promise<void> {
  const request = parseRecoveryArgs(process.argv.slice(2))
  const url = process.env['DATABASE_URL']
  if (!url?.trim()) throw new Error('DATABASE_URL is required for user:reset-password')
  // Opening a SQLite URL creates the file, so a mistyped path would leave an
  // empty database behind instead of failing.
  if (isSqliteUrl(url) && !existsSync(parseSqlitePath(url))) {
    throw new Error(`No SQLite database at ${parseSqlitePath(url)}`)
  }
  const { db } = createDbClient(url)
  try {
    const outcome = await recoverAccount(db, request)
    note(`Password reset for ${outcome.email}.`)
    note(`Signed out ${outcome.revokedSessions} session(s), withdrew pending reset links, cleared the sign-in lockout.`)
    if (outcome.mfaCleared) note('Two-factor sign-in was turned off. Set it up again after signing in.')
    if (outcome.mfaStillRequired) {
      note('Two-factor sign-in is still on: the authenticator code or a recovery code is needed to sign in.')
      note('If both are lost, run the command again with --clear-mfa.')
    }
    if (outcome.suspended) {
      note('This account is suspended and stays suspended: it cannot sign in until an administrator reactivates it.')
    }
    note('New password, shown only this once:')
    // The password alone goes to stdout; everything else is on stderr.
    process.stdout.write(`${outcome.password}\n`)
    note('Sign in with it, then choose your own under Account.')
  } finally {
    await db.close()
  }
}

if (import.meta.main) {
  main().catch((error) => {
    note(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
