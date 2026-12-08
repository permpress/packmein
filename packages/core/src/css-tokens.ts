import { tokenTypes as T, tokenize } from 'css-tree/tokenizer'
import { PackmeinError } from './errors.ts'

/** The character that stands in for a resource that is already a handle while a sheet is tokenized. */
export const HANDLE_MARK = '\0'

/** How a token ended an enclosing run of tokens, as `Tokens.runEnd` reports it. */
type RunStop = 'semicolon' | 'comma' | 'brace' | 'block' | 'end'

export interface RunEnd {
  /** The token that stopped the run, or the token count when the text ended first. */
  index: number
  stop: RunStop
  /** Where to go on: after a semicolon, a comma or a closed block, and at a closing brace or the end. */
  resumeAt: number
}

const isWhitespace = (char: string | undefined) =>
  char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\f'

const isNewline = (char: string) => char === '\n' || char === '\r' || char === '\f'

const isHexDigit = (char: string) => /^[0-9a-fA-F]$/.test(char)

function closerOf(type: number): number | undefined {
  switch (type) {
    case T.Function:
    case T.LeftParenthesis:
      return T.RightParenthesis
    case T.LeftSquareBracket:
      return T.RightSquareBracket
    case T.LeftCurlyBracket:
      return T.RightCurlyBracket
    default:
      return undefined
  }
}

/**
 * The tokens of one sheet, in three parallel lists. A closing token only closes the innermost open
 * group of its own kind, as the CSS syntax rules say, so a stray `)` inside a `{` block is plain text.
 */
export class Tokens {
  readonly text: string
  readonly types: number[] = []
  readonly starts: number[] = []
  readonly ends: number[] = []

  /**
   * `handleMarks` lists where `HANDLE_MARK` stands in `text`. A token may only hold one as a whole
   * token of its own: a mark inside a string, comment, name or unquoted `url()` is refused.
   */
  constructor(text: string, handleMarks: readonly number[]) {
    this.text = text
    let nextMark = 0
    tokenize(text, (type, start, end) => {
      let isMarkToken = false
      while (nextMark < handleMarks.length && (handleMarks[nextMark] ?? Infinity) < end) {
        isMarkToken = end - start === 1 && handleMarks[nextMark] === start
        if (!isMarkToken) {
          throw new PackmeinError(
            'INVALID_INPUT',
            'a resource handle sits inside another CSS token',
          )
        }
        nextMark += 1
      }
      this.types.push(type)
      this.starts.push(start)
      this.ends.push(end)
    })
  }

  get count(): number {
    return this.types.length
  }

  type(index: number): number {
    return this.types[index] ?? -1
  }

  raw(index: number): string {
    return this.text.slice(this.starts[index], this.ends[index])
  }

  isSignificant(index: number): boolean {
    const type = this.type(index)
    return type !== T.WhiteSpace && type !== T.Comment
  }

  /** The first token from `index` on that is neither white space nor a comment. */
  nextSignificant(index: number): number {
    let at = index
    while (at < this.count && !this.isSignificant(at)) at += 1
    return at
  }

  /**
   * The token that closes the function, parenthesis, bracket or brace token at `functionIndex`, or
   * `count` when the text ends first. Each token is looked at once, so a caller that continues
   * after the result keeps the whole pass linear.
   */
  groupEnd(functionIndex: number): number {
    const expected: number[] = [closerOf(this.type(functionIndex)) ?? T.RightParenthesis]
    for (let at = functionIndex + 1; at < this.count; at += 1) {
      const type = this.type(at)
      if (type === expected.at(-1)) {
        expected.pop()
        if (expected.length === 0) return at
      } else {
        const closer = closerOf(type)
        if (closer !== undefined) expected.push(closer)
      }
    }
    return this.count
  }

  /** The index after the function at `functionIndex` and its closing parenthesis, or `count`. */
  afterGroup(functionIndex: number): number {
    return Math.min(this.groupEnd(functionIndex) + 1, this.count)
  }

  /**
   * Where a declaration or an at-rule ends, scanning from `index` outside every group. A semicolon
   * or a closing brace ends it; `commaEnds` also stops at a comma and `blockEnds` after a `{}` block.
   */
  runEnd(index: number, options: { commaEnds?: boolean; blockEnds?: boolean }): RunEnd {
    const expected: number[] = []
    for (let at = index; at < this.count; at += 1) {
      const type = this.type(at)
      if (expected.length === 0) {
        if (type === T.Semicolon) return { index: at, stop: 'semicolon', resumeAt: at + 1 }
        if (type === T.RightCurlyBracket) return { index: at, stop: 'brace', resumeAt: at }
        if (options.commaEnds && type === T.Comma)
          return { index: at, stop: 'comma', resumeAt: at + 1 }
      }
      if (type === expected.at(-1)) {
        expected.pop()
        if (expected.length === 0 && options.blockEnds && type === T.RightCurlyBracket) {
          return { index: at, stop: 'block', resumeAt: at + 1 }
        }
      } else {
        const closer = closerOf(type)
        if (closer !== undefined) expected.push(closer)
      }
    }
    return { index: this.count, stop: 'end', resumeAt: this.count }
  }
}

/** The number of backslashes just before `index`, which makes the character at `index` escaped when odd. */
function backslashesBefore(text: string, index: number): number {
  let count = 0
  while (text[index - 1 - count] === '\\') count += 1
  return count
}

/** Text that ends in a lone backslash would escape whatever is written after it, so it is cut. */
export function withoutDanglingBackslash(text: string): string {
  return backslashesBefore(text, text.length) % 2 === 1 ? text.slice(0, -1) : text
}

/** A string token that ends with its own quote, not an escaped one. */
export function isClosedString(raw: string): boolean {
  return (
    raw.length >= 2 && raw.at(-1) === raw[0] && backslashesBefore(raw, raw.length - 1) % 2 === 0
  )
}

/** An unquoted `url(` token that ends in its own `)`, not an escaped one. */
export function isClosedUrl(raw: string): boolean {
  return raw.endsWith(')') && backslashesBefore(raw, raw.length - 1) % 2 === 0
}
/** A comment that ends in its own closer; the text `/*` followed by `/` is only an opener. */
export function isClosedComment(raw: string): boolean {
  return raw.length >= 4 && raw.endsWith('*/')
}

/** The text of a name, string or url after its escapes are read, as the browser reads it. */
export function decodeEscapes(raw: string): string {
  let decoded = ''
  let at = 0
  while (at < raw.length) {
    const char = raw.charAt(at)
    at += 1
    if (char !== '\\') {
      decoded += char
      continue
    }
    const next = raw.charAt(at)
    if (next === '') break
    if (isNewline(next)) {
      // A backslash and a line break join the lines of a string.
      at += next === '\r' && raw.charAt(at + 1) === '\n' ? 2 : 1
    } else if (isHexDigit(next)) {
      let digits = ''
      while (digits.length < 6 && isHexDigit(raw.charAt(at))) {
        digits += raw.charAt(at)
        at += 1
      }
      if (raw.startsWith('\r\n', at)) at += 2
      else if (isWhitespace(raw.charAt(at))) at += 1
      const code = Number.parseInt(digits, 16)
      const isScalar = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      decoded += isScalar ? String.fromCodePoint(code) : '�'
    } else {
      decoded += next
      at += 1
    }
  }
  return decoded
}

/**
 * Writes every `<` as the escape `\3c `, which is the same text for CSS and cannot open markup.
 * A `<` that already follows a backslash completes that escape instead of starting a second one.
 */
export function escapeLessThan(raw: string): string {
  if (!raw.includes('<')) return raw
  let escaped = ''
  let backslashes = 0
  for (const char of raw) {
    if (char === '<') escaped += backslashes % 2 === 1 ? '3c ' : '\\3c '
    else escaped += char
    backslashes = char === '\\' ? backslashes + 1 : 0
  }
  return escaped
}

export function trimWhitespace(text: string): string {
  let start = 0
  let end = text.length
  while (start < end && isWhitespace(text[start])) start += 1
  // A space after an odd run of backslashes is escaped, so it is part of the text.
  while (end > start && isWhitespace(text[end - 1]) && backslashesBefore(text, end - 1) % 2 === 0) {
    end -= 1
  }
  return text.slice(start, end)
}

/**
 * Whether text ends where a `url(` written next would join it into one name, at-keyword or hash:
 * after a name character, `@`, `#`, or a complete escape such as `\\31 ` or `\\!`.
 */
export function endsInsideName(text: string): boolean {
  const tail = text.slice(-64)
  let at = 0
  let endsInEscape = false
  while (at < tail.length) {
    const next = tail.charAt(at + 1)
    if (tail.charAt(at) !== '\\' || next === '' || isNewline(next)) {
      endsInEscape = false
      at += 1
      continue
    }
    at += 1
    if (isHexDigit(next)) {
      let digits = 0
      while (digits < 6 && isHexDigit(tail.charAt(at))) {
        at += 1
        digits += 1
      }
      if (isWhitespace(tail.charAt(at))) at += 1
    } else {
      at += 1
    }
    endsInEscape = at === tail.length
  }
  return endsInEscape || /[\w\-@#\u0080-\uffff]$/.test(tail)
}
