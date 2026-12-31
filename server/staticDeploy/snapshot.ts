import { lstat, readFile, readdir, readlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { ExportError, safeRelativePath } from './paths'

// The public router can fall back to slot A for a first publish. An export
// must see a real pointer or it could pick up an unfinished generation.
async function activeSlot(uploadsDir: string): Promise<string> {
  const root = resolve(uploadsDir, 'published')
  const pointer = join(root, 'current')
  try {
    if (!(await lstat(root)).isDirectory()) throw new ExportError('Invalid publish directory')
    const stat = await lstat(pointer)
    let slot: string | undefined
    if (stat.isSymbolicLink()) {
      // Older installs used a symlink, including Windows directory junctions.
      slot = resolve(root, await readlink(pointer))
    } else if (stat.isFile() && stat.size <= 16) {
      const name = (await readFile(pointer, 'utf8')).trim()
      if (name === 'a' || name === 'b') slot = join(root, name)
    }
    if ((slot === join(root, 'a') || slot === join(root, 'b')) && (await lstat(slot)).isDirectory()) {
      return slot
    }
    throw new ExportError('Invalid published slot. Run a full publish.')
  } catch (error) {
    if (error instanceof ExportError) throw error
    throw new ExportError('No published site found. Run a full publish.', { cause: error })
  }
}

/** Full publishes change slots. Incremental publishes can replace just one file. */
export async function readSnapshot(uploadsDir: string) {
  const slot = await activeSlot(uploadsDir)
  const files = new Map<string, number>()
  const hash = new Bun.CryptoHasher('sha256').update(slot)
  async function visit(prefix: string) {
    const entries = await readdir(join(slot, prefix), { withFileTypes: true })
    for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      // Incremental publication renames these between readdir and lstat.
      // Ignore temporary files before making a second filesystem call.
      if (entry.isFile() && entry.name.endsWith('.tmp')) continue
      const rel = safeRelativePath(prefix + entry.name)
      const stat = await lstat(join(slot, rel), { bigint: true })
      if (stat.isDirectory()) {
        await visit(rel + '/')
      } else if (!stat.isFile()) {
        throw new ExportError('Unexpected symbolic link or special file in published slot')
      } else {
        files.set(rel, Number(stat.size))
        hash.update(`\n${rel}:${stat.size}:${stat.mtimeNs}:${stat.ino}`)
      }
    }
  }
  await visit('')
  if (!files.has('index.html')) throw new ExportError('Published home page missing. Run a full publish.')
  return { slot, files, signature: hash.digest('hex') }
}

export async function publishedSnapshot(uploadsDir: string): Promise<string> {
  return (await readSnapshot(uploadsDir)).signature
}
