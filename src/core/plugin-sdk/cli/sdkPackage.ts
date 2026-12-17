/**
 * Facts about the published `@instatic-cms/plugin-sdk` package this CLI ships in.
 *
 * `scripts/build-plugin-sdk-package.ts` replaces `__INSTATIC_SDK_VERSION__`
 * with the package version at bundle time. Run from source inside the
 * Instatic checkout the constant is not defined, and the version is `null`:
 * that is how the CLI tells the two situations apart.
 *
 *   • Packaged (the installed package's bin): the plugin is its own project. It
 *     resolves `@instatic-cms/plugin-sdk` through `node_modules`, so `init`
 *     writes a `package.json` and a `tsconfig.json`.
 *   • From source (the checkout's `instatic-plugin` script): the plugin sits inside the
 *     checkout, whose root `tsconfig.json` maps `@instatic-cms/plugin-sdk` to
 *     `src/core/plugin-sdk`. A scaffold must NOT carry its own
 *     `tsconfig.json` there: Bun reads only the nearest one, which would
 *     hide that mapping.
 */
import { INSTATIC_VERSION } from '@core/version'

declare const __INSTATIC_SDK_VERSION__: string | undefined

export const SDK_PACKAGE_NAME = '@instatic-cms/plugin-sdk'

/** The two modules the editor supplies to plugin code at runtime. */
export const HOST_UI_SPECIFIER = `${SDK_PACKAGE_NAME}/host-ui`
export const HOST_HOOKS_SPECIFIER = `${SDK_PACKAGE_NAME}/host-hooks`

/**
 * What the SDK and the two host modules were called before 1.0. Plugin zips
 * installed on live sites import these names from their editor bundles, so
 * the editor's import map (`index.html`) answers them for good, and the
 * bundler leaves them alone in a plugin whose source still uses them.
 */
export const PRE_1_0_HOST_SPECIFIERS = ['@instatic/plugin-sdk', '@instatic/host-ui', '@instatic/host-hooks'] as const

export const SDK_PACKAGE_VERSION: string | null =
  typeof __INSTATIC_SDK_VERSION__ === 'string' ? __INSTATIC_SDK_VERSION__ : null

/**
 * The Instatic release this SDK belongs to: the package's own version when
 * the CLI runs from the installed package, the checkout's version when it
 * runs from source. The SDK is released with Instatic under one version
 * number, so either way this is the release the plugin is being built with.
 */
export const SDK_HOST_VERSION: string = SDK_PACKAGE_VERSION ?? INSTATIC_VERSION

/**
 * The `minHostVersion` a build writes when the plugin's config states none:
 * the SDK's release as `major.minor.0`, without any pre-release suffix. A
 * plugin built with the 1.3.2 SDK may use anything 1.3 added, and nothing a
 * patch release adds is new surface, so 1.3.0 is the honest floor.
 */
export function defaultMinHostVersion(sdkVersion: string): string {
  const match = /^(\d+)\.(\d+)\.\d+/.exec(sdkVersion)
  if (!match) throw new Error(`Cannot derive minHostVersion from SDK version "${sdkVersion}"`)
  return `${match[1]}.${match[2]}.0`
}

/** File name of the SDK tarball attached to the GitHub release of `version`. */
export function sdkTarballName(version: string): string {
  return `instatic-cms-plugin-sdk-${version}.tgz`
}

/**
 * The dependency specifier a scaffolded plugin uses for the SDK: the tarball
 * attached to the Instatic release of the same version. It installs without
 * a registry and cannot be answered by anyone but this repository's releases.
 */
export function sdkTarballUrl(version: string): string {
  return `https://github.com/CoreBunch/Instatic/releases/download/v${version}/${sdkTarballName(version)}`
}
