# UI Primitives

Cookbook for `src/ui/components/` — when to use each primitive, what its props mean, and the most common patterns.

Every interactive control in `src/admin/` goes through one of these. Bare `<button>` is banned (gated by `button-primitive-usage.test.ts`). Bare `<input>` / `<select>` / `<textarea>` in admin code should be replaced with the matching primitive.

---

## TL;DR

- Import from `@ui/components/<Name>` — each primitive lives in its own folder with `Component.tsx`, `Component.module.css`, and `index.ts`.
- The primitive catalog below covers every interactive control in the admin. If something's missing, add a new primitive (see "Adding a new primitive" below) — don't reach for a third-party library.
- Composition uses `cn` from `@ui/cn` — a 3-line in-house helper. **Never** `clsx` / `tailwind-merge` / `cva` / `@radix-ui/*` — gated by `no-tailwind-deps.test.ts`.
- All colors, radii, admin font sizes, and admin spacing values come from CSS custom properties in `src/styles/globals.css` — see [docs/reference/design-tokens.md](design-tokens.md).
- Forbidden: Tailwind classes, hardcoded hex, inline `style` (except dynamic CSS custom properties), `!important`, native `title=` tooltips, native `alert()` / `confirm()`.

---

## Primitive catalog

### Action / interactive

| Primitive          | When to use                                                          | Key props                                                  |
|--------------------|----------------------------------------------------------------------|------------------------------------------------------------|
| `Button`           | **Every** action button                                              | `variant: 'ghost' \| 'secondary' \| 'primary' \| 'destructive'`, `size: 'micro' \| 'xs' \| 'sm' \| 'md' \| 'lg'`, `iconOnly`, `pressed`, `tooltip` |
| `SplitButton`      | A primary action fused to a chevron that opens a dropdown of related actions (Publish ▾, Add Google font ▾). Composes `Button` + `ContextMenu`. | `label`, `onClick`, `menuItems`, `icon?`, `variant?`, `size?`, `busy?`, `disabled?` |
| `Switch`           | Boolean toggle (on / off)                                            | `checked`, `onCheckedChange`, `disabled`, `switchSize`     |
| `Checkbox`         | Boolean inside a list / form                                         | `checked`, `onCheckedChange`, `boxSize`                    |
| `SegmentedControl` | A few mutually exclusive options shown inline; `value` can be `undefined` for an unset state where no segment appears pressed | `options`, `value`, `onChange`, `onClear?` (deselectable — clicking the active segment fires `onClear` and shows a hover close-icon overlay) |
| `Tabs`             | Top-level tab navigation within a workspace. Compound component: `<Tabs value onChange>` → `<TabList ariaLabel>` → `<Tab value>` + `<TabPanel value>`. WAI-ARIA automatic-activation pattern; arrow keys move focus and change the active value simultaneously. | `value`, `onChange` on `<Tabs>`; `ariaLabel` on `<TabList>`; `value` on `<Tab>` / `<TabPanel>` |
| `RangeTabs`        | Tabbed numeric range selectors (spacing scales, etc.)                | `options`, `value`, `onChange`, `ariaLabel`                |

### Form controls

| Primitive          | When to use                                                          | Key props                                                  |
|--------------------|----------------------------------------------------------------------|------------------------------------------------------------|
| `Input`            | Single-line text input. Pill radius, transparent fill                | `value`, `onChange`, `placeholder`, `type`, `invalid`      |
| `Textarea`         | Multi-line text input (exported from same module as `Input`)         | `value`, `onChange`, `rows`                                |
| `FormField`        | Label + description shell around a form control                      | `label`, `description`, `layout: 'stacked' \| 'inline-end' \| 'inline-start'`, `htmlFor` |
| `Select`           | Dropdown selection of fixed options                                  | `options`, `value`, `onChange`                             |
| `ColorInput`       | Color picker — swatch + hex input                                    | `value`, `onChange`                                        |
| `DateTimePicker`   | Confirm-based date + time picker panel                               | `value`, `onConfirm`, `onCancel`, `minDate`                |
| `FileUpload`       | File picker — a `Button` trigger backed by a hidden `<input type="file">` | `buttonProps`, `children`, `onChange`, `accept`, `multiple` |
| `SearchBar`        | Search input with magnifier icon + clear affordance                  | `value`, `onValueChange`, `placeholder`                    |
| `FilterBar`        | Panel filter strip: filter chips + optional search bar + action slots | `items`, `value`, `onValueChange`, `search?`, `searchLeading?`, `searchTrailing?`, `inlineActions?`, `trailing?`, `groupLabel?` |

### Layout / structural

| Primitive          | When to use                                                          | Key props                                                  |
|--------------------|----------------------------------------------------------------------|------------------------------------------------------------|
| `Stack`            | Small vertical / horizontal flex layouts, especially plugin admin UI  | `direction`, `gap`, `align`, `justify`, `wrap`, `height`   |
| `Section`          | Collapsible titled section inside a panel (accordion)                | `title`, `children`, `defaultOpen`, `icon`, `meta`, `indicator`, `forceOpen`, `flush` |
| `ControlRow`       | Label + control row in property panels                               | `propKey` (required), `label`, `layout`, `labelSuffix`, `labelAction`, `description`, `children` |
| `Separator`        | Visual divider between sections                                      | `orientation: 'horizontal' \| 'vertical'`                  |
| `Card`             | Token-backed panel surface for plugin/admin grouped content          | `padding`, `bordered`                                      |
| `Widget`           | Borderless tile card on a darker parent (the dashboard pattern)      | `widgetId`, `title`, `tint`, `span`, `editing`, `loading`, `onMenuClick?` (kebab renders only when provided) |
| `WidgetSkeleton`   | Loading placeholder for a dashboard widget slot                      | `widgetId`, `span`                                         |
| `WidgetList`       | List layout for rows inside a widget                                 | `children`; `WidgetListRow` takes `primary`, `meta`        |
| `EmptyState`       | Empty list / page placeholder                                        | `icon`, `title`, `description`, `action`                   |

A page-level empty state (a workspace list, table or canvas with nothing in it) is always `<EmptyState variant="centered" icon={<XIcon size={28} />} title description />`, with an `action` when the user can fix it from there. The Media library's "No media yet" is the reference. Do not style a bare `<p>` or a bordered box for this. `variant="card"`, `compact` and `plain` are for small empties inside a panel or a section.

### Overlay / feedback

| Primitive          | When to use                                                          | Key props                                                  |
|--------------------|----------------------------------------------------------------------|------------------------------------------------------------|
| `Alert`            | Inline non-blocking message in host/plugin admin UI                  | `tone: 'info' \| 'success' \| 'warning' \| 'danger'`, `title` |
| `Dialog`           | Modal dialog with title + content                                    | `open`, `onClose`, `title`, `children`, `footer`, `size`, `tone` |
| `Tooltip`          | Hover hint — replaces `title=`; `CursorTooltip` anchors to a pointer | `content`, `side: 'top' \| 'bottom' \| 'left' \| 'right' \| 'auto'`, `children`; `CursorTooltip` takes `point` |
| `Toast`            | Transient confirmation / error notification                          | Used via `pushToast({ kind, title, body, location? })`     |
| `ContextMenu`      | Right-click and overflow (`…`) menus; searchable and nested menus use companion exports | `ariaLabel`, `onClose`, `children`; `x`/`y` (point) or `anchorRef` (anchor); `ContextMenuItem`, `ContextMenuSubmenu`, `MenuSearchHeader` |
| `FloatingActionBar`| Multi-select bulk-action bar                                         | `ariaLabel`, `label`, `children`, `onClose`, `open`        |
| `ErrorBoundary`    | Component-level error containment                                    | `location: string`, `resetKeys?`, `children`               |

### Data / display

| Primitive                  | When to use                                                  | Key props                                                |
|----------------------------|--------------------------------------------------------------|----------------------------------------------------------|
| `DataTable`                | Token-backed table shell; caller owns rows, sorting, and selection | `density`, `wrapperClassName`; compose `DataTableHead`, `DataTableBody`, `DataTableRow`, `DataTableHeader`, `DataTableCell` |
| `TagInput`                 | A short list of text tags: removable pills plus one field. Enter or comma adds, Backspace on an empty field removes the last | `value`, `onChange`, `ariaLabel`, `placeholder`, `disabled`, `normalize`, `validate` (returns why a tag is refused), `maxTags`, `suggestions` (tags in use, offered in a list with an optional `note`) |
| `TagPill`                  | Compact tinted labels, selector chips, removable tag pills   | `label`, `active`, `muted`, `size: 'xs' \| 'sm'`, `monospace`, `leading` (ReactNode prefix slot), `colorKey`, `tone: 'success' \| 'warning' \| 'danger'` (a semantic state instead of the label's accent), `onClick`, `onRemove`, `onContextMenu`, `mainAriaLabel`, `removeAriaLabel`, `removeTooltip` |
| `Heading`                  | Semantic h1-h6 using editor typography tokens                | `level`, `children`                                      |
| `Text`                     | Body, muted, strong, or monospace text in host/plugin UI     | `variant`, `size`, `children`                            |
| `Code`                     | Preformatted snippets or logs                                | `children`                                               |
| `Image`                    | Responsive image — builds `srcset` from asset variants       | `asset` *or* `src` + `variants`, `alt`, `sizes`, `width`, `height` |
| `CanvasModulePlaceholder`  | Diagonal-stripe placeholder for empty modules on the canvas  | `label`                                                  |
| `Kbd`                      | Single keyboard keycap. Use anywhere a key name appears as a hint. | `children`, `className`                             |
| `ShortcutKeys`             | Full shortcut sequence ("⌘K", "Ctrl+Shift+P") — splits the label into individual `Kbd` spans. | `label`, `aria-hidden`, `className` |

### Loading / skeleton

Four named shapes cover nearly every loading region in the admin:

| Primitive       | When to use                                                                               | Key props                          |
|-----------------|-------------------------------------------------------------------------------------------|------------------------------------|
| `SkeletonBlock` | A single three-bar (title / sub / fill) block. For confined surfaces: widget body, dialog body, inline slot. | `minHeight?`, `className?`, `ariaLabel?` |
| `SkeletonCards` | Stack of N card-shaped containers, each with a three-bar block. For full-page loads and card lists (Plugins, Users, Posts pages). `<AdminPageLayout loading>` renders this automatically. | `count?` (default 3), `className?`, `ariaLabel?` |
| `SkeletonRows`  | Stack of N thin shimmer rows. For list-style sidebars (Data tables, Content collections), table rows, and compact item lists. | `count?` (default 6), `rowHeight?` (default 24), `className?`, `ariaLabel?` |
| `SkeletonTree`  | Depth-aware placeholder tree: each row is indented and carries a chevron slot (branch rows), an icon square, and a varying-width label bar. Shimmer cascades top-to-bottom. Use for tree-of-nodes surfaces (Layers panel, Selectors tree) where flat rows would misrepresent the nested structure. | `count?` (default 10), `rowHeight?` (default 28), `className?`, `ariaLabel?` |

Low-level escape hatches (use only when the four named shapes don't fit):

| Primitive       | When to use                                                  | Key props                                    |
|-----------------|--------------------------------------------------------------|----------------------------------------------|
| `Skeleton`      | A single shimmer bar with configurable width, height, radius | `width?`, `height?`, `radius?`, `className?`, `ariaLabel?` |
| `SkeletonCircle`| Circular skeleton — avatars, status dots, round thumbnails   | `size` (px diameter), `className?`           |

### Charts (`@ui/components/charts`)

A small chart kit used by dashboard widgets and the framework scale UI. Strictly achromatic by default; consumer provides a `tint`.

| Component   | What it draws                          |
|-------------|----------------------------------------|
| `Bars`      | Horizontal / vertical bar chart        |
| `Sparkline` | Inline sparkline                       |
| `StackedBar`| Stacked horizontal segments (storage breakdown) |
| `StatValue` | Large numeric headline for stat widgets |
| `Delta`     | Small trend / change badge, usually inside `StatValue` |

---

## `Skeleton` — loading states

All six exports live at `@ui/components/Skeleton`. The shimmer uses `--bg-surface-3` / `--bg-surface-4` tokens directly, so it respects the editor palette automatically.

```tsx
import { SkeletonBlock, SkeletonCards, SkeletonRows, SkeletonTree, Skeleton } from '@ui/components/Skeleton'

// Full-page list of cards loading — use SkeletonCards
<SkeletonCards count={4} />

// Single card / widget body loading — use SkeletonBlock
<SkeletonBlock minHeight={120} />

// Sidebar list loading — use SkeletonRows
<SkeletonRows count={8} rowHeight={24} />

// Tree-of-nodes panel loading (Layers panel, Selectors tree) — use SkeletonTree
<SkeletonTree ariaLabel="Loading layers" />

// Bespoke bar (escape hatch) — use Skeleton
<Skeleton width="60%" height={14} />
```

**Picking the right shape:**

| Surface type                                          | Use                |
|-------------------------------------------------------|--------------------|
| Full-page card list (Plugins, Users, Posts)           | `SkeletonCards`    |
| Single confined region (widget body, dialog)          | `SkeletonBlock`    |
| Sidebar list, table rows, compact item list           | `SkeletonRows`     |
| Tree-of-nodes panel (Layers panel, Selectors tree)    | `SkeletonTree`     |
| One-off bar that doesn't fit any of the above         | `Skeleton`         |
| Avatar / round image placeholder                      | `SkeletonCircle`   |

**Accessibility:** The four named shapes forward `ariaLabel` → `aria-label` + `role="status"` on the wrapper. The underlying `<Skeleton>` span is `aria-hidden` by default (pure visual chrome). The **surrounding host** (`Widget`, `Dialog`, `AdminPageLayout`) is responsible for setting `aria-busy="true"` — don't duplicate that on the skeleton itself.

**`AdminPageLayout loading` prop:** When the page-level layout receives `loading={true}`, it renders `<SkeletonCards>` automatically. Don't add a skeleton below `AdminPageLayout` for full-page loads.

---

## `Button` deep-dive

Every action button. Replaces the 33+ one-off button classes that used to live in admin CSS. Mandatory `variant`, sane size default, full ARIA / tooltip / focus support.

```tsx
import { Button } from '@ui/components/Button'

<Button variant="primary" onClick={onPublish}>Publish</Button>
<Button variant="ghost" iconOnly aria-label="Close"><CloseIcon /></Button>
<Button variant="secondary" size="md" pressed={isActive} tooltip="Toggle preview">
  <PreviewIcon /> Preview
</Button>
<Button variant="destructive" onClick={onDelete}>Delete</Button>
```

### Variants

| Variant       | Use for                                                              |
|---------------|----------------------------------------------------------------------|
| `primary`     | The dominant action on the screen (Publish, Save, Confirm)           |
| `secondary`   | Same-tier alternative (Cancel, Discard)                              |
| `ghost`       | Toolbar buttons, list-row actions, low-emphasis controls             |
| `destructive` | Delete, Remove, Revoke (irreversible-feeling actions)                |

### Sizes

Use the same size on adjacent controls. `Button` and `SegmentedControl` use `size`. `Input` and `Select` use `fieldSize`. All four share the `xs`, `sm`, and `md` height tokens and default to `md`. A segmented control's size includes its track border and padding. Pass `fullWidth` to distribute the options evenly across the track. Pair a `SearchBar` with `sm` controls.

| Size    | Height | Use for                                                            |
|---------|--------|--------------------------------------------------------------------|
| `micro` | 18px   | Inline chips                                                       |
| `xs`    | 24px   | Property panel rows                                                |
| `sm`    | 28px   | Compact forms and toolbars                                         |
| `md`    | 32px   | **Default** for buttons and form fields                            |
| `lg`    | 44px   | Touch targets, mobile                                              |

### Flags

| Flag          | Effect                                                              |
|---------------|---------------------------------------------------------------------|
| `iconOnly`    | Square button. **Requires `aria-label`.**                           |
| `pressed`     | Toolbar-toggle state — sets `aria-pressed` + active background      |
| `active`      | Active state for nav items                                          |
| `fullWidth`   | Stretches to container width                                        |
| `menuItem`    | Style override for dropdown menu rows                               |
| `navItem`     | Style override for top-level nav items                              |
| `dangerHover` | Ghost buttons only: hover brightens the foreground without adding a background box — use for inline remove/close controls on tinted chips where a colored background would clash with the chip tint |
| `busy`        | In-flight state for async actions: spinning loader + `aria-busy`, disables activation until the work settles. Icon-only buttons swap their icon for the spinner |
| `tooltip`     | Wraps with `Tooltip` — works even when disabled. Auto-suppressed while `aria-expanded={true}` (open dropdown/menu) so the tooltip never overlays the open popup. |

`type="button"` is the default — Button never accidentally submits a form. Pass `type="submit"` explicitly when needed.

---

## `Input` and `Textarea`

Bordered transparent inputs with a pill radius (`--input-radius`). Focus adds an inset achromatic glow (`--shadow-input-focus`).

```tsx
import { Input, Textarea } from '@ui/components/Input'

<Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Page title" />
<Input type="number" value={price} onChange={...} />
<Input value={email} type="email" invalid={Boolean(emailError)} />

<Textarea value={body} onChange={...} rows={6} />
```

Standard `<input>` props pass through. Notable additions:

- `invalid` — when true, applies the danger border + sets `aria-invalid`.
- `prefix` / `unit` — render a string inside the field on the leading / trailing edge (e.g. `$`, `px`).
- `numberSpinner` — on by default for `type="number"`: hides the native browser spinner and renders compact ▲/▼ buttons inside the trailing edge. Pass `false` to opt out.

---

## `Switch`

```tsx
import { Switch } from '@ui/components/Switch'

<Switch checked={autoSave} onCheckedChange={setAutoSave} />
<Switch checked={...} disabled />
```

Renders an accessible toggle that announces its state. **Always** pair with a visible label (use `<ControlRow propKey="..." label="..."><Switch ... /></ControlRow>` or a sibling `<label>` with `htmlFor`).

---

## `Select`

```tsx
import { Select } from '@ui/components/Select'

<Select
  value={size}
  onChange={setSize}
  options={[
    { value: '', label: 'Choose size', placeholder: true },
    { value: 'sm', label: 'Small' },
    { value: 'md', label: 'Medium' },
    { value: 'lg', label: 'Large' },
  ]}
/>
```

Use `placeholder: true` for an empty/default option that should stay selectable but read
as placeholder text in the open menu. When the `Select` itself has a non-empty
`placeholder`, its empty-value option is treated this way automatically.

### Grouped menus (`<optgroup>`)

Pass JSX children with `<optgroup label="...">` for grouped dropdowns. Each group label renders as a non-interactive header row; `<option>` elements inside the group are selectable normally. When a search query is active, headers are dropped and only matching items are shown.

```tsx
<Select value={doc} onChange={setDoc} aria-label="Switch document" menuMinWidth={220}>
  <optgroup label="Pages">
    <option value="page:home">Home</option>
    <option value="page:about">About</option>
  </optgroup>
  <optgroup label="Templates">
    <option value="page:layout">Global layout</option>
  </optgroup>
  <optgroup label="Components">
    <option value="vc:hero">Hero</option>
  </optgroup>
</Select>
```

The search box auto-enables once the flat option count (excluding headers) exceeds the threshold. Force it with `searchable={true/false}`.

For long lists or async options, use `SearchBar` + a custom dropdown built with `ContextMenu`. `Select` is for fixed-option lists.

---

## `TagPill`

Compact tinted labels and removable chips. The accent comes from the first meaningful alphanumeric character of `colorKey` or `label`, so `.hero`, `#hero`, and `hero` share a tint. Each Latin letter has its own token-backed tint; digits use their own stable slots.

```tsx
import { TagPill } from '@ui/components/TagPill'

<TagPill label="div" size="xs" monospace />
<TagPill label=".hero" active onClick={editClass} onRemove={removeClass} />
<TagPill label="Owner account" muted />
```

Use `active` for selected/editing chips, `muted` when the label is informational rather than identity-colored, and `onRemove` for the inline close button. The remove action uses the shared `Button` primitive internally.

---

## `Dialog`

```tsx
import { Dialog } from '@ui/components/Dialog'

<Dialog
  open={open}
  onClose={onClose}
  title="Delete page?"
  tone="danger"
  footer={
    <>
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
      <Button variant="destructive" onClick={onConfirm}>Delete</Button>
    </>
  }
>
  <p>Are you sure? This can't be undone.</p>
</Dialog>
```

Action buttons go in the `footer` prop — there is no compound `Dialog.Actions` component. When `footer` is omitted, the footer row and its border are not rendered. `size` picks the width variant (`sm` 360px → `2xl` 820px, default `md`), and `tone="danger"` colours the eyebrow/header and swaps the role to `alertdialog`.

Text in the body is styled by the dialog itself (size, colour, line height, spacing between paragraphs, brighter `<strong>`). Write a plain `<p>`; add a class only for text with another role, such as an error or a field's hint.

`Dialog` traps focus, restores it on close, escape-closes, click-outside-closes (configurable). Modal by default. Replaces native `alert()` / `confirm()` (which are banned by `no-native-browser-dialogs.test.ts`).

**Modal shells must bind Escape on `document`, not as a React `onKeyDown` on the dialog element.** React's delegated handler only fires while focus sits inside the dialog subtree, and a click on any non-focusable spot in a panel blurs to `<body>` — outside that subtree — leaving Escape silently dead while backdrop click still works. Pair it with `tabIndex={-1}` on the panel so such clicks land on the panel instead of `<body>` and the Tab trap holds.

---

## `Tooltip`

```tsx
import { Tooltip } from '@ui/components/Tooltip'

<Tooltip content="Toggle preview mode">
  <Button variant="ghost" iconOnly aria-label="Preview"><PreviewIcon /></Button>
</Tooltip>
```

Replaces native `title="..."` (gated by `no-native-title-tooltips.test.ts`). Works on disabled buttons because `mouseenter` fires on disabled `<button>` elements.

Escape hides the tooltip but is **never consumed** — it keeps propagating to whatever surface owns the keystroke. Tooltips open on plain hover, so swallowing the key would kill Escape app-wide whenever the pointer happened to rest on a trigger.

`Button` accepts a `tooltip` prop and wraps itself — prefer that over composing `<Tooltip><Button .../></Tooltip>` for buttons.

`CursorTooltip` lives in the same module for canvas/editor chrome that must follow a pointer coordinate instead of anchoring to a trigger element.

---

## `Toast`

```tsx
// 1. Mount once in your app root
<ToastProvider />

// 2. Push from anywhere
import { pushToast } from '@ui/components/Toast'

pushToast({
  kind: 'success',           // 'success' | 'error' | 'info' | 'warning'
  title: 'Page published',
  body: 'Live at /about',
  location: 'toolbar',       // optional source tag for logs
})
```

Toasts auto-dismiss after a few seconds. Errors stay longer. Each kind picks the matching semantic token (`--success-*`, `--danger-*`, etc.).

For inline page-level errors, prefer `role="alert"` content over a toast — toasts are for **transient** feedback.

---

## `Alert`

Persistent inline notices use `Alert`. All four tones share the default button radius (`--input-radius`) and text size (`--text-s`). The background carries the tone.

| Tone | Surface | Use |
| --- | --- | --- |
| `info` (default) | Neutral overlay | Context or instructions |
| `success` | Green tint | A confirmed result or ready state |
| `warning` | Amber tint | A consequence, limitation, or condition needing attention |
| `danger` | Red tint | A failure or serious risk |

Use `title` for an optional heading and `action` for a related control. Warning and danger default to `role="alert"`. Use `role="status"` for a previously recorded condition that can be announced politely. Keep component-local styling to placement.

---

## `ContextMenu`

Two positioning modes:

**Point mode** — right-click at a viewport coordinate. Pass `animateExit` so the menu fades out before the caller unmounts it:

```tsx
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from '@ui/components/ContextMenu'

{menu && (
  <ContextMenu
    x={menu.x}
    y={menu.y}
    ariaLabel="Layer actions"
    animateExit
    onClose={() => setMenu(null)}
  >
    <ContextMenuItem onClick={onRename}>Rename</ContextMenuItem>
    <ContextMenuItem onClick={onDuplicate}>Duplicate</ContextMenuItem>
    <ContextMenuSeparator />
    <ContextMenuItem danger onClick={onDelete}>Delete</ContextMenuItem>
  </ContextMenu>
)}
```

**Anchor mode** — overflow `…` button that opens a dropdown below its trigger. Skip `animateExit` for instant close (the default):

```tsx
const triggerRef = useRef<HTMLButtonElement>(null)

<Button ref={triggerRef} variant="ghost" onClick={() => setOpen(true)}>…</Button>
{open && (
  <ContextMenu
    anchorRef={triggerRef}
    ariaLabel="Row actions"
    onClose={() => setOpen(false)}
  >
    <ContextMenuItem onClick={onEdit}>Edit</ContextMenuItem>
    <ContextMenuItem danger onClick={onDelete}>Delete</ContextMenuItem>
  </ContextMenu>
)}
```

**Exit animation (`animateExit`).** When `true`, a Dismiss (Escape / outside-click) plays a brief `data-closing` fade-out keyframe before `onClose` unmounts the menu. Item-selection always closes instantly regardless. Reopening the menu at a new coordinate cancels any in-flight exit. Default `false` keeps the instant close that anchored dropdowns (Select, combobox) rely on. Use `animateExit` for all point-anchored right-click context menus.

**Position recomputation.** Both hooks (`useAnchorPosition`, `usePointPosition`) attach a `ResizeObserver` to the menu element. When menu content grows after the first measuring frame — e.g. a model picker that lazy-loads its list — the position is recomputed immediately so the expanded panel never overflows the viewport. A menu that auto-flipped to open above its trigger for its initial short height will re-evaluate the flip and reposition correctly once the full content has loaded. The observer also fires on window resize and capture-phase scroll so the menu stays glued to its trigger during scrolling.

**Width constraints.** `minWidth` sets the lower bound, `width` sets the default rendered width, and `maxWidth` caps the rendered width after `matchAnchorWidth`. Use `matchAnchorWidth` for input-attached dropdowns, and add `maxWidth` when the anchor or row labels can be very long, such as selector pickers. Menu rows should still ellipsize their label text inside the capped width.

**Dismiss handling.** Outside `mousedown` and `contextmenu` events (capture phase) dismiss the menu without cancelling the underlying event — the first outside click both closes the menu and reaches the clicked element. Dismiss listeners attach to the parent document **and every same-origin iframe document** (`collectSameOriginDocuments` in `src/ui/lib/sameOriginDocuments.ts`), so clicking inside the canvas's per-breakpoint iframes correctly dismisses open menus. `anchorRef` gates dismiss handling (clicks inside the anchor element don't close the menu) and provides the rect for auto-flip positioning. `triggerRef` is dismiss-gate only — use it when the trigger is an editable input that must stay focused while the menu is open (e.g. `ClassPicker`). Items use `ContextMenuItem`, separators use `ContextMenuSeparator`, and nested menus use `ContextMenuSubmenu`.

**Submenus (`ContextMenuSubmenu`).** Opens a positioned flyout to the right of the trigger row (flips left when it doesn't fit). Hover or `ArrowRight` opens; `ArrowLeft` / `Escape` closes the submenu only (not the parent). For outside-click dismissal, the flyout belongs to its nearest `ContextMenu` even though it renders in `document.body`. Clicking a submenu item calls `onClose` to close the parent menu:

```tsx
import { ContextMenu, ContextMenuItem, ContextMenuSubmenu } from '@ui/components/ContextMenu'
import { PlusIcon } from 'pixel-art-icons/icons/plus'

<ContextMenu x={menu.x} y={menu.y} ariaLabel="Insert" animateExit onClose={close}>
  <ContextMenuSubmenu label="Insert here" icon={<PlusIcon size={12} />} onClose={close}>
    <ContextMenuItem onClick={onInsertText}>Text block</ContextMenuItem>
    <ContextMenuItem onClick={onInsertImage}>Image</ContextMenuItem>
  </ContextMenuSubmenu>
  <ContextMenuItem danger onClick={onDelete}>Delete</ContextMenuItem>
</ContextMenu>
```

For searchable submenus that host a non-menuitem widget (e.g. a search input), pass `closeOnItemClickOnly` so only actual `[role="menuitem"]` clicks close the panel — clicking the input doesn't dismiss it.

---

## `Section`, `ControlRow`

Layout primitives for property panels.

`Section` is a collapsible accordion block. Each instance manages its own open/closed state via `defaultOpen` (the initial value). `forceOpen` overrides local state and keeps the section always open. The `flush` prop removes the section's own vertical padding so spacing comes entirely from the parent container's grid gap — used by the Properties panel (1px-gap card pattern). The `indicator` prop renders a small green dot next to the title to signal active state (e.g. properties are set in this section).

`ControlRow` requires a `propKey` — it drives the `htmlFor`/`id` linkage between the label and the control (override with `inputId`). `label` is optional and falls back to `propKey`; pass `label=""` to suppress the label row entirely. `labelSuffix` holds inline metadata after the label (a unit, a validation error). `labelAction` holds one small row action at the end of the label row, hidden until the row is hovered or focused (the site editor's bind-to-data affordance goes here, never over the control).

```tsx
import { Section } from '@ui/components/Section'
import { ControlRow } from '@ui/components/ControlRow'

<Section title="Spacing" defaultOpen>
  <ControlRow propKey="marginTop" label="Margin top">
    <Input value={mt} onChange={(e) => setMt(e.target.value)} unit="px" />
  </ControlRow>
  <ControlRow propKey="marginBottom" label="Margin bottom">
    <Input value={mb} onChange={(e) => setMb(e.target.value)} unit="px" />
  </ControlRow>
</Section>

{/* With indicator dot, icon, and flush (Properties panel pattern) */}
<Section
  title="Layout"
  icon={LayoutIcon}
  defaultOpen={sectionsExpanded}
  indicator={hasSetProperties}
  meta="3 set"
  flush
>
  {/* content */}
</Section>
```

---

## `Widget`

The borderless tile-card pattern used by the dashboard. Borderless on a darker parent surface with a 1px grid gap.

```tsx
import { Widget } from '@ui/components/Widget'

<Widget widgetId="visitors" title="VISITORS" tint="mint" span={4} editing={editing}>
  <div>2 unique</div>
  <Sparkline data={...} tint="mint" />
</Widget>
```

`widgetId` identifies the card to the dashboard's DnD layer, `span` is the grid column span (1–12, forwarded as `data-span`), and `editing` is true while the dashboard is in customize mode (drag handle + hover ring become visible) — widget bodies receive it from the dashboard and pass it straight through.

| `tint`    | Color           | Typical category                        |
|-----------|-----------------|-----------------------------------------|
| `mint`    | `#8ee6c8`       | "Saved / system / status"                |
| `lilac`   | `#c8b6ff`       | "Pages / structure"                     |
| `sky`     | `#9bdcff`       | "Storage / data / configuration"        |
| `peach`   | `#ffc7a8`       | "Posts / media / activity"              |

`Widget` is the **canonical implementation** of the tile-card pattern — see [docs/design.md](../design.md). Build any equivalent tile by reusing `Widget`, not by recreating the pattern.

---

## `Tabs`

ARIA-correct, keyboard-navigable tab compound component. Implements WAI-ARIA "tabs with automatic activation" — arrow keys move focus AND change the active value simultaneously. Each trigger renders the shared `Button` primitive (`primary` when active, `secondary` otherwise) — the section-tab pattern used by the Users and Account pages. Distinct from `SegmentedControl` (compact editor-panel view switching) and `RangeTabs` (pill segmented control in widget headers). Panels lazy-mount by default; pass `keepMounted` to a `TabPanel` whose children hold state that must survive tab switches.

`TabList` and `TabPanel`s may live in different subtrees of the same `<Tabs>` provider — e.g. the tab row passed to `AdminPageLayout`'s `tabs` slot while the panels render as page children.

```tsx
import { Tabs, TabList, Tab, TabPanel } from '@ui/components/Tabs'

const [activeTab, setActiveTab] = useState<'overview' | 'settings'>('overview')

<Tabs value={activeTab} onChange={setActiveTab}>
  <TabList ariaLabel="Plugin sections">
    <Tab value="overview">Overview</Tab>
    <Tab value="settings">Settings</Tab>
  </TabList>
  <TabPanel value="overview">
    <OverviewContent />
  </TabPanel>
  <TabPanel value="settings">
    <SettingsContent />
  </TabPanel>
</Tabs>
```

| Component | Required props | Notes |
|-----------|---------------|-------|
| `Tabs`    | `value`, `onChange` | Context provider. Generic on `TValue extends string`. |
| `TabList` | `ariaLabel` | Renders `role="tablist"`, owns arrow-key navigation. |
| `Tab`     | `value` | Renders a `Button` with `role="tab"` (`primary` when active, `secondary` otherwise). Active tab is in the natural focus order; inactive tabs use `tabIndex={-1}`. Optional `testId` forwards `data-testid`. |
| `TabPanel`| `value` | Renders `role="tabpanel"`, `hidden={!isActive}`. Children unmount while inactive unless `keepMounted` is set; the panel element itself stays in the DOM so `aria-controls` always resolves. |

**Do not** hand-roll a `role="tablist"` div — this is gated by `no-plugin-tab-shells.test.ts`. Use `<Tabs>` / `<TabList>` from `@ui/components/Tabs` instead.

**`RangeTabs`** is a separate compact segmented-control for numeric range pickers (spacing scales, date ranges). It is not interchangeable with `Tabs`.

---

## `Kbd` and `ShortcutKeys`

Single keycap and full shortcut-sequence primitives. The one canonical keycap style across the admin — used by the Spotlight footer, module inserter legend, and keybindings help screen.

```tsx
import { Kbd, ShortcutKeys } from '@ui/components/Kbd'

// Single keycap
<Kbd>⌘</Kbd>
<Kbd>esc</Kbd>

// Full shortcut — splits "⌘K" into [⌘][K], "Ctrl+Shift+P" into [Ctrl][Shift][P]
<ShortcutKeys label="⌘K" />
<ShortcutKeys label="Ctrl+Shift+P" />
```

`ShortcutKeys` is marked `aria-hidden="true"` by default because the surrounding element usually labels the action. Pass `aria-hidden={false}` (or `"false"`) when there is no other label.

The label-splitting logic ("⌘⇧P" → `['⌘', '⇧', 'P']`) lives in `splitShortcut.ts` inside the module — internal to `ShortcutKeys`, not exported from the barrel.

---

## `Tree*` (canvas / DOM panel rows)

Tree rows live in `src/admin/pages/site/ui/Tree/`, not in `src/ui/components/`. They're admin-specific (DOM panel, site explorer, layers panel).

```tsx
import { TreeContainer, TreeRow, TreeChevron, TreeIconSlot, TreeLabel } from '@site/ui/Tree'
```

Use these for any hierarchical row list. The DOM panel and Site Explorer both rely on this contract for tree semantics, drag/drop row affordances, depth indentation, chevrons, selection highlight (`--canvas-selection-ring`), and density (`data-editor-density='comfortable'`).

---

## Composition: `cn`

```ts
import { cn } from '@ui/cn'

<button className={cn(styles.btn, isActive && styles.active, props.className)} />
```

`cn` accepts strings and falsy values (`false` / `null` / `undefined`, which are dropped). Returns a single string. 3 lines of source. **Do not** add `clsx`, `tailwind-merge`, `class-variance-authority`, or `@radix-ui/*`.

---

## Dynamic CSS via custom properties

The only legitimate use of inline `style` is **dynamic CSS custom properties** the static CSS Module reads back:

```tsx
<div
  className={styles.surface}
  style={{ '--surface-min-h': `${minHeight}px` } as CSSProperties}
/>
```

```css
.surface {
  min-height: var(--surface-min-h);
}
```

Use this when the value is genuinely runtime (resize handle drag, computed bbox, user input). Don't use it as a Tailwind escape hatch.

---

## Adding a new primitive

1. Create `src/ui/components/<Name>/<Name>.tsx`, `<Name>.module.css`, `index.ts`.
2. Export from the primitive folder's `index.ts` so consumers import from `@ui/components/<Name>`.
3. CSS uses tokens from `src/styles/globals.css` — never hardcoded colors, font sizes, or spacing values.
4. Composition uses `cn` from `@ui/cn`.
5. Icons come from `pixel-art-icons/icons/<name>` (deep-imported).
6. If it replaces a bare HTML control (`<button>` etc.), update the matching architecture test (e.g. `button-primitive-usage.test.ts`).
7. Add a row to the table above in this doc.
8. Add a one-line entry to [docs/design.md](../design.md) "Components" table.

The primitive must work entirely with existing design tokens. If you need a new color, radius, font-size, or spacing token, add it to `globals.css` first and update [docs/reference/design-tokens.md](design-tokens.md).

---

## Forbidden patterns

| Pattern                                          | Use instead                                  |
|--------------------------------------------------|----------------------------------------------|
| `<button>` in admin code                         | `<Button variant="...">`                     |
| `react-loading-skeleton` / `<Skeleton>` from a third-party package | `Skeleton*` from `@ui/components/Skeleton` — the local primitive owns the shimmer animation |
| `<input className="...">`                        | `<Input>`                                    |
| `<input type="checkbox">`                        | `<Checkbox>` or `<Switch>`                   |
| `<select>`                                       | `<Select>`                                   |
| Native `alert('...')` / `confirm('...')`         | `<Dialog>` or `pushToast({ kind: 'error' })` |
| `title="..."` for a hover hint                   | `<Tooltip>` or Button's `tooltip` prop       |
| `lucide-react`, `heroicons`, inline SVG strings  | `pixel-art-icons/icons/<name>`               |
| `clsx`, `tailwind-merge`, `cva`, `@radix-ui/*`   | `cn` from `@ui/cn`                           |
| `style={{ color: 'white' }}`                     | CSS Module class                             |
| `style={{ '--x': value }}` for static values     | Use a CSS Module class — `--x` is for runtime-only values |
| Recreating the tile-card look manually           | `<Widget tint="...">`                        |
| Building tree rows from scratch                  | `Tree*` from `@site/ui/Tree`                 |

---

## Related

- [docs/design.md](../design.md) — design principles, surface systems, design rules
- [docs/reference/design-tokens.md](design-tokens.md) — complete token catalog
- [docs/architecture.md](../architecture.md) — primitive layer in the system
- [docs/features/canvas-iframe-per-frame.md](../features/canvas-iframe-per-frame.md) — cross-realm iframe dismiss (why `ContextMenu` attaches to iframe documents)
- Source-of-truth files:
  - `src/ui/components/` — all primitive folders
  - `src/ui/cn.ts` — class composition helper
  - `src/styles/globals.css` — all design tokens
  - `src/ui/components/Widget/Widget.module.css` — canonical tile-card implementation
  - `src/ui/components/Button/Button.module.css` — canonical button (with `!important` exception)
  - `src/ui/lib/sameOriginDocuments.ts` — `collectSameOriginDocuments`, `isNode`
  - `src/ui/components/ContextMenu/useDeferredClose.ts` — exit-animation deferred close hook
  - `src/ui/components/ContextMenu/useAnchorPosition.ts` — anchor-based auto-flip positioning hook
  - `src/ui/components/ContextMenu/usePointPosition.ts` — point-anchored viewport-fit positioning hook
- Gate tests:
  - `src/__tests__/architecture/button-primitive-usage.test.ts`
  - `src/__tests__/architecture/ui-primitives-location.test.ts`
  - `src/__tests__/architecture/no-native-browser-dialogs.test.ts`
  - `src/__tests__/architecture/no-native-title-tooltips.test.ts`
  - `src/__tests__/architecture/no-third-party-icons.test.ts`
  - `src/__tests__/architecture/direct-icon-imports.test.ts`
  - `src/__tests__/architecture/no-tailwind-deps.test.ts`
  - `src/__tests__/architecture/noTailwindUtilities.test.ts`
  - `src/__tests__/architecture/css-token-policy.test.ts`
