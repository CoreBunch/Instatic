import { createHash, createPrivateKey, sign } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SUPPORTED_TARGETS } from './lib/serverArtifactTargets'

export async function signServerArtifacts(dir: string, version: string, pem: string | undefined) {
  if (!pem) throw new Error('Missing SERVER_RELEASE_ED25519_PEM')
  const key = createPrivateKey(pem)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Expected an Ed25519 release key')
  if (!/^\d+\.\d+\.\d+(-[a-zA-Z0-9]+([.-][a-zA-Z0-9]+)*)?$/.test(version)) throw new Error('Invalid release version')
  const prefix = 'instatic-server-' + version
  const path = join(dir, prefix + '-checksums.txt')
  const list = await readFile(path)
  const entries = []
  for (const target of SUPPORTED_TARGETS) {
    const name = prefix + '-' + target + '.tar.gz'
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(join(dir, name))) hash.update(chunk)
    entries.push(hash.digest('hex') + '  ' + name)
  }
  if (!list.equals(Buffer.from(entries.join('\n') + '\n'))) throw new Error('Incomplete or changed server release')
  await writeFile(path + '.sig', sign(null, list, key), { flag: 'wx' })
}

if (import.meta.main) {
  await signServerArtifacts('.tmp/server-artifacts', Bun.argv[2] ?? '', process.env.SERVER_RELEASE_ED25519_PEM)
}
