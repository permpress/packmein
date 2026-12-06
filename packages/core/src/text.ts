/** Every control character except tab, line feed and carriage return (so `\f`, `\v`, `\x7f`): the offline scan refuses these. */
const REPLACED_CONTROL_CHARACTER = /(?![\t\n\r])\p{Cc}/gu

export interface CleanedText {
  text: string
  /** True when a control character, NUL included, was replaced, so a loss can say so. */
  hadControlCharacter: boolean
}

/** Lone surrogates and control characters become U+FFFD. Each is one code unit, so `value.length` limits still hold. */
export function cleanText(text: string): CleanedText {
  const wellFormed = text.toWellFormed()
  const cleaned = wellFormed.replace(REPLACED_CONTROL_CHARACTER, '\uFFFD')
  return { text: cleaned, hadControlCharacter: cleaned !== wellFormed }
}

const TEXT_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '\r': '&#13;',
}
const ATTRIBUTE_ESCAPES: Record<string, string> = { ...TEXT_ESCAPES, '"': '&quot;' }

export function escapeText(text: string): string {
  return text.replace(/[&<>\r]/g, (character) => TEXT_ESCAPES[character] ?? character)
}

export function escapeAttribute(value: string): string {
  return value.replace(/[&"<>\r]/g, (character) => ATTRIBUTE_ESCAPES[character] ?? character)
}

/** What `escapeAttribute` would return, counted without building a string that may be too long. */
export function escapedAttributeLength(value: string): number {
  let length = value.length
  for (let index = 0; index < value.length; index += 1) {
    const escaped = ATTRIBUTE_ESCAPES[value.charAt(index)]
    if (escaped) length += escaped.length - 1
  }
  return length
}

const MAX_SHOWN_LENGTH = 300

/** A verifier or a caller may hand over a value that cannot become a string, such as an object with no prototype. */
export function shown(value: unknown): string {
  try {
    return String(value).slice(0, MAX_SHOWN_LENGTH)
  } catch {
    return '(unprintable)'
  }
}
