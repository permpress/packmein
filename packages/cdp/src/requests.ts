import { PackmeinError } from '@packmein/core'
import { type CdpClient, CdpError, type CdpEvent, type CdpSession } from './client.ts'
import { NETWORK_BUFFER_LIMITS } from './network-settings.ts'

export type RequestState = 'pending' | 'finished' | 'failed'

export interface RequestFailure {
  /** Chrome's `errorText`, such as `net::ERR_BLOCKED_BY_CLIENT`. */
  readonly errorText: string
  /** Chrome's `blockedReason` (`csp`, `mixed-content`, ...) when the request was blocked. */
  readonly blockedReason: string | undefined
}

/**
 * One request, from its first `requestWillBeSent` to its end, however many redirects, sessions
 * and workers it passed. It holds counts and addresses and never a body.
 */
export interface RequestRecord {
  /** The first pair that Chrome reported for this request. Later pairs link back to it. */
  readonly sessionId: string
  readonly requestId: string
  /** Undefined for a request that a worker makes and for a WebSocket. */
  readonly frameId: string | undefined
  /** The address now. It is the last one of `chain`, unless a bound stopped the chain growing. */
  readonly url: string
  /** Every address of the request, the first one first; a redirect adds one. */
  readonly chain: readonly string[]
  readonly method: string
  /** Chrome's `type`: `Document`, `Image`, `Fetch`, `WebSocket` and so on. */
  readonly resourceType: string | undefined
  /** The status of the last response. 304 means that the body was revalidated, not sent. */
  readonly status: number | undefined
  readonly mimeType: string | undefined
  /** The charset of the last response, as Chrome reports it; empty or undefined when the response names none. */
  readonly charset: string | undefined
  /** Bytes on the wire, from `loadingFinished`. */
  readonly encodedBytes: number
  /** The sum of `Network.dataReceived.dataLength` of the last response. */
  readonly decodedBytes: number
  /** Answered by the memory cache or the disk cache. */
  readonly fromCache: boolean
  readonly state: RequestState
  readonly failure: RequestFailure | undefined
  /** Chrome's initiator type: `parser`, `script`, `preload` or `other`. */
  readonly initiator: string | undefined
  /** A WebSocket or an event stream. It may stay open for as long as the page lives. */
  readonly longLived: boolean
  /** The session whose event came last. Chrome keeps the body here, so a read of it goes to this session. */
  readonly lastSessionId: string
}

export interface RequestTableOptions {
  /** Requests older than this and still pending are `stuck()`, and ignored by `whenQuiet`. Default `DEFAULT_STUCK_MS`. */
  stuckMs?: number | undefined
  /** The table stops recording new requests at this many. Default `DEFAULT_MAX_RECORDS`. */
  maxRecords?: number | undefined
}

/** A request that has made no progress in this time does not hold up a page's quiet. */
export const DEFAULT_STUCK_MS = 10_000
/** A page can request without end; the table stops growing here. */
export const DEFAULT_MAX_RECORDS = 50_000

/** Chrome follows 20 redirects at most; this stops a record's chain at a little over that. */
const MAX_CHAIN_LENGTH = 32
/**
 * A stored address is cut here: a `data:` URL may hold megabytes, and the table keeps no body. A
 * cut address no longer says which request it was, so `byUrl` never matches one this long.
 */
const MAX_URL_CHARS = 64 * 1024
/** The address is the request's now, or one it was redirected from. */
function hasAddress(record: RequestRecord, url: string): boolean {
  return record.url === url || record.chain.includes(url)
}

function truncateUrl(url: string): string {
  return url.length > MAX_URL_CHARS ? url.slice(0, MAX_URL_CHARS) : url
}

/** All addresses in the table together; past it the table stops recording and says so. */
const MAX_TOTAL_URL_CHARS = 32 * 1024 * 1024
/** The longest delay that a timer can wait. */
const MAX_TIMER_MS = 2 ** 31 - 1

interface Details {
  [key: string]: unknown
}

function details(value: unknown): Details {
  return typeof value === 'object' && value !== null ? (value as Details) : {}
}

/** Chrome's own words (a type, a mime type, an error) are kept to this many characters. */
const MAX_LABEL_CHARS = 256

/** A short string of Chrome's, cut so that a page or server cannot make the table hold megabytes. */
function label(value: unknown): string | undefined {
  return typeof value === 'string' ? value.slice(0, MAX_LABEL_CHARS) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/** A finite number above zero, or 0 for anything else, a negative or a string included. */
function positiveOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function pairKey(sessionId: string, requestId: string): string {
  return `${sessionId.length}:${sessionId}${requestId}`
}

class TrackedRequest implements RequestRecord {
  readonly sessionId: string
  readonly requestId: string
  frameId: string | undefined
  url: string
  readonly chain: string[]
  method: string
  resourceType: string | undefined
  status: number | undefined = undefined
  mimeType: string | undefined = undefined
  charset: string | undefined = undefined
  encodedBytes = 0
  decodedBytes = 0
  fromCache = false
  state: RequestState = 'pending'
  failure: RequestFailure | undefined = undefined
  initiator: string | undefined
  longLived: boolean
  /** When the request, or its latest redirect hop, began, in `performance.now()` milliseconds. */
  activeSince: number
  /** The session of the latest event, so that a request whose session left can be ended. */
  lastSessionId: string

  constructor(
    first: { sessionId: string; requestId: string; url: string; method: string },
    now: number,
  ) {
    this.sessionId = first.sessionId
    this.requestId = first.requestId
    this.url = first.url
    this.chain = [first.url]
    this.method = first.method
    this.activeSince = now
    this.lastSessionId = first.sessionId
    this.longLived = false
  }
}

/**
 * Follows every request of every target of one capture in one table. `watch` each session the
 * capture attaches (the page's and, from `TargetTree`'s `onTarget`, every frame's and worker's),
 * and read the table with `byUrl`, `forFrame` and `all`. A table sees only the sessions that it
 * watches, so two captures in two contexts keep two tables.
 *
 * Request ids belong to one session. A request that starts on one session and ends on another (a
 * worker takes it over) is one record: it is keyed by the first pair that Chrome reported, and a
 * later pair is linked to it when it reports the same id for the same address, or reports an id
 * for which only one request is pending.
 */
export class RequestTable {
  readonly #client: CdpClient
  readonly #stuckMs: number
  readonly #maxRecords: number
  readonly #records: TrackedRequest[] = []
  /** Every pair, first or linked, that leads to a record. */
  readonly #byPair = new Map<string, TrackedRequest>()
  /** The records that carry a request id on any session, for finding the one a worker took over. */
  readonly #byRequestId = new Map<string, TrackedRequest[]>()
  /** Requests that count for quiet: pending, and not a socket or stream that may stay open. */
  readonly #pending = new Set<TrackedRequest>()
  /**
   * Each time a pending request starts or follows a redirect, in order. An entry that no longer
   * matches its record is stale and is dropped when it reaches the end, so that the newest start
   * is found without walking every pending request on each event.
   */
  readonly #starts: Array<{ record: TrackedRequest; at: number }> = []
  readonly #watched = new Set<string>()
  readonly #wakeWaiters = new Set<() => void>()
  readonly #endListeners = new Set<(record: RequestRecord) => void>()
  readonly #stopListening: () => void
  #urlChars = 0
  #truncated = false
  #stopped = false
  #ignoredEvents = 0
  #lastActivityAt = performance.now()

  constructor(client: CdpClient, options: RequestTableOptions = {}) {
    this.#client = client
    this.#stuckMs = options.stuckMs ?? DEFAULT_STUCK_MS
    this.#maxRecords = options.maxRecords ?? DEFAULT_MAX_RECORDS
    if (!Number.isInteger(this.#maxRecords) || this.#maxRecords < 1) {
      throw new PackmeinError('INVALID_INPUT', 'maxRecords must be a whole number of 1 or more')
    }
    if (!Number.isFinite(this.#stuckMs) || this.#stuckMs < 0) {
      throw new PackmeinError('INVALID_INPUT', 'stuckMs must be 0 or more')
    }
    this.#stopListening = client.on((event) => this.#handle(event))
  }

  /**
   * Starts to record the requests of `session`: turns `Network` on with the buffer limits of `network-settings.ts`.
   * Call it before the session's page loads anything, for a frame or worker from `onTarget`.
   */
  async watch(session: CdpSession, gone?: AbortSignal): Promise<void> {
    gone?.throwIfAborted()
    this.#watched.add(session.sessionId)
    gone?.addEventListener('abort', () => this.#sessionGone(session.sessionId), { once: true })
    const options = gone ? { signal: gone } : undefined
    await session.send('Network.enable', NETWORK_BUFFER_LIMITS, options)
    await session.send('Network.configureDurableMessages', NETWORK_BUFFER_LIMITS, options)
  }

  /** Stops listening. What has been recorded stays readable. */
  stop(): void {
    this.#stopped = true
    this.#stopListening()
    this.#notify()
  }

  /**
   * Calls `listener` with the record of each request as it finishes or fails, once per request, so
   * that a body can be read while Chrome still holds it. A request that ended before this call is
   * not reported. A listener that throws is ignored: the table's own state must not depend on it.
   * Returns the function that removes the listener.
   */
  onEnded(listener: (record: RequestRecord) => void): () => void {
    this.#endListeners.add(listener)
    return () => this.#endListeners.delete(listener)
  }

  /** True once the table stopped recording new requests because it was full. */
  get truncated(): boolean {
    return this.#truncated
  }

  /**
   * Events that the table dropped: those of a session it does not watch, of a request it does not
   * hold (one it never saw or had no room for), and those without an address.
   */
  get ignoredEvents(): number {
    return this.#ignoredEvents
  }

  /**
   * One record per request, in the order the requests began. The records are live: a pending one
   * changes as events arrive, so copy a field that must not.
   */
  all(): readonly RequestRecord[] {
    return [...this.#records]
  }

  /** The requests that had `url` at any step of their redirects, optionally of one frame. */
  byUrl(url: string, frameId?: string): RequestRecord[] {
    return this.#records.filter(
      (record) =>
        (frameId === undefined || record.frameId === frameId) &&
        url.length < MAX_URL_CHARS &&
        hasAddress(record, url),
    )
  }

  forFrame(frameId: string): RequestRecord[] {
    return this.#records.filter((record) => record.frameId === frameId)
  }

  /** Requests that have been pending for `stuckMs` or longer. */
  stuck(): RequestRecord[] {
    const now = performance.now()
    return [...this.#pending].filter((record) => now - record.activeSince >= this.#stuckMs)
  }

  /**
   * Resolves when no request has been pending, or has started or ended, for `quietMs`. A request
   * that is `stuck()` does not count, and neither does a WebSocket or an event stream. Rejects
   * with the signal's reason, or with the reason that ended the client.
   */
  async whenQuiet(quietMs: number, signal?: AbortSignal): Promise<void> {
    if (!Number.isFinite(quietMs) || quietMs < 0) {
      throw new PackmeinError('INVALID_INPUT', 'quietMs must be 0 or more')
    }
    for (;;) {
      signal?.throwIfAborted()
      this.#client.closed.throwIfAborted()
      // Nothing more will arrive, so a quiet read from what is left would be false.
      if (this.#stopped) throw new CdpError('closed', 'the request table was stopped')
      const waitMs = this.#quietIn(quietMs)
      if (waitMs <= 0) return
      await this.#waitForChange(waitMs, signal)
    }
  }

  /** How long until the table has been quiet for `quietMs`, if nothing else happens. */
  #quietIn(quietMs: number): number {
    const now = performance.now()
    let quietSince = this.#lastActivityAt
    // A pending request ends the quiet at the latest when it becomes stuck, and the newest start
    // is the last to do so.
    const newestStart = this.#newestPendingStart()
    if (newestStart !== undefined) quietSince = Math.max(quietSince, newestStart + this.#stuckMs)
    return quietSince + quietMs - now
  }

  #newestPendingStart(): number | undefined {
    for (;;) {
      const newest = this.#starts.at(-1)
      if (newest === undefined) return undefined
      if (this.#pending.has(newest.record) && newest.record.activeSince === newest.at) {
        return newest.at
      }
      this.#starts.pop()
    }
  }

  /** Resolves after `ms`, or earlier when a request changes or either signal aborts. */
  #waitForChange(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer)
        this.#wakeWaiters.delete(wake)
        this.#client.closed.removeEventListener('abort', wake)
        signal?.removeEventListener('abort', wake)
        resolve()
      }
      const timer = setTimeout(wake, Math.min(Math.ceil(ms), MAX_TIMER_MS))
      this.#wakeWaiters.add(wake)
      // `whenQuiet` throws the reason of whichever signal aborted.
      this.#client.closed.addEventListener('abort', wake, { once: true })
      signal?.addEventListener('abort', wake, { once: true })
    })
  }

  #notify(): void {
    for (const wake of [...this.#wakeWaiters]) wake()
  }

  #handle({ method, params, sessionId }: CdpEvent): void {
    if (!method.startsWith('Network.')) return
    if (sessionId === undefined || !this.#watched.has(sessionId)) {
      this.#ignoredEvents += 1
      return
    }
    const event = details(params)
    const requestId = text(event.requestId)
    // Events about a session's policy and the like name no request; they are not ours to count.
    if (requestId === undefined) return
    switch (method) {
      case 'Network.requestWillBeSent':
        this.#requestWillBeSent(sessionId, requestId, event)
        break
      case 'Network.webSocketCreated':
        this.#webSocketCreated(sessionId, requestId, event)
        break
      default:
        this.#progress(method, sessionId, requestId, event)
    }
  }

  #requestWillBeSent(sessionId: string, requestId: string, event: Details): void {
    const request = details(event.request)
    const fullUrl = text(request.url)
    if (fullUrl === undefined) {
      this.#ignoredEvents += 1
      return
    }
    const url = truncateUrl(fullUrl)
    // A redirect names the next address, so a request of another session is found by the last one.
    const redirectedFrom = text(details(event.redirectResponse).url)
    // An address too long to be stored whole cannot be compared, so the id alone has to decide.
    const lookupUrl =
      redirectedFrom === undefined
        ? url
        : redirectedFrom.length < MAX_URL_CHARS
          ? redirectedFrom
          : undefined
    const known = this.#resolveAndLink(sessionId, requestId, lookupUrl)
    if (known === undefined) {
      this.#begin(sessionId, requestId, url, label(request.method) ?? 'GET', {
        frameId: label(event.frameId),
        resourceType: label(event.type),
        initiatorType: label(details(event.initiator).type),
      })
    } else if (event.redirectResponse !== undefined) {
      this.#followRedirect(known, url)
    }
    // Any other repeat of a known request is Chrome saying the same thing again.
  }

  #followRedirect(record: TrackedRequest, url: string): void {
    // The record always shows the address that the request has now. Past a bound the chain stops
    // growing, so it may leave out the middle hops.
    if (record.chain.length < MAX_CHAIN_LENGTH && !this.#isUrlBudgetSpent()) {
      record.chain.push(url)
      this.#urlChars += url.length
    }
    record.url = url
    record.status = undefined
    record.mimeType = undefined
    record.charset = undefined
    record.decodedBytes = 0
    record.fromCache = false
    record.activeSince = performance.now()
    this.#starts.push({ record, at: record.activeSince })
    this.#touch()
  }

  #begin(
    sessionId: string,
    requestId: string,
    url: string,
    method: string,
    start: {
      frameId: string | undefined
      resourceType: string | undefined
      initiatorType: string | undefined
    },
  ): void {
    if (this.#records.length >= this.#maxRecords || this.#isUrlBudgetSpent()) {
      this.#truncated = true
      return
    }
    this.#urlChars += url.length
    const record = new TrackedRequest({ sessionId, requestId, url, method }, performance.now())
    record.frameId = start.frameId
    record.resourceType = start.resourceType
    record.initiator = start.initiatorType
    record.longLived = record.resourceType === 'EventSource' || record.resourceType === 'WebSocket'
    if (!record.longLived) {
      this.#pending.add(record)
      this.#starts.push({ record, at: record.activeSince })
    }
    this.#records.push(record)
    this.#link(sessionId, requestId, record)
    this.#touch()
  }

  #webSocketCreated(sessionId: string, requestId: string, event: Details): void {
    const fullUrl = text(event.url)
    const url = fullUrl === undefined ? undefined : truncateUrl(fullUrl)
    if (url === undefined || this.#resolveAndLink(sessionId, requestId, url) !== undefined) {
      this.#ignoredEvents += 1
      return
    }
    this.#begin(sessionId, requestId, url, 'GET', {
      frameId: undefined,
      resourceType: 'WebSocket',
      initiatorType: label(details(event.initiator).type),
    })
  }

  #progress(method: string, sessionId: string, requestId: string, event: Details): void {
    const record = this.#resolveAndLink(sessionId, requestId)
    if (record === undefined) {
      this.#ignoredEvents += 1
      return
    }
    switch (method) {
      case 'Network.responseReceived': {
        const response = details(event.response)
        const status = positiveOrZero(response.status)
        record.status = status > 0 ? status : undefined
        record.mimeType = label(response.mimeType)
        record.charset = label(response.charset)
        record.resourceType = label(event.type) ?? record.resourceType
        record.frameId ??= label(event.frameId)
        if (response.fromDiskCache === true || response.fromPrefetchCache === true) {
          record.fromCache = true
        }
        break
      }
      case 'Network.dataReceived':
        record.decodedBytes += positiveOrZero(event.dataLength)
        // Data is not a change of state: it does not move the quiet time or wake a waiter.
        return
      case 'Network.requestServedFromCache':
        record.fromCache = true
        break
      case 'Network.loadingFinished':
        record.encodedBytes = positiveOrZero(event.encodedDataLength)
        this.#end(record, 'finished')
        break
      case 'Network.loadingFailed':
        record.failure = {
          errorText: label(event.errorText) ?? '',
          blockedReason: label(event.blockedReason),
        }
        this.#end(record, 'failed')
        break
      case 'Network.webSocketClosed':
        this.#end(record, 'finished')
        break
      default:
        // An event that the table does not follow is not activity.
        return
    }
    this.#touch()
  }

  /**
   * The record of this pair. A pair that is new is linked to a request of another session when
   * that request is still pending and either has this address (`url` is given) or is the only
   * pending one with this id.
   */
  #resolveAndLink(sessionId: string, requestId: string, url?: string): TrackedRequest | undefined {
    const direct = this.#byPair.get(pairKey(sessionId, requestId))
    if (direct !== undefined) {
      direct.lastSessionId = sessionId
      return direct
    }
    const candidates = (this.#byRequestId.get(requestId) ?? []).filter(
      (record) =>
        record.state === 'pending' &&
        (url === undefined || (url.length < MAX_URL_CHARS && hasAddress(record, url))),
    )
    const [only, ...others] = candidates
    if (only === undefined || others.length > 0) return undefined
    this.#link(sessionId, requestId, only)
    only.lastSessionId = sessionId
    return only
  }

  /** A session that left sends no more events, so what it still had pending can never finish. */
  #sessionGone(sessionId: string): void {
    this.#watched.delete(sessionId)
    let ended = 0
    for (const record of [...this.#pending]) {
      if (record.lastSessionId !== sessionId) continue
      record.failure = { errorText: 'the session ended', blockedReason: undefined }
      this.#end(record, 'failed')
      ended += 1
    }
    // A target that leaves with nothing pending is not network activity.
    if (ended > 0) this.#touch()
  }

  #end(record: TrackedRequest, state: 'finished' | 'failed'): void {
    const alreadyEnded = record.state !== 'pending'
    record.state = state
    this.#pending.delete(record)
    if (alreadyEnded) return
    for (const listener of [...this.#endListeners]) {
      try {
        listener(record)
      } catch {
        // See `onEnded`.
      }
    }
  }

  #link(sessionId: string, requestId: string, record: TrackedRequest): void {
    this.#byPair.set(pairKey(sessionId, requestId), record)
    const sharing = this.#byRequestId.get(requestId)
    if (sharing === undefined) this.#byRequestId.set(requestId, [record])
    else if (!sharing.includes(record)) sharing.push(record)
  }

  /** True once the addresses held together pass their bound; the table then records no more. */
  #isUrlBudgetSpent(): boolean {
    const spent = this.#urlChars > MAX_TOTAL_URL_CHARS
    if (spent) this.#truncated = true
    return spent
  }

  #touch(): void {
    this.#lastActivityAt = performance.now()
    this.#notify()
  }
}
