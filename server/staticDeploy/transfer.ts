import { lookup } from 'node:dns/promises'
import { lstat, readFile } from 'node:fs/promises'
import { isIPv4 } from 'node:net'
import { join, posix } from 'node:path'
import type { StaticDeploySettings } from '@core/staticDeploy'
import { safeParseJson } from '@core/utils/jsonValidate'
import { Type } from '@core/utils/typeboxHelpers'
import { passesThroughSymlink } from '../manager/fsUtil'
import { isBlockedAddress } from '../plugins/host/network'
import { MAX_FILE } from './exportSource'
import { openFtp } from './ftp'
import { safeRelativePath } from './paths'
import { DeployRequestError, validateTarget, writePrivateJson } from './settings'
import { openSftp } from './sftp'
import { type Remote, TemporaryFileError, TransferError, withinTimeout } from './transferRemote'

async function connect(settings: StaticDeploySettings, timeout: number): Promise<Remote> {
  validateTarget(settings)
  const { host, protocol, remoteRoot } = settings

  // Resolve once. Both transports connect to this literal IP, retaining the
  // configured host for TLS and SSH identity verification.
  const addresses = await withinTimeout(timeout, () => lookup(host, { all: true }))
  if (!addresses.length) throw new TransferError('The destination host could not be resolved.')
  // Only the server operator can authorize an exact private destination.
  const allowed = process.env.STATIC_DEPLOY_PRIVATE_HOSTS
    ?.split(',').some(name => name.trim().toLowerCase() === host.toLowerCase())
  if (!allowed && addresses.some(({ address }) => isBlockedAddress(address))) {
    throw new TransferError('Use a public IP address or add the hostname to STATIC_DEPLOY_PRIVATE_HOSTS on the server.')
  }
  const ip = (addresses.find(({ address }) => isIPv4(address)) ?? addresses[0]).address
  const remote = protocol === 'sftp'
    ? await openSftp(settings, ip, timeout)
    : await openFtp(settings, ip, timeout)
  try {
    await withinTimeout(timeout, () => remote.directory(remoteRoot, false))
    return remote
  } catch (error) {
    remote.close()
    if (error instanceof TransferError || error instanceof DeployRequestError) throw error
    throw new TransferError('The remote directory must exist and be accessible.', { cause: error })
  }
}

/** Authentication and directory access only. No deployment state or remote writes. */
export async function testConnection(settings: StaticDeploySettings): Promise<void> {
  try {
    const remote = await connect(settings, 8_000)
    remote.close()
  } catch (error) {
    if (error instanceof TransferError || error instanceof DeployRequestError) throw error
    throw new TransferError('Connection failed. Check the hostname, protocol and port.', { cause: error })
  }
}

const Digest = Type.String({ pattern: '^[a-f0-9]{64}$' })
const Manifest = Type.Object({
  target: Digest,
  files: Type.Record(Type.String(), Digest),
}, { additionalProperties: false })

async function readManifest(file: string, target: string): Promise<Map<string, string>> {
  try {
    if (!(await lstat(file)).isFile()) throw new TransferError('Invalid deployment manifest file.')
    const parsed = safeParseJson(await readFile(file, 'utf8'), Manifest)
    if (!parsed.ok || parsed.value.target !== target) {
      throw new TransferError('Invalid deployment manifest. Check the saved target and file history.')
    }
    return new Map(Object.entries(parsed.value.files))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return new Map()
    throw error
  }
}

function priority(name: string) {
  return name === 'index.html' ? 2 : name.endsWith('.html') ? 1 : 0
}

// A large deployment can run long after the preview swap. Never reopen a
// filename in a transport after verifying its contents. Send those same bytes.
async function verifiedFile(site: string, name: string, digest: string) {
  const local = join(site, name)
  if (await passesThroughSymlink(site, name) || !(await lstat(local)).isFile()) {
    throw new TransferError('Unexpected symlink or special file in the export.')
  }
  const bytes = Buffer.from(await Bun.file(local).slice(0, MAX_FILE + 1).arrayBuffer())
  if (bytes.length > MAX_FILE || Bun.SHA256.hash(bytes, 'hex') !== digest) {
    throw new TransferError('The exported file changed before upload. Export and deploy again.')
  }
  return bytes
}

async function upload(remote: Remote, data: Buffer, path: string) {
  await remote.directory(posix.dirname(path), true)
  const temporary = `${path}.deploy-${crypto.randomUUID()}.tmp`
  try {
    await remote.put(data, temporary)
    // Refusal to replace an existing file must leave the old copy intact.
    await remote.rename(temporary, path)
  } catch (error) {
    if (error instanceof TemporaryFileError) throw error
    try {
      await remote.remove(temporary)
    } catch (_error) {
      // The upload may never have created the temporary file.
    }
    throw error
  }
}

export async function sync(
  settings: StaticDeploySettings,
  stateDir: string,
  siteDir: string,
  files: Record<string, string>,
  force: boolean,
  open = connect,
) {
  const { protocol, host, port, username, remoteRoot, deleteManaged } = settings
  // A changed trust anchor may identify a new server. Never inherit a list
  // of paths to delete from another destination.
  const target = Bun.SHA256.hash(JSON.stringify([
    protocol, host.toLowerCase(), port || (protocol === 'sftp' ? 22 : 21), username, remoteRoot,
    protocol === 'sftp' ? settings.knownHosts : '',
  ]), 'hex')
  const file = `managed-${target}.json`
  let remote: Remote | undefined
  try {
    const old = await readManifest(join(stateDir, file), target)
    const names = Object.keys(files)
    for (const name of [...old.keys(), ...names]) {
      if (name !== '.htaccess') safeRelativePath(name)
    }
    const stale = [...old.keys()].filter(name => !Object.hasOwn(files, name))
    if (!deleteManaged && stale.some(name => name.endsWith('.html'))) {
      throw new TransferError('Previously deployed pages were removed. Review them before enabling managed deletion.')
    }

    const changes = names.filter(name => force || old.get(name) !== files[name])
    const deletions = deleteManaged ? stale : []
    const result = {
      uploaded: changes.length,
      deleted: deletions.length,
      unchanged: names.length - changes.length,
      retained: stale.length - deletions.length,
    }
    if (!changes.length && !deletions.length) return result

    // Checkpoint each successful operation for safe retries after a partial upload.
    async function checkpoint() {
      await writePrivateJson(stateDir, file, { target, files: Object.fromEntries(old) })
    }
    if (!(await lstat(siteDir)).isDirectory()) throw new TransferError('Invalid export directory.')
    remote = await open(settings, 30_000)
    for (const name of changes.sort((a, b) => priority(a) - priority(b))) {
      const data = await verifiedFile(siteDir, name, files[name])
      await upload(remote, data, remoteRoot + '/' + name)
      old.set(name, files[name])
      await checkpoint()
    }
    for (const name of deletions.sort((a, b) => priority(b) - priority(a))) {
      const path = remoteRoot + '/' + name
      await remote.directory(posix.dirname(path), false)
      await remote.remove(path)
      old.delete(name)
      await checkpoint()
    }
    return result
  } catch (error) {
    if (error instanceof TransferError || error instanceof DeployRequestError) throw error
    throw new TransferError('Transfer failed. Check the connection, remote permissions and deployment state.', { cause: error })
  } finally {
    remote?.close()
  }
}
