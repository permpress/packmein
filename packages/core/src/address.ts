import { PackmeinError } from './errors.ts'
import { linkScheme, TOKEN_PARAMETERS } from './rules.ts'

const MAX_EXTRA_NAMES = 100
/** The loss list shortens a name past 40 characters, so a longer name could not be told apart there. */
const MAX_NAME_LENGTH = 40
/** The schemes whose addresses carry a user, a password and a query (the other schemes a link may use do not). */
const WEB_SCHEMES: ReadonlySet<string> = new Set(['http', 'https', 'ws', 'wss', 'ftp'])
const LAST_BLANK_CODE_UNIT = 0x20
const USERINFO = 'userinfo'

export interface CleanedAddress {
  address: string
  /** One entry per removal: a parameter's listed name (never its value) or `userinfo`. Empty when the address is unchanged. */
  removed: string[]
}

export type TokenNames = ReadonlySet<string>

const BUILT_IN_TOKEN_NAMES: TokenNames = new Set(TOKEN_PARAMETERS)

/**
 * The built-in names plus the caller's. The caller's list comes from `PackOptions`, so it may be
 * a page's object: a getter that throws, a non-array and a bad name are all `INVALID_INPUT`.
 */
export function tokenNames(extra: unknown): TokenNames {
  if (extra === undefined) return BUILT_IN_TOKEN_NAMES
  const names = new Set(TOKEN_PARAMETERS)
  try {
    if (!Array.isArray(extra))
      throw new PackmeinError('INVALID_INPUT', 'tokenParameters is not a list')
    // The list may be a page's Proxy: read its length once and index it, touching it as little as possible.
    const length: number = extra.length
    if (length > MAX_EXTRA_NAMES) {
      throw new PackmeinError(
        'INVALID_INPUT',
        `tokenParameters holds more than ${MAX_EXTRA_NAMES} names`,
      )
    }
    for (let index = 0; index < length; index += 1) {
      const name: unknown = extra[index]
      if (typeof name !== 'string' || name.length === 0 || name.length > MAX_NAME_LENGTH) {
        throw new PackmeinError(
          'INVALID_INPUT',
          `tokenParameters needs names of 1 to ${MAX_NAME_LENGTH} characters`,
        )
      }
      names.add(name.toLowerCase())
    }
  } catch (cause) {
    if (cause instanceof PackmeinError) throw cause
    throw new PackmeinError('INVALID_INPUT', 'tokenParameters cannot be read', { cause })
  }
  return names
}

/** Percent-escapes of ASCII characters decoded one by one, so a bad escape elsewhere does not stop the rest, as in PHP. */
function decoded(name: string): string {
  return name
    .replace(/\+/g, ' ')
    .replace(/%([0-7][0-9a-f])/gi, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    )
}

/**
 * The listed name that `piece` (`name=value`) sets, or `undefined`. A name with no `=` carries no
 * value. PHP and Rails read `access.token`, `access token` and `token[]` as `access_token` and
 * `token`, so those spellings match too.
 */
function listedName(piece: string, names: TokenNames): string | undefined {
  const equals = piece.indexOf('=')
  if (equals < 0) return undefined
  const name = decoded(piece.slice(0, equals)).toLowerCase().replace(/\[.*$/s, '')
  const folded = name.replace(/[ .]/g, '_')
  return [name, folded].find((candidate) => names.has(candidate))
}

/** `a=1&token=x;b=2` without its listed pieces, keeping the separators of the pieces that stay. */
function withoutListedPieces(text: string, names: TokenNames, removed: string[]): string {
  // The capture group keeps each separator: even positions are pieces, odd ones separators.
  const parts = text.split(/([&;])/)
  let kept = ''
  for (let index = 0; index < parts.length; index += 2) {
    const piece = parts[index] ?? ''
    const name = listedName(piece, names)
    if (name === undefined) kept += piece + (parts[index + 1] ?? '')
    else removed.push(name)
  }
  return kept.replace(/[&;]+$/, '')
}

function withoutSegmentParameters(segment: string, names: TokenNames, removed: string[]): string {
  const [name = '', ...parameters] = segment.split(';')
  const kept = parameters.filter((parameter) => {
    const listed = listedName(parameter, names)
    if (listed !== undefined) removed.push(listed)
    return listed === undefined
  })
  return [name, ...kept].join(';')
}

function withoutPathParameters(path: string, names: TokenNames, removed: string[]): string {
  // The capture group keeps each slash: even positions are segments. A browser reads `\\` as `/`.
  return path
    .split(/([/\\])/)
    .map((segment, index) =>
      index % 2 === 1 ? segment : withoutSegmentParameters(segment, names, removed),
    )
    .join('')
}

/**
 * True when the fragment holds a listed parameter, which removes it whole; a fragment may be a
 * parameter list or a route with one (`#/callback?access_token=x`). Adds the names it finds to
 * `removed`.
 */
function collectFragmentRemovals(fragment: string, names: TokenNames, removed: string[]): boolean {
  const found = fragment
    .split(/[&;?#/!]/)
    .map((piece) => listedName(piece, names))
    .filter((name) => name !== undefined)
  removed.push(...found)
  return found.length > 0
}

/** The host part (with any userinfo) and the path of what follows the slashes after a scheme. */
function splitAuthority(rest: string, hasAuthority: boolean): { authority: string; path: string } {
  if (!hasAuthority) return { authority: '', path: rest }
  const end = rest.search(/[/\\]/)
  if (end < 0) return { authority: rest, path: '' }
  return { authority: rest.slice(0, end), path: rest.slice(end) }
}

function withoutBlanks(address: string): string {
  const text = address.replace(/[\t\n\r]/g, '')
  let start = 0
  let end = text.length
  while (start < end && text.charCodeAt(start) <= LAST_BLANK_CODE_UNIT) start += 1
  while (end > start && text.charCodeAt(end - 1) <= LAST_BLANK_CODE_UNIT) end -= 1
  return text.slice(start, end)
}

/**
 * Removes what an address carries that should not be saved: the user and password of a web
 * address, query and path parameters whose name is in `names`, and a fragment that is a parameter
 * list holding such a name. A browser reads `\` like `/` in these addresses and ignores tabs and
 * line breaks, so this does too. It works on the text because core has no `URL`. `scheme` is
 * undefined for a relative reference, which has an authority only when it starts with `//`.
 * The address is returned as it came when nothing was removed.
 */
function cleanText(address: string, scheme: string | undefined, names: TokenNames): CleanedAddress {
  if (scheme !== undefined && !WEB_SCHEMES.has(scheme)) return { address, removed: [] }

  const text = withoutBlanks(address)
  const removed: string[] = []
  const fragmentAt = text.indexOf('#')
  const beforeFragment = fragmentAt < 0 ? text : text.slice(0, fragmentAt)
  const fragment = fragmentAt < 0 ? undefined : text.slice(fragmentAt + 1)
  const queryAt = beforeFragment.indexOf('?')
  const beforeQuery = queryAt < 0 ? beforeFragment : beforeFragment.slice(0, queryAt)
  const query = queryAt < 0 ? undefined : beforeFragment.slice(queryAt + 1)

  const schemePart = scheme === undefined ? '' : text.slice(0, text.indexOf(':') + 1)
  const afterScheme = beforeQuery.slice(schemePart.length)
  const [, slashes = '', rest = ''] = /^([/\\]*)(.*)$/s.exec(afterScheme) ?? []
  const hasAuthority = scheme !== undefined || slashes.length >= 2
  const { authority, path } = splitAuthority(rest, hasAuthority)
  const userinfoEnd = authority.lastIndexOf('@')
  if (userinfoEnd >= 0) removed.push(USERINFO)

  const cleanedPath = withoutPathParameters(path, names, removed)
  const cleanedQuery = query === undefined ? undefined : withoutListedPieces(query, names, removed)
  const dropsFragment = fragment !== undefined && collectFragmentRemovals(fragment, names, removed)

  if (removed.length === 0) return { address, removed }
  const host = authority.slice(userinfoEnd + 1)
  const queryText = cleanedQuery ? `?${cleanedQuery}` : ''
  const fragmentText = fragment === undefined || dropsFragment ? '' : `#${fragment}`
  return {
    address: `${schemePart}${slashes}${host}${cleanedPath}${queryText}${fragmentText}`,
    removed,
  }
}

/** `undefined` for text with no scheme, which is not an address. */
export function cleanAddress(
  address: string,
  names: TokenNames = BUILT_IN_TOKEN_NAMES,
): CleanedAddress | undefined {
  const scheme = linkScheme(address)
  return scheme === undefined ? undefined : cleanText(address, scheme, names)
}

/**
 * Like `cleanAddress`, but also takes relative references (`/a?token=x`, `//user:pw@host/a`,
 * `#access_token=x`), so it never returns `undefined`.
 */
export function cleanReference(
  text: string,
  names: TokenNames = BUILT_IN_TOKEN_NAMES,
): CleanedAddress {
  return cleanText(text, linkScheme(text), names)
}
