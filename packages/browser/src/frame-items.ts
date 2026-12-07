import {
  type AbortSignalLike,
  type CaptureFrame,
  type CaptureItem,
  type FrameId,
  PackmeinError,
} from '@packmein/core'
import type { SavedGetters } from './getters.ts'
import type { WalkResult } from './walk.ts'

const ABORTED_MESSAGE = 'the capture was aborted'

interface HostFrame {
  items: CaptureItem[]
  /** The first frame id after the ones that these items define. */
  firstFreeFrame: FrameId
}

/**
 * The items that the hook gives for one frame, held until it has finished: a hook that throws
 * leaves nothing of the frame behind, so a half-captured page is never written as a whole one. A
 * throw is the host's way to say that it cannot capture the frame, so the frame stays unreadable
 * and the serializer says so; only an abort is passed on.
 */
async function hostFrame(
  saved: SavedGetters,
  captureFrame: CaptureFrame,
  request: { frame: FrameId; url: string; firstFreeFrame: FrameId },
  signal: AbortSignalLike | undefined,
): Promise<HostFrame | undefined> {
  const items: CaptureItem[] = []
  let firstFreeFrame = request.firstFreeFrame
  try {
    for await (const item of captureFrame(request, signal)) {
      saved.append(items, item)
      // Only a frame id above the ones already handed out moves the counter on; the packer judges the rest.
      if (
        item.kind === 'frame' &&
        Number.isSafeInteger(item.frame) &&
        item.frame >= firstFreeFrame
      ) {
        firstFreeFrame = item.frame + 1
      }
    }
  } catch (cause) {
    if (signal?.aborted === true) throw new PackmeinError('ABORTED', ABORTED_MESSAGE, { cause })
    return undefined
  }
  return { items, firstFreeFrame }
}

/**
 * The records of the walk, then the frames that the page could not read, each from the host's
 * `captureFrame` hook, one after the other. A frame that the hook defines nested frames of its own
 * uses ids from `firstFreeFrame` on, and the next request starts after them, so no two collide.
 * The walk is already finished, so the hook may await.
 */
export async function* itemsWithHostFrames(
  saved: SavedGetters,
  walked: WalkResult,
  captureFrame: CaptureFrame,
  signal: AbortSignalLike | undefined,
): AsyncGenerator<CaptureItem> {
  yield* walked.records
  let firstFreeFrame = walked.firstFreeFrame
  for (let at = 0; at < walked.frameRequests.length; at++) {
    if (signal?.aborted === true) throw new PackmeinError('ABORTED', ABORTED_MESSAGE)
    const { frame, url } = walked.frameRequests[at] as WalkResult['frameRequests'][number]
    const captured = await hostFrame(saved, captureFrame, { frame, url, firstFreeFrame }, signal)
    if (captured === undefined) continue
    firstFreeFrame = captured.firstFreeFrame
    yield* captured.items
  }
}
