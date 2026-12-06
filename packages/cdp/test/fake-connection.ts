import type { CdpConnection } from '../src/connection.ts'

/** An in-memory connection: tests play the browser's side with `receive` and `fail`. */
export class FakeConnection implements CdpConnection {
  readonly written: string[] = []
  closeCalls = 0
  throwOnSend: Error | undefined
  /** When set, each command is answered from inside `send`, as a synchronous transport might. */
  replyOnSend: Record<string, unknown> | undefined
  /** Runs inside `send`, after the message is written. */
  onWrite: (() => void) | undefined
  #messageListeners: Array<(message: string) => void> = []
  #closeListeners: Array<(reason?: Error) => void> = []

  send(message: string): void {
    if (this.throwOnSend) throw this.throwOnSend
    this.written.push(message)
    this.onWrite?.()
    if (this.replyOnSend) this.receive({ id: this.sentIds.at(-1), ...this.replyOnSend })
  }

  onMessage(listener: (message: string) => void): void {
    this.#messageListeners.push(listener)
  }

  onClose(listener: (reason?: Error) => void): void {
    this.#closeListeners.push(listener)
  }

  close(): void {
    this.closeCalls += 1
  }

  /** The ids of the commands written so far, in order. */
  get sentIds(): number[] {
    return this.written.map((text) => (JSON.parse(text) as { id: number }).id)
  }

  receive(message: unknown): void {
    const text = typeof message === 'string' ? message : JSON.stringify(message)
    for (const listener of this.#messageListeners) listener(text)
  }

  /** The browser side ends the connection; an error means it failed. */
  end(reason?: Error): void {
    for (const listener of this.#closeListeners) listener(reason)
  }
}
