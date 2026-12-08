import { decodeBase64 } from './base64.ts'
import { CdpError, type CdpSession } from './client.ts'
import type { RequestRecord } from './requests.ts'

/**
 * The largest body that is read when its load finishes. The research behind this read bodies of 30 MiB and
 * more at load, and bodies of 97 MiB and more lost the connection.
 */
export const MAX_LOAD_READ_BYTES = 64 * 1024 * 1024

/** Chrome's request types whose bodies are read. Documents and scripts are not: the walker copies the DOM and scripts are never saved. */
const READ_TYPES: ReadonlySet<string> = new Set(['Stylesheet', 'Image', 'Font', 'Media', 'Other'])

/**
 * Why the load-time read did not give bytes, for the methods that follow it. `deferred` means the
 * eager budget was spent before the read.
 */
export type MissReason =
  | 'not-network'
  | 'not-read-type'
  | 'unfinished'
  | 'not-requested'
  | 'partial-206'
  | 'empty-304'
  | 'empty-body'
  | 'size-unknown'
  | 'too-large-for-load'
  | 'text-recoded'
  | 'bad-body'
  | 'read-failed'
  | 'session-gone'
  | 'deferred'

/** What the load-time read made of one request. Only `miss` may be tried again by another method. */
export type BodyOutcome =
  | { kind: 'bytes'; bytes: Uint8Array }
  | { kind: 'oversized' }
  | { kind: 'blocked' }
  | { kind: 'failed' }
  | { kind: 'miss'; reason: MissReason }

export interface ReadLimits {
  /** `limits.resourceBytes`: a body over it is `oversized`. */
  resourceBytes: number
  /** The client's message limit, so that one reply cannot close the client. */
  messageChars: number
}

/** Room in a message for the JSON around the body. */
const SLACK_CHARS = 4096
/** A JSON string holds a control character as six characters, `\u00XX`. */
const JSON_ESCAPE_FACTOR = 6

/** Chrome sends these as text, not as base64 (a guess wide enough that no text body is missed). */
const TEXT_LIKE = /text|json|xml|script|svg|html|css|csv|yaml|urlencoded/i

/**
 * The largest body, in decoded bytes, that is read at load. A reply is one message, and a message
 * over the client's limit closes the client, so the limit depends on how the body will be written:
 * base64 takes 4 characters for 3 bytes and text may take 6 characters for 1 byte.
 */
export function loadReadLimit(
  response: {
    mimeType: string | undefined
    charset?: string | undefined
    resourceType?: string | undefined
  },
  limits: ReadLimits,
): number {
  const room = Math.max(0, limits.messageChars - SLACK_CHARS)
  // Chrome decodes a body that names a charset, and a stylesheet, whatever its type says.
  const mayBeText =
    response.mimeType === undefined ||
    TEXT_LIKE.test(response.mimeType) ||
    (response.charset !== undefined && response.charset !== '') ||
    response.resourceType === 'Stylesheet'
  const bytesInMessage = mayBeText
    ? Math.floor(room / JSON_ESCAPE_FACTOR)
    : Math.floor((room * 3) / 4)
  return Math.min(limits.resourceBytes, MAX_LOAD_READ_BYTES, bytesInMessage)
}

export function isNetworkUrl(url: string): boolean {
  return url.startsWith('http://') || url.startsWith('https://')
}

/**
 * What Chrome reports when the egress proxy answers a tunnel request with a refusal. A host that
 * is down gives the same error, because the proxy's answer cannot tell Chrome which it was.
 */
const PROXY_REFUSAL_ERROR = 'ERR_SOCKS_CONNECTION_FAILED'

/** The failure is Chrome's or the policy's refusal, not a network error. */
function wasBlocked(record: RequestRecord): boolean {
  const { failure } = record
  return (
    failure !== undefined &&
    (failure.blockedReason !== undefined ||
      failure.errorText.includes('ERR_BLOCKED_BY_') ||
      failure.errorText.includes(PROXY_REFUSAL_ERROR))
  )
}

const EMPTY_BODY = new Uint8Array(0)

/**
 * What can be said about a request without asking Chrome for its body, or `undefined` when its
 * body should be read. The checks that need the body are in `readBody`.
 */
export function decideBeforeReading(
  record: RequestRecord,
  limits: ReadLimits,
): BodyOutcome | undefined {
  if (!isNetworkUrl(record.url)) return { kind: 'miss', reason: 'not-network' }
  if (record.state === 'pending') return { kind: 'miss', reason: 'unfinished' }
  if (record.state === 'failed')
    return wasBlocked(record) ? { kind: 'blocked' } : { kind: 'failed' }
  if (record.resourceType === undefined || !READ_TYPES.has(record.resourceType)) {
    return { kind: 'miss', reason: 'not-read-type' }
  }
  // Chrome gave an empty body for a revalidated answer at load, and a 206 gives a slice.
  if (record.status === 206) return { kind: 'miss', reason: 'partial-206' }
  if (record.status === 304) return { kind: 'miss', reason: 'empty-304' }
  if (record.status === 204) return { kind: 'bytes', bytes: EMPTY_BODY }
  // An error page or an unfollowed redirect is not the resource: an image that answered 404 is a broken image.
  if (record.status !== undefined && (record.status < 200 || record.status >= 300)) {
    return { kind: 'failed' }
  }
  // Without a size, a body could be larger than a message may be, and one that big ends the client.
  if (record.decodedBytes === 0) return { kind: 'miss', reason: 'size-unknown' }
  // The sum of `dataLength` is the decoded size. A compressed bomb is long after decoding.
  if (record.decodedBytes > limits.resourceBytes) return { kind: 'oversized' }
  if (record.decodedBytes > loadReadLimit(record, limits)) {
    return { kind: 'miss', reason: 'too-large-for-load' }
  }
  return undefined
}

function missFromError(error: unknown): MissReason {
  return error instanceof CdpError && error.kind === 'detached' ? 'session-gone' : 'read-failed'
}

const encoder = new TextEncoder()

/**
 * Chrome gives text as characters, so the bytes are what the page's encoding made of them. They are
 * taken only when the UTF-8 bytes of the text are as many as arrived: a Latin-1 or UTF-16 file is
 * longer or shorter once decoded and encoded again.
 */
function bytesOfText(text: string, record: RequestRecord): Uint8Array | undefined {
  const charset = record.charset?.toLowerCase()
  if (charset !== undefined && charset !== '' && charset !== 'utf-8' && charset !== 'utf8') {
    return undefined
  }
  const bytes = encoder.encode(text)
  return bytes.length === record.decodedBytes ? bytes : undefined
}

function asBodyReply(reply: unknown): { body: string; base64Encoded: boolean } | undefined {
  if (typeof reply !== 'object' || reply === null) return undefined
  const { body, base64Encoded } = reply as { body?: unknown; base64Encoded?: unknown }
  if (typeof body !== 'string') return undefined
  if (base64Encoded !== undefined && typeof base64Encoded !== 'boolean') return undefined
  return { body, base64Encoded: base64Encoded === true }
}

/**
 * Asks Chrome for the body of a finished request on the session that holds it and judges the
 * answer. A body that Chrome could not give, an empty one, or text that Chrome decoded and that
 * cannot be turned back into the bytes that came is a miss, with its reason.
 */
export async function readBody(
  session: CdpSession,
  record: RequestRecord,
  limits: ReadLimits,
  signal?: AbortSignal,
): Promise<BodyOutcome> {
  let reply: unknown
  try {
    reply = await session.send(
      'Network.getResponseBody',
      { requestId: record.requestId },
      signal ? { signal } : undefined,
    )
  } catch (error) {
    return { kind: 'miss', reason: missFromError(error) }
  }
  const parsed = asBodyReply(reply)
  if (parsed === undefined) return { kind: 'miss', reason: 'bad-body' }
  if (parsed.body.length === 0) return { kind: 'miss', reason: 'empty-body' }
  const bytes = parsed.base64Encoded ? decodeBase64(parsed.body) : bytesOfText(parsed.body, record)
  if (bytes === undefined) {
    return { kind: 'miss', reason: parsed.base64Encoded ? 'bad-body' : 'text-recoded' }
  }
  if (bytes.length > limits.resourceBytes) return { kind: 'oversized' }
  return { kind: 'bytes', bytes }
}
