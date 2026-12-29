import {
  aiToolError,
  aiToolOk,
  type AiToolOutput,
  type UpdateNodePropsInput,
} from '@core/ai'
import { registry, type AnyModuleDefinition } from '@core/module-engine'
import { sanitizeRichtext, isRichtextPropKey } from '@core/sanitize'
import type { EditorStore } from '@site/store/types'
import { findNodeInActiveDoc, nodeNotInActiveDocError } from './documentTools'
import { getAgentStoreApi } from './storeRef'

// Live access to the editor store. Routed through `./storeRef` so this module
// has no static import edge back into `editor-store/store.ts`.
const getStoreState = (): EditorStore => getAgentStoreApi<EditorStore>().getState()

function validateBreakpointId(
  store: EditorStore,
  breakpointId: string,
): string | null {
  const site = store.site
  if (!site) return `Breakpoint not found: ${breakpointId}`
  return site.breakpoints.some((breakpoint) => breakpoint.id === breakpointId)
    ? null
    : `Breakpoint not found: ${breakpointId}`
}

export function runUpdateNodeProps(input: UpdateNodePropsInput): AiToolOutput {
  const store = getStoreState()
  const sanitizedPatch: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input.patch)) {
    sanitizedPatch[key] = isRichtextPropKey(key) && typeof value === 'string'
      ? sanitizeRichtext(value)
      : value
  }
  const node = findNodeInActiveDoc(store, input.nodeId)
  if (!node) {
    return nodeNotInActiveDocError(store, input.nodeId)
  }
  const definition = registry.get(node.moduleId)
  if (!definition) {
    return aiToolError(`Unknown module on node: ${node.moduleId}`)
  }
  // A key the module does not have would be stored and then ignored by the
  // renderer, so "ok" would report a write that changes nothing. Refuse the
  // whole patch and name the keys the module does have.
  // A module whose props schema is open (`additionalProperties: true`, as on
  // `base.body`) declares that it holds arbitrary keys, so nothing is unknown.
  const knownKeys = modulePropKeys(definition)
  const unknownKeys = definition.propsSchema?.additionalProperties === true
    ? []
    : Object.keys(sanitizedPatch).filter((key) => !knownKeys.has(key))
  if (unknownKeys.length > 0) {
    return aiToolError(
      `${node.moduleId} has no prop(s): ${unknownKeys.join(', ')}. ` +
        `Its props are: ${[...knownKeys].sort().join(', ')}. ` +
        `For an HTML attribute the module has no prop for, set it inside \`htmlAttributes\`.`,
    )
  }

  if (input.breakpointId) {
    const breakpointError = validateBreakpointId(store, input.breakpointId)
    if (breakpointError) return aiToolError(breakpointError)

    // Per-breakpoint writes are restricted to props the module schema marks
    // `breakpointOverridable: true`. Content props (text, tag, src, alt, …)
    // are single-value across all breakpoints because the published page is
    // one HTML document. Reject the call rather than silently dropping
    // non-overridable keys, so the agent gets a clear signal.
    const nonOverridable = Object.keys(sanitizedPatch).filter(
      (key) => definition.schema[key]?.breakpointOverridable !== true,
    )
    if (nonOverridable.length > 0) {
      return aiToolError(
        `Cannot store breakpoint overrides for non-responsive prop(s) on ${node.moduleId}: ` +
          `${nonOverridable.join(', ')}. ` +
          `Module props are content (single value across breakpoints) unless the schema marks them ` +
          `\`breakpointOverridable: true\`. For per-breakpoint *visual* variation use site_apply_css with an ` +
          `\`@media\` query instead.`,
      )
    }
    store.setBreakpointOverride(input.nodeId, input.breakpointId, sanitizedPatch)
  } else {
    store.updateNodeProps(input.nodeId, sanitizedPatch)
  }
  return aiToolOk()
}

/**
 * Every prop key a module can hold: its property controls, its TypeBox props
 * schema, and its defaults. The three overlap; a module may declare a prop in
 * only one of them (a prop with no panel control, or a plugin module with no
 * props schema).
 */
function modulePropKeys(definition: AnyModuleDefinition): Set<string> {
  const schemaProps: unknown = definition.propsSchema?.properties
  return new Set([
    ...Object.keys(definition.schema),
    ...Object.keys(definition.defaults ?? {}),
    ...(schemaProps && typeof schemaProps === 'object' ? Object.keys(schemaProps) : []),
  ])
}
