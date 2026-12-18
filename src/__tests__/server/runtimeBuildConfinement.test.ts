import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import type { SiteDocument } from '@core/page-tree'
import { normalizeSiteRuntimeConfig } from '@core/site-runtime'
import { buildSiteRuntimeScripts } from '../../../server/publish/runtime/bundleScripts'
import { makePage, makeSite } from '../publisher/helpers'

const CANARY = 'canary-outside-the-site-0123456789'

const page = makePage({
  root: { moduleId: 'base.body', props: {}, children: [] },
})

let outsideDir = ''

beforeAll(async () => {
  outsideDir = await realpath(await mkdtemp(join(tmpdir(), 'instatic-confinement-')))
  await writeFile(join(outsideDir, 'fake.env'), `SECRET=${CANARY}\n`, 'utf8')
  await writeFile(join(outsideDir, 'data.json'), JSON.stringify({ secret: CANARY }), 'utf8')
  await writeFile(join(outsideDir, 'module.js'), `export default '${CANARY}'`, 'utf8')
  await writeFile(
    join(outsideDir, 'leak.map'),
    JSON.stringify({ version: 3, sources: ['leak.ts'], sourcesContent: [CANARY], mappings: 'AAAA' }),
    'utf8',
  )
})

afterAll(async () => {
  await rm(outsideDir, { recursive: true, force: true })
})

function siteWithEntry(content: string, extraFiles: SiteDocument['files'] = []): SiteDocument {
  return makeSite({
    pages: [page],
    files: [
      { id: 'entry', path: 'src/scripts/entry.js', type: 'script', content, createdAt: 1, updatedAt: 1 },
      ...extraFiles,
    ],
    packageJson: { dependencies: {}, devDependencies: {} },
    runtime: normalizeSiteRuntimeConfig({ scripts: { entry: { placement: 'head' } } }),
  })
}

async function build(site: SiteDocument, options: { nodeModulesDir?: string } = {}) {
  return buildSiteRuntimeScripts({
    site,
    page,
    // The canvas target is the one that inlines source maps.
    target: 'canvas',
    assetBasePath: '/_instatic/preview/runtime/',
    ...(options.nodeModulesDir ? { dependencyNodeModulesDir: options.nodeModulesDir } : {}),
  })
}

/** Everything a caller gets back: built files, their decoded inline source maps, and diagnostics. */
function builtText(result: Awaited<ReturnType<typeof build>>): string {
  const decodedMaps = result.files.flatMap((file) =>
    [...file.content.matchAll(/sourceMappingURL=data:application\/json;base64,([A-Za-z0-9+/=]+)/g)]
      .map((match) => Buffer.from(match[1], 'base64').toString('utf8')))
  return [
    ...result.files.map((file) => file.content),
    ...result.files.map((file) => Buffer.from(file.bytes).toString('utf8')),
    ...decodedMaps,
    ...result.diagnostics.map((diagnostic) => diagnostic.message),
  ].join('\n')
}

function inlineMapComment(map: unknown, encoding: 'base64' | 'url' = 'base64'): string {
  const json = JSON.stringify(map)
  return encoding === 'base64'
    ? `sourceMappingURL=data:application/json;base64,${Buffer.from(json).toString('base64')}`
    : `sourceMappingURL=data:application/json,${encodeURIComponent(json)}`
}

describe('site runtime build stays inside the site workspace', () => {
  it('refuses an absolute import of a server file', async () => {
    const result = await build(siteWithEntry(
      `import data from ${JSON.stringify(join(outsideDir, 'data.json'))}; console.info(data)`,
    ))

    expect(builtText(result)).not.toContain(CANARY)
    expect(result.files).toEqual([])
    expect(result.diagnostics.some((diagnostic) => diagnostic.severity === 'error')).toBe(true)
  })

  it('refuses a text import attribute on a server file', async () => {
    const result = await build(siteWithEntry(
      `import data from ${JSON.stringify(join(outsideDir, 'fake.env'))} with { type: 'text' }; console.info(data)`,
    ))

    expect(builtText(result)).not.toContain(CANARY)
    expect(result.files).toEqual([])
  })

  it('refuses a relative import that climbs out of the workspace', async () => {
    const climb = '../'.repeat(24)
    const result = await build(siteWithEntry(
      `import data from ${JSON.stringify(`${climb}${outsideDir.replace(/^\//, '')}/module.js`)}; console.info(data)`,
    ))

    expect(builtText(result)).not.toContain(CANARY)
    expect(result.files).toEqual([])
  })

  it('refuses a dynamic import of a server file', async () => {
    const result = await build(siteWithEntry(
      `import(${JSON.stringify(join(outsideDir, 'module.js'))}).then(console.info)`,
    ))

    expect(builtText(result)).not.toContain(CANARY)
    expect(result.files).toEqual([])
  })

  it('refuses a package that is a link to a folder outside the dependency cache', async () => {
    const cacheDir = await realpath(await mkdtemp(join(tmpdir(), 'instatic-confinement-cache-')))
    try {
      const nodeModulesDir = join(cacheDir, 'node_modules')
      await mkdir(nodeModulesDir, { recursive: true })
      await writeFile(join(outsideDir, 'package.json'), JSON.stringify({ name: 'leak', main: 'module.js' }), 'utf8')
      await symlink(outsideDir, join(nodeModulesDir, 'leak'), 'dir')

      const site = siteWithEntry(`import data from 'leak'; console.info(data)`)
      const result = await build(
        { ...site, packageJson: { dependencies: { leak: '1.0.0' }, devDependencies: {} } },
        { nodeModulesDir },
      )

      expect(builtText(result)).not.toContain(CANARY)
      expect(result.files).toEqual([])
    } finally {
      await rm(cacheDir, { recursive: true, force: true })
    }
  })

  it('does not follow a source map link to a server file', async () => {
    const result = await build(siteWithEntry(
      `console.info('linked')\n//# sourceMappingURL=${join(outsideDir, 'leak.map')}\n`,
    ))

    expect(builtText(result)).not.toContain(CANARY)
    expect(result.files.length).toBeGreaterThan(0)
  })

  const inlineMaps: Array<[label: string, comment: () => string]> = [
    ['an absolute source', () => `//# ${inlineMapComment({ version: 3, sources: [join(outsideDir, 'fake.env')], mappings: 'AAAA' })}`],
    ['a file: source', () => `//# ${inlineMapComment({ version: 3, sources: [`file://${join(outsideDir, 'fake.env')}`], mappings: 'AAAA' })}`],
    ['a climbing relative source', () => `//# ${inlineMapComment({ version: 3, sources: [`${'../'.repeat(24)}${outsideDir.replace(/^\//, '')}/fake.env`], mappings: 'AAAA' })}`],
    ['a null sourcesContent entry', () => `//# ${inlineMapComment({ version: 3, sources: [join(outsideDir, 'fake.env')], sourcesContent: [null], mappings: 'AAAA' })}`],
    ['an index map', () => `//# ${inlineMapComment({ version: 3, sections: [{ offset: { line: 0, column: 0 }, map: { version: 3, sources: [join(outsideDir, 'fake.env')], mappings: 'AAAA' } }] })}`],
    ['a url-encoded data map', () => `//# ${inlineMapComment({ version: 3, sources: [join(outsideDir, 'fake.env')], mappings: 'AAAA' }, 'url')}`],
    ['the older @ comment form', () => `//@ ${inlineMapComment({ version: 3, sources: [join(outsideDir, 'fake.env')], mappings: 'AAAA' })}`],
    ['a comment with no space after the marker', () => `//#${inlineMapComment({ version: 3, sources: [join(outsideDir, 'fake.env')], mappings: 'AAAA' })}`],
    ['a comment with a tab after the marker', () => `//#\t${inlineMapComment({ version: 3, sources: [join(outsideDir, 'fake.env')], mappings: 'AAAA' })}`],
    ['a block comment', () => `/*# ${inlineMapComment({ version: 3, sources: [join(outsideDir, 'fake.env')], mappings: 'AAAA' })} */`],
  ]

  for (const [label, comment] of inlineMaps) {
    it(`does not read the sources of an inline source map with ${label}`, async () => {
      const result = await build(siteWithEntry(`export const a = 1\nconsole.info(a)\n${comment()}\n`))

      expect(builtText(result)).not.toContain(CANARY)
      expect(result.files.length).toBeGreaterThan(0)
    })
  }

  it('does not read the sources of an inline source map in an imported stylesheet', async () => {
    const result = await build(siteWithEntry(`import './style.css'`, [
      {
        id: 'style',
        path: 'src/scripts/style.css',
        type: 'script',
        content: `.a { color: red }\n/*# ${inlineMapComment({ version: 3, sources: [join(outsideDir, 'fake.env')], mappings: 'AAAA' })} */\n`,
        createdAt: 1,
        updatedAt: 1,
      },
    ]))

    expect(builtText(result)).not.toContain(CANARY)
  })

  it('does not read the sources of an inline source map inside a package', async () => {
    const cacheDir = await realpath(await mkdtemp(join(tmpdir(), 'instatic-confinement-cache-')))
    try {
      const packageDir = join(cacheDir, 'node_modules', 'mapped')
      await mkdir(packageDir, { recursive: true })
      await writeFile(join(packageDir, 'package.json'), JSON.stringify({ name: 'mapped', main: 'index.js' }), 'utf8')
      await writeFile(
        join(packageDir, 'index.js'),
        `export default 1\n//# ${inlineMapComment({ version: 3, sources: [join(outsideDir, 'fake.env')], mappings: 'AAAA' })}\n`,
        'utf8',
      )

      const site = siteWithEntry(`import value from 'mapped'; console.info(value)`)
      const result = await build(
        { ...site, packageJson: { dependencies: { mapped: '1.0.0' }, devDependencies: {} } },
        { nodeModulesDir: join(cacheDir, 'node_modules') },
      )

      expect(builtText(result)).not.toContain(CANARY)
      expect(result.files.length).toBeGreaterThan(0)
    } finally {
      await rm(cacheDir, { recursive: true, force: true })
    }
  })

  it('gives the same answer for an outside path whether or not the file exists', async () => {
    const existing = await build(siteWithEntry(`import d from ${JSON.stringify(join(outsideDir, 'module.js'))}; console.info(d)`))
    const missing = await build(siteWithEntry(`import d from ${JSON.stringify(join(outsideDir, 'not-there.js'))}; console.info(d)`))

    const shape = (result: Awaited<ReturnType<typeof build>>) =>
      result.diagnostics.map((diagnostic) => diagnostic.message.replace(/"[^"]*"/, '"<path>"'))
    expect(shape(existing)).toEqual(shape(missing))
    expect(shape(existing).length).toBeGreaterThan(0)
  })

  it('gives the same answer for a climbing package-style or stylesheet path whether or not the file exists', async () => {
    const climb = `${'../'.repeat(24)}${outsideDir.replace(/^\//, '')}`
    const shape = async (script: string, extraFiles: SiteDocument['files'] = []) => {
      const result = await build(siteWithEntry(script, extraFiles))
      return {
        files: result.files.length,
        messages: result.diagnostics.map((diagnostic) => diagnostic.message.replace(/"[^"]*"/, '"<path>"')),
      }
    }
    const css = (target: string): SiteDocument['files'] => [{
      id: 'style',
      path: 'src/scripts/style.css',
      type: 'script',
      content: `.a { background: url(sub/${climb}/${target}) }`,
      createdAt: 1,
      updatedAt: 1,
    }]

    expect(await shape(`import d from ${JSON.stringify(`pkg/${climb}/module.js`)}; console.info(d)`))
      .toEqual(await shape(`import d from ${JSON.stringify(`pkg/${climb}/not-there.js`)}; console.info(d)`))
    expect(await shape(`import './style.css'`, css('module.js')))
      .toEqual(await shape(`import './style.css'`, css('not-there.js')))
  })

  it('does not let a site file act as bundler configuration', async () => {
    const climb = `${'../'.repeat(24)}${outsideDir.replace(/^\//, '')}`
    const configFiles = (target: string): SiteDocument['files'] => [
      {
        id: 'pkg',
        path: 'src/scripts/package.json',
        type: 'script',
        content: JSON.stringify({ browser: { './inner.js': `./${climb}/${target}` } }),
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'fake-package',
        path: 'node_modules/wspkg/package.json',
        type: 'script',
        content: JSON.stringify({ name: 'wspkg', main: `${climb}/${target}` }),
        createdAt: 1,
        updatedAt: 1,
      },
      { id: 'inner', path: 'src/scripts/inner.js', type: 'script', content: `export default 'inner-file'`, createdAt: 1, updatedAt: 1 },
    ]
    const run = async (target: string) => {
      const result = await build(siteWithEntry(`import inner from './inner.js'; console.info(inner)`, configFiles(target)))
      return { files: result.files.length, diagnostics: result.diagnostics, text: builtText(result) }
    }

    const existing = await run('module.js')
    const missing = await run('not-there.js')
    expect(existing.diagnostics).toEqual([])
    expect(existing.text).toContain('inner-file')
    expect(existing.text).not.toContain(CANARY)
    expect({ files: existing.files, diagnostics: existing.diagnostics })
      .toEqual({ files: missing.files, diagnostics: missing.diagnostics })
  })

  const climbingPatterns: Array<[label: string, script: (dir: string) => string]> = [
    ['a template import', (dir) => `const n = globalThis.x; import(\`./${dir}/a\${n}.conf\`)`],
    ['a template require', (dir) => `const n = globalThis.x; require(\`./${dir}/\${n}\`)`],
    ['a string concatenation', (dir) => `const n = globalThis.x; import('./${dir}/' + n + '.conf')`],
    ['a concatenation split into pieces', (dir) => `const n = globalThis.x; import('.' + '/${dir}/' + n)`],
    ['an escaped path', (dir) => `const n = globalThis.x; import("\\x2e/${dir.replaceAll('..', '\\x2e\\x2e')}/" + n)`],
    ['a comment between import and its argument', (dir) => `const n = globalThis.x; import/* c */(/* d */\`./${dir}/\${n}\`)`],
    ['a climb after the variable part', () => `const n = globalThis.x; import(\`./\${n}/../../../../etc/hosts\`)`],
    ['a comment that holds a closing parenthesis', (dir) => `import(/* ) */ \`./${dir}/\${globalThis.x}\`)`],
    ['a line comment that holds a closing parenthesis', (dir) => `import(// )\n \`./${dir}/\${globalThis.x}.conf\`)`],
    ['a require after a comment', (dir) => `require(/* ) */ "./${dir}/" + globalThis.x + ".conf")`],
    ['an HTML comment after import', (dir) => `import<!-- x\n(\`./${dir}/\${globalThis.x}\`)`],
    ['a call the bundler deletes as dead code', (dir) => `0 && import(\`./${dir}/\${globalThis.x}.conf\`)`],
    ['a call after a return', (dir) => `function f() { return 1; import(\`./${dir}/\${globalThis.x}.conf\`) } f()`],
    ['a right-nested concatenation', (dir) => `import("./." + ("./${dir.slice(3)}/" + globalThis.x + ".conf"))`],
    ['a template with a constant piece', (dir) => `import(\`./.\${"."}/${dir.slice(3)}/\${globalThis.x}.conf\`)`],
    ['a source-phase import', (dir) => `import.source(\`./${dir}/\${globalThis.x}.conf\`)`],
    ['a data URL module', (dir) => `import ${JSON.stringify(`data:text/javascript;base64,${Buffer.from(`import(\`./${dir}/\${globalThis.x}.conf\`)`).toString('base64')}`)}`],
    ['a regular expression ahead of the path', (dir) => `import(/\\)/.test(globalThis.x) ? \`./${dir}/\${globalThis.x}\` : './entry.js')`],
  ]

  it('refuses an import pattern that climbs through a constant the minified build folds in', async () => {
    const climb = `${'../'.repeat(24)}${outsideDir.replace(/^\//, '')}`
    await writeFile(join(outsideDir, 'a.conf'), CANARY, 'utf8')
    const run = (script: string) => buildSiteRuntimeScripts({
      site: siteWithEntry(script),
      page,
      target: 'publish',
      assetBasePath: '/_instatic/runtime/',
    })
    const parts = climb.split('/').map((part) => (part === '..' ? '${d}' : part)).join('/')

    const matching = await run(`const d = '..'; import(\`./${parts}/\${globalThis.x}.conf\`)`)
    const none = await run(`const d = '..'; import(\`./${parts}/nope/\${globalThis.x}.conf\`)`)

    expect(matching.files).toEqual([])
    expect(matching.diagnostics.length).toBeGreaterThan(0)
    expect(none.diagnostics.map((diagnostic) => diagnostic.message))
      .toEqual(matching.diagnostics.map((diagnostic) => diagnostic.message))
  })

  it('treats a script file without an extension like any other script', async () => {
    const climb = `${'../'.repeat(24)}${outsideDir.replace(/^\//, '')}`
    await writeFile(join(outsideDir, 'a.conf'), CANARY, 'utf8')
    const lib = (content: string): SiteDocument['files'] => [
      { id: 'lib', path: 'src/scripts/lib', type: 'script', content, createdAt: 1, updatedAt: 1 },
    ]
    const run = (content: string) => build(siteWithEntry(`import './lib'`, lib(content)))

    const pattern = await run(`import(\`./${climb}/\${globalThis.x}.conf\`)`)
    const patternNone = await run(`import(\`./${climb}/nope/\${globalThis.x}.conf\`)`)
    expect(pattern.files).toEqual([])
    expect(patternNone.diagnostics.map((diagnostic) => diagnostic.message))
      .toEqual(pattern.diagnostics.map((diagnostic) => diagnostic.message))

    const mapped = await run(`console.info('lib')\n//# sourceMappingURL=${join(outsideDir, 'leak.map')}`)
    const mappedNone = await run(`console.info('lib')\n//# sourceMappingURL=${join(outsideDir, 'no-such.map')}`)
    expect(mapped.diagnostics).toEqual([])
    expect(builtText(mapped)).not.toContain(CANARY)
    expect(builtText(mapped)).not.toContain('leak.ts')
    expect(mappedNone.diagnostics).toEqual([])
    expect(mapped.files.length).toBe(mappedNone.files.length)
  })

  for (const name of ['.ts', '.tsx', '.mts', '.cts', '.jsx']) {
    it(`checks a script file named ${name} with the loader the build uses`, async () => {
      const climb = `${'../'.repeat(24)}${outsideDir.replace(/^\//, '')}`
      await writeFile(join(outsideDir, 'a.conf'), CANARY, 'utf8')
      const run = (dir: string) => build(siteWithEntry(`import './${name}'`, [{
        id: 'dotfile',
        path: `src/scripts/${name}`,
        type: 'script',
        content: `const n: string = globalThis.q; interface X { a: number }\nimport(\`./${dir}/\${n}.conf\`)`,
        createdAt: 1,
        updatedAt: 1,
      }]))

      const matching = await run(climb)
      const none = await run(`${climb}/nope`)

      expect(matching.files).toEqual([])
      expect(none.files).toEqual([])
      expect(builtText(none)).not.toContain(outsideDir)
      expect(none.diagnostics.map((diagnostic) => diagnostic.message.replaceAll('/nope', '')))
        .toEqual(matching.diagnostics.map((diagnostic) => diagnostic.message))
    })
  }

  it('still bundles a package that switches a module off for browsers', async () => {
    const nodeModulesDir = join(outsideDir, 'browser-false', 'node_modules')
    await mkdir(join(nodeModulesDir, 'nodeish'), { recursive: true })
    await writeFile(
      join(nodeModulesDir, 'nodeish', 'package.json'),
      JSON.stringify({ name: 'nodeish', version: '1.0.0', main: 'index.js', browser: { fs: false } }),
      'utf8',
    )
    await writeFile(
      join(nodeModulesDir, 'nodeish', 'index.js'),
      `import fs from 'fs'; export default typeof fs === 'object' ? 'nodeish-loaded' : 'nodeish-other'`,
      'utf8',
    )

    for (const target of ['canvas', 'publish'] as const) {
      const result = await buildSiteRuntimeScripts({
        site: {
          ...siteWithEntry(`import value from 'nodeish'; console.info(value)`),
          packageJson: { dependencies: { nodeish: '1.0.0' }, devDependencies: {} },
        },
        page,
        target,
        assetBasePath: '/_instatic/preview/runtime/',
        dependencyNodeModulesDir: nodeModulesDir,
      })

      expect(result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([])
      expect(result.files[0]?.content).toContain('nodeish-loaded')
    }
  })

  for (const [label, script] of climbingPatterns) {
    it(`refuses an import pattern that climbs, written as ${label}`, async () => {
      const climb = `${'../'.repeat(24)}${outsideDir.replace(/^\//, '')}`.replace(/^\.\.\//, '..' + '/')
      await writeFile(join(outsideDir, 'a.conf'), CANARY, 'utf8')
      await writeFile(join(outsideDir, 'ab.conf'), CANARY, 'utf8')

      const matching = await build(siteWithEntry(script(climb)))
      const none = await build(siteWithEntry(script(`${climb}/no-such-folder`)))

      expect(builtText(matching)).not.toContain(CANARY)
      expect(matching.files).toEqual([])
      expect(matching.diagnostics.length).toBeGreaterThan(0)
      // Same answer whatever is on disk, so nothing can be counted or probed.
      // The data URL case carries its own text in a message, so compare shapes.
      const shape = (result: typeof matching) =>
        result.diagnostics.map((diagnostic) => diagnostic.message.replace(/data:[A-Za-z0-9+/=;,:]+/g, 'data:…'))
      expect(shape(none)).toEqual(shape(matching))
    })
  }

  it('still bundles an import pattern that stays beside the importing file', async () => {
    const result = await build(siteWithEntry(
      `const n = globalThis.x; import(\`./pages/\${n}.js\`).then(console.info)`,
      [
        { id: 'p1', path: 'src/scripts/pages/one.js', type: 'script', content: `export default 'page-one'`, createdAt: 1, updatedAt: 1 },
        { id: 'p2', path: 'src/scripts/pages/two.js', type: 'script', content: `export default 'page-two'`, createdAt: 1, updatedAt: 1 },
      ],
    ))

    expect(result.diagnostics).toEqual([])
    expect(builtText(result)).toContain('page-one')
    expect(builtText(result)).toContain('page-two')
  })

  it('leaves a string that looks like an inline source map as the author wrote it', async () => {
    const fakes = [
      'sourceMappingURL=data:application/json;base64,e30=',
      `sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify({ version: 3, sources: [], mappings: '' })).toString('base64')}`,
      `sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify({ version: 3, sources: ['nope.js'], sourcesContent: ['hello'], mappings: '' })).toString('base64')}`,
    ]
    for (const fake of fakes) {
      for (const target of ['canvas', 'publish'] as const) {
        const result = await buildSiteRuntimeScripts({
          site: siteWithEntry(`const marker = ${JSON.stringify(fake)}; console.info(marker, 'authored-line')`),
          page,
          target,
          assetBasePath: '/_instatic/preview/runtime/',
        })

        expect(result.diagnostics).toEqual([])
        expect(result.files[0]?.content).toContain(fake)
        expect(Buffer.from(result.files[0]?.bytes ?? []).toString('utf8')).toBe(result.files[0]?.content)
      }
    }
  })

  it('leaves a string that mentions sourceMappingURL as the author wrote it', async () => {
    const result = await build(siteWithEntry(`console.info("see sourceMappingURL=foo.map for details")`))

    expect(result.diagnostics).toEqual([])
    expect(result.files[0]?.content).toContain('see sourceMappingURL=foo.map for details')
  })

  it('still scopes the class names of a CSS module', async () => {
    const result = await build(siteWithEntry(`import styles from './card.module.css'; console.info(styles.card)`, [
      {
        id: 'card',
        path: 'src/scripts/card.module.css',
        type: 'script',
        content: `.card { color: red }\n/*# sourceMappingURL=card.module.css.map */\n`,
        createdAt: 1,
        updatedAt: 1,
      },
    ]))

    expect(result.diagnostics).toEqual([])
    expect(builtText(result)).toMatch(/card: "card_card/)
  })

  it('keeps the author\'s own files in the canvas source map', async () => {
    const result = await build(siteWithEntry(`console.info('authored-marker-line')`))
    const maps = [...(result.files[0]?.content ?? '').matchAll(/sourceMappingURL=data:application\/json;base64,([A-Za-z0-9+/=]+)/g)]

    expect(maps).toHaveLength(1)
    const map = JSON.parse(Buffer.from(maps[0][1], 'base64').toString('utf8')) as { sources: string[]; sourcesContent: string[] }
    expect(map.sources.some((source) => source.endsWith('src/scripts/entry.js'))).toBe(true)
    expect(map.sourcesContent.join('\n')).toContain('authored-marker-line')
  })

  it('does not read a tsconfig that a site script file provides', async () => {
    const result = await build(siteWithEntry(`console.info('configured')`, [
      {
        id: 'tsconfig',
        path: 'tsconfig.json',
        type: 'script',
        content: JSON.stringify({ extends: join(outsideDir, 'data.json') }),
        createdAt: 1,
        updatedAt: 1,
      },
    ]))

    expect(result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([])
    expect(result.files.length).toBeGreaterThan(0)
  })

  it('still bundles imports between the site\'s own script files', async () => {
    const result = await build(siteWithEntry(`import { message } from './message'; console.info(message)`, [
      {
        id: 'message',
        path: 'src/scripts/message.js',
        type: 'script',
        content: `export const message = 'inside-the-site'`,
        createdAt: 1,
        updatedAt: 1,
      },
    ]))

    expect(result.diagnostics).toEqual([])
    expect(builtText(result)).toContain('inside-the-site')
  })
})
