import { expect, test } from 'bun:test'
import { inspectRequest, checkResponse, type Inspection } from '../src/contract'
import { osFields, webPorts } from '../src/inspect'

const host: Inspection = {
  os: 'debian',
  release: '13',
  arch: 'arm64',
  systemd: true,
  privileged: true,
  occupiedPorts: [],
  availableBytes: 10 ** 10,
  sites: ['one', 'two'],
}
const request = { apiVersion: 1, command: 'status' }
test('a site credential never sees host inventory', () => {
  expect(
    inspectRequest(request, 'site', () => {
      throw Error('unexpected probe')
    })
  ).toEqual({ apiVersion: 1, ok: false, error: 'denied' })
})
test('input and output are closed schemas', () => {
  for (const input of [{ ...request, apiVersion: 2 }, { ...request, extra: 1 }, null]) {
    expect(inspectRequest(input, 'host', () => host)).toEqual({
      apiVersion: 1,
      ok: false,
      error: 'unsupported',
    })
  }
  for (const error of ['busy', 'offline', 'denied', 'unsupported']) {
    expect(checkResponse({ apiVersion: 1, ok: false, error }).ok).toBeFalse()
  }
  expect(() => checkResponse({ apiVersion: 1, ok: false, error: 'busy', token: 'secret' })).toThrow()
})
test('read-only probes handle compatible, occupied and unrecognized hosts', () => {
  const status = (patch: Partial<Inspection>) =>
    inspectRequest(request, 'host', () => ({ ...host, ...patch }))
  expect(status({})).toMatchObject({ ok: true, blockers: [], warnings: [], host })
  expect(status({ os: 'ubuntu', release: '24.04', arch: 'x64' })).toMatchObject({ blockers: [] })
  expect(status({ os: 'ubuntu', release: '26.04', arch: 'arm64' })).toMatchObject({ blockers: [] })
  const occupied = status({ occupiedPorts: [443] })
  expect(occupied.ok && occupied.warnings.length).toBe(1)
  const bad = status({ os: 'unknown', arch: 'ia32', systemd: false, availableBytes: null, sites: null })
  expect(bad.ok && bad.blockers.length).toBe(5)
})
test('parse os-release as data and tcp listeners across both families', () => {
  expect(osFields('ID=ubuntu\nVERSION_ID="24.04"')).toEqual({ os: 'ubuntu', release: '24.04' })
  expect(osFields('ID=ubuntu\nVERSION_ID=$(echo hi)').release).toBe('unknown')
  expect(
    webPorts([
      'sl local_address\n 0: 00000000:0050 0 0A\n 1: 00000000:01BB 0 01',
      'sl local_address\n 0: 00000000:01BB 0 0A',
    ])
  ).toEqual([80, 443])
  expect(webPorts([''])).toBeNull()
})
