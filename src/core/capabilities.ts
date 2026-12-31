/**
 * Capability surface — THE single source of truth enumerating every
 * permission a CMS user can hold. Both the client and the server consume
 * this list: `server/auth/capabilities.ts` imports it (no parallel list),
 * and `src/admin/shared/CapabilityPicker/` attaches the picker
 * metadata (label / description / group). The `CoreCapability` type below
 * is derived from this array via `typeof … [number]`, so adding a string
 * here flows everywhere automatically. The `capability-picker-coverage.test.ts`
 * gate enforces that every entry also has picker metadata.
 *
 * Site-editing capabilities are split three ways:
 *
 *   site.structure.edit  — add/remove/move/duplicate/rename nodes; manage
 *                          pages, visual components, classes registry.
 *   site.content.edit    — modify content-typed props on existing nodes
 *                          (text, richtext, image src/alt, link href, etc.).
 *                          The "client / copy editor" surface.
 *   site.style.edit      — modify CSS classes, style overrides, breakpoints,
 *                          framework tokens.
 *
 * The media / runtime+storage / plugins / data / AI families are each split
 * into granular leaves — see docs/reference/capabilities.md for the full
 * per-capability reference.
 */
export const CORE_CAPABILITIES = [
  'dashboard.read',
  'site.read',
  'site.structure.edit',
  'site.content.edit',
  'site.style.edit',
  // Branches. `create` forks a branch and covers the branches the user
  // forked: rename, delete, update from main, share and revoke a preview
  // link. `manage` covers every branch, plus merging into main and declining
  // a merge request; it does not fork on its own. Listing and switching
  // branches only need `site.read`.
  'site.branches.create',
  'site.branches.manage',
  'pages.edit',
  'pages.publish',
  'content.create',
  'content.edit.own',
  'content.edit.any',
  'content.publish.own',
  'content.publish.any',
  'content.manage',
  // Media — granular split (read/write/replace/delete).
  'media.read',
  'media.write',
  'media.replace',
  'media.delete',
  // Runtime + storage — split out of the old `runtime.manage`.
  'runtime.dependencies',
  'storage.elect',
  'storage.migrate',
  // Plugins — granular split (read/configure/install/lifecycle).
  'plugins.read',
  'plugins.configure',
  'plugins.install',
  'plugins.lifecycle',
  'users.manage',
  'roles.manage',
  'audit.read',
  // Outgoing mail: the SMTP account every account email is sent through.
  'mail.manage',
  // Static hosting credentials, exports and remote file changes.
  'deploy.manage',
  // Site members (people who sign in on the published site, not admin
  // users): `read` lists and views them, `manage` changes them and the
  // member settings.
  'members.read',
  'members.manage',
  // Data workspace — split from `content.manage`, and further split
  // system-vs-custom so a persona (e.g. "client") can see/manage custom tables
  // without ever seeing the internal system tables (posts/pages/components/
  // layouts). System-table identity + built-in fields are immutable for
  // everyone; `data.system.tables.manage` only governs custom fields +
  // primary-field selection on a system table.
  'data.custom.tables.read',
  'data.custom.tables.manage',
  'data.system.tables.read',
  'data.system.tables.manage',
  'data.rows.move',
  'data.export',
  'data.import',
  // AI runtime — `ai.chat` for conversations + read tools; `ai.tools.write`
  // for canvas write tools. See `docs/plans/2026-05-26-ai-runtime-rewrite.md`.
  'ai.chat',
  'ai.tools.write',
  'ai.providers.manage',
  'ai.audit.read',
] as const

export type CoreCapability = typeof CORE_CAPABILITIES[number]

/**
 * Capabilities that are structural powers of the installation Owner rather
 * than delegable role grants. Keeping this policy beside CORE_CAPABILITIES
 * gives the server and role editor one shared source of truth.
 */
export const OWNER_ONLY_CAPABILITIES = ['roles.manage'] as const satisfies readonly CoreCapability[]

export const OWNER_ONLY_CAPABILITY_SET: ReadonlySet<CoreCapability> = new Set<CoreCapability>(OWNER_ONLY_CAPABILITIES)
export function isDelegableCapability(capability: CoreCapability): boolean {
  return !OWNER_ONLY_CAPABILITY_SET.has(capability)
}
export const DELEGABLE_CAPABILITIES = CORE_CAPABILITIES.filter(isDelegableCapability)
