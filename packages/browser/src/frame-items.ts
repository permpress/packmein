import {
  type AbortSignalLike,
  type CaptureFrame,
  type CaptureItem,
  type CaptureRecord,
  type FrameId,
  type FrameIdentity,
  type FrameRequest,
  type NodeOp,
  PackmeinError,
  RECORD_LIMITS,
} from '@packmein/core'
import type { SavedGetters } from './getters.ts'
import { resolveStylesheets, type StylesheetOptions } from './stylesheet-items.ts'
import type { WalkResult } from './walk.ts'

const ABORTED_MESSAGE = 'the capture was aborted'

interface HostFrame {
  items: CaptureItem[]
  /** The first frame id after the ones that these items define. */
  firstFreeFrame: FrameId
}

function refuse(request: FrameIdentity, why: string): never {
  throw new PackmeinError(
    'INVALID_INPUT',
    `the frame hook for frame ${request.frame} (iframe index ${request.index} of frame ${request.parent}) ${why}`,
  )
}

/** `Number.MAX_SAFE_INTEGER`, written out because the page may have replaced `Number`. */
const MAX_SAFE_INTEGER = 9007199254740991

/** Whether `value` can be a frame id: a safe non-negative integer, tested with operators for the same reason. */
const isFrameId = (value: unknown): value is FrameId =>
  typeof value === 'number' && value >= 0 && value <= MAX_SAFE_INTEGER && value % 1 === 0

/**
 * What one hook may define: the frame it was asked for, and frames nested in it that take ids from
 * `firstFreeFrame` on. It cannot add to a frame of the page's own walk or to another request's frame.
 * The counter moves past every id that its records define or name as a `childFrame`, so the next
 * request cannot reuse one.
 */
function createScope(saved: SavedGetters, request: FrameRequest) {
  const declared = saved.plain()
  let firstFreeFrame = request.firstFreeFrame
  const reserve = (id: unknown): void => {
    if (isFrameId(id) && id >= firstFreeFrame) firstFreeFrame = id + 1
  }
  return {
    firstFreeFrame: () => firstFreeFrame,
    check(item: CaptureItem): void {
      if (item.kind === 'frame') {
        const isRequested = item.frame === request.frame
        const isNested = isFrameId(item.frame) && item.frame >= request.firstFreeFrame
        if (!isRequested && !isNested) {
          refuse(request, `defined frame ${item.frame}, which it may not`)
        }
        declared[item.frame] = true
        reserve(item.frame)
      } else if (item.kind === 'nodes' || item.kind === 'stylesheet' || item.kind === 'state') {
        if (declared[item.frame] !== true) {
          refuse(request, `sent records for frame ${item.frame} before defining it`)
        }
      }
      if (item.kind === 'nodes') {
        for (let at = 0; at < item.ops.length; at++) {
          const op = item.ops[at] as NodeOp
          if (op.op !== 'element' || op.childFrame === undefined) continue
          // A frame below the free ids is the page's own, or another request's.
          if (!isFrameId(op.childFrame) || op.childFrame < request.firstFreeFrame) {
            refuse(request, `named frame ${op.childFrame} as a child, which it may not`)
          }
          reserve(op.childFrame)
        }
      }
    },
  }
}

/**
 * The items that the hook gives for one frame, held until it has finished: a hook that throws
 * leaves nothing of the frame behind, so a half-captured page is never written as a whole one. A
 * throw is the host's way to say that it cannot capture the frame, so the frame stays unreadable
 * and the serializer says so. An abort is passed on, and so is a hook that breaks its scope or
 * holds more items than a capture may.
 */
async function captureHostFrame(
  saved: SavedGetters,
  captureFrame: CaptureFrame,
  request: Readonly<FrameRequest>,
  signal: AbortSignalLike | undefined,
): Promise<HostFrame | undefined> {
  const items: CaptureItem[] = []
  const scope = createScope(saved, request)
  let itemsHeld = 0
  try {
    for await (const item of captureFrame(request, signal)) {
      itemsHeld += item.kind === 'nodes' ? item.ops.length + 1 : 1
      if (itemsHeld > RECORD_LIMITS.nodes)
        refuse(request, `holds more than ${RECORD_LIMITS.nodes} items`)
      scope.check(item)
      saved.append(items, item)
    }
  } catch (cause) {
    if (signal?.aborted === true) throw new PackmeinError('ABORTED', ABORTED_MESSAGE, { cause })
    if (cause instanceof PackmeinError && cause.code === 'INVALID_INPUT') throw cause
    return undefined
  }
  return { items, firstFreeFrame: scope.firstFreeFrame() }
}

/**
 * What the sheets of a frame from the hook add to the capture: their references become handles
 * and their requests join `walked`, which `itemsWithResources` reads after the frames, and their
 * losses join its losses, which the packer reads last. The hook cannot skip this step. A frame
 * whose records this step cannot read is left unreadable, as a hook that throws is.
 */
function withResolvedSheets(
  saved: SavedGetters,
  walked: WalkResult,
  items: readonly CaptureItem[],
  options: StylesheetOptions,
): CaptureItem[] | undefined {
  try {
    // Only `kind` of an item that is not a record is read, and the step passes such an item on.
    const resolved = resolveStylesheets(
      saved,
      items as readonly CaptureRecord[],
      walked.resourceRequests,
      undefined,
      options,
    )
    walked.resourceRequests = resolved.resourceRequests
    for (let at = 0; at < resolved.losses.length; at++) {
      saved.append(walked.losses, resolved.losses[at])
    }
    return resolved.records
  } catch {
    return undefined
  }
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
  stylesheets: StylesheetOptions = {},
): AsyncGenerator<CaptureItem> {
  for (let at = 0; at < walked.records.length; at++) yield walked.records[at] as CaptureItem
  let firstFreeFrame = walked.firstFreeFrame
  for (let at = 0; at < walked.frameRequests.length; at++) {
    if (signal?.aborted === true) throw new PackmeinError('ABORTED', ABORTED_MESSAGE)
    const { frame, url, parent, index } = walked.frameRequests[at] as FrameIdentity
    // A literal, frozen with the saved `Object.freeze`: a hook cannot change it for the next request.
    const request = { frame, url, parent, index, firstFreeFrame }
    // The result is not used: a page's own `freeze` in a late install could return another object.
    saved.freeze(request)
    const captured = await captureHostFrame(saved, captureFrame, request, signal)
    if (captured === undefined) continue
    const items = withResolvedSheets(saved, walked, captured.items, stylesheets)
    if (items === undefined) continue
    firstFreeFrame = captured.firstFreeFrame
    for (let item = 0; item < items.length; item++) yield items[item] as CaptureItem
  }
}
