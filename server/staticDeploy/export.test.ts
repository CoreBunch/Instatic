import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTestDb } from '../../src/__tests__/helpers/createTestDb'
import { resetForTests as resetRenderCache } from '../publish/renderCache'
import { prepareInactiveSlot, swapSlot, updateArtefactInPlace, writeArtefact, writeStaticAsset } from '../publish/staticArtefact'
import { handleServerRequest } from '../router'
import { ExportError, exportSite, publishedSnapshot } from './export'
import { defaultSettings } from './settings'

const source = 'http://localhost:3001'
const settings = defaultSettings('https://www.example.org')

function response(body: string, type = 'text/html') {
  return new Response(body, { headers: { 'content-type': type } })
}

describe('static export', () => {
  let root: string
  let uploads: string
  let slotDir: string
  let output: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'instatic-export-'))
    uploads = join(root, 'uploads')
    output = join(root, 'site')
    const prepared = await prepareInactiveSlot(uploads)
    slotDir = prepared.slotDir
    await writeArtefact(slotDir, '/', 'Home')
    await swapSlot(uploads, prepared.slot)
  })

  afterEach(async () => {
    await rm(root, { force: true, recursive: true })
  })

  it('exports the public HTML, recursively referenced dependencies, optional files and hashes via the real router', async () => {
    const css = '/_instatic/css/style-123456abcdef.css'
    const html = `<link rel="stylesheet" href="${css}">
      <link rel="icon" href="/uploads/logo.png">
      <a href="/blog/post/">Read</a><img src="https://cdn.example.com/image.jpg">
      <img srcset="/uploads/a.png 1x, /uploads/b.png 2x">
      <script type="importmap">{"imports":{"lib":"/_instatic/assets/lib.js"}}</script>
      <script src="/_instatic/assets/main.js"></script>`
    await writeArtefact(slotDir, '/', html)
    await writeArtefact(slotDir, '/blog/post', '<a href="/">Home</a>')
    await writeArtefact(slotDir, '/404', 'Not found')
    await writeArtefact(slotDir, '/hidden', '<meta name="robots" content="follow, NOINDEX">')
    await writeStaticAsset(slotDir, css, Buffer.from('@import "reset-abcdef123456.css";'))
    await writeStaticAsset(slotDir, '/_instatic/css/reset-abcdef123456.css', Buffer.from('body{background:url(/uploads/bg.png)}'))
    await writeStaticAsset(slotDir, '/_instatic/assets/main.js', Buffer.from('import "./chunk.js";'))
    await writeStaticAsset(slotDir, '/_instatic/assets/lib.js', Buffer.from('export const x = 1'))
    await writeStaticAsset(slotDir, '/_instatic/assets/chunk.js', Buffer.from('export const y = 2'))
    for (const name of ['a', 'b', 'bg', 'draft']) await writeFile(join(uploads, name + '.png'), name)
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
    await writeFile(join(uploads, 'logo.png'), png)

    resetRenderCache()
    const { db, cleanup } = await createTestDb()
    try {
      const result = await exportSite(uploads, output, source, settings, async req => {
        expect(new URL(req.url).origin).toBe(source)
        expect(req.headers.has('cookie')).toBeFalse()
        expect(req.headers.has('authorization')).toBeFalse()
        return handleServerRequest(req, { db, uploadsDir: uploads })
      })
      expect(Object.keys(result.files).sort()).toEqual([
        'index.html', 'blog/post.html', 'hidden.html', '404.html', '.htaccess',
        'uploads/a.png', 'uploads/b.png', 'uploads/bg.png', 'uploads/logo.png',
        css.slice(1), '_instatic/css/reset-abcdef123456.css',
        '_instatic/assets/main.js', '_instatic/assets/chunk.js', '_instatic/assets/lib.js',
        'robots.txt', 'sitemap.xml', 'favicon.ico',
      ].sort())
      expect(result.files['index.html']).toBe(Bun.SHA256.hash(html, 'hex'))
      expect(await readFile(join(output, '.htaccess'), 'utf8')).toContain('ErrorDocument 404 /404.html')
      expect(await readFile(join(output, 'robots.txt'), 'utf8')).toContain('Sitemap: https://www.example.org/sitemap.xml')
      const xml = await readFile(join(output, 'sitemap.xml'), 'utf8')
      expect(xml).toContain('<loc>https://www.example.org/blog/post</loc>')
      expect(xml).not.toContain('hidden')
      expect(xml).not.toContain('/404')
      expect((await readFile(join(output, 'favicon.ico'))).subarray(22)).toEqual(png)
    } finally {
      await cleanup()
      resetRenderCache()
    }
  })

  it('prefers valid CMS root files and warns on missing optional icons', async () => {
    const result = await exportSite(uploads, output, source, settings, async req => {
      switch (new URL(req.url).pathname) {
        case '/': return response('Home')
        case '/sitemap.xml': return response('<sitemapindex/>', 'application/xml')
        case '/robots.txt': return response('User-agent: *\nDisallow: /', 'text/plain')
        default: return new Response(null, { status: 404 })
      }
    })
    expect(result.optional).toEqual({ 'sitemap.xml': 'cms', 'robots.txt': 'cms', 'favicon.ico': 'skipped' })
    expect(result.warnings).toHaveLength(1)
    expect(await readFile(join(output, 'sitemap.xml'), 'utf8')).toBe('<sitemapindex/>')
  })

  it('rejects inaccessible pages, private responses, redirects and anonymous content mismatches', async () => {
    for (const res of [
      new Response(null, { status: 403 }),
      new Response(null, { status: 302, headers: { location: '/login' } }),
      new Response('Home', { headers: { 'content-type': 'text/html', 'cache-control': 'private, no-store' } }),
      response('Login'),
    ]) {
      await expect(exportSite(uploads, output, source, settings, async () => res)).rejects.toThrow(ExportError)
    }
  })

  it.each([
    '<form></form>', '<iframe></iframe>', '<instatic-hole></instatic-hole>', '<base href="/">',
    '<a href="/?loop_posts_page=2">More</a>', '<a href="/missing">Missing</a>',
    '<script>fetch("/_instatic/form/abc")</script>', '<img src="/uploads/x.php.jpg">',
    '<img src="/uploads/published/a/photos.jpg">', '<script src="/uploads/plugins/x/1/server/foo.js"></script>',
    '<img src="/uploads/.secrets/secret.png">', '<img src="/uploads/missing.png">',
    '<img src="http://localhost:3001/uploads/local.jpg">',
  ])('blocks unsupported, unsafe or unavailable references in %s', async html => {
    await writeArtefact(slotDir, '/', html)
    await expect(exportSite(uploads, output, source, settings, async req =>
      new URL(req.url).pathname === '/' ? response(html) : new Response(null, { status: 404 }),
    )).rejects.toThrow(ExportError)
  })

  it('rejects conflicting query versions', async () => {
    const html = '<img src="/uploads/a.png?v=1"><img src="/uploads/a.png?v=2">'
    await writeArtefact(slotDir, '/', html)
    await expect(exportSite(uploads, output, source, settings, async req =>
      new URL(req.url).pathname === '/' ? response(html) : response(req.url, 'image/png'),
    )).rejects.toThrow('Query-dependent')
  })

  it('detects active-slot replacements, ignores temporary files and refuses mixed generations', async () => {
    const before = await publishedSnapshot(uploads)
    await writeFile(join(slotDir, 'index.html.tmp'), 'Future')
    expect(await publishedSnapshot(uploads)).toBe(before)
    await expect(exportSite(uploads, output, source, settings, async req => {
      if (new URL(req.url).pathname === '/') return response('Home')
      await updateArtefactInPlace(uploads, '/', 'Next')
      return new Response(null, { status: 404 })
    })).rejects.toThrow('changed during export')
    expect(await publishedSnapshot(uploads)).not.toBe(before)

    const prepared = await prepareInactiveSlot(uploads)
    await writeArtefact(prepared.slotDir, '/', 'New generation')
    await swapSlot(uploads, prepared.slot)
    expect(await publishedSnapshot(uploads)).not.toBe(before)
  })

  it.skipIf(process.platform === 'win32')('does not follow symbolic links inside the published slot', async () => {
    await symlink(root, join(slotDir, 'link'))
    await expect(publishedSnapshot(uploads)).rejects.toThrow('symbolic link')
  })
})
