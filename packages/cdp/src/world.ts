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
  /** The property that holds the `iframe` elements of a walk, which the walk places. */
  owners: string
}

/** The text in a script error that says the hook was not there; the driver turns it into `hook-missing`. */
export const HOOK_MISSING_MARK = 'packmein-hook-missing'

const NAME_BYTES = 16

function randomName(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(NAME_BYTES))
  return `pm_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

export function newCaptureNames(): CaptureNames {
  return { world: randomName(), hook: randomName(), holder: randomName(), owners: randomName() }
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
 * `{ failure: { code, message } }`, because a thrown error would lose its code on the way. With
 * `owners`, the walk also places the `iframe` elements that the world holds under that name.
 */
export const walkSource = (hook: string, optionsJson: string, owners?: string): string =>
  `(() => {
    if (!${hookIsFrozenSource(hook)}) throw new Error(${JSON.stringify(HOOK_MISSING_MARK)});
    try {
      return JSON.stringify(((PACKMEIN_HOOK) => (${INJECTED_SCRIPT}))(${JSON.stringify(hook)}).walk(${JSON.stringify(optionsJson)}, ${owners === undefined ? 'undefined' : `globalThis[${JSON.stringify(owners)}]`}));
    } catch (error) {
      return JSON.stringify({ failure: { code: error && error.code, message: String(error && error.message) } });
    }
  })()`

/** An isolated world of one frame, and what the frame tree showed of it when the world was made. */
export interface IsolatedWorld {
  contextId: number
  frameId: string
  /** Frames below this one that run in the same process, with how far below (1 for a child). */
  localDescendants: Array<{ frameId: string; below: number }>
}

/**
 * Asks Chrome for the named isolated world of a frame of the session's process: the main frame
 * unless `frameId` names another. Chrome makes the world when none of that name exists and
 * otherwise answers with the one that exists. For a document that the early script ran in, that is
 * the world that holds the hook.
 * With a `loaderId`, the document on show must be the one with that loader, and the number
 * belongs to it. Either way, a document that is replaced while the world is made is refused.
 */
export async function createOrFindIsolatedWorld(
  session: CdpSession,
  worldName: string,
  loaderId: string | undefined,
  signal?: AbortSignal,
  frameId?: string,
): Promise<IsolatedWorld> {
  const found = await frameOnShow(session, frameId, loaderId, signal)
  const made = await session.send<{ executionContextId?: unknown }>(
    'Page.createIsolatedWorld',
    { frameId: found.id, worldName },
    { signal },
  )
  if (typeof made?.executionContextId !== 'number') {
    throw new CdpError('protocol', 'Page.createIsolatedWorld answered without a context')
  }
  // A context made while the loader matched belongs to that document; if the document changed
  // meanwhile, this catches it, and if it changes later the reads fail as context-gone.
  const after = await frameOnShow(session, frameId, loaderId, signal)
  if (after.loaderId !== found.loaderId) {
    throw new PackmeinError('NAVIGATION', 'the frame navigated while its world was made')
  }
  return {
    contextId: made.executionContextId,
    frameId: found.id,
    localDescendants: found.localDescendants,
  }
}

interface FrameTreeNode {
  frame?: { id?: unknown; loaderId?: unknown }
  childFrames?: unknown
}

/** A hostile page can nest frames without end, so the walk below a frame stops at this many. */
const MAX_FRAME_TREE_NODES = 10_000

function localDescendantsOf(node: FrameTreeNode) {
  const found: IsolatedWorld['localDescendants'] = []
  const pending: Array<{ node: FrameTreeNode; below: number }> = [{ node, below: 0 }]
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const children = Array.isArray(next.node.childFrames) ? next.node.childFrames : []
    for (const child of children as FrameTreeNode[]) {
      const id = child?.frame?.id
      if (typeof id !== 'string' || found.length >= MAX_FRAME_TREE_NODES) continue
      found.push({ frameId: id, below: next.below + 1 })
      pending.push({ node: child, below: next.below + 1 })
    }
  }
  return found
}

function findFrameNode(root: FrameTreeNode, frameId: string): FrameTreeNode | undefined {
  const pending: FrameTreeNode[] = [root]
  let visited = 0
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (next.frame?.id === frameId) return next
    visited += 1
    if (visited >= MAX_FRAME_TREE_NODES) return undefined
    if (Array.isArray(next.childFrames)) pending.push(...(next.childFrames as FrameTreeNode[]))
  }
  return undefined
}

/** The frame (the main frame without `frameId`) that the session shows, or `NAVIGATION` when its document is not the one with `loaderId`. */
async function frameOnShow(
  session: CdpSession,
  frameId: string | undefined,
  loaderId: string | undefined,
  signal: AbortSignal | undefined,
): Promise<{
  id: string
  loaderId: string
  localDescendants: IsolatedWorld['localDescendants']
}> {
  const { frameTree } = await session.send<{ frameTree?: FrameTreeNode }>(
    'Page.getFrameTree',
    undefined,
    { signal },
  )
  const node = frameId === undefined ? frameTree : findFrameNode(frameTree ?? {}, frameId)
  if (node === undefined && frameId !== undefined) {
    throw new PackmeinError('NAVIGATION', 'the frame was gone before it was copied')
  }
  const { id, loaderId: onShow } = node?.frame ?? {}
  if (typeof id !== 'string' || typeof onShow !== 'string') {
    throw new CdpError('protocol', 'Page.getFrameTree answered without the frame')
  }
  if (loaderId !== undefined && onShow !== loaderId) {
    throw new PackmeinError('NAVIGATION', 'the page navigated away before it was copied')
  }
  return { id, loaderId: onShow, localDescendants: localDescendantsOf(node as FrameTreeNode) }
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
