import type { CaptureHooks } from '@packmein/core'

/** Resolved before the copy, because the walk is synchronous: a closed shadow root cannot be seen from page script. */
export type ClosedShadowRootOf = (host: Element) => ShadowRoot | null

export type ElementToImage = (
  element: Element,
) => Promise<{ mediaType: string; chunks: AsyncIterable<Uint8Array> } | undefined>

/**
 * The hooks of plan section 5.1 that need a DOM type; the other two are in core.
 *
 * A `captureFrame` hook that answers with the records of the walker must first pass them through
 * `resolveStylesheets`, with its own resource requests. The records carry each sheet's text and
 * `base` but no handles, and the serializer neutralizes every `url()` of a sheet that has none.
 */
export interface SnapshotHooks extends CaptureHooks {
  closedShadowRoot?: ClosedShadowRootOf
  elementImage?: ElementToImage
}
