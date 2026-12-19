/**
 * Helpers for plugin settings values: defaults, and validation of a record
 * against the settings a plugin declares. The declaration shape itself
 * (`PluginSettingDefinition`) is part of the manifest schema:
 * `../manifest/schema.ts`.
 */
import { SETTING_ID_PATTERN } from '../manifest/patterns'
import type { PluginSettingDefinition } from '../manifest'

export type PluginSettingValue = string | number | boolean

export type PluginSettingsValues = Record<string, PluginSettingValue>

/**
 * Sentinel the host substitutes for stored secret values on every
 * browser-bound payload. The settings persistence boundary
 * (`applyPluginSecretSettings` in `server/repositories/pluginSecrets.ts`)
 * treats an incoming secret equal to this sentinel as "unchanged" and
 * keeps the stored encrypted row; a new string rotates it and the empty
 * string clears it. Consequence: a secret can never be literally `'***'`.
 *
 * @experimental May change in any minor release.
 */
export const SECRET_SETTING_MASK = '***'

/**
 * Validate a settings array at definePlugin time — surfaces shape errors
 * before the manifest hits the host parser.
 *
 * @experimental May change in any minor release.
 */
export function validatePluginSettingsDefinitions(
  pluginId: string,
  settings: PluginSettingDefinition[],
): void {
  const seen = new Set<string>()
  for (const s of settings) {
    if (!SETTING_ID_PATTERN.test(s.id)) {
      throw new Error(
        `[plugin-sdk] Plugin "${pluginId}" setting id "${s.id}" is invalid. ` +
          `Use letters, digits, dashes, underscores; must start with a letter or underscore.`,
      )
    }
    if (seen.has(s.id)) {
      throw new Error(`[plugin-sdk] Plugin "${pluginId}" has duplicate setting id "${s.id}".`)
    }
    seen.add(s.id)
    if (!s.label || typeof s.label !== 'string') {
      throw new Error(`[plugin-sdk] Plugin "${pluginId}" setting "${s.id}" must have a label.`)
    }
    if (s.secret && (s.type === 'toggle' || s.type === 'number')) {
      throw new Error(
        `[plugin-sdk] Plugin "${pluginId}" setting "${s.id}" cannot be secret: ` +
          `only string-typed settings may be encrypted.`,
      )
    }
  }
}

/**
 * Pure helper: derive an initial settings record from a settings schema.
 * Used by the host on plugin install, and by the admin form when rendering
 * a freshly-installed plugin's empty Settings panel.
 *
 * @experimental May change in any minor release.
 */
export function pluginSettingsDefaults(
  settings: ReadonlyArray<PluginSettingDefinition>,
): PluginSettingsValues {
  const out: PluginSettingsValues = {}
  for (const s of settings) {
    if (s.default !== undefined) out[s.id] = s.default
    else if (s.type === 'toggle') out[s.id] = false
    else if (s.type === 'number') out[s.id] = 0
    else out[s.id] = ''
  }
  return out
}

/**
 * Validate a runtime settings record against a settings schema. Used by
 * the host's HTTP route before persisting changes. Returns the cleaned
 * record (extra keys dropped, missing required fields throw).
 *
 * @experimental May change in any minor release.
 */
export function validatePluginSettingsRecord(
  settings: ReadonlyArray<PluginSettingDefinition>,
  input: unknown,
): PluginSettingsValues {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Settings must be an object.')
  }
  const raw = input as Record<string, unknown>
  const out: PluginSettingsValues = {}
  for (const s of settings) {
    const value = raw[s.id]
    // Only an explicit empty string clears a stored secret. Defaults belong to installation.
    if (s.secret && !s.required) {
      if (value === undefined) continue
      if (value === null) throw new Error(`Setting "${s.label}" must be a string.`)
      if (value === '') {
        out[s.id] = ''
        continue
      }
    }
    if (value === undefined || value === null || value === '') {
      if (s.required) {
        throw new Error(`Setting "${s.label}" is required.`)
      }
      // Use schema default when the form omits the field.
      const defaults = pluginSettingsDefaults([s])
      if (s.id in defaults) out[s.id] = defaults[s.id]
      continue
    }
    if (s.type === 'toggle') {
      if (typeof value !== 'boolean') throw new Error(`Setting "${s.label}" must be a boolean.`)
      out[s.id] = value
      continue
    }
    if (s.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error(`Setting "${s.label}" must be a number.`)
      }
      if (typeof s.min === 'number' && value < s.min) {
        throw new Error(`Setting "${s.label}" must be at least ${s.min}.`)
      }
      if (typeof s.max === 'number' && value > s.max) {
        throw new Error(`Setting "${s.label}" must be at most ${s.max}.`)
      }
      out[s.id] = value
      continue
    }
    if (s.type === 'select') {
      const allowed = s.options.map((opt) => opt.value)
      if (typeof value !== 'string' || !allowed.includes(value)) {
        throw new Error(`Setting "${s.label}" must be one of: ${allowed.join(', ')}.`)
      }
      out[s.id] = value
      continue
    }
    // text / textarea / password / color / url
    if (typeof value !== 'string') {
      throw new Error(`Setting "${s.label}" must be a string.`)
    }
    out[s.id] = value
  }
  return out
}

