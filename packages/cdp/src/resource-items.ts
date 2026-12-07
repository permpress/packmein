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
      hasHeader = true
      if (item.kind === 'resource') {
        yield { ...item, handle: request.handle, url: shownAddress(request.url) }
      } else if (item.kind === 'chunk') {
        yield { ...item, handle: request.handle }
      } else {
        throw new PackmeinError(
          'INVALID_INPUT',
          'the byte fetcher gave a record that is not a resource',
        )
      }
    }
  } catch (cause) {
    if (signal?.aborted === true) {
      throw new PackmeinError('ABORTED', 'the capture was aborted', { cause })
    }
    if (hasHeader) throw cause
    yield failedHeader(request)
    return
  }
  if (!hasHeader) yield failedHeader(request)
}

/**
 * The resource records and chunks for every request that the walks found, one request after the
 * other, as the page route gives them after its records. Frames are walked apart, so two requests
 * may carry one handle: the first is kept, because one handle is one resource in the packer.
 */
export async function* itemsOfResources(
  requests: readonly FrameResourceRequest[],
  fetchResource: FetchResource,
  signal: AbortSignalLike | undefined,
): AsyncGenerator<CaptureItem> {
  const handles = new Set<string>()
  for (const request of requests) {
    if (signal?.aborted === true) throw new PackmeinError('ABORTED', 'the capture was aborted')
    if (handles.has(request.handle)) continue
    handles.add(request.handle)
    if (request.loaded) yield* itemsOfRequest(request, fetchResource, signal)
    else yield failedHeader(request)
  }
}
