/**
 * The string grammars of the manifest schema (`./schema.ts`), kept apart from
 * it so that file holds only shapes and their field documentation. A leaf
 * with no imports: the host reads a pattern from here (to word a validation
 * error, or to validate the same name on another boundary) without loading
 * the schemas.
 */

/** A package-relative file path: no leading slash, no `..` segment. */
export const SAFE_ASSET_PATH_PATTERN = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[a-zA-Z0-9._/-]+$/

/**
 * Resource ids and admin page ids. These become URL path segments, so they
 * are restricted to lowercase kebab-case: `subscribers`, `seo-entries`.
 */
export const MANIFEST_SLUG_PATTERN = /^[a-z][a-z0-9-]*$/

/**
 * Resource field ids. JSON object keys only, never URL segments, so
 * camelCase, snake_case and kebab-case are all allowed: `email`,
 * `subscribedAt`, `page_id`, `first-name`.
 */
export const RESOURCE_FIELD_ID_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_-]*$/

/** A setting id: the key its value is stored under. */
export const SETTING_ID_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_-]*$/

/** The `name` half of a plugin app scope (`plugin:<pluginId>:<name>`): lowercase kebab-case. */
export const PLUGIN_APP_SCOPE_NAME_PATTERN = '^[a-z][a-z0-9-]{0,39}$'

// ---------------------------------------------------------------------------
// Frontend
// ---------------------------------------------------------------------------

// A third-party origin a plugin's published-page code may load scripts or
// frames from (`frontend.origins`). Same host grammar as
// `networkAllowedHosts`, but stricter where a browser policy is at stake: the
// name must have a registrable-looking shape (at least two labels, three with
// a leading `*.`), so neither `*.com` nor a bare `localhost` can be allowed,
// and the last label must be alphabetic, which rules out IPv4 literals. There
// is no scheme, port, path or keyword to write: the host always emits
// `https://<host>`.
export const FRONTEND_ORIGIN_HOST_PATTERN =
  /^(?:\*\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.))(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z]{2,}$/

// An absolute script address on a declared `frontend.origins.scripts` host.
// https only, a plain hostname (no credentials, port or IP literal), and a
// path made of URL-safe characters; a query string is allowed, a fragment is
// not.
export const EXTERNAL_SCRIPT_URL_PATTERN =
  /^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?:\/[a-zA-Z0-9._~!$&'()*+,;=:@%/-]*)?(?:\?[a-zA-Z0-9._~!$&'()*+,;=:@%/?-]*)?$/

// Inline `<script>` / `<style>` text may hold anything but U+0000. The HTML
// parser replaces a NUL with U+FFFD, so the text a browser runs (and hashes
// for the page policy) would differ from the text declared here.
// eslint-disable-next-line no-control-regex
export const INLINE_CONTENT_PATTERN = /^[^\u0000]+$/

// HTML attribute name: letters / digits / dashes / colon / underscore.
// Restricts what plugins can spell so a malformed declaration can't smuggle
// in arbitrary HTML by setting an attribute named `>`. Values are
// HTML-escaped at render time.
export const FRONTEND_ATTR_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_:-]*$/

// ---------------------------------------------------------------------------
// Mail
// ---------------------------------------------------------------------------

/** A template's name within its plugin. */
export const MAIL_TEMPLATE_KEY_PATTERN = '^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$'
/** A variable name: what goes between the braces. `site.*` is the host's. */
export const MAIL_VARIABLE_NAME_PATTERN = '^[a-z][a-zA-Z0-9]*(?:\\.[a-zA-Z0-9]+)*$'
export const SINGLE_LINE_PATTERN = '^[^\\r\\n]*$'

// ---------------------------------------------------------------------------
// Admin pages
// ---------------------------------------------------------------------------

// An app page's `assetPath` must look like an uploads path with no `.`/`..`
// segments. `parsePluginManifest` further pins it to the declaring plugin's
// own asset subtree.
export const ADMIN_APP_ASSET_PATH_PATTERN =
  /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))\/uploads\/plugins\/[a-zA-Z0-9._/-]+$/

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

export const PLUGIN_ID_PATTERN = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/
export const SEMVERISH_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9a-zA-Z.-]+)?$/
// `minHostVersion` names a released Instatic version: plain
// `major.minor.patch`, no pre-release suffix and no range.
export const HOST_VERSION_PATTERN = /^\d+\.\d+\.\d+$/
// `assetBasePath` is server-controlled. The only legitimate shape is
// `/uploads/plugins/{pluginId}/{version}` (optionally trailing `/`),
// produced by `writePluginPackageFiles` on zip install. Any other shape
// (`..` traversal, empty segments, non-uploads paths) is rejected at the
// schema boundary so it can't reach the filesystem sinks
// (`loadServerPluginModule`, `removePluginAssets`).
export const ASSET_BASE_PATH_PATTERN =
  /^\/uploads\/plugins\/[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+\/\d+\.\d+\.\d+(?:[-+][0-9a-zA-Z.-]+)?\/?$/
// Outbound network allowlist: lowercase hostname, optional leading `*.`
// wildcard. No paths, ports, query strings: just the host.
export const NETWORK_HOST_PATTERN = /^(?:\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/

// Marketplace metadata (author, license, URLs, keywords, icon) is validated
// at the manifest boundary so a malicious zip can't inject arbitrary HTML or
// filesystem-traversing icon paths.
export const URL_PATTERN = /^https?:\/\/[^\s<>"'`]+$/
export const EMAIL_PATTERN = /^[^\s<>"'`@]+@[^\s<>"'`@]+\.[^\s<>"'`@]+$/
export const SPDX_PATTERN = /^[A-Za-z0-9.+-]{1,40}$/
export const KEYWORD_PATTERN = /^[A-Za-z0-9_-]{1,30}$/
export const ICON_PATH_PATTERN = /^[a-zA-Z0-9._-]+\.(png|svg|webp|jpg|jpeg)$/
