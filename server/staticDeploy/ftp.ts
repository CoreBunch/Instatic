import { once } from 'node:events'
import { createServer, isIPv4, type Socket } from 'node:net'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { connect as secure, TLSSocket } from 'node:tls'
import { Client, FTPError, type FTPResponse } from 'basic-ftp'
import type { StaticDeploySettings } from '@core/staticDeploy'
import { type Remote, TransferError, withinTimeout } from './transferRemote'

// basic-ftp also resolves preliminary and intermediate replies. Only a
// completed operation may count towards the deployment manifest.
function completed(reply: FTPResponse) {
  if (reply.code < 200 || reply.code >= 300) throw new FTPError(reply)
}

/** In active mode the server opens the data connection after STOR. Accept
 * exactly one peer, and only from the verified control socket address. */
async function activeUpload(client: Client, content: Buffer, path: string) {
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
    completed(await client.send(isIPv4(host)
      ? `PORT ${host.replaceAll('.', ',')},${port >> 8},${port & 255}`
      : `EPRT |2|${host}|${port}|`))
    accepting = true
    listener.on('error', incoming.reject)
    const data = withinTimeout(ftp.timeout, () => incoming.promise).then(async socket => {
      const stream = control instanceof TLSSocket
        ? secure({ ...ftp.tlsOptions, socket, session: ftp.tlsSessionStore ?? control.getSession() })
        : socket
      dataSocket = stream
      stream.setTimeout(ftp.timeout, () => stream.destroy(new Error('FTP data timeout')))
      await pipeline(Readable.from([content]), stream)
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
  const { host, port, username, password, protocol, passive, remoteRoot } = settings
  const client = new Client(timeout, { allowSeparateTransferHost: false })
  let message = 'Cannot connect to the FTP server.'
  try {
    await client.connect(ip, port || 21)
    if (protocol === 'ftps') {
      message = 'FTPS negotiation failed. Check the certificate, hostname and explicit TLS support.'
      await client.useTLS({ host, servername: host, rejectUnauthorized: true })
      if (!(client.ftp.socket instanceof TLSSocket) || !client.ftp.socket.authorized) throw new TransferError(message)
    }
    message = 'FTP login failed. Check the username and password.'
    await client.login(username, password)
    if (protocol === 'ftps') {
      message = 'The FTP server refused a protected data connection.'
      completed(await client.send('PBSZ 0'))
      completed(await client.send('PROT P'))
    }
  } catch (error) {
    client.close()
    throw new TransferError(message, { cause: error })
  }

  return {
    async directory(path, create) {
      completed(await client.cd(remoteRoot))
      if (path === remoteRoot) return
      let parent = remoteRoot
      for (const part of path.slice(remoteRoot.length + 1).split('/')) {
        parent += '/' + part
        try {
          completed(await client.cd(parent))
        } catch (error) {
          if (!create || !(error instanceof FTPError) || error.code !== 550) throw error
          completed(await client.send('MKD ' + parent))
          completed(await client.cd(parent))
        }
      }
    },
    async put(data, path) {
      completed(await client.send('TYPE I'))
      if (passive) completed(await client.uploadFrom(Readable.from([data]), path))
      else await activeUpload(client, data, path)
    },
    async rename(from, to) { completed(await client.rename(from, to)) },
    async remove(path) { completed(await client.remove(path)) },
    close: () => client.close(),
  }
}
