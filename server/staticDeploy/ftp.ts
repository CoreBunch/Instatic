import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { createServer, isIPv4, type Socket } from 'node:net'
import { pipeline } from 'node:stream/promises'
import { connect as secure, TLSSocket } from 'node:tls'
import { Client, FTPError } from 'basic-ftp'
import type { StaticDeploySettings } from '@core/staticDeploy'
import { type Remote, TransferError, withinTimeout } from './transferRemote'

/** In active mode the server opens the data connection after STOR. Accept
 * exactly one peer, and only from the verified control socket address. */
async function activeUpload(client: Client, local: string, path: string) {
  const { ftp } = client
  const control = ftp.socket
  const host = control.localAddress
  if (!host) throw new TransferError('Cannot determine the local FTP address.')
  const incoming = Promise.withResolvers<Socket>()
  let accepting = false
  let dataSocket: Socket | undefined
  const listener = createServer(socket => {
    if (!accepting || dataSocket || socket.remoteAddress !== control.remoteAddress) {
      socket.destroy()
      return
    }
    dataSocket = socket
    incoming.resolve(socket)
  })
  try {
    listener.listen(0, host)
    await once(listener, 'listening')
    const address = listener.address()
    if (!address || typeof address === 'string') throw new TransferError('Cannot listen for active FTP.')
    const { port } = address
    await client.send(isIPv4(host)
      ? `PORT ${host.replaceAll('.', ',')},${port >> 8},${port & 255}`
      : `EPRT |2|${host}|${port}|`)
    accepting = true
    listener.on('error', incoming.reject)
    const data = withinTimeout(ftp.timeout, () => incoming.promise).then(async socket => {
      const stream = control instanceof TLSSocket
        ? secure({ ...ftp.tlsOptions, socket, session: ftp.tlsSessionStore ?? control.getSession() })
        : socket
      dataSocket = stream
      stream.setTimeout(ftp.timeout, () => stream.destroy(new Error('FTP data timeout')))
      await pipeline(createReadStream(local), stream)
    })
    const response = ftp.handle('STOR ' + path, (reply, task) => {
      if (reply instanceof Error) task.reject(reply)
      else if (reply.code === 226 || reply.code === 250) task.resolve(reply)
      else if (reply.code !== 125 && reply.code !== 150) task.reject(new FTPError(reply))
    })
    await Promise.all([data, response])
  } finally {
    if (accepting && !dataSocket) incoming.reject(new Error('FTP transfer cancelled'))
    accepting = false
    dataSocket?.destroy()
    listener.close()
  }
}

export async function openFtp(settings: StaticDeploySettings, ip: string, timeout: number): Promise<Remote> {
  const { host, port, username, password, protocol, passive, remote_root } = settings
  const client = new Client(timeout, { allowSeparateTransferHost: false })
  let message = 'Cannot connect to the FTP server.'
  try {
    await client.connect(ip, port || 21)
    if (protocol === 'ftps') {
      message = 'FTPS negotiation failed. Check the certificate, hostname and explicit TLS support.'
      await client.useTLS({ host, servername: host, rejectUnauthorized: true })
      if (!client.ftp.hasTLS) throw new TransferError(message)
    }
    message = 'FTP login failed. Check the username and password.'
    await client.login(username, password)
    if (protocol === 'ftps') {
      message = 'The FTP server refused a protected data connection.'
      await client.send('PBSZ 0')
      await client.send('PROT P')
    }
  } catch (error) {
    client.close()
    throw new TransferError(message, { cause: error })
  }

  return {
    async directory(path, create) {
      await client.cd(remote_root)
      if (path === remote_root) return
      let parent = remote_root
      for (const part of path.slice(remote_root.length + 1).split('/')) {
        parent += '/' + part
        try {
          await client.cd(parent)
        } catch (error) {
          if (!create || !(error instanceof FTPError) || error.code !== 550) throw error
          await client.send('MKD ' + parent)
          await client.cd(parent)
        }
      }
    },
    async put(local, path) {
      await client.send('TYPE I')
      if (passive) await client.uploadFrom(local, path)
      else await activeUpload(client, local, path)
    },
    async rename(from, to) { await client.rename(from, to) },
    async remove(path) { await client.remove(path) },
    close: () => client.close(),
  }
}
