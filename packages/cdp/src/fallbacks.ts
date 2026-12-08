import { PackmeinError } from '@packmein/core'
import { decodeBase64 } from './base64.ts'
import type { MissReason } from './body.ts'
import { CdpError, type CdpSession } from './client.ts'
import { closeStream, readStream } from './io-stream.ts'
import { createOrFindIsolatedWorld } from './world.ts'

/** The `via` of bytes that Chrome gave from its own copy of a resource. */
export const VIA_CONTENT = 'content'
/** The `via` of bytes that Chrome loaded again. They may differ from the bytes the page showed. */
export const VIA_NETWORK = 'network'
/** The `via` of a `blob:` read by a `fetch` in an isolated world. */
export const VIA_ISOLATED_FETCH = 'isolated-fetch'

export type RescueVia = typeof VIA_CONTENT | typeof VIA_NETWORK | typeof VIA_ISOLATED_FETCH

/** A frame and the session that holds it. A frame of the page's own process shares the page's session. */
export interface Place {
  session: CdpSession
  /** Undefined means the main frame of the session. */
  frameId: string | undefined
}

interface RescueLimits {
  resourceBytes: number
  messageChars: number
}

export interface RescueInput {
  url: string
  /** Why the read at load gave nothing. */
  reason: MissReason
  /** The frame that made the request, when the page made one. */
  owner: Place | undefined
  /** The main frame, where a `blob:` is read when no request names its frame. */
  top: Place | undefined
  /** Places to retry a refused network read from, nearest same-origin ancestor first. Asked only after a refusal. */
  ancestors(): Promise<Place[]>
  limits: RescueLimits
  signal?: AbortSignal | undefined
}

export type Rescued =
  | { kind: 'bytes'; bytes: Uint8Array; via: RescueVia; mediaType: string | undefined }
  | { kind: 'oversized' }
  | { kind: 'none' }

/** What one method made of a request. A `miss` lets the next method try. */
type Attempt =
  | { kind: 'bytes'; bytes: Uint8Array; mediaType?: string | undefined; reencoded?: true }
  | { kind: 'oversized' }
  | { kind: 'miss' }
  /** The network read was refused (a policy of the frame, an error, a status of 400 or more): another frame may be asked. */
  | { kind: 'refused' }

const MISS: Attempt = { kind: 'miss' }
const encoder = new TextEncoder()

/** The messages of a failed command are Chrome's; the failure of one method leaves the next method to try. */
async function orMiss(work: () => Promise<Attempt>): Promise<Attempt> {
  try {
    return await work()
  } catch (error) {
    const isClosed = error instanceof CdpError && error.kind === 'closed'
    const isMethodFailure =
      (error instanceof CdpError && !isClosed) ||
      (error instanceof PackmeinError && error.code === 'NAVIGATION')
    if (isMethodFailure) return MISS
    throw error
  }
}

/** `Page.getResourceContent`: Chrome's own copy. A text type comes back decoded, so it is marked `reencoded`. */
export async function fromContent(
  place: Place,
  url: string,
  limits: RescueLimits,
  signal?: AbortSignal,
): Promise<Attempt> {
  const reply = await place.session.send(
    'Page.getResourceContent',
    { frameId: place.frameId, url },
    signal ? { signal } : undefined,
  )
  const { content, base64Encoded } = (reply ?? {}) as { content?: unknown; base64Encoded?: unknown }
  if (typeof content !== 'string' || content.length === 0) return MISS
  if (base64Encoded === true) {
    const bytes = decodeBase64(content)
    if (bytes === undefined || bytes.length === 0) return MISS
    return bytes.length > limits.resourceBytes ? { kind: 'oversized' } : { kind: 'bytes', bytes }
  }
  const bytes = encoder.encode(content)
  if (bytes.length > limits.resourceBytes) return { kind: 'oversized' }
  return { kind: 'bytes', bytes, reencoded: true }
}

interface NetworkResource {
  success?: unknown
  httpStatusCode?: unknown
  stream?: unknown
  headers?: unknown
}

function mediaTypeOf(headers: unknown): string | undefined {
  if (typeof headers !== 'object' || headers === null) return undefined
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === 'content-type' && typeof value === 'string') {
      return value.split(';')[0]?.trim().toLowerCase() || undefined
    }
  }
  return undefined
}

/** The checks on the answer to `loadNetworkResource`, before any byte is read. */
function usableStream(resource: NetworkResource): string | undefined {
  const { success, httpStatusCode, stream } = resource
  if (success !== true || typeof stream !== 'string') return undefined
  if (typeof httpStatusCode !== 'number' || httpStatusCode >= 400 || httpStatusCode === 206)
    return undefined
  return stream
}

/**
 * `Network.loadNetworkResource` from the frame, without cookies of its own (this is not "cookies
 * off": the context's setting holds) and with the cache allowed. The bytes may differ from those
 * the page showed. Answers `refused` when another frame may be tried.
 */
export async function fromNetwork(
  place: Place,
  url: string,
  limits: RescueLimits,
  signal?: AbortSignal,
): Promise<Attempt> {
  let reply: { resource?: NetworkResource } | undefined
  try {
    reply = await place.session.send<{ resource?: NetworkResource }>(
      'Network.loadNetworkResource',
      {
        ...(place.frameId === undefined ? {} : { frameId: place.frameId }),
        url,
        options: { disableCache: false, includeCredentials: false },
      },
      signal ? { signal } : undefined,
    )
  } catch (error) {
    // A frame's content security policy is refused as a command error ("CSP violation").
    if (error instanceof CdpError && error.kind === 'command') return { kind: 'refused' }
    throw error
  }
  const resource = reply?.resource ?? {}
  const handle = usableStream(resource)
  if (handle === undefined) {
    // Close what Chrome opened even though the answer is refused.
    if (typeof resource.stream === 'string') await closeStream(place.session, resource.stream)
    return { kind: 'refused' }
  }
  const read = await readStream(place.session, handle, {
    ...limits,
    maxBytes: limits.resourceBytes,
    signal,
  })
  if (read.kind === 'too-large') return { kind: 'oversized' }
  // An empty body is no answer, unless the server said there is none.
  if (read.bytes.length === 0 && resource.httpStatusCode !== 204) return MISS
  return { kind: 'bytes', bytes: read.bytes, mediaType: mediaTypeOf(resource.headers) }
}

/** The slice of a blob that one read returns, before base64. */
const BLOB_SLICE_BYTES = 4 * 1024 * 1024

function randomName(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  return `pm_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

const keepBlob = (holder: string, url: string, limit: number): string => `(async () => {
  const blob = await (await fetch(${JSON.stringify(url)})).blob();
  if (blob.size > ${limit}) return { size: blob.size, tooLarge: true };
  Object.defineProperty(globalThis, ${JSON.stringify(holder)}, { value: blob, configurable: true });
  return { size: blob.size, type: blob.type };
})()`

const sliceBlob = (holder: string, start: number): string => `(async () => {
  const bytes = new Uint8Array(await globalThis[${JSON.stringify(holder)}].slice(${start}, ${start + BLOB_SLICE_BYTES}).arrayBuffer());
  let text = '';
  for (let at = 0; at < bytes.length; at += 8192) text += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(text);
})()`

async function evaluate<Value>(
  session: CdpSession,
  contextId: number,
  expression: string,
  signal: AbortSignal | undefined,
): Promise<Value> {
  const answer = await session.send<{ result?: { value?: Value }; exceptionDetails?: unknown }>(
    'Runtime.evaluate',
    { expression, contextId, awaitPromise: true, returnByValue: true },
    signal ? { signal } : undefined,
  )
  if (answer?.exceptionDetails !== undefined) {
    throw new CdpError('protocol', 'the fetch of the blob threw in the page')
  }
  return answer?.result?.value as Value
}

/**
 * Reads a `blob:` address with `fetch` in a world of the frame that the page cannot reach. The
 * blob stays in that world and comes out in slices, and is released afterwards. A blob over the
 * limit is measured and not read.
 */
export async function fromBlob(
  place: Place,
  url: string,
  limits: RescueLimits,
  signal?: AbortSignal,
): Promise<Attempt> {
  const { session } = place
  const world = await createOrFindIsolatedWorld(
    session,
    randomName(),
    undefined,
    signal,
    place.frameId,
  )
  const holder = randomName()
  try {
    const kept = await evaluate<{ size?: unknown; type?: unknown; tooLarge?: unknown }>(
      session,
      world.contextId,
      keepBlob(holder, url, limits.resourceBytes),
      signal,
    )
    if (kept?.tooLarge === true) return { kind: 'oversized' }
    const size = kept?.size
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) return MISS
    if (size === 0) return MISS
    const bytes = new Uint8Array(size)
    for (let start = 0; start < size; start += BLOB_SLICE_BYTES) {
      const text = await evaluate<unknown>(
        session,
        world.contextId,
        sliceBlob(holder, start),
        signal,
      )
      const piece = typeof text === 'string' ? decodeBase64(text) : undefined
      if (piece === undefined || start + piece.length > size) return MISS
      bytes.set(piece, start)
    }
    return {
      kind: 'bytes',
      bytes,
      mediaType: typeof kept.type === 'string' && kept.type !== '' ? kept.type : undefined,
    }
  } finally {
    await session
      .send(
        'Runtime.evaluate',
        {
          expression: `delete globalThis[${JSON.stringify(holder)}]`,
          contextId: world.contextId,
        },
        { timeoutMs: 2_000 },
      )
      .catch(() => {})
  }
}

/** Reasons that the read at load left no bytes but that another method may still give them. */
const RESCUABLE: ReadonlySet<MissReason> = new Set([
  'partial-206',
  'empty-304',
  'empty-body',
  'size-unknown',
  'too-large-for-load',
  'text-recoded',
  'bad-body',
  'read-failed',
  'deferred',
])

export function canRescue(url: string, reason: MissReason): boolean {
  return url.startsWith('blob:') ? true : RESCUABLE.has(reason)
}

async function networkFromFrames(input: RescueInput, owner: Place): Promise<Attempt> {
  const first = await orMiss(() => fromNetwork(owner, input.url, input.limits, input.signal))
  if (first.kind !== 'refused') return first
  // A frame whose policy refuses the load may be allowed by the page that holds it.
  const [nearest] = await input.ancestors().catch(() => [])
  if (nearest === undefined) return first
  return orMiss(() => fromNetwork(nearest, input.url, input.limits, input.signal))
}

function finish(attempt: Attempt, via: RescueVia): Rescued | undefined {
  if (attempt.kind === 'oversized') return { kind: 'oversized' }
  if (attempt.kind === 'bytes') {
    return { kind: 'bytes', bytes: attempt.bytes, via, mediaType: attempt.mediaType }
  }
  return undefined
}

/**
 * The methods that run after the read at load, in order, stopping at the first that answers: the
 * content read, then the network read, then for `blob:` an isolated-world fetch. A text answer of
 * the content read is kept aside and used only when the network read gave nothing, because Chrome
 * decoded it. There is no fetch from the host.
 */
export async function rescue(input: RescueInput): Promise<Rescued> {
  if (input.url.startsWith('blob:')) {
    const place = input.owner ?? input.top
    if (place === undefined) return { kind: 'none' }
    const attempt = await orMiss(() => fromBlob(place, input.url, input.limits, input.signal))
    return finish(attempt, VIA_ISOLATED_FETCH) ?? { kind: 'none' }
  }
  const { owner } = input
  if (owner === undefined || owner.frameId === undefined) return { kind: 'none' }
  // A body too large for the load read may not fit in one reply of the content read, and a text that
  // the load read saw re-encoded comes back re-encoded again: both go straight to the network read.
  let reencoded: Attempt | undefined
  if (input.reason !== 'text-recoded' && input.reason !== 'too-large-for-load') {
    const content = await orMiss(() => fromContent(owner, input.url, input.limits, input.signal))
    if (content.kind === 'bytes' && content.reencoded) reencoded = content
    else {
      const done = finish(content, VIA_CONTENT)
      if (done !== undefined) return done
    }
  }
  const network = await networkFromFrames(input, owner)
  const done = finish(network, VIA_NETWORK)
  if (done !== undefined) return done
  return (reencoded && finish(reencoded, VIA_CONTENT)) || { kind: 'none' }
}
