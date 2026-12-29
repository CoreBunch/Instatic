/**
 * Invitations for admin users.
 *
 * Someone with `users.manage` invites an address to a role. The recipient
 * gets a link that opens `/admin/invitation`, where they choose their own
 * password. The link is emailed, or handed to the inviter to pass on.
 *
 * A link needs an origin it can be trusted to use. An emailed one also needs
 * the site to really deliver mail: a connector and a sender address are set
 * up (capturing mail in development does not count, a captured email never
 * reaches the person invited) and the invitation template is switched on.
 *
 * The tokens live in `server/repositories/userInvitations.ts`.
 */
import type { DbClient } from '../db/client'
import { ADMIN_MAIL_GROUP, registerMailTemplate } from '@core/mail'
import { getMailDefaults } from '../mail/defaults'
import { mailLinkOrigin } from '../mail/linkOrigin'
import { mailDeliveryMode } from '../mail/send'
import { getMailTemplate } from '../mail/templates'

/** The admin page an invitation link opens. */
const USER_INVITATION_PATH = '/admin/invitation'

export const USER_INVITATION_MAIL_KEY = 'admin.user_invite'

registerMailTemplate({
  key: USER_INVITATION_MAIL_KEY,
  label: 'Admin user invitation',
  description: 'Sent when someone is invited to sign in to the admin.',
  group: ADMIN_MAIL_GROUP,
  variables: [
    {
      name: 'link',
      label: 'The link this email delivers',
      sample: 'https://example.com/admin/invitation#invite=sample',
      kind: 'link',
    },
  ],
  defaultSubject: 'Your invitation to the {site.name} admin',
  defaultBody:
    'You are invited to the **{site.name}** admin.\n\n' +
    '[Accept the invitation and choose a password]({link})\n\n' +
    'This link works once and expires in 7 days. ' +
    'If the link does not open, paste this address into your browser:\n\n{link}',
})

/**
 * The address an invitation opens. The token rides in the fragment, which a
 * browser never sends to a server, so it stays out of access logs.
 */
export function userInvitationLink(origin: string, token: string): string {
  const url = new URL(USER_INVITATION_PATH, origin)
  url.hash = `invite=${token}`
  return url.toString()
}

export interface UserInvitationAvailability {
  /** The site knows an address an invitation link can use. */
  link: boolean
  /** The site can also email that link to the person invited. */
  email: boolean
}

/** What kind of invitation this server can issue right now. */
export async function userInvitationAvailability(db: DbClient, req: Request): Promise<UserInvitationAvailability> {
  if (!mailLinkOrigin(req)) return { link: false, email: false }
  if (mailDeliveryMode(await getMailDefaults(db)) !== 'send') return { link: true, email: false }
  const template = await getMailTemplate(db, USER_INVITATION_MAIL_KEY)
  return { link: true, email: template?.sendingEnabled === true }
}
