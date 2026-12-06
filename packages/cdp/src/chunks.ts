import {
  PackmeinError,
  RECORD_LIMITS,
  type ResourceChunk,
  type ResourceHandle,
} from '@packmein/core'

/**
 * The pieces a body is stored in, each at most `RECORD_LIMITS.chunkBytes` long. An empty body is
 * one empty piece, so that every resource has a last chunk. The pieces are views of `bytes`.
 */
export function splitIntoPieces(bytes: Uint8Array): Uint8Array[] {
  const pieces: Uint8Array[] = []
  for (let start = 0; start < bytes.length; start += RECORD_LIMITS.chunkBytes) {
    pieces.push(bytes.subarray(start, start + RECORD_LIMITS.chunkBytes))
  }
  return pieces.length > 0 ? pieces : [new Uint8Array(0)]
}

/**
 * Turns stored pieces into chunk items. Exactly one has `last: true`: the piece after which the
 * source ends, found by holding one piece back. `beforeEach` runs before each piece is handed
 * on, so that an abort ends the stream between chunks and never after a last one that was
 * promised and not sent.
 */
export async function* toChunks(
  handle: ResourceHandle,
  pieces: AsyncIterable<Uint8Array>,
  beforeEach: () => void,
): AsyncGenerator<ResourceChunk> {
  let held: Uint8Array | undefined
  let index = 0
  for await (const piece of pieces) {
    if (held !== undefined) {
      beforeEach()
      yield { kind: 'chunk', handle, index, data: held, last: false }
      index += 1
    }
    held = piece
  }
  // A stored body always has a piece, so none means that the spool lost it.
  if (held === undefined) {
    throw new PackmeinError('INVALID_INPUT', 'the spool holds no bytes for this resource')
  }
  beforeEach()
  yield { kind: 'chunk', handle, index, data: held, last: true }
}
