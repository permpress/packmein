import { constants } from 'node:buffer'
import type { ChildProcess } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { type CdpConnection, PackmeinError } from '@packmein/cdp'

/** Matches the default `maxMessageChars` of `CdpClient`; a 100 MiB message hung Chrome's driver. */
export const DEFAULT_MAX_MESSAGE_BYTES = 96 * 1024 * 1024
/** A helper process that outlives the browser holds the end of its error output back. */
const ERROR_OUTPUT_WAIT_MS = 500
const KEPT_ERROR_OUTPUT_CHARS = 4000
const NUL = 0

/** Why a pipe connection closed, when it was not asked to. */
export type PipeCloseReason =
  | 'message-too-large'
  | 'browser-exited'
  | 'spawn-failed'
  | 'listener-failed'

export class PipeCloseError extends Error {
  readonly reason: PipeCloseReason

  constructor(reason: PipeCloseReason, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'PipeCloseError'
    this.reason = reason
  }
}

/** The longest delay a timer can wait, and the largest whole number these options take. */
export const MAX_TIMER_MS = 2 ** 31 - 1

/** Throws `INVALID_INPUT` unless `value` is a whole number from 1 to `max`. */
export function requireWholeNumber(name: string, value: unknown, max: number): void {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) {
    throw new PackmeinError('INVALID_INPUT', `${name} must be a whole number from 1 to ${max}`)
  }
}

/** The most a message can be: a longer one cannot become a string. */
export const MAX_MESSAGE_BYTES_LIMIT = constants.MAX_STRING_LENGTH

export interface PipeConnectionOptions {
  /** Longest accepted message in bytes. Default `DEFAULT_MAX_MESSAGE_BYTES`. */
  maxMessageBytes?: number | undefined
}

export interface PipeConnection extends CdpConnection {
  /** The end of what the browser wrote to its error output, at most 4,000 characters. */
  errorOutput(): string
}

/**
 * Speaks the DevTools Protocol over the pipes of a started browser: Chrome reads commands from
 * descriptor 3 and writes answers to descriptor 4, each message ending in a NUL byte. `browser` must
 * have been spawned with `stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe']`.
 */
export function pipeConnection(
  browser: ChildProcess,
  { maxMessageBytes = DEFAULT_MAX_MESSAGE_BYTES }: PipeConnectionOptions = {},
): PipeConnection {
  requireWholeNumber('maxMessageBytes', maxMessageBytes, MAX_MESSAGE_BYTES_LIMIT)
  const commands = browser.stdio[3] as Writable
  const answers = browser.stdio[4] as Readable
  const messageListeners: Array<(message: string) => void> = []
  const closeListeners: Array<(reason?: Error) => void> = []
  let finished = false
  let closeReason: Error | undefined
  // The pieces of the message in progress; they are joined once, when its NUL byte arrives.
  let pieces: Buffer[] = []
  let pieceBytes = 0
  let errorOutput = ''

  // A listener that throws must not stop the others, or end the host process.
  const tellClose = (listener: (reason?: Error) => void, reason?: Error) => {
    try {
      listener(reason)
    } catch {}
  }

  const finish = (reason?: Error) => {
    if (finished) return
    finished = true
    closeReason = reason
    pieces = []
    commands.destroy()
    answers.destroy()
    for (const listener of closeListeners) tellClose(listener, reason)
  }

  /** False when the piece pushed the message over the limit and the connection was closed. */
  const acceptPieceOrClose = (piece: Buffer): boolean => {
    pieceBytes += piece.length
    if (pieceBytes > maxMessageBytes) {
      finish(
        new PipeCloseError(
          'message-too-large',
          `Chrome sent a message of more than ${maxMessageBytes} bytes`,
        ),
      )
      return false
    }
    pieces.push(piece)
    return true
  }

  const completeMessage = () => {
    let message: string
    try {
      message = Buffer.concat(pieces, pieceBytes).toString('utf8')
    } catch (cause) {
      finish(
        new PipeCloseError('message-too-large', 'a message of Chrome cannot be held', { cause }),
      )
      return
    }
    pieces = []
    pieceBytes = 0
    for (const listener of [...messageListeners]) {
      if (finished) return
      try {
        listener(message)
      } catch (cause) {
        finish(new PipeCloseError('listener-failed', 'a message listener threw', { cause }))
        return
      }
    }
  }

  // A NUL byte never occurs inside a multi-byte UTF-8 character, so splitting the bytes is safe.
  const receive = (chunk: Buffer) => {
    let start = 0
    while (!finished) {
      const end = chunk.indexOf(NUL, start)
      if (!acceptPieceOrClose(chunk.subarray(start, end === -1 ? chunk.length : end))) return
      if (end === -1) return
      completeMessage()
      start = end + 1
    }
  }
  answers.on('data', receive)

  browser.stderr?.setEncoding('utf8').on('data', (text: string) => {
    errorOutput = (errorOutput + text).slice(-KEPT_ERROR_OUTPUT_CHARS)
  })
  // A pipe breaks when the browser leaves, and "close" then says why.
  commands.on('error', () => {})
  answers.on('error', () => {})
  // Chrome closed its end while the process lives: nothing more will arrive.
  // The exit usually follows at once and says more, so it gets a moment to come first.
  answers.on('end', () => {
    setTimeout(
      () => finish(new PipeCloseError('browser-exited', 'Chrome closed its end of the pipe')),
      ERROR_OUTPUT_WAIT_MS,
    ).unref()
  })
  browser.on('error', (cause) => {
    // The event also reports a failed kill; then the browser may still run, and its exit or its
    // pipes will say when it is gone.
    if (browser.pid !== undefined) return
    finish(
      new PipeCloseError('spawn-failed', `Chrome could not be started: ${cause.message}`, {
        cause,
      }),
    )
  })
  browser.on('exit', (code, signal) => {
    if (finished) return
    const finishAsExited = () =>
      finish(new PipeCloseError('browser-exited', `Chrome exited (${signal ?? code})`))
    // "close" follows once the error output has been read to its end.
    const timer = setTimeout(finishAsExited, ERROR_OUTPUT_WAIT_MS)
    timer.unref()
    browser.once('close', () => {
      clearTimeout(timer)
      finishAsExited()
    })
  })

  return {
    send(message) {
      if (finished || commands.destroyed) throw new Error('the connection to Chrome is closed')
      commands.write(message)
      commands.write('\0')
    },
    onMessage: (listener) => {
      messageListeners.push(listener)
    },
    onClose: (listener) => {
      // A listener added after the close still hears of it, on the next turn.
      if (finished) queueMicrotask(() => tellClose(listener, closeReason))
      else closeListeners.push(listener)
    },
    close: () => finish(),
    errorOutput: () => errorOutput,
  }
}
