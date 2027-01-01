import { lstatSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { managedDirectory, run, syncDirectory, syncPath } from './host'
import { paths } from './service'
import { checkSpace } from './storage'

const parent = '/var/lib/instatic/updates'
// SQLite rebuilds site.db-shm. The others hold committed data after a stop.
const names = ['site.db', 'site.db-wal', 'site.db-journal']
const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false })
const directory = (id: string) => join(parent, paths(id).unit.slice(0, -'.service'.length))

function copy(source: string, target: string) {
  run('/usr/bin/cp', ['--reflink=auto', '--no-dereference', '--', source, target])
  syncPath(target)
}

export function discardSavedDatabase(id: string) {
  rmSync(directory(id), { recursive: true, force: true })
  rmSync(directory(id) + '.part', { recursive: true, force: true })
}

export function checkSavedDatabaseSpace(id: string) {
  managedDirectory(parent, 0o700)
  const { dataDir } = paths(id)
  // One copy to keep, and one to put back beside it.
  checkSpace(parent, 2 * names.reduce((sum, name) => sum + (stat(join(dataDir, name))?.size ?? 0), 0))
}

/** Keep the exact database files of a stopped site, up to its very last write. */
export function saveDatabase(id: string, uid: number) {
  const { dataDir } = paths(id)
  managedDirectory(parent, 0o700)
  discardSavedDatabase(id)
  const target = directory(id)
  const part = target + '.part'
  managedDirectory(part, 0o700)
  for (const name of names) {
    const file = stat(join(dataDir, name))
    if (!file) continue
    if (!file.isFile() || file.uid !== uid || file.nlink !== 1) throw new Error('Unsafe SQLite database')
    copy(join(dataDir, name), join(part, name))
  }
  if (!stat(join(part, 'site.db'))?.size) throw new Error('Missing site database')
  syncDirectory(part)
  // Only a complete copy ever has the final name.
  renameSync(part, target)
  syncDirectory(parent)
}

/** Put the kept files back into a stopped site. Without a copy the site never ran anything newer. */
export function putBackDatabase(id: string) {
  const { dataDir, user } = paths(id)
  const source = directory(id)
  if (!stat(source)) return
  managedDirectory(source, 0o700)
  for (const name of [...names, 'site.db-shm']) rmSync(join(dataDir, name), { recursive: true, force: true })
  for (const name of names) {
    if (!stat(join(source, name))) continue
    copy(join(source, name), join(dataDir, name))
    run('/usr/bin/chown', ['--no-dereference', user + ':' + user, join(dataDir, name)])
  }
  syncDirectory(dataDir)
}
