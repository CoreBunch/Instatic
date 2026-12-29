/**
 * Loads a plugin's module pack into a QuickJS VM for the editor.
 *
 * The pack is fetched as text and evaluated in the same sandbox the server
 * publishes through. It must never be `import()`ed: that would run it in the
 * admin window with the operator's session, which only `editor.code` grants.
 *
 * QuickJS is imported on the first pack, so an admin without module plugins
 * never downloads it.
 */
import quickjsWasmUrl from '@jitl/quickjs-wasmfile-release-sync/wasm?url'
import type { QuickJSWASMModule } from 'quickjs-emscripten-core'
import { apiBlobRequest, apiTextRequest } from '@core/http'
import type { ModulePackLoader } from '@core/plugins/editorPluginLoader'

async function loadWasmModule(): Promise<QuickJSWASMModule> {
  const [{ newQuickJSWASMModuleFromVariant, newVariant }, { default: variant }, wasm] = await Promise.all([
    import('quickjs-emscripten-core'),
    import('@jitl/quickjs-wasmfile-release-sync'),
    apiBlobRequest(quickjsWasmUrl, { fallbackMessage: 'The plugin sandbox could not be loaded' }),
  ])
  return newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmBinary: await wasm.arrayBuffer() }))
}

let wasmModule: Promise<QuickJSWASMModule> | null = null

function getWasmModule(): Promise<QuickJSWASMModule> {
  wasmModule ??= loadWasmModule().catch((err: unknown) => {
    // A failed download must not stick until the next page load.
    wasmModule = null
    throw err
  })
  return wasmModule
}

export const loadModulePack: ModulePackLoader = async (pluginId, url) => {
  const [{ createModulePackVm }, wasm, packSource] = await Promise.all([
    import('@core/plugins/quickjs/modulePackVm'),
    getWasmModule(),
    apiTextRequest(url, { fallbackMessage: 'The module pack could not be loaded' }),
  ])
  return createModulePackVm({ wasm, pluginId, packSource })
}
