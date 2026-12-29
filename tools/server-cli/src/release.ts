import { createHash, createPublicKey, verify } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'
import { join } from 'node:path'

export function validateReleaseVersion(version: string) {
  if (!/^\d+\.\d+\.\d+(-[a-zA-Z0-9]+([.-][a-zA-Z0-9]+)*)?$/.test(version) || version.length > 64) {
    throw new Error('Expected an explicit release version')
  }
}

export function releaseName(version: string, arch: string) {
  validateReleaseVersion(version)
  if (arch !== 'arm64' && arch !== 'x64') throw new Error('Unsupported Linux CPU')
  return `instatic-server-${version}-linux-${arch}`
}

// The download directory may be supplied by an unprivileged user. Pin the
// opened file, reject pipes and devices, and bound reads before allocating.
function releaseFile(path: string, limit: number) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || !stat.size || stat.size > limit)
      throw new Error('Expected a regular release file within the size limit')
    const bytes = Buffer.allocUnsafe(stat.size)
    let offset = 0
    while (offset < stat.size) {
      const count = readSync(fd, bytes, offset, stat.size - offset, offset)
      if (!count) throw new Error('Incomplete release file')
      offset += count
    }
    if (fstatSync(fd).size !== bytes.length) throw new Error('Release file changed during verification')
    return bytes
  } finally {
    closeSync(fd)
  }
}

export function verifyReleaseSignature(data: Uint8Array, signature: Uint8Array, publicKey: string) {
  const key = createPublicKey(publicKey)
  if (key.asymmetricKeyType !== 'ed25519' || signature.length !== 64 || !verify(null, data, key, signature)) {
    throw new Error('Release signature verification failed')
  }
}

// Verify an independent trust root before parsing any names or extracting files.
// Return the exact authenticated bytes, never a path that can change after verification.
export function verifiedArchive(dir: string, version: string, arch: string, publicKey: string) {
  const name = releaseName(version, arch)
  const list = join(dir, `instatic-server-${version}-checksums.txt`)
  return { name, bytes: verifiedPayload(dir, list, name + '.tar.gz', 512 * 1024 * 1024, publicKey) }
}

export function verifiedCli(dir: string, version: string, arch: string, publicKey: string) {
  releaseName(version, arch)
  const prefix = 'instatic-cli-' + version
  return verifiedPayload(dir, join(dir, prefix + '-checksums.txt'), prefix + '-linux-' + arch, 256 * 1024 * 1024, publicKey)
}

function verifiedPayload(dir: string, list: string, filename: string, limit: number, publicKey: string) {
  const data = releaseFile(list, 64 * 1024)
  const signature = releaseFile(list + '.sig', 64)
  verifyReleaseSignature(data, signature, publicKey)
  const matching = data
    .toString('utf8')
    .trimEnd()
    .split('\n')
    .map((line) => /^([0-9a-f]{64}) {2}([a-zA-Z0-9.-]+)$/.exec(line))
    .filter((match) => match?.[2] === filename)
  if (matching.length !== 1) throw new Error('Expected exactly one checksum for ' + filename)
  const bytes = releaseFile(join(dir, filename), limit)
  if (createHash('sha256').update(bytes).digest('hex') !== matching[0]?.[1]) {
    throw new Error('Release checksum mismatch')
  }
  return bytes
}
