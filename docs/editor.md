# Editor

Deep dive on the admin app and the visual editor — how the SPA boots, how routing works, how the editor store mutates pages, how the canvas renders.

The frontend is a single React 19 + Vite SPA mounted at `/admin`. Inside it, two concerns coexist: the **admin shell** (auth, navigation, workspaces, plugin host UI) and the **visual editor** (`src/admin/pages/site/`). They share auth, routing, theming, and the spotlight palette; they differ in everything else — the editor owns a heavy Zustand store and a custom rendering pipeline.

---

## TL;DR

- **Entry:** `src/admin/main.tsx` mounts `<Router><AdminRoutes /></Router><AdminContextMenuGuard />` with React 19 root-level error callbacks. `flushSync` forces the initial render synchronous to cut LCP.
- **Router:** `src/admin/lib/routing/` — in-house router replacing `react-router-dom`. Ten workspace/page routes are wrapped in a per-route `<ErrorBoundary>` and `<Suspense>`, with root redirects plus a final `path="/admin/*"` catch-all redirecting unknown admin URLs to `/admin/dashboard` (login form when unauthenticated) instead of rendering an empty tree. Public-site 404s are NOT claimed — the publish pipeline's NotFound handling owns those.
- **Cold path:** entry chunk is tiny. `AuthenticatedAdmin` is `React.lazy` and only loads post-login. Each workspace page is wrapped in `prewarmedLazy(...)`: the active page fires its import at module evaluation; the remaining pages pre-warm via `requestIdleCallback` after first paint so subsequent nav is synchronous (no Suspense flicker).
- **Workspaces:** `dashboard`, `site` (the editor), `content`, `data`, `media`, `plugins`, `users`, `ai`, `account`, `pluginPage`. Capability-gated by `canAccessWorkspace`.
- **Editor store** lives at `src/admin/pages/site/store/`. Zustand + Mutative (`zustand-mutative`) + `subscribeWithSelector`. 12 slices, one source of truth for the page tree. Undo/redo uses patch-based history (O(change) per step, not O(site)).
- **Active tree routing:** `mutateActiveTree(fn)` in `src/admin/pages/site/store/slices/site/helpers.ts` is the **only** place that branches on page-mode vs. VC-mode. The 11 named mutation actions are one-liners that delegate to it.
- **Canvas:** `src/admin/pages/site/canvas/` renders the page tree into per-breakpoint `IframeFrameSurface` iframes. Two views: **design** (multiple breakpoints side-by-side with pan/zoom) and **live** (single real-size editable frame with normal scrolling). Design mode paints iframe shells with detailed skeletons first, mounts the active breakpoint's node tree after the first paint, then fills inactive breakpoint frames on idle time. Three canvas ring tokens: `--canvas-selection-ring` (neon green, selected node), `--canvas-hover-ring` (neon pink, hovered node), `--canvas-selector-ring` (neon orange, selector-panel match sweep).
- **Spotlight:** Cmd+K palette at `src/admin/spotlight/`. Always available across workspaces. Owns its own command registry, providers, and scopes.

---

## Process — what loads when

```text
GET /admin/site
    │
    ▼
dist/index.html  (one HTML file for the whole SPA)
    │
    ▼  loads ~96 KB gz of entry chunk
    │
src/admin/main.tsx
    │
    ├─→ <Router>            ← in-house router (src/admin/lib/routing/)
    │
    ├─→ <AdminRoutes>       ← src/admin/router.tsx
    │     │
    │     └─→ <AdminEntry section="site"> (eager-imported)
    │             │
    │             │  AdminEntry calls useAdminBoot() — probes the session.
    │             │  Phase = 'login' → renders <LoginPage>.
    │             │  Phase = 'editor' → React.lazy-loads <AuthenticatedAdmin>.
    │             │
    │             └─→ <AuthenticatedAdmin>  (post-login chunk, ~heavy)
    │                     │
    │                     │  Module evaluation: fires preload() for the active
    │                     │  page only (the one matching window.location.pathname).
    │                     │
    │                     └─→ <AdminSessionProvider>
    │                            └─→ <StepUpProvider>
    │                                   └─→ <SpotlightRoot>
    │                                          └─→ <Suspense fallback=<AppLoadingScreen>>
    │                                                 └─→ <SitePage>
    │                                                       └─→ <AdminCanvasLayout>  ← real Site shell
    │                                                             └─→ <AdminCanvasEditorBody> (post-paint lazy)
    │
    ▼
SitePage mounts the real Site toolbar/chrome first. In production,
AdminCanvasLayout starts the editor body import after the shell has painted;
the body chunk contains DnD, the canvas, panels, first-party module
registration, loop sources, and code-editor overlays.
```

Why the split:

- **`main.tsx`** is the only module pre-login can compile. Keep it minimal.
- **`AdminEntry`** is eager-imported but small (~10 KB gz). Owns the boot probe and gate.
- **`AuthenticatedAdmin`** is `React.lazy` so the login screen doesn't pay for SpotlightRoot, the editor store, or any workspace page chunk.
- **Workspace pages** are wrapped in `prewarmedLazy(...)` — the active page pre-warms at module evaluation (alone, so no 8 sibling imports stealing CPU); after first paint a `requestIdleCallback` pre-warms the remaining pages. `/admin/site` delays sibling preloads slightly so `AdminCanvasEditorBody` claims the first post-paint slot. The result: subsequent workspace navigation renders synchronously with no Suspense fallback.
- **Plugin runtime** (`globalThis.__instatic`) is installed lazily by `ensurePluginRuntime()` in `pluginRuntimeBootstrap.ts`. It's triggered on first admin-layout mount via `useInstalledEditorPlugins`, so plugin code never runs before login and the runtime download stays off the dashboard critical path.

---

## Routing

`src/admin/lib/routing/` contains the in-house router (`Router`, `MemoryRouter`, `Routes`, `Route`, `Navigate`, `Link`, `useLocation`, `useNavigate`, `useParams`, `useInRouterContext`). Replaces `react-router-dom` for the current admin route table.

Use the in-house router for every internal admin navigation, including links rendered by the site editor. `react-router-dom` and raw `<a href="/admin...">` hard navigations are banned in admin UI by `admin-router-usage.test.ts`. `src/core/` and `src/modules/` stay router-free because they are shared engine / published-page code, not admin UI.

**Unsaved work.** `useLeaveGuard(active, onLeave)` holds back an in-app navigation, the browser's Back and a reload while a screen has something to lose; code that switches views without changing the route asks with `askBeforeLeaving(leave)`. The Email workspace uses both.

The route table (`src/admin/router.tsx`):

| Path                                    | Component shorthand               |
|-----------------------------------------|-----------------------------------|
| `/` → redirect to `/admin/dashboard`    | `<Navigate />`                    |
| `/admin` → redirect to `/admin/dashboard` | `<Navigate />`                  |
| `/admin/dashboard`                      | `<AdminEntry section="dashboard" />` |
| `/admin/site`                           | `<AdminEntry section="site" />` (the editor) |
| `/admin/content`                        | `<AdminEntry section="content" />` |
| `/admin/data`                           | `<AdminEntry section="data" />`  |
| `/admin/media`                          | `<AdminEntry section="media" />` |
| `/admin/plugins`                        | `<AdminEntry section="plugins" />` |
| `/admin/users`                          | `<AdminEntry section="users" />` |
| `/admin/ai`                             | `<AdminEntry section="ai" />` (AI credentials, models, defaults) |
| `/admin/account`                        | `<AdminEntry section="account" />` with Overview (profile picture and name, inline email and password editing, and account protection), Active devices, and Sign-in history |
| `/admin/plugins/:pluginId/:pageId`      | `<AdminEntry section="pluginPage" />` |

Every route is wrapped with `withRouteBoundary(...)` → `<ErrorBoundary location="admin-route" resetKeys={[pathname]}>` and `<Suspense fallback={<AppLoadingScreen />}>`. The error boundary resets when the pathname changes so a broken route never strands the user.

---

## URL state and workspace deep links

`src/admin/lib/urlState/` provides two hooks that make workspace selections directly bookmarkable and shareable via the query string, without touching the router:

```ts
import { useInitialQueryParams, useUrlQuerySync } from '@admin/lib/urlState'
```

### Why a separate module

Workspace selections still need bookmarkable query strings without replaying route navigation. `urlState` solves this by operating on `window.history.replaceState` directly — no `instatic:locationchange` event, no route re-match, just a query-string update that keeps the pathname stable.

### `useInitialQueryParams()`

Captures the `URLSearchParams` present at first mount using a `useState` lazy initializer (runs exactly once). Subsequent `useUrlQuerySync` writes never change what the one-shot deep-link read observes.

```ts
const initialParams = useInitialQueryParams()
const pageSlug = initialParams.get('page')  // read once on load
```

### `useUrlQuerySync(params, options?)`

Mirrors a key→value map into the URL via `replaceState` on every render where the values change.

- A non-empty string value sets the param (`?key=value`).
- `null` or empty removes the param.
- Keys NOT in `params` are left untouched — workspaces own only their own params.
- `replaceState` (never `pushState`) so navigating between rows/pages doesn't flood the browser back stack.
- The `enabled` option (default `true`) lets callers gate the sync on a load-complete flag so an in-progress deep link isn't overwritten before the selection settles.

```ts
useUrlQuerySync(
  { table: selectedTable?.slug ?? null, row: selectedRowId },
  { enabled: !loadingTables },
)
```

### URL contract per workspace

| Workspace | URL form | Notes |
|-----------|----------|-------|
| **Site editor** | `/admin/site` | Home page (slug `index`); bare URL is canonical — no `?page=` written |
| **Site editor** | `/admin/site?page=<slug>` | Opens the page with that slug |
| **Site editor** | `/admin/site?table=pages&row=<rowId>` | Cross-workspace deep link from Data workspace; normalized to `?page=<slug>` after consume |
| **Site editor** | `/admin/site?table=components&row=<rowId>` | Opens the Visual Component with that id; normalized after consume |
| **Content** | `/admin/content?table=<collectionSlug>&row=<rowId>` | Opens the collection and entry |
| **Data** | `/admin/data?table=<tableSlug>&row=<rowId>` | Opens the table and row |

### Site editor URL sync — `useSiteEditorUrlSync`

`src/admin/pages/site/hooks/useSiteEditorUrlSync.ts` implements a bidirectional sync for the site editor:

1. **READ (once, after load):** consumes `?page=<slug>` or `?table=…&row=…` from the initial URL and applies the selection to the editor store. Guarded by a ref so it fires at most once per mount.
2. **WRITE (ongoing):** mirrors the active page's slug back into the URL so the address bar stays current. The home page (`slug === 'index'`) is always represented as the bare `/admin/site` — the `?page=` param is omitted.

`usePersistence` reloads an already-hydrated editor store before URL consumption when the initial URL points at a page/component row that is missing from memory. Data-workspace mutations to system `page` and `component` tables also call `requestCmsSiteReload()` (`src/admin/state/adminEvents.ts`), which is retained if the Site editor is not mounted yet and consumed by `usePersistence` on the next mount.

---

## Auth and access

After login, every route renders `<AuthenticatedAdmin section={...}>`. Before rendering the workspace, it calls `canAccessWorkspace(currentUser, section)`. If the user's capabilities don't include the workspace, it `<Navigate>`s to `firstAccessibleWorkspace(currentUser)` (e.g. a contributor with only `media.read` lands on `/admin/media`).

`src/admin/access.ts` owns the capability-to-workspace mapping. `src/admin/workspace.ts` owns the `AdminWorkspace` union and the workspace paths.

Sensitive actions (delete user, revoke another device, sign out all devices) require step-up auth — wrapped in `<StepUpProvider>` so the step-up dialog is available from anywhere in the shell.

---

## Admin shell layout

### The three layouts

Every admin page picks one of three root layouts from `src/admin/layouts/`. Import directly from the per-layout path so rolldown can split them into separate chunks (there is deliberately no barrel).

| Layout | Used by | Bundle contract |
|---|---|---|
| `AdminCanvasLayout` | Site editor (`SitePage`) | Site shell — toolbar/chrome, persistence, editor store, and a post-paint lazy boundary for the heavy body. |
| `AdminWorkspaceCanvasLayout` | Content, Data, Media | Canvas chrome (toolbar, sidebar, full-height canvas) WITHOUT site-only modules (no editor store, PropertiesPanel, DnD, or CodeMirror). |
| `AdminPageLayout` | Plugins, Users, Account, plugin admin pages | Lightweight — toolbar + centered scrollable page body. **Must not import the editor store.** Site name and favicon come from `useSiteSummary` + the `adminUi` Zustand store. |

`AdminCanvasLayout` keeps the real editor shell mounted while `usePersistence()` loads the draft site document. In production it renders the toolbar/chrome first and lazy-loads `AdminCanvasEditorBody` after paint. The body owns the permanent rail, sidebars, canvas, DnD context, `CodeEditorPanel`, first-party module registration, and loop-source registration (the confirm dialog's `ConfirmDeleteProvider` sits once at the admin root in `AuthenticatedAdmin`, so pages that render a layout can ask through it too). Rare modal surfaces such as `ImportHtmlModal` stay behind their own open-state lazy boundary inside the body. Loading states use the same local skeleton vocabulary: the editor-body lazy fallback and the canvas no-site fallback both render `CanvasFrameSkeletonFrame`, and sidebars use compact skeleton rows or blocks. Once the document is in the store, every breakpoint frame mounts immediately — the tree is already in memory, so there is nothing to stagger.

The `adminUi` store (`src/admin/state/adminUi.ts`) is the small cross-shell state store: settings-modal open flag, site-import modal open flag, site name/favicon for the toolbar brand position, and `activeLivePath` — the public path the "Open live page" toolbar button opens. The toolbar renders a compact skeleton while the site identity is loading, then renders the configured site favicon when present; otherwise it shows the site name with the same compact bold typography as the admin navigation. The site name is exposed through the shared tooltip after identity loads. It lives outside `@site/` so `AdminPageLayout` can subscribe without pulling in the 165 KB editor graph. The editor's `settingsSlice` mirrors its state into `adminUi` via a registered bridge so both are always in sync.

Next to the brand the toolbar mounts `BranchChip`, and above its header `BranchContextStrip` (`src/admin/shared/BranchSwitcher/`) — the site-branch switcher and the branch's own actions, driven by `useBranchStore` (`src/admin/state/branchStore.ts`). Both render on every admin route; the strip only while a branch other than main is active. See [`features/branches.md`](features/branches.md).

Canvas chrome state for Content, Data, and Media lives in `src/admin/state/workspaceLayout.ts`, with persistence in `src/admin/state/workspaceLayoutStorage.ts` and `src/admin/state/useWorkspaceLayoutPersistence.ts`. That store owns non-site sidebar widths, right-panel collapsed state, and the Data sidebar toggle. Site editor layout remains site-only: `src/admin/pages/site/hooks/useEditorLayoutPersistence.ts` subscribes to the editor store and delegates the storage mapping to `src/admin/pages/site/layout/siteEditorLayoutPersistence.ts`.

`activeLivePath` is written by the active workspace and cleared on unmount. The Site editor delegates to `useActiveLivePath` (`src/admin/pages/site/hooks/useActiveLivePath.ts`) inside `AdminCanvasEditorBody` — it resolves templates to a routable path rather than their own (non-routable) slug: an everywhere template maps to the previewed page's path; a postTypes template maps to the previewed published row's permalink. Both resolutions follow the same selection as the `TemplateModeControl` preview dropdown so the button always opens what the canvas is showing. The Content workspace writes `activeLivePath` inline inside its own layout; non-editor layouts never write it, so it stays `null` there naturally.

`AdminWorkspaceCanvasLayout` and `AdminPageLayout` both call `useSiteSummary()` — a lightweight hook that fires a single `cmsAdapter.loadSite()` per session and writes the name + favicon into `adminUi`. The Site editor's `usePersistence` writes the same fields when it hydrates the full site, so after navigating to `/admin/site` the toolbar updates without a second fetch.

When a Content or Data workspace has a right-side panel available but the user closes it, `AdminWorkspaceCanvasLayout` renders a compact top-right canvas notch to reopen that panel without changing the selected row or entry. The notch reads and writes `useWorkspaceLayout`; it does not touch the Site editor store.

```text
src/admin/
├── main.tsx                    ← React root mount
├── AdminEntry.tsx              ← boot probe + auth gate
├── AuthenticatedAdmin.tsx      ← post-login chunk (prewarmedLazy scheduler)
├── AppLoadingScreen.tsx        ← shared loading screen
├── router.tsx                  ← admin route table
├── access.ts                   ← workspace gating
├── workspace.ts                ← AdminWorkspace union
├── session.tsx, sessionContext.ts ← AdminSession context
├── pluginRuntimeBootstrap.ts   ← installs globalThis.__instatic (lazy)
│
├── layouts/
│   ├── AdminCanvasLayout/      ← Site shell + lazy editor body
│   ├── AdminWorkspaceCanvasLayout/ ← canvas shell for Content/Data/Media
│   └── AdminPageLayout/        ← lightweight page shell (no editor store)
│
├── state/
│   └── adminUi.ts              ← cross-shell Zustand store (settings, site import, site name/favicon)
│
├── lib/
│   ├── routing/                ← in-house router
│   ├── urlState/               ← workspace-agnostic URL query-string sync
│   ├── prewarmedLazy.ts        ← React.lazy alternative with explicit preload + sync fast-path
│   ├── useAsyncResource.ts     ← canonical single-resource async load hook
│   └── useAdminNavigate.ts
│
├── preauth/                    ← login / setup flows
├── shared/                     ← StepUp, dialogs, AdminSectionNavigation, AdminContextMenuGuard, ...
├── modals/                     ← workspace-level modals
├── plugin-host-hooks/          ← React hooks plugins call via the SDK
├── plugin-host-ui/             ← Host UI primitives plugins call via the SDK
├── spotlight/                  ← Cmd+K palette
│
└── pages/                      ← workspace implementations
    ├── dashboard/              ← stats, activity, publish lineup
    ├── site/                   ← THE VISUAL EDITOR (see below)
    ├── content/                ← post / page list and editor
    ├── data/                   ← data_tables management (see docs/features/data-workspace.md)
    ├── media/                  ← media manager
    ├── plugins/                ← plugin install / configure
    ├── users/                  ← user management
    ├── ai/                     ← AI credentials, defaults, usage audit
    ├── account/                ← own-account settings
    └── ...
```

### Cross-page primitives

- **`SpotlightRoot`** — Cmd+K command palette. Owns its own command registry (`spotlight/commands/`), provider runner (`providers/`), scopes, keybindings, recents, telemetry. Available from every workspace.
- **`AdminSectionNavigation`** — top-of-screen workspace switcher. At widths up to 760px, tapping the site/workspace label opens a modal bottom sheet. Every permitted workspace and plugin page gets a labeled tile, with the current route checked. Settings, Account, Branches and View live sit in the footer. Workspace actions such as Publish stay in the header. At wider widths, plugins add entries to it, so the row has no upper bound: `useFittingEntryCount` measures how many entries fit in the space the toolbar leaves, and the rest move into a trailing "More" menu (`AdminNavMoreMenu`). The right-hand toolbar controls never shrink, so the toolbar never grows wider than the window.
- **`AccountMenuButton`** — top-right avatar / account menu.
- **`Panel`, `PanelHeader`, `SidebarResizeHandle`** — generic floating-panel chrome reused across the editor, content, and data workspaces.
- **`StepUp`** — re-auth dialog gating sensitive actions.
- **`AdminContextMenuGuard`** (`src/admin/shared/AdminContextMenuGuard/`) — mounted at root level in `main.tsx` alongside the router. Intercepts every native `contextmenu` event on the document. If the event was already `preventDefault`-ed by an app context menu (or fired inside a `[role="menu"]` element), the guard is silent. Otherwise it prevents the native browser menu and shows a small animated danger flash at the cursor to signal "no context menu here." App context menus (e.g. `DataRowContextMenu`, `DataTableContextMenu`) call `preventDefault()` at their source, so the guard only fires for truly unhandled right-clicks.
- **`useAsyncResource`** (`src/admin/lib/useAsyncResource.ts`) — canonical hook for single-resource async loads. Runs `loader` on mount and whenever `deps` change, tracks `{ data, loading, error }`, discards superseded responses, and exposes a stable `refresh()`. The loader receives an `AbortSignal` for in-flight cancellation. Reach for this first when a screen loads one resource. For the full decision guide — when to use it and what patterns intentionally don't use it (optimistic collections, multi-fetch orchestrators, module-level cached loads, non-fetch effects) — see [`docs/reference/use-async-resource.md`](reference/use-async-resource.md).

---

## The visual editor (`src/admin/pages/site/`)

The editor is a self-contained app inside the admin shell. It owns:

- A canvas that renders the page tree into per-breakpoint iframes.
- A heavy Zustand store with 12 slices.
- Left and right sidebars with collapsible panels.
- A toolbar with publish / save / zoom / the module inserter.
- Property controls bound to selected nodes.

### Folder structure

```text
src/admin/pages/site/
├── SitePage.tsx                ← Site route; renders AdminCanvasLayout
├── EditorPermissionsProvider.tsx, editorPermissionsContext.ts
│
├── store/                      ← Zustand + Mutative store (see below)
│   ├── store.ts                ← root store assembly
│   ├── types.ts                ← EditorStore type union
│   ├── slices/                 ← one file per slice
│   ├── insertLocation.ts       ← drop-target geometry
│   └── clipboard/              ← copy/cut/paste serializers
│
├── canvas/                     ← canvas rendering (see below)
├── sidebars/                   ← LeftSidebar, RightSidebar, BottomDrawer, PanelRail
├── panels/                     ← per-panel implementations (DomPanel, PropertiesPanel, ...)
├── property-controls/          ← right-panel form controls
├── module-picker/              ← module inserter modal + compact context-menu picker
├── code-editor/                ← CodeMirror-backed code panel
├── toolbar/                    ← top toolbar
├── preview/                    ← preview iframe runtime
├── explorer-actions/           ← DOM / Site explorer context menus
├── agent/                      ← AI agent panel
├── hooks/                      ← cross-cutting editor hooks
├── layout/                     ← shell layout
└── ui/                         ← editor-local UI primitives (Tree*, etc.)
```

The heavy body for that route lives beside the layout at
`src/admin/layouts/AdminCanvasLayout/AdminCanvasEditorBody.tsx`. It is not in
`src/admin/pages/site/` because the body is part of the Site shell split: the
route chunk stays small, while the editor runtime graph remains one lazy
boundary deeper.

### Site Explorer

`SiteExplorerPanel` (`src/admin/pages/site/panels/SiteExplorerPanel/`) is the editor's concept browser for pages, templates, Visual Components, stylesheets, and scripts. Every section renders through `SiteExplorerTreeSection`, which uses the shared `Tree*` primitives from `src/admin/pages/site/ui/Tree/` for depth indent, chevrons, selection chrome, and DnD row affordances.

Each section header in the Site and Code tabs uses a plus button to create an item. The button's accessible label and tooltip name the item type.

Organization is persisted in `site.explorer` on the site shell. Folders are decorative and flat: they group editor rows only, and never change page slugs, public URLs, component identity, or file paths. The homepage is the page whose slug is `index`; it is always pinned as the first Pages row and does not receive organization drag handlers.

**Store actions** on `siteSlice` for explorer management:

| Action | Effect |
|---|---|
| `createExplorerFolder(sectionId, name)` | Creates a folder in the given section, returns the new folder id |
| `renameExplorerFolder(sectionId, folderId, name)` | Renames a folder |
| `deleteExplorerFolder(sectionId, folderId)` | Deletes a folder; items that were inside it move to the section root |
| `moveExplorerFolder(sectionId, folderId, nextIndex)` | Reorders a folder within the root level |
| `moveExplorerItem(sectionId, itemId, parentFolderId, nextIndex)` | Moves an item to a folder or the root; the homepage cannot be moved |
| `setPageAsHomepage(pageId)` | Promotes a page to `slug='index'`, demotes the previous homepage to a generated slug, pins the new homepage at the section root |
| `convertPageToTemplate(pageId, payload)` | Sets `page.template` config; moves the row from Pages to Templates section in the explorer |
| `convertTemplateToPage(pageId)` | Clears `page.template` and strips `dynamicBindings` from all nodes; moves the row back to Pages |

**DnD architecture:** Organization drag-and-drop (`useSiteExplorerDnd`) uses `useDndMonitor` to hook into the outer `DndContext` that lives in `AdminCanvasEditorBody`. The explorer DnD hook only reacts to `siteExplorerItem` / `siteExplorerFolder` drags, which keeps Site Explorer focused on opening and organizing site artifacts rather than inserting components onto the canvas.

**Section model:** `buildSiteExplorerTreeSection` in `siteExplorerModel.ts` converts the flat placement arrays from `site.explorer` into a typed tree model (`SiteExplorerTreeSectionModel`) that `SiteExplorerTreeSection` renders — pinned items come first, then root entries (folders and items) sorted by `order`, with each folder's items sorted within it.

**Reconciliation:** `reconcileSiteExplorerInPlace(site)` is called on load, on item-lifecycle mutations (page/template conversions, file creates/deletes, VC creates/deletes), and before any move operation. It drops stale placements, appends newly-created items, filters out non-ejected generated files, and re-pins the homepage.

### Editor store

`src/admin/pages/site/store/` is the central state for the editor. Zustand with the `mutative` middleware from `zustand-mutative` (mutations are written as direct draft-mutation; Mutative produces structural sharing) and `subscribeWithSelector` (granular subscriptions without React context re-renders). `enableAutoFreeze: true` keeps a dev guard against accidental external mutation.

**Undo/redo** uses patch-based history: every undoable mutation captures Mutative `[next, forward, inverse]` patch pairs scoped to the `SiteDocument`. Undo applies `entry.inverse`, redo applies `entry.forward` — O(change) in both time and memory, not O(site). A 50-deep history holds kilobytes of patches instead of hundreds of megabytes of full-site clones. See [`docs/reference/editor-history.md`](reference/editor-history.md).

The store is composed of **14 slices**, each created by a factory in `store/slices/`:

| Slice                  | Owns                                                                       |
|------------------------|----------------------------------------------------------------------------|
| `siteSlice`            | `SiteDocument` (pages, nodes, breakpoints, settings, classes, files). The page tree itself. |
| `selectionSlice`       | `selectedNodeId`, `hoveredNodeId`                                          |
| `canvasSlice`          | Zoom, pan, `activeBreakpointId`, `activeConditionId`, `canvasMode` ('select'|'pan' — `pan` is the Hand tool, flipped by `toggleHandTool`, set by `setCanvasMode`), `canvasView` ('design'|'live'), `runScripts` |
| `uiSlice`              | Site editor panel visibility, unsaved-changes flag, insert picker, `componentizeEditorRequest` |
| `bottomDrawerSlice`    | Plugin panels open in the bottom drawer, its height and how they share its width |
| `classSlice`           | Style-rule CRUD, node ↔ class assignment, ambient selector creation         |
| `filesSlice`           | `SiteFile` CRUD                                                            |
| `visualComponentsSlice`| Visual Component CRUD                                                      |
| `settingsSlice`        | Settings modal open/close + active section                                 |
| `agentSlice`           | AI Agent Panel state + streaming                                           |
| `sitePanelSlice`       | Dependency manifest + site runtime settings                                |
| `clipboardSlice`       | Copy / cut / paste of layer subtrees, persisted editor-wide                |
| `inlineEditSlice`      | `activeInlineEdit` — the canvas inline text-edit session (double-click to edit) |
| `layoutsSlice`         | Saved layouts: save / insert / rename / delete                             |
| `fragmentsSlice`       | Insert fragment dialog flag + `insertFragment` and `applyTheme` (one undo step each) — see [`features/fragments.md`](features/fragments.md) |

The combined `EditorStore` type lives at `store/types.ts` so each slice can import it without going through `store.ts` (this eliminates the historical store ↔ slice cycles).

**Constraint #182:** The page tree is the single source of truth. No panel may maintain a local copy of node data — they read from the store via selectors.

### `mutateActiveTree` — the only mode-aware function

The store routes mutations to the **active tree** (page in page-mode, VC in VC-mode) through one function in `src/admin/pages/site/store/slices/site/helpers.ts`:

```ts
function mutateActiveTree(fn: (tree: NodeTree<PageNode>) => void): void {
  if (mode === 'page')   fn(activePage)            // Page IS NodeTree<PageNode>
  else                   fn(vc.tree as NodeTree<PageNode>)  // structurally identical cast
}
```

The 11 named tree-mutation actions on the store (`insertNode`, `deleteNode`, `updateNodeProps`, `setBreakpointOverride`, `clearBreakpointOverride`, `renameNode`, `toggleNodeLocked`, `toggleNodeHidden`, `moveNode`, `duplicateNode`, `wrapNode`) are **one-liners that call `mutateActiveTree`**. They MUST NOT contain their own `kind === 'visualComponent'` branch — gated by `no-vc-mode-branches-in-mutations.test.ts`.

Why this matters: page trees and VC trees both have shape `NodeTree<TNode>`. The tree-agnostic mutations in `src/core/page-tree/mutations.ts` work on any `NodeTree`. The store doesn't need to know which kind of tree it's mutating — that's the sole job of `mutateActiveTree`.

See [docs/reference/page-tree.md](reference/page-tree.md) for the `NodeTree` type and the mutation cookbook.

### Selectors and subscriptions

Components subscribe to the store via `useEditorStore(selector)`. `subscribeWithSelector` keeps re-renders narrow:

```tsx
import { useEditorStore } from '@site/store/store'

function NodeName({ nodeId }: { nodeId: string }) {
  const name = useEditorStore((s) => s.site.activePage.nodes[nodeId]?.name)
  return <span>{name}</span>
}
```

Selectors are pure reads. Mutations go through actions (`useEditorStore.getState().insertNode(...)`).

---

## The canvas

`src/admin/pages/site/canvas/` is the rendering pipeline. Two key ideas:

### 1. Design mode and live mode

`CanvasRoot` switches between two rendering surfaces based on `canvasView`:

- **Design mode** (`canvasView === 'design'`): `CanvasRoot` → `CanvasTransformLayer` → `BreakpointFrame` → `IframeFrameSurface` → `NodeRenderer`. Each breakpoint gets its own iframe rendered side-by-side inside the pan/zoom transform layer. The author sees all breakpoints at once and can zoom in/out. On phones the initial frame fits the available canvas width up to 100%. The default viewport is Mobile on phones and Desktop elsewhere, and a saved viewport choice takes precedence. Larger screens open at 50% (`INITIAL_ZOOM`). Resetting with Cmd/Ctrl+0 or the toolbar percentage button zooms to 100% (`RESET_ZOOM`) around the visible canvas center, preserving the current work area.
- **Live mode** (`canvasView === 'live'`): `CanvasRoot` → `CanvasLiveSurface` → `IframeFrameSurface` → `NodeRenderer`. A single real-size frame at 100% width (optionally clamped to a selected breakpoint's width) scrolls normally. The toolbar zoom controls pin to 100% and disable with the reason in their tooltip ("Live mode always shows 100% zoom.") — the stored design-canvas zoom is preserved for the return to design mode. Resizable with side handles. Because the live frame is flush with the top of the canvas surface, both chrome controls — `CanvasNotch` (top-center) and `CanvasModeToggle` (top-left) — render in **peek** mode: they park above the top edge and roll down on hover/`:focus-within`, so they do not overlay the page's own header. In design mode they are always pinned.

The editable Site canvas owns the document-level undo and redo shortcuts. Hiding the toolbar in a docked plugin keeps those shortcuts active. Text inputs and inline editing retain their own undo history.

The Site canvas measures the expanded insert notch, mode switch and editing context against the canvas width whenever the side panels, favorite list or context label change size. At narrow widths, favorites fold toward **Add**, leaving Undo, Redo and Add. The editing context folds to its device or condition icon and retains its accessible name. If the compact controls still cannot fit beside the mode switch, the switch sits on a second row. Widening the canvas restores both controls. The picker checks the current context. Choosing a viewport brings the selected block into view, or centers the frame when no block is rendered there. On phones the picker is available directly on the design canvas. Properties shows the scope beside the active selector. Desktop edits the base styles, while inline styles apply at all sizes. **Manage contexts** holds the add, edit and delete actions. Opening **Add context** or editing a context loads `CanvasContextDialog` on demand. The shared reduced-motion preference makes the change immediate.

Both modes use the same `IframeFrameSurface` and the same `NodeRenderer` — they are fully editable (click-to-select, properties panel, structural edits all work). The only difference is the layout wrapper. They also share the loading treatment: while the page is hydrating, design mode renders a `CanvasFrameSkeletonFrame` per breakpoint and live mode renders the same `CanvasFrameSkeleton` inside its single frame's width model.

Design mode mounts every breakpoint frame as soon as the page document is in the store. The node tree lives in memory, so there is no async load to stage and no per-frame stagger — each `BreakpointFrame` mounts its iframe shell and `NodeRenderer` tree directly. Skeleton frames (`CanvasFrameSkeletonFrame`) cover the only genuine wait: the document not being loaded yet (`page === null`).

Each `IframeFrameSurface` boots with an empty `srcDoc` skeleton and portals the React node tree into the iframe's `<body>` via `createPortal`. Why iframes:

- **Style isolation.** Page CSS (`body { background: black }`, `>`, `+`, `:nth-child()`) works exactly as on the published page — no wrapping divs, no selector rewriting.
- **Plugin module isolation.** Plugin canvas modules (`ModuleSandboxFrame.tsx`) run inside nested iframes with `sandbox="allow-scripts"` for security; the `IframeFrameSurface` outer frame is same-origin.
- **Per-breakpoint viewport.** Each frame is sized to the breakpoint width, so `vw`/`vh` units, media queries, and scroll behaviour all match the published page.

### 2. Selection, hover, and inspect ladder overlays

Selection rings and hover rings are absolutely-positioned overlay divs portaled into the canvas root—outside the iframe and the transform layer. Their 1px border is a `box-shadow` using `--canvas-selection-ring` (neon green) for selection and `--canvas-hover-ring` (neon pink) for hover. Because the rings live in the canvas root's coordinate space rather than inside the scaled transform layer, that 1px border stays exactly 1px at every zoom level. The two ring colors are the only chromatic UI on the canvas; they're bright enough to be visible against any user content.

`BreakpointSelectionOverlay` owns these rings and all other canvas-local action chrome that must escape iframe overflow: the selected-layer toolbar and the Alt/Option inspect ladder. The selected-layer toolbar carries four actions, left to right: drag-to-reorder, **insert module** (`CanvasInsertModuleButton` — opens the full `ModuleInserterDialog`, the same modal command surface as the main toolbar's "+ Add" button, rather than an anchored dropdown that would mis-position against the zoom/transform-scaled canvas and its breakpoint iframes), duplicate, and delete. Both inserter entry points share the `useInsertInserterItem` hook, so the picked node routes through `resolveInsertLocation` against the current selection — nesting as a last child of a container target or landing as a sibling-after of a leaf target, identical to every other insert flow. Holding Alt/Option while hovering a canvas element opens a momentary tree-shaped target picker in the parent canvas root, anchored above or below the hovered element and clamped to the visible canvas. The picker is built from the active `NodeTree`, not raw DOM parents: ancestors appear above the hovered node, the hovered node is the current row, and the first visible child appears below it. ArrowUp/ArrowDown move the highlighted target, Enter commits selection, clicking a row commits immediately, and releasing Alt/Option or pressing Escape dismisses the ladder. Committing through the ladder changes the selected node without taking focus from the current side panel, so the Properties panel stays open while users retarget parent or child layers.

Ring and toolbar positions are computed on each animation frame via a RAF loop (simpler than wiring ResizeObserver/MutationObserver/IntersectionObserver to every mutation source — scroll, layout shift, zoom, content animation). The loop only starts when `hasOverlayWork` is true — at least one selection ring, hover ring, selector-affinity highlight, or toolbar is visible. When there is no overlay work the effect returns early so idle breakpoint frames incur no RAF cost. **When adding a new visible overlay type to `BreakpointSelectionOverlay`, update `hasOverlayWork`** so the loop arms correctly.

Each tick is split into a read phase and a write phase to keep the loop cheap at 60fps. The read phase resolves tracked elements through a `CanvasNodeElementCache` (`canvasNodeLookup.ts` — cached until the element disconnects or the iframe swaps documents, so no per-frame `querySelector` document scans), snapshots the shared iframe/canvas-root geometry once per tick via `createCanvasOverlayMeasureSession` (`canvasOverlayGeometry.ts`), and measures every rect — the toolbar anchors to the union of the ring rects already measured, never a second query/measure pass. The write phase then applies styles, skipping any write whose rect is already applied. Steady-state frames are therefore a few cached-layout reads with zero writes, and because no write lands between reads, changing rects never force per-ring reflows. **Keep new overlay work inside this read-then-write structure.**

### Inline text editing

On a phone, tapping editable text in the design canvas selects the block and shows **Edit text**, **Properties**, and, for structure editors, **Layer actions**. Edit text focuses the actual block in its breakpoint frame. **Done** ends the edit and returns focus to the canvas. The existing collaboration session persists edits as they are typed.

On phones, selecting an Image block with a literal source exposes **Replace image** in the same toolbar. Empty blocks show **Choose image**. The action requires content editing and media library access. Choosing a library asset updates the block’s base `src` across breakpoints and returns focus to the selected image. Cancel returns to the same block. Dynamically bound sources stay in Properties.

Double-clicking a node whose module declares `inlineTextEdit` (`base.text`, `base.button`, childless `base.link`) edits the text **in place**: the node's own element inside the breakpoint iframe becomes the editor. `NodeRenderer` builds an `InlineEditBinding` and the module spreads `inlineEditableElementProps(binding)` onto its real root element, making it `contentEditable="plaintext-only"` (seeded once via `dangerouslySetInnerHTML` from the escaped initial value, with `\n` → `<br>`). There is no overlay and no typography mirroring — the author edits the actual published element, so the editing surface is byte-identical to what publishes. Every keystroke reads the text back with `readInlineEditableText(el)` (text nodes plus `<br>` as `\n`, so a `text-transform` style is never stored as content) and commits live through `updateNodeProps`, so all breakpoint frames preview the edit; the burst coalesces into one undo entry. For single-line modules Enter commits + closes; for multiline `base.text`, Enter inserts a hard break (stored as `\n`, rendered as `<br>` everywhere) and Cmd/Ctrl+Enter commits. Blur commits + closes; Escape reverts via a single `undo()`. Canvas shortcuts (Delete/Cmd+D) are suppressed mid-edit by the `activeInlineEdit` guard in `useCanvasKeyboardShortcuts`. Session state is `activeInlineEdit` in `inlineEditSlice`. Full design: [`docs/features/canvas-iframe-per-frame.md`](features/canvas-iframe-per-frame.md) → "Inline text editing (in-place `contentEditable`)".

### CSS injection into the iframe

Each iframe `<head>` receives five `<style>` elements (three from `ClassStyleInjector`, one each from the others), in this order, plus one per plugin stylesheet (below):

| Element | Injector | Cascade layer | Contents |
|---|---|---|---|
| `<style id="instatic-editor-chrome">` | `EditorChromeInjector` | **unlayered** | Editor-only chrome: placeholder, slot-instance, list placeholder, unknown-module fallback |
| `<style id="mc-classes">` | `ClassStyleInjector` | `@layer user-authored` | Publisher reset + framework CSS + class registry CSS |
| `<style id="mc-classes-preview">` | `ClassStyleInjector` | `@layer user-authored` | Higher-specificity preview rule while a property control is hovered; empty for state-pseudo rules |
| `<style id="mc-classes-force-state">` | `ClassStyleInjector` | `@layer user-authored` | Forced state preview: paints the active state-pseudo rule onto the selected node via a doubled `[data-node-id]` selector |
| `<style id="mc-user-styles">` | `UserStylesheetInjector` | `@layer user-authored` | User-uploaded stylesheets (verbatim, unscoped) |
| `<style data-plugin-id="…">` (0..n) | `PluginStylesheetInjector` | `@layer user-authored` | Stylesheets enabled plugins add to published pages (`frontend.assets` of kind `style` / `style-inline`) |

The **unlayered-vs-layered** split is the cascade isolation mechanism: CSS rules outside any `@layer` always beat rules inside `@layer`-d blocks, regardless of specificity. Author CSS (both the class registry and user stylesheets) goes into `@layer user-authored`, so it can never override the editor chrome even with a high-specificity selector.

Stylesheets that plugins add to published pages are part of what visitors see, so the canvas loads them too. `PluginStylesheetInjector` reads the shared list from `canvasPluginStylesheets.ts` (one `GET /admin/api/cms/runtime/canvas-stylesheets` per editor, reloaded on `CMS_PLUGINS_CHANGED_EVENT`, so enabling, disabling, upgrading or removing a plugin restyles the canvas without a reload) and writes one `<style data-source="PluginStylesheetInjector" data-plugin-id="…">` per stylesheet into `@layer user-authored`. A `head`-placement stylesheet goes ahead of the site's style tags, every other placement after them, which is the document order the published page has. Viewport units are pinned to the frame viewport like the site's own CSS. **Only `style` and `style-inline` assets load; a plugin's `script`, `script-inline`, `link` and `meta` assets never reach the canvas**, because it shares the admin origin and is an editing surface. The server builds the list (`server/publish/canvasStylesheets.ts`) from the same eligibility rule as the publisher. See [`docs/features/plugin-system.md`](features/plugin-system.md) → "Frontend assets".

`EditorChromeInjector` targets chrome elements via **stable data-attribute selectors** (`data-canvas-module-placeholder`, `data-instatic-slot-instance`, `data-instatic-unknown-module`, etc.) rather than hashed CSS-Module class names, which only exist in the parent document. At mount, it copies the admin design tokens the chrome reads from the parent document's `:root` onto the iframe's `:root`, every one renamed into the reserved `--chrome-*` namespace: `--radius` becomes `--chrome-radius`, `--text-subtle` becomes `--chrome-text-subtle`, `--font-sans` becomes `--chrome-font-sans`, and so on. The chrome rules read only `var(--chrome-*)`, and the forwarded set is derived from those references, so it cannot drift from what the rules use.

No admin token is ever declared on the iframe `:root` under its own name. The chrome stylesheet is unlayered, so a declaration of `--radius`, `--text`, or `--space-s` there would beat the site's own custom property of the same name in `@layer user-authored`, and the canvas would render the site with the editor's values while the published page used the site's. `editorChromeInjector.test.tsx` fails if the chrome sheet declares or reads any custom property outside `--chrome-*`.

Full details: [`docs/features/canvas-iframe-per-frame.md`](features/canvas-iframe-per-frame.md).

### 3. Canvas stacking context isolation

`CanvasRoot` (`src/admin/pages/site/canvas/CanvasRoot.module.css`) sets `position: relative; z-index: 0`. This establishes an **isolating stacking context** for the entire canvas subtree. Every canvas-internal z-index value is confined inside that context and cannot compete with sibling layout elements.

Why this matters: selection rings and the floating selection toolbar are portaled into the canvas root and painted at z-index 51 (above the `PluginCanvasOverlayLayer` at 50). Without the `z-index: 0` stacking context on the canvas, those values escape into the shared layout context instead of remaining a single isolated canvas layer. With the isolation in place, the canvas as a whole occupies z-index 0 in the shared layout context — well below the floating-panel tier at 90.

**Editor layout z-index table** (shared context, outside the canvas):

| Element                               | z-index | File |
|---------------------------------------|---------|------|
| Canvas (CanvasRoot, isolation root)   | 0       | `canvas/CanvasRoot.module.css` |
| Toolbar (main bar)                    | 30      | `toolbar/Toolbar.module.css` |
| PanelRail                             | 55      | `sidebars/PanelRail/PanelRail.module.css` |
| Docked left-panel host, RightSidebar  | 85      | `sidebars/{Left,Right}Sidebar/` |
| PropertiesPanel, AgentPanel, undocked left-panel host, shared floating windows | 90 | `panels/`, `sidebars/LeftSidebar/`, `shared/FloatingWindow/` |
| CodeEditorPanel (floats over sidebars)| 95      | `code-editor/CodeEditorPanel.module.css` |
| Toolbar popovers / dropdowns          | 201     | `toolbar/Toolbar.module.css` |
| PreviewOverlay                        | 400–401 | `preview/PreviewOverlay.module.css` |

**Canvas-internal z-index table** (all confined inside the `z-index: 0` canvas context):

| Element                               | z-index           |
|---------------------------------------|-------------------|
| PluginCanvasOverlayLayer              | 50                |
| Selection ring, hover ring, selection toolbar | 51        |
| Alt/Option inspect ladder             | 52                |
| CanvasNotch                           | 53                |
| CanvasModeToggle                      | 53                |
| CanvasContextSelector                 | 60                |
| TemplateModeControl / VisualComponentModeControl | 200      |
| Drop-indicator inside iframe          | 2147483647 (max)  |

Canvas-internal values are not CSS tokens — they are raw integers intentionally scoped to the canvas stacking context and isolated from the layout stacking context by the `z-index: 0` on `CanvasRoot`.

### Key canvas files

| File                            | Owns                                                            |
|---------------------------------|-----------------------------------------------------------------|
| `CanvasRoot.tsx`                | Top-level canvas mount                                          |
| `BreakpointFrame.tsx`           | One iframe per active breakpoint                                |
| `IframeFrameSurface.tsx`        | The iframe element + portal + style injectors                   |
| `useIframeInputRelay.ts`        | Keyboard + pointer relay out of a frame: shortcut forwarding, Space / middle / left-drag pans, click suppression after a pan, canvas-drag forwarding |
| `EditorChromeInjector.tsx`      | Unlayered editor-chrome CSS into each iframe head               |
| `ClassStyleInjector.tsx`        | Class registry + publisher reset CSS into each iframe head      |
| `UserStylesheetInjector.tsx`    | User-uploaded CSS into each iframe head                         |
| `PluginStylesheetInjector.tsx`  | Plugin stylesheets (never scripts) into each iframe head        |
| `canvasPluginStylesheets.ts`    | Shared, event-refreshed list of plugin stylesheets              |
| `NodeRenderer.tsx`              | Renders a single node and its children inside the iframe        |
| `CanvasTransformLayer.tsx`      | Zoom + pan transform (design view)                              |
| `CanvasLiveSurface.tsx`         | "Live" view — single real-size editable frame, normal scroll    |
| `RuntimeScriptInjector.tsx`     | Injects bundled runtime scripts into an editable iframe         |
| `CanvasNotch.tsx`               | Top-center chrome: history controls + favorite insert shortcuts; peek mode in live view |
| `CanvasModeToggle.tsx`          | Design/Live view toggle + Hand tool toggle (design view) + Run-scripts toggle + breakpoint switch; peek mode in live view |
| `CanvasContextSelector.tsx`     | Editing-context switcher: viewports + custom conditions (@media/@container/@supports) |
| `CanvasLayerContextMenu.tsx`    | Right-click on a layer                                          |
| `canvasDnd.ts`                  | Drag-and-drop (insert / move / wrap)                            |
| `canvasDomGeometry.ts`          | Cross-iframe DOM measurement; `panToCenterBreakpointFrame` viewport centering geometry |
| `canvasOverlayGeometry.ts`      | Cross-iframe element rect → canvas-root coords; overlay rect union |
| `canvasSelectionUtils.ts`       | Selection helpers                                               |
| `BreakpointSelectionOverlay.tsx`| Selection / hover rings, selection toolbar, inspect ladder integration |
| `CanvasInsertModuleButton.tsx`  | "Insert module" button in the canvas selection toolbar — opens `ModuleInserterDialog` |
| `canvasTreeLadder.ts`           | Alt/Option inspect ladder tree model                            |
| `CanvasTreeLadderOverlay.tsx`   | `useCanvasTreeLadderOverlay` — wires the ladder model to canvas events and portal |
| `CanvasTreeLadderRowButton.tsx` | Single row button in the Alt/Option inspect ladder              |
| `useCanvas.ts`                  | Pan/zoom gesture hook; `centerOnBreakpointFrame` for initial viewport focus |
| `useCanvasKeyboardShortcuts.ts` | Editor keyboard shortcuts (delete, duplicate, wrap, …); `useCanvasDocumentDeleteShortcut` handles Delete for keystrokes forwarded from frames |
| `useRuntimeScriptBuild.ts`      | Builds the bundled runtime scripts for the Run-scripts toggle    |
| `useIframeCursorBridge.ts`      | Bridges iframe-native cursor movement to parent-doc callbacks (used by breakpoint activation tooltip) |
| `CanvasComposedTree.tsx`        | Renders the active document inside its matching template chain (wrappers read-only, active doc editable) |
| `canvasComposition.ts`          | `resolveEditorWrapperTemplates` — editor-side mirror of `resolveTemplateChain` for canvas wrapping |
| `DocumentSwitcher.tsx`          | Compact grouped dropdown (Pages / Templates / Components) for jumping to any other document — shared by `TemplateModeControl` and `VisualComponentModeControl` |
| `TemplateModeControl.tsx`       | Floating control shown while editing a template: document switcher + preview-source selector |
| `VisualComponentModeControl.tsx`| Floating control shown while editing a Visual Component: "Back to page" exit + document switcher |

---

## Sidebars and panels

### Panel rail

42px-wide vertical strip on the far left. A short divider separates installed plugin panels from the built-in panels when both groups are present. Primary navigation panels sit in the top group; global workspace actions such as the AI assistant are pinned to the bottom group. Each button gets an automatic rail tint from its full panel identity, with repeats avoided inside the visible rail group, and opens a panel in the left sidebar, or in the [bottom drawer](#bottom-drawer) for plugin panels placed there. Implementation: `src/admin/pages/site/sidebars/PanelRail/PanelRail.module.css`.

In portrait viewports up to 760px wide, the Site, Content, Data and Media workspaces place the docked rail panel below the canvas. Closing it gives the canvas the full workspace height. Returning to a wider viewport restores the saved sidebar width.

The Explorer’s **Site** tab opens with the site name and its **Global head settings** gear, followed by collapsible Pages, Templates and Components branches. The **Code** tab uses the same tree for Styles and Scripts. In both tabs, each branch keeps its create actions visible while collapsed.

The primary rail group is, in order: **Explorer** (`database-solid` icon, `gold` accent — carried over from the standalone Layers rail button it replaced), **Framework**, **Selectors**, **Dependencies**. The AI assistant lives alone in the bottom global group. Read-only callers (Viewer / Client) see only the Explorer rail button — the structural Framework / Selectors / Dependencies panels and the agent are dropped from both the rail and their panel mounts.

### Left sidebar

Opens the rail-selected panel:

- `ExplorerPanel` — the consolidated navigation panel. One `<Panel>` shell hosting a top `SegmentedControl` with **Layers / Site / Code / Media** tabs (default **Layers**). Each tab renders the corresponding panel in its headerless `tab` variant — the ExplorerPanel shell owns the chrome (header + tabs + close):
  - **Layers** → `DomPanel` (layer tree of the current page). The search row has an **Insert module** button beside it that opens the shared `ModuleInserterDialog` via `useInsertInserterItem` — same command surface and selection-relative target resolution as the canvas `+` and toolbar `+ Add`. On phones, Layers shows and searches literal block text. Select a layer and tap **Move** to choose a sibling and place it before or after that sibling. A successful move closes Explorer and reveals the selected layer on the canvas. Undo restores its previous position.
  - **Site** → `SiteExplorerPanel` with `sectionGroup="site"` (Pages, Templates, Components — the renderable site structure).
  - **Code** → the SAME `SiteExplorerPanel` instance with `sectionGroup="code"` (Styles, Scripts — raw source files opened in the editor). Site and Code share one mount so they share one DnD scope + selection; two instances would each register `useDndMonitor` and double-handle every explorer drag.
  - **Media** → `MediaExplorerPanel` (quick media insert / asset library).
  - Active tab is held in `explorerPanelTab` (`uiSlice`, `'layers' | 'site' | 'code' | 'media'`) and persisted per-workspace via `siteEditorLayoutPersistence` (stored field `explorerPanelTab`).
- `FrameworkPanel` — site-level design tokens (the Core Framework) in one panel with **Overview / Colors / Type / Space** tabs. Its "Manage framework" button opens `FrameworkManagerDialog`, a declarative state picker (Full framework / Variables only / None) that reconciles the framework to the chosen target. Sits **above** Selectors in the rail.
- `SelectorsPanel` — CSS class library
- `DependenciesPanel` — npm registry browser + the site's `package.json`: search, package pages (README, versions, deps, advisories), install / remove, runtime-import issues. See [`features/dependencies.md`](features/dependencies.md).
- `PluginEditorPanel` — plugin-provided editor panels
- `AgentPanel` — AI assistant

Every built-in left-rail panel, including AI, can be undocked independently;
the active plugin panel follows the same host contract. An undocked panel stays open as its own draggable canvas window
while another rail item can open normally in the left sidebar. Its rail icon is
muted while detached, and the panel header can dock it back into the sidebar.
The shared `PanelModeButton` uses a picture-in-picture icon for **Undock to canvas**.
Each floating window has its own keyboard-accessible bottom-right resize handle
(arrow keys resize by 10px; Shift+arrow by 40px). Built-in panel modes, open
state, positions, and dimensions are persisted through
`siteEditorLayoutPersistence` / `workspaceLayoutStorage`.

The outer left-sidebar layout shell intentionally has no `z-index`, so it does
not trap floating descendants in a sidebar stacking context. Its docked panel
slot owns layer 85; individually undocked panel hosts participate directly in
the shared floating tier at 90. The AI Assistant is docked by default and uses
the same per-panel contract as Explorer, Framework, Selectors, and Dependencies.
Properties follows the equivalent independent floating-window interaction
contract on the right.

### Bottom drawer

`src/admin/pages/site/sidebars/BottomDrawer/BottomDrawer.tsx`. Plugin panels
registered with `placement: 'bottom'` open side by side below the canvas. Their
rail buttons open and close them one by one, without touching the left sidebar;
with none open the drawer is not rendered and the canvas keeps its full height.
Changing the selection never opens or closes it, so the canvas doesn't move
under the pointer. Drag the top edge (or use the arrow keys on it) to resize the drawer, and the
line between two panels to give one more room than the other; double-click the
line to share the space equally again. The open panels (`openBottomPanelIds`),
height (`bottomDrawerHeight`) and width shares (`bottomPanelWeights`, flex
weights) live in `bottomDrawerSlice` and persist with the site layout.

### Right sidebar (`RightSidebar`)

`src/admin/pages/site/sidebars/RightSidebar/RightSidebar.tsx`. Accepts a `mode` prop (`'site' | 'hidden'`):

- `'site'` — expands when a node or class is selected AND the panel is docked AND not collapsed. Determined by `selectRightSidebarExpanded` (`src/admin/pages/site/store/store.ts`).
- `'hidden'` — always collapsed (site viewer; no `pages.draft.save` capability).

`isExpanded` is derived from synchronous editor store state only — never from async prop availability. This means the sidebar lands at its final width on the very first render with no transition.

Property controls are driven by the selected node's module schema (`src/core/module-engine/`).

At the top of the Properties Panel, the selector picker is the single entry point for CSS rules that affect the selected element. Assigned class rules render as removable `TagPill` chips and are stored on `node.classIds`; matching ambient rules render as non-removable `TagPill` chips because they apply by selector matching, not assignment. Ambient rules that match only through a universal subject (`*`, `body.x *`, `*::before`) never render as pills — they style every element in their scope and stay reachable through the dropdown and the Selectors panel instead. The dropdown searches both class rules and ambient selectors, is capped to the picker width budget, and ellipsizes long selector labels instead of expanding across the editor. Ambient rows that do not match the selected canvas element stay visible but disabled with the mismatch reason, and selector-shaped input such as `.hero .title`, `h1`, or `a:hover` creates an ambient rule instead of a class.

The Framework panel's **Type** tab stores Google/custom font assets and editable font tokens together under `site.settings.fonts`. Installed font assets own the self-hosted `@font-face` files; font tokens own the builder-facing variables such as `--font-heading`, the assigned font asset, and the fallback stack. New sites start with the three role tokens `--font-heading`, `--font-body` and `--font-mono` as system-font fallbacks, and the "Manage framework" dialog adds any of them a site lacks (see [site-shell.md](features/site-shell.md) → font role tokens); the new-token dialog pre-fills the first missing role name. The property-panel `font-family` control is a rich picker: token rows write `var(--font-heading)` so the selected node or class keeps following future token swaps, direct font rows write a concrete family stack as an escape hatch, and the text input still accepts manual values.

When the user clicks a rule in the Selectors Panel, the Properties Panel switches to **selector-editing mode** — the body shows style controls for that rule directly, and the header renders `SelectorHeader` with the rule's CSS selector, an inline rename input, and a delete button. The delete and rename actions are only shown for non-generated rules and require `site.style.edit`.

When an eligible node is selected on a page canvas (not root, not already a ref, not inside VC mode), a **Componentize** button (`ConvertToComponentButton`) appears next to the class picker. Clicking it, or triggering `openComponentizeEditor(nodeId)` from the layer context menu, opens an inline name-input strip and, on confirmation, calls `convertNodeToComponent(nodeId, name)` to extract the subtree into a new Visual Component. Full details: [`docs/features/visual-components.md`](features/visual-components.md) → "Componentizing existing page content".

The Properties panel uses the same section editor for inline and selector styles. The rail follows the section order: Position, Size, Layout, Spacing, Styles, Typography, Effects, Transforms and Interaction. For text elements, Typography follows Position. Size pairs each dimension with its sizing mode; the ratio lock updates both numeric dimensions in one edit when their units match. Spacing edits each side of the margin and padding bands. On phones, Properties fills the workspace and the Section picker jumps to a style category. Margin and Padding each have four labeled fields. Phone inspector rows, form actions and canvas notch buttons share the medium control height. The spacing labels are part of the fields’ tap targets. **Back to canvas** commits the focused field and returns focus to the canvas with the block still selected. Returning to a wider viewport restores the preferred docked or floating inspector. Styles groups visibility, opacity, backgrounds, overflow and borders. For numeric inspector fields, drag horizontally or use the arrow buttons or Up/Down keys. Shift multiplies the step by ten. Scrubbing previews the change on the canvas as you drag, commits once on release, preserves the CSS unit and leaves token references and expressions editable as text. Fill supports solid colors and linear, radial and conic gradients. Editing a gradient preserves the other background layers. Gradients with custom positions or unresolved color stops open as authored CSS. The Fill, text, border and shadow pickers share Framework colors. **Save to Framework** creates an ordinary Framework color token and binds a solid field to its CSS variable. In a gradient, saving a color or choosing an existing token binds only the selected stop. Moving that stop preserves the reference; editing its color directly replaces the reference with a literal. The picker and canvas edit the first gradient in a layered background and preserve its sibling images. Linear gradients have draggable canvas stops and an angle handle. Gradients with custom geometry or stops outside the visual controls remain editable as CSS. Border opens a side editor for width, style, and color. Radius supports linked and individual corners, including dragging on the canvas. The Effects menu adds drop shadows, inner shadows, layer blur and background blur. Use a section’s **+** for additional properties. Stored and inherited values remain visible, and the search field below the scrolling list reveals matching properties. Attributes and conditional Visibility retain their own tabs.

### Sidebar motion model

Both sidebars animate open/close with `transition: flex-basis 180ms ease, width 180ms ease` (disabled under `prefers-reduced-motion: reduce`). The implementation uses a **two-variable pattern** to prevent content reflow during animation:

| CSS variable | Value when closed | Value when open | Used for |
|---|---|---|---|
| `--left-sidebar-panel-width` | `0px` | saved panel width | Sidebar `flex-basis` / `width` (drives the animation) |
| `--left-sidebar-panel-layout-width` | saved panel width | saved panel width | Panel slot `width` (stays constant; prevents reflow) |
| `--right-sidebar-panel-width` | `0px` | saved panel width | Sidebar `flex-basis` / `width` |
| `--right-sidebar-panel-layout-width` | saved panel width | saved panel width | Panel slot `width` |

The sidebar shell expands/collapses by animating `--*-panel-width`. The panel slot always stays at `--*-panel-layout-width` so text and controls inside it do not reflow during the animation.

**No transition fires on cold load.** `restoreStoredEditorLayout` is called at module-evaluation time in `store.ts` — before the first React render — so the store already has the persisted sidebar widths when the component tree mounts. Because there is no state delta to animate, the CSS transition is silent on cold loads and only fires when the user explicitly opens or closes a panel.

`SidebarResizeHandle` (`src/admin/shared/SidebarResizeHandle/SidebarResizeHandle.tsx`) is the drag-and-keyboard handle shared by every sidebar instance. It sets `cssVariable` directly on the target element during drag (for smooth live feedback) and only calls `onResize` on pointer-up to commit the change to the store and to `localStorage` via `writeWorkspaceLayout`.

---

## Toolbar

`src/admin/pages/site/toolbar/`:

- `PublishButton`, `PublishActionGroup` — publish current site / page. When the site opens, the button asks the server once whether the draft equals the published version, and only after the first collab sync (`whenCollabWritable`): that sync replaces `site` without an edit, and any later change of `site` returns the button from Published to Publish. The status endpoint flushes the collab relay first, so an edit made just before a reload counts. The status compares the draft only, so the menu offers "Publish again" in the Published state, for plugin changes and Instatic updates that reach baked pages with the next publish
- `SettingsButton` — opens the Settings modal (see below)
- `ZoomControls` — canvas zoom
- `ModulePickerDropdown` — opens the module inserter modal
- `OpenLivePageButton` (`src/admin/shared/OpenLivePageButton/`) — toolbar icon (always visible, not Site-editor-only) that opens the live site in a new tab. Target URL is read from `adminUi.activeLivePath`: active document's public path when an editor is open, site root (`/`) otherwise. Tooltip changes between "Open live page" (active path) and "Open live site" (null). Component stays outside `src/admin/pages/site/` so it mounts on every admin route without touching the editor graph.

**Global trailer.** `Toolbar.tsx` renders a fixed trailer at the right end of every admin route, regardless of which layout mounted it or what the caller passes in `rightSlot`: `SettingsButton` → `OpenLivePageButton` → `AccountMenuButton`. These are not layout- or page-owned — the settings cog, live-page link, and account menu are identical everywhere, the same way the left nav is. `SettingsButton` reads only the tiny `adminUi` store, so hosting it in the shell keeps the editor toolchain out of the lightweight admin bundles. Layouts use `rightSlot` only for surface-specific controls *before* the trailer (e.g. `ZoomControls` + `PublishButton` on the Site editor, the Uploads toggle on Media); pages must never inject their own `SettingsButton`.

### Settings modal

`src/admin/modals/Settings/SettingsModal.tsx`. Shares the visual language of the Spotlight palette and Module Inserter: a direct-token panel shell, `--bg-surface-2` rail with categorical accent icon chips, accent-bar section header, card-group rows (`--bg-surface-2` fills, `--panel-radius` corners, 1px gaps showing the darker panel surface through) for section content, and an Esc keycap affordance. Backdrop click and Esc both close — there is no dedicated close button.

The rail footer, below the Esc keycap, shows the running release as `Instatic v<version>` (`INSTATIC_VERSION` from `@core/version`, read from `package.json` at build time). The footer is hidden on narrow screens, and the label with it.

**Sections** (rail nav, four entries):

| Section       | What it contains                                                             |
|---------------|------------------------------------------------------------------------------|
| General       | Site name, meta title, meta description, language, favicon                   |
| Shortcuts     | Auto-rendered keyboard shortcut reference from the keybindings registry       |
| Publishing    | Self-hosted runtime info + framework CSS tree-shaking toggle                 |
| Preferences   | Catalog-driven editor preferences (auto-rendered from `PREFERENCE_CATALOG`)  |

Site-specific controls that were previously sections of this modal (Pages roster, Breakpoints/Viewports, Conditions) now live in their dedicated surfaces: the Site Explorer panel and `CanvasContextSelector` (unified condition axis).

**State bridge**: settings modal open/close state is mirrored between two stores. `adminUi` (`src/admin/state/adminUi.ts`) is the source the modal reads — this lets `SettingsButton` work on non-editor admin pages without pulling in the editor store. `settingsSlice` in the editor store mirrors that state via `bindSettingsBridgeStoreApi` so editor-side consumers (spotlight commands, tests) can open/navigate settings without knowing about `adminUi`. A re-entrance guard (`bridgeReentrancyGuard`) prevents the two-way sync from looping.

**Data source — `useSiteSettingsController`** (`src/admin/modals/Settings/useSiteSettingsController.ts`): the General and Publishing sections edit fields of the persisted `SiteDocument` (`name`, `settings.*`, framework preferences), but where that document lives depends on the route. The modal is global, so a section cannot just read the editor store — that store is only hydrated on the Site editor (`AdminCanvasLayout`). The controller hides the split behind one uniform shape:

- **Site editor** (editor store holds the live document): delegate to the editor-store mutations. Settings edits ride the collab write path alongside page-tree edits — streamed live to every peer and persisted by the server relay.
- **Every other admin page** (no in-memory draft): a standalone Zustand store loads the document once via `cmsAdapter`, edits a local copy, and persists immediately with a shell-only `saveSite` (empty dirty sets, so pages / components / layouts are left untouched). After each save it refreshes the `adminUi` site summary and fires `CMS_SITE_RELOAD_EVENT` so the toolbar brand and `useSiteSummary` re-sync. There is no Save button on those pages, so writes commit on blur / toggle. The loaded copy is not kept forever: any **other** `CMS_SITE_RELOAD_EVENT` (site import, plugin install, data-workspace writes to site tables — also one arriving while the first load is in flight) marks it `stale`, and the next render of a section refetches it after pending saves have settled (immediately when the modal is open). A load whose fetch started before a save discards its response and fetches again, so it can never roll back that save or its shell conflict base (`saveGeneration`). General text fields reset their local input value when the corresponding persisted value changes, so the refreshed document also reaches the visible controls.

Because the controller is imported only by the lazy section components, the editor-store import it carries stays inside the `SettingsModal` chunk and never enters the eager graph of the lightweight layouts. This is what makes the modal *actually* global — before it, General and Publishing rendered a permanent skeleton anywhere outside the Site editor.

`CanvasNotch` (`src/admin/pages/site/canvas/CanvasNotch.tsx`) owns the canvas-local insertion chrome. Its quick insert buttons are resolved from each admin's server-side `module-inserter` user preference; the default favorites are Container, Text, and Image. The full module inserter is the management surface for those favorites, so any insertable module, layout preset, or Visual Component can be pinned into the notch without adding a separate settings panel. In Visual Component mode, `CanvasRoot` mounts `VisualComponentModeControl` below the notch so the current component name, rename action, and page-return action stay attached to the canvas rather than the global toolbar. In live mode the notch accepts a `peek` prop — it parks above the top edge (clipped by `overflow:hidden`) and rolls down on hover/`:focus-within` so it does not overlay the page header; a slim `peekHandle` strip remains as the hover target.

### Module Inserter

`src/admin/pages/site/module-picker/` has two insertion surfaces:

- `ModuleInserterDialog` — the full modal (category rail, search, grid/list view, wireframe previews, recents, drag-to-canvas insertion). The canvas notch and toolbar (`ModulePickerDropdown`), selection toolbar (`CanvasInsertModuleButton`) and Layers panel open it. All share `useInsertInserterItem` (`src/admin/pages/site/hooks/useInsertInserterItem.ts`), so target resolution and dispatch are identical across these entry points.
- DOM-panel context menus keep the compact `ModulePicker` inside `ContextMenuSubmenu`; those flows need a small anchored submenu rather than the full modal.

Data sources:

- **Modules:** `registry.list()` filtered by the same editor insertion rules as the compact picker (`base.body`, `base.visual-component-ref`, and `base.slot-instance` hidden; `base.slot-outlet` only in Visual Component mode).
- **Layouts:** a single source — user-saved layouts from `site.layouts` (see "Saved layouts" below), which persist as `data_rows` (table_id `layouts`). There are no code-defined presets; any built-ins we ship later are seeded rows in that same table, indistinguishable from a user save.
- **Components:** `site.visualComponents`.
- **Recent:** per-browser local state in `instatic-module-inserter-v1`, validated with TypeBox before use.
- **Favorites:** per-user server state in `user_preferences` key `module-inserter`, validated with TypeBox by `src/core/persistence/userPreferences.ts` and used by `CanvasNotch`.

On phones, the full picker opens in list view with labeled categories and leaves the keyboard closed until Search receives focus. Swiping browses results. Tapping a result selects the inserted block and returns focus to the canvas. If the insertion is offscreen, the editor pans the active frame to show it. Phone and desktop grid/list choices are stored separately.

The modal uses the tile-card pattern from `docs/design.md`: `--bg-surface` parent, 1px grid gap, `--bg-surface-2` tiles, `--card-radius`, categorical accents via `data-accent`, and an achromatic `--focus-ring` selection state. Wireframe image regions reuse `--canvas-placeholder-bg`.

### Saved layouts

Right-clicking a layer (DOM panel or canvas) offers **Save as layout…** — page mode only, disabled with an inline reason on the page root. The action opens `LayoutNameDialog` (`src/admin/pages/site/dialogs/`), then `saveNodeAsLayout` captures the node + its whole subtree **and every referenced style rule** into a `SavedLayout` (`@core/layouts`) on `site.layouts`. The snapshot shape deliberately mirrors the clipboard payload, and both flows share one engine (`@site/store/subtreeSnapshot`): collecting a subtree + its classes, and restoring a snapshot with fresh node ids, scoped classes cloned with remapped `scope.nodeId`, framework classes re-matched by name, and regular classes reused-or-reimported. Inserting a saved layout therefore reproduces the original selection exactly, the same way paste would. Layouts are same-site snapshots that match regular classes by id; to move a section between sites use a fragment ([`features/fragments.md`](features/fragments.md)), which matches classes, components and tokens by name and brings the rules, tokens, tables and media they need.

Saved layouts persist as rows in the `layouts` system table (`savedLayoutFromRow` / `savedLayoutToCells` in `@core/data/layoutFromRow`) through the same transactional site-document save as pages and components (`PUT /admin/api/cms/site-document`, dirty-tracked per layout id with explicit deleted-layout ids). Plugins can ship layouts too — `definePack({ layouts: [{ id, name, html, css? }] })` entries are authored as clean HTML (+ CSS) and compiled to snapshot form at plugin build time (`compilePackLayout`, using the same HTML-import pipeline as "Paste HTML here…"); they install into the same table with ids namespaced `<pluginId>/<id>` and are replaced on pack re-sync (see [`docs/features/plugin-system.md`](features/plugin-system.md)). The inserter's Layouts section groups them accordingly: the user's **Saved** layouts first, then one group per plugin labelled with the plugin's display name (`composeLayoutsSection` + `pluginRuntime.getPluginName`). In the inserter, snapshot-borne hazards disable items inline instead of failing on click: a snapshot carrying a `base.outlet` follows the outlet module's own placement rules, and in VC mode a snapshot whose component refs would create a dependency cycle is disabled. Refs to since-deleted Visual Components are stripped at insertion time. Right-clicking a saved layout in the inserter offers Rename… (closes the inserter and reopens `LayoutNameDialog`) and Delete (immediate — it's an undoable site mutation — confirmed via toast).

---

## Spotlight (Cmd+K palette)

`src/admin/spotlight/` is the command palette. Mounted by `<SpotlightRoot>` in `AuthenticatedAdmin`, so it's available from every workspace.

Architecture:

- **`commandRegistry`** — central registry of built-in commands (`builtinCommands.ts`) plus plugin-registered commands.
- **`providers/`** — async providers that produce search hits (pages, components, media, etc.).
- **`scopes/`** — UI affordance for narrowing the palette to a single domain.
- **`matcher.ts`** — fuzzy-match scoring.
- **`recentStore.ts`** — recently-used hits.
- **`keybindings.ts`** — declarative keybinding registry.
- **`state.ts`, `stateHandlers.ts`** — palette state machine.

**Insert fragment from file…** (`editor.insertFragment`, `commands/fragments.ts`) opens `InsertFragmentModal` (`src/admin/modals/InsertFragment/`), lazily mounted by `AdminCanvasEditorBody` while `insertFragmentModalOpen`; see [`features/fragments.md`](features/fragments.md).

The palette is wired so that **plugin-registered commands work the same as built-in ones**. Spotlight is the editor's keyboard surface.

---

## Plugin host

Two folders carry the plugin frontend:

- **`src/admin/plugin-host-hooks/`** — React hooks exposed to plugins via `globalThis.__instatic` (set up by `installPluginRuntime()` in `AuthenticatedAdmin`).
- **`src/admin/plugin-host-ui/`** — UI primitives plugins call to render dashboard / panel / page surfaces.

Plugin canvas modules render inside the canvas iframe like any other module. Plugin admin pages mount at `/admin/plugins/:pluginId/:pageId` via the `pluginPage` workspace.

See [docs/features/plugin-system.md](features/plugin-system.md) for the plugin SDK surface and lifecycle.

---

## Styling

- **CSS Modules only.** `Component.module.css` next to `Component.tsx`. Gated by `noTailwindUtilities.test.ts`.
- **Tokens from `src/styles/globals.css`** — no hardcoded hex / rgb / hsl in admin or ui CSS modules, and no hardcoded pixel font sizes or spacing for admin chrome. Gated by `css-token-policy.test.ts`, `admin-typography-token-policy.test.ts`, and `admin-spacing-token-policy.test.ts`.
- **UI primitives from `src/ui/components/`** — see [docs/design.md](design.md) for the full catalog.
- **In-house `cn`** from `@ui/cn` — no `clsx`, `tailwind-merge`, `cva`, `@radix-ui/*`. Gated by `no-tailwind-deps.test.ts`.

---

## Adding a new workspace

1. Add the section name to the `AdminWorkspace` union in `src/admin/workspace.ts`.
2. Add `canAccessWorkspace` and `workspacePath` arms in `src/admin/access.ts`.
3. Add a `<Route>` in `src/admin/router.tsx` and a `<AdminEntry section="X">`.
4. Add a `prewarmedLazy(...)` import in `src/admin/AuthenticatedAdmin.tsx` and append the new page to the `ALL_WORKSPACE_PAGES` array so the idle-callback scheduler pre-warms it after first paint.
5. Create `src/admin/pages/<workspace>/<Workspace>Page.tsx` with a named export.
6. Add the workspace to `AdminSectionNavigation`.

## Adding a new editor mutation

1. Add the function to `src/core/page-tree/mutations.ts` — must take a `NodeTree<TNode>` and operate generically.
2. Add a one-liner store action in `src/admin/pages/site/store/slices/site/nodeActions.ts` that calls `mutateActiveTree(tree => yourMutation(tree, ...))`.
3. Do **not** branch on `kind === 'visualComponent'` in the store action. Gated.

## Adding a new property control

1. Create the control component in `src/admin/pages/site/property-controls/<Control>.tsx`.
2. Bind it to a node prop via the module's schema (`src/core/module-engine/`).
3. Use existing UI primitives (`Input`, `Select`, `Switch`, `ColorInput`, etc.).
4. If the control needs token-aware autocomplete (resolving framework variables like `var(--space-md)` from a typed step label), use `TokenAwareInput` from `@site/property-controls/TokenAwareInput` — pass a `tokens` array from `useSpacingTokens()` or `useTypographyTokens()` in `tokenUtils.ts`. The component handles suggestion filtering, commit-on-Enter/Tab/blur, live-preview-on-hover (gated by the `hoverPreview` editor preference), and the Suggested/All dropdown sections. For narrow overlaid inputs (like spacing box sides), use `fieldSize="xs"`, `overlay`, and `tooltipOnOverflow`.
5. Number-backed CSS controls rendered through `ClassPropertyRow` keep the user's focused text in a lexical draft. `src/admin/pages/site/panels/PropertiesPanel/ClassPropertyRow.tsx` persists only finite numbers, so transient input such as `0.` or `-` remains typeable without entering `CSSPropertyBag`; blur restores the canonical stored value.

## Adding a new spotlight command

1. Built-in command → append to `src/admin/spotlight/builtinCommands.ts`.
2. Plugin command → register via the SDK at plugin activation.
3. If the command needs async data, write a provider in `spotlight/providers/`.

---

## Related

- [docs/architecture.md](architecture.md) — system overview
- [docs/server.md](server.md) — what the server does
- [docs/design.md](design.md) — visual design system
- [docs/features/plugin-system.md](features/plugin-system.md) — plugin SDK and lifecycle
- [docs/reference/page-tree.md](reference/page-tree.md) — the `NodeTree` primitive
- [docs/reference/ui-primitives.md](reference/ui-primitives.md) — UI primitive usage
- Source-of-truth files:
  - `src/admin/main.tsx` — React root mount
  - `src/admin/AuthenticatedAdmin.tsx` — post-login shell + prewarmedLazy scheduler
  - `src/admin/lib/prewarmedLazy.ts` — React.lazy alternative with explicit preload + sync fast-path
  - `src/admin/state/adminUi.ts` — cross-shell Zustand store (settings modal, site-import modal, site name/favicon, activeLivePath)
  - `src/admin/state/workspaceLayout.ts` — Content/Data/Media canvas chrome layout store
  - `src/admin/state/workspaceLayoutStorage.ts` — per-workspace layout persistence and floating panel positions
  - `src/admin/state/useWorkspaceLayoutPersistence.ts` — non-site workspace layout persistence hook
  - `src/admin/shared/OpenLivePageButton/OpenLivePageButton.tsx` — toolbar "Open live page" icon button
  - `src/admin/pages/site/hooks/useActiveLivePath.ts` — resolves `activeLivePath` for the Site editor (including template → previewed page/post mapping)
  - `src/admin/modals/Settings/SettingsModal.tsx` — settings modal (4 sections: General, Shortcuts, Publishing, Preferences)
  - `src/admin/modals/Settings/useSiteSettingsController.ts` — uniform site-settings source for General/Publishing (editor draft on the Site editor, `cmsAdapter` everywhere else)
  - `src/admin/pages/site/store/slices/settingsSlice.ts` — settings modal state + adminUi bridge
  - `src/admin/state/useSiteSummary.ts` — lightweight site name/favicon fetch for non-editor layouts
  - `src/admin/layouts/AdminPageLayout/AdminPageLayout.tsx` — lightweight non-editor shell
  - `src/admin/layouts/AdminWorkspaceCanvasLayout/AdminWorkspaceCanvasLayout.tsx` — canvas shell for Content/Data/Media
  - `src/admin/router.tsx` — route table
  - `src/admin/lib/routing/` — in-house router
  - `src/admin/pages/site/SitePage.tsx` — Site route mount
  - `src/admin/layouts/AdminCanvasLayout/AdminCanvasEditorBody.tsx` — post-paint editor body
  - `src/admin/pages/site/store/store.ts` — editor store assembly
  - `src/admin/pages/site/layout/siteEditorLayoutPersistence.ts` — Site editor layout persistence mapping
  - `src/admin/pages/site/store/slices/site/helpers.ts` — `mutateActiveTree`, `resolveActiveTreeTarget`
  - `src/admin/pages/site/store/slices/site/nodeActions.ts` — tree mutation actions that call `mutateActiveTree`
  - `src/admin/pages/site/canvas/CanvasRoot.tsx` — canvas mount
  - `src/admin/spotlight/SpotlightRoot.tsx` — Cmd+K palette
  - `src/admin/pages/site/panels/PropertiesPanel/PropertiesPanelBody.tsx` — branch router for selector, multi-select, VC, and selected-node inspector surfaces; owns the node-level Styles/Attributes/Visibility switch (Visibility holds `ShowWhenControl` and `ShowIfControl`; its tab shows a dot while the node has a show-when rule or a show-if condition)
  - `src/admin/pages/site/panels/PropertiesPanel/ClassPicker.tsx` — unified selector picker UI (entry point: pill strip, input, creation flow)
  - `src/admin/pages/site/panels/PropertiesPanel/HtmlAttributesPanel.tsx` — selected-node Attributes view for editing safe `props.htmlAttributes`
  - `src/admin/pages/site/panels/PropertiesPanel/htmlAttributesModel.ts` — pure row normalization, validation, and dirty-key helpers for the Attributes view
  - `src/admin/pages/site/panels/PropertiesPanel/classPickerUiState.ts` — reducer + action types for the picker's local UI state (`query`, `showSuggestions`, `contextMenu`, `renameTarget`, `highlightedIndex`)
  - `src/admin/pages/site/panels/PropertiesPanel/useClassPickerDerivedState.ts` — hook that derives selector model, suggestions, and keyboard-nav indices from store state; exports `cssAttrSelectorValue`
  - `src/admin/pages/site/panels/PropertiesPanel/ClassPillContextMenu.tsx` — context menu portal for class pill right-click / keyboard-menu actions
  - `src/admin/pages/site/panels/PropertiesPanel/ClassRenameDialog.tsx` — rename dialog for class selectors
  - `src/admin/pages/site/panels/PropertiesPanel/selectorPickerModel.ts` — selector picker derivation model (`deriveSelectorPickerModel`)
  - `src/core/page-tree/styleRule.ts` — selector creation classifier (`classifySelectorCreateInput`) shared by the Properties picker and Selectors panel
  - `src/admin/pages/site/panels/ExplorerPanel/ExplorerPanel.tsx` — consolidated navigation panel (Layers / Site / Code / Media tabs); owns the shell + `SegmentedControl`, renders DomPanel / SiteExplorerPanel (one instance for both Site+Code tabs via `sectionGroup`) / MediaExplorerPanel in their headerless `tab` variant
  - `src/admin/pages/site/panels/SiteExplorerPanel/SiteExplorerPanel.tsx` — site explorer panel mount (the Explorer panel's **Pages** tab body)
  - `src/admin/pages/site/panels/SiteExplorerPanel/SiteExplorerTreeSection.tsx` — generic tree section renderer used by all explorer categories
  - `src/admin/pages/site/panels/SiteExplorerPanel/siteExplorerModel.ts` — `buildSiteExplorerTreeSection` (placement arrays → typed tree model)
  - `src/admin/pages/site/panels/SiteExplorerPanel/useSiteExplorerDnd.ts` — DnD monitor for explorer organization drag-and-drop
  - `src/admin/pages/site/store/slices/site/explorerActions.ts` — 6 explorer store actions wired to `mutateSite`
  - `src/admin/pages/site/hooks/useInsertInserterItem.ts` — shared `onInsertItem` handler for `ModuleInserterDialog` (toolbar `+` and canvas selection toolbar both use it)
  - `src/admin/pages/site/property-controls/DynamicBindingControl/` — binding affordance + single-pane picker popover. `PropertyControlRenderer` builds each control through `renderControl(labelAction)`; the unbound affordance is handed in as `labelAction` and lands in the control's own label row (`ControlRow`'s `labelAction` slot, revealed on row hover / focus), so it never covers a control and edges stay aligned whether a prop is bindable or not; `cache.ts` holds the DataMeta fetch + module-level cache
  - `src/admin/pages/site/property-controls/TokenAwareInput.tsx` — shared token-autocomplete input primitive (suggestion filtering, commit, live preview, Suggested/All dropdown)
  - `src/admin/pages/site/property-controls/tokenUtils.ts` — `Token` shape, `useSpacingTokens`, `useTypographyTokens` hooks, and pure helpers (`resolveTokenValue`, `displayTokenValue`, `looksLikeDirectValue`, `isLivePreviewable`)
- Gate tests:
  - `src/__tests__/architecture/admin-router-usage.test.ts`
  - `src/__tests__/architecture/admin-startup-imports.test.ts` — pre-auth code must not import the full `@core/persistence` barrel
  - `src/__tests__/architecture/bundle-size-budgets.test.ts` — per-chunk byte budgets (AdminPageLayout, AdminWorkspaceCanvasLayout, SitePage, AdminCanvasEditorBody, ContentPage, …)
  - `src/__tests__/architecture/site-editor-shell-lazy-body.test.ts` — keeps the real Site shell separate from the heavy editor body
  - `src/__tests__/architecture/no-vc-mode-branches-in-mutations.test.ts`
  - `src/__tests__/architecture/centralized-site-mutation-history.test.ts`
  - `src/__tests__/architecture/canvasFastRefreshBoundaries.test.ts`
  - `src/__tests__/architecture/canvas-aware-selectors.test.ts`
  - `src/__tests__/architecture/spotlight-no-direct-store-mutation.test.ts`
  - `src/__tests__/architecture/keybindings-registry-single-source.test.ts`
