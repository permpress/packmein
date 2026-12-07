// Where the boxes of a page are, read from a live page and from a saved file, as the reference that
// a saved file's layout is scored against.
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { type LiveOptions, openLivePage } from './open-live.ts'
import { ELEMENT_NODE, type SnapshotTree, TEXT_NODE, watchIsolated } from './open-offline.ts'
import { documentsOf, NO_STRING } from './page-documents.ts'

/** A box that a page shows: what it is, which of its kind it is, and where it stands. */
export interface PageBox {
  /** `<tag>` for an element, or `text:` and the collapsed text for a box of text, so that none collide. */
  kind: string
  x: number
  y: number
  width: number
  height: number
  /** Whether no box of an element or text lies inside it, so that its area is its own. */
  isLeaf: boolean
}

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** What a node is as a box, or undefined for a node that has no kind to match by. */
function kindOf(type: number | undefined, text: string, tag: string): string | undefined {
  if (type === TEXT_NODE) return collapse(text) === '' ? undefined : `text:${collapse(text)}`
  return type === ELEMENT_NODE ? `<${tag}>` : undefined
}

/**
 * The boxes with an area that the page shows, in the order of the snapshot, those of frames
 * included. A node is shown as `isShown` says; one that nothing is drawn in, such as a box without
 * width or height, is left out. Sizes are in pixels from the corner of the document.
 */
function boxesOf(tree: SnapshotTree): PageBox[] {
  const boxes: PageBox[] = []
  for (const { document, stringAt, boxes: boxOfNode, isShown } of documentsOf(tree)) {
    const { nodes } = document
    const kinds = new Map<number, string>()
    for (const [node, placed] of boxOfNode) {
      const tag = stringAt(nodes.nodeName[node] ?? NO_STRING)
      const kind = kindOf(nodes.nodeType[node], placed.text, tag)
      if (kind !== undefined && placed.area > 0 && isShown(node)) kinds.set(node, kind)
    }
    // A node is no leaf when a box that is read has it as its parent.
    const parents = new Set([...kinds.keys()].map((node) => nodes.parentIndex[node]))
    for (const [node, kind] of kinds) {
      const { x, y, width, height } = boxOfNode.get(node) ?? { x: 0, y: 0, width: 0, height: 0 }
      boxes.push({ kind, x, y, width, height, isLeaf: !parents.has(node) })
    }
  }
  return boxes
}

/** The boxes of the live page at `url`, which the browser reaches through `localOrigins` alone. */
export async function readLiveBoxes(
  url: string,
  localOrigins: readonly string[],
  options: LiveOptions = {},
): Promise<PageBox[]> {
  const boxes = boxesOf((await openLivePage(url, localOrigins, options)).tree)
  // A page that reads as empty would make every saved file pass.
  if (boxes.length === 0) throw new Error(`the page at ${url} shows no box`)
  return boxes
}

/** The boxes of the saved file at `path`, opened offline. */
export async function readSavedBoxes(
  path: string,
  { tempRoot }: LiveOptions = {},
): Promise<PageBox[]> {
  const file = resolve(path)
  if (!(await stat(file)).isFile()) throw new Error(`${path} is not a regular file`)
  const { page } = await watchIsolated(pathToFileURL(file).href, {
    tempRoot,
    waitsForSilentConnections: false,
  })
  return boxesOf(page.tree)
}
