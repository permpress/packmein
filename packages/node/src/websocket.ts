import { type CdpConnection, PackmeinError } from '@packmein/cdp'
import { closeSignal } from './close-signal.ts'
import { DEFAULT_MAX_MESSAGE_BYTES, MAX_MESSAGE_BYTES_LIMIT, requireWholeNumber } from './pipe.ts'

/** Why a WebSocket connection closed, when it was not asked to. */
export type WebSocketCloseReason =
  | 'message-too-large'
  | 'binary-frame'
  | 'listener-failed'
  | 'connection-lost'
  | 'closed-by-browser'

export class WebSocketCloseError extends Error {
  readonly reason: WebSocketCloseReason

  constructor(reason: WebSocketCloseReason, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'WebSocketCloseError'
    this.reason = reason
  }
}

export interface WebSocketConnectionOptions {
  /** Longest accepted text frame in bytes. Default `DEFAULT_MAX_MESSAGE_BYTES`. */
  maxMessageBytes?: number | undefined
}

const CONNECTING = 0
const OPEN = 1
// A script may set only 1000 or 3000 to 4999, so the standard codes 1002 and 1009 are out of reach.
// These application codes say why the connection was closed; the close text repeats the reason.
const MESSAGE_TOO_LARGE_CLOSE = 4000
const BINARY_FRAME_CLOSE = 4001
const LISTENER_FAILED_CLOSE = 4002
/** The code that a socket reports when its connection ended without a close frame. */
const ABNORMAL_CLOSE = 1006

/**
 * Adapts a `WebSocket` to a `CdpConnection`. The socket must be open; one that has closed already
 * is reported as lost.
 *
 * - Chrome sends text frames only, so a binary frame closes the connection.
 * - A text frame over `maxMessageBytes` closes it too, and its text is neither delivered nor kept.
 * - The runtime builds a frame before the adapter sees it. A frame that the runtime itself refuses
 *   ends the connection with code 1006, and the close reason says so.
 */
export function websocketConnection(
  socket: WebSocket,
  { maxMessageBytes = DEFAULT_MAX_MESSAGE_BYTES }: WebSocketConnectionOptions = {},
): CdpConnection {
  requireWholeNumber('maxMessageBytes', maxMessageBytes, MAX_MESSAGE_BYTES_LIMIT)
  if (socket.readyState === CONNECTING) {
    throw new PackmeinError('INVALID_INPUT', 'the WebSocket must be open before it is wrapped')
  }
  const messageListeners: Array<(message: string) => void> = []
  const closed = closeSignal()

  // A script may set only 1000 or a code from 3000 to 4999. The socket closes before the listeners
  // are told, so that a listener which closes the connection cannot replace this code and reason.
  const failAndClose = (error: WebSocketCloseError, code: number) => {
    socket.close(code, error.reason)
    closed.end(error)
  }

  const deliver = (text: string) => {
    for (const listener of [...messageListeners]) {
      if (closed.ended) return
      try {
        listener(text)
      } catch (cause) {
        failAndClose(
          new WebSocketCloseError('listener-failed', 'a message listener threw', { cause }),
          LISTENER_FAILED_CLOSE,
        )
        return
      }
    }
  }

  socket.addEventListener('message', ({ data }) => {
    if (closed.ended) return
    if (typeof data !== 'string') {
      failAndClose(
        new WebSocketCloseError('binary-frame', 'the browser sent a binary frame'),
        BINARY_FRAME_CLOSE,
      )
    } else if (Buffer.byteLength(data) > maxMessageBytes) {
      failAndClose(
        new WebSocketCloseError(
          'message-too-large',
          `the browser sent a message of more than ${maxMessageBytes} bytes`,
        ),
        MESSAGE_TOO_LARGE_CLOSE,
      )
    } else {
      deliver(data)
    }
  })
  // The close event follows an error and says why.
  socket.addEventListener('error', () => {})
  socket.addEventListener('close', ({ code }) => {
    closed.end(
      code === ABNORMAL_CLOSE
        ? new WebSocketCloseError(
            'connection-lost',
            'the connection ended without a close frame; a message may have been too large for this runtime',
          )
        : new WebSocketCloseError(
            'closed-by-browser',
            `the browser closed the connection (${code})`,
          ),
    )
  })

  // A socket that closed earlier will not send its close event again.
  if (socket.readyState !== OPEN) {
    closed.end(new WebSocketCloseError('connection-lost', 'the WebSocket was already closing'))
  }

  return {
    send(message) {
      if (closed.ended || socket.readyState !== OPEN) {
        throw new Error('the connection to the browser is closed')
      }
      socket.send(message)
    },
    onMessage: (listener) => {
      messageListeners.push(listener)
    },
    onClose: closed.onClose,
    close: () => {
      socket.close()
      closed.end()
    },
  }
}
