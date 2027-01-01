/**
 * The plugin surface and the promise each part of it carries.
 *
 *   • `stable`: from Instatic 1.0, changes are additive only inside a major
 *     version. Removing, renaming or narrowing a Stable entry is a breaking
 *     change for plugin authors.
 *   • `experimental`: may change or be removed in any minor release.
 *
 * This file is the single place that says which is which. Three things are
 * held to it by `src/__tests__/plugin-sdk/pluginSurface.test.ts`:
 *
 *   1. Completeness. Permissions, `api` members, filters and manifest fields
 *      are typed against the SDK's own types (`satisfies Record<…>`), so a new
 *      one without a tier fails `tsc`. Exports of the three package entries
 *      are compared with the real modules, so a new one fails the test.
 *   2. TSDoc. A symbol or member is tagged `@experimental` exactly when its
 *      entry here says `experimental`. The tag is what an author's editor
 *      shows.
 *   3. The Stable set. It is compared with the committed
 *      `surface.stable.json`. Removing or demoting a Stable entry fails as a
 *      breaking change; adding one fails until `bun run sdk:surface` records
 *      it. The same command rewrites the tier lists in
 *      `docs/features/plugin-system.md`.
 *
 * What is listed: runtime exports only. A type has no entry of its own; it is
 * as stable as the Stable entries that use it.
 *
 * An `api` member is a path down the object handed to a plugin's `activate`,
 * ending at the first function (or plain value). What a function returns,
 * such as the collection from `api.cms.storage.collection(id)`, shares the
 * tier of that function.
 */
import type { PluginManifestFile } from './manifest'
import type { CmsServerFilters, EditorPluginApi, PluginPermission, ServerPluginApi } from './types'

export type PluginSurfaceTier = 'stable' | 'experimental'

/** Dotted paths to the members of an `api` object: `cms.routes.public.get`. */
export type PluginApiMemberPath<T> = {
  [K in keyof T & string]: T[K] extends (...args: never[]) => unknown
    ? K
    : T[K] extends readonly unknown[]
      ? K
      : T[K] extends object
        ? `${K}.${PluginApiMemberPath<T[K]>}`
        : K
}[keyof T & string]

type Tiers<K extends string> = Record<K, PluginSurfaceTier>

/**
 * The registry is not itself a promise: its sections and entry names may be
 * reorganised in any release.
 *
 * @experimental May change in any minor release.
 */
export const PLUGIN_SURFACE = {
  /** Manifest `permissions[]` values. */
  permissions: {
    'admin.navigation': 'stable',
    'cms.storage': 'stable',
    'cms.routes': 'stable',
    'cms.routes.public': 'stable',
    'cms.hooks': 'stable',
    'cms.schedule': 'stable',
    'members.read': 'stable',
    'members.write': 'stable',
    'members.tags': 'stable',
    'visitors.ip': 'stable',
    'mail.send': 'stable',
    'mail.send.external': 'stable',
    'cms.content.read': 'stable',
    'cms.content.write': 'stable',
    'cms.content.publish': 'stable',
    'cms.content.delete': 'stable',
    'cms.content.tables.manage': 'experimental',
    'editor.code': 'stable',
    'editor.commands': 'stable',
    'editor.canvas': 'stable',
    'editor.fragments': 'stable',
    'editor.toolbar': 'experimental',
    'editor.panels': 'experimental',
    'editor.store.read': 'experimental',
    'editor.store.write': 'experimental',
    'modules.register': 'stable',
    'loops.register': 'stable',
    'visualComponents.register': 'experimental',
    'dashboard.widgets.register': 'stable',
    'media.import': 'experimental',
    'media.storage.adapter': 'experimental',
    'media.url.transform': 'experimental',
    'media.variant.delegate': 'experimental',
    'frontend.assets': 'stable',
    'network.outbound': 'stable',
    'unstable.internals': 'experimental',
  } satisfies Tiers<PluginPermission>,

  /** Members of the `api` a server entrypoint receives (`ServerPluginApi`). */
  serverApi: {
    'plugin.id': 'stable',
    'plugin.version': 'stable',
    'plugin.permissions': 'stable',
    'plugin.log': 'stable',
    'plugin.assetUrl': 'stable',
    'cms.routes.get': 'stable',
    'cms.routes.post': 'stable',
    'cms.routes.patch': 'stable',
    'cms.routes.delete': 'stable',
    'cms.routes.authenticated.get': 'stable',
    'cms.routes.authenticated.post': 'stable',
    'cms.routes.authenticated.patch': 'stable',
    'cms.routes.authenticated.delete': 'stable',
    'cms.routes.public.get': 'stable',
    'cms.routes.public.post': 'stable',
    'cms.routes.public.patch': 'stable',
    'cms.routes.public.delete': 'stable',
    'cms.routes.member.get': 'stable',
    'cms.routes.member.post': 'stable',
    'cms.routes.member.patch': 'stable',
    'cms.routes.member.delete': 'stable',
    'cms.members.get': 'stable',
    'cms.members.invite': 'stable',
    'cms.members.ensure': 'stable',
    'cms.members.sendSignInLink': 'stable',
    'cms.members.emailStatus': 'stable',
    'cms.members.deletedSince': 'stable',
    'cms.members.exportProvider': 'stable',
    'cms.members.tags.grant': 'stable',
    'cms.members.tags.revoke': 'stable',
    'cms.mail.send': 'stable',
    'cms.site.publicUrl': 'stable',
    'cms.rateLimit.take': 'stable',
    'cms.loops.registerSource': 'stable',
    'cms.settings.get': 'stable',
    'cms.settings.getAll': 'stable',
    'cms.settings.replace': 'stable',
    'cms.storage.collection': 'stable',
    'cms.hooks.on': 'stable',
    'cms.hooks.filter': 'stable',
    'cms.hooks.emit': 'stable',
    'cms.schedule.register': 'stable',
    'cms.schedule.cancel': 'stable',
    'cms.schedule.daily': 'stable',
    'cms.schedule.hourly': 'stable',
    'cms.schedule.every': 'stable',
    'cms.content.tables.list': 'stable',
    'cms.content.tables.get': 'stable',
    'cms.content.tables.create': 'experimental',
    'cms.content.table': 'stable',
    'cms.content.tree': 'experimental',
    'cms.content.search': 'stable',
    'cms.content.getPublishedSnapshot': 'experimental',
    'cms.content.republishAll': 'experimental',
    'cms.media.upsert': 'experimental',
    'cms.media.registerStorageAdapter': 'experimental',
    'cms.media.registerUrlTransformer': 'experimental',
    'cms.media.registerVariantDelegate': 'experimental',
  } satisfies Tiers<PluginApiMemberPath<ServerPluginApi>>,

  /** Members of the `api` an editor entrypoint receives (`EditorPluginApi`). */
  editorApi: {
    'plugin.id': 'stable',
    'plugin.version': 'stable',
    'plugin.permissions': 'stable',
    'plugin.assetUrl': 'stable',
    'editor.commands.register': 'stable',
    'editor.palette.registerCommand': 'stable',
    'editor.palette.registerProvider': 'stable',
    'editor.canvas.registerOverlay': 'stable',
    'editor.canvas.requestLivePreview': 'stable',
    'editor.fragments.insert': 'stable',
    'editor.fragments.plan': 'stable',
    'editor.fragments.applyTheme': 'stable',
    'editor.fragments.planTheme': 'stable',
    'editor.fragments.canvasDropAt': 'experimental',
    'editor.fragments.watchPreviewStyles': 'experimental',
    'editor.toolbar.addButton': 'experimental',
    'editor.panels.register': 'experimental',
    'editor.panels.placements': 'experimental',
    'editor.panels.reveal': 'experimental',
    'editor.store.read': 'experimental',
    'editor.store.transaction': 'experimental',
    'dashboard.widgets.register': 'stable',
    'cms.storage.collection': 'experimental',
  } satisfies Tiers<PluginApiMemberPath<EditorPluginApi>>,

  /** Filter names accepted by `api.cms.hooks.filter`. */
  filters: {
    'publish.html': 'stable',
    'content.entry.cells': 'experimental',
  } satisfies Tiers<keyof CmsServerFilters>,

  /** Top-level fields of `plugin.json`. */
  manifest: {
    id: 'stable',
    name: 'stable',
    version: 'stable',
    apiVersion: 'stable',
    minHostVersion: 'stable',
    description: 'stable',
    author: 'stable',
    license: 'stable',
    updatePublicKey: 'experimental',
    homepage: 'stable',
    repository: 'stable',
    keywords: 'stable',
    icon: 'stable',
    permissions: 'stable',
    networkAllowedHosts: 'stable',
    contentAccess: 'stable',
    appScopes: 'stable',
    memberDataExport: 'stable',
    entrypoints: 'stable',
    frontend: 'stable',
    mail: 'stable',
    resources: 'stable',
    adminPages: 'stable',
    pack: 'experimental',
    settings: 'stable',
  } satisfies Tiers<keyof PluginManifestFile>,

  /** Runtime exports of `@instatic-cms/plugin-sdk`. */
  exports: {
    definePlugin: 'stable',
    defineModule: 'stable',
    definePluginAdminApp: 'stable',
    control: 'stable',
    html: 'stable',
    raw: 'stable',
    safeUrl: 'stable',
    escapeHtml: 'stable',
    permissions: 'stable',
    createNamespace: 'stable',

    definePack: 'experimental',
    defineComponent: 'experimental',
    h: 'experimental',
    vc: 'experimental',
    definePluginPanel: 'experimental',
    definePluginCanvasOverlay: 'experimental',

    // Constants, validators and TypeBox schemas the host shares with the SDK
    // source. They are exported because the package entry is the host's
    // barrel, not because plugin code is meant to build on them.
    PLUGIN_SURFACE: 'experimental',
    PLUGIN_API_VERSION: 'experimental',
    MIN_SUPPORTED_PLUGIN_API_VERSION: 'experimental',
    isCompatiblePluginApiVersion: 'experimental',
    PLUGIN_EDITOR_PANEL_PLACEMENTS: 'experimental',
    PLUGIN_PERMISSION_VALUES: 'experimental',
    PLUGIN_CAPABILITIES: 'experimental',
    isPluginPermission: 'experimental',
    permissionLabel: 'experimental',
    permissionDescription: 'experimental',
    permissionsForSurface: 'experimental',
    assertPluginPermission: 'experimental',
    SERVER_PLUGIN_LIFECYCLE_HOOKS: 'experimental',
    SECRET_SETTING_MASK: 'experimental',
    pluginSettingsDefaults: 'experimental',
    validatePluginSettingsDefinitions: 'experimental',
    validatePluginSettingsRecord: 'experimental',
    compilePackLayout: 'experimental',
    CONTENT_ACCESS_MODE_PERMISSIONS: 'experimental',
    OWN_CREATED_TABLES_MARKER: 'experimental',
    STORAGE_UNIQUE_KEY_MAX_LENGTH: 'experimental',
    STORAGE_DUPLICATE_PREFIX: 'experimental',
    STORAGE_CONFLICT_PREFIX: 'experimental',
    PluginManifestFileSchema: 'experimental',
    PluginManifestSchema: 'experimental',
    ContentAccessModeSchema: 'experimental',
    ContentAccessEntrySchema: 'experimental',
    PluginRecordSchema: 'experimental',
    StorageFilterOperatorSchema: 'experimental',
    StorageFilterValueSchema: 'experimental',
    StorageListOptionsSchema: 'experimental',
    StorageListResultSchema: 'experimental',
    StorageWriteOptionsSchema: 'experimental',
    StorageCreateIfAbsentResultSchema: 'experimental',
    PluginContentFieldSchema: 'experimental',
    ContentTableSummarySchema: 'experimental',
    ContentTableSchemaSchema: 'experimental',
    CreateContentTableInputSchema: 'experimental',
    ContentEntrySchema: 'experimental',
    CreateContentEntryInputSchema: 'experimental',
    UpdateContentEntryInputSchema: 'experimental',
    ContentListOptionsSchema: 'experimental',
    ContentListResultSchema: 'experimental',
    ContentSearchResultSchema: 'experimental',
    PublishedSnapshotSchema: 'experimental',
    TreeOperationSchema: 'experimental',
    TreeMutateResultSchema: 'experimental',
    MediaUpsertSourceSchema: 'experimental',
    MediaUpsertInputSchema: 'experimental',
    UpsertedMediaAssetSchema: 'experimental',
    MediaUpsertResultSchema: 'experimental',
    MediaStorageUploadStepSchema: 'experimental',
    MediaStorageUploadPlanSchema: 'experimental',
  } satisfies Tiers<string>,

  /** Runtime exports of `@instatic-cms/plugin-sdk/host-ui`. */
  hostUi: {
    Alert: 'stable',
    Button: 'stable',
    Card: 'stable',
    Checkbox: 'stable',
    Code: 'stable',
    EmptyState: 'stable',
    Heading: 'stable',
    Input: 'stable',
    SearchBar: 'stable',
    Select: 'stable',
    Separator: 'stable',
    Stack: 'stable',
    Switch: 'stable',
    Text: 'stable',
    Textarea: 'stable',

    Sparkline: 'experimental',
    Bars: 'experimental',
    StackedBar: 'experimental',
    StatValue: 'stable',
    Delta: 'stable',
    Widget: 'stable',
    RangeTabs: 'stable',
    Tabs: 'stable',
    TabList: 'stable',
    Tab: 'stable',
    TabPanel: 'stable',
    WidgetList: 'stable',
    WidgetListRow: 'stable',
    SkeletonBlock: 'experimental',
    SkeletonCards: 'experimental',
    SkeletonRows: 'stable',
    SegmentedControl: 'experimental',
    TagPill: 'experimental',
    Kbd: 'experimental',
    ShortcutKeys: 'experimental',
  } satisfies Tiers<string>,

  /** Runtime exports of `@instatic-cms/plugin-sdk/host-hooks`. */
  hostHooks: {
    usePluginRoutes: 'stable',
    usePluginSettings: 'stable',
    usePluginContext: 'stable',

    useEditorStore: 'experimental',
    useEditorCommand: 'experimental',
    useCanvasNodeRect: 'experimental',
    useCanvasViewport: 'experimental',
    CANVAS_OVERLAY_LAYER_ATTRIBUTE: 'experimental',
    PluginContext: 'experimental',
    PluginContextProvider: 'experimental',
  } satisfies Tiers<string>,

  /**
   * Globals of the server sandbox, beyond standard JavaScript. Not checked
   * for completeness: there is no type that lists them.
   */
  sandbox: {
    console: 'stable',
    fetch: 'stable',
    'crypto.subtle': 'stable',
    'crypto.getRandomValues': 'stable',
    'crypto.randomUUID': 'stable',
  } satisfies Tiers<string>,
} as const

export type PluginSurfaceSection = keyof typeof PLUGIN_SURFACE
