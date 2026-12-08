// A SOCKS5 client for tests, written by hand so that it can send what Chrome never would.
import { connect, type Socket } from 'node:net'

export const GREETING = Uint8Array.of(5, 1, 0)

/** `CONNECT` to a name, or any other command or address type, with the bytes laid out by hand. */
export function request(
  name: string,
  port: number,
  { command = 1, addressType = 3 }: { command?: number; addressType?: number } = {},
): Uint8Array {
  const text = Buffer.from(name, 'latin1')
  const tail =
    addressType === 3
      ? [text.length, ...text]
      : addressType === 1
        ? [127, 0, 0, 1]
        : [...new Array(15).fill(0), 1]
  return Uint8Array.of(5, command, 0, addressType, ...tail, port >> 8, port & 255)
}

/** Collects what a socket sends, so that a test can wait for an exact number of bytes. */
export class Inbox {
  readonly socket: Socket
  #bytes = Buffer.alloc(0)
  #waiters: Array<() => void> = []
  closed = false

  constructor(socket: Socket) {
    this.socket = socket
    socket.on('data', (chunk) => {
      this.#bytes = Buffer.concat([this.#bytes, chunk])
      this.#wake()
    })
    socket.on('close', () => {
      this.closed = true
      this.#wake()
    })
    socket.on('error', () => {})
  }

  #wake() {
    for (const wake of this.#waiters.splice(0)) wake()
  }

  /** The next `count` bytes, or fewer if the socket closes first. */
  async take(count: number): Promise<Buffer> {
    while (this.#bytes.length < count && !this.closed) {
      await new Promise<void>((resolve) => this.#waiters.push(resolve))
    }
    const taken = this.#bytes.subarray(0, count)
    this.#bytes = this.#bytes.subarray(count)
    return taken
  }

  async untilClosed(): Promise<void> {
    while (!this.closed) await new Promise<void>((resolve) => this.#waiters.push(resolve))
  }
}

export async function open(port: number): Promise<Inbox> {
  const socket = connect(port, '127.0.0.1')
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve)
    socket.once('error', reject)
  })
  return new Inbox(socket)
}

export interface Answer {
  inbox: Inbox
  /** The reply code, or `undefined` when the proxy closed without answering. */
  code: number | undefined
}

/** Greets, sends `message`, and reads the reply. */
export async function ask(proxyPort: number, message: Uint8Array): Promise<Answer> {
  const inbox = await open(proxyPort)
  inbox.socket.write(GREETING)
  const method = await inbox.take(2)
  if (method.length < 2) return { inbox, code: undefined }
  inbox.socket.write(message)
  const reply = await inbox.take(10)
  return { inbox, code: reply.length === 10 ? reply[1] : undefined }
}
