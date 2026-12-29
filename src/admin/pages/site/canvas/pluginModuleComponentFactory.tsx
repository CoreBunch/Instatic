/**
 * Editor-side factory that produces the React canvas-preview component for
 * a `PluginModuleDefinition`. Lives under `src/admin/pages/site/canvas/`
 * because the factory wires plugin modules into canvas rendering, and
 * `src/core/` is banned from importing runtime React.
 *
 * The component renders the plugin's `preview()` (falling back to `render()`)
 * HTML, sanitized, inside a wrapper div via `dangerouslySetInnerHTML`: the
 * canvas frames share the admin's origin, so an event handler in that HTML
 * would run with the operator's session. Children (already
 * rendered React subtrees) are rendered as a sibling node, so plugins that
 * opt into `canHaveChildren` still see the host-rendered nested modules.
 *
 * Module CSS — the `.css` string a plugin returns from `render()` — is
 * hoisted by React into the head of the canvas frame, once per module type +
 * CSS content, and never into the admin's own document. The publisher
 * does the equivalent via `buildSiteCssBundle` for the published page, so
 * keeping the canvas in sync means the editor preview matches what visitors
 * will see — no more "styled on the frontend, unstyled in canvas" surprises.
 *
 * This file deliberately exports only the factory function (a regular
 * function, not a React component) so React Fast Refresh stays happy. Each
 * call returns a fresh anonymous component class — those don't enter
 * Fast Refresh boundaries because they're not module-level exports.
 */
import type {
  ModuleComponentProps,
} from '@core/module-engine'
import type {
  PluginModuleDefinition,
} from '@core/plugin-sdk'
import type { PluginModuleComponentFactory } from '@core/plugins/moduleAdapter'
import { PLUGIN_PREVIEW_CONFIG, sanitizeRichtext } from '@core/sanitize'

/**
 * Tiny non-crypto hash — DJB2. Used purely to key the `<style>` elements so
 * React dedupes them by CSS content.
 */
function hashCss(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) | 0
  }
  return (h >>> 0).toString(36)
}

export const editorPluginModuleComponentFactory: PluginModuleComponentFactory = (definition: PluginModuleDefinition) => {
  const renderForEditor = definition.preview ?? definition.render
  const canHaveChildren = Boolean(definition.canHaveChildren)
  return function PluginCanvasModule(props: ModuleComponentProps) {
    const childList: string[] = []
    // Defensive wrap — a throwing plugin preview()/render() is caught by the
    // per-node ErrorBoundary above us, but that boundary swaps the entire
    // module subtree for an alert section, which can shift layout and noise
    // up adjacent siblings. Catching here lets us keep the wrapper div in
    // place and emit an inline placeholder, so a single bad module remains
    // visually contained to its own slot.
    let html: string
    let css: string | undefined
    try {
      const out = renderForEditor(props.props, childList)
      html = sanitizeRichtext(out.html, PLUGIN_PREVIEW_CONFIG)
      css = out.css
    } catch (err) {
      console.error(`[plugin-module:${definition.id}] preview/render() threw:`, err)
      html = `<!-- instatic: plugin module "${definition.id}" render failed -->`
    }
    const styleTag = css?.trim()
      ? <style href={`${definition.id}-${hashCss(css)}`} precedence="plugin-module">{css}</style>
      : null
    if (canHaveChildren) {
      // dangerouslySetInnerHTML and children are mutually exclusive in React.
      // Plugins with `canHaveChildren: true` need both: rendered HTML + a
      // slot for nested React subtrees. Render the static HTML in one
      // sibling div, mount children in another, outside the dangerous boundary.
      return (
        <div className={props.mcClassName} data-plugin-canvas-module="true">
          {styleTag}
          <div dangerouslySetInnerHTML={{ __html: html }} />
          <div data-plugin-children="true">{props.children}</div>
        </div>
      )
    }
    return (
      <>
        {styleTag}
        <div
          className={props.mcClassName}
          data-plugin-canvas-module="true"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </>
    )
  }
}
