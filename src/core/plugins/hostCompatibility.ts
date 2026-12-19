/**
 * Whether a plugin runs on a given Instatic release, from the manifest's
 * `minHostVersion`.
 *
 * This is deliberately not part of `parsePluginManifest`. A manifest that
 * asks for a newer Instatic is a valid manifest: the answer is to update
 * Instatic (or install an older plugin version), not to treat the plugin as
 * corrupt. The callers are the install routes, the admin's review before
 * upload, and the server's plugin loading (`server/plugins/hostCompatibility.ts`).
 */
import type { PluginManifest } from '@core/plugin-sdk'

export type PluginHostCompatibility =
  | { compatible: true }
  | { compatible: false; message: string }

type VersionTriple = [major: number, minor: number, patch: number]

/** `major.minor.patch`, with any pre-release or build suffix ignored. */
function readVersionTriple(version: string): VersionTriple | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version)
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function isOlder(a: VersionTriple, b: VersionTriple): boolean {
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] < b[index]
  }
  return false
}

/**
 * Compare a plugin's `minHostVersion` with the Instatic release it is about
 * to run on.
 *
 * The comparison is numeric on `major.minor.patch`. A pre-release suffix on
 * the host version is ignored, so `1.0.0-rc.1` satisfies `1.0.0`. A plugin
 * that states no `minHostVersion` runs everywhere. A host version that
 * cannot be read never blocks a plugin: that would be Instatic's own fault,
 * so it is reported and the plugin is let through.
 */
export function checkPluginHostCompatibility(
  manifest: Pick<PluginManifest, 'id' | 'version' | 'minHostVersion'>,
  hostVersion: string,
): PluginHostCompatibility {
  if (manifest.minHostVersion === undefined) return { compatible: true }
  const required = readVersionTriple(manifest.minHostVersion)
  if (!required) return { compatible: true }
  const host = readVersionTriple(hostVersion)
  if (!host) {
    console.warn(
      `[plugins] Instatic version "${hostVersion}" could not be read; ` +
        `skipping the minHostVersion check for plugin "${manifest.id}".`,
    )
    return { compatible: true }
  }
  if (!isOlder(host, required)) return { compatible: true }
  return {
    compatible: false,
    message:
      `Plugin "${manifest.id}" ${manifest.version} needs Instatic ${manifest.minHostVersion} or newer. ` +
      `This site runs Instatic ${hostVersion}. ` +
      `Update Instatic, or install an older version of the plugin.`,
  }
}
