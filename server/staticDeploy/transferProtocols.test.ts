import { expect, it } from 'bun:test'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { Server, utils } from 'ssh2'
import { defaultSettings } from './settings'
import { openSftp } from './sftp'
import { testConnection } from './transfer'

const ip = '127.0.0.1'
const fixture = {
  ...defaultSettings(), host: 'hosting.example.org', username: 'fixture',
  password: 'fixture', remoteRoot: '/html/site',
}

it('checks FTP directory access without writes and never logs in when AUTH TLS fails', async () => {
  const commands: string[] = []
  const server = createServer(socket => {
    socket.write('220 Welcome\r\n')
    socket.on('data', chunk => {
      const verb = chunk.toString().split(/[ \r]/)[0]
      commands.push(verb)
      if (verb === 'USER') socket.write('331 Send password\r\n')
      else if (verb === 'PASS') socket.write('230 Welcome\r\n')
      else if (verb === 'CWD') socket.write(chunk.toString().includes('/pending')
        ? '350 Additional action required\r\n' : '250 Directory changed\r\n')
      else if (verb === 'QUIT') socket.end()
      else socket.write('500 Not supported\r\n')
    })
  })
  server.listen(0, ip)
  await once(server, 'listening')
  const saved = process.env.STATIC_DEPLOY_PRIVATE_HOSTS
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected TCP address')
    const settings = { ...fixture, port: address.port, host: ip }
    process.env.STATIC_DEPLOY_PRIVATE_HOSTS = 'localhost,127.0.0.10,*'
    await expect(testConnection(settings)).rejects.toThrow('STATIC_DEPLOY_PRIVATE_HOSTS')
    expect(commands).toHaveLength(0)
    process.env.STATIC_DEPLOY_PRIVATE_HOSTS = 'localhost, 127.0.0.1'
    const ftp = { ...settings, protocol: 'ftp' as const, allowInsecureFtp: true }
    await testConnection(ftp)
    await expect(testConnection({ ...ftp, remoteRoot: '/pending' })).rejects.toThrow('remote directory')
    await expect(testConnection(settings)).rejects.toThrow('FTPS negotiation')
    expect(commands.filter(verb => verb !== 'QUIT')).toEqual(['USER', 'PASS', 'CWD', 'USER', 'PASS', 'CWD', 'AUTH'])
  } finally {
    if (saved == null) delete process.env.STATIC_DEPLOY_PRIVATE_HOSTS
    else process.env.STATIC_DEPLOY_PRIVATE_HOSTS = saved
    server.close()
  }
})

it('requires the matching SFTP host key and refuses symlink ancestors', async () => {
  const key = utils.generateKeyPairSync('ed25519')
  const seen: string[] = []
  const temporary = fixture.remoteRoot + '/test.tmp'
  const installed = fixture.remoteRoot + '/test.html'
  let received = 0
  let exclusive = false
  const server = new Server({ hostKeys: [key.private] }, client => {
    client.on('error', () => client.end()) // The first connection deliberately rejects the host.
    client.on('authentication', auth => {
      if (auth.method !== 'password' || auth.password !== fixture.password) return auth.reject()
      seen.push('authenticated')
      auth.accept()
    })
    client.on('ready', () => client.on('session', accept => {
      accept().on('sftp', start => {
        const channel = start()
        channel.on('LSTAT', (id, path) => {
          if (path === '/unresponsive') return
          if (path === temporary) return channel.attrs(id, { size: received, mode: 0o100644 })
          seen.push(path)
          channel.attrs(id, { mode: path === '/link' ? 0o120777 : 0o040755 })
        })
        channel.on('OPENDIR', (id, path) => {
          seen.push('open ' + path)
          channel.handle(id, Buffer.from('directory'))
        })
        channel.on('OPEN', (id, path, flags) => {
          exclusive = !!(flags & utils.sftp.OPEN_MODE.EXCL)
          channel.handle(id, Buffer.from(path))
        })
        channel.on('WRITE', (id, _handle, _offset, data) => {
          received += data.length
          channel.status(id, 0)
        })
        channel.on('RENAME', (id, from, to) => {
          seen.push('rename ' + from + ' ' + to)
          channel.status(id, 0)
        })
        channel.on('REMOVE', (id, path) => {
          seen.push('remove ' + path)
          channel.status(id, 0)
        })
        channel.on('CLOSE', id => channel.status(id, 0))
      })
    }))
  })
  await new Promise<void>(resolve => server.listen(0, ip, resolve))
  try {
    const port = server.address().port
    const settings = { ...fixture, protocol: 'sftp' as const, port }
    await expect(openSftp({ ...settings, knownHosts: 'wrong ' + key.public }, ip, 1500))
      .rejects.toThrow('host key')
    const wrongKey = utils.generateKeyPairSync('ed25519')
    const changed = `[${fixture.host}]:${port} ${wrongKey.public}`
    await expect(openSftp({ ...settings, knownHosts: changed }, ip, 1500)).rejects.toThrow('host key')
    expect(seen).toHaveLength(0)
    const knownHosts = `[${fixture.host}]:${port} ${key.public}`
    const revoked = knownHosts + '\n@revoked * ' + key.public
    await expect(openSftp({ ...settings, knownHosts: revoked }, ip, 1500)).rejects.toThrow('host key')
    expect(seen).toHaveLength(0)
    const remote = await openSftp({ ...settings, knownHosts }, ip, 1500)
    try {
      await remote.directory(fixture.remoteRoot, false)
      expect(seen).toEqual(['authenticated', '/html', '/html/site', 'open /html/site'])
      const data = Buffer.alloc(513 * 1024, 1)
      await remote.put(data, temporary)
      expect(received).toBe(data.length)
      expect(exclusive).toBe(true)
      await remote.rename(temporary, installed)
      await remote.remove(installed)
      expect(seen.slice(-2)).toEqual([`rename ${temporary} ${installed}`, `remove ${installed}`])
      await expect(remote.directory('/link/subdir', false)).rejects.toThrow('symlinks')
      expect(seen.at(-1)).toBe('/link')
      await expect(remote.directory('/unresponsive', false)).rejects.toThrow('timed out')
    } finally {
      remote.close()
    }
  } finally {
    server.close()
  }
})
