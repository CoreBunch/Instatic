import { chmod } from 'node:fs/promises'
import { join } from 'node:path'
import { checkResponse } from '../tools/server-cli/src/contract'
import { nativeArtifacts } from './lib/nativeArtifacts'

const version = Bun.argv[2] ?? ''
const { cli } = nativeArtifacts(version)
const dir = '.tmp/server-artifacts'
const target = cli.binaries.find(({ arch }) => arch === process.arch)
if (!target) throw new Error('Unsupported CLI target')
const binary = join(dir, target.name)

function run(...args: string[]) {
  const result = Bun.spawnSync(args, { stderr: 'inherit' })
  if (!result.success) throw new Error('CLI smoke check failed for ' + args[0])
  return result.stdout.toString().trim()
}

run('bash', '-n', join(dir, cli.installer.name))
// Actions artifact downloads do not preserve execute permissions.
await chmod(binary, 0o755)
if (run(binary, 'cli-version') !== version) throw new Error('Wrong CLI version')
const report = checkResponse(JSON.parse(run(binary, 'inspect', '--json')))
if (!report.ok || report.host.arch !== process.arch) throw new Error('Unexpected CLI host inspection')
