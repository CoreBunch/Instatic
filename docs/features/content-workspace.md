# Content Workspace

The admin UI for creating and editing content entries across collections, accessible at `/admin/content`.

The Content workspace renders a three-pane shell — explorer sidebar, document canvas, and settings panel — using `AdminWorkspaceCanvasLayout`. Collections map to `data_tables` of `kind: 'postType'`; entries are `data_rows`. The body field stores and round-trips through a single Tiptap/ProseMirror document serialized to markdown.

---

## TL;DR

- **Entry:** `ContentPage.tsx` → `AdminWorkspaceCanvasLayout` — left sidebar, canvas, right settings panel.
- **Body editor:** `TiptapBodyEditor` — one ProseMirror document, not a block list. Body persists as markdown text in the `body` cell.
- **Inline marks:** bubble menu (B / I / code / strike / link). Block inserts: slash menu (`/`) + notch quick-actions.
- **Canvas modes:** `write` (bare editor surface) and `live` (entry rendered inside its template with real site styles).
- **Settings panel:** `ContentSettingsPanel` — entry-specific; hidden when no entry is selected. Reopened via the top-right notch when collapsed.
- **Hooks:** `useContentWorkspace` (CRUD + selection), `useContentEntryDraft` (field state + save/publish), `useContentMediaPicker` (media modal + featured media).
- **AI assistant:** `ContentAgentMount` docks the shared Agent Panel in the content rail. `useContentToolBridge`, mounted by `ContentPage`, exposes the live workspace to both the built-in agent and scoped MCP relay even when the panel is closed, so writes mutate the open draft/editor state rather than stale database rows.

---

## Component structure

```text
ContentPage.tsx
├── AdminWorkspaceCanvasLayout
│   ├── contentSidebar → ContentSidebar
│   │   ├── ContentExplorerPanel    ← collection + entry list, context menus
│   │   ├── MediaExplorerPanel      ← shared media panel in the content rail
│   │   └── ContentAgentMount       ← AI assistant panel
│   ├── contentCanvas → ContentDocumentCanvas
│   │   ├── CanvasNotch             ← quick-insert actions (Heading, Text, Media, Data token)
│   │   ├── ContentModeToggle       ← write / live mode switch
│   │   ├── TiptapBodyEditor        ← ProseMirror body surface
│   │   │   ├── BodyBubbleMenu      ← floating marks toolbar (B/I/code/strike/link)
│   │   │   ├── BodyFloatingMenu    ← block-type switcher on empty lines
│   │   │   ├── BodySlashMenu       ← slash (/) command menu
│   │   │   └── MediaNodeToolbar    ← toolbar on selected media nodes
│   │   └── LiveCanvas              ← template-rendered live preview
│   └── contentRightPanel → ContentSettingsPanel (entry-specific; absent when no entry)
```

---

## Body editor

`TiptapBodyEditor.tsx` is a single Tiptap 3 / ProseMirror document — not a list of independent block widgets.

The document schema (StarterKit, tables, the media node) is one list, `bodyDocumentExtensions()` in `src/admin/pages/content/bodyDocumentExtensions.ts`, shared by `TiptapBodyEditor` (write mode) and `LiveCanvas` (live mode). Each surface adds only its own behaviour extensions on top. Everything in that list must survive the markdown round trip below. Formatting that markdown cannot store is not offered: there is no text alignment in the body editor, because an alignment could not be saved or published. Alignment belongs to the template, as a style on the Outlet or on a class the site's CSS targets.

### Storage

The canonical body is a **markdown string** in the `body` cell of the data row. The editor converts on each change:

```text
markdown text (stored) ←→ ProseMirror JSON (in-editor)
```

Round-trip functions live in `src/core/markdown/markdownDocument.ts`:
- `markdownToProseMirrorDoc(md)` — parse markdown → ProseMirror node tree
- `proseMirrorDocToMarkdown(doc)` — serialize ProseMirror node tree → markdown

The inline serializer (`src/core/markdown/inlineMarkdown.ts`) writes the marks of a block as nested markdown. Editor marks can overlap (bold over "one two", a link over "two three") but markdown delimiters only nest, so at each text run the mark that continues furthest is opened outermost, and a span is closed early where a mark that outlives it begins, then reopened inside that mark: `**one** [**two** three](url)`. A link is never split in two. Two limits remain, both in how CommonMark reads delimiters. It ignores a `**`, `*` or `~~` that has a letter on one side and punctuation such as `[`, `)` or `<u>` on the other, so emphasis that ends on a link and is followed directly by a letter (`**a [b](url)**c`) reads back as literal asterisks. And bold and italic that share an edge meet as `***`, which does not always read back the way it was written (`***one* two *three***`). Whitespace at the edge of a bold, italic or strike span is moved outside its delimiters (`**word** `, never `**word **`), since CommonMark ignores a delimiter next to whitespace. A link URL that CommonMark cannot read back as a bare destination (whitespace, unbalanced parentheses, a backslash, or a leading `<`) is written between angle brackets (`[PDF](<https://e.com/a b.pdf>)`); every other URL is written bare. A link title is kept as `[text](url "title")`; the editor has no control for it, so it only comes from markdown written or imported elsewhere.

Stored markdown does not always read back as the same text: `* item` is written as `- item`, and a list numbered `1. 1. 1.` as `1. 2. 3.`. `BodyMarkdownSync` (`src/admin/pages/content/utils/bodyMarkdownSync.ts`) stands between each editor and its parent, so a body keeps its stored text until somebody edits it, and gets it back when every edit is undone. An editor update without a changed text (becoming editable, loading another entry) is not reported, so opening an entry never marks it as an unsaved draft.

The serializer produces stable, idempotent output. Existing entries load with no migration; the grammar is a strict superset of what was stored before.

Text that would read back as another block is escaped at the start of its line (`escapeBlockStarts` in `markdownDocument.ts`): a paragraph that says `- note`, `1. note` or `## note` is stored as `\- note`, `1\. note`, `\## note`. Only real markers are escaped, so `-5` and `#tag` are stored as typed.

Inline parsing lives in `src/core/markdown/inlineTokens.ts`. Media is a block in the editor, so a paragraph, list item or table cell is split at each image (`inlineTokensToBlocks`). An image inside a link is the exception: it becomes its alt text.

A table cell in the editor holds blocks, a GFM cell holds one line of inline text. `src/core/markdown/tableCells.ts` bridges the two: a single paragraph is stored as its text, every other block as a plain HTML tag with markdown inside (`<ul><li>**one**</li></ul>`, `<p>…</p>`, `<pre><code>…</code></pre>`), images as `![alt](src)`. Only the exact tags it writes are read back as blocks. Tags with other attributes, or that do not match up, stay source text.

Raw HTML is editable source text. Serialization preserves complete HTML blocks and inline tag syntax, including image URLs and attribute values, using the same `marked` grammar as parsing. Ordinary text outside inline tags still receives Markdown escaping. Published HTML continues through the publisher's sanitizer; preserving source does not bypass sanitization.

### Supported grammar

| Category | Examples |
|----------|---------|
| Inline marks | `**bold**`, `*italic*`, `` `code` ``, `~~strike~~`, `[link](url)` |
| Line breaks | Shift+Enter is saved as inline `<br>`, which also works in headings and table cells; `\` or two spaces before a newline read as a break too |
| Headings | `## H2`, `### H3`, `#### H4` (`# H1` normalised to `## H2` — H1 is reserved for the title) |
| Lists | `- ` / `* ` bullets, `1. ` ordered, nested via 2-space indents |
| Block quote | `> ` |
| Code block | triple-backtick fence with optional language |
| Horizontal rule | `---` |
| Tables | GFM pipe-table syntax. A `\|` in a cell is saved as `\\|`, also inside code. Lists, images, several paragraphs and other blocks in a cell are saved as HTML tags on the same line, and published. The editor writes every separator cell as `---`, so a column alignment written by hand (`:---:`) is lost the first time the entry is saved from the editor |
| Media | `![alt](src)` for images, `@[video](src)` for videos (a video is stored and shown in the editor but is not published, see below) |
| Raw HTML | HTML blocks and inline tags retain their source syntax through edits |
| Data tokens | `{source.field}` — plain inline text in the editor; resolved by the publisher at render time |

### What the published page shows

The grammar above is what the body field stores. What reaches a visitor is decided by the sanitizer profile every entry body is rendered through, `RICHTEXT_CONTENT_CONFIG` in `src/core/sanitize.ts`, on the published page and on the Site editor canvas alike (both go through `resolveDynamicProps` in `src/core/templates/dynamicBindings.ts`).

| Body content | Published |
|--------------|-----------|
| Paragraphs, headings, lists, quotes, code, inline marks, links, line breaks | Yes |
| Images, `<figure>`, `<figcaption>` | Yes. An image keeps its `src` only when it is `http(s)` or a same-origin path |
| Horizontal rule (`---`, `<hr>`) | Yes, as a bare `<hr>` |
| Tables (pipe syntax or raw HTML) | Yes: `<table>`, `<caption>`, `<thead>`, `<tbody>`, `<tfoot>`, `<tr>`, `<th>`, `<td>` |
| Table attributes | `align` (`left`, `center`, `right`), `colspan` and `rowspan` (1 to 999) on `<th>` / `<td>`, `scope` on `<th>`, plus `class`, `id` and `title`. Nothing else: no `style`, `width`, `height`, `bgcolor`, `background` or `<col>` |
| Column alignment | A pipe table's `:---`, `:---:`, `---:` publishes as `align="left"`, `align="center"` or `align="right"` on each cell of the column. Style it further from the site's CSS (`td[align="right"]`) |
| Video (`@[video](src)`, raw `<video>`, `<audio>`, `<iframe>`) | **No.** The editor's Media picker, the slash menu's Media item and a dropped or pasted video file all insert a video that plays in the editor and is saved as `@[video](src)`, but the sanitizer removes the `<video>` element, so the published page and the Site editor canvas show nothing in its place. To publish a video, place a Video module on the template |
| Scripts, event handlers, forms, inline styles | No |

Gated by `src/__tests__/publisher/outletEntryBody.test.ts` and `src/__tests__/core/sanitize.test.ts`.

### Insertion surfaces

| Surface | How |
|---------|-----|
| Bubble menu | Appears on text selection — bold / italic / code / strike / link. A bare web address typed into the link field (`www.example.com`, `example.com/pricing`) is stored with `https://` in front (`utils/linkInput.ts`); paths, `#anchors`, `?queries`, `{tokens}` and URLs with a scheme are stored as typed |
| Slash menu (`/`) | Contextual command menu at the caret — headings, lists, quote, code block, divider, table, media, data token |
| Canvas notch | Top-center quick-action buttons — Heading, Text, Media, Insert data token. It does not show the Site editor's module picker. |
| Input rules | `# ` → H1 (normalised), `## ` → H2, `**x**` → bold, `- ` → bullet, `` ``` `` → code block, etc. |

### Imperative handle

`ContentDocumentCanvas` holds a `ref` to a `TiptapBodyEditorHandle`:

```ts
interface TiptapBodyEditorHandle {
  focusStart: () => void
  insertText: (text: string) => void
  insertMedia: (attrs: MediaAttributes) => void
  appendBlock: (kind: 'heading' | 'paragraph') => void
}
```

The parent calls this handle from the title-Enter handler, the notch actions, and the media-picker confirmation. The editor owns its own ProseMirror state; the parent never holds the doc tree.

### Why not drag-and-drop block reorder

The content editor is a document surface (one ProseMirror doc), not a visual editor canvas. Block reorder is done via cut/paste or keyboard move. Drag handles are the right primitive for the visual editor, not a writing surface.

---

## Collections and entries

Collections are `data_tables` with `kind: 'postType'`. The four system tables (`posts`, `pages`, `components`, `layouts`) are present on every install; additional collections use the Data workspace's `NewTableDialog` in its collection variant, which fixes the kind to `postType` and exposes the same full schema composer without the table-kind switch.

`ContentExplorerPanel` renders all collections and their entries. Per-entry operations (publish, convert to draft, rename, duplicate, delete, move to collection) are exposed via context menus (`ContextMenu` per row).

`useContentWorkspace` (`src/admin/pages/content/hooks/useContentWorkspace.ts`) owns all collection and entry CRUD, loading state, and selection. It does not hold draft field state — that lives in `useContentEntryDraft`.

---

## Settings panel and reopen notch

On phones, selecting or saving a post respects a closed Settings panel so the document stays visible. The canvas notch opens Settings when the author needs it.

`ContentSettingsPanel` is the right-hand panel. It is entry-specific: it renders only when an entry is selected (`contentRightPanel` is `undefined` when `workspace.selectedEntry` is `null`).
`AdminWorkspaceCanvasLayout` treats an absent `contentRightPanel` as "no right panel available",
so a persisted open state never reserves an empty right rail on a fresh install or after the last entry is cleared.

The panel exposes: status selector, a **Published on** date (see "Publish dates" below), slug, author (if the user has `canEditAnyContent`), collection (move entry), SEO title, SEO description, featured media — followed by the collection's **custom (non-built-in) fields**, rendered generically through the Data workspace's `CellEditorRenderer` (`context="detail"`). Relation fields open the shared `RelationPickerDialog` (target-table rows resolved for display by `useRelationTargetRows`); media fields carry their own picker. `pageTree` / `fieldSchema` fields are excluded — their cells hold whole documents, not values. Custom values live in `useContentEntryDraft`'s `customCells` and save through the same Save / Publish lifecycle as the built-ins.

When the panel is collapsed and an entry is selected, `AdminWorkspaceCanvasLayout` renders a compact notch in the top-right corner of the canvas (`data-testid="content-settings-notch"`) with a button labelled "Open settings panel". Clicking it reopens the panel without changing the selected entry. See [docs/editor.md](../editor.md) — "Admin shell layout" for the notch's implementation context.

---

## Canvas modes

`ContentModeToggle` switches between:
- **Write** (`contentMode === 'write'`): bare editor surface (`ContentDocumentCanvas` with `TiptapBodyEditor`).
- **Live** (`contentMode === 'live'`): entry rendered inside its template via `LiveCanvas`, with real site styles and inline editing.

The mode switch is client-only. The markdown body is the source of truth in both modes.

Write mode's typography is admin CSS and is not published. The published body is plain semantic HTML styled only by the site's own CSS, which Live mode shows. The elements and the selectors that reach them are listed in [templates.md](templates.md) under "Styling the entry body".

---

## Hooks

| Hook | Source | Owns |
|------|--------|------|
| `useContentWorkspace` | `hooks/useContentWorkspace.ts` | Collection list, entry list, selection, CRUD operations, error state |
| `useContentEntryDraft` | `hooks/useContentEntryDraft.ts` | In-memory field state (`title`, `body`, `slug`, `featuredMediaId`, `seoTitle`, `seoDescription`, plus `customCells` for the collection's non-built-in fields), save / publish / status-change handlers |
| `useContentMediaPicker` | `hooks/useContentMediaPicker.ts` | Media picker modal open/close, featured media asset hydration, body media insert |

---

## AI assistant

The Content workspace has its own `content` chat scope, mounted as the `agent` panel in `ContentSidebar` when the current user has `ai.chat`.

`ContentAgentMount` creates a fresh per-page `AgentSlice` store (`contentAgentStore.ts`) for the visible chat panel. Independently, `ContentPage` always mounts `useContentToolBridge`, which registers a `ContentBridgeHandle` and the `content` MCP stream for as long as the workspace is open. The handle reads the current collections, selected entry, draft fields, schema, and current user via refs so either caller sees the same state the user sees. Tool writes go through that handle and then through `useContentWorkspace` / `useContentEntryDraft`, which keeps unsaved body/title/SEO/media changes and sidebar selection in sync. `content_set_active_document` loads an uncached row by id, switches across post-type collections without waiting for the target sidebar list, and commits the workspace and draft focus before it returns so an immediately following write targets the selected document.

The server registers 15 content-scope tools:

| Group | Tools |
|---|---|
| Server reads | `content_list_collections`, `content_get_collection_schema`, `content_list_documents`, `content_get_document`, `content_search_documents`, `content_list_users`, `content_list_media` |
| Browser writes/navigation | `content_create_document`, `content_delete_document`, `content_set_document_status`, `content_set_document_field`, `content_set_document_fields`, `content_set_document_author`, `content_set_active_document`, `content_set_active_collection` |

Body content is exchanged with the model as markdown. The browser bridge converts it to/from the Tiptap document when applying field writes, so the persisted `body` cell remains the same markdown source of truth used by the manual editor.

### Publish dates

An entry's publish date (`data_rows.published_at`, copied onto each `data_row_versions` row that loops and templates read) is set once and then kept:

- The **first publish** stamps the current time — unless the entry already carries a date.
- A **re-publish** (e.g. after a correction) keeps the existing date. Only unpublishing, reverting to draft, or scheduling clears it; the next publish then stamps a fresh one.
- **Published on** in the settings panel calls `PATCH /admin/api/cms/data/rows/:id/published-at` (`{ at }`). On a live entry it rewrites the date on the row and its active version and refreshes the baked artefacts (no new version, the draft is not published). On a draft it stores the date, and the next publish adopts it. This is the path for backdating migrated posts. `{ at: null }` (emptying the field) removes a date stored on an entry that is not live, so the next publish stamps the current time again.
- `POST /rows/:id/publish` accepts an optional `{ publishedAt }`; MCP / agent clients reach it through `content_set_document_status` with `status: 'published'` and `publishedAt`.
- Dates may lie anywhere in the past but not in the future (that is what scheduling is for). The server rejects a future date with `400`; the panel refuses it next to the field before any request is sent. Because a date is never in the future, it can neither hide a live entry nor reveal one early: visibility depends on `status` alone.
- The endpoint answers `400` for a scheduled entry (its date is the moment the schedule fires, and the field is hidden for it), for `{ at: null }` on a live entry (a live entry always carries a date), and for pages (they publish through the site pipeline and do not take a custom date).
- Same capability as publishing (`content.publish.own` / `content.publish.any`), main only.
- The panel field is a `datetime-local` input, so editors pick the date in their browser's time zone; it is stored as a UTC instant.
- Entries published before this behaviour existed keep the date of their last publish. There is no backfill; correct an entry with **Published on** where the original date matters.

`content_create_document` always creates a draft. Publishing or scheduling is deliberately a follow-up `content_set_document_status` call so the dedicated `content.publish.own` / `content.publish.any` capability gate cannot be bypassed through creation.

---

## Forbidden patterns

| Pattern | Why |
|---------|-----|
| Mutating block state via a block ID list | There are no blocks — one ProseMirror document, not a `ContentBlock[]` list |
| Calling `insertText` / `insertMedia` without checking `bodyEditorRef.current` | The ref is null before the editor mounts |
| Storing ProseMirror JSON in the `body` cell | Body is always markdown text; the editor does the conversion |
| Adding `useMemo` / `useCallback` in ContentPage or its hooks | React Compiler handles memoization; the only exception is async handlers extracted to module scope to avoid compiler bail-out (see `useContentEntryDraft`) |
| Opening the settings panel via a forced `setPropertiesPanel({ collapsed: false })` on mount | The persisted layout is the source of truth; only user actions (selecting an entry, clicking the notch) open the panel |
| Mutating content-agent writes directly against repositories | The browser bridge owns writes so unsaved draft state and the open Tiptap editor do not desync |

---

## Related

- [docs/editor.md](../editor.md) — admin shell layouts, `AdminWorkspaceCanvasLayout`, notch implementation
- [docs/features/data-workspace.md](data-workspace.md) — parallel workspace pattern for raw data tables
- [docs/features/content-storage.md](content-storage.md) — `data_tables` + `data_rows` schema, field types
- [docs/features/media.md](media.md) — media workspace, `MediaPickerModal`, upload pipeline
- [docs/features/agent.md](agent.md) — shared AI runtime, content-scope tools, and browser bridge
- Source-of-truth files:
  - `src/admin/pages/content/ContentPage.tsx` — workspace mount point
  - `src/admin/pages/content/agent/ContentAgentMount.tsx` — content Agent Panel mount
  - `src/admin/pages/content/agent/useContentToolBridge.ts` — always-mounted live handle + scoped MCP bridge registration
  - `src/admin/pages/content/agent/contentBridge.ts` — content agent browser-tool dispatcher
  - `src/admin/pages/content/agent/contentBridgeHandle.ts` — live content workspace bridge handle
  - `src/admin/pages/content/TiptapBodyEditor.tsx` — body editor
  - `src/admin/pages/content/bodyDocumentExtensions.ts` — body document schema shared by write and live mode
  - `src/admin/pages/content/hooks/useContentWorkspace.ts` — collection/entry state
  - `src/admin/pages/content/hooks/useContentEntryDraft.ts` — field draft state
  - `src/core/markdown/markdownDocument.ts` — markdown ↔ ProseMirror round-trip
  - `src/core/markdown/inlineMarkdown.ts` — inline mark serializer (delimiters, edge whitespace)
  - `src/core/markdown/htmlPassthrough.ts` — preserve HTML syntax while escaping Markdown text
  - `src/admin/layouts/AdminWorkspaceCanvasLayout/AdminWorkspaceCanvasLayout.tsx` — workspace shell + notch
