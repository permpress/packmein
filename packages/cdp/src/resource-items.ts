import { shownAddress } from '@packmein/browser'
import {
  type AbortSignalLike,
  type CaptureItem,
  type FetchResource,
  PackmeinError,
} from '@packmein/core'
import type { FrameResourceRequest } from './walk-answer.ts'

/** What the packer is given for a resource that the page shows as missing, or whose bytes could not be had. */
function failedHeader(request: FrameResourceRequest): CaptureItem {
  return {
    kind: 'resource',
    handle: request.handle,
    url: shownAddress(request.url),
    status: 'failed',
  }
}

/**
 * What `fetchResource` gives for one request, under the request's own handle and with the address
 * as the report shows it (the fetcher names both by the raw address). A fetch that fails before its
 * header leaves the resource `failed`, because nothing of it is half written; after the header the
 * stream cannot be repaired, so the failure goes on.
 */
async function* itemsOfRequest(
  request: FrameResourceRequest,
  fetchResource: FetchResource,
  signal: AbortSignalLike | undefined,
): AsyncGenerator<CaptureItem> {
  let hasHeader = false
  try {
    const { url, frame, kind } = request
    for await (const item of fetchResource({ url, frame, kind }, signal)) {
      const expectedKind = hasHeader ? 'chunk' : 'resource'
      if (item.kind !== expectedKind) {
        throw new PackmeinError(
          'INVALID_INPUT',
          `the byte fetcher gave a ${item.kind} ${hasHeader ? 'after its header' : 'first'}`,
        )
      }
      hasHeader = true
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
    if (hasHeader) throw cause
    yield failedHeader(request)
    return
  }
  if (!hasHeader) yield failedHeader(request)
}

/**
 * The resource records and chunks for every request that the walks found, one request after the
 * other, as the page route gives them after its records. Frames are walked apart, so two requests
 * may carry one handle: the first is kept, because one handle is one resource in the packer. If another request with the same address shows it loaded, that one is kept instead.
 */
export async function* itemsOfResources(
  requests: readonly FrameResourceRequest[],
  fetchResource: FetchResource,
  signal: AbortSignalLike | undefined,
): AsyncGenerator<CaptureItem> {
  const firstOfHandle = new Map<string, FrameResourceRequest>()
  for (const request of requests) {
    const first = firstOfHandle.get(request.handle)
    if (first === undefined) firstOfHandle.set(request.handle, request)
    // The same address shown loaded in any frame is loaded.
    else if (first.url === request.url && request.loaded) firstOfHandle.set(request.handle, request)
  }
  for (const request of firstOfHandle.values()) {
    if (signal?.aborted === true) throw new PackmeinError('ABORTED', 'the capture was aborted')
    if (request.loaded) yield* itemsOfRequest(request, fetchResource, signal)
    else yield failedHeader(request)
  }
}
