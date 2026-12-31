import { join } from 'node:path'
import type { readServerConfig } from '../config'
import { instanceStateDir } from '../instanceDir'
import { isSameOrInside } from '../manager/fsUtil'
import { StaticDeployService } from './service'

export async function startStaticDeploy(
  config: ReturnType<typeof readServerConfig>,
  request: (req: Request) => Promise<Response>,
  env: Record<string, string | undefined> = process.env,
) {
  const { uploadsDir, staticDir, databaseUrl, publicOrigins, socket, port } = config
  const root = env.STATIC_DEPLOY_ROOT?.trim() || instanceStateDir(uploadsDir, databaseUrl)
  const dir = join(root, 'static-deploy')
  if ([uploadsDir, staticDir].some(path => isSameOrInside(path, dir) || isSameOrInside(dir, path))) {
    console.error('[static-deploy] Keep deployment state separate from uploads and static assets.')
    return
  }
  // A supervised Unix-only instance must never open an additional TCP port.
  const previewPort = socket ? 0 : Number(env.STATIC_PREVIEW_PORT ?? 8787)
  const previewHost = env.STATIC_PREVIEW_HOST ?? '127.0.0.1'
  if (!Number.isInteger(previewPort) || previewPort < 0 || previewPort > 65535 ||
      !['127.0.0.1', '0.0.0.0'].includes(previewHost) || (previewPort && previewPort === port)) {
    console.error('[static-deploy] Check STATIC_PREVIEW_PORT and STATIC_PREVIEW_HOST.')
    return
  }
  const sourceOrigin = 'http://localhost:' + port
  const service = new StaticDeployService({
    dir, uploadsDir, previewHost, previewPort, sourceOrigin, publicOrigin: publicOrigins[0] ?? sourceOrigin, request,
  })
  try {
    await service.start()
    return service
  } catch {
    // Broken deployment state must neither start a transfer nor take the CMS down.
    console.error('[static-deploy] Cannot load deployment state. Check permissions, settings.json and INSTATIC_SECRET_KEY.')
  }
}
