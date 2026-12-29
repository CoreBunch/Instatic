import { test, expect } from 'bun:test'
import { generateKeyPairSync, sign, createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync, rmSync, unlinkSync, symlinkSync, truncateSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { releaseName, verifiedArchive } from '../src/release'

test('pinned targets and signed bytes bind the requested CPU, release and data', () => {
  const dir = mkdtempSync(join(tmpdir(), 'verify-'))
  try {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const trusted = publicKey.export({ format: 'pem', type: 'spki' }).toString()
    const file = 'instatic-server-1.0.0-linux-arm64.tar.gz'
    const list = join(dir, 'instatic-server-1.0.0-checksums.txt')
    const data = Buffer.from('archive')
    const line = createHash('sha256').update(data).digest('hex') + '  ' + file + '\n'
    const publish = (text: string) => {
      writeFileSync(list, text)
      writeFileSync(list + '.sig', sign(null, Buffer.from(text), privateKey))
    }
    const read = () => verifiedArchive(dir, '1.0.0', 'arm64', trusted)
    publish(line)
    writeFileSync(join(dir, file), data)
    expect(read().bytes).toEqual(data)
    expect(() => verifiedArchive(dir, '1.0.0', 'x64', trusted)).toThrow('exactly one')
    expect(() =>
      verifiedArchive(
        dir,
        '1.0.0',
        'arm64',
        generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' }).toString()
      )
    ).toThrow('signature')
    writeFileSync(join(dir, file), 'tampered')
    expect(read).toThrow('checksum mismatch')
    publish(line + line)
    expect(read).toThrow('exactly one')
    writeFileSync(list, line)
    expect(read).toThrow('signature')
    unlinkSync(list + '.sig')
    expect(read).toThrow()
    expect(() => releaseName('../other', 'x64')).toThrow()
    expect(() => releaseName('latest', 'arm64')).toThrow()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('rejects non-files and oversized downloads before reading them', () => {
  const dir = mkdtempSync(join(tmpdir(), 'verify-size-'))
  try {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const trusted = publicKey.export({ format: 'pem', type: 'spki' }).toString()
    const archive = 'instatic-server-1.0.0-linux-arm64.tar.gz'
    const list = join(dir, 'instatic-server-1.0.0-checksums.txt')
    const read = () => verifiedArchive(dir, '1.0.0', 'arm64', trusted)
    const payload = join(dir, 'fixture')
    writeFileSync(payload, 'archive')
    symlinkSync(payload, join(dir, archive))
    const line = createHash('sha256').update('archive').digest('hex') + '  ' + archive + '\n'
    writeFileSync(list, line)
    writeFileSync(list + '.sig', sign(null, Buffer.from(line), privateKey))
    expect(read().bytes.toString()).toBe('archive')
    truncateSync(payload, 512 * 1024 * 1024 + 1)
    expect(read).toThrow('size limit')
    unlinkSync(payload)
    symlinkSync(dir, payload)
    expect(read).toThrow('regular release file')
    writeFileSync(list + '.sig', Buffer.alloc(65))
    expect(read).toThrow('size limit')
    writeFileSync(list, Buffer.alloc(65537))
    expect(read).toThrow('size limit')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
