/**
 * The server's side of a plugin's `minHostVersion`: is this plugin allowed
 * to run on the Instatic release this process is?
 *
 * The rule itself is `checkPluginHostCompatibility` in
 * `@core/plugins/hostCompatibility`. This module binds it to the running
 * release and gives the loading code one guard to call. A plugin that fails
 * it is never handed to the worker or a module-pack VM; whoever called parks
 * its row in `error` with the message, the same as any other load failure,
 * so the next boot or restart tries again.
 */
import { checkPluginHostCompatibility } from '@core/plugins/hostCompatibility'
import type { PluginManifest } from '@core/plugin-sdk'
import { INSTATIC_VERSION } from '@core/version'

let hostVersion = INSTATIC_VERSION

/** Thrown where a plugin that needs a newer Instatic was about to be loaded. */
export class PluginHostIncompatibleError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PluginHostIncompatibleError'
  }
}

/**
 * Why `manifest` cannot run on this Instatic release, in words for the site
 * owner. `null` when it can.
 */
export function pluginHostIncompatibility(
  manifest: Pick<PluginManifest, 'id' | 'version' | 'minHostVersion'>,
): string | null {
  const result = checkPluginHostCompatibility(manifest, hostVersion)
  return result.compatible ? null : result.message
}

/** Throws `PluginHostIncompatibleError` when `manifest` needs a newer Instatic. */
export function assertPluginRunsOnThisHost(
  manifest: Pick<PluginManifest, 'id' | 'version' | 'minHostVersion'>,
): void {
  const problem = pluginHostIncompatibility(manifest)
  if (problem) throw new PluginHostIncompatibleError(problem)
}

/**
 * Test seam: pretend this process is another Instatic release. Pass `null`
 * to go back to the real one.
 */
export function setHostVersionForTests(version: string | null): void {
  hostVersion = version ?? INSTATIC_VERSION
}
