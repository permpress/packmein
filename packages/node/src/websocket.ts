import type { CdpConnection } from '@packmein/cdp'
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

const OPEN = 1
/** The code that a socket reports when its connection ended without a close frame. */
const ABNORMAL_CLOSE = 1006

/**
 * Adapts an open `WebSocket` to a `CdpConnection`. Chrome sends text frames only: a binary frame
 * closes the connection. A text frame over `maxMessageBytes` closes it as well, and its text is
 * neither delivered nor kept. The runtime builds the frame before the adapter sees it, so a frame
 * that the runtime itself refuses ends the connection with code 1006, and the close reason says so.
 */
export function websocketConnection(
  socket: WebSocket,
  { maxMessageBytes = DEFAULT_MAX_MESSAGE_BYTES }: WebSocketConnectionOptions = {},
): CdpConnection {
  requireWholeNumber('maxMessageBytes', maxMessageBytes, MAX_MESSAGE_BYTES_LIMIT)
  const messageListeners: Array<(message: string) => void> = []
  const closed = closeSignal()

  // The close code must be 1000 or 3000 to 4999 when a script sets it, so the reason is in the text.
  const failAndClose = (error: WebSocketCloseError) => {
    closed.end(error)
    socket.close(1000, error.reason)
  }

  const deliver = (text: string) => {
    for (const listener of [...messageListeners]) {
      if (closed.ended) return
      try {
        listener(text)
      } catch (cause) {
        failAndClose(
          new WebSocketCloseError('listener-failed', 'a message listener threw', { cause }),
        )
        return
      }
    }
  }

  socket.addEventListener('message', ({ data }) => {
    if (closed.ended) return
    if (typeof data !== 'string') {
      failAndClose(new WebSocketCloseError('binary-frame', 'the browser sent a binary frame'))
    } else if (Buffer.byteLength(data) > maxMessageBytes) {
      failAndClose(
        new WebSocketCloseError(
          'message-too-large',
          `the browser sent a message of more than ${maxMessageBytes} bytes`,
        ),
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
      closed.end()
      socket.close()
    },
  }
}
