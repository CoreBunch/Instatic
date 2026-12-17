/**
 * Typed permission constants — gives plugin authors autocomplete instead of
 * having to remember the exact string literal.
 *
 *   import { permissions } from '@instatic-cms/plugin-sdk'
 *   permissions: [permissions.modulesRegister, permissions.cmsHooks]
 *
 * Keys are camelCased; values are the canonical permission identifiers used
 * throughout the host runtime. Adding a new permission here means it's
 * autocomplete-discoverable in IDEs.
 */
import type { PluginPermission } from '../types'

export const permissions = {
  adminNavigation: 'admin.navigation',
  cmsStorage: 'cms.storage',
  cmsRoutes: 'cms.routes',
  // Anonymous-callable routes (webhooks, public read APIs, frontend
  // tracker ingest). Required ON TOP of `cmsRoutes` to register a route
  // via `api.cms.routes.public.*`. Surfaced separately so the install
  // dialog can flag the plugin as exposing public endpoints.
  cmsRoutesPublic: 'cms.routes.public',
  cmsHooks: 'cms.hooks',
  membersRead: 'members.read',
  membersWrite: 'members.write',
  membersTags: 'members.tags',
  visitorsIp: 'visitors.ip',
  mailSend: 'mail.send',
  mailSendExternal: 'mail.send.external',
  // Unsandboxed admin-window code — required for `entrypoints.editor` and
  // app-kind admin pages. See `capabilities.ts` for the trust implications.
  editorCode: 'editor.code',
  /** @experimental May change in any minor release. */
  editorToolbar: 'editor.toolbar',
  editorCommands: 'editor.commands',
  /** @experimental May change in any minor release. */
  editorStoreRead: 'editor.store.read',
  /** @experimental May change in any minor release. */
  editorStoreWrite: 'editor.store.write',
  editorFragments: 'editor.fragments',
  editorCanvas: 'editor.canvas',
  /** @experimental May change in any minor release. */
  editorPanels: 'editor.panels',
  dashboardWidgetsRegister: 'dashboard.widgets.register',
  modulesRegister: 'modules.register',
  loopsRegister: 'loops.register',
  /** @experimental May change in any minor release. */
  visualComponentsRegister: 'visualComponents.register',
  frontendAssets: 'frontend.assets',
  networkOutbound: 'network.outbound',
  cmsSchedule: 'cms.schedule',
  cmsContentRead: 'cms.content.read',
  cmsContentWrite: 'cms.content.write',
  cmsContentPublish: 'cms.content.publish',
  cmsContentDelete: 'cms.content.delete',
  /** @experimental May change in any minor release. */
  cmsContentTablesManage: 'cms.content.tables.manage',
  /** @experimental May change in any minor release. */
  mediaImport: 'media.import',
  /** @experimental May change in any minor release. */
  mediaStorageAdapter: 'media.storage.adapter',
  /** @experimental May change in any minor release. */
  mediaUrlTransform: 'media.url.transform',
  /** @experimental May change in any minor release. */
  mediaVariantDelegate: 'media.variant.delegate',
  /** @experimental May change in any minor release. */
  unstableInternals: 'unstable.internals',
} as const satisfies Record<string, PluginPermission>

export type PermissionAlias = keyof typeof permissions
