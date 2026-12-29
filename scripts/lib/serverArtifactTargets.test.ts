import { expect, test } from 'bun:test'
import { hostTarget, npmPlatform, parseArtifactArgs } from './serverArtifactTargets'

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
  const workflow = Bun.YAML.parse(await Bun.file('.github/workflows/release.yml').text())
  expect(workflow).toMatchObject({
    jobs: {
      'smoke-server-artifacts': {
        needs: 'build-server-artifacts',
        strategy: { matrix: { runner: expect.arrayContaining(['ubuntu-24.04', 'ubuntu-24.04-arm']) } },
        steps: expect.arrayContaining([expect.objectContaining({ run: expect.stringContaining('scripts/smoke-server-artifact.ts') })]),
      },
      'sign-server-artifacts': {
        needs: 'smoke-server-artifacts',
        environment: 'native-release',
        permissions: { contents: 'read' },
        steps: expect.arrayContaining([expect.objectContaining({ run: expect.stringContaining('scripts/sign-server-artifacts.ts') })]),
      },
      'image-build': { needs: 'sign-server-artifacts' },
      image: { needs: 'image-build' },
      release: { needs: 'image' },
    },
  })
})
