// A SOCKS5 proxy on a loopback address that notes where each connection wants to go, then refuses it,
// unless it goes to a local server that the caller named. A browser asks for the destination before it
// sends anything there, so a bare TCP connection and the start of a TLS one are both seen.
import { appendFileSync } from 'node:fs'
import { type AddressInfo, connect, createServer, type Socket } from 'node:net'

// SPIKE E14: timing log and fix variant, switched by environment variables.
const LOG = process.env.SINKHOLE_LOG
const FIX = process.env.SINKHOLE_VARIANT === 'fix'
const SETTLE = process.env.SINKHOLE_VARIANT === 'settle'
const SETTLE_MS = Number(process.env.SINKHOLE_SETTLE_MS ?? 5000)
export const SETTLE_VARIANT = SETTLE
export const SETTLE_BOUND_MS = SETTLE_MS
const GRACE_MS = Number(process.env.SINKHOLE_GRACE_MS ?? 1000)
const log = (entry: object) => {
  if (LOG) appendFileSync(LOG, `${JSON.stringify({ at: Date.now(), pid: process.pid, ...entry })}\n`)
}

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
  notPassedOn(options?: { strict?: boolean }): string[]
  /** How many connections have arrived so far, those passed on included; it never falls. */
  arrivals(): number
  /** SPIKE: resolves once no open connection is silent, or after `maxMs`. */
  settled(maxMs: number): Promise<void>
  close(): Promise<void>
}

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
export async function startSinkhole(localOrigins: readonly string[] = []): Promise<Sinkhole> {
  const passedPorts = new Map(localOrigins.map(localDestination))
  // The connections not passed on, by the order of their arrival.
  const notPassedOn = new Map<number, string>()
  let arrived = 0
  const arrivedAt = new Map<number, number>()
  const named = new Set<number>()
  const silentOpen = new Set<number>()
  const openSockets = new Set<Socket>()
  const server = createServer((socket) => {
    arrived += 1
    const connection = arrived
    // Counted on arrival, so a connection that never names a destination is not lost.
    notPassedOn.set(connection, 'a connection that named no destination')
    arrivedAt.set(connection, Date.now())
    silentOpen.add(connection)
    socket.on('close', () => silentOpen.delete(connection))
    log({ event: 'arrive', connection })
    openSockets.add(socket)
    socket.on('close', () => openSockets.delete(socket))
    // A browser that is killed resets its connections; the connection is already listed.
    socket.on('error', () => socket.destroy())
    // SPIKE E14: hold the connection's bytes back to model a slow handshake.
    const DELAY = Number(process.env.SINKHOLE_DELAY_MS ?? 0)
    if (DELAY > 0) { socket.pause(); setTimeout(() => socket.resume(), DELAY) }
    readRequest(socket, ({ command, destination, early }) => {
      named.add(connection)
      silentOpen.delete(connection)
      log({ event: 'request', connection, destination, waitedMs: Date.now() - (arrivedAt.get(connection) ?? 0) })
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
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return {
    port: (server.address() as AddressInfo).port,
    notPassedOn: ({ strict = false } = {}) => {
      const now = Date.now()
      const listed = [...notPassedOn].filter(
        ([connection]) => !FIX || strict || named.has(connection) || now - (arrivedAt.get(connection) ?? now) >= GRACE_MS,
      )
      if (listed.length > 0)
        log({ event: 'listed', strict, entries: listed.map(([c, t]) => ({ connection: c, text: t, ageMs: now - (arrivedAt.get(c) ?? now) })) })
      return listed.map(([, text]) => text)
    },
    arrivals: () => arrived,
    settled: async (maxMs) => {
      const deadline = Date.now() + maxMs
      while (silentOpen.size > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10))
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve())
        for (const socket of openSockets) socket.destroy()
      }),
  }
}
