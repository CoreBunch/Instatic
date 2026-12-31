import { describe, expect, it } from 'bun:test'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { normalizeOrigin, readRuntimeCacheDir, readServerConfig, resolvePublicOrigins } from '../../../server/config'

describe('normalizeOrigin', () => {
  it('lowercases scheme and host and strips the trailing slash', () => {
    expect(normalizeOrigin('HTTPS://CMS.Example.com/')).toBe('https://cms.example.com')
  })

  it('strips path, query, and fragment', () => {
    expect(normalizeOrigin('https://cms.example.com/admin?x=1#frag')).toBe('https://cms.example.com')
  })

  it('keeps an explicit non-default port', () => {
    expect(normalizeOrigin('http://localhost:5173')).toBe('http://localhost:5173')
  })

  it('drops a default port (URL normalizes it away)', () => {
    expect(normalizeOrigin('https://cms.example.com:443')).toBe('https://cms.example.com')
  })

  it('returns null for a bare host with no scheme', () => {
    expect(normalizeOrigin('cms.example.com')).toBeNull()
  })

  it('returns null for garbage', () => {
    expect(normalizeOrigin('not a url')).toBeNull()
    expect(normalizeOrigin('')).toBeNull()
    expect(normalizeOrigin('   ')).toBeNull()
  })
})

describe('resolvePublicOrigins', () => {
  it('parses a comma-separated PUBLIC_ORIGIN list and normalizes each entry', () => {
    expect(
      resolvePublicOrigins({
        PUBLIC_ORIGIN: 'https://CMS.example.com/, http://localhost:5173',
      }),
    ).toEqual(['https://cms.example.com', 'http://localhost:5173'])
  })

  it('drops invalid PUBLIC_ORIGIN entries but keeps valid ones', () => {
    expect(
      resolvePublicOrigins({
        PUBLIC_ORIGIN: 'https://cms.example.com, not-a-url, ',
      }),
    ).toEqual(['https://cms.example.com'])
  })

  it('deduplicates entries that normalize to the same origin', () => {
    expect(
      resolvePublicOrigins({
        PUBLIC_ORIGIN: 'https://cms.example.com, https://CMS.example.com/',
      }),
    ).toEqual(['https://cms.example.com'])
  })

  it('falls back to RENDER_EXTERNAL_URL when PUBLIC_ORIGIN is unset', () => {
    expect(resolvePublicOrigins({ RENDER_EXTERNAL_URL: 'https://app.onrender.com' })).toEqual([
      'https://app.onrender.com',
    ])
  })

  it('falls back to https://RAILWAY_PUBLIC_DOMAIN when PUBLIC_ORIGIN is unset', () => {
    expect(resolvePublicOrigins({ RAILWAY_PUBLIC_DOMAIN: 'app.up.railway.app' })).toEqual([
      'https://app.up.railway.app',
    ])
  })

  it('combines both platform vars when both are present', () => {
    expect(
      resolvePublicOrigins({
        RENDER_EXTERNAL_URL: 'https://app.onrender.com',
        RAILWAY_PUBLIC_DOMAIN: 'app.up.railway.app',
      }),
    ).toEqual(['https://app.onrender.com', 'https://app.up.railway.app'])
  })

  it('lets PUBLIC_ORIGIN win over platform vars', () => {
    expect(
      resolvePublicOrigins({
        PUBLIC_ORIGIN: 'https://www.example.com',
        RENDER_EXTERNAL_URL: 'https://app.onrender.com',
        RAILWAY_PUBLIC_DOMAIN: 'app.up.railway.app',
      }),
    ).toEqual(['https://www.example.com'])
  })

  it('falls back to platform vars when every PUBLIC_ORIGIN entry is invalid', () => {
    // A one-click template that renders `https://${RAILWAY_PUBLIC_DOMAIN}`
    // before the domain exists yields the bare scheme. Gating precedence on
    // the raw CSV instead of the normalized result made that value suppress
    // auto-detection, leaving the CSRF check with no configured origin — i.e.
    // setting PUBLIC_ORIGIN badly was worse than not setting it at all.
    expect(
      resolvePublicOrigins({
        PUBLIC_ORIGIN: 'https://',
        RAILWAY_PUBLIC_DOMAIN: 'app.up.railway.app',
      }),
    ).toEqual(['https://app.up.railway.app'])
  })

  it('falls back to platform vars when PUBLIC_ORIGIN is only separators', () => {
    expect(
      resolvePublicOrigins({
        PUBLIC_ORIGIN: 'not-a-url, also-bad',
        RENDER_EXTERNAL_URL: 'https://app.onrender.com',
      }),
    ).toEqual(['https://app.onrender.com'])
  })

  it('returns [] when PUBLIC_ORIGIN is invalid and no platform var is set', () => {
    expect(resolvePublicOrigins({ PUBLIC_ORIGIN: 'https://' })).toEqual([])
  })

  it('returns [] when nothing is configured', () => {
    expect(resolvePublicOrigins({})).toEqual([])
  })
})

describe('readServerConfig', () => {
  it('accepts a Unix listener and refuses to fall back to TCP for invalid socket paths', () => {
    const socket = '/run/instatic-site/cms.sock'
    expect(readServerConfig({ INSTATIC_SOCKET: socket }).socket).toBe(socket)
    for (const invalid of ['', 'relative.sock', '/run/', '/a\0b', '/' + 'é'.repeat(52)]) {
      expect(() => readServerConfig({ INSTATIC_SOCKET: invalid })).toThrow('INSTATIC_SOCKET')
    }
  })

  it('only enables single-hop proxy attribution explicitly on a Unix listener', () => {
    const config = { INSTATIC_SOCKET: '/run/instatic-site/cms.sock' }
    expect(readServerConfig(config).trustUnixProxy).toBe(false)
    expect(readServerConfig({ ...config, INSTATIC_TRUST_UNIX_PROXY: '0' }).trustUnixProxy).toBe(false)
    expect(readServerConfig({ ...config, INSTATIC_TRUST_UNIX_PROXY: '1' }).trustUnixProxy).toBe(true)
    expect(() => readServerConfig({ INSTATIC_TRUST_UNIX_PROXY: '1' })).toThrow('requires INSTATIC_SOCKET')
    for (const invalid of ['', 'true', '1 ', '2']) {
      expect(() => readServerConfig({ ...config, INSTATIC_TRUST_UNIX_PROXY: invalid })).toThrow('INSTATIC_TRUST_UNIX_PROXY')
    }
  })

  it('uses self-hosted local defaults when no environment values are set', () => {
    expect(readServerConfig({})).toEqual({
      socket: null,
      trustUnixProxy: false,
      port: 3001,
      host: '0.0.0.0',
      shutdownToken: null,
      databaseUrl: 'sqlite:./.tmp/dev.db',
      uploadsDir: './uploads',
      staticDir: './dist',
      trustedProxyCidrs: [],
      publicOrigins: [],
      npmRegistryUrl: 'https://registry.npmjs.org',
      manager: { token: null, tokenRejected: false, dir: resolve('.tmp/manager') },
      runtimeCacheDir: resolve('.tmp/runtime-cache'),
      staticDeploy: { dir: resolve('.tmp/static-deploy'), previewHost: '127.0.0.1', previewPort: 8787 },
    })
  })

  it('reads runtime paths, port, trusted proxies, public origins, and the registry from env', () => {
    expect(
      readServerConfig({
        PORT: '4321',
        HOST: '127.0.0.1',
        INSTATIC_SHUTDOWN_TOKEN: 'tok-123',
        DATABASE_URL: 'postgres://instatic:secret@postgres:5432/instatic',
        UPLOADS_DIR: '/srv/instatic/uploads',
        STATIC_DIR: '/srv/instatic/dist',
        STATIC_DEPLOY_ROOT: '/srv/private',
        STATIC_PREVIEW_HOST: '0.0.0.0',
        STATIC_PREVIEW_PORT: '8081',
        TRUSTED_PROXY_CIDRS: '10.0.0.0/8, 192.168.0.0/16, ',
        PUBLIC_ORIGIN: 'https://CMS.example.com/, http://localhost:5173',
        RENDER_EXTERNAL_URL: 'https://ignored.onrender.com',
        RAILWAY_PUBLIC_DOMAIN: 'ignored.up.railway.app',
        NPM_REGISTRY_URL: 'https://npm.example.com/registry/',
      }),
    ).toEqual({
      socket: null,
      trustUnixProxy: false,
      port: 4321,
      host: '127.0.0.1',
      shutdownToken: 'tok-123',
      databaseUrl: 'postgres://instatic:secret@postgres:5432/instatic',
      uploadsDir: '/srv/instatic/uploads',
      staticDir: '/srv/instatic/dist',
      trustedProxyCidrs: ['10.0.0.0/8', '192.168.0.0/16'],
      publicOrigins: ['https://cms.example.com', 'http://localhost:5173'],
      npmRegistryUrl: 'https://npm.example.com/registry',
      manager: { token: null, tokenRejected: false, dir: resolve('/srv/instatic/manager') },
      runtimeCacheDir: resolve('/srv/instatic/runtime-cache'),
      staticDeploy: { dir: resolve('/srv/private/static-deploy'), previewHost: '0.0.0.0', previewPort: 8081 },
    })
  })
})

describe('readRuntimeCacheDir', () => {
  it('sits beside the SQLite database, where the data volume is', () => {
    expect(
      readRuntimeCacheDir({ DATABASE_URL: 'sqlite:/app/data/cms.db', UPLOADS_DIR: '/app/uploads' }),
    ).toBe(resolve('/app/data/runtime-cache'))
  })

  it('sits beside the uploads directory for Postgres, never inside it', () => {
    const dir = readRuntimeCacheDir({
      DATABASE_URL: 'postgres://instatic:secret@postgres:5432/instatic',
      UPLOADS_DIR: '/app/storage/uploads',
    })
    expect(dir).toBe(resolve('/app/storage/runtime-cache'))
    expect(dir.startsWith(resolve('/app/storage/uploads'))).toBe(false)
  })

  it('never defaults to the OS temp folder', () => {
    expect(readRuntimeCacheDir({}).startsWith(resolve(tmpdir()))).toBe(false)
  })

  it('lets RUNTIME_CACHE_DIR override the default', () => {
    expect(
      readRuntimeCacheDir({ RUNTIME_CACHE_DIR: './custom-cache', DATABASE_URL: 'sqlite:/app/data/cms.db' }),
    ).toBe(resolve('./custom-cache'))
  })
})
