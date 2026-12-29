import { expect, test } from 'bun:test'
import { INSTATIC_VERSION } from '../../src/core/version'
import { hostTarget, nativeBuildVersion, npmPlatform, parseArtifactArgs } from './serverArtifactTargets'

test('the CMS and CLI cannot be labeled with a different version from the embedded CMS', () => {
  expect(nativeBuildVersion(null)).toBe(INSTATIC_VERSION)
  expect(nativeBuildVersion('v' + INSTATIC_VERSION)).toBe(INSTATIC_VERSION)
  expect(() => nativeBuildVersion(INSTATIC_VERSION + '-wrong')).toThrow('package.json')
})

test('all releases include both Linux targets alongside the existing Desktop downloads', () => {
  expect(parseArtifactArgs(['--all', '--version', '1.2.3-rc.1'])).toEqual({
    targets: ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'windows-x64'],
    version: '1.2.3-rc.1',
  })
})

test('a single Linux target uses the matching native sharp, libvips and esbuild package suffix', () => {
  for (const arch of ['x64', 'arm64'] as const) {
    const target = hostTarget('linux', arch)
    expect(target).toBe(`linux-${arch}`)
    expect(parseArtifactArgs([target]).targets).toEqual([target])
    expect(npmPlatform(target)).toBe(target)
  }
  expect(npmPlatform(hostTarget('win32', 'x64'))).toBe('win32-x64')
  expect(() => hostTarget('linux', 'arm')).toThrow('not a supported artifact target')
  expect(() => parseArtifactArgs(['linux-amd64'])).toThrow('Unknown argument')
})

test('release waits for both packaged Linux binaries to pass on their native runners', async () => {
  const source = await Bun.file('.github/workflows/release.yml').text()
  const workflow = Bun.YAML.parse(source)
  expect(source.match(/secrets\.SERVER_RELEASE_ED25519_PEM/g)).toHaveLength(1)
  expect(workflow).toMatchObject({
    jobs: {
      'build-server-artifacts': {
        steps: expect.arrayContaining([expect.objectContaining({ run: expect.stringContaining('scripts/build-cli-artifacts.ts') })]),
      },
      'smoke-server-artifacts': {
        needs: 'build-server-artifacts',
        strategy: { matrix: { runner: expect.arrayContaining(['ubuntu-24.04', 'ubuntu-24.04-arm']) } },
        steps: expect.arrayContaining([
          expect.objectContaining({ run: expect.stringContaining('scripts/smoke-server-artifact.ts') }),
          expect.objectContaining({ run: expect.stringContaining('scripts/smoke-cli-artifact.ts') }),
        ]),
      },
      'sign-server-artifacts': {
        needs: 'smoke-server-artifacts',
        environment: 'native-release',
        permissions: { contents: 'read' },
        steps: expect.arrayContaining([expect.objectContaining({
          run: expect.stringContaining('scripts/sign-server-artifacts.ts'),
          env: { SERVER_RELEASE_ED25519_PEM: '${{ secrets.SERVER_RELEASE_ED25519_PEM }}' },
        })]),
      },
      'image-build': { needs: 'sign-server-artifacts' },
      image: { needs: 'image-build' },
      release: {
        needs: 'image',
        steps: expect.arrayContaining([expect.objectContaining({ run: expect.stringContaining('.tmp/server-artifacts/instatic-cli-*') })]),
      },
    },
  })
})
