import { createHmac } from 'node:crypto'
import { promisify } from 'node:util'
import { Client, type SFTPWrapper, type ServerHostKeyAlgorithm } from 'ssh2'
import type { StaticDeploySettings } from '@core/staticDeploy'
import { type Remote, TemporaryFileError, TransferError, withinTimeout } from './transferRemote'

function matchesHost(entry: string, host: string) {
  if (!entry.startsWith('|1|')) return entry.toLowerCase() === host
  // OpenSSH HashKnownHosts format.
  const [, , salt, hash] = entry.split('|')
  return !!salt && createHmac('sha1', Buffer.from(salt, 'base64')).update(host).digest('base64') === hash
}

// A server can offer several key types. Negotiate one of the pinned types
// and check the complete public key before sending any credentials.
const algorithms: ServerHostKeyAlgorithm[] = [
  'ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521',
  'rsa-sha2-512', 'rsa-sha2-256',
]

function trustedKeys(settings: StaticDeploySettings) {
  const { host, port, knownHosts } = settings
  const name = (port && port !== 22 ? `[${host}]:${port}` : host).toLowerCase()
  const keys = new Map<string, string>()
  const revoked = new Set<string>()
  for (const line of knownHosts.split('\n')) {
    const [names, type, encoded, markedKey] = line.trim().split(/\s+/)
    if (names === '@revoked' && markedKey) revoked.add(markedKey)
    if (!encoded || names.startsWith('#') || names.startsWith('@') || names.includes('!')) continue
    if (names.split(',').some(alias => matchesHost(alias, name))) keys.set(encoded, type)
  }
  // An explicit revocation takes precedence over any ordinary matching lines.
  for (const key of revoked) keys.delete(key)
  const types = new Set(keys.values())
  const serverHostKey = algorithms.filter(type => types.has(type.startsWith('rsa-') ? 'ssh-rsa' : type))
  if (!serverHostKey.length) throw new TransferError('Provide a verified SSH host key for this host and port.')
  return { keys, serverHostKey }
}

function missing(error: unknown) {
  // SSH_FX_NO_SUCH_FILE, distinct from permission denied.
  return error instanceof Error && 'code' in error && error.code === 2
}

export async function openSftp(settings: StaticDeploySettings, ip: string, timeout: number): Promise<Remote> {
  const { keys, serverHostKey } = trustedKeys(settings)
  const client = new Client()
  const request = <T>(operation: () => Promise<T>) =>
    withinTimeout(timeout, operation, () => client.destroy())
  let keyRejected = false
  let sftp: SFTPWrapper
  try {
    sftp = await request(() => new Promise<SFTPWrapper>((resolve, reject) => {
      client.on('error', reject)
      client.on('close', () => reject(new Error('SSH connection closed')))
      client.once('ready', () => client.sftp((error, channel) => {
        if (error) return reject(error)
        channel.on('error', () => client.destroy())
        resolve(channel)
      }))
      client.connect({
        host: ip,
        port: settings.port || 22,
        username: settings.username,
        readyTimeout: timeout,
        algorithms: { serverHostKey },
        hostVerifier(key: Buffer) {
          keyRejected = key.length < 4 ||
            keys.get(key.toString('base64')) !== key.toString('ascii', 4, 4 + key.readUInt32BE(0))
          return !keyRejected
        },
        ...(settings.sshKey
          ? { privateKey: settings.sshKey, passphrase: settings.password || undefined }
          : { password: settings.password }),
      })
    }))
  } catch (error) {
    client.destroy()
    if (error instanceof TransferError) throw error
    throw new TransferError(keyRejected
      ? 'The SSH host key does not match the verified known_hosts entry for this host and port.'
      : 'SFTP connection failed. Check the destination, login and private key.', { cause: error })
  }

  const lstat = promisify(sftp.lstat.bind(sftp))
  const open = promisify(sftp.open.bind(sftp))
  const write = promisify(sftp.write.bind(sftp))
  const close = promisify(sftp.close.bind(sftp))
  const mkdir = promisify(sftp.mkdir.bind(sftp))
  const remove = promisify(sftp.unlink.bind(sftp))
  const rename = promisify(sftp.rename.bind(sftp))
  const replace = promisify(sftp.ext_openssh_rename.bind(sftp))
  return {
    async directory(path, create) {
      let parent = ''
      for (const part of path.slice(1).split('/')) {
        parent += '/' + part
        const info = await request(() => lstat(parent)).catch(async error => {
          // A disappearing document root must never be recreated.
          if (!create || !parent.startsWith(settings.remoteRoot + '/') || !missing(error)) throw error
          await request(() => mkdir(parent))
          return request(() => lstat(parent))
        })
        if (!info.isDirectory()) throw new TransferError('SFTP directories cannot be symlinks.')
      }
      if (!create && path === settings.remoteRoot) {
        const handle = await request(() => promisify(sftp.opendir.bind(sftp))(path))
        await request(() => close(handle))
      }
    },
    async put(data, path) {
      const handle = await request(() => open(path, 'wx')).catch(error => {
        throw new TemporaryFileError('SFTP could not create a temporary file.', { cause: error })
      })
      try {
        // Bound each batch independently, so large uploads can keep making
        // progress without a single stalled write holding the job forever.
        const chunk = 32 * 1024
        for (let offset = 0; offset < data.length;) {
          const batch: Promise<void>[] = []
          while (batch.length < 16 && offset < data.length) {
            batch.push(write(handle, data, offset, Math.min(chunk, data.length - offset), offset))
            offset += chunk
          }
          await request(() => Promise.all(batch))
        }
      } finally {
        await request(() => close(handle))
      }
      const info = await request(() => lstat(path))
      if (!info.isFile() || info.size !== data.length) throw new TransferError('SFTP upload size mismatch.')
    },
    async rename(from, to) {
      try {
        await request(() => replace(from, to))
      } catch (error) {
        if (error instanceof TransferError) throw error
        // Standard SFTP rename can still install new files on non-OpenSSH servers.
        await request(() => rename(from, to))
      }
    },
    async remove(path) {
      try {
        await request(() => remove(path))
      } catch (error) {
        if (!missing(error)) throw error
      }
    },
    close: () => client.end(),
  }
}
