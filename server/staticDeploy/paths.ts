/** Only controlled, credential-free messages of this type may reach the admin. */
export class ExportError extends Error {}

// Apache can execute a file with multiple extensions, e.g. image.php.jpg.
const UNSAFE_EXTENSION = /\.(?:php\d*|phtml|phar|cgi|pl|py|sh|asp|aspx|jsp|exe|dll|so|htaccess|htpasswd|sqlite|db|sql|env)(?:\.|$)/i

/** Shared by export and remote synchronization, including paths read from old manifests. */
export function safeRelativePath(path: string): string {
  if (
    !path || path.includes('\\') || path.includes(':') || /\p{Cc}/u.test(path)
    || path.split('/').some(part =>
      !part || part.startsWith('.') || /[. ]$/.test(part) || UNSAFE_EXTENSION.test(part))
  ) throw new ExportError('Unsafe file path in static site')
  return path
}

export function encodePath(path: string): string {
  return path.split('/').map(part => encodeURIComponent(part)).join('/')
}
