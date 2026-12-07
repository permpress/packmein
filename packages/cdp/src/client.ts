import { PackmeinError } from '@packmein/core'
import type { CdpConnection } from './connection.ts'

/** Below the 100 MiB message that hung Chrome's driver in research E8. */
export const DEFAULT_MAX_MESSAGE_CHARS = 96 * 1024 * 1024
export const DEFAULT_TIMEOUT_MS = 30_000

/** The longest a timer can wait; a larger delay fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1
/** A bad message is quoted in an error up to this many characters. */
const QUOTE_CHARS = 200
/** Chrome's own error text is kept up to this many characters. */
const COMMAND_MESSAGE_CHARS = 1000

/**
 * `command`: Chrome answered with an error.
 * `timeout`: no answer in time.
 * `protocol`: the other side broke the rules, so the client closed, or answered one command with
 * something unusable.
 * `closed`: the client or the connection ended.
 * `detached`: one target's session ended while the connection went on.
 * `cookies-stored`: cookies were turned off and the browser stored one anyway.
 * `hook-missing`: the page's early script did not leave its frozen hook in the world to read from.
 */
export type CdpErrorKind =
  | 'command'
  | 'timeout'
  | 'protocol'
  | 'closed'
  | 'detached'
  | 'hook-missing'
  | 'cookies-stored'

export class CdpError extends Error {
  readonly kind: CdpErrorKind
  /** Chrome's error code, for `command` errors that carry one. */
  readonly chromeCode: number | undefined

  constructor(
    kind: CdpErrorKind,
    message: string,
    options?: ErrorOptions & { chromeCode?: number },
  ) {
    super(message, options)
    this.name = 'CdpError'
    this.kind = kind
    this.chromeCode = options?.chromeCode
  }
}

export interface CdpEvent {
  method: string
  params: unknown
  /** Present only when the message carried a string `sessionId`. */
  sessionId?: string
}

export type CdpEventListener = (event: CdpEvent) => void

export interface CdpSendOptions {
  sessionId?: string | undefined
  /** Default `DEFAULT_TIMEOUT_MS`. */
  timeoutMs?: number | undefined
  signal?: AbortSignal | undefined
}

export interface CdpClientOptions {
  /** Longest accepted incoming message, in characters. Default `DEFAULT_MAX_MESSAGE_CHARS`. */
  maxMessageChars?: number | undefined
  /** Receives what an event listener threw. A page driver's bug is not a protocol failure. Default: ignore. */
  onListenerError?: ((error: unknown) => void) | undefined
}

/** A client whose commands and events carry one session id. */
export interface CdpSession {
  readonly sessionId: string
  send<Result = unknown>(
    method: string,
    params?: object,
    options?: Omit<CdpSendOptions, 'sessionId'>,
  ): Promise<Result>
  on(listener: CdpEventListener): () => void
}

interface PendingCommand {
  resolve: (result: unknown) => void
  reject: (reason: unknown) => void
  /** Stops the timer and the abort listener. */
  release: () => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requirePositiveInteger(name: string, value: number, max: number): void {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new PackmeinError('INVALID_INPUT', `${name} must be a whole number from 1 to ${max}`)
  }
}

/** Throws `INVALID_INPUT` for params that JSON cannot hold, such as a BigInt or a cycle. */
function encodeCommand(
  id: number,
  method: string,
  params: object | undefined,
  sessionId: string | undefined,
): string {
  try {
    return JSON.stringify({ id, method, params, sessionId })
  } catch (cause) {
    throw new PackmeinError('INVALID_INPUT', `the params of ${method} cannot be sent as JSON`, {
      cause,
    })
  }
}

/** A slice may keep its whole parent string alive; this makes a string of its own. */
function copyOf(text: string): string {
  return text.split('').join('')
}

function commandError(error: Record<string, unknown>): CdpError {
  const { code, message } = error
  const text =
    typeof message === 'string' ? copyOf(message.slice(0, COMMAND_MESSAGE_CHARS)) : 'no message'
  return typeof code === 'number'
    ? new CdpError('command', text, { chromeCode: code })
    : new CdpError('command', text)
}

// No `cause` is kept: a parse error holds the whole message, which can be megabytes.
function protocolError(what: string, message: string): CdpError {
  const start = message.slice(0, QUOTE_CHARS)
  return new CdpError('protocol', `${what}: ${JSON.stringify(start)}`)
}

/**
 * Speaks the DevTools protocol over a connection it is given. Everything the browser side sends
 * is untrusted: a bad message closes the client instead of throwing out of the connection's
 * listener, and the client stores nothing a message holds beyond one waiting command per sent id.
 */
export class CdpClient {
  /** Aborts with the reason the client ended with; `#ending` is its controller. */
  readonly closed: AbortSignal

  readonly #connection: CdpConnection
  readonly #maxMessageChars: number
  readonly #onListenerError: (error: unknown) => void
  readonly #ending = new AbortController()
  readonly #pending = new Map<number, PendingCommand>()
  readonly #listeners = new Set<CdpEventListener>()
  #ended = false
  #endReason: unknown
  #lastId = 0
  #unmatchedReplies = 0

  constructor(connection: CdpConnection, options: CdpClientOptions = {}) {
    const maxMessageChars = options.maxMessageChars ?? DEFAULT_MAX_MESSAGE_CHARS
    requirePositiveInteger('maxMessageChars', maxMessageChars, Number.MAX_SAFE_INTEGER)
    this.#connection = connection
    this.#maxMessageChars = maxMessageChars
    this.#onListenerError = options.onListenerError ?? (() => {})
    this.closed = this.#ending.signal
    connection.onMessage((message) => this.#receive(message))
    connection.onClose((reason) =>
      this.#end(reason ?? new CdpError('closed', 'the connection closed')),
    )
  }

  /** The longest message, in characters, that the client accepts before it closes itself. */
  get maxMessageChars(): number {
    return this.#maxMessageChars
  }

  /** Replies that matched no waiting command: late, repeated or never asked for. */
  get unmatchedReplies(): number {
    return this.#unmatchedReplies
  }

  async send<Result = unknown>(
    method: string,
    params?: object,
    options: CdpSendOptions = {},
  ): Promise<Result> {
    const { sessionId, timeoutMs = DEFAULT_TIMEOUT_MS, signal } = options
    if (signal?.aborted) throw signal.reason
    if (this.#ended) throw this.#endReason
    if (typeof method !== 'string') {
      throw new PackmeinError('INVALID_INPUT', 'a method name must be a string')
    }
    requirePositiveInteger('timeoutMs', timeoutMs, MAX_TIMER_MS)
    // The id is taken first: encoding runs the caller's `toJSON` and getters, which may send too.
    this.#lastId += 1
    const id = this.#lastId
    const text = encodeCommand(id, method, params, sessionId)
    if (signal?.aborted) throw signal.reason
    if (this.#ended) throw this.#endReason
    return new Promise<Result>((resolve, reject) => {
      // Waiting starts before the write: a connection may deliver the reply from inside `send`.
      this.#wait(id, method, timeoutMs, signal, resolve as (result: unknown) => void, reject)
      try {
        this.#connection.send(text)
      } catch (cause) {
        // Ending the client rejects this command too, with the same failure.
        this.#fail(new CdpError('closed', 'the connection could not send', { cause }))
      }
    })
  }

  /** Returns a function that removes the listener. */
  on(listener: CdpEventListener): () => void {
    if (this.#ended) return () => {}
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  session(sessionId: string): CdpSession {
    return {
      sessionId,
      send: (method, params, options) => this.send(method, params, { ...options, sessionId }),
      on: (listener) =>
        this.on((event) => {
          if (event.sessionId === sessionId) listener(event)
        }),
    }
  }

  /** Rejects every waiting command and closes the connection. */
  close(): void {
    this.#fail(new CdpError('closed', 'the client was closed'))
  }

  #wait(
    id: number,
    method: string,
    timeoutMs: number,
    signal: AbortSignal | undefined,
    resolve: (result: unknown) => void,
    reject: (reason: unknown) => void,
  ): void {
    const release = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const settle = (rejection: unknown) => {
      // A reply that comes after this is counted as unmatched.
      this.#pending.delete(id)
      release()
      reject(rejection)
    }
    const onAbort = () => settle(signal?.reason)
    const timer = setTimeout(
      () => settle(new CdpError('timeout', `${method} got no reply in ${timeoutMs} ms`)),
      timeoutMs,
    )
    signal?.addEventListener('abort', onAbort, { once: true })
    this.#pending.set(id, { resolve, reject, release })
  }

  /** Untrusted: a transport may not honor the `string` that `CdpConnection` promises. */
  #receive(message: unknown): void {
    if (this.#ended) return
    if (typeof message !== 'string') {
      this.#fail(new CdpError('protocol', 'a message was not text'))
      return
    }
    if (message.length > this.#maxMessageChars) {
      // The text is not quoted: it is too large to keep.
      this.#fail(
        new CdpError('protocol', `a message of ${message.length} characters is over the limit`),
      )
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(message)
    } catch {
      this.#fail(protocolError('a message was not JSON', message))
      return
    }
    if (!isRecord(parsed)) {
      this.#fail(protocolError('a message was not a JSON object', message))
      return
    }
    if ('id' in parsed) this.#reply(parsed)
    else if (typeof parsed.method === 'string') this.#emit(parsed.method, parsed)
  }

  #reply(message: Record<string, unknown>): void {
    const { id, error, result } = message
    const waiting = typeof id === 'number' ? this.#pending.get(id) : undefined
    if (typeof id !== 'number' || waiting === undefined) {
      this.#unmatchedReplies += 1
      return
    }
    this.#pending.delete(id)
    waiting.release()
    if (error === undefined || error === null) waiting.resolve(result)
    else waiting.reject(commandError(isRecord(error) ? error : {}))
  }

  #emit(method: string, message: Record<string, unknown>): void {
    const { params, sessionId } = message
    const event: CdpEvent =
      typeof sessionId === 'string' ? { method, params, sessionId } : { method, params }
    // Delivering to a copy: a listener may unsubscribe while the event is delivered.
    for (const listener of [...this.#listeners]) {
      // An earlier listener may have closed the client.
      if (this.#ended) return
      try {
        listener(event)
      } catch (error) {
        this.#reportListenerError(error)
      }
    }
  }

  #reportListenerError(error: unknown): void {
    try {
      this.#onListenerError(error)
    } catch {
      // The handler of last resort has failed too; nothing is left to tell.
    }
  }

  /** Ends the client because of our own side's decision, then closes the connection. */
  #fail(reason: unknown): void {
    if (this.#ended) return
    this.#end(reason)
    try {
      this.#connection.close()
    } catch {
      // The client has ended; a connection that cannot close changes nothing for callers.
    }
  }

  /** Ends the client once: the first reason wins and later calls change nothing. */
  #end(reason: unknown): void {
    if (this.#ended) return
    this.#ended = true
    this.#endReason = reason
    this.#listeners.clear()
    const waiting = [...this.#pending.values()]
    this.#pending.clear()
    for (const command of waiting) {
      command.release()
      command.reject(reason)
    }
    // Last, so that a `closed` listener sees a client that has finished ending; a listener that
    // throws is reported by the runtime, not caught here.
    this.#ending.abort(reason)
  }
}
