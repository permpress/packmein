import type { CdpClient } from './client.ts'
import type { Place } from './fallbacks.ts'
import type { CaptureTab } from './navigate.ts'

interface FrameInfo {
  parentFrameId: string | undefined
  url: string
  sessionId: string
}

/** A hostile page can nest frames deeply; the climb stops at twice the plan's frame depth of 8, which a legal page never reaches. */
const MAX_CLIMB = 16

function originOf(url: string): string | undefined {
  try {
    const { origin } = new URL(url)
    return origin === 'null' ? undefined : origin
  } catch {
    return undefined
  }
}

/** The frames that the target tree knows, by id, with the main frame filled in from the page's frame tree. */
async function knownFrames(
  tab: Pick<CaptureTab, 'page' | 'tree'>,
): Promise<Map<string, FrameInfo>> {
  const frames = new Map<string, FrameInfo>()
  for (const frame of tab.tree.localFrames()) frames.set(frame.frameId, frame)
  for (const target of tab.tree.targets()) {
    // The id of a frame's own target is the id of its frame.
    if (target.kind === 'frame') frames.set(target.targetId, target)
  }
  const { frameTree } = await tab.page.session.send<{
    frameTree?: { frame?: { id?: unknown; url?: unknown } }
  }>('Page.getFrameTree')
  const main = frameTree?.frame
  if (typeof main?.id === 'string' && typeof main.url === 'string') {
    frames.set(main.id, {
      parentFrameId: undefined,
      url: main.url,
      sessionId: tab.page.session.sessionId,
    })
  }
  return frames
}

/**
 * The frames above `frameId` that share its origin, nearest first, each with the session that
 * holds it. A load that a frame's own policy refuses may be allowed from the page that holds it.
 */
export async function ancestorsInOrigin(
  tab: Pick<CaptureTab, 'page' | 'tree'>,
  client: CdpClient,
  frameId: string,
): Promise<Place[]> {
  const frames = await knownFrames(tab)
  const own = frames.get(frameId)
  const origin = own === undefined ? undefined : originOf(own.url)
  if (own === undefined || origin === undefined) return []
  const found: Place[] = []
  let parentId = own.parentFrameId
  for (let step = 0; step < MAX_CLIMB && parentId !== undefined; step += 1) {
    const parent = frames.get(parentId)
    if (parent === undefined) break
    if (originOf(parent.url) === origin) {
      found.push({ session: client.session(parent.sessionId), frameId: parentId })
    }
    parentId = parent.parentFrameId
  }
  return found
}
