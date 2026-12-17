import type { PluginManifest } from './manifest'
import type { PluginPermission } from './types'

function hasPluginPermission(
  manifest: Pick<PluginManifest, 'grantedPermissions'>,
  permission: PluginPermission,
): boolean {
  return new Set(manifest.grantedPermissions ?? []).has(permission)
}

export function assertPluginPermission(
  manifest: Pick<PluginManifest, 'id' | 'grantedPermissions'>,
  permission: PluginPermission,
): void {
  if (!hasPluginPermission(manifest, permission)) {
    throw new Error(`Plugin "${manifest.id}" requires permission "${permission}"`)
  }
}
