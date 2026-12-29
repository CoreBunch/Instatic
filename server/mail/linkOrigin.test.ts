import { afterEach, beforeEach, expect, test } from 'bun:test'
import {
  configurePublicOrigins, resetPublicOrigins, stampPrivateSite, stampSocketIp, stampUnixSocketIp,
} from '../auth/security'
import { mailLinkOrigin } from './linkOrigin'

const LOCAL = 'http://127.0.0.1:41234'

beforeEach(resetPublicOrigins)
afterEach(resetPublicOrigins)

function request(origin = LOCAL): Request {
  const req = new Request(origin + '/admin')
  // What a visitor could send to pass for the private listener.
  req.headers.set('x-instatic-private-site', '1')
  req.headers.set('x-bun-socket-ip', '127.0.0.1')
  return req
}

test('a loopback peer gets links only for a loopback host', () => {
  const local = request()
  stampSocketIp(local, '127.0.0.1')
  expect(mailLinkOrigin(local)).toBe(LOCAL)
  const named = request('http://example.org')
  stampSocketIp(named, '127.0.0.1')
  expect(mailLinkOrigin(named)).toBeNull()
})

test('an unknown peer gets no links, whatever Host or internal headers it sends', () => {
  const unix = request()
  stampUnixSocketIp(unix, false)
  expect(mailLinkOrigin(unix)).toBeNull()
  const proxied = request()
  stampUnixSocketIp(proxied, true)
  expect(mailLinkOrigin(proxied)).toBeNull()
  const tcp = request()
  stampSocketIp(tcp, null)
  expect(mailLinkOrigin(tcp)).toBeNull()
})

test('the private site listener keeps its links, also after a handler rebuilds the request', () => {
  const req = request()
  stampUnixSocketIp(req, false)
  stampPrivateSite(req)
  expect(mailLinkOrigin(req)).toBe(LOCAL)
  expect(mailLinkOrigin(new Request(req, { method: 'GET' }))).toBe(LOCAL)
})

test('a configured public origin wins over the request', () => {
  configurePublicOrigins(['https://example.org'])
  const req = request()
  stampUnixSocketIp(req, false)
  expect(mailLinkOrigin(req)).toBe('https://example.org')
})
