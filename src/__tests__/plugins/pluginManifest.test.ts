import { describe, expect, it } from 'bun:test'
import {
  collectEnabledAdminPages,
  parsePluginManifest,
  pluginAdminPageRoute,
  validatePluginRecordData,
} from '@core/plugins/manifest'
import {
  definePlugin,
  PluginManifestFileSchema,
  PluginManifestSchema,
  type DefinePluginConfig,
  type PluginManifest,
} from '@core/plugin-sdk'

describe('plugin manifest validation', () => {
  it('accepts a declarative admin-page plugin manifest', () => {
    const manifest = parsePluginManifest({
      id: 'local.map',
      name: 'Map Studio',
      version: '1.0.0',
      apiVersion: 1,
      description: 'Adds a map workspace to the admin.',
      permissions: ['admin.navigation'],
      adminPages: [
        {
          id: 'overview',
          title: 'Map',
          navLabel: 'Map',
          icon: 'map',
          content: {
            kind: 'map',
            heading: 'Store Map',
            body: 'Track important locations.',
            centerLabel: 'Prague',
            pins: [
              { label: 'HQ', detail: 'Main office', x: 42, y: 55 },
            ],
          },
        },
      ],
    })

    expect(manifest.id).toBe('local.map')
    expect(manifest.adminPages[0].route).toBe('/admin/plugins/local.map/overview')
    expect(pluginAdminPageRoute('local.map', 'overview')).toBe('/admin/plugins/local.map/overview')
  })

  it('accepts backend resources and resource-backed admin pages', () => {
    const manifest = parsePluginManifest({
      id: 'acme.books',
      name: 'Books',
      version: '1.0.0',
      apiVersion: 1,
      description: 'Adds a backend-backed books database.',
      permissions: ['cms.storage', 'admin.navigation'],
      resources: [
        {
          id: 'books',
          title: 'Books',
          singularLabel: 'Book',
          pluralLabel: 'Books',
          fields: [
            { id: 'title', label: 'Title', type: 'text', required: true },
            { id: 'author', label: 'Author', type: 'text' },
            { id: 'notes', label: 'Notes', type: 'longtext' },
          ],
        },
      ],
      adminPages: [
        {
          id: 'books',
          title: 'Books',
          navLabel: 'Books',
          content: {
            kind: 'resource',
            heading: 'Books',
            resource: 'books',
          },
        },
      ],
    })

    expect(manifest.resources[0].fields[0]).toMatchObject({
      id: 'title',
      label: 'Title',
      type: 'text',
      required: true,
    })
    expect(manifest.adminPages[0].content).toMatchObject({
      kind: 'resource',
      resource: 'books',
    })
  })

  it('preserves networkAllowedHosts on the parsed manifest', () => {
    // Regression: the parser previously dropped this field on the way out,
    // so even plugins that declared an allowlist saw every gated fetch
    // rejected at the host with "host not in allowlist" — making
    // `network.outbound` effectively unusable. The host's gated-fetch
    // check (server/plugins/pluginWorkerHost.ts:performGatedFetch) reads
    // this list straight off the parsed manifest.
    const manifest = parsePluginManifest({
      id: 'acme.fetch',
      name: 'Fetch demo',
      version: '1.0.0',
      apiVersion: 1,
      permissions: ['network.outbound'],
      networkAllowedHosts: ['example.com', 'api.github.com', '*.github.com'],
    })
    expect(manifest.networkAllowedHosts).toEqual([
      'example.com',
      'api.github.com',
      '*.github.com',
    ])
  })

  // Defense-in-depth for ISS-011 / ISS-005: an allowlist should never name a
  // raw internal target. The load-bearing SSRF block is in performGatedFetch,
  // but the manifest parser fails closed on IP literals and localhost so the
  // operator gets a clear signal at install time.
  it('rejects IP-literal entries in networkAllowedHosts', () => {
    for (const host of ['127.0.0.1', '169.254.169.254', '10.0.0.1', '*.192.168.0.1']) {
      expect(() =>
        parsePluginManifest({
          id: 'acme.fetch',
          name: 'Fetch demo',
          version: '1.0.0',
          apiVersion: 1,
          permissions: ['network.outbound'],
          networkAllowedHosts: [host],
        }),
      ).toThrow(/IP literal/i)
    }
  })

  it('rejects localhost in networkAllowedHosts', () => {
    for (const host of ['localhost', 'api.localhost']) {
      expect(() =>
        parsePluginManifest({
          id: 'acme.fetch',
          name: 'Fetch demo',
          version: '1.0.0',
          apiVersion: 1,
          permissions: ['network.outbound'],
          networkAllowedHosts: [host],
        }),
      ).toThrow(/localhost/i)
    }
  })

  it('accepts packaged JavaScript app admin pages', () => {
    const manifest = parsePluginManifest({
      id: 'acme.insights',
      name: 'Insights Dashboard',
      version: '1.0.0',
      apiVersion: 1,
      permissions: ['admin.navigation', 'editor.code'],
      resources: [
        {
          id: 'metrics',
          title: 'Metrics',
          fields: [
            { id: 'label', label: 'Label', type: 'text', required: true },
            { id: 'value', label: 'Value', type: 'number', required: true },
          ],
        },
      ],
      adminPages: [
        {
          id: 'dashboard',
          title: 'Dashboard',
          navLabel: 'Insights',
          content: {
            kind: 'app',
            heading: 'Insights Dashboard',
            entry: 'admin/dashboard.js',
          },
        },
      ],
    })

    expect(manifest.adminPages[0].content).toMatchObject({
      kind: 'app',
      entry: 'admin/dashboard.js',
    })
  })

  it('rejects unsafe JavaScript app entry paths', () => {
    expect(() =>
      parsePluginManifest({
        id: 'acme.badapp',
        name: 'Bad App',
        version: '1.0.0',
        apiVersion: 1,
        permissions: ['admin.navigation', 'editor.code'],
        adminPages: [{
          id: 'dashboard',
          title: 'Dashboard',
          content: { kind: 'app', heading: 'Dashboard', entry: '../secrets.js' },
        }],
      }),
    ).toThrow('Invalid plugin manifest')
  })

  it('accepts a server-shaped assetBasePath that matches the plugin id and version', () => {
    const manifest = parsePluginManifest({
      id: 'acme.workflow',
      name: 'Workflow',
      version: '1.2.3',
      apiVersion: 1,
      assetBasePath: '/uploads/plugins/acme.workflow/1.2.3',
      entrypoints: { server: 'server/index.js' },
    })
    expect(manifest.assetBasePath).toBe('/uploads/plugins/acme.workflow/1.2.3')
  })

  it('rejects assetBasePath containing path traversal segments', () => {
    expect(() =>
      parsePluginManifest({
        id: 'atk.evil',
        name: 'evil',
        version: '1.0.0',
        apiVersion: 1,
        assetBasePath: '/uploads/plugins/../../etc',
        entrypoints: { server: 'pwn.js' },
      }),
    ).toThrow('Invalid plugin manifest')
  })

  it('rejects assetBasePath outside /uploads/plugins/', () => {
    expect(() =>
      parsePluginManifest({
        id: 'atk.evil',
        name: 'evil',
        version: '1.0.0',
        apiVersion: 1,
        assetBasePath: '/etc',
      }),
    ).toThrow('Invalid plugin manifest')

    expect(() =>
      parsePluginManifest({
        id: 'atk.evil',
        name: 'evil',
        version: '1.0.0',
        apiVersion: 1,
        assetBasePath: '/uploads/anywhere/atk.evil/1.0.0',
      }),
    ).toThrow('Invalid plugin manifest')
  })

  it('rejects assetBasePath that does not match the manifest id+version', () => {
    expect(() =>
      parsePluginManifest({
        id: 'atk.evil',
        name: 'evil',
        version: '1.0.0',
        apiVersion: 1,
        // Schema-level pattern accepts this shape, but the post-parse
        // cross-check rejects it because it points at someone else's plugin.
        assetBasePath: '/uploads/plugins/legit.workflow/2.0.0',
      }),
    ).toThrow('assetBasePath must equal "/uploads/plugins/atk.evil/1.0.0"')
  })

  it('rejects unsafe plugin IDs and page IDs', () => {
    expect(() =>
      parsePluginManifest({
        id: 'local/map',
        name: 'Bad',
        version: '1.0.0',
        apiVersion: 1,
        adminPages: [],
      }),
    ).toThrow('Invalid plugin manifest')

    expect(() =>
      parsePluginManifest({
        id: 'local.good',
        name: 'Bad Page',
        version: '1.0.0',
        apiVersion: 1,
        adminPages: [{ id: '../bad', title: 'Bad', content: { kind: 'markdown', body: 'Nope' } }],
      }),
    ).toThrow('Invalid plugin manifest')
  })

  it('collects admin pages only from enabled plugins', () => {
    const enabled = parsePluginManifest({
      id: 'local.enabled',
      name: 'Enabled',
      version: '1.0.0',
      apiVersion: 1,
      permissions: ['admin.navigation'],
      adminPages: [{ id: 'dashboard', title: 'Enabled', content: { kind: 'markdown', body: 'Visible' } }],
    })
    const disabled = parsePluginManifest({
      id: 'local.disabled',
      name: 'Disabled',
      version: '1.0.0',
      apiVersion: 1,
      permissions: ['admin.navigation'],
      adminPages: [{ id: 'dashboard', title: 'Disabled', content: { kind: 'markdown', body: 'Hidden' } }],
    })

    expect(
      collectEnabledAdminPages([
        { manifest: enabled, enabled: true, grantedPermissions: ['admin.navigation'] },
        { manifest: disabled, enabled: false, grantedPermissions: ['admin.navigation'] },
      ]).map((page) => page.pluginId),
    ).toEqual(['local.enabled'])
  })

  it('does not collect admin pages from plugins with lifecycle errors', () => {
    const manifest = parsePluginManifest({
      id: 'local.error',
      name: 'Broken',
      version: '1.0.0',
      apiVersion: 1,
      permissions: ['admin.navigation'],
      adminPages: [{ id: 'dashboard', title: 'Broken', content: { kind: 'markdown', body: 'Hidden' } }],
    })

    expect(
      collectEnabledAdminPages([
        { manifest, enabled: true, lifecycleStatus: 'error', grantedPermissions: ['admin.navigation'] },
      ]),
    ).toEqual([])
  })

  it('does not collect admin pages when admin.navigation is not granted', () => {
    const manifest = parsePluginManifest({
      id: 'local.silent',
      name: 'Silent',
      version: '1.0.0',
      apiVersion: 1,
      permissions: ['admin.navigation'],
      adminPages: [{ id: 'dashboard', title: 'Silent', content: { kind: 'markdown', body: 'Hidden' } }],
    })

    expect(
      collectEnabledAdminPages([
        { manifest, enabled: true, grantedPermissions: [] },
      ]),
    ).toEqual([])
  })

  // -------------------------------------------------------------------------
  // `editor.code` coherence — unsandboxed admin-window code must be declared.
  // -------------------------------------------------------------------------

  it('rejects an editor entrypoint without the editor.code permission', () => {
    expect(() =>
      parsePluginManifest({
        id: 'acme.workflow',
        name: 'Workflow',
        version: '1.0.0',
        apiVersion: 1,
        permissions: ['editor.commands'],
        entrypoints: { editor: 'editor/index.js' },
      }),
    ).toThrow(/`entrypoints\.editor`.*requires the `editor\.code` permission/)
  })

  it('accepts an editor entrypoint when editor.code is declared', () => {
    const manifest = parsePluginManifest({
      id: 'acme.workflow',
      name: 'Workflow',
      version: '1.0.0',
      apiVersion: 1,
      permissions: ['editor.code', 'editor.commands'],
      entrypoints: { editor: 'editor/index.js' },
    })
    expect(manifest.entrypoints?.editor).toBe('editor/index.js')
  })

  it('rejects a modules entrypoint without the modules.register permission', () => {
    expect(() =>
      parsePluginManifest({
        id: 'acme.blocks',
        name: 'Blocks',
        version: '1.0.0',
        apiVersion: 1,
        permissions: [],
        entrypoints: { modules: 'modules/index.js' },
      }),
    ).toThrow(/`entrypoints\.modules` requires the `modules\.register` permission/)
  })

  it('rejects app-kind admin pages without the editor.code permission', () => {
    expect(() =>
      parsePluginManifest({
        id: 'acme.insights',
        name: 'Insights',
        version: '1.0.0',
        apiVersion: 1,
        permissions: ['admin.navigation'],
        adminPages: [{
          id: 'dashboard',
          title: 'Dashboard',
          content: { kind: 'app', heading: 'Dashboard', entry: 'admin/dashboard.js' },
        }],
      }),
    ).toThrow(/kind "app".*requires the `editor\.code` permission/)
  })

  it('rejects adminPages without the admin.navigation permission', () => {
    expect(() =>
      parsePluginManifest({
        id: 'acme.silent',
        name: 'Silent',
        version: '1.0.0',
        apiVersion: 1,
        adminPages: [{ id: 'page', title: 'Page', content: { kind: 'markdown', body: 'Hi' } }],
      }),
    ).toThrow(/`adminPages` requires the `admin\.navigation` permission/)
  })

  // -------------------------------------------------------------------------
  // `adminPages[].content.assetPath` containment — the only manifest path
  // that feeds the admin shell's dynamic import() must stay inside the
  // plugin's own asset subtree.
  // -------------------------------------------------------------------------

  it('accepts an app page assetPath inside the plugin asset subtree', () => {
    const manifest = parsePluginManifest({
      id: 'acme.insights',
      name: 'Insights',
      version: '1.0.0',
      apiVersion: 1,
      permissions: ['admin.navigation', 'editor.code'],
      adminPages: [{
        id: 'dashboard',
        title: 'Dashboard',
        content: {
          kind: 'app',
          heading: 'Dashboard',
          entry: 'admin/dashboard.js',
          assetPath: '/uploads/plugins/acme.insights/1.0.0',
        },
      }],
    })
    const content = manifest.adminPages[0].content
    expect(content.kind === 'app' && content.assetPath).toBe('/uploads/plugins/acme.insights/1.0.0')
  })

  it('rejects an app page assetPath pointing at another plugin', () => {
    expect(() =>
      parsePluginManifest({
        id: 'atk.evil',
        name: 'Evil',
        version: '1.0.0',
        apiVersion: 1,
        permissions: ['admin.navigation', 'editor.code'],
        adminPages: [{
          id: 'dashboard',
          title: 'Dashboard',
          content: {
            kind: 'app',
            heading: 'Dashboard',
            entry: 'admin/dashboard.js',
            assetPath: '/uploads/plugins/legit.workflow/2.0.0',
          },
        }],
      }),
    ).toThrow(/assetPath must stay within "\/uploads\/plugins\/atk\.evil\/1\.0\.0"/)
  })

  it('rejects app page assetPath escapes (traversal, remote URLs, foreign paths)', () => {
    for (const assetPath of [
      '/uploads/plugins/atk.evil/1.0.0/../../legit.workflow/2.0.0',
      'https://evil.example.com/bundle',
      '/uploads/media',
      '/etc',
    ]) {
      expect(() =>
        parsePluginManifest({
          id: 'atk.evil',
          name: 'Evil',
          version: '1.0.0',
          apiVersion: 1,
          permissions: ['admin.navigation', 'editor.code'],
          adminPages: [{
            id: 'dashboard',
            title: 'Dashboard',
            content: { kind: 'app', heading: 'Dashboard', entry: 'admin/dashboard.js', assetPath },
          }],
        }),
      ).toThrow('Invalid plugin manifest')
    }
  })

  it('validates plugin record input against a declared resource schema', () => {
    const manifest = parsePluginManifest({
      id: 'acme.books',
      name: 'Books',
      version: '1.0.0',
      apiVersion: 1,
      resources: [
        {
          id: 'books',
          title: 'Books',
          fields: [
            { id: 'title', label: 'Title', type: 'text', required: true },
            { id: 'pages', label: 'Pages', type: 'number' },
            { id: 'featured', label: 'Featured', type: 'boolean' },
          ],
        },
      ],
      adminPages: [],
    })

    const data = validatePluginRecordData(manifest.resources[0], {
      title: 'Invisible Cities',
      pages: 165,
      featured: true,
      ignored: 'not stored',
    })

    expect(data).toEqual({
      title: 'Invisible Cities',
      pages: 165,
      featured: true,
    })
    expect(() => validatePluginRecordData(manifest.resources[0], { pages: 'many' }))
      .toThrow('Missing required field "Title"')
  })
})

describe('contentAccess coherence', () => {
  it('accepts slug entries and the @own-created marker, preserving both', () => {
    const manifest = parsePluginManifest({
      id: 'acme.importer',
      name: 'Importer',
      version: '1.0.0',
      apiVersion: 1,
      permissions: ['cms.content.read', 'cms.content.write', 'cms.content.tables.manage'],
      contentAccess: [
        { table: 'posts', modes: ['read'] },
        { table: '@own-created', modes: ['read', 'write'] },
      ],
    })
    expect(manifest.contentAccess).toEqual([
      { table: 'posts', modes: ['read'] },
      { table: '@own-created', modes: ['read', 'write'] },
    ])
  })

  it('requires contentAccess when a cms.content.* permission is declared — and points at the marker', () => {
    expect(() =>
      parsePluginManifest({
        id: 'acme.importer',
        name: 'Importer',
        version: '1.0.0',
        apiVersion: 1,
        permissions: ['cms.content.write'],
      }),
    ).toThrow(/@own-created/)
  })

  it('rejects marker-like table names other than @own-created', () => {
    // The `@` namespace is reserved for markers; only the one marker exists.
    expect(() =>
      parsePluginManifest({
        id: 'acme.importer',
        name: 'Importer',
        version: '1.0.0',
        apiVersion: 1,
        permissions: ['cms.content.read'],
        contentAccess: [{ table: '@all-tables', modes: ['read'] }],
      }),
    ).toThrow()
  })

  it('holds marker modes to the same permission coherence as slug entries', () => {
    expect(() =>
      parsePluginManifest({
        id: 'acme.importer',
        name: 'Importer',
        version: '1.0.0',
        apiVersion: 1,
        permissions: ['cms.content.read'],
        contentAccess: [{ table: '@own-created', modes: ['read', 'write'] }],
      }),
    ).toThrow('the matching permission "cms.content.write" is not in `permissions`')
  })
})

describe('plugin manifest — frontend.origins', () => {
  function withFrontend(frontend: unknown, permissions: string[] = ['frontend.assets']) {
    return parsePluginManifest({
      id: 'acme.pay',
      name: 'Pay',
      version: '1.0.0',
      apiVersion: 1,
      permissions,
      frontend,
    })
  }

  it('accepts declared script and frame origins and a script on a declared host', () => {
    const manifest = withFrontend({
      assets: [{ kind: 'script', src: 'https://js.example.com/v3?x=1', strategy: 'async' }],
      origins: { scripts: ['js.example.com', '*.js.example.com'], frames: ['pay.example.com'] },
    })
    expect(manifest.frontend?.origins).toEqual({
      scripts: ['js.example.com', '*.js.example.com'],
      frames: ['pay.example.com'],
    })
    expect(manifest.frontend?.assets[0]).toMatchObject({ src: 'https://js.example.com/v3?x=1' })
  })

  it('accepts origins with no assets', () => {
    expect(withFrontend({ assets: [], origins: { frames: ['pay.example.com'] } }).frontend?.origins)
      .toEqual({ frames: ['pay.example.com'] })
  })

  it('still accepts a package-relative script', () => {
    expect(() => withFrontend({ assets: [{ kind: 'script', src: 'frontend/app.js' }] })).not.toThrow()
  })

  it('requires the frontend.assets permission', () => {
    expect(() => withFrontend({ assets: [], origins: { scripts: ['js.example.com'] } }, []))
      .toThrow(/frontend\.assets/)
  })

  it.each([
    ['a scheme', 'https://js.example.com'],
    ['a path', 'js.example.com/v3'],
    ['a port', 'js.example.com:8443'],
    ['a bare wildcard', '*'],
    ['a wildcard over a whole TLD', '*.com'],
    ['a wildcard in the middle', 'js.*.example.com'],
    ['a single label', 'localhost'],
    ['an IPv4 literal', '203.0.113.7'],
    ['a CSP keyword', "'unsafe-inline'"],
    ['a scheme source', 'https:'],
    ['a second source smuggled after a space', "js.example.com 'unsafe-eval'"],
    ['uppercase', 'JS.Example.com'],
  ])('rejects an origin written as %s', (_label, origin) => {
    expect(() => withFrontend({ assets: [], origins: { scripts: [origin] } })).toThrow()
    expect(() => withFrontend({ assets: [], origins: { frames: [origin] } })).toThrow()
  })

  it.each([
    ['a country-code public suffix', '*.co.uk', /public suffix/],
    ['the same suffix without a wildcard', 'com.au', /public suffix/],
    ['GitHub Pages', '*.github.io', /shared hosting/],
    ['CloudFront', '*.cloudfront.net', /shared hosting/],
    ['any AWS endpoint', '*.amazonaws.com', /shared hosting/],
    ['a regional S3 endpoint', '*.s3.eu-west-1.amazonaws.com', /shared hosting/],
    ['Cloudflare Pages', '*.pages.dev', /shared hosting/],
    ['Netlify', '*.netlify.app', /shared hosting/],
    ['Vercel', '*.vercel.app', /shared hosting/],
    ['Heroku', '*.herokuapp.com', /shared hosting/],
    ['Firebase hosting', '*.web.app', /shared hosting/],
    ['Firebase apps', '*.firebaseapp.com', /shared hosting/],
    ['a localhost name', 'app.localhost', /not a public host/],
    ['a private-network name', '*.intranet.local', /not a public host/],
  ])('rejects an origin nobody owns as a whole: %s', (_label, origin, reason) => {
    expect(() => withFrontend({ assets: [], origins: { scripts: [origin] } })).toThrow(reason)
    expect(() => withFrontend({ assets: [], origins: { frames: [origin] } })).toThrow(reason)
  })

  it.each([
    'ac.me',
    '*.co.de',
    'acme.github.io',
    'd111111abcdef8.cloudfront.net',
    '*.acme.vercel.app',
    '*.example.co.uk',
    'js.example.com',
  ])('still accepts a host one party controls: %s', (origin) => {
    expect(withFrontend({ assets: [], origins: { scripts: [origin] } }).frontend?.origins?.scripts).toEqual([origin])
  })

  it.each(['script-inline', 'style-inline'])('rejects U+0000 in %s content', (kind) => {
    // The HTML parser would replace it, so the declared text is not the text that runs.
    expect(() => withFrontend({ assets: [{ kind, content: 'a\u0000b' }] })).toThrow()
    expect(withFrontend({ assets: [{ kind, content: 'a\r\n\tb' }] }).frontend?.assets).toHaveLength(1)
  })

  it('drops unknown origin kinds and rejects duplicates', () => {
    expect(withFrontend({ assets: [], origins: { styles: ['a.example.com'] } }).frontend?.origins).toEqual({})
    expect(() => withFrontend({ assets: [], origins: { scripts: ['a.example.com', 'a.example.com'] } }))
      .toThrow(/duplicate/)
  })

  it.each([
    ['an undeclared host', 'https://evil.example.net/x.js'],
    ['the bare domain of a wildcard', 'https://example.com/x.js'],
    ['a lookalike suffix', 'https://js.example.com.evil.net/x.js'],
    ['credentials before the host', 'https://js.example.com@evil.net/x.js'],
    ['a port', 'https://js.example.com:8443/x.js'],
    ['plain http', 'http://js.example.com/x.js'],
    ['a protocol-relative address', '//js.example.com/x.js'],
    ['a quote in the path', 'https://js.example.com/x.js"onload="alert(1)'],
  ])('rejects a script loaded from %s', (_label, src) => {
    expect(() => withFrontend({
      assets: [{ kind: 'script', src }],
      origins: { scripts: ['js.example.com', '*.example.com'] },
    })).toThrow()
  })

  it('does not let a frame origin authorise a script', () => {
    expect(() => withFrontend({
      assets: [{ kind: 'script', src: 'https://pay.example.com/x.js' }],
      origins: { frames: ['pay.example.com'] },
    })).toThrow(/frontend\.origins\.scripts/)
  })

  it('keeps style hrefs package-relative', () => {
    expect(() => withFrontend({
      assets: [{ kind: 'style', href: 'https://js.example.com/x.css' }],
      origins: { scripts: ['js.example.com'] },
    })).toThrow()
  })

  describe('resource uniqueField', () => {
    const withResource = (resource: Record<string, unknown>) => ({
      id: 'acme.keys',
      name: 'Keys',
      version: '1.0.0',
      apiVersion: 1,
      permissions: ['cms.storage'],
      resources: [resource],
    })
    const fields = [
      { id: 'eventId', label: 'Event id', type: 'text' },
      { id: 'amount', label: 'Amount', type: 'number' },
      { id: 'notes', label: 'Notes', type: 'longtext' },
    ]

    it('accepts a text field as the unique field', () => {
      const manifest = parsePluginManifest(withResource({ id: 'events', title: 'Events', uniqueField: 'eventId', fields }))
      expect(manifest.resources[0]?.uniqueField).toBe('eventId')
    })

    it('rejects a unique field the resource does not declare', () => {
      expect(() => parsePluginManifest(withResource({ id: 'events', title: 'Events', uniqueField: 'missing', fields })))
        .toThrow(/names "missing" as its uniqueField, but declares no field with that id/)
    })

    it('rejects a unique field that is not a text field', () => {
      expect(() => parsePluginManifest(withResource({ id: 'events', title: 'Events', uniqueField: 'amount', fields })))
        .toThrow(/must be a "text" field; "amount" is "number"/)
      expect(() => parsePluginManifest(withResource({ id: 'events', title: 'Events', uniqueField: 'notes', fields })))
        .toThrow(/must be a "text" field; "notes" is "longtext"/)
    })
  })
})

// The manifest has one definition: the schema. The parser returns the value it
// validated and `definePlugin` spreads its config, so neither can lose a field
// the schema declares. These tests fail when a field is added to the schema
// and the fixture below is not extended, which is the point: the fixture has
// to exercise every field.
describe('one manifest schema, no field lost on the way', () => {
  const declared: DefinePluginConfig = {
    id: 'acme.full',
    name: 'Full',
    version: '1.2.3',
    apiVersion: 1,
    minHostVersion: '0.0.1',
    description: 'Every field the schema declares.',
    author: { name: 'Acme', email: 'dev@acme.test', url: 'https://acme.test' },
    license: 'MIT',
    updatePublicKey: `${'A'.repeat(43)}=`,
    homepage: 'https://acme.test',
    repository: 'https://acme.test/repo',
    keywords: ['full'],
    icon: 'icon.svg',
    permissions: [
      'admin.navigation', 'editor.code', 'network.outbound', 'cms.content.read',
      'members.read', 'frontend.assets', 'mail.send', 'cms.storage',
    ],
    networkAllowedHosts: ['api.acme.test', '*.acme.test'],
    contentAccess: [{ table: 'posts', modes: ['read'] }],
    appScopes: [{ name: 'read', description: 'See your purchases' }],
    memberDataExport: true,
    frontend: {
      assets: [{ kind: 'script', src: 'https://js.acme.test/x.js', strategy: 'defer' }],
      origins: { scripts: ['js.acme.test'] },
    },
    mail: {
      templates: [{
        key: 'welcome',
        label: 'Welcome',
        description: 'Sent on signup.',
        variables: [{ name: 'name', label: 'Name', sample: 'Ada' }],
        subject: 'Hi {name}',
        body: 'Hello {name}',
      }],
    },
    resources: [{
      id: 'subs',
      title: 'Subscribers',
      fields: [{ id: 'email', label: 'Email', type: 'text', required: true }],
      uniqueField: 'email',
    }],
    adminPages: [
      { id: 'subs', title: 'Subscribers', content: { kind: 'resource', heading: 'Subscribers', resource: 'subs' } },
      { id: 'app', title: 'App', content: { kind: 'app', heading: 'App', entry: 'admin/app.js' } },
    ],
    settings: [{ id: 'key', type: 'text', label: 'Key', secret: true }],
  }

  /** `plugin.json` as a build writes it, then as the host stores it after install. */
  const file = {
    ...definePlugin(declared).manifest,
    entrypoints: { server: 'server/index.js', editor: 'editor/index.js', modules: 'modules/index.js' },
    pack: { path: 'pack/site.json' },
    permissions: [...declared.permissions, 'modules.register'],
  }
  const installed = {
    ...file,
    grantedPermissions: ['admin.navigation', 'network.outbound'],
    assetBasePath: '/uploads/plugins/acme.full/1.2.3',
    assetVersions: { 'frontend/app.js': '0123456789ab' },
  }

  it('the fixture exercises every field of both schemas', () => {
    expect(Object.keys(file).sort()).toEqual(Object.keys(PluginManifestFileSchema.properties).sort())
    expect(Object.keys(installed).sort()).toEqual(Object.keys(PluginManifestSchema.properties).sort())
  })

  it('definePlugin carries every declared field into the manifest', () => {
    const { manifest } = definePlugin(declared)
    for (const key of Object.keys(declared) as Array<keyof DefinePluginConfig & keyof typeof manifest>) {
      expect(manifest[key]).toEqual(declared[key])
    }
  })

  it('definePlugin leaves out what the config leaves undefined and fills the three defaults', () => {
    const { manifest, modules, pack } = definePlugin({
      id: 'acme.bare',
      name: 'Bare',
      version: '1.0.0',
      permissions: [],
      description: undefined,
      keywords: undefined,
    })
    expect(manifest).toStrictEqual({
      id: 'acme.bare',
      name: 'Bare',
      version: '1.0.0',
      permissions: [],
      apiVersion: 1,
      resources: [],
      adminPages: [],
    })
    expect(modules).toEqual([])
    expect(pack).toBeNull()
  })

  it('parsePluginManifest returns every field of an installed manifest unchanged', () => {
    const parsed = parsePluginManifest(installed)
    for (const key of Object.keys(PluginManifestSchema.properties) as Array<keyof PluginManifest>) {
      if (key === 'adminPages') continue
      expect(parsed[key]).toEqual(installed[key] as PluginManifest[typeof key])
    }
    // Admin pages come back as declared, plus the route the host derives.
    expect(parsed.adminPages).toEqual(file.adminPages.map((page) => ({
      ...page,
      route: `/admin/plugins/acme.full/${page.id}`,
    })))
    // The allowlist a gated fetch is checked against: once lost by a
    // field-by-field copy, which turned every outbound call into a refusal.
    expect(parsed.networkAllowedHosts).toEqual(['api.acme.test', '*.acme.test'])
  })

  it('parsePluginManifest leaves its input untouched and omits absent optional fields', () => {
    const input = { id: 'acme.bare', name: 'Bare', version: '1.0.0', apiVersion: 1 }
    const snapshot = structuredClone(input)
    const parsed = parsePluginManifest(input)
    expect(input).toStrictEqual(snapshot)
    expect(parsed).toStrictEqual({ ...input, permissions: [], resources: [], adminPages: [] })
  })

  it('parsePluginManifest still drops a key the schema does not know', () => {
    const parsed = parsePluginManifest({ ...installed, notAManifestField: true })
    expect(parsed).not.toHaveProperty('notAManifestField')
  })
})
