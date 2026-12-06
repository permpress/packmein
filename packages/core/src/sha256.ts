/** A SHA-256 digest computed piece by piece, so a resource is never joined in memory. */
export interface Sha256 {
  update(data: Uint8Array): void
  /** Ends the hash: call it once, and call `update` no more. */
  digestHex(): string
}

/** FIPS 180-4, section 5.3.3: the first 32 bits of the square roots of the first 8 primes. */
const INITIAL_STATE = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]

/** FIPS 180-4, section 4.2.2: the first 32 bits of the cube roots of the first 64 primes. */
const ROUND_CONSTANTS = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

const BLOCK_BYTES = 64
/** The message length, in bits, that ends the last block. */
const LENGTH_FIELD_BYTES = 8
const ROUNDS = 64

function rotateRight(value: number, count: number): number {
  return (value >>> count) | (value << (32 - count))
}

export function createSha256(): Sha256 {
  const state = Uint32Array.from(INITIAL_STATE)
  const schedule = new Uint32Array(ROUNDS)
  /** Bytes of the block still being filled; never more than `BLOCK_BYTES - 1` between calls. */
  const pending = new Uint8Array(BLOCK_BYTES)
  let pendingCount = 0
  let totalBytes = 0
  let finished = false

  /** Mixes one 64-byte block, which starts at `offset` in `bytes`, into the state. */
  function compress(bytes: Uint8Array, offset: number): void {
    for (let index = 0; index < 16; index += 1) {
      const at = offset + index * 4
      schedule[index] =
        ((bytes[at] as number) << 24) |
        ((bytes[at + 1] as number) << 16) |
        ((bytes[at + 2] as number) << 8) |
        (bytes[at + 3] as number)
    }
    for (let index = 16; index < ROUNDS; index += 1) {
      const older = schedule[index - 15] as number
      const recent = schedule[index - 2] as number
      const smallSigma0 = rotateRight(older, 7) ^ rotateRight(older, 18) ^ (older >>> 3)
      const smallSigma1 = rotateRight(recent, 17) ^ rotateRight(recent, 19) ^ (recent >>> 10)
      schedule[index] =
        (schedule[index - 16] as number) +
        smallSigma0 +
        (schedule[index - 7] as number) +
        smallSigma1
    }
    let a = state[0] as number
    let b = state[1] as number
    let c = state[2] as number
    let d = state[3] as number
    let e = state[4] as number
    let f = state[5] as number
    let g = state[6] as number
    let h = state[7] as number
    for (let index = 0; index < ROUNDS; index += 1) {
      const sumE = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25)
      const choose = (e & f) ^ (~e & g)
      const temp1 =
        (h + sumE + choose + (ROUND_CONSTANTS[index] as number) + (schedule[index] as number)) | 0
      const sumA = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22)
      const majority = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (sumA + majority) | 0
      h = g
      g = f
      f = e
      e = (d + temp1) | 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) | 0
    }
    // Each store keeps the sum modulo 2^32, as the Uint32Array wraps it.
    state[0] = (state[0] as number) + a
    state[1] = (state[1] as number) + b
    state[2] = (state[2] as number) + c
    state[3] = (state[3] as number) + d
    state[4] = (state[4] as number) + e
    state[5] = (state[5] as number) + f
    state[6] = (state[6] as number) + g
    state[7] = (state[7] as number) + h
  }

  function update(data: Uint8Array): void {
    if (finished) throw new Error('the hash was already finished')
    totalBytes += data.length
    let offset = 0
    if (pendingCount > 0) {
      const taken = Math.min(BLOCK_BYTES - pendingCount, data.length)
      pending.set(data.subarray(0, taken), pendingCount)
      pendingCount += taken
      offset = taken
      if (pendingCount < BLOCK_BYTES) return
      compress(pending, 0)
      pendingCount = 0
    }
    for (; offset + BLOCK_BYTES <= data.length; offset += BLOCK_BYTES) compress(data, offset)
    pending.set(data.subarray(offset), 0)
    pendingCount = data.length - offset
  }

  function digestHex(): string {
    // Padding: a 1 bit (the byte 0x80), zeros up to the length field, then the length in bits.
    // The length is read first, because `update` adds the padding to `totalBytes`.
    const lengthInBits = totalBytes * 8
    const zeros =
      (BLOCK_BYTES - ((pendingCount + 1 + LENGTH_FIELD_BYTES) % BLOCK_BYTES)) % BLOCK_BYTES
    const padding = new Uint8Array(1 + zeros + LENGTH_FIELD_BYTES)
    padding[0] = 0x80
    const view = new DataView(padding.buffer)
    view.setUint32(padding.length - LENGTH_FIELD_BYTES, Math.floor(lengthInBits / 2 ** 32))
    view.setUint32(padding.length - LENGTH_FIELD_BYTES / 2, lengthInBits >>> 0)
    update(padding)
    finished = true
    return Array.from(state, (word) => word.toString(16).padStart(8, '0')).join('')
  }

  return { update, digestHex }
}
