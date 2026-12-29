import { closeSync, constants, fstatSync, openSync } from 'node:fs'
import { createConnection, type Socket } from 'node:net'
import { once } from 'node:events'
import { managerConnection, siteIdentity } from './install'

// Single JSON request terminated by EOF as usual, or a NUL to request
// a duplex stream. No HTTP bytes until the SSH client receives the OK.
export async function deviceInput() {
  const input = process.stdin
  if (input.isTTY) throw new Error('Expected piped input')
  const timer = setTimeout(() => process.exit(1), 10000)
  try {
    let line = Buffer.alloc(0)
    while (!input.readableEnded) {
      const chunk = input.read() as Buffer | null
      if (!chunk) {
        if (input.readableEnded) break
        await new Promise<void>((resolve) => {
          const ready = () => {
            input.off('readable', ready)
            input.off('end', ready)
            resolve()
          }
          input.once('readable', ready)
          input.once('end', ready)
        })
        continue
      }
      if (line.length + chunk.length > 4096) throw new Error('Request too large')
      line = Buffer.concat([line, chunk])
      if (line.includes(0)) break
    }
    const streaming = line.at(-1) === 0
    const request: unknown = JSON.parse((streaming ? line.subarray(0, -1) : line).toString('utf8'))
    return { request, streaming }
  } finally {
    clearTimeout(timer)
  }
}

export async function openTunnel(site: string) {
  const { unix } = managerConnection(site)
  const uid = siteIdentity(site)
  if (uid === null) throw new Error('Missing site')
  return connectSite(unix + '.site', uid)
}

export async function connectSite(path: string, uid: number) {
  // Pin the exact Linux socket inode. Never resolve a site-writable pathname
  // a second time as root. The CLI accepts no address or port from the client.
  const pathOnly = 0o10000000 // Linux O_PATH
  const fd = openSync(path, pathOnly | constants.O_NOFOLLOW)
  try {
    const stat = fstatSync(fd)
    if (!stat.isSocket() || stat.uid !== uid) throw new Error('Unexpected site socket')
    const socket = createConnection('/proc/self/fd/' + fd)
    socket.setTimeout(5000, () => socket.destroy(new Error('Site unavailable')))
    await once(socket, 'connect')
    socket.setTimeout(0)
    return { socket }
  } finally {
    closeSync(fd)
  }
}

export async function relay(socket: Socket, active: () => boolean) {
  const watch = setInterval(() => {
    if (!active()) socket.destroy()
  }, 1000)
  const close = () => socket.destroy()
  process.stdin.once('end', close)
  process.stdout.once('error', close)
  try {
    const done = once(socket, 'close')
    process.stdout.write('OK\n')
    socket.pipe(process.stdout, { end: false })
    process.stdin.pipe(socket)
    await done
  } finally {
    clearInterval(watch)
    process.stdin.unpipe(socket)
    process.stdin.pause()
    process.stdin.off('end', close)
    process.stdout.off('error', close)
    socket.destroy()
  }
}
