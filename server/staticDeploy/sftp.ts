import { createHmac } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { promisify } from 'node:util'
import { Client, type SFTPWrapper, type ServerHostKeyAlgorithm } from 'ssh2'
import type { StaticDeploySettings } from '@core/staticDeploy'
import { type Remote, TransferError, withinTimeout } from './transferRemote'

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
  const { host, port, known_hosts } = settings
  const name = (port && port !== 22 ? `[${host}]:${port}` : host).toLowerCase()
  const keys = new Map<string, string>()
  for (const line of known_hosts.split('\n')) {
    const [names, type, encoded] = line.trim().split(/\s+/)
    if (encoded && names.split(',').some(alias => matchesHost(alias, name))) keys.set(encoded, type)
  }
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
  const request = <T>(operation: (progress: () => void) => Promise<T>) =>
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
        ...(settings.ssh_key
          ? { privateKey: settings.ssh_key, passphrase: settings.password || undefined }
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
          if (!create || !parent.startsWith(settings.remote_root + '/') || !missing(error)) throw error
          await request(() => mkdir(parent))
          return request(() => lstat(parent))
        })
        if (!info.isDirectory()) throw new TransferError('SFTP directories cannot be symlinks.')
      }
      if (!create && path === settings.remote_root) {
        const handle = await request(() => promisify(sftp.opendir.bind(sftp))(path))
        await request(() => promisify(sftp.close.bind(sftp))(handle))
      }
    },
    async put(local, path) {
      await request(step => new Promise<void>((resolve, reject) => {
        sftp.fastPut(local, path, { step }, error => error ? reject(error) : resolve())
      }))
      if ((await request(() => lstat(path))).size !== (await stat(local)).size) {
        throw new TransferError('SFTP upload size mismatch.')
      }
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
