import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { SiteId } from './contract'
import { managedDirectory, protectedText } from './host'
import { inspectHost } from './inspect'
import { paths } from './service'

const Label = Type.Object({ id: SiteId, label: Type.String() }, { additionalProperties: false })

export function displayLabel(input: string) {
  const name = input.normalize('NFC')
  if (
    !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .,&'()+_-]{0,63}$/u.test(name) ||
    /\p{Default_Ignorable_Code_Point}| {2}| $/u.test(name)
  )
    throw new Error('Expected a display label of 1–64 visible characters starting with a letter or number')
  return name
}

function readLabel(id: string) {
  const { configDir } = paths(id)
  if (!lstatSync(configDir).isDirectory()) throw new Error('Missing configuration')
  managedDirectory(configDir, 0o700)
  const file = join(configDir, 'display-label')
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return undefined
  if (stat.nlink !== 1 || stat.size > 512) throw new Error('Invalid label file')
  return protectedText(file)
}

// Every stable ID remains reserved, including those hidden behind custom labels.
// Validate the previous record even when replacing it. Never adopt foreign files.
export function labelIndex(
  ids: string[],
  read: (id: string) => string | undefined,
  change?: { id: string; label: string }
) {
  const names = new Map<string, string>()
  const reserved = new Map(ids.map((id) => [id, id]))
  for (const id of ids) {
    paths(id)
    let label = id
    try {
      const raw = read(id)
      if (raw !== undefined) {
        const record: unknown = JSON.parse(raw)
        if (
          !Value.Check(Label, record) ||
          record.id !== id ||
          displayLabel(record.label) !== record.label ||
          raw !== JSON.stringify(record)
        )
          throw new Error('Invalid label')
        label = record.label
      }
    } catch {
      throw new Error('Cannot verify the display label for site ' + id)
    }
    if (change?.id === id) label = change.label
    const key = label.normalize('NFKC').toUpperCase().toLowerCase().normalize('NFKC')
    if (reserved.has(key) && reserved.get(key) !== id)
      throw new Error('Display label conflicts with another site')
    reserved.set(key, id)
    names.set(id, label)
  }
  return names
}

function siteIds() {
  const ids = inspectHost().sites
  if (!ids) throw new Error('Cannot read site inventory')
  return ids
}

export function siteLabels(change?: { id: string; label: string }) {
  return labelIndex(siteIds(), readLabel, change)
}

/** Called before provisioning a fresh ID under the same lock as rename. */
export function assertAvailableId(id: string) {
  paths(id)
  const ids = siteIds()
  if (ids.includes(id)) throw new Error('Site ID already installed')
  labelIndex([...ids, id], (site) => (site === id ? undefined : readLabel(site)))
}
