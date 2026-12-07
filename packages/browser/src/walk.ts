import {
  type Attribute,
  type CaptureOptions,
  type CaptureRecord,
  DEFAULT_FRAME_DEPTH,
  type ElementOp,
  type FrameId,
  type FrameIdentity,
  type FrameRecord,
  type GettersSource,
  type Loss,
  MAX_FRAME_DEPTH,
  type NodeOp,
  PackmeinError,
  RECORD_LIMITS,
  type ReportFlag,
  type ResourceHandle,
  type ShadowOp,
  type ShadowRootsSource,
  type StylesheetRecord,
  type TextOp,
} from '@packmein/core'
import type { ClosedRoots } from './closed-roots.ts'
import type { SavedGetters } from './getters.ts'
import type { ClosedShadowRootOf } from './hooks.ts'
import type { Installed } from './install.ts'
import {
  claimChosenImage,
  claimImage,
  createResourceRequests,
  firstCandidate,
  type ImageUse,
  isImageType,
  type PageResourceRequest,
  type ResourceRequests,
} from './resource-requests.ts'
import { createSheetReader } from './walk-styles.ts'

export interface WalkOptions {
  limits?: Pick<NonNullable<CaptureOptions['limits']>, 'nodes' | 'frameDepth'>
  /**
   * The host's way to a closed shadow root, which a page cannot read. It takes precedence over the
   * early hook's, which it replaces whole: a root only the early hook knows is not read. It may
   * throw or return anything; a root that is not the host's own is refused. A late walk calls it
   * twice for each host (the frame comparison reads again), so it should have no side effect.
   */
  closedShadowRoot?: ClosedShadowRootOf
  /**
   * `iframe` elements that the host wants to place: `WalkResult.ownerPlaces` says, for each, which
   * frame holds it and its index among that frame's `iframe` elements. The host gets the same
   * numbers that the frame requests carry, so it can tell which request is for which element.
   */
  owners?: readonly Element[]
}

export interface WalkResult {
  /** The address of the document, as the saved getter reads it. */
  url: string
  records: CaptureRecord[]
  losses: Loss[]
  getters: GettersSource
  flags: ReportFlag[]
  /** Whether closed shadow roots were tracked, so that a missing one is a limit, not a drop. */
  shadowRoots: ShadowRootsSource
  /** The frames the walk could not read, each for the host's `captureFrame` hook to supply. */
  frameRequests: FrameIdentity[]
  /** The first frame id that no record of this walk uses: a hook's own nested frames start here. */
  firstFreeFrame: FrameId
  /** For each of `WalkOptions.owners`, where the walk met it, or `null` if it never did (a closed root it could not read, a frame it left out). */
  ownerPlaces: (IframePlace | null)[]
  /** The resources that `{ resource }` attributes name, for the host's `fetchResource` hook to supply. */
  resourceRequests: PageResourceRequest[]
}

/** What `readCapture` finds in one document, before it is cut into records. */
export interface Tree {
  frame: FrameId
  url: string
  compatMode: FrameRecord['compatMode']
  /** The document's `baseURI` when it differs from `url`; `style` attributes resolve against it. */
  base?: string
  /** Elements, shadow roots and text in document order; parents come first. A root comes before its host's light children. */
  ops: (ElementOp | TextOp | ShadowOp)[]
  /** The stylesheets of the frame in cascade order, with their text as the page shows it. */
  sheets: StylesheetRecord[]
  losses: Loss[]
}

const HTML = 'http://www.w3.org/1999/xhtml'
const SVG = 'http://www.w3.org/2000/svg'
const MATH = 'http://www.w3.org/1998/Math/MathML'
const ELEMENT_NODE = 1
const TEXT_NODE = 3
/** The most distinct element names that one loss lists. */
const MAX_NAMES_LISTED = 20
const MAX_NAME_LENGTH = 40
/** Nodes read in all, left-out frames included, as a multiple of `limits.nodes`. */
const MAX_VISITS_PER_NODE_LIMIT = 2

function refuse(message: string): never {
  throw new PackmeinError('INVALID_INPUT', message)
}

/** The record-limit refusal thrown last, with its detail: a number and a fixed limit name, never page text. */
let lastRecordLimit: { error: PackmeinError; detail: string } | undefined

/**
 * A record limit that one document broke; the namespace rule counts as one, not only the sizes. It
 * fails the capture for the top frame, but a frame inside the page loses only itself. A catch tells
 * it from any other error by identity (`===`), because `instanceof` can be hooked by the page
 * through `Symbol.hasInstance`.
 *
 * `detail` is the loss detail for a left-out frame: numbers and fixed limit names only, never page
 * text such as an attribute name.
 */
function refuseOverLimit(message: string, detail: string): never {
  const error = new PackmeinError('INVALID_INPUT', message)
  lastRecordLimit = { error, detail }
  throw error
}

/** The limits that one walk obeys, after they are checked. */
export interface WalkLimits {
  nodes: number
  frameDepth: number
}

/**
 * The limits: a missing one means the default, and a value that is not a count, or is over what a
 * capture may hold, is refused. Only own data properties are read: an option that a page put on
 * `Object.prototype` is not the host's.
 */
function limitsOf(saved: SavedGetters, options: WalkOptions): WalkLimits {
  const limits = saved.ownValue(options, 'limits')
  const ownLimit = (name: string): unknown =>
    typeof limits === 'object' && limits !== null ? saved.ownValue(limits, name) : undefined
  const nodes = ownLimit('nodes')
  const frameDepth = ownLimit('frameDepth')
  // Operators only, as the page may have replaced `Number` and `Math`. Written as a negation so
  // that NaN, which fails every comparison, is refused.
  if (nodes !== undefined && (typeof nodes !== 'number' || !(nodes >= 0 && nodes % 1 === 0))) {
    refuse('limits.nodes is not a non-negative integer')
  }
  if (nodes !== undefined && nodes > RECORD_LIMITS.nodes) {
    refuse(`limits.nodes is over the ${RECORD_LIMITS.nodes} nodes that a capture may hold`)
  }
  if (
    frameDepth !== undefined &&
    (typeof frameDepth !== 'number' || !(frameDepth >= 0 && frameDepth % 1 === 0))
  ) {
    refuse('limits.frameDepth is not a non-negative integer')
  }
  if (frameDepth !== undefined && frameDepth > MAX_FRAME_DEPTH) {
    refuse(`limits.frameDepth is over ${MAX_FRAME_DEPTH}`)
  }
  return {
    nodes: (nodes as number | undefined) ?? RECORD_LIMITS.nodes,
    frameDepth: (frameDepth as number | undefined) ?? DEFAULT_FRAME_DEPTH,
  }
}

function namespaceOf(uri: string | null): ElementOp['namespace'] | undefined {
  // Comparisons, not a lookup table: a table is an object that the page's prototypes can reach.
  if (uri === HTML) return 'html'
  if (uri === SVG) return 'svg'
  return uri === MATH ? 'math' : undefined
}

/** Counts the elements that a loss names, by name, in the order each name first appears. */
function createNameCounts(saved: SavedGetters) {
  const counts = saved.plain() as Record<string, number>
  const names: string[] = []
  return {
    note(name: string): void {
      const shown = name.length > MAX_NAME_LENGTH ? '(long name)' : name
      const before = counts[shown]
      if (before === undefined) saved.append(names, shown)
      counts[shown] = (before ?? 0) + 1
    },
    detail(): string {
      let text = ''
      // biome-ignore lint/complexity/useMathMinMax: the page may have replaced `Math`
      const listed = names.length < MAX_NAMES_LISTED ? names.length : MAX_NAMES_LISTED
      for (let at = 0; at < listed; at++) {
        const name = names[at] as string
        text += `${at > 0 ? ', ' : ''}${name} (${counts[name]})`
      }
      return names.length > listed ? `${text}, and ${names.length - listed} more` : text
    },
    isEmpty: () => names.length === 0,
  }
}

type NameCounts = ReturnType<typeof createNameCounts>

function readText(saved: SavedGetters, node: Node, id: number, parent: number): TextOp {
  const text = saved.call(saved.data, node)
  if (text.length > RECORD_LIMITS.textLength) {
    refuseOverLimit(
      `the text of node ${id} is ${text.length} code units, over textLength (${RECORD_LIMITS.textLength})`,
      `text of ${text.length} code units, over textLength (${RECORD_LIMITS.textLength})`,
    )
  }
  return { op: 'text', id, parent, text }
}

/**
 * The value that the file keeps for a link: the resolved address, so that a relative link still
 * leads somewhere, except for a link that only names a place in the page.
 */
function linkValue(saved: SavedGetters, element: Element, name: string, raw: string): string {
  if (raw.length > 0 && raw[0] === '#') return raw
  return saved.call(name === 'a' ? saved.anchorHref : saved.areaHref, element)
}

/** Whether an `input` is of type image, the only kind whose `src` loads a picture. */
function hasImageType(saved: SavedGetters, map: NamedNodeMap, length: number): boolean {
  const { call } = saved
  for (let at = 0; at < length; at++) {
    const attr = call(saved.attributesItem, map, [at])
    if (attr === null || call(saved.attrNamespaceURI, attr) !== null) continue
    if (call(saved.attrName, attr) === 'type') return isImageType(call(saved.attrValue, attr))
  }
  return false
}

/** The value of the plain attribute `wanted`, or `undefined` when the element has none. */
function plainAttributeValue(
  saved: SavedGetters,
  map: NamedNodeMap,
  length: number,
  wanted: string,
): string | undefined {
  const { call } = saved
  for (let at = 0; at < length; at++) {
    const attr = call(saved.attributesItem, map, [at])
    if (attr === null || call(saved.attrNamespaceURI, attr) !== null) continue
    if (call(saved.attrName, attr) === wanted) return call(saved.attrValue, attr)
  }
  return undefined
}

/** Names the resource that the element's `src` stands for. */
type ImageClaimer = (element: Element, use: ImageUse) => ResourceHandle
/** Names the image of an `img` that has no `src` attribute, if it shows one or lists a candidate. */
type ChosenImageClaimer = (
  element: Element,
  srcset: string | undefined,
) => ResourceHandle | undefined

function readAttributes(
  saved: SavedGetters,
  element: Element,
  id: number,
  namespace: ElementOp['namespace'],
  name: string,
  claimSrcImage: ImageClaimer,
  claimImageWithoutSrc: ChosenImageClaimer,
): Attribute[] {
  const { call } = saved
  const map = call(saved.attributes, element)
  const length = call(saved.attributesLength, map)
  if (length > RECORD_LIMITS.attributesPerElement) {
    refuseOverLimit(
      `element ${id} holds ${length} attributes, over attributesPerElement (${RECORD_LIMITS.attributesPerElement})`,
      `an element with ${length} attributes, over attributesPerElement (${RECORD_LIMITS.attributesPerElement})`,
    )
  }
  const isLink = namespace === 'html' && (name === 'a' || name === 'area')
  const isInput = namespace === 'html' && name === 'input'
  const isImage = namespace === 'html' && name === 'img'
  const takesSrcset = isImage || (namespace === 'html' && name === 'source')
  const hasImageSrc = isImage || (isInput && hasImageType(saved, map, length))
  const attributes: Attribute[] = []
  // The browser chose the image of an `img` from its `srcset`, so the walk writes that image as `src`.
  const listed = isImage ? plainAttributeValue(saved, map, length, 'srcset') : undefined
  // A `srcset` that lists no address, or whose first one is too long to record, is none.
  const srcset = listed === undefined || firstCandidate(listed) === '' ? undefined : listed
  let hasSrc = false
  for (let at = 0; at < length; at++) {
    const attr = call(saved.attributesItem, map, [at])
    if (attr === null) continue
    const attributeName = call(saved.attrName, attr)
    const attributeNamespace = call(saved.attrNamespaceURI, attr)
    const isPlain = attributeNamespace === null
    // Typed and default text of a field is a secret until form text is read reads it by its rules.
    if (isInput && isPlain && attributeName === 'value') continue
    // The other candidates and their layout hint are no content: the chosen image is `src`.
    if (takesSrcset && isPlain && (attributeName === 'srcset' || attributeName === 'sizes'))
      continue
    // The address is not copied: the handle stands for it, and the host fetches it.
    if (hasImageSrc && isPlain && attributeName === 'src') {
      hasSrc = true
      const hasEmptySrc = call(saved.attrValue, attr).length === 0
      saved.append(attributes, {
        name: attributeName,
        value: { resource: claimSrcImage(element, { isInput, hasEmptySrc, srcset }) },
      })
      continue
    }
    let value = call(saved.attrValue, attr)
    if (value.length > RECORD_LIMITS.attributeLength) {
      refuseOverLimit(
        `attribute "${attributeName.length > MAX_NAME_LENGTH ? '(long name)' : attributeName}" of element ${id} holds ${value.length} code units, over attributeLength (${RECORD_LIMITS.attributeLength})`,
        `an attribute of ${value.length} code units, over attributeLength (${RECORD_LIMITS.attributeLength})`,
      )
    }
    if (isLink && isPlain && attributeName === 'href')
      value = linkValue(saved, element, name, value)
    // A literal, not an assignment: a setter on `Object.prototype` cannot catch a literal.
    saved.append(
      attributes,
      attributeNamespace === null
        ? { name: attributeName, value }
        : { name: attributeName, namespace: attributeNamespace, value },
    )
  }
  if (isImage && !hasSrc) {
    const handle = claimImageWithoutSrc(element, srcset)
    if (handle !== undefined) {
      // The `src` written here is one attribute more than the element had.
      if (attributes.length >= RECORD_LIMITS.attributesPerElement) {
        refuseOverLimit(
          `element ${id} would hold over attributesPerElement (${RECORD_LIMITS.attributesPerElement}) attributes with the chosen image`,
          `an element with ${length} attributes, which one more (its image) takes over attributesPerElement (${RECORD_LIMITS.attributesPerElement})`,
        )
      }
      saved.append(attributes, { name: 'src', value: { resource: handle } })
    }
  }
  return attributes
}

function readElement(
  saved: SavedGetters,
  element: Element,
  id: number,
  parent: number,
  claimSrcImage: ImageClaimer,
  claimImageWithoutSrc: ChosenImageClaimer,
): ElementOp {
  const { call } = saved
  const namespace = namespaceOf(call(saved.namespaceURI, element))
  if (namespace === undefined) {
    refuseOverLimit(
      `element ${id} is in a namespace other than HTML, SVG and MathML`,
      'an element in a namespace other than HTML, SVG and MathML',
    )
  }
  const name = call(saved.localName, element)
  const attributes = readAttributes(
    saved,
    element,
    id,
    namespace,
    name,
    claimSrcImage,
    claimImageWithoutSrc,
  )
  return { op: 'element', id, parent, namespace, name, attributes }
}

/** A shadow root and how the walker found it. */
interface FoundRoot {
  root: Node
  mode: ShadowOp['mode']
}

/**
 * Whether `value` is the shadow root of `host`: its own `host` getter says so. A lookup that
 * returns an element, a forged object or another host's root fails this and is not read.
 */
function isRootOf(saved: SavedGetters, value: unknown, host: Element): boolean {
  try {
    return saved.call(saved.shadowHost, value as ShadowRoot) === host
  } catch {
    return false
  }
}

/**
 * The shadow root of `element`: the open one through the saved getter, else a closed one that the
 * lookup knows. A lookup that throws, or answers with something that is not the host's root, is
 * counted in `unreadable` and gives no root.
 */
function rootOf(
  saved: SavedGetters,
  element: Element,
  name: string,
  closedRoots: ClosedRoots | undefined,
  unreadable: NameCounts,
): FoundRoot | undefined {
  const open = saved.call(saved.shadowRoot, element)
  if (open !== null) {
    if (isRootOf(saved, open, element)) return { root: open, mode: 'open' }
    // A late page may fake the getter: an answer that is no root of this host is not read.
    unreadable.note(name)
    return undefined
  }
  if (closedRoots === undefined) return undefined
  let answer: unknown
  try {
    answer = saved.call(closedRoots.lookup, closedRoots, [element])
  } catch {
    unreadable.note(name)
    return undefined
  }
  if (answer === null || answer === undefined) return undefined
  if (isRootOf(saved, answer, element)) return { root: answer as ShadowRoot, mode: 'closed' }
  unreadable.note(name)
  return undefined
}

/** What to read after a shadow root: the light children of its host. */
interface Resume {
  host: Node
  hostId: number
  /** False for a `textarea`, whose children are never read. */
  readsLightChildren: boolean
}

/** What one capture shares across its frames: the budget, the frame ids and what was found so far. */
interface Reading {
  readonly saved: SavedGetters
  readonly limits: WalkLimits
  readonly closedRoots: ClosedRoots | undefined
  /** Elements, shadow roots and text of every frame so far, against `limits.nodes`. A frame left out gives its nodes back. */
  nodesRead: number
  /** How many child frames are being read now; inside one, the node limit waits until the frame is kept. */
  guardedReads: number
  /** Every node read, left-out frames included and never given back, so that a page cannot make the walk do unbounded work. */
  nodesVisited: number
  /** The id the next frame found will take, so also the first id that no frame has used. The top frame is 0. */
  firstFreeFrame: FrameId
  /** The tree of each frame that was read, by frame id. */
  readonly trees: Record<number, Tree | undefined>
  readonly requests: FrameIdentity[]
  /** The elements whose place the host asked for, and what the walk found for each. */
  readonly owners: readonly Element[]
  readonly ownerPlaces: (IframePlace | null)[]
  readonly resources: ResourceRequests
  /** The `frame-over-limit` losses of the frames that were left out. */
  readonly losses: Loss[]
  /** Whether any frame's document was read through the parent, which has no tracker in it. */
  readsFrames: boolean
}

/** What `readCapture` finds: every readable frame, and the frames to ask the host for. */
export interface CaptureRead {
  /** In frame id order, so that a parent comes before its children. */
  trees: Tree[]
  requests: FrameIdentity[]
  ownerPlaces: (IframePlace | null)[]
  resourceRequests: PageResourceRequest[]
  /** The losses of frames that broke a record limit, one for each. */
  losses: Loss[]
  /** The first frame id that nothing in this read uses. */
  firstFreeFrame: FrameId
  /** Whether a frame's document was read through its parent: its closed roots were not tracked. */
  readsFrames: boolean
}

/**
 * The document of `iframe` if the page may read it and it holds a page: a `Document` of type
 * `text/html` with an `html` root that has finished loading. A frame that is cross-origin or sandboxed
 * has no document. One that is still on its first `about:blank` while its `src` or `srcdoc` names
 * another page has not loaded, and an empty page there would be a wrong copy.
 */
function readableDocumentOf(
  saved: SavedGetters,
  iframe: Element,
  loadsFromNetwork: boolean,
): Document | undefined {
  const { call } = saved
  try {
    const found = call(saved.contentDocument, iframe as HTMLIFrameElement)
    if (found === null) return undefined
    if (call(saved.contentType, found) !== 'text/html') return undefined
    // The parser has not reached the end, so the tree is only a first part of the page.
    if (call(saved.readyState, found) === 'loading') return undefined
    const root = call(saved.documentElement, found)
    if (root === null) return undefined
    if (namespaceOf(call(saved.namespaceURI, root)) !== 'html') return undefined
    if (call(saved.localName, root) !== 'html') return undefined
    const url = call(saved.url, found)
    const srcdoc = call(saved.iframeSrcdoc, iframe as HTMLIFrameElement)
    const waitsForSrcdoc = srcdoc !== '' && url !== 'about:srcdoc'
    const waitsForSrc = srcdoc === '' && loadsFromNetwork && url === 'about:blank'
    return waitsForSrcdoc || waitsForSrc ? undefined : found
  } catch {
    // A getter the page made throw, or a frame that went away: the host is asked instead.
    return undefined
  }
}

const HTTP_LETTERS = ['hH', 'tT', 'tT', 'pP']

/**
 * Whether `text` starts with `http:` or `https:`, in any letter case, after leading blanks. Read by
 * index and always within the length, because an index past the end of a string reaches
 * `String.prototype`, and the page may have replaced its methods.
 */
function startsWithHttpScheme(text: string): boolean {
  const length = text.length
  let at = 0
  while (at < length && (text[at] === ' ' || text[at] === '\t' || text[at] === '\n')) at++
  for (let letter = 0; letter < HTTP_LETTERS.length; letter++, at++) {
    const expected = HTTP_LETTERS[letter] as string
    if (at >= length || (text[at] !== expected[0] && text[at] !== expected[1])) return false
  }
  if (at < length && (text[at] === 's' || text[at] === 'S')) at++
  return at < length && text[at] === ':'
}

/** The address that a hook is asked for: the resolved `src` when it is `http` or `https`, else none. */
function frameAddressOf(saved: SavedGetters, iframe: Element): string {
  try {
    const address = saved.call(saved.iframeSrc, iframe as HTMLIFrameElement)
    return startsWithHttpScheme(address) ? address : ''
  } catch {
    return ''
  }
}

/** Whether `text` holds anything but blanks. */
function hasContent(text: string): boolean {
  for (let at = 0; at < text.length; at++) {
    if (text[at] !== ' ' && text[at] !== '\t' && text[at] !== '\n') return true
  }
  return false
}

/**
 * Whether the `iframe` is told to load a page over the network: its own `src` attribute (as the
 * walker read it) is not empty, and the browser resolves it to an `http` or `https` address. An
 * empty `src` resolves to the parent's address but loads `about:blank`, and a `javascript:` or
 * `data:` address never leaves its first document or gets another origin.
 */
function loadsFromNetwork(saved: SavedGetters, iframe: Element, element: ElementOp): boolean {
  for (let at = 0; at < element.attributes.length; at++) {
    const attribute = element.attributes[at] as Attribute
    // Own properties only: a plain attribute has no `namespace`, and `Object.prototype` may.
    if (saved.ownValue(attribute, 'namespace') === undefined && attribute.name === 'src') {
      if (typeof attribute.value !== 'string' || !hasContent(attribute.value)) return false
      return frameAddressOf(saved, iframe) !== ''
    }
  }
  return false
}

/** Where an `iframe` stands: the frame that holds it and its place among that frame's `iframe` elements. */
interface IframePlace {
  parent: FrameId
  index: number
}

/** The shared state as it stood before one child frame was read, so that a failed read can be rolled back to it. */
interface ReadingMark {
  nodesRead: number
  requests: number
  losses: number
  readsFrames: boolean
}

/**
 * Forgets what the read of frame `frame`, and of every frame found inside it, added. The ids stay
 * used (`firstFreeFrame` does not move back), so no later frame takes one of them.
 */
function rollBack(reading: Reading, frame: FrameId, mark: ReadingMark): void {
  reading.nodesRead = mark.nodesRead
  reading.requests.length = mark.requests
  reading.losses.length = mark.losses
  reading.readsFrames = mark.readsFrames
  for (let id = frame; id < reading.firstFreeFrame; id++) delete reading.trees[id]
  // An `iframe` in a frame that was left out is no longer placed.
  for (let at = 0; at < reading.ownerPlaces.length; at++) {
    const place = reading.ownerPlaces[at]
    if (place != null && place.parent >= frame && place.parent < reading.firstFreeFrame) {
      reading.ownerPlaces[at] = null
    }
  }
}

/**
 * Takes the next frame id for an `iframe`'s content, or returns `undefined` past the depth limit, where nothing is read
 * and the serializer writes the frame as unreadable. A readable document is read now, in this one
 * synchronous pass; any other becomes a request for the host's hook. A frame is found once, at its
 * `iframe`, so no frame is read twice. A readable frame that breaks a record limit is left out
 * with a loss, and the serializer writes it as unreadable.
 */
function claimChildFrame(
  reading: Reading,
  iframe: Element,
  element: ElementOp,
  frameLevel: number,
  place: IframePlace,
): FrameId | undefined {
  if (frameLevel + 1 > reading.limits.frameDepth) return undefined
  const { saved } = reading
  const frame = reading.firstFreeFrame
  reading.firstFreeFrame += 1
  const document = readableDocumentOf(saved, iframe, loadsFromNetwork(saved, iframe, element))
  if (document === undefined) {
    // A literal, so that a setter on `Object.prototype` cannot catch a field.
    saved.append(reading.requests, {
      frame,
      url: frameAddressOf(saved, iframe),
      parent: place.parent,
      index: place.index,
    })
    return frame
  }
  const mark: ReadingMark = {
    nodesRead: reading.nodesRead,
    requests: reading.requests.length,
    losses: reading.losses.length,
    readsFrames: reading.readsFrames,
  }
  reading.readsFrames = true
  reading.guardedReads += 1
  try {
    readDocument(reading, document, frame, frameLevel + 1)
  } catch (error) {
    // `refuseOverLimit` stored this error just before throwing it; any other error, and a stale slot, is rethrown.
    const refusal = lastRecordLimit
    if (refusal === undefined || error !== refusal.error) throw error
    lastRecordLimit = undefined
    rollBack(reading, frame, mark)
    saved.append(reading.losses, {
      code: 'frame-over-limit',
      detail: `frame ${frame}: ${refusal.detail}`,
    })
  } finally {
    reading.guardedReads -= 1
  }
  if (reading.guardedReads === 0) checkNodeLimit(reading)
  return frame
}

/** Records `place` for each owner that the host asked about and that is this `iframe`. */
function noteOwnerPlace(reading: Reading, iframe: Element, place: IframePlace): void {
  const { owners, ownerPlaces } = reading
  for (let at = 0; at < owners.length; at++) {
    // A literal, so that a setter on `Object.prototype` cannot catch a field.
    if (owners[at] === iframe) ownerPlaces[at] = { parent: place.parent, index: place.index }
  }
}

/** Counts one more node against the budget of the capture and against the walk's total work. */
function countNodeOf(reading: Reading): void {
  reading.nodesRead += 1
  reading.nodesVisited += 1
  if (reading.guardedReads === 0) checkNodeLimit(reading)
  if (reading.nodesVisited > reading.limits.nodes * MAX_VISITS_PER_NODE_LIMIT) {
    refuse(
      `the frames left out over a record limit made the walk read more than ${MAX_VISITS_PER_NODE_LIMIT} times limits.nodes (${reading.limits.nodes}) nodes`,
    )
  }
}

/** Fails the capture past `limits.nodes`; only the nodes of frames that are kept count. */
function checkNodeLimit(reading: Reading): void {
  if (reading.nodesRead > reading.limits.nodes) {
    refuse(`the page holds more than ${reading.limits.nodes} nodes (limits.nodes)`)
  }
}

function withChildFrame(element: ElementOp, childFrame: FrameId): ElementOp {
  // A literal, not an assignment, like the attributes: a setter on `Object.prototype` cannot catch it.
  return {
    op: 'element',
    id: element.id,
    parent: element.parent,
    namespace: element.namespace,
    name: element.name,
    attributes: element.attributes,
    childFrame,
  }
}

/** The finished tree of one frame; hosts whose shadow roots could not be read add their loss. */
function treeOf(
  saved: SavedGetters,
  document: Document,
  frame: FrameId,
  ops: Tree['ops'],
  sheets: StylesheetRecord[],
  losses: Loss[],
  unreadable: NameCounts,
): Tree {
  if (!unreadable.isEmpty()) {
    saved.append(losses, {
      code: 'shadow-root-dropped',
      detail: `shadow roots that could not be read, on ${unreadable.detail()}`,
    })
  }
  const url = saved.call(saved.url, document)
  const base = saved.baseURI === undefined ? url : saved.call(saved.baseURI, document)
  const compatMode =
    saved.call(saved.compatMode, document) === 'BackCompat' ? 'quirks' : 'standards'
  return base === url
    ? { frame, url, compatMode, ops, sheets, losses }
    : { frame, url, base, compatMode, ops, sheets, losses }
}

/**
 * Reads the tree of `document` once, through the saved functions only: the light tree, and the
 * children of each shadow root, which come right after their host and before its light children. A
 * frame's document is read where its `iframe` stands, and its tree is kept under the frame's id.
 * Ids count per frame, from 1, and a shadow root takes one like an element; the limit on nodes is
 * shared by all frames. Throws `INVALID_INPUT` for a document that is not HTML and for anything over
 * a limit.
 *
 * The text of a `textarea` is not read: typed and default text are secrets until form text is read.
 * Comments, processing instructions and CDATA are skipped, and so is a `template`'s content,
 * which is not part of the light tree.
 */
function readDocument(
  reading: Reading,
  document: Document,
  frame: FrameId,
  frameLevel: number,
): void {
  const { saved, closedRoots } = reading
  const { call, append } = saved
  if (call(saved.contentType, document) !== 'text/html') refuse('the document is not text/html')
  const root = call(saved.documentElement, document)
  if (root === null) refuse('the document has no root element')

  const ops: (ElementOp | TextOp | ShadowOp)[] = []
  const unreadable = createNameCounts(saved)
  const claimSrcImage: ImageClaimer = (element, use) =>
    claimImage(saved, reading.resources, frame, element, use)
  const claimImageWithoutSrc: ChosenImageClaimer = (element, srcset) =>
    claimChosenImage(saved, reading.resources, frame, element, srcset)
  const sheets: StylesheetRecord[] = []
  const losses: Loss[] = []
  // `open[openDepth]` is the node whose children are being read (an element or a shadow root) and
  // `openIds[openDepth]` is its id; `resumes[openDepth]` is set for a shadow root. Depth -1 means that no
  // node is open yet. `scopes[openDepth]` is the root those children belong to: 0, or a shadow id.
  const open = saved.plain() as Record<number, Node>
  const scopes = saved.plain() as Record<number, number>
  const openIds = saved.plain() as Record<number, number>
  const resumes = saved.plain() as Record<number, Resume | undefined>
  let idsUsed = 0
  let iframesSeen = 0
  let openDepth = -1
  let next: Node | null = root

  const countNode = (): void => countNodeOf(reading)
  const claimId = (): number => {
    countNode()
    idsUsed += 1
    return idsUsed
  }
  const sheetReader = createSheetReader(
    { saved, frame, sheets, losses, countSheet: countNode, refuseOver: refuseOverLimit },
    document,
  )
  const currentScope = (): number => (openDepth < 0 ? 0 : (scopes[openDepth] as number))
  const openChildrenOf = (node: Node, id: number, resume: Resume | undefined): void => {
    // A shadow root is its own scope; the host's light children stay in the host's.
    const scope = resume === undefined ? currentScope() : id
    openDepth += 1
    scopes[openDepth] = scope
    open[openDepth] = node
    openIds[openDepth] = id
    resumes[openDepth] = resume
  }

  while (next !== null) {
    const node: Node = next
    const type = call(saved.nodeType, node)
    const parent = openDepth < 0 ? 0 : (openIds[openDepth] as number)
    // The first node to read below this one: the shadow root's first child, else the host's first light child.
    let descendTo: Node | null = null
    if (type === TEXT_NODE) {
      append(ops, readText(saved, node, claimId(), parent))
    } else if (type === ELEMENT_NODE) {
      const element = readElement(
        saved,
        node as Element,
        claimId(),
        parent,
        claimSrcImage,
        claimImageWithoutSrc,
      )
      if (openDepth < 0 && (element.namespace !== 'html' || element.name !== 'html')) {
        refuse('the root element is not html')
      }
      let childFrame: FrameId | undefined
      if (element.namespace === 'html' && element.name === 'iframe') {
        const place = { parent: frame, index: iframesSeen }
        iframesSeen += 1
        noteOwnerPlace(reading, node as Element, place)
        childFrame = claimChildFrame(reading, node as Element, element, frameLevel, place)
      }
      append(ops, childFrame === undefined ? element : withChildFrame(element, childFrame))
      sheetReader?.readOwned(node as Element, element, currentScope())
      const keepsChildren = !(element.namespace === 'html' && element.name === 'textarea')
      const found = rootOf(saved, node as Element, element.name, closedRoots, unreadable)
      if (found !== undefined) {
        const shadowId = claimId()
        append(ops, { op: 'shadow', id: shadowId, host: element.id, mode: found.mode })
        sheetReader?.readAdopted(found.root as ShadowRoot, shadowId)
        descendTo = call(saved.firstChild, found.root)
        if (descendTo !== null) {
          openChildrenOf(found.root, shadowId, {
            host: node,
            hostId: element.id,
            readsLightChildren: keepsChildren,
          })
        }
      }
      // Without a shadow root, or with an empty one, the host's own children come next. They are
      // read after the lookup, because a host's hook may have run page code in between.
      const firstLightChild =
        descendTo === null && keepsChildren ? call(saved.firstChild, node) : null
      if (firstLightChild !== null) {
        descendTo = firstLightChild
        openChildrenOf(node, element.id, undefined)
      }
    }
    if (descendTo !== null) {
      next = descendTo
      continue
    }
    // A leaf: go on to the next sibling, or to the next sibling of the nearest parent that has one.
    next = openDepth >= 0 ? call(saved.nextSibling, node) : null
    while (next === null && openDepth >= 0) {
      const finished = open[openDepth] as Node
      const resume = resumes[openDepth]
      openDepth -= 1
      if (resume === undefined) {
        next = openDepth >= 0 ? call(saved.nextSibling, finished) : null
      } else {
        // The shadow root is read: its host's light children follow, under the host again. They
        // are read now, not before the root, because a host's hook may have run in between.
        const firstLight = resume.readsLightChildren ? call(saved.firstChild, resume.host) : null
        if (firstLight !== null) {
          openChildrenOf(resume.host, resume.hostId, undefined)
          next = firstLight
        } else {
          next = openDepth >= 0 ? call(saved.nextSibling, resume.host) : null
        }
      }
    }
  }

  sheetReader?.readAdopted(document, 0)
  reading.trees[frame] = treeOf(saved, document, frame, ops, sheets, losses, unreadable)
}

/** Reads `document` and every frame inside it that the page can read; see `readDocument`. */
export function readCapture(
  document: Document,
  saved: SavedGetters,
  limits: WalkLimits,
  closedRoots: ClosedRoots | undefined,
  owners: readonly Element[] = [],
): CaptureRead {
  lastRecordLimit = undefined
  const ownerPlaces: (IframePlace | null)[] = []
  for (let at = 0; at < owners.length; at++) saved.append(ownerPlaces, null)
  const reading: Reading = {
    saved,
    limits,
    closedRoots,
    nodesRead: 0,
    nodesVisited: 0,
    guardedReads: 0,
    firstFreeFrame: 1,
    trees: saved.plain() as Record<number, Tree | undefined>,
    requests: [],
    owners,
    ownerPlaces,
    resources: createResourceRequests(saved),
    losses: [],
    readsFrames: false,
  }
  readDocument(reading, document, 0, 0)
  const trees: Tree[] = []
  for (let frame = 0; frame < reading.firstFreeFrame; frame++) {
    const tree = reading.trees[frame]
    if (tree !== undefined) saved.append(trees, tree)
  }
  return {
    trees,
    requests: reading.requests,
    ownerPlaces,
    resourceRequests: reading.resources.list,
    losses: reading.losses,
    firstFreeFrame: reading.firstFreeFrame,
    readsFrames: reading.readsFrames,
  }
}

/**
 * Cuts the trees of a capture into records: for each frame, in id order, its `frame` record and then
 * its `nodes` records. The records are the same for the same trees, so two reads of one page can be
 * compared record by record.
 */
function recordsOf(saved: SavedGetters, trees: readonly Tree[]): CaptureRecord[] {
  const records: CaptureRecord[] = []
  for (let at = 0; at < trees.length; at++) {
    const tree = trees[at] as Tree
    saved.append(
      records,
      tree.base === undefined
        ? { kind: 'frame', frame: tree.frame, url: tree.url, compatMode: tree.compatMode }
        : {
            kind: 'frame',
            frame: tree.frame,
            url: tree.url,
            base: tree.base,
            compatMode: tree.compatMode,
          },
    )
    for (let start = 0; start < tree.ops.length; start += RECORD_LIMITS.opsPerBatch) {
      const batch: NodeOp[] = []
      const batchEnd = start + RECORD_LIMITS.opsPerBatch
      // biome-ignore lint/complexity/useMathMinMax: the page may have replaced `Math`
      const end = batchEnd < tree.ops.length ? batchEnd : tree.ops.length
      for (let index = start; index < end; index++) saved.append(batch, tree.ops[index])
      saved.append(records, { kind: 'nodes', frame: tree.frame, ops: batch })
    }
    for (let sheet = 0; sheet < tree.sheets.length; sheet++) {
      saved.append(records, tree.sheets[sheet])
    }
  }
  return records
}

function appendAll<Item>(saved: SavedGetters, target: Item[], items: readonly Item[]): void {
  for (let at = 0; at < items.length; at++) saved.append(target, items[at])
}

/**
 * The host's hook combined with the early hook, or either alone. The host's hook is read as an own data
 * property, so that a function a page put on `Object.prototype` is never taken for the host's.
 * With both, the host's hook answers first. The early hook is asked only for an element that the
 * host's hook answered `null` or `undefined` for: a throw or a refused answer is the host's and
 * never falls back.
 */
function closedRootsFor(
  saved: SavedGetters,
  installed: Installed,
  options: WalkOptions,
): ClosedRoots | undefined {
  const hook = saved.ownValue(options, 'closedShadowRoot')
  const tracker = installed.closedRoots
  if (typeof hook !== 'function') return tracker
  const lookup: ClosedShadowRootOf = (element) => {
    const answer = saved.call<ShadowRoot | null | undefined>(hook as ClosedShadowRootOf, options, [
      element,
    ])
    const hostAnswered = answer !== null && answer !== undefined
    if (hostAnswered) return answer
    if (tracker === undefined) return null
    return saved.call<ShadowRoot | null>(tracker.lookup, tracker, [element])
  }
  // `isIntact` is the tracker's: if the page replaced its `attachShadow` wrapper, a root may have
  // been missed even though the host's hook is there. With no tracker there is no wrapper to lose,
  // so the host's hook alone counts as tracking.
  return { lookup, isIntact: tracker?.isIntact ?? (() => true), coversFrames: true }
}

/** The elements the host asked about; only an own array of the options is taken, never one a page put on a prototype. */
function ownersOf(saved: SavedGetters, options: WalkOptions): readonly Element[] {
  const owners = saved.ownValue(options, 'owners')
  return typeof owners === 'object' && owners !== null ? (owners as Element[]) : []
}

/**
 * One synchronous copy of the page, read only through the functions that `installed` saved. It
 * never awaits and changes nothing, except that a late install adds a frame to compare with. Open
 * shadow roots are read; closed ones come from the host's hook, then the early hook, and
 * `shadowRoots` is `tracked` only when that lookup was intact and no getter was suspect.
 */
export function walkInstalled(
  document: Document,
  installed: Installed,
  options: WalkOptions = {},
): WalkResult {
  const { saved } = installed
  const closedRoots = closedRootsFor(saved, installed, options)
  const limits = limitsOf(saved, options)
  const read = readCapture(document, saved, limits, closedRoots, ownersOf(saved, options))
  const judgement =
    installed.judge === undefined ? undefined : installed.judge(document, read, limits, closedRoots)
  // Loops, not spread: the page may have replaced the array iterator. Losses read: the install's,
  // the late judgement's, then each frame's.
  const losses: Loss[] = []
  appendAll(saved, losses, installed.losses)
  if (judgement !== undefined) appendAll(saved, losses, judgement.losses)
  for (let at = 0; at < read.trees.length; at++) {
    appendAll(saved, losses, (read.trees[at] as Tree).losses)
  }
  appendAll(saved, losses, read.losses)
  const flags: ReportFlag[] = []
  appendAll(saved, flags, installed.flags)
  if (judgement !== undefined) appendAll(saved, flags, judgement.flags)
  // Suspect getters may fake the checks that vouch for a lookup's answer. A frame read through its
  // parent has closed roots that only a host's lookup could have seen.
  const tracksEveryRoot =
    !installed.getterSuspects &&
    closedRoots?.isIntact() === true &&
    (closedRoots.coversFrames || !read.readsFrames)
  const top = read.trees[0] as Tree
  return {
    url: top.url,
    records: recordsOf(saved, read.trees),
    losses,
    getters: judgement === undefined ? installed.getters : judgement.getters,
    flags,
    shadowRoots: tracksEveryRoot ? 'tracked' : 'open-only',
    frameRequests: read.requests,
    firstFreeFrame: read.firstFreeFrame,
    ownerPlaces: read.ownerPlaces,
    resourceRequests: read.resourceRequests,
  }
}

/**
 * `walkInstalled`, or the copy of it that a hook made at document start when `installed` came from
 * a hook: a page that replaced a built-in since cannot change the code that reads it.
 */
export function walk(
  document: Document,
  installed: Installed,
  options: WalkOptions = {},
): WalkResult {
  return installed.walk === undefined
    ? walkInstalled(document, installed, options)
    : installed.walk(document, options)
}
