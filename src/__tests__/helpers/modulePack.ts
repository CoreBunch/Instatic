import type { ModulePackLoader } from '@core/plugins/editorPluginLoader'
import { createModulePackVm, type SandboxedModulePack } from '@core/plugins/quickjs/modulePackVm'
import { getWasmModule } from '../../../server/plugins/quickjs/vm'

/** Evaluate module pack source in a real sandbox. */
export async function sandboxModulePack(pluginId: string, packSource: string): Promise<SandboxedModulePack> {
  return createModulePackVm({ wasm: await getWasmModule(), pluginId, packSource })
}

/** For plugins without a module pack: loading one fails the test. */
export const noModulePack: ModulePackLoader = async (pluginId) => {
  throw new Error(`Unexpected module pack for ${pluginId}`)
}
