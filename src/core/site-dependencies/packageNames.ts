/**
 * Package-name validation shared by dependency UI, module manifests, and export.
 * Keeps package manifest writes data-only and safe for the future bridge layer.
 */

const SAFE_PACKAGE_NAME =
  /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/

export function isSafePackageName(name: string): boolean {
  return SAFE_PACKAGE_NAME.test(name)
}

/** A concrete npm version or dist-tag as it may appear in a URL or an OSV query. */
const SAFE_PACKAGE_VERSION = /^[0-9A-Za-z.+-]{1,64}$/

export function isSafePackageVersion(version: string): boolean {
  return SAFE_PACKAGE_VERSION.test(version)
}

/**
 * One exact published version (`1.2.3`, `1.2.3-beta.1`, `1.2.3+build.5`).
 *
 * A dependency lock holds exact versions only. Anything else the package
 * manager accepts in a version slot (`file:`, `link:`, `git+`, `http:`,
 * `workspace:`, a range, a dist-tag) is refused, because the server installs
 * the lock: those forms would make it link host folders into the cache or
 * fetch from an address the lock chose.
 */
const EXACT_PACKAGE_VERSION =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

export function isExactPackageVersion(version: string): boolean {
  return version.length <= 64 && EXACT_PACKAGE_VERSION.test(version)
}
