import {
  type FrameId,
  RECORD_LIMITS,
  type ResourceHandle,
  type ResourceRequest,
} from '@packmein/core'
import { shownAddress } from './fetch-in-page.ts'
import type { SavedGetters } from './getters.ts'

/**
 * A resource that the walk found in the page and an attribute now names by `handle`. The handle is
 * the address as `shownAddress` gives it, numbered when two addresses show alike, and never the raw
 * address. One address is one resource however many elements use it.
 */
export interface PageResourceRequest {
  handle: ResourceHandle
  /** What to fetch. Empty when the element names nothing that can be fetched. */
  url: string
  /** The frame of the first element that used it. */
  frame: FrameId
  kind: ResourceRequest['kind']
  /**
   * False when the page shows the resource as missing (an image that failed or never loaded). It is
   * then reported as failed and not fetched, so the report says why the image is absent.
   */
  loaded: boolean
}

/** The requests of one read, in the order their elements were found, and a lookup by address. */
export interface ResourceRequests {
  readonly list: PageResourceRequest[]
  readonly byAddress: Record<string, PageResourceRequest | undefined>
  /** The handles in use, so that two addresses that are shown alike still get two. */
  readonly handles: Record<string, true | undefined>
}

export function createResourceRequests(saved: SavedGetters): ResourceRequests {
  return {
    list: [],
    byAddress: saved.plain() as unknown as Record<string, PageResourceRequest>,
    handles: saved.plain() as unknown as Record<string, true>,
  }
}

const IMAGE_LOWER = 'image'
const IMAGE_UPPER = 'IMAGE'

/** Whether `text` is `image` in any letter case, as a `type` attribute is read. Compared by index, as the page may have replaced the string methods. */
export function isImageType(text: string): boolean {
  if (text.length !== IMAGE_LOWER.length) return false
  for (let at = 0; at < IMAGE_LOWER.length; at++) {
    if (text[at] !== IMAGE_LOWER[at] && text[at] !== IMAGE_UPPER[at]) return false
  }
  return true
}

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '')

/** The address and the load state of the image that `element` (an `img`, or an `input` of type image) shows. */
function imageAddressOf(
  saved: SavedGetters,
  element: Element,
  isInput: boolean,
): { url: string; loaded: boolean } {
  const { call } = saved
  // An `input` has no load state to ask, so the fetch settles whether it can be read.
  if (isInput) {
    const { inputSrc } = saved
    const url = inputSrc === undefined ? '' : textOf(call(inputSrc, element as HTMLInputElement))
    return { url, loaded: true }
  }
  const image = element as HTMLImageElement
  const { imageComplete, imageNaturalWidth, imageCurrentSrc, imageSrc } = saved
  const hasLoaded =
    imageComplete !== undefined &&
    imageNaturalWidth !== undefined &&
    call(imageComplete, image) === true &&
    call(imageNaturalWidth, image) > 0
  const shown =
    hasLoaded && imageCurrentSrc !== undefined ? textOf(call(imageCurrentSrc, image)) : ''
  if (shown !== '') return { url: shown, loaded: true }
  return { url: imageSrc === undefined ? '' : textOf(call(imageSrc, image)), loaded: false }
}

/**
 * The address as the report shows it, which the loss details repeat: credentials and the payload
 * of a `data:` address are left out. Two addresses that are shown alike get a number each.
 */
function uniqueHandle(requests: ResourceRequests, url: string): ResourceHandle {
  const shown = shownAddress(url)
  let handle = shown
  for (let number = 2; requests.handles[handle] === true; number++) handle = `${shown} (${number})`
  requests.handles[handle] = true
  return handle
}

/**
 * The handle for the image of `element`, listed once per address, named by the address as shown. An address too long to be a
 * record is listed as no address, which fails. If any element shows the address loaded, it is
 * fetched.
 */
export function claimImage(
  saved: SavedGetters,
  requests: ResourceRequests,
  frame: FrameId,
  element: Element,
  isInput: boolean,
  hasEmptySrc: boolean,
): ResourceHandle {
  const found = imageAddressOf(saved, element, isInput)
  const url = found.url.length > RECORD_LIMITS.attributeLength ? '' : found.url
  // An empty `src` resolves to the page's own address, which is no image.
  const loaded = found.loaded && url !== '' && !hasEmptySrc
  const known = requests.byAddress[url]
  if (known !== undefined) {
    if (loaded) known.loaded = true
    return known.handle
  }
  const request: PageResourceRequest = {
    handle: uniqueHandle(requests, url),
    url,
    frame,
    kind: 'image',
    loaded,
  }
  requests.byAddress[url] = request
  saved.append(requests.list, request)
  return request.handle
}
