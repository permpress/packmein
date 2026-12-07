import {
  type CaptureRecord,
  ERROR_CODES,
  type FrameId,
  type FrameIdentity,
  type GettersSource,
  type Loss,
  PackmeinError,
  type ReportFlag,
  type ResourceHandle,
  type ResourceRequest,
  type ShadowRootsSource,
} from '@packmein/core'
import { CdpError } from './client.ts'
import { printable } from './walk-read.ts'

/** Where the walk met an `iframe` that the host asked about: the frame that holds it and its index among that frame's `iframe` elements. */
export interface FramePlace {
  parent: FrameId
  index: number
}

/** A resource that the walk found in a frame and an attribute names by `handle`. */
export interface FrameResourceRequest {
  handle: ResourceHandle
  /** What to fetch; empty when the element names nothing that can be fetched. */
  url: string
  /** Local to the walk as the page answers it; `readChildFrames` renumbers it to the capture's frame ids. */
  frame: FrameId
  kind: ResourceRequest['kind']
  /** False when the page shows the resource as missing: it is reported as failed, not fetched. */
  loaded: boolean
}

/** What the walk read in one frame, as the injected bundle answers. */
export interface FrameWalk {
  url: string
  records: CaptureRecord[]
  losses: Loss[]
  getters: GettersSource
  shadowRoots: ShadowRootsSource
  flags: ReportFlag[]
  /** The resources that the records name, for the host to fetch. */
  resourceRequests: FrameResourceRequest[]
  /** The frames that the walk could not read itself, for the host to read. */
  frameRequests: FrameIdentity[]
  /** The first frame id that the walk did not use. */
  firstFreeFrame: FrameId
  /** For each `iframe` that the host passed in, where the walk met it, or `null`. */
  ownerPlaces: Array<FramePlace | null>
}

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0

function isIdentity(value: unknown): value is FrameIdentity {
  const { frame, url, parent, index } = (value ?? {}) as Record<string, unknown>
  return typeof url === 'string' && isCount(frame) && isCount(parent) && isCount(index)
}

const REQUEST_KINDS = [
  'image',
  'font',
  'media',
  'stylesheet',
  'other',
] as const satisfies readonly ResourceRequest['kind'][]

function isResourceRequest(value: unknown): value is FrameResourceRequest {
  const { handle, url, frame, kind, loaded } = (value ?? {}) as Record<string, unknown>
  return (
    typeof handle === 'string' &&
    typeof url === 'string' &&
    isCount(frame) &&
    (REQUEST_KINDS as readonly unknown[]).includes(kind) &&
    typeof loaded === 'boolean'
  )
}

function isPlaceOrNull(value: unknown): boolean {
  if (value === null) return true
  const { parent, index } = (value ?? {}) as Record<string, unknown>
  return isCount(parent) && isCount(index)
}

/** The answer is the bundle's own, but it crossed the protocol: check its shape, not its contents. */
export function checkedWalk(value: unknown): FrameWalk {
  const answer = (value ?? {}) as Partial<Record<keyof FrameWalk | 'failure', unknown>>
  const { failure } = answer
  if (typeof failure === 'object' && failure !== null) {
    const { code, message } = failure as { code?: unknown; message?: unknown }
    const known = ERROR_CODES.find((candidate) => candidate === code)
    if (known !== undefined) throw new PackmeinError(known, printable(message))
    throw new CdpError('protocol', `the walk failed in the page: ${printable(message)}`)
  }
  const { url, records, losses, getters, shadowRoots, flags } = answer
  const { frameRequests, firstFreeFrame, ownerPlaces, resourceRequests } = answer
  const isShaped =
    typeof url === 'string' &&
    typeof getters === 'string' &&
    typeof shadowRoots === 'string' &&
    Array.isArray(records) &&
    Array.isArray(losses) &&
    Array.isArray(flags) &&
    Array.isArray(frameRequests) &&
    frameRequests.every(isIdentity) &&
    Array.isArray(resourceRequests) &&
    resourceRequests.every(isResourceRequest) &&
    isCount(firstFreeFrame) &&
    firstFreeFrame >= 1 &&
    Array.isArray(ownerPlaces) &&
    ownerPlaces.every(isPlaceOrNull)
  if (!isShaped) {
    throw new CdpError('protocol', 'the walk answered with something that is not a walk')
  }
  if (getters !== 'isolated') {
    throw new CdpError(
      'hook-missing',
      'the walk did not read through the hook of the isolated world',
    )
  }
  return {
    url,
    records,
    losses,
    getters,
    shadowRoots,
    flags,
    resourceRequests,
    frameRequests,
    firstFreeFrame,
    ownerPlaces,
  } as FrameWalk
}
