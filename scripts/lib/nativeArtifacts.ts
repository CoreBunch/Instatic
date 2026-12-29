import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { validateReleaseVersion } from '../../tools/server-cli/src/release'
import { SUPPORTED_TARGETS } from './serverArtifactTargets'

const CLI_ARCHES = ['arm64', 'x64'] as const
const MiB = 1024 * 1024

export function nativeArtifacts(version: string) {
  validateReleaseVersion(version)
  const server = 'instatic-server-' + version
  const cli = 'instatic-cli-' + version
  const installer = { name: cli + '-install.sh', limit: 64 * 1024 }
  const binaries = CLI_ARCHES.map(arch => ({ arch, name: cli + '-linux-' + arch, limit: 256 * MiB }))
  return {
    server: {
      list: server + '-checksums.txt',
      files: SUPPORTED_TARGETS.map(target => ({ name: server + '-' + target + '.tar.gz', limit: 512 * MiB })),
    },
    cli: {
      list: cli + '-checksums.txt',
      installer,
      binaries,
      files: [installer, ...binaries],
    },
  }
}

export async function nativeChecksums(dir: string, files: { name: string; limit: number }[]) {
  const rows = []
  for (const { name, limit } of files) {
    const path = join(dir, name)
    const stat = await lstat(path)
    if (!stat.isFile() || !stat.size || stat.size > limit) throw new Error('Invalid release file ' + name)
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path)) hash.update(chunk)
    rows.push(hash.digest('hex') + '  ' + name)
  }
  return Buffer.from(rows.join('\n') + '\n')
}
