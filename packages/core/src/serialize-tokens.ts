import { PackmeinError } from './errors.ts'

const NONCE_BYTES = 16
const NONCE_HEX_LENGTH = NONCE_BYTES * 2
const NONCE_PATTERN = new RegExp(`^[0-9a-f]{${NONCE_HEX_LENGTH}}$`)
const NONCE_ATTEMPTS = 4
export const COUNTER_WIDTH = 8
export const TOKEN_COUNTER = new RegExp(`^[a-z0-9]{${COUNTER_WIDTH}}$`)
const COUNTER_BASE = 36
const COUNTER_LIMIT = COUNTER_BASE ** COUNTER_WIDTH
/** Lowercase letters and digits are base64 characters that no escaping or case folding changes. */
export const TOKEN_PREFIX = /^[a-z0-9]+$/

/** Core names no `crypto` type, so the one global it needs is described here. */
interface SecureRandom {
  getRandomValues: (bytes: Uint8Array) => Uint8Array
}

function secureRandomHex(byteCount: number): string {
  const secureRandom = (globalThis as { crypto?: SecureRandom }).crypto
  if (!secureRandom) {
    throw new PackmeinError(
      'UNSAFE_OUTPUT',
      'no secure random source to draw the token prefix from',
    )
  }
  const bytes = secureRandom.getRandomValues(new Uint8Array(byteCount))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * Draws `pm` and 32 random hex characters, again if any string holds them. `randomHex` is a
 * parameter so that tests can supply a fixed source. A page cannot guess a
 * nonce, so it cannot forge a token by splitting the prefix around an element that is dropped.
 */
export function chooseTokenPrefix(
  strings: Iterable<string>,
  randomHex: (bytes: number) => string = secureRandomHex,
): string {
  const pageStrings = [...strings]
  for (let attempt = 0; attempt < NONCE_ATTEMPTS; attempt += 1) {
    const nonce = randomHex(NONCE_BYTES)
    if (!NONCE_PATTERN.test(nonce)) {
      throw new PackmeinError('UNSAFE_OUTPUT', 'the random source did not give 32 hex characters')
    }
    const prefix = `pm${nonce}`
    if (!pageStrings.some((text) => text.includes(prefix))) return prefix
  }
  throw new PackmeinError('UNSAFE_OUTPUT', 'the random source keeps repeating a prefix')
}

/** Counts from 0 in base 36, padded to 8 characters, so no token is the start of another. */
export function createTokenCounter(): () => string {
  let count = 0
  return () => {
    if (count >= COUNTER_LIMIT) {
      throw new PackmeinError('INVALID_INPUT', 'too many tokens in one capture')
    }
    const counter = count.toString(COUNTER_BASE).padStart(COUNTER_WIDTH, '0')
    count += 1
    return counter
  }
}
