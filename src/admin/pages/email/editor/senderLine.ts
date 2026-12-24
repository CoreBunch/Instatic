/** A sender the way an inbox shows it. */
export function senderLine(name: string, address: string): string {
  if (address === '') return 'No sender yet'
  return name ? `${name} <${address}>` : address
}
