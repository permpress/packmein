// Lets the package under test, `@packmein/cdp`, drive the harness's sealed Chrome: the browser that
// can reach only the sinkhole. The sealed Chrome speaks `DevTools`; this wraps it as the
// `CdpConnection` that `CdpClient` takes. For tests only: the product connects through
// `@packmein/node`.
import { CdpClient, type CdpConnection } from '@packmein/cdp'
import { type DevTools, type IsolatedChromeOptions, withIsolatedChrome } from '../src/chrome.ts'
import { startSinkhole } from '../src/sinkhole.ts'

/** Replies and events as the wire carries them, so that `CdpClient` reads what Chrome sent. */
function connectionOf(devTools: DevTools): CdpConnection {
  const messageListeners: Array<(message: string) => void> = []
  const closeListeners: Array<(reason?: Error) => void> = []
  const deliver = (message: object) => {
    const text = JSON.stringify(message)
    for (const listener of messageListeners) listener(text)
  }
  devTools.listen((event) => deliver(event))
  const announceClose = () => {
    for (const listener of closeListeners) listener(devTools.closed.reason as Error)
  }
  devTools.closed.addEventListener('abort', announceClose)
  return {
    send(message) {
      const { id, method, params, sessionId } = JSON.parse(message) as {
        id: number
        method: string
        params?: object
        sessionId?: string
      }
      devTools.send(method, params, sessionId).then(
        (result) => deliver({ id, result }),
        (error: Error) => deliver({ id, error: { code: -32000, message: error.message } }),
      )
    },
    onMessage: (listener) => messageListeners.push(listener),
    onClose(listener) {
      closeListeners.push(listener)
      // A browser that left before the client existed has already aborted the signal.
      if (devTools.closed.aborted) listener(devTools.closed.reason as Error)
    },
    // The sealed Chrome ends when `withIsolatedChrome` returns.
    close() {},
  }
}

/**
 * Runs `use` with a client of a new sealed Chrome that may reach `localOrigins` and nothing else.
 * The browser, its processes and its profile are gone when this settles.
 */
export async function withCdpClient<T>(
  localOrigins: readonly string[],
  use: (client: CdpClient) => Promise<T>,
  options: Partial<Pick<IsolatedChromeOptions, 'isolateSandboxedIframes' | 'tempRoot'>> = {},
): Promise<T> {
  const sinkhole = await startSinkhole(localOrigins)
  try {
    return await withIsolatedChrome(
      { proxyPort: sinkhole.port, timeLimitMs: 90_000, ...options },
      (devTools) => use(new CdpClient(connectionOf(devTools))),
    )
  } finally {
    await sinkhole.close()
  }
}
