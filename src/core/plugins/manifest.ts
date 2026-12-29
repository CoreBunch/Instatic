/**
 * The host's manifest parser. The manifest's shape is the SDK's
 * (`PluginManifestSchema` in `src/core/plugin-sdk/manifest/schema.ts`); this
 * module validates an input against it and then applies the rules a schema
 * cannot express, several of which need host modules (`@core/members`,
 * `@core/mail`).
 */
import { Value } from '@core/utils/typeboxHelpers'
import { compiled } from '@core/utils/typeboxCompiler'
import type { PluginManifest, PluginPermission } from '@core/plugin-sdk'
import {
  CONTENT_ACCESS_MODE_PERMISSIONS,
  isCompatiblePluginApiVersion,
  MIN_SUPPORTED_PLUGIN_API_VERSION,
  OWN_CREATED_TABLES_MARKER,
  PLUGIN_API_VERSION,
  PluginManifestSchema,
  permissionLabel as sdkPermissionLabel,
} from '@core/plugin-sdk'
import { MANIFEST_SLUG_PATTERN, RESOURCE_FIELD_ID_PATTERN } from '@core/plugin-sdk/manifest/patterns'
import { plainLine, readsAsBuiltInAppScope } from '@core/members'
import { collectEnabledAdminPages, pluginAdminPageRoute } from './manifestAdminPages'
import { assertFrontendCoherent } from './manifestFrontend'
import { assertMailCoherent } from './manifestMail'

// Admin-page route helpers and resource-record helpers live in sibling
// modules (responsibility split); re-exported here so
// `@core/plugins/manifest` stays the public surface.
export { collectEnabledAdminPages, pluginAdminPageRoute }
export {
  externalFrontendScriptHost,
  frontendOriginAllowsHost,
  isExternalFrontendScriptSrc,
} from './manifestFrontend'
export {
  deriveRecordUniqueKey,
  findPluginResource,
  pluginRecordUniqueKey,
  validatePluginRecordData,
} from './resourceRecords'

/**
 * Convert a raw TypeBox pattern-validation error into a human-readable
 * message. TypeBox's default is "Expected string to match '<pattern>'", which
 * is correct but unhelpful. We detect the two manifest patterns and substitute
 * a friendlier explanation.
 */
function friendlyManifestError(message: string, path: string): string {
  if (message.includes(MANIFEST_SLUG_PATTERN.source)) {
    const field = path.split('/').pop() ?? 'field'
    return `"${field}" must be lowercase kebab-case (a-z, 0-9, hyphens; must start with a letter). ` +
      `Examples: "subscribers", "seo-entries". Got: ${message}`
  }
  if (message.includes(RESOURCE_FIELD_ID_PATTERN.source)) {
    const field = path.split('/').pop() ?? 'field'
    return `"${field}" must be a valid identifier (letters, digits, underscores, hyphens; must start with a letter or underscore). ` +
      `Examples: "email", "subscribedAt", "page_id". Got: ${message}`
  }
  return message
}

/**
 * Validate a manifest and return it. Accepts `plugin.json` as a build wrote
 * it and the manifest of an installed plugin (the same, plus host-stamped
 * fields). Keys the schema does not know are left out of the result, except
 * inside the few objects that reject them outright.
 *
 * The result is the validated value itself, with two things filled in: each
 * admin page's `route`, and `pins: []` on a map page that declares none.
 * Nothing is copied field by field, so a field added to the schema is
 * carried through without a change here.
 */
export function parsePluginManifest(input: unknown): PluginManifest {
  let data: PluginManifest
  try {
    data = Value.Parse(PluginManifestSchema, input)
  } catch {
    const errors = [...compiled(PluginManifestSchema).Errors(input)]
    const first = errors[0]
    const rawMessage = first?.message ?? 'manifest is malformed'
    const message = first ? friendlyManifestError(rawMessage, first.path ?? '') : rawMessage
    throw new Error(`Invalid plugin manifest: ${message}`)
  }

  // SDK compatibility — reject manifests targeting a host API version this
  // build can't honour. Done after schema validation so the error message
  // can reference the parsed value rather than `unknown`.
  if (!isCompatiblePluginApiVersion(data.apiVersion)) {
    throw new Error(
      `Plugin "${data.id}" targets apiVersion ${data.apiVersion}, but this host ` +
        `supports apiVersion ${MIN_SUPPORTED_PLUGIN_API_VERSION}–${PLUGIN_API_VERSION}. ` +
        `Update the plugin (or the host) to a compatible version.`,
    )
  }

  // The schema permits any `/uploads/plugins/{id}/{version}` shape, but the
  // path must reference *this* plugin's own id+version — anything else would
  // let one plugin manifest target another plugin's files at the filesystem
  // sinks (`loadServerPluginModule`, `removePluginAssets`).
  if (data.assetBasePath) {
    const expected = `/uploads/plugins/${data.id}/${data.version}`
    const normalized = data.assetBasePath.replace(/\/+$/, '')
    if (normalized !== expected) {
      throw new Error(
        `Invalid plugin manifest: assetBasePath must equal "${expected}"`,
      )
    }
  }

  if (data.memberDataExport && !data.permissions.includes('members.read')) {
    throw new Error(
      'Invalid plugin manifest: `memberDataExport` requires the `members.read` permission. ' +
        'Add "members.read" to `permissions`.',
    )
  }

  // App scopes hand an app the signed-in member through this plugin's member
  // routes, so they need what a member route needs, and each name once.
  if (data.appScopes && data.appScopes.length > 0) {
    if (!data.permissions.includes('members.read')) {
      throw new Error(
        `Invalid plugin manifest: \`appScopes\` requires the \`members.read\` permission. ` +
          `Add "members.read" to \`permissions\`.`,
      )
    }
    const names = data.appScopes.map((scope) => scope.name)
    const repeated = names.find((name, index) => names.indexOf(name) !== index)
    if (repeated) throw new Error(`Invalid plugin manifest: app scope "${repeated}" is declared twice`)
    // A member reads the description before allowing an app. Characters that
    // reorder or hide text have no place in it.
    const unreadable = data.appScopes.find((scope) => /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(scope.description))
    if (unreadable) {
      throw new Error(
        `Invalid plugin manifest: the description of app scope "${unreadable.name}" contains control or invisible characters`,
      )
    }
    // What is left after the cleaning the approval page applies has to say
    // something: a description of spaces would show the member nothing.
    const blank = data.appScopes.find((scope) => plainLine(scope.description) === '')
    if (blank) {
      throw new Error(`Invalid plugin manifest: the description of app scope "${blank.name}" is empty`)
    }
    // And it has to be the plugin's own: not the words core uses for the
    // built-in scopes, which would pass the plugin's access off as theirs.
    const imitating = data.appScopes.find((scope) => readsAsBuiltInAppScope(scope.description))
    if (imitating) {
      throw new Error(
        `Invalid plugin manifest: the description of app scope "${imitating.name}" repeats the text of a built-in scope`,
      )
    }
  }

  // Entrypoint ↔ permission coherence. Editor entrypoints are unsandboxed
  // plugin JavaScript dynamically imported into the admin window, so they
  // require the `editor.code` permission — without this check a
  // "zero-permission" manifest could ship admin-window code that installs
  // with no consent screen ever naming the capability. Module packs are
  // similarly gated: declaring `entrypoints.modules` without
  // `modules.register` would otherwise be silently skipped at load time.
  if (data.entrypoints?.editor && !data.permissions.includes('editor.code')) {
    throw new Error(
      `Invalid plugin manifest: \`entrypoints.editor\` runs unsandboxed JavaScript ` +
      `in the admin window and requires the \`editor.code\` permission. ` +
      `Add "editor.code" to \`permissions\`.`,
    )
  }
  if (data.entrypoints?.modules && !data.permissions.includes('modules.register')) {
    throw new Error(
      `Invalid plugin manifest: \`entrypoints.modules\` requires the ` +
      `\`modules.register\` permission. Add "modules.register" to \`permissions\`.`,
    )
  }

  const duplicateResources = new Set<string>()
  for (const resource of data.resources) {
    if (duplicateResources.has(resource.id)) {
      throw new Error(`Invalid plugin manifest: duplicate resource "${resource.id}"`)
    }
    duplicateResources.add(resource.id)

    const duplicateFields = new Set<string>()
    for (const field of resource.fields) {
      if (duplicateFields.has(field.id)) {
        throw new Error(`Invalid plugin manifest: duplicate field "${field.id}"`)
      }
      duplicateFields.add(field.id)
    }

    if (resource.uniqueField !== undefined) {
      const keyField = resource.fields.find((field) => field.id === resource.uniqueField)
      if (!keyField) {
        throw new Error(
          `Invalid plugin manifest: resource "${resource.id}" names "${resource.uniqueField}" as its uniqueField, ` +
            `but declares no field with that id.`,
        )
      }
      if (keyField.type !== 'text') {
        throw new Error(
          `Invalid plugin manifest: the uniqueField of resource "${resource.id}" must be a "text" field; ` +
            `"${keyField.id}" is "${keyField.type}".`,
        )
      }
    }
  }

  // Admin pages mount in the CMS sidebar — that surface is gated by the
  // `admin.navigation` permission. A manifest declaring pages without the
  // permission used to be silently skipped at mount time; fail loudly at
  // parse time instead so the author sees the problem before upload.
  if (data.adminPages.length > 0 && !data.permissions.includes('admin.navigation')) {
    throw new Error(
      `Invalid plugin manifest: \`adminPages\` requires the \`admin.navigation\` ` +
      `permission. Add "admin.navigation" to \`permissions\`.`,
    )
  }

  const duplicatePages = new Set<string>()
  for (const page of data.adminPages) {
    if (duplicatePages.has(page.id)) {
      throw new Error(`Invalid plugin manifest: duplicate admin page "${page.id}"`)
    }
    duplicatePages.add(page.id)
    if (page.content.kind === 'resource' && !duplicateResources.has(page.content.resource)) {
      throw new Error(`Invalid plugin manifest: resource page "${page.id}" references unknown resource "${page.content.resource}"`)
    }
    if (page.content.kind === 'app') {
      // App pages are unsandboxed plugin JavaScript in the admin window —
      // the same trust surface as `entrypoints.editor`, gated by the same
      // permission.
      if (!data.permissions.includes('editor.code')) {
        throw new Error(
          `Invalid plugin manifest: admin page "${page.id}" has kind "app", which runs ` +
          `unsandboxed JavaScript in the admin window and requires the \`editor.code\` ` +
          `permission. Add "editor.code" to \`permissions\`.`,
        )
      }
      // Pin `assetPath` to THIS plugin's own asset subtree. The schema
      // pattern already rejects dot segments; this check stops a manifest
      // from pointing the admin shell's dynamic import() at another
      // plugin's files (or any other uploads path).
      if (page.content.assetPath) {
        const expectedBase = `/uploads/plugins/${data.id}/${data.version}`
        const normalized = page.content.assetPath.replace(/\/+$/, '')
        if (normalized !== expectedBase && !normalized.startsWith(`${expectedBase}/`)) {
          throw new Error(
            `Invalid plugin manifest: admin page "${page.id}" assetPath must stay within ` +
            `"${expectedBase}"`,
          )
        }
      }
    }

    // The route is the host's to decide: derived from the plugin id and the
    // page id, whatever the input carried.
    page.route = pluginAdminPageRoute(data.id, page.id)
    // TypeBox does not reliably apply a default inside a union variant, so
    // the map page's `pins` default is applied here.
    if (page.content.kind === 'map') page.content.pins ??= []
  }

  // Frontend asset coherence — `frontend.assets[]` requires the
  // `frontend.assets` permission. Allowing the array without the permission
  // would silently inject tags onto every published page with no consent
  // screen ever showing the grant.
  if (data.frontend) assertFrontendCoherent(data.frontend, data.permissions)
  if (data.mail) assertMailCoherent(data.mail, data.permissions)

  // Content access coherence — required when any `cms.content.*` permission
  // is granted; each mode in `modes[]` requires the matching permission.
  // Fail-closed defense: a plugin that requests `cms.content.write` but
  // omits the allowlist would otherwise silently fail every write at the
  // host bridge with a cryptic per-call error.
  const contentPermissions = new Set<PluginPermission>(Object.values(CONTENT_ACCESS_MODE_PERMISSIONS))
  const contentPerms = data.permissions.filter((p) => contentPermissions.has(p))
  const contentAccess = data.contentAccess ?? []
  if (contentPerms.length > 0 && contentAccess.length === 0) {
    throw new Error(
      `Invalid plugin manifest: \`contentAccess\` is required when any \`cms.content.*\` ` +
      `permission is granted. List the tables the plugin can touch, or declare ` +
      `\`{ "table": "${OWN_CREATED_TABLES_MARKER}" }\` for tables the plugin creates at runtime.`,
    )
  }
  if (contentAccess.length > 0) {
    const seenTables = new Set<string>()
    for (const entry of contentAccess) {
      if (seenTables.has(entry.table)) {
        throw new Error(`Invalid plugin manifest: duplicate \`contentAccess\` entry for table "${entry.table}"`)
      }
      seenTables.add(entry.table)

      const seenModes = new Set<string>()
      for (const mode of entry.modes) {
        if (seenModes.has(mode)) {
          throw new Error(`Invalid plugin manifest: duplicate mode "${mode}" in \`contentAccess\` for table "${entry.table}"`)
        }
        seenModes.add(mode)

        const requiredPermission = CONTENT_ACCESS_MODE_PERMISSIONS[mode]

        if (!data.permissions.includes(requiredPermission)) {
          throw new Error(
            `Invalid plugin manifest: \`contentAccess\` for table "${entry.table}" declares mode "${mode}" ` +
            `but the matching permission "${requiredPermission}" is not in \`permissions\`.`,
          )
        }
      }
    }
  }

  // networkAllowedHosts — reject raw internal targets. The load-bearing SSRF
  // block lives in performGatedFetch (which also blocks any host that *resolves*
  // to a private/loopback/link-local address); this is defense-in-depth so an
  // allowlist never names a literal internal host and the operator sees the
  // problem at install time. Only IPv4 dotted-quads and `localhost` can pass the
  // host pattern — IPv6 literals and ports are already rejected by it.
  if (data.networkAllowedHosts) {
    for (const host of data.networkAllowedHosts) {
      const bare = host.startsWith('*.') ? host.slice(2) : host
      if (bare === 'localhost' || bare.endsWith('.localhost')) {
        throw new Error(
          `Invalid plugin manifest: \`networkAllowedHosts\` entry "${host}" — localhost is not a valid outbound host.`,
        )
      }
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(bare)) {
        throw new Error(
          `Invalid plugin manifest: \`networkAllowedHosts\` entry "${host}" is an IP literal; use a hostname instead.`,
        )
      }
    }
  }

  // Settings — duplicate id check.
  if (data.settings && data.settings.length > 0) {
    const seen = new Set<string>()
    for (const s of data.settings) {
      if (seen.has(s.id)) {
        throw new Error(`Invalid plugin manifest: duplicate setting "${s.id}"`)
      }
      seen.add(s.id)
      if (s.type === 'select' && (!s.options || s.options.length === 0)) {
        throw new Error(`Invalid plugin manifest: setting "${s.id}" of type "select" must declare options`)
      }
      // Secret values are encrypted at rest as strings; toggles and numbers
      // cannot ride that path. Mirrors validatePluginSettingsDefinitions.
      if (s.secret && (s.type === 'toggle' || s.type === 'number')) {
        throw new Error(
          `Invalid plugin manifest: setting "${s.id}" of type "${s.type}" cannot be secret — only string-typed settings may be encrypted`,
        )
      }
    }
  }

  return data
}

export function missingPluginPermissionGrants(
  manifest: Pick<PluginManifest, 'permissions'>,
  grantedPermissions: PluginPermission[],
): PluginPermission[] {
  const granted = new Set(grantedPermissions)
  return manifest.permissions.filter((permission) => !granted.has(permission))
}

export function permissionLabel(permission: PluginPermission): string {
  return sdkPermissionLabel(permission)
}

