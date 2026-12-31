import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { StaticDeploySettings } from '@core/staticDeploy'
import { encodePath } from './paths'

function isIcon(data: Buffer): boolean {
  if (data.length < 22 || data.readUInt32LE(0) !== 0x10000) return false
  const count = data.readUInt16LE(4)
  const header = 6 + 16 * count
  if (count < 1 || count > 256 || header > data.length) return false
  for (let i = 0; i < count; i++) {
    const size = data.readUInt32LE(14 + i * 16)
    const start = data.readUInt32LE(18 + i * 16)
    if (size < 8 || start < header || start + size > data.length) return false
  }
  return true
}

export function validOptional(path: string, data: Buffer, parser: DOMParser): boolean {
  if (path === '/favicon.ico') return isIcon(data)
  const text = data.toString('utf8').trim()
  if (!text || text.includes('\u0000') || text.includes('\ufffd')) return false
  if (path === '/robots.txt') return !['<', '{', '['].includes(text[0])
  if (/<!DOCTYPE/i.test(text)) return false
  const xml = parser.parseFromString(text, 'application/xml')
  return ['urlset', 'sitemapindex'].includes(xml.documentElement.localName)
}

// ICO supports an embedded PNG. Reuse an existing small square one as-is.
async function toIcon(data: Buffer) {
  if (isIcon(data)) return data
  if (data.length < 8) return null
  const png = data.length > 32 && data.readUInt32BE(0) === 0x89504e47
    && data.readUInt32BE(4) === 0x0d0a1a0a && data.toString('ascii', 12, 16) === 'IHDR'
  let size = png ? data.readUInt32BE(16) : 0
  if (!size || size > 256 || data.readUInt32BE(20) !== size || !data.includes('IEND')) {
    if (!png && data.readUInt16BE(0) !== 0xffd8 && !['GIF8', 'RIFF'].includes(data.toString('ascii', 0, 4))) return null
    const { default: sharp } = await import('sharp')
    size = 256
    data = await sharp(data, { limitInputPixels: 16_000_000 })
      .resize(size, size, { fit: 'contain', background: 'transparent' }).png().toBuffer()
  }
  const header = Buffer.alloc(22)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(1, 4)
  header[6] = header[7] = size % 256
  header.writeUInt16LE(1, 10)
  header.writeUInt16LE(32, 12)
  header.writeUInt32LE(data.length, 14)
  header.writeUInt32LE(header.length, 18)
  return Buffer.concat([header, data])
}

export function optionalPaths(settings: StaticDeploySettings): string[] {
  const paths = []
  if (settings.provide_sitemap) paths.push('/sitemap.xml')
  if (settings.provide_robots) paths.push('/robots.txt')
  if (settings.provide_favicon) paths.push('/favicon.ico')
  return paths
}

export async function fallbackFile(
  path: string, settings: StaticDeploySettings, routes: string[], icons: Set<string>, outputDir: string,
) {
  const origin = new URL(settings.public_origin).origin
  if (path === '/sitemap.xml') {
    const urls = routes.sort().map(route =>
      `  <url><loc>${origin.replaceAll('&', '&amp;')}${encodePath(route)}</loc></url>`)
    return Buffer.from([
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...urls, '</urlset>', '',
    ].join('\n'))
  }
  if (path === '/robots.txt') {
    let rules = settings.robots_rules.trim()
    if (settings.provide_sitemap && !/^\s*sitemap\s*:/im.test(rules)) rules += `\n\nSitemap: ${origin}/sitemap.xml`
    return Buffer.from(rules.trim() + '\n')
  }
  for (const rel of icons) {
    try {
      const icon = await toIcon(await readFile(join(outputDir, rel)))
      if (icon) return icon
    } catch (_error) {
      // A malformed or unavailable optional image cannot block the site.
    }
  }
  return null
}
