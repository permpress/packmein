import {
  type AbortSignalLike,
  type CaptureItem,
  type FetchResource,
  PackmeinError,
  type ResourceChunk,
  type ResourceRecord,
} from '@packmein/core'
import { shownAddress } from './fetch-in-page.ts'
import type { SavedGetters } from './getters.ts'
import type { PageResourceRequest } from './resource-requests.ts'
import type { WalkResult } from './walk.ts'

const ABORTED_MESSAGE = 'the capture was aborted'

/** The refusals that this module makes itself: only these end the capture when a hook is being read. */
const ownRefusals = new WeakSet<Error>()

function refuse(request: PageResourceRequest, why: string): never {
  const error = new PackmeinError(
    'INVALID_INPUT',
    `the resource hook for "${shownAddress(request.url)}" ${why}`,
  )
  ownRefusals.add(error)
  throw error
}

/** An object with no prototype, so that yielding it never asks `Object.prototype` for a `then`. */
function plainItem<Item extends CaptureItem>(saved: SavedGetters, fields: Item): Item {
  const item = saved.plain() as Record<string, unknown>
  for (const name of Object.keys(fields)) {
    const value = (fields as unknown as Record<string, unknown>)[name]
    if (value !== undefined) item[name] = value
  }
  return item as unknown as Item
}

const failedHeader = (saved: SavedGetters, request: PageResourceRequest): ResourceRecord =>
  plainItem(saved, {
    kind: 'resource',
    handle: request.handle,
    url: shownAddress(request.url),
    status: 'failed',
  })

/**
 * A copy of what the hook gave, under the request's own handle, so that a hook needs no convention
 * for it. Each field is read once, here: an item whose getters change their answer is judged
 * on what it said first. The hook may give one `resource` and then its chunks, nothing else.
 */
function ownedItem(
  saved: SavedGetters,
  request: PageResourceRequest,
  item: CaptureItem,
  hasHeader: boolean,
): CaptureItem {
  const { kind } = item
  const expectedKind = hasHeader ? 'chunk' : 'resource'
  if (kind !== expectedKind) {
    refuse(request, hasHeader ? `gave a ${kind} after its header` : `began with a ${kind}`)
  }
  if (kind === 'chunk') {
    const { index, data, last } = item as ResourceChunk
    return plainItem(saved, { kind: 'chunk', handle: request.handle, index, data, last })
  }
  const { url, status, mediaType, bytes, sha256, via } = item as ResourceRecord
  return plainItem(saved, {
    kind: 'resource',
    handle: request.handle,
    url,
    status,
    mediaType,
    bytes,
    sha256,
    via,
  } as ResourceRecord)
}

/**
 * What the fetched resources of one capture add up to, against the most the file may embed. A
 * resource that passes `resourceBytes` is oversized and never embedded (D26), so its bytes leave
 * the sum. Types that the serializer refuses still count: this guards memory, not the file.
 */
interface ByteBudget {
  fetched: number
  readonly limit: number
  readonly resourceBytes: number
}

/** Counts the bytes of one request's chunk; `own` is what that request has given so far. */
function spend(budget: ByteBudget, own: { bytes: number }, item: CaptureItem): void {
  if (item.kind !== 'chunk') return
  const wasWithinLimit = own.bytes <= budget.resourceBytes
  own.bytes += item.data.length
  if (!wasWithinLimit) return
  if (own.bytes > budget.resourceBytes) {
    // Now oversized: take back what its earlier chunks added.
    budget.fetched -= own.bytes - item.data.length
  } else {
    budget.fetched += item.data.length
  }
  if (budget.fetched > budget.limit) {
    throw new PackmeinError(
      'INVALID_INPUT',
      `the fetched resources add up to more than ${budget.limit} bytes, over limits.totalBytes`,
    )
  }
}

/**
 * What the hook gave for one request, passed on as it comes. A hook that fails before its header
 * leaves the resource `failed`, because nothing of it is half written; after the header the stream
 * cannot be repaired, so the failure is passed on.
 */
async function* itemsOfRequest(
  saved: SavedGetters,
  fetchResource: FetchResource,
  request: PageResourceRequest,
  signal: AbortSignalLike | undefined,
  budget: ByteBudget,
): AsyncGenerator<CaptureItem> {
  let hasHeader = false
  const own = { bytes: 0 }
  try {
    const { url, frame, kind } = request
    for await (const item of fetchResource({ url, frame, kind }, signal)) {
      const owned = ownedItem(saved, request, item, hasHeader)
      spend(budget, own, owned)
      hasHeader = true
      yield owned
    }
  } catch (cause) {
    if (signal?.aborted === true) throw new PackmeinError('ABORTED', ABORTED_MESSAGE, { cause })
    if (hasHeader || (cause instanceof Error && ownRefusals.has(cause))) throw cause
    yield failedHeader(saved, request)
    return
  }
  if (!hasHeader) refuse(request, 'gave nothing')
}

/**
 * The records of the walk, or `before` when frames from the host come first, then each resource
 * that an attribute names: a failed header for an image the page shows as missing, otherwise what
 * `fetchResource` gives. Each is asked for in turn, after the copy, so the hook may await. The bytes
 * that the hook gives are counted as they come, and the capture is refused once they pass
 * `totalBytes`, so a page of many large images does not fill memory before `pack` could say so.
 */
export async function* itemsWithResources(
  saved: SavedGetters,
  walked: WalkResult,
  fetchResource: FetchResource,
  options: { signal: AbortSignalLike | undefined; totalBytes: number; resourceBytes: number },
  before: AsyncIterable<CaptureItem> | undefined,
): AsyncGenerator<CaptureItem> {
  const { signal } = options
  const budget = { fetched: 0, limit: options.totalBytes, resourceBytes: options.resourceBytes }
  if (before === undefined) {
    for (let at = 0; at < walked.records.length; at++) yield walked.records[at] as CaptureItem
  } else {
    yield* before
  }
  for (let at = 0; at < walked.resourceRequests.length; at++) {
    if (signal?.aborted === true) throw new PackmeinError('ABORTED', ABORTED_MESSAGE)
    const request = walked.resourceRequests[at] as PageResourceRequest
    if (request.loaded) yield* itemsOfRequest(saved, fetchResource, request, signal, budget)
    else yield failedHeader(saved, request)
  }
}
