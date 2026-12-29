import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import type { SiteShell } from '@core/page-tree'
import { normalizeSiteRuntimeConfig } from '@core/site-runtime'
import type { SiteDependencyLock } from '@core/site-runtime'
import '@modules/base'
import {
  assertInstalledFromRegistry,
  ensureRuntimeDependencyCache,
  nodeModulesDirForHash,
  sentinelPathForHash,
} from '../../../server/publish/runtime/dependencyCache'
import { tryServeRuntimePackage } from '../../../server/publish/runtime/packageServer'
import { authorizeImportedDependencyLock } from '../../../server/handlers/cms/import'
import { validateSiteWriteDiff } from '../../../server/writePolicy/siteDiff'
import { createCapabilityTestHarness, readJson } from '../helpers/capabilityHarness'
import { makeSite } from '../publisher/helpers'

const CANARY = 'canary-outside-the-cache-0123456789'
const HASH = 'a'.repeat(24)

function lockWith(name: string, version: string): SiteDependencyLock {
  return {
    version: 1,
    updatedAt: 1,
    packages: { [name]: { name, requested: version, version, resolvedAt: 1 } },
  }
}

let cacheRoot = ''
let outsideDir = ''
let previousCacheDir: string | undefined

beforeEach(async () => {
  cacheRoot = await realpath(await mkdtemp(join(tmpdir(), 'instatic-lock-safety-cache-')))
  outsideDir = await realpath(await mkdtemp(join(tmpdir(), 'instatic-lock-safety-outside-')))
  await writeFile(join(outsideDir, 'package.json'), JSON.stringify({ name: 'leak' }), 'utf8')
  await writeFile(join(outsideDir, 'fake.env'), `SECRET=${CANARY}\n`, 'utf8')
  previousCacheDir = process.env.RUNTIME_CACHE_DIR
  process.env.RUNTIME_CACHE_DIR = cacheRoot
})

afterEach(async () => {
  if (previousCacheDir === undefined) delete process.env.RUNTIME_CACHE_DIR
  else process.env.RUNTIME_CACHE_DIR = previousCacheDir
  await rm(cacheRoot, { recursive: true, force: true })
  await rm(outsideDir, { recursive: true, force: true })
})

describe('runtime dependency lock is installable only as exact registry versions', () => {
  const refused: Array<[label: string, name: string, version: string]> = [
    ['a file: folder', 'leak', 'file:/etc'],
    ['a link: folder', 'leak', 'link:/etc'],
    ['an http address', 'leak', 'http://127.0.0.1:9/evil.tgz'],
    ['an https address', 'leak', 'https://example.com/evil.tgz'],
    ['a git address', 'leak', 'git+https://example.com/evil.git'],
    ['a workspace reference', 'leak', 'workspace:*'],
    ['an npm alias', 'leak', 'npm:other@1.0.0'],
    ['a range', 'leak', '^1.0.0'],
    ['a dist-tag', 'leak', 'latest'],
    ['a path as the package name', '../leak', '1.0.0'],
  ]

  for (const [label, name, version] of refused) {
    it(`refuses ${label} before running an install`, async () => {
      let installs = 0
      await expect(ensureRuntimeDependencyCache(lockWith(name, version), {
        cacheRoot,
        runInstall: async () => { installs += 1 },
      })).rejects.toThrow('[runtime dependency cache]')
      expect(installs).toBe(0)
      expect(existsSync(join(cacheRoot, 'deps'))).toBe(false)
    })
  }

  it('refuses a lock entry that has no name', async () => {
    let installs = 0
    const lock = {
      version: 1,
      updatedAt: 1,
      packages: { nameless: { requested: '1.0.0', version: '1.0.0', resolvedAt: 1 } },
    } as unknown as SiteDependencyLock

    await expect(ensureRuntimeDependencyCache(lock, {
      cacheRoot,
      runInstall: async () => { installs += 1 },
    })).rejects.toThrow('[runtime dependency cache]')
    expect(installs).toBe(0)
  })

  const REGISTRY = 'https://registry.npmjs.org'
  const HASH512 = 'sha512-0000'

  async function checkLockfile(packages: Record<string, unknown[]>, workspaces: Record<string, unknown> = { '': {} }) {
    // Written the way bun writes it: JSON with trailing commas.
    const body = `{\n  "lockfileVersion": 2,\n  "workspaces": ${JSON.stringify(workspaces)},\n  "packages": {\n${
      Object.entries(packages).map(([key, entry]) => `    ${JSON.stringify(key)}: ${JSON.stringify(entry)},\n`).join('')
    }  },\n}\n`
    await writeFile(join(outsideDir, 'bun.lock'), body, 'utf8')
    return assertInstalledFromRegistry(outsideDir, REGISTRY)
  }

  it('accepts an install in which every package is a registry version', async () => {
    await checkLockfile({
      top: ['top@1.0.0', '', { dependencies: { sub: '^2.0.0', alias: 'npm:other@^4.0.0' } }, HASH512],
      sub: ['sub@2.3.4', '', {}, HASH512],
      alias: ['other@4.1.0-beta.2', '', {}, HASH512],
      '@scope/pkg': ['@scope/pkg@0.2.12', `${REGISTRY}/@scope/pkg/-/pkg-0.2.12.tgz`, {}, HASH512],
      'top/nested': ['nested@1.0.0', '', {}, HASH512],
    })
  })

  const foreignEntries: Array<[label: string, entry: unknown[]]> = [
    ['a local git repository', ['leak@git+file:///srv/app#0123abc', { dependencies: {} }, '0123abc']],
    ['a remote git repository', ['leak@git+https://example.com/repo.git#0123abc', {}, '0123abc']],
    ['a GitHub shorthand', ['leak@github:someuser/somerepo#0123abc', {}, '0123abc']],
    ['a tarball URL', ['leak@http://127.0.0.1:9/evil.tgz', {}]],
    ['a local tarball', ['leak@sub.tgz', {}]],
    ['a folder', ['leak@file:../outside', {}]],
    ['a link', ['leak@link:../outside', {}]],
    ['a workspace reference', ['leak@workspace:packages/leak', {}]],
    ['a registry package whose tarball is on another host', ['leak@1.0.0', 'https://example.com/leak-1.0.0.tgz', {}, HASH512]],
    ['a registry package whose tarball field is not a URL', ['leak@1.0.0', '../leak.tgz', {}, HASH512]],
    ['an entry without a version', ['leak', '', {}, HASH512]],
    ['an entry that is not a package id', [42, '', {}, HASH512]],
  ]

  for (const [label, entry] of foreignEntries) {
    it(`refuses an install that resolved ${label}`, async () => {
      await expect(checkLockfile({
        top: ['top@1.0.0', '', { dependencies: { leak: '*' } }, HASH512],
        leak: entry,
      })).rejects.toThrow('leak did not come from the registry')
    })
  }

  it('refuses an install that resolved a workspace package', async () => {
    await expect(checkLockfile(
      { top: ['top@1.0.0', '', {}, HASH512] },
      { '': {}, 'packages/leak': { name: 'leak' } },
    )).rejects.toThrow('workspace package')
  })

  it('refuses an install that left no lockfile, or one that cannot be read', async () => {
    await rm(join(outsideDir, 'bun.lock'), { force: true })
    await expect(assertInstalledFromRegistry(outsideDir, REGISTRY)).rejects.toThrow('no lockfile')

    await writeFile(join(outsideDir, 'bun.lock'), 'not a lockfile', 'utf8')
    await expect(assertInstalledFromRegistry(outsideDir, REGISTRY)).rejects.toThrow('unreadable lockfile')

    await writeFile(join(outsideDir, 'bun.lock'), '{ "packages": [] }', 'utf8')
    await expect(assertInstalledFromRegistry(outsideDir, REGISTRY)).rejects.toThrow('unreadable lockfile')
  })

  it('asks for runtime.dependencies to save a changed lock over HTTP, and ignores lock timestamps', () => {
    const lockOf = (version: string, at: number) => ({
      version: 1 as const,
      updatedAt: at,
      packages: { nanoid: { name: 'nanoid', requested: version, version, resolvedAt: at } },
    })
    const shell = (lock: ReturnType<typeof lockOf> | undefined) => {
      const { pages: _pages, ...rest } = makeSite({
        runtime: { ...normalizeSiteRuntimeConfig({}), ...(lock ? { dependencyLock: lock } : {}) },
      })
      return rest
    }
    const full = ['site.structure.edit', 'site.content.edit', 'site.style.edit'] as const

    expect(() => validateSiteWriteDiff(shell(lockOf('5.0.7', 1)), shell(lockOf('5.0.8', 2)), [...full]))
      .toThrow('forbidden dependencies change')
    expect(() => validateSiteWriteDiff(shell(undefined), shell(lockOf('5.0.7', 1)), [...full]))
      .toThrow('forbidden dependencies change')
    expect(() => validateSiteWriteDiff(null, shell(lockOf('5.0.7', 1)), [...full]))
      .toThrow('forbidden dependencies change')
    expect(() => validateSiteWriteDiff(shell(lockOf('5.0.7', 1)), shell(undefined), [...full]))
      .toThrow('forbidden dependencies change')

    const renamed = lockOf('5.0.7', 1)
    renamed.packages.nanoid.name = 'another-package'
    expect(() => validateSiteWriteDiff(shell(lockOf('5.0.7', 1)), shell(renamed), [...full]))
      .toThrow('forbidden dependencies change')

    validateSiteWriteDiff(shell(lockOf('5.0.7', 1)), shell(lockOf('5.0.7', 9)), [...full])
    validateSiteWriteDiff(shell(lockOf('5.0.7', 1)), shell(lockOf('5.0.8', 2)), [...full, 'runtime.dependencies'])
  })

  it('asks for runtime.dependencies to import a bundle that locks packages', () => {
    const user = (capabilities: string[]) => ({ capabilities }) as unknown as Parameters<typeof authorizeImportedDependencyLock>[0]
    const locked = makeSite({
      runtime: {
        ...normalizeSiteRuntimeConfig({}),
        dependencyLock: { version: 1, updatedAt: 1, packages: { nanoid: { name: 'nanoid', requested: '5.0.7', version: '5.0.7', resolvedAt: 1 } } },
      },
    })

    expect(authorizeImportedDependencyLock(user(['data.import', 'site.structure.edit']), { site: locked })?.status).toBe(403)
    expect(authorizeImportedDependencyLock(user(['data.import', 'runtime.dependencies']), { site: locked })).toBeNull()
    expect(authorizeImportedDependencyLock(user(['data.import']), { site: makeSite({}) })).toBeNull()
    expect(authorizeImportedDependencyLock(user(['data.import']), {})).toBeNull()
  })

  it('drops lock entries that are not exact versions when a site is read', () => {
    const runtime = normalizeSiteRuntimeConfig({
      dependencyLock: {
        version: 1,
        updatedAt: 1,
        packages: {
          kept: { name: 'kept', requested: '^1.2.0', version: '1.2.3-beta.1', resolvedAt: 1 },
          leak: { name: 'leak', requested: 'file:/etc', version: 'file:/etc', resolvedAt: 1 },
          remote: { name: 'remote', requested: '1', version: 'https://example.com/x.tgz', resolvedAt: 1 },
        },
      },
    })

    expect(Object.keys(runtime.dependencyLock.packages)).toEqual(['kept'])
  })
})

describe('runtime package server reads only real files of the cache entry', () => {
  async function serve(path: string): Promise<Response | null> {
    return tryServeRuntimePackage(
      new Request(`http://localhost${path}`),
      path,
      async () => false,
    )
  }

  it('answers 404 for a package folder that is a link to a folder outside the cache', async () => {
    const nodeModulesDir = nodeModulesDirForHash(HASH)
    await mkdir(nodeModulesDir, { recursive: true })
    await symlink(outsideDir, join(nodeModulesDir, 'leak'), 'dir')
    await writeFile(sentinelPathForHash(HASH), '{}', 'utf8')

    const response = await serve(`/_instatic/runtime/cache/${HASH}/leak/fake.env`)

    expect(response?.status).toBe(404)
    expect(await response?.text()).not.toContain(CANARY)
  })

  it('answers 404 for a file that is a link to a file outside the cache', async () => {
    const packageDir = join(nodeModulesDir(), 'pkg')
    await mkdir(packageDir, { recursive: true })
    await symlink(join(outsideDir, 'fake.env'), join(packageDir, 'index.js'), 'file')
    await writeFile(sentinelPathForHash(HASH), '{}', 'utf8')

    const response = await serve(`/_instatic/runtime/cache/${HASH}/pkg/index.js`)

    expect(response?.status).toBe(404)
  })

  it('still serves a real file of an installed package', async () => {
    const packageDir = join(nodeModulesDir(), 'pkg')
    await mkdir(packageDir, { recursive: true })
    await writeFile(join(packageDir, 'index.js'), 'export default 1', 'utf8')
    await writeFile(sentinelPathForHash(HASH), '{}', 'utf8')

    const response = await serve(`/_instatic/runtime/cache/${HASH}/pkg/index.js`)

    expect(response?.status).toBe(200)
    expect(response?.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
  })

  function nodeModulesDir(): string {
    return nodeModulesDirForHash(HASH)
  }
})

describe('runtime preview and validation for a caller who cannot manage dependencies', () => {
  const page = {
    id: 'page_1',
    title: 'Home',
    slug: 'index',
    rootNodeId: 'root',
    nodes: {
      root: { id: 'root', moduleId: 'base.body', props: {}, breakpointOverrides: {}, children: [] },
    },
  }

  async function clientDraft(script: string, lock: SiteDependencyLock) {
    const harness = await createCapabilityTestHarness()
    const client = await harness.createRoleUser({
      name: 'Copy editor',
      slug: 'copy-editor',
      capabilities: ['dashboard.read', 'site.read', 'site.content.edit'],
    })
    const { site } = await readJson<{ site: SiteShell }>(
      await harness.cms('/admin/api/cms/site', { cookie: client.cookie }),
    )
    const draft = {
      ...site,
      pages: [page],
      visualComponents: [],
      files: [
        { id: 'f1', path: 'assets/js/main.js', type: 'script' as const, content: script, createdAt: 1, updatedAt: 1 },
      ],
      runtime: {
        ...normalizeSiteRuntimeConfig({ scripts: { f1: { runInCanvas: true, placement: 'body-end' } } }),
        dependencyLock: lock,
      },
    }
    return { harness, client, draft }
  }

  it('does not return a server file that a posted script imports', async () => {
    const { harness, client, draft } = await clientDraft(
      `import d from ${JSON.stringify(join(outsideDir, 'fake.env'))} with { type: 'text' }; console.info(d)`,
      { version: 1, updatedAt: 0, packages: {} },
    )
    try {
      const response = await harness.cms('/admin/api/cms/runtime/preview', {
        method: 'POST',
        cookie: client.cookie,
        json: { pageId: 'page_1', site: draft },
      })

      expect(response.status).toBe(200)
      const text = await response.text()
      expect(text).not.toContain(CANARY)
      expect(text).toContain('runtime-bundle-error')
    } finally {
      await harness.cleanup()
    }
  }, 15_000)

  for (const route of ['preview', 'validate'] as const) {
    it(`builds against the saved lock, not the posted one, on ${route}`, async () => {
      const { harness, client, draft } = await clientDraft(
        `console.info('no packages')`,
        lockWith('instatic-test-never-installed', '1.0.0'),
      )
      try {
        const response = await harness.cms(`/admin/api/cms/runtime/${route}`, {
          method: 'POST',
          cookie: client.cookie,
          json: { pageId: 'page_1', site: draft },
        })

        expect(response.status).toBe(200)
        // The saved site locks no packages, so nothing is installed.
        expect(existsSync(join(cacheRoot, 'deps'))).toBe(false)
      } finally {
        await harness.cleanup()
      }
    }, 15_000)
  }
})
