/**
 * Writing a plugin's manifest row, with everything that has to change in the
 * same transaction: stored record keys and the app scopes members approved.
 * Every path that stores a manifest (package install, JSON install, upgrade,
 * rollback) goes through `storePluginManifest`.
 */
import type { DbClient } from '../../../db/client'
import { installPlugin } from '../../../repositories/plugins'
import { assertNoNestedPluginId } from '../../../plugins/nestedPluginIds'
import { createSerialQueue } from '../../../util/serialQueue'
import { rekeyPluginRecords } from '../../../repositories/pluginRecords'
import { withdrawnPluginAppScopeNames } from '@core/members'
import type { InstalledPlugin, PluginManifest, PluginPermission, PluginResource } from '@core/plugin-sdk'
import { withdrawPluginAppScopes } from '../../../members/apps/store'

/**
 * Resources of `next` whose stored record keys must be rebuilt: the
 * `uniqueField` differs from what `previous` declared, or the resource is new
 * to the manifest (records may exist from a time it was not declared, with no
 * keys or stale ones).
 *
 * `capped` says whether the record limit applies. It guards one thing: a
 * plugin giving an existing resource a different unique field. It never
 * applies while restoring (a rollback puts back keys that were valid), nor to
 * a resource `previous` did not declare (also when there is no readable
 * previous manifest), so neither can be blocked by the size of a resource.
 */
export function resourcesToRekey(
  previous: Pick<PluginManifest, 'resources'> | null,
  next: Pick<PluginManifest, 'resources'>,
  restoring: boolean,
): Array<{ resource: PluginResource; capped: boolean }> {
  const changed: Array<{ resource: PluginResource; capped: boolean }> = []
  for (const resource of next.resources) {
    const before = previous?.resources.find((candidate) => candidate.id === resource.id)
    if (before !== undefined && before.uniqueField === resource.uniqueField) continue
    changed.push({ resource, capped: before !== undefined && !restoring })
  }
  return changed
}

/** Runs plugin row writes one after another. */
const storeInTurn = createSerialQueue()

/**
 * Store a plugin's manifest and bring what depends on it into line, in one
 * transaction. Every path that writes a manifest goes through here (package
 * install, JSON install, upgrade, rollback).
 *
 * Record keys: the declaration of a `uniqueField` and the keys derived from
 * it change together or not at all.
 *
 * App scopes: a member allowed an app a scope in the words of its
 * description. Over `previous` (the manifest this one replaces) the scopes
 * that were dropped or reworded are withdrawn: the sign-ins that carried
 * them end and the apps lose them, so an old approval never opens whatever
 * this version puts behind the same name. Scopes that read the same keep
 * their approvals. With no `previous` nothing carries over at all, which
 * also covers an install over a row too broken to read.
 *
 * Returns the stored row and the scope names that were withdrawn.
 */
export async function storePluginManifest(
  db: DbClient,
  previous: PluginManifest | null,
  manifest: PluginManifest,
  grantedPermissions: PluginPermission[],
  options: { restoring: boolean },
): Promise<{ plugin: InstalledPlugin; withdrawnAppScopes: string[] }> {
  const withdrawnAppScopes = previous
    ? withdrawnPluginAppScopeNames(previous.appScopes ?? [], manifest.appScopes ?? [])
    : null
  // One store at a time in this process, with the nested-id check inside the
  // transaction that writes the row: two installs of a nested pair arriving
  // together cannot both find the table free of the other. (Several server
  // instances on one Postgres database are not serialised by this; the boot
  // warning and the ownership checks at registration cover a pair that
  // slipped through there.)
  const plugin = await storeInTurn(() => db.transaction(async (tx) => {
    await assertNoNestedPluginId(tx, manifest.id)
    const installed = await installPlugin(tx, manifest, grantedPermissions)
    for (const { resource, capped } of resourcesToRekey(previous, manifest, options.restoring)) {
      await rekeyPluginRecords(tx, { pluginId: manifest.id, resourceId: resource.id }, resource.uniqueField, {
        capped,
      })
    }
    if (withdrawnAppScopes === null) await withdrawPluginAppScopes(tx, manifest.id)
    else if (withdrawnAppScopes.length > 0) await withdrawPluginAppScopes(tx, manifest.id, withdrawnAppScopes)
    return installed
  }))
  return { plugin, withdrawnAppScopes: withdrawnAppScopes ?? [] }
}
