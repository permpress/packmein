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
 * Which `iframe` a frame is for, in plain data that the walk counted. The page cannot change any
 * of it, and none of it is read from a hook's records.
 */
export interface FrameIdentity {
  /** The id that the walk gave the frame. */
  frame: FrameId
  /** The resolved `http` or `https` `src`, else an empty string. */
  url: string
  /** The frame that holds the `iframe` element; the top frame is 0. */
  parent: FrameId
  /**
   * The place of the `iframe` among the `iframe` elements of its parent frame, in the order the
   * walk visits nodes: a host's shadow root before its light children. The first is 0. An `iframe`
   * that the depth limit stopped still counts, and `frame` and `frameset` elements do not. An
   * `iframe` in a closed shadow root that the walk cannot read is never visited, so it is not counted.
   */
  index: number
}

/** What a `captureFrame` hook is asked: the frame's identity and where its own nested frames' ids start. */
export interface FrameRequest extends FrameIdentity {
  firstFreeFrame: FrameId
}

/**
 * Captures the frame that the page could not read, and answers with its records: a `frame` record
 * for `request.frame`, then its `nodes`. A frame nested in it takes its id from `firstFreeFrame` on,
 * so that its ids meet none that the page's own walk or another hook's frame used.
 */
export type CaptureFrame = (
  request: Readonly<FrameRequest>,
  signal?: AbortSignalLike,
) => AsyncIterable<CaptureItem>

/** The hooks that need no DOM type; the others live in `@packmein/browser`. */
export interface CaptureHooks {
  fetchResource?: FetchResource
  captureFrame?: CaptureFrame
}
