import { Type } from '@core/utils/typeboxHelpers'
import {
  AutomationCreateSchema, AutomationInputSchema, BroadcastCreateSchema, BroadcastInputSchema, CampaignSettingsSchema,
  MailConnectorInputSchema, MailConnectorSecretInputSchema, MailConnectorSpeedInputSchema, MailContentTestSchema, MailDefaultsSchema,
  MailTemplateInputSchema, MailTemplateSendingSchema, MailTestInputSchema, SavedMailDesignInputSchema, SubscribeAudienceSchema,
} from '@core/mail'
import { CreateMemberAppBodySchema, MemberInviteInputSchema, MemberSettingsSchema, MemberTagInputSchema, MemberTagRemoveInputSchema } from '@core/members'
import { AudienceRequestSchema } from '../../handlers/cms/mailCampaigns'
import { UserCreateBodySchema, UserPatchBodySchema } from '../../handlers/cms/users'
import { UserInviteBodySchema } from '../../handlers/cms/userInvitations'
import { DASHBOARD_READERS } from '../../handlers/cms/dashboard'
import { operation as op } from './operation'

const members = ['members.read', 'members.manage'] as const
const manage = 'members.manage'
const mail = 'mail.manage'
const users = 'users.manage'
const revision = Type.Partial(Type.Object({ revision: Type.Integer({ minimum: 1, description: 'The revision that was reviewed' }) }))
export const adminOperations = [
  ...Object.entries(DASHBOARD_READERS).map(([name, endpoint]) =>
    op('GET', 'dashboard/' + name, [['dashboard.read'], [endpoint.capability]], 'Read dashboard ' + name + ' statistics', {
      querySchema: Type.Object({ tz: Type.Optional(Type.String({ description: 'IANA time zone' })) }),
    })),
  op('GET', 'users', users, 'List CMS users', { querySchema: Type.Partial(Type.Object({ q: Type.String(), offset: Type.Integer() })) }),
  op('POST', 'users', users, 'Create a user with a role you can assign', { bodySchema: UserCreateBodySchema }),
  op('POST', 'users/invite', users, 'Invite an admin user with a role you can assign', { bodySchema: UserInviteBodySchema }),
  op('PATCH', 'users/:id', users, 'Update user profile, password, role or status within your grant', { bodySchema: UserPatchBodySchema }),
  op('DELETE', 'users/:id', users, 'Soft-delete a user'),
  op('GET', 'roles', ['roles.manage', users], 'List roles and their grants'),
  op('GET', 'audit', 'audit.read', 'List recent CMS audit events'),
  op('GET', 'members', members, 'List site members', { querySchema: Type.Partial(Type.Object({ q: Type.String(), offset: Type.Integer(), tag: Type.String(), status: Type.String() })) }),
  op('GET', 'members/:id', members, 'Read member profile, tags, activity and sessions'),
  op('POST', 'members/invite', manage, 'Invite a site member', { bodySchema: MemberInviteInputSchema }),
  op('DELETE', 'members/:id', manage, 'Delete a site member'),
  op('POST', 'members/:id/suspend', manage, 'Suspend a site member'),
  op('POST', 'members/:id/unsuspend', manage, 'Restore sign-in for a suspended site member'),
  op('POST', 'members/:id/start-emails', manage, 'Subscribe a site member who agreed to receive email. Refused when they unsubscribed themselves'),
  op('POST', 'members/:id/stop-emails', manage, 'Unsubscribe a site member from broadcasts and marketing automations'),
  op('POST', 'members/:id/allow-emails', manage, 'Write again to a site member whose address bounced or complained'),
  op('POST', 'members/:id/sign-out', manage, 'End all sessions for a site member'),
  op('GET', 'members/:id/export', manage, 'Export the member’s data including plugin sections', { outputFile: 'member.json' }),
  op('POST', 'members/:id/tags', manage, 'Grant a member tag', { bodySchema: MemberTagInputSchema }),
  op('DELETE', 'members/:id/tags', manage, 'Revoke a member tag', { bodySchema: MemberTagRemoveInputSchema }),
  op('GET', 'members/settings', members, 'Read member settings. For the setup workflow use instatic api lookup membership.'),
  op('PUT', 'members/settings', manage, 'Save member settings', { bodySchema: MemberSettingsSchema }),
  op('GET', 'members/apps', members, 'List member apps'),
  op('POST', 'members/apps', manage, 'Create a member app', { bodySchema: CreateMemberAppBodySchema }),
  op('DELETE', 'members/apps/:id', manage, 'Remove a member app'),
  op('DELETE', 'members/:id/apps/:grantId', manage, 'Disconnect a member app grant'),
  op('GET', 'mail', mail, 'Inspect mail settings and configured connectors'),
  op('POST', 'mail/connectors', mail, 'Create an outgoing email connector', { bodySchema: MailConnectorInputSchema }),
  op('DELETE', 'mail/connectors/:id', mail, 'Remove an outgoing email connector'),
  op('PUT', 'mail/connectors/:id/secret', mail, 'Replace the secret of an email connector', { bodySchema: MailConnectorSecretInputSchema }),
  op('PUT', 'mail/connectors/:id/speed', mail, 'Set how many emails a second a connector is handed', { bodySchema: MailConnectorSpeedInputSchema }),
  op('POST', 'mail/connectors/:id/test', mail, 'Send a test email through this connector', { bodySchema: MailTestInputSchema }),
  op('PUT', 'mail/defaults', mail, 'Set the default email connector and sender', { bodySchema: MailDefaultsSchema }),
  op('GET', 'mail/templates', mail, 'List effective email templates'),
  op('PUT', 'mail/templates/:key', mail, 'Save an email template', { bodySchema: MailTemplateInputSchema }),
  op('PUT', 'mail/templates/:key/sending', mail, 'Turn sending on or off for an email template', { bodySchema: MailTemplateSendingSchema }),
  op('DELETE', 'mail/templates/:key', mail, 'Reset an email template'),
  op('POST', 'mail/templates/:key/test', mail, 'Send a test of an email template', { bodySchema: MailTestInputSchema }),
  op('GET', 'mail/activity', mail, 'Inspect delivery events', { querySchema: Type.Partial(Type.Object({
    period: Type.String({ description: '24h, 7d, 30d or all' }), tz: Type.String(), status: Type.String({ description: 'sent, failed or captured' }),
    kind: Type.String(), connector: Type.String(), q: Type.String(), before: Type.String(),
  })) }),
  op('GET', 'mail/campaigns', mail, 'Read consent counts, the sender, what blocks sending and the campaign settings'),
  op('GET', 'mail/campaigns/history', mail, 'Read new subscribers, emails sent and clicks for each of the last 30 days'),
  op('PUT', 'mail/campaigns/settings', mail, 'Save the postal address, quiet hours and other campaign settings', { bodySchema: CampaignSettingsSchema }),
  op('POST', 'mail/campaigns/audience', mail, 'Count the members an audience reaches and why others are left out', { bodySchema: AudienceRequestSchema }),
  op('POST', 'mail/campaigns/subscribe', [[mail], [manage]], 'Subscribe the members of an audience who were never asked, because they agreed some other way', { bodySchema: SubscribeAudienceSchema }),
  op('POST', 'mail/campaigns/test', mail, 'Send a test of a broadcast or automation email', { bodySchema: MailContentTestSchema }),
  op('GET', 'mail/broadcasts', mail, 'List broadcasts'),
  op('POST', 'mail/broadcasts', mail, 'Create a broadcast draft', { bodySchema: BroadcastCreateSchema }),
  op('GET', 'mail/broadcasts/:id', mail, 'Read a broadcast'),
  op('PUT', 'mail/broadcasts/:id', mail, 'Save a broadcast draft', { bodySchema: BroadcastInputSchema }),
  op('DELETE', 'mail/broadcasts/:id', mail, 'Delete a broadcast that is not going out'),
  op('GET', 'mail/broadcasts/:id/report', mail, 'Read who got a broadcast, and what they did', { querySchema: Type.Partial(Type.Object({ show: Type.String(), offset: Type.Integer() })) }),
  op('POST', 'mail/broadcasts/:id/:action', mail, 'schedule (needs the revision), unschedule, pause, resume, stop, duplicate or follow-up', { bodySchema: revision }),
  op('GET', 'mail/automations', mail, 'List automations'),
  op('POST', 'mail/automations', mail, 'Create an automation, switched off', { bodySchema: AutomationCreateSchema }),
  op('GET', 'mail/automations/:id', mail, 'Read an automation'),
  op('PUT', 'mail/automations/:id', mail, 'Save an automation', { bodySchema: AutomationInputSchema }),
  op('DELETE', 'mail/automations/:id', mail, 'Delete an automation that is switched off'),
  op('POST', 'mail/automations/:id/:action', mail, 'activate (needs the revision), pause or duplicate', { bodySchema: revision }),
  op('GET', 'mail/designs', mail, 'List designs saved to start other emails from'),
  op('GET', 'mail/site-styles', mail, 'Read the site’s classes, and the CSS their values depend on, for use in an email'),
  op('POST', 'mail/designs', mail, 'Save a design to start other emails from', { bodySchema: SavedMailDesignInputSchema }),
  op('DELETE', 'mail/designs/:id', mail, 'Delete a saved design'),
]
