import { parseTree, verifyWith } from '@packmein/browser'
import { PackmeinError, type TreeDocument, type Verifier } from '@packmein/core'
import { type CdpClient, CdpError } from './client.ts'
import { type CaptureContext, createContext, openPage } from './context.ts'
import { readWalk } from './walk-read.ts'

/**
 * The longest message, in UTF-8 bytes, that is sent to Chrome in one message. Research E8 found
 * that one message of 100 MiB hung the driver; this is a third of that.
 */
export const MAX_SKELETON_BYTES = 32 * 1024 * 1024
const WORLD_NAME = 'packmein-verify'
const HOLDER = 'packmein_verified_tree'

/** The length of `text` in UTF-8; a lone surrogate counts as the three bytes of U+FFFD. */
function utf8Length(text: string): number {
  let bytes = 0
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at)
    const isPair = code >= 0xd800 && code <= 0xdbff && (text.charCodeAt(at + 1) & 0xfc00) === 0xdc00
    if (isPair) {
      bytes += 4
      at += 1
    } else if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else bytes += 3
  }
  return bytes
}

export interface ChromeVerifierOptions {
  signal?: AbortSignal | undefined
  /** `MAX_SKELETON_BYTES` if left out. */
  maxSkeletonBytes?: number | undefined
}

export interface ChromeVerifier {
  verify: Verifier
  /** Closes the verifier's context and its page. Safe to call again, and when nothing was verified. */
  close(): Promise<void>
}

interface VerifierPage {
  context: CaptureContext
  contextId: number
  sessionId: string
}

/**
 * Judges a skeleton with the capture's own Chrome, in an empty page of a context of its own with
 * page scripts off, so that the page that was captured never reads the file that is judged against
 * it. The page opens at the first verdict. `parseTree` runs there on text that is sent in one
 * message, so a skeleton whose message is over `maxSkeletonBytes` bytes is refused with `INVALID_INPUT`.
 */
export function chromeVerifier(
  client: CdpClient,
  options: ChromeVerifierOptions = {},
): ChromeVerifier {
  const { signal, maxSkeletonBytes = MAX_SKELETON_BYTES } = options
  let opening: Promise<VerifierPage> | undefined

  const openVerifierPage = async (): Promise<VerifierPage> => {
    const context = await createContext(client, { signal })
    try {
      const { session } = await openPage(client, context, { signal })
      await session.send('Emulation.setScriptExecutionDisabled', { value: true }, { signal })
      const { frameTree } = await session.send<{ frameTree: { frame: { id: string } } }>(
        'Page.getFrameTree',
        undefined,
        { signal },
      )
      const made = await session.send<{ executionContextId?: unknown }>(
        'Page.createIsolatedWorld',
        { frameId: frameTree.frame.id, worldName: WORLD_NAME },
        { signal },
      )
      if (typeof made?.executionContextId !== 'number') {
        throw new CdpError('protocol', 'Page.createIsolatedWorld answered without a context')
      }
      return { context, contextId: made.executionContextId, sessionId: session.sessionId }
    } catch (error) {
      await context.dispose().catch(() => {})
      throw error
    }
  }

  const parse = async (text: string, depthLimit: number): Promise<TreeDocument> => {
    const refuse = (size: number) =>
      new PackmeinError(
        'INVALID_INPUT',
        `the page's skeleton makes a message of ${size} bytes, over the ${maxSkeletonBytes} that the Chrome verifier sends in one message (larger output needs a later step)`,
      )
    // The cheap test first: a text whose characters alone are over the limit is never turned into a message.
    if (text.length > maxSkeletonBytes) throw refuse(text.length)
    const expression = `JSON.stringify((${parseTree})(${JSON.stringify(text)}, ${depthLimit}))`
    // The text is escaped once into the call and again into the command, which can quadruple a quote or a backslash, and then goes out as UTF-8.
    const messageBytes = utf8Length(JSON.stringify({ expression }))
    if (messageBytes > maxSkeletonBytes) throw refuse(messageBytes)
    opening ??= openVerifierPage()
    const { contextId, sessionId } = await opening
    // `matchTrees` throws on a tree of the wrong shape, so a page cannot turn this cast into a pass.
    return (await readWalk(client.session(sessionId), contextId, expression, {
      holder: HOLDER,
      signal,
    })) as TreeDocument
  }

  return {
    verify: verifyWith(parse),
    async close() {
      const page = await opening?.catch(() => undefined)
      await page?.context.dispose()
    },
  }
}
