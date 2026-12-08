import type {
  Attribute,
  AttributeValue,
  ElementOp,
  FrameInput,
  FrameRecord,
  NodeOp,
  ResourceRecord,
  SerializeContext,
  SerializedFrame,
  StateRecord,
  StylesheetRecord,
} from '../src/index.ts'
import { createTokenCounter, DEFAULT_FRAME_DEPTH, serializeFrame } from '../src/index.ts'

const TEST_PREFIX = 'tok'

export const POLICY_LITERAL =
  "default-src 'none'; img-src data:; media-src data:; font-src data:; style-src 'unsafe-inline' data:; frame-src 'self' data:; base-uri 'none'; form-action 'none'"

export const SCAFFOLD_HEAD = `<meta charset="utf-8"><meta http-equiv="content-security-policy" content="${POLICY_LITERAL}"><meta http-equiv="x-dns-prefetch-control" content="off">`

/** A page written as nested calls; `build` turns it into the flat operations of a record. */
export type Piece = string | PieceElement
export interface PieceElement {
  name: string
  attributes: Attribute[]
  children: Piece[]
  namespace: 'html' | 'svg' | 'math'
  childFrame?: number
  shadow?: { mode: 'open' | 'closed'; children: Piece[] }
}

export function h(
  name: string,
  attributes: Record<string, AttributeValue> = {},
  ...children: Piece[]
): PieceElement {
  return {
    name,
    namespace: 'html',
    attributes: Object.entries(attributes).map(([attributeName, value]) => ({
      name: attributeName,
      value,
    })),
    children,
  }
}

/** An `iframe` whose content is the frame `childFrame`. */
export function iframeOf(
  childFrame: number | undefined,
  attributes: Record<string, AttributeValue> = {},
  ...children: Piece[]
): PieceElement {
  const element = h('iframe', attributes, ...children)
  if (childFrame !== undefined) element.childFrame = childFrame
  return element
}

/** `host` with a shadow root holding `children`. */
export function withShadow(
  host: PieceElement,
  children: Piece[],
  mode: 'open' | 'closed' = 'open',
): PieceElement {
  return { ...host, shadow: { mode, children } }
}

export function build(root: PieceElement): NodeOp[] {
  const ops: NodeOp[] = []
  let nextId = 1
  function add(piece: Piece, parent: number): void {
    const id = nextId
    nextId += 1
    if (typeof piece === 'string') {
      ops.push({ op: 'text', id, parent, text: piece })
      return
    }
    const element: ElementOp = {
      op: 'element',
      id,
      parent,
      namespace: piece.namespace,
      name: piece.name,
      attributes: piece.attributes,
    }
    if (piece.childFrame !== undefined) element.childFrame = piece.childFrame
    ops.push(element)
    if (piece.shadow) {
      const shadowId = nextId
      nextId += 1
      ops.push({ op: 'shadow', id: shadowId, host: id, mode: piece.shadow.mode })
      for (const child of piece.shadow.children) add(child, shadowId)
    }
    for (const child of piece.children) add(child, id)
  }
  add(root, 0)
  return ops
}

export const frameRecord = (compatMode: 'standards' | 'quirks' = 'standards'): FrameRecord => ({
  kind: 'frame',
  frame: 0,
  url: 'https://example.test/',
  compatMode,
})

export function loadedResource(handle: string, mediaType?: string): ResourceRecord {
  const record: ResourceRecord = {
    kind: 'resource',
    handle,
    url: `https://example.test/${handle}`,
    status: 'loaded',
  }
  if (mediaType !== undefined) record.mediaType = mediaType
  return record
}

export function contextFor(...resources: ResourceRecord[]): SerializeContext {
  return {
    frames: new Map(),
    frameDepth: DEFAULT_FRAME_DEPTH,
    formText: false,
    resources: new Map(resources.map((record) => [record.handle, record])),
    tokenPrefix: TEST_PREFIX,
    nextToken: createTokenCounter(),
  }
}

/** A context that keeps typed text, as `formText: true` does. */
export const typedTextContext = (): SerializeContext => ({ ...contextFor(), formText: true })

export function serializeRoot(
  root: PieceElement,
  context: SerializeContext = contextFor(),
  ignored: StateRecord[] = [],
  compatMode: 'standards' | 'quirks' = 'standards',
  stylesheets: StylesheetRecord[] = [],
): SerializedFrame {
  return serializeFrame(frameRecord(compatMode), build(root), context, ignored, stylesheets)
}

/** Serializes `<html><head>headChildren</head><body>bodyChildren</body></html>`. */
export function serializePage(
  bodyChildren: Piece[],
  options: {
    head?: Piece[]
    context?: SerializeContext
    ignored?: StateRecord[]
    stylesheets?: StylesheetRecord[]
  } = {},
): SerializedFrame {
  const page = h('html', {}, h('head', {}, ...(options.head ?? [])), h('body', {}, ...bodyChildren))
  return serializeRoot(page, options.context, options.ignored, 'standards', options.stylesheets)
}

/** The written body, for tests that care about nothing else. */
export function bodyHtml(result: SerializedFrame): string {
  const start = result.html.indexOf('<body>')
  return result.html.slice(start + '<body>'.length, result.html.indexOf('</body>'))
}

export function lossCodes(result: SerializedFrame): string[] {
  return result.losses.map((loss) => loss.code)
}

/** A captured frame of the given id whose document is `<html><body>bodyChildren</body></html>`. */
export function frameInput(id: number, bodyChildren: Piece[], head: Piece[] = []): FrameInput {
  const page = h('html', {}, h('head', {}, ...head), h('body', {}, ...bodyChildren))
  return { frame: { ...frameRecord(), frame: id }, ops: build(page) }
}

/** `context` with these frames, and optionally another depth limit. */
export function withFrames(
  context: SerializeContext,
  inputs: FrameInput[],
  frameDepth: number = context.frameDepth,
): SerializeContext {
  return {
    ...context,
    frames: new Map(inputs.map((input) => [input.frame.frame, input])),
    frameDepth,
  }
}
