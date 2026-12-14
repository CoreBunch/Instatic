import { definePlugin, permissions } from '@core/plugin-sdk'

/**
 * Exo · Forms (HeyForm at apply.exoent.co) inside Launch CMS.
 *
 * Adds a "Forms" page to the CMS admin:
 *   - every HeyForm form with visits, submissions and completion (last 30 days),
 *   - new forms from Exo templates (lead magnet, quiz funnel, short application), published in one click,
 *   - a tracked-link builder: entry (lp:<page>:<where>) + UTM tags + optional prefill, ready to paste
 *     into a page, post or email, with a button snippet.
 *
 * The HeyForm login lives in this plugin's settings (password is a secret setting, never sent to the
 * browser); the server routes talk to HeyForm's GraphQL API at apply.exoent.co.
 */
export default definePlugin({
  id: 'exo.forms.heyform',
  name: 'Exo Forms (HeyForm)',
  version: '0.1.2',
  description:
    'HeyForm forms in Launch CMS: stats, new forms from templates, and tracked links (entry + UTM) for pages, posts and emails.',

  permissions: [permissions.cmsRoutes, permissions.networkOutbound, permissions.adminNavigation, permissions.editorCode],

  networkAllowedHosts: ['apply.exoent.co', 'exoent.co'],

  settings: [
    {
      id: 'heyformUrl',
      type: 'url',
      label: 'HeyForm address',
      default: 'https://apply.exoent.co',
      required: true,
    },
    {
      id: 'email',
      type: 'text',
      label: 'HeyForm login email',
      description: 'The HeyForm owner account (Desktop/API-Keys/heyform-local.txt).',
    },
    {
      id: 'password',
      type: 'password',
      label: 'HeyForm password',
      secret: true,
    },
    {
      id: 'siteUrl',
      type: 'url',
      label: 'Website',
      description: 'Used to list your pages in the link builder (reads its sitemap).',
      default: 'https://exoent.co',
    },
  ],

  adminPages: [
    {
      id: 'forms',
      title: 'Forms',
      navLabel: 'Forms',
      icon: 'list',
      content: { kind: 'app', heading: 'Forms', entry: 'admin/forms.js' },
    },
  ],
})
