import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { randomBytes } from 'node:crypto'
import { lstatSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  type BackupOptions,
  checkCatalog,
  privatePath,
  restic,
  stageRestore,
  verifiedInventory,
  verifyBackups,
} from './backup'
import { managedDirectory, syncPath } from './host'
import { paths } from './service'
import { checkSpace } from './storage'

const fullId = Type.String({ pattern: '^[a-f0-9]{64}$' })
const present = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })

function directory(options: BackupOptions, parent: string) {
  const path = join(options.root ?? '/', parent, options.id)
  // Disposable fixture roots supply their own private directories.
  if (!options.root || options.root === '/') managedDirectory(path, 0o700)
  privatePath(path, true)
  return path
}

function locations(options: BackupOptions, id: string) {
  paths(options.id)
  if (!Value.Check(fullId, id)) throw new Error('Expected a full snapshot or export ID')
  return {
    exports: directory(options, '/var/backups/instatic-exports'),
    keys: directory(options, '/etc/instatic/export-keys'),
  }
}

// A transferred directory is untrusted until both its physical layout and its
// authenticated restic contents have been checked. Reject links before opening it.
function checkContents(dir: string, device: number, persist = false) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    const stat = lstatSync(path)
    if (stat.dev !== device || stat.uid !== process.getuid?.() || stat.mode & 0o022)
      throw new Error('Unsafe export ownership, mount or permissions')
    if (stat.isDirectory()) checkContents(path, device, persist)
    else if (!stat.isFile() || stat.nlink !== 1) throw new Error('Unexpected link or file type in export')
    else if (persist) syncPath(path)
  }
  if (persist) syncPath(dir)
}

/** Copy one verified snapshot under a new password. Never include a password in the export. */
export function exportSnapshot(options: BackupOptions, snapshotId: string) {
  const { exports, keys } = locations(options, snapshotId)
  verifyBackups(options)
  const source = verifiedInventory(options).find((item) => item.snapshot.id === snapshotId)
  if (!source) throw new Error('Expected a verified snapshot for this site')
  checkSpace(exports, checkCatalog(options, snapshotId, source.snapshot.database))
  const repository = mkdtempSync(join(exports, '.export-'))
  try {
    const secrets = mkdtempSync(join(keys, '.export-'))
    try {
      const passwordFile = join(secrets, 'password')
      writeFileSync(passwordFile, randomBytes(32).toString('base64url') + '\n', {
        flag: 'wx',
        mode: 0o600,
        flush: true,
      })
      const target = { ...options, repository, passwordFile }
      const from = ['--from-repo', options.repository, '--from-password-file', options.passwordFile]
      restic(target, 'init', '--copy-chunker-params', ...from)
      restic(target, 'copy', ...from, snapshotId)
      const [copy, ...others] = verifiedInventory(target)
      if (
        !copy ||
        others.length ||
        copy.tree !== source.tree ||
        copy.snapshot.database !== source.snapshot.database ||
        copy.snapshot.time !== source.snapshot.time ||
        copy.snapshot.version !== source.snapshot.version
      ) {
        throw new Error('Could not verify the exported snapshot')
      }
      const { id: exportId, version, database } = copy.snapshot
      const output = join(exports, exportId)
      const recoveryPasswordFile = join(keys, exportId)
      if (present(output) || present(recoveryPasswordFile))
        throw new Error('Export or recovery key already exists')
      // The administrator lock guards both private parents. Publish the
      // independent key first so a visible directory can always be recovered.
      checkContents(repository, lstatSync(repository).dev, true)
      syncPath(passwordFile)
      renameSync(passwordFile, recoveryPasswordFile)
      syncPath(keys)
      renameSync(repository, output)
      syncPath(exports)
      // Reopen both final paths before any caller can commit a replacement.
      verifiedExport(options, exportId)
      return {
        exportId,
        sourceSnapshotId: snapshotId,
        directory: output,
        recoveryPasswordFile,
        version,
        database,
      }
    } finally {
      rmSync(secrets, { recursive: true, force: true })
    }
  } finally {
    rmSync(repository, { recursive: true, force: true })
  }
}

/** Remove an export that its own operation created and no longer needs. */
export function discardExport(options: BackupOptions, exportId: string) {
  const { exports, keys } = locations(options, exportId)
  rmSync(join(exports, exportId), { recursive: true, force: true })
  rmSync(join(keys, exportId), { force: true })
}

export function verifiedExport(options: BackupOptions, exportId: string) {
  const { exports, keys } = locations(options, exportId)
  const repository = join(exports, exportId)
  const passwordFile = join(keys, exportId)
  privatePath(repository, true)
  privatePath(passwordFile, false)
  checkContents(repository, lstatSync(repository).dev)
  const portable = { ...options, repository, passwordFile }
  verifyBackups(portable)
  const snapshots = verifiedInventory(portable)
  if (snapshots.length !== 1 || snapshots[0]?.snapshot.id !== exportId)
    throw new Error('Expected one matching verified export for this site')
  return portable
}

/** Validate an offline export, then stage into a new private directory on this machine. */
export function importSnapshot(options: BackupOptions, exportId: string) {
  return stageRestore(
    verifiedExport(options, exportId),
    exportId,
    directory(options, '/var/lib/instatic/restores')
  )
}
