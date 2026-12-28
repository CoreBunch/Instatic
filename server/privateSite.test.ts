import { expect, test } from 'bun:test'
import { privateSiteRequest } from './privateSite'

const host = '127.0.0.1:41234'
function allowed(path: string, method = 'GET', authority = host, origin = 'http://' + host) {
  // The DOM test environment strips Host and Origin from browser request initializers.
  const req = new Request('http://' + host + path, { method })
  req.headers.set('host', authority)
  req.headers.set('origin', origin)
  return privateSiteRequest(req)
}

test('the private site serves the browser, CMS, interactive forms and member sessions', () => {
  for (const path of ['/', '/admin', '/admin/api/cms/setup/status', '/admin/api/cms/site-socket', '/uploads/image.jpg'])
    expect(allowed(path)).toBe(true)
  for (const path of ['/admin/api/cms/login', '/_instatic/forms/message', '/_instatic/members/login'])
    expect(allowed(path, 'POST')).toBe(true)
})

test('the private site excludes host operations and owner bootstrap', () => {
  for (const path of ['/_instatic/manager/v1/info', '/_instatic/shutdown', '/admin/api/cms/setup', '/admin/api/cms/setup/owner']) {
    expect(allowed(path)).toBe(false)
    expect(allowed(path, 'POST')).toBe(false)
  }
  expect(allowed('/admin/api/cms/setup/status', 'POST')).toBe(false)
})

test('the site requires a loopback host and rejects unrelated browser origins', () => {
  for (const authority of ['127.0.0.1', 'localhost:41234', '127.0.0.1:0', '127.0.0.1:65536', 'example.org:41234'])
    expect(allowed('/', 'GET', authority, 'http://' + authority)).toBe(false)
  for (const origin of ['null', 'https://example.org', 'http://127.0.0.1:41235'])
    expect(allowed('/', 'GET', host, origin)).toBe(false)
})
