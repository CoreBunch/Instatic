# Dashboard

The Dashboard workspace at `/admin/dashboard` — the admin home. A configurable 12-column tile grid of widgets, a personalized greeting, the onboarding panel, and a block library for adding widgets in customize mode.

The Dashboard is the **canonical implementation** of the borderless-tile-card pattern: borderless cards on a darker parent surface with a 1px grid gap (`--gap: 1px` → `16px` during customize mode), 16px radius, surface-tone hover. See [docs/design.md](../design.md) for the design principle.

---

## TL;DR

- Page entrypoint: `src/admin/pages/dashboard/DashboardPage.tsx`.
- Grid: `DashboardGrid`, 12 columns × 70px row track. Every cell has an explicit column and row; the grid has no auto-flow, so gaps the user leaves stay.
- Widget registry: `dashboardWidgetRegistry` singleton in `src/core/dashboard/registry.ts`. First-party widgets register on mount; plugins with `dashboard.widgets.register` contribute more.
- Widgets are draggable (move) and resizable (column / row span). Drop targets and resize previews use `--accent-3` for the dashed indicator.
- Customize mode: dashed outline + bottom-docked `<BlockLibrary>` of unused widgets. Toggled by the "Customize" button above the grid.
- Layout persists per-user via `useDashboardLayout(canShow)` (server-side `user_preferences`). The default layout is built per viewer by `buildDefaultItems(canShow)`.
- `canSeeDashboardWidget(user, id)` in `src/admin/pages/dashboard/widgets/index.ts` hides a first-party tile, on the grid and in the block library, when the user lacks the capability its data needs.
- Most widgets load from `/admin/api/cms/dashboard/<domain>` via `handleDashboardRoutes`. Publishing status and AI usage reuse the publish status and AI audit endpoints.
- Every data hook in `hooks/useDashboardStats.ts` returns `{ data, loading, error, refresh }`. A failed read shows `WidgetLoadError` and a Retry header action, not a skeleton.
- The page header carries the greeting and one action, "Open site editor", shown only to users who can open the Site workspace.

---

## Where the code lives

```text
src/admin/pages/dashboard/
├── DashboardPage.tsx            — page entrypoint, DndContext, header + grid + library
├── DashboardPage.module.css
├── widgetIcons.ts               — icon lookup helper for widget identity
├── components/
│   ├── DashboardGrid.tsx        — 12-column grid, resize handles, drop preview
│   ├── DashboardGrid.module.css — the 1px-gap pattern + customize-mode transitions
│   ├── BlockLibrary.tsx         — bottom-docked dock of unused widgets in customize mode
│   ├── BlockLibrary.module.css
│   ├── OnboardingPanel.tsx      — first-run setup checklist
│   ├── OnboardingPanel.module.css
│   ├── LiquidProgressRing.tsx   — animated liquid-filled ring (onboarding completion)
│   └── LiquidProgressRing.module.css
├── hooks/
│   ├── useDashboardLayout.ts    — layout state (positions / sizes), default layout, snap + collision math
│   ├── useDashboardStats.ts     — per-widget CMS dashboard endpoint hooks
│   ├── useDashboardWidgets.ts   — subscribes to the live widget registry
│   └── useOnboardingState.ts    — onboarding step facts + canRunOnboarding()
└── widgets/                     — first-party widgets (each is a DashboardWidgetDefinition)
    ├── ActivityWidget.tsx
    ├── AiUsageWidget.tsx
    ├── DomainWidget.tsx
    ├── MediaWidget.tsx
    ├── PagesWidget.tsx
    ├── PluginsWidget.tsx
    ├── PostsWidget.tsx
    ├── PublishLineupWidget.tsx
    ├── PublishingStatusWidget.tsx
    ├── StorageWidget.tsx
    ├── WidgetLoadError.tsx      — shared failed-read message + WidgetRetry()
    ├── widgets.module.css       — widget-shared CSS
    └── index.ts                 — registerFirstPartyDashboardWidgets(), canSeeDashboardWidget()

src/core/dashboard/
├── types.ts                     — DashboardWidgetDefinition, DashboardWidgetSize, ...
├── registry.ts                  — DashboardWidgetRegistry singleton
└── iconLookup.ts                — icon helper used by widgets
```

---

## Grid layout

`DashboardGrid` is a 12-column CSS grid with a fixed row height. Each widget cell:

- `--col`, `--row` — explicit grid placement (persisted)
- `--span: <N>`: column span, any integer from `MIN_COLS` (3) to `MAX_COLS` (12)
- `--rows: <N>`: row span, any integer from `MIN_ROWS` (2) to `MAX_ROWS` (8)

```css
.gridLayout {
  --row-h: 70px;
  --gap:   var(--space-px);             /* var(--space-2xl) in customize mode */
  display:               grid;
  grid-template-columns: repeat(12, 1fr);
  grid-auto-rows:        var(--row-h);
  gap:                   var(--gap);
}
.cell {
  grid-column: var(--col) / span var(--span);
  grid-row:    var(--row) / span var(--rows);
  background:  transparent;             /* the widget body provides the surface */
}
```

The grid sets no `grid-auto-flow`. Each cell renders at the `col` / `row` stored in its `DashboardItem`, so widgets stay where they are placed and empty cells between them are kept.

### Loading and missing widgets

`DashboardPage` passes `gridDefinitions` to the grid. While `useDashboardLayout` is still loading the saved layout, `gridDefinitions` is an empty map, so every slot renders a skeleton and no widget mounts or fetches until the saved layout is known.

A layout entry whose widget is not registered keeps its slot as a skeleton, because plugin widgets register after mount. After `WIDGET_REGISTRATION_GRACE_MS` (8 s) a slot that still has no definition is hidden. It is filtered out of `visibleItems` only; the entry stays in the saved layout and the tile returns when its plugin registers the widget again. Entries the viewer may not see (`canSeeDashboardWidget`) are filtered out the same way.

### Customize mode

Customize mode widens the gap from `--space-px` to `--space-2xl`, animated via `transition: gap 220ms cubic-bezier(0.4, 0, 0.2, 1)`. The grid also gets a dashed sky-tinted outline (`--accent-3` at low alpha) as the affordance.

The transition works because CSS Grid's `gap` is natively animatable in shipping browsers; the columns are `1fr` so they auto-resize as the gap interpolates, and the cards reflow smoothly.

The floating customize bar (`FloatingActionBar` in `DashboardPage.tsx`) holds "Add block", "Reset layout" (`resetLayout()`), "Show setup guide" (`restoreOnboarding()`, shown only when the viewer passes `canRunOnboarding` and has dismissed the panel), and "Done".

### 1px gap pattern

Each widget body is `--bg-surface-2` (lighter); the parent is `--bg-surface` (darker). The 1px grid gap reveals the parent and reads as a borderless divider. Hover lifts the widget to `--bg-surface-3` — never recolor a border.

This is **the canonical implementation** of the tile-card pattern. Build any equivalent surface by reusing `Widget` (`src/ui/components/Widget/`), not by recreating the pattern.

---

## Widgets

Each widget is a `DashboardWidgetDefinition`:

```ts
interface DashboardWidgetDefinition {
  id:           string                          // 'storage', 'pages', 'activity', ...
  ownerId:      string                          // 'core' for first-party widgets
  name:         string                          // 'Storage', 'Pages', ...
  description:  string
  icon:         PixelArtIconComponent
  defaultSize:  DashboardWidgetSize             // initial column span
  tint:         DashboardWidgetTint             // 'mint' | 'lilac' | 'sky' | 'peach'
  render:       React.ComponentType<DashboardWidgetRendererProps>
}
```

| Size  | Columns |
|-------|---------|
| 3     | quarter |
| 4     | third   |
| 6     | half    |
| 8     | two-thirds |
| 12    | full    |

`DashboardWidgetSize` limits `defaultSize` only. Once a widget is on the grid, the resize handles set its span to any integer from 3 to 12.

`tint` maps to `mint` / `lilac` / `sky` / `peach`, which `Widget` turns into `--accent-1` through `--accent-4` for the title dot and chart accents. First-party widgets import pixel-art icon components directly. Plugin widgets use the SDK's `iconName` string, which the host resolves through `src/admin/pages/dashboard/widgetIcons.ts` before registering the same host definition.

### First-party widgets

| id         | Name              | Registry span | Default layout (all visible) | Tint  | Needs capability | Shows |
|------------|-------------------|---------------|------------------------------|-------|------------------|-------|
| `pages`    | Pages             | 3             | 3 × 3                        | lilac | none             | Published count, trailing-week delta, draft and scheduled counts |
| `posts`    | Posts             | 3             | 3 × 3                        | peach | none             | Total posts, category count, and 28-day bars |
| `media`    | Media             | 3             | 3 × 3                        | peach | `media.read`     | File count, total bytes, and latest thumbnails |
| `status`   | Publishing status | 3             | 3 × 3                        | mint  | `site.read`      | Publishing status, last publication, and unpublished site changes |
| `publish`  | Publish lineup    | 4             | 6 × 4                        | sky   | none             | Scheduled, recently published, and draft content rows |
| `activity` | Activity          | 4             | 6 × 4                        | peach | `audit.read`     | Recent audit-backed admin activity |
| `storage`  | Storage           | 6             | 4 × 3                        | sky   | `storage.elect`  | Total disk usage plus image/video/document/plugin/database breakdown |
| `plugins`  | Plugins           | 4             | 4 × 3                        | mint  | `plugins.read`   | One row per installed plugin with its state: Active, Off, or Error |
| `domain`   | Domain            | 3             | 4 × 3                        | sky   | none             | Configured public origin without its scheme, and whether it is HTTPS |
| `ai-usage` | AI usage          | 3             | Library only                 | lilac | `ai.audit.read`  | This-month AI spend, chats, top scope, and daily spend sparkline |

`Registry span` is the widget's `defaultSize`, used when the user adds it from the Block Library. `Default layout` is columns × rows from `DEFAULT_BANDS` in `useDashboardLayout.ts` for a viewer who can see every widget; see "Default layout" for how the bands adapt. `ai-usage` is first-party but starts in the Block Library, not on the default grid.

`Needs capability` is `WIDGET_CAPABILITY` in `src/admin/pages/dashboard/widgets/index.ts`, in addition to `dashboard.read`. It mirrors the server gates (`DASHBOARD_READERS`, the publish status endpoint, the AI audit endpoint). `canSeeDashboardWidget(user, id)` returns false when the user lacks the listed capability. `DashboardPage` applies it to the registry list (which feeds the grid and the Block Library), to the saved layout entries, and to the default layout, so a user is never shown a permission message where a tile should be. Plugin widgets have no entry and are always visible.

Each widget renderer composes the shared `<Widget>` primitive and receives only `{ span, editing }` from the grid. Data-backed widgets fetch through their own hook (`usePagesStats`, `useStorageStats`, `usePublishLineupStats`, ...), not through one aggregate dashboard request.

### Widget states

| State   | What the tile shows |
|---------|---------------------|
| Loading | `<Widget loading>` skeleton body while the hook's `loading` is true |
| Failed  | `<WidgetLoadError message={error} />` in the body and `WidgetRetry(error, editing, refresh)` as the header action. Both come from `widgets/WidgetLoadError.tsx`. The Retry button is hidden in customize mode |
| Empty   | One muted sentence using `.widgetHint` (or `.widgetFootHint` when it sits under a stat) from `widgets.module.css` |
| Loaded  | The widget's content, gated on `data` being present |

Empty-state copy: Media shows the file count and "Nothing uploaded yet."; Plugins shows "No plugins installed yet."; Activity and Publish lineup show a one-line hint. Lists in Activity and Publish lineup start at the top of the tile.

### Plugin-contributed widgets

A plugin with the `dashboard.widgets.register` permission can register widgets from its admin-window entrypoint via `api.dashboard.widgets.register(...)`. The widget's React `component` runs in the **admin app context** (not the QuickJS sandbox) — plugin server code runs sandboxed, but admin / dashboard widgets render in-process.

The host mounts plugin-owned widgets under the same `PluginContext` in the dashboard grid, Customize mode, and Block Library preview. Widget components can therefore use `usePluginContext`, `usePluginSettings`, `usePluginRoutes`, and other host hooks with the plugin's identity, grants, settings, and route scope intact.

Plugin-owned analytics tiles such as `visitors` or `top-pages` are plugin widgets, not first-party dashboard widgets. They are not seeded into the default layout; once a plugin registers them, users can add them from the Block Library and their saved layout references the plugin-owned id.

---

## Drag and drop

`DashboardPage` owns one `DndContext` so two surfaces share a single dnd-kit session:

1. **The grid** — registers itself as one droppable (`GRID_DROP_ID`). Each cell becomes a `useDraggable` "move" source identified by widget id.
2. **The BlockLibrary** — registers each preview tile as a `useDraggable` with id `library:<widgetId>`.

The page-level `onDragEnd` handler distinguishes the two:

```text
drag source                      → handler does
---------------------------------|----------------------
existing cell (widgetId)         → move widget to drop cell
library tile (library:<id>)      → add widget at drop cell, remove from library
```

### Drop preview

A translucent ghost (`.dropPreview`) tracks the proposed drop cell. Positioned absolutely (not as a grid item) so its `top`/`left`/`width`/`height` can transition smoothly across cells. CSS Grid's `grid-column-start` isn't transitionable in all browsers; pixel coordinates are the cross-browser path.

`resolveDropTarget` in `DashboardPage.tsx` computes the target for both the preview and the drop. When the snapped cell overlaps an existing widget, it scans down the same column to the first row where the widget fits, and the ghost shows there. `dropTarget` is `null`, and the ghost hidden, only when the pointer is not over the grid.

### Resize handles

Each cell has 4 edge handles + 1 corner handle. Hover the cell to fade them in; hover a handle to make it brighter. The center accent rail (`--accent-3`) is the visible affordance; the actual grab box extends 8–14px around the edge.

Edge handles resize column span (left / right) or row span (top / bottom). The corner handle resizes both axes simultaneously and wins over the overlapping edge handles.

```text
┌─────────────────────────┐
│  ┌── top ──┐            │
│  │         │            │
│ left      right         │
│  │         │            │
│  └─ bottom ┘     [↘]    │   ← corner handle
└─────────────────────────┘
```

Resize snaps to integer column / row deltas and clamps to `MIN_COLS`..`MAX_COLS` (3 to 12) and `MIN_ROWS`..`MAX_ROWS` (2 to 8). Any widget that then overlaps the resized one is pushed down (`resolveCollisions` in `useDashboardLayout.ts`). The row height comes from `GRID_ROW_HEIGHT` (70, mirrored by `--row-h` in the CSS). The gap is read from the rendered grid with `readDashboardGridGap(grid)`; `EDITING_GRID_GAP` (16) is the fallback when the grid cannot be measured.

---

## Layout persistence

`useDashboardLayout(canShow)` in `src/admin/pages/dashboard/hooks/useDashboardLayout.ts` is the source of truth for widget positions and sizes, the onboarding-dismissed flag, and the Block Library height. `canShow` is a `(widgetId: string) => boolean` predicate; `DashboardPage` passes `canSeeDashboardWidget` bound to the current user.

| Method                                  | Effect on the layout |
|-----------------------------------------|----------------------|
| `moveWidget(id, col, row)`              | Sets `col` / `row`. Rejected when the destination overlaps another widget |
| `resize(id, size)` / `resizeRows(id, rows)` | Sets the column or row span, then pushes overlapping widgets down |
| `addWidget(id, size, rows?, col?, row?)` | Appends a `DashboardItem`. Without a cell it lands below every existing widget |
| `removeWidget(id)`                      | Removes the item; the widget returns to the library |
| `resetLayout()`                         | Replaces `items` with `buildDefaultItems(canShow)` |
| `dismissOnboarding()` / `restoreOnboarding()` | Sets `onboardingDismissed` |
| `setLibraryHeight(px)`                  | Sets the clamped Block Library height |

The layout is persisted server-side in the `user_preferences` table under key `dashboard-layout`. The endpoint is `PUT /admin/api/cms/me/preferences/dashboard-layout` (handled by `handleUserPreferencesRoutes`).

This is **per-user, not per-site** — every user has their own dashboard arrangement.

Load and save:

1. On mount the hook holds the default layout and fetches the preference. `isLoading` is true until the fetch settles. A stored preference replaces the default; a missing one or a failed read keeps it.
2. Every layout change after the load schedules a debounced save (`SAVE_DEBOUNCE_MS`, 600 ms). Nothing is saved before the load settles.
3. On unmount a change still waiting on the debounce is saved immediately.

### Default layout

`buildDefaultItems(canShow)` builds the default from `DEFAULT_BANDS`:

| Band | Rows | Widgets |
|------|------|---------|
| 1    | 3    | `pages`, `posts`, `media`, `status` |
| 2    | 4    | `publish`, `activity` |
| 3    | 3    | `storage`, `plugins`, `domain` |

Each band is one horizontal strip. Widgets for which `canShow` returns false are dropped, the remaining widgets in the band share the 12 columns equally (`MAX_COLS / count`), and a band with no visible widget is skipped so the next band moves up. A viewer without `audit.read` gets `publish` at 12 columns in band 2. Keep every band at 1, 2, 3, or 4 widgets so the division stays whole.

---

## Stats endpoints

The dashboard fans out into **per-domain** endpoints under `/admin/api/cms/dashboard/<domain>`. Each widget owns one hook (`usePagesStats`, `useMediaStats`, `useStorageStats`, …) which hits exactly one endpoint, so widgets unblock independently and the slowest reader (Activity) never holds up the rest:

| Endpoint                    | Hook                     | Capability gate | Response shape (summary) |
|-----------------------------|--------------------------|-----------------|--------------------------|
| `/dashboard/pages`          | `usePagesStats`          | `dashboard.read` + content visibility | `{ total, published, drafts, scheduled, deltaPublishedThisWeek }` |
| `/dashboard/posts`          | `usePostsStats`          | `dashboard.read` + content visibility | `{ total, categories, scheduled, daily28 }` |
| `/dashboard/media`          | `useMediaStats`          | `dashboard.read` + `media.read` | `{ count, totalBytes, latestThumbs[] }` |
| `/dashboard/plugins`        | `usePluginsStats`        | `dashboard.read` + `plugins.read` | `{ total, active, disabled, errored, rows[] }` |
| `/dashboard/storage`        | `useStorageStats`        | `dashboard.read` + `storage.elect` | `{ imageBytes, videoBytes, documentBytes, pluginBytes, databaseBytes, totalBytes, dialect }` |
| `/dashboard/publish-lineup` | `usePublishLineupStats`  | `dashboard.read` + content visibility | `{ rows: [{ id, tableSlug, tableKind, slug, path, status, at }] }` |
| `/dashboard/activity`       | `useRecentActivityStats` | `dashboard.read` + `audit.read` | `{ rows: [{ id, action, actor, targetCode, targetText, createdAt }] }` |
| `/dashboard/domain`         | `useDomainStats`         | `dashboard.read` | `{ publicOrigin: string \| null }` |

Every endpoint requires `dashboard.read`. Media, plugins, activity, and storage also require their domain capability; a rejected request returns 403. The client hides those tiles from users without the capability (`canSeeDashboardWidget`), so the 403 is the server-side backstop. `useStorageStats` maps a 403 to the error "You don’t have permission to view storage usage." Storage uses `storage.elect`, the permission for inspecting and choosing installation storage adapters.

The Domain endpoint returns `configuredPublicOrigin()` from `server/auth/security.ts`. This is the first normalized public origin from `PUBLIC_ORIGIN` or platform auto-detection. When it is unset, `publicOrigin` is `null` and the widget shows setup guidance. Otherwise the widget shows the origin without its scheme, and “HTTPS configured” when the scheme is `https`.

Pages, posts, and publish lineup use the table-family and row-read policy in `server/auth/dataAccess.ts`. The SQL scope in `server/repositories/dashboard/content.ts` excludes unreadable table families, other authors' rows for own-only roles, deleted rows/tables, and non-main branches **before** counts, histograms, sorting, or limits. Author ownership takes precedence over creator fallback. A dashboard-only user receives empty content statistics and lineup; category counts include only readable post-type tables. `site.read` alone grants no row access. Regression coverage: `src/__tests__/server/dashboardAccess.test.ts`.

Publish lineup shows the canonical path for each routable row. The homepage path is `/`, which the widget labels “Home”. Published rows use the active version’s slug. Scheduled and draft rows use their draft slug. Templates and rows without a public route show the entry slug and “No public path.” Each row opens its stable row ID on main in Site, Content, or Data. Pages and components open in Data for viewers without Site access. An open tile refreshes scheduled rows at their deadline and at least once a minute while schedules remain. A row still scheduled after its deadline shows “Overdue.”

Widgets that reuse existing endpoints:

| Widget | Data source | Notes |
|--------|-------------|-------|
| `ai-usage` | `listAiAudit(startOfMonthIso())` -> `/admin/api/ai/audit` | Maps a 403 from missing `ai.audit.read` to a no-permission empty state. |
| `status` | `getCmsPublishStatus()` → `/admin/api/cms/publish/status` | Requires `site.read`. Shows whether main has a published version, when it last published, and whether the main site draft matches the published snapshot. A 403 shows a permission message. Other request failures offer a retry. |

### Timezone-aware day bucketing

Every dashboard stats request includes a `?tz=<IANA>` query parameter (`Intl.DateTimeFormat().resolvedOptions().timeZone` from the viewer's browser). The server reads it in `handleDashboardRoutes` via `resolveTimeZone` (`server/time.ts`) and threads the resolved zone into `DashboardRequestContext.timeZone`. Readers that bin timestamps per calendar day — currently the Posts histogram — use `localDayKeyFactory(ctx.timeZone)` to map each `published_at` to a local day key rather than the UTC date. A post published at 23:30 local time lands on the correct bar instead of rolling into the next UTC day.

Endpoints that don't bin timestamps receive the `?tz=` param but ignore it. The shared utility lives in `server/time.ts` alongside `resolveTimeZone` (which falls back to `'UTC'` for missing or unrecognised zones) and `localDayKeyFactory` (which wraps `Intl.DateTimeFormat` with the `en-CA` locale so the key format is always `YYYY-MM-DD`).

### Storage sizing

`/dashboard/storage` is the only endpoint that combines a SQL aggregate, a filesystem walk, and a dialect-aware database probe:

- **`imageBytes` / `videoBytes` / `documentBytes`** — `coalesce(sum(case when mime_type like 'image/%' then size_bytes else 0 end), 0)` (and the matching `video/%` / fallback bucket) over active `media_assets`. Anything that isn't `image/*` or `video/*` — audio, PDFs, archives, rows with NULL mime_type — sums into `documentBytes`, so the three sub-counters add up to the full media total.
- **`pluginBytes`** — recursive `fs.stat` walk of `<uploadsDir>/plugins/`.
- **`databaseBytes`** — SQLite stats the `.db` file plus its `-wal` / `-shm` sidecars when present; Postgres runs `select pg_database_size(current_database())`.
- **`dialect`** — `db.dialect`, surfaced verbatim so the widget caption can show "SQLite" / "Postgres".

There is **no quota** — self-hosted Instatic never imposes an artificial disk cap, so the widget shows real usage and stretches its breakdown bar to fill the full width.

### Hook contract

Each CMS hook in `src/admin/pages/dashboard/hooks/useDashboardStats.ts` fetches on mount through `useAsyncResource` + `apiRequest` (`fetchDashboardEndpoint`), validates the response with TypeBox, sends the viewer's `tz` query, and aborts on unmount. Every hook returns `{ data, loading, error, refresh }`:

- `data` is `null` until a read succeeds.
- `error` is a display string. It is the thrown error's message (for an `ApiError`, the server's `{ error }` envelope) or, when that is empty, the hook's fallback (“Couldn’t load pages.”, “Couldn’t load recent activity.”, ...).
- `refresh()` runs the read again; the Retry header action calls it.

There is no shared dashboard aggregate request and no dashboard-wide date range. Widget scopes are fixed per hook (this week, 28 days, this month).

---

## Onboarding panel

`OnboardingPanel` (`src/admin/pages/dashboard/components/OnboardingPanel.tsx`) is a setup checklist shown above the grid. The steps are `ONBOARDING_STEP_IDS` in `src/admin/pages/dashboard/hooks/useOnboardingState.ts`, in this order:

| Step id     | Title                            | Done when | Button action |
|-------------|----------------------------------|-----------|---------------|
| `framework` | Choose your styling base         | `site.settings.framework` is set | Opens `FrameworkManagerDialog` |
| `homePage`  | Build and publish your home page | The dashboard `pages` stats report at least one published page | `/admin/site` |
| `email`     | Set up email                     | The mail overview reports `mode === 'send'` | `/admin/email?section=connectors` |
| `team`      | Invite your team                 | The users list has more than one user | `/admin/users?invite` (opens the invite dialog) |
| `plugin`    | Install a plugin                 | At least one plugin is installed | `/admin/plugins` |

`useOnboardingState(enabled)` returns `{ facts, refresh }`. `facts` is `OnboardingFacts`: one boolean per step id plus `loading`. The hook reads the site, the `pages` stats, the mail overview, the users list, and the plugin list concurrently in one `Promise.allSettled`, then maps them through the pure `deriveOnboardingFacts`. A read that fails leaves its step not done. With `enabled` false nothing is fetched.

Who sees it: `canRunOnboarding(user)` requires the owner (only the owner can set up email), `site.structure.edit`, `users.manage`, and `plugins.install`, so the guide never points at a workspace the user cannot open. `DashboardPage` shows the panel when all of these hold: `canRunOnboarding(user)`, the layout preference has loaded, `layout.onboardingDismissed` is false, and `facts.loading` is false. Waiting for both reads keeps the panel from flashing at a user who dismissed it.

Step states in the panel are `done`, `next`, and `todo`. The first step that is not done is `next` and is the only one with a primary button; later open steps use a secondary button and done steps a ghost button. Every step's button stays usable, so steps can be taken in any order.

The header card also carries two outbound buttons, "Star on GitHub" and "Explore Instatic Pro" (`GITHUB_URL`, `PRO_URL` in `OnboardingPanel.tsx`). They are not steps and never count toward progress. When every step is done the heading reads "You're all set".

Dismissal is per-user and saved in the `dashboard-layout` preference (`dismissOnboarding()`). "Show setup guide" in the customize bar calls `restoreOnboarding()`, which clears the same flag.

---

## Cookbook

### Register a first-party widget

```ts
// src/admin/pages/dashboard/widgets/MyWidget.tsx
import {
  type DashboardWidgetDefinition,
  type DashboardWidgetRendererProps,
} from '@core/dashboard'
import { ChartSolidIcon } from 'pixel-art-icons/icons/chart-solid'
import { Widget } from '@ui/components/Widget'

function MyWidgetBody({ span, editing }: DashboardWidgetRendererProps) {
  return (
    <Widget
      widgetId="my-stat"
      title="My stat"
      icon={ChartSolidIcon}
      tint="sky"
      span={span}
      editing={editing}
    >
      <div>42</div>
    </Widget>
  )
}

export const MyWidget: DashboardWidgetDefinition = {
  id: 'my-stat',
  ownerId: 'core',
  name: 'My stat',
  description: 'Custom stat tile',
  defaultSize: 4,
  tint: 'sky',
  icon: ChartSolidIcon,
  render: MyWidgetBody,
}
```

Register it in `src/admin/pages/dashboard/widgets/index.ts`:

```ts
import { MyWidget } from './MyWidget'
import { dashboardWidgetRegistry } from '@core/dashboard'

export function registerFirstPartyDashboardWidgets() {
  // ... existing widgets
  dashboardWidgetRegistry.register(MyWidget)
}
```

Users see it in the BlockLibrary; dragging it onto the grid persists the layout.

If the widget reads data, follow the pattern in `PagesWidget.tsx`: take `{ data, loading, error, refresh }` from the hook, pass `loading` and `action={WidgetRetry(error, editing, refresh)}` to `<Widget>`, render `<WidgetLoadError message={error} />`, and gate the content on `data`. If its endpoint needs a capability beyond `dashboard.read`, add the widget id to `WIDGET_CAPABILITY` in `widgets/index.ts`. To put it on the default grid, add its id to a band in `DEFAULT_BANDS`.

### Register a plugin widget

Plugins with `dashboard.widgets.register` permission register widgets from their admin-window entrypoint via `api.dashboard.widgets.register(...)`. The widget's `component` runs in the **admin React app** (not the QuickJS sandbox). Plugin server code runs sandboxed; plugin dashboard widgets do not.

Every dashboard render location supplies the widget's plugin context, including the grid, Customize mode, and the Block Library preview. Host hooks imported from `@instatic-cms/plugin-sdk/host-hooks` therefore resolve the registering plugin just as they do in panels, app pages, and canvas overlays.

### Gate widget data on capability

Dashboard widget definitions do not carry a `requires` field. Gate in two places.

Server, in `server/handlers/cms/dashboard/index.ts`:

```ts
const DASHBOARD_READERS = {
  'activity': { reader: readRecentActivity, capability: 'audit.read' },
}
```

`handleDashboardRoutes` calls `requireCapability(req, db, 'dashboard.read')`, then checks the endpoint's own capability with `userHasCapability(user, endpoint.capability)` and returns 403 `{ error: 'Forbidden' }` when it is missing. The reader runs only after both pass.

Client, in `src/admin/pages/dashboard/widgets/index.ts`: add the same capability to `WIDGET_CAPABILITY` so `canSeeDashboardWidget` hides the tile from users who would get that 403.

### Add a new default size

`defaultSize` is constrained to `3 | 4 | 6 | 8 | 12`. Add a new value:

1. Update `DashboardWidgetSize` in `src/core/dashboard/types.ts`.
2. Update the BlockLibrary's preview tile (each library tile shows its `defaultSize`).

### Reset to the default layout

"Reset layout" in the customize bar calls `resetLayout()`, which replaces the grid items with `buildDefaultItems(canShow)` for the current viewer and saves through the normal debounce. It leaves `onboardingDismissed` and the library height unchanged.

---

## Forbidden patterns

| Pattern                                                            | Use instead                                              |
|--------------------------------------------------------------------|----------------------------------------------------------|
| Recreating the borderless-tile-card look manually                  | `<Widget tint="...">`                                    |
| Using `--bg-body` (pure black) as a widget body fill             | `--bg-surface-2` — the gap reveals the parent       |
| Hovering changes a border instead of a tone                        | Background tone lift (`-surface-2` → `-3`)               |
| Inventing a new `defaultSize` (e.g. 5 columns)                     | Stay with `3 \| 4 \| 6 \| 8 \| 12`                        |
| A widget that stays in its skeleton when its read fails            | `<WidgetLoadError>` + `WidgetRetry` from `widgets/WidgetLoadError.tsx` |
| Showing a permission message inside a first-party tile             | Add the capability to `WIDGET_CAPABILITY` so the tile is hidden |
| Deleting a layout entry because its widget is not registered       | Filter it from `visibleItems`; the saved entry stays for when the plugin returns |
| Dispatching dashboard data through the editor store                | Use the per-widget hooks in `useDashboardStats.ts` — the dashboard is self-contained |
| Adding pages-specific UI to a widget                               | Widgets are for read-only KPIs / activity. Use a workspace for editing. |
| Hardcoding a widget's position outside the default layout           | Add its id to a band in `DEFAULT_BANDS` in `useDashboardLayout.ts`; users can move it. |
| Reading `useEditorStore` from inside a widget                      | The dashboard is in the admin shell, not the editor — the editor store isn't mounted here. |

---

## Related

- [docs/architecture.md](../architecture.md) — system overview (`/admin/dashboard` workspace)
- [docs/editor.md](../editor.md) — broader admin shell
- [docs/design.md](../design.md) — the borderless-tile-card pattern
- [docs/reference/ui-primitives.md](../reference/ui-primitives.md) — `Widget`, `WidgetList`, `LiquidProgressRing`, charts
- [docs/reference/design-tokens.md](../reference/design-tokens.md) — `--accent-*`, `--bg-surface-*`
- Source-of-truth files:
  - `src/admin/pages/dashboard/DashboardPage.tsx` — page entrypoint
  - `src/admin/pages/dashboard/components/DashboardGrid.tsx` / `.module.css` — canonical grid implementation
  - `src/admin/pages/dashboard/widgets/index.ts`: first-party registration, `WIDGET_CAPABILITY`, `canSeeDashboardWidget`
  - `src/admin/pages/dashboard/widgets/WidgetLoadError.tsx`: shared failed-read state
  - `src/core/dashboard/registry.ts` — registry singleton
  - `src/core/dashboard/types.ts` — `DashboardWidgetDefinition`
  - `src/admin/pages/dashboard/hooks/useDashboardLayout.ts`: layout state, `DEFAULT_BANDS`, `buildDefaultItems`
  - `src/admin/pages/dashboard/hooks/useDashboardStats.ts` — stats fetch
  - `src/admin/pages/dashboard/hooks/useOnboardingState.ts`: `ONBOARDING_STEP_IDS`, `canRunOnboarding`, `deriveOnboardingFacts`
  - `server/handlers/cms/dashboard/index.ts` — `/admin/api/cms/dashboard` route handler + endpoint registry
  - `server/handlers/cms/dashboard/types.ts` — every response shape + `DashboardRequestContext`
  - `server/repositories/dashboard/posts.ts` — Posts widget reader (timezone-aware histogram)
  - `server/time.ts` — `resolveTimeZone` + `localDayKeyFactory` (shared day-bucketing utilities)
- Structural gates:
  - `src/__tests__/architecture/css-token-policy.test.ts`
  - `src/__tests__/architecture/noTailwindUtilities.test.ts`
  - `src/__tests__/architecture/button-primitive-usage.test.ts`
