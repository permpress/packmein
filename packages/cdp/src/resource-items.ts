import { shownAddress } from '@packmein/browser'
import {
  type AbortSignalLike,
  type CaptureItem,
  type FetchResource,
  PackmeinError,
} from '@packmein/core'
import type { FrameResourceRequest } from './walk-answer.ts'

/** What the packer is given for a resource that the page shows as missing, or whose bytes could not be had. */
function failedRecord(request: FrameResourceRequest): CaptureItem {
  return {
    kind: 'resource',
    handle: request.handle,
    url: shownAddress(request.url),
    status: 'failed',
  }
}

// The "resource record" of a request is the `kind: 'resource'` item that comes before its chunks.

/**
 * What `fetchResource` gives for one request, under the request's own handle and with the address
 * as the report shows it (the fetcher names both by the raw address). A fetch that fails before its
 * resource record leaves the resource `failed`, because nothing of it is half written; after the
 * record the stream cannot be repaired, so the failure goes on.
 */
async function* itemsOfRequest(
  request: FrameResourceRequest,
  fetchResource: FetchResource,
  signal: AbortSignalLike | undefined,
): AsyncGenerator<CaptureItem> {
  let hasResourceRecord = false
  let hasFailedEarly = false
  try {
    const { url, frame, kind } = request
    for await (const item of fetchResource({ url, frame, kind }, signal)) {
      const expectedKind = hasResourceRecord ? 'chunk' : 'resource'
      if (item.kind !== expectedKind) {
        throw new PackmeinError(
          'INVALID_INPUT',
          `the byte fetcher gave a ${item.kind} ${hasResourceRecord ? 'after its resource record' : 'first'}`,
        )
      }
      hasResourceRecord = true
      yield item.kind === 'resource'
        ? { ...item, handle: request.handle, url: shownAddress(request.url) }
        : { ...item, handle: request.handle }
    }
  } catch (cause) {
    if (signal?.aborted === true) {
      throw new PackmeinError('ABORTED', 'the capture was aborted', { cause })
    }
    // A stopped fetcher means the items were read after `release`: that is a misuse, not a failed image.
    if (cause instanceof PackmeinError && cause.code === 'ABORTED') throw cause
    if (hasResourceRecord) throw cause
    hasFailedEarly = true
  }
  // A fetch that gave nothing, or failed before its first item, leaves the resource failed.
  if (!hasResourceRecord || hasFailedEarly) yield failedRecord(request)
}

/**
 * The resource records and chunks for every request that the walks found, one request after the
 * other, as the page route gives them after its records. Two frames may name one handle, and the
 * packer takes one resource per handle. Keep the first request, unless a later one for the same
 * address shows it loaded.
 */
export async function* itemsOfResources(
  requests: readonly FrameResourceRequest[],
  fetchResource: FetchResource,
  signal: AbortSignalLike | undefined,
): AsyncGenerator<CaptureItem> {
  const chosenOfHandle = new Map<string, FrameResourceRequest>()
  for (const request of requests) {
    const chosen = chosenOfHandle.get(request.handle)
    if (chosen === undefined || (chosen.url === request.url && request.loaded)) {
      chosenOfHandle.set(request.handle, request)
    }
  }
  for (const request of chosenOfHandle.values()) {
    if (signal?.aborted === true) throw new PackmeinError('ABORTED', 'the capture was aborted')
    if (request.loaded) yield* itemsOfRequest(request, fetchResource, signal)
    else yield failedRecord(request)
  }
}
