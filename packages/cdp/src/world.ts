import { INJECTED_SCRIPT, INSTALL_SCRIPT } from '@packmein/browser'
import { CdpError, type CdpSession } from './client.ts'
import { evaluateInContext } from './walk-read.ts'

/** The three names that a capture keeps from the page, each new for every capture. */
export interface CaptureNames {
  /** The isolated world that the walk runs in. */
  world: string
  /** The property of that world's global that holds the frozen hook. */
  hook: string
  /** The property that holds the walk's text between reads. */
  holder: string
}

const NAME_BYTES = 16

function randomName(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(NAME_BYTES))
  return `pm_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

export function newCaptureNames(): CaptureNames {
  return { world: randomName(), hook: randomName(), holder: randomName() }
}

/** `INSTALL_SCRIPT` with the mode and the hook name as the parameters of an arrow, so that no global holds them. */
export const installSource = (hook: string): string =>
  `((PACKMEIN_MODE, PACKMEIN_HOOK) => {\n${INSTALL_SCRIPT}\n})("isolated-world", ${JSON.stringify(hook)})`

/** An expression whose text is the walk, as JSON, read through the hook that the install script made. */
export const walkSource = (hook: string, optionsJson: string): string =>
  `JSON.stringify(((PACKMEIN_HOOK) => (${INJECTED_SCRIPT}))(${JSON.stringify(hook)}).walk(${JSON.stringify(optionsJson)}))`

/** The context that the named world has in the page's main frame, kept up to date as documents come and go. */
export interface WorldWatch {
  readonly mainFrameId: string
  /** The context of the current document's world, or undefined while the document has none. */
  current(): number | undefined
  stop(): void
}

interface ContextEvent {
  context?: { id?: unknown; name?: unknown; auxData?: { frameId?: unknown } }
  executionContextId?: unknown
}

/**
 * Follows the world's context in the main frame. A new document gets a new context, so a number
 * read before a navigation names nothing afterwards. Call it before the early script is
 * registered: `Runtime.enable` also reports the contexts that already exist.
 */
export async function watchWorld(
  session: CdpSession,
  worldName: string,
  signal?: AbortSignal,
): Promise<WorldWatch> {
  const { frameTree } = await session.send<{ frameTree?: { frame?: { id?: unknown } } }>(
    'Page.getFrameTree',
    undefined,
    { signal },
  )
  const mainFrameId = frameTree?.frame?.id
  if (typeof mainFrameId !== 'string') {
    throw new CdpError('protocol', 'Page.getFrameTree answered without a main frame')
  }
  let contextId: number | undefined
  const stop = session.on(({ method, params }) => {
    const event = (params ?? {}) as ContextEvent
    if (method === 'Runtime.executionContextCreated') {
      const { context } = event
      const isOurs = context?.name === worldName && context.auxData?.frameId === mainFrameId
      if (isOurs && typeof context.id === 'number') contextId = context.id
    } else if (method === 'Runtime.executionContextDestroyed') {
      if (event.executionContextId === contextId) contextId = undefined
    } else if (method === 'Runtime.executionContextsCleared') {
      contextId = undefined
    }
  })
  try {
    await session.send('Runtime.enable', undefined, { signal })
  } catch (error) {
    stop()
    throw error
  }
  return { mainFrameId, current: () => contextId, stop }
}

/** True when the property holds a frozen object that nothing can reassign, delete or list. */
const hookIsFrozenExpression = (hook: string): string =>
  `(() => {
    const property = Object.getOwnPropertyDescriptor(window, ${JSON.stringify(hook)});
    return property !== undefined && !property.writable && !property.configurable && !property.enumerable
      && typeof property.value === 'object' && property.value !== null && Object.isFrozen(property.value);
  })()`

/** Throws `CdpError('hook-missing')` unless the install script left its frozen hook in the context. */
export async function requireHook(
  session: CdpSession,
  contextId: number,
  hook: string,
  signal?: AbortSignal,
): Promise<void> {
  const isFrozen = await evaluateInContext<unknown>(
    session,
    contextId,
    hookIsFrozenExpression(hook),
    {
      signal,
    },
  )
  if (isFrozen !== true) {
    throw new CdpError(
      'hook-missing',
      'the install script left no frozen hook in the isolated world, so nothing was copied',
    )
  }
}
