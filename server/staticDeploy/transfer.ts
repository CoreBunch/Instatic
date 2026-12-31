import { lookup } from 'node:dns/promises'
import { isIPv4 } from 'node:net'
import { readFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import type { StaticDeploySettings } from '@core/staticDeploy'
import { safeParseJson } from '@core/utils/jsonValidate'
import { Type } from '@core/utils/typeboxHelpers'
import { isBlockedAddress } from '../plugins/host/network'
import { openFtp } from './ftp'
import { safeRelativePath } from './paths'
import { writePrivateJson } from './settings'
import { openSftp } from './sftp'
import { type Remote, TransferError, withinTimeout } from './transferRemote'

async function connect(settings: StaticDeploySettings, timeout: number): Promise<Remote> {
  const { host, protocol, allow_insecure_ftp, username, password, remote_root } = settings
  if (protocol === 'ftp' && !allow_insecure_ftp) {
    throw new TransferError('Unencrypted FTP requires explicit consent.')
  }
  if (!remote_root.startsWith('/') || /[\r\n\0]/.test(username + password)) {
    throw new TransferError('Invalid transfer credentials or directory.')
  }
  safeRelativePath(remote_root.slice(1))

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
    await withinTimeout(timeout, () => remote.directory(remote_root, false))
    return remote
  } catch (error) {
    remote.close()
    if (error instanceof TransferError) throw error
    throw new TransferError('The remote directory must exist and be accessible.', { cause: error })
  }
}

/** Authentication and directory access only. No deployment state or remote writes. */
export async function testConnection(settings: StaticDeploySettings): Promise<void> {
  try {
    const remote = await connect(settings, 8_000)
    remote.close()
  } catch (error) {
    if (error instanceof TransferError) throw error
    throw new TransferError('Connection failed. Check the hostname, protocol and port.', { cause: error })
  }
}

const Manifest = Type.Object({
  target: Type.String(),
  files: Type.Record(Type.String(), Type.String({ pattern: '^[a-f0-9]{64}$' })),
})

async function readManifest(file: string, target: string): Promise<Map<string, string>> {
  try {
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

async function upload(remote: Remote, local: string, path: string) {
  await remote.directory(posix.dirname(path), true)
  const temporary = `${path}.deploy-${crypto.randomUUID()}.tmp`
  try {
    await remote.put(local, temporary)
    // Refusal to replace an existing file must leave the old copy intact.
    await remote.rename(temporary, path)
  } catch (error) {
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
  const { protocol, host, port, username, remote_root, delete_managed } = settings
  // A changed trust anchor may identify a new server. Never inherit a list
  // of paths to delete from another destination.
  const target = Bun.SHA256.hash(JSON.stringify([
    protocol, host.toLowerCase(), port || (protocol === 'sftp' ? 22 : 21), username, remote_root,
    protocol === 'sftp' ? settings.known_hosts : '',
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
    if (!delete_managed && stale.some(name => name.endsWith('.html'))) {
      throw new TransferError('Previously deployed pages were removed. Review them before enabling managed deletion.')
    }

    const changes = names.filter(name => force || old.get(name) !== files[name])
    const deletions = delete_managed ? stale : []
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
    remote = await open(settings, 30_000)
    for (const name of changes.sort((a, b) => priority(a) - priority(b))) {
      await upload(remote, join(siteDir, name), remote_root + '/' + name)
      old.set(name, files[name])
      await checkpoint()
    }
    for (const name of deletions.sort((a, b) => priority(b) - priority(a))) {
      const path = remote_root + '/' + name
      await remote.directory(posix.dirname(path), false)
      await remote.remove(path)
      old.delete(name)
      await checkpoint()
    }
    return result
  } catch (error) {
    if (error instanceof TransferError) throw error
    throw new TransferError('Transfer failed. Check the connection, remote permissions and deployment state.', { cause: error })
  } finally {
    remote?.close()
  }
}
