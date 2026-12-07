import type { AbortSignalLike } from './options.ts'
import type { CaptureItem, FrameId } from './records.ts'

export interface ResourceRequest {
  url: string
  frame: FrameId
  kind: 'image' | 'font' | 'media' | 'stylesheet' | 'other'
}

export type FetchResource = (
  request: ResourceRequest,
  signal?: AbortSignalLike,
) => AsyncIterable<CaptureItem>

/**
 * Captures the frame that the page could not read, and answers with its records: a `frame` record
 * for `request.frame`, then its `nodes`. A frame nested in it takes its id from `firstFreeFrame` on,
 * so that its ids meet none that the page's own walk or another hook's frame used.
 */
export type CaptureFrame = (
  request: { frame: FrameId; url: string; firstFreeFrame: FrameId },
  signal?: AbortSignalLike,
) => AsyncIterable<CaptureItem>

/** The hooks that need no DOM type; the others live in `@packmein/browser`. */
export interface CaptureHooks {
  fetchResource?: FetchResource
  captureFrame?: CaptureFrame
}
