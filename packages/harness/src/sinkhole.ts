// A SOCKS5 proxy on a loopback address that notes where each connection wants to go, then refuses it,
// unless it goes to a local server that the caller named. A browser asks for the destination before it
// sends anything there, so a bare TCP connection and the start of a TLS one are both seen.
import { type AddressInfo, connect, createServer, type Socket } from 'node:net'

const VERSION = 5
const CONNECT = 1
const NAME_ADDRESS = 3
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost'])
const NO_AUTHENTICATION = Uint8Array.of(VERSION, 0)
// "Succeeded" and "host unreachable", each followed by an address that means nothing.
const SUCCESS = Uint8Array.of(VERSION, 0, 0, 1, 0, 0, 0, 0, 0, 0)
const REFUSAL = Uint8Array.of(VERSION, 4, 0, 1, 0, 0, 0, 0, 0, 0)

export interface Sinkhole {
  port: number
  /**
   * One entry for each connection so far that has not been passed on: "name:port", or a note that
   * none was named. A connection leaves the list when it is passed on.
   */
  notPassedOn(): string[]
  /** How many connections have arrived so far, those passed on included; it never falls. */
  arrivals(): number
  /**
   * Resolves once no open connection is silent, that is, once each has named a destination or closed.
   * Resolves after `settleMs` at the latest, and when the sinkhole closes. A connection still silent
   * then stays in `notPassedOn()`, as does one that closed without a request.
   */
  settled(): Promise<void>
  close(): Promise<void>
}

export interface SinkholeOptions {
  /**
   * The longest `settled()` waits, in milliseconds. Chrome's slowest natural handshake took 279 ms;
   * 5 s also covers a handshake held back for 4 s, and is short against a session's time limit.
   */
  settleMs?: number
}

const DEFAULT_SETTLE_MS = 5000

/** The length of the greeting at the start of `bytes`: version, count, then that many methods. */
function greetingLength(bytes: Buffer): number | undefined {
  const methods = bytes[1]
  if (bytes[0] !== VERSION || methods === undefined || bytes.length < 2 + methods) return undefined
  return 2 + methods
}

interface Request {
  command: number
  /** "name:port". */
  destination: string
  /** What arrived after the request, and belongs to the destination. */
  early: Buffer
}

// A request is version, command, zero, address type, then for a name its length, the name and two
// bytes of port. Chrome sends every destination as a name, addresses in numbers included.
function parseRequest(bytes: Buffer): Request | undefined {
  const [, command = 0, , addressType, length] = bytes
  if (addressType !== NAME_ADDRESS || length === undefined) return undefined
  const portStart = 5 + length
  const end = portStart + 2
  if (bytes.length < end) return undefined
  const destination = `${bytes.toString('latin1', 5, portStart)}:${bytes.readUInt16BE(portStart)}`
  return { command, destination, early: bytes.subarray(end) }
}

// The address is fixed, so that nothing a caller names can send a byte off this machine.
function passOn(browser: Socket, port: number, early: Buffer): void {
  const upstream = connect(port, '127.0.0.1', () => {
    browser.write(SUCCESS)
    upstream.write(early)
    browser.pipe(upstream).pipe(browser)
  })
  upstream.on('error', () => browser.destroy())
  browser.on('close', () => upstream.destroy())
}

/** Reads one connection up to its request, pauses it, and hands the request to `onRequest`. */
function readRequest(socket: Socket, onRequest: (request: Request) => void): void {
  let received = Buffer.alloc(0)
  let isGreeted = false
  const read = (chunk: Buffer) => {
    received = Buffer.concat([received, chunk])
    if (!isGreeted) {
      const length = greetingLength(received)
      if (length === undefined) return
      received = received.subarray(length)
      isGreeted = true
      socket.write(NO_AUTHENTICATION)
    }
    const request = parseRequest(received)
    if (request === undefined) return
    socket.off('data', read)
    // Nothing may flow while no one listens, or it would be lost.
    socket.pause()
    onRequest(request)
  }
  socket.on('data', read)
}

/** The destination a browser names for `origin`, and the port. */
function localDestination(origin: string): [destination: string, port: number] {
  const { protocol, hostname, host, port } = new URL(origin)
  const isWeb = protocol === 'http:' || protocol === 'https:'
  // A scheme's own port is left out of a parsed address, so it counts as no port.
  if (!isWeb || !LOCAL_HOSTS.has(hostname) || port === '')
    throw new Error(
      `"${origin}" is not a local origin: it takes http or https, 127.0.0.1 or localhost, and a port that is not the scheme's own`,
    )
  return [host, Number(port)]
}

/**
 * Refuses every connection but a request to connect to one of `localOrigins`, such as
 * "http://localhost:5000", which it passes on to that port of 127.0.0.1. Throws for an origin that
 * is not http or https, on "127.0.0.1" or "localhost", with a port other than the scheme's own.
 */
export async function startSinkhole(
  localOrigins: readonly string[] = [],
  { settleMs = DEFAULT_SETTLE_MS }: SinkholeOptions = {},
): Promise<Sinkhole> {
  const passedPorts = new Map(localOrigins.map(localDestination))
  // The connections not passed on, by the order of their arrival.
  const notPassedOn = new Map<number, string>()
  let arrived = 0
  const openSockets = new Set<Socket>()
  // The open connections that have not named a destination yet.
  const silent = new Set<number>()
  // Each ends one call of `settled()`, and takes itself off this set when it does.
  const waiters = new Set<() => void>()
  const endWaitsIfSettled = () => {
    if (silent.size > 0) return
    for (const endWait of [...waiters]) endWait()
  }
  const server = createServer((socket) => {
    arrived += 1
    const connection = arrived
    // Counted on arrival, so a connection that never names a destination is not lost.
    notPassedOn.set(connection, 'a connection that named no destination')
    silent.add(connection)
    openSockets.add(socket)
    socket.on('close', () => {
      openSockets.delete(socket)
      silent.delete(connection)
      endWaitsIfSettled()
    })
    // A browser that is killed resets its connections; the connection is already listed.
    socket.on('error', () => socket.destroy())
    readRequest(socket, ({ command, destination, early }) => {
      const port = command === CONNECT ? passedPorts.get(destination) : undefined
      if (port === undefined) {
        notPassedOn.set(connection, destination)
        socket.end(REFUSAL)
        // Read on, so that the browser's own end of the connection is noticed.
        socket.resume()
      } else {
        notPassedOn.delete(connection)
        passOn(socket, port, early)
      }
      // After the list is updated, so that a wait never ends while the list is out of date.
      silent.delete(connection)
      endWaitsIfSettled()
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return {
    port: (server.address() as AddressInfo).port,
    notPassedOn: () => [...notPassedOn.values()],
    arrivals: () => arrived,
    settled: () =>
      new Promise((resolve) => {
        if (silent.size === 0) {
          resolve()
          return
        }
        const endWait = () => {
          clearTimeout(timer)
          waiters.delete(endWait)
          resolve()
        }
        const timer = setTimeout(endWait, settleMs)
        waiters.add(endWait)
      }),
    close: () =>
      new Promise((resolve) => {
        for (const endWait of [...waiters]) endWait()
        server.close(() => resolve())
        for (const socket of openSockets) socket.destroy()
      }),
  }
}
