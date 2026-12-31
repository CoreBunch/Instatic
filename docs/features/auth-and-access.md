# Auth and Access

The full authentication and authorization surface — login, sessions, MFA, capabilities, roles, lockout, step-up, CSRF defense, CORS.

Admin requests resolve the session cookie and check the required capability. Operational CMS and AI routes also resolve a [service account](service-accounts.md) from a scoped CLI credential. Capability and ownership checks apply to both identities. The owner confirms their password for CLI issuance and consent. Subsequent service requests use the active grant for sensitive operations. Browser sessions retain their normal step-up checks. There's no per-handler bespoke auth code — the helpers in `server/auth/authz.ts` are the only auth surface a handler should call.

---

## TL;DR

- **Sessions** are token-cookie based. Cookie name: `SESSION_COOKIE_NAME` (`instatic_admin_session`). Tokens are hashed before storage; the cookie carries the raw token.
- **Capabilities** are the access model. 44 `CoreCapability` strings defined in `src/core/capabilities.ts` (`@core/capabilities`). Roles are sets of capabilities. Handlers gate on capability, not role.
- **`requireCapability(req, db, 'site.read')`** is the canonical handler entrypoint. Returns the `AuthUser` or a 401/403 `Response`.
- **MFA (TOTP)** is per-user opt-in. TOTP seeds are encrypted at rest with `INSTATIC_SECRET_KEY`; recovery codes are one-way hashes. Sessions for MFA-enrolled users are `pending_mfa` until verified, then become `active`. Failed MFA codes go through `mfaRateLimit` AND increment the per-account lockout counter — the same counter the password step uses. A locked account is rejected at the MFA step before any code is checked.
- **Step-up auth** gates sensitive actions (delete user, revoke another device, sign out all) unless the user disables it in Account → Overview → Confirm sensitive actions. The default window is 15 minutes; users can configure 5, 15, 30, or 60 minutes.
- **Lockout** kicks in after 5 failed logins. Exponential backoff capped at 24 hours.
- **CSRF defense in depth.** State-changing methods must come from a matching `Origin`. `SameSite=Lax` covers the rest.
- **CORS** is dev-only. Production is same-origin behind Caddy.

---

## Where the code lives

```text
src/core/capabilities.ts   — CORE_CAPABILITIES (the canonical list), CoreCapability type (@core/capabilities)

server/auth/
├── authz.ts          — requireAuthenticatedUser, requireCapability, requireAnyCapability, requireStepUp
├── capabilities.ts   — imports/re-exports CORE_CAPABILITIES; owns SYSTEM_ROLES, FORCE_SYNC_ROLE_IDS, runtime guards
├── sessions.ts       — createSession, findUserBySessionHash, rotateSessionToken, MFA gates, step-up timer
├── stepUpPolicy.ts   — step-up modes and allowed window lengths
├── tokens.ts         — SESSION_COOKIE_NAME, hashSessionToken
├── mfa.ts            — generateTotpSecret, verifyTotpCode, recovery codes
├── totpSecrets.ts    — encrypt/decrypt persisted TOTP seeds
├── lockout.ts        — evaluateFailedAttempt, evaluateLockState
├── rateLimit.ts      — RateLimiter + loginRateLimit / loginPerIpRateLimit / mfaRateLimit / passwordResetRateLimit / passwordResetPerIpRateLimit
├── passwordReset.ts  — passwordResetAvailable, the reset email template, startPasswordReset
├── security.ts       — isStateChangingMethod, originAllowed, configurePublicOrigins, publicOriginIsHttps, stampSocketIp, clientIp, DEV_ORIGIN_ALLOWLIST
└── deviceLabel.ts    — UA → friendly device name for the sessions panel
```

Handler endpoints: `server/handlers/cms/auth.ts`, `server/handlers/cms/passwordReset.ts`, `server/handlers/cms/me.ts`, `server/handlers/cms/setup.ts`, `server/handlers/cms/users.ts`, `server/handlers/cms/userInvitations.ts`, `server/handlers/cms/userInvitationAccept.ts`, `server/handlers/cms/roles.ts`.

The Admin users directory reads `GET /admin/api/cms/users?q=&offset=`. The response contains up to 50 `users`, the filtered total `matching`, and the starting `offset`. Search matches the display name or email. Results use creation order with the user ID as a tie-breaker.

Inviting a user instead of creating one is described under [Admin user invitations](#admin-user-invitations).

---

## The session lifecycle

```text
POST /admin/api/cms/auth/login  { email, password }
    │
    ▼
verify password    ← Argon2id against users.password_hash
    │
    ├─→ rate-limited via loginRateLimit (per-email + per-IP)
    ├─→ failed attempt → lockout.evaluateFailedAttempt → exponential backoff
    │
    ▼
createSession(user, deviceLabel, ip)
    │
    ├─→ generate raw token
    ├─→ insert `sessions` row with id_hash = hashSessionToken(rawToken)
    │   carries: user_id, expires_at, device_label, last_ip, last_seen_at,
    │            pending_mfa = userHasMfaEnabled, step_up_expires_at = null
    │
    ▼
Set-Cookie: instatic_admin_session=<rawToken>; HttpOnly; Secure; SameSite=Lax; Path=/admin
    │
    ▼
(user enters MFA code if enrolled)
    │
    ▼
POST /admin/api/cms/auth/mfa/verify  { code }
    │
    ├─→ evaluateLockState(user.lockedUntil) → if locked: 429 Retry-After
    ├─→ rate-limited via mfaRateLimit (per-IP)
    │
    ▼
decrypt encrypted TOTP seed and verifyTotpCode(seed, code), or matchRecoveryCode
    │
    ├─→ fail → recordFailedLoginAttempt → evaluateFailedAttempt → may trigger lockout
    │
    ▼
rotateSessionToken → mfaPassedAt := now
    │
    ▼
session is now ACTIVE; subsequent /admin/api/cms/* requests succeed
```

### On every request

```text
cookie instatic_admin_session=<token>
    │
    ▼
hashSessionToken(token)
    │
    ▼
findUserBySessionHash(db, hash)
    │
    ├─→ no row → 401 Unauthorized
    ├─→ row, pending_mfa = true → 401 { error: 'mfa_required' }
    └─→ row, active → AuthUser { id, email, capabilities, ... }
```

One hydrating SELECT (`USER_JOINED_COLUMNS`, shared with the `users` repository) builds the `AuthUser`. The follow-up `sessions.last_seen_at` touch is **debounced** to at most once per session per ~30s (in-memory tracker) — the idle timeout is 30 days, so the staleness is irrelevant and the per-request write is no longer a hot path. A handler resolves the session exactly once per request and reuses that `AuthUser`; it never calls a second guard that re-hydrates it.

Sessions rotate (the raw token changes, the row stays) on a cadence to limit blast radius of a leaked cookie — `rotateSessionToken(...)` is called by the cookie-touching paths.

### Logout

`POST /admin/api/cms/auth/logout` -> `revokeSessionByHash(db, hash)` -> `Set-Cookie: instatic_admin_session=; Max-Age=0`.

### Multi-device

Users can list active sessions and revoke them individually. `revokeOtherSessions(...)` revokes everything except the calling session — gated by step-up auth.

---

## Capabilities

The canonical list is in `src/core/capabilities.ts` (`@core/capabilities`) as an `as const` array. `CoreCapability` is derived from it via `typeof CORE_CAPABILITIES[number]`.

```ts
// src/core/capabilities.ts — source of truth
export const CORE_CAPABILITIES = [
  'dashboard.read', 'site.read',
  'site.structure.edit', 'site.content.edit', 'site.style.edit',
  'site.branches.create', 'site.branches.manage',
  'pages.edit', 'pages.publish',
  'content.create', 'content.edit.own', 'content.edit.any',
  'content.publish.own', 'content.publish.any', 'content.manage',
  'media.read', 'media.write', 'media.replace', 'media.delete',
  'runtime.dependencies', 'storage.elect', 'storage.migrate',
  'plugins.read', 'plugins.configure', 'plugins.install', 'plugins.lifecycle',
  'users.manage', 'roles.manage', 'audit.read',
  'mail.manage', 'deploy.manage', 'members.read', 'members.manage',
  'data.custom.tables.read', 'data.custom.tables.manage',
  'data.system.tables.read', 'data.system.tables.manage',
  'data.rows.move', 'data.export', 'data.import',
  'ai.chat', 'ai.tools.write', 'ai.providers.manage', 'ai.audit.read',
] as const

export type CoreCapability = typeof CORE_CAPABILITIES[number]
```

### Site-editing split

The site editor's permission surface is split three ways:

| Capability               | What it permits                                                                |
|--------------------------|--------------------------------------------------------------------------------|
| `site.structure.edit`    | Add / remove / move / duplicate / rename nodes; pages, VCs, class registry     |
| `site.content.edit`      | Modify content-typed props on existing nodes (text, image src/alt, link href)  |
| `site.style.edit`        | Modify CSS classes, style overrides, breakpoints, framework tokens             |

The "Client" role has only `site.content.edit` (a copy-editor surface — no structure, no styling). The "Admin" role has all three.

`SITE_WRITE_CAPABILITIES = ['site.structure.edit', 'site.content.edit', 'site.style.edit']` — convenience set the save handler accepts. Granular diff validation enforces which kinds of changes are actually allowed once inside.

### Content publishing split

| Capability                | What it permits                                                  |
|---------------------------|------------------------------------------------------------------|
| `content.create`          | Create new draft rows                                            |
| `content.edit.own`        | Edit rows where `author_user_id = me`                            |
| `content.edit.any`        | Edit any row                                                     |
| `content.publish.own`     | Publish own rows                                                 |
| `content.publish.any`     | Publish any row                                                  |
| `content.manage`          | Full content admin — manage tables, fields, all rows             |

Pages and the page roster are gated by `pages.edit` / `pages.publish` separately.

---

## Roles

Four system roles, defined in `SYSTEM_ROLES`:

| Role    | id        | Capabilities                                                                 | Special     |
|---------|-----------|------------------------------------------------------------------------------|-------------|
| Owner   | `owner`   | All `CORE_CAPABILITIES`                                                      | Owner-only `roles.manage`. Resyncs on every boot via `syncSystemRoles(db)`. |
| Admin   | `admin`   | All except `roles.manage`                                                    | Force-resynced on every boot. Hand-edits restored at next boot. |
| Client  | `client`  | `dashboard.read`, `site.read`, `site.content.edit`, `media.read`, `data.custom.tables.read` | Editable    |
| Member  | `member`  | (none)                                                                       | Editable    |

`listRoles(db)` returns the built-ins in rank order (`owner`, `admin`, `client`, `member`), followed by custom roles alphabetized by name. Changing another user’s login email or password requires the actor to hold every capability of that account. Custom roles can be created via `roles.manage` (Owner-only). Roles are persisted in the `roles` table with `capabilities_json: CoreCapability[]`.

Role assignment follows a strict delegation rule: an actor may assign only a role whose effective capabilities are a subset of the actor's own capabilities. This applies to both user creation and role changes, including self-assignment. `roles.manage` is additionally reserved for the Owner role: role mutations reject it, persisted non-Owner roles are stripped on read as a runtime fail-safe, and migration `025_remove_non_owner_role_management` removes legacy invalid grants.

### System role auto-sync

The **Owner** and **Admin** roles are force-resynced from `SYSTEM_ROLES` on every server boot (`syncSystemRoles(db)` in `server/repositories/roles.ts`, called by `server/index.ts`). Owner gets the full `CORE_CAPABILITIES` set; Admin gets its explicit list (all capabilities except `roles.manage`). This guarantees that adding a new capability to the codebase propagates to both roles at next boot — no existing Owner or Admin account is ever stranded on a stale grant list.

Client and Member are seeded once and left editable; they do not auto-update on boot.

---

## Handler patterns

### `requireAuthenticatedUser(req, db)`

Used by endpoints that just need a logged-in user with no capability check (e.g. `GET /me`).

```ts
const user = await requireAuthenticatedUser(req, db)
if (user instanceof Response) return user
// user: AuthUser
```

### `requireCapability(req, db, 'site.read')`

The canonical capability gate.

```ts
const user = await requireCapability(req, db, 'site.read')
if (user instanceof Response) return user
// 401 if not authenticated, 403 if missing capability, AuthUser otherwise.
```

### `requireAnyCapability(req, db, SITE_WRITE_CAPABILITIES)`

When any of a set of capabilities is sufficient.

```ts
const user = await requireAnyCapability(req, db, SITE_WRITE_CAPABILITIES)
if (user instanceof Response) return user
// AuthUser has at least one of: site.structure.edit, site.content.edit, site.style.edit
```

### `requireStepUp(req, db, user, options?)`

Gates sensitive actions on the user's step-up policy. It takes the **already-resolved `AuthUser`** (no re-authentication) and returns `Response | null`: a 401 when the step-up window is stale, `null` to proceed.

```ts
const user = await requireCapability(req, db, 'users.manage')
if (user instanceof Response) return user
const stepUp = await requireStepUp(req, db, user)
if (stepUp) return stepUp
// User has either disabled step-up, or has re-entered their password inside
// their configured step-up window — and the session was resolved only once.
```

---

## Step-up auth

Sensitive actions (delete user, revoke another device, sign out all devices, change owner email, regenerate MFA, mutate Data table schemas, replace-import a site bundle, publish or schedule a page) call `requireStepUp(req, db, user)` in `server/auth/authz.ts`, passing the user the handler already resolved. When `users.step_up_auth_mode = 'required'`, the current session must have `sessions.step_up_expires_at > now()`. The default policy is required with a 15-minute window; Confirm sensitive actions on the account overview can change the mode to `disabled` or set `users.step_up_window_minutes` to 5, 15, 30, or 60.

The account confirmation policy endpoint (`PATCH /admin/api/cms/me/security/step-up`) calls `requireStepUp(req, db, user, { policy: 'always' })`, so changing the policy itself still requires a fresh password even when normal sensitive-action step-up is disabled.

```text
User clicks "Delete user X"
    │
    ▼
Handler calls requireStepUp(req, db, user)   // user already resolved
    │
    ├─→ user.stepUpAuthMode = disabled
    │       → return null (proceed)
    ├─→ check sessions.step_up_expires_at > now()
    │       → yes: return null (proceed)
    │       → no:  return 401 { error: 'step_up_required' }
    │
    ▼
Client shows step-up dialog:
    │
    ▼
POST /admin/api/cms/auth/step-up { password }
    │
    ▼
verify password → sessions.step_up_expires_at := now() + users.step_up_window_minutes
    │
    ▼
Client retries the sensitive action — step-up gate now passes.
```

The `<StepUpProvider>` in `src/admin/shared/StepUp/` mounts in `AuthenticatedAdmin` so the dialog is available across all workspaces.

---

## MFA (TOTP)

`server/auth/mfa.ts` implements TOTP per RFC 6238:

```ts
generateTotpSecret(bytes = 20) → base32-encoded secret
totpProvisioningUri({ secret, label, issuer }) → otpauth://...
verifyTotpCode(secret, code, now = Date.now()) → boolean
```

Recovery codes (one-time):

```ts
generateRecoveryCodes(count = 10) → string[]      // display once, hash before storing
hashRecoveryCode(code) → string
findMatchingRecoveryCodeHash(code, hashes) → matchingHash | null
```

### Enrollment flow

1. User opens Account → Overview and selects Enable in the Two-factor authentication row.
2. Server: `generateTotpSecret()`, stores it temporarily, returns `{ secret, otpauthUrl }`. Client renders the provisioning URI as a QR code (SVG) in the browser.
3. User scans the QR code or enters the manual setup key in their authenticator, then enters the first 6-digit code.
4. Server: `verifyTotpCode` → on success, persist secret on user row, mark `mfa_enabled = true`, generate 10 recovery codes.
5. Server returns the recovery codes once (shown to the user, never returned again).

From now on, login is two-step: password → `pending_mfa` session → TOTP code → active session.

### Rate-limiting

`mfaRateLimit` — per-IP bucket (10 attempts / 10 minutes). The key is `clientIp(req) ?? 'unknown'`. On TCP, `clientIp(req)` uses the socket peer by default and trusts `X-Forwarded-For` only when that peer matches `TRUSTED_PROXY_CIDRS`. It walks the header right to left and returns the nearest hop that is not a trusted proxy. Entries written as `host:port` or `[v6]:port` (Azure Application Gateway, IIS ARR) are read without the port. An invalid entry ends the walk at the nearest trusted hop. Unix listeners share the unknown bucket unless [Unix proxy trust](../deployment/README.md#runtime-contract) is enabled and a single valid IP is supplied. Hitting the limit returns 429.

In addition, failed codes feed the per-account lockout counter (see [Lockout](#lockout)). A correct code submitted after the account is locked is still rejected — the lockout check runs before code verification.

---

## Lockout

`server/auth/lockout.ts` implements exponential backoff for repeated authentication failures.

```text
Failed attempts:  1   2   3   4   5    6      7       8      9        10
Lock duration:    -   -   -   -   15m  30m    1h      2h     4h       8h    ... cap 24h
```

`LOCKOUT_THRESHOLD = 5` — locks kick in after 5 failed attempts.

**The lockout counter is shared across both authentication steps.** `evaluateFailedAttempt(...)` is called on every failed password attempt (in `handleLogin` and `handleStepUp`) AND on every failed MFA code (in `handleMfaVerify`). This means a distributed attacker who already holds the correct password cannot grind the TOTP step indefinitely — failed MFA codes eat the same budget as failed passwords.

`evaluateLockState(...)` is called before each attempt — at the password step in `handleLogin`, and at the MFA step in `handleMfaVerify` (before any code is evaluated). A locked account returns 429 with a `Retry-After` header.

Lockouts are per-account (keyed on `users.id`), not per-IP. The IP rate limit (`loginPerIpRateLimit`) guards against a single address sweeping many accounts; the per-account lockout guards against the same account being attacked from many IPs.

---

## Admin user invitations

**Invite user** in Admin users (or Spotlight) asks for an email address and a role, and gives the person a link to choose their own password. Code: `server/auth/userInvitations.ts` (availability, email, link), `server/repositories/userInvitations.ts` (tokens), `server/handlers/cms/userInvitations.ts` (issuing), `server/handlers/cms/userInvitationAccept.ts` (the unauthenticated endpoints), `src/admin/preauth/AcceptUserInvitation.tsx`.

**Who may invite, and to which role.** `POST /admin/api/cms/users/invite` `{ email, roleId, delivery: 'email' | 'link' }` needs `users.manage` and a fresh step-up, and runs the same `rejectsRoleAssignment` check as creating or editing a user: the Owner role is never assignable, and a role holding a capability the inviter lacks is refused with `403`. An address that already has an account, or a pending invitation for a different role, is refused with `409`; the existing row is not touched.

**Only what can work is offered.** `GET /admin/api/cms/users` carries `invitations: { link, email }` (`userInvitationAvailability`). `link` is true when there is an origin a link can be trusted to use (`mailLinkOrigin`). `email` also needs real delivery (`mailDeliveryMode(...) === 'send'`; development capture does not count) and the invitation template's Sending switch on. Without `link` the **Invite user** button is disabled with the reason in its tooltip; without `email` the dialog offers only "Create invitation link" and says why. The endpoint refuses the same cases with `409`.

**A pending invitation is a suspended user row** with `invitation_hash` and `invitation_expires_at` (migration `051`), shown as Pending in the directory. The row holds the hash of a random password nobody knows, so sign-in behaves as for any suspended account, and password reset by email ignores it. With `delivery: 'email'` the row, its audit event and the queued email are written in one transaction (`queueTemplateMail` with `onQueued`): a pending user never exists without the email that carries their link. With `delivery: 'link'` the response returns the link once (`cache-control: no-store`).

**Tokens** are 32 random bytes with only the SHA-256 stored, single use, valid for seven days. The token rides in the link's fragment (`/admin/invitation#invite=…`), which a browser never sends to a server; the page removes it from the address bar as soon as it has read it and sends it in a request body. Inviting the same address again for the same role replaces the token, so the earlier link stops working. Editing the pending user in any way (`updateUser`) or deleting them withdraws the invitation.

| Endpoint | Does |
|---|---|
| `POST /admin/api/cms/invitations/check` `{ token }` | `{ valid }`: is the link still usable. Read-only, for the page the link opens. |
| `POST /admin/api/cms/invitations/accept` `{ token, password }` | Sets the password and activates the account in one conditional update (`acceptUserInvitation`), so of two racing requests one wins. `400` for a short password (the link is not spent) or a link that is unknown, used, expired or withdrawn. Answers the email to sign in with; it does not sign the person in. |

Both are unauthenticated and limited to 20 calls an hour per IP (`userInvitationPerIpRateLimit`).

Audit events: `user.invite` (issued or reissued, with the role and the delivery) and `user.invite.accept`. Revoking is `user.delete`.

**The email** is the `admin.user_invite` template (group "Admin"), editable under Email → Templates.

---

## Password reset by email

Someone who cannot sign in asks for a link on the sign-in page ("Forgot password?"). The link goes to the account's address and opens `/admin/reset-password`, where a new password is set. Code: `server/auth/passwordReset.ts` (availability, email), `server/repositories/passwordResets.ts` (tokens), `server/handlers/cms/passwordReset.ts` (endpoints), `src/admin/preauth/` (`ForgotPasswordForm`, `PasswordResetPage`).

**Only when email really goes out.** `passwordResetAvailable(db, req)` is true when a connector and a sender address are set (`mailDeliveryMode(...) === 'send'`) and there is an origin a link can be trusted to use (`mailLinkOrigin`: the configured public origin, or the request's own address for a loopback request or one on the private site listener; an unknown peer gets none). Development capture does not count: a captured email never reaches the person locked out. `GET /setup/status` carries the answer as `passwordResetAvailable`; while it is false the sign-in page shows "Forgot password?" disabled, with a tooltip saying outgoing email is not set up.

| Endpoint | Does |
|---|---|
| `POST /admin/api/cms/password-reset/request` `{ email }` | Emails a link to an active account. Answers `{ ok: true }` for every address, so it cannot be used to find accounts. `409` when reset is not available. |
| `POST /admin/api/cms/password-reset/check` `{ token }` | `{ valid }`: is the link still usable. Read-only, for the page the link opens. |
| `POST /admin/api/cms/password-reset/confirm` `{ token, password }` | Sets the password. `400` for a short password (the link is not spent) or a link that is unknown, used or expired. |

**Tokens** (`user_password_resets`, migration `049`) are 32 random bytes with only the SHA-256 stored, single use, valid for one hour. Asking again leaves an earlier link usable, so a request made by someone else cannot cancel the link the owner is about to open. Every link of an account ends when one of them is used, and when the account's email, password or status changes or the account is deleted (`updateUser`, `updateUserPasswordHash`, `softDeleteUser`). The token is sent to the API in the request body, and the reset page removes it from the address bar as soon as it has read it.

**A completed reset** sets the new hash, clears the sign-in lockout (`resetUserPassword`), revokes every session of the account and withdraws its other links. MFA is untouched: an account with TOTP still needs its code at the next sign-in. Audit events: `password.reset.request` (a link was sent) and `password.reset` (a password was set by link).

**Limits:** 3 requests an hour per email address typed, from any IP, so one inbox gets a few emails an hour at most; and 20 reset calls an hour per IP across the three endpoints.

**Timing.** `request` looks the account up and answers. The link is issued, emailed and audited after the response (`startPasswordReset`), so an address with an account does not take longer to answer than one without.

**The email** is the `admin.password_reset` template (group "Admin"), editable under Email → Templates like any other. It is queued with `queueMailInBackground`, after the response is decided, and never delivered past the link's expiry.

An install without email has no reset from the sign-in page. That is deliberate: the page never offers an action that cannot work.

### Recovery without email

An install that cannot send email recovers an owner account from the server, with `bun run user:reset-password <email>` (`server/auth/resetPasswordCommand.ts`). It is a command, not an endpoint: no HTTP route reaches it and nothing in the server imports it. Whoever can run it can already read and write the database, so it grants nothing new. It recovers **owner accounts only**: an owner who is back in resets anyone else from Users, so the command never touches another account.

```sh
DATABASE_URL=sqlite:/path/to/site.db bun run user:reset-password owner@example.com
```

With Docker, run it in the app's own Compose configuration, which already carries `DATABASE_URL`:

```sh
docker compose -f compose.prod.yml run --rm --no-deps app bun run user:reset-password owner@example.com
```

`DATABASE_URL` must be set explicitly, and a SQLite URL must point at an existing file; the command never creates a database. The app can stay running: passwords and sessions are read from the database on every request.

**What it does.** It generates a random 24-character password, stores its hash and prints the password once, alone on stdout (the notes around it go to stderr). It takes no password argument, so none ends up in the shell history, and it never prints a hash. The write is the same one an emailed reset makes (`resetUserPassword`, with `includeSuspended`), in one transaction with its side effects: the sign-in lockout is cleared, every session of the account is revoked, and pending reset links are withdrawn. The person signs in with the printed password and chooses their own under Account.

| Account | Result |
|---|---|
| Active owner | Password set. Exit `0`. |
| Suspended owner | Password set, account stays suspended, and the output says so. The command never reactivates an account. |
| Unknown address, deleted account, service account | Refused, exit `1`. |
| Any role other than Owner | Refused, exit `1`. Recover an owner, then reset the password from Users. |
| Invitation not accepted yet | Refused, exit `1`: there is no password to reset. Send the invitation again. |

**Two-factor sign-in** is left alone by default; the output says when the account still needs its authenticator or a recovery code. `--clear-mfa` turns it off for someone who has lost both (`disableUserTotpMfa`: secret and recovery codes are removed, so it also works when the server secret that encrypted them is gone). It is never implied.

**Audit.** One `password.reset.offline` event with no actor, targeting the account, with `revokedSessions` and `mfaCleared` in its metadata. Activity shows it as a reset "from the server command line".

**Why a password and not a reset link.** A link needs a public origin the command can trust and a reachable admin page, expires in an hour, and cannot serve a suspended account. A printed password needs none of that and works on an install with nothing configured, which is the case the command exists for.

---

## Rate limits

`server/auth/rateLimit.ts` exports three pre-configured limiters:

| Limiter                | Key                      | Limit       | Window     |
|------------------------|--------------------------|-------------|------------|
| `loginRateLimit`       | `<ip>\|<email>` tuple    | 5 attempts  | 15 minutes |
| `loginPerIpRateLimit`  | `<ip>`                   | 30 attempts | 10 minutes |
| `mfaRateLimit`         | `<ip>`                   | 10 attempts | 10 minutes |

`RateLimiter` is an exact sliding-window log: one timestamp per accepted attempt, so it suits small limits. `consume(key)` returns `{ ok, retryAfterMs, remaining }`; a refused attempt is not recorded. Stale keys are swept every `PRUNE_INTERVAL` calls, and once the map grows past a size mark that starts at `PRUNE_SIZE_THRESHOLD` and is reset after each sweep to twice the keys still live, so a map full of live keys is not swept on every call. Sweeping never changes a decision. Plugin counters (`api.cms.rateLimit.take`) use the fixed-size `PluginRateLimitStore` instead (see [plugin-system](plugin-system.md)).

---

## CSRF defense

State-changing methods (`POST/PUT/PATCH/DELETE`) require the request's `Origin` header to match a configured public origin (or a dev allowlist entry). Implemented in `server/handlers/cms/index.ts`:

```ts
if (isStateChangingMethod(req.method) && !originAllowed(req)) {
  return jsonResponse({ error: 'Forbidden: invalid origin' }, { status: 403 })
}
```

The expected origin is derived **only** from the configured public origin set at boot via `configurePublicOrigins(config.publicOrigins)` — `PUBLIC_ORIGIN`, auto-detected from `RENDER_EXTERNAL_URL` / `RAILWAY_PUBLIC_DOMAIN` on those platforms. This decouples CSRF from proxy trust: a TLS-terminating edge that hands the container plain HTTP is handled by configuring the public origin, not by trusting `X-Forwarded-Host` / `X-Forwarded-Proto`. `TRUSTED_PROXY_CIDRS` is independent and only attributes the real client IP for audit logs and rate-limit keys. When no public origin is configured, the check falls back to the inbound `Host` header. Multiple origins (platform domain + custom domain) are accepted from a comma-separated `PUBLIC_ORIGIN`. The same `originAllowed(req)` check guards the AI handlers and the public form endpoints.

`SameSite=Lax` on the session cookie covers the typical CSRF surface; this check closes the same-site-different-subdomain edge case.

`DEV_ORIGIN_ALLOWLIST` allows `http://localhost:5173`, `http://127.0.0.1:5173`, the E2E ports `5174`, and `VITE_ALLOWED_ORIGIN` so dev-time cross-origin from Vite to the API works. `bun run dev` sets `VITE_ALLOWED_ORIGIN` to its editor URL when the default ports are taken and it moves to the next free ones.

---

## CORS

Production is **same-origin** (the admin SPA, API, and published pages all serve from one Bun process behind Caddy). The fetch handler in `server/index.ts` only emits CORS headers when the request's `Origin` is on `DEV_ORIGIN_ALLOWLIST`:

```ts
function corsHeaders(origin: string | null): Record<string, string> {
  if (!origin || !DEV_ORIGIN_ALLOWLIST.includes(origin)) return {}
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
  }
}
```

A misconfigured `VITE_ALLOWED_ORIGIN` can never silently open the API up because the function returns `{}` for unknown origins.

---

## Cookbook

### Gate a new handler

Each handler group uses the shared `runRouteTable` dispatcher (`server/handlers/cms/routeTable.ts`). Declare a flat route table, one entry per `(method, path)`, and call `runRouteTable`:

```ts
async function handleListSubscribers(req: Request, db: DbClient, _params: RouteParams): Promise<Response> {
  const user = await requireCapability(req, db, 'content.manage')
  if (user instanceof Response) return user
  // ... read
}

async function handleCreateSubscriber(req: Request, db: DbClient, _params: RouteParams): Promise<Response> {
  const user = await requireAnyCapability(req, db, ['content.create', 'content.manage'])
  if (user instanceof Response) return user
  // ... write
}

const SUBSCRIBERS_ROUTES: readonly Route<[]>[] = [
  { method: 'GET',  pattern: `${CMS_API_PREFIX}/subscribers`, handler: handleListSubscribers },
  { method: 'POST', pattern: `${CMS_API_PREFIX}/subscribers`, handler: handleCreateSubscriber },
]

export async function handleSubscribersRoutes(req: Request, db: DbClient): Promise<Response | null> {
  return runRouteTable(req, db, SUBSCRIBERS_ROUTES)
}
```

`runRouteTable` handles 404 vs 405 correctly in one place: a path that matches but with the wrong method returns 405; no pattern match returns `null` so the next group gets a chance. Do not hand-roll `if (url.pathname !== ...)` or `return methodNotAllowed()` in handler code.

### Add a new capability

1. Append the literal to `CORE_CAPABILITIES` in `src/core/capabilities.ts` (`@core/capabilities`). The `CoreCapability` type updates automatically; the server picks it up via import.
2. If it belongs to the Owner / Admin / Client default sets, add it to the matching entry in `SYSTEM_ROLES` inside `server/auth/capabilities.ts`. Owner + Admin force-sync on next boot.
3. Use `requireCapability(req, db, 'your.new.capability')` in the handler that needs it.
4. Add a `CAPABILITY_META` entry + `CAPABILITY_GROUPS` section in `src/admin/shared/CapabilityPicker/` so the role-edit dialog renders a checkbox. The `capability-picker-coverage.test.ts` gate fails until you do.
5. Existing custom roles will NOT have the new capability until users grant it through the Roles admin page.

### Gate a sensitive action

Resolve the user with `requireCapability` (or `requireAuthenticatedUser`), then add `requireStepUp` on top — it reuses the resolved user, so no second session lookup:

```ts
const user = await requireCapability(req, db, 'users.manage')
if (user instanceof Response) return user
const stepUp = await requireStepUp(req, db, user)
if (stepUp) return stepUp
```

The client sees `401 { error: 'step_up_required' }` and pops the StepUp dialog; on success it retries the action.

### Read who the user is

```ts
const user = await requireAuthenticatedUser(req, db)
if (user instanceof Response) return user

user.id              // string — users.id
user.email           // string
user.capabilities    // CoreCapability[] — flattened from role + grants
```

### Check capability without responding

```ts
if (userHasCapability(user, 'media.read')) { /* … */ }
if (userHasAnyCapability(user, SITE_WRITE_CAPABILITIES)) { /* … */ }
```

---

## Forbidden patterns

| Pattern                                                          | Use instead                                                |
|------------------------------------------------------------------|------------------------------------------------------------|
| `const user = ...; if (!user) return 401` (ad-hoc auth check)    | `await requireCapability(req, db, '...')`                  |
| Gating on role string (`user.role === 'admin'`)                  | Gate on capability — roles are sets of capabilities        |
| Storing the raw session token in the DB                          | Store `hashSessionToken(rawToken)` — only the cookie carries the raw value |
| Returning `{ error: err.message }` from the login handler        | Return generic message — leaked details help credential stuffing |
| Skipping `originAllowed(req)` on a state-changing endpoint       | The CMS dispatcher already runs the check; don't bypass it |
| Bypassing `mfaRateLimit` for MFA verification                    | Always call `mfaRateLimit.consume(key)` first              |
| Skipping `evaluateLockState` at the MFA step                     | A locked account must be rejected before any code is checked — the per-account lockout covers both the password and MFA steps |
| Failing MFA without calling `evaluateFailedAttempt`              | Failed codes must feed the lockout counter — same as bad passwords |
| Hand-rolling a session timeout in a handler                      | The `sessions` row's `expires_at` is the source of truth   |
| Granting all capabilities to a "superuser" custom role           | Use the Owner role — that's its job. Custom roles should be scoped. |

---

## Related

- [docs/architecture.md](../architecture.md) — system overview (auth funnel in the request lifecycle)
- [docs/server.md](../server.md) — handler patterns, the `requireCapability` flow
- [docs/reference/capabilities.md](../reference/capabilities.md) — full capability matrix + when to add a new one
- Source-of-truth files:
  - `server/auth/authz.ts` — `requireCapability`, `requireAnyCapability`, `requireStepUp`
  - `src/core/capabilities.ts` (`@core/capabilities`) — `CORE_CAPABILITIES`, `CoreCapability` (single source of truth)
  - `server/auth/capabilities.ts` — imports/re-exports `CORE_CAPABILITIES`; owns `SYSTEM_ROLES`, `FORCE_SYNC_ROLE_IDS`, runtime guards
  - `server/auth/sessions.ts` — session lifecycle, MFA gates, step-up timer
  - `server/auth/tokens.ts` — `SESSION_COOKIE_NAME`, `hashSessionToken`
  - `server/auth/mfa.ts` — TOTP + recovery codes
  - `server/auth/lockout.ts` — exponential backoff
  - `server/auth/rateLimit.ts` — `loginRateLimit`, `mfaRateLimit`
  - `server/auth/security.ts` — `originAllowed`, `configurePublicOrigins` (CSRF public origin), `DEV_ORIGIN_ALLOWLIST`, trusted-proxy IP attribution, IP stamping
  - `server/repositories/sessions.ts`, `server/repositories/users.ts`, `server/repositories/roles.ts`, `server/repositories/loginAttempts.ts`
  - `server/handlers/cms/auth.ts`, `me.ts`, `users.ts`, `roles.ts`
- Gate tests:
  - `src/__tests__/architecture/ai-handlers-capability-gated.test.ts`
  - `src/__tests__/architecture/cms-handlers-capability-gated.test.ts`
  - `src/__tests__/architecture/capability-picker-coverage.test.ts`
  - `src/__tests__/architecture/binding-compatibility-coverage.test.ts`
- Regression tests:
  - `src/__tests__/server/requestScopedAuth.test.ts` — verifies the session is hydrated exactly once per request (step-up-gated write: one hydrate, not two) and that `last_seen_at` is debounced to at most one write per session per 30s window.
