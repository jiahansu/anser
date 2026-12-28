/** Approved e-mail domains (section 9): what the page and the mock both work out from an address. No text in here, so
    that the mock can load it without the catalogues; `format.ts` passes the three on under their old names. */

/** What an admin typed or pasted as an approved domain, before it is sent: without the space around it and the `@` in
    front. Nothing inside is touched: whether it is a domain, and how it is stored, is the API's answer. */
export const domainInput = (text: string) => text.trim().replace(/^@/, '')

/** What an approved domain must equal to let this address in, all that follows its `@`. Null for the name Entra gives a
    guest (`…#EXT#@…`, or `…_EXT_@…`): that domain is the tenant's, the person is from outside. */
export function ruleDomain(email: string): string | null {
  const at = email.lastIndexOf('@')
  const local = email.slice(0, at).toLowerCase()
  return local.includes('#ext#') || local.endsWith('_ext_') ? null : email.slice(at + 1).toLowerCase()
}

/** How many of the accounts that wait this domain would let in when it is added, as far as the page can tell: the server
    also keeps guests of the tenant waiting, and knows a name typed outside ASCII by its punycode. */
export const waitingAt = (domain: string, waiting: { email: string }[]) =>
  waiting.filter((user) => ruleDomain(user.email) === domain.trim().toLowerCase()).length
