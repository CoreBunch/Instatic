/**
 * An email in a frame of its own. No script in it runs. It keeps the origin
 * of the admin, because some browsers load no picture from this computer or
 * a private network into a frame without one.
 */
export function MailFrame({ html, title, className, decorative = false }: { html: string; title: string; className?: string; decorative?: boolean }) {
  return <iframe className={className} title={title} sandbox="allow-same-origin" srcDoc={html} tabIndex={decorative ? -1 : undefined} />
}
