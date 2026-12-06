import { type CdpClient, CdpError, type CdpSession } from './client.ts'

/** A browser context that holds one capture: its own cookies and storage, gone when disposed. */
export interface CaptureContext {
  readonly browserContextId: string
  /**
   * Closes the context with its pages. Safe to call again. Resolves when Chrome has already left,
   * so that cleanup never hides the error that ended the capture; any other failure rejects.
   */
  dispose(): Promise<void>
}

export interface OpenedPage {
  readonly targetId: string
  readonly session: CdpSession
}

/** Chrome's answer is untrusted: a field that is not a non-empty string is a protocol failure. */
function requireId(answer: unknown, field: string, method: string): string {
  const value = (answer as Record<string, unknown> | null | undefined)?.[field]
  if (typeof value === 'string' && value !== '') return value
  throw new CdpError('protocol', `${method} answered without a ${field}`)
}

/**
 * Creates a context that is disposed when this connection detaches, so a capture that dies leaves
 * no context behind.
 */
export async function createContext(
  client: CdpClient,
  options: { signal?: AbortSignal | undefined } = {},
): Promise<CaptureContext> {
  const method = 'Target.createBrowserContext'
  const answer = await client.send(method, { disposeOnDetach: true }, options)
  const browserContextId = requireId(answer, 'browserContextId', method)
  let disposing: Promise<void> | undefined
  const dispose = async () => {
    try {
      await client.send('Target.disposeBrowserContext', { browserContextId })
    } catch (error) {
      // A browser that has left took the context with it.
      if (!client.closed.aborted) throw error
    }
  }
  return {
    browserContextId,
    dispose: () => {
      disposing ??= dispose()
      return disposing
    },
  }
}

/** Opens an empty page in `context` and attaches to it on a flat session. */
export async function openPage(
  client: CdpClient,
  context: CaptureContext,
  options: { signal?: AbortSignal | undefined } = {},
): Promise<OpenedPage> {
  const created = await client.send(
    'Target.createTarget',
    { url: 'about:blank', browserContextId: context.browserContextId },
    options,
  )
  const targetId = requireId(created, 'targetId', 'Target.createTarget')
  const attached = await client.send('Target.attachToTarget', { targetId, flatten: true }, options)
  const sessionId = requireId(attached, 'sessionId', 'Target.attachToTarget')
  return { targetId, session: client.session(sessionId) }
}
