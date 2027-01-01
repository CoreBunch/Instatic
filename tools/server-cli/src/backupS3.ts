import { randomBytes } from 'node:crypto'
import { lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import {
  type BackupOptions,
  type Repository,
  privatePath,
  restic,
  stageVerified,
  verifiedInventory,
  verifyBackups,
} from './backup'
import { domainName } from './domains'
import { createOnce } from './host'
import { paths } from './service'

const Config = Type.Object(
  {
    endpoint: Type.String({ maxLength: 300 }),
    bucket: Type.String({ pattern: '^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$' }),
    region: Type.String({ pattern: '^[a-z0-9-]{1,64}$' }),
    accessKeyId: Type.String({ pattern: '^[a-zA-Z0-9_-]{8,128}$' }),
    secretAccessKey: Type.String({ pattern: '^[a-zA-Z0-9_+=/.-]{16,256}$' }),
  },
  { additionalProperties: false }
)

export function s3Config(text: string) {
  try {
    const raw: unknown = JSON.parse(text)
    if (!Value.Check(Config, raw)) throw new Error()
    const url = new URL(raw.endpoint)
    if (
      url.protocol !== 'https:' ||
      url.origin !== raw.endpoint ||
      domainName(url.hostname) !== url.hostname ||
      raw.bucket.includes('..') ||
      /^[0-9.]+$/.test(raw.bucket)
    )
      throw new Error()
    return raw
  } catch {
    // Invalid JSON diagnostics may themselves contain the access secret.
    throw new Error('Invalid S3 settings. Check the HTTPS endpoint, bucket, region and credentials.')
  }
}

const exists = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })
export const s3Dir = '/etc/instatic/backup-s3'
export type S3Operation = 's3-enable' | 's3-copy' | 's3-list' | 's3-stage' | 'scheduled'

// Each operation has one fixed site prefix. Neither configuration nor the
// remote repository can select another restic backend or any local target.
export function s3Backup(options: BackupOptions, action: S3Operation, snapshotId?: string, staging?: string) {
  const { root = '/', id } = options
  paths(id)
  const config = join(root, s3Dir, id + '.json')
  const key = options.passwordFile + '.s3'
  const pin = join(dirname(key), '.' + id + '.s3-target')
  const runtime = join(root, 'run/instatic.admin')
  for (const dir of [dirname(config), dirname(key), runtime]) privatePath(dir, true)
  privatePath(config, false)
  const settings = s3Config(readFileSync(config, 'utf8'))
  const repository = 's3:' + settings.endpoint + '/' + settings.bucket + '/instatic/' + id
  const destination = [repository, settings.region].join('\n')
  if (exists(pin)) {
    privatePath(pin, false)
    if (readFileSync(pin, 'utf8') !== destination)
      throw new Error('S3 destination differs from the original setup')
  }
  const writing = action !== 's3-list' && action !== 's3-stage'
  if (writing && action !== 'scheduled') verifyBackups(options)
  const source = writing ? verifiedInventory(options) : []
  if (writing && !source.length) throw new Error('Create a verified local backup first')
  if (writing) {
    const pending = key + '.pending'
    if (!exists(pin)) {
      if (action !== 's3-enable' || exists(key))
        throw new Error('Expected a new S3 destination and recovery key')
      if (!exists(pending)) createOnce(pending, randomBytes(32).toString('base64url') + '\n')
      createOnce(pin, destination)
    }
    if (exists(pending) && !exists(key)) {
      privatePath(pending, false)
      renameSync(pending, key)
    }
  }
  privatePath(key, false)
  if (writing && readFileSync(key, 'utf8').trim() === readFileSync(options.passwordFile, 'utf8').trim())
    throw new Error('S3 backups require an independent password')

  const auth = mkdtempSync(join(runtime, 's3-'))
  try {
    const credentialsFile = join(auth, 'credentials')
    writeFileSync(
      credentialsFile,
      '[default]\naws_access_key_id=' +
        settings.accessKeyId +
        '\naws_secret_access_key=' +
        settings.secretAccessKey +
        '\n',
      { mode: 0o600, flag: 'wx' }
    )
    const remote: Repository = {
      ...options,
      repository,
      passwordFile: key,
      s3: { credentialsFile, region: settings.region },
    }
    if (!writing) {
      try {
        restic(remote, 'unlock')
      } catch {
        // Credentials that can only read may not remove a lock. Reading still
        // works unless one is in the way, and the next command reports that.
      }
    }
    if (action === 's3-list') return verifiedInventory(remote).map(({ snapshot }) => snapshot)
    if (action === 's3-stage') {
      if (!snapshotId || !staging) throw new Error('Expected a restore point and staging area')
      return stageVerified(remote, snapshotId, staging)
    }

    const from = ['--from-repo', options.repository, '--from-password-file', options.passwordFile]
    if (action === 's3-enable') {
      try {
        restic(remote, 'init', '--copy-chunker-params', ...from)
      } catch {
        // On retry require a readable repository using the original password.
        verifiedInventory(remote)
      }
    }
    // A copy cut off by a power loss leaves its lock in the bucket. This removes
    // only locks whose process is gone.
    restic(remote, 'unlock')
    restic(remote, 'copy', ...from, ...source.map(({ snapshot }) => snapshot.id))
    // Explicit copies read every pack. Daily runs check repository structure,
    // compare all copied trees and sample packs without downloading all history.
    restic(remote, 'check', action === 'scheduled' ? '--read-data-subset=64M' : '--read-data')
    const copied = verifiedInventory(remote)
    for (const { tree, snapshot } of source) {
      if (
        !copied.some(
          (item) =>
            item.tree === tree &&
            item.snapshot.time === snapshot.time &&
            item.snapshot.version === snapshot.version &&
            item.snapshot.database === snapshot.database
        )
      )
        throw new Error('Incomplete S3 copy. Local retention skipped.')
    }
    return { verified: source.length, recoveryPasswordFile: key }
  } finally {
    rmSync(auth, { recursive: true, force: true })
  }
}
