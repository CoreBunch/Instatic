import { test, expect } from 'bun:test'
import { createHash, generateKeyPairSync, verify } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { signServerArtifacts } from '../../../scripts/sign-server-artifacts'
import { SUPPORTED_TARGETS } from '../../../scripts/lib/serverArtifactTargets'

test('only an exact complete release can be signed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sign-native-'))
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const prefix = 'instatic-server-1.1.0'
  const list = join(dir, prefix + '-checksums.txt')
  try {
    const rows = []
    for (const target of SUPPORTED_TARGETS) {
      const file = prefix + '-' + target + '.tar.gz'
      await writeFile(join(dir, file), target)
      rows.push(createHash('sha256').update(target).digest('hex') + '  ' + file)
    }
    await writeFile(list, rows.slice(1).join('\n') + '\n')
    await expect(signServerArtifacts(dir, '1.1.0', undefined)).rejects.toThrow('Missing')
    await expect(signServerArtifacts(dir, '1.1.0', pem)).rejects.toThrow('Incomplete')
    await writeFile(list, rows.join('\n') + '\n')
    const linux = join(dir, prefix + '-linux-arm64.tar.gz')
    await writeFile(linux, 'changed')
    await expect(signServerArtifacts(dir, '1.1.0', pem)).rejects.toThrow('changed')
    expect(await Bun.file(list + '.sig').exists()).toBe(false)
    await writeFile(linux, 'linux-arm64')
    await signServerArtifacts(dir, '1.1.0', pem)
    expect(verify(null, await readFile(list), publicKey, await readFile(list + '.sig'))).toBe(true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
