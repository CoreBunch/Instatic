import { statfsSync } from 'node:fs'

// Refuse heavy writes while the filesystem still has room for service logs,
// SQLite journals and recovery metadata. This is a preflight, not a disk quota.
const reserve = 256 * 1024 * 1024

export function requireCapacity(available: number, requested: number) {
  if (
    !Number.isSafeInteger(available) ||
    !Number.isSafeInteger(requested) ||
    requested < 0 ||
    requested > available - reserve
  )
    throw new Error('Insufficient disk space. Keep at least 256 MiB free after staging.')
}
export function checkSpace(directory: string, requested: number) {
  const fs = statfsSync(directory)
  requireCapacity(fs.bavail * fs.bsize, requested)
}
