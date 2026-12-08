// The two messages a SOCKS5 client sends before it expects an answer (RFC 1928): the greeting and
// the request. Everything here is a pure function of the bytes received so far, so a connection
// that sends them in pieces, or all at once, reads the same.

const VERSION = 5
const NO_AUTHENTICATION = 0
const CONNECT_COMMAND = 1
const NAME_ADDRESS_TYPE = 3
const PORT_BYTES = 2
const REQUEST_HEAD_BYTES = 4

/** Reply codes of RFC 1928, section 6, that the proxy uses. */
export const REPLY = {
  succeeded: 0,
  generalFailure: 1,
  notAllowed: 2,
  hostUnreachable: 4,
  commandNotSupported: 7,
  addressTypeNotSupported: 8,
} as const

/**
 * The most bytes a client can send before its request is complete: a greeting offering 255
 * methods, and a request naming a destination of 255 bytes. A client that sends more is not
 * speaking SOCKS5 to us.
 */
export const MAX_HANDSHAKE_BYTES = 2 + 255 + REQUEST_HEAD_BYTES + 1 + 255 + PORT_BYTES

export type Unreadable = { kind: 'unreadable'; why: string }
export type Incomplete = { kind: 'incomplete' }

export type Greeting = Incomplete | Unreadable | { kind: 'greeting'; length: number }

/** Reads `version, count, methods...`. The client must offer "no authentication". */
export function readGreeting(bytes: Uint8Array): Greeting {
  if (bytes.length > 0 && bytes[0] !== VERSION) return { kind: 'unreadable', why: 'not SOCKS5' }
  const count = bytes[1]
  if (count === undefined || bytes.length < 2 + count) return { kind: 'incomplete' }
  if (count === 0) return { kind: 'unreadable', why: 'no method offered' }
  const methods = bytes.subarray(2, 2 + count)
  if (!methods.includes(NO_AUTHENTICATION)) {
    return { kind: 'unreadable', why: 'no-authentication is not offered' }
  }
  return { kind: 'greeting', length: 2 + count }
}

export type UnsupportedRequest = { kind: 'unsupported'; reason: 'command' | 'address-type' }

export type Request =
  | Incomplete
  | Unreadable
  | UnsupportedRequest
  | {
      kind: 'request'
      /** Latin-1 text of the destination name, as sent; the resolver judges it. */
      name: string
      port: number
      /** How many bytes the request took; any bytes after it are not part of it. */
      length: number
    }

/**
 * Reads `version, command, 0, address type, length, name, port`. Only CONNECT to a name is
 * supported: Chrome sends every destination, an address literal included, as a name.
 */
export function readRequest(bytes: Uint8Array): Request {
  if (bytes.length > 0 && bytes[0] !== VERSION) return { kind: 'unreadable', why: 'not SOCKS5' }
  if (bytes.length < REQUEST_HEAD_BYTES) return { kind: 'incomplete' }
  const [, command, reserved, addressType] = bytes
  if (reserved !== 0) return { kind: 'unreadable', why: 'reserved byte is not zero' }
  if (command !== CONNECT_COMMAND) return { kind: 'unsupported', reason: 'command' }
  if (addressType !== NAME_ADDRESS_TYPE) return { kind: 'unsupported', reason: 'address-type' }
  const nameLength = bytes[REQUEST_HEAD_BYTES]
  if (nameLength === undefined) return { kind: 'incomplete' }
  const portStart = REQUEST_HEAD_BYTES + 1 + nameLength
  const length = portStart + PORT_BYTES
  if (bytes.length < length) return { kind: 'incomplete' }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return {
    kind: 'request',
    name: Buffer.from(bytes.subarray(REQUEST_HEAD_BYTES + 1, portStart)).toString('latin1'),
    port: view.getUint16(portStart),
    length,
  }
}

/** The method selection that answers a greeting. */
export const METHOD_SELECTED = Uint8Array.of(VERSION, NO_AUTHENTICATION)

/** The answer to a request. The bound address means nothing to the client, so it is zeros. */
export function replyTo(code: (typeof REPLY)[keyof typeof REPLY]): Uint8Array {
  return Uint8Array.of(VERSION, code, 0, 1, 0, 0, 0, 0, 0, 0)
}
