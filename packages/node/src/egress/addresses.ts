/**
 * The egress policy's address table: which addresses a captured page may reach.
 *
 * The ranges come from the IANA special-purpose registries for IPv4
 * (https://www.iana.org/assignments/iana-ipv4-special-registry) and IPv6
 * (https://www.iana.org/assignments/iana-ipv6-special-registry). The module parses addresses
 * itself, with a strict grammar, so that the text it judges is exactly the text a socket later
 * connects to, on Node and on Bun alike. Text that is not a plain dotted quad or a plain IPv6
 * address is `unparseable`, and the policy refuses it.
 */

export type AddressClass =
  /** Reachable on the public internet. The only class that is allowed by default. */
  | 'public'
  /** Loopback, private, shared or IPv6 link-local address space: allowed only with `allowPrivateNetwork`. */
  | 'local'
  /** Multicast, documentation, benchmarking, transition and other ranges nobody may reach. */
  | 'reserved'
  /** A cloud metadata service. Refused in every mode. */
  | 'metadata'
  /** Not a plain IP address, or not text at all. Refused in every mode. */
  | 'unparseable'

export interface AddressPolicy {
  allowPrivateNetwork: boolean
}

type Bytes = readonly number[]

interface Prefix {
  prefix: Bytes
  bits: number
}

interface Range extends Prefix {
  addressClass: 'local' | 'reserved' | 'metadata'
}

const IPV4_BYTES = 4
const IPV6_BYTES = 16
const IPV6_GROUP_BYTES = 2
const DOTTED_QUAD = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/
const IPV6_GROUP = /^[0-9a-f]{1,4}$/i
// Anything else, such as a zone id (`fe80::1%en0`) or brackets, is not an address to connect to.
const IPV6_CHARACTERS = /^[0-9a-f:.]+$/i

function parseIPv4(text: string): Bytes | undefined {
  const match = DOTTED_QUAD.exec(text)
  if (!match) return undefined
  const bytes = match.slice(1).map(Number)
  return bytes.every((byte) => byte <= 255) ? bytes : undefined
}

/** The bytes of one run of colon-separated groups; only the last piece may be a dotted quad. */
function parseIPv6Section(section: string, endsAddress: boolean): Bytes | undefined {
  if (section === '') return []
  const pieces = section.split(':')
  const bytes: number[] = []
  for (const [index, piece] of pieces.entries()) {
    if (endsAddress && index === pieces.length - 1 && piece.includes('.')) {
      const quad = parseIPv4(piece)
      if (!quad) return undefined
      bytes.push(...quad)
    } else if (IPV6_GROUP.test(piece)) {
      const group = Number.parseInt(piece, 16)
      bytes.push(group >> 8, group & 0xff)
    } else {
      return undefined
    }
  }
  return bytes
}

function parseIPv6(text: string): Bytes | undefined {
  if (!IPV6_CHARACTERS.test(text)) return undefined
  const sides = text.split('::')
  if (sides.length > 2) return undefined
  const [left = '', right] = sides
  if (right === undefined) {
    const bytes = parseIPv6Section(left, true)
    return bytes?.length === IPV6_BYTES ? bytes : undefined
  }
  const head = parseIPv6Section(left, false)
  const tail = parseIPv6Section(right, true)
  if (!head || !tail) return undefined
  // `::` stands for at least one group of zeros.
  const zeros = IPV6_BYTES - head.length - tail.length
  if (zeros < IPV6_GROUP_BYTES) return undefined
  return [...head, ...new Array<number>(zeros).fill(0), ...tail]
}

function parseAddress(text: unknown): Bytes | undefined {
  if (typeof text !== 'string') return undefined
  return text.includes(':') ? parseIPv6(text) : parseIPv4(text)
}

/** Table entries are parsed with this, so a typo fails at load instead of silently never matching. */
function parseKnownAddress(text: string): Bytes {
  const bytes = parseAddress(text)
  if (!bytes) throw new Error(`egress address table: bad address ${text}`)
  return bytes
}

function parsePrefix(cidr: string): Prefix {
  const [address = '', bits = ''] = cidr.split('/')
  return { prefix: parseKnownAddress(address), bits: Number(bits) }
}

function parseRange(cidr: string, addressClass: Range['addressClass']): Range {
  return { ...parsePrefix(cidr), addressClass }
}

function inRange(bytes: Bytes, range: Prefix): boolean {
  const wholeBytes = Math.floor(range.bits / 8)
  for (let index = 0; index < wholeBytes; index += 1) {
    if (bytes[index] !== range.prefix[index]) return false
  }
  const spareBits = range.bits % 8
  if (spareBits === 0) return true
  const mask = (0xff << (8 - spareBits)) & 0xff
  return ((bytes[wholeBytes] ?? 0) & mask) === ((range.prefix[wholeBytes] ?? 0) & mask)
}

function classifyByRanges(bytes: Bytes, ranges: readonly Range[]): AddressClass | undefined {
  return ranges.find((range) => inRange(bytes, range))?.addressClass
}

// Cloud metadata and credential services are refused even with `allowPrivateNetwork`. Each range
// covers a cloud's known metadata addresses and a margin around them, so a new address in the
// same block is refused too. They sit first in their tables because the first match wins, and
// `local` ranges (`fc00::/7`) hold some of them.
const METADATA_IPV4_RANGES: readonly Range[] = [
  parseRange('169.254.0.0/16', 'metadata'), // link-local: AWS, Google Cloud, Azure, OpenStack, Tencent
  parseRange('168.63.129.16/32', 'metadata'), // Azure's wire server: public space, no other range refuses it
  parseRange('100.100.100.200/32', 'metadata'), // Alibaba Cloud
]
const METADATA_IPV6_RANGES: readonly Range[] = [
  parseRange('fd00:ec2::/32', 'metadata'), // AWS
  parseRange('fd20:ce::/32', 'metadata'), // Google Cloud
  parseRange('fd00:c1::/32', 'metadata'), // Oracle Cloud
]

// IPv4 special-purpose registry. 255.255.255.255 (limited broadcast) lies inside 240.0.0.0/4.
const IPV4_RANGES: readonly Range[] = [
  // Metadata ranges first: they must win over the local ranges below.
  ...METADATA_IPV4_RANGES,
  parseRange('0.0.0.0/8', 'local'),
  parseRange('10.0.0.0/8', 'local'),
  parseRange('100.64.0.0/10', 'local'),
  parseRange('127.0.0.0/8', 'local'),
  parseRange('172.16.0.0/12', 'local'),
  parseRange('192.168.0.0/16', 'local'),
  parseRange('192.0.0.0/24', 'reserved'),
  parseRange('192.0.2.0/24', 'reserved'),
  parseRange('192.88.99.0/24', 'reserved'),
  parseRange('198.18.0.0/15', 'reserved'),
  parseRange('198.51.100.0/24', 'reserved'),
  parseRange('203.0.113.0/24', 'reserved'),
  parseRange('224.0.0.0/4', 'reserved'),
  parseRange('240.0.0.0/4', 'reserved'),
]

// IPv6 special-purpose registry. Mapped, NAT64 and 6to4 addresses are judged by the IPv4 address
// inside them, before this table. 2001::/23 holds Teredo, ORCHID and the other
// protocol assignments (2001::/32, 2001:2::/48, 2001:10::/28 and the rest); no host there is a
// public web server. 64:ff9b:1::/48 is local-use NAT64 space.
// The first match wins, so a narrower range comes before the wider one that holds it. Mapped
// addresses (`::ffff:0:0/96`) are judged by `embeddedIPv4` and are not in this table.
const IPV6_RANGES: readonly Range[] = [
  // Metadata ranges first: they must win over the local ranges below.
  ...METADATA_IPV6_RANGES,
  // `::` and `::1`. The rest of `::/96` (IPv4-compatible, deprecated) and `::ffff:0:0:0/96`
  // (translated) are not routed from a host, and the kernel may tunnel them, so they are refused
  // whatever IPv4 address they hold.
  parseRange('::/127', 'local'),
  parseRange('::/96', 'reserved'),
  parseRange('::ffff:0:0:0/96', 'reserved'),
  parseRange('fc00::/7', 'local'),
  parseRange('fe80::/10', 'local'),
  parseRange('fec0::/10', 'local'),
  parseRange('64:ff9b:1::/48', 'reserved'),
  parseRange('100::/64', 'reserved'),
  parseRange('2001::/23', 'reserved'),
  parseRange('2001:db8::/32', 'reserved'),
  parseRange('3fff::/20', 'reserved'),
  parseRange('ff00::/8', 'reserved'),
]

// Only 2000::/3 holds global unicast addresses today. A range missing from the table above is
// refused anyway when it lies outside this one.
const GLOBAL_UNICAST = parsePrefix('2000::/3')

function isZero(bytes: Bytes, from: number, to: number): boolean {
  return bytes.slice(from, to).every((byte) => byte === 0)
}

/**
 * The IPv4 address inside an IPv6 address that carries one, or `undefined` for any other.
 * Covers `::ffff:a.b.c.d` (mapped), `64:ff9b::a.b.c.d` (NAT64) and `2002:aabb:ccdd::` (6to4).
 */
function embeddedIPv4(bytes: Bytes): Bytes | undefined {
  const last4 = bytes.slice(12)
  const isMapped = isZero(bytes, 0, 10) && bytes[10] === 0xff && bytes[11] === 0xff
  const isNat64 =
    bytes[0] === 0 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    isZero(bytes, 4, 12)
  if (isMapped || isNat64) return last4
  const is6to4 = bytes[0] === 0x20 && bytes[1] === 0x02
  return is6to4 ? bytes.slice(2, 6) : undefined
}

function classifyIPv4(bytes: Bytes): AddressClass {
  return classifyByRanges(bytes, IPV4_RANGES) ?? 'public'
}

// An ISATAP interface identifier (`::5efe:a.b.c.d`, RFC 5214) makes a host tunnel to the IPv4
// address inside it, on whatever prefix the host's tunnel interface uses.
function isIsatap(bytes: Bytes): boolean {
  // Byte 8 holds the universal/local bit of the interface identifier; both settings are in use.
  const isLocalOrGlobalFlag = bytes[8] === 0x00 || bytes[8] === 0x02
  return isLocalOrGlobalFlag && bytes[9] === 0 && bytes[10] === 0x5e && bytes[11] === 0xfe
}

function classifyIPv6(bytes: Bytes): AddressClass {
  const listed = classifyByRanges(bytes, IPV6_RANGES)
  if (listed) return listed
  return inRange(bytes, GLOBAL_UNICAST) ? 'public' : 'reserved'
}

/** Judges one address. Anything that is not a plain IP address, whatever its type, is `unparseable`. */
export function classifyAddress(address: unknown): AddressClass {
  const bytes = parseAddress(address)
  if (!bytes) return 'unparseable'
  if (bytes.length === IPV4_BYTES) return classifyIPv4(bytes)
  // Before the embedded-address rules: an ISATAP identifier follows any prefix, a 6to4 one too.
  if (isIsatap(bytes)) return 'reserved'
  const inner = embeddedIPv4(bytes)
  return inner ? classifyIPv4(inner) : classifyIPv6(bytes)
}

export function isPublicAddress(address: unknown): boolean {
  return classifyAddress(address) === 'public'
}

/**
 * True for a cloud metadata address, also in a mapped, NAT64 or 6to4 wrapping. Other wrappings
 * (compatible, translated, ISATAP, Teredo) are refused as `reserved` and not named as metadata.
 */
export function isMetadataAddress(address: unknown): boolean {
  return classifyAddress(address) === 'metadata'
}

/** The policy's verdict on a class: metadata and reserved ranges are never allowed. */
export function policyAllows(policy: AddressPolicy, addressClass: AddressClass): boolean {
  return addressClass === 'public' || (policy.allowPrivateNetwork && addressClass === 'local')
}
