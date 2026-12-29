import type { PluginPermission } from './types'

export type PluginCapabilitySurface = 'manifest' | 'admin' | 'editor' | 'server' | 'cms' | 'frontend'
export type PluginCapabilityRisk = 'low' | 'medium' | 'high' | 'dangerous'

export interface PluginCapability {
  permission: PluginPermission
  label: string
  description: string
  risk: PluginCapabilityRisk
  surfaces: PluginCapabilitySurface[]
}

/** @experimental May change in any minor release. */
export const PLUGIN_CAPABILITIES: PluginCapability[] = [
  {
    permission: 'admin.navigation',
    label: 'Add pages to the admin navigation',
    description: 'Allows the plugin to add pages to the CMS admin sidebar and plugin page router. Declarative page kinds (markdown, map, resource) render host-owned UI; app-kind pages additionally require `editor.code` because they run plugin JavaScript in the admin window.',
    risk: 'medium',
    surfaces: ['manifest', 'admin'],
  },
  {
    permission: 'editor.code',
    label: 'Run plugin JavaScript in the admin window (unsandboxed)',
    description: 'Allows the host to load the plugin\'s editor entrypoint and app-kind admin pages directly into the admin window. This code is NOT sandboxed — it runs with the same privileges as the CMS admin UI itself (admin API calls with your session, browser storage, the full page). Only grant this to plugins whose code you trust.',
    risk: 'dangerous',
    surfaces: ['manifest', 'admin', 'editor'],
  },
  {
    permission: 'cms.storage',
    label: 'Read and write plugin backend storage',
    description: 'Allows the plugin to read and write records in resources declared by its manifest.',
    risk: 'medium',
    surfaces: ['admin', 'editor', 'server', 'cms'],
  },
  {
    permission: 'cms.routes',
    label: 'Register backend CMS routes',
    description: 'Allows the plugin server entrypoint to register authenticated backend routes. Routes are gated by either a core capability or a "any authenticated user" check; in both cases the host enforces the session cookie. For anonymous-callable endpoints (webhooks), the plugin must ALSO request `cms.routes.public`.',
    risk: 'high',
    surfaces: ['server', 'cms'],
  },
  {
    permission: 'cms.routes.public',
    label: 'Register anonymously-callable routes',
    description: 'Allows the plugin to register backend routes that bypass authentication entirely (webhook receivers, public read endpoints). Required on TOP of `cms.routes`. Split out as its own permission so the install dialog surfaces "this plugin will expose public endpoints" before the operator approves the install.',
    risk: 'dangerous',
    surfaces: ['server', 'cms'],
  },
  {
    permission: 'members.read',
    label: 'See site members',
    description: 'Allows the plugin to know which site member is signed in on its routes, to register routes only signed-in members reach, to look a member up by id or email (address, profile and tags), to receive member events such as sign-up, sign-in and deletion, and to add what it keeps about a member to that member\'s data export. With the hooks permission, its filter on published HTML also receives members-only pages as they are sent to a member.',
    risk: 'high',
    surfaces: ['server', 'cms'],
  },
  {
    permission: 'members.write',
    label: 'Create and invite site members',
    description: 'Allows the plugin to create site members: by invitation, where the site emails the person a link to choose a password, or directly, with no email, for an address it already has (a buyer at checkout, say). A member created directly has no password until they sign in with an emailed link. The plugin can also check whether the site is able to send those emails.',
    risk: 'high',
    surfaces: ['server', 'cms'],
  },
  {
    permission: 'members.tags',
    label: 'Grant and withdraw member access tags',
    description: 'Allows the plugin to give site members access tags and to take back the ones it gave. Tags decide which protected pages and content a member can open, so this is how a plugin grants paid or gated access.',
    risk: 'dangerous',
    surfaces: ['server', 'cms'],
  },
  {
    permission: 'visitors.ip',
    label: "Receives visitors' IP addresses",
    description: "Allows the plugin to receive the IP address of whoever calls its routes (visitors, members and admins), for example to slow down one source of too many requests. An IP address is personal data: the plugin should use it only for that and not keep it. Without this permission the plugin's routes are told no address.",
    risk: 'high',
    surfaces: ['server', 'cms'],
  },
  {
    permission: 'mail.send',
    label: 'Email site members',
    description: 'Allows the plugin to send its own email templates to site members, through the site\'s email connector and sender address. The templates are listed under Email → Templates, where you can reword them. The plugin cannot write a free-form email.',
    risk: 'high',
    surfaces: ['server', 'cms'],
  },
  {
    permission: 'mail.send.external',
    label: 'Email any address',
    description: 'Allows the plugin to send its own email templates to any email address, not only to site members, through the site\'s email connector and sender address. What the plugin puts in a template\'s variables leaves the site in the email, so this is a way to send data out that the plugin\'s allowed network hosts do not restrict. A plugin that misuses it can send unwanted mail in your site\'s name. Limited to 200 emails an hour per plugin.',
    risk: 'dangerous',
    surfaces: ['server', 'cms'],
  },
  {
    permission: 'cms.hooks',
    label: 'Subscribe to CMS lifecycle events and filters',
    description: 'Allows the plugin server entrypoint to listen to publish events and to filter public pages as they are sent. A filter can change anything on them, scripts included, except the page security policy. It does not open anything another permission guards: entry events and the entry cells filter reach the plugin only for tables its content access covers, member events and members-only pages only if it may read site members, and previews of unpublished work never.',
    risk: 'high',
    surfaces: ['server', 'cms'],
  },
  {
    permission: 'editor.toolbar',
    label: 'Add controls to the editor toolbar',
    description: 'Allows the plugin editor entrypoint to add toolbar buttons.',
    risk: 'medium',
    surfaces: ['editor'],
  },
  {
    permission: 'editor.commands',
    label: 'Register editor commands',
    description: 'Allows the plugin editor entrypoint to register commands that can be invoked by editor UI. Also grants registration of Command Spotlight palette commands (api.editor.palette.registerCommand) and live-search providers (api.editor.palette.registerProvider).',
    risk: 'medium',
    surfaces: ['editor'],
  },
  {
    permission: 'editor.store.read',
    label: 'Read editor state',
    description: 'Allows the plugin to inspect the current editor store state.',
    risk: 'medium',
    surfaces: ['editor'],
  },
  {
    permission: 'editor.store.write',
    label: 'Modify editor state',
    description: 'Allows the plugin to mutate editor store state through a host transaction.',
    risk: 'high',
    surfaces: ['editor'],
  },
  {
    permission: 'editor.fragments',
    label: 'Insert site fragments and apply themes',
    description: 'Allows the plugin to insert sections, pages and components into the open document from fragment files it supplies, and to apply design themes to the site. An insert can add classes, colours, fonts and components to the site, upload media files and create data tables; anything the site already has stays as it is. A theme replaces the site\'s colours, font tokens, type and spacing scales and root custom properties with its own, and can upload font files. One undo reverts an insert or a theme; uploaded files and created tables stay.',
    risk: 'high',
    surfaces: ['editor'],
  },
  {
    permission: 'editor.canvas',
    label: 'Add canvas overlays',
    description: 'Allows the plugin to register canvas overlay React components — annotation pins, custom selection adornments, measurement tools — that mount on top of the rendered canvas via `editor.canvas.registerOverlay`.',
    risk: 'high',
    surfaces: ['editor'],
  },
  {
    permission: 'editor.panels',
    label: 'Add editor panels',
    description: 'Allows the plugin to register panels that mount in the editor\'s left sidebar (custom inspectors, plugin dashboards, review queues).',
    risk: 'medium',
    surfaces: ['editor'],
  },
  {
    permission: 'modules.register',
    label: 'Register visual editor modules',
    description: 'Allows the plugin to ship new modules that show up in the canvas module library.',
    risk: 'high',
    surfaces: ['editor', 'manifest'],
  },
  {
    permission: 'loops.register',
    label: 'Register loop entity sources',
    description: 'Allows the plugin to register data sources for the base.loop module (e.g. external collections, custom queries).',
    risk: 'medium',
    surfaces: ['editor', 'server', 'manifest'],
  },
  {
    permission: 'visualComponents.register',
    label: 'Install Visual Components / templates into the site',
    description: 'Allows the plugin to ship Visual Components, page templates, and class packs that are imported into the user\'s site on activation.',
    risk: 'medium',
    surfaces: ['admin', 'manifest'],
  },
  {
    permission: 'dashboard.widgets.register',
    label: 'Register dashboard widgets',
    description: 'Allows the plugin to add cards to the admin dashboard grid (e.g. analytics charts, queue counters, plugin-specific stats). Each widget runs as a regular React component inside the host\'s admin shell.',
    risk: 'medium',
    surfaces: ['admin'],
  },
  {
    permission: 'frontend.assets',
    label: 'Inject tags into published pages',
    description:
      'Allows the plugin to declare scripts, styles, meta/link tags, and shared host-runtime references in its manifest. The host injects them into every published page at well-defined placements (head / head-end / body-start / body-end). One permission covers external bundles, inline content, and built-in runtimes like the page tracker.',
    risk: 'high',
    surfaces: ['frontend', 'manifest'],
  },
  {
    permission: 'cms.schedule',
    label: 'Register scheduled jobs',
    description: 'Allows the plugin to register handlers that fire on a cadence (hourly / daily / weekly / monthly / every-N-minutes). Each handler runs inside the QuickJS sandbox with a per-fire wall-clock budget; the host scheduler tick drives dispatch and records run history.',
    risk: 'high',
    surfaces: ['server'],
  },
  {
    permission: 'cms.content.read',
    label: 'Read CMS content',
    description: 'Allows the plugin to list / read entries (pages, posts, custom tables) in the tables declared in its manifest\'s `contentAccess[]` — by slug, or via the `@own-created` marker for tables the plugin itself created. Includes reading tree-shaped fields and published snapshots.',
    risk: 'low',
    surfaces: ['server', 'cms'],
  },
  {
    permission: 'cms.content.write',
    label: 'Write CMS content',
    description: 'Allows the plugin to create entries, update entry cells, mutate tree-shaped fields via the canonical mutation engine, and move entries between tables — for the tables declared in its manifest\'s `contentAccess[]` (by slug, or via the `@own-created` marker for tables the plugin itself created).',
    risk: 'high',
    surfaces: ['server', 'cms'],
  },
  {
    permission: 'cms.content.publish',
    label: 'Publish CMS content',
    description: 'Allows the plugin to publish or schedule-publish individual entries and to republish every directly routable published page. The full publish pipeline runs (publish.before → publish.html → publish.after), so hook listeners from other plugins fire as part of the chain.',
    risk: 'high',
    surfaces: ['server', 'cms'],
  },
  {
    permission: 'cms.content.delete',
    label: 'Delete CMS content',
    description: 'Allows the plugin to soft-delete entries in the tables declared in its manifest\'s `contentAccess[]` (by slug or `@own-created`). Split out as its own permission so the common SEO / translator / AI cases don\'t carry delete capability.',
    risk: 'high',
    surfaces: ['server', 'cms'],
  },
  {
    permission: 'cms.content.tables.manage',
    label: 'Create CMS tables',
    description: 'Allows the plugin to create user-managed content tables (never system tables — `pages`, `posts`, `components` are protected at the repository layer). The creating plugin is recorded on each table, and a `contentAccess[]` entry of `@own-created` grants it entry access to those tables. Tables created by a plugin survive uninstall — listed as `dangerous` so the operator sees the warning.',
    risk: 'dangerous',
    surfaces: ['server', 'cms'],
  },
  {
    permission: 'network.outbound',
    label: 'Outbound network access',
    description: 'Allows the plugin to make outbound HTTP requests from the QuickJS sandbox via the gated fetch() polyfill. Requires a networkAllowedHosts allowlist in the manifest; calls to hosts outside the list are rejected at the host bridge even when the permission is granted. See sandbox.md#network-access.',
    risk: 'high',
    surfaces: ['server'],
  },
  {
    permission: 'media.import',
    label: 'Import media',
    description: 'Allows the plugin to create or replace media assets from contained package files or remote URLs on its network allowlist. The host resolves and validates the bytes, then runs the normal storage and responsive-image pipeline.',
    risk: 'high',
    surfaces: ['server', 'cms'],
  },
  {
    permission: 'media.storage.adapter',
    label: 'Provide a media storage backend',
    description: 'Allows the plugin to register an exclusive storage adapter that the host elects per asset role (original / variant / avatar / font). The adapter issues signed upload targets; the host streams bytes directly. Required for S3, R2, GCS, Azure, and similar backends.',
    risk: 'dangerous',
    surfaces: ['server', 'cms'],
  },
  {
    permission: 'media.url.transform',
    label: 'Rewrite media URLs at render time',
    description: 'Allows the plugin to register a pure URL transformer applied to every media path (originals + responsive variants) in the publisher, editor preview, and admin media library. Typical use: passive CDN URL prefixing.',
    risk: 'medium',
    surfaces: ['server', 'cms'],
  },
  {
    permission: 'media.variant.delegate',
    label: 'Delegate responsive variant generation to an external service',
    description: "Allows the plugin to replace the host's local image-variant ladder with a URL template (image-transform CDNs — Cloudflare Images, Imgix, Bunny Optimizer). Only one such plugin can win per host.",
    risk: 'high',
    surfaces: ['server', 'cms'],
  },
  {
    permission: 'unstable.internals',
    label: 'Use unstable internal APIs',
    description: 'Reserved for trusted first-party plugins that need unstable host internals.',
    risk: 'dangerous',
    surfaces: ['admin', 'editor', 'server', 'cms'],
  },
]

const capabilityByPermission = new Map(
  PLUGIN_CAPABILITIES.map((capability) => [capability.permission, capability]),
)

/** @experimental May change in any minor release. */
export function isPluginPermission(value: unknown): value is PluginPermission {
  return typeof value === 'string' && capabilityByPermission.has(value as PluginPermission)
}

/** @experimental May change in any minor release. */
export function permissionLabel(permission: PluginPermission): string {
  return capabilityByPermission.get(permission)?.label ?? permission
}

/** @experimental May change in any minor release. */
export function permissionDescription(permission: PluginPermission): string {
  return capabilityByPermission.get(permission)?.description ?? ''
}

/** @experimental May change in any minor release. */
export function permissionsForSurface(surface: PluginCapabilitySurface): PluginPermission[] {
  return PLUGIN_CAPABILITIES
    .filter((capability) => capability.surfaces.includes(surface))
    .map((capability) => capability.permission)
}
