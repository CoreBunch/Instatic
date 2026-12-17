# Dashboard

The Dashboard workspace at `/admin/dashboard` — the admin home. A configurable 12-column tile grid of widgets, a personalized greeting, the onboarding panel, and a block library for adding widgets in customize mode.

The Dashboard is the **canonical implementation** of the borderless-tile-card pattern: borderless cards on a darker parent surface with a 1px grid gap (`--gap: 1px` → `16px` during customize mode), 16px radius, surface-tone hover. See [docs/design.md](../design.md) for the design principle.

---

## TL;DR

- Page entrypoint: `src/admin/pages/dashboard/DashboardPage.tsx`.
- Grid: `DashboardGrid` — 12 columns × 70px row track. `auto-flow: dense` lets widgets backfill earlier gaps.
- Widget registry: `dashboardWidgetRegistry` singleton in `src/core/dashboard/registry.ts`. First-party widgets register on mount; plugins with `dashboard.widgets.register` contribute more.
- Widgets are draggable (move) and resizable (column / row span). Drop targets and resize previews use `--accent-3` for the dashed indicator.
- Customize mode: dashed outline + bottom-docked `<BlockLibrary>` of unused widgets. Toggled by a top-toolbar button.
- Layout persists per-user via `useDashboardLayout` (server-side `user_preferences`).
- Most widgets load from `/admin/api/cms/dashboard/<domain>` via `handleDashboardRoutes`. Publishing status and AI usage reuse the publish status and AI audit endpoints.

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
│   ├── useDashboardLayout.ts    — layout state (positions / sizes) + DnD + resize math
│   ├── useDashboardStats.ts     — per-widget CMS dashboard endpoint hooks
│   ├── useDashboardWidgets.ts   — subscribes to the live widget registry
│   └── useOnboardingState.ts    — onboarding checklist state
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
    ├── widgets.module.css       — widget-shared CSS
    └── index.ts                 — registerFirstPartyDashboardWidgets()

src/core/dashboard/
├── types.ts                     — DashboardWidgetDefinition, DashboardWidgetSize, ...
├── registry.ts                  — DashboardWidgetRegistry singleton
└── iconLookup.ts                — icon helper used by widgets
```

---

## Grid layout

`DashboardGrid` is a 12-column CSS grid with a fixed row height. Each widget cell:

- `--col`, `--row` — explicit grid placement (persisted)
- `--span: <N>` — column span (3, 4, 6, 8, 12)
- `--rows: <N>` — row span (height in row tracks)

```css
.gridLayout {
  --row-h: 70px;
  --gap:   1px;                         /* 16px in customize mode */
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

### Customize mode

Customize mode widens the gap from 1px → 16px, animated via `transition: gap 220ms cubic-bezier(0.4, 0, 0.2, 1)`. The grid also gets a dashed sky-tinted outline (`--accent-3` at low alpha) as the affordance.

The transition works because CSS Grid's `gap` is natively animatable in shipping browsers; the columns are `1fr` so they auto-resize as the gap interpolates, and the cards reflow smoothly.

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
  name:         string                          // 'Storage usage', 'Pages', ...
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

`tint` maps to `mint` / `lilac` / `sky` / `peach`, which `Widget` turns into `--accent-1` through `--accent-4` for the title dot and chart accents. First-party widgets import pixel-art icon components directly. Plugin widgets use the SDK's `iconName` string, which the host resolves through `src/admin/pages/dashboard/widgetIcons.ts` before registering the same host definition.

### First-party widgets

| id         | Registry span | Seeded layout | Tint  | Shows |
|------------|---------------|---------------|-------|-------|
| `storage`  | 6             | 12 × 4        | sky   | Total disk usage plus media/plugin/database breakdown |
| `pages`    | 3             | 3 × 3         | lilac | Published, draft, scheduled, and trailing-week page counts |
| `posts`    | 3             | 3 × 3         | peach | Total posts, category count, scheduled count, and 28-day bars |
| `media`    | 3             | 3 × 3         | peach | File count, total bytes, and latest thumbnails |
| `status`   | 3             | 3 × 3         | mint  | Publishing status, last publication, and unpublished site changes |
| `activity` | 4             | 6 × 5         | peach | Recent audit-backed admin activity; endpoint requires `audit.read` |
| `publish`  | 4             | 6 × 5         | sky   | Scheduled, recently published, and draft content rows |
| `plugins`  | 4             | 6 × 5         | mint  | Installed plugin counts and lifecycle-state rows |
| `domain`   | 3             | 6 × 3         | sky   | Configured public host, port, and HTTPS configuration |
| `ai-usage` | 3             | Library only  | lilac | This-month AI spend, chats, top scope, and daily spend sparkline |

`Registry span` is the widget's `defaultSize`, used when the user drops it from the Block Library. `Seeded layout` is the fresh-user grid in `useDashboardLayout.ts`; `ai-usage` is first-party but intentionally starts in the Block Library instead of the default grid.

Each widget renderer composes the shared `<Widget>` primitive and receives only `{ span, editing }` from the grid. Data-backed widgets fetch through their own hook (`usePagesStats`, `useStorageStats`, `usePublishLineupStats`, ...), not through one aggregate dashboard request.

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

The ghost is only shown when the destination is valid — if the proposed cell overlaps an existing widget, `dropTarget` is `null` and the ghost hides. The ghost disappearing IS the signal that the drop will be rejected.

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

Resize math snaps to integer column / row deltas in `useDashboardLayout.ts`. The JS reads the same `GRID_ROW_HEIGHT` / `GRID_GAP` constants the CSS uses, so resize previews land on a pixel-accurate cell boundary.

---

## Layout persistence

`useDashboardLayout(...)` is the source of truth for widget positions, sizes, and order.

| Action            | What it writes                                          |
|-------------------|---------------------------------------------------------|
| Move widget       | `{ widgetId, col, row }`                                |
| Resize widget     | `{ widgetId, span, rows }`                              |
| Add from library  | Append `DashboardItem` to the user's layout            |
| Remove widget     | Remove from layout; widget returns to library          |

The layout is persisted server-side in the `user_preferences` table under key `dashboard-layout`. The endpoint is `PUT /admin/api/cms/me/preferences/dashboard-layout` (handled by `handleUserPreferencesRoutes`).

This is **per-user, not per-site** — every user has their own dashboard arrangement.

### Default layout

New users start with a default layout (first-party widgets pre-positioned). `useDashboardLayout(...)` renders `DEFAULT_LAYOUT` immediately and swaps in the saved `dashboard-layout` preference only when one exists.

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

Every endpoint requires `dashboard.read`. Media, plugins, activity, and storage also require their domain capability; a rejected request returns 403. The Storage tile displays a permission message after a 403 instead of staying in its loading state. Storage uses `storage.elect`, the permission for inspecting and choosing installation storage adapters.

The Domain endpoint returns `configuredPublicOrigin()` from `server/auth/security.ts`. This is the first normalized public origin from `PUBLIC_ORIGIN` or platform auto-detection. When it is unset, `publicOrigin` is `null` and the widget shows setup guidance. The widget shows the hostname and any non-default port. “HTTPS configured” describes the URL scheme. The widget shows an error with a retry action when the request fails.

Pages, posts, and publish lineup use the table-family and row-read policy in `server/auth/dataAccess.ts`. The SQL scope in `server/repositories/dashboard/content.ts` excludes unreadable table families, other authors' rows for own-only roles, deleted rows/tables, and non-main branches **before** counts, histograms, sorting, or limits. Author ownership takes precedence over creator fallback. A dashboard-only user receives empty content statistics and lineup; category counts include only readable post-type tables. `site.read` alone grants no row access. Regression coverage: `src/__tests__/server/dashboardAccess.test.ts`.

Publish lineup shows the canonical path for each routable row. The homepage is `/`. Published rows use the active version’s slug. Scheduled and draft rows use their draft slug. Templates and rows without a public route show the entry slug and “No public path.” Each row opens its stable row ID on main in Site, Content, or Data. Pages and components open in Data for viewers without Site access. An open tile refreshes scheduled rows at their deadline and at least once a minute while schedules remain. A row still scheduled after its deadline shows “Overdue.”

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

Each CMS hook fetches on mount through `useAsyncResource` + `apiRequest`, validates the response with TypeBox, sends the viewer's `tz` query, aborts on unmount, and leaves the widget in its skeleton/empty state on failure. There is no shared dashboard aggregate request and the header `RangeTabs` state does not change first-party endpoint queries today; first-party widget scopes are fixed per hook (`this week`, 28 days, this month, etc.).

---

## Onboarding panel

`OnboardingPanel` is a first-run checklist shown at the top of the dashboard:

- [ ] Set site identity
- [ ] Choose Core Framework import
- [ ] Edit the Home page
- [ ] Install a plugin
- [ ] Invite your team

State lives in `useOnboardingState(...)`. It reads the current site, the dashboard `pages` stats, installed plugins, and users concurrently, then maps them through the pure `deriveOnboardingFacts` (unit-tested without the network). Setup seeds one empty, unpublished Home page, so "Edit the Home page" reads `active` until the `pages` stats report at least one published page, then `done`; publishing is the signal because it is what puts the site on the frontend, and it completes for a one-page site. Framework import defaults to `active` until the user picks a framework mode.

The panel is dismissible per-user and persisted with the dashboard layout preference (`dashboard-layout`). `useDashboardLayout.restoreOnboarding()` flips the same preference flag back to visible.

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

That's it. Users see it in the BlockLibrary; dragging it onto the grid persists the layout.

### Register a plugin widget

Plugins with `dashboard.widgets.register` permission register widgets from their admin-window entrypoint via `api.dashboard.widgets.register(...)`. The widget's `component` runs in the **admin React app** (not the QuickJS sandbox). Plugin server code runs sandboxed; plugin dashboard widgets do not.

Every dashboard render location supplies the widget's plugin context, including the grid, Customize mode, and the Block Library preview. Host hooks imported from `@instatic-cms/plugin-sdk/host-hooks` therefore resolve the registering plugin just as they do in panels, app pages, and canvas overlays.

### Gate widget data on capability

Dashboard widget definitions do not carry a `requires` field. Gate sensitive data at the endpoint that feeds the widget:

```ts
const DASHBOARD_READERS = {
  'activity': { reader: readRecentActivity, capability: 'audit.read' },
}
```

`handleDashboardRoutes` calls `requireCapability` before invoking the reader. The widget hook treats a failed request as a non-fatal empty/skeleton state, so users without that capability do not receive the protected payload.

### Add a new size to the grid

Sizes are constrained to `3 | 4 | 6 | 8 | 12` (factors of 12). Add a new value:

1. Update `DashboardWidgetSize` in `src/core/dashboard/types.ts`.
2. Update the BlockLibrary's preview tile (each library tile shows its `defaultSize`).
3. Update the grid math in `useDashboardLayout.ts` if the new size needs special handling (it usually doesn't — CSS Grid handles it).

### Fall back to default layout

The hook has no in-page reset control. It starts from `DEFAULT_LAYOUT` on every mount, then replaces that optimistic layout with the stored `dashboard-layout` preference if the preference exists. Clearing that user preference is what makes the next mount stay on the seeded default layout.

---

## Forbidden patterns

| Pattern                                                            | Use instead                                              |
|--------------------------------------------------------------------|----------------------------------------------------------|
| Recreating the borderless-tile-card look manually                  | `<Widget tint="...">`                                    |
| Using `--bg-body` (pure black) as a widget body fill             | `--bg-surface-2` — the gap reveals the parent       |
| Hovering changes a border instead of a tone                        | Background tone lift (`-surface-2` → `-3`)               |
| Inventing a new size (e.g. 5 columns)                              | Stay with the factor-of-12 grid sizes                    |
| Dispatching dashboard data through the editor store                | Use the per-widget hooks in `useDashboardStats.ts` — the dashboard is self-contained |
| Adding pages-specific UI to a widget                               | Widgets are for read-only KPIs / activity. Use a workspace for editing. |
| Hardcoding a widget's position outside the default layout           | Add it to `DEFAULT_LAYOUT` in `useDashboardLayout`; users can move it. |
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
  - `src/admin/pages/dashboard/widgets/index.ts` — first-party registration
  - `src/core/dashboard/registry.ts` — registry singleton
  - `src/core/dashboard/types.ts` — `DashboardWidgetDefinition`
  - `src/admin/pages/dashboard/hooks/useDashboardLayout.ts` — layout state + DnD
  - `src/admin/pages/dashboard/hooks/useDashboardStats.ts` — stats fetch
  - `server/handlers/cms/dashboard/index.ts` — `/admin/api/cms/dashboard` route handler + endpoint registry
  - `server/handlers/cms/dashboard/types.ts` — every response shape + `DashboardRequestContext`
  - `server/repositories/dashboard/posts.ts` — Posts widget reader (timezone-aware histogram)
  - `server/time.ts` — `resolveTimeZone` + `localDayKeyFactory` (shared day-bucketing utilities)
- Structural gates:
  - `src/__tests__/architecture/css-token-policy.test.ts`
  - `src/__tests__/architecture/noTailwindUtilities.test.ts`
  - `src/__tests__/architecture/button-primitive-usage.test.ts`
