import type {
  PluginRecord,
  StorageListOptions,
  StorageListResult,
} from '../storageSchemas'
import type { PluginCanvasOverlay } from './canvasOverlays'
import type { PluginCommand, PluginPaletteProvider, PluginToolbarButton } from './commands'
import type { PluginDashboardWidget } from './dashboardWidgets'
import type { EditorFragmentsApi } from './fragments'
import type { PluginEditorPanel, PluginEditorPanelPlacement } from './panels'
import type { PluginPermission } from './permissions'

// ---------------------------------------------------------------------------
// ExperimentalEditorState — what a plugin is told about the editor store
// ---------------------------------------------------------------------------

/**
 * The editor's state as `api.editor.store.read`, `api.editor.store.transaction`
 * and `useEditorStore` hand it to a plugin. At runtime it is the editor's
 * whole internal store. Only the fields named here are typed; anything else
 * is reachable through the index signature as `unknown`, and its name and
 * shape can change in any release.
 *
 * @experimental May change in any minor release.
 */
export interface ExperimentalEditorState {
  /** The primary selected node, or null when nothing is selected. */
  selectedNodeId: string | null
  /** Every selected node, the primary one included. Empty when nothing is selected. */
  selectedNodeIds: string[]
  /** The page open on the canvas, or null. */
  activePageId: string | null
  /** The rest of the editor's internal state. Untyped on purpose. */
  [key: string]: unknown
}

// ---------------------------------------------------------------------------
// EditorPluginApi — the API surface available to editor entrypoints
// ---------------------------------------------------------------------------

export interface EditorPluginApi {
  /**
   * Plugin metadata available to editor entrypoints. Mirrors the shape of
   * `ServerPluginApi.plugin` for consistency, minus `log` (editor code can
   * use the browser console directly).
   */
  plugin: {
    id: string
    version: string
    permissions: PluginPermission[]
    /**
     * Build a URL for a static file the plugin shipped in its zip. See
     * `ServerPluginApi.plugin.assetUrl` for semantics — both forms return
     * the same `/uploads/plugins/<id>/<version>/<path>` URL.
     */
    assetUrl: (path: string) => string
  }
  editor: {
    commands: {
      register: (command: PluginCommand) => void
    }
    toolbar: {
      /** @experimental May change in any minor release. */
      addButton: (button: PluginToolbarButton) => void
    }
    panels: {
      /**
       * Register a panel that the user can open from the rail, in the left
       * sidebar or (with `placement: 'bottom'`) the drawer below the canvas.
       * Requires the `editor.panels` permission. The panel id MUST start
       * with `<pluginId>.` — the runtime enforces the namespace at
       * registration time.
       *
       * @experimental May change in any minor release.
       */
      register: (panel: PluginEditorPanel) => void
      /**
       * The placements this editor supports.
       *
       * @experimental May change in any minor release.
       */
      placements: readonly PluginEditorPanelPlacement[]
      /**
       * Open one of this plugin's panels, or leave it open. Use it right after
       * an action that needs the panel next (e.g. a class was just added and
       * the author will write its CSS). Requires the `editor.panels`
       * permission; the id must be the plugin's own.
       *
       * @experimental May change in any minor release.
       */
      reveal: (panelId: string) => void
    }
    canvas: {
      /** Show the editable Live surface with breakpoint controls until released. */
      requestLivePreview: () => () => void
      /**
       * Register a canvas overlay React component that mounts on top of
       * the rendered canvas. Requires the `editor.canvas` permission.
       * Overlay id MUST start with `<pluginId>.` — namespace-locked at
       * registration time.
       */
      registerOverlay: (overlay: PluginCanvasOverlay) => void
    }
    store: {
      /**
       * The editor's current state. Requires `editor.store.read`.
       *
       * @experimental May change in any minor release.
       */
      read: () => ExperimentalEditorState
      /**
       * Mutate a draft of the editor store in one step. Site changes are
       * synced and persisted like any editor edit and undo as ONE step;
       * editor-state changes apply live. False when nothing changed or the
       * collab connection refused the edit. Requires `editor.store.write`.
       *
       * @experimental May change in any minor release.
       */
      transaction: (mutate: (store: ExperimentalEditorState) => void) => boolean
    }
    /**
     * Insert site fragments into the open document, apply a theme to the
     * site, or plan either as a dry run. Requires the `editor.fragments`
     * permission. Works while the site editor is open; elsewhere `insert`
     * and `applyTheme` resolve `{ ok: false, stage: 'unavailable' }`, and
     * `plan` and `planTheme` `{ ok: false }`.
     */
    fragments: EditorFragmentsApi
    /**
     * Command Spotlight (⌘K) integration.
     *
     * Both methods require the `editor.commands` permission.
     * If the permission is not granted, the call is a no-op and a warning
     * is logged — no exception is thrown.
     *
     * All commands registered via `editor.commands.register` are ALSO
     * auto-surfaced in the palette (§6.1 of the spotlight plan), so
     * `palette.registerCommand` is only needed when you want to register a
     * palette-only command that is NOT a toolbar-reachable command.
     */
    palette: {
      /**
       * Register a command in the Command Spotlight palette.
       * Equivalent to `editor.commands.register` but makes intent explicit
       * for commands authored specifically for the palette (with subtitle,
       * iconName, args, etc.).
       */
      registerCommand: (cmd: PluginCommand) => void
      /**
       * Register a live-search provider. The palette calls `provider.search`
       * on each debounced keystroke and groups results under `provider.label`.
       */
      registerProvider: (provider: PluginPaletteProvider) => void
    }
  }
  /**
   * Admin dashboard surface — `/admin/dashboard`. Plugins register cards
   * (analytics charts, queue counters, plugin-specific stats) for the
   * configurable widget grid via `dashboard.widgets.register(...)`.
   * Requires the `dashboard.widgets.register` permission.
   */
  dashboard: {
    widgets: {
      /**
       * Register a dashboard widget. The widget id MUST be namespaced
       * under the plugin id (`<pluginId>.<rest>`) — registration is
       * rejected otherwise. Re-registration with the same id replaces
       * the previous definition (normal on plugin upgrade).
       */
      register: (widget: PluginDashboardWidget) => void
    }
  }
  cms: {
    storage: {
      /** @experimental May change in any minor release. */
      collection: (resourceId: string) => {
        list: (options?: StorageListOptions) => Promise<StorageListResult>
        create: (data: Record<string, unknown>) => Promise<PluginRecord>
        update: (recordId: string, data: Record<string, unknown>) => Promise<PluginRecord>
        delete: (recordId: string) => Promise<void>
      }
    }
  }
}

export interface EditorPluginModule {
  activate: (api: EditorPluginApi) => void | Promise<void>
}
