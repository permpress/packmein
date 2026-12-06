/** Each base64 character's value, or -1 for a byte that is not in the alphabet (padding included). */
const VALUES = new Int8Array(256).fill(-1)
for (const [value, character] of [
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/',
].entries()) {
  VALUES[character.charCodeAt(0)] = value
}
const PADDING = '='.charCodeAt(0)

function valueAt(text: string, index: number): number {
  const code = text.charCodeAt(index)
  return code < 256 ? (VALUES[code] as number) : -1
}

function countPadding(text: string): 0 | 1 | 2 {
  if (text.length === 0) return 0
  if (text.charCodeAt(text.length - 1) !== PADDING) return 0
  return text.charCodeAt(text.length - 2) === PADDING ? 2 : 1
}

/**
 * Decodes standard base64 straight into one array of the exact size: `atob` would first build a
 * string of the bytes, and a body may be tens of megabytes. Returns `undefined` for text that is not
 * valid base64 (a wrong length, a character outside the alphabet, padding in the middle).
 */
export function decodeBase64(text: string): Uint8Array | undefined {
  const length = text.length
  if (length % 4 !== 0) return undefined
  const padding = countPadding(text)
  const bytes = new Uint8Array((length / 4) * 3 - padding)
  const lastGroup = length - 4
  let written = 0
  for (let start = 0; start < length; start += 4) {
    const isLast = start === lastGroup
    const first = valueAt(text, start)
    const second = valueAt(text, start + 1)
    const third = isLast && padding === 2 ? 0 : valueAt(text, start + 2)
    const fourth = isLast && padding >= 1 ? 0 : valueAt(text, start + 3)
    // A value of -1 sets the sign bit, so one test covers all four.
    if ((first | second | third | fourth) < 0) return undefined
    const group = (first << 18) | (second << 12) | (third << 6) | fourth
    bytes[written] = group >> 16
    if (written + 1 < bytes.length) bytes[written + 1] = (group >> 8) & 255
    if (written + 2 < bytes.length) bytes[written + 2] = group & 255
    written += 3
  }
  return bytes
}
