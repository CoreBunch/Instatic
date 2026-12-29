import { test, expect } from 'bun:test'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { verifiedCli } from '../src/release'
import { replaceExecutable } from '../src/cliUpgrade'
import { requireNewer } from '../src/update'

test('only an exact signed CLI may replace the old inode after successful validation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-upgrade-'))
  try {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const trusted = publicKey.export({ format: 'pem', type: 'spki' }).toString()
    const file = 'instatic-cli-1.10.0-linux-arm64'
    const list = join(dir, 'instatic-cli-1.10.0-checksums.txt')
    const data = Buffer.from('new')
    const line = createHash('sha256').update(data).digest('hex') + '  ' + file + '\n'
    writeFileSync(list, line)
    writeFileSync(list + '.sig', sign(null, Buffer.from(line), privateKey))
    const path = join(dir, 'instatic')
    writeFileSync(path, 'old')
    const prior = statSync(path).ino
    const read = () => verifiedCli(dir, '1.10.0', 'arm64', trusted)
    writeFileSync(join(dir, file), 'bad')
    expect(read).toThrow('checksum mismatch')
    writeFileSync(join(dir, file), data)
    expect(() => verifiedCli(dir, '1.10.0', 'x64', trusted)).toThrow('exactly one')
    expect(() => replaceExecutable(path, read(), () => { throw new Error('busy') })).toThrow('busy')
    expect(statSync(path).ino).toBe(prior)
    expect(readdirSync(dir)).toHaveLength(4)
    replaceExecutable(path, read(), candidate => {
      expect(readFileSync(path, 'utf8')).toBe('old')
      expect(readFileSync(candidate)).toEqual(data)
    })
    expect(statSync(path).ino).not.toBe(prior)
    expect(statSync(path).mode & 0o777).toBe(0o755)
    expect(readFileSync(path)).toEqual(data)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('CLI upgrades use numeric version order and reject rebuilds, previews and downgrades', () => {
  requireNewer('1.9.9', '1.10.0')
  for (const to of ['1.0.0', '1.9.9', '2.0.0-rc.1', 'latest', '2.00.0'])
    expect(() => requireNewer('1.9.9', to)).toThrow()
})
