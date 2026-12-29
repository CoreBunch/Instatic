/**
 * Plugin module pack sandbox, shared by the server (publishing) and the editor
 * (canvas previews). Each host brings its own compiled QuickJS module; nothing
 * else about the sandbox differs between them.
 *
 * Plugins that declare `entrypoints.modules` ship a bundle whose default
 * export is an array of `PluginModuleDefinition` objects (or a function
 * returning one). Each definition has a `render(props, children) => { html, css }`
 * that the publisher invokes per canvas node during page generation.
 *
 * A pack must never be loaded with `import()`: on the server that runs it with
 * full Bun privileges, and in the admin window with the operator's session,
 * neither of which `modules.register` grants.
 *
 * What runs inside the VM:
 *   - The pack's bundled JS (wrapped to attach to `globalThis.__module_pack`)
 *   - The pack's `render()` functions, invoked per node during publish
 *
 * What stays in the host:
 *   - Module metadata (id, name, schema, defaults, htmlTag, …) — copied out
 *     as JSON-serializable values at activation time
 *   - The host's `ModuleDefinition` wrapping (registry, error boundaries,
 *     React component factory for editor preview — already host-only)
 *
 * Performance note: render is called possibly hundreds of times per publish,
 * and per request for Layer C holes. Each call goes through a persistent
 * function handle (`callStringSync`) — props and accumulated children HTML
 * cross the boundary as plain string arguments (`ctx.newString` memcpys),
 * never as payload-sized JS source the WASM interpreter would have to
 * compile per call.
 */

import type { QuickJSHandle, QuickJSWASMModule } from 'quickjs-emscripten-core'
import { Type, parseValue, type Static } from '@core/utils/typeboxHelpers'
import type { PluginEditorRuntime, PluginModuleDependencies } from '@core/plugin-sdk'
import { MODULE_PACK_BOOTSTRAP_SOURCE } from './generated/modulePackBootstrap'
import {
  DEFAULT_MEMORY_LIMIT_BYTES,
  DEFAULT_STACK_SIZE_BYTES,
  MODULE_PACK_EVAL_TIMEOUT_MS,
} from './limits'
import { callStringSync, evalStringSync, withSyncDeadline } from './eval'
import { wrapEsmAsGlobal } from './esmShim'

// ---------------------------------------------------------------------------
// What crosses out of the VM. The pack shares the VM's globals with the
// bootstrap, so what comes back is checked rather than trusted.
// ---------------------------------------------------------------------------

const RenderOutputSchema = Type.Object({
  html: Type.String(),
  css: Type.Optional(Type.String()),
  js: Type.Optional(Type.String()),
})
type ModulePackRenderOutput = Static<typeof RenderOutputSchema>

const JsonObjectSchema = Type.Record(Type.String(), Type.Unknown())

/**
 * Module metadata as it exits the VM: `PluginModuleDefinition` minus the
 * functions (`render`, `preview`), which stay inside and are called through
 * `pack.render(...)` / `pack.preview(...)`.
 */
const SerializedModulesSchema = Type.Array(Type.Object({
  id: Type.String(),
  // Required by the SDK's types, but a pack written without them has always
  // loaded: one module that leaves them out must not take the pack down.
  name: Type.String({ default: '' }),
  description: Type.Optional(Type.String()),
  category: Type.String({ default: '' }),
  version: Type.String({ default: '' }),
  defaults: JsonObjectSchema,
  schema: JsonObjectSchema,
  canHaveChildren: Type.Optional(Type.Boolean()),
  htmlTag: Type.Optional(Type.String()),
  /** As authored; validated by `readEmittedClassNames`. */
  emittedClassNames: Type.Optional(Type.Unknown()),
  hasPreview: Type.Boolean(),
  dependencies: Type.Optional(Type.Unsafe<PluginModuleDependencies>(JsonObjectSchema)),
  editorRuntime: Type.Optional(Type.Unsafe<PluginEditorRuntime>(Type.Object({
    sandbox: Type.Optional(Type.Object({ source: Type.String(), minHeight: Type.Optional(Type.Number()) })),
  }))),
}))

/** A module pack running in its own VM. */
export interface SandboxedModulePack {
  readonly pluginId: string
  readonly modules: Static<typeof SerializedModulesSchema>
  render(moduleId: string, props: Record<string, unknown>, children: string[]): ModulePackRenderOutput
  preview(moduleId: string, props: Record<string, unknown>, children: string[]): ModulePackRenderOutput
  dispose(): void
}

// ---------------------------------------------------------------------------
// Bootstrap source — initializes the pack and exposes invocation entries
// (__initPack, __renderModule, __previewModule + a silent console stub).
//
// Authored as real TypeScript in `quickjs/bootstrap/src/modulePackRuntime.ts`
// and bundled to the committed string `MODULE_PACK_BOOTSTRAP_SOURCE` by
// `scripts/sync-plugin-bootstrap.ts` (regenerate with `bun run bootstrap:sync`).
// The shared host⇄VM JSON marshaling (`bootstrap/src/boundary.ts`) is inlined
// into both this and the full-plugin bootstrap — one source-level definition.
//
// The leading `'use strict';` makes the whole evaluated program strict,
// matching the original inline bootstrap.
// ---------------------------------------------------------------------------

const BOOTSTRAP_SOURCE = `'use strict';\n` + MODULE_PACK_BOOTSTRAP_SOURCE

// ---------------------------------------------------------------------------
// VM construction
// ---------------------------------------------------------------------------

/**
 * Build a sandboxed module pack VM from the pack's bundled source.
 *
 * Throws if the pack's bootstrap or default-export resolution fails — the
 * caller (lifecycle handler) should mark the plugin's `lifecycleStatus` as
 * `error` and surface the message.
 */
export function createModulePackVm(args: {
  wasm: QuickJSWASMModule
  pluginId: string
  packSource: string
}): SandboxedModulePack {
  const ctx = args.wasm.newContext()

  // Apply per-VM resource limits before any plugin code runs.
  // setMemoryLimit / setMaxStackSize bind to the runtime; each newContext()
  // creates its own runtime, so these limits are effectively per-VM.
  ctx.runtime.setMemoryLimit(DEFAULT_MEMORY_LIMIT_BYTES)
  ctx.runtime.setMaxStackSize(DEFAULT_STACK_SIZE_BYTES)

  // Persistent dispatcher handles, populated after the bootstrap evaluates.
  // Tracked outside the try so the failure path can release them before
  // tearing down the context.
  const dispatcherHandles: QuickJSHandle[] = []

  try {
    // Evaluate the pack — the shared ESM shim maps its default export to a
    // `globalThis.__module_pack = ...` assignment.
    const wrappedSource = wrapEsmAsGlobal(args.packSource, '__module_pack', { unwrapDefault: true })
    withSyncDeadline(ctx, MODULE_PACK_EVAL_TIMEOUT_MS, () => {
      ctx.unwrapResult(ctx.evalCode(wrappedSource, `module-pack:${args.pluginId}`)).dispose()
    })

    // Then the bootstrap (defines __initPack, __renderModule, __previewModule).
    withSyncDeadline(ctx, MODULE_PACK_EVAL_TIMEOUT_MS, () => {
      ctx.unwrapResult(ctx.evalCode(BOOTSTRAP_SOURCE, 'modulepack-bootstrap.js')).dispose()
    })

    // Persistent handles to the bootstrap's render/preview dispatchers —
    // every render() call goes through ctx.callFunction on these instead of
    // compiling a payload-sized source string. Released in dispose().
    const renderHandle = ctx.getProp(ctx.global, '__renderModule')
    const previewHandle = ctx.getProp(ctx.global, '__previewModule')
    dispatcherHandles.push(renderHandle, previewHandle)

    // Initialize the pack — pulls metadata out, builds the id-keyed lookup.
    const modulesJson = evalStringSync(
      ctx,
      `JSON.stringify(__initPack(${JSON.stringify(args.pluginId)}))`,
      MODULE_PACK_EVAL_TIMEOUT_MS,
      'modulepack-eval.js',
    )
    const modules = parseValue(SerializedModulesSchema, JSON.parse(modulesJson))

    const pluginId = args.pluginId

    return {
      pluginId,
      modules,

      render(moduleId, props, children) {
        const result = callStringSync(
          ctx,
          renderHandle,
          [moduleId, JSON.stringify(props), JSON.stringify(children)],
          MODULE_PACK_EVAL_TIMEOUT_MS,
        )
        return parseValue(RenderOutputSchema, JSON.parse(result))
      },

      preview(moduleId, props, children) {
        const result = callStringSync(
          ctx,
          previewHandle,
          [moduleId, JSON.stringify(props), JSON.stringify(children)],
          MODULE_PACK_EVAL_TIMEOUT_MS,
        )
        return parseValue(RenderOutputSchema, JSON.parse(result))
      },

      dispose() {
        try { if (renderHandle.alive) renderHandle.dispose() } catch {/* already disposed */}
        try { if (previewHandle.alive) previewHandle.dispose() } catch {/* already disposed */}
        try { ctx.dispose() } catch {/* already disposed */}
      },
    }
  } catch (err) {
    for (const handle of dispatcherHandles) {
      try { if (handle.alive) handle.dispose() } catch {/* ignore */}
    }
    try { ctx.dispose() } catch {/* ignore */}
    throw err
  }
}
