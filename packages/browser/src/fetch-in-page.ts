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

type SavedFetch = NonNullable<SavedGetters['fetch']>

type Outcome = { status: 'loaded'; bytes: Uint8Array } | { status: 'failed' | 'oversized' }

const ABORTED_MESSAGE = 'the capture was aborted'
const NO_BYTES = new Uint8Array(0)
const DATA_SCHEME_LOWER = 'data:'
const DATA_SCHEME_UPPER = 'DATA:'
/** The most of a `data:` address that the report shows: its type and encoding, not its payload. */
const DATA_HEAD_UNITS = 100

/** Whether `text` starts with `lower` or `upper` letter by letter, compared by index, so that no string method of the page runs. */
function startsWithEitherCase(text: string, lower: string, upper: string): boolean {
  if (text.length < lower.length) return false
  for (let at = 0; at < lower.length; at++) {
    if (text[at] !== lower[at] && text[at] !== upper[at]) return false
  }
  return true
}

/** The first index of `needle` in `text`, or -1; read by index, as the page may have replaced `String.prototype.indexOf`. */
function positionOf(text: string, needle: string): number {
  for (let start = 0; start + needle.length <= text.length; start++) {
    let matches = true
    for (let at = 0; matches && at < needle.length; at++) matches = text[start + at] === needle[at]
    if (matches) return start
  }
  return -1
}

/** The characters of `text` from `start` up to `end`, joined by hand, as the page may have replaced `String.prototype.slice`. */
function between(text: string, start: number, end: number): string {
  let part = ''
  for (let at = start; at < end; at++) part += text[at]
  return part
}

const SCHEME_SEPARATOR = '://'

/** The part of an address that holds credentials, between `//` and `@` before the first `/`, `?` or `#`: its end, or -1. */
function credentialsEnd(url: string, schemeEnd: number): number {
  let at = -1
  for (let index = schemeEnd + SCHEME_SEPARATOR.length; index < url.length; index++) {
    const letter = url[index]
    if (letter === '@') at = index
    else if (letter === '/' || letter === '?' || letter === '#') break
  }
  return at
}

/**
 * The address as the report shows it. A `data:` address holds the whole file, which the report must
 * not repeat, so only its head is kept. Credentials in an address are left out. Read by index: the
 * page may have replaced the string methods before the walker was installed.
 */
export function shownAddress(url: string): string {
  if (startsWithEitherCase(url, DATA_SCHEME_LOWER, DATA_SCHEME_UPPER)) {
    const comma = positionOf(url, ',')
    const headEnd = comma < 0 || comma > DATA_HEAD_UNITS ? DATA_HEAD_UNITS : comma + 1
    return headEnd >= url.length ? url : `${between(url, 0, headEnd)}...`
  }
  const schemeEnd = positionOf(url, SCHEME_SEPARATOR)
  if (schemeEnd < 0) return url
  const end = credentialsEnd(url, schemeEnd)
  if (end < 0) return url
  const hostStart = schemeEnd + SCHEME_SEPARATOR.length
  return `${between(url, 0, hostStart)}${between(url, end + 1, url.length)}`
}

/** The character code of `0`. */
const DIGIT_ZERO = 48
/** A count of 15 digits stays below 2^53, so it is exact. */
const MAX_LENGTH_DIGITS = 15

/** A `Content-Length` value as a count, or `undefined` for anything but 1 to 15 digits. */
function parseLength(text: string | null): number | undefined {
  if (text === null || text.length === 0 || text.length > MAX_LENGTH_DIGITS) return undefined
  let value = 0
  for (let at = 0; at < text.length; at++) {
    const digit = (text[at] as string).charCodeAt(0) - DIGIT_ZERO
    if (digit < 0 || digit > 9) return undefined
    value = value * 10 + digit
  }
  return value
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
  async function drop(reader: object): Promise<void> {
    try {
      if (saved.readerCancel !== undefined) await call(saved.readerCancel, reader)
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
    try {
      if (call(responseOk, response) !== true) {
        await drop(reader)
        return { status: 'failed' }
      }
      const declared = await declaredLength(response)
      if (declared !== undefined && declared > resourceBytes) {
        await drop(reader)
        return { status: 'oversized' }
      }
      return await readBody(reader)
    } catch (cause) {
      await drop(reader)
      throw cause
    }
  }

  /** One request. `'rejected'` is a network or CORS error, which another cache mode may cure. */
  async function attempt(
    url: string,
    signal: AbortSignal,
    cache: 'force-cache' | 'no-cache',
  ): Promise<Outcome | 'rejected'> {
    // Every member is set: `fetch` reads its options as a dictionary, so one that is left out
    // would be taken from `Object.prototype`. Cookies go only to the page's own origin.
    const init = saved.plain() as Record<string, unknown>
    init.method = 'GET'
    init.mode = 'cors'
    init.redirect = 'follow'
    init.credentials = 'same-origin'
    init.cache = cache
    init.signal = signal
    let response: unknown
    try {
      response = await call(saved.fetch as SavedFetch, saved.global, [url, init])
    } catch (cause) {
      if (signal.aborted) throw cause
      return 'rejected'
    }
    if (typeof response !== 'object' || response === null) return { status: 'failed' }
    return readResponse(response)
  }

  async function fetchPastCache(url: string, signal: AbortSignal): Promise<Outcome> {
    const second = await attempt(url, signal, 'no-cache')
    return second === 'rejected' ? { status: 'failed' } : second
  }

  return async function read(url: string, signal: AbortSignalLike | undefined): Promise<Outcome> {
    if (saved.fetch === undefined) return { status: 'failed' }
    // `fetch` takes only a real `AbortSignal`, and the host's may be any `AbortSignalLike`.
    const controller = new AbortController()
    const stop = () => controller.abort()
    try {
      if (signal?.aborted === true) stop()
      signal?.addEventListener('abort', stop)
      // The HTTP cache first, which supplies what the page already drew. A server that sends its
      // CORS header only to a request that has an origin leaves a cached copy that fails the check,
      // so a rejection is tried once more past the cache.
      const first = await attempt(url, controller.signal, 'force-cache')
      return first === 'rejected' ? await fetchPastCache(url, controller.signal) : first
    } catch (cause) {
      if (signal?.aborted === true) throw new PackmeinError('ABORTED', ABORTED_MESSAGE, { cause })
      return { status: 'failed' }
    } finally {
      signal?.removeEventListener('abort', stop)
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
 * The page's own `fetch` as a `fetchResource` hook. Its items name the address as their handle, which
 * `snapshot` replaces with the request's own. A body is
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
