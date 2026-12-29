import { constants } from 'node:fs'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { nativeArtifacts, nativeChecksums } from './lib/nativeArtifacts'
import { nativeBuildVersion } from './lib/serverArtifactTargets'

const version = nativeBuildVersion(Bun.argv[2] ?? null)
const { cli } = nativeArtifacts(version)
const source = join(import.meta.dir, '../tools/server-cli')
const output = resolve('.tmp/server-artifacts')
await mkdir(output, { recursive: true })
await copyFile(join(source, 'install.sh'), join(output, cli.installer.name), constants.COPYFILE_EXCL)
for (const { arch, name } of cli.binaries) {
  const result = Bun.spawnSync([
    process.execPath, 'build', 'src/cli.ts', '--compile',
    '--define', 'INSTATIC_CLI_RELEASE=' + JSON.stringify(version),
    '--target=bun-linux-' + arch, '--outfile', join(output, name),
  ], { cwd: source, stdout: 'inherit', stderr: 'inherit' })
  if (!result.success) throw new Error('CLI build failed for ' + arch)
}
await writeFile(join(output, cli.list), await nativeChecksums(output, cli.files), { flag: 'wx' })
