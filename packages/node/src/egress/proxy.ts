import {
  type AddressInfo,
  createServer,
  type Server,
  type Socket,
  connect as tcpConnect,
} from 'node:net'
import { pipeline } from 'node:stream'
import {
  type AddressClass,
  type AddressPolicy,
  classifyAddress,
  policyAllows,
} from './addresses.ts'
import { type Lookup, type RefusalReason, resolveChecked, systemLookup } from './resolve.ts'
import {
  MAX_HANDSHAKE_BYTES,
  METHOD_SELECTED,
  REPLY,
  readGreeting,
  readRequest,
  replyTo,
} from './socks.ts'

/** Why the proxy did not serve a request. The first four are the policy saying no. */
type ProxyRefusalReason =
  | RefusalReason
  | 'command'
  | 'address-type'
  | 'port-zero'
  | 'unreadable'
  | 'early-data'
  | 'busy'
  | 'timeout'
  | 'connect-failed'

/** One request that the proxy did not serve. */
export interface Refusal {
  /** The destination name as Chrome sent it, cut to a safe length and alphabet; empty when unread. */
  name: string
  port: number
  reason: ProxyRefusalReason
  /** Set when the policy refused an address or a name that stands for one. */
  addressClass?: AddressClass | 'numeric'
  /** Milliseconds since the epoch, from the proxy's clock. */
  at: number
}

const POLICY_REASONS: ReadonlySet<ProxyRefusalReason> = new Set([
  'blocked-address',
  'localhost',
  'numeric-name',
])

/** True when the policy, not a dead host or a bad client, refused the request. */
export function isPolicyRefusal(refusal: Refusal): boolean {
  return POLICY_REASONS.has(refusal.reason)
}

/** An open, connected stream to the destination. */
type Upstream = Socket

/**
 * Opens a connection to `address` and `port`, and rejects after `timeoutMs`. It is given an address
 * the policy has checked, never a name.
 */
export type Connector = (address: string, port: number, timeoutMs: number) => Promise<Upstream>

interface ProxyLimits {
  /** From the first byte to a complete request. */
  handshakeMs: number
  /** From a complete request to the end of its name lookup. Queue time counts. */
  lookupMs: number
  /** For one address. */
  connectMs: number
  /** Without a byte in either direction, once connected. */
  idleMs: number
  /** Clients at once; one more is closed without an answer. */
  maxClients: number
  /** Name lookups under way at once. Each holds a thread of the process's shared pool. */
  maxLookups: number
  /** Requests waiting for a lookup; one more is refused as `busy`. */
  maxQueuedLookups: number
  /** How many of a name's addresses are tried, in order. */
  maxAddressesTried: number
  /** The refusal log keeps this many of the latest. */
  maxRefusalsKept: number
}

const DEFAULT_PROXY_LIMITS: ProxyLimits = {
  handshakeMs: 10_000,
  lookupMs: 10_000,
  connectMs: 10_000,
  idleMs: 300_000,
  maxClients: 1024,
  // The pool has 4 threads, shared with the host's file reads and with every other proxy of the
  // process, so the limit counts all of them.
  maxLookups: 3,
  maxQueuedLookups: 256,
  maxAddressesTried: 3,
  maxRefusalsKept: 1000,
}

export interface EgressProxyOptions {
  policy: AddressPolicy
  /** The resolver. Tests pass their own; the default is the operating system's. */
  lookup?: Lookup | undefined
  /** Opens connections. The default connects over TCP to the address text and nothing else. */
  connector?: Connector | undefined
  limits?: Partial<ProxyLimits> | undefined
  now?: (() => number) | undefined
}

export interface EgressProxy {
  /** The loopback port Chrome is pointed at. */
  port: number
  /** The latest requests not served, oldest first. A copy. */
  refused(): Refusal[]
  /** Closes the listener and every connection through it. Safe to call again. */
  close(): Promise<void>
}

const LOG_NAME_PATTERN = /[^A-Za-z0-9_.:-]/g
const MAX_LOGGED_NAME = 253
const LISTEN_BACKLOG = 1024
const REFUSAL_LINGER_MS = 2000
// RFC 1928: "no acceptable methods".
const NO_ACCEPTABLE_METHOD = Uint8Array.of(5, 0xff)
const REFUSED_CLASS_FOR_NAME: Partial<Record<ProxyRefusalReason, Refusal['addressClass']>> = {
  localhost: 'local',
  'numeric-name': 'numeric',
}

class PeerRefused extends Error {
  readonly addressClass: AddressClass

  constructor(addressClass: AddressClass) {
    super('the connected peer is not an allowed address')
    this.addressClass = addressClass
  }
}

/**
 * Connects by address text. A `lookup` that always fails means no name can slip through to the
 * system resolver. The peer's address is judged once more as a second guard; it adds nothing when
 * the first check and the connection use the same text, and a peer that reset at once, so that
 * Chrome's socket has no address, is an ordinary connect failure.
 */
export function tcpConnector(policy: AddressPolicy): Connector {
  return (address, port, timeoutMs) =>
    new Promise((resolve, reject) => {
      const socket = tcpConnect({
        host: address,
        port,
        autoSelectFamily: false,
        noDelay: true,
        lookup: (_name, _options, callback) => callback(new Error('no lookup here'), '', 4),
      })
      const timer = setTimeout(() => socket.destroy(new Error('connect timed out')), timeoutMs)
      timer.unref()
      socket.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
      socket.once('connect', () => {
        clearTimeout(timer)
        const peer = socket.remoteAddress
        const peerClass = classifyAddress(peer)
        if (peer !== undefined && !policyAllows(policy, peerClass)) {
          socket.destroy()
          reject(new PeerRefused(peerClass))
          return
        }
        if (peer === undefined) {
          socket.destroy()
          reject(new Error('the peer closed at once'))
          return
        }
        resolve(socket)
      })
    })
}

type Limited<T> = { ok: true; value: T } | { ok: false; reason: 'busy' | 'timeout' }

/** A place in a line for a slot. `give` hands the place back, whether or not it was granted yet. */
type Place = { granted: Promise<void>; give(): void }

/** A counted limit with a bounded line of waiters. A waiter that gives up leaves the line at once. */
class Slots {
  private running = 0
  private readonly waiting: Array<() => void> = []

  /** Returns `undefined` when the line is full. */
  take(max: number, maxQueued: number): Place | undefined {
    let isGiven = false
    const give = () => {
      if (isGiven) return
      isGiven = true
      const waiter = this.waiting.indexOf(grant)
      if (waiter >= 0) this.waiting.splice(waiter, 1)
      else this.release()
    }
    let grant: () => void = () => {}
    if (this.running < max) {
      this.running += 1
      return { granted: Promise.resolve(), give }
    }
    if (this.waiting.length >= maxQueued) return undefined
    const granted = new Promise<void>((resolve) => {
      grant = resolve
    })
    this.waiting.push(grant)
    return { granted, give }
  }

  private release(): void {
    const next = this.waiting.shift()
    if (next) next()
    else this.running -= 1
  }
}

// Shared by every proxy of the process: they all draw on the one thread pool that `dns.lookup`
// uses, which the host's own file reads, compression and hashing use too.
const processSlots = new Slots()

/**
 * Bounds name lookups: each proxy may hold all but one of the process's slots, so one page's
 * hung names cannot starve another capture's proxy. A lookup that outlives its caller's wait
 * keeps its slots until it settles, because it still holds a thread. A caller that gives up
 * while waiting leaves the line at once.
 */
function lookupGate(limits: ProxyLimits) {
  const ownSlots = new Slots()
  const ownMax = Math.max(1, limits.maxLookups - 1)
  return async function run<T>(work: () => Promise<T>): Promise<Limited<T>> {
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(resolve, limits.lookupMs, 'timeout')
      // A hung lookup must not keep the host's process alive.
      timer.unref()
    })
    const held: Place[] = []
    let isWorking = false
    try {
      for (const slots of [
        { pool: ownSlots, max: ownMax },
        { pool: processSlots, max: limits.maxLookups },
      ]) {
        const place = slots.pool.take(slots.max, limits.maxQueuedLookups)
        if (!place) return { ok: false, reason: 'busy' }
        held.push(place)
        if ((await Promise.race([place.granted, timeout])) === 'timeout') {
          return { ok: false, reason: 'timeout' }
        }
      }
      const running = work()
      isWorking = true
      // The places go back when the lookup settles, not when the caller stops waiting.
      void running.then(
        () => held.forEach((place) => place.give()),
        () => held.forEach((place) => place.give()),
      )
      const value = await Promise.race([running, timeout])
      return value === 'timeout' ? { ok: false, reason: 'timeout' } : { ok: true, value }
    } finally {
      clearTimeout(timer)
      if (!isWorking) for (const place of held) place.give()
    }
  }
}

/** The text of a destination name as the refusal log stores it. */
export function loggedName(name: string): string {
  return name.replace(LOG_NAME_PATTERN, '?').slice(0, MAX_LOGGED_NAME)
}

function replyFor(reason: ProxyRefusalReason) {
  switch (reason) {
    case 'command':
      return REPLY.commandNotSupported
    case 'address-type':
      return REPLY.addressTypeNotSupported
    case 'unresolvable':
    case 'timeout':
    case 'connect-failed':
      return REPLY.hostUnreachable
    case 'busy':
      return REPLY.generalFailure
    default:
      return REPLY.notAllowed
  }
}

/** What every connection needs: the policy's parts and the proxy's bookkeeping. */
interface Context {
  limits: ProxyLimits
  options: EgressProxyOptions
  lookup: Lookup
  connector: Connector
  gate: ReturnType<typeof lookupGate>
  note(refusal: Omit<Refusal, 'at'>): void
  track(socket: Socket): Socket
  isClosed(): boolean
}

/** Answers with a refusal, then waits for the client to hang up, discarding what it sends. */
function refuse(
  context: Context,
  client: Socket,
  reason: ProxyRefusalReason,
  logged: Omit<Refusal, 'at' | 'reason'>,
  reply: Uint8Array = replyTo(replyFor(reason)),
): void {
  context.note({ ...logged, reason })
  client.end(reply)
  client.on('data', () => {})
  client.resume()
  // A deadline, not an idle timer: a client that trickles bytes must not keep its slot.
  const timer = setTimeout(() => client.destroy(), REFUSAL_LINGER_MS)
  timer.unref()
  client.once('close', () => clearTimeout(timer))
}

/** The first of the checked addresses that connects; the error when a peer broke the policy. */
async function connectToChecked(
  context: Context,
  addresses: readonly string[],
  port: number,
  client: Socket,
): Promise<Upstream | PeerRefused | undefined> {
  for (const address of addresses.slice(0, context.limits.maxAddressesTried)) {
    if (client.destroyed) return undefined
    try {
      return await context.connector(address, port, context.limits.connectMs)
    } catch (error) {
      if (error instanceof PeerRefused) return error
    }
  }
  return undefined
}

function tunnel(context: Context, client: Socket, upstream: Socket): void {
  context.track(upstream)
  for (const socket of [client, upstream]) {
    socket.setTimeout(context.limits.idleMs, () => {
      client.destroy()
      upstream.destroy()
    })
  }
  client.write(replyTo(REPLY.succeeded))
  pipeline(client, upstream, () => {})
  pipeline(upstream, client, () => {})
}

async function serve(
  context: Context,
  client: Socket,
  name: string,
  port: number,
  early: { seen: boolean },
): Promise<void> {
  const logged = { name, port }
  if (port === 0) return refuse(context, client, 'port-zero', logged)
  const resolved = await context.gate(() =>
    resolveChecked(name, context.lookup, context.options.policy),
  )
  if (context.isClosed() || client.destroyed) return
  if (!resolved.ok) return refuse(context, client, resolved.reason, logged)
  const resolution = resolved.value
  if (!resolution.ok) {
    const addressClass = resolution.addressClass ?? REFUSED_CLASS_FOR_NAME[resolution.reason]
    return refuse(context, client, resolution.reason, {
      ...logged,
      ...(addressClass && { addressClass }),
    })
  }
  if (early.seen) return refuse(context, client, 'early-data', logged)
  const upstream = await connectToChecked(context, resolution.addresses, port, client)
  if (upstream instanceof PeerRefused) {
    if (client.destroyed) return
    return refuse(context, client, 'blocked-address', {
      ...logged,
      addressClass: upstream.addressClass,
    })
  }
  if (upstream === undefined) {
    if (!client.destroyed) refuse(context, client, 'connect-failed', logged)
    return
  }
  if (context.isClosed() || client.destroyed) {
    upstream.destroy()
    return
  }
  if (early.seen) {
    upstream.destroy()
    return refuse(context, client, 'early-data', logged)
  }
  client.removeAllListeners('data')
  client.pause()
  tunnel(context, client, upstream)
}

/**
 * Reads the greeting and the request from a new client, then hands the request over. The client is
 * paused from then on: nothing it sends may reach the destination before the policy has spoken.
 */
function handleClient(context: Context, client: Socket): void {
  let received = Buffer.alloc(0)
  let isGreeted = false
  // The deadline for the whole handshake, not an idle timer: one byte a second must not hold a slot.
  const deadline = setTimeout(() => client.destroy(), context.limits.handshakeMs)
  deadline.unref()
  client.once('close', () => clearTimeout(deadline))
  const giveUp = (reason: ProxyRefusalReason, reply?: Uint8Array) => {
    clearTimeout(deadline)
    client.off('data', read)
    refuse(context, client, reason, { name: '', port: 0 }, reply)
  }
  const read = (chunk: Buffer) => {
    received = Buffer.concat([received, chunk])
    if (received.length > MAX_HANDSHAKE_BYTES) return giveUp('unreadable')
    if (!isGreeted) {
      const greeting = readGreeting(received)
      if (greeting.kind === 'unreadable') return giveUp('unreadable', NO_ACCEPTABLE_METHOD)
      if (greeting.kind === 'incomplete') return
      received = received.subarray(greeting.length)
      isGreeted = true
      client.write(METHOD_SELECTED)
    }
    const request = readRequest(received)
    if (request.kind === 'incomplete') return
    if (request.kind === 'unreadable') return giveUp('unreadable')
    if (request.kind === 'unsupported') return giveUp(request.reason)
    // Bytes in the request's own segment, or in a later one, must not reach the destination before
    // the policy has spoken: a later byte makes the request `early-data`.
    if (received.length > request.length) return giveUp('early-data')
    clearTimeout(deadline)
    const early = { seen: false }
    client.off('data', read)
    client.on('data', () => {
      early.seen = true
    })
    serve(context, client, request.name, request.port, early).catch(() => client.destroy())
  }
  client.on('data', read)
}

/**
 * Starts a SOCKS5 proxy on a random loopback port. For each CONNECT to a name it looks the name
 * up once, refuses it when any answer breaks the policy, and connects to the first checked
 * address that answers, looking nothing up again. Every other request is refused, and each
 * refusal is logged. It has no credentials: any local process can use it while it runs.
 */
export async function startEgressProxy(options: EgressProxyOptions): Promise<EgressProxy> {
  const limits = { ...DEFAULT_PROXY_LIMITS, ...options.limits }
  const now = options.now ?? Date.now
  const refusals: Refusal[] = []
  const sockets = new Set<Socket>()
  let isClosed = false
  const context: Context = {
    limits,
    options,
    lookup: options.lookup ?? systemLookup,
    connector: options.connector ?? tcpConnector(options.policy),
    gate: lookupGate(limits),
    note(refusal) {
      refusals.push({ ...refusal, name: loggedName(refusal.name), at: now() })
      if (refusals.length > limits.maxRefusalsKept) refusals.shift()
    },
    track(socket) {
      sockets.add(socket)
      // A tunnel puts a handful of `close` listeners on a socket (the count, this set, the
      // deadlines and two pipelines); Node's default of ten would warn on every tunnel.
      socket.setMaxListeners(20)
      socket.once('close', () => sockets.delete(socket))
      // A reset from a killed browser must not become an unhandled error.
      socket.on('error', () => socket.destroy())
      return socket
    },
    isClosed: () => isClosed,
  }
  let clientCount = 0
  const server: Server = createServer((client) => {
    if (clientCount >= limits.maxClients) {
      client.destroy()
      return
    }
    clientCount += 1
    client.once('close', () => {
      clientCount -= 1
    })
    handleClient(context, context.track(client))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen({ port: 0, host: '127.0.0.1', backlog: LISTEN_BACKLOG }, resolve)
  })
  server.on('error', () => {})
  let closing: Promise<void> | undefined
  return {
    port: (server.address() as AddressInfo).port,
    refused: () => [...refusals],
    close() {
      closing ??= new Promise<void>((resolve) => {
        isClosed = true
        server.close(() => resolve())
        for (const socket of sockets) socket.destroy()
      })
      return closing
    },
  }
}
