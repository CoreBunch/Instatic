import type { readServerConfig } from '../config'
import { separateDeploymentStorage } from './config'
import { StaticDeployService } from './service'

export async function startStaticDeploy(
  config: ReturnType<typeof readServerConfig>,
  request: (req: Request) => Promise<Response>,
) {
  const { uploadsDir, staticDir, databaseUrl, publicOrigins, port, manager, runtimeCacheDir } = config
  const { dir, previewPort, previewHost } = config.staticDeploy
  if (!Number.isInteger(previewPort) || previewPort < 0 || previewPort > 65535 ||
      !['127.0.0.1', '0.0.0.0'].includes(previewHost) || (previewPort && previewPort === port)) {
    console.error('[static-deploy] Check STATIC_PREVIEW_PORT and STATIC_PREVIEW_HOST.')
    return
  }
  try {
    const otherDirs = [uploadsDir, staticDir, manager.dir, runtimeCacheDir]
    if (!await separateDeploymentStorage(dir, databaseUrl, otherDirs)) {
      console.error('[static-deploy] Keep deployment state separate from public files and other instance storage.')
      return
    }
    const sourceOrigin = 'http://localhost:' + port
    const service = new StaticDeployService({
      dir, uploadsDir, previewHost, previewPort, sourceOrigin, publicOrigin: publicOrigins[0] ?? sourceOrigin, request,
    })
    await service.start()
    return service
  } catch {
    // Broken deployment state must neither start a transfer nor take the CMS down.
    console.error('[static-deploy] Cannot load deployment state. Check permissions, settings.json and INSTATIC_SECRET_KEY.')
  }
}
