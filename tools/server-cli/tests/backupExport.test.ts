import { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { workParent } from '../src/postgresBackup'
import { testSite } from './testSite'
import { captureBackup, initRepository, listBackups, restic } from '../src/backup'
import { exportSnapshot, importSnapshot } from '../src/backupExport'
import { paths, siteEnvironment } from '../src/service'

const binary = process.env.RESTIC_BIN ?? '/usr/bin/restic'
const id = 'alpha'
const site = paths(id)
const roots: string[] = []
function machine() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'instatic-export-'))
  roots.push(root)
  const exports = join(root, 'var/backups/instatic-exports', id)
  const keys = join(root, 'etc/instatic/export-keys', id)
  const restores = join(root, 'var/lib/instatic/restores', id)
  for (const path of [exports, keys, restores, join(root, workParent)]) mkdirSync(path, { mode: 0o700, recursive: true })
  const options = {
    root,
    id,
    restic: binary,
    repository: join(root, 'local'),
    passwordFile: join(root, 'local-key'),
    live: testSite(root, binary),
  }
  return { root, exports, keys, restores, options }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

test('only full IDs and private, link-free paths reach restic', () => {
  const { root, options, exports, keys, restores } = machine()
  for (const invalid of ['latest', '../other', 'a'.repeat(63), 'F'.repeat(64)]) {
    expect(() => exportSnapshot(options, invalid)).toThrow('full snapshot')
    expect(() => importSnapshot(options, invalid)).toThrow('full snapshot')
  }
  const exportId = 'c'.repeat(64)
  const key = join(keys, exportId)
  const dir = join(exports, exportId)
  mkdirSync(dir, { mode: 0o700 })
  writeFileSync(key, 'synthetic', { mode: 0o600 })
  chmodSync(key, 0o644)
  expect(() => importSnapshot(options, exportId)).toThrow('private')
  chmodSync(key, 0o600)
  symlinkSync(root, join(dir, 'data'))
  expect(() => importSnapshot(options, exportId)).toThrow(/Unsafe export|Unexpected link/)
  expect(readdirSync(restores)).toEqual([])
})

test.skipIf(!existsSync(binary))(
  'export moves one independently encrypted snapshot and imports only into fresh private staging',
  () => {
    const source = machine()
    const dest = machine()
    const data = join(source.root, site.dataDir)
    const config = join(source.root, site.configDir)
    const release = join(source.root, site.release)
    for (const path of [config, dirname(release), join(data, 'uploads')])
      mkdirSync(path, { recursive: true, mode: 0o700 })
    symlinkSync('/opt/instatic/releases/1.0.0', release)
    const env = siteEnvironment({
      id,
      secretKey: randomBytes(32).toString('base64'),
      managerToken: crypto.randomUUID(),
    })
    writeFileSync(join(config, 'site.env'), env, { mode: 0o600 })
    const db = new Database(join(data, 'site.db'))
    db.exec(
      'CREATE TABLE media_assets(storage_adapter_id TEXT, externally_hosted INTEGER, variants_json TEXT)'
    )
    db.close()
    const image = join(data, 'uploads', 'image.png')
    writeFileSync(image, 'first')
    initRepository(source.options)
    const first = captureBackup(source.options).finish()
    writeFileSync(image, 'second')
    captureBackup(source.options).finish()
    expect(listBackups(source.options)).toHaveLength(2)
    expect(() => exportSnapshot(source.options, 'f'.repeat(64))).toThrow('verified snapshot')
    expect(readdirSync(source.exports)).toEqual([])
    expect(readdirSync(source.keys)).toEqual([])
    const result = exportSnapshot(source.options, first.id)
    expect(result.sourceSnapshotId).toBe(first.id)
    expect(result.database).toBe('sqlite')
    expect(result.version).toBe(first.version)
    expect(result.directory).toBe(join(source.exports, result.exportId))
    expect(lstatSync(result.directory).mode & 0o777).toBe(0o700)
    expect(lstatSync(result.recoveryPasswordFile).mode & 0o777).toBe(0o600)
    const originalPassword = readFileSync(source.options.passwordFile, 'utf8')
    const password = readFileSync(result.recoveryPasswordFile, 'utf8')
    expect(password).not.toBe(originalPassword)
    expect(JSON.stringify(result)).not.toContain(password.trim())
    expect(JSON.stringify(result)).not.toContain(originalPassword.trim())
    expect(readdirSync(source.exports)).toEqual([result.exportId])
    expect(readdirSync(source.keys)).toEqual([result.exportId])
    const portable = {
      ...source.options,
      repository: result.directory,
      passwordFile: result.recoveryPasswordFile,
    }
    expect(listBackups(portable)).toHaveLength(1)
    expect(JSON.parse(restic(portable, 'snapshots', '--json'))).toHaveLength(1)
    expect(readFileSync(image, 'utf8')).toBe('second')
    const transferred = join(dest.exports, result.exportId)
    const key = join(dest.keys, result.exportId)
    cpSync(result.directory, transferred, { recursive: true, force: false, errorOnExist: true })
    // No source repository, key, site or service exists on the replacement machine.
    expect(existsSync(dest.options.repository)).toBe(false)
    expect(existsSync(join(dest.root, site.configDir))).toBe(false)
    writeFileSync(key, originalPassword, { mode: 0o600 })
    expect(() => importSnapshot(dest.options, result.exportId)).toThrow('restic check failed')
    expect(readdirSync(dest.restores)).toEqual([])
    writeFileSync(key, password)
    const wrong = 'a'.repeat(64)
    renameSync(transferred, join(dest.exports, wrong))
    renameSync(key, join(dest.keys, wrong))
    expect(() => importSnapshot(dest.options, wrong)).toThrow('matching verified export')
    renameSync(join(dest.exports, wrong), transferred)
    renameSync(join(dest.keys, wrong), key)
    const staged = importSnapshot(dest.options, result.exportId)
    expect(dirname(staged.directory)).toBe(dest.restores)
    expect(staged.id).toBe(result.exportId)
    expect(readFileSync(join(staged.directory, site.dataDir, 'uploads/image.png'), 'utf8')).toBe('first')
    expect(readFileSync(join(staged.directory, site.configDir, 'site.env'), 'utf8')).toBe(env)
    expect(existsSync(join(dest.root, site.dataDir))).toBe(false)
    const packs = join(transferred, 'data')
    const pack = readdirSync(packs, { recursive: true, encoding: 'utf8' }).find((name) =>
      /[0-9a-f]{64}$/.test(name)
    )!
    chmodSync(join(packs, pack), 0o600)
    writeFileSync(join(packs, pack), 'corrupt pack')
    expect(() => importSnapshot(dest.options, result.exportId)).toThrow('restic check failed')
    expect(readdirSync(dest.restores)).toHaveLength(1)
    expect(readFileSync(join(staged.directory, site.dataDir, 'uploads/image.png'), 'utf8')).toBe('first')
  },
  // Older restic retries a damaged pack for up to two minutes before it gives up.
  300_000
)
