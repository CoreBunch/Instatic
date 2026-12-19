// ---------------------------------------------------------------------------
// What an insert or a theme reports back
//
// These shapes are the SDK's own. The engine in `@core/fragments` produces
// values that fit them: `tsc` checks that where the host returns an outcome
// (`pluginFragmentsHost.ts`). Nothing here imports the engine, so the
// published declarations do not reach into it.
// ---------------------------------------------------------------------------

/**
 * Where an editor places a section or component relative to its selection:
 * - `after-selection`: the next sibling of the selected element (the end of
 *   the document when nothing or the root is selected);
 * - `inside-selection`: inside the selected container, like a paste (a leaf
 *   target gets it as its next sibling);
 * - `end`: the end of the document, whatever is selected.
 * A page fragment ignores it and adds its own page.
 */
export type FragmentInsertPlacement = 'after-selection' | 'inside-selection' | 'end'

/** One media item a fragment or theme carries, as handed to `readMediaBytes`. */
export interface FragmentMedia {
  /** The media id in the source site. */
  id: string
  /** SHA-256 of the bytes, lowercase hex. Absent when the fragment was made without the bytes. */
  key?: string
  /** The exact reference string the fragment content uses (`/uploads/…`). */
  path: string
  filename: string
  mimeType: string
  sizeBytes?: number
  width?: number
  height?: number
  alt?: string
  /** Where the bytes come from: a path inside the package zip, or a URL. */
  src: string
}

/** Which of the site's two scales a step or group belongs to. */
export type FragmentScaleFamily = 'typography' | 'spacing'

/**
 * A note an insert or a theme raises without stopping. `code` is a short
 * machine-readable name; new codes are added over time, so treat it as an
 * open set and show `message`.
 */
export interface FragmentWarning {
  code: string
  message: string
  /** The name, id or path the note is about, for grouping in a report. */
  subject?: string
}

/**
 * A style rule outside the fragment that styled it through a class on one of
 * its ancestors in the source site. The fragment does not carry it.
 */
export interface FragmentOutsideDependency {
  selector: string
  /** The ancestor-only class names the selector depends on. */
  classes: string[]
}

/** What an insert adds to the site, and what it reuses. */
export interface FragmentInsertReport {
  kind: 'section' | 'page' | 'component'
  /** The page a page fragment adds, with its final (possibly suffixed) slug. */
  page?: { title: string; slug: string }
  /** Nodes placed in the document (component trees not counted). */
  nodes: number
  /** `filled`: added colours whose value was taken from one of the site's own (`colorSources`). */
  colors: { added: string[]; kept: string[]; filled: { slug: string; from: string }[] }
  fonts: { tokensAdded: string[]; tokensKept: string[]; familiesAdded: string[]; familiesKept: string[] }
  steps: { added: { family: FragmentScaleFamily; convention: string; step: string }[] }
  customProperties: { added: string[]; kept: string[] }
  rules: { added: string[]; reused: string[]; ambientAdded: string[]; ambientKept: string[] }
  conditions: { added: string[] }
  components: { added: string[]; reused: string[] }
  tables: { created: string[]; reused: string[]; fieldsAdded: string[]; rows: number }
  media: { total: number; uploaded: number; reused: number }
  links: { remapped: string[]; unresolved: string[] }
  outsideDependencies: FragmentOutsideDependency[]
  warnings: FragmentWarning[]
}

/** A colour's values, as a theme report shows them. */
export interface ThemeColorValues {
  lightValue: string
  darkValue: string
  darkModeEnabled: boolean
}

/** A scale group's sizing, as a theme report shows it. Sizes in px; `baseStep` is the step label at the base index. */
export interface ThemeScaleSizing {
  minSize: number
  maxSize: number
  minRatio: number
  maxRatio: number
  steps: string
  baseStep: string
}

/** What applying a theme changes, with before and after values. */
export interface ThemeApplyReport {
  colors: {
    changed: { slug: string; before: ThemeColorValues; after: ThemeColorValues }[]
    added: { slug: string; after: ThemeColorValues }[]
    kept: string[]
  }
  fonts: {
    /** Family names; null for a token with no family (fallback stack only). */
    tokensRebound: { variable: string; before: string | null; after: string | null }[]
    tokensAdded: { variable: string; family: string | null }[]
    tokensKept: string[]
    familiesToInstall: string[]
    /** Theme families the site already has (same name), reused as they are. */
    familiesReused: string[]
  }
  scales: {
    changed: { family: FragmentScaleFamily; convention: string; before: ThemeScaleSizing; after: ThemeScaleSizing }[]
    added: { family: FragmentScaleFamily; convention: string; after: ThemeScaleSizing }[]
    kept: { family: FragmentScaleFamily; convention: string }[]
  }
  customProperties: {
    changed: { name: string; before: string; after: string }[]
    added: { name: string; value: string }[]
    kept: string[]
  }
  /** `total` from the plan; `uploaded` and `reused` once committed. */
  media: { total: number; uploaded: number; reused: number }
  warnings: FragmentWarning[]
}

// ---------------------------------------------------------------------------
// api.editor.fragments: insert a site fragment into the open document
// ---------------------------------------------------------------------------

/** One step of an insert's (or a theme's) server work, for a progress line. */
export interface FragmentInsertProgress {
  phase: 'media' | 'fonts' | 'tables' | 'commit'
  done: number
  total: number
  label?: string
}

export interface FragmentInsertInput {
  /** Place the layout first, then import assets while editing, or skip asset imports. */
  assets?: 'background' | 'layout-only'
  /** A fragment object (`fragment.json`, parsed). Checked with `parseSiteFragment`. */
  fragment: unknown
  /**
   * The bytes of one media item the insert adds. Only called for media the
   * plan adds that the media library does not already hold. Return null when
   * the bytes are unavailable. A blocking insert stops before touching the
   * document. A background import keeps the layout and reports the missing file.
   */
  readMediaBytes: (media: FragmentMedia) => Uint8Array | null | Promise<Uint8Array | null>
  /** Where a section or component lands. Default `after-selection`. */
  placement?: FragmentInsertPlacement
  /** See `FragmentPlanInput.colorSources`. */
  colorSources?: Record<string, string>
  /** Aborts at the next step boundary; never after the store write started. */
  signal?: AbortSignal
  /** Background asset progress can arrive after the layout insertion resolves. */
  onProgress?: (progress: FragmentInsertProgress) => void
  /** Skip the editor's result toast (the plugin shows its own). */
  silent?: boolean
}

/**
 * Why an insert did not happen:
 * - `unavailable`: no site editor document is open;
 * - `plan`: the fragment cannot go into this document (a second outlet, a
 *   component cycle) or the site's tables could not be read;
 * - `media` / `tables`: a server write failed; the document is untouched;
 * - `commit`: the editor could not place it (the document changed, or the
 *   edit was refused);
 * - `cancelled`: `signal` aborted, or the user closed the password prompt.
 */
export type FragmentInsertFailureStage = 'unavailable' | 'plan' | 'media' | 'tables' | 'commit' | 'cancelled'

export type FragmentInsertOutcome =
  | { ok: true; report: FragmentInsertReport; insertedRootIds: string[]; pageId?: string }
  | { ok: false; stage: FragmentInsertFailureStage; message: string }

export interface FragmentPlanInput {
  fragment: unknown
  /**
   * Fill a colour the fragment adds from one of the site's own colours:
   * `{ 'bg-alt': 'bg-surface' }` gives the new `bg-alt` token the site's
   * `bg-surface` values. Same option on `insert`.
   */
  colorSources?: Record<string, string>
}

export type FragmentPlanOutcome =
  | { ok: true; report: FragmentInsertReport }
  | { ok: false; message: string }

/**
 * Saved destination styles available before a fragment has been inserted.
 *
 * @experimental May change in any minor release.
 */
export interface FragmentPreviewStyles {
  /** Publisher reset, fonts, framework tokens, and the site's shared style rules. */
  css: string
  /** Exact selectors and bindings an insert can reuse, even if the site doesn’t use them yet. */
  rules: ReadonlyArray<{ kind: 'class' | 'ambient'; name: string; selector: string }>
}

/** @experimental May change in any minor release. */
export type FragmentPreviewStylesListener = (styles: FragmentPreviewStyles | null) => void

// ---------------------------------------------------------------------------
// api.editor.fragments: apply a site theme (design variables, no content)
// ---------------------------------------------------------------------------

export interface ThemePlanInput {
  /** A theme object (`theme.json`, parsed). Checked with `parseSiteTheme`. */
  theme: unknown
}

export interface ThemeApplyInput extends ThemePlanInput {
  /**
   * The bytes of one media item the theme needs (a custom font file the site
   * lacks). Only called for media the media library does not already hold.
   * Return null when the bytes are unavailable; the theme then stops before
   * touching the site.
   */
  readMediaBytes: (media: FragmentMedia) => Uint8Array | null | Promise<Uint8Array | null>
  /** Aborts at the next step boundary; never after the store write started. */
  signal?: AbortSignal
  /** Phases `media`, `fonts`, `commit`. */
  onProgress?: (progress: FragmentInsertProgress) => void
  /** Skip the editor's result toast (the plugin shows its own). */
  silent?: boolean
}

/**
 * Why a theme was not applied:
 * - `unavailable`: the site editor is not open;
 * - `plan`: the theme could not be planned against the site;
 * - `media`: an upload failed; the site is untouched;
 * - `commit`: the editor refused the write;
 * - `cancelled`: `signal` aborted, or the user closed the password prompt.
 */
export type ThemeApplyFailureStage = 'unavailable' | 'plan' | 'media' | 'commit' | 'cancelled'

export type ThemeApplyOutcome =
  | { ok: true; report: ThemeApplyReport }
  | { ok: false; stage: ThemeApplyFailureStage; message: string }

export type ThemePlanOutcome =
  | { ok: true; report: ThemeApplyReport }
  | { ok: false; message: string }

/** @experimental May change in any minor release. */
export interface FragmentCanvasDrop {
  preview: { left: number; top: number; width: number; height: number; position: 'before' | 'after' | 'inside' }
  /** Uses the document and position captured at hit testing. */
  insert: (input: FragmentInsertInput) => Promise<FragmentInsertOutcome>
}

export interface EditorFragmentsApi {
  /**
   * Hit test an editor viewport point using the canvas insertion rules.
   *
   * @experimental May change in any minor release.
   */
  canvasDropAt: (clientX: number, clientY: number) => FragmentCanvasDrop | null
  /**
   * Observe the destination's saved styles for a preview. Emits null when the
   * site editor is unavailable. Call the returned function to unsubscribe.
   *
   * @experimental May change in any minor release.
   */
  watchPreviewStyles: (onChange: FragmentPreviewStylesListener) => () => void
  /**
   * Insert a fragment into the open document with the same engine as the
   * Insert fragment dialog: the site's own classes, components, tokens and
   * tables win, the whole insert is one undo step, and the inserted root is
   * selected. Resolves with an outcome; rejects only for a malformed `input`
   * (including a fragment `parseSiteFragment` refuses).
   */
  insert: (input: FragmentInsertInput) => Promise<FragmentInsertOutcome>
  /** Dry run against the open document: what an insert would add. Never changes anything. */
  plan: (input: FragmentPlanInput) => Promise<FragmentPlanOutcome>
  /**
   * Apply a theme to the site: unlike an insert, the theme's colours, font
   * tokens, scale groups and root custom properties REPLACE the site's
   * values (missing ones are added). Nodes, classes, pages, components and
   * tables are never touched. One undo step reverts it. Resolves with an
   * outcome; rejects only for a malformed `input` (including a theme
   * `parseSiteTheme` refuses).
   */
  applyTheme: (input: ThemeApplyInput) => Promise<ThemeApplyOutcome>
  /** Dry run: what applying the theme would change, with before → after values. Never changes anything. */
  planTheme: (input: ThemePlanInput) => Promise<ThemePlanOutcome>
}
