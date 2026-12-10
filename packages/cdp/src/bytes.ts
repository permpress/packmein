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
import { canRescue, type Place, type RescueVia, rescue } from './fallbacks.ts'
import { ancestorsInOrigin } from './frame-ancestors.ts'
import type { CaptureTab } from './navigate.ts'
import type { RequestRecord, RequestTable } from './requests.ts'

/** The most spool bytes that are read before a load's bytes are left for a later method (a number of ours; the real-page run measures it). */
export const DEFAULT_EAGER_BUDGET_BYTES = 1024 * 1024 * 1024
/** Bodies read at the same time: each is a message that the host holds whole while it decodes it. */
export const DEFAULT_PARALLEL_READS = 4
/** The longest that one rescue may take, so that a server that sends slowly cannot hold a place for good. */
const RESCUE_TIMEOUT_MS = 120_000

/** Starts every key that the fetcher stores. The packer names its keys by address and no address starts with NUL, so a shared spool keeps them apart. */
export const FETCHER_KEY_PREFIX = '\u0000bytes:'

/** The `via` of a resource read when its load finished. */
export const VIA_LOAD = 'load'

export interface ByteFetcherOptions {
  client: CdpClient
  /** The table that watches every session of the capture. The fetcher reads each body as its request ends. */
  table: RequestTable
  /** `limits.resourceBytes`. Default `DEFAULT_RESOURCE_BYTES`. */
  resourceBytes?: number | undefined
  /** Where bodies wait until the hook hands them on. Default: in memory, released by `stop()`. A spool passed in is the caller's: `stop()` discards only what the fetcher stored in it. */
  spool?: Spool | undefined
  /** Default `DEFAULT_EAGER_BUDGET_BYTES`. */
  eagerBudgetBytes?: number | undefined
  /** Default `DEFAULT_PARALLEL_READS`. */
  parallelReads?: number | undefined
  /**
   * The longest reply, in characters, that the connection carries, when it is shorter than the
   * client's limit: the transport has a byte limit of its own (the transport counts bytes). Default: the client's.
   */
  maxMessageChars?: number | undefined
  /**
   * The capture's page and target tree. The fallbacks use them to find the main frame, where a
   * `blob:` is read, and the ancestors of a frame whose network read was refused. Without it a
   * request's own frame is the only place tried.
   */
  tab?: Pick<CaptureTab, 'page' | 'tree'> | undefined
}

/** The method that gave a resource's bytes. */
type ByteVia = typeof VIA_LOAD | RescueVia

/**
 * What the load-time read made of a request. Bytes that were read wait in the spool under `key`.
 * Only a `miss` can be rescued by a method that runs after this one.
 */
export type ByteOutcome =
  | {
      kind: 'loaded'
      key: string
      size: number
      mediaType: string | undefined
      /** The method that gave the bytes. Anything but `load` may differ from what the page showed. */
      via: ByteVia
    }
  | Exclude<BodyOutcome, { kind: 'bytes' }>

type Miss = Extract<ByteOutcome, { kind: 'miss' }>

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
    // A finished task hands its place to the next waiting one, so a new caller cannot slip in between.
    if (this.#running >= this.#limit) {
      await new Promise<void>((resolve) => this.#waiting.push(resolve))
    } else {
      this.#running += 1
    }
    try {
      return await task()
    } finally {
      const next = this.#waiting.shift()
      if (next === undefined) this.#running -= 1
      else next()
    }
  }
}

/** Settles as `work` does, or rejects with `ABORTED` as soon as `signal` aborts. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignalLike | undefined): Promise<T> {
  if (signal === undefined) return work
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new PackmeinError('ABORTED', 'the capture was aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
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

/** The requests that had `url` at any step of their redirects, in the order they began. */
function findRequests(table: RequestTable, url: string): RequestRecord[] {
  return table.byUrl(url)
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
  readonly #ownsSpool: boolean
  readonly #eagerBudgetBytes: number
  readonly #limiter: Limiter
  readonly #messageChars: number
  readonly #outcomes = new Map<RequestRecord, Promise<ByteOutcome>>()
  readonly #rescues = new Map<string, Promise<ByteOutcome>>()
  readonly #tab: Pick<CaptureTab, 'page' | 'tree'> | undefined
  readonly #stopping = new AbortController()
  readonly #stopListening: () => void
  /** Spool bytes read or being read, so that a read can be refused before it begins. */
  #heldBytes = 0
  #lastKey = 0

  constructor(options: ByteFetcherOptions) {
    this.#client = options.client
    this.#tab = options.tab
    this.#table = options.table
    this.#resourceBytes = options.resourceBytes ?? DEFAULT_RESOURCE_BYTES
    this.#ownsSpool = options.spool === undefined
    this.#spool = options.spool ?? memorySpool()
    this.#eagerBudgetBytes = options.eagerBudgetBytes ?? DEFAULT_EAGER_BUDGET_BYTES
    requireWholeNumber('resourceBytes', this.#resourceBytes, 1)
    requireWholeNumber('eagerBudgetBytes', this.#eagerBudgetBytes, 0)
    const parallelReads = options.parallelReads ?? DEFAULT_PARALLEL_READS
    requireWholeNumber('parallelReads', parallelReads, 1)
    this.#limiter = new Limiter(parallelReads)
    this.#messageChars = Math.min(
      options.maxMessageChars ?? Number.MAX_SAFE_INTEGER,
      this.#client.maxMessageChars,
    )
    requireWholeNumber('maxMessageChars', this.#messageChars, 1)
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
    this.#refuseAfterStop()
    const records = findRequests(this.#table, url)
    if (records.length === 0) {
      // Only a `blob:` address that the page never requested can still be read.
      const miss: Miss = {
        kind: 'miss',
        reason: isNetworkUrl(url) ? 'not-requested' : 'not-network',
      }
      return this.#rescueOnce(url, undefined, miss)
    }
    // One address may have been asked for twice, a revalidation or another frame's load. Any
    // request that gave bytes serves. Failing that, the latest miss is what a later method can
    // still rescue, and only then the latest outcome of any kind.
    const outcomes = await Promise.all(records.map((record) => this.outcomeOfRecord(record)))
    const loaded = outcomes.find((outcome) => outcome.kind === 'loaded')
    if (loaded !== undefined) return loaded
    const missIndex = outcomes.findLastIndex((outcome) => outcome.kind === 'miss')
    const latestMiss = outcomes[missIndex]
    if (latestMiss?.kind === 'miss') return this.#rescueOnce(url, records[missIndex], latestMiss)
    // `records` is not empty here, so there is a last outcome.
    return outcomes.at(-1) as ByteOutcome
  }

  /** Whether the page asked for `url` while it loaded; an address it never asked for has no bytes to give. */
  wasRequested(url: string): boolean {
    return findRequests(this.#table, url).length > 0
  }

  /** Whether every request for `url` failed, or none was made: nothing answered it. */
  didNotLoad(url: string): boolean {
    return findRequests(this.#table, url).every((record) => record.state === 'failed')
  }

  /** Where the answer to `url` came from after its redirects, or `undefined` when it came from `url` or nothing answered. */
  finalAddress(url: string): string | undefined {
    const answered = findRequests(this.#table, url).findLast(
      (record) => record.state === 'finished',
    )
    return answered === undefined || answered.url === url ? undefined : answered.url
  }

  /** What the load-time read made of one request of the table. */
  async outcomeOfRecord(record: RequestRecord): Promise<ByteOutcome> {
    this.#refuseAfterStop()
    return this.#start(record)
  }

  /** Stops reading, waits for the reads under way and releases the spool. */
  async stop(): Promise<void> {
    this.#stopListening()
    this.#stopping.abort()
    const outcomes = await Promise.allSettled([
      ...this.#outcomes.values(),
      ...this.#rescues.values(),
    ])
    if (this.#ownsSpool) {
      await this.#spool.release()
      return
    }
    // A spool of the caller's also holds the packer's chunks, so only what was stored here goes.
    for (const outcome of outcomes) {
      if (outcome.status === 'fulfilled' && outcome.value.kind === 'loaded') {
        await this.#spool.discard(outcome.value.key)
      }
    }
  }

  /**
   * Runs the methods after the load-time read for a miss that they may rescue, once per address.
   * When none of them answers, the miss stands: the resource is `failed` and nothing is fetched
   * from the host.
   */
  async #rescueOnce(
    url: string,
    record: RequestRecord | undefined,
    miss: Miss,
  ): Promise<ByteOutcome> {
    if (!canRescue(url, miss.reason)) return miss
    this.#refuseAfterStop()
    const known = this.#rescues.get(url)
    if (known !== undefined) return known
    // The rescue is shared by every caller of the address, so only a stop ends it; each caller
    // stops waiting for it on its own signal.
    const attempt = this.#limiter
      .run(() => this.#runRescue(url, record, miss))
      .catch((error: unknown) => {
        this.#rescues.delete(url)
        throw error
      })
    this.#rescues.set(url, attempt)
    return attempt
  }

  async #runRescue(
    url: string,
    record: RequestRecord | undefined,
    miss: Miss,
  ): Promise<ByteOutcome> {
    // Waiting for a place in the limiter can outlast a stop.
    this.#refuseAfterStop()
    const owner =
      record?.frameId === undefined
        ? undefined
        : ({
            session: this.#client.session(record.lastSessionId),
            frameId: record.frameId,
          } satisfies Place)
    const top = this.#tab && { session: this.#tab.page.session, frameId: undefined }
    const rescued = await rescue({
      url,
      reason: miss.reason,
      charset: record?.charset,
      decodedBytes: record?.decodedBytes,
      closed: this.#client.closed,
      owner,
      top,
      ancestors: () => this.#ancestorsOf(owner?.frameId),
      limits: { resourceBytes: this.#resourceBytes, messageChars: this.#messageChars },
      signal: AbortSignal.any([this.#stopping.signal, AbortSignal.timeout(RESCUE_TIMEOUT_MS)]),
    })
    if (rescued.kind === 'oversized') return { kind: 'oversized' }
    if (rescued.kind === 'none') return miss
    this.#refuseAfterStop()
    return this.#store(rescued.bytes, record?.mimeType ?? rescued.mediaType, rescued.via)
  }

  /** The frames above `frameId` in the same origin, nearest first, each with the session that holds it. */
  async #ancestorsOf(frameId: string | undefined): Promise<Place[]> {
    const tab = this.#tab
    if (tab === undefined || frameId === undefined) return []
    return ancestorsInOrigin(tab, this.#client, frameId)
  }

  #refuseAfterStop(): void {
    if (this.#stopping.signal.aborted) {
      throw new PackmeinError('ABORTED', 'the byte fetcher was stopped')
    }
  }

  /** Starts the read of a request once, and gives the same promise afterwards; a request still pending is asked again. */
  #start(record: RequestRecord): Promise<ByteOutcome> {
    const known = this.#outcomes.get(record)
    if (known !== undefined) return known
    const outcome = this.#readAndStore(record)
    // A failure of the spool is for the caller of the hook; one that nobody asked for yet is not unhandled.
    outcome.catch(() => {})
    // The table holds 50,000 requests at most, and a pending one is not stored, so it is asked again.
    if (record.state !== 'pending') {
      this.#outcomes.set(record, outcome)
      // The budget frees up when other reads miss, so a deferral is not kept.
      void outcome.then(
        (result) => {
          if (result.kind === 'miss' && result.reason === 'deferred') this.#outcomes.delete(record)
        },
        () => {},
      )
    }
    return outcome
  }

  async #readAndStore(record: RequestRecord): Promise<ByteOutcome> {
    const limits = {
      resourceBytes: this.#resourceBytes,
      messageChars: this.#messageChars,
    }
    const early = decideBeforeReading(record, limits)
    if (early?.kind === 'bytes') return this.#store(early.bytes, record.mimeType, VIA_LOAD)
    if (early !== undefined) return early
    const reserved = record.decodedBytes
    if (this.#stopping.signal.aborted || this.#heldBytes + reserved > this.#eagerBudgetBytes) {
      return { kind: 'miss', reason: 'deferred' }
    }
    this.#heldBytes += reserved
    let kept = 0
    // The session that ended the request, taken now: later events may name another.
    const session = this.#client.session(record.lastSessionId)
    try {
      const body = await this.#limiter.run(() =>
        readBody(session, record, limits, this.#stopping.signal),
      )
      if (body.kind !== 'bytes') return body
      const stored = await this.#store(body.bytes, record.mimeType, VIA_LOAD)
      kept = body.bytes.length
      return stored
    } finally {
      // Swap the reservation for what the spool holds: nothing after a miss or a failed write.
      this.#heldBytes += kept - reserved
    }
  }

  async #store(
    bytes: Uint8Array,
    mediaType: string | undefined,
    via: ByteVia,
  ): Promise<ByteOutcome> {
    this.#lastKey += 1
    const key = `${FETCHER_KEY_PREFIX}${this.#lastKey}`
    let index = 0
    try {
      for (const piece of splitIntoPieces(bytes)) {
        await this.#spool.write(key, index, piece)
        index += 1
      }
    } catch (error) {
      // Pieces already written would stay unaccounted for.
      await this.#spool.discard(key).catch(() => {})
      throw error
    }
    return { kind: 'loaded', key, size: bytes.length, mediaType, via }
  }

  async *#items(request: ResourceRequest, signal?: AbortSignalLike): AsyncGenerator<CaptureItem> {
    const checkAborted = () => {
      if (signal?.aborted === true) throw new PackmeinError('ABORTED', 'the capture was aborted')
    }
    const url = urlOf(request)
    checkAborted()
    this.#refuseAfterStop()
    const outcome = await untilAborted(this.outcomeOf(url), signal)
    checkAborted()
    this.#refuseAfterStop()
    const header = { kind: 'resource', handle: url, url } as const
    switch (outcome.kind) {
      case 'loaded':
        yield {
          ...header,
          status: 'loaded',
          bytes: outcome.size,
          via: outcome.via,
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

/** The class is exported as a type only, so that a caller makes one through here. */
export function createByteFetcher(options: ByteFetcherOptions): ByteFetcher {
  return new ByteFetcher(options)
}
