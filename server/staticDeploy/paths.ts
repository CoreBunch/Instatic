/** Only controlled, credential-free messages of this type may reach the admin. */
export class ExportError extends Error {}

// Apache can execute a file with multiple extensions, e.g. image.php.jpg.
const UNSAFE_EXTENSION = /\.(?:php\d*|phtml|phar|cgi|pl|py|sh|asp|aspx|jsp|exe|dll|so|htaccess|htpasswd|sqlite|db|sql|env)(?:\.|$)/i
// Even when exporting on Linux the target may interpret a path as a device
// name (Windows) or a pattern (some FTP servers).
const RESERVED_DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i
const UNSAFE_CHARACTER = /[\\:<>|"?*[\]\p{Cc}]/u

/** Shared by export and remote synchronization, including paths read from old manifests. */
export function safeRelativePath(path: string): string {
  if (
    !path || UNSAFE_CHARACTER.test(path)
    || path.split('/').some(part =>
      !part || part.startsWith('.') || /[. ]$/.test(part)
      || RESERVED_DEVICE.test(part) || UNSAFE_EXTENSION.test(part))
  ) throw new ExportError('Unsafe file path in static site')
  return path
}

export function encodePath(path: string): string {
  return path.split('/').map(part => encodeURIComponent(part)).join('/')
}
