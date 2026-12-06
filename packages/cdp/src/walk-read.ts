import { PackmeinError } from '@packmein/core'
import { CdpError, type CdpSendOptions, type CdpSession } from './client.ts'

/**
 * The longest piece of a result that one command returns, in characters. Research E8 found pieces
 * of 4 to 16 MiB cheap and one message of 100 MiB hung the driver.
 */
export const SLICE_CHARS = 4 * 1024 * 1024
/** A slice must hold at least one surrogate pair so that every read moves forward. */
const MIN_SLICE_CHARS = 2
/**
 * The most characters of one result that the host reads. The host holds every slice, joins them and
 * parses the text, so a result is several times its own size in memory; V8's longest string is
 * about 512 Mi characters. A page is refused above this rather than failing with a bare RangeError.
 */
export const MAX_READ_CHARS = 128 * 1024 * 1024
/** The text in a script error that says the hook was not there; `evaluateInContext` turns it into `hook-missing`. */
export const HOOK_MISSING_MARK = 'packmein-hook-missing'
/** Releasing the held text must not wait long: the context may already be gone. */
const RELEASE_TIMEOUT_MS = 2_000

export interface ReadOptions {
  /** Where the text is kept between reads: a property of the context's global, named so that no page can guess it. */
  holder: string
  /** Characters per read; `SLICE_CHARS` if left out. */
  sliceChars?: number | undefined
  /** `MAX_READ_CHARS` if left out; a longer result is refused before any slice is read. */
  maxChars?: number | undefined
  signal?: AbortSignal | undefined
  timeoutMs?: number | undefined
}

interface Evaluated<Value> {
  result: { value?: Value }
  exceptionDetails?: { text?: unknown; exception?: { description?: unknown } }
}

/** Chrome's words for a context that a navigation or a close took away. */
const CONTEXT_LOST = /context|navigated or closed/i

/** A script error or a lost context, as Chrome words it, never trusted as a whole message. */
const quoted = (value: unknown): string =>
  (typeof value === 'string' ? value : 'no message').slice(0, 200).replace(/[^\x20-\x7e]/g, '?')

/** Runs `expression` in one execution context and returns its value, which must be JSON. */
export async function evaluateInContext<Value>(
  session: CdpSession,
  contextId: number,
  expression: string,
  sendOptions: Omit<CdpSendOptions, 'sessionId'>,
): Promise<Value> {
  let answer: Evaluated<Value> | undefined
  try {
    answer = await session.send<Evaluated<Value>>(
      'Runtime.evaluate',
      { expression, contextId, returnByValue: true },
      sendOptions,
    )
  } catch (error) {
    if (error instanceof CdpError && error.kind === 'command' && CONTEXT_LOST.test(error.message)) {
      // Chrome's reply for a context that a navigation destroyed.
      throw new PackmeinError(
        'NAVIGATION',
        `the page's document was gone before it was copied: ${quoted(error.message)}`,
        { cause: error },
      )
    }
    throw error
  }
  const { exceptionDetails, result } = answer ?? {}
  if (exceptionDetails !== undefined) {
    const text = exceptionDetails.exception?.description ?? exceptionDetails.text
    if (typeof text === 'string' && text.includes(HOOK_MISSING_MARK)) {
      throw new CdpError(
        'hook-missing',
        'the install script left no frozen hook in the isolated world, so nothing was copied',
      )
    }
    throw new CdpError('protocol', `the walk threw in the page: ${quoted(text)}`)
  }
  return result?.value as Value
}

/** The text is kept in the context, not sent: only its length comes back. */
const keepExpression = (holder: string, textExpression: string): string =>
  `(() => {
    const text = ${textExpression};
    if (typeof text !== 'string') throw new TypeError('the result is not text');
    Object.defineProperty(globalThis, ${JSON.stringify(holder)}, { value: text, configurable: true });
    return text.length;
  })()`

/** A cut never falls between the two halves of a surrogate pair, which would turn both into U+FFFD on the way. */
const sliceExpression = (holder: string, start: number, sliceChars: number): string =>
  `(() => {
    const text = globalThis[${JSON.stringify(holder)}];
    let end = Math.min(${start} + ${sliceChars}, text.length);
    const lastCode = text.charCodeAt(end - 1);
    if (end < text.length && lastCode >= 0xd800 && lastCode <= 0xdbff) end -= 1;
    return { piece: text.slice(${start}, end), end };
  })()`

const releaseExpression = (holder: string): string =>
  `(() => { delete globalThis[${JSON.stringify(holder)}]; return true })()`

function checkedLength(length: unknown): number {
  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0) {
    throw new CdpError('protocol', 'the page reported a length that is not a count')
  }
  return length
}

function checkedSlice(
  answer: unknown,
  start: number,
  total: number,
): { piece: string; end: number } {
  const { piece, end } = (answer ?? {}) as { piece?: unknown; end?: unknown }
  const isForward = typeof end === 'number' && end > start && end <= total
  if (typeof piece !== 'string' || !isForward || piece.length !== end - start) {
    throw new CdpError('protocol', 'the page answered a read with a piece that does not fit')
  }
  return { piece, end }
}

/**
 * Runs `textExpression` in the context, keeps its text there, reads it back in slices of at most
 * `sliceChars` characters, and releases it, also on failure. The text comes back whole and byte
 * for byte as the page held it, so a result larger than one message is not cut.
 */
export async function readText(
  session: CdpSession,
  contextId: number,
  textExpression: string,
  options: ReadOptions,
): Promise<string> {
  const { holder, signal, timeoutMs, sliceChars = SLICE_CHARS, maxChars = MAX_READ_CHARS } = options
  if (!Number.isInteger(sliceChars) || sliceChars < MIN_SLICE_CHARS) {
    throw new PackmeinError(
      'INVALID_INPUT',
      `sliceChars must be a whole number of at least ${MIN_SLICE_CHARS}`,
    )
  }
  const sendOptions = { signal, timeoutMs }
  try {
    const total = checkedLength(
      await evaluateInContext<unknown>(
        session,
        contextId,
        keepExpression(holder, textExpression),
        sendOptions,
      ),
    )
    if (total > maxChars) {
      throw new PackmeinError(
        'INVALID_INPUT',
        `the page's copy is ${total} characters, over the ${maxChars} that the host reads`,
      )
    }
    const pieces: string[] = []
    for (let start = 0; start < total; ) {
      const answer = await evaluateInContext<unknown>(
        session,
        contextId,
        sliceExpression(holder, start, sliceChars),
        sendOptions,
      )
      const { piece, end } = checkedSlice(answer, start, total)
      pieces.push(piece)
      start = end
    }
    return pieces.join('')
  } finally {
    // A context that has gone took the text with it; the failure that matters is the one above.
    await evaluateInContext(session, contextId, releaseExpression(holder), {
      timeoutMs: RELEASE_TIMEOUT_MS,
    }).catch(() => {})
  }
}

/** `readText` of a JSON text, parsed. The page's data is untrusted: the caller checks what it holds. */
export async function readWalk(
  session: CdpSession,
  contextId: number,
  jsonExpression: string,
  options: ReadOptions,
): Promise<unknown> {
  const text = await readText(session, contextId, jsonExpression, options)
  try {
    return JSON.parse(text)
  } catch (cause) {
    throw new CdpError('protocol', 'the page returned a result that is not JSON', { cause })
  }
}
