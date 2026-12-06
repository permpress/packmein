import { createSha256 } from './sha256.ts'
import { SNIFF_BYTES, sniffMediaType } from './sniff.ts'

/** What the packer finds out about a resource from its bytes alone. */
export interface Fingerprint {
  bytes: number
  sha256: string
  /** `undefined` when the first bytes match no known signature, or there are none. */
  mediaType: string | undefined
}

/** Reads the chunks of one resource in order, keeping a hash, a count and at most `SNIFF_BYTES` bytes. */
export interface FingerprintReader {
  add(data: Uint8Array): void
  /** Ends the reading; call it once, after the last `add`. */
  finish(): Fingerprint
}

export function createFingerprintReader(): FingerprintReader {
  const hash = createSha256()
  const head = new Uint8Array(SNIFF_BYTES)
  let headLength = 0
  let bytes = 0

  return {
    add(data) {
      hash.update(data)
      bytes += data.length
      // A first chunk shorter than the signature is joined with the next ones.
      const copied = Math.min(SNIFF_BYTES - headLength, data.length)
      head.set(data.subarray(0, copied), headLength)
      headLength += copied
    },
    finish() {
      return {
        bytes,
        sha256: hash.digestHex(),
        mediaType: sniffMediaType(head.subarray(0, headLength)),
      }
    },
  }
}
