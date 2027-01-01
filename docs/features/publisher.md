# Publisher

The publisher — the page-tree-to-HTML/CSS renderer. Takes a `Page` (a `NodeTree<PageNode>`) plus a `SiteDocument` and emits a clean, standalone HTML document. Production publishes link up to four hashed CSS bundles (`reset`, `framework`, `style`, `userStyles`); inline preview/test renders can still emit one `<style>` block.

The published output has **no framework runtime**, **no client-side hydration of layout**, and **no decorative markup** the browser doesn't need. Plugins can inject frontend assets at four anchor points (`head`, `head-end`, `body-start`, `body-end`), but the page structure itself is static.

---

Published module scripts are minified by `server/publish/runtime/bundleScripts.ts`. Canvas bundles remain readable with inline source maps; classic scripts retain their original bytes. The runtime manifest carries an external classic script’s imported `defer` flag into its published HTML tag.

## TL;DR

- Entry point: `publishPage(page, site, registry, options?)` in `src/core/publisher/render.ts`. Returns `{ filename, html, jsModuleIds }`, where `html` is the full document string and `jsModuleIds` are per-page module-JS candidates for the server injection pass.
- Recursion: `renderNode(nodeId, config, acc)` in `renderNode.ts`. Bottom-up walk. Two specialized renderers hook in for `base.visual-component-ref` and `base.loop`.
- Hidden nodes (`node.hidden`) are pruned at the top of `renderNode`, before unknown-module comments, dynamic holes, specialized renderers, standard rendering, or CSS collection.
- Per-node flow: render children → resolve effective + dynamic props → `escapeProps` → call `module.render(props, renderedChildren)` → collect deduped CSS → inject author class names.
- CSS is deduped by `moduleId` via `CssCollector` (~60–80% size reduction on typical pages).
- Module `render()` is a **pure function**: no DOM, no React, no side effects (Constraint #179).
- Every node's props pass through `escapeProps` before `render()` (Constraint #211).
- Server-side wrappers (`server/publish/publicRouter.ts` → `publicRenderer.ts` → `publishedHtmlPipeline.ts`) call `publishPage`, run plugin filters, and return the HTML in the visitor response.
- Output is routed through a three-layer publishing pipeline: **Layer A** bakes pages to `uploads/published/current/<route>.html` at publish time (complete documents for fully-static pages, static shells with holes for dynamic pages, atomic two-slot pointer-file swap). **Layer B** memoises dynamic page renders in an in-memory LRU keyed by `(urlPath, canonicalQuery)` with per-entry version tracking; `canonicalQuery` is the output of `canonicalRenderQuery()` (in `loopPrefetch.ts`), which keeps only `loop_<nodeId>_page` pagination params — arbitrary junk params collapse to `''` so they never mint new cache slots; `bumpPublishVersion()` evicts lazily and version capture at render start discards results from mid-flight publishes. **Layer C** emits `<instatic-hole>` placeholders for nodes auto-classified as request-dependent; a ~1.1 KB `IntersectionObserver` runtime lazy-loads each fragment via `/_instatic/hole/<nodeId>?v=<snapshotHash>&u=<page-url>`.
- Auto-classification lives in `src/core/publisher/dynamicDetection.ts:findDynamicNodeIds` — one walker, four detection rules plus a loop body promotion step (Rule 3.5), used by `render.ts`'s empty-set static check (Layer A) and `renderNode`'s placeholder emission (Layer C). Authors don't toggle anything.

---

## Publishing one page

`publishDataRow` routes `pages` rows through the site snapshot publisher, including scheduled publishes. It combines the selected row's draft with the last published shared settings, files, styles, components and other published pages. Other draft edits and never-published pages stay private. A first full-site publish is required; a missing published component or a slug still owned by another published page returns a conflict without changing the publication.

The existing site pipeline rebuilds runtime assets and swaps a complete disk slot, including other pages' dynamic shells and entry routes. It creates refreshed page versions referencing one coherent snapshot; unrelated rows retain their draft cells, status, timestamps and publisher attribution. Public page routing reads the active version's slug, so another page's draft rename cannot change its live URL. Shared-resource changes require a full-site publish.

## Publishing one row, and the pages that list it

A row of any other table (`publishDataRow` → `publishDataRowLocked`) does not rebuild the slot. It commits the row version, then works on the ACTIVE slot in place and bumps `publishVersion`:

1. **Drop the baked pages that loop over the row's table** — `removeArtefactsLoopingOverTable` (`server/publish/loopArtefacts.ts`).
2. Write the row's own entry-route artefact (and remove the old path when the slug changed).

Step 1 exists because a full publish bakes the output of static `base.loop` nodes into each page, and Layer A serves a baked file with no knowledge of `publishVersion`. Without it a blog index keeps the rows it was baked with: a new post is missing, an unpublished one still shows a card that links to a 404. Once the file is gone the route falls through to Layer B, which every row change already evicts, so it renders live against the current rows until the next full publish bakes it again.

The files are removed, not re-baked, so a row publish costs the same whether one page lists the table or an `everywhere` layout puts the loop on every route.

Which artefacts go is decided against the published site, along the same render tree the publisher walks (`collectLoopNodes`): a `data.rows` loop on the table in the page itself, in any template of its chain, or in a Visual Component any of them reference. That covers pages, the `404` artefact, and the entry routes of every table whose template chain holds such a loop. Routes with no loop over the table stay on disk.

Retraction takes the same step. The row status route and the row delete route call `retractDataRowArtefacts` (`publishRow.ts`), which removes the row's own artefact and, when the row was published, the pages that listed it. Scheduled publishes go through `publishDataRow` with the uploads dir and behave like a manual publish.

Plugins take the same path. The host hands every `cms.content.*` handler the uploads dir from its host context (`setPluginHostContext`, `server/plugins/host/registry.ts`): `entries.publish` calls `publishDataRow` with it, `entries.delete` calls `retractDataRowArtefacts`, and `entries.deleteMany` calls `retractDataRowArtefactsMany`, which holds the publish lock once and drops each table's listing pages once for the whole batch.

A caller that changes a table's public rows on main and holds an uploads dir must take this step. Bumping `publishVersion` alone leaves Layer A stale.

## Where the code lives

```text
src/core/publisher/
├── render.ts                       — publishPage (entry point + page-level orchestration)
├── headTags.ts                     — buildDocumentHead: <title>, lang, description, favicon, page.seo tags, serializeJsonLd
├── renderNode.ts                   — recursive node walker; emits <instatic-hole> for nodes in dynamicNodeIds
├── renderConfig.ts                 — RenderConfig (read-only inputs) + RenderAccumulators (mutable outputs) + RenderNodeFn
├── renderVisualComponentRef.ts     — inline a Visual Component instance into the page
├── renderLoop.ts                   — iterate a loop source, round-robin child variants
├── escapeProps.ts                  — escape string props at the render boundary, dispatched per-prop on the schema control `type`
├── classInjection.ts               — inject author classIds into rendered HTML
├── classCss.ts                     — compile user StyleRule entries → CSS, including supported raw @keyframes
├── responsiveBackground.ts         — rewrite media-library background-image url(...) values to optimized image-set(...) ladders
├── cssCollector.ts                 — CssCollector + collectClassCSS + sanitizeModuleCSS
├── reset.ts                        — PUBLISHER_RESET_CSS (cross-browser baseline)
├── baselineLayers.ts               — cascade layers for the reset and framework tokens (PUBLISHER_LAYERED_RESET_CSS, inFrameworkLayer)
├── frameworkCss.ts                 — site framework CSS (spacing scale, typography)
├── userStylesheets.ts              — site-level user stylesheets
├── siteCssBundle.ts                — hash-named bundle composition (reset + framework + style)
├── sizesResolver.ts                — `<img sizes>` derived from the layout: linear width model (caps, fractions, grid tracks) per viewport tier
├── dynamicDetection.ts             — Single walker for the 4 auto-detection rules; powers Layers A and C
└── utils.ts                        — escapeHtml, isSafeUrl, safeUrl (re-exported from @core/html-sanitize); sanitiseCssValue (from @core/css-sanitize)

server/publish/
├── publicRouter.ts                 — gateway: Layer A disk fast-path → Layer B LRU → live resolver
├── staticArtefact.ts               — two-slot pointer-file swap + read/write/purge artefacts (Layer A); all URL-derived paths are validated by `resolveArtefactPath` (URL-decode + `..`-rejection + containment check after `path.join`)
├── loopArtefacts.ts                — drop baked pages whose render tree loops over a table when its public rows change
├── renderCache.ts                  — in-memory LRU (Layer B); reads publishVersion from publishState
├── publishState.ts                 — publishVersion (bump/get) + withPublishLock + createVersionedSingleFlight
├── holeRuntime.ts                  — Layer C client runtime; exports runInstaticHoleRuntime (TS source) + HOLE_RUNTIME_JS (IIFE-serialized, ~1.1 KB)
├── publicRenderer.ts               — renderPublishedSnapshot, renderPublishedDataRowTemplate
├── publishedHtmlPipeline.ts        — post-process (sanitize + plugin filters + injections)
├── siteCssBundle.ts                — server-side hashing + file emission
├── frontendInjections.ts           — splice plugin <script>/<link>/<meta> into HTML
├── canvasStylesheets.ts            — plugin stylesheets as CSS text for the editor canvas
├── mediaPresentation.ts            — media URL materialization for originals + responsive variants
├── renderTreeWalk.ts               — walkRenderTree: visits every node that contributes to a rendered page (page nodes + VC definition trees, cycle-guarded, hidden subtrees skipped as the renderer skips them); single source of truth for loop-prefetch and media-prefetch
├── mediaPrefetch.ts, loopPrefetch.ts — pre-warm caches needed by the renderer
├── republish.ts                    — bulk re-publish on site-level changes
├── publishScheduler.ts             — scheduled publish jobs
├── runtime/                        — per-site bun install workspace serving
└── loopRuntime.ts                  — loop runtime asset
```

---

## The `publishPage` flow

```text
publishPage(page, site, registry, options)  ← src/core/publisher/render.ts
    │
    ├─→ resolve template-context frames (page / site / route)
    ├─→ inject root node's classIds into <body> tag
    ├─→ build <head>: title, description, favicon, lang, importmap, runtime <script>s, CSP
    ├─→ renderNode(rootNodeId, config, acc)
    │       │
    │       ├─→ if node.hidden, return '' before any renderer or CSS path
    │       ├─→ specialised renderer for `base.visual-component-ref`  → renderVisualComponentRef
    │       ├─→ specialised renderer for `base.loop`                  → renderLoop
    │       └─→ renderStandardNode for everything else (the bulk of the tree)
    │
    ├─→ collect deduped module CSS via CssCollector
    ├─→ collect author StyleRule CSS via collectClassCSS
    ├─→ assemble: reset CSS + framework CSS + module CSS + class CSS + user stylesheets
    └─→ emit final HTML document
```

### `renderStandardNode` per-node flow

```text
For each node, bottom-up:

  1. children = node.children.map(renderNode)            ← recurse first
  2. resolvedProps  = resolveProps(node, breakpoint)     ← merge breakpoint overrides
  3. dynamicProps   = resolveDynamicProps(...)           ← apply data bindings
  4. safeProps      = escapeProps(dynamicProps, schema)  ← escape per schema TYPE
  5. attachResolvedMediaByKey(safeProps, def, ...)       ← attach srcset-capable media payloads
  6. attachAutoSizes(safeProps, def, ...)                ← auto <img sizes>
  7. { html, css } = def.render(safeProps, children)                  ← MODULE BOUNDARY
  8. acc.cssMap.set(moduleId, sanitizeModuleCSS(css))    ← neutralise </style (Constraint #228), dedup by moduleId
  9. html = injectNodeClassIds(html, node, site)         ← splice classIds into root tag
 10. html = injectNodeInlineStyles(html, node.inlineStyles) ← splice inline styles onto root tag
 11. [annotateNodeIds] html = injectNodeId(html, node.id)   ← editor-only uid="<id>" on root element
```

The walker is recursive. Each node's HTML output is a pure function of its node + its already-rendered children — no cross-node coupling. The only shared mutable state is the `RenderAccumulators` bag (`cssMap`, `infiniteLoopIds`, `holeNodeIds`), which is threaded as an explicit parameter rather than hidden in the read-only config — so every place that appends to it is visible at the call site.

When a layout wraps content, the baked fragment ID belongs to the composed tree. The fragment endpoint resolves the originating published route and composes the same page or entry template chain before evaluating ancestor visibility and rendering the dynamic subtree. Standalone authored IDs use the published node index directly. The loop runtime sends the visitor’s path and query when requesting another page of results. Inside a layout, the loop endpoint resolves the same composed tree and uses its entry, page, site and route bindings for appended items. A shell containing an infinite list inside a deferred fragment includes the loop runtime, which attaches the Load more button when the list appears. Republish older shells that omitted this runtime to enable the button.

---

## RenderConfig vs RenderAccumulators

`renderNode` (and every specialised renderer) takes **two** explicit parameters — `(nodeId, config, acc)` — that separate the two structurally different roles a render pass mixes. Both shapes live in `renderConfig.ts`.

- **`RenderConfig` (read-only inputs).** `page`, `site`, `registry`, `breakpointId`, `templateContext`, `dynamicNodeIds`, `publishVersion`, `annotateNodeIds`, plus the pre-fetched I/O (`loopData`, `mediaAssets`). Every field is `readonly`; collections are `ReadonlyMap` / `ReadonlySet`. A renderer that needs a different page (VC ref) or a different template frame (loop iteration) **derives a new child config** via `{ ...config, page }` — it never mutates the one it received. A function that takes only a `RenderConfig` is genuinely a pure string transform.

- **`RenderAccumulators` (mutable outputs).** `cssMap` (deduped module CSS), `jsMap` (deduped render-emitted module JS), `cspSources` (per-page module CSP requirements), `infiniteLoopIds` (loops that requested the infinite runtime), and `holeNodeIds` (nodes that actually emitted a `<instatic-hole>`). `publishPage` owns this bag, initialises all five up-front (no lazy `undefined`), and threads the **same instances** by reference down the whole walk; renderers append to them. After the walk, head/body builders read the relevant maps and sets.

This split is why the loop and VC renderers are honest about their effects: `renderLoop` extends the entry stack by constructing a child config (no shared-array push/pop), and `renderVisualComponentRef` shares `cssMap` by passing the same `acc` through — both visible at the call site instead of smuggled through a cloned god-object.

The `TemplateRenderDataContext.entryStack` carried inside `config.templateContext` is correspondingly `readonly` — the per-iteration `[...baseStack, item]` derivation is the only way to extend it.

---

## Module render API

A module's `render()` is the only thing the walker calls per node. It's a **pure** function:

```ts
type ModuleRender<TProps> = (
  props:             TProps,       // already HTML-escaped + bindings resolved
  renderedChildren:  string[],     // pre-rendered child HTML strings
) => { html: string; css?: string }
```

- **No DOM access**, **no React**, **no side effects**. The result is a string of HTML and an optional string of CSS.
- String props are HTML-safe after `escapeProps` — interpolate them directly. For URL attributes (`href`, `src`, `action`) use `safeUrl(value)` from `src/core/publisher/utils.ts`.
- Join children as `renderedChildren.join('')`; leaf modules receive an empty array.
- The returned `css` is collected and deduped — emitting the same CSS for every instance of a module is fine; it appears once in the page bundle.

Constraints (gated by tests):

- **Constraint #179** — render() is pure.
- **Constraint #211** — `escapeProps` runs on every node before render(); modules can trust string props are HTML-safe.

---

## Specialised renderers

### `base.visual-component-ref` — Visual Component instances

When the walker hits a `base.visual-component-ref` node, it calls `renderVisualComponentRef`:

1. Resolves the target Visual Component from the site's `components` table.
2. Builds `slotInstancesByName` from the ref's `base.slot-instance` children in the consumer page tree.
3. Calls `instantiateVCAtRef(vc, propOverrides, slotInstancesByName, config.page.nodes, node.id)` to materialise a flat node map where slot outlets are already filled with consumer content.
4. Wraps the instantiated node map in a synthetic `Page` and derives a child `RenderConfig` via `{ ...config, page: syntheticPage, dynamicNodeIds: undefined, annotateNodeIds: undefined }`. **The child config inherits `loopData`, `mediaAssets`, `publishVersion`, `templateContext`, etc. from the outer config**, so `base.loop` nodes and image props inside the VC body resolve with data exactly as they would on a plain page. `dynamicNodeIds` is cleared (VC-internal holes aren't supported — the outer ref is what gets holed) and `annotateNodeIds` is cleared (VC-definition node ids are not part of the agent's page read surface). Only the page-level ref node's `uid` lands on the VC root (applied in step 5 below).
5. Renders via `renderNode(rootNodeId, syntheticConfig, acc)`. The **same `acc` accumulators are passed through unchanged** — sharing the one `cssMap` instance is what dedups CSS across the VC boundary (a VC used three times contributes module CSS once). Because `acc` is an explicit parameter, this sharing is visible at the call site, not smuggled through a cloned context. After recursive rendering, the ref node's classIds and inline styles are injected onto the VC root element; when `annotateNodeIds` is set, the ref node's own `uid="<id>"` is also injected — one `uid` per element, targeting the page-tree node the agent can address.

See [docs/features/visual-components.md](visual-components.md) for the VC modeling details.

### `base.loop` — loop sources

When the walker hits a `base.loop` node, it calls `renderLoop`:

1. Resolves the loop's entity source (a built-in source like `data.rows`, `site.pages`, `site.media`, or a plugin-registered source).
2. Pulls items from the loop fetch result (pre-warmed by `loopPrefetch.ts` during publish).
3. Walks the loop's child variants in round-robin. For each item it derives a fresh child `RenderConfig` whose `templateContext.entryStack` is a **new array** `[...baseStack, item]` — there is no in-place push/pop on a shared array, so child nodes' `dynamicBindings` resolve `currentEntry.<field>` against that item while a VC ref (or nested loop) in the body sees an immutable per-iteration snapshot. The outer config is never mutated, so the loop's siblings keep seeing the outer template entry.
4. Concatenates the rendered variant HTML and returns it. If `pagination === 'infinite'`, the loop id is added to `acc.infiniteLoopIds` so `publishPage` knows to inject the loop runtime.

See [docs/features/loops.md](loops.md) for sources, filters, and registration.

---

## Dynamic node detection

`findDynamicNodeIds` (`src/core/publisher/dynamicDetection.ts`) classifies every node in a page tree as static or dynamic in a single walk. The result set drives both Layer A's shell-vs-complete decision and Layer C's `<instatic-hole>` placeholder emission. The rules:

| Rule | Condition | Result |
|------|-----------|--------|
| 1    | Module flagged `dynamic: true` in the registry | Node is a hole |
| 2    | Node has a `dynamicBindings` entry whose source is request-dependent (`route.query.*`) | Node is a hole |
| 2b   | A string prop contains a `{source.field}` token whose source is request-dependent | Node is a hole |
| 2c   | A `showIf` condition tests a query parameter (`source: 'query'`) | Node is a hole, cached per query like a `route.query.*` binding |
| 3    | `moduleId === 'base.loop'` AND the loop source declares `requestDependent: true` or `perVisitor: true` | Loop is a hole |
| 3.5  | `moduleId === 'base.loop'` AND the loop source is static, but its body (transitively, including nested loops and referenced VC trees) contains any request-dependent node | Loop is promoted to a single hole; all body descendants are suppressed |
| 4    | `moduleId === 'base.visual-component-ref'` whose VC definition tree contains any dynamic node | The outer VC ref node is a hole; inner VC node ids are never promoted |
| 5    | The node depends on who the visitor is: a `member.*` binding or token (string props and `htmlAttributes` values), or a `showWhen` rule | Node is a hole, **unless** the render is already for one known visitor (`visitorKnown`: a protected page rendered per request), where it renders in place |

**Rule 3.5** prevents a broken publish artifact: if a static loop rendered its body's dynamic child as a per-node hole, the loop would emit N `<instatic-hole id="X">` elements with the same id — one per iteration — all resolving to the same context-less fragment. By promoting the loop itself to a single hole, the renderer emits one placeholder and the hole endpoint re-runs the entire loop at request time with full per-item context.

Rules 1-5 plus the Rule 3.5 promotion path route through **one predicate**, `classifyNode(node, site, registry, seenVcs)`. The main per-node pass and the static-loop-body pre-pass both route every node decision through it (the pre-pass walks the loop subtree via `collectSubtreeReasons`, calling `classifyNode` on each visited node). There is exactly one definition of "is this node request-dependent?", so the two passes cannot drift — adding a future rule is a single edit in `classifyNode`, and a static loop whose body becomes dynamic by that rule is promoted automatically.

`subtreeDependsOnMember(page, site, registry, nodeId)` asks Rule 5 alone about a subtree. The hole and loop endpoints use it to decide that a fragment is rendered for one visitor and must bypass the shared cache.

VC ref subtlety (Rule 4): when a VC definition tree is dynamic, the *outer* `base.visual-component-ref` node id in the page tree goes into `dynamicPageNodeIds` — not the inner VC node ids. The hole boundary is the ref, not any inner node.

---

## CSS pipeline

A published page links **four** hashed CSS bundles (`buildSiteCssBundle`), in
cascade order. Source order resolves specificity ties: user CSS wins over the
class registry, which wins over framework, which wins over reset.

```text
reset-<hash>.css       = PUBLISHER_LAYERED_RESET_CSS               ← baselineLayers.ts (layer order + reset.ts in its layer)
framework-<hash>.css   = buildSiteFrameworkCss(site)               ← frameworkCss.ts (root font size when opted in, spacing, typography, …)
                       + collectModuleCSS(via CssCollector)        ← deduped per-moduleId CSS
style-<hash>.css       = collectClassCSS(site, registry)           ← user-defined StyleRule entries, incl. raw @keyframes
userStyles-<hash>.css  = collectUserStylesheetCss(site, page)      ← author stylesheets, scoped to this page
```

**Cascade layers.** Unlayered CSS beats every cascade layer, whatever the
specificity or order. A stylesheet that keeps all its rules in layers (every
Tailwind v4 build) would therefore lose to an unlayered baseline and do
nothing. So the CSS nobody chose goes in two named layers
(`baselineLayers.ts`), declared first on the page so they sit below any layer
a stylesheet declares later:

| CSS | Layer |
|---|---|
| Publisher reset | `instatic-reset` |
| `@font-face` rules and framework `:root` tokens | `instatic-framework` |
| Framework utility classes, module CSS, the class registry | unlayered |
| Site stylesheets (`userStyles`) | as written: their own layers, or unlayered |

What an author put on the page stays unlayered and keeps beating layered
imported CSS: a utility class was applied to a node by hand, and a placed
module needs its structural rules to hold against an imported
`img { height: auto }`. A token with the same name in a layered stylesheet
(`--primary`) wins over the framework's, so a utility that reads the token
shows the stylesheet's value. The inline path of `publishPage` and the editor
canvas (`canvasClassCss.ts`) build from the same helpers, so all three rank
CSS identically.

`styleRuleTreeShake.ts` computes the site-wide used class-id set once across
page and Visual Component trees, plus every class rule whose name appears
literally in a `type: 'script'` site file (a modifier a script toggles is never
assigned to a node; see `docs/features/site-import.md`). A class rule emits
only when its id is used and every known class dependency in its preserved
selector is used. Ambient
selector fragments emit when at least one selector-list alternative has all of
its known class dependencies in use; class-free selectors and supported raw
blocks stay conservative. Dependencies follow selector semantics: a class
inside `:not()` is never one, and the alternatives of `:is()`/`:where()` are
each sufficient rather than all required. The editor canvas calls the same
selector and memoizes the filtered registry by immutable registry identity +
used-id signature, so large imported utility catalogs do not become large iframe
stylesheets. A full precompiled Tailwind catalog can therefore remain
picker-addressable while the `style` bundle contains only selected utilities
plus global preflight.

Media-library background images are optimized in the same publish pass as
`<img srcset>`. `mediaPrefetch.ts` collects `/uploads/...` URLs from
image/media module props, literal Visual Component param overrides bound to image/media props, node `inlineStyles.backgroundImage`, and StyleRule
`backgroundImage` values (including breakpoint/context overrides), then
batch-fetches their media rows. The hole and loop fragment endpoints run the
same prefetch for their own subtree (`rootNodeId`), with the route's entry
stack and the fragment's loop items, so an image inside a lazily fetched
fragment keeps its srcset, alt text and intrinsic size. During CSS emission,
`responsiveBackground.ts` rewrites each matched `url('/uploads/original.png')`
to two `background-image` declarations: an optimized variant URL fallback and
an `image-set(...)` ladder built only from `media_assets.variants_json`. The
uploaded original is excluded whenever variants exist, so a 20 MB PNG used as
a background does not become the selectable source for modern browsers. CSS
`image-set()` supports density descriptors (`1x`, `2x`, etc.), not HTML
`srcset` width descriptors (`640w` + `sizes`), so the background ladder is a
DPR-oriented mirror of the same variant policy rather than a literal copy of
the `<img sizes>` algorithm. Descriptors are relative to a 1024px reference,
except under `background-size: auto` (or unset), where they are relative to the
original's recorded width so the background keeps the original's size.

`reset` / `framework` / `style` are page-invariant — every page on the site
shares the same hash. `userStyles` is **page-scoped**: each author stylesheet
(`site.files[type === 'style']`) carries a `SiteStyleRuntimeConfig` (in
`site.runtime.styles[fileId]`) with an enable flag, a page/template scope, and
a cascade priority. `collectUserStylesheetCss(site, page)` selects the
stylesheets that target `page`, orders them by `priority` then `path`, and
concatenates them — so two pages with different stylesheet targeting get
different `userStyles` content (and hash). This mirrors how scripts are scoped
per page; the shared `assetScopeAppliesToPage` helper decides targeting for
both.

Because `framework` is built by walking **every** page's node tree to harvest
module CSS — O(all nodes across the whole site), not the rendered page — the
published-snapshot renderer uses `buildPublishedSiteCssBundle`, which memoises
the three page-invariant files by `publishVersion` + site object. The all-pages
walk then runs **once per published snapshot object** instead of once per render,
so a Layer-B cache miss or a background republish no longer repays it per page.
The site-object guard matters during a full publish: HTML is baked before
`bumpPublishVersion()`, so a new snapshot at the still-current version must not
reuse CSS from the previous published site. `userStyles` is still rebuilt per
call (page-scoped). `bumpPublishVersion()` invalidates the memo, so a content
change can never serve stale framework/style CSS. Callers that pass draft or
arbitrary sites at the live version (preview, AI render, the CSS-route fallback)
keep using the un-memoised `buildSiteCssBundle`.

### CSS dedup via `CssCollector`

```ts
const collector = new CssCollector()
collector.add(moduleId, css)   // first call per moduleId is stored; subsequent calls are no-ops
collector.flush()              // returns the deduped CSS string
```

This is what shrinks published CSS by ~60–80% on typical pages (Decision #308). Every `<button>` module instance emits the same CSS once.

### CSS sanitization

Two sanitizers run in the publisher pipeline, each guarding a different injection surface.

**Value-level: `sanitiseCssValue`** (`src/core/css-sanitize/sanitiseCssValue.ts`) — the canonical CSS value sanitizer shared across the entire codebase. Blocks `expression(...)`, `javascript:`, `behavior:`, `-moz-binding`, `data:text/...`, `{}` (selector breakout), and `</` (RAWTEXT end-tag escape). Every CSS property value passes through it before being emitted — in `bagToCSS` / `bagToInlineStyle` (publisher), in `ClassStyleInjector` (editor live preview), and in `formatCssVariableDeclarations` (framework `:root {}` variable block). The canonical implementation lives in `src/core/css-sanitize/`, a dependency-free leaf module both `@core/publisher` and `@core/framework` depend on; `@core/publisher` re-exports it from `utils.ts` for publisher-side consumers that haven't switched import paths. Framework CSS variable emission adds a second guard: values containing `;` are also dropped, because in a custom-property context a bare `;` terminates the declaration and could inject a sibling — unlike the publisher's declaration-block context, where `;` is valid inside a quoted `url("data:image/png;base64,…")`.

**Block-level: `sanitizeModuleCSS`** (`src/core/publisher/cssCollector.ts`) — neutralises the `</style` sequence in CSS blocks before injection into a `<style>` element. The substitution replaces `</style` with `<\/style` — the HTML5 RAWTEXT tokenizer never recognises the end tag regardless of the trailer character, and CSS string literals resolve `\/` back to `/` so URL values round-trip correctly. This prevents stored XSS via user stylesheets or module CSS that would otherwise close the `<style>` element early and inject script (CWE-79, Constraint #228).

Two block-level passes run at publish time (inline mode):

1. **Per-module pass** — inside `renderStandardNode` when storing module CSS in `cssMap`. Module CSS is sanitised before dedup storage.
2. **Full-assembly pass** — in `buildStyleHead` after concatenating reset + framework + module + class + user stylesheets into the final `<style>` block. This pass protects user-authored stylesheets, which are the higher-risk vector (stored user content). The second pass is idempotent on already-sanitised module CSS.

### Hashed bundle filenames

The server's `siteCssBundle.ts` and the client's `siteCssBundle.ts` together name each bundle file `<group>-<contentHash>.css`. The publisher emits `<link rel="stylesheet" href="/_instatic/css/<bundle>-<hash>.css">` per non-empty bundle. `Cache-Control: immutable` (1 year) is safe because the hash changes whenever the content does.

Four bundles per page (each hashed independently): `reset`, `framework`,
`style`, `userStyles` — see the cascade table above.

### Static publishing — everything baked to disk

**One exception: protected routes.** A page with an `access` rule, and every entry of a table with one, is rendered at publish (its CSS is collected) but its HTML is never written to the slot and never enters Layer B. Those routes render per request behind the access gate. The slot therefore stays safe to serve without asking who is asking, and safe to copy as a static export. See [`members.md`](members.md) → "Protected pages and tables".

A full publish (`publishDraftSite`) bakes **every page** plus all of its assets
into the publish slot:

- **HTML** — fully-static pages bake to a complete document; pages with dynamic
  nodes bake their static **shell** with `<instatic-hole>` placeholders (the hole
  runtime hydrates each fragment from `/_instatic/hole/`). Either way the HTML is on
  disk. A page that fails to render (e.g. a VC ref cycle) is skipped and falls
  through to the live renderer.
- **CSS bundles** — `/_instatic/css/<bundle>-<hash>.css`, for every page. On
  disk a page links them relative to its own file (`_instatic/css/…`, or
  `../_instatic/css/…` for `posts/hello.html`), so a copy of the slot still finds
  its styles from a subfolder of another site. `readArtefact` restores the
  root-absolute links for visitors, because `/about` and `/about/` share one
  file. `404.html` keeps root-absolute links: static hosts serve it for missed
  addresses at any depth. Page links, media and scripts stay root-absolute.
- **Runtime JS** — `/_instatic/assets/<versionId>/…`, for every page.

The visitor router serves all of these straight off disk (`readArtefact` /
`readStaticAsset`) — no DB round-trip, no per-request rebuild. The slot is a
self-contained static export: **a published page never hits the server to
generate its HTML, CSS, or JS. The only request that touches the DB is the
`/_instatic/hole/` fragment fetch** for a page's dynamic islands.

Hole shells carry a SHA-256 fingerprint of the frozen published `SiteDocument`
in `data-instatic-version`. The fragment endpoint compares that fingerprint
with the current published snapshot. A post publish, unpublish, delete, or
process restart therefore cannot invalidate an unchanged page's fragments.
`publishVersion` remains the process-local cache generation: bumping it still
refreshes live fragment data and snapshot indexes. A genuinely different site
snapshot rejects old fingerprints with an uncached stale sentinel.

The published `SiteDocument` held by `server/publish/publishedSnapshotCache.ts`
is shared by every render in the process and is the object that fingerprint is
computed from, so it is **read-only**. Anything that needs a changed tree
copies first: `composeTemplateChain` (`src/core/templates/templateCompose.ts`)
copies each node before it recomputes `parentId`. Writing to a cached page's
nodes changes the fingerprint and turns every baked page's fragments stale.

After upgrading from counter-based hole versions, run a full-site publish once
to regenerate existing baked HTML with snapshot fingerprints.

The exclusive namespaces `/_instatic/css/*` (`serveSiteCss`) and `/_instatic/assets/*`
(`tryServeRuntimeAsset`) are served **disk-first**, falling back to a rebuild
(`serveSiteCss`) or the DB (`published_runtime_assets`) only for preview or a
publish whose disk write failed. Unknown paths under either prefix 404 rather
than falling through. Each full publish prunes the stored
`published_runtime_assets` of every page version except the one it activates
and the one it supersedes (`pruneSupersededRuntimeAssets` in
`server/repositories/publish.ts`); version rows themselves are kept.

---

## `<head>` assembly

The publisher emits `<head>` in this order:

1. `<meta charset="utf-8">`
2. `<meta name="viewport" content="width=device-width, initial-scale=1">`
3. `<title>` — the entry's `seoTitle` (post-type entries only) → page, template and global SEO title → `settings.metaTitle` → `page.title` → site name, then token-interpolated against the render context before escaping, so `{currentEntry.*}` resolves per-entry on entry routes (e.g. `{currentEntry.name} | Acme`) and `{page.*}` / `{site.*}` / `{route.path}`-style route tokens work everywhere (not `{route.query.*}` or `{member.*}`, see "Page head settings")
4. `<meta name="description">` — the entry's `seoDescription` (post-type entries only) → `page.seo.description` → `settings.metaDescription`; omitted when none is set, and token-interpolated the same way
5. The page's head settings (`page.seo`, below), then `<link rel="icon">` from `page.seo.favicon` → `settings.faviconUrl`
6. `<script type="importmap">` mapping bare specifiers (e.g. `three`) to `/_instatic/runtime/cache/<hash>/...` URLs
7. Runtime asset `<script>` tags (`scriptTagsForRuntimeAssets`)
8. `<link rel="stylesheet" href="/_instatic/css/<bundle>-<hash>.css">` per bundle
9. **`head` placement** plugin-injected tags (after the publisher's own head, before custom user head content)
10. `<meta http-equiv="Content-Security-Policy" content="...">` — assembled based on what's actually in the page

### Page head settings (`page.seo`)

The social card image, X image, favicon, touch icons and image preload links can be selected or uploaded in the media library. The URL option accepts external images and template expressions.

A page carries its own search, sharing and browser `<head>` settings in `page.seo` (`PageSeoSchema`, `src/core/page-tree/pageSeo.ts`), stored as the page row's `seo` cell and edited in Page settings → **Search & social** / **Head tags**, by `site_set_page_seo`, or filled by the static site importer from each page's `<head>` ([site-import.md](site-import.md) → "Page head"). `buildDocumentHead` (`src/core/publisher/headTags.ts`) emits them after the description, in this order: canonical, robots, color-scheme, theme-color (one per entry, with `media`), favicon, extra `<link>`s, Open Graph, Twitter, extra `<meta>`s, JSON-LD.

The shape is structured, never raw HTML:

| Field | Emits |
|---|---|
| `title`, `description` | Rows 3 and 4 above (fallbacks to the site settings) |
| `canonical`, `robots`, `colorScheme`, `themeColors[]`, `favicon {href,type?}` | Their one tag each |
| `openGraph {type,url,siteName,title,description,image,imageAlt}` | `og:*` properties, only the fields that are set |
| `twitter {card,site,creator,title,description,image}` | `twitter:*` names, only the fields that are set (crawlers fall back to `og:*`) |
| `links[]` | `<link>` with `rel` from `PAGE_HEAD_LINK_RELS` (alternate, preload, prefetch, preconnect, dns-prefetch, icon, apple-touch-icon, mask-icon, manifest, author, license, me, help, search); `as` only on preload, from `PAGE_HEAD_PRELOAD_AS` (no `script`) |
| `meta[]` | `<meta name\|property>`; names limited to `[A-Za-z0-9:._-]`, `RESERVED_PAGE_META_NAMES` refused, `http-equiv` not expressible |
| `jsonLd[]` | One `<script type="application/ld+json">` per block |

Rules the emitter keeps:

- **Every value is attribute-escaped; every URL must pass `isSafeUrl`** (canonical, favicon, link hrefs, `og:url`, `og:image`, `twitter:image`) or its tag is dropped. Extra meta content with a dangerous scheme is dropped.
- **JSON-LD is parsed and re-serialised.** Text that is not a JSON object or array is omitted; `<`, `>`, `&` are written as `\u003c` / `\u003e` / `\u0026`, so a block can never close its `<script>` or open a comment. Data blocks are not executed, so they add nothing to the CSP `script-src`.
- **Global → template → page.** Site explorer → Global head settings edits `site.settings.seo`. Each matching template supplies overrides from outermost to innermost, including an everywhere template without an outlet. The page's own settings take precedence. Open Graph and X fields inherit individually. A non-empty list replaces the corresponding inherited list, and a favicon replaces the whole favicon. Empty editor fields show inherited values as placeholders. Template placeholders retain token patterns and page placeholders resolve them for the current page. Clearing an override restores inheritance. Use `{page.title} | {site.name}` at global or template level for a per-page title.
- **Entry routes use the matched post-type template's `seo` as a pattern.** The entry's own `seoTitle` / `seoDescription` (`documentMeta`) outrank it. A template canonical with no token would point every entry at one URL, so it becomes the entry's own permalink (on that canonical's origin when it is absolute); a canonical or `og:url` with a token resolves per entry; a token-less `og:url` is omitted. Everything else applies to every entry as written, including `robots`: a `noindex` template hides all its entries.
- **A page that lists its own `icon` links** (size or media variants) gets no site favicon on top.
- **`{route.query.*}` and `{member.*}` resolve empty in every head value** (title and description included). The head is cached with the page under its path and canonical query, never per visitor or per raw query, so those tokens would freeze one request's value into later responses. `{page.*}` names the served page, also under a layout.
- **Text, URL and JSON-LD string values are token-interpolated** like the title, so one template page can write `{currentEntry.title} | Acme`, a per-entry canonical, or per-entry structured data. JSON-LD is interpolated after parsing and only in values, so a token can never break the JSON.
- **An external web manifest gets a CSP `manifest-src`** (`'self'` plus its origin), returned as `DocumentHead.cspSources` and merged into the page's CSP plan; a same-origin manifest needs nothing beyond `default-src 'self'`.
- **An unset field emits nothing.** An unset field falls back through the layers before the publisher omits it.
- **Changing it needs `site.structure.edit`** on every write path: `pageDiff.ts` for editor saves, and `keepPageStructuralCells` (`server/writePolicy/pageStructuralCells.ts`) for the generic row paths (rows API, version restore, plugin content calls, AI tree tools, bundle import), which also normalise the cell through `parsePageSeo`. Creating a page row (rows API, plugin `entries.create` / `createMany`, a bundle import of a new page id) keeps `seo` only for a caller with that right (`newPageStructuralCells`).

### `documentMeta` — per-render `<head>` overrides

Rows 3 and 4 above take their most specific value from `PublishPageOptions.documentMeta`, ahead of the page's own `seo` values,, a `{ title?, description? }` the caller supplies for this render only. A post-type entry's authored `seoTitle` / `seoDescription` are row cells, not fields of the composed template `Page`, so both entry render paths read them with `readEntrySeoOverride(cells)` (`src/core/data/cells.ts`) and pass them here:

| Path | File |
|---|---|
| Publish / public route | `renderPublishedDataRowTemplate` in `server/publish/publicRenderer.ts` |
| Content editor Live mode | `handleRowPreview` in `server/handlers/cms/data/preview.ts` |

Two invariants:

- **Never write the SEO override onto `page.title`.** `publishPage` hands `page` to `buildPageFrame`, so `page.title` is also the `{page.title}` binding — an SEO value assigned there renders inside the page body. `page.title` stays the entry's own `title` cell; the override reaches `<head>` and nothing else.
- **A blank field is not an override.** `readEntrySeoOverride` omits an empty or whitespace-only cell, so it falls through to the site-level `metaTitle` / `metaDescription` exactly as an absent one does.

Both call sites read through the one helper so publish and Live preview can't drift.

Installed fonts are emitted through the CSS bundle, not external `<link>` tags. The font CSS includes self-hosted `@font-face` rules for `site.settings.fonts.items` plus `:root` declarations for editable tokens such as `--font-heading`. A page rule can therefore keep `font-family: var(--font-heading)` while the token assignment changes site-wide.

Plugins inject at four anchors. The order matters — see [docs/features/plugin-system.md](plugin-system.md) for the splicing rules.

### CSP

The CSP is modelled as **data**, not a string assembled with regex. `src/core/publisher/cspPlan.ts` owns one `CspPlan` (`Map<directive, Set<source>>`) and the deterministic `serializeCsp` (directives sorted by name, sources sorted within each directive). Every stage contributes to the same plan:

- `createBaseCspPlan` (in `render.ts`) emits the base policy: `default-src 'self'`, restricted `script-src` (`'none'` → `'self'` + importmap `sha256` once any script tag is present), `style-src 'self' 'unsafe-inline'`, `img-src 'self' data: https:`, `media-src 'self' data: https:`, `font-src 'self' data: https:`, `frame-src 'none'`, and `worker-src` (`'none'` → `'self' blob:`).
  - `font-src` mirrors `img-src` for the same reason, and because third-party CSS routinely inlines icon fonts as `data:` URLs: without it they fall back to `default-src 'self'` and text silently renders in the fallback family.
  - `media-src` deliberately mirrors `img-src`. Both govern passive references that execute nothing, so allowing a remote image while blocking a remote `<video>` would be an arbitrary line. It has to be stated explicitly: an unset `media-src` falls back to `default-src 'self'`, and the only symptom is a video that silently never loads.
- The server injection pipeline (`server/publish/frontendInjections.ts`) merges plugin `frontend.assets[]` relaxations + elected media-adapter origins into the plan in **one** pass via `rewriteCspMeta` — no second regex pass, no per-directive `RegExp`. Every relaxation is a union (`addCspSources`): a plugin script adds `'self'` to `script-src` and never drops the importmap hash; an executed inline plugin script adds its own `sha256` and nothing else. `'unsafe-inline'` is never added to `script-src`: a policy that carries a hash ignores it, so inline event handlers and undeclared inline scripts do not run on a published page. A plugin that can run code in the visitor's browser (a declared asset or origin, or a canvas module pack) adds its `networkAllowedHosts` to `connect-src` whether or not it ships a tag. Plugin-declared `frontend.origins` add `https://<host>` sources to `script-src` (`scripts`) and `frame-src` (`frames`). `frame-src` leaves `'none'` two ways: a module's `cspSources` at render time (the video module's embeds) and these plugin origins. See [plugin-system.md](plugin-system.md) → "Third-party origins".
- The module-JS injector (`injectModuleScripts` in `server/publish/moduleJsBundle.ts`) merges `script-src 'self'` through the same `rewriteCspMeta` helper — only when at least one `/_instatic/module-js/<moduleId>.js` script tag was injected.

Because `serializeCsp` sorts, the same plugins + adapters always emit a **byte-identical** policy across runs (gated by `src/__tests__/publisher/cspPlan.test.ts`) — important for content-hashing and stable tests. Editing the emitted CSP string manually is **not** safe — it's a derived value. Mutate the plan (`setCspDirective` to replace, `addCspSources` to union) and re-serialize.

---

## Module JS channel

`render()` may return `js` next to `html`/`css` (`RenderOutput`, `src/core/module-engine/types.ts`). The walker dedupes it per moduleId into `RenderAccumulators.jsMap`; `publishPage` reports per-page candidates (`jsModuleIds` = render-emitted ids ∪ every moduleId inside the page's hole subtrees via `collectHoleSubtreeAssets`); the server intersects candidates with the site-wide map (`buildPublishedSiteModuleJsMap`, narrowed by `resolveModuleScripts`) and injects one external `<script defer>` per module before `</body>`. Each tag's `?v=` is a short SHA-256 of that module's JS body (`assetContentVersion` in `server/publish/assetVersion.ts`), so the URL changes exactly when the body does. It is never `publishVersion`: that counter restarts at 0 on every boot, so it would repeat a URL browsers cached before a restart or upgrade. The asset route always serves the latest published snapshot's body; it sends `public, max-age=3600` when `?v=` names that body and `no-cache` otherwise, so a page baked before the script changed never caches a body its URL does not name. Every response carries `ETag: "<contentHash>"`, and a request whose `If-None-Match` names it (a weak `W/` tag or a comma-separated list included) gets `304 Not Modified` with no body, so a stale URL revalidates on each view instead of downloading the script again. Such a page keeps its old tag until the next full publish, so a browser that already cached the old URL may run the old script for up to an hour. The two runtime tags follow the same rule through the same helper (`serveVersionedScript` in `server/publish/assetVersion.ts`): the hole runtime's `?v=` is `HOLE_RUNTIME_VERSION` (the hash of `HOLE_RUNTIME_JS`) and the loop runtime's is `LOOP_RUNTIME_VERSION` (the hash of `LOOP_RUNTIME_JS`). `publishPage` takes both as options (`holeRuntimeVersion`, `loopRuntimeVersion`) because the core publisher cannot import the server's runtimes; a render that supplies none (the AI read surface, the editor preview) emits the tag with no query. JS is never inlined — no `</script>` escaping anywhere. Pages with no module JS ship zero script tags and keep `script-src 'none'`. The CMS form runtime is the first consumer: `base.form` emits it when `mode === 'cms'` (`src/modules/base/forms/formRuntimeJs.ts`); token stamping stays server-side (`stampFormPageTokens`, applied to baked pages and hole fragments).

---

## Server-side wrappers

`src/core/publisher/` is pure (no Bun, no Node, no fs). The server wraps it.

| File                                            | Role                                                                |
|-------------------------------------------------|---------------------------------------------------------------------|
| `server/publish/publicRouter.ts`                | Gateway: Layer A disk fast-path → Layer B LRU → live `resolvePublicRoute` + `renderPublicResolution`. |
| `server/publish/publicRoutes.ts`                | Dispatcher tail: `tryServeBranchPreviewLink` (preview cookie in/out), `tryServePublicRoute` (a live preview cookie → `renderBranchPreview`, otherwise `renderPublicResolution`), setup redirect, 404 page. |
| `server/publish/branchPreview.ts`               | Render a public URL from a branch's DRAFT for preview-link visitors: same composition as the editor's runtime preview (inline CSS, loops on the branch, on-demand runtime bundles kept in `branchPreviewAssets.ts`, plugin frontend injections, no publish hooks), `no-store` + `noindex`, with a banner. |
| `server/publish/staticArtefact.ts`              | Two-slot pointer-file swap (`swapSlot`), per-file atomic writes (`writeArtefact`, `updateArtefactInPlace`), in-place removal (`removeArtefactInPlace`, `removeArtefactsInPlace`), and reads (`readArtefact`). Layer A. |
| `server/publish/loopArtefacts.ts`               | `removeArtefactsLoopingOverTable(db, uploadsDir, tableId)` — removes from the active slot every baked page, 404 page and entry route whose render tree (page, template chain, Visual Components) holds a `data.rows` loop over the table. Called on row publish and row retraction; see "Publishing one row, and the pages that list it". |
| `server/publish/renderCache.ts`                 | In-memory LRU keyed by `(urlPath, canonicalQuery)`, entries versioned. `getOrRender` (single-flight). Reads the version from `publishState`; version captured at render start — a publish landing mid-render discards the result rather than caching stale HTML. Layer B. |
| `server/publish/publishState.ts`                | Publish-time process state: `publishVersion` (`bumpPublishVersion`/`getPublishVersion`), `withPublishLock` (ISS-038 publish serializer), and `createVersionedSingleFlight` — the generalized version-keyed single-flight memo the hole endpoint reuses. Repositories import the version + lock from here (not from the cache). |
| `server/publish/holeRuntime.ts`                 | Exports `runInstaticHoleRuntime` (the TypeScript source of the Layer C runtime) and `HOLE_RUNTIME_JS` (IIFE-serialized string, ~1.1 KB, served to browsers). Tests call `runInstaticHoleRuntime()` directly to avoid dynamic eval. |
| `server/publish/publicRenderer.ts`              | `renderPublishedSnapshot`, `renderPublishedDataRowTemplate` — thin wrappers (resolve + compose the template chain, seed the context) over one shared `renderMergedTemplate` (CSS bundle + loop/media prefetch + `publishPage` + publish-version stamping). Each wrapper also reports the render's canonical public `path` (page: `pageArtefactUrlPath(slug)`; entry: `publicDataPath(routeBase, slug)`; 404: `/404`), percent-encoded and independent of the request URL, which the pipeline hands to `publish.html` filters. The entry path also passes the row's `readEntrySeoOverride(...)` through as `documentMeta`. |
| `server/publish/publishedHtmlPipeline.ts`       | Post-process: DOMPurify the final HTML, run plugin `publish.html` filter, splice in declarative tags from plugin manifests, inject runtime assets. Runs at publish time only — never per-request. |
| `server/publish/siteCssBundle.ts`               | Hash the four CSS strings, write `uploads/css/...` files. The framework bundle's module-CSS half comes from the shared walk in `siteModuleAssets.ts`. |
| `server/publish/siteModuleAssets.ts`            | `collectSiteModuleAssets` — the one full-site render walk whose accumulators feed BOTH the framework CSS bundle (`cssMap`) and the published module-JS map (`jsMap`). |
| `server/publish/moduleJsBundle.ts`              | Module-JS channel: `buildSiteModuleJsMap` (fresh), `buildPublishedSiteModuleJsMap` (memoised per publishVersion + site, invalidated by `bumpPublishVersion()`), `resolveModuleScripts` (a page's candidate ids → the scripts it loads, each with its body's content hash), and `injectModuleScripts` (per-page `<script defer>` tags + CSP `script-src 'self'` relaxation). |
| `server/publish/assetVersion.ts`                | `assetContentVersion(body)`: the short SHA-256 stamped as `?v=` on module-JS, hole-runtime and loop-runtime script tags, so a script URL is a content address that survives restarts. `serveVersionedScript(req, url, { body, version })`: the one response rule the three routes share (1 h public cache only when `?v=` names the body, `no-cache` otherwise, `ETag` and `304` on both). |
| `server/publish/republish.ts`                   | `republishAllPages` (plugin API `cms.content.republishAll`): re-renders every directly routable published page through `applyPublishedHtmlPipeline` so plugin hooks and filters fire, discarding the HTML. Skips template documents (no standalone public path). |
| `server/publish/publishScheduler.ts`            | Scheduled publish jobs (cron-style).                                |
| `server/publish/frontendInjections.ts`          | Compute plugin `<script>`/`<link>`/`<meta>` tags, preserve per-kind manifest attributes, protect host-owned attributes, and derive CSP entries. |
| `server/publish/mediaPresentation.ts`           | Materialize media paths (originals + responsive variants) for publisher consumers. |
| `src/core/publisher/responsiveBackground.ts`    | Convert media-library `background-image: url(...)` values into optimized variant fallback + `image-set(...)` declarations. |
| `server/publish/mediaPrefetch.ts`               | Collect every image/media-typed prop and every media-library background-image URL from the full render tree — including VC definition trees — via `walkRenderTree`, then batch-fetch matching `media_assets` rows into a `Map<publicPath, MediaAsset>` before render. Uses `MEDIA_ASSET_COLUMNS` and `mapMediaAssetRow` from `server/repositories/mediaAssetMapping.ts` (shared with the admin repository) so the published page and the admin panel always see one identical asset shape. |
| `server/publish/loopPrefetch.ts`                | Collect every `base.loop` node from the full render tree — including VC definition trees — via `walkRenderTree`, fetch each source's items, and return a `Map<nodeId, ResolvedLoopData>` before render so the walker is purely synchronous. Also exports `canonicalRenderQuery(searchParams)` — strips all non-loop-pagination params from a URL's query, returning only `loop_<nodeId>_page` keys in sorted order (or `''` when none remain). Used by `publicRouter.ts` to normalise the Layer B cache key and Layer A fast-path eligibility. |
| `server/publish/renderTreeWalk.ts`              | `walkRenderTree(nodes, rootNodeId, site, onNode)` — visits every node that contributes to a rendered page: all page-tree nodes reachable from `rootNodeId`, plus all nodes inside each referenced VC's definition tree (recursively, cycle-guarded by a `Set<vcId>`). Used by both `mediaPrefetch.ts` and `loopPrefetch.ts` so their traversal logic can't drift apart. Hidden nodes follow the renderer: `renderNode` emits nothing for a hidden node and what is under it (`isHiddenFromRender` in `@core/publisher`, the one predicate both read), so the walk stops there and nothing under it is fetched or looked up. The exception is a hidden `base.slot-instance` under a VC ref: the renderer grafts its children into the slot outlet without reading the instance's own `hidden` flag, so they render and the walk goes into them. Gated by `src/__tests__/server/renderTreeWalkHidden.test.ts`, which publishes a page holding every case. |
| `server/publish/runtime/packageServer.ts`       | Serve per-site `bun install` workspace under `/_instatic/runtime/cache/`. |
| `server/publish/loopRuntime.ts`                 | The loop runtime asset (small JS shim used by infinite loops): `LOOP_RUNTIME_JS` and `LOOP_RUNTIME_VERSION` (its content hash, the `?v=` on the runtime's script tag). |
| `server/handlers/cms/hole.ts`                   | `GET /_instatic/hole-runtime.js?v=<contentHash>` (serves `HOLE_RUNTIME_JS` through `serveVersionedScript`) and `GET /_instatic/hole/<nodeId>?v=<snapshotHash>&u=<page-url>` (renders a node subtree at request time for Layer C islands). |
| `server/handlers/cms/moduleJs.ts`               | `GET /_instatic/module-js/<moduleId>.js?v=<contentHash>` — serves a module's render-emitted JS from the memoised site map; validates the untrusted moduleId segment; 404 unknown; `text/javascript`; `cache-control: public, max-age=3600` when `?v=` is the hash of the body served, `no-cache` otherwise; `ETag` on both and `304` on a matching `If-None-Match` (`serveVersionedScript`). |
| `server/richtextSanitizer.ts`                   | Installs the server's jsdom-backed DOMPurify runtime without global DOM objects. |

### `publishedHtmlPipeline.ts` — the plugin filter point

After `publishPage` returns, the server runs:

```text
publishPage(page, site, registry, options) → rawHtml
    │
    ▼
applyPublishedHtmlPipeline(renderedOutput, db)
    │
    ├─→ Emit `publish.before` hook (plugins can prepare state)
    ├─→ Splice in declarative tags from plugin manifests' `frontend.assets[]`
    ├─→ Stamp form page tokens onto CMS-native <form> tags (`stampFormPageTokens`)
    ├─→ Inject per-module published JS: one `<script src="/_instatic/module-js/<id>.js?v=<contentHash>" defer data-instatic-module-js="<id>">` per moduleId in the page's injection set (render-emitted ∪ hole-subtree ∩ site jsMap), sorted; CSP script-src → 'self' iff ≥ 1 tag
    ├─→ Run `publish.html` filters in registration order with `{ siteId, pageId, slug, path }` (plugins transform the HTML string)
    ├─→ Put the page's CSP `<meta>` back first if a filter moved or changed it (`restoreCspMeta`)
    ├─→ Emit `publish.after` hook
    └─→ Return final HTML
```

Plugins shouldn't need to know about the publisher internals — they get the HTML string and return the transformed string.
`src/core/plugins/hookBus.ts` rejects a non-string `publish.html` result, logs the plugin ID, and keeps the previous HTML so one invalid plugin result cannot blank the page.

---

## Publishing a single page

```text
POST /admin/api/cms/publish/site
    │
    ▼
publishDraftSite (server/publish/publishSite.ts)
    │
    ├─→ load draft site shell + all page-table rows + all VC rows
    ├─→ build runtime scripts + runtime package importmap
    ├─→ build EVERYTHING expensive first, outside any transaction — dependency
    │     cache (`bun install`), importmap, per-page esbuild runtime builds.
    │     The SQLite adapter serializes all transactions through one chain, so
    │     this work inside the transaction would stall every concurrent write.
    ├─→ short transaction: write the SiteDocument ONCE into site_snapshots
    │     (content hash stamped for the publish-status check); each page's
    │     data_row_versions row references it via site_snapshot_id + carries
    │     its runtime_assets_json; the page's tree goes to page_trees once per
    │     distinct content (page_tree_hash)
    ├─→ flip data_rows.status = 'published', set active_version_id
    │
    ├─→ Layer A bake — the 404 page (when a notFound template exists):
    │     renderPublishedNotFound (notFound template wrapped in the everywhere
    │     chain) → same pipeline → writeArtefact(<inactiveSlot>, '/404')
    │     (`404.html` — the static-hosting convention, so Netlify/GH Pages
    │      pick it up in a raw static export; baked first so a literal page
    │      with slug `404` would overwrite it and stay authoritative)
    │
    ├─→ Layer A bake — every page (complete doc, or static shell with <instatic-hole>):
    │     ├── renderPublishedSnapshot(snapshot, { db, url, publishVersion }) → HTML
    │     ├── applyPublishedHtmlPipeline(rendered, db) → final HTML
    │     │   (plugin filters + frontend asset injection baked in)
    │     └── writeArtefact(<inactiveSlot>, urlPath, html)
    │
    ├─→ Layer A bake — every published data-row route (bakeDataRows.ts):
    │     entry-template render through the same pipeline → writeArtefact
    │     (without this, the slot swap would strand every row artefact)
    │
    ├─→ Layer A bake — CSS bundles + runtime JS → writeStaticAsset(<slot>)
    │     (page-invariant CSS trio computed once per publish via the
    │      version-keyed memo in siteCssBundle.ts; userStyles per page)
    │         (atomic per-file: tmp + rename; per-page try/catch)
    │
    ├─→ swapSlot(uploadsDir, newActiveSlot)
    │     uploads/published/current → flips atomically (rename of a pointer file
    │     is a single-inode swap; in-flight readers keep fds into the OLD
    │     slot until they close)
    │
    └─→ bumpPublishVersion() → Layer B LRU evicts lazily on next read

— and on the visitor request side —

GET /<slug>  OR  /<route-base>/<row-slug>
    │
    ▼
tryServePublicRoute (server/router.ts)
    │
    └─→ server/publish/publicRouter.ts:renderPublicResolution
          │
          ├─→ canonicalRenderQuery(url.searchParams) → canonicalQuery
          │     keeps only loop_<nodeId>_page params (sorted); everything else → ''
          │     e.g. ?utm=foo → '' (junk collapses);  ?loop_x_page=2 → '?loop_x_page=2'
          │
          ├─→ Layer A disk fast-path (only if canonicalQuery === ''):
          │     readArtefact(uploadsDir, url.pathname)
          │     hit → stream HTML (~0.6–1.4 ms, no DB, no render, no filter)
          │     (URLs with only junk params hit Layer A just like bare URLs)
          │
          ├─→ Layer B peek (warm fast-path): a version-matched cached 200 for
          │     (urlPath, canonicalQuery) is served immediately — zero DB work.
          │     Safe because every route retraction (unpublish, soft-delete,
          │     table move) bumps publishVersion, evicting the whole cache.
          │
          ├─→ resolvePublicRoute(db, url) → page | row | redirect | not-found
          │     page slug hit skipped when page.template.enabled === true (template pages
          │     are never directly routable — falls through to row/redirect/not-found)
          │     row resolutions read the site snapshot via the per-version memo
          │     (publishedSnapshotCache.ts) — no per-request full-site parse
          │     redirects → 301 (not cached)
          │     not-found → null (router falls through: trySetupRedirect, then
          │     tryServeNotFoundPage → renderNotFoundResponse serves the site's
          │     404 page — baked `404.html` artefact first, else live render
          │     through the LRU under the reserved `/404` key — with status 404;
          │     no notFound template → the dispatcher's bare JSON 404)
          │
          └─→ Layer B in-memory LRU (miss path):
                getOrRender({urlPath, queryString: canonicalQuery}, async () => {
                  publishPage(page, site, registry, options) using snapshot bytes
                  applyPublishedHtmlPipeline (plugin filters)
                  return { body, headers, status: 200 }
                })
                hit → return cached body (~0.8 ms)
                miss → factory runs once (single-flight on concurrent keys)
                publishVersion bumped at publish → entries evict lazily on next read
                version captured at factory start → mid-flight publish discards result (not cached)
```

The visitor-facing artefacts are:
1. **Disk files in the active slot** (`uploads/published/current/<route>.html`) — every route, as a complete document or a hole shell. A route has one file whatever form its URL takes: `/about` and `/about/` both read `about.html`, and the only `index.html` is the site root. Final HTML, post-filter, frontend assets baked in. Rebuilt on each full publish; a row publish rewrites the row's own file and removes the files that loop over its table.
2. **In-memory LRU entries** — for requests Layer A does not answer: loop pagination, a route whose bake failed, and a route removed from the slot because a table it loops over changed. Filled lazily, evicted on every publish.
3. **`<instatic-hole>` fragment responses** at `/_instatic/hole/<nodeId>?v=<snapshotHash>&u=<page-url>` — for dynamic nodes inside otherwise-cacheable pages. Fetched lazily by the IntersectionObserver runtime; shared responses are cached in Layer B, while per-visitor holes bypass it and are sent `Cache-Control: private, no-store`. A hole is per-visitor when any list in its subtree uses a `perVisitor` source, including a list nested in another list's item or inside a Visual Component (`subtreeHasPerVisitorSource`). Each source gets its own request (`server/publish/loopSourceRequest.ts`, shared with the `/_instatic/loop/<id>` paging endpoint): only a per-visitor source is given the cookies and the signed-in member (`ctx.request.member`); a shared render never carries either.

Both fragment endpoints render from the **composed** tree the visitor was served, never from a raw page. `composedRouteForPath` (`server/publish/composedRoute.ts`) resolves the caller's page URL (`u` for a hole, `pagePath` for a list page) the way the public router does: a page at the slug spliced into its layout chain, else a published entry in its entry templates (seeding `currentEntry` with the entry), else the 404 page. The node is looked up there under the id the page carried: page content under a layout is prefixed by composition (`c0_<id>`), and a layout element that holds the outlet (a show-when box, an element with a `route.query.*` token) is rendered with the page content inside it. A node that is not in the tree of the route the URL names is a 404. The fragment's access rules are the routed page's (or the entry table's) plus those indexed for the path. The infinite-list endpoint seeds its iterations with the same entry stack, so `parentEntry` resolves as it does in the page.

The published `SiteDocument` is stored once per publish in `site_snapshots` and referenced by `data_row_versions.site_snapshot_id`; the `PublishedPageSnapshot` reassembled from that join remains the canonical audit record — all three layers derive from it. Snapshots no active page version references are pruned in the same publish transaction, so the table holds one site document per distinct active publish. At request time it is memoised per publish version (`server/publish/publishedSnapshotCache.ts`, shared by the public router's row resolution, and as `getPublishedSiteForVersion` (site + fingerprint) by the hole and loop endpoints), and `renderPublicResolution` serves a warm Layer B entry *before* any route resolution — a cache hit does zero DB work.

---

## Adding a new module renderer

The publisher doesn't know about specific modules — it asks the registry. To add a new first-party module that renders correctly:

1. Define a `ModuleDefinition<TProps>` and call `registry.registerOrReplace(...)` from `src/modules/base/index.ts` (see [docs/features/modules.md](modules.md) and [docs/reference/module-engine.md](../reference/module-engine.md)).
2. Implement `render(props, renderedChildren) → { html, css? }` as a pure function.

That's it. The walker, escape, class injection, and CSS dedup all work automatically.

### Adding a new specialised renderer (rare)

The two existing specialised renderers (`renderVisualComponentRef`, `renderLoop`) hook in because they fundamentally **replace** the normal walk — VC ref inlines a different tree; loop iterates and round-robins. If you have a new module that needs to replace the walk:

1. Write the renderer in `src/core/publisher/<your>Renderer.ts`.
2. Take `renderNode` as a callback to keep the file graph acyclic.
3. Hook into `renderNode.ts`'s dispatch on `moduleId`.

This is rare and requires architectural review — most "new behavior" fits within the standard module render contract.

---

## Forbidden patterns

| Pattern                                                       | Use instead                                                |
|---------------------------------------------------------------|------------------------------------------------------------|
| Mutating the page tree inside a module's `render()`           | Render is pure. Compute, don't mutate.                     |
| Reading `document` / `window` inside `render()`               | The publisher runs server-side. There is no DOM.           |
| Calling `await` inside `render()`                             | Render is synchronous. Pre-warm async data via prefetch (loop, media). |
| Hardcoding `<link>` to a CSS file the publisher didn't emit   | Add a CSS string to the module's `render()` return — collected and deduped automatically. |
| Bypassing `escapeProps` by reading `node.props` directly inside `render()` | Read from the `props` argument — it's already escaped. |
| Hand-writing `<picture>` / `<img srcset>` in a module         | Set `props.<key>` to a media URL; `mediaPresentation.ts` materializes the markup. |
| Adding `@import url(...)` to module CSS                       | The final document passes through DOMPurify in `publishedHtmlPipeline.ts`, which strips dangerous CSS constructs. Add it to the site's user stylesheets instead (where it is intentional). |
| Editing the CSP meta tag string manually                      | Edit the CSP source list — the tag is derived.             |
| Assigning an entry's `seoTitle` to `page.title` to reach `<title>` | Pass it as `documentMeta.title`. `page.title` is also the `{page.title}` binding, so an override written there renders in the page body. |

---

## Related

- [docs/architecture.md](../architecture.md) — system overview
- [docs/server.md](../server.md) — server-side publishing wrappers
- [docs/features/visual-components.md](visual-components.md) — VC instances + slots
- [docs/features/loops.md](loops.md) — loop sources + the round-robin walk
- [docs/features/modules.md](modules.md) — defining a module
- [docs/features/media.md](media.md) — media variants + presentation
- [docs/features/plugin-system.md](plugin-system.md) — `publish.before/.html/.after` filters
- Source-of-truth files:
  - `src/core/publisher/render.ts` — `publishPage`
  - `src/core/publisher/renderNode.ts` — the walker
  - `src/core/publisher/renderConfig.ts` — `RenderConfig` + `RenderAccumulators` + `RenderNodeFn`
  - `src/core/publisher/renderVisualComponentRef.ts` — VC inlining + config/accumulator threading
  - `src/core/publisher/dynamicDetection.ts` — `findDynamicNodeIds` (all detection rules)
  - `src/core/publisher/cssCollector.ts` — `CssCollector` + block-level sanitization
  - `src/core/publisher/escapeProps.ts` — Constraint #211 enforcement
  - `src/core/css-sanitize/sanitiseCssValue.ts` — canonical CSS value sanitizer (shared with `@core/framework`)
  - `server/publish/publishedHtmlPipeline.ts` — plugin filter point
  - `server/publish/publicRenderer.ts` — server wrappers
  - `server/publish/renderTreeWalk.ts` — `walkRenderTree` (shared render-tree visitor)
- Gate tests:
  - `src/__tests__/architecture/dispatcher-html-pipeline.test.ts`
  - `src/__tests__/architecture/publish-html-filter-context.test.ts`
  - `src/__tests__/architecture/media-presentation-pipeline.test.ts`
  - `src/__tests__/architecture/publish-bumps-cache-version.test.ts` — every publish/unpublish entry point calls `bumpPublishVersion()` imported from `publishState.ts`
  - `src/__tests__/publisher/cspPlan.test.ts` — CSP determinism (byte-identical output for the same inputs)
  - `src/__tests__/server/dynamicDetection.test.ts` — Rules 1–4 (module flag, bindings, tokens, loop source, VC ref)
  - `src/__tests__/server/dynamicDetectionLoop.test.ts` — Rule 3.5 static loop body promotion
  - `src/__tests__/server/dynamicIslandsPlugin.test.ts` — end-to-end confirmation of plugin loop sources as Layer C holes: protocol schema accepts `requestDependent`/`perVisitor`; dynamic detection classifies them under Rule 3; shared holes cache per query; per-visitor holes bypass the cache (`private, no-store`) and re-render every request; the versioned snapshot memo loads from DB once per publish version
  - `src/__tests__/server/siteCssBundleMemo.test.ts` — `buildPublishedSiteCssBundle` memo: the O(all-pages) walk runs once per publish snapshot, `bumpPublishVersion()` invalidates the memo, memoized output is byte-identical to the un-memoized builder, and `userStyles` is never memoized (page-scoped)
