import { existsSync, readdirSync, readFileSync, statfsSync } from 'node:fs'
import { Value } from '@sinclair/typebox/value'
import { SiteId, type Inspection } from './contract'

export const sitesRoot = '/etc/instatic/sites'

export function osFields(text: string) {
  function field(key: string) {
    const raw = text
      .split('\n')
      .find((line) => line.startsWith(key + '='))
      ?.slice(key.length + 1)
      .trim()
    return (
      raw
        ?.match(/^(?:"([a-z0-9.-]+)"|'([a-z0-9.-]+)'|([a-z0-9.-]+))$/)
        ?.slice(1)
        .find(Boolean) ?? 'unknown'
    )
  }
  return { os: field('ID'), release: field('VERSION_ID') }
}

export function webPorts(tables: string[]) {
  const occupied = new Set<number>()
  for (const table of tables) {
    if (!table.includes('local_address')) return null
    for (const row of table.trim().split('\n').slice(1)) {
      const fields = row.trim().split(/\s+/)
      if (fields[3] !== '0A') continue
      const port = Number.parseInt(fields[1]?.split(':')[1] ?? '', 16)
      if (port === 80 || port === 443) occupied.add(port)
    }
  }
  return [...occupied].sort((a, b) => a - b)
}

function inventory(): string[] | null {
  try {
    const entries = readdirSync(sitesRoot, { withFileTypes: true })
    if (entries.some((item) => !item.isDirectory() || !Value.Check(SiteId, item.name))) return null
    return entries.map((item) => item.name).sort()
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT' ? [] : null
  }
}

function read(path: string) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  } // An unavailable host fact must be reported as unknown.
}

/** Totals and what is left, for a person deciding whether another site fits. */
export function hostCapacity() {
  const memory = (name: string) => {
    const kilobytes = new RegExp('^' + name + ':\\s+(\\d+) kB$', 'm').exec(read('/proc/meminfo'))?.[1]
    if (!kilobytes) throw new Error('Cannot read host memory')
    return Number(kilobytes) * 1024
  }
  const disk = statfsSync('/var')
  return {
    memoryBytes: memory('MemTotal'),
    memoryFreeBytes: memory('MemAvailable'),
    diskBytes: disk.blocks * disk.bsize,
    diskFreeBytes: disk.bavail * disk.bsize,
  }
}

export function inspectHost(): Inspection {
  const linux = process.platform === 'linux'
  const tables = ['/proc/net/tcp']
  if (existsSync('/proc/net/tcp6')) tables.push('/proc/net/tcp6')
  let availableBytes = null
  try {
    const stats = statfsSync('/var')
    availableBytes = stats.bavail * stats.bsize
  } catch {
    /* The contract surfaces unavailable capacity as a blocker. */
  }
  return {
    ...osFields(linux ? read('/etc/os-release') : ''),
    arch: process.arch,
    systemd: linux && read('/proc/1/comm').trim() === 'systemd' && existsSync('/run/systemd/system'),
    privileged: process.getuid?.() === 0,
    availableBytes,
    occupiedPorts: linux ? webPorts(tables.map(read)) : null,
    sites: inventory(),
  }
}
