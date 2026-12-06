import { INJECTED_SCRIPT, INSTALL_SCRIPT } from '@packmein/browser'
import { PackmeinError } from '@packmein/core'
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

/** The text in a script error that says the hook was not there; the driver turns it into `hook-missing`. */
export const HOOK_MISSING_MARK = 'packmein-hook-missing'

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

/** The test that the walk's own expression makes: a frozen object that nothing can reassign, delete or list. */
const hookIsFrozenSource = (hook: string): string =>
  `(() => {
    const property = Object.getOwnPropertyDescriptor(window, ${JSON.stringify(hook)});
    return property !== undefined && !property.writable && !property.configurable && !property.enumerable
      && typeof property.value === 'object' && property.value !== null && Object.isFrozen(property.value);
  })()`

/**
 * An expression whose text is the walk as JSON. It checks the hook in the very world it runs in,
 * so that a context number that a navigation gave to another world cannot run the walk there: the
 * bundle would fall back to the page's own getters. A refusal of the walk itself comes back as
 * `{ failure: { code, message } }`, because a thrown error would lose its code on the way.
 */
export const walkSource = (hook: string, optionsJson: string): string =>
  `(() => {
    if (!${hookIsFrozenSource(hook)}) throw new Error(${JSON.stringify(HOOK_MISSING_MARK)});
    try {
      return JSON.stringify(((PACKMEIN_HOOK) => (${INJECTED_SCRIPT}))(${JSON.stringify(hook)}).walk(${JSON.stringify(optionsJson)}));
    } catch (error) {
      return JSON.stringify({ failure: { code: error && error.code, message: String(error && error.message) } });
    }
  })()`

/**
 * Asks Chrome for the named isolated world of the page's main frame, which Chrome makes when none
 * of that name exists and otherwise answers with the one that exists. For a document that the
 * early script ran in, that is the world that holds the hook.
 * With a `loaderId`, the document on show must be the one with that loader, and the number
 * belongs to it; without one, nothing is checked.
 */
export async function createOrFindIsolatedWorld(
  session: CdpSession,
  worldName: string,
  loaderId: string | undefined,
  signal?: AbortSignal,
): Promise<number> {
  const frameId = await mainFrameOnShow(session, loaderId, signal)
  const made = await session.send<{ executionContextId?: unknown }>(
    'Page.createIsolatedWorld',
    { frameId, worldName },
    { signal },
  )
  if (typeof made?.executionContextId !== 'number') {
    throw new CdpError('protocol', 'Page.createIsolatedWorld answered without a context')
  }
  // A context made while the loader matched belongs to that document; if the document changed
  // meanwhile, this catches it, and if it changes later the reads fail as context-gone.
  await mainFrameOnShow(session, loaderId, signal)
  return made.executionContextId
}

/** The main frame's id, or `NAVIGATION` when the document on show is not the one with `loaderId`. */
async function mainFrameOnShow(
  session: CdpSession,
  loaderId: string | undefined,
  signal: AbortSignal | undefined,
): Promise<string> {
  const { frameTree } = await session.send<{
    frameTree?: { frame?: { id?: unknown; loaderId?: unknown } }
  }>('Page.getFrameTree', undefined, { signal })
  const { id, loaderId: onShow } = frameTree?.frame ?? {}
  if (typeof id !== 'string' || typeof onShow !== 'string') {
    throw new CdpError('protocol', 'Page.getFrameTree answered without a main frame')
  }
  if (loaderId !== undefined && onShow !== loaderId) {
    throw new PackmeinError('NAVIGATION', 'the page navigated away before it was copied')
  }
  return id
}

/** Runs the install script in a world that the early script did not reach: a document that was loaded before it was registered. */
export async function installInto(
  session: CdpSession,
  contextId: number,
  hook: string,
  signal?: AbortSignal,
): Promise<void> {
  await evaluateInContext(session, contextId, installSource(hook), { signal })
}
