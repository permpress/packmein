import { type CaptureOptions, type CdpConnection, PackmeinError } from '@packmein/cdp'
import { askForProduct } from './browser-version.ts'
import { cookiePolicy, requireCookiesShape } from './cookies.ts'
import { MAX_MESSAGE_BYTES_LIMIT, MAX_TIMER_MS, requireWholeNumber } from './pipe.ts'
import { unsupportedForEndpoint, unsupportedForEndpointMessage } from './unsupported.ts'
import { type ChromeVersion, parseProduct, requireSupportedVersion } from './version.ts'
import { websocketConnection } from './websocket.ts'

export const DEFAULT_CONNECT_MS = 10_000
const SOCKET_CLOSE_WAIT_MS = 2000
/** What `Browser.getVersion` calls a Chrome: "Chrome/158..." or "HeadlessChrome/158...". */
const CHROME_NAME = /^(Headless)?Chrome$/

export interface ConnectEndpointOptions extends Pick<CaptureOptions, 'cookies'> {
  /** How long the browser has to accept the connection and answer `Browser.getVersion`. Default `DEFAULT_CONNECT_MS`. */
  connectMs?: number | undefined
  /** Longest accepted message from the browser, in bytes. Default 96 MiB. */
  maxMessageBytes?: number | undefined
}

export interface ConnectedEndpoint {
  connection: CdpConnection
  version: ChromeVersion
  /**
   * Closes the socket and leaves the browser running; the caller disposes its context first. It
   * waits 2 s for the server to answer the close: a server that never does leaves the socket open,
   * which keeps the process alive, because the built-in `WebSocket` cannot be destroyed.
   */
  close(): Promise<void>
}

interface EndpointAddress {
  href: string
  /** The scheme and host only: the path and query of an endpoint may hold a token. */
  origin: string
}

const WHERE_TO_FIND =
  'its webSocketDebuggerUrl is in the answer of http://<host>:<port>/json/version'

function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '[::1]' || /^127(\.\d{1,3}){3}$/.test(hostname)
}

/** Checks the address; no error repeats its credentials, path or query. */
function parseEndpoint(address: unknown): EndpointAddress {
  if (typeof address !== 'string') {
    throw new PackmeinError('INVALID_INPUT', 'the endpoint must be a string')
  }
  let url: URL
  try {
    url = new URL(address)
  } catch {
    throw new PackmeinError('INVALID_INPUT', `the endpoint is not an address; ${WHERE_TO_FIND}`)
  }
  const origin = `${url.protocol}//${url.host}`
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
    throw new PackmeinError(
      'INVALID_INPUT',
      `${origin} is not a WebSocket address (ws: or wss:); ${WHERE_TO_FIND}`,
    )
  }
  if (url.username !== '' || url.password !== '') {
    throw new PackmeinError(
      'INVALID_INPUT',
      `the endpoint ${origin} holds a user name or password; a secret in an address ends up in logs`,
    )
  }
  if (url.pathname === '/' && url.search === '') {
    throw new PackmeinError(
      'INVALID_INPUT',
      `${origin} has no path, so it is not a WebSocket address of a browser; ${WHERE_TO_FIND}`,
    )
  }
  if (url.protocol === 'ws:' && !isLoopback(url.hostname)) {
    throw new PackmeinError(
      'INVALID_INPUT',
      `${origin} is not on this machine; use wss:, because cookies and the control of the browser must not cross a network in clear text`,
    )
  }
  return { href: url.href, origin }
}

interface ReadOptions {
  connectMs: number
  maxMessageBytes: number | undefined
  cookies: CaptureOptions['cookies'] | undefined
}

/** Reads each option once and checks the copy, so that a getter cannot answer differently later. */
function readOptions(options: ConnectEndpointOptions): ReadOptions {
  if (typeof options !== 'object' || options === null) {
    throw new PackmeinError('INVALID_INPUT', 'the options must be an object')
  }
  const { connectMs = DEFAULT_CONNECT_MS, maxMessageBytes, cookies } = options
  requireWholeNumber('connectMs', connectMs, MAX_TIMER_MS)
  requireCookiesShape(cookies)
  if (maxMessageBytes !== undefined) {
    requireWholeNumber('maxMessageBytes', maxMessageBytes, MAX_MESSAGE_BYTES_LIMIT)
  }
  return { connectMs, maxMessageBytes, cookies }
}

/** Resolves with the socket once it is open; rejects as `NO_BROWSER` when it cannot be. */
function openSocket({ href, origin }: EndpointAddress, connectMs: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    let socket: WebSocket
    try {
      socket = new WebSocket(href)
    } catch (cause) {
      reject(new PackmeinError('NO_BROWSER', `could not connect to ${origin}`, { cause }))
      return
    }
    let timer: NodeJS.Timeout | undefined
    const fail = (why: string) => {
      clearTimeout(timer)
      socket.close()
      reject(new PackmeinError('NO_BROWSER', why))
    }
    timer = setTimeout(
      () => fail(`${origin} did not accept the connection within ${connectMs} ms`),
      connectMs,
    )
    // No `error` listener: an error is always followed by a close, which says what to report.
    const failOnClose = ({ code }: CloseEvent) => {
      const tlsHint = origin.startsWith('wss:') ? '; a certificate problem also ends this way' : ''
      fail(`could not connect to ${origin} (close code ${code}${tlsHint})`)
    }
    socket.addEventListener('close', failOnClose)
    socket.addEventListener('open', () => {
      clearTimeout(timer)
      // From here on the adapter owns the socket's close.
      socket.removeEventListener('close', failOnClose)
      resolve(socket)
    })
  })
}

/** Resolves once the socket has closed, or after `waitMs`. */
function untilSocketClosed(socket: WebSocket, waitMs: number): Promise<void> {
  return new Promise((resolve) => {
    if (socket.readyState === WebSocket.CLOSED) {
      resolve()
      return
    }
    const timer = setTimeout(resolve, waitMs)
    socket.addEventListener('close', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

/** The version of the browser behind `connection`, or `NO_BROWSER` naming `origin` and why not. */
async function readVersion(
  connection: CdpConnection,
  origin: string,
  timeoutMs: number,
  limitMs: number,
): Promise<ChromeVersion> {
  const product = await askForProduct(
    connection,
    timeoutMs,
    (why) => new PackmeinError('NO_BROWSER', `${origin}: ${why}`),
    limitMs,
  )
  const version = parseProduct(product)
  if (!version || !CHROME_NAME.test(version.name)) {
    throw new PackmeinError(
      'NO_BROWSER',
      `${origin} is not a Chrome: it reports the product ${JSON.stringify(product.slice(0, 100))}`,
    )
  }
  requireSupportedVersion(origin, version)
  return version
}

/**
 * Connects to a Chrome that someone else started, at the WebSocket address it printed. Only `wss:`
 * and loopback `ws:` addresses are accepted. The caller makes its own context (`createContext`) and
 * disposes it; `close()` ends the socket only and never asks the browser to quit. A refused
 * connection, a server that is not Chrome and a Chrome below the floor are `NO_BROWSER`, naming the
 * address's origin and nothing more of it.
 */
export async function connectEndpoint(
  endpoint: string,
  options: ConnectEndpointOptions = {},
): Promise<ConnectedEndpoint> {
  const address = parseEndpoint(endpoint)
  const { connectMs, maxMessageBytes, cookies } = readOptions(options)
  const unsupported = unsupportedForEndpoint({ cookies })
  if (unsupported.length > 0) {
    throw new PackmeinError('UNSUPPORTED_OPTION', unsupportedForEndpointMessage(unsupported))
  }
  // Until a cookie file can be loaded, a file is refused here as it is by `launchChrome`, not dropped.
  cookiePolicy(cookies)
  const deadline = Date.now() + connectMs
  // A floor of 1 ms: a timer of 0 or less would fire at once.
  const remainingMs = () => Math.max(1, deadline - Date.now())
  const socket = await openSocket(address, connectMs)
  // `readOptions` checked `maxMessageBytes`, so this cannot throw and leave the socket open.
  const connection = websocketConnection(socket, { maxMessageBytes })
  try {
    const version = await readVersion(connection, address.origin, remainingMs(), connectMs)
    return { connection, version, close: () => closeSocket(connection, socket) }
  } catch (error) {
    connection.close()
    throw error
  }
}

/** Waits on the socket itself, because the connection reports its end as soon as it is asked to close. */
async function closeSocket(connection: CdpConnection, socket: WebSocket): Promise<void> {
  connection.close()
  await untilSocketClosed(socket, SOCKET_CLOSE_WAIT_MS)
}
