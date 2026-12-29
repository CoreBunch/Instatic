import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { lstat, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { nativeArtifacts, nativeChecksums } from './lib/nativeArtifacts'

// SHA-256 of the DER SubjectPublicKeyInfo distributed independently with Desktop.
const RELEASE_KEY_SHA256 = 'a2ddbf3efb7f0ab70b34e9c7b4f92de8696e2849613ca43b5ba63510a696b497'

export async function signServerArtifacts(
  dir: string, version: string, pem: string | undefined, expectedKey = RELEASE_KEY_SHA256,
) {
  const groups = Object.values(nativeArtifacts(version))
  if (!pem) throw new Error('Missing SERVER_RELEASE_ED25519_PEM')
  const key = createPrivateKey(pem)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Expected an Ed25519 release key')
  const spki = createPublicKey(key).export({ type: 'spki', format: 'der' })
  if (createHash('sha256').update(spki).digest('hex') !== expectedKey) {
    throw new Error('Signing key does not match the trusted release key')
  }

  const expected = new Set(groups.flatMap(({ list, files }) => [list, ...files.map(file => file.name)]))
  const entries = await readdir(dir, { withFileTypes: true })
  if (entries.length !== expected.size || entries.some(entry => !entry.isFile() || !expected.has(entry.name))) {
    throw new Error('Incomplete or unexpected native release files')
  }

  // Check both sets before signing either. Sign exactly the bytes reconstructed here.
  const verified = []
  for (const { list, files } of groups) {
    const path = join(dir, list)
    const bytes = await nativeChecksums(dir, files)
    if ((await lstat(path)).size !== bytes.length || !(await readFile(path)).equals(bytes)) {
      throw new Error('Incomplete or changed ' + list)
    }
    verified.push({ path, bytes })
  }
  for (const { path, bytes } of verified) {
    await writeFile(path + '.sig', sign(null, bytes, key), { flag: 'wx' })
  }
}

if (import.meta.main) {
  await signServerArtifacts('.tmp/server-artifacts', Bun.argv[2] ?? '', process.env.SERVER_RELEASE_ED25519_PEM)
}
