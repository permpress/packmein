import { PackmeinError } from '@packmein/core'
import { decodeBase64 } from './base64.ts'
import { CdpError, type CdpSession } from './client.ts'

/** The most that one `IO.read` asks for. A reply holds the pieces as base64, so it stays far below a message. */
export const IO_READ_BYTES = 4 * 1024 * 1024
/** Room in a message for the JSON around the data. */
const SLACK_CHARS = 4096
/** A JSON string holds a control character as six characters, `\u00XX`. */
const JSON_ESCAPE_FACTOR = 6
/** Reads in a row that answered with no data and no end: a stream that never ends is a failure, not a wait. */
const MAX_EMPTY_READS = 8
const CLOSE_TIMEOUT_MS = 5_000

export type StreamResult = { kind: 'bytes'; bytes: Uint8Array } | { kind: 'too-large' }

export interface StreamOptions {
  /** More than this many bytes is `too-large`, and the rest is not read. */
  maxBytes: number
  /** The longest reply, in characters, that the connection carries. */
  messageChars: number
  signal?: AbortSignal | undefined
}

/** How many bytes one read asks for, so that even a reply of escaped text fits in a message. */
function ioReadSize(messageChars: number): number {
  const room = Math.max(0, messageChars - SLACK_CHARS)
  return Math.min(IO_READ_BYTES, Math.floor(room / JSON_ESCAPE_FACTOR))
}

/** Closes a stream handle. A handle that is already gone is no failure. */
export async function closeStream(session: CdpSession, handle: string): Promise<void> {
  await session.send('IO.close', { handle }, { timeoutMs: CLOSE_TIMEOUT_MS }).catch(() => {})
}

function readReply(reply: unknown): { data: Uint8Array; eof: boolean } {
  const { data, base64Encoded, eof } = (reply ?? {}) as Record<string, unknown>
  if (typeof data !== 'string' || typeof eof !== 'boolean') {
    throw new CdpError('protocol', 'IO.read answered with no data or no end flag')
  }
  const bytes = base64Encoded === true ? decodeBase64(data) : new TextEncoder().encode(data)
  if (bytes === undefined)
    throw new CdpError('protocol', 'IO.read answered with data that is not base64')
  return { data: bytes, eof }
}

/**
 * Reads a stream to its end in pieces and closes it, also after a failure or an abort. Nothing is
 * returned for a stream that failed halfway: the pieces so far are dropped.
 */
export async function readStream(
  session: CdpSession,
  handle: string,
  options: StreamOptions,
): Promise<StreamResult> {
  const { maxBytes, messageChars, signal } = options
  const size = ioReadSize(messageChars)
  try {
    if (size < 1)
      throw new PackmeinError('INVALID_INPUT', 'the message limit is too small to read a stream')
    const pieces: Uint8Array[] = []
    let total = 0
    let emptyReads = 0
    for (;;) {
      signal?.throwIfAborted()
      const reply = await session.send('IO.read', { handle, size }, signal ? { signal } : undefined)
      const { data, eof } = readReply(reply)
      total += data.length
      if (total > maxBytes) return { kind: 'too-large' }
      if (data.length > 0) pieces.push(data)
      emptyReads = data.length === 0 && !eof ? emptyReads + 1 : 0
      if (emptyReads >= MAX_EMPTY_READS) {
        throw new CdpError('protocol', 'IO.read kept answering with no data and no end')
      }
      if (eof) break
    }
    const bytes = new Uint8Array(total)
    let offset = 0
    for (const piece of pieces) {
      bytes.set(piece, offset)
      offset += piece.length
    }
    return { kind: 'bytes', bytes }
  } finally {
    await closeStream(session, handle)
  }
}
