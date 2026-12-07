import {
  type AbortSignalLike,
  type CaptureItem,
  type FetchResource,
  PackmeinError,
  RECORD_LIMITS,
  type ResourceRecord,
} from '@packmein/core'
import type { SavedGetters } from './getters.ts'

/** What a page's `fetch` reads: the saved `fetch` and answer readers, and the one limit. */
export interface PageFetcherOptions {
  /** `limits.resourceBytes`: a body over it is `oversized`, whether the length was declared or only counted. */
  resourceBytes: number
  saved: SavedGetters
}

type Outcome = { status: 'loaded'; bytes: Uint8Array } | { status: 'failed' | 'oversized' }

const ABORTED_MESSAGE = 'the capture was aborted'
const NO_BYTES = new Uint8Array(0)
/** The longest address that the report shows of a `data:` address: its type and encoding, not its payload. */
const DATA_ADDRESS_HEAD = /^data:[^,]{0,100},?/i

/**
 * The address as the report shows it. A `data:` address holds the whole file, which the report must
 * not repeat, so only its head is kept.
 */
export function shownAddress(url: string): string {
  const head = DATA_ADDRESS_HEAD.exec(url)
  return head === null || head[0].length === url.length ? url : `${head[0]}...`
}

function parseLength(text: string | null): number | undefined {
  if (text === null || !/^[0-9]{1,15}$/.test(text)) return undefined
  return +text
}

function joined(pieces: readonly Uint8Array[], total: number): Uint8Array {
  const bytes = new Uint8Array(total)
  let at = 0
  for (const piece of pieces) {
    bytes.set(piece, at)
    at += piece.length
  }
  return bytes
}

/** `fetch`es with the page's saved functions only, so a page that replaced `Response` cannot alter an answer. */
function createReader(saved: SavedGetters, resourceBytes: number) {
  const { call } = saved

  /** Stops a body that nobody will read; a failure to stop changes nothing. */
  async function drop(reader: unknown): Promise<void> {
    try {
      if (saved.readerCancel !== undefined) await call(saved.readerCancel, reader as object)
    } catch {
      // The body is already closed or broken.
    }
  }

  async function readBody(reader: object): Promise<Outcome> {
    const { readerRead } = saved
    if (readerRead === undefined) return { status: 'failed' }
    const pieces: Uint8Array[] = []
    let total = 0
    for (;;) {
      const step = (await call(readerRead, reader)) as { done?: unknown; value?: unknown }
      if (step.done === true) return { status: 'loaded', bytes: joined(pieces, total) }
      const piece = step.value
      if (!(piece instanceof Uint8Array)) return { status: 'failed' }
      total += piece.length
      if (total > resourceBytes) {
        await drop(reader)
        return { status: 'oversized' }
      }
      pieces.push(piece)
    }
  }

  async function declaredLength(response: object): Promise<number | undefined> {
    if (saved.responseHeaders === undefined || saved.headersGet === undefined) return undefined
    const headers = call(saved.responseHeaders, response)
    if (typeof headers !== 'object' || headers === null) return undefined
    return parseLength(call(saved.headersGet, headers, ['content-length']))
  }

  /** The body of `response`, read whole up to the limit, so that a failure comes before any item. */
  async function readResponse(response: object): Promise<Outcome> {
    const { responseOk, responseBody, getReader } = saved
    if (responseOk === undefined || responseBody === undefined || getReader === undefined) {
      return { status: 'failed' }
    }
    const body = call(responseBody, response)
    if (typeof body !== 'object' || body === null) {
      return call(responseOk, response) === true
        ? { status: 'loaded', bytes: NO_BYTES }
        : { status: 'failed' }
    }
    const reader = call(getReader, body)
    if (typeof reader !== 'object' || reader === null) return { status: 'failed' }
    if (call(responseOk, response) !== true) {
      await drop(reader)
      return { status: 'failed' }
    }
    const declared = await declaredLength(response)
    if (declared !== undefined && declared > resourceBytes) {
      await drop(reader)
      return { status: 'oversized' }
    }
    try {
      return await readBody(reader)
    } catch (cause) {
      await drop(reader)
      throw cause
    }
  }

  return async function read(url: string, signal: AbortSignalLike | undefined): Promise<Outcome> {
    if (saved.fetch === undefined) return { status: 'failed' }
    try {
      // Cookies only for the page's own origin; the HTTP cache supplies what the page already drew.
      const init = { credentials: 'same-origin', cache: 'force-cache', signal }
      const response = await call(saved.fetch, saved.global, [url, init])
      if (typeof response !== 'object' || response === null) return { status: 'failed' }
      return await readResponse(response)
    } catch (cause) {
      if (signal?.aborted === true) throw new PackmeinError('ABORTED', ABORTED_MESSAGE, { cause })
      // A network error, or a cross-origin answer that the page may not read.
      return { status: 'failed' }
    }
  }
}

function* chunksOf(handle: string, bytes: Uint8Array): Generator<CaptureItem> {
  const size = RECORD_LIMITS.chunkBytes
  let index = 0
  let start = 0
  do {
    const end = start + size
    yield {
      kind: 'chunk',
      handle,
      index,
      data: bytes.subarray(start, end),
      last: end >= bytes.length,
    }
    index += 1
    start = end
  } while (start < bytes.length)
}

/**
 * The page's own `fetch` as a `fetchResource` hook. The resource's handle is its address. A body is
 * read whole, up to `resourceBytes`, before the header is given, so that a failure halfway is a
 * `failed` header and not a half-written resource. The bytes can differ from what the page drew, so
 * every header says `via: 'fetch'`.
 */
export function createPageFetcher(options: PageFetcherOptions): FetchResource {
  const { resourceBytes, saved } = options
  if (!Number.isSafeInteger(resourceBytes) || resourceBytes < 0) {
    throw new PackmeinError('INVALID_INPUT', 'limits.resourceBytes is not a non-negative integer')
  }
  const read = createReader(saved, resourceBytes)
  return async function* fetchResource(request, signal) {
    const { url } = request
    const outcome = await read(url, signal)
    const header: ResourceRecord = {
      kind: 'resource',
      handle: url,
      url: shownAddress(url),
      status: outcome.status,
      via: 'fetch',
    }
    yield header
    if (outcome.status === 'loaded') yield* chunksOf(url, outcome.bytes)
  }
}
