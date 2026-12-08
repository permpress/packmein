import { lookup as systemDnsLookup } from 'node:dns/promises'
import {
  type AddressClass,
  type AddressPolicy,
  classifyAddress,
  policyAllows,
} from './addresses.ts'

/** What `dns.lookup(name, { all: true, verbatim: true })` returns, which is all this module reads. */
export interface LookupAnswer {
  address: string
}

export type Lookup = (
  name: string,
  options: { all: true; verbatim: true },
) => Promise<readonly LookupAnswer[]>

export type RefusalReason =
  | 'invalid-name'
  | 'localhost'
  | 'numeric-name'
  | 'unresolvable'
  | 'blocked-address'

export type Resolution =
  | { ok: true; addresses: readonly string[] }
  | { ok: false; reason: RefusalReason; addressClass?: AddressClass }

/** The operating system's resolver. Tests pass their own `Lookup`. */
export const systemLookup: Lookup = (name, options) => systemDnsLookup(name, options)

const MAX_NAME_LENGTH = 253
// ASCII only, checked before lower-casing: `toLowerCase` maps some non-ASCII letters (the Kelvin
// sign) onto ASCII ones, which would turn a name Chrome never sent into one that passes.
// The colon is here so that an IPv6 literal reaches the literal check; a name with one that is
// not an address is refused later.
const NAME_CHARACTERS = /^[A-Za-z0-9_.:-]+$/
// The last label of a legacy numeric IPv4 form, which `getaddrinfo` reads as an address:
// `127.1`, `2130706433`, `0x7f000001`. Chrome normalises these first; refusing them here as well
// keeps the resolver safe for a caller that is not Chrome.
const NUMERIC_LABEL = /^(\d+|0x[0-9a-f]*)$/

/** Lower-case, one trailing dot dropped. `undefined` when the text cannot be a host name. */
function normalizeHost(name: unknown): string | undefined {
  if (typeof name !== 'string' || !NAME_CHARACTERS.test(name)) return undefined
  const host = name.toLowerCase().replace(/\.$/, '')
  return host.length > 0 && host.length <= MAX_NAME_LENGTH ? host : undefined
}

function isLocalhost(host: string): boolean {
  return host === 'localhost' || host.endsWith('.localhost')
}

function hasEmptyLabel(host: string): boolean {
  return host.split('.').some((label) => label === '')
}

function judgeAll(addresses: readonly string[], policy: AddressPolicy): Resolution {
  for (const address of addresses) {
    const addressClass = classifyAddress(address)
    if (!policyAllows(policy, addressClass)) {
      return { ok: false, reason: 'blocked-address', addressClass }
    }
  }
  return { ok: true, addresses }
}

/**
 * Resolves a destination name once and returns only addresses that the policy allows, in the order
 * of the answer. The caller connects to one of them and looks nothing up again, so a name that
 * answers differently the second time cannot redirect the connection.
 *
 * Every answer must pass: a name with one private answer is refused rather than filtered, because
 * Chrome's own resolver would have been free to use that answer. An IP literal is judged without a
 * lookup. A lookup error, an empty answer and a malformed answer are `unresolvable`, and an answer that is
 * not an address text is `blocked-address`; the capture reads either as a failed navigation.
 */
export async function resolveChecked(
  name: string,
  lookup: Lookup,
  policy: AddressPolicy,
): Promise<Resolution> {
  const host = normalizeHost(name)
  if (host === undefined) return { ok: false, reason: 'invalid-name' }

  const isIpLiteral = classifyAddress(host) !== 'unparseable'
  if (isIpLiteral) return judgeAll([host], policy)
  // A colon that is not part of an address: never hand such text to the system resolver.
  if (host.includes(':') || hasEmptyLabel(host)) return { ok: false, reason: 'invalid-name' }
  if (NUMERIC_LABEL.test(host.slice(host.lastIndexOf('.') + 1))) {
    return { ok: false, reason: 'numeric-name' }
  }
  if (!policy.allowPrivateNetwork && isLocalhost(host)) return { ok: false, reason: 'localhost' }

  let addresses: string[]
  try {
    // A malformed answer (not a list, a null entry, an address that is not text) throws in this
    // block and is refused as unresolvable; keep the reading of the answer inside the `try`.
    const answers = await lookup(host, { all: true, verbatim: true })
    addresses = answers.map(({ address }) => address)
  } catch {
    return { ok: false, reason: 'unresolvable' }
  }
  if (addresses.length === 0) return { ok: false, reason: 'unresolvable' }
  return judgeAll(addresses, policy)
}
