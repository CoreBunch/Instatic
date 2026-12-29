import { afterEach, describe, expect, test } from 'bun:test'
import { findFreePort, isPortFree } from './ports'

const held: Bun.Server<undefined>[] = []

function hold(hostname: string): number {
  const server = Bun.serve({ hostname, port: 0, fetch: () => new Response() })
  held.push(server)
  return server.port ?? 0
}

afterEach(() => {
  for (const server of held.splice(0)) server.stop(true)
})

describe('isPortFree', () => {
  test('sees a port held on loopback only (Vite binds 127.0.0.1)', () => {
    expect(isPortFree(hold('127.0.0.1'))).toBe(false)
  })

  test('sees a port held on the wildcard address', () => {
    expect(isPortFree(hold('0.0.0.0'))).toBe(false)
  })

  test('reports a released port as free', () => {
    const port = hold('127.0.0.1')
    held.pop()?.stop(true)
    expect(isPortFree(port)).toBe(true)
  })
})

describe('findFreePort', () => {
  test('moves past a held port to the next free one', () => {
    const busy = hold('127.0.0.1')
    const port = findFreePort(busy)
    expect(port).toBeGreaterThan(busy)
    expect(isPortFree(port)).toBe(true)
  })

  test('skips ports this run already handed out', () => {
    const preferred = findFreePort(41000)
    expect(findFreePort(preferred, new Set([preferred]))).toBeGreaterThan(preferred)
  })
})
