/** The form of an address two spellings of it share: what makes an address unique among members. */
export function normalizeMemberEmail(email: string): string {
  return email.trim().toLowerCase()
}
