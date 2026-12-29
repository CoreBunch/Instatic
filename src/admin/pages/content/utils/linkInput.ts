/**
 * What the body editor stores for a URL typed into its link field.
 *
 * A bare web address (`www.example.com`, `example.com/pricing`) gets
 * `https://` in front. Stored as typed it would be a relative path, and the
 * published link would point at a page under the current post that does not
 * exist. Everything that already says what it is stays as typed: a URL with a
 * scheme (`https:`, `mailto:`, `tel:`), a path (`/about`, `./file.pdf`,
 * `../up`), an in-page anchor (`#top`), a query (`?page=2`), and a value
 * holding a `{token}`.
 */
export function normalizeLinkInput(input: string): string {
  const value = input.trim()
  if (!value || /^[/#?.]/.test(value) || value.includes('{')) return value
  const host = value.split(/[/?#]/, 1)[0]
  return WEB_ADDRESS.test(host) ? `https://${value}` : value
}

// Dot-separated labels ending in a letters-only label, with an optional port.
// A host followed by a port reads as a scheme to a URL parser
// (`example.com:8080`), so this is checked before any scheme is looked for.
const WEB_ADDRESS = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d+)?$/i
