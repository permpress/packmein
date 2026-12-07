import {
  type CaptureRecord,
  ERROR_CODES,
  type FrameId,
  type FrameIdentity,
  type GettersSource,
  type Loss,
  PackmeinError,
  type ReportFlag,
  type ShadowRootsSource,
} from '@packmein/core'
import { CdpError } from './client.ts'
import { printable } from './walk-read.ts'

/** Where the walk met an `iframe` that the host asked about: the frame that holds it and its index among that frame's `iframe` elements. */
export interface FramePlace {
  parent: FrameId
  index: number
}

/** What the walk read in one frame, as the injected bundle answers. */
export interface FrameWalk {
  url: string
  records: CaptureRecord[]
  losses: Loss[]
  getters: GettersSource
  shadowRoots: ShadowRootsSource
  flags: ReportFlag[]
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
  const { frameRequests, firstFreeFrame, ownerPlaces } = answer
  const isShaped =
    typeof url === 'string' &&
    typeof getters === 'string' &&
    typeof shadowRoots === 'string' &&
    Array.isArray(records) &&
    Array.isArray(losses) &&
    Array.isArray(flags) &&
    Array.isArray(frameRequests) &&
    frameRequests.every(isIdentity) &&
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
    frameRequests,
    firstFreeFrame,
    ownerPlaces,
  } as FrameWalk
}
