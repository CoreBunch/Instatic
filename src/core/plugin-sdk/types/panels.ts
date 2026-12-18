// ---------------------------------------------------------------------------
// Editor panels — sidebar and bottom-drawer panels registered by a plugin
// ---------------------------------------------------------------------------

/**
 * Optional accent override for the editor panel rail. When omitted, the host
 * assigns a deterministic identity tint from the panel id + label and avoids
 * repeats inside the visible plugin rail group.
 */
export type PluginEditorPanelAccent =
  | 'mint'
  | 'sky'
  | 'lilac'
  | 'peach'
  | 'rose'
  | 'lime'
  | 'gold'
  | 'cyan'
  | 'violet'
  | 'coral'

/** @experimental May change in any minor release. */
export const PLUGIN_EDITOR_PANEL_PLACEMENTS = ['left', 'bottom'] as const

/**
 * Where a panel opens: the left sidebar, or the drawer below the canvas, where
 * open panels sit side by side (code views, logs, timelines).
 */
export type PluginEditorPanelPlacement = (typeof PLUGIN_EDITOR_PANEL_PLACEMENTS)[number]

/**
 * Editor panel registered by a plugin via `editor.panels.register`. Mounts in
 * its `placement` when the user opens it from the rail.
 *
 *   • `id` MUST start with `<pluginId>.` — namespace-locked at registration
 *   • `iconName` is one of the icon files in the `pixel-art-icons` package
 *     (e.g. `'box-stack'`, `'colors-swatch'`). The host renders that icon in
 *     the rail.
 *   • `component` is a real React component. The host renders it inside
 *     the panel body — chrome (header + close button) is host-provided.
 *
 * The plugin's bundle externalizes `react` / `@instatic-cms/plugin-sdk/host-ui` /
 * `@instatic-cms/plugin-sdk/host-hooks`, so the component runs against the host's
 * React instance. See `definePluginPanel` in `builders/panel.ts`.
 *
 * @experimental May change in any minor release.
 */
export interface PluginEditorPanel {
  id: string
  label: string
  iconName: string
  accent?: PluginEditorPanelAccent
  /** Optional keyboard shortcut hint shown in the rail tooltip. */
  shortcutLabel?: string
  /** Where the panel opens. Default `'left'`. */
  placement?: PluginEditorPanelPlacement
  component: import('react').ComponentType<{
    panel: { id: string; pluginId: string; label: string }
  }>
  /**
   * Optional compact controls rendered in the panel header, right after the
   * title (e.g. filters, or the selected element's class chips). Keep it to
   * one short row: it scrolls sideways when the panel is narrow. Mounted with
   * the same plugin context as `component`; share state between the two
   * through your own store.
   */
  headerComponent?: import('react').ComponentType<{
    panel: { id: string; pluginId: string; label: string }
  }>
}

export interface RegisteredPluginEditorPanel extends PluginEditorPanel {
  pluginId: string
}
