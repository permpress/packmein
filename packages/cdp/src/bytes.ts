import {
  type AbortSignalLike,
  type CaptureItem,
  DEFAULT_RESOURCE_BYTES,
  type FetchResource,
  memorySpool,
  PackmeinError,
  type ResourceRequest,
  type Spool,
} from '@packmein/core'
import { type BodyOutcome, decideBeforeReading, isNetworkUrl, readBody } from './body.ts'
import { splitIntoPieces, toChunks } from './chunks.ts'
import type { CdpClient } from './client.ts'
import type { RequestRecord, RequestTable } from './requests.ts'

/** The most spool bytes that are read before a load's bytes are left for a later method (a number of ours; the real-page run measures it). */
export const DEFAULT_EAGER_BUDGET_BYTES = 1024 * 1024 * 1024
/** Bodies read at the same time: each is a message that the host holds whole while it decodes it. */
export const DEFAULT_PARALLEL_READS = 4

/** The `via` of a resource read when its load finished. */
export const VIA_LOAD = 'load'

export interface ByteFetcherOptions {
  client: CdpClient
  /** The table that watches every session of the capture. The fetcher reads each body as its request ends. */
  table: RequestTable
  /** `limits.resourceBytes`. Default `DEFAULT_RESOURCE_BYTES`. */
  resourceBytes?: number | undefined
  /** Where bodies wait until the hook hands them on. Default: in memory. `stop()` releases it. */
  spool?: Spool | undefined
  /** Default `DEFAULT_EAGER_BUDGET_BYTES`. */
  eagerBudgetBytes?: number | undefined
  /** Default `DEFAULT_PARALLEL_READS`. */
  parallelReads?: number | undefined
}

/**
 * What the load-time read made of a request. Bytes that were read wait in the spool under `key`.
 * Only a `miss` can be rescued by a method that runs after this one.
 */
export type ByteOutcome =
  | { kind: 'loaded'; key: string; bytes: number; mediaType: string | undefined }
  | Exclude<BodyOutcome, { kind: 'bytes' }>

function requireWholeNumber(name: string, value: number, min: number): void {
  if (!Number.isSafeInteger(value) || value < min) {
    throw new PackmeinError('INVALID_INPUT', `${name} must be a whole number of ${min} or more`)
  }
}

/** Lets `limit` tasks run at once and starts the rest in the order they came. */
class Limiter {
  readonly #limit: number
  readonly #waiting: Array<() => void> = []
  #running = 0

  constructor(limit: number) {
    this.#limit = limit
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.#running >= this.#limit) {
      await new Promise<void>((resolve) => this.#waiting.push(resolve))
    }
    this.#running += 1
    try {
      return await task()
    } finally {
      this.#running -= 1
      this.#waiting.shift()?.()
    }
  }
}

/** The address of a request from the packer, which may be a getter or a Proxy: read once, and refused unless it is text. */
function urlOf(request: ResourceRequest): string {
  let url: unknown
  try {
    url = request.url
  } catch (cause) {
    throw new PackmeinError('INVALID_INPUT', 'the address of the request cannot be read', { cause })
  }
  if (typeof url !== 'string')
    throw new PackmeinError('INVALID_INPUT', 'the address of the request is not text')
  return url
}

/** The requests that `url` asks for: those that ended on it first, then those that were redirected from it. */
function findRequests(table: RequestTable, url: string): RequestRecord[] {
  const found = table.byUrl(url)
  return [
    ...found.filter((record) => record.url === url),
    ...found.filter((record) => record.url !== url),
  ]
}

/**
 * Reads the body of each request with `Network.getResponseBody` as the request ends, while Chrome
 * still holds it, and answers the `fetchResource` hook from what it read. A body that Chrome gave
 * is kept in the spool; any other answer is a named miss, for a later method to rescue.
 *
 * Create it before the page loads, so that it sees every request end. `stop()` when the capture is over.
 */
export class ByteFetcher {
  readonly #client: CdpClient
  readonly #table: RequestTable
  readonly #resourceBytes: number
  readonly #spool: Spool
  readonly #eagerBudgetBytes: number
  readonly #limiter: Limiter
  readonly #outcomes = new Map<RequestRecord, Promise<ByteOutcome>>()
  readonly #stopping = new AbortController()
  readonly #stopListening: () => void
  /** Spool bytes read or being read, so that a read can be refused before it begins. */
  #heldBytes = 0
  #lastKey = 0

  constructor(options: ByteFetcherOptions) {
    this.#client = options.client
    this.#table = options.table
    this.#resourceBytes = options.resourceBytes ?? DEFAULT_RESOURCE_BYTES
    this.#spool = options.spool ?? memorySpool()
    this.#eagerBudgetBytes = options.eagerBudgetBytes ?? DEFAULT_EAGER_BUDGET_BYTES
    requireWholeNumber('resourceBytes', this.#resourceBytes, 1)
    requireWholeNumber('eagerBudgetBytes', this.#eagerBudgetBytes, 0)
    const parallelReads = options.parallelReads ?? DEFAULT_PARALLEL_READS
    requireWholeNumber('parallelReads', parallelReads, 1)
    this.#limiter = new Limiter(parallelReads)
    this.#stopListening = this.#table.onEnded((record) => this.#start(record))
  }

  /** The hook. A resource that is not served carries no bytes and a status that says why not. */
  readonly fetchResource: FetchResource = (request, signal) => this.#items(request, signal)

  /**
   * What the load-time read made of the request for `url`, waiting for a read that is under way.
   * `miss` outcomes carry the reason. The hook's `frame` is the packer's number for a frame, not
   * Chrome's id, so the requests of every frame are searched.
   */
  async outcomeOf(url: string): Promise<ByteOutcome> {
    const records = findRequests(this.#table, url)
    if (records.length === 0) {
      return { kind: 'miss', reason: isNetworkUrl(url) ? 'not-requested' : 'not-network' }
    }
    // One address may have been asked for twice, a revalidation or another frame's load. Any
    // request that gave bytes serves, and if none did, the latest one says what happened last.
    const outcomes = await Promise.all(records.map((record) => this.outcomeOfRecord(record)))
    return outcomes.find((outcome) => outcome.kind === 'loaded') ?? (outcomes.at(-1) as ByteOutcome)
  }

  /** What the load-time read made of one request of the table. */
  outcomeOfRecord(record: RequestRecord): Promise<ByteOutcome> {
    return this.#start(record)
  }

  /** Stops reading, waits for the reads under way and releases the spool. */
  async stop(): Promise<void> {
    this.#stopListening()
    this.#stopping.abort()
    await Promise.allSettled(this.#outcomes.values())
    await this.#spool.release()
  }

  #start(record: RequestRecord): Promise<ByteOutcome> {
    const known = this.#outcomes.get(record)
    if (known !== undefined) return known
    const outcome = this.#decide(record)
    // A failure of the spool is for the caller of the hook; one that nobody asked for yet is not unhandled.
    outcome.catch(() => {})
    // The table holds 50,000 requests at most, and a pending one is not stored, so it is asked again.
    if (record.state !== 'pending') this.#outcomes.set(record, outcome)
    return outcome
  }

  async #decide(record: RequestRecord): Promise<ByteOutcome> {
    const limits = {
      resourceBytes: this.#resourceBytes,
      messageChars: this.#client.maxMessageChars,
    }
    const early = decideBeforeReading(record, limits)
    if (early?.kind === 'bytes') return this.#store(record, early.bytes)
    if (early !== undefined) return early
    const reserved = record.decodedBytes
    if (this.#stopping.signal.aborted || this.#heldBytes + reserved > this.#eagerBudgetBytes) {
      return { kind: 'miss', reason: 'deferred' }
    }
    this.#heldBytes += reserved
    let kept = 0
    try {
      const body = await this.#limiter.run(() =>
        readBody(this.#client.session(record.lastSessionId), record, limits, this.#stopping.signal),
      )
      if (body.kind !== 'bytes') return body
      const stored = await this.#store(record, body.bytes)
      kept = body.bytes.length
      return stored
    } finally {
      this.#heldBytes += kept - reserved
    }
  }

  async #store(record: RequestRecord, bytes: Uint8Array): Promise<ByteOutcome> {
    this.#lastKey += 1
    const key = String(this.#lastKey)
    let index = 0
    for (const piece of splitIntoPieces(bytes)) {
      await this.#spool.write(key, index, piece)
      index += 1
    }
    return { kind: 'loaded', key, bytes: bytes.length, mediaType: record.mimeType }
  }

  async *#items(request: ResourceRequest, signal?: AbortSignalLike): AsyncGenerator<CaptureItem> {
    const checkAborted = () => {
      if (signal?.aborted === true) throw new PackmeinError('ABORTED', 'the capture was aborted')
    }
    const url = urlOf(request)
    checkAborted()
    if (this.#stopping.signal.aborted) {
      throw new PackmeinError('ABORTED', 'the byte fetcher was stopped')
    }
    const outcome = await this.outcomeOf(url)
    checkAborted()
    const header = { kind: 'resource', handle: url, url } as const
    switch (outcome.kind) {
      case 'loaded':
        yield {
          ...header,
          status: 'loaded',
          bytes: outcome.bytes,
          via: VIA_LOAD,
          ...(outcome.mediaType === undefined ? {} : { mediaType: outcome.mediaType }),
        }
        yield* toChunks(url, this.#spool.read(outcome.key), checkAborted)
        return
      case 'oversized':
      case 'blocked':
        yield { ...header, status: outcome.kind }
        return
      default:
        yield { ...header, status: 'failed' }
    }
  }
}

/** `new ByteFetcher(options)`; the name says what the caller gets: the hook, and the means to stop it. */
export function createByteFetcher(options: ByteFetcherOptions): ByteFetcher {
  return new ByteFetcher(options)
}
