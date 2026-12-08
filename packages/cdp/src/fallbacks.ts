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
  /** The charset the response named, if any. Text that Chrome decoded is used as the last resort only for UTF-8 or no charset. */
  charset?: string | undefined
  /** The decoded size that the request table counted, or 0 when it is unknown. */
  decodedBytes?: number | undefined
  /** Aborts when the client has ended, so that its failure is not read as a miss of one method. */
  closed?: AbortSignal | undefined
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
  | { kind: 'bytes'; bytes: Uint8Array; mediaType?: string | undefined; decodedText?: true }
  | { kind: 'oversized' }
  | { kind: 'miss' }
  /** The network read was refused (a content security policy of the frame): another frame may be asked. */
  | { kind: 'refused' }

const MISS: Attempt = { kind: 'miss' }
const NONE: Rescued = { kind: 'none' }
const encoder = new TextEncoder()

/** Turns a failed command or a navigated frame into a miss, so that the next method runs. A closed client and an abort still throw. */
async function orMiss(work: () => Promise<Attempt>, closed?: AbortSignal): Promise<Attempt> {
  try {
    return await work()
  } catch (error) {
    // A client that ended (a reply over its message limit ends it) fails every later command: that is no miss.
    const isClosed =
      closed?.aborted === true || (error instanceof CdpError && error.kind === 'closed')
    const isMethodFailure =
      (error instanceof CdpError && !isClosed) ||
      (error instanceof PackmeinError && error.code === 'NAVIGATION')
    if (isMethodFailure) return MISS
    throw error
  }
}

interface ResourceTreeNode {
  frame?: { id?: unknown }
  resources?: Array<{ url?: unknown; contentSize?: unknown }>
  childFrames?: ResourceTreeNode[]
}

/** How many frames of the resource tree are searched: a hostile page can nest without end. */
const MAX_TREE_NODES = 10_000

/** The size that Chrome reports for a resource of a frame, or undefined when it reports none we can trust. */
async function knownContentSize(place: Place, url: string): Promise<number | undefined> {
  let frameTree: ResourceTreeNode | undefined
  try {
    const reply = await place.session.send<{ frameTree?: ResourceTreeNode }>('Page.getResourceTree')
    frameTree = reply?.frameTree
  } catch (error) {
    // Without the tree the size is unknown, and the read goes on.
    if (error instanceof CdpError && error.kind === 'command') return undefined
    throw error
  }
  const pending: ResourceTreeNode[] = frameTree ? [frameTree] : []
  for (let visited = 0; visited < MAX_TREE_NODES; visited += 1) {
    const node = pending.pop()
    if (node === undefined) return undefined
    if (node.frame?.id === place.frameId && Array.isArray(node.resources)) {
      const found = node.resources.find((resource) => resource?.url === url)
      const size = found?.contentSize
      // Chrome reports 0 for a revalidated 304 image whose body is not empty, so 0 means unknown.
      return typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : undefined
    }
    if (Array.isArray(node.childFrames)) {
      for (const child of node.childFrames)
        if (typeof child === 'object' && child !== null) pending.push(child)
    }
  }
  return undefined
}

/** The largest body, in bytes, that one content-read message can carry: text may escape to six characters per byte, and 4096 characters are kept for the rest of the message. */
function contentReadLimit(messageChars: number): number {
  return Math.floor(Math.max(0, messageChars - 4096) / 6)
}

/** `Page.getResourceContent`: Chrome's own copy. A text type comes back decoded, so it is marked `decodedText`. */
async function fromContent(
  place: Place,
  url: string,
  limits: RescueLimits,
  signal?: AbortSignal,
): Promise<Attempt> {
  // A reply over the client's message limit closes the client, and the content read answers in one message. So the
  // content read runs only for a body that Chrome says is small: a large body or one of unknown size goes to the network
  // read, which arrives in pieces.
  const size = await knownContentSize(place, url)
  const isKnownSmall = size !== undefined && size <= contentReadLimit(limits.messageChars)
  if (!isKnownSmall) return MISS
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
  return { kind: 'bytes', bytes, decodedText: true }
}

interface NetworkResource {
  success?: unknown
  httpStatusCode?: unknown
  stream?: unknown
  headers?: unknown
}

const MEDIA_TYPE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/
const MAX_MEDIA_TYPE_CHARS = 255

/** A media type from the page or the server, kept only when it has the shape of one. */
function validMediaType(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const type = value.split(';')[0]?.trim().toLowerCase() ?? ''
  return type.length <= MAX_MEDIA_TYPE_CHARS && MEDIA_TYPE.test(type) ? type : undefined
}

function mediaTypeOf(headers: unknown): string | undefined {
  if (typeof headers !== 'object' || headers === null) return undefined
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === 'content-type') return validMediaType(value)
  }
  return undefined
}

/** The checks on the answer to `loadNetworkResource`, before any byte is read. */
function usableStream(resource: NetworkResource): string | undefined {
  const { success, httpStatusCode, stream } = resource
  if (success !== true || typeof stream !== 'string') return undefined
  const isUsableStatus =
    typeof httpStatusCode === 'number' &&
    Number.isInteger(httpStatusCode) &&
    httpStatusCode >= 200 &&
    httpStatusCode < 400 &&
    httpStatusCode !== 206
  if (!isUsableStatus) return undefined
  return stream
}

/**
 * `Network.loadNetworkResource` from the frame, without cookies of its own (this is not "cookies
 * off": the context's setting holds) and with the cache allowed. The bytes may differ from those
 * the page showed. Answers `refused` only when the frame's own policy refused the command, so that another frame may be tried; a bad status is a plain miss.
 */
/** Chrome's words for a load that the frame's content security policy refused. */
const CSP_REFUSAL = /csp|content security/i
/** A reply that has not come by now is not coming: a late one would leave its stream open. */
const LOAD_REPLY_TIMEOUT_MS = 15_000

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
      // No signal: a reply that arrives after an abort would leave its stream open, so the abort is
      // checked once the reply is here, and the stream is closed first.
      { timeoutMs: LOAD_REPLY_TIMEOUT_MS },
    )
  } catch (error) {
    // A frame's content security policy is refused as a command error ("CSP violation").
    if (error instanceof CdpError && error.kind === 'command' && CSP_REFUSAL.test(error.message)) {
      return { kind: 'refused' }
    }
    throw error
  }
  const resource = reply?.resource ?? {}
  const handle = usableStream(resource)
  if (handle === undefined || signal?.aborted) {
    // Close what Chrome opened even though the answer is not used.
    if (typeof resource.stream === 'string') await closeStream(place.session, resource.stream)
    signal?.throwIfAborted()
    return MISS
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

/** The most of a blob that one read returns, before base64. */
const BLOB_SLICE_BYTES = 4 * 1024 * 1024
/** Room in a message for the JSON around a slice. */
const SLICE_SLACK_CHARS = 4096

/** Base64 takes four characters for three bytes, so a slice is as long as a message allows. */
function blobSliceBytes(messageChars: number): number {
  return Math.min(BLOB_SLICE_BYTES, Math.floor(((messageChars - SLICE_SLACK_CHARS) * 3) / 4))
}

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

const sliceBlob = (holder: string, start: number, sliceBytes: number): string => `(async () => {
  const bytes = new Uint8Array(await globalThis[${JSON.stringify(holder)}].slice(${start}, ${start + sliceBytes}).arrayBuffer());
  let text = '';
  for (let at = 0; at < bytes.length; at += 8192) text += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(text);
})()`

async function evaluateInBlobWorld<Value>(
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
    throw new CdpError('command', 'the fetch of the blob threw in the page')
  }
  return answer?.result?.value as Value
}

/**
 * Reads a `blob:` address with `fetch` in a world of the frame that the page cannot reach. The
 * blob stays in that world and comes out in slices, and is released afterwards. A blob over the
 * limit is measured and not read.
 */
async function fromBlob(
  place: Place,
  url: string,
  limits: RescueLimits,
  signal?: AbortSignal,
): Promise<Attempt> {
  const { session } = place
  const sliceBytes = blobSliceBytes(limits.messageChars)
  if (sliceBytes < 1) return MISS
  const world = await createOrFindIsolatedWorld(
    session,
    randomName(),
    undefined,
    signal,
    place.frameId,
  )
  const holder = randomName()
  try {
    const kept = await evaluateInBlobWorld<{ size?: unknown; type?: unknown; tooLarge?: unknown }>(
      session,
      world.contextId,
      keepBlob(holder, url, limits.resourceBytes),
      signal,
    )
    if (kept?.tooLarge === true) return { kind: 'oversized' }
    const size = kept?.size
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) return MISS
    if (size === 0 || size > limits.resourceBytes) return MISS
    const bytes = new Uint8Array(size)
    for (let start = 0; start < size; start += sliceBytes) {
      const text = await evaluateInBlobWorld<unknown>(
        session,
        world.contextId,
        sliceBlob(holder, start, sliceBytes),
        signal,
      )
      const piece = typeof text === 'string' ? decodeBase64(text) : undefined
      // A slice is as long as asked, except the last. A short one would leave a gap of zeros.
      if (piece === undefined || piece.length !== Math.min(sliceBytes, size - start)) return MISS
      bytes.set(piece, start)
    }
    return {
      kind: 'bytes',
      bytes,
      mediaType: validMediaType(kept.type),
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

/** Reasons for which the content read cannot help: the text came back decoded, the body is large, or only a slice was sent. */
const SKIPS_CONTENT_READ: ReadonlySet<MissReason> = new Set([
  'text-recoded',
  'too-large-for-load',
  'partial-206',
])

const isBlob = (url: string): boolean => url.startsWith('blob:')

export function canRescue(url: string, reason: MissReason): boolean {
  return isBlob(url) || RESCUABLE.has(reason)
}

/**
 * Whether decoded text can stand for the file. With a known size, its UTF-8 bytes must be as many
 * as arrived, as for the load read; with none, only plain ASCII is safe, because Chrome may have
 * decoded the file from another encoding.
 */
function sizeMatches(bytes: Uint8Array, decodedBytes: number | undefined): boolean {
  if (decodedBytes !== undefined && decodedBytes > 0) return bytes.length === decodedBytes
  return bytes.every((byte) => byte < 0x80)
}

async function networkFromFrames(input: RescueInput, owner: Place): Promise<Attempt> {
  const first = await orMiss(
    () => fromNetwork(owner, input.url, input.limits, input.signal),
    input.closed,
  )
  if (first.kind !== 'refused') return first
  // A frame whose policy refuses the load may be allowed by the page that holds it.
  const [nearest] = await input.ancestors().catch((error: unknown) => {
    if (input.closed?.aborted) throw error
    return []
  })
  if (nearest === undefined) return first
  return orMiss(() => fromNetwork(nearest, input.url, input.limits, input.signal), input.closed)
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
 * content read (only for a body of known, small size), then the network read, then for `blob:` an
 * isolated-world fetch. A text answer of
 * the content read is kept aside and used only when the network read gave nothing, because Chrome
 * decoded it. There is no fetch from the host.
 */
export async function rescue(input: RescueInput): Promise<Rescued> {
  if (isBlob(input.url)) {
    const place = input.owner ?? input.top
    if (place === undefined) return { kind: 'none' }
    const attempt = await orMiss(
      () => fromBlob(place, input.url, input.limits, input.signal),
      input.closed,
    )
    return finish(attempt, VIA_ISOLATED_FETCH) ?? { kind: 'none' }
  }
  const { owner } = input
  if (owner === undefined || owner.frameId === undefined) return { kind: 'none' }
  // A body too large for the load read may not fit in one reply of the content read, and a text that
  // the load read saw re-encoded comes back re-encoded again: both go straight to the network read.
  let decodedText: Attempt | undefined
  if (!SKIPS_CONTENT_READ.has(input.reason)) {
    const content = await orMiss(
      () => fromContent(owner, input.url, input.limits, input.signal),
      input.closed,
    )
    if (content.kind === 'bytes' && content.decodedText) {
      decodedText = content
    } else {
      const done = finish(content, VIA_CONTENT)
      if (done !== undefined) return done
    }
  }
  // A body of unknown size never had a content read, so if the network read fails it stays failed.
  const network = await networkFromFrames(input, owner)
  const done = finish(network, VIA_NETWORK)
  if (done !== undefined) return done
  // Decoded text is only right when the file was UTF-8: any other charset would decode differently.
  const charset = input.charset?.toLowerCase() ?? ''
  const isUtf8 = charset === '' || charset === 'utf-8' || charset === 'utf8'
  if (
    isUtf8 &&
    decodedText?.kind === 'bytes' &&
    sizeMatches(decodedText.bytes, input.decodedBytes)
  ) {
    return finish(decodedText, VIA_CONTENT) ?? NONE
  }
  return NONE
}
