/**
 * `definePlugin` — type-checked plugin configuration.
 *
 *   import { definePlugin, permissions } from '@instatic-cms/plugin-sdk'
 *   import callout from './modules/callout'
 *   import pack from './pack'
 *
 *   export default definePlugin({
 *     id: 'acme.ui-kit',
 *     name: 'Modern UI Kit',
 *     version: '1.0.0',
 *     description: 'Cards, tiers, testimonials, and a class pack.',
 *     permissions: [permissions.modulesRegister, permissions.visualComponentsRegister],
 *     modules: [callout],
 *     pack,
 *   })
 *
 * The return value is the manifest (`PluginManifestFile`) plus the bundled
 * builder objects. The build CLI (`cli/build.ts`) uses those builder
 * objects to emit the final zip. Entrypoints are NOT declared here —
 * `instatic-plugin build` auto-wires them into the emitted `plugin.json`
 * from the source layout (`server/index.ts`, `editor/index.ts`, top-level
 * `frontend/*.ts`, admin app entries).
 */

import { PLUGIN_API_VERSION } from '../types'
import type { PluginManifestFile } from '../manifest'
import type { PluginModuleDefinition } from '../modules'
import type { PluginPackContents } from './definePack'
import { validatePluginSettingsDefinitions } from './settings'

/** Manifest fields `instatic-plugin build` writes itself, from the source layout and the pack. */
type BuildWrittenManifestFields = 'entrypoints' | 'pack'

/** Manifest fields `definePlugin` fills in when the config leaves them out. */
type DefaultedManifestFields = 'apiVersion' | 'resources' | 'adminPages'

/**
 * What an author passes to `definePlugin`: the manifest (`PluginManifestFile`,
 * where every field is documented), minus what the build writes, plus the
 * builder objects the build turns into files.
 *
 * `apiVersion` defaults to the SDK's `PLUGIN_API_VERSION`; `resources` and
 * `adminPages` default to none.
 */
export interface DefinePluginConfig
  extends Omit<PluginManifestFile, BuildWrittenManifestFields | DefaultedManifestFields>,
    Partial<Pick<PluginManifestFile, DefaultedManifestFields>> {
  /** Canvas modules registered via `defineModule()`. */
  modules?: PluginModuleDefinition[]

  /**
   * Visual Component / page / class pack from `definePack()`.
   *
   * @experimental May change in any minor release.
   */
  pack?: PluginPackContents
}

/**
 * What `definePlugin` returns. Carries the manifest as the author declared
 * it, plus the bundled builder outputs (modules, pack) that the build
 * script needs to emit JS / JSON files into the zip.
 */
export interface PluginDefinition {
  manifest: PluginManifestFile
  modules: PluginModuleDefinition[]
  pack: PluginPackContents | null
}

export function definePlugin(config: DefinePluginConfig): PluginDefinition {
  if (!config.id.includes('.')) {
    throw new Error(`[plugin-sdk] Plugin id "${config.id}" must be namespaced as "<vendor>.<name>".`)
  }
  for (const mod of config.modules ?? []) {
    if (!mod.id.startsWith(`${config.id}.`)) {
      throw new Error(
        `[plugin-sdk] Module id "${mod.id}" must start with the plugin id "${config.id}.".`,
      )
    }
  }
  for (const cls of config.pack?.classes ?? []) {
    if (!cls.id.startsWith(`${config.id}/`) && !cls.id.startsWith(`${config.id}.`)) {
      throw new Error(
        `[plugin-sdk] Pack class id "${cls.id}" must be namespaced under the plugin id "${config.id}".`,
      )
    }
  }
  for (const page of config.pack?.pages ?? []) {
    if (!page.id.startsWith(`${config.id}/`) && !page.id.startsWith(`${config.id}.`)) {
      throw new Error(
        `[plugin-sdk] Pack page id "${page.id}" must be namespaced under the plugin id "${config.id}".`,
      )
    }
  }
  for (const vc of config.pack?.visualComponents ?? []) {
    if (!vc.id.startsWith(`${config.id}/`)) {
      throw new Error(
        `[plugin-sdk] Visual Component id "${vc.id}" must start with "${config.id}/".`,
      )
    }
  }

  if (config.settings && config.settings.length > 0) {
    validatePluginSettingsDefinitions(config.id, config.settings)
  }

  const { modules = [], pack = null, ...declared } = config

  // The manifest is a snapshot of the config: a deep copy, so a later change
  // to an array or object the author passed in cannot reach it, and with every
  // `undefined` field left out rather than carried as `key: undefined`. Two
  // reasons for the second part:
  //
  //   1. In-memory shape == disk shape. The manifest is round-tripped through
  //      `plugin.json` at build time, and tests / tooling that hand it
  //      straight to `parsePluginManifest` get the same result as the host
  //      install path that reads the zipped JSON.
  //   2. TypeBox's `Value.Convert` (run by `parsePluginManifest`) coerces
  //      `key: undefined` for array-typed optional fields into `[null]`
  //      before assertion, which then fails with a confusing
  //      "Expected string" error far from the actual cause.
  const snapshot = jsonSnapshot(declared)
  const manifest: PluginManifestFile = {
    ...snapshot,
    apiVersion: snapshot.apiVersion ?? PLUGIN_API_VERSION,
    resources: snapshot.resources ?? [],
    adminPages: snapshot.adminPages ?? [],
  }
  return { manifest, modules, pack }
}

/**
 * A deep copy of plain JSON-shaped data that leaves out `undefined`
 * properties, as writing it to a file and reading it back would. Written by
 * hand because the SDK's builders also load where `structuredClone` is absent.
 */
function jsonSnapshot<T>(value: T): T
function jsonSnapshot(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => jsonSnapshot(item))
  if (typeof value !== 'object' || value === null) return value
  const copy: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) copy[key] = jsonSnapshot(entry)
  }
  return copy
}
