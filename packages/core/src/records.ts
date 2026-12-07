/** The top frame is 0. */
export type FrameId = number
/** Per frame: 0 is the document, and the other nodes count up in document order. */
export type NodeId = number
/** Chosen by the route; unique in one capture. */
export type ResourceHandle = string

/**
 * Text, a handle that stands for a resource's bytes, or, for a `style` attribute only, CSS with
 * handles inside it: an inline `background:url(x)` has its reference in the middle of a longer
 * string, which the first two forms cannot carry.
 */
export type AttributeValue = string | { resource: ResourceHandle } | { css: CssSegment[] }

export interface Attribute {
  name: string
  namespace?: string
  value: AttributeValue
}

export interface ElementOp {
  op: 'element'
  id: NodeId
  parent: NodeId
  namespace: 'html' | 'svg' | 'math'
  name: string
  attributes: Attribute[]
  /** An iframe's content, captured as another frame. */
  childFrame?: FrameId
}

export interface TextOp {
  op: 'text'
  id: NodeId
  parent: NodeId
  text: string
}

export interface ShadowOp {
  op: 'shadow'
  id: NodeId
  host: NodeId
  mode: 'open' | 'closed'
}

export type NodeOp = ElementOp | TextOp | ShadowOp

export interface FrameRecord {
  kind: 'frame'
  frame: FrameId
  url: string
  /** The address that relative references in the frame's `style` attributes resolve against, when it differs from `url` (a `<base href>`). */
  base?: string
  compatMode: 'standards' | 'quirks'
}

/** Parents come before children. The first `element` of a frame has `parent: 0`. */
export interface NodesRecord {
  kind: 'nodes'
  frame: FrameId
  ops: NodeOp[]
}

/** Where a stylesheet reference sits: a font `src` entry, or any other `url()`. */
export const CSS_CONTEXTS = ['image', 'font'] as const
export type CssContext = (typeof CSS_CONTEXTS)[number]

/** One `url()` of a stylesheet, standing for the resource's bytes. */
export interface CssResourceSegment {
  resource: ResourceHandle
  context: CssContext
}

export type CssSegment = string | CssResourceSegment

export interface StylesheetRecord {
  kind: 'stylesheet'
  frame: FrameId
  /** The document (0) or a shadow root. */
  scope: NodeId
  /** The `style` or `link` element; absent for an adopted sheet. */
  owner?: NodeId
  media?: string
  /**
   * The address that a relative `url()` in the text resolves against: the sheet's own address, or
   * the document's for a `style` element or an adopted sheet. The walk records the text as the page
   * shows it, and a later step turns each reference into a handle; without a base every reference
   * is neutralized.
   */
  base?: string
  segments: CssSegment[]
}

export type ElementState =
  | { type: 'checked'; checked: boolean }
  | { type: 'value'; value: string }
  | { type: 'selected'; selected: boolean }
  | { type: 'open'; open: boolean }
  | { type: 'canvas'; image: ResourceHandle }

export interface StateRecord {
  kind: 'state'
  frame: FrameId
  node: NodeId
  state: ElementState
}

/** The header of a resource; its bytes follow as chunks. */
export interface ResourceRecord {
  kind: 'resource'
  handle: ResourceHandle
  url: string
  status: 'loaded' | 'failed' | 'blocked' | 'oversized'
  /** What the route says. The packer ignores it and uses the type that the first bytes show. */
  mediaType?: string
  /** Size of the raw resource. The packer counts the bytes itself; a different value fails the resource. */
  bytes?: number
  /** Hex SHA-256 digest of the raw resource. The packer hashes the bytes itself; a different value fails the resource. */
  sha256?: string
  /** The route or hook that fetched the bytes. */
  via?: string
}

/** A record holds no binary and no `undefined`, so it survives a JSON round trip. */
export type CaptureRecord =
  | FrameRecord
  | NodesRecord
  | StylesheetRecord
  | StateRecord
  | ResourceRecord

/** The only item that holds bytes. */
export interface ResourceChunk {
  kind: 'chunk'
  handle: ResourceHandle
  /** From 0, ascending. */
  index: number
  /** At most `RECORD_LIMITS.chunkBytes` long. */
  data: Uint8Array
  /** Exactly one chunk of a resource has `last: true`. */
  last: boolean
}

/**
 * A route emits items in this order: a `frame` record before the `nodes` of its frame, and a
 * `resource` record before its chunks. The packer enforces the order, not this module.
 */
export type CaptureItem = CaptureRecord | ResourceChunk
