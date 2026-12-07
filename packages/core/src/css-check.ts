import { RECORD_LIMITS } from './limits.ts'

/*
 * The verifier's own check of style text. It has its own small reader on purpose and imports
 * nothing from the rewriter (`css.ts`): a bug that the rewriter shares with this check could not
 * be caught by it. The check is an allowlist, so text it cannot read is refused.
 */

/** The only media types a `url()` may carry. Kept here, apart from the serializer's list; a test compares the two. */
const ALLOWED_DATA_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'font/woff2',
  'font/woff',
  'font/ttf',
  'font/otf',
])

/** `data:<type>;base64,<payload>` as a quoted address may hold it. */
const DATA_ADDRESS = /^data:([a-z0-9]+\/[a-z0-9.+-]+);base64,[A-Za-z0-9+/]+={0,2}$/

/** At-rules that load a sheet or change how the text is read. */
const BANNED_AT_RULES: ReadonlySet<string> = new Set(['import', 'namespace', 'charset'])

/** Functions that name an address by a string, or run code, once a vendor prefix is removed. */
const BANNED_FUNCTIONS: ReadonlySet<string> = new Set([
  'image-set',
  'image',
  'src',
  'cross-fade',
  'expression',
])

/** Old loaders and scripting hooks; a property of these names is refused wherever the name stands. */
const BANNED_NAMES: ReadonlySet<string> = new Set(['behavior', '-ms-behavior', '-moz-binding'])

const VENDOR_PREFIX = /^-[a-z]+-/
const REPLACEMENT_CHARACTER = '�'
const MAX_ESCAPE_DIGITS = 6
const MAX_CODE_POINT = 0x10ffff
const LAST_STRIPPED_CODE_UNIT = 0x20

class Refusal {
  readonly reason: string
  constructor(reason: string) {
    this.reason = reason
  }
}

function refuse(reason: string): never {
  throw new Refusal(reason)
}

const isNewline = (char: string | undefined) => char === '\n' || char === '\r' || char === '\f'
const isWhitespace = (char: string | undefined) => char === ' ' || char === '\t' || isNewline(char)
const isDigit = (char: string | undefined) => char !== undefined && char >= '0' && char <= '9'
const isHexDigit = (char: string | undefined) => char !== undefined && /^[0-9a-fA-F]$/.test(char)

function isNameStart(char: string | undefined): boolean {
  return char !== undefined && (/^[A-Za-z_]$/.test(char) || char >= '\u0080')
}

const isNameChar = (char: string | undefined) => isNameStart(char) || isDigit(char) || char === '-'

/** A backslash that escapes something: any character but a line break. */
const isEscapeAt = (text: string, at: number) => text[at] === '\\' && !isNewline(text[at + 1])

function startsName(text: string, at: number): boolean {
  const char = text[at]
  if (char === '-') {
    const next = text[at + 1]
    return isNameStart(next) || next === '-' || isEscapeAt(text, at + 1)
  }
  return isNameStart(char) || isEscapeAt(text, at)
}

function startsNumber(text: string, at: number): boolean {
  const char = text[at]
  const sign = char === '+' || char === '-'
  const first = sign ? text[at + 1] : char
  const digitAt = sign ? at + 2 : at + 1
  return isDigit(first) || (first === '.' && isDigit(text[digitAt]))
}

const lowerAscii = (name: string) => name.replace(/[A-Z]/g, (letter) => letter.toLowerCase())

interface Read<T> {
  value: T
  /** Where the text goes on. */
  end: number
}

/** Reads the escape whose backslash sits just before `at`, as the CSS syntax rules decode it. */
function readEscape(text: string, at: number): Read<string> {
  let digits = ''
  while (digits.length < MAX_ESCAPE_DIGITS && isHexDigit(text[at + digits.length])) {
    digits += text[at + digits.length]
  }
  if (digits === '') {
    const point = text.codePointAt(at)
    if (point === undefined) return { value: REPLACEMENT_CHARACTER, end: at }
    const char = String.fromCodePoint(point)
    return { value: char, end: at + char.length }
  }
  let end = at + digits.length
  if (text.startsWith('\r\n', end)) end += 2
  else if (isWhitespace(text[end])) end += 1
  const code = Number.parseInt(digits, 16)
  const isScalar = code > 0 && code <= MAX_CODE_POINT && !(code >= 0xd800 && code <= 0xdfff)
  return { value: isScalar ? String.fromCodePoint(code) : REPLACEMENT_CHARACTER, end }
}

/** The decoded name that starts at `at`; the caller has checked `startsName`. */
function readName(text: string, at: number): Read<string> {
  let name = ''
  let position = at
  while (position < text.length) {
    if (isNameChar(text[position])) {
      name += text[position]
      position += 1
    } else if (isEscapeAt(text, position)) {
      const decoded = readEscape(text, position + 1)
      name += decoded.value
      position = decoded.end
    } else {
      break
    }
  }
  return { value: name, end: position }
}

/** The decoded string that opens at `at`. A string that a line break or the end of the text cuts is refused. */
function readString(text: string, at: number): Read<string> {
  const quote = text[at]
  let value = ''
  let position = at + 1
  while (position < text.length) {
    const char = text[position]
    if (char === quote) return { value, end: position + 1 }
    if (isNewline(char)) refuse('a string that a line break cuts')
    if (char === '\\') {
      if (position + 1 >= text.length) break
      if (isNewline(text[position + 1])) {
        position += text.startsWith('\r\n', position + 1) ? 3 : 2
      } else {
        const decoded = readEscape(text, position + 1)
        value += decoded.value
        position = decoded.end
      }
    } else {
      value += char
      position += 1
    }
  }
  return refuse('a string that the text ends inside')
}

function skipWhitespace(text: string, at: number): number {
  let position = at
  while (isWhitespace(text[position])) position += 1
  return position
}

/** The decoded value of an unquoted `url(` argument, up to the closing parenthesis. */
function readBareAddress(text: string, at: number): Read<string> {
  let value = ''
  let position = at
  while (position < text.length) {
    const char = text[position] as string
    if (char === ')') return { value, end: position + 1 }
    if (isWhitespace(char)) {
      const next = skipWhitespace(text, position)
      if (text[next] !== ')') refuse('an unquoted address with a space inside')
      position = next
    } else if (char === '\\' && isEscapeAt(text, position)) {
      const decoded = readEscape(text, position + 1)
      value += decoded.value
      position = decoded.end
    } else if (char === '"' || char === "'" || char === '(' || char === '\\' || char <= '\x1f') {
      refuse('an unquoted address that holds a quote, a parenthesis or a control character')
    } else {
      value += char
      position += 1
    }
  }
  return refuse('a url( that the text ends inside')
}

/** An address as a browser reads it: leading and trailing controls and spaces are dropped. */
function strippedAddress(address: string): string {
  let start = 0
  let end = address.length
  while (start < end && address.charCodeAt(start) <= LAST_STRIPPED_CODE_UNIT) start += 1
  while (end > start && address.charCodeAt(end - 1) <= LAST_STRIPPED_CODE_UNIT) end -= 1
  return address.slice(start, end)
}

/** Where the reader stands: a font face loads bytes, so a fragment there is no reference to an element. */
interface Scope {
  depth: number
  /** Set by `@font-face`, until its block opens or a `;` ends the rule. */
  isFontFacePending: boolean
  /** The depth of the open `@font-face` block, if there is one. */
  fontFaceDepth: number | undefined
}

function newScope(): Scope {
  return { depth: 0, isFontFacePending: false, fontFaceDepth: undefined }
}

function trackBlocks(char: string, scope: Scope): void {
  if (char === '{') {
    scope.depth += 1
    if (scope.isFontFacePending) scope.fontFaceDepth = scope.depth
    scope.isFontFacePending = false
  } else if (char === '}') {
    if (scope.depth === scope.fontFaceDepth) scope.fontFaceDepth = undefined
    scope.depth = Math.max(0, scope.depth - 1)
  } else if (char === ';') {
    scope.isFontFacePending = false
  }
}

/**
 * Reads the argument of a `url(` whose parenthesis ends at `at` and returns where the call ends.
 * Allowed: a fragment (it names a place in the document and loads nothing) in any spelling, and a
 * base64 `data:` address of an allowed type in double quotes, as the serializer writes it.
 */
function readUrl(text: string, at: number, scope: Scope): number {
  const start = skipWhitespace(text, at)
  const quote = text[start]
  const isQuoted = quote === '"' || quote === "'"
  const address = isQuoted ? readString(text, start) : readBareAddress(text, start)
  let end = address.end
  if (isQuoted) {
    end = skipWhitespace(text, end)
    if (text[end] !== ')') refuse('a url( with more than one argument')
    end += 1
  }
  if (strippedAddress(address.value).startsWith('#')) {
    if (scope.fontFaceDepth !== undefined)
      refuse('a fragment url( in @font-face, which loads bytes')
    return end
  }
  if (quote !== '"') refuse('a url( that is not a fragment or a double-quoted data: address')
  const mediaType = DATA_ADDRESS.exec(address.value)?.[1]
  if (mediaType === undefined || !ALLOWED_DATA_TYPES.has(mediaType)) {
    refuse('a url( whose address is not a base64 data: address of an allowed type')
  }
  return end
}

/** Judges a function whose name ends just before `at`, and returns where to go on. */
function readFunction(text: string, name: string, at: number, scope: Scope): number {
  const lower = lowerAscii(name)
  // A parser may split a name at a non-ASCII character that this reader keeps in it.
  if (/[\u0080-\uffff]/.test(name)) refuse('a function name with a non-ASCII character')
  if (lower === 'url') return readUrl(text, at, scope)
  if (BANNED_FUNCTIONS.has(lower.replace(VENDOR_PREFIX, ''))) refuse(`${lower}( is not allowed`)
  return at
}

/** `u+` and the hex digits after it: an older parser ends this token after six digits, even when a name follows. */
function isUnicodeRangeStart(text: string, name: Read<string>): boolean {
  return (
    lowerAscii(name.value) === 'u' &&
    text[name.end] === '+' &&
    /[0-9a-fA-F?]/.test(text[name.end + 1] ?? '')
  )
}

function skipUnicodeRange(text: string, at: number): number {
  const range = /^[0-9a-fA-F?]{1,6}(-[0-9a-fA-F]{1,6})?/.exec(text.slice(at, at + 14))
  return at + (range?.[0].length ?? 0)
}

function skipNumber(text: string, at: number): number {
  let position = at
  if (text[position] === '+' || text[position] === '-') position += 1
  while (isDigit(text[position])) position += 1
  if (text[position] === '.' && isDigit(text[position + 1])) {
    position += 1
    while (isDigit(text[position])) position += 1
  }
  const exponentDigit = text[position + 1] === '+' || text[position + 1] === '-' ? 2 : 1
  if (
    (text[position] === 'e' || text[position] === 'E') &&
    isDigit(text[position + exponentDigit])
  ) {
    position += exponentDigit
    while (isDigit(text[position])) position += 1
  }
  // A unit is part of the number's token, so `1url(` is not a function.
  return startsName(text, position) ? readName(text, position).end : position
}

/** Looks at the token that starts at `at` and returns where the next one starts. */
function readToken(text: string, at: number, scope: Scope): number {
  const char = text[at] as string
  if (char === '/' && text[at + 1] === '*') {
    const end = text.indexOf('*/', at + 2)
    if (end === -1) refuse('a comment that the text ends inside')
    return end + 2
  }
  if (char === '"' || char === "'") return readString(text, at).end
  if (char === '@' && startsName(text, at + 1)) {
    const name = readName(text, at + 1)
    if (BANNED_AT_RULES.has(lowerAscii(name.value)))
      refuse(`@${lowerAscii(name.value)} is not allowed`)
    scope.isFontFacePending = lowerAscii(name.value) === 'font-face'
    return name.end
  }
  if (char === '#' && isNameChar(text[at + 1])) return readName(text, at + 1).end
  if (startsNumber(text, at)) return skipNumber(text, at)
  if (startsName(text, at)) {
    const name = readName(text, at)
    if (BANNED_NAMES.has(lowerAscii(name.value))) refuse(`${lowerAscii(name.value)} is not allowed`)
    if (text[name.end] === '(') return readFunction(text, name.value, name.end + 1, scope)
    return isUnicodeRangeStart(text, name) ? skipUnicodeRange(text, name.end + 1) : name.end
  }
  trackBlocks(char, scope)
  return at + 1
}

/**
 * Says why style text may not be released, or returns `undefined` when it passes. The text is
 * read by token with escapes decoded, so `u\72l(` is read as `url(`. The allowlist: no `<`;
 * no `@import`, `@namespace` or `@charset`; every `url(` holds a fragment or a double-quoted
 * base64 `data:` address of an allowed type; no fragment `url()` in `@font-face`; no non-ASCII character in a function name; no NUL; no `image-set()`, `src()`, `cross-fade()`, `image()`,
 * `expression()`, `behavior` or `-moz-binding`; text longer than one text node may be, or text
 * that cannot be read to its end, is refused.
 */
export function cssViolation(text: string): string | undefined {
  if (text.length > RECORD_LIMITS.textLength)
    return `text over ${RECORD_LIMITS.textLength} code units`
  if (text.includes('<')) return 'a literal <'
  // A parser turns NUL into U+FFFD, so it would not be stripped from the start of an address.
  if (text.includes('\0')) return 'a NUL character'
  try {
    const scope = newScope()
    let at = 0
    while (at < text.length) at = readToken(text, at, scope)
    return undefined
  } catch (thrown) {
    if (thrown instanceof Refusal) return thrown.reason
    throw thrown
  }
}
