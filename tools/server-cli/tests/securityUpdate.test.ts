import { test, expect } from 'bun:test'
import { generateKeyPairSync, sign } from 'node:crypto'
import { advisory, securityLine, releaseOrigin } from '../src/securityUpdate'
import { policyUnits, securityApproval } from '../src/updatePolicy'

test('one-use database approval covers the site, exact release, origin and both database configurations', () => {
  const fields: [string, string, string, string, string] = [
    'studio',
    '1.0.0',
    'https://mirror.example.org',
    'INSTATIC_MANAGER_TOKEN=fixture\nDATABASE_URL=original\n',
    'destination',
  ]
  const expected = securityApproval(...fields)
  expect(expected).toMatch(/^[a-f0-9]{64}$/)
  for (let i = 0; i < fields.length; i++) {
    const changed: typeof fields = [...fields]
    changed[i] += 'x'
    expect(securityApproval(...changed)).not.toBe(expected)
  }
})

test('security updates use a dedicated exact HTTPS origin and fixed service invocation', () => {
  expect(releaseOrigin('https://mirror.example.test:8443')).toBe('https://mirror.example.test:8443')
  for (const url of [
    'http://example.test',
    'https://user@example.test',
    'https://example.test/dir',
    'file:///tmp',
    'https://example.test?token=x',
    'https://example.test/#x',
    'https://localhost',
    'https://127.0.0.1',
  ])
    expect(() => releaseOrigin(url)).toThrow()
  expect(() => securityLine('1.0.0-dev')).toThrow()
  expect(() => policyUnits('../two')).toThrow()
  const units = policyUnits('studio')
  expect(units.size).toBe(2)
  expect(units.get('instatic-security@studio.service')).toContain(
    'ExecStart=/usr/local/bin/instatic security-check studio\n'
  )
  expect(units.get('instatic-security@studio.timer')).not.toContain('Persistent=yes')
})

test('security classification, time window, exact applicability and patch line are authenticated', () => {
  const keys = generateKeyPairSync('ed25519')
  const key = keys.publicKey.export({ format: 'pem', type: 'spki' }).toString()
  const now = Date.now()
  const base = {
    kind: 'instatic-security-v1' as const,
    affected: ['1.0.0'],
    version: '1.0.2',
    issuedAt: now,
    expiresAt: now + 60000,
    checksumsSha256: 'a'.repeat(64),
  }
  function read(change: object, current = '1.0.0') {
    const data = Buffer.from(JSON.stringify({ ...base, ...change }))
    return advisory(data, sign(null, data, keys.privateKey), key, current, now)
  }
  expect(read({})).toEqual(base)
  expect(read({}, '1.0.1')).toBeNull()
  expect(read({}, '1.0.2')).toBeNull()
  for (const input of [
    { kind: 'stable' },
    { version: '1.1.1' },
    { version: '1.0.0' },
    { version: '1.0.2-rc1' },
    { affected: ['0.9.9'] },
    { issuedAt: now + 1 },
    { expiresAt: now },
    { expiresAt: now + 8 * 86400000 },
    { checksumsSha256: 'bad' },
    { extra: 'command' },
  ])
    expect(() => read(input)).toThrow()
  const data = Buffer.from(JSON.stringify(base))
  const signature = sign(null, data, keys.privateKey)
  expect(() => advisory(Buffer.from('not json'), signature, key, '1.0.0')).toThrow('signature')
  expect(() => advisory(data, signature.subarray(1), key, '1.0.0')).toThrow('signature')
})
