/**
 * What `CdpClient` needs from a transport: whole text messages in both directions. A pipe, a
 * WebSocket or a test double implements it, and does its own framing. The client registers each
 * listener once, in its constructor. The client refuses a message over `maxMessageChars` only after
 * it has arrived whole, so a transport must bound its own frames before it builds a string.
 */
export interface CdpConnection {
  /** Writes one whole JSON message. May throw when the connection is unusable. */
  send(message: string): void
  onMessage(listener: (message: string) => void): void
  /** `reason` is set when the connection failed rather than closed on request. */
  onClose(listener: (reason?: Error) => void): void
  /** Idempotent. */
  close(): void
}
