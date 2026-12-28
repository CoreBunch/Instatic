export const SUPPORTED_TARGETS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'windows-x64'] as const
export type ArtifactTarget = (typeof SUPPORTED_TARGETS)[number]

/** npm platform suffix for `@img/sharp-*` and `@esbuild/*` packages (windows is `win32` there). */
export function npmPlatform(target: ArtifactTarget): string {
  return target === 'windows-x64' ? 'win32-x64' : target
}

function isSupportedTarget(value: string): value is ArtifactTarget {
  return (SUPPORTED_TARGETS as readonly string[]).includes(value)
}

export function hostTarget(platform = process.platform, arch = process.arch): ArtifactTarget {
  const host = `${platform === 'win32' ? 'windows' : platform}-${arch}`
  if (!isSupportedTarget(host)) {
    throw new Error(`Host platform ${host} is not a supported artifact target (${SUPPORTED_TARGETS.join(', ')})`)
  }
  return host
}

export function parseArtifactArgs(args: string[]): { targets: ArtifactTarget[]; version: string | null } {
  const targets: ArtifactTarget[] = []
  let version: string | null = null
  let all = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--all') all = true
    else if (arg === '--version') {
      version = args[++i] ?? null
      if (!version) throw new Error('--version requires a value')
    } else if (isSupportedTarget(arg)) targets.push(arg)
    else throw new Error(`Unknown argument: ${arg}. Targets: ${SUPPORTED_TARGETS.join(', ')}`)
  }
  if (all) return { targets: [...SUPPORTED_TARGETS], version }
  return { targets: targets.length > 0 ? targets : [hostTarget()], version }
}
