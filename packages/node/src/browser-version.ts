import type { CdpConnection, PackmeinError } from '@packmein/cdp'

// Far above the ids that a `CdpClient` counts up from, so that the reply matches none of its commands.
const GET_VERSION_ID = 2_000_000_001

/** The `result` of the reply with this id, if `text` is such a reply. */
function parseAnswer(text: string, id: number): Record<string, unknown> | undefined {
  try {
    const message: unknown = JSON.parse(text)
    if (typeof message !== 'object' || message === null) return undefined
    const { id: messageId, result } = message as { id?: unknown; result?: unknown }
    if (messageId !== id) return undefined
    return typeof result === 'object' && result !== null ? (result as Record<string, unknown>) : {}
  } catch {
    return undefined
  }
}

/**
 * Asks `Browser.getVersion` and resolves with the product the browser reports. Rejects with the
 * error that `fail` builds from a reason when the browser stays silent for `timeoutMs`, leaves
 * first, or answers without a product.
 */
export function askForProduct(
  connection: CdpConnection,
  timeoutMs: number,
  fail: (why: string) => PackmeinError,
  /** The limit the caller named, for the message; differs from `timeoutMs` when part of it was spent. */
  limitMs: number = timeoutMs,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(fail(`the browser did not answer within ${limitMs} ms`)),
      timeoutMs,
    )
    let settled = false
    const settle = (finish: () => void) => {
      settled = true
      clearTimeout(timer)
      finish()
    }
    connection.onMessage((text) => {
      if (settled) return
      const answer = parseAnswer(text, GET_VERSION_ID)
      if (answer === undefined) return
      settle(() =>
        typeof answer.product === 'string'
          ? resolve(answer.product)
          : reject(fail('the browser answered Browser.getVersion without a product')),
      )
    })
    connection.onClose((reason) =>
      settle(() =>
        reject(fail(`the browser left before it answered: ${reason?.message ?? 'closed'}`)),
      ),
    )
    connection.send(JSON.stringify({ id: GET_VERSION_ID, method: 'Browser.getVersion' }))
  })
}
