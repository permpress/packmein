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
  // The browser names the candidate it chose even when that request failed, so the report says which one.
  const chosen = imageCurrentSrc === undefined ? '' : textOf(call(imageCurrentSrc, image))
  if (chosen !== '') return { url: chosen, loaded: hasLoaded }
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
 * The first address that a `srcset` lists, as written (not resolved). It names an image that did
 * not load, so a report says which one failed. Read by index, as the page may have replaced the
 * string methods.
 */
export function firstCandidate(srcset: string): string {
  const isSpace = (character: string | undefined): boolean =>
    character === ' ' ||
    character === '\t' ||
    character === '\n' ||
    character === '\f' ||
    character === '\r'
  let start = 0
  while (start < srcset.length && (isSpace(srcset[start]) || srcset[start] === ',')) start++
  let end = start
  while (end < srcset.length && !isSpace(srcset[end])) end++
  // Too long to be a record address: no one is named, and no long string is built.
  if (end - start > RECORD_LIMITS.attributeLength) return ''
  while (end > start && srcset[end - 1] === ',') end--
  // Built by index and concatenation, as a page may have replaced `String.prototype.slice`.
  let candidate = ''
  for (let at = start; at < end; at++) candidate += srcset[at]
  return candidate
}

/** How an element's attributes name its image, beside what the page shows of it. */
export interface ImageUse {
  isInput: boolean
  /** The `src` attribute is there and empty, so it names the page itself and no image. */
  hasEmptySrc: boolean
  /** The `srcset` of an `img`, when it has one. The browser's choice from it is `currentSrc`. */
  srcset: string | undefined
}

function claimAddress(
  saved: SavedGetters,
  requests: ResourceRequests,
  frame: FrameId,
  found: { url: string; loaded: boolean },
  hasEmptySrc: boolean,
): ResourceHandle {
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

/** The address a `srcset` falls back to when nothing loaded: its first candidate, or none. */
function unloadedAddress(found: { url: string }, srcset: string | undefined): string {
  if (found.url !== '' || srcset === undefined) return found.url
  return firstCandidate(srcset)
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
  use: ImageUse,
): ResourceHandle {
  const shown = imageAddressOf(saved, element, use.isInput)
  const found = { url: unloadedAddress(shown, use.srcset), loaded: shown.loaded }
  // An empty `src` names the page itself, unless the browser showed an image that something else chose.
  const hasEmptySrc = use.hasEmptySrc && (use.isInput || !shown.loaded)
  return claimAddress(saved, requests, frame, found, hasEmptySrc)
}

/**
 * The handle for an `img` that has no `src` attribute but shows an image (a `picture` source or a
 * `srcset` chose it), or `undefined` when it shows nothing and names no candidate.
 */
export function claimChosenImage(
  saved: SavedGetters,
  requests: ResourceRequests,
  frame: FrameId,
  element: Element,
  srcset: string | undefined,
): ResourceHandle | undefined {
  const shown = imageAddressOf(saved, element, false)
  if (shown.url === '' && srcset === undefined) return undefined
  const found = { url: unloadedAddress(shown, srcset), loaded: shown.loaded }
  return claimAddress(saved, requests, frame, found, false)
}
