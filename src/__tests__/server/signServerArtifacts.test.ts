import { test, expect } from 'bun:test'
import { createHash, generateKeyPairSync, verify } from 'node:crypto'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { signServerArtifacts } from '../../../scripts/sign-server-artifacts'
import { SUPPORTED_TARGETS } from '../../../scripts/lib/serverArtifactTargets'
import { verifiedArchive, verifiedCli } from '../../../tools/server-cli/src/release'

const version = '1.1.0-rc.1'
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const trusted = publicKey.export({ type: 'spki', format: 'pem' }).toString()
const pin = createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex')

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'sign-native-'))
  async function stage(prefix: string, suffixes: string[]) {
    const rows = []
    const paths = []
    for (const suffix of suffixes) {
      const file = prefix + '-' + version + '-' + suffix
      const path = join(dir, file)
      await writeFile(path, suffix)
      paths.push(path)
      rows.push(createHash('sha256').update(suffix).digest('hex') + '  ' + file)
    }
    const list = join(dir, prefix + '-' + version + '-checksums.txt')
    await writeFile(list, rows.join('\n') + '\n')
    return { list, paths }
  }
  const server = await stage('instatic-server', SUPPORTED_TARGETS.map(target => target + '.tar.gz'))
  const cli = await stage('instatic-cli', ['install.sh', 'linux-arm64', 'linux-x64'])
  return { dir, server, cli }
}

test('one signing key authenticates both lists and both Linux targets for the installer', async () => {
  const { dir, server, cli } = await fixture()
  try {
    await signServerArtifacts(dir, version, pem, pin)
    for (const { list } of [server, cli]) {
      const signature = await readFile(list + '.sig')
      expect(signature.length).toBe(64)
      expect(verify(null, await readFile(list), publicKey, signature)).toBe(true)
    }
    for (const arch of ['arm64', 'x64']) {
      expect(verifiedArchive(dir, version, arch, trusted).bytes.toString()).toBe('linux-' + arch + '.tar.gz')
      expect(verifiedCli(dir, version, arch, trusted).toString()).toBe('linux-' + arch)
    }
    await expect(signServerArtifacts(dir, version, pem, pin)).rejects.toThrow('unexpected')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the signer fails closed before either signature if any release input is wrong', async () => {
  const { dir, server, cli } = await fixture()
  const sign = () => signServerArtifacts(dir, version, pem, pin)
  try {
    await expect(signServerArtifacts(dir, version, undefined)).rejects.toThrow('Missing')
    await expect(signServerArtifacts(dir, version, pem)).rejects.toThrow('trusted release key')
    await expect(signServerArtifacts(dir, '../bad', pem, pin)).rejects.toThrow('release version')
    await expect(signServerArtifacts(dir, '1.1.0', pem, pin)).rejects.toThrow('Incomplete')
    for (const path of [server.list, cli.list, ...server.paths, ...cli.paths]) {
      const original = await readFile(path)
      await writeFile(path, 'changed')
      await expect(sign()).rejects.toThrow('changed')
      await writeFile(path, original)
    }
    const extra = join(dir, 'other')
    await writeFile(extra, 'extra')
    await expect(sign()).rejects.toThrow('unexpected')
    await rm(extra)
    await rm(cli.list)
    await expect(sign()).rejects.toThrow('Incomplete')
    await symlink(server.list, cli.list)
    await expect(sign()).rejects.toThrow('unexpected')
    for (const { list } of [server, cli]) expect(await Bun.file(list + '.sig').exists()).toBe(false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
