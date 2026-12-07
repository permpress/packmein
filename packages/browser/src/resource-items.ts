import {
  type AbortSignalLike,
  type CaptureItem,
  type FetchResource,
  PackmeinError,
  type ResourceRecord,
} from '@packmein/core'
import { shownAddress } from './fetch-in-page.ts'
import type { PageResourceRequest } from './resource-requests.ts'
import type { WalkResult } from './walk.ts'

const ABORTED_MESSAGE = 'the capture was aborted'

function refuse(request: PageResourceRequest, why: string): never {
  throw new PackmeinError(
    'INVALID_INPUT',
    `the resource hook for "${shownAddress(request.url)}" ${why}`,
  )
}

const failedHeader = (request: PageResourceRequest): ResourceRecord => ({
  kind: 'resource',
  handle: request.handle,
  url: shownAddress(request.url),
  status: 'failed',
})

/**
 * What the hook gave for one request, passed on as it comes. The hook may give one `resource` for
 * the request's handle and then its chunks, nothing else. A hook that fails before its header
 * leaves the resource `failed`, because nothing of it is half written; after the header the
 * stream cannot be repaired, so the failure is passed on.
 */
async function* itemsOfRequest(
  fetchResource: FetchResource,
  request: PageResourceRequest,
  signal: AbortSignalLike | undefined,
): AsyncGenerator<CaptureItem> {
  let hasHeader = false
  try {
    const { url, frame, kind } = request
    for await (const item of fetchResource({ url, frame, kind }, signal)) {
      if (item.kind !== (hasHeader ? 'chunk' : 'resource')) {
        refuse(
          request,
          hasHeader ? `gave a ${item.kind} after its header` : `began with a ${item.kind}`,
        )
      }
      if (item.handle !== request.handle) refuse(request, 'used another handle than the address')
      hasHeader = true
      yield item
    }
  } catch (cause) {
    if (signal?.aborted === true) throw new PackmeinError('ABORTED', ABORTED_MESSAGE, { cause })
    if (hasHeader || (cause instanceof PackmeinError && cause.code === 'INVALID_INPUT')) throw cause
    yield failedHeader(request)
    return
  }
  if (!hasHeader) refuse(request, 'gave nothing')
}

/**
 * The records of the walk, or `before` when frames from the host come first, then each resource
 * that an attribute names: a failed header for an image the page shows as missing, otherwise what
 * `fetchResource` gives. Each is asked for in turn, after the copy, so the hook may await.
 */
export async function* itemsWithResources(
  walked: WalkResult,
  fetchResource: FetchResource,
  signal: AbortSignalLike | undefined,
  before: AsyncIterable<CaptureItem> | undefined,
): AsyncGenerator<CaptureItem> {
  if (before === undefined) {
    for (let at = 0; at < walked.records.length; at++) yield walked.records[at] as CaptureItem
  } else {
    yield* before
  }
  for (let at = 0; at < walked.resourceRequests.length; at++) {
    if (signal?.aborted === true) throw new PackmeinError('ABORTED', ABORTED_MESSAGE)
    const request = walked.resourceRequests[at] as PageResourceRequest
    if (request.loaded) yield* itemsOfRequest(fetchResource, request, signal)
    else yield failedHeader(request)
  }
}
