import { createHash } from 'node:crypto'
import { dirname } from 'node:path'
import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { verifiedExport } from './backupExport'
import { localBackup } from './backup'
import { deviceFields } from './device'
import { checkAdminTarget } from './deviceCommands'
import { protectedText } from './host'
import { requireIdle } from './service'

const Request = Type.Object(
  { ...deviceFields, exportId: Type.String({ pattern: '^[a-f0-9]{64}$' }) },
  { additionalProperties: false }
)
const limit = 1024 * 1024

export async function frameArchive(input: AsyncIterable<Uint8Array>, write: (data: Buffer) => Promise<void>) {
  let bytes = 0
  const hash = createHash('sha256')
  for await (const chunk of input) {
    for (let offset = 0; offset < chunk.length; offset += limit) {
      const block = Buffer.from(chunk.subarray(offset, offset + limit))
      const size = Buffer.alloc(4)
      size.writeUInt32BE(block.length)
      await write(size)
      await write(block)
      hash.update(block)
      bytes += block.length
      if (!Number.isSafeInteger(bytes)) throw new Error('Archive too large')
    }
  }
  if (!bytes) throw new Error('No archive')
  return { bytes, sha256: hash.digest('hex') }
}

// One ordered stream. Wait for each write to drain before reading more tar
// bytes, including when a slow SSH connection fills the pipe.
export const writeBlock = (data: Buffer) =>
  new Promise<void>((resolve, reject) => {
    process.stdout.write(data, (err) => (err ? reject(err) : resolve()))
  })

// Only validated, independently encrypted exports can be streamed. The key
// travels in the private control header, never inside the tar or the trailer.
export async function download(raw: string) {
  const request: unknown = JSON.parse(raw)
  if (!Value.Check(Request, request)) throw new Error('Invalid download target')
  checkAdminTarget(request)
  const { site: id, exportId } = request
  requireIdle(id)
  const exportFiles = verifiedExport(localBackup(id), exportId)
  const key = protectedText(exportFiles.passwordFile)
  if (!/^[A-Za-z0-9_-]{43}\n$/.test(key)) throw new Error('Invalid recovery key')
  const archive = Bun.spawn(['/usr/bin/tar', '-cf', '-', '--', exportId], {
    cwd: dirname(exportFiles.repository),
    env: { PATH: '/usr/bin:/bin', LANG: 'C' },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'ignore',
  })
  const write = writeBlock
  try {
    await write(Buffer.from(JSON.stringify({ apiVersion: 1, id, exportId, recoveryKey: key.trim() }) + '\n'))
    const summary = await frameArchive(archive.stdout, write)
    if ((await archive.exited) !== 0) throw new Error('Incomplete archive')
    await write(Buffer.alloc(4))
    await write(Buffer.from(JSON.stringify(summary) + '\n'))
  } finally {
    if (archive.exitCode === null) archive.kill()
    await archive.exited
  }
}
