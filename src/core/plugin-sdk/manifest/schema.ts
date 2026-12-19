/**
 * The plugin manifest: the one definition of what `plugin.json` contains.
 *
 * `PluginManifestFileSchema` is the file as an author writes it (through
 * `definePlugin`) and as `instatic-plugin build` emits it.
 * `PluginManifestSchema` is the same manifest as the host holds it once the
 * plugin is installed: the file plus the fields the host stamps on it. Every
 * manifest type is derived from these schemas with `Static<>`; there is no
 * hand-written twin to keep in step. To add a manifest field, add one
 * property here.
 *
 * Field documentation is written as doc comments on the schema properties.
 * TypeScript carries them onto the derived types, so they are what an author
 * sees when hovering a field.
 *
 * Every schema the manifest is composed of lives in THIS file, on purpose.
 * When `tsc` emits declarations for the published SDK package it writes a
 * nested schema's type inline, and it keeps the doc comments of an inlined
 * property only when that property was declared in the same source file.
 * Split a sub-schema into its own file and its field docs disappear from
 * hovers on `PluginManifest` / `definePlugin({...})` for everyone who installs
 * the package (they would still show inside this repo, which reads source).
 * `sdkPackage.test.ts` checks the emitted declarations for this.
 *
 * This module is part of the SDK and imports nothing from the host. The rules
 * a schema cannot express (a field needing a permission, unique ids, paths
 * pinned to the plugin's own folder) are the host's, in
 * `parsePluginManifest` (`src/core/plugins/manifest.ts`).
 */
import { Type, type Static } from '@core/utils/typeboxHelpers'
import { PLUGIN_PERMISSION_VALUES, type PluginPermission } from '../types/permissions'
import {
  ADMIN_APP_ASSET_PATH_PATTERN,
  ASSET_BASE_PATH_PATTERN,
  EMAIL_PATTERN,
  EXTERNAL_SCRIPT_URL_PATTERN,
  FRONTEND_ATTR_NAME_PATTERN,
  FRONTEND_ORIGIN_HOST_PATTERN,
  HOST_VERSION_PATTERN,
  ICON_PATH_PATTERN,
  INLINE_CONTENT_PATTERN,
  KEYWORD_PATTERN,
  MAIL_TEMPLATE_KEY_PATTERN,
  MAIL_VARIABLE_NAME_PATTERN,
  MANIFEST_SLUG_PATTERN,
  NETWORK_HOST_PATTERN,
  PLUGIN_APP_SCOPE_NAME_PATTERN,
  PLUGIN_ID_PATTERN,
  RESOURCE_FIELD_ID_PATTERN,
  SAFE_ASSET_PATH_PATTERN,
  SEMVERISH_PATTERN,
  SETTING_ID_PATTERN,
  SINGLE_LINE_PATTERN,
  SPDX_PATTERN,
  URL_PATTERN,
} from './patterns'

// ---------------------------------------------------------------------------
// Settings
//
// The manifest's `settings[]`: declarative configuration the host renders as
// a form using its own design-system primitives.
//
//   settings: [
//     { id: 'apiKey',           type: 'text',     label: 'API key',     secret: true },
//     { id: 'trackOutbound',    type: 'toggle',   label: 'Track clicks', default: true },
//     { id: 'theme',            type: 'select',   label: 'Theme',
//       options: [
//         { label: 'Light', value: 'light' },
//         { label: 'Dark',  value: 'dark'  },
//       ],
//       default: 'light',
//     },
//   ]
//
// Plugins read settings at runtime via `api.cms.settings.get(key)` (server)
// and via the admin-app context hook. Frontend bundles read non-secret
// values by fetching them through the plugin's own public route: the host
// never exposes plugin settings to the published page directly. The host
// stores non-secret settings per-plugin in the
// `installed_plugins.settings_json` column; settings declared
// `secret: true` are encrypted at rest in the dedicated `plugin_secrets`
// table (`server/repositories/pluginSecrets.ts`).
//
// Why a separate concept from canvas-module schema: settings are
// site-owner-managed, persist across plugin updates, and may carry secrets
// that must never reach the published page or the canvas. Module schema
// defines per-instance content typed into a node by the editor.
//
// The helpers that read and validate setting values live in
// `../builders/settings.ts`.
// ---------------------------------------------------------------------------

// Properties every setting variant carries.
const settingBaseProps = {
  /** Stable identifier: `[a-zA-Z_][a-zA-Z0-9_-]*`. */
  id: Type.String({ pattern: SETTING_ID_PATTERN.source }),
  /** Human label for the form field. */
  label: Type.String({ minLength: 1, maxLength: 80 }),
  /** Optional help text displayed under the field. */
  description: Type.Optional(Type.String({ maxLength: 500 })),
  /** Whether the field must be filled before save. */
  required: Type.Optional(Type.Boolean()),
  /**
   * When true, the value is treated as a secret:
   *   - Encrypted at rest (AES-256-GCM, master key) in the host's
   *     `plugin_secrets` table: it never enters `settings_json`
   *   - Presented as `'***'` (set) or `''` (unset) on EVERY payload the
   *     host sends to the browser: the plugins list, the settings GET/PUT
   *     responses, admin-page route snapshots, and editor-panel snapshots
   *   - Rendered as a password input in the form
   * Only server-side plugin code (`api.cms.settings.get` / `getAll` inside
   * the QuickJS worker) reads the real value. Editor-side and admin-app
   * plugin code always sees the mask.
   *
   * Only string-typed settings (text / textarea / password / url / color /
   * select) may be secret: encrypting a toggle or number is rejected at
   * definePlugin time and at the host's manifest parse.
   */
  secret: Type.Optional(Type.Boolean()),
}

const SettingOptionSchema = Type.Object({
  label: Type.String({ minLength: 1, maxLength: 80 }),
  value: Type.String({ minLength: 1, maxLength: 80 }),
})

/** One declared setting: a union over the eight supported field types, told apart by `type`. */
const PluginSettingDefinitionSchema = Type.Union([
  Type.Object({
    ...settingBaseProps,
    type: Type.Literal('text'),
    placeholder: Type.Optional(Type.String({ maxLength: 120 })),
    default: Type.Optional(Type.String()),
  }),
  Type.Object({
    ...settingBaseProps,
    type: Type.Literal('textarea'),
    placeholder: Type.Optional(Type.String({ maxLength: 120 })),
    rows: Type.Optional(Type.Number({ minimum: 1 })),
    default: Type.Optional(Type.String()),
  }),
  Type.Object({
    ...settingBaseProps,
    type: Type.Literal('number'),
    min: Type.Optional(Type.Number()),
    max: Type.Optional(Type.Number()),
    step: Type.Optional(Type.Number()),
    unit: Type.Optional(Type.String({ maxLength: 16 })),
    default: Type.Optional(Type.Number()),
  }),
  Type.Object({
    ...settingBaseProps,
    type: Type.Literal('toggle'),
    default: Type.Optional(Type.Boolean()),
  }),
  Type.Object({
    ...settingBaseProps,
    type: Type.Literal('select'),
    /** The choices. A select setting must declare at least one. */
    options: Type.Array(SettingOptionSchema, { minItems: 1 }),
    default: Type.Optional(Type.String()),
  }),
  Type.Object({
    ...settingBaseProps,
    type: Type.Literal('color'),
    format: Type.Optional(Type.Union([Type.Literal('hex'), Type.Literal('rgba')])),
    default: Type.Optional(Type.String()),
  }),
  Type.Object({
    ...settingBaseProps,
    type: Type.Literal('url'),
    default: Type.Optional(Type.String()),
  }),
  Type.Object({
    ...settingBaseProps,
    type: Type.Literal('password'),
    placeholder: Type.Optional(Type.String({ maxLength: 120 })),
    default: Type.Optional(Type.String()),
  }),
])
export type PluginSettingDefinition = Static<typeof PluginSettingDefinitionSchema>

// ---------------------------------------------------------------------------
// Resources
//
// The manifest's `resources[]`: the record shapes a plugin stores through
// `api.cms.storage`.
// ---------------------------------------------------------------------------

const PluginResourceFieldTypeSchema = Type.Union([
  Type.Literal('text'),
  Type.Literal('longtext'),
  Type.Literal('number'),
  Type.Literal('date'),
  Type.Literal('boolean'),
])
export type PluginResourceFieldType = Static<typeof PluginResourceFieldTypeSchema>

const PluginResourceFieldSchema = Type.Object({
  id: Type.String({ pattern: RESOURCE_FIELD_ID_PATTERN.source }),
  label: Type.String({ minLength: 1, maxLength: 80 }),
  type: PluginResourceFieldTypeSchema,
  required: Type.Optional(Type.Boolean()),
})
export type PluginResourceField = Static<typeof PluginResourceFieldSchema>

const PluginResourceSchema = Type.Object({
  id: Type.String({ pattern: MANIFEST_SLUG_PATTERN.source }),
  title: Type.String({ minLength: 1, maxLength: 80 }),
  singularLabel: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
  pluralLabel: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
  fields: Type.Array(PluginResourceFieldSchema, { minItems: 1, maxItems: 50 }),
  /**
   * Id of a `text` field whose value is unique among this resource's records.
   * The host keeps it in an indexed column, which is what makes
   * `createIfAbsent` and `getByKey` on the collection atomic. See
   * docs/features/plugin-system.md.
   */
  uniqueField: Type.Optional(Type.String({ pattern: RESOURCE_FIELD_ID_PATTERN.source })),
})
export type PluginResource = Static<typeof PluginResourceSchema>

// ---------------------------------------------------------------------------
// Content access
//
// The manifest's `contentAccess[]`: the per-table allowlist for the
// `api.cms.content.*` surface.
// ---------------------------------------------------------------------------

/** @experimental May change in any minor release. */
export const ContentAccessModeSchema = Type.Union([
  Type.Literal('read'),
  Type.Literal('write'),
  Type.Literal('publish'),
  Type.Literal('delete'),
])
export type ContentAccessMode = Static<typeof ContentAccessModeSchema>

/**
 * The permission each `contentAccess` mode consumes. `parsePluginManifest`
 * requires the permission for every declared mode and `instatic-plugin lint`
 * warns about a permission no entry's mode consumes. Both read this one
 * table, so the two checks cannot drift apart.
 *
 * @experimental May change in any minor release.
 */
export const CONTENT_ACCESS_MODE_PERMISSIONS: Readonly<Record<ContentAccessMode, PluginPermission>> = {
  read: 'cms.content.read',
  write: 'cms.content.write',
  publish: 'cms.content.publish',
  delete: 'cms.content.delete',
}

/**
 * `contentAccess[].table` marker granting access to every table THIS plugin
 * created at runtime via `cms.content.tables.create` (matched against the
 * table's `createdByPluginId`, never by slug). Importer/migration plugins
 * whose table names are chosen by the operator at runtime declare this
 * instead of a slug they cannot know at packaging time.
 *
 * Orthogonal to the mode table above: that decides WHICH PERMISSION a mode
 * needs, this decides WHICH TABLES an entry addresses.
 *
 * @experimental May change in any minor release.
 */
export const OWN_CREATED_TABLES_MARKER = '@own-created'

/** @experimental May change in any minor release. */
export const ContentAccessEntrySchema = Type.Object({
  /**
   * A table slug, or `OWN_CREATED_TABLES_MARKER` for the tables the plugin
   * creates itself. The slug pattern's leading-letter rule reserves the `@`
   * namespace for markers, so no real table can collide with one.
   */
  table: Type.Union([
    Type.Literal(OWN_CREATED_TABLES_MARKER),
    Type.String({ pattern: MANIFEST_SLUG_PATTERN.source, maxLength: 80 }),
  ]),
  /** What the plugin may do to the table. Each mode needs its permission (`CONTENT_ACCESS_MODE_PERMISSIONS`). */
  modes: Type.Array(ContentAccessModeSchema, { minItems: 1 }),
}, { additionalProperties: false })
export type ContentAccessEntry = Static<typeof ContentAccessEntrySchema>

// ---------------------------------------------------------------------------
// Frontend
//
// The manifest's `frontend` block: the tags a plugin has the host inject into
// published pages (`assets`) and the third-party origins those pages may load
// scripts and frames from (`origins`).
//
// Every tag a plugin wants injected into a published page is declared up front
// in `frontend.assets[]`. The host reads this array at publish time, dedupes
// shared runtimes across plugins, and splices the resulting tags into the
// document at four well-known anchors. No worker round-trip, no imperative
// `register(...)` call at activate time: the manifest is the single source of
// truth, statically inspectable from the install consent screen.
//
// `frontend.assets` requires the `frontend.assets` permission. CSP is relaxed
// automatically based on what the plan actually contains: an external script
// adds `script-src 'self'`, an executed inline script adds its own hash.
// `'unsafe-inline'` is never granted to scripts, so inline code runs only when
// it is declared here as a `script-inline` asset; inline event handlers
// (`onclick="…"`) and inline scripts added to the page any other way are
// blocked by the browser.
//
// The placement anchors:
//   - 'head'        → at the top of <head>, directly below the charset and
//                     the page's Content-Security-Policy (rare; for things
//                     that must come before the page's own head content).
//                     Nothing a plugin declares is placed above the policy.
//   - 'head-end'    → just before </head>. Default for <meta>, <link>,
//                     stylesheets, JSON-LD, preconnects.
//   - 'body-start'  → just after <body …>, before page content. Default for
//                     shared host runtimes that need to install
//                     `window.__instatic.*` BEFORE plugin scripts that depend on it.
//   - 'body-end'    → just before </body>. Default for deferred plugin
//                     bundles (analytics trackers, widget bootstraps).
//
// The cross-field rules (permission, declared origins, public-suffix checks)
// are the host's: `src/core/plugins/manifestFrontend.ts`.
// ---------------------------------------------------------------------------

const FrontendOriginHostsSchema = Type.Array(
  Type.String({ pattern: FRONTEND_ORIGIN_HOST_PATTERN.source, maxLength: 253 }),
  { maxItems: 20 },
)

const FrontendAssetPlacementSchema = Type.Union([
  Type.Literal('head'),
  Type.Literal('head-end'),
  Type.Literal('body-start'),
  Type.Literal('body-end'),
])
export type FrontendAssetPlacement = Static<typeof FrontendAssetPlacementSchema>

const FrontendAssetAttrsSchema = Type.Record(
  Type.String({ pattern: FRONTEND_ATTR_NAME_PATTERN.source, maxLength: 64 }),
  Type.String({ maxLength: 4096 }),
)

/**
 * One declarative tag the host injects into the published page. Told apart
 * by `kind`; each variant carries only the fields it needs so authors can't,
 * for example, declare both `src` and `content` on the same script.
 */
const FrontendAssetSchema = Type.Union([
  // External JS file. Emits one `<script>` tag at the given placement.
  Type.Object({
    kind: Type.Literal('script'),
    /**
     * Either a file shipped in the plugin zip (resolved against the plugin's
     * asset base path) or an absolute `https://` address on a host declared
     * in `frontend.origins.scripts`.
     */
    src: Type.Union([
      Type.String({ pattern: SAFE_ASSET_PATH_PATTERN.source }),
      Type.String({ pattern: EXTERNAL_SCRIPT_URL_PATTERN.source, maxLength: 2048 }),
    ]),
    placement: Type.Optional(FrontendAssetPlacementSchema),
    /** Maps to the matching HTML attribute (or `type="module"` for ESM). */
    strategy: Type.Optional(Type.Union([
      Type.Literal('defer'),
      Type.Literal('async'),
      Type.Literal('module'),
      Type.Literal('sync'),
    ])),
    /** Extra attributes (e.g. `type`, `crossorigin`, `integrity`, `data-*`). */
    attrs: Type.Optional(FrontendAssetAttrsSchema),
  }, { additionalProperties: false }),
  // Inline `<script>` block.
  Type.Object({
    kind: Type.Literal('script-inline'),
    /**
     * The script text. The host wraps it in a `<script>` tag at the given
     * placement and allows exactly this script in the page CSP by its hash
     * (line endings are normalised to LF first). A data block, such as
     * `attrs: { type: 'application/ld+json' }`, is not executed and changes
     * nothing in the policy.
     */
    content: Type.String({ minLength: 1, maxLength: 64 * 1024, pattern: INLINE_CONTENT_PATTERN.source }),
    placement: Type.Optional(FrontendAssetPlacementSchema),
    attrs: Type.Optional(FrontendAssetAttrsSchema),
  }, { additionalProperties: false }),
  // External CSS file shipped in the plugin zip. Emits one
  // `<link rel="stylesheet" href="…">` tag.
  Type.Object({
    kind: Type.Literal('style'),
    href: Type.String({ pattern: SAFE_ASSET_PATH_PATTERN.source }),
    placement: Type.Optional(FrontendAssetPlacementSchema),
    attrs: Type.Optional(FrontendAssetAttrsSchema),
  }, { additionalProperties: false }),
  // Inline `<style>` block. Triggers `style-src 'unsafe-inline'` in the page CSP.
  Type.Object({
    kind: Type.Literal('style-inline'),
    content: Type.String({ minLength: 1, maxLength: 64 * 1024, pattern: INLINE_CONTENT_PATTERN.source }),
    placement: Type.Optional(FrontendAssetPlacementSchema),
    attrs: Type.Optional(FrontendAssetAttrsSchema),
  }, { additionalProperties: false }),
  // Bare `<link>` tag: preconnect, dns-prefetch, preload, alternate, etc.
  // Use `kind: 'style'` for stylesheet links: the host derives the right
  // tag shape for you.
  Type.Object({
    kind: Type.Literal('link'),
    /** The tag's attributes. No body, no inline content. */
    attrs: FrontendAssetAttrsSchema,
    placement: Type.Optional(FrontendAssetPlacementSchema),
  }, { additionalProperties: false }),
  // Bare `<meta>` tag.
  Type.Object({
    kind: Type.Literal('meta'),
    /** The tag's attributes. */
    attrs: FrontendAssetAttrsSchema,
    placement: Type.Optional(FrontendAssetPlacementSchema),
  }, { additionalProperties: false }),
])
export type FrontendAsset = Static<typeof FrontendAssetSchema>

/**
 * Third-party origins a plugin's published-page code may use. Each entry is a
 * bare hostname (`js.example.com`) or a leading-`*.` wildcard
 * (`*.example.com`); the host always emits it as `https://<host>`.
 */
const PluginFrontendOriginsSchema = Type.Object({
  /** Hosts scripts may be loaded from. Added to the page's `script-src`. */
  scripts: Type.Optional(FrontendOriginHostsSchema),
  /** Hosts frames may be embedded from. Added to the page's `frame-src`. */
  frames: Type.Optional(FrontendOriginHostsSchema),
}, { additionalProperties: false })
export type PluginFrontendOrigins = Static<typeof PluginFrontendOriginsSchema>

/**
 * Manifest-level `frontend` block: the `assets` array and the third-party
 * `origins` published pages may load from. Requires the `frontend.assets`
 * permission.
 */
const PluginFrontendDeclarationsSchema = Type.Object({
  /**
   * Every tag the host should inject into the published page on behalf of
   * this plugin. Order within the array is preserved per placement; tags
   * with the same placement are emitted in declaration order.
   */
  assets: Type.Array(FrontendAssetSchema, { maxItems: 50 }),
  /**
   * Third-party script and frame origins, granted with `frontend.assets` and
   * listed on the install / upgrade review.
   */
  origins: Type.Optional(PluginFrontendOriginsSchema),
})
export type PluginFrontendDeclarations = Static<typeof PluginFrontendDeclarationsSchema>

// ---------------------------------------------------------------------------
// Mail
//
// The manifest's `mail` block: the email templates a plugin declares
// (`mail.templates[]`). A declared template is listed in Email → Templates,
// where the owner can reword it, and is the only thing the plugin can send:
// there is no free-form subject or body. See `docs/features/plugin-system.md`
// → "Email".
//
// The cross-field rules (permission, unique keys, declared variables) are the
// host's: `src/core/plugins/manifestMail.ts`.
// ---------------------------------------------------------------------------

const MAX_TEMPLATES = 40
const MAX_VARIABLES = 30

/** One `{name}` a template's subject and body may use. */
const PluginMailTemplateVariableSchema = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 60, pattern: MAIL_VARIABLE_NAME_PATTERN }),
    /** What the value is, for the person editing the template. */
    label: Type.String({ minLength: 1, maxLength: 80, pattern: SINGLE_LINE_PATTERN }),
    /** A realistic made-up value for the preview and the test send. */
    sample: Type.String({ maxLength: 500, pattern: SINGLE_LINE_PATTERN }),
    /**
     * `link` for an address (`https://...`): it must stand alone in the
     * template, or be the whole address of a link (`[Open]({link})`), and its
     * value must be an `http(s)` address. `text` (the default) may sit
     * anywhere in a sentence, and its value must not contain an address.
     */
    kind: Type.Optional(Type.Union([Type.Literal('text'), Type.Literal('link')])),
  },
  { additionalProperties: false },
)
export type PluginMailTemplateVariable = Static<typeof PluginMailTemplateVariableSchema>

/** An email a plugin can send, declared in the manifest's `mail.templates[]`. */
const PluginMailTemplateDeclarationSchema = Type.Object(
  {
    /** Lower-case name, unique within the plugin. Listed as `plugin.<pluginId>~<key>`. */
    key: Type.String({ minLength: 1, maxLength: 60, pattern: MAIL_TEMPLATE_KEY_PATTERN }),
    /** The template's name in Email → Templates. */
    label: Type.String({ minLength: 1, maxLength: 80, pattern: SINGLE_LINE_PATTERN }),
    /** When this email is sent, in a sentence. */
    description: Type.String({ minLength: 1, maxLength: 300, pattern: SINGLE_LINE_PATTERN }),
    variables: Type.Array(PluginMailTemplateVariableSchema, { maxItems: MAX_VARIABLES }),
    // Subject and body have the same limits an owner's edit has
    // (`MailTemplateInputSchema`).
    /** The built-in subject: one line, may use `{variables}`. */
    subject: Type.String({ minLength: 1, maxLength: 200, pattern: SINGLE_LINE_PATTERN }),
    /** The built-in body in Markdown, may use `{variables}`. */
    body: Type.String({ minLength: 1, maxLength: 20000 }),
  },
  { additionalProperties: false },
)
export type PluginMailTemplateDeclaration = Static<typeof PluginMailTemplateDeclarationSchema>

const PluginMailDeclarationsSchema = Type.Object(
  { templates: Type.Array(PluginMailTemplateDeclarationSchema, { minItems: 1, maxItems: MAX_TEMPLATES }) },
  { additionalProperties: false },
)
export type PluginMailDeclarations = Static<typeof PluginMailDeclarationsSchema>

// ---------------------------------------------------------------------------
// Admin pages
//
// The manifest's `adminPages[]`: pages a plugin adds to the CMS sidebar,
// rendered inside the admin shell.
//
// Two shapes of each schema exist. The `…FileSchema` one is what an author
// writes in `plugin.json`. The other is the page as the host holds it, with
// the fields the host fills in: the page's `route`, and an app page's
// `assetPath`.
// ---------------------------------------------------------------------------

const PluginPinSchema = Type.Object({
  label: Type.String({ minLength: 1, maxLength: 80 }),
  detail: Type.Optional(Type.String({ maxLength: 160 })),
  x: Type.Number({ minimum: 0, maximum: 100 }),
  y: Type.Number({ minimum: 0, maximum: 100 }),
})
export type PluginPin = Static<typeof PluginPinSchema>

const MarkdownPageContentSchema = Type.Object({
  kind: Type.Literal('markdown'),
  heading: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
  body: Type.String({ maxLength: 20_000 }),
})

const MapPageContentSchema = Type.Object({
  kind: Type.Literal('map'),
  heading: Type.String({ minLength: 1, maxLength: 120 }),
  body: Type.Optional(Type.String({ maxLength: 500 })),
  centerLabel: Type.Optional(Type.String({ maxLength: 80 })),
  /**
   * May be left out of `plugin.json`; `parsePluginManifest` fills in `[]`.
   * Optional here because TypeBox does not reliably apply a default inside a
   * union variant.
   */
  pins: Type.Optional(Type.Array(PluginPinSchema, { maxItems: 40 })),
})

const ResourcePageContentSchema = Type.Object({
  kind: Type.Literal('resource'),
  heading: Type.String({ minLength: 1, maxLength: 120 }),
  /** The `id` of one of the plugin's `resources[]`. */
  resource: Type.String({ pattern: MANIFEST_SLUG_PATTERN.source }),
})

const appPageContentProps = {
  kind: Type.Literal('app'),
  heading: Type.String({ minLength: 1, maxLength: 120 }),
  /** Path of the page's bundled entry inside the plugin package. */
  entry: Type.String({ pattern: SAFE_ASSET_PATH_PATTERN.source }),
}

const adminPageProps = {
  id: Type.String({ pattern: MANIFEST_SLUG_PATTERN.source }),
  title: Type.String({ minLength: 1, maxLength: 80 }),
  navLabel: Type.Optional(Type.String({ minLength: 1, maxLength: 30 })),
  icon: Type.Optional(Type.String({ minLength: 1, maxLength: 30 })),
}

/** What a page shows, as authored. Told apart by `kind`. */
const PluginPageContentFileSchema = Type.Union([
  MarkdownPageContentSchema,
  MapPageContentSchema,
  ResourcePageContentSchema,
  Type.Object(appPageContentProps),
])

/** One admin page as an author writes it in `plugin.json`. */
const PluginAdminPageFileSchema = Type.Object({
  ...adminPageProps,
  content: PluginPageContentFileSchema,
})

/** What a page shows, as the host holds it. */
const PluginPageContentSchema = Type.Union([
  MarkdownPageContentSchema,
  MapPageContentSchema,
  ResourcePageContentSchema,
  Type.Object({
    ...appPageContentProps,
    /**
     * Host-set: where the host resolves `entry` from. Defaults to the
     * plugin's `assetBasePath`. The pattern rejects dot segments and foreign
     * URL shapes; `parsePluginManifest` additionally pins the path to THIS
     * plugin's own `/uploads/plugins/{id}/{version}` subtree so a manifest
     * can't point the admin shell's dynamic import() at an arbitrary location.
     */
    assetPath: Type.Optional(Type.String({
      pattern: ADMIN_APP_ASSET_PATH_PATTERN.source,
      maxLength: 500,
    })),
  }),
])
export type PluginPageContent = Static<typeof PluginPageContentSchema>

/** One admin page as the host holds it. */
const PluginAdminPageSchema = Type.Object({
  ...adminPageProps,
  /**
   * Host-set: the admin route the page mounts at
   * (`/admin/plugins/:pluginId/:pageId`). `parsePluginManifest` always
   * derives it from the plugin id and page id, whatever the input says.
   */
  route: Type.Optional(Type.String()),
  content: PluginPageContentSchema,
})
export type PluginAdminPage = Static<typeof PluginAdminPageSchema>

// ---------------------------------------------------------------------------
// The manifest
// ---------------------------------------------------------------------------

const PluginPermissionSchema = Type.Unsafe<PluginPermission>(
  Type.Union(PLUGIN_PERMISSION_VALUES.map((value) => Type.Literal(value))),
)

const PluginAuthorMetadataSchema = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 120 }),
  email: Type.Optional(Type.String({ pattern: EMAIL_PATTERN.source, maxLength: 240 })),
  url: Type.Optional(Type.String({ pattern: URL_PATTERN.source, maxLength: 500 })),
})
export type PluginAuthorMetadata = Static<typeof PluginAuthorMetadataSchema>

/** One thing an app may be allowed to do through a plugin. See `appScopes` on the manifest. */
const PluginAppScopeSchema = Type.Object({
  /** Lowercase kebab-case, unique within the plugin: `read`, `manage-licenses`. */
  name: Type.String({ pattern: PLUGIN_APP_SCOPE_NAME_PATTERN }),
  /** What it lets the app do, as a member reads it: "See your purchases and plan". */
  description: Type.String({ minLength: 1, maxLength: 120 }),
}, { additionalProperties: false })
export type PluginAppScope = Static<typeof PluginAppScopeSchema>

/**
 * Where each of the plugin's bundles sits inside the package. Written by
 * `instatic-plugin build` from the source layout; authors do not declare it.
 */
const PluginEntrypointsSchema = Type.Object({
  server: Type.Optional(Type.String({ pattern: SAFE_ASSET_PATH_PATTERN.source })),
  editor: Type.Optional(Type.String({ pattern: SAFE_ASSET_PATH_PATTERN.source })),
  admin: Type.Optional(Type.String({ pattern: SAFE_ASSET_PATH_PATTERN.source })),
  /** Module pack: default-exports an array of `PluginModuleDefinition`. */
  modules: Type.Optional(Type.String({ pattern: SAFE_ASSET_PATH_PATTERN.source })),
})
export type PluginEntrypoints = Static<typeof PluginEntrypointsSchema>

const PluginPackManifestSchema = Type.Object({
  /**
   * Path inside the package zip (relative to plugin.json) of a JSON file
   * with the shape `{ visualComponents?: VisualComponent[]; pages?: Page[];
   * classes?: StyleRule[]; }`. The host imports these into the active site
   * on plugin activation.
   */
  path: Type.String({ pattern: SAFE_ASSET_PATH_PATTERN.source }),
})
export type PluginPackManifest = Static<typeof PluginPackManifestSchema>

/**
 * `plugin.json` as an author's build writes it. `PluginManifestSchema` below
 * adds the fields the host stamps on at install.
 *
 * @experimental May change in any minor release.
 */
export const PluginManifestFileSchema = Type.Object({
  /** Namespaced as `<vendor>.<name>`: `acme.newsletter`. */
  id: Type.String({ pattern: PLUGIN_ID_PATTERN.source }),
  name: Type.String({ minLength: 1, maxLength: 80 }),
  /** `major.minor.patch`, with an optional pre-release or build suffix. */
  version: Type.String({ pattern: SEMVERISH_PATTERN.source }),
  /**
   * SDK version the plugin was authored against. Must fall in
   * `[MIN_SUPPORTED_PLUGIN_API_VERSION, PLUGIN_API_VERSION]`. The schema
   * accepts any positive integer and `parsePluginManifest` narrows it to the
   * range the host supports, so the host rejects an incompatible plugin at
   * install time with a descriptive error.
   */
  apiVersion: Type.Integer({ minimum: 1 }),
  /**
   * The oldest Instatic release the plugin runs on, as plain
   * `major.minor.patch` (`1.3.0`): no pre-release suffix and no range. A
   * site on an older Instatic refuses to install the plugin, and does not
   * load one that is already installed, with a message that says to update
   * Instatic or install an older version of the plugin. A pre-release of
   * the named version counts as that version, so `1.0.0-rc.1` runs a plugin
   * that asks for `1.0.0`.
   *
   * Leave it out and `instatic-plugin build` writes the version of the SDK
   * the plugin was built with, as `major.minor.0`. Set it yourself only to
   * state something older that you have tested. A hand-written `plugin.json`
   * without the field runs on every Instatic release.
   */
  minHostVersion: Type.Optional(Type.String({ pattern: HOST_VERSION_PATTERN.source })),
  description: Type.Optional(Type.String({ maxLength: 500 })),
  /** Author / publisher metadata, surfaced on the Plugins admin card. */
  author: Type.Optional(PluginAuthorMetadataSchema),
  /** SPDX license identifier (e.g. `MIT`, `Apache-2.0`). */
  license: Type.Optional(Type.String({ pattern: SPDX_PATTERN.source })),
  /**
   * Raw Ed25519 public key for signed package updates, encoded as base64.
   *
   * @experimental May change in any minor release.
   */
  updatePublicKey: Type.Optional(Type.String({ pattern: '^[A-Za-z0-9+/]{43}=$' })),
  /** Marketing / docs URL. */
  homepage: Type.Optional(Type.String({ pattern: URL_PATTERN.source, maxLength: 500 })),
  /** Source repository URL. */
  repository: Type.Optional(Type.String({ pattern: URL_PATTERN.source, maxLength: 500 })),
  /** Discovery keywords. */
  keywords: Type.Optional(Type.Array(Type.String({ pattern: KEYWORD_PATTERN.source }), { maxItems: 20 })),
  /**
   * Path inside the plugin zip to a small visual icon (.png / .svg /
   * .webp / .jpg), shown on the Plugins admin card.
   */
  icon: Type.Optional(Type.String({ pattern: ICON_PATH_PATTERN.source, maxLength: 80 })),
  /** What the plugin asks to be allowed to do. The site owner grants these at install. */
  permissions: Type.Array(PluginPermissionSchema, { default: [] }),
  /**
   * Allowed outbound HTTP hosts when the `network.outbound` permission is
   * granted. Plain lowercase hostnames (`api.example.com`) match exactly; the
   * leading `*.` wildcard matches one subdomain segment (`*.shopify.com`
   * matches `shop.shopify.com` but not `shopify.com` and not
   * `a.b.shopify.com`). If empty or omitted, all outbound calls are denied
   * even when the permission is granted: fail-closed defense.
   */
  networkAllowedHosts: Type.Optional(Type.Array(
    Type.String({ pattern: NETWORK_HOST_PATTERN.source, maxLength: 253 }),
    { maxItems: 50 },
  )),
  /**
   * Per-table allowlist for the `api.cms.content.*` surface. Required when
   * ANY of the `cms.content.*` permissions are granted.
   *
   * `table` is a concrete slug, or the `@own-created` marker
   * (`OWN_CREATED_TABLES_MARKER`) covering every table the plugin itself
   * creates at runtime via `cms.content.tables.create`: the shape
   * importer/migration plugins need when the operator picks table names.
   *
   * The install/upgrade consent screen renders every entry with its modes
   * in a "Content tables" section (the `@own-created` marker as "Tables
   * this plugin creates") and, on upgrade, diffs new / already-approved /
   * no-longer-requested entries. A mode added to an already-approved table
   * is flagged as new access, so the operator approves the exact set of
   * tables the plugin can touch before granting the permission.
   *
   * Modes are checked AGAINST the granted permissions at install time: a
   * `mode: "publish"` entry requires `cms.content.publish`, etc., and the
   * host fails closed at runtime if a table or mode is not declared.
   */
  contentAccess: Type.Optional(Type.Array(ContentAccessEntrySchema, { maxItems: 50 })),
  /**
   * What an app a site member signed in to may be allowed to do through
   * this plugin. Each entry becomes the app scope `plugin:<id>:<name>`,
   * which the site owner can give an app and the member sees, in
   * `description`'s words, before allowing it. A member route accepts an app
   * token only when it names one of these (`routes.member.get(path,
   * { app: { scope } }, handler)`). Requires the `members.read` permission.
   */
  appScopes: Type.Optional(Type.Array(PluginAppScopeSchema, { maxItems: 20 })),
  /**
   * The plugin adds a section to a member's data export
   * (`api.cms.members.exportProvider`). Declared so the export can name the
   * plugin even while it is not running. Requires `members.read`.
   */
  memberDataExport: Type.Optional(Type.Boolean()),
  /** Written by `instatic-plugin build` from the source layout. */
  entrypoints: Type.Optional(PluginEntrypointsSchema),
  /**
   * Declarative frontend tag list: scripts, styles, meta and link tags the
   * host injects into every published page on behalf of this plugin, and the
   * third-party origins those pages may load from. Requires the
   * `frontend.assets` permission. See `FrontendAsset` for the per-tag shape
   * and `PluginFrontendDeclarations` for placement semantics.
   */
  frontend: Type.Optional(PluginFrontendDeclarationsSchema),
  /**
   * The email templates the plugin can send with `api.cms.mail.send`. They
   * are listed in Email → Templates, where the owner can reword them.
   * Requires `mail.send` or `mail.send.external`. See
   * `docs/features/plugin-system.md` → "Email".
   */
  mail: Type.Optional(PluginMailDeclarationsSchema),
  /**
   * Record shapes the plugin stores through `api.cms.storage`. The host
   * persists records under each resource's id.
   */
  resources: Type.Array(PluginResourceSchema, { maxItems: 20, default: [] }),
  /** Pages the plugin adds to the CMS sidebar (markdown / map / resource / app). Requires `admin.navigation`. */
  adminPages: Type.Array(PluginAdminPageFileSchema, { maxItems: 20, default: [] }),
  /**
   * Optional Visual Component / template / class pack. Written by `instatic-plugin build`.
   *
   * @experimental May change in any minor release.
   */
  pack: Type.Optional(PluginPackManifestSchema),
  /**
   * Declarative settings: the host renders a form for them and persists
   * the user's values in `installed_plugins.settings_json`. The plugin reads
   * values via `api.cms.settings.*`. Each element is a
   * `PluginSettingDefinition`, a union over the eight supported field types.
   */
  settings: Type.Optional(Type.Array(PluginSettingDefinitionSchema, { maxItems: 50 })),
})
export type PluginManifestFile = Static<typeof PluginManifestFileSchema>

/**
 * The manifest as the host holds it: `plugin.json` plus the fields the host
 * stamps on at install (`grantedPermissions`, `assetBasePath`, `assetVersions`, each admin
 * page's `route`, an app page's `assetPath`). This is what
 * `parsePluginManifest` validates and returns, and what an installed
 * plugin's database row stores. Every host-stamped field is optional, so a
 * bare `plugin.json` is a valid input too.
 *
 * @experimental May change in any minor release.
 */
export const PluginManifestSchema = Type.Object({
  ...PluginManifestFileSchema.properties,
  adminPages: Type.Array(PluginAdminPageSchema, { maxItems: 20, default: [] }),
  /**
   * Host-set: the permissions the site owner granted at install. Every
   * permission check reads this, never the declared `permissions`.
   */
  grantedPermissions: Type.Optional(Type.Array(PluginPermissionSchema)),
  /**
   * Host-set: where the installed package's files are served from,
   * `/uploads/plugins/{id}/{version}`. Entrypoints, the icon and frontend
   * assets resolve against it.
   */
  assetBasePath: Type.Optional(Type.String({ pattern: ASSET_BASE_PATH_PATTERN.source })),
  /**
   * Host-set: the content version of each local `frontend.assets` file, by
   * its path in the package. Published pages stamp it on the file's URL so
   * browsers can cache the file.
   */
  assetVersions: Type.Optional(Type.Record(
    Type.String({ pattern: SAFE_ASSET_PATH_PATTERN.source }),
    Type.String({ pattern: '^[a-f0-9]{12}$' }),
  )),
})
export type PluginManifest = Static<typeof PluginManifestSchema>
