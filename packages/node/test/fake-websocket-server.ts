import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const TEXT = 0x1
const BINARY = 0x2
const CLOSE = 0x8

/** One frame, without a mask, as a server sends it. */
function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length
  let header: Buffer
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, length])
  } else if (length < 65_536) {
    header = Buffer.from([0x80 | opcode, 126, length >> 8, length & 0xff])
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x80 | opcode
    header[1] = 127
    header.writeBigUInt64BE(BigInt(length), 2)
  }
  return Buffer.concat([header, payload])
}

interface ClientFrame {
  opcode: number
  payload: Buffer
}

/** The first whole frame at the start of `buffered` (a client's, so masked), and what is left. */
function decodeFrame(buffered: Buffer): { frame: ClientFrame; rest: Buffer } | undefined {
  if (buffered.length < 2) return undefined
  const opcode = (buffered[0] ?? 0) & 0x0f
  let length = (buffered[1] ?? 0) & 0x7f
  let offset = 2
  if (length === 126) {
    if (buffered.length < 4) return undefined
    length = buffered.readUInt16BE(2)
    offset = 4
  } else if (length === 127) {
    if (buffered.length < 10) return undefined
    length = Number(buffered.readBigUInt64BE(2))
    offset = 10
  }
  const maskEnd = offset + 4
  if (buffered.length < maskEnd + length) return undefined
  const mask = buffered.subarray(offset, maskEnd)
  const payload = Buffer.from(buffered.subarray(maskEnd, maskEnd + length))
  for (let at = 0; at < length; at += 1) payload[at] = (payload[at] ?? 0) ^ (mask[at % 4] ?? 0)
  return { frame: { opcode, payload }, rest: buffered.subarray(maskEnd + length) }
}

/** The server's end of one WebSocket connection. */
class FakeClient {
  /** What the client asked to close with, once it has. */
  closeRequest: { code: number; reason: string } | undefined

  private readonly socket: Duplex

  constructor(socket: Duplex) {
    this.socket = socket
  }

  sendText(text: string): void {
    this.socket.write(encodeFrame(TEXT, Buffer.from(text)))
  }

  sendBinary(bytes: Buffer): void {
    this.socket.write(encodeFrame(BINARY, bytes))
  }

  /** Ends the connection without a close frame, as a crash does. */
  drop(): void {
    this.socket.destroy()
  }

  /** The close frame that a polite server sends. */
  sendClose(code: number): void {
    const payload = Buffer.alloc(2)
    payload.writeUInt16BE(code)
    this.socket.write(encodeFrame(CLOSE, payload), () => this.socket.end())
  }

  /** Echoes the close frame the client sent, so that its close handshake ends. */
  acknowledgeClose(payload: Buffer): void {
    this.closeRequest = {
      code: payload.length >= 2 ? payload.readUInt16BE(0) : 1005,
      reason: payload.subarray(2).toString('utf8'),
    }
    this.socket.write(encodeFrame(CLOSE, payload), () => this.socket.end())
  }
}

export interface FakeServerOptions {
  /** Called with each text message that a client sends. */
  onMessage?: (text: string, client: FakeClient) => void
  /** Called when a client connects. */
  onConnect?: (client: FakeClient) => void
}

export interface FakeServer {
  /** For example `ws://127.0.0.1:41234/devtools/browser/fake`. */
  url: string
  port: number
  clients: FakeClient[]
  stop(): Promise<void>
}

/** A WebSocket server on loopback, written on `node:http`, since the repository has no `ws`. */
export async function startFakeServer(options: FakeServerOptions = {}): Promise<FakeServer> {
  const sockets = new Set<Duplex>()
  const clients: FakeClient[] = []
  const server: Server = createServer((_request, response) => {
    response.writeHead(404).end()
  })
  server.on('upgrade', (request, socket) => {
    const key = request.headers['sec-websocket-key'] ?? ''
    const accept = createHash('sha1')
      .update(key + GUID)
      .digest('base64')
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    )
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    const client = new FakeClient(socket)
    clients.push(client)
    let buffered: Buffer = Buffer.alloc(0)
    socket.on('data', (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk])
      for (let next = decodeFrame(buffered); next; next = decodeFrame(buffered)) {
        buffered = next.rest
        if (next.frame.opcode === TEXT)
          options.onMessage?.(next.frame.payload.toString('utf8'), client)
        if (next.frame.opcode === CLOSE) client.acknowledgeClose(next.frame.payload)
      }
    })
    options.onConnect?.(client)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `ws://127.0.0.1:${port}/devtools/browser/fake`,
    port,
    clients,
    stop: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy()
        server.close(() => resolve())
      }),
  }
}

/** A server that answers `Browser.getVersion` as Chrome does, and records the methods it is sent. */
export async function startFakeChromeServer(
  product = 'Chrome/158.0.1.2',
  extra: FakeServerOptions = {},
): Promise<FakeServer & { methods: string[] }> {
  const methods: string[] = []
  const server = await startFakeServer({
    ...extra,
    onMessage: (text, client) => {
      const { id, method } = JSON.parse(text) as { id: number; method: string }
      methods.push(method)
      if (method === 'Browser.getVersion')
        client.sendText(JSON.stringify({ id, result: { product } }))
      extra.onMessage?.(text, client)
    },
  })
  return Object.assign(server, { methods })
}
