// Pages for the browser verifier tests: records written as nested objects, then run through the
// serializer, which gives the bytes and the tree that a parser must read from them.
import {
  chooseTokenPrefix,
  createTokenCounter,
  DEFAULT_FRAME_DEPTH,
  encodeUtf8,
  type FrameInput,
  type NodeOp,
  type ResourceRecord,
  serializeFrame,
  type TreeDocument,
} from '@packmein/core'

export interface Piece {
  name: string
  attributes?: Record<string, string | { resource: string }>
  children?: (Piece | string)[]
  /** The captured frame that an `iframe` shows. */
  frame?: number
  shadow?: (Piece | string)[]
}

export const el = (name: string, ...children: (Piece | string)[]): Piece => ({ name, children })

/** Flattens a page into the operations of one frame, parents before children. */
function opsOf(root: Piece): NodeOp[] {
  const ops: NodeOp[] = []
  const add = (piece: Piece | string, parent: number): void => {
    const id = ops.length + 1
    if (typeof piece === 'string') {
      ops.push({ op: 'text', id, parent, text: piece })
      return
    }
    const attributes = Object.entries(piece.attributes ?? {}).map(([name, value]) => ({
      name,
      value,
    }))
    ops.push({ op: 'element', id, parent, namespace: 'html', name: piece.name, attributes })
    const element = ops[id - 1]
    if (element?.op === 'element' && piece.frame !== undefined) element.childFrame = piece.frame
    if (piece.shadow) {
      const shadowId = ops.length + 1
      ops.push({ op: 'shadow', id: shadowId, host: id, mode: 'open' })
      for (const child of piece.shadow) add(child, shadowId)
    }
    for (const child of piece.children ?? []) add(child, id)
  }
  add(root, 0)
  return ops
}

export interface Written {
  html: string
  bytes: Uint8Array
  tree: TreeDocument
}

/** The page of frame 0 with the pages of the other frames, written as one skeleton. */
export function writePages(
  pages: Piece[],
  { frameDepth = DEFAULT_FRAME_DEPTH, resources = [] as ResourceRecord[] } = {},
): Written {
  const frames = new Map<number, FrameInput>(
    pages.map((page, frame) => [
      frame,
      {
        frame: { kind: 'frame', frame, url: 'https://example.test/', compatMode: 'standards' },
        ops: opsOf(page),
      },
    ]),
  )
  const top = frames.get(0)
  if (!top) throw new Error('no page for frame 0')
  const { html, tree } = serializeFrame(top.frame, top.ops, {
    frames,
    frameDepth,
    formText: false,
    resources: new Map(resources.map((record) => [record.handle, record])),
    tokenPrefix: chooseTokenPrefix([]),
    nextToken: createTokenCounter(),
  })
  return { html, bytes: encodeUtf8(html), tree }
}

/** A page: `<html lang><head></head><body>…</body></html>`. */
export function pageOf(body: (Piece | string)[], lang?: string): Piece {
  const html = el('html', el('head'), { name: 'body', children: body })
  return lang === undefined ? html : { ...html, attributes: { lang } }
}

const LOADED_IMAGE: ResourceRecord = {
  kind: 'resource',
  handle: 'image-1',
  url: 'https://example.test/a.png',
  status: 'loaded',
  mediaType: 'image/png',
}

/** The five documents whose output Chrome must read as the serializer meant. */
export function fiveDocuments(): Record<string, Written> {
  const text = pageOf([
    { name: 'h1', children: ['Field notes on paper boats'] },
    { name: 'p', children: ['Café, naïve and 東京 keep their characters. <b> & "quotes"'] },
    { name: 'pre', children: ['\nstarts with a newline'] },
  ])
  const shadow = pageOf([
    { name: 'div', attributes: { id: 'host' }, shadow: [el('p', 'inside')], children: ['light'] },
  ])
  const frames = writePages([
    pageOf([{ name: 'iframe', frame: 1, attributes: { title: 'outer' } }, 'after']),
    pageOf([{ name: 'iframe', frame: 2 }, el('p', 'middle')]),
    pageOf([el('p', 'inner "quoted" <text>')]),
  ])
  const image = writePages(
    [pageOf([{ name: 'img', attributes: { src: { resource: 'image-1' }, alt: 'a boat' } }])],
    { resources: [LOADED_IMAGE] },
  )
  return {
    'text page': writePages([text]),
    'shadow root': writePages([shadow]),
    'nested frames': frames,
    'image use': image,
    'lang of 200 characters': writePages([pageOf(['x'], 'e'.repeat(200))]),
  }
}
